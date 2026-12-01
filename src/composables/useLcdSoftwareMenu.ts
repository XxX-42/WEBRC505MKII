import { computed, onScopeDispose, watch, type ComputedRef } from 'vue';
import type { AudioEngine } from '../audio/AudioEngine';
import { inspectBrowserAudioCapabilities } from '../audio/browserAudioCapabilities';
import { readNativeLoadScreen } from '../ui/rc505/nativeLoadScreen';
import { useBrowserOnboarding } from './useBrowserOnboarding';
import { downloadLcdFile, useLcdProjectWorkflow } from './useLcdProjectWorkflow';
import type { DeviceScreenField } from './useDeviceScreenEditor';
import type { useRc505Memory } from './useRc505Memory';

function action(key: string, label: string, activate: NonNullable<DeviceScreenField['activate']>,
  reason = '', previewEditable = false, fullText?: string): DeviceScreenField {
  return { key, label, kind: 'action', value: 0, activate, disabled: Boolean(reason), reason, previewEditable, fullText };
}

function reading(key: string, label: string, text: string, fullText = text): DeviceScreenField {
  return { key, label, kind: 'number', value: NaN, disabled: true, shortValue: text, fullText };
}

export function useLcdSoftwareMenu(engine: AudioEngine, memory: ReturnType<typeof useRc505Memory>,
  category: ComputedRef<string>, confirm: (message: string) => Promise<boolean>) {
  const onboarding = useBrowserOnboarding();
  const project = useLcdProjectWorkflow(memory, () => JSON.stringify([
    engine.getMixerControlIdentity(), engine.createRc505MemoryRuntime().revision(),
  ]));
  watch(category, (next, last) => {
    if (last === 'project' && next !== last) project.cancel();
    if (next === 'project') void project.refreshRecovery().catch(() => {});
    if (next === 'start-here') void onboarding?.refreshMicrophonePermission();
  });
  onScopeDispose(project.cancel);

  const projectPrompt = computed(() => project.pending.value !== null);
  function contents(): {fields: DeviceScreenField[]; status: string; title: string} | null {
    if (category.value === 'start-here') {
      const audio = engine.getUiStatus();
      const browser = audio.mode === 'browser';
      const capability = inspectBrowserAudioCapabilities();
      const outputIssue = !browser ? 'Select Browser audio to use this guide.' : !onboarding ? 'The recording guide is unavailable.' : capability.outputIssue?.message || '';
      const inputIssue = outputIssue || capability.inputIssue?.message || '';
      const demo = onboarding?.demoState.value ?? 'idle';
      const mic = onboarding?.microphonePermission.value ?? 'unknown';
      const output = audio.ready ? 'READY' : 'PREVIEW';
      const input = audio.inputCaptureReady ? 'READY' : audio.inputCaptureWarming ? 'WARMING' : mic.toUpperCase();
      return { title: 'START HERE', fields: [
        action('onboarding-demo', demo === 'playing' || demo === 'starting' ? 'STOP DEMO' : 'PLAY DEMO',
          () => onboarding?.toggleDemo(), outputIssue || (demo === 'stopping' ? 'Stopping the demo.' : ''), true,
          'Play a separate stereo demo. Your current tracks are preserved.'),
        action('onboarding-record', 'RECORD SETUP', () => onboarding?.startRecording(),
          inputIssue || (audio.inputCaptureReady ? 'Input is ready. Press REC/PLAY on an empty track.' : ''), true,
          'Connect microphone input, then press REC/PLAY on an empty track to start your loop.'),
        reading('onboarding-output', 'OUTPUT', outputIssue ? 'BLOCKED' : output, outputIssue || audio.message),
        reading('onboarding-input', 'INPUT', inputIssue ? 'BLOCKED' : input,
          inputIssue || audio.inputError || ('Microphone permission: ' + mic + '. Capture: ' + (audio.inputState ?? 'not-requested'))),
      ], status: onboarding?.demoError.value || inputIssue || (demo === 'playing' ? 'DEMO PLAYING · OWN PROJECT SAFE'
        : audio.inputCaptureReady ? 'INPUT READY · PRESS TRACK REC/PLAY' : 'PLAY DEMO OR SELECT RECORD SETUP') };
    }
    if (category.value === 'project') {
      if (projectPrompt.value) return { title: 'UNSAVED PROJECT', status: project.notice.value || 'SAVE, DISCARD OR CANCEL', fields: [
        action('project-save', 'SAVE', () => project.decide('save')),
        action('project-discard', 'DISCARD', () => project.decide('discard')),
        action('project-cancel', 'CANCEL', () => project.decide('cancel')),
        { key: 'project-save-slot', label: 'SAVE SLOT', kind: 'number', value: project.saveSlot.value ?? 0,
          min: 1, max: 99, step: 1, format: () => project.saveSlot.value === null ? 'SELECT' : String(project.saveSlot.value).padStart(2, '0'),
          setValue: value => { project.saveSlot.value = Math.min(99, Math.max(1, Math.round(value))); } },
      ] };
      const blocked = project.busy.value ? 'A project operation is in progress.' : memory.state.available ? '' : memory.state.reason || 'Start audio and stop all tracks first.';
      return { title: 'PROJECT', fields: [
        action('project-export', 'EXPORT', project.exportFile, blocked, false, 'Download this complete project with stereo loops and saved settings.'),
        action('project-import', 'IMPORT', project.importFile, blocked, false, 'Open a project file for the current audio backend.'),
        action('project-recover', 'RESTORE', project.restore, blocked || (project.hasRecovery.value ? '' : 'No before-switch recovery is available.'), false,
          'Restore the recovery copy saved immediately before replacing a project.'),
        reading('project-state', 'PROJECT', memory.state.dirty ? 'EDITED' : 'SAVED'),
      ], status: project.notice.value || blocked || 'COMPLETE PROJECT · CURRENT BACKEND' };
    }
    if (category.value === 'performance') {
      const take = engine.getPerformanceRecordingStatus();
      const reason = take.message || 'Start Browser audio first.';
      const time = Math.floor(take.durationSeconds);
      return { title: 'PERFORMANCE RECORD', status: take.message || take.state.toUpperCase(), fields: [
        action('performance-start', 'START', async () => {
          const current = engine.getPerformanceRecordingStatus();
          if (!current.canStart) throw new Error(current.message);
          if (current.hasUnsavedTake && !await confirm('Replace the unexported performance recording?')) return;
          await engine.startPerformanceRecording();
        }, take.canStart ? '' : reason),
        action('performance-stop', 'STOP', () => engine.stopPerformanceRecording(), take.canStop ? '' : reason),
        action('performance-export', 'EXPORT WAV', async () => {
          const wav = await engine.exportPerformanceWav();
          downloadLcdFile(wav, 'RC505-performance.wav');
        }, take.canExport ? '' : reason, true),
        reading('performance-duration', 'TIME', String(time) + 's', take.state.toUpperCase() + ' · ' + time + ' / ' + take.maxSeconds + ' seconds of stereo software Master output.'),
      ] };
    }
    if (category.value === 'native-load') {
      const load = readNativeLoadScreen(engine);
      return { title: 'NATIVE LOAD', status: load.status, fields: [
        reading('native-rate', 'RATE', load.rate), reading('native-block', 'BLOCK', load.block),
        reading('native-deadline', 'BUDGET', load.deadline),
        reading('native-profile', 'LOAD', load.configuration, load.detail),
      ] };
    }
    return null;
  }
  return { project, contents };
}
