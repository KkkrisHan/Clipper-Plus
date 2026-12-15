import type { OriginalSubtitle } from './protocol';

function seconds(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readYouTubeRecords(xml: string, milliseconds: boolean): OriginalSubtitle[] {
	// Use the same record syntax, text decoding, and format precedence as Defuddle's parseTranscriptXml.
	const pattern = milliseconds ? /<p\s+t="(\d+)"([^>]*)>([\s\S]*?)<\/p>/g : /<text\s+start="([^"]*)"([^>]*)>([\s\S]*?)<\/text>/g;
	const time = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) ? seconds(Number(value)) : undefined;
	const durationAttribute = milliseconds ? 'd' : 'dur';
	return Array.from(xml.matchAll(pattern)).flatMap(([, rawStart, attributes, inner]) => {
		const words = milliseconds ? Array.from(inner.matchAll(/<s[^>]*>([^<]*)<\/s>/g), match => match[1]).join('') : '';
		const text = (words || inner.replace(/<[^>]+>/g, '')).replace(/\n/g, ' ').replace(/\s{2,}/g, ' ')
			.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'").replace(/&apos;/g, "'")
			.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
			.replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number.parseInt(decimal, 10))).trim();
		if (!text) return [];
		const attributePattern = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
		const duration = Array.from(attributes.matchAll(attributePattern)).find(match => match[1] === durationAttribute);
		const startText = rawStart.trim();
		const durationText = attributes.replace(attributePattern, '').trim() ? '' : (duration?.[2] ?? duration?.[3] ?? '').trim();
		const startValue = time(startText);
		const durationValue = time(durationText);
		const start = startValue === undefined ? undefined : startValue / (milliseconds ? 1000 : 1);
		let end: number | undefined;
		if (startValue !== undefined && durationValue !== undefined) {
			const sum = startValue + durationValue;
			const decimalPlaces = Math.max(startText.split('.')[1]?.length ?? 0, durationText.split('.')[1]?.length ?? 0);
			end = seconds(milliseconds ? sum / 1000 : Number(sum.toFixed(Math.min(decimalPlaces, 100))));
		}
		return [{ text, ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) }];
	});
}

function youtubeCues(xml: string) {
	let cues: OriginalSubtitle[];
	try {
		cues = readYouTubeRecords(xml, true);
		if (!cues.length) cues = readYouTubeRecords(xml, false);
	} catch (error) {
		if (error instanceof RangeError) return { cues: [], unverifiedCues: false };
		throw error;
	}
	if (!cues.length) return { cues, unverifiedCues: false };
	const document = new DOMParser().parseFromString(xml, 'application/xml');
	const nonElements = xml.match(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g);
	const unverifiedCues = !!document.doctype || !!document.querySelector('parsererror') ||
		!!nonElements?.some(block => /<\/?(?:p|text)(?:\s|>)/.test(block));
	return { cues: unverifiedCues ? [] : cues, unverifiedCues };
}

function bilibiliCues(json: unknown): OriginalSubtitle[] {
	const body = (json as { body?: unknown } | null)?.body;
	if (!Array.isArray(body)) return [];
	return body.flatMap(line => {
		const text = typeof line?.content === 'string' ? line.content.trim() : '';
		const start = seconds(line?.from);
		const end = seconds(line?.to);
		if (!text || start === undefined) return [];
		return [{ text, start, ...(end !== undefined && end >= start ? { end } : {}) }];
	}).sort((a, b) => a.start - b.start);
}

// Defuddle retains up to 300 Bilibili transcripts and skips the cue fetch on a hit.
const bilibiliCaptionCache = new Map<string, { transcript: string; cues: OriginalSubtitle[] }>();

type CapturedTrack = { cues: OriginalSubtitle[]; url?: string; fromPlayer?: boolean; unverifiedCues?: boolean; language?: string };

/** Capture the cue data Defuddle already reads, without making another request. */
export function captureDefuddleCaptions(pageUrl: string, signal?: AbortSignal) {
	const page = new URL(pageUrl);
	const host = page.hostname;
	const shortLink = /(^|\.)youtu\.be$/.test(host);
	const youtube = /(^|\.)youtube\.com$/.test(host) || shortLink;
	const youtubeVideo = shortLink ? page.pathname.split('/')[1] :
		(page.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1] ?? page.searchParams.get('v'));
	const bilibili = /(^|\.)bilibili\.com$/.test(host);
	const bvid = bilibili ? page.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1] : undefined;
	const requestedPart = Number.parseInt(page.searchParams.get('p') ?? '1', 10);
	const part = Number.isFinite(requestedPart) && requestedPart > 0 ? requestedPart : 1;
	const tracks: CapturedTrack[] = [];
	const playerCaptionUrls = new Set<string>();
	const discovery = { available: false, absent: false };
	let emptyPlayerResponses = 0;
	let cid: number | undefined;

	const captureFetch: typeof fetch = async (input, init) => {
		const requestUrl = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
		const url = new URL(requestUrl, pageUrl);
		const youtubeRequest = youtube && url.hostname.endsWith('.youtube.com');
		const track: CapturedTrack | undefined = youtubeRequest
			? { cues: [], url: requestUrl, fromPlayer: playerCaptionUrls.has(requestUrl) }
			: undefined;
		if (track) tracks.push(track);
		if (signal?.aborted) throw signal.reason;
		const player = bilibili && url.hostname === 'api.bilibili.com' && /^\/x\/player\/(wbi\/)?v2$/.test(url.pathname);
		let response: Response;
		try {
			response = await fetch(input, signal ? { ...init, signal: init?.signal && AbortSignal.any
				? AbortSignal.any([signal, init.signal]) : signal } : init);
		} catch (error) {
			// Defuddle tries the next Bilibili endpoint on HTTP errors but stops on rejection.
			if (player && !signal?.aborted) return Response.error();
			throw error;
		}
		if (!response.ok) return response;
		if (track) {
			const read = response.text.bind(response);
			// Defuddle reads caption XML via text() and its other YouTube responses via json().
			response.text = async () => {
				const xml = await read();
				const parsed = youtubeCues(xml);
				// Defuddle uses parseFloat for legacy starts, so e.g. "12oops" would render as 0:12.
				// Reject that source before its rendered timestamps can bypass cue validation.
				if (parsed.cues.some(cue => cue.start === undefined)) return '';
				Object.assign(track, parsed);
				if (track.cues.length) {
					const source = response.url ? new URL(response.url) : url;
					track.unverifiedCues = !source.hostname.endsWith('.youtube.com') ||
						[url, source].some(({ searchParams }) => searchParams.getAll('v').some(id => id !== youtubeVideo));
					track.language = source.searchParams.get('tlang') ?? source.searchParams.get('lang') ??
						url.searchParams.get('tlang') ?? url.searchParams.get('lang') ?? undefined;
				}
				return xml;
			};
		}
		if (youtubeRequest && url.pathname === '/youtubei/v1/player') {
			const read = response.json.bind(response);
			response.json = async () => {
				const json = await read();
				const captionTracks = json?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
				if (Array.isArray(captionTracks)) {
					for (const caption of captionTracks) {
						if (typeof caption?.baseUrl === 'string') playerCaptionUrls.add(caption.baseUrl);
					}
				}
				return json;
			};
		} else if (bilibili && /\.(hdslb|bilibili)\.com$/.test(url.hostname)) {
			const read = response.json.bind(response);
			response.json = async () => {
				const json = await read().catch((error: unknown) => {
					if (player) return null;
					throw error;
				});
				if (url.hostname === 'api.bilibili.com' && url.pathname === '/x/web-interface/view' &&
					url.searchParams.get('bvid') === bvid && json?.code === 0 && Array.isArray(json?.data?.pages)) {
					const pages = json.data.pages;
					// Read the same part identity Defuddle obtains from this view response.
					if ((json.data.bvid && json.data.bvid !== bvid) || !pages[part - 1]) return null;
					const sourceCid = pages[part - 1].cid;
					if (typeof sourceCid === 'number' && Number.isSafeInteger(sourceCid) && sourceCid > 0) cid = sourceCid;
				} else if (player && json?.code === 0) {
					if (!cid || url.searchParams.get('cid') !== String(cid) ||
						(json.data?.cid && json.data.cid !== cid) || (json.data?.bvid && json.data.bvid !== bvid)) return null;
					const subtitle = json.data?.subtitle;
					const list = subtitle?.subtitles ?? subtitle?.list ?? subtitle?.tracks;
					if (Array.isArray(list)) {
						if (list.length) discovery.available = true;
						// Defuddle checks three distinct player endpoints before declaring an empty list.
						else if (!subtitle.login_required && !subtitle.need_login) discovery.absent = ++emptyPlayerResponses === 3;
					}
				} else {
					const cues = bilibiliCues(json);
					if (cues.length) tracks.push({ cues });
				}
				return json;
			};
		}
		return response;
	};

	function select(content: string, transcript: string | undefined, language?: string, trackUrl?: string): OriginalSubtitle[] | undefined {
		const candidates = tracks.filter(track => (!trackUrl || track.url === trackUrl) && (track.cues.length || track.unverifiedCues));
		if (!transcript || (!candidates.length && !bilibili)) return;
		const cacheKey = bvid && cid && language ? `${bvid}:${cid}:${language}` : undefined;
		if (!candidates.length) {
			const cached = cacheKey ? bilibiliCaptionCache.get(cacheKey) : undefined;
			return cached?.transcript === transcript ? cached.cues : undefined;
		}
		if (youtube) {
			// Both responses produced subtitles, so Defuddle selected the fresh player track.
			if (candidates.length === 2 && !candidates[0].fromPlayer && candidates[1].fromPlayer) candidates.shift();
			const normalizeLanguage = (code: string) => code.trim().replace(/_/g, '-').toLowerCase();
			if (candidates.some(({ unverifiedCues, language: sourceLanguage }) => unverifiedCues ||
				(language && sourceLanguage && normalizeLanguage(language) !== normalizeLanguage(sourceLanguage)))) return;
		}
		const template = document.createElement('template');
		template.innerHTML = content;
		const rows = Array.from(template.content.querySelectorAll('.transcript .transcript-segment'));
		if (!rows.length) return;
		const times: number[] = [];
		const renderedText = rows.map(row => {
			const timestamp = row.querySelector<HTMLElement>('.timestamp[data-timestamp]');
			times.push(Number(timestamp?.dataset.timestamp));
			return row.textContent?.slice(timestamp?.textContent?.length ?? 0).replace(/^\s*·\s*/, '') ?? '';
		}).join(' ');
		const normalize = (text: string) => {
			const words = text.replace(/\s+/g, ' ').trim();
			return bilibili ? words.replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '') : words;
		};
		const spoken = normalize(renderedText);
		if (!spoken) return;
		const matches = candidates.filter(({ cues }) => {
			const starts = cues.map(({ start }) => start !== undefined && bilibili ? Math.floor(start) : start);
			const knownStarts = new Set(starts);
			const raw = cues.map(({ text }) => youtube ? text.replace(/^(>>\s*|-\s+)/, '') : text).join(' ');
			return times[0] === starts[0] && times.every(time => knownStarts.has(time)) && normalize(raw) === spoken;
		});
		const chosen = matches[0]?.cues;
		// The same words can appear in multiple tracks with different source timing.
		if (!chosen || matches.some(({ cues }) => JSON.stringify(cues) !== JSON.stringify(chosen))) {
			if (cacheKey) bilibiliCaptionCache.delete(cacheKey);
			return;
		}
		if (cacheKey) {
			bilibiliCaptionCache.set(cacheKey, { transcript, cues: chosen });
			if (bilibiliCaptionCache.size > 300) {
				const oldest = bilibiliCaptionCache.keys().next().value;
				if (oldest !== undefined) bilibiliCaptionCache.delete(oldest);
			}
		}
		return chosen;
	}

	return { fetch: youtube || bilibili ? captureFetch : undefined, select, discovery };
}
