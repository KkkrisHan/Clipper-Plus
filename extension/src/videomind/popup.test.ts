// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compile } from 'sass';
import type { CachedResultEntry, MarkdownEntry, OriginalSubtitle, Task, TaskStage, VideoProperty } from './protocol';
import { setupPropertiesToggle } from '../utils/popup-properties';

vi.mock('../utils/i18n', () => ({ getEffectiveLanguage: async () => ({ code: selectedUiLanguage || backendUiLanguage }) }));
vi.mock('../utils/browser-detection', () => ({ addBrowserClassToHtml: async () => {} }));

const markup = readFileSync(resolve('src/popup.html'), 'utf8');
const videoStyles = compile(resolve('src/videomind.scss')).css;
const propertyStyles = compile(resolve('src/styles/properties.scss')).css;
let calls: string[];
let requests: Array<{ type: string; payload: Record<string, unknown> }>;
let current: Task | null;
let statusCalls: number;
let delayedStatusCall: number | null;
let timedOutStatusCall: number | null;
let resolveDelayedStatus: ((value: { task: Task | null }) => void) | null;
let activeUrl: string;
let cachedEntry: MarkdownEntry | null;
let structuredEntry: CachedResultEntry | null;
let failedSave: string | null;
let isDiarization: boolean;
let processingOnStart: boolean;
let startError: Task['error'];
let startCalls: number;
let beforeStartReply: (() => Promise<void>) | null;
let removalFails: boolean;
let cacheLookupFails: boolean;
let beforeCacheReply: (() => Promise<void>) | null;
let selectedUiLanguage: string | undefined;
let backendUiLanguage: 'en' | 'zh-CN' | 'ja';
let acquisition: 'absent' | 'failed' | 'unknown' | undefined;
let originalTranscript: unknown;
let originalContent: string;
let originalSubtitles: OriginalSubtitle[] | undefined;
let originalExtractionCalls: number;
const openWindow = vi.fn();
const reloadPopup = vi.fn();

beforeEach(async () => {
	vi.resetModules();
	document.documentElement.innerHTML = markup.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
	calls = []; requests = []; current = null; cachedEntry = null; structuredEntry = null; failedSave = null;
	cacheLookupFails = false; beforeCacheReply = null; selectedUiLanguage = undefined; backendUiLanguage = 'en';
	isDiarization = false; processingOnStart = false; removalFails = false; startError = null;
	startCalls = 0; beforeStartReply = null;
	statusCalls = 0; delayedStatusCall = null; timedOutStatusCall = null; resolveDelayedStatus = null;
	activeUrl = 'https://youtube.com/watch?v=abc';
	acquisition = 'absent'; originalTranscript = ''; originalExtractionCalls = 0;
	originalContent = ''; originalSubtitles = undefined;
	openWindow.mockReset();
	reloadPopup.mockReset();
	vi.stubGlobal('chrome', {
		tabs: { query: async (query: { url?: string }) => query.url ? [] : [{ id: 7, url: activeUrl, title: 'A video' }] },
		windows: { create: openWindow },
		i18n: { getUILanguage: () => backendUiLanguage },
		scripting: { executeScript: async ({ func }: { func: () => unknown }) => [{ result: func() }] },
		storage: { local: { set: async (value: any) => { selectedUiLanguage = value.language; } } },
		runtime: { getURL: (file: string) => `chrome-extension://clipper/${file}`, sendMessage: async ({ request: req }: any) => {
			calls.push(req.type); requests.push({ type: req.type, payload: req.payload || {} });
			let data: any = {};
			if (req.type === 'GET_CACHED_MARKDOWN') {
				await beforeCacheReply?.();
				if (cacheLookupFails) return { id: req.id, status: 'error', error: { code: 'CACHE_READ_FAILED', message: 'Could not read saved Markdown.', retryable: true } };
				const active = current && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(current.state);
				data = { entry: structuredEntry ?? legacyCacheResponse(), language: backendUiLanguage, IsDiarization: isDiarization,
					active_task: active && current?.source_url === req.payload.url ? current : null,
					source_task: !active && current?.source_url === req.payload.url ? current : null,
					current_task_id: current?.task_id ?? null };
			}
			if (req.type === 'GET_TASK_STATUS') {
				statusCalls += 1;
				if (statusCalls === timedOutStatusCall) return { id: req.id, status: 'error',
					error: { code: 'IPC_RESPONSE_TIMEOUT', message: 'Timed out.', retryable: true } };
				if (statusCalls === delayedStatusCall) return new Promise(resolve => {
					resolveDelayedStatus = value => resolve({ id: req.id, status: 'ok', data: value });
				});
				if (req.payload.task_id && req.payload.task_id !== current?.task_id) return { id: req.id, status: 'error',
					error: { code: 'TASK_NOT_FOUND', message: 'The task was replaced.', retryable: false } };
				data = { task: current, matches_source: current?.source_url === req.payload.url };
			}
			const subtitleProcessing = req.type === 'START_SUBTITLE_PROCESSING';
			const startProcessing = subtitleProcessing || req.type === 'START_TRANSCRIPTION';
			if (startProcessing) {
				const taskId = ++startCalls === 1 ? 'transcript' : `transcript-${startCalls}`;
				await beforeStartReply?.();
				if (startError?.code === 'VIDEO_CACHE_CHANGED' || startError?.code === 'TASK_BUSY' || startError?.code === 'INVALID_URL' || startError?.code === 'INVALID_REQUEST') {
					return { id: req.id, status: 'error', error: startError };
				}
				const label = isDiarization ? '————Speaker1' : '';
				const transcriptMarkdown = req.payload.metadata.original_transcript || '[00:00:01] Spoken words.\n';
				const markdown = subtitleProcessing
					? (transcriptMarkdown.startsWith('## Transcript\n') ? transcriptMarkdown : '## Transcript\n\n' + transcriptMarkdown)
					: `# Original\n\n[00:00:01] Spoken words.${label}`;
				const result = { markdown, title: 'A video', IsDiarization: isDiarization };
				const asksSubtitles = req.payload.restart && (!!originalTranscript || !!originalSubtitles?.length);
				current = { task_id: taskId, kind: 'transcription', source_url: req.payload.url,
					state: startError ? 'FAILED' : asksSubtitles ? 'WAITING_FOR_SUBTITLE_CHOICE' : processingOnStart ? 'DIARIZING' : 'COMPLETED',
					stages: startError || asksSubtitles ? [] : processingOnStart
						? [completedStage('download'), runningStage('diarization', 90)] : [],
					message: '', error: startError, result: processingOnStart || startError || asksSubtitles ? null : result,
					...(startError ? { failed_at_ms: performance.timeOrigin + performance.now() } : {}) };
				if (!processingOnStart && !startError && !asksSubtitles) cachedEntry = { ...result, url: req.payload.url, completed_at: '', task_id: taskId,
					cache_version: `${taskId}:${Number(isDiarization)}` };
				data = { task_id: taskId };
			}
			if (req.type === 'UPDATE_CACHED_MARKDOWN' && cachedEntry) {
				cachedEntry = { ...cachedEntry, markdown: req.payload.markdown, title: req.payload.title };
			}
			if (req.type === 'UPDATE_CACHED_RESULT' && structuredEntry) {
				const { patch, url, cache_version } = req.payload;
				if (url !== structuredEntry.url || cache_version !== structuredEntry.cache_version) throw new Error('Changed cache identity');
				if (failedSave && Object.prototype.hasOwnProperty.call(patch.properties ?? patch, failedSave)) return { id: req.id, status: 'error',
					error: { code: 'MARKDOWN_PERSISTENCE_FAILED', message: '', retryable: true } };
				structuredEntry.result = {
					properties: { ...structuredEntry.result.properties, ...patch.properties },
					content: patch.content ?? structuredEntry.result.content,
				};
			}
			if (req.type === 'REMOVE_CACHED_SPEAKERS' && cachedEntry) {
				if (removalFails) return { id: req.id, status: 'error',
					error: { code: 'SPEAKER_MARKERS_UNVERIFIABLE', message: '', retryable: false } };
				cachedEntry = { ...cachedEntry, markdown: cachedEntry.markdown.replace('Old text.————Speaker1', 'Old text.'),
					IsDiarization: false, cache_version: 'cached-task:0' };
				data = { entry: legacyCacheResponse() };
			}
			if (req.type === 'CANCEL_TASK' && current) {
				current = { ...current, state: 'CANCELLED', stages: [] };
				data = { task: current };
			}
			if (req.type === 'RESOLVE_SUBTITLE_ALIGNMENT' && current) {
				current = { ...current, state: req.payload.use_whisper ? 'TRANSCRIBING' : 'COMPLETED',
					stages: req.payload.use_whisper ? [...current.stages, runningStage('transcribe', 63)] : current.stages };
				if (!req.payload.use_whisper) {
					cachedEntry = { url: activeUrl, markdown: editor().value, title: 'A video',
						IsDiarization: false, completed_at: '', task_id: current.task_id };
				}
				data = { task: current };
			}
			if (req.type === 'RESOLVE_SUBTITLE_CHOICE' && current) {
				current = { ...current, state: 'DOWNLOADING', stages: [runningStage('download', 10)] };
				data = { task: current };
			}
			return { id: req.id, status: startProcessing ? 'accepted' : 'ok', data };
		} },
	});
	await import('./popup');
});
afterEach(() => window.dispatchEvent(new Event('pagehide')));

const runningStage = (name: TaskStage['name'], progress: number | null): TaskStage => ({
	name, status: 'running', mode: progress === null ? 'indeterminate' : 'determinate', progress,
});
const completedStage = (name: TaskStage['name']): TaskStage => ({
	name, status: 'completed', mode: 'determinate', progress: 100,
});
const progressList = () => document.getElementById('progress')!;
const progressRows = () => Array.from(progressList().querySelectorAll('[role="progressbar"]'));
const progressValue = () => progressRows().pop()?.getAttribute('aria-valuenow');
const click = (id: string) => (document.getElementById(id) as HTMLButtonElement).click();
const titleField = () => document.getElementById('note-name-field') as HTMLTextAreaElement;
const editor = () => document.getElementById('note-content-field') as HTMLTextAreaElement;
const propertyField = (key: VideoProperty) => document.getElementById(`video-property-${key}`) as HTMLTextAreaElement;
const propertiesToggle = () => document.querySelector<HTMLButtonElement>('.metadata-properties-header')!;
const propertyPanel = () => document.getElementById('popup-properties')!;
const edit = (field: HTMLTextAreaElement, value: string) => {
	field.value = value;
	field.dispatchEvent(new Event('input', { bubbles: true }));
};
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
	style.textContent = videoStyles + propertyStyles;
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

function seedResult(enabled = false): CachedResultEntry {
	return structuredEntry = { url: activeUrl, task_id: 'structured-task', completed_at: '',
		IsDiarization: enabled, cache_version: `structured-task:${Number(enabled)}`, result: {
			properties: {
				title: 'Recorded video', source: activeUrl, author: '[[Original author]]', published: '2026-07-03',
				created: '2026-12-06', description: 'Full description\n\nLine two', tags: 'clippings',
			},
			content: '## Transcript\n\n**0:00** · Original transcript.',
		} };
}

function legacyCacheResponse(): CachedResultEntry | null {
	if (!cachedEntry) return null;
	const { title, markdown, ...entry } = cachedEntry;
	return { ...entry, legacy_content: true, result: { content: markdown, properties: {
		title, source: entry.url, author: '', published: '', created: entry.completed_at.slice(0, 10), description: '', tags: '',
	} } };
}
async function open(clipping?: string): Promise<void> {
	const { initializeVideoPopupIfNeeded, markOriginalPopupReady, recordOriginalTemplateMarkdown } = await import('./popup');
	const { isVideoUrl, videoPreviewMarkdown } = await import('./video-input');
	const originalBody = clipping ?? `# A video\n\nOriginal description\n\n## Transcript\n\n${typeof originalTranscript === 'string' ? originalTranscript : ''}`;
	editor().value = isVideoUrl(activeUrl) ? videoPreviewMarkdown({
		content: originalContent, originalSubtitles, extractedContent: { transcript: originalTranscript },
	} as any, originalBody, activeUrl) : originalBody;
	// Retain the old template fixture only for tests exercising historical edited template spans.
	recordOriginalTemplateMarkdown(originalBody);
	markOriginalPopupReady();
	await initializeVideoPopupIfNeeded(activeUrl, async () => {
		originalExtractionCalls += 1;
		const extracted = originalSubtitles?.length || (typeof originalTranscript === 'string' && originalTranscript);
		return { ...(extracted ? { subtitleStatus: 'extracted', subtitleLanguage: 'en' }
			: acquisition ? { subtitleStatus: acquisition } : {}),
			title: 'A video', author: 'Channel', description: 'Description', published: '2026-07-03',
			content: originalContent, originalSubtitles, extractedContent: { transcript: originalTranscript } } as any;
	}, undefined, reloadPopup);
}

describe('Video integration in the upstream popup', () => {
	it('starts with saving disabled and no progress before status is known', () => {
		expect(document.querySelector('.clipper')?.hasAttribute('inert')).toBe(true);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(true);
		expect((document.getElementById('transcription-progress') as HTMLElement).hidden).toBe(true);
	});

	it('renders the fixed property form and body from Runtime after task completion', async () => {
		installPropertyFormFixture();
		const { result } = seedResult();
		current = { task_id: 'stale-completion', kind: 'transcription', source_url: activeUrl, state: 'COMPLETED',
			stages: [], message: '', error: null, result: { title: 'Stale title', markdown: 'Stale task body' } };
		await open();
		expect(requests).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN'].map(type => ({ type, payload: { url: activeUrl, structured: true } })));
		expect(titleField().value).toBe(result.properties.title);
		const labels = Array.from(propertyPanel().querySelectorAll('label'));
		expect(labels.map(label => label.textContent)).toEqual(['title', 'source', 'author', 'published', 'created', 'description', 'tags']);
		expect(labels.map(label => (label.control as HTMLTextAreaElement).value)).toEqual(Object.values(result.properties));
		expect(Array.from(propertyPanel().querySelectorAll('textarea'), field => field.dataset.type)).toEqual(['text', 'text', 'multitext', 'date', 'date', 'text', 'multitext']);
		expect(Array.from(propertyPanel().querySelectorAll('textarea')).every(field => !field.disabled)).toBe(true);
		expect(editor().value).toBe(result.content);
		expect(editor().readOnly || titleField().readOnly || propertiesToggle().disabled).toBe(false);
		expect(startCalls).toBe(0);
	});

	it('synchronizes both title inputs immediately through collapse, clear, wrap, and rapid edits', async () => {
		const entry = seedResult();
		installPropertyFormFixture();
		const saveCollapsed = vi.fn();
		setupPropertiesToggle(async () => false, saveCollapsed);
		await open();
		const propertyTitle = propertyField('title');
		const body = editor().value;
		edit(titleField(), 'first');
		expect(propertyTitle.value).toBe('first');
		edit(propertyTitle, 'second');
		expect(titleField().value).toBe('second');
		propertiesToggle().click();
		expect(propertiesToggle().getAttribute('aria-expanded')).toBe('false');
		expect(getComputedStyle(propertyPanel()).display).toBe('none');
		expect(titleField().readOnly).toBe(false);
		edit(titleField(), 'the long title with spaces '.repeat(30));
		propertiesToggle().click();
		expect(propertiesToggle().getAttribute('aria-expanded')).toBe('true');
		expect(saveCollapsed.mock.calls).toEqual([[true], [false]]);
		expect(propertyTitle.value).toBe(titleField().value);
		edit(propertyTitle, '');
		expect(titleField().value).toBe('');
		const { flushEditedMarkdown } = await import('./popup');
		await flushEditedMarkdown();
		expect(editor().value).toBe(body);
		expect(entry.result.properties.title).toBe('');
		expect(requests.filter(request => request.type === 'UPDATE_CACHED_RESULT').map(request => request.payload.patch)).toEqual([
			'first', 'second', 'the long title with spaces '.repeat(30), '',
		].map(title => ({ properties: { title } })));
	});

	it('patches each leaf by original cache identity and retains values after immediate close', async () => {
		const entry = seedResult();
		const original = structuredClone(entry.result);
		await open();
		const editedProperties = {
			title: '', source: 'https://example.org/new-source', author: '[[李雷]], [[山田]]', published: '',
			created: '2026-12-07', description: '“很长”\n\n' + '完全な説明 😃 [link] #tag \\'.repeat(200), tags: '  tag-a\ntag-b  ',
		};
		for (const [key, value] of Object.entries(editedProperties)) edit(propertyField(key as VideoProperty), value);
		expect(entry.result.content).toBe(original.content);
		edit(editor(), '## 自由 Markdown\n\nA line without the original heading.');
		edit(editor(), '');
		expect(entry.result.properties).toEqual(editedProperties);
		close();
		expect(requests.filter(request => request.type === 'UPDATE_CACHED_RESULT')).toHaveLength(9);
		expect(entry.result).toEqual({ properties: editedProperties, content: '' });
		await open();
		expect(requests[requests.length - 1]?.payload.url).toBe(activeUrl);
		expect(editor().value).toBe('');
		expect(titleField().value).toBe(propertyField('title').value);
		for (const [key, value] of Object.entries(editedProperties)) expect(propertyField(key as VideoProperty).value).toBe(value);
		const { readLatestVideoResult } = await import('./popup');
		expect(await readLatestVideoResult()).toEqual(entry);
		expect(startCalls).toBe(0);
	});

	it('reports persistence failure and keeps flushing blocked until the failed leaf is saved', async () => {
		const entry = seedResult();
		failedSave = 'description';
		await open();
		edit(propertyField('description'), 'My full draft');
		edit(propertyField('source'), 'https://example.org/source');
		const { flushEditedMarkdown } = await import('./popup');
		await expect(flushEditedMarkdown()).rejects.toMatchObject({ code: 'MARKDOWN_PERSISTENCE_FAILED' });
		expect(document.getElementById('edit-error')?.textContent).toContain('description');
		expect(propertyField('description').value).toBe('My full draft');
		expect(entry.result.properties.source).toBe('https://example.org/source');
		expect(entry.result.properties.description).toBe('Full description\n\nLine two');
		failedSave = null;
		edit(propertyField('description'), 'My full draft\nRetry');
		await flushEditedMarkdown();
		expect(document.getElementById('edit-error')?.hidden).toBe(true);
		expect(entry.result.properties.description).toBe('My full draft\nRetry');
	});

	it('unlocks the saved result when a running reprocess fails', async () => {
		seedResult();
		isDiarization = true;
		processingOnStart = true;
		setupPropertiesToggle(async () => false, vi.fn());
		await open();
		click('change-speakers');
		await vi.waitFor(() => expect(editor().hidden).toBe(true));
		expect(propertiesToggle().disabled).toBe(true);
		propertiesToggle().dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(propertiesToggle().getAttribute('aria-expanded')).toBe('true');
		expect(titleField().readOnly && editor().readOnly && propertyField('title').disabled).toBe(true);
		current = { ...current!, state: 'FAILED', error: botError };
		await vi.waitFor(() => expect(errorAlert().hidden).toBe(false), { timeout: 2000 });
		expect(titleField().readOnly || editor().readOnly || propertyField('title').disabled || propertiesToggle().disabled).toBe(false);
	});

	it('keeps the editor inert while an existing task is being resolved', async () => {
		delayedStatusCall = 1;
		const opening = open();
		await vi.waitFor(() => expect(resolveDelayedStatus).not.toBeNull());
		expect(document.querySelector('.clipper')?.hasAttribute('inert')).toBe(true);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(true);
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'TRANSCRIBING', stages: [runningStage('transcribe', 42)], message: '', error: null, result: null };
		resolveDelayedStatus!({ task: current });
		await opening;
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).hidden).toBe(true);
		expect(progressValue()).toBe('42');
	});

	it.each(['DOWNLOADING', 'TRANSCRIBING', 'DIARIZING'] as const)('reopens during %s without waiting for extraction or cache', async state => {
		const extract = vi.fn(() => new Promise<never>(() => {}));
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state, stages: [], message: '', error: null, result: null };
		const name = ({ DOWNLOADING: 'download', TRANSCRIBING: 'transcribe', DIARIZING: 'diarization' } as const)[state];
		for (const progress of [42, 46, 51]) {
			current.stages = [runningStage(name, progress)];
			vi.resetModules();
			const { initializeVideoPopupIfNeeded } = await import('./popup');
			await initializeVideoPopupIfNeeded(activeUrl, extract);
			expect(progressValue()).toBe(String(progress));
			expect((document.getElementById('cancel') as HTMLButtonElement).hidden).toBe(false);
			window.dispatchEvent(new Event('pagehide'));
		}
		expect(extract).not.toHaveBeenCalled();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_TASK_STATUS', 'GET_TASK_STATUS']);
	});

	it('drops an in-flight poll response after closing the popup', async () => {
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'DIARIZING', stages: [completedStage('download'), runningStage('diarization', 90)], message: '', error: null, result: null };
		delayedStatusCall = 2;
		await open();
		await vi.waitFor(() => expect(resolveDelayedStatus).not.toBeNull(), { timeout: 1500 });
		window.dispatchEvent(new Event('pagehide'));
		resolveDelayedStatus!({ task: { ...current, state: 'COMPLETED' } });
		await new Promise(resolve => setTimeout(resolve, 650));
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_TASK_STATUS']);
	});

	it('reopens after a stage transition and switches from indeterminate to reported progress', async () => {
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl, state: 'DOWNLOADING',
			stages: [runningStage('download', null)], message: '', error: null, result: null };
		await open();
		expect(progressValue()).toBeNull();
		close();
		current = { ...current, state: 'TRANSCRIBING',
			stages: [completedStage('download'), runningStage('transcribe', null)] };
		await open();
		const [download, transcribe] = progressRows();
		expect(download.getAttribute('aria-valuenow')).toBe('100');
		expect(transcribe.getAttribute('aria-valuenow')).toBeNull();
		current.stages = [completedStage('download'), runningStage('transcribe', 35)];
		await vi.waitFor(() => expect(transcribe.getAttribute('aria-valuenow')).toBe('35'), { timeout: 1500 });
		expect(progressRows()[0]).toBe(download);
		expect(download.getAttribute('aria-valuenow')).toBe('100');
		expect(startCalls).toBe(0);
	});

	it('drops a stale stage reply after cancellation and observes the next task on reopen', async () => {
		const downloading: Task = { task_id: 'old', kind: 'transcription', source_url: activeUrl,
			state: 'DOWNLOADING', stages: [runningStage('download', 31)], message: '', error: null, result: null };
		current = downloading;
		delayedStatusCall = 2;
		await open();
		await vi.waitFor(() => expect(resolveDelayedStatus).not.toBeNull(), { timeout: 1500 });
		click('cancel');
		expect(progressList().hidden).toBe(true);
		await vi.waitFor(() => expect(document.getElementById('cancelled-status')?.hidden).toBe(false));
		close();
		current = { ...downloading, task_id: 'new', stages: [runningStage('download', 12)] };
		await open();
		resolveDelayedStatus!({ task: downloading });
		await vi.waitFor(() => expect(progressValue()).toBe('12'));
		expect(document.getElementById('cancelled-status')?.hidden).toBe(true);
	});

	it.each(['COMPLETED', 'CANCELLED'])('publishes %s while cache and upstream content are still loading', async state => {
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl, state: 'TRANSCRIBING',
			stages: [completedStage('download'), runningStage('transcribe', null)], message: '', error: null, result: null };
		const { initializeVideoPopupIfNeeded, markOriginalPopupReady } = await import('./popup');
		await initializeVideoPopupIfNeeded(activeUrl, async () => null);
		expect(progressRows()).toHaveLength(2);

		let finishCache: (() => void) | undefined;
		beforeCacheReply = () => new Promise<void>(resolve => { finishCache = resolve; });
		if (state === 'COMPLETED') seedResult();
		current = { ...current, state };
		await vi.waitFor(() => expect(finishCache).toBeDefined(), { timeout: 1500 });
		expect(progressRows()).toHaveLength(0);
		expect(document.getElementById('cancel')?.hidden).toBe(true);
		expect(document.getElementById('cancelled-status')?.hidden).toBe(state !== 'CANCELLED');
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(true);
		expect(editor().readOnly).toBe(true);

		finishCache!();
		markOriginalPopupReady();
		await vi.waitFor(() => expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false));
		expect(editor().hidden).toBe(false);
		if (state === 'COMPLETED') expect(editor().value).toBe(structuredEntry?.result.content);
	});

	it('replaces a missing tracked task with the matching active task before upstream content is ready', async () => {
		current = { task_id: 'old', kind: 'transcription', source_url: activeUrl, state: 'TRANSCRIBING',
			stages: [completedStage('download'), runningStage('transcribe', 31)], message: '', error: null, result: null };
		const { initializeVideoPopupIfNeeded } = await import('./popup');
		const extract = vi.fn(() => Promise.resolve(null));
		await initializeVideoPopupIfNeeded(activeUrl, extract);
		expect(progressRows()).toHaveLength(2);
		current = { ...current, task_id: 'new', state: 'DOWNLOADING', stages: [runningStage('download', 12)] };
		await vi.waitFor(() => expect(progressValue()).toBe('12'), { timeout: 1500 });
		expect(progressRows()).toHaveLength(1);
		expect(extract).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(requests.some(request => request.payload.task_id === 'new')).toBe(true), { timeout: 1500 });
		expect(progressValue()).toBe('12');
	});

	it.each([1, 2])('recovers an IPC timeout on status call %s with one observer', async failedCall => {
		timedOutStatusCall = failedCall;
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'DIARIZING', stages: [completedStage('download'), runningStage('diarization', 90)], message: '', error: null, result: null };
		await open();
		await vi.waitFor(() => expect(document.getElementById('error')?.textContent).toBe('The local engine did not respond in time.'), { timeout: 1500 });
		current.stages = [completedStage('download'), runningStage('diarization', 92)];
		await vi.waitFor(() => expect(progressValue()).toBe('92'), { timeout: 1500 });
		expect((document.getElementById('error') as HTMLElement).hidden).toBe(true);
		expect(calls).toEqual(Array(failedCall + 1).fill('GET_TASK_STATUS'));
	});

	it.each(['FAILED', 'CANCELLED'])('recovers a %s task that stopped while closed without submitting again', async state => {
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state, stages: [completedStage('download'), runningStage('diarization', 90)], message: '', result: null, failed_at_ms: performance.timeOrigin - 10, error: state === 'FAILED'
				? { code: 'DIARIZATION_FAILED', message: '', retryable: false } : null };
		await open();
		expect(editor().hidden).toBe(false);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		expect(errorAlert().hidden).toBe(state !== 'FAILED');
		if (state === 'FAILED') expect(errorAlert().textContent).toBe('Could not identify speakers. Check the diarization installation and try again.');
		expect((document.getElementById('cancelled-status') as HTMLElement).hidden).toBe(state !== 'CANCELLED');
		if (state === 'FAILED') {
			expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
			expect(originalExtractionCalls).toBe(0);
			expect(document.getElementById('confirmation')?.hidden).toBe(true);
			click('process-video');
		} else {
			expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
			expect(document.getElementById('confirmation-title')?.textContent).toBe('Run transcription again?');
			click('yes');
		}
		await vi.waitFor(() => expect(calls.filter(command => command === 'START_TRANSCRIPTION')).toHaveLength(1));
	});

	it('restores a displayed error and the restart interaction after reopening', async () => {
		startError = botError;
		await open();
		expect(errorAlert().hidden).toBe(false);
		expect(errorAlert().textContent).toBe('The video platform requires human verification. The video is temporarily unavailable.');
		close();

		await open();
		expect(errorAlert().hidden).toBe(false);
		expect(errorAlert().textContent).toBe('The video platform requires human verification. The video is temporarily unavailable.');
		expect(document.getElementById('status')?.textContent).toBe('Task failed');
		expect(document.getElementById('confirmation')?.hidden).toBe(true);
		expect(startCalls).toBe(1);
		startError = null;
		click('process-video');
		await vi.waitFor(() => expect(editor().value).toContain('Spoken words.'));
	});

	it('shows a failure after reopening while the original task is still running', async () => {
		processingOnStart = true;
		await open();
		close();
		await open();
		expect(progressValue()).toBe('90');
		expect(errorAlert().hidden).toBe(true);
		originalTranscript = '**0:01** · Original subtitles';
		const extractions = originalExtractionCalls;
		current = { ...current!, state: 'FAILED', error: botError };
		await vi.waitFor(() => expect(errorAlert().textContent).toBe('The video platform requires human verification. The video is temporarily unavailable.'), { timeout: 1500 });
		expect(errorAlert().hidden).toBe(false);
		expect(document.getElementById('confirmation')?.hidden).toBe(true);
		expect(document.getElementById('diarization-confirmation')?.hidden).toBe(true);
		expect(originalExtractionCalls).toBe(extractions);
		click('process-video');
		await vi.waitFor(() => expect(document.getElementById('confirmation')?.hidden).toBe(false));
		const restarts = requests.filter(request => request.type === 'START_TRANSCRIPTION');
		expect(restarts[restarts.length - 1]?.payload.restart)
			.toEqual({ failed_task_id: 'transcript' });
		close();
		await open();
		expect(document.getElementById('confirmation')?.parentElement?.id).toBe('transcription-progress');
		expect(document.getElementById('transcription-progress')?.parentElement?.id).toBe('note-content-container');
		expect(document.getElementById('confirmation')?.hidden).toBe(false);
		expect(document.getElementById('confirmation-title')?.textContent).toContain('Subtitles are available');
		click('no');
		click('no');
		await vi.waitFor(() => expect(progressValue()).toBe('10'));
		expect(requests.filter(request => request.type === 'RESOLVE_SUBTITLE_CHOICE').map(request => request.payload))
			.toEqual([{ task_id: 'transcript-2', use_whisper: false }]);
	});

	it.each(['deleted', 'changed', 'newer'])('recovers a failed reprocess after cache state becomes %s', async reason => {
		installPropertyFormFixture();
		current = { task_id: 'failed', kind: 'transcription', source_url: activeUrl,
			state: 'FAILED', stages: [], message: '', error: botError, result: null };
		await open();
		startError = { code: reason === 'newer' ? 'TASK_BUSY' : 'VIDEO_CACHE_CHANGED', message: '', retryable: true };
		beforeStartReply = async () => {
			if (reason === 'changed') seedResult();
			if (reason === 'newer') current = { ...current!, task_id: 'new', state: 'DIARIZING', error: null };
		};
		const confirm = vi.spyOn(window, 'confirm').mockImplementation(() => { startError = null; return true; });
		try {
			click('process-video');
			if (reason === 'deleted') {
				await vi.waitFor(() => expect(editor().value).toContain('Spoken words.'));
				expect(confirm).toHaveBeenCalledTimes(1);
				expect(requests.filter(r => r.type === 'START_TRANSCRIPTION').slice(-1)[0]?.payload.restart)
					.toMatchObject({ failed_task_id: 'failed', create_new: true });
			} else {
				if (reason === 'changed') await vi.waitFor(() => expect(editor().value).toContain('Original transcript.'));
				else await vi.waitFor(() => expect(statusCalls).toBeGreaterThan(1));
				expect(startCalls).toBe(1);
				expect(confirm).not.toHaveBeenCalled();
			}
		} finally { confirm.mockRestore(); }
	});

	it.each(['cache', 'host', 'busy'])('restores editable page content after %s discovery failure', async reason => {
		if (reason === 'cache') cacheLookupFails = true;
		if (reason === 'host') vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((async ({ request }: any) =>
			({ id:request.id, status:'error', error:{ code:'NATIVE_HOST_NOT_REGISTERED', message:'', retryable:false } })) as any);
		if (reason === 'busy') current = { task_id:'busy', kind:'transcription', source_url:activeUrl + 'other',
			state:'DIARIZING', stages:[], message:'', error:null, result:null };
		await open('Original private note');
		expect(errorAlert().hidden).toBe(false);
		expect(editor().value).toBe('');
		expect(editor().readOnly).toBe(false);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		expect(startCalls).toBe(0);
	});

	it('shows a failure from the current session even in the first status response', async () => {
		current = { task_id: 'failed-while-opening', kind: 'transcription', source_url: activeUrl,
			state: 'FAILED', stages: [], message: '', error: botError, result: null,
			failed_at_ms: performance.timeOrigin + performance.now() };
		await open();
		expect(errorAlert().hidden).toBe(false);
		expect(errorAlert().textContent).toBe('The video platform requires human verification. The video is temporarily unavailable.');
		expect(startCalls).toBe(0);
	});

	it.each([false, true])('keeps the task error if the cache lookup fails (live: %s)', async live => {
		current = { task_id: 'known-failure', kind: 'transcription', source_url: activeUrl,
			state: 'FAILED', stages: [], message: '', error: botError, result: null,
			failed_at_ms: performance.timeOrigin + (live ? performance.now() : -1) };
		cacheLookupFails = true;
		await open();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect(document.getElementById('confirmation')?.hidden).toBe(true);
		expect(errorAlert().hidden).toBe(false);
		expect(errorAlert().textContent).toBe('The video platform requires human verification. The video is temporarily unavailable.');
		expect(startCalls).toBe(0);

		cacheLookupFails = false;
		click('process-video');
		await vi.waitFor(() => expect(editor().value).toContain('Spoken words.'));
		expect(errorAlert().hidden).toBe(true);
	});

	it('keeps a saved result available after a current reprocess failure', async () => {
		seedCache(false);
		current = { task_id: 'failed-reprocess', kind: 'transcription', source_url: activeUrl,
			state: 'FAILED', stages: [], message: '', error: botError, result: null,
			failed_at_ms: performance.timeOrigin + performance.now() };
		await open();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect(editor().hidden).toBe(false);
		expect(editor().value).toContain('Edited notes.');
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		const { readLatestVideoResult } = await import('./popup');
		expect(await readLatestVideoResult()).toMatchObject({ cache_version: 'cached-task:0' });
		expect(errorAlert().textContent).toBe('The video platform requires human verification. The video is temporarily unavailable.');
		expect(errorAlert().hidden).toBe(false);
		processingOnStart = true;
		click('process-video');
		await vi.waitFor(() => expect(progressValue()).toBe('90'));
		expect(cachedEntry?.markdown).toContain('Saved heading');
		click('cancel');
		await vi.waitFor(() => expect(editor().value).toContain('Saved heading'));
	});

	it('clears the old confirmation and reloads if the video changes before submission', async () => {
		originalTranscript = '**0:01** · Original captions';
		await open();
		expect(document.getElementById('confirmation')?.hidden).toBe(false);
		activeUrl = 'https://youtube.com/watch?v=next';
		click('yes');
		await vi.waitFor(() => expect(reloadPopup).toHaveBeenCalledOnce());
		expect(document.getElementById('confirmation')?.hidden).toBe(true);
		expect(startCalls).toBe(0);
	});

	it('clears the current failure before retry returns and can recover from an immediate start failure', async () => {
		startError = botError;
		await open();
		expect(errorAlert().textContent).toBe('The video platform requires human verification. The video is temporarily unavailable.');

		let finishStart!: () => void;
		beforeStartReply = () => new Promise<void>(resolve => { finishStart = resolve; });
		startError = { code: 'INVALID_URL', message: 'Start rejected', retryable: false };
		click('process-video');
		await vi.waitFor(() => expect(startCalls).toBe(2));
		expect(errorAlert().hidden).toBe(true);
		expect(errorAlert().textContent).toBe('');
		expect(document.getElementById('status')?.textContent).toBe('Queued');
		finishStart();
		await vi.waitFor(() => expect(errorAlert().textContent).toBe('Enter a valid HTTP or HTTPS video URL.'));
		expect(errorAlert().hidden).toBe(false);
		expect(document.getElementById('confirmation')?.hidden).toBe(true);

		startError = null;
		beforeStartReply = null;
		click('process-video');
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
		click('process-video');
		const progress = progressList();
		await vi.waitFor(() => expect(progressValue()).toBe('90'));
		delayedStatusCall = statusCalls + 1;
		await vi.waitFor(() => expect(resolveDelayedStatus).not.toBeNull(), { timeout: 1500 });
		expect(requests[requests.length - 1].payload.task_id).toBe('transcript-2');
		resolveDelayedStatus!({ task: firstTask });
		current = { ...current!, stages: [completedStage('download'), runningStage('diarization', 92)] };
		await vi.waitFor(() => expect(progressValue()).toBe('92'), { timeout: 1500 });
		expect(progress.hidden).toBe(false);
		expect(errorAlert().hidden).toBe(true);
		expect(errorAlert().textContent).toBe('');
	});

	it.each([['en', 'Cancel'], ['zh-CN', '取消']])('shows progress in the editor and restores content on cancellation (%s)', async (language, cancelLabel) => {
		backendUiLanguage = language as 'en' | 'zh-CN';
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'TRANSCRIBING', stages: [runningStage('transcribe', 42)], message: '', error: null, result: null };
		await open();
		const editor = document.getElementById('note-content-field') as HTMLTextAreaElement;
		const progress = progressList();
		const cancel = document.getElementById('cancel') as HTMLButtonElement;
		const save = document.getElementById('clip-btn') as HTMLButtonElement;
		expect(editor.hidden).toBe(true);
		expect(editor.value).toBe('');
		expect(document.getElementById('transcription-progress')?.parentElement?.id).toBe('note-content-container');
		expect(progress.hidden).toBe(false);
		expect(progressValue()).toBe('42');
		expect(save.disabled).toBe(true);
		expect(cancel.hidden).toBe(false);
		expect(cancel.textContent).toBe(cancelLabel);
		expect(progressRows()[0].getAttribute('aria-label')).toBe(language === 'zh-CN' ? '转录' : 'Transcribe');
		expect(save.nextElementSibling).toBe(cancel);
		expect(document.querySelectorAll('#progress, #cancel')).toHaveLength(2);
		click('cancel');
		await vi.waitFor(() => expect(editor.hidden).toBe(false));
		expect(editor.value).toBe('');
		expect(progress.hidden).toBe(true);
		expect(save.disabled).toBe(false);
		expect(cancel.hidden).toBe(true);
		expect(calls).toContain('CANCEL_TASK');
	});

	it.each(['FAILED', 'CANCELLED'] as const)('restores only real source captions after %s', async outcome => {
		originalTranscript = '**0:01** · Actual caption.';
		originalContent = '<iframe src="https://www.youtube.com/embed/abc"></iframe><p>Video description</p>';
		current = { task_id: 'active', kind: 'transcription', source_url: activeUrl,
			state: 'TRANSCRIBING', stages: [runningStage('transcribe', 50)], message: '', error: null, result: null };
		await open();
		expect(editor().value).toBe(originalTranscript);
		if (outcome === 'CANCELLED') click('cancel');
		else current = { ...current!, state: 'FAILED', error: { code: 'TRANSCRIPTION_FAILED', message: 'Failed', retryable: false } };
		await vi.waitFor(() => expect(editor().hidden).toBe(false), { timeout: 2000 });
		expect(editor().value).toBe(originalTranscript);
	});

	it('restores the editor and save button after a failed transcription', async () => {
		current = { task_id: 'failed', kind: 'transcription', source_url: activeUrl,
			state: 'TRANSCRIBING', stages: [runningStage('transcribe', 50)], message: '', error: null, result: null };
		await open();
		current = { ...current, state: 'FAILED', error: { code: 'TRANSCRIPTION_FAILED', message: 'Failed', retryable: false } };
		await vi.waitFor(() => expect((document.getElementById('error') as HTMLElement).hidden).toBe(false), { timeout: 2000 });
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).hidden).toBe(false);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		expect((document.getElementById('cancel') as HTMLButtonElement).hidden).toBe(true);
		expect((document.getElementById('error') as HTMLElement).hidden).toBe(false);
	});

	it('keeps the original controls and uses only compact video status controls', async () => {
		document.getElementById('clip-btn')!.textContent = 'Copy';
		await open();
		await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toContain('Completed'));
		expect(document.getElementById('template-select')).not.toBeNull();
		expect(document.getElementById('note-name-field')).not.toBeNull();
		expect(document.querySelector('.metadata-properties')).not.toBeNull();
		expect(document.getElementById('vault-select')).not.toBeNull();
		expect(document.getElementById('path-name-field')).not.toBeNull();
		expect(document.getElementById('clip-btn')?.textContent).toBe('Copy');
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).hidden).toBe(false);
		expect((document.getElementById('cancel') as HTMLButtonElement).hidden).toBe(true);
		expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		expect(document.getElementById('download-original')).toBeNull();
		expect(document.querySelectorAll('#popup-header .popup-actions > *').length).toBe(5);
	});

	it('renders a cached result before upstream initialization, without extracting the page', async () => {
		seedResult();
		const extract = vi.fn(() => new Promise<never>(() => {}));
		const { initializeVideoPopupIfNeeded } = await import('./popup');
		await initializeVideoPopupIfNeeded(activeUrl, extract);
		expect(editor().value).toBe(structuredEntry?.result.content);
		expect(extract).not.toHaveBeenCalled();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
	});

	it('queries status first and displays a cache hit without video inspection', async () => {
		cachedEntry = { url: activeUrl, title: '缓存标题', markdown: '# 缓存标题\n\n字幕内容。 🎬', completed_at: '2026-11-09T12:00:00Z', task_id: 'cached-task' };
		await open();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect((document.getElementById('note-name-field') as HTMLTextAreaElement).value).toBe('缓存标题');
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).value).toContain('字幕内容。 🎬');
		expect(calls).not.toContain('VIDEO_INSPECT');
	});

	it.each([
		'www.bilibili.com/read/cv123456',
		'vimeo.com/help',
		'www.douyin.com/user/qa',
		'www.tiktok.com/@example',
		'www.twitch.tv/directory',
		'www.dailymotion.com/search/test',
		'example.org/article',
		'www.twitch.tv/channelname',
		'v.douyin.com/shareid/',
		'b23.tv/shareid',
		'vm.tiktok.com/shareid/',
		'www.bilibili.com/video/tutorial',
		'vimeo.com.evil.example/123',
	])('clips %s normally without any native requests', async path => {
		activeUrl = 'https://' + path;
		document.body.insertAdjacentHTML('beforeend', '<article>Ordinary article</article>');
		await open('# Ordinary article');
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect(originalExtractionCalls).toBe(0);
		expect(editor().value).toBe('# Ordinary article');
		expect(document.getElementById('videomind-controls')?.hidden).toBe(true);
	});

	it.each([
		'youtu.be/abc123',
		'www.youtube.com/live/abc123',
		'www.bilibili.com/video/BV123?p=2',
		'www.bilibili.com/bangumi/play/ep123',
		'player.bilibili.com/player.html?bvid=BV123',
		'live.bilibili.com/1234',
		'vimeo.com/123456',
		'player.vimeo.com/video/123456',
		'www.douyin.com/video/123456',
		'www.douyin.com/user/qa?modal_id=123456',
		'www.tiktok.com/@example/video/123456',
		'www.tiktok.com/@example/live',
		'www.twitch.tv/videos/123456',
		'www.twitch.tv/example/clip/ExampleSlug',
		'www.dailymotion.com/video/x12345',
		'dai.ly/x12345',
	])('recognizes %s before a player has loaded', async path => {
		activeUrl = 'https://' + path;
		await open();
		expect(calls).toContain('START_TRANSCRIPTION');
	});

	it.each([
		['example.org/player', '<video></video>'],
		['www.twitch.tv/channelname', '<video src="blob:https://www.twitch.tv/id"></video>'],
		['v.douyin.com/shareid/', '<meta property="og:type" content="video.other">'],
		['vimeo.com/custom', '<meta property="og:video" content="https://example.org/media.mp4">'],
		['example.org/embed', '<iframe src="https://["></iframe><iframe src="https://www.youtube.com/embed/abc123"></iframe>'],
	])('uses actual media or metadata on %s', async (path, html) => {
		activeUrl = 'https://' + path;
		document.body.insertAdjacentHTML('beforeend', html);
		await open();
		expect(calls).toContain('START_TRANSCRIPTION');
	});

	it('ignores empty video metadata and unrelated iframes', async () => {
		activeUrl = 'https://example.org/article';
		document.body.insertAdjacentHTML('beforeend',
			'<meta property="og:video" content=""><meta property="og:type" content="videogame"><iframe src="https://vimeo.com/help"></iframe>');
		await open();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
	});

	it('does not submit an old player when a single-page site navigates to an article', async () => {
		activeUrl = 'https://www.bilibili.com/video/BV123';
		beforeCacheReply = async () => { activeUrl = 'https://www.bilibili.com/read/cv123456'; };
		await open();
		expect(reloadPopup).toHaveBeenCalledOnce();
		expect(calls).not.toContain('START_TRANSCRIPTION');
	});

	it('uses the original popup after a runtime miss on ordinary pages', async () => {
		activeUrl = 'https://example.com/article';
		const { initializeVideoPopupIfNeeded } = await import('./popup');
		const started = performance.now();
		const result = initializeVideoPopupIfNeeded(activeUrl, async () => {
			originalExtractionCalls += 1;
			return null;
		});
		expect(performance.now() - started).toBeLessThan(100);
		await result;
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect(document.getElementById('videomind-controls')?.hasAttribute('hidden')).toBe(true);
		expect((document.getElementById('note-content-field') as HTMLTextAreaElement).hidden).toBe(false);
		expect((document.getElementById('transcription-progress') as HTMLElement).hidden).toBe(true);
		expect(document.getElementById('download-original')).toBeNull();
	});

	it.each(['failed', 'unknown', undefined] as const)('requires consent before Whisper for status %s', async status => {
		acquisition = status;
		await open();
		expect(document.getElementById('confirmation')?.hidden).toBe(false);
		expect(document.getElementById('confirmation-title')?.textContent).toContain(
			status === 'failed' ? 'Subtitles were found but could not be read' : 'Could not verify whether subtitles are available');
		expect(document.getElementById('no')?.textContent).toBe('Retry');
		expect(document.getElementById('yes')?.textContent).toBe('Yes, transcribe audio');
		expect(startCalls).toBe(0);
		click('yes');
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		expect(startCalls).toBe(1);
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload).not.toHaveProperty('subtitleProblem');
	});

	it('reacquires after a failed read and offers the recovered original', async () => {
		acquisition = 'failed';
		await open();
		click('no');
		expect(reloadPopup).toHaveBeenCalledTimes(1);
		close();
		originalSubtitles = [{ start: 0, text: 'Recovered' }];
		await open();
		expect(originalExtractionCalls).toBe(2);
		expect(startCalls).toBe(0);
		expect(document.getElementById('no')?.textContent).toBe('No, use original subtitles');
		click('yes');
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload).not.toHaveProperty('original_subtitles');
	});

	it.each(['yes', 'no'])('recovers an unavailable restart source via %s', async button => {
		current = { task_id: 'failed-source', kind: 'transcription', state: 'FAILED', source_url: activeUrl,
			stages: [], message: '', result: null, error: { code: 'VIDEO_REPROCESS_SOURCE_UNAVAILABLE', message: '', retryable: true } };
		await open();
		expect(document.getElementById('confirmation')?.hidden).toBe(false);
		expect(document.getElementById('no')?.textContent).toBe('Retry');
		expect(startCalls).toBe(0);
		click(button);
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		const payload = requests.find(r => r.type === 'START_TRANSCRIPTION')!.payload;
		expect(payload.restart).toEqual({ failed_task_id: 'failed-source' });
		expect(payload.force_whisper).toBe(button === 'yes' ? true : undefined);
	});

	it('starts Whisper directly when YouTube confirms subtitles are absent', async () => {
		await open();
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		await vi.waitFor(() => expect((document.getElementById('note-content-field') as HTMLTextAreaElement).value).toContain('Spoken words'));
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(document.getElementById('confirmation')?.hidden).toBe(true);
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata).toMatchObject({ author: 'Channel' });
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata).toMatchObject({ description: 'Description' });
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata).not.toHaveProperty('markdown');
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
		expect(calls).toContain('START_TRANSCRIPTION');
		await vi.waitFor(() => expect(errorAlert().textContent).toBe(message));
		expect(errorAlert().hidden).toBe(false);
		expect(errorAlert().textContent).not.toContain(code);
		expect(errorAlert().textContent).not.toContain(',');
	});

	it('uses the Japanese INVALID_URL translation instead of the raw Engine error', async () => {
		backendUiLanguage = 'ja';
		startError = { code: 'INVALID_URL', message: 'Raw backend message', retryable: false };
		await open();
		expect(errorAlert().textContent).toBe('有効な HTTP または HTTPS の動画 URL を入力してください。');
		expect(errorAlert().textContent).not.toContain('INVALID_URL');
		expect(errorAlert().textContent).not.toContain(',');
	});

	it('does not mistake caption track metadata for extracted subtitle text', async () => {
		acquisition = 'failed';
		originalTranscript = { tracks: [{ language: 'en', url: 'https://example.com/caption' }] };
		await open();
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(calls).not.toContain('START_SUBTITLE_PROCESSING');
		expect(calls).not.toContain('START_TRANSCRIPTION');
		expect(document.getElementById('no')?.textContent).toBe('Retry');
		click('yes');
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(true);
	});

	it.each([
		['https://youtube.com/watch?v=abc', 'https://www.youtube.com/embed/abc'],
		['https://www.bilibili.com/video/BV123', 'https://player.bilibili.com/player.html?bvid=BV123'],
	])('passes the full description and published date for %s', async (url, embed) => {
		activeUrl = url;
		const firstLine = '简介："' + '長'.repeat(220) + '"';
		originalContent = `<iframe src="${embed}"></iframe><p>${firstLine}<br>Second &amp; final line.</p>`;
		await open();
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata).toMatchObject({
			description: firstLine + '\nSecond & final line.',
			published: '2026-07-03',
		});
	});

	it('does not show transcription progress while upstream subtitles are being extracted', async () => {
		let finishExtraction!: (content: any) => void;
		const extraction = new Promise<any>(resolve => { finishExtraction = resolve; });
		const { initializeVideoPopupIfNeeded, markOriginalPopupReady } = await import('./popup');
		markOriginalPopupReady();
		const opening = initializeVideoPopupIfNeeded(activeUrl, () => extraction);
		await vi.waitFor(() => expect(calls).toContain('GET_CACHED_MARKDOWN'));
		expect(calls[0]).toBe('GET_TASK_STATUS');
		expect(progressList().hidden).toBe(true);
		expect(calls).not.toContain('VIDEO_INSPECT');
		finishExtraction({ subtitleStatus: 'extracted', extractedContent: { transcript: '**0:01** · Caption text' } });
		await opening;
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(false);
	});

	it('waits for explicit upstream confirmation of absence before starting Whisper', async () => {
		let finishExtraction!: (content: any) => void;
		const extraction = new Promise<any>(resolve => { finishExtraction = resolve; });
		const { initializeVideoPopupIfNeeded, markOriginalPopupReady } = await import('./popup');
		markOriginalPopupReady();
		const opening = initializeVideoPopupIfNeeded(activeUrl, () => extraction);
		await vi.waitFor(() => expect(calls).toContain('GET_CACHED_MARKDOWN'));
		expect(calls[0]).toBe('GET_TASK_STATUS');
		expect(calls).not.toContain('START_TRANSCRIPTION');
		finishExtraction({ title: 'Video', subtitleStatus: 'absent', extractedContent: {} });
		await opening;
		expect(calls).toContain('START_TRANSCRIPTION');
	});

	it.each(['Markdown', 'cue'])('offers original %s subtitles without inspection', async kind => {
		if (kind === 'Markdown') originalTranscript = '**0:01** · Spoken subtitle text';
		else originalSubtitles = [{ start: 1, text: 'Spoken subtitle text' }];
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
		expect(starts[0].payload.metadata).toMatchObject({ subtitle_language: 'en', author: 'Channel' });
		expect(starts[0].payload.metadata).not.toHaveProperty('original_transcript');
		expect(progressList().hidden).toBe(false);
		expect(editor().hidden).toBe(true);
	});

	it.each([
		['en', 'cannot be reliably aligned', 'Yes, transcribe', 'No, give up diarization'],
		['zh-CN', '无法可靠地与说话人区间对齐', '是，转录音频', '否，放弃说话人识别'],
		['zh-TW', '無法可靠地與說話者區間對齊', '是，轉錄音訊', '否，放棄說話者識別'],
		['ja', '話者の区間に正確に対応させられません', 'はい、文字起こし', 'いいえ、話者識別を行わない'],
	])('restores the localized subtitle decision in the progress area (%s)', async (language, prompt, yesLabel, noLabel) => {
		selectedUiLanguage = language;
		current = { task_id: 'waiting', kind: 'transcription', source_url: activeUrl,
			state: 'WAITING_FOR_SUBTITLE_DECISION', stages: [completedStage('download'), completedStage('diarization')], message: '', error: null, result: null };
		await open();
		expect(originalExtractionCalls).toBe(0);
		expect(calls).toEqual(['GET_TASK_STATUS']);
		const confirmation = document.getElementById('confirmation')!;
		expect(confirmation.hidden).toBe(false);
		expect(confirmation.parentElement?.id).toBe('transcription-progress');
		expect(confirmation.textContent).toContain(prompt);
		expect(document.getElementById('yes')?.textContent).toContain(yesLabel);
		expect(document.getElementById('no')?.textContent).toBe(noLabel);
		expect(editor().hidden).toBe(true);
		expect(progressList().hidden).toBe(true);
		click('yes');
		click('yes');
		click('no');
		await vi.waitFor(() => expect(progressValue()).toBe('63'));
		expect(Array.from(progressList().children, row => (row as HTMLElement).dataset.stage)).toEqual(['download', 'diarization', 'transcribe']);
		expect(progressRows().map(row => row.getAttribute('aria-valuenow'))).toEqual(['100', '100', '63']);
		expect(progressList().hidden).toBe(false);
		expect(confirmation.hidden).toBe(true);
		expect(requests.filter(({ type }) => type === 'RESOLVE_SUBTITLE_ALIGNMENT')).toEqual([
			{ type: 'RESOLVE_SUBTITLE_ALIGNMENT', payload: { task_id: 'waiting', use_whisper: true } },
		]);
	});

	it('preserves the note after resolving No on the existing job', async () => {
		current = { task_id: 'waiting', kind: 'transcription', source_url: activeUrl,
			state: 'WAITING_FOR_SUBTITLE_DECISION', stages: [completedStage('download'), completedStage('diarization')], message: '', error: null, result: null };
		await open('---\nreview: original\n---\nUser note and original subtitles.');
		const original = editor().value;
		click('no');
		click('no');
		await vi.waitFor(() => expect(editor().hidden).toBe(false), { timeout: 1500 });
		expect(editor().value).toBe(original);
		expect(calls).not.toContain('START_SUBTITLE_PROCESSING');
		expect(calls).not.toContain('START_TRANSCRIPTION');
		expect(requests.find(({ type }) => type === 'RESOLVE_SUBTITLE_ALIGNMENT')?.payload)
			.toEqual({ task_id: 'waiting', use_whisper: false });
		expect(calls.filter(command => command === 'RESOLVE_SUBTITLE_ALIGNMENT')).toHaveLength(1);
	});

	it('sends only the unedited Unicode transcript', async () => {
		originalTranscript = '**0:01** · Caption 🗣️';
		const body = `🎬 My clipping\n\n> ${originalTranscript}\n\nMy edits after the quote.`;
		await open(body);
		click('no');
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		const payload = requests.find(({ type }) => type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.metadata).toMatchObject({ original_transcript: `> ${originalTranscript}` });
		expect(payload?.metadata).not.toHaveProperty('markdown');
	});

	it('keeps large subtitle submissions within the native limit by omitting the full clipping', async () => {
		originalTranscript = '**0:01** · ' + 'x'.repeat(270_000);
		await open('## Description\n\n' + 'y'.repeat(230_000) + '\n\n## Transcript\n\n' + originalTranscript);
		click('no');
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		const payload = requests.find(({ type }) => type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.metadata).toMatchObject({ original_transcript: originalTranscript });
		expect(new TextEncoder().encode(JSON.stringify(payload)).byteLength).toBeLessThan(900_000);
	});

	it.each([[false, 'Transcript'], [true, 'Transcript'], [true, '字幕']] as const)(
		'finds the transcript inside nested Knap callouts (edited: %s, heading: %s)', async (edited, heading) => {
		originalTranscript = '**0:01** · First caption.\n\n**0:03** · Second caption.';
		const { compileTemplate } = await import('../utils/template-compiler');
		const output = await compileTemplate(7, `# My note 🎬\n\n{{transcript|callout:("quote","${heading}")|callout:("note","Reading")}}\n\nExtra note.`,
			{ transcript: originalTranscript }, activeUrl);
		const quoted = '> > **0:01** · First caption.\n> > \n> > **0:03** · Second caption.';
		expect(output).toContain(quoted);
		await open(output);
		if (edited) editor().value = output.replace('# My note', '# Renamed note').replace('First caption.', 'Edited caption.');
		click('no');
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		const payload = requests.find(({ type }) => type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.metadata).toMatchObject({ original_transcript: edited ? quoted.replace('First caption.', 'Edited caption.') : quoted });
		expect(payload?.metadata).not.toHaveProperty('markdown');
	});

	it.each(['Second caption.', 'Edited second caption.'])('preserves the Defuddle transcript chapter when using %s', async caption => {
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
		const sent = ((start?.metadata as Record<string, unknown>).original_transcript as string);
		expect(sent).toContain('### Unique chapter');
		expect(sent).toContain(caption);
		expect(sent).not.toContain('Edited introduction');
		expect(start?.metadata).toMatchObject({ title: 'Edited title' });
		expect(editor().value).toBe(sent);
	});

	it('keeps source cues available when the original template excludes the transcript', async () => {
		originalTranscript = '**0:01** · Original caption.';
		const page = '# Custom template\n\nDescription only.';
		await open(page);
		click('no');
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		const payload = requests.find(r => r.type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.metadata).toMatchObject({ original_transcript: originalTranscript });
		expect(payload?.original_subtitles).toEqual([{ start: 1, text: 'Original caption.' }]);
	});

	it.each([true, false])('omits template frontmatter when original captions are embedded: %s', async embedded => {
		originalTranscript = '**0:01** · Original caption.';
		const docBody = '---\nreview: Original\n---\n# Video title\n\nPage description' + (embedded ? `\n\n## Transcript\n\n${originalTranscript}` : '');
		await open(docBody);
		click('no');
		await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toBe('Completed'));
		const payload = requests.find(r => r.type === 'START_SUBTITLE_PROCESSING')?.payload;
		expect(payload?.metadata).toMatchObject({ original_transcript: originalTranscript });
		expect(payload?.metadata).not.toHaveProperty('markdown');
		expect(editor().value).toBe(`## Transcript\n\n${originalTranscript}`);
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
		expect(payload?.original_subtitles).toEqual([{ start: 1, text: 'First caption.' }, { start: 3, text: 'Second caption.' }]);
		expect(editor().value).toBe('## Transcript\n\n> **0:01** · First caption.\n> \n> **0:03** · Edited caption.');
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
		expect(payload?.metadata).toMatchObject({ original_transcript: includesTranscript ? '**0:01** · Edited caption.' : originalTranscript });
		expect(payload?.original_subtitles).toEqual([{ start: 1, text: 'Original caption.' }]);
	});

	it.each(['The result exceeds the local cache limit.', '   '])('uses the safe unmapped Engine message or generic fallback (%s)', async message => {
		startError = { code: 'MARKDOWN_STORE_FULL', message, retryable: true };
		await open();
		await vi.waitFor(() => expect(errorAlert().textContent).toBe(message.trim() || 'Task failed'));
	});

	it('keeps the original editor when a legacy hub rejects subtitle processing', async () => {
		originalTranscript = '**0:01** · Original caption.';
		startError = { code: 'INVALID_REQUEST', message: 'Unknown command or invalid payload.', retryable: false };
		await open();
		const content = editor().value;
		click('no');
		await vi.waitFor(() => expect(document.getElementById('error')?.textContent).toBe('Unknown command or invalid payload.'));
		expect(calls).toContain('START_SUBTITLE_PROCESSING');
		expect(calls).not.toContain('START_TRANSCRIPTION');
		expect(editor().value).toBe(content);
		expect(editor().hidden).toBe(false);
	});

	it('runs the existing audio and Whisper task after Yes', async () => {
		originalTranscript = '**0:01** · Spoken subtitle text';
		await open();
		click('yes');
		await vi.waitFor(() => expect(calls).toContain('START_TRANSCRIPTION'));
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload).not.toHaveProperty('original_subtitles');
		const metadata = requests.find(r => r.type === 'START_TRANSCRIPTION')?.payload.metadata;
		expect(metadata).toMatchObject({ description: 'Description' });
		expect(metadata).not.toHaveProperty('markdown');
		expect(metadata).not.toHaveProperty('original_transcript');
	});

	it('reuses upstream transcript on other video sites without inspection', async () => {
		activeUrl = 'https://vimeo.com/12345';
		originalTranscript = '**0:01** · Caption text';
		await open();
		expect(calls).not.toContain('VIDEO_INSPECT');
		expect(originalExtractionCalls).toBe(1);
		expect((document.getElementById('confirmation') as HTMLElement).hidden).toBe(false);
		expect(progressList().hidden).toBe(true);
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

	it('locks upstream properties during the subtitle request and restores them after a start error', async () => {
		originalTranscript = '**0:01** · Original caption.';
		startError = { code: 'INVALID_URL', message: 'Invalid URL', retryable: false };
		let finishStart!: () => void;
		const submission = new Promise<void>(resolve => { finishStart = resolve; });
		beforeStartReply = () => submission;
		installPropertyFormFixture();
		await open();
		expect(propertyFormIsHidden()).toBe(false);
		click('no');
		expect(propertyFormIsHidden()).toBe(true);
		expect(editor().readOnly).toBe(true);
		await vi.waitFor(() => expect(calls).toContain('START_SUBTITLE_PROCESSING'));
		finishStart();
		await vi.waitFor(() => expect(document.getElementById('error')?.textContent).toBe('Enter a valid HTTP or HTTPS video URL.'));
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
		expect(start?.metadata).toMatchObject({ description: 'Description' });
		expect(start?.metadata).not.toHaveProperty('markdown');
		expect(start?.metadata).not.toHaveProperty('original_transcript');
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
		if (outcome === 'FAILED') {
			expect(document.getElementById('diarization-confirmation')?.hidden).toBe(true);
			expect(document.getElementById('process-video')?.hidden).toBe(false);
			expect(cachedEntry?.markdown).toBe(oldText);
		} else expect(editor().value).toBe(outcome === 'COMPLETED' ? 'Newly cached text' : oldText);
	});

	it('retries a failed task even when an older result is in the cache', async () => {
		cachedEntry = { url: activeUrl, title: 'Cached', markdown: '# Cached', completed_at: '2026-11-09T12:00:00Z', task_id: 'cached-task' };
		current = { task_id: 'old-failure', kind: 'transcription', source_url: activeUrl, state: 'FAILED', stages: [],
			message: '', error: { code: 'TRANSCRIPTION_FAILED', message: 'Old error', retryable: false }, result: null };
		await open();
		expect(calls).toEqual(['GET_TASK_STATUS', 'GET_CACHED_MARKDOWN']);
		expect(errorAlert().hidden).toBe(false);
		expect(document.getElementById('process-video')?.textContent).toBe('Retry');
		click('process-video');
		click('process-video');
		await vi.waitFor(() => expect(editor().value).toContain('Spoken words.'));
		expect(errorAlert().hidden).toBe(true);
		expect(startCalls).toBe(1);
		expect(current?.task_id).not.toBe('old-failure');
	});

	it('opens one standalone confirmation from READY without starting a job', async () => {
		seedResult();
		await open();
		expect(document.getElementById('reprocess')?.hidden).toBe(false);
		click('reprocess');
		click('reprocess');
		await vi.waitFor(() => expect(openWindow).toHaveBeenCalledTimes(1));
		const options = openWindow.mock.calls[0][0];
		expect(options.type).toBe('popup');
		expect(options.url).toMatch(/^chrome-extension:\/\/clipper\/reprocess.html#/);
		const params = new URL(options.url).hash.slice(1);
		expect(new URLSearchParams(params).get('url')).toBe(activeUrl);
		expect(new URLSearchParams(params).get('version')).toBe('structured-task:0');
		expect(startCalls).toBe(0);
		expect(editor().value).toContain('Original transcript.');
	});

	it('prioritizes a new failure that arrives during cache lookup', async () => {
		seedResult();
		beforeCacheReply = async () => {
			current = { task_id: 'new-failure', kind: 'transcription', source_url: activeUrl, state: 'FAILED',
				stages: [], message: '', error: botError, result: null };
		};
		await open();
		expect(errorAlert().textContent).toBe('The video platform requires human verification. The video is temporarily unavailable.');
		expect(document.getElementById('process-video')?.hidden).toBe(false);
		expect(document.getElementById('reprocess')?.hidden).toBe(false);
		click('reprocess');
		await vi.waitFor(() => expect(openWindow).toHaveBeenCalledOnce());
		expect(new URL(openWindow.mock.calls[0][0].url).hash).toContain('task=new-failure');
		expect(startCalls).toBe(0);
	});

	describe('subtitle transcription decision in the Content area', () => {
		const prompt = () => document.getElementById('confirmation') as HTMLElement;
		const inContent = () => prompt().parentElement?.id === 'transcription-progress' &&
			document.getElementById('transcription-progress')?.parentElement?.id === 'note-content-container';
		const withSubtitles = () => { originalTranscript = '**0:01** · Caption text'; };

		it('places the detected-subtitle prompt and both buttons inside the Content area', async () => {
			withSubtitles();
			await open();
			await vi.waitFor(() => expect(prompt().hidden).toBe(false));
			expect(inContent()).toBe(true);
			expect(document.getElementById('videomind-controls')?.querySelector('#confirmation')).toBeNull();
			expect(prompt().querySelector('#yes')).not.toBeNull();
			expect(prompt().querySelector('#no')).not.toBeNull();
			expect(prompt().querySelectorAll('button')).toHaveLength(2);
			expect(document.getElementById('confirmation-title')?.textContent).toContain('Subtitles are available');
			expect(document.getElementById('status')?.hidden).toBe(true);
			expect(progressList().hidden).toBe(true);
			expect(errorAlert().hidden).toBe(true);
			expect(diarizationPrompt().hidden).toBe(true);
			expect(document.getElementById('vault-select')).not.toBeNull();
			expect(document.getElementById('path-name-field')).not.toBeNull();
			expect(document.getElementById('action-buttons')).not.toBeNull();
		});

		it('keeps the Content-area decision from sharing the editor row', async () => {
			installPropertyFormFixture();
			withSubtitles();
			await open();
			await vi.waitFor(() => expect(prompt().hidden).toBe(false));
			expect(inContent()).toBe(true);
			expect(document.getElementById('note-content-container')?.classList.contains('subtitle-decision')).toBe(true);
			expect(getComputedStyle(editor()).display).toBe('none');
			expect(getComputedStyle(prompt()).display).toBe('flex');
			expect(prompt().querySelector('#yes')).not.toBeNull();
			expect(prompt().querySelector('#no')).not.toBeNull();
			expect(document.getElementById('videomind-controls')?.querySelector('#confirmation')).toBeNull();
			expect(progressList().hidden).toBe(true);
			expect(errorAlert().hidden).toBe(true);
			expect(diarizationPrompt().hidden).toBe(true);
		});

		it('keeps the editor editable and CANCELLED controls visible behind the retry prompt', async () => {
			installPropertyFormFixture();
			current = { task_id: 'cancelled', kind: 'transcription', source_url: activeUrl,
				state: 'CANCELLED', stages: [], message: '', error: null, result: null };
			await open();
			await vi.waitFor(() => expect(prompt().hidden).toBe(false));
			expect(document.getElementById('confirmation-title')?.textContent).toBe('Run transcription again?');
			expect(inContent()).toBe(true);
			expect(document.getElementById('note-content-container')?.classList.contains('subtitle-decision')).toBe(false);
			expect(getComputedStyle(editor()).display).not.toBe('none');
			expect(editor().hidden).toBe(false);
			expect(editor().readOnly).toBe(false);
			expect(document.getElementById('cancelled-status')?.hidden).toBe(false);
			expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
			expect(document.getElementById('process-video')?.hidden).toBe(true);
			expect(progressList().hidden).toBe(true);
			click('yes');
			await vi.waitFor(() => expect(calls.filter(command => command === 'START_TRANSCRIPTION')).toHaveLength(1));
		});

		it('keeps the editor visible when a start failure shows the retry prompt', async () => {
			installPropertyFormFixture();
			startError = { code: 'INVALID_URL', message: 'Invalid URL', retryable: false };
			await open();
			await vi.waitFor(() => expect(errorAlert().textContent).toBe('Enter a valid HTTP or HTTPS video URL.'));
			expect(prompt().hidden).toBe(false);
			expect(document.getElementById('confirmation-title')?.textContent).toBe('Run transcription again?');
			expect(document.getElementById('note-content-container')?.classList.contains('subtitle-decision')).toBe(false);
			expect(getComputedStyle(editor()).display).not.toBe('none');
			expect(editor().hidden).toBe(false);
			expect(errorAlert().hidden).toBe(false);
			expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		});

		it('clears the decision-only state and restores the editor after the decision resolves', async () => {
			installPropertyFormFixture();
			withSubtitles();
			await open();
			await vi.waitFor(() => expect(prompt().hidden).toBe(false));
			const container = document.getElementById('note-content-container')!;
			expect(container.classList.contains('subtitle-decision')).toBe(true);
			expect(getComputedStyle(editor()).display).toBe('none');
			click('yes');
			await vi.waitFor(() => expect(editor().value).toContain('Spoken words.'));
			expect(prompt().hidden).toBe(true);
			expect(container.classList.contains('subtitle-decision')).toBe(false);
			expect(getComputedStyle(editor()).display).not.toBe('none');
			expect(editor().hidden).toBe(false);
			expect((document.getElementById('clip-btn') as HTMLButtonElement).disabled).toBe(false);
		});

		it.each([
			['yes', 'START_TRANSCRIPTION'],
			['no', 'START_SUBTITLE_PROCESSING'],
		])('keeps the %s decision action working from the Content area', async (button, command) => {
			withSubtitles();
			await open();
			await vi.waitFor(() => expect(prompt().hidden).toBe(false));
			expect(inContent()).toBe(true);
			click(button);
			await vi.waitFor(() => expect(calls).toContain(command));
			const payload = requests.find(request => request.type === command)?.payload;
			if (button === 'yes') expect(payload).not.toHaveProperty('original_subtitles');
			else expect(payload?.original_subtitles).toEqual([{ start: 1, text: 'Caption text' }]);
			expect(prompt().hidden).toBe(true);
		});

		it('restores the detected-subtitle prompt in the Content area after reopening', async () => {
			withSubtitles();
			await open();
			await vi.waitFor(() => expect(prompt().hidden).toBe(false));
			close();
			await open();
			await vi.waitFor(() => expect(prompt().hidden).toBe(false));
			expect(inContent()).toBe(true);
			expect(document.getElementById('confirmation-title')?.textContent).toContain('Subtitles are available');
			expect(progressList().hidden).toBe(true);
			expect(document.getElementById('videomind-controls')?.querySelector('#confirmation')).toBeNull();
		});

		it('restores a WAITING_FOR_SUBTITLE_CHOICE task with the same Content layout', async () => {
			current = { task_id: 'waiting-choice', kind: 'transcription', source_url: activeUrl,
				state: 'WAITING_FOR_SUBTITLE_CHOICE', stages: [], message: '', error: null, result: null };
			await open();
			expect(prompt().hidden).toBe(false);
			expect(inContent()).toBe(true);
			expect(document.getElementById('confirmation-title')?.textContent).toContain('Subtitles are available');
			expect(document.getElementById('no')?.textContent).toBe('No, use original subtitles');
			expect(progressList().hidden).toBe(true);
			expect(errorAlert().hidden).toBe(true);
			expect(diarizationPrompt().hidden).toBe(true);
			click('no');
			click('no');
			await vi.waitFor(() => expect(progressValue()).toBe('10'));
			expect(requests.filter(request => request.type === 'RESOLVE_SUBTITLE_CHOICE').map(request => request.payload))
				.toEqual([{ task_id: 'waiting-choice', use_whisper: false }]);
		});

		it('uses the same Content layout when Retry reaches the subtitle choice', async () => {
			withSubtitles();
			current = { task_id: 'failed', kind: 'transcription', source_url: activeUrl, state: 'FAILED',
				stages: [], message: '', error: { code: 'TRANSCRIPTION_FAILED', message: '', retryable: true }, result: null };
			await open();
			expect(errorAlert().hidden).toBe(false);
			click('process-video');
			await vi.waitFor(() => expect(prompt().hidden).toBe(false), { timeout: 2000 });
			expect(current?.state).toBe('WAITING_FOR_SUBTITLE_CHOICE');
			expect(inContent()).toBe(true);
			expect(document.getElementById('confirmation-title')?.textContent).toContain('Subtitles are available');
			expect(errorAlert().hidden).toBe(true);
			expect(progressList().hidden).toBe(true);
			expect(document.getElementById('videomind-controls')?.querySelector('#confirmation')).toBeNull();
		});
	});
});

it.each([['fr','Cancel'], ['zh_TW','取消'], ['ja','キャンセル']])('keeps Settings language %s local to the view', async (preference,label) => {
	selectedUiLanguage = preference;
	await open();
	expect(selectedUiLanguage).toBe(preference);
	expect(document.getElementById('cancel')?.textContent).toBe(label);
});
