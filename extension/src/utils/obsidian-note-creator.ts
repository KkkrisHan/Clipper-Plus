import browser from './browser-polyfill';
import { sanitizeFileName } from '../utils/string-utils';
import { generateFrontmatter as generateFrontmatterCore } from './shared';
import { Template, Property } from '../types/types';
import { generalSettings } from './storage-utils';
import { copyToClipboard } from './clipboard-utils';
import { getMessage } from './i18n';

export async function generateFrontmatter(properties: Property[]): Promise<string> {
	const typeMap: Record<string, string> = {};
	for (const pt of generalSettings.propertyTypes) {
		typeMap[pt.name] = pt.type;
	}
	return generateFrontmatterCore(properties, typeMap);
}

// A positive response confirms only browser handoff. A missing response may
// follow a successful navigation, so never dispatch a second URI automatically.
async function openObsidianUrl(url: string, tabId?: number): Promise<void> {
	const reply = await browser.runtime.sendMessage({ action: 'openObsidianUrl', url, tabId }) as { success?: boolean } | undefined;
	if (reply?.success !== true) throw new Error('Obsidian handoff was not confirmed.');
}

export async function saveToObsidian(
	fileContent: string,
	noteName: string,
	path: string,
	vault: string,
	behavior: Template['behavior'],
	tabId?: number,
): Promise<void> {
	let obsidianUrl: string;

	const isDailyNote = behavior === 'append-daily' || behavior === 'prepend-daily';

	if (isDailyNote) {
		obsidianUrl = `obsidian://daily?`;
	} else {
		if (path && !path.endsWith('/')) {
			path += '/';
		}

		const formattedNoteName = sanitizeFileName(noteName);
		obsidianUrl = `obsidian://new?file=${encodeURIComponent(path + formattedNoteName)}`;
	}

	if (behavior.startsWith('append')) {
		obsidianUrl += '&append=true';
	} else if (behavior.startsWith('prepend')) {
		obsidianUrl += '&prepend=true';
	} else if (behavior === 'overwrite') {
		obsidianUrl += '&overwrite=true';
	}

	const vaultParam = vault ? `&vault=${encodeURIComponent(vault)}` : '';
	obsidianUrl += vaultParam;

	if (generalSettings.silentOpen) {
		obsidianUrl += '&silent=true';
	}

	if (!generalSettings.legacyMode && await copyToClipboard(fileContent, tabId)) {
		obsidianUrl += '&clipboard&content=' + encodeURIComponent(getMessage('clipboardError', 'https://help.obsidian.md/web-clipper/troubleshoot'));
	} else {
		obsidianUrl += '&content=' + encodeURIComponent(fileContent);
	}
	await openObsidianUrl(obsidianUrl, tabId);
}
