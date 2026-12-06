// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://www.youtube.com/watch?v=current"}
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it.each([
	{ reason: 'rejection', native: false },
	{ reason: 'timeout', native: false },
	{ reason: 'timeout', native: true },
])('handles the $reason fallback with native cues available: $native', async ({ reason, native }) => {
	vi.resetModules();
	const { default: browser } = await import('./utils/browser-polyfill');
	const { default: Defuddle } = await import('defuddle');
	const addListener = vi.spyOn(browser.runtime.onMessage, 'addListener');
	await import('./content');
	vi.useFakeTimers();
	const baseUrl = 'https://www.youtube.com/api/timedtext?v=current';
	document.head.innerHTML = '<title>Video</title>';
	document.body.innerHTML = '<video></video>';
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
			track: { value: { kind: 'captions', mode: 'showing', cues: [new NativeCue()] } },
		});
		document.querySelector('video')?.append(track);
	}
	const readCaption = vi.fn(async () => {
		document.body.insertAdjacentHTML('beforeend',
			'<ytd-engagement-panel-section-list-renderer target-id="engagement-panel-searchable-transcript">' +
			'<div id="segments-container"><ytd-transcript-segment-renderer><span class="segment-timestamp">0:01</span>' +
			'<span class="segment-text">Same caption.</span></ytd-transcript-segment-renderer></div>' +
			'</ytd-engagement-panel-section-list-renderer>');
		return '<transcript><text start="1" dur="0.5">Same caption.</text></transcript>';
	});
	vi.stubGlobal('fetch', vi.fn(async (input: string) => {
		if (input === baseUrl) return Object.assign(new Response(), { text: readCaption });
		if (input.includes('/next?')) return reason === 'timeout' ? new Promise<Response>(() => {}) : Response.json({});
		return Response.json({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl, languageCode: 'en' }] } } });
	}));
	if (reason === 'rejection') {
		const parseAsync = Defuddle.prototype.parseAsync;
		vi.spyOn(Defuddle.prototype, 'parseAsync').mockImplementation(async function (this: InstanceType<typeof Defuddle>) {
			await parseAsync.call(this);
			throw new Error('Async extraction failed');
		});
	}
	const parse = vi.spyOn(Defuddle.prototype, 'parse');
	const listener = addListener.mock.calls[0][0];
	const pageContent = new Promise(resolve => listener({ action: 'getPageContent' }, {}, resolve));
	await vi.advanceTimersByTimeAsync(reason === 'timeout' ? 8000 : 0);
	const result = await pageContent;
	expect(readCaption).toHaveBeenCalledOnce();
	expect(parse).toHaveBeenCalledOnce();
	expect(result).toMatchObject({ extractedContent: { transcript: expect.stringContaining('Same caption.') } });
	if (native) expect(result).toHaveProperty('originalSubtitles', [{ start: 1, end: 3, text: 'Same caption.' }]);
	else expect(result).not.toHaveProperty('originalSubtitles');
});
