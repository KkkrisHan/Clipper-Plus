import { getPropertyTypeIcon } from '../icons/icons';

export function createPopupProperty(name: string, type: string, field: HTMLInputElement | HTMLTextAreaElement): HTMLElement {
	const row = document.createElement('div');
	row.className = 'metadata-property';
	const key = document.createElement('div');
	key.className = 'metadata-property-key';
	const iconContainer = document.createElement('span');
	iconContainer.className = 'metadata-property-icon';
	iconContainer.setAttribute('aria-hidden', 'true');
	const icon = document.createElement('i');
	icon.setAttribute('data-lucide', getPropertyTypeIcon(type));
	iconContainer.append(icon);
	const label = document.createElement('label');
	label.htmlFor = field.id;
	label.textContent = name;
	key.append(iconContainer, label);
	const value = document.createElement('div');
	value.className = 'metadata-property-value';
	field.dataset.type = type;
	value.append(field);
	row.append(key, value);
	return row;
}

export function setupPropertiesToggle(loadCollapsed: () => Promise<boolean | undefined>, saveCollapsed: (collapsed: boolean) => void): void {
	const button = document.querySelector<HTMLButtonElement>('.metadata-properties-header');
	if (!button) return;
	const update = (collapsed: boolean) => {
		button.classList.toggle('collapsed', collapsed);
		button.setAttribute('aria-expanded', String(!collapsed));
		document.querySelector('.metadata-properties')?.classList.toggle('collapsed', collapsed);
	};
	let interacted = false;
	button.addEventListener('click', () => {
		if (button.disabled) return;
		interacted = true;
		const collapsed = !button.classList.contains('collapsed');
		update(collapsed);
		saveCollapsed(collapsed);
	});
	void loadCollapsed().then(collapsed => {
		if (!interacted) update(collapsed ?? false);
	}).catch(console.error);
}
