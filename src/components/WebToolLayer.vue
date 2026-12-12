<template>
  <aside class="web-tool-layer" data-panel="tool-layer">
    <div class="tool-actions">
      <button
        class="tool-btn"
        type="button"
        :disabled="monitoringDisabled"
        :aria-label="thruAriaLabel"
        :title="thruDisabledTitle"
        @click="toggleThru"
      >
        {{ t('THRU {state}', { state: t(isThruActive ? 'ON' : 'OFF') }) }}
      </button>
      <button class="tool-btn" type="button" @click="openSettings">
        {{ t('AUDIO SETTINGS') }}
      </button>
      <button class="tool-btn" type="button" @click="showEnhanced = true">{{ t('ENHANCED') }}</button>
      <p v-if="monitoringError" class="thru-error" role="alert"><UiDiagnosticText :message="monitoringError" /></p>
    </div>

    <LatencyTuner class="tool-latency" />

    <AudioSettings v-if="audioMode === 'native'" v-model="showSettings" />
    <BrowserAudioSettings v-else v-model="showSettings" />
    <EnhancedTools v-if="showEnhanced" @close="showEnhanced = false" />
    <SessionTools v-if="showSessionTools" @setup-input="$emit('setup-input')" @close="showSessionTools = false" />
  </aside>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { AudioEngine } from '../audio/AudioEngine';
import AudioSettings from './AudioSettings.vue';
import BrowserAudioSettings from './BrowserAudioSettings.vue';
import LatencyTuner from './LatencyTuner.vue';
import EnhancedTools from './EnhancedTools.vue';
import SessionTools from './SessionTools.vue';
import UiDiagnosticText from './UiDiagnosticText.vue';
import { useMonitoringControls } from '../composables/useMonitoringControls';
import { useUiLanguage } from '../composables/useUiLanguage';

defineEmits<{ 'setup-input': [] }>();
const { t, feedback } = useUiLanguage();

const engine = AudioEngine.getInstance();
const showEnhanced = ref(false);
const showSessionTools = ref(false);
const showSettings = ref(false);
const audioMode = ref(engine.getMode());
const monitoring = useMonitoringControls(engine);
const isThruActive = monitoring.active;
const monitoringError = monitoring.error;
const monitoringPending = monitoring.pending;
const monitoringReady = monitoring.ready;
const monitoringDisabled = computed(() => !monitoringReady.value || monitoringPending.value);
const thruDisabledTitle = computed(() => !monitoringReady.value ? feedback(monitoring.unavailableReason.value) : undefined);
const thruAriaLabel = computed(() => monitoringPending.value
  ? t('Changing direct monitoring state')
  : !monitoringReady.value
    ? t('Direct monitoring unavailable: {reason}', { reason: feedback(monitoring.unavailableReason.value) })
    : isThruActive.value ? t('Disable direct monitoring') : t('Enable direct monitoring'));
let unsubscribeStatus: (() => void) | null = null;
const AUDIO_SETTINGS_EVENT = 'rc505-open-audio-settings';
const handleEnhancedRequested = () => { showEnhanced.value = true; };
const handleSessionToolsRequested = () => { showSessionTools.value = true; };

const openSettings = () => {
  window.dispatchEvent(new Event(AUDIO_SETTINGS_EVENT));
};

const toggleThru = () => monitoring.toggle();
const handleSettingsRequested = () => {
  showSettings.value = true;
};

onMounted(() => {
  window.addEventListener(AUDIO_SETTINGS_EVENT, handleSettingsRequested);
  window.addEventListener('rc505-open-enhanced', handleEnhancedRequested);
  window.addEventListener('rc505-open-session-tools', handleSessionToolsRequested);
  unsubscribeStatus = engine.onStatusChange((status) => {
    audioMode.value = status.mode;
  });
});

onUnmounted(() => {
  window.removeEventListener(AUDIO_SETTINGS_EVENT, handleSettingsRequested);
  window.removeEventListener('rc505-open-enhanced', handleEnhancedRequested);
  window.removeEventListener('rc505-open-session-tools', handleSessionToolsRequested);
  unsubscribeStatus?.();
});
</script>

<style scoped>
.web-tool-layer {
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: flex-end;
}

.tool-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.tool-btn {
  min-height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--shell-divider);
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-primary);
  font-family: var(--font-hardware);
  font-size: 11px;
  letter-spacing: 1.1px;
  text-transform: uppercase;
  cursor: pointer;
}

.tool-btn:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.thru-error {
  flex-basis: 100%;
  max-width: 360px;
  margin: 0;
  color: #ff9a9a;
  font: 10px/1.4 var(--font-hardware);
}

.tool-latency {
  max-width: min(100%, 360px);
}

@media (max-width: 900px) {
  .web-tool-layer {
    align-items: stretch;
  }

  .tool-actions {
    justify-content: flex-start;
  }
}
</style>
