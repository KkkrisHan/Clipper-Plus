import * as full from 'defuddle/full';

// Native Node ESM exposes the CommonJS build's helpers on the default export.
export const createMarkdownContent = full.createMarkdownContent ??
	(full.default as unknown as typeof full).createMarkdownContent;

export const markdown = (str: string, param?: string): string => {
	const baseUrl = param || 'about:blank';
	try {
		return createMarkdownContent(str, baseUrl);
	} catch (error) {
		console.error('Markdown conversion failed');
		return str;
	}
};