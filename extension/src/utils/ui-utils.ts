export function initializeToggles(container?: HTMLElement | string): void {
	let searchRoot: HTMLElement | Document;
	
	if (!container) {
		searchRoot = document;
	} else if (typeof container === 'string') {
		const containerElement = document.getElementById(container);
		if (!containerElement) {
			console.warn(`Container with ID "${container}" not found`);
			return;
		}
		searchRoot = containerElement;
	} else {
		searchRoot = container;
	}
	
	const checkboxContainers = searchRoot.querySelectorAll('.checkbox-container');
	
	checkboxContainers.forEach(container => {
		if (container.hasAttribute('data-toggle-initialized')) {
			return;
		}

		const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
		
		if (checkbox) {
			updateToggleState(container as HTMLElement, checkbox);

			checkbox.addEventListener('change', () => {
				updateToggleState(container as HTMLElement, checkbox);
				
				const event = new CustomEvent('settings-changed', {
					bubbles: true,
					detail: { 
						id: checkbox.id,
						checked: checkbox.checked 
					}
				});
				checkbox.dispatchEvent(event);
			});
			
			container.addEventListener('click', (event) => {
				// Prevent default only if clicking the container itself
				if (event.target === container || !checkbox.contains(event.target as Node)) {
					event.preventDefault();
					checkbox.checked = !checkbox.checked;
					
					const changeEvent = new Event('change', { bubbles: true });
					checkbox.dispatchEvent(changeEvent);
				}
			});

			container.setAttribute('data-toggle-initialized', 'true');
		}
	});
}

export function updateToggleState(container: HTMLElement, checkbox: HTMLInputElement): void {
	if (checkbox.checked) {
		
		container.classList.add('is-enabled');
	} else {
		container.classList.remove('is-enabled');
	}
}

export function adjustNoteNameHeight(textarea: HTMLTextAreaElement): void {
	textarea.style.height = 'auto';
	textarea.style.height = textarea.scrollHeight + 'px';
}

export function initializeSettingToggle(
	toggleId: string,
	initialValue: boolean,
	onChangeCallback: (checked: boolean) => void
): void {
	const toggle = document.getElementById(toggleId) as HTMLInputElement;
	if (!toggle) return;

	toggle.checked = initialValue;
	
	const container = toggle.closest('.checkbox-container');
	if (container) {
		updateToggleState(container as HTMLElement, toggle);
	}

	toggle.addEventListener('change', () => {
		onChangeCallback(toggle.checked);
		
		const container = toggle.closest('.checkbox-container');
		if (container) {
			updateToggleState(container as HTMLElement, toggle);
		}
	});
}

export function initializeSettingDropdown<T extends string>(
    elementId: string, 
    initialValue: T,
    onChange: (newValue: T) => void
): void {
    const dropdown = document.getElementById(elementId) as HTMLSelectElement;
    if (!dropdown) return;

    dropdown.value = initialValue;

    dropdown.addEventListener('change', () => {
        onChange(dropdown.value as T);
    });
}
