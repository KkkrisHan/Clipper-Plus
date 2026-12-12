// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { it, expect, vi } from 'vitest';
import { initializeWhisperModelSetting, initializeDiarizationSetting, initializeTranscriptionResourcesSetting } from './video-processing-settings';
vi.mock('../utils/i18n', () => ({ getMessage: (key: string) => key }));

it('shares configuration on initial load and gets a fresh read on focus', async () => {
 document.documentElement.innerHTML = readFileSync('src/settings.html', 'utf8');
 const sendMessage = vi.fn(async ({ request }) => ({ id: request.id, status:'ok', data: {
  whisper:{ model:'base', options:[{ id:'base', name:'Base' }] }, diarization_task:null,
  transcription:{ cpu_threads:8, batch_size:8 },
 } }));
 vi.stubGlobal('chrome', { runtime: { sendMessage } });
 initializeWhisperModelSetting();
 initializeDiarizationSetting();
 initializeTranscriptionResourcesSetting();
 await new Promise(resolve => setTimeout(resolve, 0));
 expect(sendMessage).toHaveBeenCalledTimes(1);
 window.dispatchEvent(new Event('focus'));
 await new Promise(resolve => setTimeout(resolve, 0));
 expect(sendMessage).toHaveBeenCalledTimes(2);
 vi.unstubAllGlobals();
});
