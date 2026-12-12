// The command may precede the view by several seconds. Keep the request in
// trusted extension session storage until that tab's editor takes ownership.
type Target = { id: number; windowId: number; url: string };
type Shortcut = Target & { requestId: string; embedded: boolean; created: number };
const key = (tabId: number) => 'quick-clip:' + tabId;

export async function openQuickClip(tab: Target, embedded: boolean, open: () => Promise<void>): Promise<void> {
	const request: Shortcut = { id: tab.id, windowId: tab.windowId, url: tab.url, embedded,
		requestId: crypto.randomUUID(), created: Date.now() };
	const name = key(tab.id);
	await chrome.storage.session.set({ [name]: request });
	try {
		await open();
	} catch {
		await navigator.locks.request(name, async () => {
			if ((await chrome.storage.session.get(name))[name]?.requestId === request.requestId) {
				await chrome.storage.session.remove(name);
			}
		});
		throw new Error('Could not open Quick Clip.');
	}
}

export async function claimQuickClip(tabId: number, embedded: boolean): Promise<Shortcut | undefined> {
	const name = key(tabId);
	return navigator.locks.request(name, async () => {
		const target = (await chrome.storage.session.get(name))[name] as Shortcut | undefined;
		if (!target || target.embedded !== embedded) return;
		await chrome.storage.session.remove(name);
		if (Date.now() - target.created < 30000 && await matchesQuickClip(target)) return target;
	});
}

export async function matchesQuickClip(target: Target): Promise<boolean> {
	const tab = await chrome.tabs.get(target.id).catch(() => undefined);
	return !!tab?.active && tab.windowId === target.windowId && tab.url === target.url;
}
