import { interfaceLanguage, texts } from './i18n';
import { NativeError, request } from './protocol';

async function initialize() {
	const { language: saved } = await chrome.storage?.local.get('language') ?? {};
	const language = interfaceLanguage(typeof saved === 'string' ? saved : '');
	const text = texts(language);
	document.documentElement.lang = language;
	document.getElementById('reprocess-title')!.textContent = text.confirmReprocess;
	const yes = document.querySelector<HTMLButtonElement>('#confirm-yes')!;
	const no = document.querySelector<HTMLButtonElement>('#confirm-no')!;
	const errorMessage = document.getElementById('reprocess-error')!;
	yes.textContent = text.confirmYes;
	no.textContent = text.confirmNo;
	no.onclick = () => window.close();
	document.addEventListener('keydown', event => {
		if (event.key === 'Escape' && !no.disabled) window.close();
	});

	yes.onclick = async () => {
		if (yes.disabled) return;
		yes.disabled = no.disabled = true;
		errorMessage.hidden = true;
		const params = new URLSearchParams(location.hash.slice(1));
		const url = params.get('url');
		const tabId = Number(params.get('tab'));
		try {
			await request('START_TRANSCRIPTION', {
				url, source_tab_id: tabId,
				restart: { cache_version: params.get('version'), previous_task_id: params.get('task') },
			});
		} catch (error) {
			const message = error instanceof NativeError ? (text.errors as Record<string, string>)[error.code] : undefined;
			errorMessage.textContent = message || text.failed;
			errorMessage.hidden = false;
			yes.disabled = no.disabled = false;
			return;
		}
		try {
			const tab = await chrome.tabs.get(tabId);
			if (tab.active && tab.url === url) {
				await chrome.windows.update(tab.windowId, { focused: true });
				await chrome.action.openPopup({ windowId: tab.windowId });
			}
		} catch {
			// A manually reopened toolbar popup will reconnect to the accepted task.
		}
		window.close();
	};
}

void initialize();
