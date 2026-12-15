interface NavigatorExtended extends Navigator {
	brave?: { isBrave: () => Promise<boolean> };
}

export type ChromiumBrowser = 'chrome' | 'brave' | 'edge' | 'other';

export async function detectBrowser(): Promise<ChromiumBrowser> {
	try {
		const nav = typeof navigator !== 'undefined' ? navigator as NavigatorExtended : undefined;
		const userAgent = nav?.userAgent.toLowerCase() ?? '';
		if (userAgent.includes('edg/')) return 'edge';
		if (userAgent.includes('chrome/') || userAgent.includes('chromium/')) {
			if (nav?.brave && await nav.brave.isBrave()) return 'brave';
			return 'chrome';
		}
		if (!userAgent && typeof chrome !== 'undefined') return 'chrome';
		return 'other';
	} catch (error) {
		console.error('Error detecting browser:', error);
		return 'other';
	}
}

export async function addBrowserClassToHtml() {
	const browser = await detectBrowser();
	const htmlElement = document.documentElement;
	htmlElement.classList.remove('is-chromium', 'is-edge', 'is-chrome', 'is-brave');
	const platform = ((navigator as any).userAgentData?.platform || navigator.platform || '').toLowerCase();
	htmlElement.classList.toggle('is-macos', /mac/.test(platform));
	if (browser !== 'other') htmlElement.classList.add('is-chromium', 'is-' + browser);
}
