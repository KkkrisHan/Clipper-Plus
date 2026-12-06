import { describe, expect, test } from 'vitest';
import { serializeVideoNote } from './obsidian';
import type { CachedResultEntry } from './protocol';

const entry: CachedResultEntry = {
	url: 'https://example.com/original-video',
	completed_at: '2026-12-06T00:00:00Z',
	task_id: 'task',
	result: {
		properties: {
			title: 'Current "Title": 長い',
			source: 'https://example.com/edited?a=1#part',
			author: '[[Doe, Jane]], [[André "A"]]',
			published: '2026-07-03',
			created: '2026-12-06',
			description: '  \r\nLine one: "naïve" 👋\n---\nC:\\text\\next\t\0\u0085\u2028\u2029\uffff  \n',
			tags: '["clippings","nested/video","false"]',
		},
		content: '\r\n## An edited heading\r\n\r\nThe user kept https://example.com/edited?a=1#part.\r\n---\r\n  ',
	},
};

describe('serializeVideoNote', () => {
	test('uses one result for the title, ordered frontmatter, and exact edited body', () => {
		const { title, markdown } = serializeVideoNote(entry);
		const { properties, content } = entry.result;
		const frontmatterEnd = markdown.indexOf('\n---\n\n', 4);
		const lines = markdown.slice(0, frontmatterEnd).split('\n');

		expect(title).toBe(properties.title);
		expect(lines.filter(line => !line.startsWith('  ')).map(line => line.split(':', 1)[0]))
			.toEqual(['---', 'title', 'source', 'author', 'published', 'created', 'description', 'tags']);
		expect(JSON.parse(lines[1].slice('title: '.length))).toBe(properties.title);
		expect(JSON.parse(lines[2].slice('source: '.length))).toBe(properties.source);
		expect(lines.slice(3, 8)).toEqual([
			'author:', '  - "[[Doe, Jane]]"', '  - "[[André \\"A\\"]]"', 'published: 2026-07-03', 'created: 2026-12-06',
		]);
		const description = lines[8].slice('description: '.length);
		expect(description).toContain('\\u0085\\u2028\\u2029\\uffff');
		expect(JSON.parse(description)).toBe(properties.description);
		expect(lines.slice(9)).toEqual(['tags:', '  - "clippings"', '  - "nested/video"', '  - "false"']);
		expect(markdown.slice(frontmatterEnd + '\n---\n\n'.length)).toBe(content);
	});

	test('keeps empty fields and whitespace while quoting date edits that are not ISO dates', () => {
		const note = serializeVideoNote({
			...entry,
			result: {
				properties: {
					title: '', source: '', author: '', published: '2026-02-30\nbad: date # text', created: '',
					description: ' \t\n ', tags: '',
				},
				content: '',
			},
		});

		expect(note).toEqual({
			title: '',
			markdown: '---\ntitle: ""\nsource: ""\nauthor: []\npublished: "2026-02-30\\nbad: date # text"\ncreated:\ndescription: " \\t\\n "\ntags: []\n---\n\n',
		});
	});

	test('preserves full legacy notes and history file fallback', () => {
		const markdown = '---\r\ncustom: true\r\n---\r\n\r\n# Already formatted\r\n';
		const { url, completed_at, task_id } = entry;
		expect(serializeVideoNote({
			...entry, result: { ...entry.result, content: markdown }, legacy_content: true,
		})).toEqual({ title: entry.result.properties.title, markdown });
		expect(serializeVideoNote({ url, completed_at, task_id, source: 'file', title: 'File', markdown }))
			.toEqual({ title: 'File', markdown });
	});
});
