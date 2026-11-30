import { getMessage } from '../utils/i18n';
import { NativeError, request, type Configuration, type WhisperConfiguration } from './protocol';

const errors: Record<string, string> = {
 CANCELLED: 'whisperModelCancelled',
 WHISPER_DOWNLOAD_FAILED: 'whisperModelDownloadFailed',
 WHISPER_MODEL_FAILED: 'whisperModelLoadFailed',
 WHISPER_CONFIGURATION_WRITE_FAILED: 'whisperModelSaveFailed',
 WHISPER_CONFIGURATION_CHANGED: 'whisperModelChanged',
 TASK_BUSY: 'whisperModelBusy',
};

export function initializeWhisperModelSetting(): void {
 const select = document.querySelector<HTMLSelectElement>('#whisper-model-select');
 const status = document.getElementById('whisper-model-status');
 if (!select || !status) return;

 let model: string | undefined;
 let busy = false;

 async function readConfiguration() {
  const { whisper } = await request<Configuration>('GET_CONFIGURATION');
  if (!whisper) throw new NativeError('WHISPER_CONFIGURATION_UNAVAILABLE', getMessage('whisperModelUnavailable'));
  return whisper;
 }

 function showConfiguration(configuration: WhisperConfiguration) {
  model = configuration.model;
  select!.replaceChildren(...configuration.options.map(({ id, name }) => new Option(name, id)));
  select!.value = model;
 }

 async function followSwitch(taskId: string) {
  status!.textContent = getMessage('whisperModelPreparing');
  while (true) {
   await new Promise(resolve => setTimeout(resolve, 1000));
   const configuration = await readConfiguration();
   showConfiguration(configuration);
   const task = configuration.switch;
   if (!task || task.task_id !== taskId) throw new NativeError('WHISPER_SWITCH_INTERRUPTED', getMessage('whisperModelInterrupted'));
   if (task.error) throw new NativeError(task.error.code, task.error.message);
   if (task.state === 'COMPLETED') return;
  }
 }

 function showError(error: unknown) {
  const key = error instanceof NativeError ? errors[error.code] : undefined;
  status!.textContent = key ? getMessage(key) : error instanceof NativeError ? error.message : getMessage('whisperModelUnavailable');
 }

 async function refresh() {
  if (busy) return;
  busy = select!.disabled = true;
  const initialLoad = !model;
  if (initialLoad) status!.textContent = getMessage('whisperModelLoading');
  try {
   const configuration = await readConfiguration();
   showConfiguration(configuration);
   if (configuration.switch?.state === 'QUEUED') {
    await followSwitch(configuration.switch.task_id);
    status!.textContent = '';
   } else if (initialLoad) {
    status!.textContent = '';
   }
  } catch (error) {
   showError(error);
  } finally {
   busy = false;
   select!.disabled = !model;
  }
 }

 select.addEventListener('change', async (event) => {
  event.stopPropagation();
  if (busy || select.value === model) return;
  const requested = select.value;
  select.value = model ?? '';
  busy = select.disabled = true;
  status.textContent = getMessage('whisperModelPreparing');
  try {
   const { task_id } = await request<{ task_id: string }>('SWITCH_WHISPER_MODEL', { model: requested });
   await followSwitch(task_id);
   status.textContent = '';
  } catch (error) {
   showError(error);
  } finally {
   busy = false;
   select.disabled = !model;
  }
 });

 window.addEventListener('focus', () => void refresh());
 void refresh();
}

export function initializeDiarizationSetting(): void {
 const toggle = document.querySelector<HTMLInputElement>('#diarization-toggle');
 const status = document.getElementById('diarization-status');
 if (!toggle || !status) return;
 let configured = false;
 let busy = false;

 const refresh = async () => {
  if (busy) return;
  busy = toggle.disabled = true;
  try {
   const configuration = await request<Configuration>('GET_CONFIGURATION');
   configured = configuration.IsDiarization === true;
   toggle.checked = configured;
   toggle.closest('.checkbox-container')?.classList.toggle('is-enabled', configured);
   status.textContent = '';
  } catch (error) {
   toggle.checked = configured;
   toggle.closest('.checkbox-container')?.classList.toggle('is-enabled', configured);
   status.textContent = error instanceof NativeError ? error.message : getMessage('whisperModelUnavailable');
  } finally {
   busy = false;
   toggle.disabled = false;
  }
 };

 toggle.addEventListener('change', async () => {
  if (busy) return;
  const requested = toggle.checked;
  toggle.checked = configured;
  toggle.closest('.checkbox-container')?.classList.toggle('is-enabled', configured);
  busy = toggle.disabled = true;
  status.textContent = '';
  try {
   const result = await request<{ IsDiarization: boolean }>('SET_DIARIZATION', { enabled: requested });
   configured = result.IsDiarization === true;
   toggle.checked = configured;
   toggle.closest('.checkbox-container')?.classList.toggle('is-enabled', configured);
  } catch (error) {
   toggle.checked = configured;
   toggle.closest('.checkbox-container')?.classList.toggle('is-enabled', configured);
   status.textContent = error instanceof NativeError ? error.message : getMessage('whisperModelUnavailable');
  } finally {
   busy = false;
   toggle.disabled = false;
  }
 });
 window.addEventListener('focus', () => void refresh());
 void refresh();
}
