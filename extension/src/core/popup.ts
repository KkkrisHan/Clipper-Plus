import { claimQuickClip, matchesQuickClip } from '../utils/quick-clip';
import { copyToClipboard } from '../utils/clipboard-utils';
import { Template, Property } from '../types/types';
import { incrementStat } from '../utils/storage-utils';
import { generateFrontmatter, saveToObsidian } from '../utils/obsidian-note-creator';
import { extractPageContent, initializePageContent, type ContentResponse } from '../utils/content-extractor';
import { compileTemplate } from '../utils/template-compiler';
import { initializeIcons } from '../icons/icons';
import { findMatchingTemplate, initializeTriggers } from '../utils/triggers';
import { getLocalStorage, setLocalStorage, loadSettings, generalSettings, Settings } from '../utils/storage-utils';
import { unescapeValue } from '../utils/string-utils';
import { loadTemplates } from '../managers/template-manager';
import browser from '../utils/browser-polyfill';
import { addBrowserClassToHtml, detectBrowser } from '../utils/browser-detection';
import { initializeInterpreter, handleInterpreterUI, collectPromptVariables } from '../utils/interpreter';
import { adjustNoteNameHeight } from '../utils/ui-utils';
import { createPopupProperty, setupPropertiesToggle } from '../utils/popup-properties';
import { showVariables, initializeVariablesPanel, updateVariablesPanel } from '../managers/inspect-variables';
import { isBlankPage, isValidUrl, isRestrictedUrl } from '../utils/active-tab-manager';
import { memoizeWithExpiration } from '../utils/memoize';
import { debounce } from '../utils/debounce';
import { sanitizeFileName } from '../utils/string-utils';
import { saveFile } from '../utils/file-utils';
import { translatePage, getMessage, setupLanguageAndDirection } from '../utils/i18n';
import { formatPropertyValue } from '../utils/shared';
import { videoExportState, initializeVideoPopupIfNeeded, isVideoTaskFailed, markOriginalPopupReady, readLatestVideoResult, recordOriginalTemplateMarkdown } from '../videomind/popup';
import { serializeVideoNote } from '../videomind/obsidian';

interface ReaderModeResponse {
	success: boolean;
	isActive: boolean;
}

let loadedSettings: Settings;
let currentTemplate: Template | null = null;
let templates: Template[] = [];
let currentVariables: { [key: string]: string } = {};
let currentTabId: number | undefined;
let lastSelectedVault: string | null = null;

const isSidePanel = window.location.pathname.includes('side-panel.html');
const urlParams = new URLSearchParams(window.location.search);
const isIframe = urlParams.get('context') === 'iframe';

// Memoize compileTemplate with a short expiration and URL-sensitive key
const memoizedCompileTemplate = memoizeWithExpiration(
	async (tabId: number, template: string, variables: { [key: string]: string }, currentUrl: string) => {
		return compileTemplate(tabId, template, variables, currentUrl);
	},
	{
		expirationMs: 5000,
		keyFn: (tabId: number, template: string, variables: { [key: string]: string }, currentUrl: string) =>
			`${tabId}-${template}-${currentUrl}`
	}
);

function getPropertiesFromDOM(): Property[] {
	return Array.from(document.querySelectorAll('.metadata-property input')).map(input => {
		const inputElement = input as HTMLInputElement;
		return {
			id: inputElement.dataset.id || Date.now().toString() + Math.random().toString(36).slice(2, 11),
			name: inputElement.id,
			value: inputElement.type === 'checkbox' ? inputElement.checked : inputElement.value
		};
	}) as Property[];
}

async function getTabInfo(tabId: number): Promise<{ id: number; url: string }> {
	const response = await browser.runtime.sendMessage({ action: "getTabInfo", tabId }) as { success?: boolean; tab?: { id: number; url: string }; error?: string };
	if (!response || !response.success || !response.tab) {
		throw new Error((response && response.error) || 'Failed to get tab info');
	}
	// On the reader page, tabs.get() can't see the extension page URL
	// without the tabs permission. Fall back to the readerUrl param
	// passed through the iframe src.
	if (!response.tab.url) {
		const readerUrl = urlParams.get('readerUrl');
		if (readerUrl) {
			response.tab.url = readerUrl;
		}
	}
	return response.tab;
}

async function getCurrentTabInfo(): Promise<{ url: string; title?: string }> {
	if (!currentTabId) {
		return { url: '' };
	}
	
	try {
		const tab = await getTabInfo(currentTabId);
		const extractedData = await memoizedExtractPageContent(currentTabId, !isVideoTaskFailed());
		return { 
			url: tab.url, 
			title: extractedData?.title || document.title 
		};
	} catch (error) {
		console.warn('Failed to get current tab info for stats');
		return { url: '' };
	}
}

// Memoize extractPageContent with URL-sensitive key
const memoizedExtractPageContent = memoizeWithExpiration(
	async (tabId: number, includeVideoSubtitles = true) => {
		await getTabInfo(tabId);
		return extractPageContent(tabId, includeVideoSubtitles);
	},
	{
		expirationMs: 5000,
		keyFn: async (tabId: number, includeVideoSubtitles = true) => {
			const tab = await getTabInfo(tabId);
			return `${tabId}-${tab.url}-${includeVideoSubtitles}`;
		}
	}
);

// Width is used to update the note name field height
let previousWidth = window.innerWidth;

function setPopupDimensions() {
	// Get the actual height of the popup after the browser has determined its maximum
	const actualHeight = document.documentElement.offsetHeight;
	
	const viewportHeight = window.innerHeight;
	const viewportWidth = window.innerWidth;
	
	const finalHeight = Math.min(actualHeight, viewportHeight);
	
	document.documentElement.style.setProperty('--chromium-popup-height', `${finalHeight}px`);

	if (viewportWidth !== previousWidth) {
		previousWidth = viewportWidth;
		
		const noteNameField = document.getElementById('note-name-field') as HTMLTextAreaElement;
		if (noteNameField) {
			adjustNoteNameHeight(noteNameField);
		}
	}
}

const debouncedSetPopupDimensions = debounce(setPopupDimensions, 100);

async function initializeExtension(tabId: number) {
	try {
		await translatePage();
		
		await setupLanguageAndDirection();
		
		// First, add the browser class to allow browser-specific styles to apply
		await addBrowserClassToHtml();
		
		// Set an initial large height to allow the browser to determine the maximum height
		// This is necessary for browsers that allow scaling the popup via page zoom
		document.documentElement.style.setProperty('--chromium-popup-height', '2000px');
		
		// Use setTimeout to ensure the DOM has updated before we measure
		setTimeout(() => {
			setPopupDimensions();
		}, 0);

		templates = await loadTemplates();

		if (templates.length === 0) {
			console.error('No templates loaded');
			return false;
		}

		// Initialize triggers to speed up template matching
		initializeTriggers(templates);

		currentTemplate = templates[0];

		lastSelectedVault = await getLocalStorage('lastSelectedVault');
		if (!lastSelectedVault && loadedSettings.vaults.length > 0) {
			lastSelectedVault = loadedSettings.vaults[0];
		}

		const tab = await getTabInfo(tabId);
		if (!tab.url || isBlankPage(tab.url)) {
			showError('pageCannotBeClipped');
			return;
		}
		if (!isValidUrl(tab.url)) {
			showError('onlyHttpSupported');
			return;
		}
		if (isRestrictedUrl(tab.url)) {
			showError('pageCannotBeClipped');
			return;
		}

		setupMessageListeners();
		setupStorageListeners();

		await checkHighlighterModeState(tabId);

		return true;
	} catch (error) {
		console.error('Error initializing extension');
		showError('failedToInitialize');
		return false;
	}
}

const debouncedHighlightRefresh = debounce(() => {
	if (currentTabId !== undefined) {
		memoizedExtractPageContent.clear();
		memoizedCompileTemplate.clear();
		refreshFields(currentTabId, { checkTemplateTriggers: false, rebuildSkeleton: false });
	}
}, 300);

function setupStorageListeners() {
	browser.storage.local.onChanged.addListener((changes) => {
		if (changes.highlights) {
			debouncedHighlightRefresh();
		}
	});
}

function setupMessageListeners() {
	browser.runtime.onMessage.addListener((request: any) => {
		if (request.action === "tabUrlChanged") {
			if (request.tabId === currentTabId) {
				if (currentTabId !== undefined) {
					refreshFields(currentTabId);
				}
			}
		} else if (request.action === "activeTabChanged") {
			// Only handle active tab changes if we're in side panel mode, not iframe mode
			if (isSidePanel && !isIframe) {
				currentTabId = request.tabId;
				if (request.isRestrictedUrl) {
					showError('pageCannotBeClipped');
				} else if (request.isValidUrl) {
					if (currentTabId !== undefined) {
						refreshFields(currentTabId); // Force template check when URL changes
					}
				} else if (request.isBlankPage) {
					showError('pageCannotBeClipped');
				} else {
					showError('onlyHttpSupported');
				}
			}
		}
		return undefined;
	});
}

document.addEventListener('DOMContentLoaded', initializePopup);

export async function initializePopup() {
	if (isIframe) {
		document.documentElement.classList.add('is-embedded');
	}

	const isSidePanel = document.documentElement.classList.contains('is-side-panel');

	try {
		loadedSettings = await loadSettings();
		// Get the active tab via background script to handle Firefox compatibility
		const [active] = await browser.tabs.query({ active: true, currentWindow: true });
		const response = active?.id ? { tabId: active.id } :
			await browser.runtime.sendMessage({ action: "getActiveTab" }) as { tabId?: number; error?: string };
		if (!response || response.error || !response.tabId) {
			showError(getMessage('pleaseReload'));
			return;
		}
		
		currentTabId = response.tabId;
		if ((!isSidePanel || isIframe) && chrome.storage?.session) {
			const tabId = currentTabId;
			const receive = async () => {
				const target = await claimQuickClip(tabId, isIframe);
				if (target) {
					shortcut = target;
					void runShortcut();
				}
			};
			chrome.storage.session.onChanged.addListener(changes => {
				if (changes['quick-clip:' + tabId]?.newValue) void receive();
			});
			await receive();
		}
		const tab = await getTabInfo(currentTabId);
		const currentBrowser = await detectBrowser();
		const isMobile = currentBrowser === 'mobile-safari';

		const openBehavior: Settings['openBehavior'] = isMobile && loadedSettings.openBehavior !== 'reader' ? 'popup' : loadedSettings.openBehavior;

		// Check if we should open in an iframe, but only if the URL is valid
		if (isValidUrl(tab.url) && !isBlankPage(tab.url) && openBehavior === 'embedded' && !isIframe && !isSidePanel) {
			try {
				const response = await browser.runtime.sendMessage({ action: "getActiveTabAndToggleIframe" }) as { success?: boolean; error?: string };
				if (response && response.success) {
					window.close();
					return;
				} else if (response && response.error) {
					console.error('Error toggling iframe');
					// If there's an error, we'll fall through and open the normal popup.
				}
			} catch (error) {
				console.error('Error toggling iframe');
				// If there's an error, we'll fall through and open the normal popup.
			}
		}

		if (!shortcut && isValidUrl(tab.url) && !isBlankPage(tab.url) && openBehavior === 'reader' && !isIframe && !isSidePanel) {
			try {
				const response = await browser.runtime.sendMessage({
					action: "toggleReaderMode",
					tabId: currentTabId
				}) as ReaderModeResponse;
				if (response && response.success) {
					window.close();
					return;
				}
			} catch (error) {
				console.error('Error toggling reader mode');
				// If there's an error, we'll fall through and open the normal popup.
			}
		}

		// Keep popup.html as the sole action entry. Video status and transcripts
		// integrate with the original clipper fields; ordinary pages use the
		// unchanged upstream initialization.
		browser.runtime.connect({ name: 'popup' });
		setupPropertiesToggle(() => getLocalStorage('propertiesCollapsed'), collapsed => {
			void setLocalStorage('propertiesCollapsed', collapsed).catch(console.error);
		});
		const settingsButton = document.getElementById('open-settings');
		if (settingsButton) {
			settingsButton.addEventListener('click', async function() {
				try {
					await browser.runtime.sendMessage({ action: "openOptionsPage" });
					setTimeout(() => window.close(), 50);
				} catch (error) {
					console.error('Error opening options page');
				}
			});
			initializeIcons(settingsButton);
		}
		// Start cache/video discovery without delaying the upstream popup. Ordinary
		// webpages continue through the original initialization and never wait for
		// Native Messaging or the local speech engine.
		let firstExtraction: Promise<ContentResponse | null> | undefined;
		const getFirstExtraction = () => firstExtraction ??= memoizedExtractPageContent(tab.id);
		let videoDisplayed = false;
		const revealClipper = () => {
			clearError();
			document.querySelector('.clipper')?.removeAttribute('inert');
		};
		const videoInitialization = openBehavior === 'popup' && !isIframe && !isSidePanel
			? initializeVideoPopupIfNeeded(tab.url, getFirstExtraction, () => {
				videoDisplayed = true;
				revealClipper();
			}, refreshPopup).catch(error => {
				console.error('Error resolving video popup state');
			})
			: Promise.resolve();

		const refreshButton = document.getElementById('refresh-pane');
		if (refreshButton) {
			if (isIframe) {
				refreshButton.style.display = 'none';
			} else {
				refreshButton.addEventListener('click', (e) => {
					e.preventDefault();
					refreshPopup();
					initializeIcons(refreshButton);
				});
			}
		}
		if (currentTabId) {
			const initialized = await initializeExtension(currentTabId);
			if (!initialized) {
				markOriginalPopupReady(false);
				if (!videoDisplayed) showError(getMessage('failedToInitialize'));
				return;
			}

			try {
				// DOM-dependent initializations
				updateVaultDropdown(loadedSettings.vaults);
				populateTemplateDropdown();
				setupEventListeners(currentTabId);
				await initializeUI();

				determineMainAction();

				const showMoreActionsButton = document.getElementById('show-variables');
				if (showMoreActionsButton) {
					showMoreActionsButton.addEventListener('click', (e) => {
						e.preventDefault();
						showVariables();
					});
				}

				// A resumed task already owns subtitle discovery in the background.
				const extracted = await refreshFields(currentTabId, {}, () => isVideoTaskFailed() || (videoDisplayed && !firstExtraction)
					? memoizedExtractPageContent(tab.id, false) : getFirstExtraction());
				if (extracted) console.info('[Clipper Plus] video_init_timing', {
					stage: 'T4_markdown_first_render', at_ms: Math.round(performance.timeOrigin + performance.now())
				});
				markOriginalPopupReady(extracted);
				if (extracted || videoDisplayed) revealClipper();
				await videoInitialization;
				initializedEditor = true;
				const clipButton = document.getElementById('clip-btn') as HTMLButtonElement;
				if (!document.getElementById('videomind-controls') || document.getElementById('videomind-controls')?.hidden) {
					clipButton.disabled = !extracted;
				}
				document.addEventListener('video-editor-state', () => { void runShortcut(); });
				void runShortcut();
			} catch (error) {
				markOriginalPopupReady(false);
				console.error('Error initializing popup');
				if (!videoDisplayed) showError(getMessage('pleaseReload'));
			}
		} else {
			markOriginalPopupReady(false);
			showError(getMessage('pleaseReload'));
		}
	} catch (error) {
		markOriginalPopupReady(false);
		console.error('Error getting active tab');
		showError(getMessage('pleaseReload'));
	}
}

function setupEventListeners(tabId: number) {
	const templateDropdown = document.getElementById('template-select') as HTMLSelectElement;
	if (templateDropdown) {
		templateDropdown.addEventListener('change', function(this: HTMLSelectElement) {
			handleTemplateChange(this.value);
		});
	}

	const noteNameField = document.getElementById('note-name-field') as HTMLTextAreaElement;
	if (noteNameField) {
		noteNameField.addEventListener('input', () => adjustNoteNameHeight(noteNameField));
		noteNameField.addEventListener('keydown', function(e) {
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
			}
		});
	}

	const highlighterModeButton = document.getElementById('highlighter-mode');
	if (highlighterModeButton) {
		highlighterModeButton.addEventListener('click', () => toggleHighlighterMode(tabId));
	}

	const embeddedModeButton = document.getElementById('embedded-mode');
		if (embeddedModeButton) {
			embeddedModeButton.addEventListener('click', async function() {
				try {
					await browser.runtime.sendMessage({ action: "getActiveTabAndToggleIframe" });
					setTimeout(() => window.close(), 50);
				} catch (error) {
					console.error('Error toggling emedded iframe');
				}
			});
		}

	const moreButton = document.getElementById('more-btn');
	const moreDropdown = document.getElementById('more-dropdown');
	const copyContentButton = document.getElementById('copy-content');
	const saveDownloadsButton = document.getElementById('save-downloads');

	if (moreButton && moreDropdown) {
		moreButton.addEventListener('click', (e) => {
			e.stopPropagation();
			moreDropdown.classList.toggle('show');
		});

		document.addEventListener('click', (e) => {
			if (!moreButton.contains(e.target as Node)) {
				moreDropdown.classList.remove('show');
			}
		});
	}

	if (copyContentButton) {
		copyContentButton.addEventListener('click', () => void performAction('copyToClipboard'));
	}

	if (saveDownloadsButton) {
		saveDownloadsButton.addEventListener('click', () => void performAction('saveFile'));
	}

	const shareButtons = document.querySelectorAll('.share-content');
	if (shareButtons) {
		shareButtons.forEach(button => {
			button.addEventListener('click', () => {
				if (!actionReady()) return;
				void currentNote().then(({ title, markdown }) => {
					// Call share directly from the click handler
					let fileName = sanitizeFileName(title || 'untitled');
					if (!fileName.toLowerCase().endsWith('.md')) {
						fileName += '.md';
					}

					if (navigator.share && navigator.canShare) {
						const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
						const file = new File([blob], fileName, { type: 'text/markdown;charset=utf-8' });
						
						const shareData = {
							files: [file],
							text: 'Shared from Obsidian Web Clipper'
						};

						if (navigator.canShare(shareData)) {
							const pathField = document.getElementById('path-name-field') as HTMLInputElement;
							const vaultDropdown = document.getElementById('vault-select') as HTMLSelectElement;
							const path = pathField?.value || '';
							const vault = vaultDropdown?.value || '';

							navigator.share(shareData)
								.then(async () => {
									const tabInfo = await getCurrentTabInfo();
									await incrementStat('share', vault, path, tabInfo.url, tabInfo.title);
									const moreDropdown = document.getElementById('more-dropdown');
									if (moreDropdown) {
											moreDropdown.classList.remove('show');
									}
								})
								.catch((error) => {
									console.error('Error sharing');
								});
						}
					}
				}).catch(error => {
					console.error('Could not load note to share');
					showError('failedToSaveFile');
				});
			});
		});
	}

	const shareButtonElements = document.querySelectorAll('.share-content');
	if (shareButtonElements.length > 0) {
		detectBrowser().then(browser => {
			const isSafariBrowser = ['safari', 'mobile-safari', 'ipad-os'].includes(browser);
			if (!isSafariBrowser || !navigator.share || !navigator.canShare) {
				shareButtonElements.forEach(button => {
					const parentElement = button.closest('.share-btn, .menu-item') as HTMLElement;
					if (parentElement) {
						parentElement.style.display = 'none';
					}
				});
			} else {
				// Test if we can share files (only on Safari)
				try {
					const testFile = new File(["test"], "test.txt", { type: "text/plain" });
					const testShare = { files: [testFile] };
					if (!navigator.canShare(testShare)) {
						throw new Error('canShare returned false');
					}
				} catch {
					shareButtonElements.forEach(button => {
						const parentElement = button.closest('.share-btn, .menu-item') as HTMLElement;
						if (parentElement) {
							parentElement.style.display = 'none';
						}
					});
				}
			}
		});
	}

	const readerModeButton = document.getElementById('reader-mode');
	if (readerModeButton) {
		readerModeButton.addEventListener('click', () => toggleReaderMode(tabId));
		checkReaderModeState(tabId);
	}
}

async function initializeUI() {
	const clipButton = document.getElementById('clip-btn');
	if (clipButton) {
		clipButton.focus();
	} else {
		console.warn('Clip button not found');
	}

	const showMoreActionsButton = document.getElementById('show-variables') as HTMLElement;
	const variablesPanel = document.createElement('div');
	variablesPanel.className = 'variables-panel';
	document.body.appendChild(variablesPanel);

	if (showMoreActionsButton) {
		showMoreActionsButton.addEventListener('click', async (e) => {
			e.preventDefault();
			initializeVariablesPanel(variablesPanel, currentTemplate, currentVariables);
			await showVariables();
		});
	}

	if (isSidePanel) {
		browser.runtime.sendMessage({ action: "sidePanelOpened" });
		
		window.addEventListener('unload', () => {
			browser.runtime.sendMessage({ action: "sidePanelClosed" });
		});
	}
}

function showError(messageKey: string): void {
	const errorMessage = document.querySelector('.error-message') as HTMLElement;
	const clipper = document.querySelector('.clipper') as HTMLElement;

	if (errorMessage && clipper) {
		errorMessage.textContent = getMessage(messageKey);
		errorMessage.style.display = 'flex';
		clipper.style.display = 'none';

		document.body.classList.add('has-error');
	}
}
function clearError(): void {
	const errorMessage = document.querySelector('.error-message') as HTMLElement;
	const clipper = document.querySelector('.clipper') as HTMLElement;

	if (errorMessage && clipper) {
		errorMessage.style.display = 'none';
		clipper.style.removeProperty('display');

		document.body.classList.remove('has-error');
	}
}

async function waitForInterpreter(interpretBtn: HTMLButtonElement): Promise<void> {
	return new Promise((resolve, reject) => {
		const started = performance.now();
		const checkProcessing = () => {
			if (performance.now() - started > 120000) {
				reject(new Error(getMessage('failedToProcessInterpreter')));
				return;
			}
			if (!interpretBtn.classList.contains('processing')) {
				if (interpretBtn.classList.contains('done')) {
					resolve();
				} else if (interpretBtn.classList.contains('error')) {
					reject(new Error(getMessage('failedToProcessInterpreter')));
				} else {
					setTimeout(checkProcessing, 100);
				}
			} else {
				setTimeout(checkProcessing, 100);
			}
		};
		checkProcessing();
	});
}

let refreshing = 0;
let fieldsReady = false;
async function refreshFields(...args: Parameters<typeof renderFields>): Promise<boolean> {
	refreshing++;
	try {
		fieldsReady = await renderFields(...args);
		return fieldsReady;
	} finally {
		refreshing--;
		void runShortcut();
	}
}

async function renderFields(tabId: number, { checkTemplateTriggers = true, rebuildSkeleton = true }: { checkTemplateTriggers?: boolean; rebuildSkeleton?: boolean } = {}, initialExtraction?: () => Promise<ContentResponse | null>): Promise<boolean> {
	if (templates.length === 0) {
		console.warn('No templates available');
		showError('noTemplates');
		return false;
	}

	try {
		const tab = await getTabInfo(tabId);
		if (!tab.url || isBlankPage(tab.url)) {
			showError('pageCannotBeClipped');
			return false;
		}
		if (!isValidUrl(tab.url)) {
			showError('onlyHttpSupported');
			return false;
		}
		if (isRestrictedUrl(tab.url)) {
			showError('pageCannotBeClipped');
			return false;
		}

		// Start content extraction (don't await yet)
		const extractionPromise = initialExtraction ? initialExtraction() : memoizedExtractPageContent(tabId, !isVideoTaskFailed());

		// Match URL/regex triggers immediately (schema triggers will await extraction)
		if (checkTemplateTriggers) {
			const getSchemaOrgData = async () => {
				const data = await extractionPromise;
				return data?.schemaOrgData;
			};

			const matchedTemplate = await findMatchingTemplate(tab.url, getSchemaOrgData);
			if (matchedTemplate) {
				currentTemplate = matchedTemplate;
				updateTemplateDropdown();
			}
		}

		if (rebuildSkeleton) {
			buildTemplateFieldsSkeleton(currentTemplate);
		}

		const extractedData = await extractionPromise;
		if (extractedData) {
			const currentUrl = tab.url;

			const initializedContent = await initializePageContent(
				extractedData.content,
				extractedData.selectedHtml,
				extractedData.extractedContent,
				currentUrl,
				extractedData.schemaOrgData,
				extractedData.fullHtml,
				extractedData.highlights || [],
				extractedData.title,
				extractedData.author,
				extractedData.description,
				extractedData.favicon,
				extractedData.image,
				extractedData.published,
				extractedData.site,
				extractedData.wordCount,
				extractedData.language || '',
				extractedData.metaTags
			);
			if (initializedContent) {
				currentVariables = initializedContent.currentVariables;

				await fillTemplateFieldValues(
					tabId,
					currentTemplate,
					initializedContent.currentVariables,
					extractedData.schemaOrgData
				);

				updateVariablesPanel(currentTemplate, currentVariables);
			} else {
				throw new Error('Unable to initialize page content.');
			}
		} else {
			throw new Error('Unable to extract page content.');
		}
		return true;
	} catch (error) {
		console.error('Error refreshing fields');
		showError('pleaseReload');
		return false;
	}
}

function updateTemplateDropdown() {
	const templateDropdown = document.getElementById('template-select') as HTMLSelectElement;
	if (templateDropdown && currentTemplate) {
		templateDropdown.value = currentTemplate.id;
	}
}

function populateTemplateDropdown() {
	const templateDropdown = document.getElementById('template-select') as HTMLSelectElement;
	if (templateDropdown && currentTemplate) {
		templateDropdown.textContent = '';
		templates.forEach((template: Template) => {
			const option = document.createElement('option');
			option.value = template.id;
			option.textContent = template.name;
			templateDropdown.appendChild(option);
		});
		templateDropdown.value = currentTemplate.id;
	}
}

function buildTemplateFieldsSkeleton(template: Template | null) {
	if (!template) return;

	const vaultDropdown = document.getElementById('vault-select') as HTMLSelectElement;
	if (vaultDropdown) {
		if (template.vault) {
			vaultDropdown.value = template.vault;
		} else if (lastSelectedVault) {
			vaultDropdown.value = lastSelectedVault;
		}
	}

	const properties = document.getElementById('popup-properties');
	if (properties && properties.dataset.videoResult !== 'true') {
		const rows = (Array.isArray(template.properties) ? template.properties : []).map(property => {
			const type = generalSettings.propertyTypes.find(p => p.name === property.name)?.type || 'text';
			const field = document.createElement('input');
			field.id = property.name;
			field.dataset.templateValue = property.value;
			field.type = type === 'checkbox' ? 'checkbox' : 'text';
			return createPopupProperty(property.name, type, field);
		});
		properties.replaceChildren(...rows);
		initializeIcons(properties);
	}

	const noteNameField = document.getElementById('note-name-field') as HTMLTextAreaElement;
	if (noteNameField) {
		noteNameField.setAttribute('data-template-value', template.noteNameFormat);
	}

	const pathField = document.getElementById('path-name-field') as HTMLInputElement;
	const pathContainer = document.querySelector('.vault-path-container') as HTMLElement;
	if (pathField && pathContainer) {
		const isDailyNote = template.behavior === 'append-daily' || template.behavior === 'prepend-daily';
		if (isDailyNote) {
			pathField.style.display = 'none';
		} else {
			pathContainer.style.display = 'flex';
			pathField.setAttribute('data-template-value', template.path);
		}
	}

	const noteContentField = document.getElementById('note-content-field') as HTMLTextAreaElement;
	if (noteContentField) {
		noteContentField.setAttribute('data-template-value', template.noteContentFormat || '');
	}

	const interpreterContainer = document.getElementById('interpreter');
	const interpretBtn = document.getElementById('interpret-btn');
	const hasPromptVars = properties?.dataset.videoResult !== 'true' && generalSettings.interpreterEnabled && collectPromptVariables(template).length > 0;
	if (interpreterContainer) interpreterContainer.style.display = hasPromptVars ? 'flex' : 'none';
	if (interpretBtn) interpretBtn.style.display = hasPromptVars ? 'inline-block' : 'none';

	// Populate model dropdown immediately (only needs generalSettings)
	if (hasPromptVars) {
		const modelSelect = document.getElementById('model-select') as HTMLSelectElement;
		if (modelSelect) {
			const enabledModels = generalSettings.models.filter(model => model.enabled);
			modelSelect.textContent = '';
			enabledModels.forEach(model => {
				const option = document.createElement('option');
				option.value = model.id;
				option.textContent = model.name;
				modelSelect.appendChild(option);
			});
			modelSelect.value = generalSettings.interpreterModel || (enabledModels[0]?.id ?? '');
			modelSelect.style.display = 'inline-block';
		}
	}
}

async function fillTemplateFieldValues(currentTabId: number, template: Template | null, variables: { [key: string]: string }, schemaOrgData?: any) {
	if (!template) return;

	const currentUrl = currentTabId ? (await getTabInfo(currentTabId)).url || '' : '';

	currentVariables = variables;

	if (!Array.isArray(template.properties)) return;

	// Compile all templates in parallel
	const [compiledPropertyValues, formattedNoteName, formattedPath, formattedContent] = await Promise.all([
		Promise.all(template.properties.map(property =>
			memoizedCompileTemplate(currentTabId!, unescapeValue(property.value), variables, currentUrl)
		)),
		memoizedCompileTemplate(currentTabId!, template.noteNameFormat, variables, currentUrl),
		memoizedCompileTemplate(currentTabId!, template.path, variables, currentUrl),
		template.noteContentFormat
			? memoizedCompileTemplate(currentTabId!, template.noteContentFormat, variables, currentUrl)
			: Promise.resolve('')
	]);

	// The current template can still change the Vault and Folder for a cached result.
	if (document.getElementById('popup-properties')?.dataset.videoResult !== 'true') {
		for (let i = 0; i < template.properties.length; i++) {
			const property = template.properties[i];
			const inputElement = document.getElementById(property.name) as HTMLInputElement;
			if (!inputElement) continue;
			const propertyType = inputElement.getAttribute('data-type') || 'text';
			const value = formatPropertyValue(compiledPropertyValues[i], propertyType, property.value);
			if (propertyType === 'checkbox') {
				inputElement.checked = value === 'true';
			} else {
				inputElement.value = value;
			}
		}
	}

	const noteNameField = document.getElementById('note-name-field') as HTMLTextAreaElement;
	const noteContentField = document.getElementById('note-content-field') as HTMLTextAreaElement;
	const videoReady = noteContentField?.dataset.clipperPlusMarkdown === 'true';
	if (noteNameField && !videoReady) {
		noteNameField.value = formattedNoteName.trim();
		adjustNoteNameHeight(noteNameField);
	}

	const pathField = document.getElementById('path-name-field') as HTMLInputElement;
	if (pathField) {
		pathField.value = formattedPath;
	}

	if (noteContentField && !videoReady) {
		noteContentField.value = template.noteContentFormat ? formattedContent : '';
		recordOriginalTemplateMarkdown(noteContentField.value);
	}

	if (!videoReady && generalSettings.interpreterEnabled) {
		await initializeInterpreter(template, variables, currentTabId!, currentUrl);

		const promptVariables = collectPromptVariables(template);

		if (generalSettings.interpreterAutoRun && promptVariables.length > 0) {
			try {
				const interpretBtn = document.getElementById('interpret-btn') as HTMLButtonElement;
				const modelSelect = document.getElementById('model-select') as HTMLSelectElement;
				const selectedModelId = modelSelect?.value || generalSettings.interpreterModel;
				const modelConfig = generalSettings.models.find(m => m.id === selectedModelId);
				if (!modelConfig) {
					throw new Error(`Model configuration not found for ${selectedModelId}`);
				}
				await handleInterpreterUI(template, variables, currentTabId!, currentUrl, modelConfig);

				if (interpretBtn) {
					interpretBtn.classList.add('done');
					interpretBtn.disabled = true;
				}
			} catch (error) {
				console.error('Error auto-processing with interpreter');
				const interpretBtn = document.getElementById('interpret-btn') as HTMLButtonElement;
				if (interpretBtn) {
					interpretBtn.classList.add('error');
				}
			}
		}
	}

}

function updateVaultDropdown(vaults: string[]) {
	const vaultDropdown = document.getElementById('vault-select') as HTMLSelectElement | null;
	const vaultContainer = document.getElementById('vault-container');

	if (!vaultDropdown || !vaultContainer) return;

	vaultDropdown.textContent = '';
	
	vaults.forEach(vault => {
		const option = document.createElement('option');
		option.value = vault;
		option.textContent = vault;
		vaultDropdown.appendChild(option);
	});

	// Only show vault selector if vaults are defined
	if (vaults.length > 0) {
		vaultContainer.style.display = 'block';
		if (lastSelectedVault && vaults.includes(lastSelectedVault)) {
			vaultDropdown.value = lastSelectedVault;
		} else {
			vaultDropdown.value = vaults[0];
		}
	} else {
		vaultContainer.style.display = 'none';
	}

	vaultDropdown.addEventListener('change', () => {
		lastSelectedVault = vaultDropdown.value;
		setLocalStorage('lastSelectedVault', lastSelectedVault);
	});
}

function refreshPopup() {
	window.location.reload();
}

function handleTemplateChange(templateId: string) {
	currentTemplate = templates.find(t => t.id === templateId) || templates[0];
	refreshFields(currentTabId!, { checkTemplateTriggers: false });
}

function setReaderButtonState(isActive: boolean) {
	const readerButton = document.getElementById('reader-mode');
	if (readerButton) {
		readerButton.classList.toggle('active', isActive);
		readerButton.setAttribute('aria-pressed', isActive.toString());
		readerButton.title = isActive ? getMessage('disableReader') : getMessage('enableReader');
	}
}

async function checkReaderModeState(tabId: number) {
	try {
		// When embedded in a reader.html page, we know reader mode is active
		if (urlParams.get('readerUrl')) {
			setReaderButtonState(true);
			return;
		}

		// Query the actual page DOM via content script rather than
		// relying on background state, which can be stale across tabs
		const response = await browser.runtime.sendMessage({
			action: "sendMessageToTab",
			tabId: tabId,
			message: { action: "getReaderModeState" }
		}) as { isActive: boolean } | undefined;

		setReaderButtonState(response?.isActive ?? false);
	} catch (error) {
		// Tab may not have content script loaded yet
		console.error('Error checking reader mode state');
	}
}

async function checkHighlighterModeState(tabId: number) {
	try {
		const response = await browser.runtime.sendMessage({
			action: "getHighlighterMode",
			tabId: tabId
		}) as { isActive: boolean };

		const isHighlighterMode = response.isActive;
		
		loadedSettings = await loadSettings();
		
		updateHighlighterModeUI(isHighlighterMode);
	} catch (error) {
		console.error('Error checking highlighter mode state');
		updateHighlighterModeUI(false);
	}
}

async function toggleHighlighterMode(tabId: number) {
	try {
		const response = await browser.runtime.sendMessage({
			action: "toggleHighlighterMode",
			tabId: tabId
		}) as { success: boolean, isActive: boolean, error?: string };

		if (response && response.success) {
			const isNowActive = response.isActive;
			updateHighlighterModeUI(isNowActive);

			// Close the popup if highlighter mode is turned on and not in side panel
			if (isNowActive && !isSidePanel && !isIframe) {
				setTimeout(() => window.close(), 50);
			}
		} else {
			throw new Error(response.error || "Failed to toggle highlighter mode.");
		}
	} catch (error) {
		console.error('Error toggling highlighter mode');
		showError('failedToToggleHighlighter');
	}
}

function updateHighlighterModeUI(isActive: boolean) {
	const highlighterModeButton = document.getElementById('highlighter-mode');
	if (highlighterModeButton) {
		if (generalSettings.highlighterEnabled) {
			highlighterModeButton.style.display = 'flex';
			highlighterModeButton.classList.toggle('active', isActive);
			highlighterModeButton.setAttribute('aria-pressed', isActive.toString());
			highlighterModeButton.title = isActive ? getMessage('disableHighlighter') : getMessage('highlighterOn');
		} else {
			highlighterModeButton.style.display = 'none';
		}
	}
}

async function toggleReaderMode(tabId: number) {
	try {
		// When embedded in a reader.html page, pass the reader URL
		// so the background can navigate away even without tab URL access
		const response = await browser.runtime.sendMessage({
			action: "toggleReaderMode",
			tabId: tabId,
			readerUrl: urlParams.get('readerUrl') || undefined
		}) as ReaderModeResponse;

		if (response && response.success) {
			setReaderButtonState(response.isActive ?? false);
		}

		// Close the popup if not in side panel or iframe
		if (!isSidePanel && !isIframe) {
			window.close();
		}
	} catch (error) {
		console.error('Error toggling reader mode');
		showError('failedToToggleReaderMode');
	}
}

type Action = Settings['saveBehavior'];
let initializedEditor = false;
let exporting = false;
let shortcut: Awaited<ReturnType<typeof claimQuickClip>>;

function actionStatus(message: string) {
	let status = document.getElementById('clip-status');
	if (!status) {
		status = document.createElement('div');
		status.id = 'clip-status';
		status.setAttribute('role', 'status');
		document.getElementById('clip-btn')?.closest('.clipper-footer')?.append(status);
	}
	status.textContent = message;
	status.hidden = !message;
}

function actionReady(): boolean {
	const button = document.getElementById('clip-btn') as HTMLButtonElement | null;
	const body = document.getElementById('note-content-field') as HTMLTextAreaElement | null;
	return initializedEditor && !refreshing && !exporting && !!button && !button.disabled &&
		!!body && (fieldsReady || body.dataset.clipperPlusMarkdown === 'true') &&
		!document.querySelector('.clipper[inert]') && !document.body.classList.contains('has-error') &&
		!document.getElementById('note-content-container')?.classList.contains('subtitle-decision');
}

async function runShortcut(): Promise<void> {
	if (!shortcut || !initializedEditor || refreshing) return;
	const state = videoExportState();
	if (state === 'waiting') {
		actionStatus(getMessage('quickClipWaiting'));
		return;
	}
	const target = shortcut;
	shortcut = undefined;
	if (state === 'blocked' || !actionReady() || target.id !== currentTabId) {
		actionStatus(getMessage('quickClipStopped'));
		return;
	}
	await performAction(loadedSettings.saveBehavior, target);
}

async function performAction(action: Action, target?: NonNullable<typeof shortcut>): Promise<void> {
	if (!actionReady() || !currentTemplate || !currentTabId) return;
	const tabId = currentTabId;
	const template = currentTemplate;
	const body = document.getElementById('note-content-field') as HTMLTextAreaElement;
	const interpret = document.getElementById('interpret-btn') as HTMLButtonElement;
	const button = document.getElementById('clip-btn') as HTMLButtonElement;
	shortcut = undefined;
	exporting = true;
	button.disabled = true;
	actionStatus('');
	let handedOff = false;
	try {
		if (body.dataset.clipperPlusMarkdown !== 'true' && generalSettings.interpreterEnabled && interpret &&
			collectPromptVariables(template).length && (action === 'addToObsidian' || target || interpret.classList.contains('processing'))) {
			if (!interpret.classList.contains('processing') && !interpret.classList.contains('done')) interpret.click();
			await waitForInterpreter(interpret);
		}
		const { title, markdown } = await currentNote();
		if (!markdown.trim() || (target && (!body.value.trim() || !await matchesQuickClip(target))) ||
			currentTabId !== tabId || template !== currentTemplate || refreshing ||
			document.getElementById('action-buttons')?.classList.contains('transcribing')) {
			actionStatus(getMessage('quickClipStopped'));
			return;
		}
		const vault = (document.getElementById('vault-select') as HTMLSelectElement)?.value || template.vault || '';
		const daily = template.behavior.endsWith('-daily');
		const path = daily ? '' : (document.getElementById('path-name-field') as HTMLInputElement)?.value || '';
		if (action === 'copyToClipboard') {
			if (!await copyToClipboard(markdown, tabId)) throw new Error('Copy failed.');
			actionStatus(getMessage('copied'));
		} else if (action === 'saveFile') {
			await saveFile({ content: markdown, fileName: sanitizeFileName(title) || 'untitled', tabId });
		} else {
			await saveToObsidian(markdown, daily ? '' : title, path, vault, template.behavior, tabId);
			handedOff = true;
			actionStatus(getMessage('obsidianHandoff'));
		}
		document.getElementById('more-dropdown')?.classList.remove('show');
		// A bookkeeping failure must never trigger another external handoff.
		try {
			const info = await getCurrentTabInfo();
			await incrementStat(action, vault, path, info.url, info.title);
			if (handedOff) {
				lastSelectedVault = vault;
				await setLocalStorage('lastSelectedVault', vault);
			}
		} catch { console.warn('Clip accepted. Could not update local history.'); }
		if (handedOff && !isSidePanel) window.close();
	} catch {
		actionStatus(getMessage(action === 'copyToClipboard' ? 'failedToCopyText' :
			action === 'saveFile' ? 'failedToSaveFile' : 'obsidianUnconfirmed'));
	} finally {
		exporting = false;
		button.disabled = document.getElementById('action-buttons')?.classList.contains('transcribing') || false;
	}
}

function determineMainAction() {
	const mainButton = document.getElementById('clip-btn') as HTMLButtonElement;
	const secondaryActions = document.querySelector('#more-dropdown .secondary-actions');
	if (!mainButton || !secondaryActions) return;
	secondaryActions.replaceChildren();
	const actions: Action[] = ['addToObsidian', 'copyToClipboard', 'saveFile'];
	const primary = loadedSettings.saveBehavior;
	mainButton.textContent = getMessage(primary);
	mainButton.onclick = () => void performAction(primary);
	for (const action of actions) {
		if (action !== primary) addSecondaryAction(secondaryActions, action, () => void performAction(action));
	}
}

function addSecondaryAction(container: Element, actionType: string, handler: () => void) {
	const menuItem = document.createElement('div');
	menuItem.className = 'menu-item';
	
	const menuItemIcon = document.createElement('div');
	menuItemIcon.className = 'menu-item-icon';
	
	const iconElement = document.createElement('i');
	iconElement.setAttribute('data-lucide', getActionIcon(actionType));
	menuItemIcon.appendChild(iconElement);
	
	const menuItemTitle = document.createElement('div');
	menuItemTitle.className = 'menu-item-title';
	menuItemTitle.setAttribute('data-i18n', actionType);
	menuItemTitle.textContent = getMessage(actionType);
	
	menuItem.appendChild(menuItemIcon);
	menuItem.appendChild(menuItemTitle);
	
	menuItem.addEventListener('click', handler);
	container.appendChild(menuItem);
	initializeIcons(menuItem);
}

function getActionIcon(actionType: string): string {
	switch (actionType) {
		case 'copyToClipboard': return 'copy';
		case 'saveFile': return 'file-down';
		case 'addToObsidian': return 'pen-line';
		default: return 'plus';
	}
}

async function currentNote(): Promise<{ title: string; markdown: string }> {
	const noteContentField = document.getElementById('note-content-field') as HTMLTextAreaElement;
	if (noteContentField.dataset.clipperPlusMarkdown === 'true') {
		const entry = await readLatestVideoResult();
		if (!entry) throw new Error('The video result is no longer available.');
		return serializeVideoNote(entry);
	}
	const noteNameField = document.getElementById('note-name-field') as HTMLTextAreaElement | null;
	const body = noteContentField.value;
	const frontmatter = await generateFrontmatter(getPropertiesFromDOM());
	return { title: noteNameField?.value || '', markdown: frontmatter + body };
}

window.addEventListener('resize', debouncedSetPopupDimensions);
