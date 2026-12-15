import type { ContentResponse } from '../utils/content-extractor';
import type { OriginalSubtitle } from './protocol';
import { createMarkdownContent } from 'defuddle/full';

export type TranscriptionInput = {
	url: string; metadata: Record<string, unknown>;
	original_subtitles?: OriginalSubtitle[];
};

export function isYouTubeVideo(url: string | URL): boolean {
	const parsed = typeof url === 'string' ? new URL(url) : url;
	const host = parsed.hostname.toLowerCase();
	if (host === 'youtu.be' || host === 'www.youtu.be') return /^\/[\w-]+\/?$/.test(parsed.pathname);
	if (/^(www\.)?youtube-nocookie\.com$/.test(host)) return /^\/embed\/[\w-]+\/?$/.test(parsed.pathname);
	if (!/(^|\.)youtube\.com$/.test(host)) return false;
	return (parsed.pathname === '/watch' && /^[\w-]+$/.test(parsed.searchParams.get('v') || '')) ||
		/^\/(shorts|live|embed)\/[\w-]+\/?$/.test(parsed.pathname);
}

/** Channel pages and opaque share links may lead to non-video content. Probe those pages instead. */
export function isVideoUrl(url: string): boolean {
	if (!/^https?:\/\//i.test(url)) return false;
	let parsed: URL;
	try { parsed = new URL(url); } catch { return false; }
	const { hostname, pathname, searchParams } = parsed;
	const path = pathname.replace(/\/$/, '');
	const param = (name: string) => searchParams.get(name) || '';
	switch (hostname.replace(/^(www|m)\./, '')) {
		case 'bilibili.com':
			return /^\/video\/(BV[\da-z]+|av\d+)$/i.test(path) || /^\/bangumi\/play\/(ep|ss)\d+$/.test(path);
		case 'player.bilibili.com':
			return path === '/player.html' && (/^BV[\da-z]+$/i.test(param('bvid')) || /^\d+$/.test(param('aid')));
		case 'live.bilibili.com':
		case 'live.douyin.com':
			return /^\/\d+$/.test(path);
		case 'vimeo.com':
			return /^\/(channels\/[^/]+\/|groups\/[^/]+\/videos\/|(?:album|showcase)\/\d+\/video\/)?\d+(\/[a-f0-9]+)?$/i.test(path);
		case 'player.vimeo.com':
			return /^\/video\/\d+$/.test(path);
		case 'douyin.com':
		case 'iesdouyin.com':
			return /^\/(share\/)?video\/\d+$/.test(path) || /^\d+$/.test(param('modal_id'));
		case 'tiktok.com':
			return /^\/@[^/]+\/(video\/\d+|live)$/.test(path) || /^\/(embed(?:\/v2)?|player\/v1)\/\d+$/.test(path);
		case 'twitch.tv':
			return /^\/(videos\/\d+|\w+\/clip\/[\w-]+)$/.test(path);
		case 'player.twitch.tv':
			return /^v?\d+$/.test(param('video')) || /^\w+$/.test(param('channel'));
		case 'clips.twitch.tv':
			return path === '/embed' ? /^[\w-]+$/.test(param('clip')) : /^\/[\w-]+$/.test(path);
		case 'dailymotion.com':
			return /^\/(embed\/)?video\/x[a-z0-9]+(?:_[^/]+)?$/i.test(path);
		case 'dai.ly':
			return /^\/x[a-z0-9]+$/i.test(path);
		default:
			return isYouTubeVideo(parsed);
	}
}

/** Defuddle's variables.transcript is timestamped Markdown text, not a track list. */
export function hasTranscriptText(value: unknown): boolean {
	if (typeof value !== 'string') return false;
	const spokenText = value.replace(/\*\*\d+(?::\d+){1,2}\*\*/g, '')
		.replace(/\b\d+(?::\d+){1,2}\b/g, '');
	return /[\p{L}\p{N}]/u.test(spokenText);
}

export function defuddleTranscript(contentHtml: string | undefined): Element | null {
	const content = document.createElement('template');
	content.innerHTML = contentHtml || '';
	return content.content.querySelector('.transcript');
}

export function readOriginalSubtitles(extracted: Pick<ContentResponse, 'originalSubtitles' | 'extractedContent'>,
	transcriptHtml: Element | null): OriginalSubtitle[] | undefined {
	if (extracted.originalSubtitles?.some(cue => cue.text.trim())) return extracted.originalSubtitles;
	const transcript = extracted.extractedContent?.transcript;
	const hasText = typeof transcript === 'string' && hasTranscriptText(transcript);
	if (!hasText && !transcriptHtml?.matches('.youtube.transcript, .bilibili.transcript')) return;
	const subtitles = Array.from(transcriptHtml?.querySelectorAll('.transcript-segment') || []).flatMap(segment => {
		const timestamp = segment.querySelector<HTMLElement>('.timestamp[data-timestamp]');
		const rawStart = timestamp?.dataset.timestamp;
		const start = Number(rawStart);
		const text = segment.textContent?.slice(timestamp?.textContent?.length || 0).replace(/^\s*·\s*/, '').trim();
		return text ? [{ text, ...(rawStart?.trim() && Number.isFinite(start) && start >= 0 ? { start } : {}) }] : [];
	});
	if (subtitles.length) return subtitles;
	if (!hasText) return;
	return transcript.split(/\r?\n/).flatMap(line => {
		const trimmed = line.trim();
		if (!trimmed) return [];
		const match = /^\*\*(\d+(?::\d{2}){1,2})\*\*\s*·\s*(.+)$/.exec(trimmed);
		if (!match) return [{ text: trimmed }];
		const [, timestamp, text] = match;
		return [{ start: timestamp.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0), text: text.trim() }];
	});
}

export function transcriptionInput(candidate: TranscriptionInput,
	extracted: Pick<ContentResponse, 'content' | 'title' | 'author' | 'published' | 'description'>): TranscriptionInput {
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

export async function detectVideoPage(tab: Pick<chrome.tabs.Tab, 'id' | 'url' | 'title'> | undefined): Promise<TranscriptionInput | null> {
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

export function transcriptBlocks(extracted: ContentResponse, transcriptHtml: Element | null, url: string): string[] {
	const transcript = extracted.extractedContent?.transcript;
	const cues = readOriginalSubtitles(extracted, transcriptHtml);
	if (!cues?.length) return [];
	const htmlMarkdown = transcriptHtml?.querySelector('.transcript-segment')
		? createMarkdownContent(transcriptHtml.outerHTML, url) : '';
	const textMarkdown = typeof transcript === 'string' && hasTranscriptText(transcript) ? transcript : '';
	const cueMarkdown = cues.filter(cue => cue.text.trim()).map(cue => {
		if (typeof cue.start !== 'number' || !Number.isFinite(cue.start) || cue.start < 0) return cue.text.trim();
		const seconds = Math.floor(cue.start);
		const hours = Math.floor(seconds / 3600);
		const minutes = Math.floor(seconds / 60) % 60;
		const remainder = String(seconds % 60).padStart(2, '0');
		return `**${hours ? hours + ':' + String(minutes).padStart(2, '0') : minutes}:${remainder}** · ${cue.text.trim()}`;
	}).join('\n\n');
	return [...new Set([htmlMarkdown, textMarkdown, cueMarkdown].filter(Boolean))];
}

export const quotePrefix = /^(?: {0,3}>[ \t]?)+/;

export function originalSubtitleSpan(body: string, transcripts: string[]): [number, number] | undefined {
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

/** Video body is sourced only from actual extracted subtitles, never page HTML or description.
 * Preserve a template's exact transcript span when present; otherwise use the source captions.
 */
export function videoPreviewMarkdown(extracted: ContentResponse, formattedBody: string, url: string): string {
	const blocks = transcriptBlocks(extracted, defuddleTranscript(extracted.content), url);
	const span = originalSubtitleSpan(formattedBody, blocks);
	return span ? formattedBody.slice(...span) : blocks[0]?.trim() ?? '';
}
