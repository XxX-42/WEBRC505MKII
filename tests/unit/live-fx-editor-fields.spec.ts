import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';

// Load the editor graph during collection. Each case then installs its own
// status listener before the FX bank singleton is initialized.
import '../../src/composables/useDeviceScreenEditor';

const wrappers: VueWrapper[] = [];
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount());
  vi.restoreAllMocks();
  localStorage.clear();
});

async function setup(mode: 'browser' | 'native', surface: 'classic' | 'enhanced' = 'classic') {
  vi.resetModules();
  const { AudioEngine } = await import('../../src/audio/AudioEngine');
  const engine = AudioEngine.getInstance();
  const listeners = new Set<() => void>();
  vi.spyOn(engine, 'getMode').mockReturnValue(mode);
  vi.spyOn(engine, 'onStatusChange').mockImplementation(fn => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  });
  vi.spyOn(engine, 'getCapabilities').mockReturnValue({
    ...engine.getCapabilities(), supportsInputFx: true, supportsTrackFx: true,
  });
  vi.spyOn(engine, 'getNativeCatalogFxOptions').mockReturnValue(['PHASER']);
  vi.spyOn(engine, 'getNativeCatalogFxParameterSnapshot').mockImplementation((_path, _index, _track, next) => ({ ...next }));
  vi.spyOn(engine, 'getNativeCatalogFxParameterSchema').mockReturnValue({
    version: 1, legacyAliases: [], parameters: [
      { id: 'rate_hz', label: 'Rate', minimum: 0.05, maximum: 10, defaultValue: 0.5, step: 0.01, smoothingMs: 20, discrete: false },
      { id: 'official_depth', label: 'Depth', minimum: 0, maximum: 100, defaultValue: 50, step: 1, smoothingMs: 20, discrete: false },
    ],
  });
  const status = { trackId: 0, requestedEffectId: 'phaser', acknowledgedEffectId: 'phaser',
    requestedRevision: 1, appliedRevision: 1, acknowledged: true, pendingApply: false,
    acknowledgedParameters: {} as Record<string, number>, error: '' };
  vi.spyOn(engine, 'getNativeCatalogFxSlotStatus').mockImplementation(() => status as never);
  vi.spyOn(engine, 'setFxType').mockImplementation(() => {});
  vi.spyOn(engine, 'setFxParam').mockImplementation(() => {});
  vi.spyOn(engine, 'setFxActive').mockImplementation(() => {});
  const send = vi.spyOn(engine, 'setCatalogFxParameters').mockImplementation(() => {
    status.pendingApply = true;
    status.acknowledged = false;
    status.requestedRevision++;
  });
  const bank = (await import('../../src/composables/useFxPanelState')).useFxPanelState('input');
  bank.selectSlot('A');
  bank.slots.value[0]!.type = 'PHASER';
  await nextTick();
  const { useDeviceScreenEditor } = await import('../../src/composables/useDeviceScreenEditor');
  const panel = (await import('../../src/composables/useDevicePanel')).useDevicePanel();
  panel.openPage('input-fx');
  if (surface === 'classic') panel.classicDispatch({ type: 'OPEN_EDITOR', target: 'input-fx', category: 'input-fx' });
  let editor!: ReturnType<typeof useDeviceScreenEditor>;
  wrappers.push(mount({ setup() {
    editor = useDeviceScreenEditor({ surface });
    return () => null;
  } }));
  const field = (key: string) => {
    for (let i = 0; i < editor.pageCount.value; i++) {
      const found = editor.fields.value.find(item => item.key.endsWith(key));
      if (found) return found;
      if (surface === 'classic') panel.classicDispatch({ type: 'PAGE', direction: 1 });
      else panel.changePage(1);
    }
    throw new Error('Missing ' + key);
  };
  return { field, bank, send, status, refresh: () => listeners.forEach(fn => fn()) };
}

describe('Live FX editor fields', () => {
  it('keeps Browser edits cumulative and ignores a callback after switching slots', async () => {
    const { field, bank } = await setup('browser');
    const depth = field('official_depth');
    for (const value of [51, 54, 59]) {
      depth.setValue!(value);
      expect(field('official_depth').value).toBe(value);
    }
    bank.selectSlot('B');
    depth.setValue!(70);
    expect(bank.slots.value[0]!.namedParametersByType?.PHASER?.official_depth).toBe(59);
  });

  it.each(['classic', 'enhanced'] as const)('retains the %s decimal target through an older Native ACK', async surface => {
    const { field, send, status, refresh } = await setup('native', surface);
    const rate = () => field('rate_hz');
    rate().setValue!(0.51);
    expect(rate().disabled).toBe(false);
    rate().setValue!(0.53);
    expect(send).toHaveBeenLastCalledWith('input', 0, { rate_hz: 0.53 });
    Object.assign(status, { acknowledged: true, pendingApply: false, acknowledgedParameters: { rate_hz: 0.51 } });
    refresh();
    if (surface === 'classic') {
      expect(rate().value).toBe(0.5);
      expect(rate().shortValue).toBe('0.53');
      expect(rate().fullText).toContain('0.53');
    } else expect(rate().value).toBe(0.53);
    status.acknowledgedParameters = { rate_hz: Math.fround(0.53) };
    status.appliedRevision = status.requestedRevision;
    refresh();
    expect(rate().value).toBe(0.53);
    rate().setValue!(0.57);
    Object.assign(status, { acknowledged: false, pendingApply: false, error: 'Rejected' });
    refresh();
    expect(rate().value).toBe(0.53);
    expect(rate().encoderValue).toBe(0.53);
  });
});
