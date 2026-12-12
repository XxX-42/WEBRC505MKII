import { adoptPanelMemory, editAssignment, panelMemory, readPanelMemory } from '../../src/composables/useRc505PanelBindings';
import { deskOverrides, memoryWiring, memorySections, midiMemory, parseWiring } from '../../src/composables/rc505MemoryWiring';
import { deskMixerGain, readDeskMixer, readPreference, setPreference, updateDeskMixer } from '../../src/composables/useRc505Preferences';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Rc505MemoryCommittedError, type Rc505MemoryDocument, type Rc505MemoryRuntime } from '../../src/audio/Rc505Memory';
import { createFxPresetBankDocument, createEmptyFxPresetSlots, fxPresetBankStorageKey, type FxPresetLocation, type FxPresetRuntime } from '../../src/ui/rc505/Rc505FxBankStore';
import { defaultRc505FxSwitchSettings } from '../../src/ui/rc505/Rc505FxSwitchController';
import { registerRc505MemoryBankUiPort, registerRc505MemorySwitchUiPort, wrapRc505MemoryUiRuntime, type Rc505MemorySwitchSnapshot } from '../../src/composables/wrapRc505MemoryUiRuntime';

const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach((dispose) => dispose()); vi.restoreAllMocks(); localStorage.clear(); });
function harness(mode: FxPresetRuntime = 'browser') {
  let audioRevision = 0, uiRevision = 0;
  const documents = Object.fromEntries(['input', 'track'].map((location) => [location, createFxPresetBankDocument(mode, location as FxPresetLocation, createEmptyFxPresetSlots())])) as any;
  let switches = Object.fromEntries(['input', 'track'].map((location) => [location, Object.fromEntries(['A', 'B', 'C', 'D'].map((bank) => [bank, defaultRc505FxSwitchSettings()]))])) as Rc505MemorySwitchSnapshot;
  const adopts = vi.fn();
  for (const location of ['input', 'track'] as const) cleanups.push(registerRc505MemoryBankUiPort(mode, location, {
    revision: () => String(uiRevision), canCapture: () => true,
    capture: () => structuredClone(documents[location]), validate: () => {},
    adopt: (document, error) => { documents[location] = structuredClone(document); uiRevision++; adopts(location, document.activeBank, error); },
  }));
  registerRc505MemorySwitchUiPort(mode, {
    revision: () => String(uiRevision), capture: () => structuredClone(switches),
    adopt: (value) => { switches = structuredClone(value); uiRevision++; },
  });
  const document: Rc505MemoryDocument = { version: 1, memoryNumber: 1, name: 'MEMORY', archive: new Uint8Array([1]), semantics: { tempo: 120, meter: [4, 4], fields: {} },
    extensions: { WEBRC: mode === 'browser' ? { browserMemory: { fx: { input: ['A', 'B', 'C', 'D'].map((slot) => ({ slot, type: null, active: false, parameters: {} })), sharedTrack: ['A', 'B', 'C', 'D'].map((slot) => ({ slot, type: null, active: false, parameters: {} })) } } }
      : { nativeMemory: { banks: [0, 1].map(() => ['A', 'B', 'C', 'D'].map(() => ({ effectId: null, bypassed: false, parameters: {} }))) } } } };
  const commit = vi.fn(async () => { audioRevision++; });
  const base: Rc505MemoryRuntime = { revision: () => String(audioRevision), canSwitch: () => ({ allowed: true, reason: '' }), capture: async () => structuredClone(document),
    prepare: vi.fn(async (_document, revision) => { expect(revision).toBe(String(audioRevision)); return { commit, dispose: vi.fn(async () => {}) }; }) };
  const runtime = wrapRc505MemoryUiRuntime(base, mode);
  return { runtime, base, sourceDocument: document, documents, switches: () => switches, adopts, commit, edit: () => { uiRevision++; } };
}

describe('semantic Memory UI sidecars', () => {
  it.each(['browser', 'native'] as const)('validates and publishes %s panel assignments only on successful commit', async mode => {
    const h = harness(mode);
    try {
      editAssignment(mode, 4, { enabled: true });
      const document = await h.runtime.capture();
      const authored = h.runtime.contentRevision?.();
      editAssignment(mode, 4, { enabled: false });
      expect(h.runtime.contentRevision?.()).not.toBe(authored);
      const candidate = await h.runtime.prepare(document, h.runtime.revision());
      expect(panelMemory(mode).assignments[4]!.enabled).toBe(false);
      await candidate.commit();
      await candidate.dispose();
      expect(panelMemory(mode).assignments[4]!.enabled).toBe(true);
      const invalid = { ...document, extensions: { WEBRC: { ...document.extensions.WEBRC, rc505Panel: null } } };
      await expect(h.runtime.prepare(invalid, h.runtime.revision())).rejects.toThrow(/Invalid Memory panel/);
      expect(h.base.prepare).toHaveBeenCalledOnce();
    } finally { adoptPanelMemory(mode, readPanelMemory()); }
  });
  it.each(['browser', 'native'] as const)('recalls %s desk endpoints, overrides, assignments and scoped levels only after commit', async mode => {
    const { runtime } = harness(mode);
    cleanups.push(() => {
      runtime.selectEmpty?.();
      setPreference('MIC', 'SYSTEM');
      updateDeskMixer(mode, 'MIC1', { level: 100 });
    });
    const patch = parseWiring([
      { type: 'xlr', a: 'mic-1', b: 'desk-mic-1' },
      { type: 'midi', a: 'desk-midi', b: 'midi-in' },
      { type: 'usb', a: 'usb', b: 'desk-pc' },
      { type: 'phones', a: 'phones', b: 'desk-phones' },
    ]);
    memoryWiring[mode].update(patch);
    const devices = { 'desk-mic-1': { deviceId: 'test', channel: 3, channelCount: 1 as const } };
    deskOverrides[mode].value = devices;
    midiMemory[mode].value = midiMemory[mode].value.map((b, i) => i === 15 ? { ...b, enabled: true, number: 95 } : b);
    setPreference('MIC', 'SYSTEM');
    updateDeskMixer(mode, 'MIC1', { level: 125 });
    setPreference('MIC', 'MEMORY');
    updateDeskMixer(mode, 'MIC1', { level: 65 });
    const document = await runtime.capture();
    runtime.selectEmpty?.();
    const candidate = await runtime.prepare(document, runtime.revision());
    expect(memoryWiring[mode].capture()).toEqual([]);
    expect(deskOverrides[mode].value).toEqual({});
    expect(midiMemory[mode].value[15]?.enabled).toBe(false);
    expect(deskMixerGain(mode, 'mic-1')).toBe(1);
    await candidate.commit(); await candidate.dispose();
    expect(memoryWiring[mode].capture()).toEqual(patch);
    expect(deskOverrides[mode].value).toEqual(devices);
    expect(midiMemory[mode].value[15]).toMatchObject({ enabled: true, number: 95 });
    expect(deskMixerGain(mode, 'mic-1')).toBe(.65);
    setPreference('MIC', 'SYSTEM');
    expect(readDeskMixer(mode, 'MIC1').level).toBe(125);
    delete document.extensions.WEBRC.deskV1;
    const legacy = await runtime.prepare(document, runtime.revision());
    await legacy.commit(); await legacy.dispose();
    expect(readPreference('MIC')).toBe('SYSTEM');
    expect(deskMixerGain(mode, 'mic-1')).toBe(1.25);
    expect(memoryWiring[mode].capture()).toEqual(patch);
    expect(deskOverrides[mode].value).toEqual({});
    expect(midiMemory[mode].value[15]?.enabled).toBe(false);
  });

  it('rejects invalid endpoints, invalid routing, and global locks in Memory before preparing audio', async () => {
    const h = harness();
    const document = await h.runtime.capture();
    const routing = document.extensions.WEBRC.deskV1 as any;
    routing.audioOverrides = { 'desk-mic-1': { deviceId: 'test', channel: 0, channelCount: 2 } };
    await expect(h.runtime.prepare(document, h.runtime.revision())).rejects.toThrow(/Invalid desk/);
    routing.audioOverrides = {};
    routing.midiBindings[1].locked = true;
    await expect(h.runtime.prepare(document, h.runtime.revision())).rejects.toThrow(/MIDI/);
    routing.midiBindings[1].locked = false;
    document.extensions.WEBRC.wiringV1 = [{ type: 'midi', a: 'desk-midi', b: 'midi-out' }];
    await expect(h.runtime.prepare(document, h.runtime.revision())).rejects.toThrow(/Invalid Memory wiring/);
    expect(h.base.prepare).not.toHaveBeenCalled();
  });

  it('detects desk edit-and-revert during pending audio transactions', async () => {
    const h = harness();
    const document = await h.runtime.capture();
    const before = memorySections.browser.signature;
    const candidate = await h.runtime.prepare(document, h.runtime.revision());
    deskOverrides.browser.value = { 'desk-phones': { deviceId: 'test', channel: 1, channelCount: 2 } };
    deskOverrides.browser.value = {};
    expect(memorySections.browser.signature).toBe(before);
    await expect(candidate.commit()).rejects.toThrow(/changed/);
    expect(h.commit).not.toHaveBeenCalled();
    await candidate.dispose();
  });

  it.each(['browser', 'native'] as const)('publishes %s connections on commit and rejects power cables in Memory', async (mode) => {
    const h = harness(mode);
    const wiring = memoryWiring[mode];
    cleanups.push(() => wiring.adopt([]));
    const patch = [
      { type: 'ts' as const, a: 'inst-1-l', b: 'main-l' },
      { type: 'ts' as const, a: 'inst-1-r', b: 'main-r' },
    ];
    wiring.update(patch);
    const doc = await h.runtime.capture();
    expect(doc.extensions.WEBRC.wiringV1).toEqual(patch);
    h.runtime.selectEmpty?.();
    const candidate = await h.runtime.prepare(doc, h.runtime.revision());
    expect(wiring.capture()).toEqual([]);
    await candidate.commit();
    await candidate.dispose();
    expect(wiring.capture()).toEqual(patch);
    doc.extensions.WEBRC.wiringV1 = [{ type: 'dc', a: 'dc-in', b: 'ac-1' }];
    await expect(h.runtime.prepare(doc, h.runtime.revision())).rejects.toThrow(/Invalid Memory cable/);
    expect(h.commit).toHaveBeenCalledOnce();
  });

  it.each(['browser', 'native'] as const)('captures and recalls all four banks and switch profiles for %s after audio publication', async (mode) => {
    const h = harness(mode);
    h.documents.input.activeBank = 'C'; h.documents.track.activeBank = 'D';
    // This legacy fixture has four empty engine rows, unlike new LPF banks.
    h.documents.input.banks.C.slots = createEmptyFxPresetSlots();
    h.documents.track.banks.D.slots = createEmptyFxPresetSlots();
    h.switches().input.C.mode = 'SINGLE'; h.switches().input.C.switchModes.B = 'MOMENT';
    h.switches().track.A.switchModes.D = 'MOMENT';
    const document = await h.runtime.capture();
    h.documents.input.activeBank = 'A'; h.switches().input.C.mode = 'MULTI'; h.edit();
    const candidate = await h.runtime.prepare(document, h.runtime.revision());
    expect(h.documents.input.activeBank).toBe('A'); expect(h.adopts).not.toHaveBeenCalled();
    await candidate.commit(); await candidate.dispose();
    expect(h.commit).toHaveBeenCalledOnce(); expect(h.documents.input.activeBank).toBe('C'); expect(h.documents.track.activeBank).toBe('D');
    expect(h.switches().input.C).toEqual({ mode: 'SINGLE', switchModes: { A: 'TOGGLE', B: 'MOMENT', C: 'TOGGLE', D: 'TOGGLE' } });
    expect(h.switches().track.A.switchModes.D).toBe('MOMENT');
    expect(JSON.parse(localStorage.getItem(fxPresetBankStorageKey(mode, 'input'))!).activeBank).toBe('C');
  });

  it('is stable per base/runtime and catches UI edit-and-revert before audio commit', async () => {
    const h = harness(); expect(wrapRc505MemoryUiRuntime(h.base, 'browser')).toBe(h.runtime);
    const document = await h.runtime.capture(), before = h.runtime.revision();
    const candidate = await h.runtime.prepare(document, before);
    h.switches().input.A.mode = 'SINGLE'; h.edit(); h.switches().input.A.mode = 'MULTI'; h.edit();
    await expect(candidate.commit()).rejects.toThrow(/changed/); expect(h.commit).not.toHaveBeenCalled(); expect(h.adopts).not.toHaveBeenCalled();
  });

  it('runs the optional hydration callback after sidecar adoption and classifies callback failure as committed', async () => {
    const h = harness(), callback = vi.fn(async () => { expect(h.adopts).toHaveBeenCalledTimes(2); throw new Error('hydration failed'); });
    expect(wrapRc505MemoryUiRuntime(h.base, 'browser', callback)).toBe(h.runtime);
    const document = await h.runtime.capture(), candidate = await h.runtime.prepare(document, h.runtime.revision());
    await expect(candidate.commit()).rejects.toBeInstanceOf(Rc505MemoryCommittedError);
    expect(h.commit).toHaveBeenCalledOnce(); expect(callback).toHaveBeenCalledOnce();
  });

  it('accepts confirmed LPF cutoff in official units without a legacy Hz field', async () => {
    const h = harness('native');
    const profile = h.documents.track.banks.B;
    h.documents.track.activeBank = 'B';
    profile.nativeParameters = profile.slots.map(() => ({ official_cutoff: 50 }));
    (h.sourceDocument.extensions.WEBRC.nativeMemory as any).banks[1] = profile.slots.map(() => ({
      effectId: 'filter.lpf', parameters: { official_cutoff: 50 }, bypassed: true,
    }));
    const document = await h.runtime.capture();
    expect((document.extensions.WEBRC.rc505FxUi as any).banks.track.activeBank).toBe('B');
    profile.slots[0].value = 12;
    await expect(h.runtime.capture()).rejects.toThrow(/contradict/);
  });

  it('requires exact Native canonical proof and rejects contradictory saved named controls', async () => {
    const h = harness('native');
    const slot = h.documents.input.banks.A.slots[0]; Object.assign(slot, { type: 'DSP LPF', value: 50, active: true, namedParametersByType: { 'DSP LPF': { cutoff_hz: 1000 } } });
    (h.sourceDocument.extensions.WEBRC.nativeMemory as any).banks[0][0] = { effectId: 'filter.lpf', bypassed: false, parameters: { cutoff_hz: 1000 } };
    const legacy = await h.runtime.capture(); expect((legacy.extensions.WEBRC.rc505FxUi as any).banks.input.activeBank).toBeNull();
    h.documents.input.banks.A.nativeParameters = [{ cutoff_hz: 1000 }, {}, {}, {}];
    const document = await h.runtime.capture(); expect((document.extensions.WEBRC.rc505FxUi as any).banks.input.activeBank).toBe('A');
    (document.extensions.WEBRC.rc505FxUi as any).banks.input.banks.A.slots[0].namedParametersByType['DSP LPF'].cutoff_hz = 2000;
    await expect(h.runtime.prepare(document, h.runtime.revision())).rejects.toThrow(/contradict/);
  });

  it('clears Browser bank identity for unproven typed rows instead of asserting a blue bank', async () => {
    const h = harness();
    Object.assign(h.documents.input.banks.A.slots[0], { type: 'FILTER', value: 50, active: true, preampParameters: { gainPercent: 77 } });
    h.documents.input.banks.A.browserParameters = [{ frequency: 0.4 }, {}, {}, {}];
    (h.sourceDocument.extensions.WEBRC.browserMemory as any).fx.input[0] = { type: 'FILTER', active: true, amount: 50, parameters: { frequency: 0.4 } };
    const document = await h.runtime.capture();
    expect((document.extensions.WEBRC.rc505FxUi as any).banks.input.activeBank).toBeNull();
    expect(h.documents.input.activeBank).toBe('A');
  });

  it('rejects malformed MODE and selected-bank/engine contradictions before preparing audio', async () => {
    const h = harness(), document = await h.runtime.capture();
    (document.extensions.WEBRC.rc505FxUi as any).switches.input.A.mode = 'INVALID';
    await expect(h.runtime.prepare(document, h.runtime.revision())).rejects.toThrow(/switch settings/);
    (document.extensions.WEBRC.rc505FxUi as any).switches.input.A.mode = 'SINGLE';
    (document.extensions.WEBRC.rc505FxUi as any).banks.input.banks.A.slots[0].type = 'DELAY';
    await expect(h.runtime.prepare(document, h.runtime.revision())).rejects.toThrow(/disagrees/);
    expect(h.base.prepare).not.toHaveBeenCalled();
  });

  it('quota-preflights before audio preparation and preserves prior UI/storage', async () => {
    const h = harness(), document = await h.runtime.capture();
    localStorage.setItem('prior', 'retained');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError'); });
    await expect(h.runtime.prepare(document, h.runtime.revision())).rejects.toThrow(/storage/);
    expect(h.base.prepare).not.toHaveBeenCalled(); expect(h.adopts).not.toHaveBeenCalled(); expect(localStorage.getItem('prior')).toBe('retained');
  });

  it('leaves sidecars unchanged when audio candidate fails', async () => {
    const h = harness(), document = await h.runtime.capture();
    const candidate = await h.runtime.prepare(document, h.runtime.revision());
    h.commit.mockRejectedValueOnce(new Error('audio candidate rejected'));
    await expect(candidate.commit()).rejects.toThrow('audio candidate rejected');
    expect(h.adopts).not.toHaveBeenCalled(); expect(localStorage.getItem(fxPresetBankStorageKey('browser', 'input'))).toBeNull();
  });

  it('loads older semantic envelopes while retaining profiles and clearing unknown bank identity', async () => {
    const h = harness(), document = await h.base.capture();
    h.documents.input.activeBank = 'C'; h.documents.input.banks.D.slots[0].type = 'DELAY';
    h.switches().input.D.switchModes.A = 'MOMENT';
    const candidate = await h.runtime.prepare(document, h.runtime.revision());
    await candidate.commit(); await candidate.dispose();
    expect(h.documents.input.activeBank).toBeNull(); expect(h.documents.track.activeBank).toBeNull();
    expect(h.documents.input.banks.D.slots[0].type).toBe('DELAY'); expect(h.switches().input.D.switchModes.A).toBe('MOMENT');
  });

  it('reports postcommit storage failure as committed and adopts without bank confirmation', async () => {
    const h = harness(), document = await h.runtime.capture();
    const candidate = await h.runtime.prepare(document, h.runtime.revision());
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === fxPresetBankStorageKey('browser', 'input')) throw new Error('late storage failure');
      return original.call(this, key, value);
    });
    await expect(candidate.commit()).rejects.toBeInstanceOf(Rc505MemoryCommittedError);
    expect(h.commit).toHaveBeenCalledOnce(); expect(h.adopts).toHaveBeenCalledTimes(2);
    expect(h.adopts.mock.calls.every((call) => call[2].includes('committed'))).toBe(true);
  });

  it('adopts the real switch settings store and signals stale MOMENT hold invalidation without DSP writes', async () => {
    const h = harness();
    const { useRc505FxSwitchSettings } = await import('../../src/composables/useRc505FxSwitchSettings');
    const selected = useRc505FxSwitchSettings('browser', 'input', 'C');
    expect(selected.update({ mode: 'SINGLE', switchModes: { A: 'TOGGLE', B: 'MOMENT', C: 'TOGGLE', D: 'MOMENT' } })).toBe(true);
    const document = await h.runtime.capture();
    selected.update(defaultRc505FxSwitchSettings());
    const adoptionRevision = selected.state.adoptionRevision;
    const candidate = await h.runtime.prepare(document, h.runtime.revision()); await candidate.commit();
    expect(selected.state.settings.mode).toBe('SINGLE'); expect(selected.state.settings.switchModes.B).toBe('MOMENT');
    expect(selected.state.adoptionRevision).toBe(adoptionRevision + 1);
    const before = JSON.stringify(selected.state.settings);
    expect(selected.update({ mode: 'INVALID' } as never)).toBe(false);
    expect(JSON.stringify(selected.state.settings)).toBe(before);
  });
});
