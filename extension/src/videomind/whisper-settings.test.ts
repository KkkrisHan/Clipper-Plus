// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeError, request } from './protocol';
import { initializeWhisperModelSetting } from './whisper-settings';

vi.mock('../utils/i18n', () => ({ getMessage: (key: string) => key }));
vi.mock('./protocol', { spy: true });

const send = vi.mocked(request);
const options = [{ id: 'base', name: 'Base' }, { id: 'tiny', name: 'Tiny' }];
const configuration = (model = 'base', pending: object | null = null) =>
 ({ whisper: { model, options, switch: pending } });

describe('Whisper Model in Settings', () => {
 let select: HTMLSelectElement;
 let feedback: HTMLElement;

 beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset();
  document.body.innerHTML = '<select id="whisper-model-select" disabled></select><div id="whisper-model-status"></div>';
  select = document.querySelector('select')!;
  feedback = document.querySelector('#whisper-model-status')!;
 });

 afterEach(() => vi.useRealTimers());

 async function load() {
  initializeWhisperModelSetting();
  await vi.advanceTimersByTimeAsync(0);
 }

 function chooseTiny() {
  select.value = 'tiny';
  select.dispatchEvent(new Event('change'));
 }

 it('reads the configured value and switches once while leaving the committed value visible', async () => {
  send.mockResolvedValueOnce(configuration())
   .mockResolvedValueOnce({ task_id: 'switch-id' })
   .mockResolvedValueOnce(configuration('base', { task_id: 'switch-id', state: 'QUEUED' }))
   .mockResolvedValueOnce(configuration('tiny', { task_id: 'switch-id', state: 'COMPLETED' }));
  await load();
  expect(select.value).toBe('base');
  expect(Array.from(select.options, option => option.text)).toEqual(['Base', 'Tiny']);

  chooseTiny();
  expect(select.value).toBe('base');
  expect(select.disabled).toBe(true);
  select.dispatchEvent(new Event('change'));

  await vi.advanceTimersByTimeAsync(1000);
  expect(feedback.textContent).toBe('whisperModelPreparing');
  expect(select.value).toBe('base');
  await vi.advanceTimersByTimeAsync(1000);
  expect(select.value).toBe('tiny');
  expect(select.disabled).toBe(false);
  expect(send.mock.calls.filter(([command]) => command === 'SWITCH_WHISPER_MODEL')).toEqual([
   ['SWITCH_WHISPER_MODEL', { model: 'tiny' }],
  ]);
 });

 it.each([
  ['WHISPER_DOWNLOAD_CANCELLED', 'whisperModelCancelled'],
  ['WHISPER_DOWNLOAD_FAILED', 'whisperModelDownloadFailed'],
 ])('keeps the old value after %s', async (code, message) => {
  send.mockResolvedValueOnce(configuration())
   .mockResolvedValueOnce({ task_id: 'switch-id' })
   .mockResolvedValueOnce(configuration('base', {
    task_id: 'switch-id', state: 'FAILED', error: { code, message: 'Native error' },
   }));
  await load();
  chooseTiny();
  await vi.advanceTimersByTimeAsync(1000);
  expect(select.value).toBe('base');
  expect(select.disabled).toBe(false);
  expect(feedback.textContent).toBe(message);
 });

 it('shows the reason and disables only the model selector when the engine is unavailable', async () => {
  send.mockRejectedValueOnce(new NativeError('ENGINE_NOT_READY', 'Local engine is unavailable.'));
  await load();
  expect(select.disabled).toBe(true);
  expect(feedback.textContent).toBe('Local engine is unavailable.');
  expect(send).toHaveBeenCalledExactlyOnceWith('GET_CONFIGURATION');
 });
});
