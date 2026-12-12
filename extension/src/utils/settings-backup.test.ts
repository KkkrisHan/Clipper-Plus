// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { checkQuota, encodeTemplate, exportBackup, prepareBackup, replaceSettings } from './settings-backup';
import { withSettingsLock } from './settings-storage';

const { sync, local } = vi.hoisted(() => {
	function area() {
		const data: Record<string, any> = {};
		return { data, get: vi.fn(async () => structuredClone(data)),
			set: vi.fn(async (values: object) => { Object.assign(data, structuredClone(values)); }),
			remove: vi.fn(async (keys: string | string[]) => { for (const key of [keys].flat()) delete data[key]; }) };
	}
	return { sync: area(), local: area() };
});
vi.mock('./browser-polyfill', () => ({ default: { storage: { sync, local } } }));
vi.mock('./storage-utils', () => ({ generalSettings: { propertyTypes: [] } }));
vi.mock('../managers/property-types-manager', () => ({ addPropertyType: vi.fn() }));
vi.mock('./i18n', () => ({ getMessage: () => 'Default' }));
const old = { template_list: ['old'], template_old: ['keep'], vaults: ['Keep'] };
const template = { id:'new', name:'Note', behavior:'create' as const, noteNameFormat:'Note', path:'', noteContentFormat:'{{content}}', properties:[] };
const next = { template_list: ['new'], template_new: template };
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	for (const area of [local, sync]) for (const key of Object.keys(area.data)) delete area.data[key];
	Object.assign(sync.data, structuredClone(old));
});

it.each([{}, { template_list: [] }, { random: true }, { template_list: ['missing'] }, { ...next, vaults: [1] },
	{ ...next, interpreter_settings: { providers: [null] } }, { ...next, template_new: { ...template, properties: [false] } },
	{ ...next, general_settings: { saveBehavior:'invalid' } }, { ...next, reader_settings: { fonts: 'bad' } }])
('refuses invalid input before writing %#', async data => {
	await expect(replaceSettings(data, () => true)).rejects.toThrow();
	expect(sync.set).not.toHaveBeenCalled();
	expect(sync.data).toEqual(old);
});

it('checks the bytes of an entire array and the total and item count', () => {
	expect(() => checkQuota({ x: ['界'.repeat(1500), '界'.repeat(1500)] })).toThrow();
	expect(() => checkQuota({ x:'a'.repeat(8189) })).not.toThrow();
	expect(() => checkQuota(Object.fromEntries(Array.from({ length: 15 }, (_,i) => [i,'x'.repeat(7900)])))).toThrow();
	expect(() => checkQuota(Array(513).fill('x'))).toThrow();
});

it.each(['reject', 'partial', 'silent', 'cleanup'])('restores old values on %s failure', async mode => {
	if (mode === 'cleanup') sync.remove.mockRejectedValueOnce(new Error('quota'));
	else sync.set.mockImplementationOnce(async () => {
		if (mode !== 'reject') sync.data.template_list = ['new'];
		if (mode !== 'silent') throw new Error('quota');
	});
	await expect(replaceSettings(next, () => true)).rejects.toThrow();
	expect(sync.data).toEqual(old);
	expect(local.data).toEqual({});
});

it('recovers interrupted writes before subsequent reads', async () => {
	local.data.pendingSettingsReplacement = { before:old, next };
	sync.data.template_list = ['new'];
	expect(await withSettingsLock(sync.get)).toEqual(old);
	expect(local.data).toEqual({});
});

it('round trips readable and historical compressed backups, removing only obsolete keys', async () => {
	await replaceSettings({ ...next, template_new: encodeTemplate(template) }, () => true);
	expect(exportBackup(sync.data)).toEqual(next);
	expect(local.data).toEqual({});
});

it('excludes keys and binds restored credentials to the same endpoint', () => {
	const provider = { id:'id', name:'test', baseUrl:'https://example.org', apiKey:'SYNTHETIC_SECRET' };
	const data = { ...next, interpreter_settings: { providers:[provider] } };
	const clean = exportBackup(data);
	expect(JSON.stringify(clean)).not.toContain(provider.apiKey);
	expect(prepareBackup(clean,data).interpreter_settings.providers[0].apiKey).toBe(provider.apiKey);
	clean.interpreter_settings.providers[0].baseUrl += '/other';
	expect(prepareBackup(clean,data).interpreter_settings.providers[0].apiKey).toBe('');
});

it('never publishes a fallback index on a failed read or damaged item', async () => {
	const { loadTemplates, saveTemplateSettings } = await import('../managers/template-manager');
	sync.get.mockRejectedValueOnce(new Error('temporary'));
	expect(await loadTemplates()).toHaveLength(1);
	await expect(saveTemplateSettings()).rejects.toThrow();
	await loadTemplates();
	expect(sync.set).not.toHaveBeenCalled();
	expect(sync.data).toEqual(old);
});
