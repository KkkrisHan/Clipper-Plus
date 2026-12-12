import browser from './browser-polyfill';

/**
 * Attempts to copy text to clipboard using multiple fallback methods.
 * This is particularly useful in iframe contexts where the standard Clipboard API may be blocked.
 *
 * @param text - The text to copy to clipboard
 * @returns Promise that resolves to true if successful, false otherwise
 */
export async function copyToClipboard(text: string, tabId?: number): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		// Fall through to content script fallback
	}

	try {
		const response = await browser.runtime.sendMessage({
			action: 'copy-to-clipboard',
			text, tabId
		}) as { success: boolean; error?: string } | undefined;

		if (response?.success === true) {
			return true;
		} else {
			console.error('Content script clipboard fallback failed');
			return false;
		}
	} catch (contentScriptError) {
		console.error('All clipboard methods failed');
		return false;
	}
}