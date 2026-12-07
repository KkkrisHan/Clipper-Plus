// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const markup = readFileSync('src/reprocess.html', 'utf8');
const url = 'https://example.com/video';
const yes = () => document.querySelector<HTMLButtonElement>('#confirm-yes')!;
const no = () => document.querySelector<HTMLButtonElement>('#confirm-no')!;
const sendMessage = vi.fn();
const openPopup = vi.fn();

beforeEach(async () => {
	vi.resetModules();
	document.documentElement.innerHTML = markup.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
	const params = new URLSearchParams({ url, tab: '7', version: 'old:0', task: 'old' });
	window.history.replaceState(null, '', `#${params}`);
	sendMessage.mockReset();
	openPopup.mockReset();
	vi.spyOn(window, 'close').mockImplementation(() => {});
	vi.stubGlobal('chrome', {
		i18n: { getUILanguage: () => 'en' },
		runtime: { sendMessage },
		tabs: { get: async () => ({ url, active: true, windowId: 3 }) },
		windows: { update: vi.fn() },
		action: { openPopup },
	});
	await import('./reprocess');
});

afterEach(() => vi.restoreAllMocks());

it('closes from No or Escape without creating a task', () => {
	expect(document.querySelector('#reprocess-title')?.textContent).toBe('Are You Sure You Want To Reprocess?');
	expect(no().textContent).toBe('No');
	no().click();
	document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
	expect(window.close).toHaveBeenCalledTimes(2);
	expect(sendMessage).not.toHaveBeenCalled();
});

it('accepts one Yes while reopening the popup for the original tab', async () => {
	sendMessage.mockImplementation(async ({ request }) => ({ id: request.id, status: 'accepted', data: { task_id: 'new' } }));
	yes().click();
	yes().click();
	expect(sendMessage).toHaveBeenCalledTimes(1);
	expect(sendMessage.mock.calls[0][0].request).toMatchObject({ type: 'START_TRANSCRIPTION',
		payload: { url, source_tab_id: 7, restart: { cache_version: 'old:0', previous_task_id: 'old' } } });
	await vi.waitFor(() => expect(openPopup).toHaveBeenCalledWith({ windowId: 3 }));
	expect(window.close).toHaveBeenCalledTimes(1);
});
