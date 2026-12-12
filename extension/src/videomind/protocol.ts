export type Language = 'en' | 'zh-CN' | 'ja';
export const PROTOCOL_VERSION = 2;
export const commands = ['GET_CONFIGURATION', 'SWITCH_WHISPER_MODEL', 'SET_DIARIZATION', 'SET_TRANSCRIPTION_RESOURCES', 'START_TRANSCRIPTION', 'START_SUBTITLE_PROCESSING',
 'GET_TASK_STATUS', 'CANCEL_TASK', 'RESOLVE_VIDEO_SOURCE', 'RESOLVE_SUBTITLE_CHOICE', 'RESOLVE_SUBTITLE_ALIGNMENT', 'SAVE_ORIGINAL', 'GET_CACHED_MARKDOWN',
 'GET_HISTORY_MARKDOWN', 'UPDATE_CACHED_MARKDOWN', 'UPDATE_CACHED_RESULT', 'DELETE_CACHED_MARKDOWN', 'REMOVE_CACHED_SPEAKERS',
 'GET_HISTORY', 'DELETE_HISTORY', 'CLEAR_HISTORY', 'GET_PENDING_SETTINGS_MIGRATION',
 'COMPLETE_SETTINGS_MIGRATION'] as const;
export type Command = typeof commands[number];
export interface SafeError { code: string; message: string; retryable: boolean }
export interface Response<T> { id: string; status: 'ok' | 'accepted' | 'error'; data?: T; error?: SafeError }
export interface WhisperConfiguration {
 model: string;
 options: { id: string; name: string }[];
 switch: { task_id: string; state: string; error: SafeError | null } | null;
}
export interface DiarizationTask {
 task_id: string;
 kind: 'check' | 'install' | 'uninstall';
 state: string;
 error: SafeError | null;
 result: { needs_install: true } | null;
}
export type TranscriptionResourceName = 'batch_size' | 'cpu_threads';
export type TranscriptionResources = Record<TranscriptionResourceName, number>;
export interface Configuration {
 language: Language; protocol_version: number; whisper?: WhisperConfiguration; IsDiarization?: boolean;
 diarization_task?: DiarizationTask | null;
 transcription?: TranscriptionResources;
}
export interface Result { markdown: string; title: string; IsDiarization?: boolean }
export interface OriginalSubtitle { text: string; start?: number; end?: number }
export interface TaskStage {
	name: 'download' | 'transcribe' | 'diarization';
	status: 'running' | 'completed';
	mode: 'determinate' | 'indeterminate';
	progress: number | null;
}
export interface Task {
	task_id: string; kind: 'transcription'; source_url: string; state: string; stages: TaskStage[];
	message: string; result: Result | null; error: SafeError | null;
	failed_at_ms?: number;
}
export interface MarkdownEntry {
 url: string; title: string; markdown: string; completed_at: string; task_id: string;
 source?: 'cache' | 'file';
 IsDiarization?: boolean;
 cache_version?: string;
}
export const videoPropertyTypes = {
 title: 'text', source: 'text', author: 'multitext', published: 'date', created: 'date', description: 'text', tags: 'multitext',
};
export type VideoProperty = keyof typeof videoPropertyTypes;
export interface VideoResult {
 properties: Record<VideoProperty, string>;
 content: string;
}
export type ResultPatch = { properties?: Partial<VideoResult['properties']>; content?: string };
export interface CachedResultEntry extends Omit<MarkdownEntry, 'title' | 'markdown'> {
 result: VideoResult;
 legacy_content?: true;
}
export interface HistoryItem {
 url: string; title: string; completed_at: string; task_id: string;
 markdown_available: boolean; file_available: boolean;
}
export const terminal = (task: Task): boolean => ['COMPLETED', 'FAILED', 'CANCELLED'].includes(task.state);

export class NativeError extends Error {
 constructor(public code: string, message: string, public retryable = false) { super(message); }
}

// Short requests keep browser state separate from the independent engine's lifetime.
export async function request<T>(type: Command, payload: Record<string, unknown> = {}): Promise<T> {
 const id = crypto.randomUUID();
 let response: Response<T>;
 try {
  response = await chrome.runtime.sendMessage({ action: 'videomind', request: { id, type, payload, protocol_version: PROTOCOL_VERSION } });
 } catch {
  throw new NativeError('EXTENSION_BACKGROUND_UNAVAILABLE', 'The Clipper Plus extension background worker did not respond. Reload the extension and try again.', true);
 }
 if (!response || response.id !== id || !['ok', 'accepted', 'error'].includes(response.status)) {
  throw new NativeError('INVALID_RESPONSE', 'The Clipper Plus engine returned an invalid response.');
 }
 if (response.status === 'error') {
  throw new NativeError(response.error?.code || 'ENGINE_ERROR',
   response.error?.message || 'Clipper Plus could not complete the request.', response.error?.retryable);
 }
 if (!response.data || typeof response.data !== 'object') throw new NativeError('INVALID_RESPONSE', 'Missing response data.');
 return response.data;
}
