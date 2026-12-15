// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireSubtitles } from './subtitle-acquisition';

const youtube = 'https://www.youtube.com/watch?v=current';
const generic = 'https://example.org/video';
const trackUrl = 'https://www.youtube.com/api/timedtext?v=current&lang=en';
const xml = '<transcript><text start="1.25" dur="0.5">First &amp; second</text><text start="4">Last</text></transcript>';
const player = (baseUrl?: string, videoId = 'current') => ({
	videoDetails: { videoId }, playabilityStatus: { status: 'OK' },
	captions: { playerCaptionsTracklistRenderer: { captionTracks: baseUrl ? [{ baseUrl, languageCode: 'en' }] : [] } },
});
const pending = (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
	init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
});
const network = vi.fn(pending);
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('fetch', network.mockReset());
	document.body.innerHTML = '<main>Video description</main>';
});
afterEach(() => {
	window.dispatchEvent(new Event('pagehide'));
	document.body.replaceChildren();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function videoWith(...tracks: EventTarget[]) {
	const video = document.createElement('video');
	const list = Object.assign(tracks, {
		addEventListener: video.addEventListener.bind(video),
	});
	Object.defineProperties(video, { textTracks: { value: list }, readyState: { value: 1 } });
	document.body.append(video);
	return video;
}
const cue = { text: 'Original', startTime: 2.25, endTime: 3.75 };
const track = (mode: string, language: string, cues: typeof cue[] = []) =>
	Object.assign(new EventTarget(), { kind: 'captions', mode, language, cues });

describe('HTML5 text tracks', () => {
	it('uses showing cues immediately and preserves only real, ordered times', async () => {
		videoWith(track('hidden', 'en', [cue]), track('showing', 'ja', [
			{ ...cue, text: '日本語' }, { ...cue, text: '終', endTime: 1 },
			{ ...cue, text: '時刻なし', startTime: NaN }, { ...cue, text: ' ' },
		]));
		const result = await acquireSubtitles(youtube);
		expect(result).toMatchObject({ status: 'extracted', language: 'ja' });
		expect(result.cues).toEqual([
			{ text: '日本語', start: 2.25, end: 3.75 }, { text: '終', start: 2.25 }, { text: '時刻なし' },
		]);
		expect(network).not.toHaveBeenCalled();
	});

	it('loads a disabled default track, then restores it and cancels pending requests', async () => {
		const preferred = track('disabled', 'ja');
		const video = videoWith(track('hidden', 'en', [cue]), preferred);
		const element = document.createElement('track');
		element.default = true;
		element.src = 'captions.vtt';
		Object.defineProperties(element, { track: { value: preferred }, readyState: { value: 0 } });
		video.append(element);
		const reading = acquireSubtitles(youtube);
		expect(preferred.mode).toBe('hidden');
		preferred.cues.push({ ...cue, text: '字幕' });
		element.dispatchEvent(new Event('load'));
		expect(await reading).toMatchObject({ language: 'ja', cues: [{ text: '字幕', start: 2.25, end: 3.75 }] });
		expect(preferred.mode).toBe('disabled');
		expect(network).toHaveBeenCalled();
		for (const [, init] of network.mock.calls) expect(init?.signal?.aborted).toBe(true);
	});

	it('observes a late player while the web API is pending', async () => {
		const reading = acquireSubtitles(youtube);
		await advance(150);
		videoWith(track('hidden', 'en', [cue]));
		expect(await reading).toMatchObject({ status: 'extracted', language: 'en', cues: [{ text: 'Original' }] });
	});

	it('ignores metadata tracks and distinguishes a ready player from an unknown page', async () => {
		const video = videoWith(Object.assign(track('showing', 'en', [cue]), { kind: 'metadata' }));
		expect((await acquireSubtitles(generic)).status).toBe('absent');
		video.remove();
		expect((await acquireSubtitles(generic)).status).toBe('unknown');
	});

	it('ignores native cues owned by the previous video', async () => {
		videoWith(track('showing', 'en', [cue])).setAttribute('data-video-id', 'previous');
		network.mockImplementation(async () => Response.json(player()));
		expect((await acquireSubtitles(youtube)).status).toBe('absent');
	});
});

const row = (text = 'New text', time = '1:02.5', css = 'ytAttributedStringHost') =>
	`<transcript-segment-view-model lang="ja"><span class="ytwTranscriptSegmentViewModelTimestamp">${time}</span>
	<span class="${css}">${text}</span></transcript-segment-view-model>`;
const panel = (rows: string) => `<ytd-engagement-panel-section-list-renderer>${rows}</ytd-engagement-panel-section-list-renderer>`;
function button() {
	const show = document.createElement('button');
	show.setAttribute('aria-label', 'Show transcript');
	document.body.append(show);
	const clicked = vi.fn();
	show.onclick = clicked;
	return clicked;
}

describe('live YouTube transcript layouts', () => {
	it.each([
		['legacy desktop', '<div id="segments-container"><ytd-transcript-segment-renderer lang="ja"><div class="segment-timestamp">1:02.5</div><div class="segment-text">New text</div></ytd-transcript-segment-renderer></div>'],
		['desktop without target-id or container ID', panel(row())],
		['mobile', `<ytm-macro-markers-list-renderer>${row('New text', '1:02.5', 'yt-core-attributed-string')}</ytm-macro-markers-list-renderer>`],
	])('reads %s without network or panel interaction', async (_, html) => {
		document.body.innerHTML = html;
		const clicked = button();
		const result = await acquireSubtitles(youtube);
		expect(result.status).toBe('extracted');
		expect(result.language).toBe('ja');
		expect(result.cues).toEqual([{ start: 62.5, text: 'New text' }]);
		expect(network).not.toHaveBeenCalled();
		expect(clicked).not.toHaveBeenCalled();
	});

	it('skips unrelated panels, stale owners, hidden, malformed and duplicate rows', async () => {
		document.body.innerHTML = panel(row('Comment')).replace('renderer>', 'renderer target-id="comments">') +
			panel(row('Stale')).replace('renderer>', 'renderer video-id="previous">') +
			panel(row('Hidden').replace('lang=', 'aria-hidden="true" lang=') + row('Bad', '1:70') + row('  ') +
				row('Hidden text').replace('class="ytAttributed', 'hidden class="ytAttributed') +
				row().replace('lang=', 'data-end-time="65" lang=') + row() + row('Later', '1:06').replace('lang=', 'data-end-time="4" lang='));
		expect((await acquireSubtitles(youtube)).cues).toEqual([
			{ text: 'New text', start: 62.5, end: 65 }, { text: 'Later', start: 66 },
		]);
	});

	it('ignores retained rows across navigation until their text changes', async () => {
		document.body.innerHTML = panel(row('Previous'));
		document.dispatchEvent(new Event('yt-navigate-start'));
		const reading = acquireSubtitles(youtube);
		await advance();
		expect(network).toHaveBeenCalled();
		document.querySelector('.ytAttributedStringHost')!.textContent = 'Current';
		expect((await reading).cues).toEqual([{ text: 'Current', start: 62.5 }]);
	});

	it.each(['failed', 'slow'])('opens once for a %s API and observes delayed rendering', async mode => {
		if (mode === 'failed') network.mockImplementation(async () => Response.error());
		const clicked = button();
		const reading = acquireSubtitles(youtube);
		if (mode === 'slow') {
			await advance(999);
			expect(clicked).not.toHaveBeenCalled();
			await advance(1);
		} else await advance();
		expect(clicked).toHaveBeenCalledTimes(1);
		document.body.insertAdjacentHTML('beforeend', panel(''));
		await advance(20);
		document.querySelector('ytd-engagement-panel-section-list-renderer')!.innerHTML = row();
		expect((await reading).cues).toEqual([{ text: 'New text', start: 62.5 }]);
		expect(clicked).toHaveBeenCalledTimes(1);
		for (const [, init] of network.mock.calls) expect(init?.signal?.aborted).toBe(true);
	});
});

describe('shared acquisition and cancellation', () => {
	it.each(['player', 'inline'])('finishes via %s before chapters or the competing track', async winner => {
		const inline = trackUrl + '&inline=1';
		document.body.innerHTML = `<script>var ytInitialPlayerResponse = ${JSON.stringify(player(inline))}</script>`;
		const clicked = button();
		let release!: (response: Response) => void;
		const response = new Promise<Response>(resolve => { release = resolve; });
		network.mockImplementation(async (url, init) => {
			if (url.includes('/player?')) return Response.json(player(trackUrl));
			if (url === (winner === 'inline' ? inline : trackUrl)) return response;
			return pending(url, init);
		});
		const reading = acquireSubtitles(youtube);
		expect(acquireSubtitles(youtube)).toBe(reading);
		await advance();
		const urls = network.mock.calls.map(([url]) => url);
		expect(urls).toEqual(expect.arrayContaining([inline, trackUrl, expect.stringContaining('/next?')]));
		expect(urls.filter(url => url.includes('/player?'))).toHaveLength(1);
		release(new Response(xml));
		const result = await reading;
		expect(result.status).toBe('extracted');
		expect(result.language).toBe('en');
		expect(result.cues).toEqual([{ text: 'First & second', start: 1.25, end: 1.75 }, { text: 'Last', start: 4 }]);
		expect(clicked).not.toHaveBeenCalled();
		for (const [, init] of network.mock.calls) expect(init?.signal?.aborted).toBe(true);
	});

	it('requires all three matching playable clients to confirm absence', async () => {
		network.mockImplementation(async () => Response.json(player()));
		expect((await acquireSubtitles(youtube)).status).toBe('absent');
		expect(network.mock.calls.filter(([url]) => url.includes('/player?'))).toHaveLength(3);
	});

	it.each([
		['stale identity', player(trackUrl, 'other'), 'unknown'],
		['unavailable player', {}, 'unknown'],
		['unreadable captions', player(trackUrl), 'failed'],
	] as const)('handles %s without inferring absence', async (_, data, status) => {
		network.mockImplementation(async url => url === trackUrl ? new Response('') : Response.json(data));
		const reading = acquireSubtitles(youtube);
		await advance(8000);
		const result = await reading;
		expect(result.status).toBe(status);
		expect(result.cues).toBeUndefined();
		expect(network.mock.calls.filter(([url]) => url === trackUrl)).toHaveLength(status === 'failed' ? 1 : 0);
	});

	it('treats a reported but empty transcript panel as failed even when all APIs report absence', async () => {
		document.body.innerHTML = '<ytd-engagement-panel-section-list-renderer target-id="transcript" visibility="EXPANDED"></ytd-engagement-panel-section-list-renderer>';
		network.mockImplementation(async () => Response.json(player()));
		const reading = acquireSubtitles(youtube);
		await advance(8000);
		expect((await reading).status).toBe('failed');
	});

	it('does not substitute English API captions for a selected Japanese track', async () => {
		videoWith(track('showing', 'ja'));
		network.mockImplementation(async url => url === trackUrl ? new Response(xml) : Response.json(player(trackUrl)));
		const reading = acquireSubtitles(youtube);
		await advance(8000);
		expect((await reading).status).toBe('failed');
		expect(network.mock.calls.map(([url]) => url)).not.toContain(trackUrl);
	});

	it('bounds an empty expanded panel, native loading and stalled requests by one 8000 ms deadline', async () => {
		document.body.innerHTML = panel('').replace('renderer>', 'renderer target-id="transcript" visibility="EXPANDED">');
		const disabled = track('disabled', 'en');
		videoWith(disabled);
		const done = vi.fn();
		const reading = acquireSubtitles(youtube).then(done);
		await advance(7999);
		expect(done).not.toHaveBeenCalled();
		expect(disabled.mode).toBe('hidden');
		await advance(1);
		expect(done).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
		await reading;
		expect(disabled.mode).toBe('disabled');
		for (const [, init] of network.mock.calls) expect(init?.signal?.aborted).toBe(true);
	});

	it('discards a queued native result and allows immediate reacquisition on the same URL', async () => {
		const selected = track('showing', 'en');
		videoWith(selected);
		const reading = acquireSubtitles(youtube);
		selected.cues.push(cue);
		selected.dispatchEvent(new Event('cuechange'));
		window.dispatchEvent(new Event('popstate'));
		selected.cues = [{ ...cue, text: 'Replacement' }];
		const next = acquireSubtitles(youtube);
		expect((await reading).cues).toBeUndefined();
		expect((await next).cues).toEqual([{ start: 2.25, end: 3.75, text: 'Replacement' }]);
	});

	it('rejects a partial numeric timestamp instead of fabricating a start time', async () => {
		network.mockImplementation(async url => url === trackUrl
			? new Response('<transcript><text start="12oops" dur="3">Broken</text></transcript>')
			: Response.json(player(trackUrl)));
		const reading = acquireSubtitles(youtube);
		await advance(8000);
		const result = await reading;
		expect(result.status).toBe('failed');
		expect(result.result.variables?.transcript).toBeUndefined();
	});

	it('does not return newly mounted rows to an acquisition cancelled by navigation', async () => {
		const reading = acquireSubtitles(youtube);
		await advance();
		document.dispatchEvent(new Event('yt-navigate-start'));
		document.body.innerHTML = panel(row('Different video'));
		const result = await reading;
		expect(result.status).toBe('unknown');
		expect(result.cues).toBeUndefined();
		expect(result.result.variables?.transcript).toBeUndefined();
		for (const [, init] of network.mock.calls) expect(init?.signal?.aborted).toBe(true);
	});
});
