// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { claimQuickClip, openQuickClip } from '../utils/quick-clip';

const tab = { id:7, windowId:2, url:'https://example.org/article', active:true };
const event = { addListener:vi.fn(), removeListener:vi.fn() };
const send = vi.fn();
const stat = vi.fn();
const extract = vi.fn();
const download = vi.fn();
const latest = vi.fn();
const runtime = vi.fn();
const settings = { vaults:[], propertyTypes:[], openBehavior:'popup', saveBehavior:'copyToClipboard', legacyMode:true };
let state = 'ready';
vi.mock('../utils/browser-polyfill', () => ({ default:{
	tabs:{query:async () => [tab]}, storage:{local:{onChanged:event}},
	runtime:{connect:vi.fn(), onMessage:event, sendMessage:send},
} }));
vi.mock('../utils/storage-utils', () => ({ generalSettings:settings, loadSettings:async () => settings,
	getLocalStorage:async () => undefined, setLocalStorage:async () => {}, incrementStat:stat }));
vi.mock('../utils/browser-detection', () => ({ addBrowserClassToHtml:vi.fn(), detectBrowser:async () => 'chrome' }));
vi.mock('../utils/i18n', () => ({ getMessage:(key:string) => key, setupLanguageAndDirection:vi.fn(), translatePage:vi.fn() }));
vi.mock('../utils/content-extractor', () => ({ extractPageContent:extract, initializePageContent:() => ({currentVariables:{}}) }));
vi.mock('../utils/template-compiler', () => ({ compileTemplate:async (_:number, s:string) => s }));
vi.mock('../utils/triggers', () => ({ findMatchingTemplate:vi.fn(), initializeTriggers:vi.fn() }));
vi.mock('../utils/interpreter', () => ({}));
vi.mock('../icons/icons', () => ({ initializeIcons:vi.fn() }));
vi.mock('../managers/inspect-variables', () => ({ updateVariablesPanel:vi.fn() }));
vi.mock('../managers/template-manager', () => ({ loadTemplates:async () => [{ id:'1', name:'Note', path:'', properties:[],
	behavior:'create', noteNameFormat:'Title', noteContentFormat:'PRIVATE-NOTE' }] }));
vi.mock('../videomind/popup', () => ({ initializeVideoPopupIfNeeded:async () => {}, videoExportState:() => state,
	markOriginalPopupReady:vi.fn(), recordOriginalTemplateMarkdown:vi.fn(), isVideoTaskFailed:() => false, readLatestVideoResult:latest,
	lookupRuntime:runtime, runtimeOwnsPage:(value:any) => !!value.cached?.entry }));

const button = () => document.querySelector<HTMLButtonElement>('#clip-btn')!;
const body = () => document.querySelector<HTMLTextAreaElement>('#note-content-field')!;
let success = false;
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	state = 'ready';
	tab.url = 'https://example.org/article';
	success = false;
	settings.saveBehavior = 'copyToClipboard';
	document.documentElement.innerHTML = readFileSync('src/popup.html','utf8');
	const store: Record<string, any> = {};
	Object.defineProperty(navigator,'locks',{ configurable:true, value:{request:(_:string, run:Function) => run()} });
	vi.stubGlobal('chrome', { tabs:{ get:async () => tab }, storage:{ session:{ onChanged:event,
		get:async () => ({...store}), set:async (data:object) => Object.assign(store,data), remove:async (key:string) => delete store[key] }},
		downloads:{ download, onChanged:event, search:async () => [{ state:success ? 'complete' : 'interrupted' }] } });
	URL.createObjectURL = () => 'blob:test';
	URL.revokeObjectURL = vi.fn();
	download.mockResolvedValue(10);
	extract.mockResolvedValue({content:'test'});
	runtime.mockResolvedValue({ snapshot: { task: null }, cached: { entry: null } });
	send.mockImplementation(async ({action}) => action === 'getTabInfo' ? {success:true, tab} : {success});
	vi.spyOn(window,'close').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['copyToClipboard','saveFile','addToObsidian'])('keeps the legacy %s label and handler in sync across failure and retry', async action => {
	settings.saveBehavior = action;
	const { initializePopup } = await import('./popup');
	await initializePopup();
	expect(button().textContent).toBe(action);
	body().dataset.clipperPlusMarkdown = 'true';
	body().value = 'Legacy result';
	latest.mockResolvedValue({ title:'Title', markdown:body().value });
	button().click();
	await vi.waitFor(() => expect(document.getElementById('clip-status')?.textContent).toBe(
		action === 'saveFile' ? 'failedToSaveFile' : action === 'addToObsidian' ? 'obsidianUnconfirmed' : 'failedToCopyText'));
	expect(stat).not.toHaveBeenCalled();
	expect(window.close).not.toHaveBeenCalled();
	expect(body().value).toBe('Legacy result');
	if (action === 'saveFile') expect(download).toHaveBeenCalledTimes(1);
	else expect(send.mock.calls.filter(([r]) => r.action === (action === 'addToObsidian' ? 'openObsidianUrl' : 'copy-to-clipboard'))).toHaveLength(1);
	success = true;
	button().click();
	await vi.waitFor(() => expect(stat).toHaveBeenCalledTimes(1));
	expect(stat.mock.calls[0][0]).toBe(action);
});

it('claims only the correct tab and waits for extraction and video readiness exactly once', async () => {
	success = true;
	state = 'waiting';
	await openQuickClip(tab,false,async () => {});
	expect(await claimQuickClip(8,false)).toBeUndefined();
	expect(await claimQuickClip(7,true)).toBeUndefined();
	let finish!: Function;
	extract.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
	const { initializePopup } = await import('./popup');
	const opened = initializePopup();
	await vi.waitFor(() => expect(extract).toHaveBeenCalled());
	button().click();
	expect(stat).not.toHaveBeenCalled();
	finish({content:'ready'});
	await opened;
	expect(stat).not.toHaveBeenCalled();
	state = 'ready';
	document.dispatchEvent(new Event('video-editor-state'));
	document.dispatchEvent(new Event('video-editor-state'));
	await vi.waitFor(() => expect(stat).toHaveBeenCalledTimes(1));
	expect(await claimQuickClip(7,false)).toBeUndefined();
	expect(send.mock.calls.filter(([r]) => r.action === 'copy-to-clipboard')).toHaveLength(1);
});

it('stops a shortcut after failed extraction', async () => {
	success = true;
	extract.mockResolvedValueOnce(null);
	await openQuickClip(tab,false,async () => {});
	const { initializePopup } = await import('./popup');
	await initializePopup();
	expect(document.body.classList.contains('has-error')).toBe(true);
	expect(stat).not.toHaveBeenCalled();
});

it.each(['ready', 'blocked', 'waiting'])('never renders video description as content (%s)', async videoState => {
	tab.url = 'https://www.youtube.com/watch?v=8y-pS_nxf6U';
	state = videoState;
	extract.mockResolvedValue({ content: '<iframe src="https://www.youtube.com/embed/8y-pS_nxf6U"></iframe><p>Video description</p>',
		description: 'Video description', extractedContent: {}, subtitleStatus: 'absent' });
	const { initializePopup } = await import('./popup');
	await initializePopup();
	expect(body().value).toBe('');
});

it('renders source captions only even when the template has unrelated text', async () => {
	tab.url = 'https://www.youtube.com/watch?v=8y-pS_nxf6U';
	extract.mockResolvedValue({ content: '<p>Video description</p>', description: 'Video description',
		extractedContent: { transcript: '**0:01** · Actual caption.' }, subtitleStatus: 'extracted' });
	const { initializePopup } = await import('./popup');
	await initializePopup();
	expect(body().value).toBe('**0:01** · Actual caption.');
});

it('keeps ordinary webpage template content unchanged', async () => {
	const { initializePopup } = await import('./popup');
	await initializePopup();
	expect(body().value).toBe('PRIVATE-NOTE');
});


it('does not start source extraction while the runtime lookup is pending or after a cache hit', async () => {
	tab.url = 'https://www.youtube.com/watch?v=abc';
	let finish!: (value: unknown) => void;
	runtime.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
	const { initializePopup } = await import('./popup');
	const opened = initializePopup();
	await vi.waitFor(() => expect(runtime).toHaveBeenCalledWith(tab.url));
	expect(extract).not.toHaveBeenCalled();
	finish({ cached: { entry: { title: 'Cached', markdown: 'Transcript' } } });
	await opened;
	expect(extract).not.toHaveBeenCalled();
});
