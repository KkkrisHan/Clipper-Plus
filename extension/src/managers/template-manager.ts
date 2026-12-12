import { Template, PropertyType } from '../types/types';
import { checkQuota, decodeTemplate, encodeTemplate, templateIds } from '../utils/settings-backup';
import { withSettingsLock } from '../utils/settings-storage';
import browser from '../utils/browser-polyfill';
import { generalSettings } from '../utils/storage-utils';
import { addPropertyType } from './property-types-manager';
import { getMessage } from '../utils/i18n';

export let templates: Template[] = [];
export let editingTemplateIndex = -1;

let incompleteRead = false;

export function setEditingTemplateIndex(index: number): void {
	editingTemplateIndex = index;
}

export async function loadTemplates(): Promise<Template[]> {
	try {
		templates = await withSettingsLock(async () => {
			const data = await browser.storage.sync.get(null);
			const ids = templateIds(data.template_list === undefined ? [] : data.template_list);
			const loaded: Template[] = [];
			for (const id of ids) {
				try { loaded.push(decodeTemplate(data['template_' + id], id)); }
				catch { /* Keep the original index until the missing items can be recovered. */ }
			}
			incompleteRead = loaded.length !== ids.length;
			if (loaded.length) return loaded;
			const fallback = createDefaultTemplate();
			incompleteRead ||= Object.keys(data).some(k => k.startsWith('template_') && k !== 'template_list');
			if (!incompleteRead) await writeTemplates([fallback], data);
			return [fallback];
		});
	} catch {
		incompleteRead = true;
		if (!templates.length) templates = [createDefaultTemplate()];
	}
	if (incompleteRead) console.warn('Template storage incomplete. Reopen Settings to retry.');
	else {
		try { await updateGlobalPropertyTypes(templates); }
		catch { console.warn('Property initialization failed. Reopen Settings to retry.'); }
	}
	return templates;
}

async function writeTemplates(items: Template[], data: Record<string, unknown>): Promise<string[]> {
	const warnings: string[] = [];
	const updates: Record<string, unknown> = { template_list: templateIds(items.map(t => t.id)) };
	for (const template of items) {
		if (!template.noteNameFormat?.trim()) {
			warnings.push('Empty note name format. Using "{{title}}".');
			template.noteNameFormat = '{{title}}';
		}
		updates['template_' + template.id] = encodeTemplate(template);
	}
	checkQuota({ ...data, ...updates });
	await browser.storage.sync.set(updates);
	return warnings;
}

export async function saveTemplateSettings(): Promise<string[]> {
	if (incompleteRead) throw new Error('Templates could not be fully loaded. Reopen Settings before editing.');
	return withSettingsLock(async () => writeTemplates(templates, await browser.storage.sync.get(null)));
}

export function createDefaultTemplate(): Template {
	return {
		id: Date.now().toString() + Math.random().toString(36).slice(2, 11),
		name: getMessage('defaultTemplateName'),
		behavior: 'create',
		noteNameFormat: '{{title}}',
		path: 'Clippings',
		noteContentFormat: '{{content}}',
		context: "",
		properties: [
			{ id: Date.now().toString() + Math.random().toString(36).slice(2, 11), name: 'title', value: '{{title}}' },
			{ id: Date.now().toString() + Math.random().toString(36).slice(2, 11), name: 'source', value: '{{url}}' },
			{ id: Date.now().toString() + Math.random().toString(36).slice(2, 11), name: 'author', value: '{{author|split:", "|wikilink|join}}' },
			{ id: Date.now().toString() + Math.random().toString(36).slice(2, 11), name: 'published', value: '{{published}}' },
			{ id: Date.now().toString() + Math.random().toString(36).slice(2, 11), name: 'created', value: '{{date}}' },
			{ id: Date.now().toString() + Math.random().toString(36).slice(2, 11), name: 'description', value: '{{description}}' },
			{ id: Date.now().toString() + Math.random().toString(36).slice(2, 11), name: 'tags', value: 'clippings' }
		],
		triggers: []
	};
}

export function getEditingTemplateIndex(): number {
	return editingTemplateIndex;
}

export function getTemplates(): Template[] {
	return templates;
}

export function findTemplateById(id: string): Template | undefined {
	return templates.find(template => template.id === id);
}

export function duplicateTemplate(templateId: string): Template {
	const originalTemplate = templates.find(t => t.id === templateId);
	if (!originalTemplate) {
		throw new Error('Template not found');
	}

	const newTemplate: Template = JSON.parse(JSON.stringify(originalTemplate));
	newTemplate.id = Date.now().toString() + Math.random().toString(36).slice(2, 11);
	newTemplate.name = getUniqueTemplateName(originalTemplate.name);
	
	templates.unshift(newTemplate);
	return newTemplate;
}

function getUniqueTemplateName(baseName: string): string {
	const baseNameWithoutNumber = baseName.replace(/\s\d+$/, '');
	const existingNames = new Set(templates.map(t => t.name));
	let newName = baseNameWithoutNumber;
	let counter = 1;

	while (existingNames.has(newName)) {
		counter++;
		newName = `${baseNameWithoutNumber} ${counter}`;
	}

	return newName;
}

export async function deleteTemplate(templateId: string): Promise<boolean> {
	const index = templates.findIndex(t => t.id === templateId);
	if (index === -1 || incompleteRead) return false;
	return withSettingsLock(async () => {
		const data = await browser.storage.sync.get('template_list');
		const ids = templateIds(data.template_list);
		await browser.storage.sync.set({ template_list: ids.filter(id => id !== templateId) });
		templates.splice(index, 1);
		setEditingTemplateIndex(-1);
		await browser.storage.sync.remove('template_' + templateId);
		return true;
	});
}

async function updateGlobalPropertyTypes(templates: Template[]): Promise<void> {
	const existingTypes = new Set(generalSettings.propertyTypes.map(p => p.name));
	const newTypes: PropertyType[] = [];

	const defaultTypes: { [key: string]: { type: string, defaultValue: string } } = {
		'title': { type: 'text', defaultValue: '{{title}}' },
		'source': { type: 'text', defaultValue: '{{url}}' },
		'author': { type: 'multitext', defaultValue: '{{author|split:", "|wikilink|join}}' },
		'published': { type: 'date', defaultValue: '{{published}}' },
		'created': { type: 'date', defaultValue: '{{date}}' },
		'description': { type: 'text', defaultValue: '{{description}}' },
		'tags': { type: 'multitext', defaultValue: 'clippings' }
	};

	templates.forEach(template => {
		template.properties.forEach(property => {
			if (!existingTypes.has(property.name)) {
				const defaultType = defaultTypes[property.name] || { type: 'text', defaultValue: '' };
				newTypes.push({ 
					name: property.name, 
					type: defaultType.type,
					defaultValue: defaultType.defaultValue
				});
				existingTypes.add(property.name);
			}
		});
	});

	for (const newType of newTypes) {
		await addPropertyType(newType.name, newType.type, newType.defaultValue);
	}
}

export async function rebuildTemplateList(): Promise<void> {
	await withSettingsLock(async () => {
		const data = await browser.storage.sync.get(null);
		const ids = Object.keys(data)
			.filter(key => key.startsWith('template_') && key !== 'template_list')
			.map(key => key.slice(9));
		const updates = { template_list: templateIds(ids) };
		checkQuota({ ...data, ...updates });
		await browser.storage.sync.set(updates);
	});
	await loadTemplates();
}

// Preserve the existing Settings console recovery command.
export const cleanupTemplateStorage = rebuildTemplateList;
