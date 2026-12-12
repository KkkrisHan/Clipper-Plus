import { replaceStoredSettings } from './settings-storage';
import { compressToUTF16, decompressFromUTF16 } from 'lz-string';
import type { Template } from '../types/types';

type Data = Record<string, any>;
const record = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value);
const string = (v: unknown) => typeof v === 'string';
const strings = (v: unknown) => Array.isArray(v) && v.every(string);
const validId = (id: unknown) => typeof id === 'string' && !!id.trim() && id !== 'list';
const propertyTypes = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime'];
const behaviors = ['create', 'append-specific', 'append-daily', 'prepend-specific', 'prepend-daily', 'overwrite'];
const invalid = () => new Error('Invalid settings backup. Choose an Export all settings JSON file.');

export function templateIds(value: unknown): string[] {
	if (!Array.isArray(value) || !value.every(validId) || new Set(value).size !== value.length) throw invalid();
	return value;
}

export function decodeTemplate(value: unknown, id: string): Template {
	if (Array.isArray(value)) {
		if (!strings(value)) throw invalid();
		value = JSON.parse(decompressFromUTF16(value.join('')) || 'null');
	}
	if (!validId(id) || !record(value) || (value.id !== undefined && value.id !== id) ||
		!string(value.name) || !behaviors.includes(value.behavior) || !string(value.noteContentFormat) ||
		['noteNameFormat', 'path', 'vault', 'context'].some(k => k in value && !string(value[k])) ||
		('triggers' in value && !strings(value.triggers)) || !Array.isArray(value.properties) ||
		!value.properties.every((p: unknown) => record(p) && string(p.name) && string(p.value) &&
			(!('id' in p) || string(p.id)) && (!('type' in p) || propertyTypes.includes(p.type)))) throw invalid();
	return { noteNameFormat: '{{title}}', path: '', ...value, id } as Template;
}

const bytes = (value: string) => new TextEncoder().encode(value).length;
function itemSize(key: string, value: unknown, label = key): number {
	const size = bytes(key) + bytes(JSON.stringify(value));
	if (size > 8192) throw new Error('Sync item "' + label + '" exceeds 8,192 bytes. Reduce its size and retry.');
	return size;
}

export function encodeTemplate(template: Template): string[] {
	// Keep the historical array format. Chrome counts the entire array as one item.
	const encoded = [compressToUTF16(JSON.stringify(template))];
	itemSize('template_' + template.id, encoded, template.name);
	return encoded;
}

export function checkQuota(data: Data): void {
	const keys = Object.keys(data);
	if (keys.length > 512 || keys.reduce((n, k) => n + itemSize(k, data[k]), 0) > 102400) {
		throw new Error('Insufficient sync storage. Back up your settings and free space before retrying.');
	}
}

function fields(value: unknown, schema: Record<string, string | readonly unknown[]>): void {
	if (!record(value)) throw invalid();
	for (const [key, item] of Object.entries(value)) {
		const type = schema[key];
		if (!Object.prototype.hasOwnProperty.call(schema, key) || !(Array.isArray(type) ? type.includes(item)
			: type === 'strings' ? strings(item) : type === 'array' ? Array.isArray(item)
			: type === 'number' ? Number.isFinite(item) && item >= 0 : typeof item === type)) throw invalid();
	}
}

const actions = ['addToObsidian', 'saveFile', 'copyToClipboard', 'share', 'readerMode'];
const sections: Record<string, Parameters<typeof fields>[1]> = {
	general_settings: { showMoreActionsButton: 'boolean', betaFeatures: 'boolean', legacyMode: 'boolean',
		silentOpen: 'boolean', openBehavior: [true, false, 'popup', 'embedded', 'reader'], saveBehavior: actions.slice(0, 3) },
	interpreter_settings: { interpreterModel: 'string', models: 'array', providers: 'array',
		interpreterEnabled: 'boolean', interpreterAutoRun: 'boolean', defaultPromptContext: 'string' },
	highlighter_settings: { highlighterEnabled: 'boolean', alwaysShowHighlights: 'boolean', highlightBehavior: 'string' },
	reader_settings: { fontSize: 'number', lineHeight: 'number', maxWidth: 'number', lightTheme: 'string',
		darkTheme: 'string', appearance: ['auto','light','dark'], fonts: 'strings', defaultFont: 'string',
		blendImages: 'boolean', colorLinks: 'boolean', followLinks: 'boolean', pinPlayer: 'boolean',
		autoScroll: 'boolean', highlightActiveLine: 'boolean', customCss: 'string' },
	stats: Object.fromEntries(actions.map(key => [key, 'number'])),
};

function validateSettings(data: Data): void {
	if (!record(data)) throw invalid();
	const ids = templateIds(data.template_list);
	if (!ids.length && !Object.keys(sections).some(key => record(data[key]) && Object.keys(data[key]).length)) throw invalid();
	for (const key of Object.keys(data)) {
		if (Object.prototype.hasOwnProperty.call(sections, key)) fields(data[key], sections[key]);
		else if (key === 'migrationVersion') {
			if (!Number.isSafeInteger(data[key]) || data[key] < 0) throw invalid();
		} else if (key === 'vaults') {
			if (!strings(data[key])) throw invalid();
		} else if (['property_types','history','ratings'].includes(key)) {
			if (!Array.isArray(data[key])) throw invalid();
			for (const item of data[key]) {
				if (!record(item)) throw invalid();
				if (key === 'property_types') {
					fields(item, { name: 'string', type: propertyTypes, defaultValue: 'string' });
					if (!string(item.name) || !propertyTypes.includes(item.type)) throw invalid();
				} else if (key === 'ratings') {
					fields(item, { date: 'string', rating: 'number' });
					if (!string(item.date) || !Number.isFinite(item.rating)) throw invalid();
				} else {
					fields(item, { datetime: 'string', url: 'string', action: actions, title: 'string', vault: 'string', path: 'string' });
					if (!string(item.datetime) || !string(item.url) || !actions.includes(item.action)) throw invalid();
				}
			}
		} else if (key !== 'template_list' && !key.startsWith('template_')) throw invalid();
	}
	for (const list of ['providers','models']) {
		const seen = new Set<string>();
		for (const item of data.interpreter_settings?.[list] ?? []) {
			const provider = list === 'providers';
			if (provider) fields(item, { id: 'string', name: 'string', baseUrl: 'string', apiKey: 'string', apiKeyRequired: 'boolean', presetId: 'string' });
			else fields(item, { id: 'string', name: 'string', providerId: 'string', providerModelId: 'string', enabled: 'boolean' });
			if (!item.id || !item.name || seen.has(item.id) || (provider ? !string(item.baseUrl)
				: !item.providerId || !item.providerModelId || typeof item.enabled !== 'boolean')) throw invalid();
			seen.add(item.id);
		}
	}
	for (const id of ids) if (!Object.prototype.hasOwnProperty.call(data, 'template_' + id)) throw invalid();
}

function withoutSecrets(data: Data): Data {
	return JSON.parse(JSON.stringify(data, (key, value) => {
		if (/(api[_-]?key|token|secret|password|authorization|credential|cookie)$/i.test(key)) return undefined;
		if (key === 'baseUrl' && typeof value === 'string') {
			return value.replace(/^(https?:\/\/)[^/]*@/i, '$1').split(/[?#]/)[0];
		}
		return value;
	}));
}

export function exportBackup(data: Data): Data {
	const copy = { ...data };
	for (const key of Object.keys(copy)) {
		if (key.startsWith('template_') && key !== 'template_list') copy[key] = decodeTemplate(copy[key], key.slice(9));
	}
	return withoutSecrets(copy);
}

export function prepareBackup(data: Data, previous: Data): Data {
	validateSettings(data);
	const next = withoutSecrets(data);
	for (const key of Object.keys(next)) {
		if (key.startsWith('template_') && key !== 'template_list') next[key] = encodeTemplate(decodeTemplate(next[key], key.slice(9)));
	}
	for (const provider of next.interpreter_settings?.providers ?? []) {
		const old = previous.interpreter_settings?.providers?.find((p: Data) => p.id === provider.id && p.baseUrl === provider.baseUrl);
		provider.apiKey = old?.apiKey || '';
	}
	// Old keys remain until all incoming items have been read back.
	checkQuota({ ...previous, ...next });
	return next;
}

export function replaceSettings(data: Data, approve: () => boolean): Promise<boolean> {
	return replaceStoredSettings(before => prepareBackup(data, before), approve);
}
