import { Template } from '../types/types';
import { templates, saveTemplateSettings, editingTemplateIndex, loadTemplates } from '../managers/template-manager';
import { showTemplateEditor, updateTemplateList } from '../managers/template-ui';
import { sanitizeFileName } from './string-utils';
import { generalSettings, loadSettings } from '../utils/storage-utils';
import { addPropertyType, updatePropertyTypesList } from '../managers/property-types-manager';
import { showImportModal } from './import-modal';
import browser from '../utils/browser-polyfill';
import { saveFile } from './file-utils';
import { copyToClipboard } from './clipboard-utils';
import { decodeTemplate, encodeTemplate, exportBackup, replaceSettings } from './settings-backup';
import { withSettingsLock } from './settings-storage';
import { getMessage } from './i18n';

const SCHEMA_VERSION = '0.1.0';

export async function exportTemplate(): Promise<void> {
	if (editingTemplateIndex === -1) {
		alert(getMessage('selectTemplateToExport'));
		return;
	}

	const template = templates[editingTemplateIndex] as Template;
	const sanitizedName = sanitizeFileName(template.name);
	const fileName = `${sanitizedName.replace(/\s+/g, '-').toLowerCase()}-clipper.json`;

	const isDailyNote = template.behavior === 'append-daily' || template.behavior === 'prepend-daily';

	const orderedTemplate: Partial<Template> & { schemaVersion: string } = {
		schemaVersion: SCHEMA_VERSION,
		name: template.name,
		behavior: template.behavior,
		noteContentFormat: template.noteContentFormat,
		properties: template.properties.map(({ name, value, type }) => ({
			name,
			value,
			type: type || generalSettings.propertyTypes.find(pt => pt.name === name)?.type || 'text'
		})),
		triggers: template.triggers,
	};

	// Only include noteNameFormat and path for non-daily note behaviors
	if (!isDailyNote) {
		orderedTemplate.noteNameFormat = template.noteNameFormat;
		orderedTemplate.path = template.path;
	}

	if (template.context) {
		orderedTemplate.context = template.context;
	}

	const content = JSON.stringify(orderedTemplate, null, '\t');
	
	await saveFile({
		content,
		fileName,
		mimeType: 'application/json',
		onError: (error) => console.error('Failed to export template')
	});
}

async function processImportedTemplate(data: unknown): Promise<Template> {
	const id = crypto.randomUUID();
	if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid template file');
	const importedTemplate = decodeTemplate({ ...data, id }, id);
	if (!importedTemplate.behavior.endsWith('-daily') && (!('path' in data) || !('noteNameFormat' in data))) {
		throw new Error('Missing template file name or path.');
	}
	encodeTemplate(importedTemplate);
	if (importedTemplate.properties) {
		for (const prop of importedTemplate.properties) {
			const existingPropertyType = generalSettings.propertyTypes.find(pt => pt.name === prop.name);
			if (!existingPropertyType) {
				// Only add the property type if it doesn't exist
				await addPropertyType(prop.name, prop.type || 'text', prop.value || '');
			}
		}
		
		importedTemplate.properties = importedTemplate.properties.map(prop => {
			const existingPropertyType = generalSettings.propertyTypes.find(pt => pt.name === prop.name);
			return {
				id: prop.id || (Date.now().toString() + Math.random().toString(36).slice(2, 9)),
				name: prop.name,
				value: prop.value,
				type: existingPropertyType ? existingPropertyType.type : (prop.type || 'text')
			};
		});
	}

	let newName = importedTemplate.name as string;
	let counter = 1;
	while (templates.some(t => t.name === newName)) {
		newName = `${importedTemplate.name} (${counter++})`;
	}
	importedTemplate.name = newName;

	return importedTemplate;
}

export function importTemplateFile(file: File): void {
	void file.text().then(importTemplateFromJson).catch(error => {
		alert(error instanceof Error && error.message.startsWith('Sync item') ? error.message : getMessage('failedToImportTemplate'));
	});
}

export function showTemplateImportModal(): void {
	showImportModal(
		'import-modal',
		importTemplateFromJson,
		'.json',
		true,
		'importTemplate'
	);
}

async function importTemplateFromJson(jsonContent: string): Promise<void> {
	const template = await processImportedTemplate(JSON.parse(jsonContent));
	templates.unshift(template);
	try {
		await saveTemplateSettings();
	} catch (error) {
		const index = templates.indexOf(template);
		if (index !== -1) templates.splice(index, 1);
		throw error;
	}
	updateTemplateList();
	showTemplateEditor(template);
}

export function copyTemplateToClipboard(template: Template): void {
	const isDailyNote = template.behavior === 'append-daily' || template.behavior === 'prepend-daily';

	const orderedTemplate: Partial<Template> & { schemaVersion: string } = {
		schemaVersion: SCHEMA_VERSION,
		name: template.name,
		behavior: template.behavior,
		noteContentFormat: template.noteContentFormat,
		properties: template.properties.map(({ name, value, type }) => ({
			name,
			value,
			type: type || generalSettings.propertyTypes.find(pt => pt.name === name)?.type || 'text'
		})),
		triggers: template.triggers,
	};

	// Only include noteNameFormat and path for non-daily note behaviors
	if (!isDailyNote) {
		orderedTemplate.noteNameFormat = template.noteNameFormat;
		orderedTemplate.path = template.path;
	}

	if (template.context) {
		orderedTemplate.context = template.context;
	}

	const jsonContent = JSON.stringify(orderedTemplate, null, 2);
	
	copyToClipboard(
		jsonContent
	).then(success => {
		if (success) {
			alert(getMessage('templateCopied'));
		} else {
			alert(getMessage('templateCopyError'));
		}
	});
}

export async function exportAllSettings(): Promise<void> {
	try {
		const data = await withSettingsLock(() => browser.storage.sync.get(null));
		await saveFile({
			content: JSON.stringify(exportBackup(data), null, 2),
			fileName: 'obsidian-web-clipper-settings.json',
			mimeType: 'application/json',
		});
	} catch {
		alert(getMessage('failedToExportSettings'));
	}
}

export function importAllSettings(): void {
	showImportModal(
		'import-modal',
		importAllSettingsFromJson,
		'.json',
		false,
		'importAllSettings'
	);
}

async function importAllSettingsFromJson(jsonContent: string): Promise<void> {
	const imported = await replaceSettings(JSON.parse(jsonContent), () =>
		confirm(getMessage('confirmReplaceSettings') + '\n' + getMessage('backupRestoreCredentials')));
	if (!imported) return;
	await loadSettings();
	await loadTemplates();
	updateTemplateList();
	updatePropertyTypesList();
	alert(getMessage('settingsImportSuccess'));
}
