<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { AudioEngine } from '../audio/AudioEngine';
import { inspectBrowserAudioCapabilities } from '../audio/browserAudioCapabilities';
import { downloadLcdFile, useLcdProjectWorkflow } from '../composables/useLcdProjectWorkflow';
import { provideBrowserOnboarding } from '../composables/useBrowserOnboarding';
import { useRc505Memory } from '../composables/useRc505Memory';
import { useUiLanguage } from '../composables/useUiLanguage';
import { readNativeLoadScreen } from '../ui/rc505/nativeLoadScreen';
import UiDiagnosticText from './UiDiagnosticText.vue';

const emit = defineEmits<{ close: []; 'setup-input': [] }>();
const { t } = useUiLanguage();
const engine = AudioEngine.getInstance();
const audio = ref(engine.getUiStatus());
const { demoError, demoState, microphonePermission, refreshMicrophonePermission, startRecording, toggleDemo } =
  provideBrowserOnboarding(() => emit('setup-input'));
const capability = inspectBrowserAudioCapabilities();
const memory = useRc505Memory();
const { pending, saveSlot, notice, busy, hasRecovery, refreshRecovery, importFile, exportFile, restore, decide, cancel } =
  useLcdProjectWorkflow(memory, () => JSON.stringify([
    engine.getMixerControlIdentity(), engine.createRc505MemoryRuntime().revision(),
  ]));
const performance = ref(engine.getPerformanceRecordingStatus());
const nativeLoad = computed(() => {
  void audio.value;
  return readNativeLoadScreen(engine);
});
const error = ref('');
const initialFocus = ref<HTMLButtonElement | null>(null);
const projectBlocked = computed(() => busy.value || !!pending.value || !memory.state.available);
const demoIsRunning = computed(() => demoState.value === 'starting' || demoState.value === 'playing');
let unsubscribe: (() => void) | undefined;
let counter: number | undefined;

function updateStatus(): void {
  audio.value = engine.getUiStatus();
  performance.value = engine.getPerformanceRecordingStatus();
}

async function run(operation: () => void | Promise<unknown>): Promise<void> {
  error.value = '';
  try { await operation(); }
  catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { updateStatus(); }
}

function confirm(message: string): Promise<boolean> {
  return new Promise(resolve => {
    window.dispatchEvent(new CustomEvent('rc505-request-confirmation', {
      detail: { message, surface: 'enhanced', resolve },
    }));
  });
}

async function startPerformance(): Promise<void> {
  const take = engine.getPerformanceRecordingStatus();
  if (!take.canStart) return;
  if (take.hasUnsavedTake && !await confirm('Replace the unexported performance recording?')) return;
  await engine.startPerformanceRecording();
}

onMounted(() => {
  initialFocus.value?.focus();
  memory.refresh();
  unsubscribe = engine.onStatusChange(() => { updateStatus(); memory.refresh(); });
  counter = window.setInterval(updateStatus, 250);
  void refreshMicrophonePermission();
  void run(refreshRecovery);
});

onUnmounted(() => {
  unsubscribe?.();
  if (counter !== undefined) window.clearInterval(counter);
  cancel();
});
</script>

<template>
  <Teleport to="body">
    <div class="session-backdrop" @click.self="emit('close')">
      <section class="session-panel" role="dialog" aria-modal="true" :aria-label="t('SESSION TOOLS')" @keydown.esc.stop="emit('close')">
        <header>
          <h2>{{ t('SESSION TOOLS') }}</h2>
          <button ref="initialFocus" type="button" @click="emit('close')">{{ t('CLOSE') }}</button>
        </header>

        <section>
          <h3>{{ t('PROJECT') }}</h3>
          <template v-if="pending">
            <p>{{ t('UNSAVED PROJECT') }} · {{ t(pending.label) }}</p>
            <label>{{ t('SAVE SLOT') }} <input v-model.number="saveSlot" type="number" min="1" max="99"></label>
            <div class="actions">
              <button type="button" :disabled="busy" @click="run(() => decide('save'))">{{ t('SAVE') }}</button>
              <button type="button" :disabled="busy" @click="run(() => decide('discard'))">{{ t('DISCARD') }}</button>
              <button type="button" :disabled="busy" @click="decide('cancel')">{{ t('CANCEL') }}</button>
            </div>
          </template>
          <div v-else class="actions">
            <button type="button" :disabled="busy || !!pending || !memory.state.exportAvailable" @click="run(exportFile)">{{ t('EXPORT PROJECT FILE') }}</button>
            <button type="button" :disabled="projectBlocked" @click="run(importFile)">{{ t('IMPORT PROJECT FILE') }}</button>
            <button type="button" :disabled="projectBlocked || !hasRecovery" @click="run(restore)">{{ t('RESTORE BEFORE SWITCH') }}</button>
          </div>
          <p v-if="notice || (!memory.state.available && memory.state.reason)" role="status"><UiDiagnosticText :message="notice || memory.state.reason" /></p>
        </section>

        <section>
          <h3>{{ t('MASTER RECORDING') }}</h3>
          <div class="actions">
            <button type="button" :disabled="!performance.canStart" @click="run(startPerformance)">{{ t('RECORD MASTER') }}</button>
            <button type="button" :disabled="!performance.canStop" @click="run(() => engine.stopPerformanceRecording())">{{ t('STOP RECORDING') }}</button>
            <button type="button" :disabled="!performance.canExport" @click="run(async () => downloadLcdFile(await engine.exportPerformanceWav(), 'RC505-performance.wav'))">{{ t('EXPORT WAV') }}</button>
          </div>
          <p>{{ t(performance.state.toUpperCase()) }} · {{ Math.floor(performance.durationSeconds) }} / {{ t('{count} seconds', { count: performance.maxSeconds }) }}</p>
          <p v-if="performance.message"><UiDiagnosticText :message="performance.message" /></p>
        </section>

        <section v-if="audio.mode === 'browser'" :data-demo-state="demoState">
          <h3>{{ t('START HERE') }}</h3>
          <div class="actions">
            <button type="button" :disabled="!!capability.outputIssue || demoState === 'stopping'" @click="run(toggleDemo)">{{ t(demoIsRunning ? 'STOP DEMO' : 'PLAY DEMO') }}</button>
            <button type="button" :disabled="!!capability.outputIssue || !!capability.inputIssue || audio.inputReady" @click="startRecording">{{ t('RECORD SETUP') }}</button>
          </div>
          <p role="status">{{ t(audio.inputReady ? 'INPUT READY · PRESS TRACK REC/PLAY' : 'MICROPHONE {state}', { state: t(microphonePermission.toUpperCase()) }) }}</p>
          <p v-if="demoError || capability.outputIssue || capability.inputIssue"><UiDiagnosticText :message="demoError || capability.outputIssue?.message || capability.inputIssue?.message || ''" /></p>
        </section>

        <section v-else>
          <h3>{{ t('NATIVE LOAD') }}</h3>
          <dl>
            <dt>{{ t('SAMPLE RATE') }}</dt><dd>{{ t(nativeLoad.rate) }}</dd>
            <dt>{{ t('BUFFER') }}</dt><dd>{{ t(nativeLoad.block) }}</dd>
            <dt>{{ t('CALLBACK BUDGET') }}</dt><dd>{{ t(nativeLoad.deadline) }}</dd>
            <dt>{{ t('STATUS') }}</dt><dd>{{ t(nativeLoad.status) }} · {{ t(nativeLoad.configuration) }}</dd>
          </dl>
          <p class="detail"><UiDiagnosticText :message="nativeLoad.detail" /></p>
        </section>
        <p v-if="error" class="error" role="alert"><UiDiagnosticText :message="error" /></p>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.session-backdrop { position: fixed; inset: 0; z-index: 2200; display: grid; place-items: center; padding: 16px; background: #000b; }
.session-panel { width: min(100%, 610px); max-height: calc(100dvh - 32px); overflow: auto; padding: 20px; border: 1px solid #727886; border-radius: 12px; background: #20242b; color: #f4f5f7; }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
h2 { margin: 0; font-size: 20px; }
h3 { margin: 0 0 8px; font-size: 14px; color: #b9d9f5; }
section section { border-top: 1px solid #4c5260; padding: 14px 0; }
section section:first-of-type { margin-top: 14px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
button, input { padding: 6px 10px; border: 1px solid #707988; border-radius: 6px; background: #303643; color: inherit; }
button:disabled { opacity: .5; }
button:focus-visible, input:focus-visible { outline: 2px solid #78c8ff; outline-offset: 2px; }
input { width: 6em; }
label { display: inline-block; margin-bottom: 8px; }
p { margin: 8px 0 0; font-size: 13px; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 14px; margin: 0; font-size: 13px; }
dd { margin: 0; }
.detail { white-space: pre-line; }
.error { color: #ffaaaa; }
</style>
