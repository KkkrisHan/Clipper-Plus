import browser from './browser-polyfill';

type Data = Record<string, any>;
const record = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value);

const journal = 'pendingSettingsReplacement';
const equal = (a: unknown, b: unknown): boolean => a === b || (record(a) && record(b)
	? Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.prototype.hasOwnProperty.call(b,k) && equal(a[k], b[k]))
	: Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item,i) => equal(item,b[i])));
const difference = (a: Data, b: Data) => Object.keys(a).filter(k => !Object.prototype.hasOwnProperty.call(b, k));

async function verify(expected: Data) {
	const actual = await browser.storage.sync.get(null);
	if (!equal(expected, actual)) {
		throw new Error('Could not verify saved settings.');
	}
}

async function recover(rollback = false) {
	const pending = (await browser.storage.local.get(journal))[journal] as { before: Data; next: Data } | undefined;
	if (!pending) return;
	const { before, next } = pending;
	const current = await browser.storage.sync.get(null);
	if ((rollback || !equal(current, next)) && !equal(current, before)) {
		// Never roll an unrelated sync change back automatically.
		for (const key of Object.keys(current)) {
			if (!equal(current[key], before[key]) && !equal(current[key], next[key])) {
				throw new Error('Settings changed during recovery. The local backup was retained.');
			}
		}
		const added = difference(next, before);
		if (added.length) await browser.storage.sync.remove(added);
		await browser.storage.sync.set(before);
		await verify(before);
	}
	await browser.storage.local.remove(journal);
}

export function withSettingsLock<T>(operation: () => Promise<T>): Promise<T> {
	const run = async () => { await recover(); return operation(); };
	return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('clipper-settings', run) : run();
}

export async function replaceStoredSettings(prepare: (before: Data) => Data, approve: () => boolean): Promise<boolean> {
	return withSettingsLock(async () => {
		const before = await browser.storage.sync.get(null);
		const next = prepare(before);
		if (!approve()) return false;
		const snapshot = { before, next };
		await browser.storage.local.set({ [journal]: snapshot });
		if (!equal((await browser.storage.local.get(journal))[journal], snapshot)) throw new Error('Backup verification failed.');
		try {
			await browser.storage.sync.set(next);
			await verify({ ...before, ...next });
			const obsolete = difference(before, next);
			if (obsolete.length) await browser.storage.sync.remove(obsolete);
			await verify(next);
			await browser.storage.local.remove(journal);
			return true;
		} catch (error) {
			await recover(true);
			throw error;
		}
	});
}
