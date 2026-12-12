import { showModal, hideModal } from './modal-utils';
import { importTemplateFile } from './import-export';
import { getMessage, translatePage } from './i18n';

export async function showImportModal(
	modalId: string,
	importFunction: (content: string) => Promise<void>,
	fileExtension: string = '.json',
	isTemplateImport: boolean = false,
	modalTitleKey: string = 'import'
): Promise<void> {
	const modal = document.getElementById(modalId);
	const dropZone = modal?.querySelector('.import-drop-zone') as HTMLElement;
	const jsonTextarea = modal?.querySelector('.import-json-textarea') as HTMLTextAreaElement;
	const cancelBtn = modal?.querySelector('.import-cancel-btn') as HTMLElement;
	const confirmBtn = modal?.querySelector('.import-confirm-btn') as HTMLElement;
	const titleElement = modal?.querySelector('.modal-title') as HTMLElement;

	if (!modal || !dropZone || !jsonTextarea || !cancelBtn || !confirmBtn || !titleElement) {
		console.error('Import modal elements not found');
		return;
	}

	titleElement.setAttribute('data-i18n', modalTitleKey);
	const dropZoneTextElement = dropZone.querySelector('p');
	if (dropZoneTextElement) {
		dropZoneTextElement.setAttribute('data-i18n', 'dragAndDropFile');
	}
	jsonTextarea.setAttribute('data-i18n', 'pasteJsonHere');
	cancelBtn.setAttribute('data-i18n', 'cancel');
	confirmBtn.setAttribute('data-i18n', 'import');

	const orText = modal.querySelector('.import-or-text');
	if (orText) {
		orText.setAttribute('data-i18n', 'orPasteBelow');
	}

	jsonTextarea.value = '';

	showModal(modal);
	await translatePage();

	dropZone.removeEventListener('dragover', handleDragOver);
	dropZone.removeEventListener('drop', handleDrop);
	dropZone.removeEventListener('click', openFilePicker);
	cancelBtn.removeEventListener('click', handleCancel);
	confirmBtn.removeEventListener('click', handleConfirm);

	dropZone.addEventListener('dragover', handleDragOver);
	dropZone.addEventListener('drop', handleDrop);
	dropZone.addEventListener('click', openFilePicker);
	cancelBtn.addEventListener('click', handleCancel);
	confirmBtn.addEventListener('click', handleConfirm);

	let fileInput: HTMLInputElement | null = null;

	function handleDragOver(e: DragEvent): void {
		e.preventDefault();
		e.stopPropagation();
	}

	function handleDrop(e: DragEvent): void {
		e.preventDefault();
		e.stopPropagation();
		const files = e.dataTransfer?.files;
		if (files && files.length > 0) {
			if (isTemplateImport) Array.from(files).forEach(handleFile);
			else handleFile(files[0]);
		}
	}

	function openFilePicker(e: Event): void {
		e.preventDefault();
		e.stopPropagation();
		fileInput = document.createElement('input');
		fileInput.type = 'file';
		fileInput.multiple = isTemplateImport;
		fileInput.accept = fileExtension;
		fileInput.onchange = handleFileInputChange;
		fileInput.click();
	}

	function handleFileInputChange(event: Event): void {
		const files = (event.target as HTMLInputElement).files
		if (files && files.length > 0) {
			if (isTemplateImport) Array.from(files).forEach(handleFile);
			else handleFile(files[0]);
		}
		if (fileInput) {
			fileInput.remove();
			fileInput = null;
		}
	}

	function handleFile(file: File): void {
		if (isTemplateImport) {
			importTemplateFile(file);
			cleanupModal();
			hideModal(modal);
		} else {
			const reader = new FileReader();
			reader.onload = (event: ProgressEvent<FileReader>) => {
				const content = event.target?.result as string;
				if (jsonTextarea) {
					jsonTextarea.value = content;
				}
				importFunction(content).then(() => {
					cleanupModal();
					hideModal(modal);
				}).catch((error) => {
					console.error('Error parsing imported template');
					alert(error instanceof Error && !(error instanceof SyntaxError) && (!isTemplateImport || error.message.startsWith('Sync item')) ? error.message : getMessage('failedToImportTemplate'));
				});
			};
			reader.readAsText(file);
		}
	}

	function handleCancel(): void {
		cleanupModal();
		hideModal(modal);
	}

	function handleConfirm(): void {
		if (jsonTextarea) {
			const jsonContent = jsonTextarea.value.trim();
			if (jsonContent) {
				importFunction(jsonContent).then(() => {
					cleanupModal();
					hideModal(modal);
				}).catch((error) => {
					console.error('Import failed');
					alert(error instanceof Error && !(error instanceof SyntaxError) && (!isTemplateImport || error.message.startsWith('Sync item')) ? error.message : getMessage('importFailed'));
				});
			}
		}
	}

	function cleanupModal(): void {
		if (dropZone) {
			dropZone.removeEventListener('dragover', handleDragOver);
			dropZone.removeEventListener('drop', handleDrop);
			dropZone.removeEventListener('click', openFilePicker);
		}
		if (cancelBtn) {
			cancelBtn.removeEventListener('click', handleCancel);
		}
		if (confirmBtn) {
			confirmBtn.removeEventListener('click', handleConfirm);
		}

		if (fileInput) {
			fileInput.remove();
			fileInput = null;
		}
	}
}
