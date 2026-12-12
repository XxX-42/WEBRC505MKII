import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import App from '../../src/App.vue';

// Mount-time stubs still import the entire panel and tool trees. Keep the
// actual App, status strip and confirmation handlers, loading them just once.
vi.mock('../../src/components/WebToolLayer.vue', () => ({ default: { render: () => null } }));
vi.mock('../../src/components/shells/ClassicShell.vue', () => ({ default: { render: () => null } }));
// The Memory composable imports FX panels that capture the engine at module
// load. Startup only needs to know that no Memory transaction is in progress.
vi.mock('../../src/composables/useRc505Memory', () => ({
  useRc505Memory: () => ({ state: { busy: false } }),
}));
const getInstance = vi.hoisted(() => vi.fn());
vi.mock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance, setPreferredMode: vi.fn() } }));


describe('App audio startup', () => {
  let wrapper: VueWrapper | null = null;
  const permissions = Object.getOwnPropertyDescriptor(navigator, 'permissions');
  function mockMicrophone(state: PermissionState) {
    const query = vi.fn(async () => ({ state }));
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query } });
    return query;
  }
  afterEach(() => {
    wrapper?.unmount(); wrapper = null;
    getInstance.mockReset();
    if (permissions) Object.defineProperty(navigator, 'permissions', permissions);
    else Reflect.deleteProperty(navigator, 'permissions');
    localStorage.removeItem('audioInputDeviceId');
    localStorage.removeItem('webrc505.browser-audio-ready.v1');
  });

  async function setup(mode = 'browser') {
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
      init: vi.fn(async (options?: { restoreAuthorizedInput: boolean }) => {
        if (options?.restoreAuthorizedInput) status.inputReady = true;
        status.ready = true; status.engineRunning = true; status.message = mode.toUpperCase() + ' AUDIO READY'; listener?.({ ...status });
      }),
      prepareInputFromUserActivation: vi.fn(async () => { status.inputReady = true; listener?.({ ...status }); }),
      resumeFromUserActivation: vi.fn(async () => undefined), hasUnsavedLoops: vi.fn(() => false),
      restartNativeAudio: vi.fn(async () => undefined),
    };
    getInstance.mockReturnValue(engine);
    wrapper = mount(App, { global: { stubs: { Teleport: true } } });
    await flushPromises();
    return {
      engine, status,
      emitStatus: () => listener?.({ ...status }),
      setRecoveryPending: (value: boolean) => { recoveryPending = value; },
      setContextClosed: (value: boolean) => { contextClosed = value; },
    };
  }

  it('waits for a user gesture before Browser initialization and connects its input', async () => {
    mockMicrophone('granted');
    const { engine } = await setup();
    expect(engine.init).not.toHaveBeenCalled();
    expect(wrapper!.get('[data-testid="start-audio"]').text()).toBe('START AUDIO');
    await wrapper!.get('[data-testid="start-audio"]').trigger('click');
    await flushPromises();
    expect(engine.init).toHaveBeenCalledTimes(1);
    expect(engine.prepareInputFromUserActivation).toHaveBeenCalledTimes(1);
    expect(wrapper!.get('[data-testid="start-audio"]').attributes('disabled')).toBeDefined();
    expect(wrapper!.get('[data-testid="input-status"]').text()).toContain('INPUT READY');
    expect(localStorage.getItem('webrc505.browser-audio-ready.v1')).toBe('1');
  }, 15000);

  it('restores a previously successful Browser input without a gesture', async () => {
    localStorage.setItem('webrc505.browser-audio-ready.v1', '1');
    const query = mockMicrophone('granted');
    const { engine } = await setup();
    expect(query).toHaveBeenCalledWith({ name: 'microphone' });
    expect(engine.init).toHaveBeenCalledTimes(1);
    expect(engine.init).toHaveBeenCalledWith({ restoreAuthorizedInput: true });
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
    expect(wrapper!.get('[data-testid="start-audio"]').text()).toBe('READY');
  });

  it.each(['prompt', 'denied'] as const)('does not reopen a saved input when permission is %s', async state => {
    localStorage.setItem('audioInputDeviceId', 'previous-input');
    mockMicrophone(state);
    const { engine } = await setup();
    expect(engine.init).not.toHaveBeenCalled();
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
  });

  it('resumes an autoplay-blocked restore on the first trusted interaction without duplicating init', async () => {
    localStorage.setItem('audioInputDeviceId', ''); // Legacy default input.
    let grant!: () => void;
    mockMicrophone('granted').mockImplementationOnce(() =>
      new Promise(resolve => { grant = () => resolve({ state: 'granted' }); }));
    const { engine } = await setup();
    let resume!: () => void;
    engine.init.mockImplementationOnce(() => new Promise(resolve => { resume = resolve; }));
    const add = vi.spyOn(window, 'addEventListener');
    grant();
    await flushPromises();
    // jsdom events are never trusted. Invoke the registered listener with a trusted click stub.
    const click = add.mock.calls.find(([type, , capture]) => type === 'click' && capture)?.[1] as EventListener;
    window.dispatchEvent(new MouseEvent('click'));
    expect(engine.resumeFromUserActivation).not.toHaveBeenCalled();
    click({ isTrusted: true } as MouseEvent);
    expect(engine.resumeFromUserActivation).toHaveBeenCalledTimes(1);
    expect(engine.init).toHaveBeenCalledTimes(1);
    resume();
    await flushPromises();
    expect(engine.prepareInputFromUserActivation).not.toHaveBeenCalled();
  });

  it('ignores late permission results after a manual start', async () => {
    localStorage.setItem('audioInputDeviceId', 'previous-input');
    let grant!: () => void;
    mockMicrophone('granted').mockImplementationOnce(() =>
      new Promise(resolve => { grant = () => resolve({ state: 'granted' }); }));
    const { engine } = await setup();
    await wrapper!.get('[data-testid="start-audio"]').trigger('click');
    grant();
    await flushPromises();
    expect(engine.init).toHaveBeenCalledTimes(1);
    expect(engine.prepareInputFromUserActivation).toHaveBeenCalledTimes(1);
  });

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
    localStorage.setItem('audioInputDeviceId', 'previous-input');
    const query = mockMicrophone('granted');
    const { engine } = await setup('native');
    expect(query).not.toHaveBeenCalled();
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
