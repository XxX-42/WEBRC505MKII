import { afterEach, describe, expect, it, vi } from 'vitest';

const key = 'webrc505_classic_setup_v1';
const load = () => import('../../src/composables/useRc505Setup');

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
  vi.resetModules();
});

describe('Classic SETUP preferences', () => {
  it('restores the contrast, startup Play screen and recall bounds after reload', async () => {
    const { updateRc505Setup, lcdContrastFilter } = await load();
    expect(lcdContrastFilter.value).toBe('none');
    expect(updateRc505Setup('contrast', 8)).toBe(true);
    expect(updateRc505Setup('displayMode', 6)).toBe(true);
    expect(updateRc505Setup('memoryMin', 12)).toBe(true);
    expect(updateRc505Setup('memoryMax', 34)).toBe(true);
    vi.resetModules();
    const restored = await load();
    expect(restored.lcdContrastFilter.value).toBe('contrast(124%)');
    const { useDevicePanel } = await import('../../src/composables/useDevicePanel');
    const panel = useDevicePanel();
    expect(panel.classicState.value.view).toEqual({ kind: 'play', pageIndex: 6 });
    panel.classicDispatch({ type: 'ENTER' });
    panel.classicDispatch({ type: 'EXIT' });
    expect(panel.classicState.value.view).toEqual({ kind: 'play', pageIndex: 6 });
    expect([1, 21, 99].map(restored.clampMemoryRecall)).toEqual([12, 21, 34]);
  });

  it('rejects invalid values and crossed bounds without changing a stored single slot', async () => {
    const { updateRc505Setup, clampMemoryRecall } = await load();
    expect(updateRc505Setup('memoryMin', 42)).toBe(true);
    expect(updateRc505Setup('memoryMax', 42)).toBe(true);
    const before = localStorage.getItem(key);
    expect(updateRc505Setup('memoryMin', 43)).toBe(false);
    expect(updateRc505Setup('memoryMax', 41)).toBe(false);
    expect(updateRc505Setup('contrast', 0)).toBe(false);
    expect(updateRc505Setup('contrast', 11)).toBe(false);
    expect(updateRc505Setup('displayMode', 7)).toBe(false);
    expect(updateRc505Setup('memoryMax', 99.5)).toBe(false);
    expect(localStorage.getItem(key)).toBe(before);
    expect([1, 99].map(clampMemoryRecall)).toEqual([42, 42]);
  });

  it('keeps preview changes temporary and restores the saved state on audio connection', async () => {
    const { rc505Setup, updateRc505Setup, clearSetupPreview, lcdContrastFilter } = await load();
    updateRc505Setup('memoryMax', 90);
    const saved = localStorage.getItem(key);
    updateRc505Setup('memoryMax', 60, true);
    updateRc505Setup('contrast', 1, true);
    expect(rc505Setup.value.memoryMax).toBe(60);
    expect(lcdContrastFilter.value).toBe('contrast(68%)');
    expect(localStorage.getItem(key)).toBe(saved);
    clearSetupPreview();
    expect(rc505Setup.value.memoryMax).toBe(90);
    expect(lcdContrastFilter.value).toBe('none');
  });

  it('uses safe defaults for malformed persisted settings', async () => {
    localStorage.setItem(key, '{"contrast":5,"displayMode":-1,"memoryMin":10,"memoryMax":4}');
    const { rc505Setup } = await load();
    expect(rc505Setup.value).toEqual({ contrast: 5, displayMode: 0, memoryMin: 1, memoryMax: 99, autoOff: true });
  });
});

describe('Software standby and local reset', () => {
  it('preserves v1 settings and only applies the saved AUTO OFF to standby', async () => {
    localStorage.setItem(key, '{"contrast":8,"displayMode":2,"memoryMin":10,"memoryMax":30}');
    const setup = await load();
    expect(setup.rc505Setup.value).toMatchObject({ contrast: 8, autoOff: true, memoryMin: 10 });
    expect(setup.updateRc505Setup('autoOff', false)).toBe(true);
    vi.resetModules();
    const restored = await load();
    expect(restored.autoOffEnabled.value).toBe(false);
    restored.updateRc505Setup('autoOff', true, true);
    expect(restored.rc505Setup.value.autoOff).toBe(true);
    expect(restored.autoOffEnabled.value).toBe(false);
    localStorage.setItem('other-memory', 'preserve');
    try {
      restored.resetLocalSetup();
      expect(localStorage.getItem(key)).toBeNull();
      expect(restored.autoOffEnabled.value).toBe(true);
      expect(restored.rc505Setup.value).toMatchObject({ contrast: 5, memoryMin: 1, memoryMax: 99 });
      expect(localStorage.getItem('other-memory')).toBe('preserve');
    } finally {
      localStorage.removeItem('other-memory');
    }
  });

  it('requires ten idle hours after the last playback, operation or enable', async () => {
    const { createStandbyClock, STANDBY_MS: hours } = await import('../../src/composables/useRc505Standby');
    expect(hours).toBe(36_000_000);
    const clock = createStandbyClock(0);
    expect(clock.shouldRest(true, false, hours - 1)).toBe(false);
    expect(clock.shouldRest(true, true, hours)).toBe(false);
    expect(clock.shouldRest(true, false, 2 * hours - 1)).toBe(false);
    expect(clock.shouldRest(true, false, 2 * hours)).toBe(true);
    clock.touch(2 * hours + 100);
    expect(clock.shouldRest(true, false, 3 * hours)).toBe(false);
    expect(clock.shouldRest(false, false, 4 * hours)).toBe(false);
    expect(clock.shouldRest(true, false, 4 * hours + 1)).toBe(false);
  });
});

it('wakes without forwarding a key to transport and releases its timer on unmount', async () => {
  const { createApp, h } = await import('vue');
  const { useRc505Standby, STANDBY_MS } = await import('../../src/composables/useRc505Standby');
  vi.useFakeTimers();
  const start = Date.now();
  const initialTimers = vi.getTimerCount();
  const onKey = vi.fn();
  let active = false;
  const target = document.createElement('div');
  const app = createApp({
    setup() {
      const { sleeping } = useRc505Standby(() => active);
      return () => h('div', String(sleeping.value));
    },
  });
  app.mount(target);
  window.addEventListener('keydown', onKey);
  try {
    vi.setSystemTime(start + STANDBY_MS);
    await vi.advanceTimersByTimeAsync(5000);
    expect(target.textContent).toBe('true');
    const wake = new KeyboardEvent('keydown', { key: ' ', cancelable: true });
    window.dispatchEvent(wake);
    await vi.advanceTimersByTimeAsync(1);
    expect(wake.defaultPrevented).toBe(true);
    expect(onKey).not.toHaveBeenCalled();
    expect(target.textContent).toBe('false');
    active = true;
    vi.setSystemTime(start + STANDBY_MS * 3);
    await vi.advanceTimersByTimeAsync(5000);
    expect(target.textContent).toBe('false');
  } finally {
    window.removeEventListener('keydown', onKey);
    app.unmount();
    const timers = vi.getTimerCount();
    vi.useRealTimers();
    expect(timers).toBe(initialTimers);
  }
});
