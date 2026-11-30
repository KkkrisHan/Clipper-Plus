import { getMessage } from '../utils/i18n';
import { NativeError, request, type Configuration, type DiarizationTask, type WhisperConfiguration } from './protocol';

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
 const modal = document.querySelector<HTMLDialogElement>('#diarization-modal');
 const title = document.getElementById('diarization-modal-title');
 const description = document.getElementById('diarization-modal-description');
 if (!toggle || !status || !modal || !title || !description) return;
 let configured = false;
 let busy = false;
 let supported = false;

 function showConfiguration(enabled: boolean) {
  configured = enabled;
  toggle!.checked = enabled;
  toggle!.closest('.checkbox-container')?.classList.toggle('is-enabled', enabled);
 }

 modal.querySelector('.diarization-modal-close')!.setAttribute('aria-label', getMessage('diarizationClose'));
 modal.addEventListener('click', event => {
  if (event.target === modal) modal.close();
 });

 function confirm(uninstall: boolean): Promise<string> {
  title!.textContent = getMessage(uninstall ? 'diarizationUninstallTitle' : 'diarizationInstallTitle');
  description!.textContent = getMessage(uninstall ? 'diarizationUninstallDescription' : 'diarizationInstallDescription');
  modal!.querySelector('[value="no"]')!.classList.toggle('mod-cta', uninstall);
  modal!.querySelector('[value="yes"]')!.classList.toggle('mod-cta', !uninstall);
  modal!.returnValue = '';
  modal!.showModal();
  return new Promise(resolve => modal!.addEventListener('close', () => resolve(modal!.returnValue), { once: true }));
 }

 async function readConfiguration() {
  const configuration = await request<Configuration>('GET_CONFIGURATION');
  showConfiguration(configuration.IsDiarization === true);
  supported = 'diarization_task' in configuration;
  if (!supported) throw new NativeError('DIARIZATION_ENGINE_OUTDATED', getMessage('diarizationEngineOutdated'));
  return configuration.diarization_task;
 }

 function showTaskError(task: DiarizationTask) {
  status!.textContent = task.error!.message;
  if (task.kind === 'uninstall' && !configured) {
   const retry = document.createElement('button');
   retry.type = 'button';
   retry.textContent = getMessage('diarizationRetryUninstall');
   retry.addEventListener('click', () => void run(async () => {
    if (await confirm(true) === 'yes') await setDiarization(false, true);
    else showTaskError(task);
   }));
   status!.append(' ', retry);
  }
 }

 async function followTask(taskId: string, task?: DiarizationTask | null) {
  task ??= await readConfiguration();
  while (task?.task_id === taskId && task.state === 'QUEUED') {
   status!.textContent = getMessage({
    check: 'diarizationChecking', install: 'diarizationInstalling', uninstall: 'diarizationUninstalling',
   }[task.kind]);
   await new Promise(resolve => setTimeout(resolve, 1000));
   task = await readConfiguration();
  }
  if (!task || task.task_id !== taskId) throw new NativeError('DIARIZATION_INTERRUPTED', getMessage('diarizationInterrupted'));
  status!.textContent = '';
  if (task.error) showTaskError(task);
  return task.result?.needs_install === true && !configured;
 }

 async function setDiarization(enabled: boolean, maintenance = false) {
  const result = await request<{ IsDiarization: boolean } | { task_id: string }>(
   'SET_DIARIZATION', maintenance ? { enabled, maintenance } : { enabled },
  );
  if ('task_id' in result) return followTask(result.task_id);
  showConfiguration(result.IsDiarization);
  return false;
 }

 async function offerInstall() {
  if (await confirm(false) === 'yes') await setDiarization(true, true);
 }

 async function run(action: () => Promise<void>) {
  if (busy) return;
  busy = toggle!.disabled = true;
  status!.textContent = '';
  try {
   await action();
  } catch (error) {
   status!.textContent = error instanceof NativeError && error.code === 'DIARIZATION_VIDEO_BUSY'
    ? getMessage('diarizationVideoBusy')
    : error instanceof NativeError ? error.message : getMessage('diarizationInterrupted');
  } finally {
   busy = false;
   toggle!.disabled = !supported;
  }
 }

 const refresh = () => run(async () => {
  const task = await readConfiguration();
  if (task?.state === 'QUEUED') {
   if (await followTask(task.task_id, task)) await offerInstall();
  } else if (task?.error) {
   showTaskError(task);
  }
 });

 toggle.addEventListener('change', () => {
  const requested = toggle.checked;
  showConfiguration(configured);
  if (!supported || requested === configured) return;
  void run(async () => {
   if (requested) {
    if (await setDiarization(true)) await offerInstall();
   } else {
    const choice = await confirm(true);
    if (choice === 'yes' || choice === 'no') await setDiarization(false, choice === 'yes');
   }
  });
 });
 window.addEventListener('focus', () => void refresh());
 void refresh();
}
