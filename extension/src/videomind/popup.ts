import { request, Configuration, Task, NativeError, MarkdownEntry, CachedResultEntry, terminal, videoPropertyTypes } from './protocol';
import type { Command, ResultPatch, SafeError, TaskStage, VideoProperty, VideoResult } from './protocol';
import { interfaceLanguage, texts } from './i18n';
import { isVideoUrl, hasTranscriptText, defuddleTranscript, readOriginalSubtitles, transcriptionInput } from './video-input';
import type { TranscriptionInput } from './video-input';
import { getEffectiveLanguage } from '../utils/i18n';
import type { ContentResponse } from '../utils/content-extractor';
import { createMarkdownContent } from 'defuddle/full';
import { initializeIcons } from '../icons/icons';
import { createPopupProperty } from '../utils/popup-properties';
import { adjustNoteNameHeight } from '../utils/ui-utils';

type EditorEntry = CachedResultEntry | MarkdownEntry;
type EditableLeaf = VideoProperty | 'content' | 'legacy';
type Draft = { key: string; leaf: string; value: string };
type CachedResponse = {
	unsaved?: Draft[];
	entry: EditorEntry | null; language: Configuration['language']; IsDiarization: boolean;
	active_task: Task | null;
	source_task?: Task | null;
	edit_error?: { leaf: EditableLeaf; error: SafeError };
};
type TaskStatus = { task: Task | null; matches_source?: boolean };
const awaitingSubtitleDecision = 'WAITING_FOR_SUBTITLE_DECISION';
const awaitingSubtitleChoice = 'WAITING_FOR_SUBTITLE_CHOICE';
const waitsForSubtitles = (current: Task | null) =>
	current?.state === awaitingSubtitleDecision || current?.state === awaitingSubtitleChoice;
let text = texts('en');
let task: Task | null = null;
let pending: (TranscriptionInput & { subtitleProblem?: 'failed' | 'unknown' }) | null = null;
const failedSource = () => task?.state === 'FAILED' && task.error?.code === 'VIDEO_REPROCESS_SOURCE_UNAVAILABLE';
let originalTranscriptBlocks: string[] = [];
let originalTemplateMarkdown: string | undefined;
let startingTranscription = false;
let settlingResult = false;
let cancelling = false;
let resolvingSubtitleDecision = false;
let diarizationChange: 'remove' | 'reprocess' | null = null;
let applyingDiarizationChange = false;
let loadReprocessInput: (() => Promise<TranscriptionInput>) | undefined;
let cacheVersion: string | undefined;
let editorId: string;
let editBase: string | undefined;
let editSequence = 0;
let concurrentEdit = false;
let cachedTaskId: string | undefined;
let openingReprocess = false;
let generation = 0;
let popupOpenedAt = performance.now();
let timer: ReturnType<typeof setTimeout> | undefined;
const saves = new Map<EditableLeaf, Promise<void>>();
const editErrors = new Map<EditableLeaf, unknown>();
let resultMode: 'structured' | 'legacy' | null = null;
let resultReady = false;
let sourcePreview = false;
let sourceUrl = '';
let sourceTabId: number | undefined;
let reloadPopup = () => window.location.reload();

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
	if (sourceUrl && (task?.state === 'FAILED' || task?.state === 'CANCELLED')) updateControls();
	originalPopupReadyResolve(success);
}

function localize(): void {
	element('cancel').textContent = text.cancel;
	element('process-video').textContent = text.retry;
	element('reprocess').textContent = text.reprocess;
	if (task?.state === 'FAILED' && !failedSource()) return;
	const problem = failedSource() ? 'unknown' : !task || terminal(task) ? pending?.subtitleProblem : undefined;
	const hasOriginal = task?.state === awaitingSubtitleChoice || !!pending?.original_subtitles?.length;
	const subtitleDecision = task?.state === awaitingSubtitleDecision;
	element('confirmation-title').textContent = subtitleDecision ? text.subtitleAlignmentPrompt
		: problem ? (problem === 'failed' ? text.subtitleFailed : text.subtitleUnknown)
		: !hasOriginal && (task?.state === 'CANCELLED' || !element('error').hidden)
		? text.retryPrompt : text.confirm;
	element('yes').textContent = text.yes;
	element('no').textContent = subtitleDecision ? text.skipSubtitleDiarization : problem ? text.retry : hasOriginal ? text.useOriginal : text.no;
	element('keep-speakers').textContent = text.keepSpeakers;
}

function setStatus(value: string): void {
	const status = element('status');
	if (status.textContent !== value) status.textContent = value;
}

function setError(error: unknown, updateStatus = true): void {
	const target = element('error');
	const native = error instanceof NativeError ? error : null;
	const localized = native && Object.prototype.hasOwnProperty.call(text.errors, native.code)
		? (text.errors as Record<string, string>)[native.code].trim() : '';
	const message = localized || native?.message.trim() || text.failed;
	target.textContent = message;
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

function renderStages(stages: TaskStage[]): void {
	const container = element('progress');
	const rows = stages.map((stage, index) => {
		let row = container.children[index] as HTMLElement | undefined;
		if (row?.dataset.stage !== stage.name) {
			row = document.createElement('div');
			row.dataset.stage = stage.name;
			row.innerHTML = '<div class="stage-label"><span></span><span></span></div>' +
				'<div class="stage-track" role="progressbar" aria-valuemin="0" aria-valuemax="100"><span class="stage-fill"></span></div>';
		}
		const track = row.lastElementChild!;
		const fill = track.firstElementChild as HTMLElement;
		const name = text.stages[stage.name];
		const percent = stage.mode === 'determinate' ? stage.progress : null;
		row.firstElementChild!.firstElementChild!.textContent = name;
		row.firstElementChild!.lastElementChild!.textContent = percent === null ? '' : `${percent}%`;
		track.setAttribute('aria-label', name);
		if (percent === null) track.removeAttribute('aria-valuenow');
		else track.setAttribute('aria-valuenow', String(percent));
		fill.style.width = percent === null ? '' : `${percent}%`;
		return row;
	});
	if (rows.length !== container.children.length || rows.some((row, i) => row !== container.children[i])) {
		container.replaceChildren(...rows);
	}
	container.hidden = !rows.length;
}

export function videoExportState(): 'waiting' | 'blocked' | 'ready' {
	if (!sourceUrl) return 'ready';
	if (startingTranscription || applyingDiarizationChange || settlingResult || (task && !terminal(task))) return 'waiting';
	if (task?.state === 'FAILED' || task?.state === 'CANCELLED' || !element('error').hidden) return 'blocked';
	if (!resultReady || diarizationChange || !element('confirmation').hidden) return 'waiting';
	return 'ready';
}

function updateControls(loading = false): void {
	const active = !!task && !terminal(task);
	const subtitleDecision = task?.state === awaitingSubtitleDecision && !cancelling;
	const cleaningUp = cancelling || task?.state === 'CANCELLING';
	const subtitleChoice = task?.state === awaitingSubtitleChoice && !cleaningUp;
	const locked = active || applyingDiarizationChange || startingTranscription || settlingResult;
	const editable = !locked && (resultMode ? resultReady : sourcePreview ||
		(originalPopupSucceeded && (task?.state === 'FAILED' || task?.state === 'CANCELLED')));
	const progressSection = element('transcription-progress');
	const confirmation = element('confirmation');
	if (subtitleDecision || subtitleChoice || (failedSource() && !startingTranscription)) confirmation.hidden = false;
	else if (active || startingTranscription || task?.state === 'FAILED') confirmation.hidden = true;
	// Subtitle prompts live in the Content area; keep it visible while one is shown.
	progressSection.hidden = !active && confirmation.hidden;
	// Only a subtitle/alignment decision owns the Content area. The retry prompt
	// shown on CANCELLED/error recovery must leave the restored editor visible.
	const decisionOnly = subtitleDecision || subtitleChoice ||
		(!confirmation.hidden && element('error').hidden && task?.state !== 'CANCELLED');
	element('note-content-container').classList.toggle('subtitle-decision', decisionOnly);
	for (const id of ['yes', 'no']) {
		element<HTMLButtonElement>(id).disabled = (subtitleDecision || subtitleChoice) && resolvingSubtitleDecision;
	}
	const stages = active && !subtitleDecision && !subtitleChoice && !cleaningUp ? task?.stages ?? [] : [];
	renderStages(stages);
	element('status').hidden = !confirmation.hidden || (stages.length > 0 && task?.state !== 'GENERATING_MARKDOWN');
	const cancelled = element('cancelled-status');
	cancelled.hidden = task?.state !== 'CANCELLED';
	if (!cancelled.hidden) cancelled.textContent = text.cancelled;
	markdownField().hidden = active || (resultReady && startingTranscription) ||
		(settlingResult && task?.state === 'COMPLETED');
	markdownField().readOnly = !editable;
	titleField().readOnly = !editable;
	propertiesToggle().disabled = resultMode !== 'structured' || !editable;
	properties().querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach(field => {
		field.disabled = resultMode === 'structured' ? !editable : locked;
	});
	element('action-buttons').classList.toggle('transcribing', locked);
	element('cancel').hidden = !active;
	element<HTMLButtonElement>('cancel').disabled = cleaningUp;
	element('process-video').hidden = task?.state !== 'FAILED' || failedSource();
	element('reprocess').hidden = !resultReady || locked || !cacheVersion;
	element<HTMLButtonElement>('clip-btn').disabled = loading || locked || decisionOnly ||
		(!originalPopupSucceeded && markdownField().dataset.clipperPlusMarkdown !== 'true');
	element('diarization-confirmation').hidden = !diarizationChange || locked || task?.state === 'FAILED';
	if (diarizationChange) {
		const remove = diarizationChange === 'remove';
		element('diarization-confirmation-title').textContent = remove ? text.removeSpeakersPrompt : text.reprocessPrompt;
		element('change-speakers').textContent = remove ? text.removeSpeakers : text.addSpeakers;
	}
	document.dispatchEvent(new Event('video-editor-state'));
}

function renderProperties(result: VideoResult): void {
	properties().dataset.videoResult = 'true';
	const rows = (Object.keys(videoPropertyTypes) as VideoProperty[]).map(key => {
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
		return createPopupProperty(key, videoPropertyTypes[key], field);
	});
	properties().replaceChildren(...rows);
	initializeIcons(properties());
}

function showDrafts(drafts: Draft[]): void {
	const container = element('unsaved-edits');
	container.replaceChildren();
	for (const draft of drafts) {
		const details = document.createElement('details');
		const summary = document.createElement('summary');
		summary.textContent = text.unsavedDraft + ' (' + draft.leaf + ')';
		const field = document.createElement('textarea');
		field.readOnly = true;
		field.value = draft.value;
		const discard = document.createElement('button');
		discard.textContent = text.discardDraft;
		discard.onclick = async () => {
			const reply = await chrome.runtime.sendMessage({ action: 'videomind', discardDraft: draft.key });
			if (reply?.discarded) details.remove();
		};
		details.append(summary, field, discard);
		container.append(details);
	}
}

function displayCached(entry: EditorEntry, isDiarization: boolean, url: string, editError?: CachedResponse['edit_error'],
	currentTaskId?: string, drafts: Draft[] = []): void {
	clearError();
	sourceUrl = url;
	editBase = cacheVersion = entry.cache_version;
	editorId = crypto.randomUUID();
	editSequence = 0;
	concurrentEdit = false;
	showDrafts(drafts);
	cachedTaskId = currentTaskId;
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
	const editor = editorId;
	const operation = request<{ cache_version?: string; previous_version?: string }>(command, {
		url: sourceUrl, ...payload,
		...(editBase ? { cache_version: editBase, editor_id: editor, sequence: ++editSequence } : {}),
	}).then(result => {
		if (editor !== editorId || !result.cache_version || result.cache_version === cacheVersion) return;
		if (result.previous_version && result.previous_version !== cacheVersion) concurrentEdit = true;
		cacheVersion = result.cache_version;
	});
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
	if (!resultReady || settlingResult) return null;
	const url = sourceUrl;
	const epoch = generation;
	await flushEditedMarkdown();
	const version = cacheVersion;
	if (!await currentTabStillMatches(url, epoch)) return null;
	const cached = await request<CachedResponse>('GET_CACHED_MARKDOWN', { url, structured: true });
	if (!await currentTabStillMatches(url, epoch)) return null;
	if (!cached.entry || cached.active_task || cached.entry.cache_version !== version || version !== cacheVersion) {
		throw new NativeError('VIDEO_CACHE_CHANGED', text.errors.VIDEO_CACHE_CHANGED, true);
	}
	if (cached.edit_error) throw new NativeError(cached.edit_error.error.code, cached.edit_error.error.message, cached.edit_error.error.retryable);
	return cached.entry;
}

function taskLabel(current: Task): string {
	const states: Record<string, string> = {
		QUEUED: text.queued, WAITING_FOR_VIDEO_SOURCE: text.inspect, DOWNLOADING: text.downloading,
		TRANSCRIBING: text.transcribing, DIARIZING: text.diarizing, GENERATING_MARKDOWN: text.generating,
		COMPLETED: text.completed, FAILED: text.failed, CANCELLING: text.cancelling, CANCELLED: text.cancelled,
	};
	return states[current.state] || text.ready;
}

function displayTask(current: Task | null): void {
	const previousState = task?.state;
	const wasWaiting = waitsForSubtitles(task);
	task = current;
	if (!current || terminal(current)) cancelling = false;
	if (current) setStatus(taskLabel(current));
	if (wasWaiting && previousState !== current?.state) element('confirmation').hidden = true;
	if ((wasWaiting || waitsForSubtitles(current)) && previousState !== current?.state) localize();
	updateControls();
}

function stopFailedTask(current: Task): void {
	advanceGeneration();
	startingTranscription = false;
	settlingResult = false;
	applyingDiarizationChange = false;
	resolvingSubtitleDecision = false;
	diarizationChange = null;
	pending = null;
	element('confirmation').hidden = true;
	displayFailedTask(current);
}

function displayFailedTask(current: Task): void {
	displayTask(current);
	if (failedSource()) localize();
	const error = current.error;
	setError(error && new NativeError(error.code, error.message, error.retryable), false);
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
	settlingResult = false;
	cancelling = false;
	resolvingSubtitleDecision = false;
	diarizationChange = null;
	applyingDiarizationChange = false;
	loadReprocessInput = undefined;
	cacheVersion = undefined;
	cachedTaskId = undefined;
	openingReprocess = false;
	sourceTabId = undefined;
	sourceUrl = '';
	resultMode = null;
	resultReady = false;
	sourcePreview = false;
	return generation;
}

async function currentTabStillMatches(url: string, epoch: number): Promise<boolean> {
	if (epoch !== generation || url !== sourceUrl) return false;
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	if (epoch !== generation) return false;
	if (tab?.id === sourceTabId && tab?.url === url) return true;
	nextGeneration();
	element('confirmation').hidden = true;
	document.querySelector('.clipper')?.setAttribute('inert', '');
	reloadPopup();
	return false;
}

async function detectVideoPage(tab: chrome.tabs.Tab | undefined): Promise<TranscriptionInput | null> {
	if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) return null;
	const url = tab.url;
	let candidate = isVideoUrl(url);
	if (!candidate) {
		try {
			const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({
				video: !!document.querySelector('video') ||
					Array.from(document.querySelectorAll<HTMLMetaElement>(
						'meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"]',
					)).some(meta => /^(https?:)?\/\/\S+/i.test(meta.content.trim())) ||
					/^video(?:\.|$)/i.test(document.querySelector<HTMLMetaElement>('meta[property="og:type"]')?.content.trim() || ''),
				frames: Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[src]'), frame => frame.src),
			}) });
			candidate = !!result?.result?.video || !!result?.result?.frames?.some(isVideoUrl);
		} catch { return null; }
	}
	return candidate ? { url, metadata: { title: tab.title || '', url } } : null;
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

async function runTranscription(input: TranscriptionInput, epoch: number, replaceVersion?: string,
	retry?: { tabId: number; taskId: string; createNew?: boolean; forceWhisper?: boolean }): Promise<void> {
	const { url, original_subtitles } = input;
	if (!await currentTabStillMatches(url, epoch)) return;
	setStatus(text.queued);
	const command = original_subtitles ? 'START_SUBTITLE_PROCESSING' : 'START_TRANSCRIPTION';
	const accepted = await request<{ task_id: string }>(command, {
		...(retry?.forceWhisper ? { force_whisper: true } : {}),
		...input, ...(replaceVersion ? { replace_cache_version: replaceVersion } : {}),
		...(retry ? { source_tab_id: retry.tabId, restart: { failed_task_id: retry.taskId, ...(retry.createNew ? { create_new: true } : {}) } } : {}),
	});
	measure(original_subtitles ? 'original_subtitle_task_started' : 'T5_whisper_task_started', popupOpenedAt);
	if (!await currentTabStillMatches(url, epoch)) return;
	cancelling = false;
	task = { task_id: accepted.task_id, kind: 'transcription', source_url: url,
		state: 'QUEUED', stages: [], message: '', error: null, result: null };
	sourceUrl = url;
	startingTranscription = false;
	applyingDiarizationChange = false;
	updateControls();
	await poll(epoch, url, accepted.task_id);
}

async function startProcessing(useOriginal: boolean, epoch = generation): Promise<void> {
	if (!pending || epoch !== generation || startingTranscription || applyingDiarizationChange || settlingResult ||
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
	if (!task || !waitsForSubtitles(task) || resolvingSubtitleDecision || cancelling) return;
	const active = task;
	const epoch = advanceGeneration();
	const url = sourceUrl;
	resolvingSubtitleDecision = true;
	clearError();
	updateControls();
	try {
		if (!await currentTabStillMatches(url, epoch)) return;
		const command = active.state === awaitingSubtitleChoice ? 'RESOLVE_SUBTITLE_CHOICE' : 'RESOLVE_SUBTITLE_ALIGNMENT';
		const snapshot = await request<TaskStatus>(command, {
			task_id: active.task_id, use_whisper: useWhisper,
		});
		await poll(epoch, url, active.task_id, false, snapshot);
	} catch (error) {
		if (await currentTabStillMatches(url, epoch) && task?.task_id === active.task_id && !terminal(task)) {
			setError(error, false);
			schedulePoll(epoch, url, active.task_id, true);
		}
	} finally {
		if (epoch === generation) {
			resolvingSubtitleDecision = false;
			updateControls();
		}
	}
}

async function applyDiarizationChange(): Promise<void> {
	if (!diarizationChange || !cacheVersion || applyingDiarizationChange || startingTranscription || settlingResult || (task && !terminal(task))) return;
	const change = diarizationChange;
	const epoch = advanceGeneration();
	const url = sourceUrl;
	applyingDiarizationChange = true;
	clearError();
	setStatus(change === 'remove' ? text.completed : text.queued);
	updateControls();
	try {
		await flushEditedMarkdown();
		if (concurrentEdit) throw new NativeError('VIDEO_CACHE_CHANGED', text.errors.VIDEO_CACHE_CHANGED);
		const version = cacheVersion;
		if (!await currentTabStillMatches(url, epoch)) return;
		if (change === 'remove') {
			const { entry } = await request<{ entry: EditorEntry }>('REMOVE_CACHED_SPEAKERS', { url, cache_version: version, structured: true });
			if (await currentTabStillMatches(url, epoch)) displayCached(entry, false, url, undefined, cachedTaskId);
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

function resumeTask(current: Task, url: string, epoch: number): void {
	sourceUrl = url;
	settlingResult = false;
	clearError();
	element('confirmation').hidden = true;
	displayTask(current);
	schedulePoll(epoch, url, current.task_id);
}

async function readCached(url: string, stillObserving: () => Promise<boolean>): Promise<CachedResponse | undefined> {
	const read = () => request<CachedResponse>('GET_CACHED_MARKDOWN', { url, structured: true });
	let cached = await read();
	if (cached.entry && !cached.active_task && !originalPopupReadySignalled) {
		await originalPopupReady;
		if (!await stillObserving()) return;
		// The upstream editor may take seconds to initialize. Recheck before painting saved text.
		cached = await read();
	}
	if (await stillObserving()) return cached;
}

async function poll(epoch: number, url: string, taskId: string, retrying = false, snapshot?: TaskStatus): Promise<void> {
	if (epoch !== generation) return;
	const stillObserving = async () => await currentTabStillMatches(url, epoch) &&
		(task?.task_id === taskId || (!task && settlingResult));
	try {
		const { task: latest, matches_source } = snapshot ?? await request<TaskStatus>('GET_TASK_STATUS', { url, task_id: taskId, structured: true }).catch(error => {
			if (error instanceof NativeError && error.code === 'TASK_NOT_FOUND') return { task: null, matches_source: false };
			throw error;
		});
		if (!await stillObserving()) return;
		if (latest && (latest.task_id !== taskId || !(matches_source ?? latest.source_url === task?.source_url))) {
			schedulePoll(epoch, url, taskId, retrying);
			return;
		}
		if (retrying || latest?.state === 'COMPLETED') clearError();
		if (latest && !terminal(latest)) {
			displayTask(latest);
			schedulePoll(epoch, url, taskId);
			return;
		}
		settlingResult = true;
		displayTask(latest);

		const cached = await readCached(url, stillObserving);
		if (!cached || epoch !== generation) return;
		if (cached.active_task) {
			resumeTask(cached.active_task, url, epoch);
			return;
		}
		if (cached.source_task?.state === 'FAILED') {
			if (cached.entry) displayCached(cached.entry, cached.IsDiarization, url, cached.edit_error, cached.source_task.task_id, cached.unsaved);
			stopFailedTask(cached.source_task);
			return;
		}
		if (!cached.entry && (latest?.state === 'COMPLETED' || resultReady)) {
			throw new NativeError('VIDEO_CACHE_CHANGED', text.errors.VIDEO_CACHE_CHANGED);
		}
		if (cached.source_task?.task_id !== latest?.task_id) displayTask(cached.source_task ?? null);
		settlingResult = false;
		if (cached.entry) displayCached(cached.entry, cached.IsDiarization, url, cached.edit_error, cached.source_task?.task_id, cached.unsaved);
		else {
			if (!latest) setStatus(text.ready);
			updateControls();
		}
	} catch (error) {
		if (!await stillObserving()) return;
		if (task?.state === 'FAILED') {
			stopFailedTask(task);
			return;
		}
		if (task?.state === 'CANCELLED') {
			settlingResult = false;
			updateControls();
		} else if (error instanceof NativeError && error.retryable) {
			schedulePoll(epoch, url, taskId, true);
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
	element('keep-speakers').addEventListener('click', () => {
		diarizationChange = null;
		updateControls();
	});
	element('change-speakers').addEventListener('click', () => { void applyDiarizationChange(); });
	element('cancel').addEventListener('click', async () => {
		if (!task || terminal(task) || cancelling || task.state === 'CANCELLING') return;
		const active = task;
		const epoch = advanceGeneration();
		const url = sourceUrl;
		cancelling = true;
		resolvingSubtitleDecision = false;
		setStatus(text.cancelling);
		updateControls();
		try {
			if (!await currentTabStillMatches(url, epoch)) return;
			const snapshot = await request<TaskStatus>('CANCEL_TASK', { task_id: active.task_id });
			await poll(epoch, url, active.task_id, false, snapshot);
		} catch (error) {
			if (await currentTabStillMatches(url, epoch) && task?.task_id === active.task_id && !terminal(task)) {
				cancelling = false;
				displayTask(task);
				setError(error, false);
				schedulePoll(epoch, url, active.task_id, true);
			}
		}
	});
	window.addEventListener('pagehide', () => {
		advanceGeneration();
	}, { once: true });
}

/** The upstream popup owns extraction and rendering; only video pages use the engine cache. */
export async function initializeVideoPopupIfNeeded(activeUrl: string | undefined,
	getOriginalContent: () => Promise<ContentResponse | null>, onVideoReady: () => void = () => {},
	reload: () => void = () => window.location.reload()): Promise<void> {
	const epoch = nextGeneration();
	reloadPopup = reload;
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
	if (!candidate || !tab.id || candidate.url !== pageUrl || epoch !== generation) return;
	const tabId = sourceTabId = tab.id;
	sourceUrl = pageUrl;
	if (!await currentTabStillMatches(pageUrl, epoch)) return;
	const { code } = await getEffectiveLanguage().catch(() => ({ code: '' }));
	if (epoch !== generation) return;
	text = texts(interfaceLanguage(code));
	localize();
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

	const restoreEditor = async (operation: number, error: unknown) => {
		if (!await currentTabStillMatches(pageUrl, operation)) return;
		setError(error, false);
		const ready = await originalPopupReady;
		if (!await currentTabStillMatches(pageUrl, operation) || (task && !terminal(task))) return;
		sourcePreview = ready;
		updateControls();
	};

	const prepareInput = async (operation: number) => {
		if (pending) return true;
		const extracted = await getOriginalContent().catch(() => null);
		const ready = await originalPopupReady;
		measure('original_extraction', detectionStarted);
		measure('T2_original_extraction_completed', popupOpenedAt);
		if (!await currentTabStillMatches(pageUrl, operation) || !ready || !extracted) return false;
		const readyStarted = performance.now();
		const input = transcriptionInput(candidate, extracted);
		if (extracted.subtitleLanguage) input.metadata.subtitle_language = extracted.subtitleLanguage;
		const transcriptHtml = defuddleTranscript(extracted.content);
		input.original_subtitles = readOriginalSubtitles(extracted, transcriptHtml);
		originalTranscriptBlocks = transcriptBlocks(extracted, transcriptHtml, pageUrl);
		pending = input;
		if (!input.original_subtitles?.length && extracted.subtitleStatus !== 'absent') {
			pending.subtitleProblem = extracted.subtitleStatus === 'failed' ? 'failed' : 'unknown';
		}
		sourcePreview = true;
		updateControls();
		measure('transcript_detection', readyStarted);
		measure('T3_transcript_detection_completed', popupOpenedAt);
		return true;
	};

	const resume = (current: Task, operation: number) => {
		resumeTask(current, pageUrl, operation);
		onVideoReady();
		measure('task_progress_rendered', popupOpenedAt);
	};

	const loadVideo = async (operation: number, current: Task | null, matchesSource: boolean) => {
		clearError();
		let settled = matchesSource && current?.state === 'CANCELLED' ? current : null;
		const failed = matchesSource && current?.state === 'FAILED' ? current : null;
		if (failed) {
			displayFailedTask(failed);
			onVideoReady();
		}
		try {
			const cacheStarted = performance.now();
			let cached: CachedResponse | undefined;
			try {
				cached = await readCached(pageUrl, () => currentTabStillMatches(pageUrl, operation));
			} catch (error) {
				if (failed && await currentTabStillMatches(pageUrl, operation)) {
					stopFailedTask(failed);
					return;
				}
				if (!settled) throw error;
				if (!await currentTabStillMatches(pageUrl, operation)) return;
				setError(error, false);
			}
			measure('cache_lookup', cacheStarted);
			measure('T1_history_lookup_completed', popupOpenedAt);
			if (!await currentTabStillMatches(pageUrl, operation)) return;
			if (!cached?.entry && cached?.unsaved) showDrafts(cached.unsaved);
			if (cached?.active_task) {
				resume(cached.active_task, operation);
				return;
			}
			if (cached?.source_task?.state === 'FAILED') {
				if (cached.entry) displayCached(cached.entry, cached.IsDiarization, pageUrl, cached.edit_error, cached.source_task.task_id, cached.unsaved);
				stopFailedTask(cached.source_task);
				onVideoReady();
				return;
			}
			if (failed) displayTask(null);
			if (cached?.source_task) settled = cached.source_task.state === 'CANCELLED' ? cached.source_task : null;
			if (cached?.entry) {
				element('confirmation').hidden = true;
				if (settled) displayTask(settled);
				displayCached(cached.entry, cached.IsDiarization, pageUrl, cached.edit_error, cached.source_task?.task_id, cached.unsaved);
				onVideoReady();
				return;
			}

			if (settled) {
				displayTask(settled);
				onVideoReady();
			}
			if (!await prepareInput(operation) || operation !== generation) {
				if (operation === generation) await restoreEditor(operation, new NativeError('VIDEO_REPROCESS_SOURCE_UNAVAILABLE', text.failed));
				return;
			}
			const hasTranscript = !!pending?.original_subtitles?.length;
			if (current && !terminal(current)) {
				setError(new NativeError('TASK_BUSY', text.busy), false);
				updateControls();
				return;
			}
			if (hasTranscript || pending?.subtitleProblem || settled) {
				localize();
				element('confirmation').hidden = false;
				if (!settled) setStatus(element('confirmation-title').textContent || text.confirm);
				updateControls();
			} else await startProcessing(false, operation);
		} catch (error) {
			await restoreEditor(operation, error);
		}
	};

	const processVideo = element<HTMLButtonElement>('process-video');
	const retryTask = async (forceWhisper = false) => {
		if (task?.state !== 'FAILED' || startingTranscription) return;
		const failed = task;
		const operation = advanceGeneration();
		startingTranscription = true;
		clearError();
		element('confirmation').hidden = true;
		displayTask(null);
		try {
			await flushEditedMarkdown();
			await runTranscription(candidate, operation, undefined, { tabId, taskId: failed.task_id, forceWhisper });
		} catch (error) {
			if (!await currentTabStillMatches(pageUrl, operation)) return;
			if (error instanceof NativeError && ['TASK_BUSY', 'VIDEO_CACHE_CHANGED'].includes(error.code)) {
				const cached = await request<CachedResponse>('GET_CACHED_MARKDOWN', { url: pageUrl, structured: true }).catch(() => null);
				if (!await currentTabStillMatches(pageUrl, operation)) return;
				const latest = cached?.active_task ?? cached?.source_task;
				if (!editErrors.size && cached && latest?.task_id === failed.task_id && error.code === 'VIDEO_CACHE_CHANGED') {
					if (cached.entry) {
						displayCached(cached.entry, cached.IsDiarization, pageUrl, cached.edit_error, failed.task_id, cached.unsaved);
						setError(new NativeError('RETRY_CHANGED', text.retryChanged), false);
						return;
					}
					if (window.confirm(text.retryDeleted)) {
						try {
							await runTranscription(candidate, operation, undefined, { tabId, taskId: failed.task_id, createNew: true, forceWhisper });
						} catch (startFailure) {
							displayTask(failed);
							setError(startFailure);
						}
						return;
					}
				}
				const snapshot = await request<TaskStatus>('GET_TASK_STATUS', { url: pageUrl, structured: true }).catch(() => null);
				if (!await currentTabStillMatches(pageUrl, operation)) return;
				if (snapshot?.matches_source && snapshot.task?.task_id !== failed.task_id) {
					startingTranscription = false;
					if (snapshot.task && !terminal(snapshot.task)) resume(snapshot.task, operation);
					else await loadVideo(operation, snapshot.task, true);
					return;
				}
			}
			displayTask(failed);
			setError(error);
		} finally {
			if (operation === generation) {
				startingTranscription = false;
				updateControls();
			}
		}
	};

	processVideo.onclick = () => retryTask();
	element('yes').onclick = () => {
		if (waitsForSubtitles(task)) void resolveSubtitleDecision(true);
		else if (failedSource()) void retryTask(true);
		else void startProcessing(false);
	};
	element('no').onclick = () => {
		if (waitsForSubtitles(task)) void resolveSubtitleDecision(false);
		else if (failedSource()) void retryTask();
		else if (pending?.subtitleProblem) reloadPopup();
		else if (pending?.original_subtitles?.length) void startProcessing(true);
		else {
			element('confirmation').hidden = true;
			setStatus(text.ready);
			updateControls();
		}
	};

	const reprocess = element<HTMLButtonElement>('reprocess');
	reprocess.onclick = async () => {
		if (reprocess.hidden || openingReprocess || !cacheVersion) return;
		const operation = generation;
		openingReprocess = true;
		try {
			await flushEditedMarkdown();
			if (concurrentEdit) throw new NativeError('VIDEO_CACHE_CHANGED', text.errors.VIDEO_CACHE_CHANGED);
			const params = new URLSearchParams({ url: pageUrl, tab: String(tabId), version: cacheVersion });
			if (cachedTaskId) params.set('task', cachedTaskId);
			const page = chrome.runtime.getURL('reprocess.html');
			const url = `${page}#${params}`;
			const existing = (await chrome.tabs.query({ url: page + '*' })).find(tab => tab.url === url);
			if (!await currentTabStillMatches(pageUrl, operation)) return;
			if (existing) {
				await chrome.windows.update(existing.windowId, { focused: true });
				return;
			}
			const width = 380, height = 210;
			const screen = window.screen as Screen & { availLeft?: number; availTop?: number };
			await chrome.windows.create({
				url, type: 'popup', width, height,
				left: (screen.availLeft ?? 0) + Math.max(0, Math.round((screen.availWidth - width) / 2)),
				top: (screen.availTop ?? 0) + Math.max(0, Math.round((screen.availHeight - height) / 2)),
			});
		} catch (error) {
			if (await currentTabStillMatches(pageUrl, operation)) setError(error, false);
		} finally {
			openingReprocess = false;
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
			} else await restoreEditor(epoch, error);
			return;
		}
		if (!await currentTabStillMatches(pageUrl, epoch)) return;
		const current = snapshot.task;
		const matchesSource = snapshot.matches_source ?? (current?.source_url === pageUrl);
		if (current && !terminal(current) && matchesSource) {
			resume(current, epoch);
			return;
		}
		await loadVideo(epoch, current, matchesSource);
	};
	await observe();
}

