import Defuddle, { type DefuddleOptions, type DefuddleResponse } from 'defuddle';
import type { OriginalSubtitle } from './protocol';
import { captureDefuddleCaptions } from './source-captions';
import { hasTranscriptText, isYouTubeVideo } from './video-input';

export type SubtitleStatus = 'extracted' | 'failed' | 'unknown' | 'absent';
type NativeCaptions = { cues: OriginalSubtitle[]; language: string };
type Acquisition = {
	result: DefuddleResponse;
	cues?: OriginalSubtitle[];
	language?: string;
	status: SubtitleStatus;
};

function currentVideo(url: URL) {
	const youtube = isYouTubeVideo(url);
	const id = url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.replace(/\/$/, '').split('/').pop();
	const videos = Array.from(document.getElementsByTagName('video')).filter(video => {
		if (video.closest('[hidden], [aria-hidden="true"], .ad-showing, [inert]')) return false;
		const owner = video.closest('[video-id], [data-video-id]');
		if (youtube && owner && (owner.getAttribute('video-id') || owner.getAttribute('data-video-id')) !== id) return false;
		return !video.checkVisibility || video.checkVisibility({ visibilityProperty: true });
	});
	const main = videos.filter(video => video.matches('#movie_player video.html5-main-video, .bpx-player-video-wrap video, ytd-reel-video-renderer[is-active] video'));
	if (main.length === 1) return main[0];
	if (videos.length === 1) return videos[0];
	const playing = videos.filter(video => !video.paused && !video.ended);
	return playing.length === 1 ? playing[0] : undefined;
}

function nativeCues(track: TextTrack): OriginalSubtitle[] {
	const result: OriginalSubtitle[] = [];
	for (const cue of Array.from(track.cues ?? [])) {
		const vtt = cue as VTTCue;
		let text = vtt.text;
		try { text = vtt.getCueAsHTML?.().textContent ?? text; } catch { /* Keep plain cue text. */ }
		text = text?.trim();
		if (!text) continue;
		const { startTime: start, endTime: end } = cue;
		const line: OriginalSubtitle = { text };
		if (Number.isFinite(start) && start >= 0) {
			line.start = start;
			if (Number.isFinite(end) && end >= start) line.end = end;
		}
		result.push(line);
	}
	return result;
}

// TextTrackList also includes tracks supplied by a player without <track> elements.
function nativeTracks(url: URL, signal: AbortSignal) {
	let video = currentVideo(url);
	let elements: HTMLTrackElement[] = [];
	let tracks: TextTrack[] = [];
	const enabled = new Set<TextTrack>();
	const watched = new Set<EventTarget>();
	let ready!: (value: NativeCaptions) => void;
	const loaded = new Promise<NativeCaptions>(resolve => { ready = resolve; });
	let settled: (() => void) | undefined;
	const state = { available: false, pending: false, language: '', loaded, read, watch,
		untilSettled: () => new Promise<void>(resolve => { settled = resolve; }) };
	function read(): NativeCaptions | undefined {
		state.pending = false;
		if (!video) return;
		elements = Array.from(video.getElementsByTagName('track'));
		tracks = Array.from(new Set([...Array.from(video.textTracks ?? []), ...elements.map(el => el.track)]))
			.filter(track => track && ['subtitles', 'captions'].includes(track.kind));
		const showing = tracks.find(track => track.mode === 'showing');
		const preferred = showing || elements.find(el => el.default && tracks.includes(el.track))?.track;
		state.language = preferred?.language || '';
		state.available ||= tracks.length > 0;
		state.pending = !video.error && video.readyState === HTMLMediaElement.HAVE_NOTHING &&
			!!(video.currentSrc || video.src || video.querySelector('source'));
		const rank = (track: TextTrack) => track === preferred ? 0 : track.mode === 'hidden' ? 1 : 2;
		for (const track of tracks.sort((a, b) => rank(a) - rank(b))) {
			if (state.language && track !== preferred && track.language?.toLowerCase() !== state.language.toLowerCase()) continue;
			const element = elements.find(el => el.track === track);
			if (element?.readyState === HTMLTrackElement.ERROR) continue;
			try {
				const cues = nativeCues(track);
				if (cues.length) return { cues, language: track.language };
			} catch { continue; }
			state.pending ||= !element || (!!element.src && element.readyState !== HTMLTrackElement.LOADED);
		}
	}
	function check() {
		if (signal.aborted) return;
		video = currentVideo(url);
		const result = read();
		if (result) return ready(result);
		if (!state.pending) settled?.();
		if (!video) return;
		const listen = (target: EventTarget, events: string[]) => {
			if (!target || watched.has(target)) return;
			watched.add(target);
			for (const event of events) target.addEventListener(event, check, { signal });
		};
		listen(video, ['loadedmetadata', 'loadeddata', 'error']);
		listen(video.textTracks, ['addtrack', 'change']);
		for (const track of tracks) listen(track, ['cuechange']);
		for (const el of elements) listen(el, ['load', 'error']);
		for (const track of tracks) {
			if (state.language && track.language?.toLowerCase() !== state.language.toLowerCase()) continue;
			const el = elements.find(el => el.track === track);
			if (el?.readyState === HTMLTrackElement.ERROR || (el && !el.src)) continue;
			if (el?.readyState === HTMLTrackElement.LOADING || (!el && enabled.has(track))) break;
			if (track.mode === 'disabled' && !enabled.has(track)) {
				// Trigger the browser's own VTT loader without showing captions or fetching twice.
				enabled.add(track);
				try { track.mode = 'hidden'; } catch { continue; }
				const cues = read();
				if (cues) ready(cues);
				break;
			}
		}
	}
	function watch() {
		const observer = new MutationObserver(records => {
			if (records.some(record => Array.from(record.addedNodes).some(node =>
				node instanceof Element && (node.matches('video, track') || node.querySelector('video, track'))))) check();
		});
		observer.observe(document, { childList: true, subtree: true });
		signal.addEventListener('abort', () => {
			observer.disconnect();
			for (const track of enabled) if (track.mode === 'hidden') track.mode = 'disabled';
		}, { once: true });
		check();
	}
	return state;
}

const previousRows = new WeakMap<Element, string | null>();
let inFlight: { url: string; signal: AbortSignal; cancel: () => void; promise: Promise<Acquisition> } | undefined;

// YouTube can keep the old engagement panel mounted through a same-document navigation.
document.addEventListener('yt-navigate-start', () => {
	inFlight?.cancel();
	for (const row of Array.from(document.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model'))) {
		previousRows.set(row, row.textContent);
	}
});

export function acquireSubtitles(pageUrl: string): Promise<Acquisition> {
	if (inFlight?.url === pageUrl && !inFlight.signal.aborted) return inFlight.promise;
	inFlight?.cancel();
	const controller = new AbortController();
	const cancel = () => controller.abort();
	const promise = acquire(pageUrl, controller).finally(() => {
		if (inFlight?.promise === promise) inFlight = undefined;
	});
	inFlight = { url: pageUrl, signal: controller.signal, cancel, promise };
	return promise;
}

async function acquire(pageUrl: string, controller: AbortController): Promise<Acquisition> {
	const started = performance.now();
	const { signal } = controller;
	const url = new URL(pageUrl);
	const youtube = isYouTubeVideo(url);
	const bilibili = /(^|\.)bilibili\.com$/.test(url.hostname);
	const native = nativeTracks(url, signal);
	const capture = captureDefuddleCaptions(pageUrl, signal);
	const context: NonNullable<DefuddleOptions['transcriptContext']> = {
		signal, stale: row => previousRows.has(row) && previousRows.get(row) === row.textContent,
	};
	let expired = false;
	const deadline = setTimeout(() => {
		expired = true;
		controller.abort();
	}, 8000);
	const cancel = () => controller.abort();
	window.addEventListener('pagehide', cancel, { signal });
	window.addEventListener('popstate', cancel, { signal });
	const stopped = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
	const options = { url: pageUrl, fetch: capture.fetch, transcriptContext: context };
	// A navigation can abort after a cue was queued. Never reparse the replacement page for the old URL.
	const cancelled = (): Acquisition => ({
		status: 'unknown', result: new Defuddle(document.implementation.createHTMLDocument(), options).parse(),
	});
	const fromNative = ({ cues, language }: NativeCaptions): Acquisition => {
		context.native = true;
		controller.abort();
		const result = new Defuddle(document, options).parse();
		return { result, cues, language, status: 'extracted' };
	};
	try {
		const immediate = native.read();
		if (immediate) return fromNative(immediate);
		const defuddle = new Defuddle(document, { ...options, language: native.language || undefined });
		const parsed = defuddle.parseAsync().catch(() => undefined);
		if (!context.segments) native.watch();
		const first = await Promise.race([native.loaded, parsed, stopped]);
		if (signal.aborted && !expired) return cancelled();
		if (first && 'cues' in first) return fromNative(first);
		const result = first ?? defuddle.parse();
		const transcript = result.variables?.transcript;
		if (context.segments?.length || hasTranscriptText(transcript)) {
			const cues = context.segments ?? capture.select(result.content, transcript, result.language, context.trackUrl);
			return { result, cues, language: youtube ? context.language : result.language, status: 'extracted' };
		}
		const platformAbsent = youtube ? context.absent : bilibili && capture.discovery.absent;
		if (native.pending && !signal.aborted && (!platformAbsent || native.available)) {
			const late = await Promise.race([native.loaded, native.untilSettled(), stopped]);
			if (signal.aborted && !expired) return cancelled();
			if (late) return fromNative(late);
		}
		const video = currentVideo(url);
		const confirmed = youtube || bilibili ? platformAbsent :
			video && !video.error && video.readyState >= HTMLMediaElement.HAVE_METADATA;
		const known = context.available || capture.discovery.available || native.available;
		const status = known ? 'failed' : first && !signal.aborted && confirmed ? 'absent' : 'unknown';
		return { result, status };
	} finally {
		clearTimeout(deadline);
		controller.abort();
		console.info('[Clipper Plus] video_init_timing', { stage: 'subtitle_acquisition',
			duration_ms: Math.round(performance.now() - started), at_ms: Math.round(performance.timeOrigin + performance.now()) });
	}
}
