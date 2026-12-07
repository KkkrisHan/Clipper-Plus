import { PROTOCOL_VERSION, commands } from './protocol';
import type { SafeError } from './protocol';
import { interfaceLanguage } from './i18n';
import type { TranscriptionInput } from './video-input';

export function installVideoMindBridge(readVideoSource?: (tabId: number) => Promise<TranscriptionInput | null>): void {
 let pendingEdits = Promise.resolve();
 const failedEdits = new Map<string, Map<string, { version?: string; error: SafeError }>>();
 chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.action !== 'videomind') return;
  // Content scripts share the runtime ID; only private extension pages may invoke native commands.
  const ownOrigin = chrome.runtime.getURL('');
  const req = message.request;
  const safeCommand = req && typeof req.type === 'string' && commands.includes(req.type) ? req.type : 'unknown';
  const safeVersion = req?.protocol_version === undefined ? 'unspecified'
   : typeof req.protocol_version === 'number' && Number.isSafeInteger(req.protocol_version) ? req.protocol_version : 'invalid';
  const reject = (code: string, reason: string, messageText: string) => {
   // Never log request bodies, URLs, task IDs, or other user data.
   console.error('[Clipper Plus] Native request rejected', {
    reason, command: safeCommand, protocol_version: safeVersion,
   });
   reply({ id: typeof req?.id === 'string' ? req.id : '', status: 'error',
    error: { code, message: messageText, retryable: false } });
  };
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(ownOrigin)) {
   reject('REQUEST_ORIGIN_DENIED', 'extension_origin', 'This request did not come from a Clipper Plus page. Reload the extension and try again.');
   return;
  }
  if (!req || typeof req !== 'object' || typeof req.id !== 'string' || !req.id || req.id.length > 128) {
   reject('INVALID_REQUEST_SCHEMA', 'request_id', 'The extension sent an invalid request ID. Reload the extension and try again.');
   return;
  }
  if (req.protocol_version !== undefined && req.protocol_version !== PROTOCOL_VERSION) {
   reject('PROTOCOL_VERSION_MISMATCH', 'protocol_version', 'The extension and local engine use different protocol versions. Reload the extension and reconnect.');
   return;
  }
  if (!commands.includes(req.type)) {
   reject('UNKNOWN_COMMAND', 'command', 'The extension requested a command this background worker does not support. Reload the extension.');
   return;
  }
  if (!req.payload || typeof req.payload !== 'object' || Array.isArray(req.payload)) {
   reject('INVALID_REQUEST_SCHEMA', 'payload', 'The extension sent an invalid request payload. Reload the extension and try again.');
   return;
  }
  const exceedsLimit = new TextEncoder().encode(JSON.stringify(req)).length > 900000;
  const forwarded = req.type === 'GET_CACHED_MARKDOWN'
   ? { ...req, payload: { ...req.payload, ui_language: interfaceLanguage() } }
   : req;
  const writing = req.type === 'UPDATE_CACHED_MARKDOWN' || req.type === 'UPDATE_CACHED_RESULT';
  const url = req.payload.url;
  const leaves = req.type === 'UPDATE_CACHED_MARKDOWN' ? ['legacy'] : [
   ...Object.keys(req.payload.patch?.properties ?? {}),
   ...(typeof req.payload.patch?.content === 'string' ? ['content'] : []),
  ];
  const respond = (response: any) => {
   if (writing && typeof url === 'string') {
    const failures = failedEdits.get(url) ?? new Map();
    for (const leaf of leaves) {
     if (response?.status === 'error' && response.error) {
      failures.set(leaf, { version: req.payload.cache_version, error: response.error });
     } else if (response?.status === 'ok') failures.delete(leaf);
    }
    if (failures.size) failedEdits.set(url, failures);
    else failedEdits.delete(url);
   } else if (req.type === 'GET_CACHED_MARKDOWN' && response?.status === 'ok' && response.data?.entry) {
    const failures = failedEdits.get(url);
    for (const [leaf, failure] of failures ?? []) {
     if (failure.version && failure.version !== response.data.entry.cache_version) failures?.delete(leaf);
    }
    const failure = failures?.entries().next().value;
    if (failure) response.data.edit_error = { leaf: failure[0], error: failure[1].error };
    else failedEdits.delete(url);
   }
   reply(response);
  };
  const send = (nativeRequest: typeof req) => new Promise<any>(done => {
   if (new TextEncoder().encode(JSON.stringify(nativeRequest)).length > 900000) {
    done({ id: nativeRequest.id, status: 'error', error: { code: 'MESSAGE_TOO_LARGE', message: 'This document is too large for Native Messaging.', retryable: false } });
    return;
   }
   chrome.runtime.sendNativeMessage('com.videomind.host', nativeRequest, response => {
    const failed = chrome.runtime.lastError;
    if (failed) {
     const detail = (failed.message || '').toLowerCase();
     const code = detail.includes('host not found') || detail.includes('not registered')
      ? 'NATIVE_HOST_NOT_REGISTERED'
      : detail.includes('host has exited') || detail.includes('failed to start')
       ? 'NATIVE_HOST_FAILED_TO_START' : 'NATIVE_MESSAGING_FAILED';
     console.error('[Clipper Plus] Native host call failed', { code, command: safeCommand, protocol_version: PROTOCOL_VERSION });
     done({ id: nativeRequest.id, status: 'error', error: {
      code, message: code === 'NATIVE_HOST_NOT_REGISTERED'
       ? 'Chrome cannot find the Clipper Plus Native Messaging Host. Check its registration.'
       : code === 'NATIVE_HOST_FAILED_TO_START'
        ? 'The Clipper Plus Native Messaging Host could not start. Check its executable path and permissions.'
        : 'Chrome could not communicate with the Clipper Plus Native Messaging Host.', retryable: true,
     } });
    } else done(response);
   });
  });
  const restart = async () => {
   const { source_tab_id: tabId, ...payload } = forwarded.payload;
   try {
    if (!readVideoSource || !Number.isSafeInteger(tabId) || (await chrome.tabs.get(tabId)).url !== url) {
     throw new Error('Source tab changed.');
    }
   } catch {
    reject('VIDEO_REPROCESS_SOURCE_UNAVAILABLE', 'source_tab', 'Could not find the video in its original tab.');
    return;
   }
   const accepted = await send({ ...forwarded, payload });
   respond(accepted);
   if (accepted?.status !== 'accepted' || typeof accepted.data?.task_id !== 'string') return;

   const taskId = accepted.data.task_id;
   const source = await readVideoSource(tabId).catch(() => null);
   const currentUrl = await chrome.tabs.get(tabId).then(tab => tab.url, () => undefined);
   const safeSource = source?.url === url && currentUrl === url ? source : null;
   const resolve = (videoSource: TranscriptionInput | null) => send({
    protocol_version: PROTOCOL_VERSION, id: crypto.randomUUID(), type: 'RESOLVE_VIDEO_SOURCE',
    payload: { task_id: taskId, source: videoSource },
   });
   const resolved = await resolve(safeSource);
   if (resolved?.status !== 'ok' && resolved?.error?.code !== 'TASK_NOT_FOUND') await resolve(null);
  };
  const forward = async () => respond(await send(forwarded));
  // The popup can close while its previous text edit is still being saved.
  if (exceedsLimit) {
   respond({ id: req.id, status: 'error', error: { code: 'MESSAGE_TOO_LARGE', message: 'This document is too large for Native Messaging.', retryable: false } });
  } else if (req.type === 'START_TRANSCRIPTION' && req.payload.restart !== undefined) {
   // Preserve pending edits without making status reads wait for caption extraction.
   void pendingEdits.then(restart, restart);
  } else if (writing || req.type === 'GET_CACHED_MARKDOWN' || req.type === 'REMOVE_CACHED_SPEAKERS') {
   pendingEdits = pendingEdits.then(forward, forward);
  } else void forward();
  return true;
 });
}
