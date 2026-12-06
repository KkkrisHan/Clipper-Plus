import { request, Configuration, Task, NativeError, MarkdownEntry, CachedResultEntry, OriginalSubtitle, terminal } from './protocol';
import type { Command, ResultPatch, SafeError, VideoProperty, VideoResult } from './protocol';
import { interfaceLanguage, texts } from './i18n';
import { translatePage, setupLanguageAndDirection } from '../utils/i18n';
import type { ContentResponse } from '../utils/content-extractor';
import { createMarkdownContent } from 'defuddle/full';
import { initializeIcons } from '../icons/icons';
import { createPopupProperty } from '../utils/popup-properties';
import { adjustNoteNameHeight } from '../utils/ui-utils';

type EditorEntry = CachedResultEntry | MarkdownEntry;
type EditableLeaf = VideoProperty | 'content' | 'legacy';
type CachedResponse = {
	entry: EditorEntry | null; language: Configuration['language']; IsDiarization: boolean;
	active_task: Task | null;
	edit_error?: { leaf: EditableLeaf; error: SafeError };
};
type TaskStatus = { task: Task | null; matches_source?: boolean };
type TranscriptionInput = {
	url: string; metadata: Record<string, unknown>;
	original_subtitles?: OriginalSubtitle[];
};

const awaitingSubtitleDecision = 'WAITING_FOR_SUBTITLE_DECISION';
const propertyTypes: Record<VideoProperty, string> = {
	title: 'text', source: 'text', author: 'multitext', published: 'date', created: 'date', description: 'text', tags: 'multitext',
};
let text = texts('en');
let config: Configuration | null = null;
let task: Task | null = null;
let pending: TranscriptionInput | null = null;
let originalTranscriptBlocks: string[] = [];
let originalTemplateMarkdown: string | undefined;
let startingTranscription = false;
let cancelling = false;
let resolvingSubtitleDecision = false;
let resolvedSubtitleTask: string | undefined;
let diarizationChange: 'remove' | 'reprocess' | null = null;
let applyingDiarizationChange = false;
let loadReprocessInput: (() => Promise<TranscriptionInput>) | undefined;
let cacheVersion: string | undefined;
let generation = 0;
let popupOpenedAt = performance.now();
let timer: ReturnType<typeof setTimeout> | undefined;
const saves = new Map<EditableLeaf, Promise<void>>();
const editErrors = new Map<EditableLeaf, unknown>();
let resultMode: 'structured' | 'legacy' | null = null;
let resultReady = false;
let sourcePreview = false;
let sourceUrl = '';

export function isVideoTaskFailed(): boolean {
	return task?.state === 'FAILED';
}
let controlsAttached = false;
let originalPopupReadyResolve!: (success: boolean) => void;
let originalPopupReadySignalled = false;
let originalPopupSucceeded = false;
const originalPopupReady = new Promise<boolean>(resolve => { originalPopupReadyResolve = resolve; });
const element = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const titleField = (): HTMLTextAreaElement => element('note-name-field');
const markdownField = (): HTMLTextAreaElement => element('note-content-field');
const properties = (): HTMLElement => element('popup-properties');
const propertiesToggle = () => document.querySelector<HTMLButtonElement>('.metadata-properties-header')!;
const propertyField = (key: VideoProperty): HTMLTextAreaElement => element(`video-property-${key}`);

function measure(stage: string, started: number): void {
	console.info('[Clipper Plus] video_init_timing', { stage, duration_ms: Math.round(performance.now() - started),
		at_ms: Math.round(performance.timeOrigin + performance.now()) });
}

export function recordOriginalTemplateMarkdown(markdown: string): void {
	originalTemplateMarkdown = markdown;
}

export function markOriginalPopupReady(success = true): void {
	if (originalPopupReadySignalled) return;
	originalPopupReadySignalled = true;
	originalPopupSucceeded = success;
	if (success) originalTemplateMarkdown ??= markdownField()?.value;
	originalPopupReadyResolve(success);
}

function localize(): void {
	document.documentElement.lang = config?.language || 'en';
	element('cancel').textContent = text.cancel;
	element('process-video').textContent = text.processVideo;
	if (task?.state === 'FAILED') return;
	const hasOriginal = !!pending?.original_subtitles?.length;
	const subtitleDecision = task?.state === awaitingSubtitleDecision;
	element('confirmation-title').textContent = subtitleDecision ? text.subtitleAlignmentPrompt
		: !hasOriginal && (task?.state === 'CANCELLED' || !element('error').hidden)
		? text.retryPrompt : text.confirm;
	element('yes').textContent = text.yes;
	element('no').textContent = subtitleDecision ? text.skipSubtitleDiarization : hasOriginal ? text.useOriginal : text.no;
	element('keep-speakers').textContent = text.keepSpeakers;
}

function setStatus(value: string): void {
	const status = element('status');
	if (status.textContent !== value) status.textContent = value;
}

function setError(error: unknown, updateStatus = true): void {
	const target = element('error');
	const native = error instanceof NativeError ? error : null;
	const message = native ? ((text.errors as Record<string, string>)[native.code] || text.failed) : text.failed;
	target.textContent = native ? `${message} (${native.code})` : message;
	target.hidden = false;
	if (updateStatus) setStatus(text.failed);
}

function clearError(): void {
	const target = element('error');
	target.hidden = true;
	target.textContent = '';
}

function showEditErrors(): void {
	const target = element('edit-error');
	const failure = editErrors.entries().next().value;
	target.hidden = !failure;
	if (!failure) {
		target.textContent = '';
		return;
	}
	const [leaf, error] = failure;
	const code = error instanceof NativeError ? error.code : undefined;
	target.textContent = `${text.editFailed} (${leaf === 'legacy' ? 'content' : leaf}${code ? ` · ${code}` : ''})`;
}

function showControls(): void {
	element('videomind-controls').hidden = false;
	localize();
}

function updateControls(loading = false): void {
	const active = !!task && !terminal(task);
	const subtitleDecision = task?.state === awaitingSubtitleDecision;
	const locked = active || applyingDiarizationChange || startingTranscription;
	const editable = !locked && (resultMode ? resultReady && task?.state !== 'FAILED' : sourcePreview);
	const progressSection = element('transcription-progress');
	progressSection.hidden = !active;
	const confirmation = element('confirmation');
	if (subtitleDecision) {
		if (confirmation.parentElement !== progressSection) progressSection.append(confirmation);
		confirmation.hidden = false;
	} else if (confirmation.parentElement === progressSection) {
		confirmation.hidden = true;
		element('videomind-controls').insertBefore(confirmation, element('diarization-confirmation'));
	}
	for (const id of ['yes', 'no']) {
		element<HTMLButtonElement>(id).disabled = subtitleDecision &&
			(resolvingSubtitleDecision || cancelling || task?.task_id === resolvedSubtitleTask);
	}
	element('status').hidden = subtitleDecision;
	const cancelled = element('cancelled-status');
	cancelled.hidden = task?.state !== 'CANCELLED';
	if (!cancelled.hidden) cancelled.textContent = text.cancelled;
	markdownField().hidden = active;
	markdownField().readOnly = !editable;
	titleField().readOnly = !editable;
	propertiesToggle().disabled = resultMode !== 'structured' || !editable;
	properties().querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach(field => {
		field.disabled = resultMode === 'structured' ? !editable : locked;
	});
	element('action-buttons').classList.toggle('transcribing', locked);
	const progress = element<HTMLProgressElement>('progress');
	progress.hidden = !active || subtitleDecision;
	progress.value = task?.progress || 0;
	element('cancel').hidden = !active;
	element<HTMLButtonElement>('cancel').disabled = cancelling;
	element('process-video').hidden = task?.state !== 'FAILED';
	element<HTMLButtonElement>('clip-btn').disabled = loading || locked ||
		(!originalPopupSucceeded && markdownField().dataset.clipperPlusMarkdown !== 'true');
	element('diarization-confirmation').hidden = !diarizationChange || locked;
	if (diarizationChange) {
		const remove = diarizationChange === 'remove';
		element('diarization-confirmation-title').textContent = remove ? text.removeSpeakersPrompt : text.reprocessPrompt;
		element('change-speakers').textContent = remove ? text.removeSpeakers : text.reprocess;
	}
}

function renderProperties(result: VideoResult): void {
	properties().dataset.videoResult = 'true';
	const rows = (Object.keys(propertyTypes) as VideoProperty[]).map(key => {
		const field = document.createElement('textarea');
		field.id = `video-property-${key}`;
		field.dataset.videoResultField = 'true';
		field.rows = key === 'description' ? 2 : 1;
		field.value = result.properties[key];
		field.addEventListener('input', () => {
			if (field.disabled || !resultReady) return;
			if (key === 'title') {
				titleField().value = field.value;
				adjustNoteNameHeight(titleField());
			}
			saveResultEdit(key, { properties: { [key]: field.value } });
		});
		return createPopupProperty(key, propertyTypes[key], field);
	});
	properties().replaceChildren(...rows);
	initializeIcons(properties());
}

function displayCached(entry: EditorEntry, isDiarization: boolean, url: string, editError?: CachedResponse['edit_error']): void {
	clearError();
	sourceUrl = url;
	cacheVersion = entry.cache_version;
	resultReady = true;
	if ('result' in entry) {
		resultMode = entry.legacy_content ? 'legacy' : 'structured';
		titleField().value = entry.result.properties.title;
		markdownField().value = entry.result.content;
		if (!entry.legacy_content) renderProperties(entry.result);
	} else {
		resultMode = 'legacy';
		titleField().value = entry.title;
		markdownField().value = entry.markdown;
	}
	adjustNoteNameHeight(titleField());
	markdownField().dataset.clipperPlusMarkdown = 'true';
	titleField().dataset.videoResultField = 'true';
	markdownField().dataset.videoResultField = 'true';
	const interpreter = element('interpreter');
	if (interpreter) interpreter.style.display = 'none';
	if (resultMode === 'legacy') element('clip-btn').textContent = text.save;
	saves.clear();
	editErrors.clear();
	if (editError) editErrors.set(editError.leaf, new NativeError(editError.error.code, editError.error.message, editError.error.retryable));
	showEditErrors();
	diarizationChange = typeof isDiarization === 'boolean' && typeof entry.IsDiarization === 'boolean' &&
		isDiarization !== entry.IsDiarization ? (isDiarization ? 'reprocess' : 'remove') : null;
	setStatus(text.completed);
	updateControls();
}

function saveEdit(leaf: EditableLeaf, command: Command, payload: Record<string, unknown>): void {
	const operation = request(command, { url: sourceUrl, ...payload, ...(cacheVersion ? { cache_version: cacheVersion } : {}) }).then(() => {});
	saves.set(leaf, operation);
	const finish = (error?: unknown) => {
		if (saves.get(leaf) !== operation) return;
		saves.delete(leaf);
		if (error) editErrors.set(leaf, error);
		else editErrors.delete(leaf);
		showEditErrors();
	};
	void operation.then(() => finish(), finish);
}

function saveResultEdit(leaf: EditableLeaf, patch: ResultPatch): void {
	saveEdit(leaf, 'UPDATE_CACHED_RESULT', { patch });
}

function onMarkdownEdited(): void {
	if (!resultReady || markdownField().readOnly) return;
	if (resultMode === 'structured') {
		saveResultEdit('content', { content: markdownField().value });
		return;
	}
	const heading = markdownField().value.match(/^#\s+(.+?)\s*#*\s*$/m)?.[1]?.trim();
	if (heading) {
		titleField().value = heading;
		adjustNoteNameHeight(titleField());
	}
	saveEdit('legacy', 'UPDATE_CACHED_MARKDOWN', { markdown: markdownField().value, title: titleField().value });
}

function onTitleEdited(): void {
	if (!resultReady || titleField().readOnly) return;
	if (resultMode === 'structured') {
		const title = titleField().value;
		propertyField('title').value = title;
		saveResultEdit('title', { properties: { title } });
		return;
	}
	const title = titleField().value.replace(/[\r\n]+/g, ' ').trim();
	let markdown = markdownField().value;
	if (/^---\r?\n/.test(markdown)) {
		markdown = markdown.replace(/^(---\r?\n[\s\S]*?^title:\s*).*?$/m, (_all, prefix: string) => prefix + JSON.stringify(title));
	}
	markdown = markdown.replace(/^(#\s+).*$/m, (_all, prefix: string) => prefix + title);
	if (markdown !== markdownField().value) markdownField().value = markdown;
	onMarkdownEdited();
}

export async function flushEditedMarkdown(): Promise<void> {
	while (saves.size) await Promise.allSettled(saves.values());
	if (editErrors.size) throw editErrors.values().next().value;
}

export async function readLatestVideoResult(): Promise<EditorEntry | null> {
	if (!resultReady) return null;
	const url = sourceUrl;
	await flushEditedMarkdown();
	const cached = await request<CachedResponse>('GET_CACHED_MARKDOWN', { url, structured: true });
	if (!cached.entry || cached.active_task || cached.entry.cache_version !== cacheVersion) {
		throw new NativeError('VIDEO_CACHE_CHANGED', text.errors.VIDEO_CACHE_CHANGED, true);
	}
	if (cached.edit_error) throw new NativeError(cached.edit_error.error.code, cached.edit_error.error.message, cached.edit_error.error.retryable);
	return cached.entry;
}

function taskLabel(current: Task): string {
	const states: Record<string, string> = {
		QUEUED: text.queued, DOWNLOADING: text.downloading,
		TRANSCRIBING: text.transcribing, DIARIZING: text.diarizing, GENERATING_MARKDOWN: text.generating,
		COMPLETED: text.completed, FAILED: text.failed, CANCELLED: text.cancelled,
	};
	return `${states[current.state] || text.ready}${terminal(current) ? '' : ` · ${Math.round((current.progress || 0) * 100)}%`}`;
}

function displayTask(current: Task | null): void {
	if (current?.state === awaitingSubtitleDecision && current.task_id === resolvedSubtitleTask) return;
	const wasWaiting = task?.state === awaitingSubtitleDecision;
	task = current;
	if (!current || terminal(current)) cancelling = false;
	if (current) setStatus(taskLabel(current));
	if (wasWaiting !== (current?.state === awaitingSubtitleDecision)) localize();
	updateControls();
}

function stopFailedTask(current: Task, showError: boolean): void {
	advanceGeneration();
	startingTranscription = false;
	applyingDiarizationChange = false;
	resolvingSubtitleDecision = false;
	diarizationChange = null;
	pending = null;
	element('confirmation').hidden = true;
	displayTask(current);
	if (showError) {
		const error = current.error;
		setError(error && new NativeError(error.code, error.message), false);
	} else {
		clearError();
		setStatus(text.ready);
	}
}

function advanceGeneration(): number {
	generation += 1;
	if (timer) clearTimeout(timer);
	timer = undefined;
	return generation;
}

function nextGeneration(): number {
	advanceGeneration();
	task = null;
	pending = null;
	originalTranscriptBlocks = [];
	startingTranscription = false;
	cancelling = false;
	resolvingSubtitleDecision = false;
	resolvedSubtitleTask = undefined;
	diarizationChange = null;
	applyingDiarizationChange = false;
	loadReprocessInput = undefined;
	resultMode = null;
	resultReady = false;
	sourcePreview = false;
	return generation;
}

async function currentTabStillMatches(url: string, epoch: number): Promise<boolean> {
	if (epoch !== generation) return false;
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	return epoch === generation && tab?.url === url;
}

async function detectVideoPage(tab: chrome.tabs.Tab | undefined): Promise<TranscriptionInput | null> {
	if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) return null;
	const url = tab.url;
	const parsed = new URL(url);
	const hostname = parsed.hostname;
	let candidate = isYouTubeVideo(url) || (
		/(^|\.)(bilibili\.com|vimeo\.com|douyin\.com|tiktok\.com|twitch\.tv|dailymotion\.com)$/i.test(hostname)
		&& parsed.pathname !== '/');
	if (!candidate) {
		try {
			const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({
				video: !!document.querySelector('video,meta[property="og:video"],meta[property="og:video:url"]') ||
					(document.querySelector('meta[property="og:type"]')?.getAttribute('content') || '').startsWith('video'),
			}) });
			candidate = !!result?.result?.video;
		} catch { return null; }
	}
	return candidate ? { url, metadata: { title: tab.title || '', url } } : null;
}

function isYouTubeVideo(url: string): boolean {
	const parsed = new URL(url);
	const host = parsed.hostname.toLowerCase();
	if (host === 'youtu.be' || host === 'www.youtu.be') return !!parsed.pathname.split('/')[1];
	if (!/(^|\.)youtube\.com$/.test(host)) return false;
	return (parsed.pathname === '/watch' && !!parsed.searchParams.get('v')) ||
		/^\/(shorts|live|embed)\/[^/]+/.test(parsed.pathname);
}

/** Defuddle's variables.transcript is timestamped Markdown text, not a track list. */
function hasTranscriptText(value: unknown): boolean {
	if (typeof value !== 'string') return false;
	const spokenText = value.replace(/\*\*\d+(?::\d+){1,2}\*\*/g, '')
		.replace(/\b\d+(?::\d+){1,2}\b/g, '');
	return /[\p{L}\p{N}]/u.test(spokenText);
}

function defuddleTranscript(contentHtml: string | undefined): Element | null {
	const content = document.createElement('template');
	content.innerHTML = contentHtml || '';
	return content.content.querySelector('.transcript');
}

function readOriginalSubtitles(extracted: ContentResponse, transcriptHtml: Element | null): OriginalSubtitle[] | undefined {
	if (extracted.originalSubtitles?.length) return extracted.originalSubtitles;
	const transcript = extracted.extractedContent?.transcript;
	if (typeof transcript !== 'string' || !hasTranscriptText(transcript)) return;
	const subtitles = Array.from(transcriptHtml?.querySelectorAll('.transcript-segment') || []).flatMap(segment => {
		const timestamp = segment.querySelector<HTMLElement>('.timestamp[data-timestamp]');
		const rawStart = timestamp?.dataset.timestamp;
		const start = Number(rawStart);
		const text = segment.textContent?.slice(timestamp?.textContent?.length || 0).replace(/^\s*·\s*/, '').trim();
		return text ? [{ text, ...(rawStart && Number.isFinite(start) && start >= 0 ? { start } : {}) }] : [];
	});
	if (subtitles.length) return subtitles;
	return transcript.split(/\r?\n/).flatMap(line => {
		const trimmed = line.trim();
		if (!trimmed) return [];
		const match = /^\*\*(\d+(?::\d{2}){1,2})\*\*\s*·\s*(.+)$/.exec(trimmed);
		if (!match) return [{ text: trimmed }];
		const [, timestamp, text] = match;
		return [{ start: timestamp.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0), text: text.trim() }];
	});
}

function transcriptionInput(candidate: TranscriptionInput, extracted: ContentResponse): TranscriptionInput {
	let description = extracted.description || '';
	if (isYouTubeVideo(candidate.url) || /(^|\.)bilibili\.com$/i.test(new URL(candidate.url).hostname)) {
		// Defuddle's description variable is shortened, but its video HTML contains the full text.
		const template = document.createElement('template');
		template.innerHTML = extracted.content || '';
		const paragraph = template.content.querySelector(
			'iframe[src^="https://www.youtube.com/embed/"] + p, iframe[src^="https://player.bilibili.com/player.html"] + p',
		);
		if (paragraph) {
			description = Array.from(paragraph.childNodes, node =>
				node.nodeName === 'BR' ? '\n' : node.textContent).join('');
		}
	}
	return { url: candidate.url, metadata: {
		...candidate.metadata,
		title: extracted.title || candidate.metadata.title,
		author: extracted.author || '',
		published: extracted.published || '',
		description,
	} };
}

function transcriptBlocks(extracted: ContentResponse, transcriptHtml: Element | null, url: string): string[] {
	const transcript = extracted.extractedContent?.transcript;
	if (typeof transcript !== 'string' || !hasTranscriptText(transcript)) return [];
	return [transcriptHtml ? createMarkdownContent(transcriptHtml.outerHTML, url) : '', transcript].filter(Boolean);
}

const quotePrefix = /^(?: {0,3}>[ \t]?)+/;

function originalSubtitleSpan(body: string, transcripts: string[]): [number, number] | undefined {
	let offset = 0;
	const lines = body.split('\n').map(line => {
		const prefix = quotePrefix.exec(line)?.[0] ?? '';
		const start = offset;
		offset += line.length + 1;
		return { text: line.slice(prefix.length), depth: prefix.replace(/[^>]/g, '').length, start, end: offset - 1 };
	});
	for (const transcript of transcripts) {
		const plain = transcript.trim();
		if (!plain) continue;
		const expected = plain.split('\n');
		const matches = lines.filter((line, index) => line.text === expected[0] &&
			expected.every((text, i) => lines[index + i]?.text === text && lines[index + i].depth === line.depth));
		if (matches.length !== 1) continue;
		const start = matches[0].start;
		const end = lines[lines.indexOf(matches[0]) + expected.length - 1].end;
		return [start, end];
	}
}

function selectedOriginalTranscript(body: string): string | undefined {
	const template = originalTemplateMarkdown ?? '';
	const originalSpan = originalSubtitleSpan(template, originalTranscriptBlocks);
	if (originalSpan && body !== template) {
		const prefix = template.slice(0, originalSpan[0]);
		const suffix = template.slice(originalSpan[1]);
		if (body.length >= prefix.length + suffix.length && body.startsWith(prefix) && body.endsWith(suffix)) {
			return body.slice(prefix.length, body.length - suffix.length);
		}
		const callout = prefix.trimEnd().split('\n').pop() ?? '';
		const calloutQuote = quotePrefix.exec(callout)?.[0];
		if (calloutQuote && /^\[![\w-]+\][+-]?(?:[ \t]+.*)?$/.test(callout.slice(calloutQuote.length))) {
			const lines = body.split('\n');
			const start = lines.indexOf(callout);
			if (start >= 0 && start === lines.lastIndexOf(callout)) {
				const depth = calloutQuote.replace(/[^>]/g, '').length;
				const quoted: string[] = [];
				for (const line of lines.slice(start + 1)) {
					if ((quotePrefix.exec(line)?.[0].replace(/[^>]/g, '').length ?? 0) < depth) break;
					quoted.push(line);
				}
				if (quoted.length) return quoted.join('\n');
			}
		}
	}
	const currentSpan = originalSubtitleSpan(body, originalTranscriptBlocks);
	if (currentSpan) return body.slice(...currentSpan);
	if (originalSpan) {
		const heading = /^## Transcript[ \t]*$/m.exec(body);
		if (heading) return body.slice(heading.index).split(/\n(?=#{1,2}[ \t])/, 1)[0];
	}
	return originalTranscriptBlocks[0];
}

async function runTranscription(input: TranscriptionInput, epoch: number, replaceVersion?: string): Promise<void> {
	const { url, original_subtitles } = input;
	setStatus(text.queued);
	const command = original_subtitles ? 'START_SUBTITLE_PROCESSING' : 'START_TRANSCRIPTION';
	const accepted = await request<{ task_id: string }>(command, {
		...input, ...(replaceVersion ? { replace_cache_version: replaceVersion } : {}),
	});
	measure(original_subtitles ? 'original_subtitle_task_started' : 'T5_whisper_task_started', popupOpenedAt);
	if (!await currentTabStillMatches(url, epoch)) return;
	cancelling = false;
	task = { task_id: accepted.task_id, kind: 'transcription', source_url: url,
		state: 'QUEUED', progress: 0, message: '', error: null, result: null };
	sourceUrl = url;
	updateControls();
	await poll(epoch, url, accepted.task_id);
}

async function startProcessing(useOriginal: boolean, epoch = generation): Promise<void> {
	if (!pending || epoch !== generation || startingTranscription || applyingDiarizationChange ||
		(task && (!terminal(task) || task.state === 'FAILED'))) return;
	epoch = advanceGeneration();
	const input = pending;
	startingTranscription = true;
	element('confirmation').hidden = true;
	clearError();
	setStatus(text.queued);
	updateControls();
	try {
		const title = titleField().value;
		const originalTranscript = useOriginal ? selectedOriginalTranscript(markdownField().value) : undefined;
		await runTranscription({ url: input.url, metadata: {
			...input.metadata,
			...(useOriginal && title.trim() ? { title } : {}),
			...(originalTranscript ? { original_transcript: originalTranscript } : {}),
		}, ...(useOriginal ? { original_subtitles: input.original_subtitles } : {}) }, epoch);
	} catch (error) {
		if (await currentTabStillMatches(input.url, epoch)) {
			setError(error);
			localize();
			element('confirmation').hidden = false;
		}
	} finally {
		if (epoch === generation) {
			startingTranscription = false;
			updateControls();
		}
	}
}

async function resolveSubtitleDecision(useWhisper: boolean): Promise<void> {
	if (task?.state !== awaitingSubtitleDecision || resolvingSubtitleDecision || cancelling ||
		task.task_id === resolvedSubtitleTask) return;
	const active = task;
	const epoch = generation;
	const url = sourceUrl;
	resolvingSubtitleDecision = true;
	clearError();
	updateControls();
	try {
		if (!await currentTabStillMatches(url, epoch)) return;
		const { task: resumed } = await request<{ task: Task }>('RESOLVE_SUBTITLE_ALIGNMENT', {
			task_id: active.task_id, use_whisper: useWhisper,
		});
		if (await currentTabStillMatches(url, epoch) && task?.task_id === active.task_id) {
			if (resumed.state === 'FAILED') {
				stopFailedTask(resumed, true);
				return;
			}
			resolvedSubtitleTask = active.task_id;
			if (!terminal(resumed) && !terminal(task)) displayTask(resumed);
		}
	} catch (error) {
		if (await currentTabStillMatches(url, epoch) && task?.task_id === active.task_id && !terminal(task)) setError(error, false);
	} finally {
		if (epoch === generation) {
			resolvingSubtitleDecision = false;
			updateControls();
		}
	}
}

async function applyDiarizationChange(): Promise<void> {
	if (!diarizationChange || !cacheVersion || applyingDiarizationChange || startingTranscription || (task && !terminal(task))) return;
	const change = diarizationChange;
	const epoch = advanceGeneration();
	const url = sourceUrl;
	const version = cacheVersion;
	applyingDiarizationChange = true;
	clearError();
	setStatus(change === 'remove' ? text.completed : text.queued);
	updateControls();
	try {
		await flushEditedMarkdown();
		if (!await currentTabStillMatches(url, epoch)) return;
		if (change === 'remove') {
			const { entry } = await request<{ entry: EditorEntry }>('REMOVE_CACHED_SPEAKERS', { url, cache_version: version, structured: true });
			if (await currentTabStillMatches(url, epoch)) displayCached(entry, false, url);
		} else if (loadReprocessInput) {
			const input = await loadReprocessInput();
			if (await currentTabStillMatches(url, epoch)) await runTranscription(input, epoch, version);
		}
	} catch (error) {
		if (await currentTabStillMatches(url, epoch)) setError(error);
	} finally {
		if (epoch === generation) {
			applyingDiarizationChange = false;
			updateControls();
		}
	}
}

function schedulePoll(epoch: number, url: string, taskId: string, retrying = false): void {
	if (epoch !== generation) return;
	timer = setTimeout(() => { void poll(epoch, url, taskId, retrying); }, 600);
}

async function poll(epoch: number, url: string, taskId: string, retrying = false): Promise<void> {
	if (epoch !== generation) return;
	let observed: Task | null = null;
	try {
		const { task: latest } = await request<TaskStatus>('GET_TASK_STATUS', { url, task_id: taskId, structured: true }).catch(error => {
			if (error instanceof NativeError && error.code === 'TASK_NOT_FOUND') return { task: null };
			throw error;
		});
		if (!await currentTabStillMatches(url, epoch) || task?.task_id !== taskId) return;
		if (latest && latest.task_id !== taskId) {
			schedulePoll(epoch, url, taskId, retrying);
			return;
		}
		if (latest?.state === 'FAILED') {
			stopFailedTask(latest, true);
			return;
		}
		if (retrying || latest?.state === 'COMPLETED') clearError();
		observed = latest;
		const hasCachedEditor = markdownField().dataset.clipperPlusMarkdown === 'true';
		if (!observed || observed.state === 'COMPLETED' || (terminal(observed) && !hasCachedEditor)) {
			const cached = await request<CachedResponse>('GET_CACHED_MARKDOWN', { url, structured: true });
			await originalPopupReady;
			if (!await currentTabStillMatches(url, epoch)) return;
			task = observed;
			if (cached.entry) displayCached(cached.entry, cached.IsDiarization, url, cached.edit_error);
			else setStatus(text.ready);
		}
		displayTask(observed);
		if (observed && !terminal(observed)) schedulePoll(epoch, url, taskId);
	} catch (error) {
		if (!await currentTabStillMatches(url, epoch) || task?.task_id !== taskId) return;
		if (observed?.state === 'CANCELLED') displayTask(observed);
		else if (error instanceof NativeError && error.retryable) {
			schedulePoll(epoch, url, taskId, true);
		} else if (observed?.state === 'COMPLETED') {
			displayTask(observed);
		}
		setError(error, false);
	}
}

function attachVideoControls(): void {
	if (controlsAttached) return;
	controlsAttached = true;
	const content = markdownField();
	content.addEventListener('input', onMarkdownEdited);
	titleField().addEventListener('input', onTitleEdited);
	element('yes').addEventListener('click', () => {
		if (task?.state === awaitingSubtitleDecision) void resolveSubtitleDecision(true);
		else void startProcessing(false);
	});
	element('no').addEventListener('click', () => {
		if (task?.state === awaitingSubtitleDecision) {
			void resolveSubtitleDecision(false);
			return;
		}
		if (pending?.original_subtitles?.length) {
			void startProcessing(true, generation);
			return;
		}
		element('confirmation').hidden = true;
		setStatus(text.ready);
	});
	element('keep-speakers').addEventListener('click', () => {
		diarizationChange = null;
		updateControls();
	});
	element('change-speakers').addEventListener('click', () => { void applyDiarizationChange(); });
	element('cancel').addEventListener('click', async () => {
		if (!task || terminal(task) || cancelling) return;
		const active = task;
		const epoch = generation;
		cancelling = true;
		updateControls();
		try {
			const { task: cancelled } = await request<TaskStatus>('CANCEL_TASK', { task_id: active.task_id });
			if (cancelled?.state === 'FAILED' && cancelled.task_id === active.task_id &&
				await currentTabStillMatches(sourceUrl, epoch) && task?.task_id === active.task_id) {
				stopFailedTask(cancelled, true);
			}
		} catch (error) {
			if (epoch === generation && task?.task_id === active.task_id && !terminal(task)) {
				cancelling = false;
				updateControls();
				setError(error, false);
			}
		}
	});
	window.addEventListener('pagehide', () => {
		advanceGeneration();
	}, { once: true });
}

function useLanguage(language: Configuration['language']): Promise<void> {
	config = { language, protocol_version: 2 };
	text = texts(language);
	localize();
	return chrome.storage.local.set({ language: language === 'zh-CN' ? 'zh_CN' : language });
}

async function applyConfiguredLanguage(): Promise<void> {
	await translatePage();
	await setupLanguageAndDirection();
	localize();
}

/** The upstream popup owns extraction and rendering; only video pages use the engine cache. */
export async function initializeVideoPopupIfNeeded(activeUrl: string | undefined,
	getOriginalContent: () => Promise<ContentResponse | null>, onVideoReady: () => void = () => {}): Promise<void> {
	const epoch = nextGeneration();
	popupOpenedAt = performance.now();
	clearError();
	measure('T0_popup_initialization', popupOpenedAt);
	const urlStarted = performance.now();
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	const pageUrl = activeUrl || tab?.url || '';
	measure('active_url', urlStarted);
	if (!pageUrl || !/^https?:\/\//i.test(pageUrl) || (tab?.url && pageUrl !== tab.url)) return;
	const detectionStarted = performance.now();
	const candidate = await detectVideoPage(tab);
	measure('page_type_detection', detectionStarted);
	if (!candidate || candidate.url !== pageUrl || epoch !== generation) return;
	void useLanguage(interfaceLanguage()).then(async () => {
		await originalPopupReady;
		if (await currentTabStillMatches(pageUrl, epoch)) await applyConfiguredLanguage();
	}).catch(() => undefined);
	showControls();
	attachVideoControls();
	updateControls(true);
	loadReprocessInput = async () => {
		const ready = await originalPopupReady;
		const extracted = await getOriginalContent().catch(() => null);
		if (!ready || !extracted) {
			throw new NativeError('VIDEO_REPROCESS_SOURCE_UNAVAILABLE', 'Could not read the original clipping.');
		}
		return transcriptionInput(candidate, extracted);
	};

	const prepareInput = async (operation: number) => {
		if (pending) return true;
		const extracted = await getOriginalContent().catch(() => null);
		const ready = await originalPopupReady;
		measure('original_extraction', detectionStarted);
		measure('T2_original_extraction_completed', popupOpenedAt);
		if (!ready || !extracted || !await currentTabStillMatches(pageUrl, operation)) return false;
		const readyStarted = performance.now();
		const input = transcriptionInput(candidate, extracted);
		const transcriptHtml = defuddleTranscript(extracted.content);
		input.original_subtitles = readOriginalSubtitles(extracted, transcriptHtml);
		originalTranscriptBlocks = transcriptBlocks(extracted, transcriptHtml, pageUrl);
		pending = input;
		sourcePreview = true;
		updateControls();
		measure('transcript_detection', readyStarted);
		measure('T3_transcript_detection_completed', popupOpenedAt);
		return true;
	};

	const resume = (current: Task, operation: number) => {
		sourceUrl = pageUrl;
		clearError();
		element('confirmation').hidden = true;
		displayTask(current);
		onVideoReady();
		measure('task_progress_rendered', popupOpenedAt);
		schedulePoll(operation, pageUrl, current.task_id);
	};

	const loadVideo = async (operation: number, current: Task | null, matchesSource: boolean) => {
		clearError();
		const settled = matchesSource && current?.state === 'CANCELLED' ? current : null;
		try {
			const cacheStarted = performance.now();
			let cached: CachedResponse | undefined;
			try {
				cached = await request<CachedResponse>('GET_CACHED_MARKDOWN', { url: pageUrl, structured: true });
			} catch (error) {
				if (!settled) throw error;
				if (!await currentTabStillMatches(pageUrl, operation)) return;
				setError(error, false);
			}
			measure('cache_lookup', cacheStarted);
			measure('T1_history_lookup_completed', popupOpenedAt);
			if (!await currentTabStillMatches(pageUrl, operation)) return;
			if (cached?.active_task) {
				resume(cached.active_task, operation);
				return;
			}
			if (cached?.entry) {
				await originalPopupReady;
				if (!await currentTabStillMatches(pageUrl, operation)) return;
				element('confirmation').hidden = true;
				displayCached(cached.entry, cached.IsDiarization, pageUrl, cached.edit_error);
				onVideoReady();
				return;
			}

			if (settled) {
				displayTask(settled);
				onVideoReady();
			}
			if (!await prepareInput(operation) || operation !== generation) return;
			const hasTranscript = !!pending?.original_subtitles?.length;
			if (current && !terminal(current)) {
				setStatus(text.busy);
				return;
			}
			if (hasTranscript || settled) {
				localize();
				element('confirmation').hidden = false;
				if (!settled) setStatus(text.confirm);
			}
			if (!settled && !hasTranscript) await startProcessing(false, operation);
		} catch (error) {
			if (await currentTabStillMatches(pageUrl, operation)) setError(error);
		}
	};

	const processVideo = element<HTMLButtonElement>('process-video');
	processVideo.onclick = async () => {
		if (task?.state !== 'FAILED' || processVideo.disabled) return;
		processVideo.disabled = true;
		const operation = advanceGeneration();
		try {
			await flushEditedMarkdown();
			if (!await currentTabStillMatches(pageUrl, operation)) return;
			displayTask(null);
			await loadVideo(operation, null, false);
		} catch (error) {
			if (await currentTabStillMatches(pageUrl, operation)) setError(error);
		} finally {
			processVideo.disabled = false;
		}
	};

	const observe = async (retry = true): Promise<void> => {
		let snapshot: TaskStatus;
		const statusStarted = performance.now();
		try {
			snapshot = await request<TaskStatus>('GET_TASK_STATUS', { url: pageUrl, structured: true });
			measure('task_status_lookup', statusStarted);
		} catch (error) {
			if (!await currentTabStillMatches(pageUrl, epoch)) return;
			setError(error);
			if (retry && error instanceof NativeError && error.retryable) {
				timer = setTimeout(() => { void observe(false); }, 600);
			}
			return;
		}
		if (!await currentTabStillMatches(pageUrl, epoch)) return;
		const current = snapshot.task;
		const matchesSource = snapshot.matches_source ?? (current?.source_url === pageUrl);
		if (matchesSource && current?.state === 'FAILED') {
			stopFailedTask(current, typeof current.failed_at_ms === 'number' && current.failed_at_ms >= performance.timeOrigin);
			onVideoReady();
			return;
		}
		if (current && !terminal(current) && matchesSource) {
			resume(current, epoch);
			return;
		}
		await loadVideo(epoch, current, matchesSource);
	};
	await observe();
}

