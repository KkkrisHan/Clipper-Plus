// @vitest-environment jsdom
import Defuddle from 'defuddle';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureDefuddleCaptions } from './source-captions';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function extract(url: string, language?: string, captureFetch = true) {
	const capture = captureDefuddleCaptions(url);
	const doc = new DOMParser().parseFromString('<title>Video</title><main>Video description</main>', 'text/html');
	const result = await new Defuddle(doc, { url, language, fetch: captureFetch ? capture.fetch : undefined }).parseAsync();
	return {
		transcript: result.variables?.transcript,
		cues: capture.select(result.content, result.variables?.transcript, result.language),
	};
}

describe('Defuddle original caption intervals', () => {
	it.each([
		['srv3', '<timedtext><body><p t="100" d="200"><s>>> First</s><s> word</s></p>' +
			'<p t="3000" d="450">Second word.</p></body></timedtext>'],
		['legacy', '<transcript><text start="0.1" dur="0.2">&gt;&gt; First word</text>' +
			'<text start="3" dur="0.45">Second word.</text></transcript>'],
	])('uses the real %s durations in the bundled YouTube extractor', async (_type, xml) => {
		const baseUrl = 'https://www.youtube.com/api/timedtext?v=clip';
		const fetch = vi.fn(async (url: string) => new Response(url === baseUrl ? xml : JSON.stringify(
			url.includes('/player?') ? { captions: { playerCaptionsTracklistRenderer: {
				captionTracks: [{ baseUrl, languageCode: 'en' }],
			} } } : {},
		)));
		vi.stubGlobal('fetch', fetch);
		const { transcript, cues } = await extract('https://www.youtube.com/watch?v=clip');
		expect(transcript).toContain('First word');
		expect(transcript).toContain('Second word.');
		expect(cues).toEqual([
			{ start: .1, end: .3, text: '>> First word' },
			{ start: 3, end: 3.45, text: 'Second word.' },
		]);
		expect(fetch.mock.calls.filter(([url]) => url === baseUrl)).toHaveLength(1);
	});

	it.each([
		{ label: 'valid cues', xml: '<timedtext><body><p t="1250" d="310">Same caption.</p></body></timedtext>', end: 1.56, language: 'ja' },
		{ label: 'a fresh track at a different YouTube path', path: '/timedtext', xml: '<timedtext><body><p t="1250" d="1230">Same caption.</p></body></timedtext>', end: 2.48, language: 'ja' },
		{ label: 'a fresh track URL identifies the previous video', path: '/timedtext', freshVideo: 'previous', xml: '<timedtext><body><p t="1250" d="1230">Same caption.</p></body></timedtext>', end: 2.17, language: 'en' },
		{ label: 'the fresh response redirected to the previous video', redirectVideo: 'previous', xml: '<timedtext><body><p t="1250" d="1230">Same caption.</p></body></timedtext>', end: 2.17, language: 'en' },
		{ label: 'only the fresh track URL identifies the active video', inlineVideo: 'previous', xml: '<timedtext><body><p t="1250" d="310">Same caption.</p></body></timedtext>', end: 1.56, language: 'ja' },
		{ label: 'the fallback track URL identifies the previous video', inlineVideo: 'previous', xml: '<timedtext><body/></timedtext>', noTranscript: true },
		{ label: 'the fresh URL contradicts the selected language', lang: '&lang=en', xml: '<timedtext><body><p t="1250" d="1230">Same caption.</p></body></timedtext>', end: 2.17, language: 'en' },
		{ label: 'the translated URL agrees with the selected language', lang: '&lang=en&tlang=JA', xml: '<timedtext><body><p t="1250" d="310">Same caption.</p></body></timedtext>', end: 1.56, language: 'ja' },
		{ label: 'only cue has the duration attribute first', xml: '<timedtext><body><p d="310" t="1250">Same caption.</p></body></timedtext>', end: 2.17, language: 'en' },
		{ label: 'ignored and recognized cues in one response', xml: '<timedtext><body><p d="310" t="1250">Same caption.</p><p t="1250" d="875">Same caption.</p></body></timedtext>', end: 2.125, language: 'ja' },
		{ label: 'ignored srv3 cue with recognized legacy cue', xml: '<timedtext><body><p d="310" t="1250">Same caption.</p><text start="1.25" dur="0.55">Same caption.</text></body></timedtext>', end: 1.8, language: 'ja' },
		{ label: 'comment resembles a readable cue', xml: '<timedtext><body><!--<p t="1250" d="310">Same caption.</p>--></body></timedtext>', language: 'ja' },
		{ label: 'a valid doctype declaration resembles a readable cue', xml: '<!DOCTYPE timedtext [<!ENTITY sample \'<p t="1250" d="310">Same caption.</p>\'>]><timedtext><body/></timedtext>', language: 'ja' },
		{ label: 'out-of-range code point aborts decoding', xml: '<timedtext><body><p t="1250" d="310">Same caption.</p><p t="3000" d="100">&#x110000;</p></body></timedtext>', end: 2.17, language: 'en' },
		{ label: 'empty XML', xml: '<timedtext><body/></timedtext>', end: 2.17, language: 'en' },
		{ label: 'malformed XML with no cues', xml: '<timedtext><body><broken></body></timedtext>', end: 2.17, language: 'en' },
		{ label: 'unclosed provider error HTML', xml: '<html><body>Temporary error', end: 2.17, language: 'en' },
		{ label: 'malformed XML with blank cues', xml: '<timedtext><body><p t="1250"><s> &#32; </s></p><broken></body></timedtext>', end: 2.17, language: 'en' },
		{ label: 'malformed XML with readable srv3 cues', xml: '<timedtext><body><p t="1250" d="310">Same caption.</p><broken></body></timedtext>', language: 'ja' },
		{ label: 'malformed XML with readable legacy cues', xml: '<transcript><text start="1.25" dur="0.31">Same caption.</text><broken></transcript>', language: 'ja' },
	])('uses the selected YouTube track when the player response arrives first ($label)', async ({
		xml, end, language, noTranscript, path = '/api/timedtext', inlineVideo = 'ordered', freshVideo = 'ordered', redirectVideo, lang = '',
	}) => {
		const url = 'https://www.youtube.com/watch?v=ordered';
		const inline = `https://www.youtube.com/api/timedtext?v=${inlineVideo}&track=inline`;
		const fresh = `https://www.youtube.com${path}?v=${freshVideo}&track=fresh${lang}`;
		const player = (baseUrl: string) => ({ videoDetails: { videoId: 'ordered' },
			captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl, languageCode: baseUrl === fresh ? 'ja' : 'en' }] } } });
		vi.useFakeTimers();
		let finishInline!: (response: Response) => void;
		const inlineResponse = new Promise<Response>(resolve => { finishInline = resolve; });
		const bodyOrder: string[] = [];
		const captionResponse = (source: string, body: string) => Object.assign(new Response(body), {
			text: async () => { bodyOrder.push(source); return body; },
		});
		const fetch = vi.fn(async (input: string, init?: RequestInit) => {
			if (input === inline) return inlineResponse;
			if (input === fresh) {
				const response = captionResponse(fresh, xml);
				if (redirectVideo) Object.defineProperty(response, 'url', { value: fresh.replace(freshVideo, redirectVideo) });
				return response;
			}
			if (input.includes('/next?')) return new Promise<Response>((_, reject) =>
				init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }));
			return Response.json(player(fresh));
		});
		vi.stubGlobal('fetch', fetch);
		const capture = captureDefuddleCaptions(url);
		const doc = new DOMParser().parseFromString(`<script>var ytInitialPlayerResponse = ${JSON.stringify(player(inline))}</script>`, 'text/html');
		const transcriptContext: { signal: AbortSignal; trackUrl?: string } = { signal: new AbortController().signal };
		const parsing = new Defuddle(doc, { url, fetch: capture.fetch, transcriptContext }).parseAsync();
		// Drain the player branch independently. Invalid URLs never reach fetch and redirects skip text().
		await vi.advanceTimersByTimeAsync(0);
		const validFresh = freshVideo === 'ordered' && lang !== '&lang=en';
		const validInline = inlineVideo === 'ordered';
		const requested = fetch.mock.calls.map(([input]) => input).filter(input => input === inline || input === fresh);
		expect(requested).toEqual([...(validInline ? [inline] : []), ...(validFresh ? [fresh] : [])]);
		expect(bodyOrder).toEqual(validFresh && !redirectVideo ? [fresh] : []);
		finishInline(captionResponse(inline, '<timedtext><body><p t="1250" d="920">Same caption.</p></body></timedtext>'));
		const result = await parsing;
		expect(fetch.mock.calls.find(([input]) => input.includes('/next?'))?.[1]?.signal?.aborted).toBe(true);
		if (noTranscript) {
			expect(result.variables?.transcript).toBeUndefined();
			expect(transcriptContext.trackUrl).toBeUndefined();
			return;
		}
		expect(transcriptContext.trackUrl).toBe(language === 'ja' ? fresh : inline);
		if (language === 'en') expect(bodyOrder[bodyOrder.length - 1]).toBe(inline);
		expect(result.language).toBe(language);
		expect(result.variables?.transcript).toContain('Same caption.');
		expect(capture.select(result.content, result.variables?.transcript, result.language, transcriptContext.trackUrl))
			.toEqual(end === undefined ? undefined : [{ start: 1.25, end, text: 'Same caption.' }]);
	});

	it.each([
		'https://www.youtube.com/watch?v=current',
		'https://www.youtube.com/shorts/current?v=previous-video',
		'https://youtu.be/current?v=previous-video',
	])('rejects the stale inline fallback before fetching on %s', async url => {
		const baseUrl = 'https://www.youtube.com/api/timedtext?v=previous-video';
		const player = {
			videoDetails: { videoId: 'previous-video' },
			captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl, languageCode: 'en' }] } },
		};
		const fetch = vi.fn(async (input: string) => input === baseUrl
			? new Response('<transcript><text start="1" dur="0.5">Same caption.</text></transcript>')
			: Response.json({}));
		vi.stubGlobal('fetch', fetch);
		const capture = captureDefuddleCaptions(url);
		const doc = new DOMParser().parseFromString(`<script>var ytInitialPlayerResponse = ${JSON.stringify(player)}</script>`, 'text/html');
		const result = await new Defuddle(doc, { url, fetch: capture.fetch }).parseAsync();
		expect(result.variables?.transcript).toBeUndefined();
		expect(result.content).not.toContain('Same caption.');
		expect(capture.select(result.content, result.variables?.transcript, result.language)).toBeUndefined();
		expect(fetch.mock.calls.filter(([input]) => input === baseUrl)).toHaveLength(0);
	});

	it('retains Bilibili source cues across tracking URLs and return navigation by video part and language', async () => {
		const firstUrl = 'https://www.bilibili.com/video/BV123?p=1';
		const secondUrl = 'https://www.bilibili.com/video/BV456';
		const otherUrl = 'https://www.bilibili.com/video/BV789';
		const fetch = vi.fn(async (input: string) => {
			const url = new URL(input);
			const bvid = url.searchParams.get('bvid');
			if (url.pathname.endsWith('/view')) {
				const cid = bvid === 'BV456' ? 789 : 456;
				return Response.json({ code: 0, data: { aid: 567, pages: [{ cid }, { cid: 625 }], title: 'Video' } });
			}
			if (url.hostname === 'api.bilibili.com') {
				const cid = url.searchParams.get('cid');
				const subtitles = ['zh-CN', 'en', 'ja'].map(lan => ({
					lan, subtitle_url: `https://i0.hdslb.com/${bvid}-${cid}-${lan}.json`,
				}));
				return Response.json({ code: 0, data: { subtitle: { subtitles } } });
			}
			const end = url.pathname === '/BV123-456-zh-CN.json' ? 2.34 : 2.59;
			return Response.json({ body: [{ from: 1.12, to: end, content: '你好' }, { from: 2.81, content: '世界' }] });
		});
		vi.stubGlobal('fetch', fetch);
		const first = await extract(firstUrl);
		expect(first.transcript).toContain('你好世界');
		expect(first.cues).toEqual([{ start: 1.12, end: 2.34, text: '你好' }, { start: 2.81, text: '世界' }]);
		expect(await extract(`${firstUrl}&spm_id_from=tracking`)).toEqual(first);
		expect((await extract(secondUrl)).cues?.[0].end).toBe(2.59);
		expect(await extract('https://www.bilibili.com/video/BV123')).toEqual(first);
		expect((await extract(firstUrl.replace('p=1', 'p=2'))).cues?.[0].end).toBe(2.59);
		expect((await extract(firstUrl, 'en')).cues?.[0].end).toBe(2.59);
		expect(await extract(firstUrl)).toEqual(first);
		expect(fetch.mock.calls.filter(([url]) => url === 'https://i0.hdslb.com/BV123-456-zh-CN.json')).toHaveLength(1);

		// Defuddle can hold a transcript whose original response the capture never saw.
		expect((await extract(firstUrl, 'ja', false)).transcript).toBe(first.transcript);
		expect(await extract(firstUrl, 'ja')).toEqual({ transcript: first.transcript, cues: undefined });
		expect((await extract(otherUrl, undefined, false)).transcript).toBe(first.transcript);
		expect(await extract(otherUrl)).toEqual({ transcript: first.transcript, cues: undefined });
	});

	it('declines unrelated rendered text and ambiguous tracks with different intervals', async () => {
		vi.stubGlobal('fetch', vi.fn(async (url: string) =>
			new Response(`<transcript><text start="1" dur="${new URL(url).searchParams.get('duration')}">Word.</text></transcript>`)));
		const capture = captureDefuddleCaptions('https://www.youtube.com/watch?v=ambiguous');
		await (await capture.fetch!('https://www.youtube.com/api/timedtext?duration=2')).text();
		const html = '<div class="transcript"><p class="transcript-segment"><span class="timestamp" data-timestamp="1">0:01</span> · Word.</p></div>';
		expect(capture.select(html.replace('Word.', 'Other text.'), 'Other text.')).toBeUndefined();
		expect(capture.select(html, 'Word.')).toEqual([{ start: 1, end: 3, text: 'Word.' }]);
		await (await capture.fetch!('https://www.youtube.com/api/timedtext?duration=3')).text();
		expect(capture.select(html, 'Word.')).toBeUndefined();
	});
});
