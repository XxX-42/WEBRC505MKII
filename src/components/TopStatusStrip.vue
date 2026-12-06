<template>
  <header class="top-status-strip" data-panel="status">
    <div class="status-cluster">
      <div class="status-pill" role="status" aria-live="polite" :class="{ ready: isInitialized, error: Boolean(initError) }">
        <span class="status-dot"></span>
        <span class="status-label">{{ initInFlight
          ? (uiStatus.inputState === 'requesting' ? t('ALLOW MICROPHONE') : t('CONNECTING {mode}', { mode: t(audioModeLabel) }))
          : (!initStarted && audioModeLabel === 'BROWSER' && !isInitialized ? t('BROWSER · CLICK START AUDIO') : t(uiStatus.message)) }}</span>
      </div>
      <div v-if="initError" class="status-error" role="alert">{{ t(initError) }}</div>
      <div class="status-note mode-summary" :title="t(capabilitySummary)">{{ t(capabilitySummary) }}</div>
      <div v-if="audioModeLabel === 'BROWSER' && (isInitialized || uiStatus.inputCaptureWarming)" class="input-status" data-testid="input-status">
        {{ t('INPUT {input} · OUTPUT READY', { input: t(uiStatus.inputCaptureWarming ? 'CAPTURE WARMING' : uiStatus.inputCaptureUnavailableReason ? 'LEGACY CAPTURE' : uiStatus.inputReady ? 'READY' : 'NOT CONNECTED') }) }}
      </div>
      <div v-if="audioModeLabel === 'BROWSER' && uiStatus.inputCaptureWarming"
        class="input-status input-warmup" data-testid="input-capture-warming" role="status" aria-live="polite">
        {{ t('Shared recording pre-roll is warming; record and overdub are disabled until ready (~186 ms at 44.1 kHz).') }}
      </div>
      <div v-else-if="isInitialized && audioModeLabel === 'BROWSER' && uiStatus.inputCaptureUnavailableReason"
        class="input-status input-warmup" data-testid="input-capture-unavailable" role="status">
        {{ t(uiStatus.inputCaptureUnavailableReason) }} {{ t('Legacy recording remains available.') }}
      </div>
      <div v-if="uiStatus.recoveryAwaitingUserResume" class="input-status input-warmup" data-testid="recovery-awaiting-resume" role="status">
        {{ t('Loops, undo history, and saved settings are restored stopped and muted. Click to resume output; reconnect input separately.') }}
      </div>
    </div>

    <div class="control-cluster">
      <button class="status-action start-action" data-testid="start-audio" type="button" :disabled="isInitialized && (audioModeLabel !== 'BROWSER' || uiStatus.inputReady)" @click="$emit('retry-audio')">
        {{ initInFlight ? t('CONNECTING…') : uiStatus.recoveryAwaitingUserResume ? t('RESUME RECOVERED AUDIO') : uiStatus.inputCaptureWarming ? t('WARMING…') : isInitialized && (audioModeLabel !== 'BROWSER' || uiStatus.inputReady) ? t('READY') : isInitialized ? t('CONNECT INPUT') : initStarted ? t('RETRY AUDIO') : t('START AUDIO') }}
      </button>
      <button class="status-action" type="button" :disabled="memoryBusy" :title="memoryBusy ? t('Memory transaction is pending') : undefined" @click="$emit('toggle-audio-mode')">
        {{ t('AUDIO {mode}', { mode: t(audioModeLabel) }) }}
      </button>
      <details class="app-menu">
        <summary class="status-action">{{ t('SETTINGS') }}</summary>
        <div class="menu-items" @click="closeActionMenu">
          <div class="menu-setting">
            <label for="web-ui-language">{{ t('Language') }}</label>
            <select id="web-ui-language" :value="language" @change="setLanguage(($event.target as HTMLSelectElement).value)">
              <option value="en" lang="en">English</option>
              <option value="zh-CN" lang="zh-CN">简体中文</option>
            </select>
          </div>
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
          <button class="status-action primary" type="button" data-testid="ui-style-toggle" @click="$emit('toggle-ui-style')">{{ t('UI {style}', { style: t(uiStyleLabel) }) }}</button>
        </div>
      </details>
    </div>
  </header>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useRc505Controls } from '../composables/useRc505Controls';
import type { AudioUiStatus } from '../audio/AudioEngine';
import { useUiLanguage } from '../composables/useUiLanguage';

const { language, setLanguage, t } = useUiLanguage();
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

defineProps<{
  isInitialized: boolean;
  initInFlight: boolean;
  initStarted?: boolean;
  initError: string;
  audioModeLabel: string;
  uiStyleLabel: string;
  capabilitySummary: string;
  uiStatus: AudioUiStatus;
  memoryBusy?: boolean;
}>();

defineEmits<{
  (e: 'retry-audio'): void;
  (e: 'toggle-audio-mode'): void;
  (e: 'toggle-ui-style'): void;
  (e: 'open-settings'): void;
  (e: 'toggle-tools'): void;
  (e: 'restart-native'): void;
}>();
</script>

<style scoped>
.top-status-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  flex-shrink: 0;
  z-index: 300;
  border-bottom: 1px solid var(--shell-divider);
  background: var(--shell-status-background);
  backdrop-filter: blur(18px);
}

.status-cluster {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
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
.status-note,
.status-error,
.status-action {
  font-family: var(--font-hardware);
  letter-spacing: 1.1px;
  text-transform: uppercase;
}

.status-label,
.status-note {
  font-size: 13px;
  line-height: 1.45;
}

.status-note {
  color: var(--text-muted);
}

.status-error {
  font-size: 13px;
  line-height: 1.45;
  color: #ff8b8b;
  max-width: 680px;
}

.input-status { font-size: 13px; line-height: 1.45; color: #c7cdd6; }
.input-status.input-warmup { color: #f1c879; font-size: 11px; }
.status-note { max-width: 60vw; color: #c7cdd6; overflow-wrap: anywhere; }
.status-action:focus-visible, .app-menu summary:focus-visible { outline: 2px solid #ef5064; outline-offset: 3px; }
.status-action:disabled { opacity: .5; cursor: default; }
.status-action:not(:disabled):hover { background: rgba(255,255,255,.12); }
.start-action:not(:disabled) { border-color: #b92d44; }
.app-menu { position: relative; }
.app-menu summary { list-style: none; display: flex; align-items: center; cursor: pointer; }
.menu-items { position: absolute; right: 0; top: calc(100% + 8px); min-width: 230px; padding: 10px; display: grid; gap: 8px; background: #17191f; border: 1px solid #535563; border-radius: 10px; box-shadow: 0 12px 30px #0009; }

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
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: flex-end;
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

.status-action.primary {
  color: var(--color-accent);
}

@media (max-width: 900px) {
  .top-status-strip {
    flex-wrap: wrap;
  }

  .control-cluster {
    justify-content: flex-start;
  }
  .status-note { max-width: 88vw; }
}
</style>
