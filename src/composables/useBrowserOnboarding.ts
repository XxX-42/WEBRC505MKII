import { inject, onScopeDispose, provide, readonly, ref, type InjectionKey } from 'vue';
import { BrowserLoopDemo } from '../audio/BrowserLoopDemo';

type DemoState = 'idle' | 'starting' | 'playing' | 'stopping' | 'error';
type MicrophonePermission = PermissionState | 'unknown';

function createBrowserOnboarding(startRecording: () => void) {
  const demo = new BrowserLoopDemo();
  const demoState = ref<DemoState>('idle');
  const demoError = ref('');
  const microphonePermission = ref<MicrophonePermission>('unknown');
  let demoGeneration = 0;
  let permissionStatus: PermissionStatus | null = null;
  let disposed = false;

  function readPermission(): void {
    microphonePermission.value = permissionStatus?.state ?? 'unknown';
  }

  async function refreshMicrophonePermission(): Promise<void> {
    if (disposed || !globalThis.navigator?.permissions?.query) return;
    try {
      const current = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (disposed) return;
      permissionStatus?.removeEventListener('change', readPermission);
      permissionStatus = current;
      permissionStatus.addEventListener('change', readPermission);
      readPermission();
    } catch {
      // Older browsers cannot query microphone permission without requesting it.
      // Preserve the runtime input state and do not auto-prompt.
    }
  }

  function reportDemoError(error: unknown): void {
    demoError.value = error instanceof Error ? error.message : String(error);
    demoState.value = 'error';
  }

  async function stopDemo(): Promise<void> {
    const generation = ++demoGeneration;
    if (demoState.value === 'starting' || demoState.value === 'playing') demoState.value = 'stopping';
    try {
      await demo.stop();
      if (generation === demoGeneration) demoState.value = 'idle';
    } catch (error) {
      if (generation === demoGeneration) reportDemoError(error);
    }
  }

  async function toggleDemo(): Promise<void> {
    if (demoState.value === 'starting' || demoState.value === 'playing') {
      await stopDemo();
      return;
    }
    if (demoState.value === 'stopping' || disposed) return;

    const generation = ++demoGeneration;
    demoError.value = '';
    demoState.value = 'starting';
    try {
      const playing = await demo.start();
      if (generation === demoGeneration) demoState.value = playing ? 'playing' : 'idle';
    } catch (error) {
      if (generation === demoGeneration) reportDemoError(error);
    }
  }

  function startRecordingSetup(): void {
    void stopDemo();
    // Keep the existing setup action inside the trusted LCD key gesture.
    startRecording();
  }

  function dispose(): void {
    disposed = true;
    permissionStatus?.removeEventListener('change', readPermission);
    permissionStatus = null;
    void stopDemo();
  }

  return {
    demoState: readonly(demoState),
    demoError: readonly(demoError),
    microphonePermission: readonly(microphonePermission),
    refreshMicrophonePermission,
    toggleDemo,
    stopDemo,
    startRecording: startRecordingSetup,
    dispose,
  };
}

const key: InjectionKey<ReturnType<typeof createBrowserOnboarding>> = Symbol('browser-onboarding');

export function provideBrowserOnboarding(startRecording: () => void): ReturnType<typeof createBrowserOnboarding> {
  const onboarding = createBrowserOnboarding(startRecording);
  provide(key, onboarding);
  onScopeDispose(onboarding.dispose);
  return onboarding;
}

export function useBrowserOnboarding() {
  return inject(key, null);
}
