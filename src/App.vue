<script setup lang="ts">
import { deskEnabled, showDesk } from './composables/deskSettings';
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import TopStatusStrip from './components/TopStatusStrip.vue';
import WebToolLayer from './components/WebToolLayer.vue';
import MidiSyncSettings from './components/MidiSyncSettings.vue';
import ClassicShell from './components/shells/ClassicShell.vue';
import { AudioEngine, type AudioMode, type AudioUiStatus } from './audio/AudioEngine';
import { useRc505Standby } from './composables/useRc505Standby';
import { useRc505Memory } from './composables/useRc505Memory';
import { setNativeSystemUiLanguage, useUiLanguage } from './composables/useUiLanguage';

const engine = AudioEngine.getInstance();
const semanticMemory = useRc505Memory();
const { t, language } = useUiLanguage();
const isInitialized = ref(false);
const initError = ref('');
const actionError = ref('');
const initInFlight = ref(false);
const recoveryInFlight = ref(false);
const initStarted = ref(false);
const toolsOpen = ref(false);
const midiSettingsOpen = ref(false);
const openMidiSettings = () => { midiSettingsOpen.value = true; };
const audioMode = ref<AudioMode>(engine.getMode());
const uiStatus = ref<AudioUiStatus>(engine.getUiStatus());
const bridgeDiagnostic = computed(() => {
  if (uiStatus.value.mode !== 'native') return '';
  return [initError.value, uiStatus.value.lastError].find(message => /native bridge is unreachable at /i.test(message)) ?? '';
});
const confirmation = ref('');
const { sleeping, wake } = useRc505Standby(() => {
  if (confirmation.value || semanticMemory.state.busy || initInFlight.value || recoveryInFlight.value) return true;
  if (!uiStatus.value.ready) return false;
  const take = engine.getPerformanceRecordingStatus();
  return take.canStop || take.state === 'exporting' || engine.rhythmEngine.isRunning
    || engine.tracks.some(track => track.state !== 'EMPTY' && track.state !== 'STOPPED');
});
const confirmationSurface = ref<'classic' | 'enhanced'>('enhanced');
const cancelConfirmationButton = ref<HTMLButtonElement | null>(null);
let resolveConfirmation: ((confirmed: boolean) => void) | null = null;
let confirmationOpener: HTMLElement | null = null;
let unsubscribeStatus: (() => void) | null = null;

function requestConfirmation(message: string, surface: 'classic' | 'enhanced' = 'enhanced'): Promise<boolean> {
  if (resolveConfirmation) return Promise.resolve(false);
  confirmationOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  confirmation.value = message;
  confirmationSurface.value = surface;
  window.dispatchEvent(new CustomEvent('rc505-confirmation-state', { detail: { open: true, surface, prompt: message } }));
  void nextTick(() => cancelConfirmationButton.value?.focus());
  return new Promise((resolve) => { resolveConfirmation = resolve; });
}

function finishConfirmation(confirmed: boolean): void {
  if (!confirmation.value) return;
  window.dispatchEvent(new CustomEvent('rc505-confirmation-state', { detail: { open: false, surface: confirmationSurface.value, accepted: confirmed } }));
  confirmation.value = '';
  resolveConfirmation?.(confirmed);
  resolveConfirmation = null;
  const opener = confirmationOpener;
  void nextTick(() => { if (opener?.isConnected) opener.focus(); });
}

function trapConfirmationFocus(event: KeyboardEvent): void {
  const buttons = Array.from((event.currentTarget as HTMLElement).querySelectorAll('button'));
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  event.preventDefault();
  buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
}

function handleConfirmationRequest(event: Event): void {
  const request = (event as CustomEvent<{ message: string; surface?: 'classic' | 'enhanced'; resolve: (confirmed: boolean) => void }>).detail;
  if (!request || typeof request.resolve !== 'function') return;
  void requestConfirmation(request.message, request.surface ?? 'enhanced').then(request.resolve);
}
const acceptScreenConfirmation = () => { if (confirmation.value) finishConfirmation(true); };
const cancelScreenConfirmation = () => { if (confirmation.value) finishConfirmation(false); };

const confirmationInLcd = computed(() => confirmationSurface.value === 'classic');

const audioModeLabel = computed(() => audioMode.value === 'browser' ? 'BROWSER' : 'NATIVE');
const browserReadyKey = 'webrc505.browser-audio-ready.v1';
let disposed = false;
let restorePermission: PermissionStatus | null = null;
let rememberedBrowserInput = false;

function disarmAudioRestore() {
  restorePermission = null;
  window.removeEventListener('click', resumeOnInteraction, true);
  window.removeEventListener('keydown', resumeOnInteraction, true);
}

function resumeOnInteraction(event: Event) {
  if (!event.isTrusted || (event instanceof KeyboardEvent && (event.repeat || event.key === 'Escape'))) return;
  if (event.target instanceof Element && event.target.closest('[data-testid="start-audio"]')) return;
  const granted = restorePermission?.state === 'granted';
  disarmAudioRestore();
  if (granted && audioMode.value === 'browser' && !engine.isBrowserContextClosed()
      && !engine.isBrowserRecoveryAwaitingUserResume()) retryAudio();
}

async function restoreBrowserAudio() {
  let permission: PermissionStatus;
  try {
    // Older versions persisted an empty device ID for a connected default input.
    if (localStorage.getItem(browserReadyKey) !== '1' && localStorage.getItem('audioInputDeviceId') === null) return;
    permission = await navigator.permissions.query({ name: 'microphone' as PermissionName });
  } catch {
    return; // No reliable permission state: leave microphone access to the Start button.
  }
  if (disposed || initStarted.value || audioMode.value !== 'browser' || permission.state !== 'granted'
      || engine.isBrowserContextClosed() || engine.isBrowserRecoveryAwaitingUserResume()) return;
  // Chromium can leave resume() pending until activation. Arm before calling init.
  restorePermission = permission;
  window.addEventListener('click', resumeOnInteraction, true);
  window.addEventListener('keydown', resumeOnInteraction, true);
  await initAudio(permission);
}

const initAudio = async (permission?: PermissionStatus) => {
  if (initInFlight.value || (isInitialized.value && (audioMode.value !== 'browser' || uiStatus.value.inputReady))) {
    return;
  }

  actionError.value = '';
  initError.value = '';

  initInFlight.value = true;
  initStarted.value = true;
  try {
    if (permission) await engine.init({ restoreAuthorizedInput: true });
    else await engine.init();
    disarmAudioRestore();
    if (!disposed && !permission && audioMode.value === 'browser' && !engine.getUiStatus().inputReady
        && !deskEnabled) {
      await engine.prepareInputFromUserActivation();
    }
    isInitialized.value = engine.getUiStatus().ready;
    uiStatus.value = engine.getUiStatus();
    initError.value = uiStatus.value.lastError;
  } catch (error) {
    uiStatus.value = engine.getUiStatus();
    // Keep the gesture fallback only for a blocked or timed-out context resume.
    if (restorePermission && error instanceof Error &&
        (error.name === 'NotAllowedError' || error.message.includes('AudioContext.resume() timed out'))) return;
    disarmAudioRestore();
    console.error('Failed to initialize audio engine:', error);
    initError.value = uiStatus.value.inputError || uiStatus.value.lastError || (error instanceof Error ? error.message : `${audioModeLabel.value} audio is unavailable.`);
  } finally {
    initInFlight.value = false;
  }
};

const retryAudio = () => {
  disarmAudioRestore();
  if (engine.isBrowserRecoveryAwaitingUserResume()) {
    if (initInFlight.value) return;
    initInFlight.value = true;
    actionError.value = '';
    initError.value = '';
    void engine.resumeRecoveredBrowserOutputFromUserActivation().then(() => {
      uiStatus.value = engine.getUiStatus();
      isInitialized.value = uiStatus.value.ready;
      initError.value = uiStatus.value.lastError;
    }).catch((error: unknown) => {
      uiStatus.value = engine.getUiStatus();
      isInitialized.value = uiStatus.value.ready;
      actionError.value = error instanceof Error ? error.message : String(error);
      initError.value = actionError.value;
    }).finally(() => { initInFlight.value = false; });
    return;
  }

  if (initInFlight.value) {
    if (recoveryInFlight.value) return;
    // BrowserAudioEngine.init may be waiting for a resume() call made before
    // user activation. Re-issue only resume in this trusted click handler; do
    // not start a second initialization while the first one is still pending.
    void engine.resumeFromUserActivation().catch((error: unknown) => {
      console.error('Failed to resume audio engine from user activation:', error);
    });
    return;
  }

  if (audioMode.value === 'browser' && engine.isBrowserContextClosed()) {
    initInFlight.value = true;
    initStarted.value = true;
    recoveryInFlight.value = true;
    actionError.value = '';
    initError.value = '';
    // Call the factory directly in this click handler; it creates the new
    // AudioContext before its first asynchronous preparation step.
    void engine.recoverClosedBrowserAudioContext().then(() => {
      uiStatus.value = engine.getUiStatus();
      isInitialized.value = uiStatus.value.ready;
      initError.value = uiStatus.value.lastError;
    }).catch((error: unknown) => {
      uiStatus.value = engine.getUiStatus();
      isInitialized.value = uiStatus.value.ready;
      actionError.value = error instanceof Error ? error.message : String(error);
      initError.value = actionError.value;
    }).finally(() => {
      recoveryInFlight.value = false;
      initInFlight.value = false;
    });
    return;
  }

  if (deskEnabled && audioMode.value === 'browser' && isInitialized.value && !uiStatus.value.inputReady) {
    showDesk('audio');
    return;
  }
  void initAudio();
};

const toggleAudioMode = async () => {
  if (semanticMemory.state.busy) { actionError.value = 'Finish the pending Memory transaction before changing audio backend.'; return; }
  const take = engine.getPerformanceRecordingStatus();
  const unsavedPerformance = take.canStop || take.hasUnsavedTake || take.state === 'exporting';
  if (audioMode.value === 'browser' && unsavedPerformance) {
    if (!await requestConfirmation('Switching audio mode discards unsaved audio, including the Master recording. Continue?')) return;
  } else if (audioMode.value === 'browser' && engine.hasUnsavedLoops() && !await requestConfirmation('Switching audio mode reloads the app and discards the current unsaved loops. Continue?')) return;
  const nextMode: AudioMode = audioMode.value === 'browser' ? 'native' : 'browser';
  AudioEngine.setPreferredMode(nextMode);
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set('audio', nextMode);
  window.location.href = nextUrl.toString();
};

const openSettings = () => window.dispatchEvent(new CustomEvent('rc505-open-audio-settings'));
const toggleTools = () => { toolsOpen.value = !toolsOpen.value; };
const restartNativeAudio = async () => {
  if (audioMode.value !== 'native' || initInFlight.value || semanticMemory.state.busy) return;
  if (engine.hasUnsavedLoops() && !await requestConfirmation('Applying Native FX briefly stops audio. Loops are retained at the current sample rate. Continue?')) return;
  initInFlight.value = true;
  actionError.value = '';
  initError.value = '';
  try {
    await engine.restartNativeAudio();
    uiStatus.value = engine.getUiStatus();
    isInitialized.value = uiStatus.value.ready;
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : String(error);
    initError.value = actionError.value;
  } finally { initInFlight.value = false; }
};

onMounted(() => {
  unsubscribeStatus = engine.onStatusChange((status) => {
    audioMode.value = status.mode;
    uiStatus.value = status;

    isInitialized.value = status.ready;
    // A desk input may be connected after startup. Remember only a working input.
    if (status.mode === 'browser' && status.ready && status.inputReady && !rememberedBrowserInput) {
      rememberedBrowserInput = true;
      try { localStorage.setItem(browserReadyKey, '1'); } catch { /* Storage is optional. */ }
    }
    initError.value = actionError.value || status.inputError || status.lastError;
  });
  window.addEventListener('rc505-toggle-tools', toggleTools);
  window.addEventListener('rc505-open-midi-settings', openMidiSettings);
  window.addEventListener('rc505-restart-native-audio', restartNativeAudio);
  window.addEventListener('rc505-request-confirmation', handleConfirmationRequest);
  window.addEventListener('rc505-accept-confirmation', acceptScreenConfirmation);
  window.addEventListener('rc505-cancel-confirmation', cancelScreenConfirmation);
  if (audioMode.value === 'browser') {
    void restoreBrowserAudio();
  } else {
    if (import.meta.env.VITE_RC505_NATIVE_UI_LOCALE) setNativeSystemUiLanguage(import.meta.env.VITE_RC505_NATIVE_UI_LOCALE);
    if (!import.meta.env.VITE_RC505_NATIVE_HOST_PORT) void initAudio();
    else void engine.getNativeAudioRouteStatus().then(status => {
      if (status.systemUiLanguage) setNativeSystemUiLanguage(status.systemUiLanguage);
      if (status.engineRunning && audioMode.value === 'native') void initAudio();
    }).catch(() => { /* Allow manual connection if the host starts later. */ });
    if (new URLSearchParams(window.location.search).has('nativeSetup')) openSettings();
  }
});

onUnmounted(() => {
  disposed = true;
  disarmAudioRestore();
  resolveConfirmation?.(false);
  unsubscribeStatus?.();
  window.removeEventListener('rc505-toggle-tools', toggleTools);
  window.removeEventListener('rc505-open-midi-settings', openMidiSettings);
  window.removeEventListener('rc505-restart-native-audio', restartNativeAudio);
  window.removeEventListener('rc505-request-confirmation', handleConfirmationRequest);
  window.removeEventListener('rc505-accept-confirmation', acceptScreenConfirmation);
  window.removeEventListener('rc505-cancel-confirmation', cancelScreenConfirmation);
});
</script>

<template>
  <button v-if="sleeping" class="standby-screen" type="button" autofocus @click.stop="wake">
    {{ language === 'zh-CN' ? '屏幕待机 · 点击唤醒，音频保持运行' : 'Screen standby · Click to wake. Audio stays active.' }}
  </button>
  <div class="app-root" data-ui-style="classic" :inert="sleeping">
    <TopStatusStrip
      :is-initialized="isInitialized"
      :init-in-flight="initInFlight"
      :init-started="initStarted"
      :init-error="initError === bridgeDiagnostic ? '' : initError"
      :bridge-diagnostic="bridgeDiagnostic"
      :audio-mode-label="audioModeLabel"
      :ui-status="uiStatus"
      :memory-busy="semanticMemory.state.busy"
      @retry-audio="retryAudio"
      @toggle-audio-mode="toggleAudioMode"
      @open-settings="openSettings"
      @toggle-tools="toggleTools"
      @restart-native="restartNativeAudio"
    />

    <main class="app-main">
      <ClassicShell />
    </main>

    <MidiSyncSettings v-if="midiSettingsOpen" :service="engine.rc505Midi" :mode="audioMode"
      @close="midiSettingsOpen = false" />

    <div class="tool-dock" :class="{ 'tools-open': toolsOpen }">
      <WebToolLayer @setup-input="retryAudio" />
    </div>
    <Teleport v-if="confirmation" :to="confirmationInLcd ? '#rc505-lcd-confirmations' : 'body'">
    <div class="confirmation-backdrop" :class="{ 'confirmation-in-lcd': confirmationInLcd }" @click.self="finishConfirmation(false)">
      <section role="alertdialog" aria-modal="true" aria-labelledby="audio-confirm-title" aria-describedby="audio-confirm-message"
        class="audio-confirmation" @keydown.esc.stop.prevent="finishConfirmation(false)" @keydown.tab="trapConfirmationFocus">
        <h2 id="audio-confirm-title">{{ confirmation.startsWith('RESET APP SETUP?') ? 'Confirm reset' : confirmationInLcd ? 'Confirm audio change' : t('Confirm audio change') }}</h2>
        <p id="audio-confirm-message">{{ confirmationInLcd ? confirmation : t(confirmation) }}</p>
        <div class="confirmation-actions">
          <button ref="cancelConfirmationButton" type="button" @click="finishConfirmation(false)">{{ confirmationInLcd ? 'CANCEL' : t('CANCEL') }}</button>
          <button type="button" @click="finishConfirmation(true)">{{ confirmationInLcd ? 'CONTINUE' : t('CONTINUE') }}</button>
        </div>
      </section>
    </div>
    </Teleport>
  </div>
</template>

<style scoped>
.standby-screen {
  position: fixed; inset: 0; z-index: 10000;
  width: 100%; height: 100%; border: none;
  color: #abafb7; background: #060709; cursor: pointer;
}
.confirmation-backdrop { position: fixed; inset: 0; z-index: 6000; display: grid; place-items: center; padding: 20px; background: #000b; }
.audio-confirmation { width: min(100%, 480px); padding: 24px; border: 1px solid #78818f; border-radius: 14px; background: #20242b; color: #f4f5f7; font: 16px/1.5 system-ui, sans-serif; }
.audio-confirmation h2 { margin: 0 0 12px; font-size: 21px; }
.confirmation-actions { display: flex; justify-content: flex-end; gap: 12px; margin-top: 22px; }
.confirmation-actions button { padding: 10px 18px; border: 1px solid #8692a1; border-radius: 7px; color: white; background: #363d48; font-size: 14px; cursor: pointer; }
.confirmation-actions button:focus-visible { outline: 3px solid #73caff; outline-offset: 3px; }
.confirmation-in-lcd { position: absolute; padding: 0; background: #c6c0cf; z-index: 10; }
.confirmation-in-lcd .audio-confirmation { box-sizing: border-box; width: 100%; max-height: 100%; overflow: auto; padding: 7px; border: 0; border-radius: 0; background: #c6c0cf; color: #211e28; font-size: 12px; line-height: 1.2; }
.confirmation-in-lcd h2 { margin-bottom: 4px; font-size: 14px; }
.confirmation-in-lcd p { margin: 4px 0; }
.confirmation-in-lcd .confirmation-actions {
  position: absolute; left: .8%; right: .8%; top: 84%; bottom: 1.6%; margin: 0; gap: 0;
}
.confirmation-in-lcd button { flex: 1 1 0; padding: 0; font-size: 12px; }
.app-root {
  height: 100dvh;
  width: 100%;
  overflow: hidden;
  background: var(--app-background);
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  position: relative;
}

.app-main {
  order: 1;
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.tool-dock {
  position: absolute;
  right: 12px;
  top: 62px;
  z-index: 200;
  max-width: min(100vw - 24px, 380px);
}

.tool-dock:not(.tools-open) :deep(.tool-actions),
.tool-dock:not(.tools-open) :deep(.tool-latency) {
  display: none;
}

@media (max-width: 900px) {
  .app-root {
    min-height: 100dvh;
  }

  .app-main {
    min-height: 0;
  }

}
</style>
