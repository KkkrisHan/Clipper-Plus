// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../utils/i18n', async () => {
 const messages = JSON.parse(readFileSync('src/_locales/en/messages.json', 'utf8'));
 return { getMessage: (key: string) => messages[key as keyof typeof messages].message };
});

const markup = readFileSync('src/settings.html', 'utf8');
const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;
const send = vi.fn();
const result = (title: string, offset = 0, total = 21) => ({
	items: Array.from({ length: Math.min(10, total - offset) }, (_, i) => ({
		title, url: 'https://example.com/' + i, completed_at: '', task_id: '',
		markdown_available: true, file_available: false,
	})), total, limit: 10, offset,
});
const search = (query: string) => {
	const input = element('history-search') as HTMLInputElement;
	input.value = query;
	input.dispatchEvent(new Event('input'));
};
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const payload = () => send.mock.lastCall![0].request.payload;

beforeEach(async () => {
	vi.resetModules();
	vi.useFakeTimers();
	document.documentElement.innerHTML = markup.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
	send.mockReset();
	send.mockImplementation(async ({ request }) => ({
		id: request.id, status: 'ok', data: result(request.payload.query || 'Existing', request.payload.offset),
	}));
	vi.stubGlobal('chrome', { runtime: { sendMessage: send } });
	const { initializeVideoHistory } = await import('./history-settings');
	initializeVideoHistory();
	await tick();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('History search boundaries', () => {
	it('accepts 256 Unicode code points and retains the previous page for a longer search', async () => {
		const valid = String.fromCodePoint(0x1f600).repeat(256);
		search(valid);
		await tick(300);
		expect(payload()).toEqual({ query: valid, limit: 10, offset: 0 });
		button('history-next').click();
		await tick();
		expect(element('history-page').textContent).toBe('2 / 3');
		const oldList = element('history-list').textContent;
		const count = send.mock.calls.length;
		search(valid + 'a');
		await tick(300);
		expect(send).toHaveBeenCalledTimes(count);
		expect(element('history-status').textContent).toContain('256 characters');
		expect(element('history-list').textContent).toBe(oldList);
		expect(element('history-page').textContent).toBe('2 / 3');
		expect(button('history-previous').disabled).toBe(false);
		expect(button('history-next').disabled).toBe(false);
		button('history-next').click();
		await tick();
		expect(payload()).toEqual({ query: valid, limit: 10, offset: 20 });
	});

	it('ignores older responses during debounce, after a newer result, and after invalid input', async () => {
		for (const next of ['newer', 'latest', 'x'.repeat(257)]) {
			let reply!: () => void;
			send.mockImplementationOnce(({ request }) => new Promise(resolve => {
				reply = () => resolve({ id: request.id, status: 'ok', data: result('Stale') });
			}));
			search('older');
			await tick(300);
			const oldList = element('history-list').textContent;
			search(next);
			if (next === 'latest') await tick(300);
			const expected = next === 'latest' ? element('history-list').textContent : oldList;
			reply();
			await tick();
			expect(element('history-list').textContent).toBe(expected);
			expect(element('history-list').textContent).not.toContain('Stale');
			await tick(300);
		}
		expect(element('history-list').textContent).toContain('latest');
		expect(element('history-status').textContent).toContain('256 characters');
		expect(element('history-page').textContent).toBe('1 / 3');
	});
});
