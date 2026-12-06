import { generateFrontmatter } from '../utils/shared';
import { videoPropertyTypes, type CachedResultEntry, type MarkdownEntry, type VideoProperty } from './protocol';

function datePropertyType(value: string): 'date' | 'text' {
	if (value === '') return 'date';
	if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return 'text';
	const date = new Date(value);
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? 'date' : 'text';
}

export function serializeVideoNote(entry: CachedResultEntry | MarkdownEntry): { title: string; markdown: string } {
	if (!('result' in entry)) return { title: entry.title, markdown: entry.markdown };
	const { properties, content } = entry.result;
	if (entry.legacy_content) return { title: properties.title, markdown: content };

	const fields = (Object.keys(videoPropertyTypes) as VideoProperty[]).map(name => ({ name, value: properties[name] }));
	const types = {
		...videoPropertyTypes,
		published: datePropertyType(properties.published),
		created: datePropertyType(properties.created),
	};
	const frontmatter = generateFrontmatter(fields, types, true);
	return { title: properties.title, markdown: `${frontmatter}\n${content}` };
}
