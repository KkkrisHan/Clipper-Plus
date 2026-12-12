// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeError, request, type Configuration } from './protocol';
import { initializeTranscriptionResourcesSetting } from './video-processing-settings';

vi.mock('../utils/i18n', () => ({ getMessage: (key: string) => key }));
vi.mock('./protocol', { spy: true });

const html = readFileSync('src/settings.html', 'utf8');
const send = vi.mocked(request);
const configuration = (batch_size: number, cpu_threads: number) => ({
 language: 'en' as const, protocol_version: 2,
 transcription: { batch_size, cpu_threads },
} as Configuration);
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('Whisper resource sliders in Settings', () => {
 let batch: HTMLInputElement;
 let threads: HTMLInputElement;
 let batchValue: HTMLElement;
 let threadsValue: HTMLElement;
 let status: HTMLElement;
 const writes = () => send.mock.calls.filter(([command]) => command === 'SET_TRANSCRIPTION_RESOURCES');

 beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset();
  const settings = new DOMParser().parseFromString(html, 'text/html');
  document.body.replaceChildren(...['#transcription-batch-size', '#transcription-cpu-threads',
   '#transcription-batch-size-display', '#transcription-cpu-threads-display',
   '#transcription-resources-status'].map(selector => settings.querySelector(selector)!));
  batch = document.querySelector('#transcription-batch-size')!;
  threads = document.querySelector('#transcription-cpu-threads')!;
  batchValue = document.querySelector('#transcription-batch-size-display')!;
  threadsValue = document.querySelector('#transcription-cpu-threads-display')!;
  status = document.querySelector('#transcription-resources-status')!;
 });

 async function open(resources = configuration(8, 8)) {
  send.mockResolvedValueOnce(resources);
  initializeTranscriptionResourcesSetting();
  await flush();
 }

 function change(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('change'));
 }

 it('loads the persisted values without writing anything', async () => {
  await open(configuration(21, 13));
  expect(batch.value).toBe('21');
  expect(threads.value).toBe('13');
  expect(batchValue.textContent).toBe('21');
  expect(threadsValue.textContent).toBe('13');
  expect(batch.disabled).toBe(false);
  expect(threads.disabled).toBe(false);
  expect(status.textContent).toBe('');
  expect(send).toHaveBeenCalledExactlyOnceWith('GET_CONFIGURATION');
  expect(writes()).toHaveLength(0);
 });

 it('persists only the changed parameter and shows the committed values', async () => {
  await open(configuration(8, 8));
  send.mockResolvedValueOnce({ transcription: { batch_size: 12, cpu_threads: 8 } });
  change(batch, '12');
  await flush();
  expect(writes()).toEqual([['SET_TRANSCRIPTION_RESOURCES', { batch_size: 12 }]]);
  expect(batch.value).toBe('12');
  expect(batchValue.textContent).toBe('12');
  expect(status.textContent).toBe('transcriptionResourcesSaved');

  send.mockResolvedValueOnce({ transcription: { batch_size: 12, cpu_threads: 27 } });
  change(threads, '27');
  await flush();
  expect(writes()).toEqual([
   ['SET_TRANSCRIPTION_RESOURCES', { batch_size: 12 }],
   ['SET_TRANSCRIPTION_RESOURCES', { cpu_threads: 27 }],
  ]);
  expect(threads.value).toBe('27');
  expect(threadsValue.textContent).toBe('27');
 });

 it('shows the live number while dragging without saving until the change event', async () => {
  await open();
  batch.value = '19';
  batch.dispatchEvent(new Event('input'));
  expect(batchValue.textContent).toBe('19');
  expect(writes()).toHaveLength(0);
  batch.dispatchEvent(new Event('change'));
  expect(writes()).toEqual([['SET_TRANSCRIPTION_RESOURCES', { batch_size: 19 }]]);
 });

 it('does not write when the committed value is selected again', async () => {
  await open(configuration(16, 8));
  change(batch, '16');
  await flush();
  expect(writes()).toHaveLength(0);
  expect(status.textContent).toBe('');
 });

 it('reverts and reports a failed save without claiming success', async () => {
  await open(configuration(8, 8));
  send.mockRejectedValueOnce(new NativeError('TRANSCRIPTION_CONFIGURATION_WRITE_FAILED', 'Native error'));
  change(batch, '30');
  await flush();
  expect(batch.value).toBe('8');
  expect(batchValue.textContent).toBe('8');
  expect(status.textContent).toBe('transcriptionResourcesSaveFailed');
  expect(batch.disabled).toBe(false);
  expect(writes()).toHaveLength(1);
 });

 it('blocks a second write while a save is in flight', async () => {
  await open();
  let complete!: (value: object) => void;
  send.mockImplementationOnce(() => new Promise(resolve => { complete = resolve as typeof complete; }));
  change(batch, '14');
  await flush();
  expect(batch.disabled).toBe(true);
  change(threads, '25');
  expect(writes()).toHaveLength(1);
  complete({ transcription: { batch_size: 14, cpu_threads: 8 } });
  await flush();
  expect(batch.disabled).toBe(false);
  expect(batch.value).toBe('14');
  expect(threads.value).toBe('8');
  expect(writes()).toEqual([['SET_TRANSCRIPTION_RESOURCES', { batch_size: 14 }]]);
 });

 it('disables the sliders and reports an outdated engine', async () => {
  send.mockResolvedValueOnce({ language: 'en', protocol_version: 2 } as Configuration);
  initializeTranscriptionResourcesSetting();
  await flush();
  expect(batch.disabled).toBe(true);
  expect(threads.disabled).toBe(true);
  expect(status.textContent).toBe('transcriptionResourcesEngineOutdated');
  change(batch, '9');
  await flush();
  expect(writes()).toHaveLength(0);
 });
});
