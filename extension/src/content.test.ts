// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://www.youtube.com/watch?v=current"}
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function contentListener() {
	vi.resetModules();
	const { default: browser } = await import('./utils/browser-polyfill');
	const addListener = vi.spyOn(browser.runtime.onMessage, 'addListener');
	await import('./content');
	vi.useFakeTimers();
	return addListener.mock.calls[0][0];
}

it.each(['absent', 'unknown', 'failed'])('only permits an empty restart source for confirmed absence (%s)', async status => {
	const listener = await contentListener();
	document.body.innerHTML = '<main>Video</main>';
	const baseUrl = 'https://www.youtube.com/api/timedtext?v=current';
	vi.stubGlobal('fetch', vi.fn(async (url: string) => {
		if (url === baseUrl) return new Response('');
		if (status === 'unknown') return Response.error();
		const captionTracks = status === 'failed' ? [{ baseUrl, languageCode: 'en' }] : [];
		return Response.json({ videoDetails: { videoId: 'current' }, playabilityStatus: { status: 'OK' },
			captions: { playerCaptionsTracklistRenderer: { captionTracks } } });
	}));
	const response = new Promise(resolve => listener({ action: 'getVideoProcessingSource' }, {}, resolve));
	await vi.advanceTimersByTimeAsync(8000);
	const source = await response;
	if (status === 'absent') {
		expect(source).toMatchObject({ url: document.URL, metadata: { url: document.URL } });
		expect(source).not.toHaveProperty('original_subtitles', expect.any(Array));
	} else expect(source).toBeNull();
});

it.each([
	{ reason: 'rejection', native: false },
	{ reason: 'timeout', native: false },
	{ reason: 'native fast path', native: true },
])('preserves source timing on $reason', async ({ reason, native }) => {
	const listener = await contentListener();
	const { default: Defuddle } = await import('defuddle');
	const baseUrl = 'https://www.youtube.com/api/timedtext?v=current';
	document.head.innerHTML = '<title>Video</title>';
	document.body.innerHTML = '<video></video>';
	// jsdom exposes an array here, while the browser provides an observable TextTrackList.
	Object.defineProperty(document.querySelector('video'), 'textTracks', { value: Object.assign(new EventTarget(), { length: 0 }) });
	if (native) {
		class NativeCue {
			startTime = 1;
			endTime = 3;
			getCueAsHTML() {
				return document.createTextNode('Same caption.');
			}
		}
		vi.stubGlobal('VTTCue', NativeCue);
		const track = document.createElement('track');
		Object.defineProperties(track, {
			readyState: { value: HTMLTrackElement.LOADED },
			track: { value: { kind: 'captions', mode: 'showing', language: 'en', cues: [new NativeCue()] } },
		});
		document.querySelector('video')?.append(track);
	}
	const mountTranscript = () => {
		document.body.insertAdjacentHTML('beforeend',
			'<ytd-engagement-panel-section-list-renderer target-id="engagement-panel-searchable-transcript">' +
			'<div id="segments-container"><ytd-transcript-segment-renderer><span class="segment-timestamp">0:01</span>' +
			'<span class="segment-text">Same caption.</span></ytd-transcript-segment-renderer></div>' +
			'</ytd-engagement-panel-section-list-renderer>');
	};
	const readCaption = vi.fn(async () => '<transcript><text start="1" dur="0.5">Same caption.</text></transcript>');
	vi.stubGlobal('fetch', vi.fn(async (input: string) => {
		if (input === baseUrl) return Object.assign(new Response(), { text: readCaption });
		if (input.includes('/next?')) return Response.json({});
		return Response.json({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl, languageCode: 'en' }] } } });
	}));
	if (!native) {
		const parseAsync = Defuddle.prototype.parseAsync;
		vi.spyOn(Defuddle.prototype, 'parseAsync').mockImplementation(async function (this: InstanceType<typeof Defuddle>) {
			await parseAsync.call(this);
			// Stall the parser itself. Optional chapters no longer keep it pending.
			mountTranscript();
			if (reason === 'rejection') throw new Error('Async extraction failed');
			return new Promise<never>(() => {});
		});
	}
	const parse = vi.spyOn(Defuddle.prototype, 'parse');
	const pageContent = new Promise(resolve => listener({ action: 'getPageContent' }, {}, resolve));
	if (reason === 'timeout') {
		await vi.advanceTimersByTimeAsync(7999);
		expect(parse).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
	} else await vi.advanceTimersByTimeAsync(0);
	const result = await pageContent;
	expect(parse).toHaveBeenCalledOnce();
	expect(result).toMatchObject({ subtitleStatus: 'extracted' });
	if (native) {
		expect(fetch).not.toHaveBeenCalled();
		expect(result).toMatchObject({ subtitleLanguage: 'en', originalSubtitles: [{ start: 1, end: 3, text: 'Same caption.' }] });
	} else {
		expect(readCaption).toHaveBeenCalledOnce();
		expect(result).toMatchObject({ extractedContent: { transcript: expect.stringContaining('Same caption.') } });
		// A synchronous DOM fallback must not borrow the superseded API response's duration.
		expect(result).toHaveProperty('originalSubtitles', [{ start: 1, text: 'Same caption.' }]);
	}
});
