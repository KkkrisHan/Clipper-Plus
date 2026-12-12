import browser from './browser-polyfill';
import { checkQuota, decodeTemplate, encodeTemplate, templateIds } from './settings-backup';

interface PendingSettingsMigration {
	id: string;
	vaults: string[];
	templates: Array<Record<string, unknown>>;
}

interface MigrationEnvelope {
	id: string;
	status: 'ok' | 'error';
	data?: { migration?: PendingSettingsMigration | null; completed?: boolean };
	error?: { code?: string };
}

async function nativeRequest(type: 'GET_PENDING_SETTINGS_MIGRATION' | 'COMPLETE_SETTINGS_MIGRATION',
	payload: Record<string, unknown> = {}): Promise<MigrationEnvelope> {
	const response = await browser.runtime.sendMessage({
		action: 'videomind',
		request: { id: crypto.randomUUID(), protocol_version: 2, type, payload },
	}) as MigrationEnvelope;
	return response;
}

/** Merge only explicitly consented Obsidian settings; never clear Extension storage. */
export async function importPendingObsidianSettings(): Promise<'none' | 'imported' | 'skipped'> {
	let envelope: MigrationEnvelope;
	try {
		envelope = await nativeRequest('GET_PENDING_SETTINGS_MIGRATION');
	} catch {
		return 'none';
	}
	if (envelope.status !== 'ok') {
		if (['OBSIDIAN_EXPORT_TOO_LARGE', 'SETTINGS_MIGRATION_READ_FAILED'].includes(envelope.error?.code || '')) {
			alert('Cannot read pending settings. Back up and move runtime/migration/extension-settings.json before rerunning Setup.');
		}
		return 'none';
	}
	const migration = envelope.data?.migration;
	if (!migration) return 'none';
	if (!/^[0-9a-f-]{36}$/i.test(migration.id) || !Array.isArray(migration.vaults) ||
		!migration.vaults.every(name => typeof name === 'string') || !Array.isArray(migration.templates)) {
		alert('Invalid pending settings. The migration has been preserved for recovery.');
		return 'none';
	}

	try {
		const stored = await browser.storage.sync.get(null) as Record<string, unknown>;
		const templateList = templateIds(stored.template_list ?? []);
		const vaults = Array.isArray(stored.vaults)
			? (stored.vaults as unknown[]).filter((name): name is string => typeof name === 'string') : [];
		const nextIds = [...templateList];
		const updates: Record<string, unknown> = {};
		const migrationKey = migration.id.replace(/-/g, '').slice(0, 16);
		const existingNames = new Set<string>();
		for (const existingId of templateList) {
			try {
				const saved = stored[`template_${existingId}`];
				const decoded = decodeTemplate(saved, existingId);
				if (decoded && typeof decoded.name === 'string') existingNames.add(decoded.name);
			} catch { /* A malformed existing template is preserved untouched. */ }
		}
		migration.templates.forEach((template, index) => {
			const id = `obsidian-${migrationKey}-${index}`;
			if (!nextIds.includes(id)) nextIds.push(id);
			if (Object.prototype.hasOwnProperty.call(stored, 'template_' + id)) {
				existingNames.add(decodeTemplate(stored['template_' + id], id).name);
				return;
			}
			const cloned: Record<string, unknown> = { ...template, id };
			let name = decodeTemplate(cloned, id).name;
			let suffix = 1;
			while (existingNames.has(name)) name = `${template.name} (Obsidian ${suffix++})`;
			cloned.name = name;
			existingNames.add(name);
			updates[`template_${id}`] = encodeTemplate(decodeTemplate(cloned, id));
		});
		const mergedVaults = [...new Set([...vaults, ...migration.vaults])];
		if (nextIds.length !== templateList.length) updates.template_list = nextIds;
		if (mergedVaults.length > vaults.length) updates.vaults = mergedVaults;
		checkQuota({ ...stored, ...updates });
		await browser.storage.sync.set(updates);
		const persisted = await browser.storage.sync.get(null);
		if (Object.keys(updates).some(key => JSON.stringify(persisted[key]) !== JSON.stringify(updates[key]))) {
			throw new Error('Migration verification failed');
		}
		const completed = await nativeRequest('COMPLETE_SETTINGS_MIGRATION', { id: migration.id });
		if (completed.status !== 'ok' || completed.data?.completed !== true) throw new Error('Migration acknowledgment failed');
		return Object.keys(updates).length ? 'imported' : 'skipped';
	} catch (error) {
		if (error instanceof Error && error.message.startsWith('Sync item')) alert(error.message);
		// Keep the migration pending so a later Settings visit can retry safely.
		console.error('[Clipper Plus] Settings migration could not be applied.',
			error instanceof Error ? error.name : 'UnknownError');
		return 'none';
	}
}
