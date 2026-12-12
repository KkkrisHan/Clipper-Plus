import browser from './browser-polyfill';
import { detectBrowser } from './browser-detection';

export interface SaveFileOptions {
	content: string;
	fileName: string;
	mimeType?: string;
	tabId?: number;
	onError?: (error: Error) => void;
}

export function base64EncodeUnicode(str: string): string {
	const utf8Bytes = encodeURIComponent(str).replace(/%([0-9A-F]{2})/g, 
		(match, p1) => String.fromCharCode(parseInt(p1, 16))
	);
	return btoa(utf8Bytes);
}

export async function downloadFile(url: string, filename: string): Promise<void> {
	const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify' });
	if (!Number.isInteger(id)) throw new Error('Download refused.');
	await new Promise<void>((resolve, reject) => {
		const finish = (success: boolean) => {
			chrome.downloads.onChanged.removeListener(changed);
			if (success) resolve();
			else reject(new Error('Download interrupted.'));
		};
		const changed = (event: chrome.downloads.DownloadDelta) => {
			if (event.id !== id) return;
			if (event.state?.current === 'complete') finish(true);
			else if (event.error || event.state?.current === 'interrupted') finish(false);
		};
		chrome.downloads.onChanged.addListener(changed);
		// A small file may have completed before the listener was installed.
		void chrome.downloads.search({ id }).then(([item]) => {
			if (item?.state !== 'in_progress') finish(item?.state === 'complete');
		}, () => finish(false));
	});
}

export async function saveFile({
	content,
	fileName,
	mimeType = 'text/markdown',
	tabId,
	onError
}: SaveFileOptions): Promise<void> {
	try {
		if (mimeType === 'text/markdown' && !fileName.toLowerCase().endsWith('.md')) {
			fileName = `${fileName}.md`;
		}

		const browserType = await detectBrowser();
		const isSafari = ['ios', 'mobile-ios', 'ipad-os', 'safari', 'mobile-safari'].includes(browserType);
		
		if (isSafari) {
			const blob = new Blob([content], { type: 'application/json' });
			const file = new File([blob], fileName, { type: 'application/json' });
			const dataUri = `data:${mimeType};charset=utf-8,${encodeURIComponent(content)}`;

			if (!tabId) {
				if (navigator.share) await navigator.share({ files: [file], text: fileName });
				else if (!window.open(dataUri)) throw new Error('Could not open download.');
				return;
			}

			await browser.scripting.executeScript({
				target: { tabId },
				func: (fileName: string, dataUri: string) => {
					const a = document.createElement('a');
					a.href = dataUri;
					a.download = fileName;
					document.body.appendChild(a);
					a.click();
					document.body.removeChild(a);
				},
				args: [fileName, dataUri]
			});
		} else if (typeof chrome !== 'undefined' && typeof chrome.downloads?.download === 'function') {
			const url = URL.createObjectURL(new Blob([content], { type: mimeType + ';charset=utf-8' }));
			try { await downloadFile(url, fileName); }
			finally { URL.revokeObjectURL(url); }
		} else if (browserType === 'chrome' && mimeType === 'text/markdown') {
			const reply = await browser.runtime.sendMessage({ action: 'downloadMarkdown', content, fileName }) as { success?: boolean };
			if (reply?.success !== true) throw new Error('Download failed.');
		} else {
			const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = fileName;
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			URL.revokeObjectURL(url);
		}
	} catch (error) {
		console.error('Failed to save file');
		if (onError) {
			onError(error as Error);
		}
		throw error;
	}
} 