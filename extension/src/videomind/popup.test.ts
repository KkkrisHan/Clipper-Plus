// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MarkdownEntry, Task } from './protocol';

vi.mock('../utils/i18n', () => ({ translatePage: async () => {}, setupLanguageAndDirection: async () => {} }));
vi.mock('../utils/browser-detection', () => ({ addBrowserClassToHtml: async () => {} }));

const markup = readFileSync(resolve('src/popup.html'), 'utf8');
let calls: string[];
let requests: Array<{ type: string; payload: Record<string, unknown> }>;
let current: Task | null;
let statusCalls: number;
let delayedStatusCall: number | null;
let timedOutStatusCall: number | null;
let resolveDelayedStatus: ((value: { task: Task | null }) => void) | null;
let activeUrl: string;
let pageHasVideo: boolean;
let cachedEntry: MarkdownEntry | null;
let isDiarization: boolean;
let processingOnStart: boolean;
let startError: Task['error'];
let removalFails: boolean;
let cacheLookupFails: boolean;
let selectedUiLanguage: string | undefined;
let backendUiLanguage: 'en' | 'zh-CN' | 'ja';
let originalTranscript: unknown;
let originalExtractionCalls: number;

beforeEach(async () => {
	vi.resetModules();
	document.documentElement.innerHTML = markup.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
	calls = []; requests = []; current = null; cachedEntry = null; cacheLookupFails = false; selectedUiLanguage = undefined; backendUiLanguage = 'en';
	isDiarization = false; processingOnStart = false; removalFails = false; startError = null;
	statusCalls = 0; delayedStatusCall = null; timedOutStatusCall = null; resolveDelayedStatus = null;
	activeUrl = 'https://youtube.com/watch?v=abc'; pageHasVideo = true;
	originalTranscript = ''; originalExtractionCalls = 0;
	vi.stubGlobal('chrome', {
		tabs: { query: async () => [{ id: 7, url: activeUrl, title: 'A video' }] },
		i18n: { getUILanguage: () => backendUiLanguage },
		scripting: { executeScript: async () => [{ result: { video: pageHasVideo } }] },
		storage: { local: { set: async (value: any) => { selectedUiLanguage = value.language; } } },
		runtime: { sendMessage: async ({ request: req }: any) => {
			calls.push(req.type); requests.push({ type: req.type, payload: req.payload || {} });
			let data: any = {};
			if (req.type === 'GET_CACHED_MARKDOWN') {
				if (cacheLookupFails) return { id: req.id, status: 'error', error: { code: 'CACHE_READ_FAILED', message: 'Could not read saved Markdown.', retryable: true } };
				const active = current && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(current.state);
				data = { entry: cachedEntry, language: backendUiLanguage, IsDiarization: isDiarization,
					active_task: active && current?.source_url === req.payload.url ? current : null };
			}
			if (req.type === 'GET_TASK_STATUS') {
				statusCalls += 1;
				if (statusCalls === timedOutStatusCall) return { id: req.id, status: 'error',
					error: { code: 'IPC_RESPONSE_TIMEOUT', message: 'Timed out.', retryable: true } };
				if (statusCalls === delayedStatusCall) return new Promise(resolve => {
					resolveDelayedStatus = value => resolve({ id: req.id, status: 'ok', data: value });
				});
				data = { task: current, matches_source: current?.source_url === req.payload.url };
			}
			if (req.type === 'START_TRANSCRIPTION') {
				if (startError?.code === 'INVALID_URL') return { id: req.id, status: 'error', error: startError };
				const label = isDiarization ? '————Speaker1' : '';
				const result = { markdown: `# Original\n\n[00:00:01] Spoken words.${label}`, title: 'A video', IsDiarization: isDiarization };
				current = { task_id: 'transcript', kind: 'transcription', source_url: req.payload.url,
					state: startError ? 'FAILED' : processingOnStart ? 'DIARIZING' : 'COMPLETED',
					progress: startError ? 0 : processingOnStart ? .9 : 1,
					message: '', error: startError, result: processingOnStart || startError ? null : result };
				if (!processingOnStart && !startError) cachedEntry = { ...result, url: req.payload.url, completed_at: '', task_id: 'transcript',
					cache_version: `transcript:${Number(isDiarization)}` };
				data = { task_id: 'transcript' };
			}
			if (req.type === 'UPDATE_CACHED_MARKDOWN' && cachedEntry) {
				cachedEntry = { ...cachedEntry, markdown: req.payload.markdown, title: req.payload.title };
			}
			if (req.type === 'REMOVE_CACHED_SPEAKERS' && cachedEntry) {
				if (removalFails) return { id: req.id, status: 'error',
					error: { code: 'SPEAKER_MARKERS_UNVERIFIABLE', message: '', retryable: false } };
				cachedEntry = { ...cachedEntry, markdown: cachedEntry.markdown.replace('Old text.————Speaker1', 'Old text.'),
					IsDiarization: false, cache_version: 'cached-task:0' };
				data = { entry: cachedEntry };
			}
			if (req.type === 'CANCEL_TASK' && current) current = { ...current, state: 'CANCELLED' };
			return { id: req.id, status: req.type === 'START_TRANSCRIPTION' ? 'accepted' : 'ok', data };
		} },
	});
	await import('./popup');
});
afterEach(() => window.dispatchEvent(new Event('pagehide')));

const click = (id: string) => (document.getElementById(id) as HTMLButtonElement).click();
const editor = () => document.getElementById('note-content-field') as HTMLTextAreaElement;
const diarizationPrompt = () => document.getElementById('diarization-confirmation') as HTMLElement;
const seedCache = (enabled: boolean) => {
	cachedEntry = { url: activeUrl, title: 'Edited title', completed_at: '', task_id: 'cached-task',
		markdown: `# Saved heading\n\nEdited notes.\n\n[00:00:01] Old text.${enabled ? '————Speaker1' : ''}`,
		IsDiarization: enabled, cache_version: `cached-task:${Number(enabled)}` };
};
async function open(): Promise<void> {
	const { initializeVideoPopupIfNeeded, markOriginalPopupReady } = await import('./popup');
	(document.getElementById('note-content-field') as HTMLTextAreaElement).value =
		`# A video\n\nOriginal description\n\n## Transcript\n\n${typeof originalTranscript === 'string' ? originalTranscript : ''}`;
	markOriginalPopupReady();
	await initializeVideoPopupIfNeeded(activeUrl, async () => {
		originalExtractionCalls += 1;
		return { title: 'A video', author: 'Channel', description: 'Description',
			extractedContent: { transcript: originalTranscript } } as any;
	});
}

describe('Video integration in the upstream popup', () => {
	it('starts with saving disabled and no progress before status is known', () => {
		expect(document.querySelector('.clipper')?.hasAttribute('inert')).toBe(true);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(true);
		expect((document.getElementById('transcription-progress') as HTMLElement).hidden).toBe(true);
	});

	it('keeps the editor inert while an existing task is being resolved', async () => {
		delayedStatusCall = 1;
		const opening = open();
		await vi.waitFor(() => expect(resolveDelayedStatus).not.toBeNull());
		expect(document.querySelector('.clipper')?.hasAttribute('inert')).toBe(true);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(true);
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'TRANSCRIBING', progress: 0.42, message: '', error: null, result: null };
		resolveDelayedStatus!({ task: current });
		await opening;
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).hidden).toBe(true);
		expect((document.getElementById('progress') as HTMLProgressElement).value).toBe(0.42);
	});

	it.each(['DOWNLOADING', 'TRANSCRIBING', 'DIARIZING'])('reopens during %s without waiting for extraction or cache', async state => {
		const extract = vi.fn(() => new Promise<never>(() => {}));
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state, progress: 0.42, message: '', error: null, result: null };
		for (const progress of [0.42, 0.46, 0.51]) {
			current.progress = progress;
			vi.resetModules();
			const { initializeVideoPopupIfNeeded } = await import('./popup');
			await initializeVideoPopupIfNeeded(activeUrl, extract);
			expect((document.getElementById('progress') as HTMLProgressElement).value).toBe(progress);
			expect((document.getElementById('cancel') as HTMLButtonElement).hidden).toBe(false);
			window.dispatchEvent(new Event('pagehide'));
		}
		expect(extract).not.toHaveBeenCalled();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_TASK_STATUS', 'GET_TASK_STATUS']);
	});

	it('drops an in-flight poll response after closing the popup', async () => {
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'DIARIZING', progress: 0.9, message: '', error: null, result: null };
		delayedStatusCall = 2;
		await open();
		await vi.waitFor(() => expect(resolveDelayedStatus).not.toBeNull(), { timeout: 1500 });
		window.dispatchEvent(new Event('pagehide'));
		resolveDelayedStatus!({ task: { ...current, state: 'COMPLETED', progress: 1 } });
		await new Promise(resolve => setTimeout(resolve, 650));
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_TASK_STATUS']);
	});

	it.each([1, 2])('recovers an IPC timeout on status call %s with one observer', async failedCall => {
		timedOutStatusCall = failedCall;
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'DIARIZING', progress: 0.9, message: '', error: null, result: null };
		await open();
		await vi.waitFor(() => expect(document.getElementById('error')?.textContent).toContain('IPC_RESPONSE_TIMEOUT'), { timeout: 1500 });
		current.progress = 0.92;
		await vi.waitFor(() => expect((document.getElementById('progress') as HTMLProgressElement).value).toBe(0.92), { timeout: 1500 });
		expect((document.getElementById('error') as HTMLElement).hidden).toBe(true);
		expect(calls).toEqual(Array(failedCall + 1).fill('GET_TASK_STATUS'));
	});

	it.each(['FAILED', 'CANCELLED'])('recovers a %s task that stopped while closed without submitting again', async state => {
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state, progress: 0.9, message: '', result: null, error: state === 'FAILED'
				? { code: 'DIARIZATION_FAILED', message: '', retryable: false } : null };
		await open();
		expect(editor().hidden).toBe(false);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		expect((document.getElementById(state === 'FAILED' ? 'error' : 'cancelled-status') as HTMLElement).hidden).toBe(false);
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect(document.getElementById('confirmation-title')?.textContent).toBe('Run transcription again?');
		click('yes');
		await vi.waitFor(() => expect(calls.filter(command => command === 'START_TRANSCRIPTION')).toHaveLength(1));
	});

	it.each([['en', 'Cancel'], ['zh-CN', '取消']])('shows progress in the editor and restores content on cancellation (%s)', async (language, cancelLabel) => {
		backendUiLanguage = language as 'en' | 'zh-CN';
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'TRANSCRIBING', progress: 0.42, message: '', error: null, result: null };
		await open();
		const editor = document.getElementById('note-content-field') as HTMLTextAreaElement;
		const progress = document.getElementById('progress') as HTMLProgressElement;
		const cancel = document.getElementById('cancel') as HTMLButtonElement;
		const save = document.getElementById('clip-btn') as HTMLButtonElement;
		expect(editor.hidden).toBe(true);
		expect(editor.value).toContain('Original description');
		expect(document.getElementById('transcription-progress')?.parentElement?.id).toBe('note-content-container');
		expect(progress.hidden).toBe(false);
		expect(progress.value).toBe(0.42);
		expect(save.disabled).toBe(true);
		expect(cancel.hidden).toBe(false);
		expect(cancel.textContent).toBe(cancelLabel);
		expect(document.getElementById('status')?.textContent).toContain(language === 'zh-CN' ? '正在转录音频' : 'Transcribing audio');
		expect(save.nextElementSibling).toBe(cancel);
		expect(document.querySelectorAll('#progress, #cancel')).toHaveLength(2);
		click('cancel');
		await vi.waitFor(() => expect(editor.hidden).toBe(false));
		expect(editor.value).toContain('Original description');
		expect(progress.hidden).toBe(true);
		expect(save.disabled).toBe(false);
		expect(cancel.hidden).toBe(true);
		expect(calls).toContain('CANCEL_TASK');
	});

	it('restores the editor and save button after a failed transcription', async () => {
		current = { task_id: 'failed', kind: 'transcription', source_url: activeUrl,
			state: 'TRANSCRIBING', progress: 0.5, message: '', error: null, result: null };
		await open();
		current = { ...current, state: 'FAILED', error: { code: 'TRANSCRIPTION_FAILED', message: 'Failed', retryable: false } };
		await vi.waitFor(() => expect((document.getElementById('error') as HTMLElement).hidden).toBe(false), { timeout: 2000 });
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).hidden).toBe(false);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		expect((document.getElementById('cancel') as HTMLButtonElement).hidden).toBe(true);
		expect((document.getElementById('error') as HTMLElement).hidden).toBe(false);
	});

	it('keeps the original controls and uses only compact video status controls', async () => {
		await open();
		await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toContain('Completed'));
		expect(document.getElementById('template-select')).not.toBeNull();
		expect(document.getElementById('note-name-field')).not.toBeNull();
		expect(document.querySelector('.metadata-properties')).not.toBeNull();
		expect(document.getElementById('vault-select')).not.toBeNull();
		expect(document.getElementById('path-name-field')).not.toBeNull();
		expect(document.getElementById('clip-btn')?.textContent).toBe('Save Markdown');
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).hidden).toBe(false);
		expect((document.getElementById('cancel') as HTMLButtonElement).hidden).toBe(true);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		expect(document.getElementById('download-original')).toBeNull();
		expect(document.querySelectorAll('#popup-header .popup-actions > *').length).toBe(5);
	});

	it('queries status first and displays a cache hit without video inspection', async () => {
		cachedEntry = { url: activeUrl, title: '缓存标题', markdown: '# 缓存标题\n\n字幕内容。 🎬', completed_at: '2026-11-09T12:00:00Z', task_id: 'cached-task' };
		await open();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect((document.getElementById('note-name-field') as HTMLTextAreaElement).value).toBe('缓存标题');
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).value).toContain('字幕内容。 🎬');
		expect(calls).not.toContain('VIDEO_INSPECT');
	});

	it('lets ordinary pages use the original popup without waiting for native requests', async () => {
		activeUrl = 'https://example.com/article'; pageHasVideo = false;
		const { initializeVideoPopupIfNeeded } = await import('./popup');
		const started = performance.now();
		const result = initializeVideoPopupIfNeeded(activeUrl, async () => {
			originalExtractionCalls += 1;
			return null;
		});
		// No native request is needed for a non-video page.
		expect(performance.now() - started).toBeLessThan(100);
		await result;
		expect(calls).toEqual([]);
		expect(document.getElementById('videomind-controls')?.hasAttribute('hidden')).toBe(true);
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).hidden).toBe(false);
		expect((document.getElementById('transcription-progress') as HTMLElement).hidden).toBe(true);
		expect(document.getElementById('download-original')).toBeNull();
	});

	it('starts Whisper directly when the original YouTube extractor has no transcript', async () => {
		await open();
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		await vi.waitFor(() => expect((document.getElementById('note-content-field') as HTMLTextAreaElement).value).toContain('Spoken words'));
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata).toMatchObject({ author: 'Channel' });
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata).toMatchObject({ markdown: expect.stringContaining('Original description') });
	});

	it.each([
		['en', 'INVALID_URL', 'Enter a valid HTTP or HTTPS video URL.'],
		['zh-CN', 'VIDEO_DNS_RESOLUTION_FAILED', '无法解析视频服务器的域名。'],
		['ja', 'VIDEO_DNS_NON_PUBLIC', '動画の接続先にアクセス可能な公開 IP アドレスがありません。'],
	] as const)('shows the %s message for %s', async (language, code, message) => {
		backendUiLanguage = language;
		startError = { code, message: 'Backend message', retryable: false };
		await open();
		await vi.waitFor(() => expect(document.getElementById('error')?.textContent).toBe(`${message} (${code})`));
	});

	it('does not mistake caption track metadata for extracted subtitle text', async () => {
		originalTranscript = { tracks: [{ language: 'en', url: 'https://example.com/caption' }] };
		await open();
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(calls).toContain('START_TRANSCRIPTION');
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(true);
	});

	it('does not show transcription progress while upstream subtitles are being extracted', async () => {
		let finishExtraction!: (content: any) => void;
		const extraction = new Promise<any>(resolve => { finishExtraction = resolve; });
		const { initializeVideoPopupIfNeeded, markOriginalPopupReady } = await import('./popup');
		markOriginalPopupReady();
		const opening = initializeVideoPopupIfNeeded(activeUrl, () => extraction);
		await vi.waitFor(() => expect(calls).toContain('GET_CACHED_MARKDOWN'));
		expect(calls[0]).toBe('GET_TASK_STATUS');
		expect((document.getElementById('progress') as HTMLProgressElement).hidden).toBe(true);
		expect(calls).not.toContain('VIDEO_INSPECT');
		finishExtraction({ extractedContent: { transcript: '**0:01** · Caption text' } });
		await opening;
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(false);
	});

	it('waits for a successful upstream extraction before treating a missing transcript as absent', async () => {
		let finishExtraction!: (content: any) => void;
		const extraction = new Promise<any>(resolve => { finishExtraction = resolve; });
		const { initializeVideoPopupIfNeeded, markOriginalPopupReady } = await import('./popup');
		markOriginalPopupReady();
		const opening = initializeVideoPopupIfNeeded(activeUrl, () => extraction);
		await vi.waitFor(() => expect(calls).toContain('GET_CACHED_MARKDOWN'));
		expect(calls[0]).toBe('GET_TASK_STATUS');
		expect(calls).not.toContain('START_TRANSCRIPTION');
		finishExtraction({ title: 'Video', extractedContent: {} });
		await opening;
		expect(calls).toContain('START_TRANSCRIPTION');
	});

	it.each(['manual', 'automatic'])('uses the original %s transcript to confirm Whisper without inspection', async _kind => {
		originalTranscript = '**0:01** · Spoken subtitle text';
		await open();
		await vi.waitFor(() => expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(false));
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(calls).not.toContain('START_TRANSCRIPTION');
		click('no');
		expect(calls).not.toContain('START_TRANSCRIPTION');
	});

	it('runs the existing audio and Whisper task after Yes', async () => {
		originalTranscript = '**0:01** · Spoken subtitle text';
		await open();
		click('yes');
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		expect(calls).not.toContain('VIDEO_INSPECT');
		const preserved = String((requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata as Record<string, unknown>).markdown);
		expect(preserved).toContain('Original description');
		expect(preserved).not.toContain('Spoken subtitle text');
	});

	it('reuses upstream transcript on other video sites without inspection', async () => {
		activeUrl = 'https://vimeo.com/12345';
		originalTranscript = '**0:01** · Caption text';
		await open();
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(originalExtractionCalls).toBe(1);
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(false);
		expect((document.getElementById('progress') as HTMLProgressElement).hidden).toBe(true);
	});

	it('does not start Whisper when upstream extraction fails', async () => {
		const { initializeVideoPopupIfNeeded, markOriginalPopupReady } = await import('./popup');
		markOriginalPopupReady(false);
		await initializeVideoPopupIfNeeded(activeUrl, async () => null);
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(true);
	});

	it('persists edited Markdown and title while preserving Unicode', async () => {
		cachedEntry = { url: activeUrl, title: 'Cached', markdown: '# Cached', completed_at: '2026-11-09T12:00:00Z', task_id: 'cached-task' };
		await open();
		const title = document.getElementById('note-name-field') as HTMLTextAreaElement;
		const content = document.getElementById('note-content-field') as HTMLTextAreaElement;
		title.value = '日本語の題名'; title.dispatchEvent(new Event('input', { bubbles: true }));
		content.value = '# 日本語の題名\n\n中文、English、にほんご 🌏'; content.dispatchEvent(new Event('input', { bubbles: true }));
		await vi.waitFor(() => expect(requests.some(r => r.type === 'UPDATE_CACHED_MARKDOWN' && String(r.payload.markdown).includes('🌏'))).toBe(true));
		expect(requests.some(r => r.type === 'UPDATE_CACHED_MARKDOWN' && r.payload.title === '日本語の題名')).toBe(true);
		await open();
		expect(editor().value).toBe('# 日本語の題名\n\n中文、English、にほんご 🌏');
	});

	it('sends pending edits when the popup closes before the debounce fires', async () => {
		seedCache(false);
		await open();
		editor().value = 'Typed just before closing.';
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		window.dispatchEvent(new Event('pagehide'));
		expect(cachedEntry?.markdown).toBe('Typed just before closing.');
		await open();
		expect(editor().value).toBe('Typed just before closing.');
	});

	it.each([false, true])('keeps the edited clip and its generation setting after choosing Keep (%s)', async enabled => {
		seedCache(enabled);
		isDiarization = !enabled;
		await open();
		expect(diarizationPrompt().hidden).toBe(false);
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(true);
		const body = cachedEntry?.markdown;
		expect(editor().value).toBe(body);
		click('keep-speakers');
		expect(diarizationPrompt().hidden).toBe(true);
		expect(editor().value).toBe(body);
		expect(cachedEntry?.IsDiarization).toBe(enabled);
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
	});

	it.each([false, true])('removes only generated labels or keeps the text on a safe removal error (%s)', async fail => {
		seedCache(true);
		removalFails = fail;
		await open();
		editor().value += '\nSpeaker1: My note.';
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		click('change-speakers');
		await vi.waitFor(() => expect(editor().readOnly).toBe(false));
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN', 'UPDATE_CACHED_MARKDOWN', 'REMOVE_CACHED_SPEAKERS']);
		expect(editor().value).toContain('Speaker1: My note.');
		expect(editor().value.includes('Old text.————Speaker1')).toBe(fail);
		expect(cachedEntry?.IsDiarization).toBe(fail);
		expect((document.getElementById('error') as HTMLElement).hidden).toBe(!fail);
	});

	it('reprocesses using original page content and shows the new cache without asking about subtitles', async () => {
		seedCache(false);
		isDiarization = true;
		originalTranscript = '**0:01** · Upstream caption text';
		await open();
		click('change-speakers');
		await vi.waitFor(() => expect(editor().value).toContain('Spoken words.————Speaker1'));
		const start = requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload;
		expect(start?.replace_cache_version).toBe('cached-task:0');
		expect(start?.metadata).toMatchObject({ markdown: expect.stringContaining('Original description') });
		expect(start?.metadata).toMatchObject({ markdown: expect.not.stringContaining('Upstream caption text') });
		expect(start?.metadata).toMatchObject({ markdown: expect.not.stringContaining('Edited notes') });
		expect(cachedEntry?.IsDiarization).toBe(true);
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(true);
		expect(diarizationPrompt().hidden).toBe(true);
	});

	it.each(['FAILED', 'CANCELLED', 'COMPLETED'])('recovers a reprocess after closing the popup (%s)', async outcome => {
		seedCache(false);
		const oldText = cachedEntry?.markdown;
		isDiarization = true;
		processingOnStart = true;
		await open();
		click('change-speakers');
		await vi.waitFor(() => expect(editor().hidden).toBe(true));
		window.dispatchEvent(new Event('pagehide'));

		vi.resetModules();
		document.documentElement.innerHTML = markup.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
		await open();
		expect(editor().hidden).toBe(true);
		expect(editor().value).not.toBe(oldText);
		if (outcome === 'CANCELLED') click('cancel');
		else if (outcome === 'FAILED') current = { ...current!, state: outcome,
			error: { code: 'DIARIZATION_FAILED', message: '', retryable: true } };
		else {
			current = { ...current!, state: outcome };
			cachedEntry = { ...cachedEntry!, markdown: 'Newly cached text', IsDiarization: true, cache_version: 'transcript:1' };
		}
		await vi.waitFor(() => expect(editor().hidden).toBe(false), { timeout: 2000 });
		expect(editor().value).toBe(outcome === 'COMPLETED' ? 'Newly cached text' : oldText);
	});

	it('does not let an old task error replace a successful cache hit', async () => {
		cachedEntry = { url: activeUrl, title: 'Cached', markdown: '# Cached', completed_at: '2026-11-09T12:00:00Z', task_id: 'cached-task' };
		current = { task_id: 'old-failure', kind: 'transcription', source_url: activeUrl, state: 'FAILED', progress: 0,
			message: '', error: { code: 'TRANSCRIPTION_FAILED', message: 'Old error', retryable: false }, result: null };
		await open();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect((document.getElementById('error') as HTMLElement).hidden).toBe(true);
		expect(document.getElementById('status')?.textContent).toContain('Completed');
	});
});
