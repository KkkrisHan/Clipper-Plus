import type { ContentResponse } from '../utils/content-extractor';
import type { OriginalSubtitle } from './protocol';

export type TranscriptionInput = {
	url: string; metadata: Record<string, unknown>;
	original_subtitles?: OriginalSubtitle[];
};

export function isYouTubeVideo(url: string): boolean {
	const parsed = new URL(url);
	const host = parsed.hostname.toLowerCase();
	if (host === 'youtu.be' || host === 'www.youtu.be') return !!parsed.pathname.split('/')[1];
	if (!/(^|\.)youtube\.com$/.test(host)) return false;
	return (parsed.pathname === '/watch' && !!parsed.searchParams.get('v')) ||
		/^\/(shorts|live|embed)\/[^/]+/.test(parsed.pathname);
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

