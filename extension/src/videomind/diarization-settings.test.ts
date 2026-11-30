// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request, type DiarizationTask } from './protocol';
import { initializeDiarizationSetting } from './video-processing-settings';

vi.mock('../utils/i18n', () => ({ getMessage: (key: string) => key }));
vi.mock('./protocol', { spy: true });

const html = readFileSync('src/settings.html', 'utf8');
const send = vi.mocked(request);
const snapshot = (enabled = false, task: Partial<DiarizationTask> | null = null) => ({
 IsDiarization: enabled,
 diarization_task: task ? { task_id: 'task', error: null, result: null, ...task } : null,
});
const unavailable = snapshot(false, { kind: 'check', state: 'COMPLETED', result: { needs_install: true } });

describe('Speaker diarization in Settings', () => {
 let toggle: HTMLInputElement;
 let dialog: HTMLDialogElement;
 let status: Element;
 const flush = () => vi.advanceTimersByTimeAsync(0);

 beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset();
  const settings = new DOMParser().parseFromString(html, 'text/html');
  document.body.replaceChildren(...['#diarization-toggle', '#diarization-status', '#diarization-modal']
   .map(selector => settings.querySelector(selector)!));
  toggle = document.querySelector('input')!;
  dialog = document.querySelector('dialog')!;
  status = document.querySelector('#diarization-status')!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = (value = '') => {
   dialog.returnValue = value;
   dialog.open = false;
   dialog.dispatchEvent(new Event('close'));
  };
  dialog.querySelector('form')!.addEventListener('submit', event => {
   event.preventDefault();
   dialog.close(((event as SubmitEvent).submitter as HTMLButtonElement).value);
  });
 });

 afterEach(() => vi.useRealTimers());

 async function open(configuration = snapshot()) {
  send.mockResolvedValueOnce(configuration);
  initializeDiarizationSetting();
  await flush();
 }

 function change() {
  toggle.checked = !toggle.checked;
  toggle.dispatchEvent(new Event('change'));
 }

 function respond(choice: string) {
  if (choice === 'backdrop') dialog.click();
  else dialog.querySelector<HTMLButtonElement>(`[value="${choice}"]`)!.click();
  return flush();
 }

 const settingsCommands = () => send.mock.calls.filter(([command]) => command === 'SET_DIARIZATION');

 it('enables a ready installation without a confirmation', async () => {
  await open();
  send.mockResolvedValueOnce({ task_id: 'task' }).mockResolvedValueOnce(snapshot(true, { kind: 'check', state: 'COMPLETED' }));
  change();
  await flush();
  expect(settingsCommands()).toEqual([['SET_DIARIZATION', { enabled: true }]]);
  expect(toggle.checked).toBe(true);
  expect(dialog.open).toBe(false);
 });

 it.each(['no', 'cancel', 'backdrop'])('leaves a missing installation disabled on %s', async choice => {
  await open();
  send.mockResolvedValueOnce({ task_id: 'task' }).mockResolvedValueOnce(unavailable);
  change();
  await flush();
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain('diarizationInstallTitle');
  await respond(choice);
  expect(settingsCommands()).toHaveLength(1);
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(false);
 });

 it.each(['no', 'cancel', 'backdrop'])('applies the correct disable action on %s', async choice => {
  await open(snapshot(true));
  send.mockResolvedValueOnce({ IsDiarization: false });
  change();
  expect(dialog.textContent).toContain('diarizationUninstallTitle');
  expect(toggle.checked).toBe(true);
  await respond(choice);
  expect(toggle.checked).toBe(choice !== 'no');
  expect(settingsCommands()).toEqual(choice === 'no' ? [['SET_DIARIZATION', { enabled: false }]] : []);
 });

 it('starts one install and updates the toggle when the engine commits the setting', async () => {
  await open();
  send.mockResolvedValueOnce({ task_id: 'task' }).mockResolvedValueOnce(unavailable)
   .mockResolvedValueOnce({ task_id: 'task' })
   .mockResolvedValueOnce(snapshot(false, { kind: 'install', state: 'QUEUED' }))
   .mockResolvedValueOnce(snapshot(true, { kind: 'install', state: 'COMPLETED' }));
  change();
  await flush();
  await respond('yes');
  expect(dialog.open).toBe(false);
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(true);
  expect(status.textContent).toBe('diarizationInstalling');
  change();
  expect(toggle.checked).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
  expect(settingsCommands()).toEqual([
   ['SET_DIARIZATION', { enabled: true }],
   ['SET_DIARIZATION', { enabled: true, maintenance: true }],
  ]);
 });

 it.each(['FAILED', 'CANCELLED'])('follows an existing install on reopen and allows retry after %s', async end => {
  send.mockResolvedValueOnce(snapshot(false, { kind: 'install', state: 'QUEUED' }))
   .mockResolvedValueOnce(snapshot(false, { kind: 'install', state: end, error: { message: 'Setup stopped.' } as DiarizationTask['error'] }));
  initializeDiarizationSetting();
  await flush();
  expect(toggle.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(false);
  expect(status.textContent).toBe('Setup stopped.');
  send.mockResolvedValueOnce({ task_id: 'task' }).mockResolvedValueOnce(unavailable);
  change();
  await flush();
  expect(dialog.open).toBe(true);
 });

 it('disables before uninstall completes and offers a retry on failure', async () => {
  await open(snapshot(true));
  send.mockResolvedValueOnce({ task_id: 'task' })
   .mockResolvedValueOnce(snapshot(false, { kind: 'uninstall', state: 'QUEUED' }))
   .mockResolvedValueOnce(snapshot(false, { kind: 'uninstall', state: 'FAILED', error: { message: 'File in use.' } as DiarizationTask['error'] }));
  change();
  await respond('yes');
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(true);
  expect(status.textContent).toBe('diarizationUninstalling');
  await vi.advanceTimersByTimeAsync(1000);
  expect(status.textContent).toContain('File in use.');
  expect(toggle.disabled).toBe(false);
  status.querySelector('button')!.click();
  expect(dialog.open).toBe(true);
 });

 it('shows the saved value and blocks writes to an older running engine', async () => {
  send.mockResolvedValueOnce({ IsDiarization: true });
  initializeDiarizationSetting();
  await flush();
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(true);
  expect(status.textContent).toBe('diarizationEngineOutdated');
  change();
  expect(settingsCommands()).toHaveLength(0);
 });
});
