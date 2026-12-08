export function isDarkMode(): boolean {
	if ('safari' in window) {
		// @ts-ignore
		if (window.safari.darkMode === true) {
			return true;
		}
	}

	if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
		return true;
	}

	if (window.matchMedia && window.matchMedia('(color-scheme: dark)').matches) {
		return true;
	}

	if (document.documentElement.classList.contains('dark-mode') || 
		document.body.classList.contains('dark-mode')) {
		return true;
	}

	const bodyColor = window.getComputedStyle(document.body).backgroundColor;
	const [r, g, b] = bodyColor.match(/\d+/g)?.map(Number) || [255, 255, 255];
	if (r + g + b < 384) { // Threshold for considering it "dark"
		return true;
	}

	return false;
}

export function observeColorScheme(callback: (isDark: boolean) => void): void {
	const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
	mediaQuery.addListener((e) => callback(e.matches));

	callback(mediaQuery.matches);
}