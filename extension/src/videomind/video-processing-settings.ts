import { getMessage } from '../utils/i18n';
import { NativeError, request, type Configuration, type DiarizationTask, type TranscriptionResourceName, type TranscriptionResources, type WhisperConfiguration } from './protocol';

// Share only the pending read. Polls and subsequent focus events get fresh state.
let pendingConfiguration: Promise<Configuration> | undefined;
function configurationForRefresh(): Promise<Configuration> {
 if (!pendingConfiguration) {
  const read = request<Configuration>('GET_CONFIGURATION').finally(() => {
   if (pendingConfiguration === read) pendingConfiguration = undefined;
  });
  pendingConfiguration = read;
 }
 return pendingConfiguration;
}

const errors: Record<string, string> = {
 CANCELLED: 'whisperModelCancelled',
 WHISPER_DOWNLOAD_FAILED: 'whisperModelDownloadFailed',
 WHISPER_MODEL_FAILED: 'whisperModelLoadFailed',
 WHISPER_CONFIGURATION_WRITE_FAILED: 'whisperModelSaveFailed',
 WHISPER_CONFIGURATION_CHANGED: 'whisperModelChanged',
 TASK_BUSY: 'whisperModelBusy',
};

const resourceErrors: Record<string, string> = {
 TRANSCRIPTION_CONFIGURATION_INVALID: 'transcriptionResourcesInvalid',
 TRANSCRIPTION_CONFIGURATION_WRITE_FAILED: 'transcriptionResourcesSaveFailed',
};

export function initializeWhisperModelSetting(): void {
 const select = document.querySelector<HTMLSelectElement>('#whisper-model-select');
 const status = document.getElementById('whisper-model-status');
 if (!select || !status) return;

 let model: string | undefined;
 let busy = false;

 async function readConfiguration() {
  const { whisper } = await configurationForRefresh();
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
   pendingConfiguration = undefined;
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
  const configuration = await configurationForRefresh();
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
  pendingConfiguration = undefined;
  const result = await request<{ IsDiarization: boolean } | { task_id: string }>(
   'SET_DIARIZATION', maintenance ? { enabled, maintenance } : { enabled },
  );
  pendingConfiguration = undefined;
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

export function initializeTranscriptionResourcesSetting(): void {
 const status = document.getElementById('transcription-resources-status');
 const fields = (['batch_size', 'cpu_threads'] as const).map(name => ({
  name,
  input: document.querySelector<HTMLInputElement>(`#transcription-${name.replace('_', '-')}`),
  display: document.getElementById(`transcription-${name.replace('_', '-')}-display`),
 })).filter(field => field.input && field.display);
 if (!status || fields.length !== 2) return;

 // auth.json stays the only persistent copy; this map mirrors the last committed read.
 const persisted = new Map<TranscriptionResourceName, number>();
 let busy = false;
 let supported = false;
 let revision = 0;

 const field = (name: TranscriptionResourceName) => fields.find(item => item.name === name)!;

 function show(name: TranscriptionResourceName, value: number) {
  const target = field(name);
  target.input!.value = String(value);
  target.display!.textContent = String(value);
 }

 function showConfiguration(resources: TranscriptionResources) {
  for (const { name } of fields) {
   persisted.set(name, resources[name]);
   show(name, resources[name]);
  }
 }

 function showError(error: unknown) {
  const key = error instanceof NativeError ? resourceErrors[error.code] : undefined;
  status!.textContent = key ? getMessage(key)
   : error instanceof NativeError ? error.message : getMessage('transcriptionResourcesUnavailable');
 }

 function setBusy(value: boolean) {
  busy = value;
  for (const { input } of fields) input!.disabled = value || !supported;
 }

 async function read() {
  const configuration = await configurationForRefresh();
  if (!configuration.transcription) {
   throw new NativeError('TRANSCRIPTION_ENGINE_OUTDATED', getMessage('transcriptionResourcesEngineOutdated'));
  }
  supported = true;
  return configuration.transcription;
 }

 async function commit(name: TranscriptionResourceName, raw: string) {
  const committed = persisted.get(name);
  const value = Number(raw);
  if (busy || committed === undefined) {
   if (committed !== undefined) show(name, committed);
   return;
  }
  if (!Number.isInteger(value) || value < 1 || value > 32) {
   show(name, committed);
   status!.textContent = getMessage('transcriptionResourcesInvalid');
   return;
  }
  // An unchanged slider never causes a write.
  if (value === committed) {
   show(name, value);
   return;
  }
  const token = ++revision;
  setBusy(true);
  status!.textContent = getMessage('transcriptionResourcesSaving');
  try {
   pendingConfiguration = undefined;
   const { transcription } = await request<{ transcription: TranscriptionResources }>('SET_TRANSCRIPTION_RESOURCES', { [name]: value });
   // A late reply from an older update must never replace a newer committed value.
   if (token === revision) {
    showConfiguration(transcription);
    status!.textContent = getMessage('transcriptionResourcesSaved');
   }
  } catch (error) {
   if (token === revision) {
    show(name, committed);
    showError(error);
   }
  } finally {
   if (token === revision) setBusy(false);
  }
 }

 for (const { name, input } of fields) {
  input!.addEventListener('input', () => {
   field(name).display!.textContent = input!.value;
  });
  input!.addEventListener('change', () => void commit(name, input!.value));
 }

 // A focus refresh keeps another Settings tab's committed values visible without ever writing.
 window.addEventListener('focus', () => {
  if (busy) return;
  const token = ++revision;
  void read().then(resources => {
   if (token === revision && !busy) {
    showConfiguration(resources);
    status!.textContent = '';
   }
  }).catch(error => {
   if (token === revision) showError(error);
  });
 });
 void (async () => {
  try {
   showConfiguration(await read());
   status!.textContent = '';
  } catch (error) {
   showError(error);
  } finally {
   setBusy(false);
  }
 })();
}
