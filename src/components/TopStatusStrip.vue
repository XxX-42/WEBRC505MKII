<template>
  <div class="top-status-strip" data-panel="status">
    <header class="control-cluster">
      <div id="rc505-view-controls"></div>
      <button class="status-action start-action" data-testid="start-audio" type="button" :disabled="isInitialized && (audioModeLabel !== 'BROWSER' || uiStatus.inputReady)" @click="activateAudio">
        {{ primaryAudioLabel }}
      </button>
      <button class="status-action" type="button" :disabled="memoryBusy" :title="memoryBusy ? t('Memory transaction is pending') : undefined" @click="$emit('toggle-audio-mode')">
        {{ t('AUDIO {mode}', { mode: t(audioModeLabel) }) }}
      </button>
      <details class="app-menu">
        <summary class="status-action">{{ t('SETTINGS') }}</summary>
        <div class="menu-items" @click="closeActionMenu">
          <div class="menu-setting">
            <label for="web-ui-language">{{ t('Language') }}</label>
            <select id="web-ui-language" :value="preference" @change="setLanguage(($event.target as HTMLSelectElement).value)">
              <option value="system">{{ t('Follow system') }}</option>
              <option value="en">{{ t('English') }}</option>
              <option value="zh-CN">{{ t('Simplified Chinese') }}</option>
            </select>
          </div>
          <template v-if="wiring">
            <div class="menu-setting">
              <label for="power-light">{{ t('Power light') }}</label>
              <select id="power-light" v-model="powerLight">
                <option value="symbol">{{ t('Green symbol') }}</option>
                <option value="ring">{{ t('Green ring') }}</option>
              </select>
            </div>
          </template>
          <label class="menu-setting quick-clear-setting">
            <input type="checkbox" :checked="controls.state.quickClear" aria-describedby="quick-clear-help" @change="changeQuickClear">
            <span>{{ t('QUICK CLEAR') }}</span>
          </label>
          <small id="quick-clear-help">{{ t('Double-click a track’s STOP button to clear only that track.') }}</small>
          <small v-if="quickClearError" class="status-error" role="alert">{{ t('Could not save QUICK CLEAR.') }}</small>
          <button class="status-action" type="button" @click="$emit('open-settings')">{{ t('AUDIO SETTINGS') }}</button>
          <button class="status-action" type="button" @click="openSessionTools">{{ t('SESSION TOOLS') }}</button>
          <button class="status-action" type="button" @click="openEnhanced">{{ t('ENHANCED TOOLS') }}</button>
          <button class="status-action" type="button" @click="$emit('toggle-tools')">{{ t('MONITOR / DIAGNOSTICS') }}</button>
          <button v-if="audioModeLabel === 'NATIVE'" class="status-action" type="button" :disabled="initInFlight || memoryBusy" @click="$emit('restart-native')">{{ t('RESTART NATIVE / APPLY FX') }}</button>
          <button class="status-action fixed-ui-style" type="button" data-testid="ui-style-toggle" disabled>{{ t('UI {style}', { style: t('CLASSIC') }) }}</button>
        </div>
      </details>
    </header>
    <footer class="status-cluster" data-testid="audio-status-footer" :aria-label="t('Audio status')">
      <div class="status-pill" role="status" aria-live="polite" :class="{ ready: isInitialized, error: Boolean(initError || bridgeDiagnostic) }">
        <span class="status-dot"></span>
        <span class="status-label">{{ initInFlight
          ? (uiStatus.inputState === 'requesting' ? t('ALLOW MICROPHONE') : t('CONNECTING {mode}', { mode: t(audioModeLabel) }))
          : (!initStarted && audioModeLabel === 'BROWSER' && !isInitialized ? t('BROWSER · CLICK START AUDIO') : t(uiStatus.message)) }}</span>
      </div>
      <div v-if="initError && uiStatus.lastError !== initError" class="status-error" role="alert"><UiDiagnosticText :message="initError" /></div>
      <div id="rc505-panel-feedback"></div>
      <div v-if="audioModeLabel === 'BROWSER' && (isInitialized || uiStatus.inputCaptureWarming)" class="input-status" data-testid="input-status">
        {{ t('INPUT {input} · OUTPUT READY', { input: t(uiStatus.inputCaptureWarming ? 'CAPTURE WARMING' : uiStatus.inputCaptureUnavailableReason ? 'LEGACY CAPTURE' : uiStatus.inputReady ? 'READY' : 'NOT CONNECTED') }) }}
      </div>
      <div v-if="audioModeLabel === 'BROWSER' && uiStatus.inputCaptureWarming"
        class="input-status input-warmup" data-testid="input-capture-warming" role="status" aria-live="polite">
        {{ t('Shared recording pre-roll is warming; record and overdub are disabled until ready (~186 ms at 44.1 kHz).') }}
      </div>
      <div v-else-if="isInitialized && audioModeLabel === 'BROWSER' && uiStatus.inputCaptureUnavailableReason"
        class="input-status input-warmup" data-testid="input-capture-unavailable" role="status">
        {{ feedback(uiStatus.inputCaptureUnavailableReason) }} {{ t('Legacy recording remains available.') }}
      </div>
      <div v-if="uiStatus.recoveryAwaitingUserResume" class="input-status input-warmup" data-testid="recovery-awaiting-resume" role="status">
        {{ t('Loops, undo history, and saved settings are restored stopped and muted. Click to resume output; reconnect input separately.') }}
      </div>
      <div v-if="bridgeDiagnostic" class="status-error bridge-diagnostic" data-testid="native-bridge-diagnostic" role="alert" :title="feedback(bridgeDiagnostic)">
        {{ feedback(bridgeDiagnostic) }}
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRc505Controls } from '../composables/useRc505Controls';
import type { AudioUiStatus } from '../audio/AudioEngine';
import { useUiLanguage } from '../composables/useUiLanguage';
import UiDiagnosticText from './UiDiagnosticText.vue';

import { powerLight } from '../composables/panelPreferences';

const wiring = new URLSearchParams(window.location.search).get('wiring') === '1';
const { preference, setLanguage, t, feedback } = useUiLanguage();
const controls = useRc505Controls();
const quickClearError = ref(false);

function changeQuickClear(event: Event): void {
  const checkbox = event.target as HTMLInputElement;
  quickClearError.value = !controls.setQuickClear(checkbox.checked);
  if (quickClearError.value) checkbox.checked = controls.state.quickClear;
}

function closeActionMenu(event: MouseEvent): void {
  if ((event.target as HTMLElement).closest('button')) (event.currentTarget as HTMLElement).closest('details')?.removeAttribute('open');
}
function openSessionTools(): void { window.dispatchEvent(new Event('rc505-open-session-tools')); }
function openEnhanced(): void { window.dispatchEvent(new Event('rc505-open-enhanced')); }

const props = defineProps<{
  isInitialized: boolean;
  initInFlight: boolean;
  initStarted?: boolean;
  initError: string;
  bridgeDiagnostic?: string;
  audioModeLabel: string;
  uiStatus: AudioUiStatus;
  memoryBusy?: boolean;
}>();

const emit = defineEmits<{
  (e: 'retry-audio'): void;
  (e: 'toggle-audio-mode'): void;
  (e: 'open-settings'): void;
  (e: 'toggle-tools'): void;
  (e: 'restart-native'): void;
}>();

const needsNativeSettings = computed(() => props.audioModeLabel === 'NATIVE' &&
  props.uiStatus.bridgeAvailable && !props.uiStatus.engineRunning);

const primaryAudioLabel = computed(() => {
  if (props.initInFlight) return t('CONNECTING…');
  if (props.uiStatus.recoveryAwaitingUserResume) return t('RESUME RECOVERED AUDIO');
  if (props.uiStatus.inputCaptureWarming) return t('WARMING…');
  if (props.isInitialized) return t(props.audioModeLabel === 'BROWSER' && !props.uiStatus.inputReady ? 'CONNECT INPUT' : 'READY');
  if (needsNativeSettings.value) return t('CONFIGURE NATIVE AUDIO');
  if (props.audioModeLabel === 'NATIVE') return t('CONNECT NATIVE');
  return t(props.initStarted ? 'RETRY AUDIO' : 'START AUDIO');
});

function activateAudio(): void {
  if (needsNativeSettings.value && !props.initInFlight) emit('open-settings');
  else emit('retry-audio');
}
</script>

<style scoped>
#rc505-panel-feedback:empty { display: none; }
.top-status-strip { display: contents; }

.status-cluster {
  order: 2;
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  min-width: 0;
  max-height: 22dvh;
  overflow: auto;
  padding: 6px 16px;
  border-top: 1px solid var(--shell-divider);
  background: var(--shell-status-background);
}

.bridge-diagnostic {
  flex: 1 0 100%;
  overflow-wrap: anywhere;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 28px;
  width: fit-content;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--shell-divider);
  background: rgba(255, 255, 255, 0.04);
}

.status-pill.ready .status-dot {
  background: var(--led-green-playing);
  box-shadow: var(--glow-green-soft);
}

.status-pill.error .status-dot {
  background: var(--led-red-recording);
  box-shadow: var(--glow-red-soft);
}

.status-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--led-yellow-overdub);
  box-shadow: var(--glow-yellow-soft);
}

.status-label,
.status-error,
.status-action {
  font-family: var(--font-hardware);
  letter-spacing: 1.1px;
  text-transform: uppercase;
}

.status-label {
  font-size: 13px;
  line-height: 1.45;
}

.status-error {
  font-size: 13px;
  line-height: 1.45;
  color: #ff8b8b;
  max-width: 680px;
}

.input-status { font-size: 13px; line-height: 1.45; color: #c7cdd6; }
.input-status.input-warmup { color: #f1c879; font-size: 11px; }

.status-action:focus-visible, .app-menu summary:focus-visible { outline: 2px solid #ef5064; outline-offset: 3px; }
.status-action:disabled { opacity: .5; cursor: default; }
.status-action:not(:disabled):hover { background: rgba(255,255,255,.12); }
.start-action:not(:disabled) { border-color: #b92d44; }
.app-menu { position: relative; }
.app-menu summary { list-style: none; display: flex; align-items: center; cursor: pointer; }
.menu-items { max-height: calc(100dvh - 78px); overflow-y: auto; white-space: normal; position: absolute; right: 0; top: calc(100% + 8px); min-width: 230px; padding: 10px; display: grid; gap: 8px; background: #17191f; border: 1px solid #535563; border-radius: 10px; box-shadow: 0 12px 30px #0009; }

.menu-setting {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px;
  color: var(--text-primary);
  font-size: 13px;
}
.menu-setting select {
  padding: 4px 6px;
  border: 1px solid #535563;
  border-radius: 4px;
  background: #17191f;
  color: inherit;
}
.menu-setting.quick-clear-setting { justify-content: flex-start; }
#quick-clear-help { padding: 0 6px 4px; color: #c7cdd6; }

.control-cluster {
  order: 0;
  flex: 0 0 auto;
  z-index: 300;
  padding: 8px 14px;
  border-bottom: 1px solid var(--shell-divider);
  background: var(--shell-status-background);
  display: flex;
  align-items: center;
  gap: 10px;
  white-space: nowrap;
}

#rc505-view-controls {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 12px;
  padding-right: 12px;
  border-right: 1px solid var(--shell-divider);
}

.control-cluster > .status-action, .app-menu summary {
  min-height: 32px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: 12px;
  letter-spacing: .05em;
}

.status-action {
  font-size: 13px;
  min-height: 38px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--shell-divider);
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-primary);
  cursor: pointer;
}

.status-action.fixed-ui-style:disabled {
  color: #a4a8b0;
  opacity: 1;
}

@media (max-width: 1550px) {
  .control-cluster { padding-inline: 10px; gap: 6px; }
  #rc505-view-controls { gap: 7px; padding-right: 8px; }
  .control-cluster > .status-action, .app-menu summary { padding-inline: 8px; letter-spacing: normal; }
}
@media (max-width: 700px) {
  .control-cluster { padding: 5px; gap: 4px; }
  #rc505-view-controls { gap: 4px; padding-right: 4px; }
  .control-cluster > .status-action, .app-menu summary {
    padding-inline: 5px;
    font-size: 11px;
    white-space: normal;
    max-width: 25vw;
    line-height: 1.15;
  }
}
</style>
