import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import App from '../../src/App.vue';

const ports = vi.hoisted(() => ({
  getEngine: vi.fn(),
  getMemory: vi.fn(),
  inspectCapabilities: vi.fn(),
  download: vi.fn(),
}));
vi.mock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: ports.getEngine, setPreferredMode: vi.fn() } }));
vi.mock('../../src/composables/useRc505Memory', () => ({ useRc505Memory: ports.getMemory }));
vi.mock('../../src/audio/browserAudioCapabilities', () => ({ inspectBrowserAudioCapabilities: ports.inspectCapabilities }));
vi.mock('../../src/audio/export/downloadProjectEnvelope', () => ({ downloadProjectEnvelope: ports.download }));
// These surfaces are outside App's startup/retry path. Stub their modules so a
// single gesture test never has to load the five-track graph or the demo DSP.
vi.mock('../../src/components/shells/ClassicShell.vue', () => ({ default: { render: () => null } }));
vi.mock('../../src/components/shells/TechShell.vue', () => ({ default: { render: () => null } }));
vi.mock('../../src/components/WebToolLayer.vue', () => ({ default: { render: () => null } }));
vi.mock('../../src/audio/BrowserLoopDemo', () => ({ BrowserLoopDemo: class { async stop() {} } }));

describe('App audio startup', () => {
  let wrapper: VueWrapper | null = null;
  afterEach(() => {
    wrapper?.unmount(); wrapper = null;
    vi.clearAllMocks();
  });

  async function setup(mode = 'browser', issues: { outputIssue?: string; inputIssue?: string } = {}) {
    const status = { mode, bridgeAvailable: mode === 'browser', engineRunning: false, ready: false,
      message: mode.toUpperCase() + ' AUDIO NOT INITIALIZED', lastError: '', inputReady: false, inputError: '' };
    let listener: ((value: typeof status) => void) | undefined;
    let recoveryPending = false;
    let contextClosed = false;
    const engine = {
      getMode: () => mode, getUiStatus: () => ({ ...status }),
      isBrowserRecoveryAwaitingUserResume: () => recoveryPending,
      isBrowserContextClosed: () => contextClosed,
      recoverClosedBrowserAudioContext: vi.fn(async () => undefined),
      resumeRecoveredBrowserOutputFromUserActivation: vi.fn(async () => undefined),
      getCapabilities: () => ({ modeSummary: 'TEST AUDIO CAPABILITIES' }),
      onStatusChange: (callback: typeof listener) => { listener = callback; return () => undefined; },
      init: vi.fn(async () => { status.ready = true; status.engineRunning = true; status.message = mode.toUpperCase() + ' AUDIO READY'; listener?.({ ...status }); }),
      prepareInputFromUserActivation: vi.fn(async () => { status.inputReady = true; listener?.({ ...status }); }),
      resumeFromUserActivation: vi.fn(async () => undefined), hasUnsavedLoops: vi.fn(() => false),
      restartNativeAudio: vi.fn(async () => undefined),
      getPerformanceRecordingStatus: vi.fn(() => ({ hasUnsavedTake: false })),
    };
    const memory = { state: { busy: false, dirty: false, name: 'Test set' }, refresh: vi.fn(),
      exportProject: vi.fn(async () => new Uint8Array([1, 2, 3])) };
    ports.getEngine.mockReturnValue(engine);
    ports.getMemory.mockReturnValue(memory);
    ports.inspectCapabilities.mockReturnValue({
      outputIssue: issues.outputIssue ? { message: issues.outputIssue } : null,
      inputIssue: issues.inputIssue ? { message: issues.inputIssue } : null,
    });
    wrapper = mount(App, { global: { stubs: { Teleport: true } } });
    await flushPromises();
    return {
      engine, status, memory, download: ports.download,
      emitStatus: () => listener?.({ ...status }),
      setRecoveryPending: (value: boolean) => { recoveryPending = value; },
      setContextClosed: (value: boolean) => { contextClosed = value; },
    };
  }

  it('waits for a user gesture before Browser initialization and connects its input', async () => {
    const { engine } = await setup();
    expect(engine.init).not.toHaveBeenCalled();
    expect(wrapper!.get('[data-testid="start-audio"]').text()).toBe('START AUDIO');
    await wrapper!.get('[data-testid="start-audio"]').trigger('click');
    await flushPromises();
    expect(engine.init).toHaveBeenCalledTimes(1);
    expect(engine.prepareInputFromUserActivation).toHaveBeenCalledTimes(1);
    expect(wrapper!.get('[data-testid="start-audio"]').attributes('disabled')).toBeDefined();
    expect(wrapper!.get('[data-testid="input-status"]').text()).toContain('INPUT READY');
  }, 15000);

  it('resumes a pending initialization without starting a second initialization', async () => {
    const { engine } = await setup();
    let resolveInit!: () => void;
    engine.init.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveInit = resolve; }));
    const button = wrapper!.get('[data-testid="start-audio"]');
    await button.trigger('click'); await button.trigger('click');
    expect(engine.init).toHaveBeenCalledTimes(1);
    expect(engine.resumeFromUserActivation).toHaveBeenCalledTimes(1);
    resolveInit(); await flushPromises();
    expect(engine.prepareInputFromUserActivation).toHaveBeenCalledTimes(1);
  });

  it('keeps output ready after input failure and allows a separate input retry', async () => {
    const { engine } = await setup();
    engine.prepareInputFromUserActivation.mockRejectedValueOnce(new Error('Microphone permission denied'));
    await wrapper!.get('[data-testid="start-audio"]').trigger('click'); await flushPromises();
    expect(wrapper!.get('[role="alert"]').text()).toContain('Microphone permission denied');
    expect(wrapper!.get('[data-testid="input-status"]').text()).toContain('OUTPUT READY');
    expect(wrapper!.get('[data-testid="start-audio"]').text()).toBe('CONNECT INPUT');
    await wrapper!.get('[data-testid="start-audio"]').trigger('click'); await flushPromises();
    expect(engine.prepareInputFromUserActivation).toHaveBeenCalledTimes(2);
    expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
  });

  it('reports the missing output capability before starting the engine', async () => {
    const { engine } = await setup('browser', { outputIssue: 'AudioWorklet is unavailable' });
    await wrapper!.get('[data-testid="start-audio"]').trigger('click');
    await flushPromises();
    expect(engine.init).not.toHaveBeenCalled();
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
    expect(wrapper!.get('[role="alert"]').text()).toContain('AudioWorklet is unavailable');
  });

  it('starts output and reports missing microphone capability without requesting permission', async () => {
    const { engine } = await setup('browser', { inputIssue: 'Microphone capture is unavailable' });
    await wrapper!.get('[data-testid="start-audio"]').trigger('click');
    await flushPromises();
    expect(engine.init).toHaveBeenCalledOnce();
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
    expect(wrapper!.get('[data-testid="input-status"]').text()).toContain('OUTPUT READY');
    expect(wrapper!.get('[role="alert"]').text()).toContain('Microphone capture is unavailable');
  });

  it('exports a dirty project before switching backends and keeps the original audio session open', async () => {
    const { engine, memory, download, status, emitStatus } = await setup();
    status.ready = true;
    memory.state.dirty = true;
    emitStatus();
    await wrapper!.get('.control-cluster > button:nth-child(2)').trigger('click');
    const dialog = wrapper!.get('[role="alertdialog"]');
    await dialog.get('button:nth-child(2)').trigger('click');
    await flushPromises();
    expect(memory.exportProject).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), 'Test set');
    expect(engine.getMode()).toBe('browser');
    expect(wrapper!.find('[role="alertdialog"]').exists()).toBe(false);
  });

  it('keeps retries output-only after recovered context resumes but output setup fails', async () => {
    const { engine, status, setRecoveryPending } = await setup();
    setRecoveryPending(true);
    engine.resumeRecoveredBrowserOutputFromUserActivation
      .mockRejectedValueOnce(new Error('Recovered output worklet setup failed'));

    await wrapper!.get('[data-testid="start-audio"]').trigger('click'); await flushPromises();
    expect(engine.resumeRecoveredBrowserOutputFromUserActivation).toHaveBeenCalledTimes(1);
    expect(engine.init).not.toHaveBeenCalled();
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
    expect(wrapper!.get('[role="alert"]').text()).toContain('Recovered output worklet setup failed');

    // The output-only recovery marker remains active until initialization
    // succeeds, so another click cannot take the ordinary microphone path.
    setRecoveryPending(true);
    engine.resumeRecoveredBrowserOutputFromUserActivation.mockImplementationOnce(async () => {
      setRecoveryPending(false);
      status.ready = true;
      status.engineRunning = true;
    });
    await wrapper!.get('[data-testid="start-audio"]').trigger('click'); await flushPromises();
    expect(engine.resumeRecoveredBrowserOutputFromUserActivation).toHaveBeenCalledTimes(2);
    expect(engine.init).not.toHaveBeenCalled();
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
    expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
  });

  it('routes a closed recovered candidate to the recovery factory, not ordinary init', async () => {
    const { engine, setContextClosed } = await setup();
    setContextClosed(true);
    await wrapper!.get('[data-testid="start-audio"]').trigger('click'); await flushPromises();
    expect(engine.recoverClosedBrowserAudioContext).toHaveBeenCalledTimes(1);
    expect(engine.init).not.toHaveBeenCalled();
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
  });

  it('initializes Native without requesting browser microphone access', async () => {
    const { engine } = await setup('native');
    expect(engine.init).toHaveBeenCalledTimes(1);
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
  });

  it('cancels a Native restart without touching the current loops', async () => {
    const { engine } = await setup('native');
    engine.hasUnsavedLoops.mockReturnValue(true);
    window.dispatchEvent(new Event('rc505-restart-native-audio'));
    await flushPromises();
    expect(wrapper!.get('[role="alertdialog"]').text()).toContain('Loops are retained');
    await wrapper!.get('[role="alertdialog"]').trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper!.find('[role="alertdialog"]').exists()).toBe(false);
    expect(engine.restartNativeAudio).not.toHaveBeenCalled();
  });

  it('restarts Native only after the visible confirmation is accepted', async () => {
    const { engine } = await setup('native');
    engine.hasUnsavedLoops.mockReturnValue(true);
    window.dispatchEvent(new Event('rc505-restart-native-audio'));
    await flushPromises();
    expect(engine.restartNativeAudio).not.toHaveBeenCalled();
    await wrapper!.get('[role="alertdialog"] button:last-child').trigger('click');
    await flushPromises();
    expect(engine.restartNativeAudio).toHaveBeenCalledTimes(1);
    expect(wrapper!.find('[role="alertdialog"]').exists()).toBe(false);
  });

  it('retains a failed Native restart alert across clean status polls until retry succeeds', async () => {
    const { engine, emitStatus } = await setup('native');
    engine.restartNativeAudio.mockRejectedValueOnce(new Error('Native stop deadline exceeded'));
    window.dispatchEvent(new Event('rc505-restart-native-audio'));
    await flushPromises();
    emitStatus(); await flushPromises();
    expect(wrapper!.get('[role="alert"]').text()).toContain('Native stop deadline exceeded');
    window.dispatchEvent(new Event('rc505-restart-native-audio'));
    await flushPromises();
    expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
    expect(engine.restartNativeAudio).toHaveBeenCalledTimes(2);
  });
});
