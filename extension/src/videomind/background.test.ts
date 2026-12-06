// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

let runtimeMessage: ((message: any, sender: any, reply: (value?: any) => void) => any) | undefined;
let nativeRequests: any[];
const sendNativeMessage = vi.fn((_host: string, request: { id: string }, callback: (response: unknown) => void) => {
	nativeRequests.push(request);
	callback({ id: request.id, status: 'ok', data: {} });
});

beforeEach(async () => {
	vi.resetModules();
	runtimeMessage = undefined;
	nativeRequests = [];
	sendNativeMessage.mockReset();
	vi.stubGlobal('chrome', {
		runtime: {
			id: 'extension-id',
			getURL: () => 'chrome-extension://extension-id/',
			onMessage: { addListener: (listener: typeof runtimeMessage) => { runtimeMessage = listener; } },
			sendNativeMessage,
		},
		i18n: { getUILanguage: () => 'en' },
	});
	const module = await import('./background');
	module.installVideoMindBridge();
});

describe('Clipper Plus Native bridge', () => {
	it('saves edits in arrival order and waits before fetching the reopened cache', async () => {
		const callbacks: Array<() => void> = [];
		sendNativeMessage.mockImplementation((_host, request, reply) => {
			nativeRequests.push(request);
			callbacks.push(() => reply({ id: request.id, status: 'ok', data: {} }));
		});
		const send = (id: string, type: string) => runtimeMessage?.({ action: 'videomind',
			request: { id, type, payload: { url: 'https://example.com/video' } },
		}, { id: 'extension-id', url: 'chrome-extension://extension-id/popup.html' }, vi.fn());
		send('first-edit', 'UPDATE_CACHED_MARKDOWN');
		send('closing-edit', 'UPDATE_CACHED_MARKDOWN');
		send('reopen', 'GET_CACHED_MARKDOWN');
		await vi.waitFor(() => expect(nativeRequests.map(r => r.id)).toEqual(['first-edit']));
		send('observe', 'GET_TASK_STATUS');
		expect(nativeRequests.map(r => r.id)).toEqual(['first-edit', 'observe']);
		callbacks.shift()?.();
		await vi.waitFor(() => expect(nativeRequests.map(r => r.id)).toEqual(['first-edit', 'observe', 'closing-edit']));
		callbacks.shift()?.();
		callbacks.shift()?.();
		await vi.waitFor(() => expect(nativeRequests.map(r => r.id)).toEqual(['first-edit', 'observe', 'closing-edit', 'reopen']));
		callbacks.shift()?.();
	});

	it.each([false, true])('reports a failed structured leaf on reopen until that leaf saves (oversize: %s)', async oversized => {
		const error = { code: 'MARKDOWN_PERSISTENCE_FAILED', message: '', retryable: true };
		const cache_version = 'task-id:0';
		const url = 'https://example.com/video';
		sendNativeMessage.mockImplementation((_host, request, reply) => {
			nativeRequests.push(request);
			reply(request.id === 'failed-description' ? { id: request.id, status: 'error', error } : {
				id: request.id, status: 'ok', data: request.id.startsWith('read') ? { entry: { cache_version } } : {},
			});
		});
		const send = (id: string, type: string, payload: Record<string, unknown>) => new Promise<any>(reply => {
			runtimeMessage?.({ action: 'videomind', request: { id, type, payload: { url, ...payload } } },
				{ id: 'extension-id', url: 'chrome-extension://extension-id/popup.html' }, reply);
		});
		const edit = (id: string, key: string, value = 'edited') => send(id, 'UPDATE_CACHED_RESULT', {
			cache_version, patch: { properties: { [key]: value } },
		});
		void edit('failed-description', 'description', oversized ? 'x'.repeat(900_000) : 'edited');
		void edit('successful-title', 'title');
		const reopen = await send('read-1', 'GET_CACHED_MARKDOWN', { structured: true });
		expect(reopen.data.edit_error).toMatchObject({
			leaf: 'description', error: { code: oversized ? 'MESSAGE_TOO_LARGE' : error.code },
		});
		void edit('retried-description', 'description');
		const retry = await send('read-2', 'GET_CACHED_MARKDOWN', { structured: true });
		expect(retry.data).not.toHaveProperty('edit_error');
		expect(nativeRequests.map(request => request.id)).toEqual([
			...(oversized ? [] : ['failed-description']), 'successful-title', 'read-1', 'retried-description', 'read-2',
		]);
	});

	it('does not handle or delete cache for the removed Download Markdown action', () => {
		const reply = vi.fn();
		const handled = runtimeMessage?.({ action: 'trackMarkdownDownload', downloadId: 42, url: 'https://youtu.be/abc123DEF_0' },
			{ id: 'extension-id', url: 'chrome-extension://extension-id/popup.html' }, reply);
		expect(handled).toBeUndefined();
		expect(reply).not.toHaveBeenCalled();
		expect(nativeRequests).toHaveLength(0);
	});

	it.each(['GET_CONFIGURATION', 'SET_DIARIZATION'])('forwards %s with a matching response ID', async (type) => {
		const reply = vi.fn();
		const request = { id: 'request-1', protocol_version: 2, type, payload: type === 'SET_DIARIZATION' ? { enabled: true } : {} };
		runtimeMessage?.({ action: 'videomind', request: {
			...request,
		} }, { id: 'extension-id', url: 'chrome-extension://extension-id/popup.html' }, reply);
		await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({
			id: 'request-1', status: 'ok', data: {},
		}));
		expect(nativeRequests).toEqual([request]);
	});
});
