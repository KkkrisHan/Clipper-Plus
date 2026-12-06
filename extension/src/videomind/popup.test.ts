// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compile } from 'sass';
import type { MarkdownEntry, OriginalSubtitle, Task } from './protocol';

vi.mock('../utils/i18n', () => ({ translatePage: async () => {}, setupLanguageAndDirection: async () => {} }));
vi.mock('../utils/browser-detection', () => ({ addBrowserClassToHtml: async () => {} }));

const markup = readFileSync(resolve('src/popup.html'), 'utf8');
const videoStyles = compile(resolve('src/videomind.scss')).css;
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
let startCalls: number;
let beforeStartReply: (() => Promise<void>) | null;
let removalFails: boolean;
let cacheLookupFails: boolean;
let beforeCacheReply: (() => void) | null;
let selectedUiLanguage: string | undefined;
let backendUiLanguage: 'en' | 'zh-CN' | 'ja';
let originalTranscript: unknown;
let originalContent: string;
let originalSubtitles: OriginalSubtitle[] | undefined;
let originalExtractionCalls: number;

beforeEach(async () => {
	vi.resetModules();
	document.documentElement.innerHTML = markup.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
	calls = []; requests = []; current = null; cachedEntry = null; cacheLookupFails = false; selectedUiLanguage = undefined; backendUiLanguage = 'en';
	isDiarization = false; processingOnStart = false; removalFails = false; startError = null;
	startCalls = 0; beforeStartReply = null; beforeCacheReply = null;
	statusCalls = 0; delayedStatusCall = null; timedOutStatusCall = null; resolveDelayedStatus = null;
	activeUrl = 'https://youtube.com/watch?v=abc'; pageHasVideo = true;
	originalTranscript = ''; originalExtractionCalls = 0;
	originalContent = ''; originalSubtitles = undefined;
	vi.stubGlobal('chrome', {
		tabs: { query: async () => [{ id: 7, url: activeUrl, title: 'A video' }] },
		i18n: { getUILanguage: () => backendUiLanguage },
		scripting: { executeScript: async () => [{ result: { video: pageHasVideo } }] },
		storage: { local: { set: async (value: any) => { selectedUiLanguage = value.language; } } },
		runtime: { sendMessage: async ({ request: req }: any) => {
			calls.push(req.type); requests.push({ type: req.type, payload: req.payload || {} });
			let data: any = {};
			if (req.type === 'GET_CACHED_MARKDOWN') {
				beforeCacheReply?.();
				if (cacheLookupFails) return { id: req.id, status: 'error', error: { code: 'CACHE_READ_FAILED', message: 'Could not read saved Markdown.', retryable: true } };
				const active = current && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(current.state);
				data = { entry: cachedEntry, language: backendUiLanguage, IsDiarization: isDiarization,
					active_task: active && current?.source_url === req.payload.url ? current : null,
					current_task_id: current?.task_id ?? null };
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
			const subtitleProcessing = req.type === 'START_SUBTITLE_PROCESSING';
			const startProcessing = subtitleProcessing || req.type === 'START_TRANSCRIPTION';
			if (startProcessing) {
				const taskId = ++startCalls === 1 ? 'transcript' : `transcript-${startCalls}`;
				await beforeStartReply?.();
				if (startError?.code === 'INVALID_URL' || startError?.code === 'INVALID_REQUEST') {
					return { id: req.id, status: 'error', error: startError };
				}
				const label = isDiarization ? '————Speaker1' : '';
				const markdown = subtitleProcessing
					? req.payload.metadata.markdown + (req.payload.original_markdown_has_subtitles ? '' : '\n\n## Transcript\n\n[00:00:01] Spoken words.\n')
					: `# Original\n\n[00:00:01] Spoken words.${label}`;
				const result = { markdown, title: 'A video', IsDiarization: isDiarization };
				current = { task_id: taskId, kind: 'transcription', source_url: req.payload.url,
					state: startError ? 'FAILED' : processingOnStart ? 'DIARIZING' : 'COMPLETED',
					progress: startError ? 0 : processingOnStart ? .9 : 1,
					message: '', error: startError, result: processingOnStart || startError ? null : result,
					...(startError ? { failed_at_ms: performance.timeOrigin + performance.now() } : {}) };
				if (!processingOnStart && !startError) cachedEntry = { ...result, url: req.payload.url, completed_at: '', task_id: taskId,
					cache_version: `${taskId}:${Number(isDiarization)}` };
				data = { task_id: taskId };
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
			if (req.type === 'RESOLVE_SUBTITLE_ALIGNMENT' && current) {
				current = { ...current, state: req.payload.use_whisper ? 'TRANSCRIBING' : 'COMPLETED', progress: .63 };
				if (!req.payload.use_whisper) {
					cachedEntry = { url: activeUrl, markdown: editor().value, title: 'A video',
						IsDiarization: false, completed_at: '', task_id: current.task_id };
				}
				data = { task: current };
			}
			return { id: req.id, status: startProcessing ? 'accepted' : 'ok', data };
		} },
	});
	await import('./popup');
});
afterEach(() => window.dispatchEvent(new Event('pagehide')));

const click = (id: string) => (document.getElementById(id) as HTMLButtonElement).click();
const editor = () => document.getElementById('note-content-field') as HTMLTextAreaElement;
const errorAlert = () => document.getElementById('error') as HTMLElement;
const diarizationPrompt = () => document.getElementById('diarization-confirmation') as HTMLElement;
const botError = { code: 'VIDEO_BOT_VERIFICATION_REQUIRED', message: 'Raw failure', retryable: false };

function close(): void {
	window.dispatchEvent(new Event('pagehide'));
	vi.resetModules();
	document.documentElement.innerHTML = markup.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
}
function installPropertyFormFixture(): void {
	const style = document.createElement('style');
	style.textContent = videoStyles;
	document.head.append(style);
	document.querySelector('.metadata-properties')!.innerHTML = '<div class="metadata-property"><input id="review-status"></div>';
}

function propertyFormIsHidden(): boolean {
	return Array.from(document.querySelectorAll('.metadata-properties-header, .metadata-properties'))
		.every(element => getComputedStyle(element).display === 'none');
}

const seedCache = (enabled: boolean) => {
	cachedEntry = { url: activeUrl, title: 'Edited title', completed_at: '', task_id: 'cached-task',
		markdown: `# Saved heading\n\nEdited notes.\n\n[00:00:01] Old text.${enabled ? '————Speaker1' : ''}`,
		IsDiarization: enabled, cache_version: `cached-task:${Number(enabled)}` };
};
async function open(clipping?: string, readOriginalNote?: () => Promise<string>): Promise<void> {
	const { initializeVideoPopupIfNeeded, markOriginalPopupReady } = await import('./popup');
	(document.getElementById('note-content-field') as HTMLTextAreaElement).value =
		clipping ?? `# A video\n\nOriginal description\n\n## Transcript\n\n${typeof originalTranscript === 'string' ? originalTranscript : ''}`;
	markOriginalPopupReady();
	await initializeVideoPopupIfNeeded(activeUrl, async () => {
		originalExtractionCalls += 1;
		return { title: 'A video', author: 'Channel', description: 'Description',
			content: originalContent, originalSubtitles, extractedContent: { transcript: originalTranscript } } as any;
	}, undefined, readOriginalNote);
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
			state, progress: 0.9, message: '', result: null, failed_at_ms: performance.timeOrigin - 10, error: state === 'FAILED'
				? { code: 'DIARIZATION_FAILED', message: '', retryable: false } : null };
		await open();
		expect(editor().hidden).toBe(false);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		expect(errorAlert().hidden).toBe(true);
		expect(errorAlert().textContent).toBe('');
		expect((document.getElementById('cancelled-status') as HTMLElement).hidden).toBe(state !== 'CANCELLED');
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect(document.getElementById('confirmation-title')?.textContent).toBe('Run transcription again?');
		click('yes');
		await vi.waitFor(() => expect(calls.filter(command => command === 'START_TRANSCRIPTION')).toHaveLength(1));
	});

	it('forgets a displayed error across popup sessions and restores the restart interaction', async () => {
		startError = botError;
		await open();
		expect(errorAlert().hidden).toBe(false);
		expect(errorAlert().textContent).toContain(botError.code);
		close();

		const newOrigin = performance.timeOrigin + performance.now() + 1;
		const origin = vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(newOrigin);
		try {
			await open();
			expect(errorAlert().hidden).toBe(true);
			expect(errorAlert().textContent).toBe('');
			expect(document.getElementById('status')?.textContent).toBe('Ready');
			expect(document.getElementById('confirmation')?.hidden).toBe(false);
			expect(startCalls).toBe(1);
			startError = null;
			click('yes');
			await vi.waitFor(() => expect(editor().value).toContain('Spoken words.'));
		} finally {
			origin.mockRestore();
		}
	});

	it('shows a failure after reopening while the original task is still running', async () => {
		processingOnStart = true;
		await open();
		close();
		await open();
		expect((document.getElementById('progress') as HTMLProgressElement).value).toBe(.9);
		expect(errorAlert().hidden).toBe(true);
		current = { ...current!, state: 'FAILED', error: botError };
		await vi.waitFor(() => expect(errorAlert().textContent).toContain(botError.code), { timeout: 1500 });
		expect(errorAlert().hidden).toBe(false);
		await vi.waitFor(() => expect(document.getElementById('confirmation')?.hidden).toBe(false));
	});

	it('shows a failure from the current session even in the first status response', async () => {
		current = { task_id: 'failed-while-opening', kind: 'transcription', source_url: activeUrl,
			state: 'FAILED', progress: .6, message: '', error: botError, result: null,
			failed_at_ms: performance.timeOrigin + performance.now() };
		await open();
		expect(errorAlert().hidden).toBe(false);
		expect(errorAlert().textContent).toContain(botError.code);
		expect(startCalls).toBe(0);
	});

	it.each([false, true])('lets users retry a known failure when cache lookup fails (live: %s)', async live => {
		current = { task_id: 'known-failure', kind: 'transcription', source_url: activeUrl,
			state: 'FAILED', progress: .6, message: '', error: botError, result: null,
			failed_at_ms: performance.timeOrigin + (live ? performance.now() : -1) };
		cacheLookupFails = true;
		await open();
		expect(document.getElementById('confirmation')?.hidden).toBe(false);
		expect(errorAlert().textContent).toContain(live ? botError.code : 'CACHE_READ_FAILED');
		if (!live) expect(errorAlert().textContent).not.toContain(botError.code);
		expect(startCalls).toBe(0);

		cacheLookupFails = false;
		click('yes');
		expect(errorAlert().hidden).toBe(true);
		await vi.waitFor(() => expect(editor().value).toContain('Spoken words.'));
	});

	it.each([false, true])('ignores a failed snapshot when cache returns a newer result (resumed: %s)', async resumed => {
		const failedAt = performance.timeOrigin + performance.now();
		const failed: Task = { task_id: 'failed-task', kind: 'transcription', source_url: activeUrl,
			state: 'FAILED', progress: .6, message: '', error: botError, result: null, failed_at_ms: failedAt };
		beforeCacheReply = () => {
			current = { ...failed, task_id: 'newer-task', state: 'COMPLETED', error: null, progress: 1 };
			seedCache(false);
			cachedEntry = { ...cachedEntry!, task_id: current.task_id,
				completed_at: new Date(Math.floor(failedAt / 1000) * 1000).toISOString() };
		};
		current = resumed ? { ...failed, state: 'DOWNLOADING', error: null } : failed;
		await open();
		if (resumed) current = failed;
		await vi.waitFor(() => expect(editor().value).toContain('Saved heading'), { timeout: 1500 });
		expect(errorAlert().hidden).toBe(true);
		expect(errorAlert().textContent).toBe('');
		expect(document.getElementById('status')?.textContent).toBe('Completed');
	});

	it('shows a current reprocess failure alongside the older saved result', async () => {
		seedCache(false);
		current = { task_id: 'failed-reprocess', kind: 'transcription', source_url: activeUrl,
			state: 'FAILED', progress: .6, message: '', error: botError, result: null,
			failed_at_ms: performance.timeOrigin + performance.now() };
		await open();
		expect(editor().value).toContain('Saved heading');
		expect(errorAlert().textContent).toContain(botError.code);
		expect(errorAlert().hidden).toBe(false);
	});

	it('clears the current failure before retry returns and can recover from an immediate start failure', async () => {
		startError = botError;
		await open();
		expect(errorAlert().textContent).toContain(botError.code);

		let finishStart!: () => void;
		beforeStartReply = () => new Promise<void>(resolve => { finishStart = resolve; });
		startError = { code: 'INVALID_URL', message: 'Start rejected', retryable: false };
		click('yes');
		expect(errorAlert().hidden).toBe(true);
		expect(errorAlert().textContent).toBe('');
		expect(document.getElementById('status')?.textContent).toBe('Queued');
		expect(startCalls).toBe(2);
		finishStart();
		await vi.waitFor(() => expect(errorAlert().textContent).toBe('Enter a valid HTTP or HTTPS video URL. (INVALID_URL)'));
		expect(errorAlert().hidden).toBe(false);
		expect(document.getElementById('confirmation')?.hidden).toBe(false);

		startError = null;
		beforeStartReply = null;
		click('yes');
		await vi.waitFor(() => expect(editor().value).toContain('Spoken words.'));
		expect(errorAlert().hidden).toBe(true);
		expect(errorAlert().textContent).toBe('');
		expect(document.getElementById('status')?.textContent).toBe('Completed');
	});

	it('ignores a previous task failure in a status reply while the retry is progressing', async () => {
		startError = botError;
		await open();
		const firstTask = current;
		processingOnStart = true;
		startError = null;
		click('yes');
		const progress = document.getElementById('progress') as HTMLProgressElement;
		await vi.waitFor(() => expect(progress.value).toBe(.9));
		delayedStatusCall = statusCalls + 1;
		await vi.waitFor(() => expect(resolveDelayedStatus).not.toBeNull(), { timeout: 1500 });
		expect(requests[requests.length - 1].payload.task_id).toBe('transcript-2');
		resolveDelayedStatus!({ task: firstTask });
		current = { ...current!, progress: .92 };
		await vi.waitFor(() => expect(progress.value).toBe(.92), { timeout: 1500 });
		expect(progress.hidden).toBe(false);
		expect(errorAlert().hidden).toBe(true);
		expect(errorAlert().textContent).toBe('');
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
		['en', 'VIDEO_BOT_VERIFICATION_REQUIRED', 'The video platform requires human verification. The video is temporarily unavailable.'],
		['zh-CN', 'VIDEO_BOT_VERIFICATION_REQUIRED', '视频平台要求进行真人验证，暂时无法获取视频。'],
		['ja', 'VIDEO_BOT_VERIFICATION_REQUIRED', '動画プラットフォームで本人確認が求められているため、現在動画を取得できません。'],
		['en', 'VIDEO_RATE_LIMITED', 'The video platform is rate limiting requests. Please try again later.'],
		['zh-CN', 'VIDEO_AUTHENTICATION_REQUIRED', '此视频需要登录后才能访问。'],
		['ja', 'VIDEO_ACCESS_DENIED', 'この動画にアクセスする権限がありません。'],
		['en', 'VIDEO_DOWNLOAD_FAILED', 'Failed to download the video.'],
		['zh-CN', 'VIDEO_DOWNLOAD_INCOMPLETE', '视频下载不完整。'],
		['ja', 'PROCESSING_FAILED', '動画の処理に失敗しました。'],
	] as const)('shows the %s message for %s', async (language, code, message) => {
		backendUiLanguage = language;
		startError = { code, message: 'Raw backend message with sensitive data', retryable: false };
		await open();
		await vi.waitFor(() => expect(errorAlert().textContent).toBe(`${message} (${code})`));
		expect(errorAlert().hidden).toBe(false);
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
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		expect(calls).not.toContain('START_TRANSCRIPTION');
		expect(requests.find(r => r.type === 'START_SUBTITLE_PROCESSING')?.payload.original_subtitles)
			.toEqual([{ start: 1, text: 'Spoken subtitle text' }]);
	});

	it('uses source cue intervals and keeps progress visible during original-subtitle diarization', async () => {
		isDiarization = true;
		processingOnStart = true;
		originalSubtitles = [{ start: 1.23, end: 2.56, text: 'First cue.' }];
		await open();
		click('no');
		click('no');
		await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toContain('Identifying speakers'));
		const starts = requests.filter(r => r.type === 'START_SUBTITLE_PROCESSING');
		expect(starts).toHaveLength(1);
		expect(starts[0].payload.original_subtitles).toEqual(originalSubtitles);
		expect(starts[0].payload.original_markdown_has_subtitles).toBe(false);
		expect((document.getElementById('progress') as HTMLProgressElement).hidden).toBe(false);
		expect(editor().hidden).toBe(true);
	});

	it.each([
		['en', 'cannot be reliably aligned', 'Yes, transcribe'],
		['zh-CN', '无法可靠地与说话人区间对齐', '是，转录音频'],
		['ja', '話者の区間に正確に対応させられません', 'はい、文字起こし'],
	])('restores the localized subtitle decision in the progress area (%s)', async (language, prompt, yesLabel) => {
		backendUiLanguage = language as typeof backendUiLanguage;
		current = { task_id: 'waiting', kind: 'transcription', source_url: activeUrl,
			state: 'WAITING_FOR_SUBTITLE_DECISION', progress: .5, message: '', error: null, result: null };
		await open();
		expect(originalExtractionCalls).toBe(0);
		expect(calls).toEqual(['GET_TASK_STATUS']);
		const confirmation = document.getElementById('confirmation')!;
		expect(confirmation.hidden).toBe(false);
		expect(confirmation.parentElement?.id).toBe('transcription-progress');
		expect(confirmation.textContent).toContain(prompt);
		expect(document.getElementById('yes')?.textContent).toContain(yesLabel);
		expect(editor().hidden).toBe(true);
		expect((document.getElementById('progress') as HTMLProgressElement).hidden).toBe(true);
		click('yes');
		click('no');
		await vi.waitFor(() => expect((document.getElementById('progress') as HTMLProgressElement).value).toBe(.63));
		expect((document.getElementById('progress') as HTMLProgressElement).hidden).toBe(false);
		expect(confirmation.hidden).toBe(true);
		expect(requests.filter(({ type }) => type === 'RESOLVE_SUBTITLE_ALIGNMENT')).toEqual([
			{ type: 'RESOLVE_SUBTITLE_ALIGNMENT', payload: { task_id: 'waiting', use_whisper: true } },
		]);
	});

	it('preserves the note after resolving No on the existing job', async () => {
		current = { task_id: 'waiting', kind: 'transcription', source_url: activeUrl,
			state: 'WAITING_FOR_SUBTITLE_DECISION', progress: .5, message: '', error: null, result: null };
		await open('---\nreview: original\n---\nUser note and original subtitles.');
		const original = editor().value;
		click('no');
		await vi.waitFor(() => expect(editor().hidden).toBe(false), { timeout: 1500 });
		expect(editor().value).toBe(original);
		expect(calls).not.toContain('START_SUBTITLE_PROCESSING');
		expect(calls).not.toContain('START_TRANSCRIPTION');
		expect(requests.find(({ type }) => type === 'RESOLVE_SUBTITLE_ALIGNMENT')?.payload)
			.toEqual({ task_id: 'waiting', use_whisper: false });
	});

	it('sends the exact unedited transcript extent using Unicode code points', async () => {
		originalTranscript = '**0:01** · Caption 🗣️';
		const body = `🎬 My clipping\n\n> ${originalTranscript}\n\nMy edits after the quote.`;
		const wholeNote = `---\nsource: "🎙️"\n---\n${body}`;
		await open(body, async () => wholeNote);
		click('no');
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		const payload = requests.find(({ type }) => type === 'START_SUBTITLE_PROCESSING')?.payload;
		const [start, end] = payload?.original_markdown_subtitle_span as [number, number];
		expect(Array.from(wholeNote).slice(start, end).join('')).toBe(`> ${originalTranscript}`);
		expect(payload?.metadata).toMatchObject({ markdown: wholeNote });
	});

	it.each([false, true])('finds the untouched transcript inside nested Knap callouts (edited: %s)', async edited => {
		originalTranscript = '**0:01** · First caption.\n\n**0:03** · Second caption.';
		const { compileTemplate } = await import('../utils/template-compiler');
		const output = await compileTemplate(7, '# My note 🎬\n\n{{transcript|callout:("quote","Transcript")|callout:("note","Reading")}}\n\nExtra note.',
			{ transcript: originalTranscript }, activeUrl);
		const quoted = '> > **0:01** · First caption.\n> > \n> > **0:03** · Second caption.';
		expect(output).toContain(quoted);
		const yaml = '---\nreview: original\n---\n';
		await open(output, async () => yaml + editor().value);
		if (edited) editor().value = output.replace('First caption.', 'Edited caption.');
		click('no');
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		const payload = requests.find(({ type }) => type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.original_markdown_has_subtitles).toBe(true);
		const span = payload?.original_markdown_subtitle_span as [number, number] | undefined;
		if (edited) {
			expect(span).toBeUndefined();
		} else {
			const fullNote = Array.from(yaml + output);
			expect(fullNote.slice(...span!).join('')).toBe(quoted);
			expect(fullNote.slice(0, span![0]).join('')).toContain('> [!note] Reading');
			expect(fullNote.slice(span![1]).join('')).toContain('Extra note.');
		}
	});

	it.each(['Second caption.', 'Edited second caption.'])('preserves exact Defuddle clipping and chapter when using %s', async caption => {
		originalTranscript = '**0:00** · First caption.\n**0:02** · Second caption.';
		originalContent = '<p>Original description</p><div class="youtube transcript"><h2>Transcript</h2>' +
			'<h3>Unique chapter</h3>' +
			'<p class="transcript-segment"><strong><span class="timestamp" data-timestamp="0.31">0:00</span></strong> · First caption.</p>' +
			'<p class="transcript-segment"><strong><span class="timestamp" data-timestamp="2.6">0:02</span></strong> · Second caption.</p></div>';
		await open('Original description\n\n## Transcript\n\n### Unique chapter\n\n**0:00** · First caption.\n\n**0:02** · Second caption.');
		(document.getElementById('note-name-field') as HTMLTextAreaElement).value = 'Edited title';
		const edited = `Edited introduction\n\n## Transcript\n\n### Unique chapter\n\n**0:00** · First caption.\n\n**0:02** · ${caption}\n\nEdited ending`;
		editor().value = edited;
		click('no');
		await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toBe('Completed'));
		const start = requests.find(r => r.type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(start?.original_subtitles)
			.toEqual([{ start: 0.31, text: 'First caption.' }, { start: 2.6, text: 'Second caption.' }]);
		expect(start?.original_markdown_has_subtitles).toBe(true);
		expect(start?.metadata).toMatchObject({ title: 'Edited title', markdown: edited });
		expect(editor().value).toBe(edited);
	});

	it('keeps source cues available when the original template excludes the transcript', async () => {
		originalTranscript = '**0:01** · Original caption.';
		const page = '# Custom template\n\nDescription only.';
		await open(page);
		click('no');
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		const payload = requests.find(r => r.type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.original_markdown_has_subtitles).toBe(false);
		expect(payload?.metadata).toMatchObject({ markdown: page });
		expect(payload?.original_subtitles).toEqual([{ start: 1, text: 'Original caption.' }]);
	});

	it.each([true, false])('sends current export properties when original captions are embedded: %s', async embedded => {
		const { generateFrontmatter } = await import('../utils/shared');
		originalTranscript = '**0:01** · Original caption.';
		const docBody = '# Video title\n\nPage description' + (embedded ? `\n\n## Transcript\n\n${originalTranscript}` : '');
		const property = document.createElement('input');
		property.value = 'Before edit';
		const readOriginalNote = vi.fn(async () => generateFrontmatter([
			{ id: 'source', name: 'source', value: activeUrl },
			{ id: 'tags', name: 'tags', value: 'video, edited' },
			{ id: 'review', name: 'review status', value: property.value },
		], { tags: 'multitext' }) + editor().value);
		await open(docBody, readOriginalNote);
		property.value = 'Edited status';
		click('no');
		await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toBe('Completed'));
		const payload = requests.find(r => r.type === 'START_SUBTITLE_PROCESSING')?.payload;
		const originalNote = `---\nsource: "${activeUrl}"\ntags:\n  - "video"\n  - "edited"\n"review status": "Edited status"\n---\n${docBody}`;
		expect(readOriginalNote).toHaveBeenCalledOnce();
		expect(payload?.metadata).toMatchObject({ markdown: originalNote });
		expect(payload?.original_markdown_has_subtitles).toBe(embedded);
		expect(editor().value).toBe(originalNote + (embedded ? '' : '\n\n## Transcript\n\n[00:00:01] Spoken words.\n'));
	});

	it('preserves both original captions in a Knap quote callout, including editor changes', async () => {
		originalTranscript = '**0:01** · First caption.\n\n**0:03** · Second caption.';
		const { compileTemplate } = await import('../utils/template-compiler');
		const output = await compileTemplate(7, '# Video\n\n{{transcript|callout:("quote","Transcript")}}',
			{ transcript: originalTranscript }, activeUrl);
		expect(output).toContain('> [!quote] Transcript\n> **0:01** · First caption.\n> \n> **0:03** · Second caption.');
		await open(output);
		const edited = output.replace('Second caption.', 'Edited caption.');
		editor().value = edited;
		click('no');
		await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toBe('Completed'));
		const payload = requests.find(r => r.type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.original_markdown_has_subtitles).toBe(true);
		expect(payload?.original_subtitles).toEqual([{ start: 1, text: 'First caption.' }, { start: 3, text: 'Second caption.' }]);
		expect(editor().value).toBe(edited);
	});

	it.each([false, true])('uses the last rendered template when transcript inclusion becomes %s', async includesTranscript => {
		originalTranscript = '**0:01** · Original caption.';
		const template = '# Video title\n\nPage description';
		const templateWithSubtitles = `${template}\n\n## Transcript\n\n${originalTranscript}`;
		await open(includesTranscript ? template : templateWithSubtitles);
		const { recordOriginalTemplateMarkdown } = await import('./popup');
		editor().value = includesTranscript ? templateWithSubtitles : template;
		recordOriginalTemplateMarkdown(editor().value);
		const edited = includesTranscript ? editor().value.replace('Original caption.', 'Edited caption.') : `${template}\n\nEdited note`;
		editor().value = edited;
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		click('no');
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		const payload = requests.find(r => r.type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.original_markdown_has_subtitles).toBe(includesTranscript);
		expect(payload?.metadata).toMatchObject({ markdown: edited });
		expect(payload?.original_subtitles).toEqual([{ start: 1, text: 'Original caption.' }]);
	});

	it('keeps the original editor when a legacy hub rejects subtitle processing', async () => {
		originalTranscript = '**0:01** · Original caption.';
		startError = { code: 'INVALID_REQUEST', message: 'Unknown command or invalid payload.', retryable: false };
		await open();
		const content = editor().value;
		click('no');
		await vi.waitFor(() => expect(document.getElementById('error')?.textContent).toContain('INVALID_REQUEST'));
		expect(calls).toContain('START_SUBTITLE_PROCESSING');
		expect(calls).not.toContain('START_TRANSCRIPTION');
		expect(editor().value).toBe(content);
		expect(editor().hidden).toBe(false);
	});

	it('runs the existing audio and Whisper task after Yes', async () => {
		originalTranscript = '**0:01** · Spoken subtitle text';
		const readOriginalNote = vi.fn(async () => 'Exported original');
		await open(undefined, readOriginalNote);
		click('yes');
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload).not.toHaveProperty('original_subtitles');
		const preserved = String((requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata as Record<string, unknown>).markdown);
		expect(preserved).toContain('Original description');
		expect(preserved).not.toContain('Spoken subtitle text');
		expect(readOriginalNote).not.toHaveBeenCalled();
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

	it('locks upstream properties during original-note submission and restores them after a start error', async () => {
		originalTranscript = '**0:01** · Original caption.';
		startError = { code: 'INVALID_URL', message: 'Invalid URL', retryable: false };
		let finishExport!: (markdown: string) => void;
		const note = new Promise<string>(resolve => { finishExport = resolve; });
		installPropertyFormFixture();
		await open(undefined, () => note);
		expect(propertyFormIsHidden()).toBe(false);
		click('no');
		expect(propertyFormIsHidden()).toBe(true);
		expect(editor().readOnly).toBe(true);
		expect(calls).not.toContain('START_SUBTITLE_PROCESSING');
		finishExport(editor().value);
		await vi.waitFor(() => expect(document.getElementById('error')?.textContent).toContain('INVALID_URL'));
		expect(propertyFormIsHidden()).toBe(false);
		expect(editor().readOnly).toBe(false);
	});

	it('keeps cached YAML editable, saves it, and hides the upstream properties form after reopening', async () => {
		seedCache(false);
		cachedEntry!.markdown = '---\n"review status": "Before edit"\n---\n' + cachedEntry!.markdown;
		installPropertyFormFixture();
		await open();
		expect(propertyFormIsHidden()).toBe(true);
		expect(editor().readOnly).toBe(false);
		const edited = editor().value.replace('Before edit', 'Edited under YAML');
		editor().value = edited;
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		await vi.waitFor(() => expect(cachedEntry?.markdown).toBe(edited));
		expect(requests.find(request => request.type === 'UPDATE_CACHED_MARKDOWN')?.payload.markdown).toBe(edited);
		window.dispatchEvent(new Event('pagehide'));
		vi.resetModules();
		document.documentElement.innerHTML = markup.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
		installPropertyFormFixture();
		await open();
		expect(editor().dataset.clipperPlusMarkdown).toBe('true');
		expect(editor().value).toBe(edited);
		expect(editor().readOnly).toBe(false);
		expect(propertyFormIsHidden()).toBe(true);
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
