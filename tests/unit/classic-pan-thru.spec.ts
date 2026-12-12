import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { Track } from '../../src/core/types';
import { TrackAudio } from '../../src/audio/TrackAudio';
import { useDevicePanel } from '../../src/composables/useDevicePanel';
import { useDeviceScreenEditor } from '../../src/composables/useDeviceScreenEditor';
import { useRc505Memory } from '../../src/composables/useRc505Memory';
import { defaultRc505Settings, type Rc505Settings } from '../../src/audio/rc505Settings';
import { Transport } from '../../src/core/Transport';
import { usePanelFocus } from '../../src/composables/usePanelFocus';

const fixture = vi.hoisted(() => ({ engine: null as any, controller: null as any }));
vi.mock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: () => fixture.engine } }));
vi.mock('../../src/composables/useFxPanelState', () => ({ useFxPanelState: () => ({}) }));
vi.mock('../../src/composables/useTrackFxTargetState', () => ({ useTrackFxTargetState: () => ({}) }));
vi.mock('../../src/composables/useBrowserTrackFxState', () => ({ useBrowserTrackFxState: () => ({}) }));
vi.mock('../../src/composables/useNativeTrackFxState', () => ({ useNativeTrackFxState: () => ({}) }));
vi.mock('../../src/composables/rhythmUiState', () => ({ useRhythmUiControls: () => ({}), rhythmUiState: {} }));
vi.mock('../../src/composables/deviceTrackControllers', () => ({ getDeviceTrackController: () => fixture.controller ?? new Proxy({}, { get: (_, key) => ({ value: key === 'nativeHqRendererEngines' ? [] : key === 'livePitchMode' ? 'OFF' : key === 'hqWavFormat' ? 'pcm16' : 0 }) }) }));

const scopes: ReturnType<typeof effectScope>[] = [];
const panel = useDevicePanel();
function createEditor(category: string, target: 'track' | 'menu' | 'memory' = 'track', confirm = vi.fn(async () => true)) {
  panel.openPage(target);
  panel.classicDispatch({ type: 'OPEN_EDITOR', target, category });
  const scope = effectScope(); scopes.push(scope);
  return { editor: scope.run(() => useDeviceScreenEditor({ surface: 'classic', confirm }))!, confirm };
}
async function settle() { await nextTick(); await Promise.resolve(); await nextTick(); }

beforeEach(() => {
  fixture.controller = null;
  const track = new Track(1);
  const audio = { track, disposed: false, lastLoopSyncSw: track.loopSyncSw, loopSyncSettingsRevision: 0,
    invalidateQuantizedRecordingStopIfStale: vi.fn(), transport: { masterTrackId: null }, gainNode: { gain: { value: 1 } }, panNode: { pan: { value: 0 } },
    playbackSourceOutput: { gain: { value: 1 } }, historyBusy: false,
    updateSettings() { TrackAudio.prototype.updateSettings.call(this as any); } };
  fixture.engine = { tracks: [audio], monitoringEnabled: false, getMode: () => 'browser',
    getUiStatus: () => ({ ready: true, engineRunning: true }), onStatusChange: () => () => {},
    getTrackCapabilities: () => ({ supportsReverse: true }), getTrackFxApply: () => [],
    getNativeTrackPanStatus: () => null, isNativeTrackPanWritePending: () => false, setNativeTrackPan: vi.fn(async () => undefined),
    getNativeDubModeStatus: () => null,
    setNativeDubMode: vi.fn(async () => undefined),
    getBrowserAutoRecSettings: () => null,
    getBrowserBounceSettings: () => null, getNativeBounceSettings: () => null,
    setMonitoring: vi.fn(async (enabled: boolean) => { fixture.engine.monitoringEnabled = enabled; }),
    getDevices: vi.fn(async () => ({ inputs: [], outputs: [] })) };
});
afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()); panel.goHome(); useRc505Memory().state.busy = false; });

describe('Classic TRACK and PLAY settings', () => {
  let state: Rc505Settings;
  beforeEach(() => {
    state = defaultRc505Settings();
    Object.assign(fixture.engine, {
      getRc505Settings: () => state,
      setRc505Settings: vi.fn(async (next: Rc505Settings) => { state = next; return true; }),
      getRc505MaxRecordSeconds: () => 10 * Transport.getInstance().getMeasureDuration(),
    });
  });
  afterEach(() => { usePanelFocus().setCurrentTrack(1); });

  it('sets the shared FX knob pickup behavior from SETUP K4 without changing the Memory', async () => {
    const { editor } = createEditor('setup', 'menu');
    const knob = () => editor.fields.value[3]!;
    expect(knob().key).toBe('fx-knob-mode');
    expect(knob().value).toBe(0);
    knob().setValue!(1);
    await settle();
    expect(knob().shortValue).toBe('HOOK');
    expect(localStorage.getItem('webrc505_classic_fx_knob_mode')).toBe('HOOK');
    knob().setValue!(0);
    await settle();
    expect(knob().value).toBe(0);
    expect(fixture.engine.setRc505Settings).not.toHaveBeenCalled();
  });

  it.each(['native', 'browser'])('edits track 2 timing, speed and isolated input routes on %s', async mode => {
    fixture.engine.getMode = () => mode;
    fixture.engine.tracks.push({ track: new Track(2), state: 'STOPPED' });
    usePanelFocus().setCurrentTrack(2);
    const { editor } = createEditor('track');
    const edit = (index: number, value: number) => editor.fields.value[index]!.setValue!(value);
    editor.stepPage(1);
    expect(editor.fields.value[0]?.shortValue).toBe('IMME-\nDIATE');
    edit(0, 1); edit(1, 2); await settle();
    expect(state.tracks[1]).toMatchObject({ startMode: 1, stopMode: 2 });
    editor.stepPage(1);
    expect(editor.fields.value.map(f => f.disabled)).toEqual([false, false, false, false]);
    edit(1, 4); edit(3, 1); await settle();
    expect(state.tracks[1]).toMatchObject({ measure: 4, loopMode: 1, loopSync: 0 });
    edit(0, 1); edit(2, 100); await settle();
    expect(editor.fields.value[1]).toMatchObject({ disabled: false, shortValue: '4', max: 10 });
    edit(1, -3); edit(3, 2); await settle();
    expect(state.tracks[1]).toMatchObject({ playMode: 1, measure: -5, loopMode: 2, loopSync: 1 });
    expect(editor.fields.value[1]?.shortValue).toBe('1/16');
    edit(1, 10); await settle();
    expect(state.tracks[1]?.measure).toBe(10);
    editor.stepPage(1);
    edit(1, 1); await settle();
    expect(state.tracks[1]).toMatchObject({ tempoMode: 1, tempoSync: 0 });
    edit(0, 100); await settle();
    edit(1, 1); edit(2, 2); await settle();
    expect(state.tracks[1]).toMatchObject({ tempoMode: 1, tempoSync: 1, speed: 2 });
    editor.stepPage(1);
    expect(editor.fields.value.map(f => f.label)).toEqual(['INPUT MIX', 'RHYTHM']);
    edit(0, 0); edit(1, 100); await settle();
    expect(state.tracks[1]?.inputMask).toBe(64);
    expect(state.tracks[0]).toEqual(defaultRc505Settings().tracks[0]);
  });

  it('keeps ALL START and ALL STOP independent and applies note fades and loop length', async () => {
    const { editor } = createEditor('play', 'memory');
    const edit = (index: number, value: number) => editor.fields.value[index]!.setValue!(value);
    expect(editor.fields.value[2]?.options?.map(o => o.value).slice(0, 5)).toEqual([-5, -4, -3, -2, 1]);
    edit(0, 2); edit(2, -2); edit(3, 64); await settle();
    expect(state).toMatchObject({ singleChange: 2, fadeIn: -2, fadeOut: 64 });
    editor.stepPage(1);
    expect(editor.fields.value).toHaveLength(10);
    edit(0, 0); edit(2, 0); edit(9, 0); await settle();
    expect(state).toMatchObject({ allStart: 26, allStop: 15 });
    editor.stepPage(1);
    edit(0, 25362); edit(2, 1); await settle();
    edit(1, 1); await settle();
    expect(state).toMatchObject({ loopLength: 25362, speedChange: 1, syncAdjust: 1 });
    expect(editor.fields.value[2]?.reason).toContain('IMMEDIATE');
  });

  it('shows pending playback without treating it as already playing', async () => {
    fixture.engine.tracks[0].wasmOperation = { operationStatus: 'scheduled', pendingFrame: 288000 };
    const { editor } = createEditor('track');
    editor.stepPage(1); editor.stepPage(1); await settle();
    expect(editor.status.value).toContain('SCHEDULED · FRAME 288000');
    expect(editor.fields.value.every(f => f.disabled)).toBe(true);
    expect(editor.fields.value[2]).toMatchObject({ disabled: true });
    expect(editor.fields.value[2]?.reason).toContain('pending transition');
  });

  it('cancels queued targets on Memory change and rejects stale fields from a different runtime', async () => {
    const { editor } = createEditor('track');
    editor.stepPage(1);
    const start = editor.fields.value[0]!;
    start.setValue!(1);
    useRc505Memory().state.busy = true;
    await settle();
    useRc505Memory().state.busy = false;
    const stop = editor.fields.value[1]!;
    fixture.engine.getMode = () => 'native';
    stop.setValue!(2);
    await settle();
    expect(fixture.engine.setRc505Settings).not.toHaveBeenCalled();
  });

  it('routes Browser 1SHOT and DUB MODE to the worklet adapter', async () => {
    fixture.engine.tracks[0].state = 'STOPPED';
    const update = fixture.engine.tracks[0].setWasmTrackMode = vi.fn(async () => {});
    const { editor } = createEditor('track');
    editor.fields.value[1]!.setValue!(100); await settle();
    editor.stepPage(1);
    editor.fields.value[2]!.setValue!(2); await settle();
    expect(update.mock.calls).toEqual([[{ oneShot: 'ON' }], [{ dubMode: 'REPLACE2' }]]);
  });

  it('coalesces unsent dial edits against the next confirmed state and rolls back rejection', async () => {
    let ack!: () => void;
    fixture.engine.setRc505Settings.mockImplementationOnce(async (next: Rc505Settings) => {
      await new Promise<void>(resolve => { ack = resolve; });
      state = next;
      state.tracks[4]!.speed = 2;
      return true;
    });
    const { editor } = createEditor('play', 'memory');
    const edit = (index: number, value: number) => editor.fields.value[index]!.setValue!(value);
    edit(2, 5); await settle();
    edit(2, 20); edit(2, 10); edit(3, 6); await settle();
    expect(editor.fields.value[2]).toMatchObject({ encoderValue: 10, value: 2 });
    expect(fixture.engine.setRc505Settings).toHaveBeenCalledOnce();
    ack(); await settle(); await settle();
    expect(state).toMatchObject({ fadeIn: 10, fadeOut: 6 });
    expect(state.tracks[4]?.speed).toBe(2);
    expect(fixture.engine.setRc505Settings).toHaveBeenCalledTimes(2);
    fixture.engine.setRc505Settings.mockResolvedValueOnce(false);
    edit(2, 8); await settle(); await settle();
    expect(editor.fields.value[2]?.shortValue).toBe('10MEAS');
    expect(editor.status.value).toContain('rejected');
  });
});

describe('continuous Native LCD dials', () => {
  function delayedPan() {
    let done!: () => void;
    let reject!: (error: Error) => void;
    const pan = { applied: 0, requested: 0, appliedRevision: 7, requestedRevision: 7, hostIncarnationId: 'a'.repeat(32) };
    Object.assign(fixture.engine, {
      getMode: () => 'native',
      getNativeTrackPanStatus: () => ({ ...pan }),
      isNativeTrackPanWritePending: () => pan.appliedRevision !== pan.requestedRevision,
      setNativeTrackPan: vi.fn((_track, value) => new Promise<void>((resolve, fail) => {
        pan.requestedRevision++; pan.requested = value;
        done = () => { pan.appliedRevision = pan.requestedRevision; pan.applied = value; resolve(); };
        reject = fail;
      })),
    });
    const { editor } = createEditor('track');
    return { editor, pan, field: () => editor.fields.value.find(item => item.key === 'track-pan')!,
      finish: () => done(), fail: () => reject(new Error('PAN outcome unknown')) };
  }

  it('coalesces PAN deltas and submits the latest target with the confirmed revision', async () => {
    const { field, finish, pan } = delayedPan();
    field().setValue!(1);
    expect(field().disabled).toBe(false); expect(field().value).toBe(0);
    field().setValue!(field().encoderValue! + 1);
    field().setValue!(field().encoderValue! + 8);
    expect(fixture.engine.setNativeTrackPan).toHaveBeenCalledTimes(1);
    expect(field().encoderValue).toBe(10);
    finish(); await settle();
    expect(fixture.engine.setNativeTrackPan).toHaveBeenLastCalledWith(1, 10, { hostIncarnationId: pan.hostIncarnationId, expectedRevision: 8 });
    finish(); await settle();
    expect(field().value).toBe(10); expect(field().encoderValue).toBeUndefined();
  });

  it.each(['page', 'memory', 'backend', 'error'])('drops unsent PAN after %s change or failure', async reason => {
    const { field, finish, fail, editor } = delayedPan();
    field().setValue!(1); field().setValue!(9);
    if (reason === 'page') editor.stepPage(1);
    if (reason === 'memory') useRc505Memory().state.busy = true;
    if (reason === 'backend') fixture.engine.getMode = () => 'browser';
    if (reason === 'error') fail(); else finish();
    await settle(); await settle();
    expect(fixture.engine.setNativeTrackPan).toHaveBeenCalledOnce();
    if (reason === 'error') expect(editor.status.value).toContain('PAN outcome unknown');
  });

  it('allows DUB MODE to advance a second time before its first ACK', async () => {
    let finish!: () => void;
    const dub = { applied: 'OVERDUB', requestedRevision: 0, appliedRevision: 0 };
    Object.assign(fixture.engine, {
      getMode: () => 'native', getNativeDubModeStatus: () => dub,
      setNativeDubMode: vi.fn((_id, mode) => new Promise<void>(resolve => {
        dub.requestedRevision++;
        finish = () => { dub.appliedRevision++; dub.applied = mode; resolve(); };
      })),
    });
    const { editor } = createEditor('track');
    editor.stepPage(1);
    const field = () => editor.fields.value.find(item => item.key === 'track-dub-mode')!;
    field().setValue!(1);
    expect(field().disabled).toBe(false); expect(field().value).toBe(0);
    field().setValue!(field().encoderValue! + 1);
    finish(); await settle();
    expect(fixture.engine.setNativeDubMode).toHaveBeenLastCalledWith(1, 'REPLACE2');
    finish(); await settle();
    expect(field().value).toBe(2);
  });

  it('keeps AUTO REC SENS editable while its own ACK is pending and preserves SW', async () => {
    let finish!: () => void;
    let pending = false;
    const settings = { enabled: true, sensitivity: 50 };
    Object.assign(fixture.engine, {
      getMode: () => 'native', getBrowserAutoRecSettings: () => ({ ...settings }),
      isNativeAutoRecSettingsPending: () => pending,
      setBrowserAutoRecSettings: vi.fn(value => new Promise<void>(resolve => {
        pending = true;
        finish = () => { pending = false; Object.assign(settings, value); resolve(); };
      })),
    });
    const { editor } = createEditor('recording', 'memory');
    const field = () => editor.fields.value.find(item => item.key === 'auto-rec-sens')!;
    field().setValue!(51);
    expect(field().disabled).toBe(false); expect(field().value).toBe(50);
    expect(editor.fields.value.find(item => item.key === 'auto-rec-sw')?.disabled).toBe(true);
    field().setValue!(field().encoderValue! + 6); field().setValue!(68);
    expect(fixture.engine.setBrowserAutoRecSettings).toHaveBeenCalledOnce();
    finish(); await settle();
    expect(fixture.engine.setBrowserAutoRecSettings).toHaveBeenLastCalledWith({ enabled: true, sensitivity: 68 });
    finish(); await settle();
    expect(field().value).toBe(68);
  });
});

describe('Classic existing audio controls', () => {
  it('keeps Native level editable during delayed acknowledgement and advances from the target', async () => {
    const confirmed = ref(100), target = ref(100), pending = ref(false);
    const writes: number[] = [];
    const controller = { playLevel: confirmed, levelTarget: target, levelWritePending: pending,
      levelControlEnabled: ref(true), trackLevelUnavailableReason: ref(''),
      handleLevelChange: (value: number) => { writes.push(value); target.value = value; pending.value = true; } };
    fixture.controller = new Proxy(controller, { get: (object, key) => key in object ? object[key as keyof typeof controller] : { value: key === 'nativeHqRendererEngines' ? [] : 0 } });
    const { editor } = createEditor('track');
    let field = editor.fields.value.find(item => item.key === 'track-level')!;
    field.setValue!(101); await settle();
    field = editor.fields.value.find(item => item.key === 'track-level')!;
    expect(field.disabled).toBe(false); expect(field.value).toBe(100); expect(field.encoderValue).toBe(101);
    field.setValue!(field.encoderValue! + 1); await settle();
    expect(writes).toEqual([101, 102]); expect(confirmed.value).toBe(100); expect(target.value).toBe(102);
    confirmed.value = 102; pending.value = false; await settle();
    expect(editor.fields.value.find(item => item.key === 'track-level')!.value).toBe(102);
  });

  it('blocks stale LCD edit callbacks while Memory is publishing and restores editing afterwards', async () => {
    const { editor } = createEditor('track');
    const stalePan = editor.fields.value.find(field => field.key === 'track-pan')!;
    useRc505Memory().state.busy = true;
    expect(editor.fields.value.every(field => field.disabled)).toBe(true);
    stalePan.setValue!(50); await settle();
    expect(fixture.engine.tracks[0].track.pan).toBe('CENTER');
    useRc505Memory().state.busy = false;
    editor.fields.value.find(field => field.key === 'track-pan')!.setValue!(-10); await settle();
    expect(fixture.engine.tracks[0].track.pan).toBe('L10');
  });
  it('binds official L50–CENTER–R50 PAN to the real Browser panner update', async () => {
    const { editor } = createEditor('track');
    expect(editor.fields.value.map(field => field.key)).toEqual(['track-reverse', 'track-one-shot', 'track-pan', 'track-level']);
    for (const [value, text, dsp] of [[-50, 'L50', -1], [0, 'CENTER', 0], [50, 'R50', 1]] as const) {
      const field = editor.fields.value.find(field => field.key === 'track-pan')!;
      expect([field.min, field.max, field.step]).toEqual([-50, 50, 1]);
      field.setValue!(value); await settle();
      expect(fixture.engine.tracks[0].track.pan).toBe(text);
      expect(fixture.engine.tracks[0].panNode.pan.value).toBe(dsp);
      expect(editor.fields.value.find(field => field.key === 'track-pan')!.format!(value)).toBe(text);
    }
  });
  it('binds per-track DUB MODE options to the authored track setting on the Classic LCD', async () => {
    const { editor } = createEditor('track');
    editor.stepPage(1);
    const field = editor.fields.value.find(item => item.key === 'track-dub-mode')!;
    expect(field.label).toBe('DUB MODE');
    expect(field.options?.map(option => option.label)).toEqual(['OVERDUB', 'REPLACE1', 'REPLACE2']);
    expect(field.value).toBe(0);
    await field.setValue!(2); await settle();
    expect(fixture.engine.tracks[0].track.dubMode).toBe('REPLACE2');
    expect(editor.fields.value.find(item => item.key === 'track-dub-mode')?.value).toBe(2);
    fixture.engine.tracks[0].historyBusy = true;
    await field.setValue!(0); await settle();
    expect(fixture.engine.tracks[0].track.dubMode).toBe('REPLACE2');
  });
  it('shows Native DUB MODE from applied host readback while a different request is pending', () => {
    fixture.engine.getMode = () => 'native';
    fixture.engine.getNativeDubModeStatus = () => ({ applied: 'REPLACE2', requested: 'REPLACE1', requestedRevision: 2, appliedRevision: 1 });
    const { editor } = createEditor('track');
    editor.stepPage(1);
    const field = editor.fields.value.find(item => item.key === 'track-dub-mode')!;
    expect(field.value).toBe(2); // Track proxy remains its OVERDUB display default.
    expect(field.disabled).toBe(true);
    expect(field.reason).toContain('callback acknowledgement');
  });
  it('does not present a stale proxy PAN as confirmed on an older Native host', () => {
    fixture.engine.getMode = () => 'native';
    fixture.engine.tracks[0].track.pan = 35;
    const { editor } = createEditor('track');
    const field = editor.fields.value.find(field => field.key === 'track-pan')!;
    expect(field.disabled).toBe(true); expect(field.value).toBe(0);
    expect(field.format!(0)).toBe('UNAVAILABLE'); expect(field.reason).toContain('Native PAN readback unavailable');
    field.setValue!(50); expect(fixture.engine.tracks[0].track.pan).toBe('R35');
  });
  it('rejects a stale PAN field after switching audio modes', async () => {
    const { editor } = createEditor('track');
    const oldField = editor.fields.value.find(field => field.key === 'track-pan')!;
    fixture.engine.getMode = () => 'native';
    await oldField.setValue!(35); await settle();
    expect(fixture.engine.tracks[0].track.pan).toBe('CENTER');
    expect(fixture.engine.setNativeTrackPan).not.toHaveBeenCalled();
    expect(editor.status.value).toContain('audio mode changed');
  });
  it('uses acknowledged Native PAN and sends the selected track to the provider', async () => {
    fixture.engine.getMode = () => 'native';
    fixture.engine.getNativeTrackPanStatus = () => ({ applied: -12, requested: -12, requestedRevision: 1, appliedRevision: 1, law: 'webaudio-stereo-v1', hostIncarnationId: 'a'.repeat(32) });
    const { editor } = createEditor('track');
    const field = editor.fields.value.find(field => field.key === 'track-pan')!;
    expect(field.disabled).toBe(false); expect(field.value).toBe(-12);
    await field.setValue!(50); await settle();
    expect(fixture.engine.setNativeTrackPan).toHaveBeenCalledWith(1, 50, { hostIncarnationId: 'a'.repeat(32), expectedRevision: 1 });
    expect(fixture.engine.tracks[0].track.pan).toBe('CENTER');
  });
  it('disables Native PAN while Native audio is stopped', () => {
    fixture.engine.getMode = () => 'native';
    fixture.engine.getUiStatus = () => ({ ready: false, engineRunning: false });
    fixture.engine.getNativeTrackPanStatus = () => ({ applied: 0, requested: 0, requestedRevision: 0, appliedRevision: 0, law: 'webaudio-stereo-v1', hostIncarnationId: 'a'.repeat(32) });
    const { editor } = createEditor('track');
    const field = editor.fields.value.find(field => field.key === 'track-pan')!;
    expect(field.disabled).toBe(true); expect(field.reason).toContain('Start Native audio');
  });
  it('displays applied PAN while the callback is pending', () => {
    fixture.engine.getMode = () => 'native';
    fixture.engine.getNativeTrackPanStatus = () => ({ applied: -12, requested: 30, requestedRevision: 2, appliedRevision: 1, law: 'webaudio-stereo-v1', hostIncarnationId: 'a'.repeat(32) });
    fixture.engine.isNativeTrackPanWritePending = () => true;
    const { editor } = createEditor('track');
    const field = editor.fields.value.find(field => field.key === 'track-pan')!;
    expect(field.value).toBe(-12); expect(field.disabled).toBe(true);
  });
  it('keeps master controls ordered and sends the correct processor index', async () => {
    const values = Array(17).fill(0);
    fixture.engine.getPanelValues = () => values;
    fixture.engine.setPanelValue = vi.fn(async (index: number, value: number) => { values[index] = value; });
    const { editor } = createEditor('output', 'menu');
    editor.fields.value[3]!.activate!(); await settle();
    expect(editor.fields.value.map(field => field.label)).toEqual(['COMP', 'REVERB', 'INSERT']);
    await editor.fields.value[1]!.setValue!(35); await settle();
    expect(fixture.engine.setPanelValue).toHaveBeenCalledWith(15, 35);
    expect(editor.fields.value[1]!.value).toBe(35);
  });
  it('places global INPUT THRU under OUTPUT / ROUTING / INPUT/RHYTHM and retains confirmation', async () => {
    const { editor, confirm } = createEditor('output', 'menu');
    expect(editor.fields.value.map(field => field.label)).toEqual(['SETUP', 'ROUTING', 'EQ', 'MASTER FX']);
    expect(editor.fields.value[0]!.disabled).toBe(true);
    editor.fields.value[1]!.activate!(); await settle();
    expect(editor.pageTitle.value).toBe('OUTPUT / ROUTING');
    expect(editor.fields.value.map(field => field.label)).toEqual(['TRACK', 'INPUT/RHYTHM', 'PHONES OUT']);
    expect(editor.fields.value[0]!.disabled).toBe(true);
    expect(editor.fields.value[2]!.disabled).toBe(true);
    editor.fields.value[1]!.activate!(); await settle();
    expect(editor.pageTitle.value).toBe('ROUTING / INPUT/RHYTHM');
    expect(editor.fields.value.map(field => field.label)).toEqual(['MAIN', 'SUB1', 'SUB2']);
    editor.stepPage(1); await settle();
    expect(editor.fields.value.map(field => field.key)).toEqual(['output-phones-rhythm', 'output-rhythm-out', 'output-input-thru']);
    expect(editor.status.value).toContain('PARTIAL SOFTWARE ROUTE');
    editor.fields.value[2]!.setValue!(100); await settle(); await settle();
    expect(confirm).toHaveBeenCalledOnce(); expect(fixture.engine.setMonitoring).toHaveBeenCalledWith(true);
    expect(editor.fields.value[2]!.value).toBe(100);
    expect(editor.fields.value[1]!.disabled).toBe(true);
  });
  it('does not enable monitoring after canceled confirmation and surfaces provider errors', async () => {
    const { editor } = createEditor('output-input-rhythm', 'menu', vi.fn(async () => false));
    editor.stepPage(1); await settle();
    editor.fields.value[2]!.setValue!(100); await settle();
    expect(fixture.engine.setMonitoring).not.toHaveBeenCalled();
    fixture.engine.setMonitoring.mockRejectedValueOnce(new Error('monitor rejected'));
    editor.fields.value[2]!.setValue!(0); await settle(); await settle();
    expect(editor.status.value).toBe('monitor rejected');
    expect(editor.fields.value[2]!.value).toBe(0);
  });
  it('disables unsupported Native QUANTIZE and surfaces rejected REC ACTION writes', async () => {
    fixture.engine.getMode = () => 'native';
    fixture.engine.getRecordPlaySettings = vi.fn(() => ({ available: true, recActionAvailable: true,
      quantizeAvailable: false, reason: 'Native recording quantization is unavailable.',
      recAction: 'REC->PLAY', quantize: null, autoRecAvailable: false, bounceAvailable: false }));
    fixture.engine.setRecordPlaySettings = vi.fn(async () => { throw new Error('REC ACTION write rejected'); });
    const { editor } = createEditor('recording', 'memory');
    const recAction = editor.fields.value.find(field => field.key === 'rec-action')!;
    const quantize = editor.fields.value.find(field => field.key === 'record-quantize')!;
    expect(recAction.disabled).toBe(false);
    expect(quantize.disabled).toBe(true);
    expect(quantize.reason).toContain('quantization is unavailable');

    await recAction.setValue!(0);
    await settle(); await settle();
    expect(fixture.engine.setRecordPlaySettings).toHaveBeenCalledWith({ recAction: 'REC->DUB' });
    expect(editor.status.value).toBe('REC ACTION write rejected');
  });
  it('keeps Browser QUANTIZE available when the Browser provider reports availability only', () => {
    fixture.engine.getRecordPlaySettings = vi.fn(() => ({ available: true, reason: '', recAction: 'REC->PLAY',
      quantize: 'MEASURE', autoRecAvailable: false, bounceAvailable: false }));
    const { editor } = createEditor('recording', 'memory');
    expect(editor.fields.value.find(field => field.key === 'record-quantize')?.disabled).toBe(false);
  });
  it('binds Browser Bounce switches to the selected source and destination and keeps Native unavailable without a provider', async () => {
    let bounce = { bounceSw: false, bounceIn: [false, false, false, false, false], bounceTrack: [false, false, false, false, false] };
    fixture.engine.getBrowserBounceSettings = () => ({ ...bounce, bounceIn: [...bounce.bounceIn], bounceTrack: [...bounce.bounceTrack] });
    fixture.engine.setBrowserBounceSettings = vi.fn((value) => { bounce = value; });
    fixture.engine.getRecordPlaySettings = () => ({ available: true, reason: '', recAction: 'REC->PLAY', quantize: 'OFF', autoRecAvailable: false, bounceAvailable: true });
    const recording = createEditor('recording', 'memory').editor;
    recording.stepPage(1); await settle();
    recording.fields.value.find(field => field.key === 'bounce-sw')!.setValue!(100);
    await settle(); await settle();
    expect(bounce.bounceSw).toBe(true);
    recording.fields.value.find(field => field.key === 'bounce-track-2')!.setValue!(100);
    await settle(); await settle();
    expect(bounce.bounceTrack).toEqual([false, true, false, false, false]);
    panel.goHome();
    const track = createEditor('track').editor;
    track.stepPage(1); track.stepPage(1); track.stepPage(1); await settle();
    track.fields.value.find(field => field.key === 'track-bounce-in')!.setValue!(100);
    await settle(); await settle();
    expect(bounce.bounceIn).toEqual([true, false, false, false, false]);
    fixture.engine.getMode = () => 'native';
    fixture.engine.getBrowserBounceSettings = () => null;
    panel.goHome();
    const native = createEditor('recording', 'memory').editor;
    native.stepPage(1); await settle();
    expect(native.fields.value.find(field => field.key === 'bounce')?.disabled).toBe(true);
  });
  it('exposes 1SHOT on the selected Browser track and blocks changes while playing', async () => {
    fixture.engine.tracks[0].state = 'STOPPED';
    const { editor } = createEditor('track');
    const oneShot = editor.fields.value.find(field => field.key === 'track-one-shot')!;
    expect(oneShot.disabled).toBe(false);
    oneShot.setValue!(100); await settle(); await settle();
    expect(fixture.engine.tracks[0].track.oneShot).toBe('ON');
    fixture.engine.tracks[0].state = 'PLAYING';
    oneShot.setValue!(0); await settle(); await settle();
    expect(fixture.engine.tracks[0].track.oneShot).toBe('ON');
    expect(editor.status.value).toContain('Stop the track');
  });
  it('edits LOOP SYNC for the selected Browser track and rejects edits during recording', async () => {
    const { editor } = createEditor('track');
    editor.stepPage(1); editor.stepPage(1); await settle();
    const sync = editor.fields.value.find(field => field.key === 'track-loop-sync')!;
    expect(sync.disabled).toBe(false);
    sync.setValue!(100); await settle(); await settle();
    expect(fixture.engine.tracks[0].track.loopSyncSw).toBe('ON');
    fixture.engine.tracks[0].state = 'RECORDING';
    sync.setValue!(0); await settle(); await settle();
    expect(fixture.engine.tracks[0].track.loopSyncSw).toBe('ON');
    expect(editor.status.value).toContain('Finish recording');
  });
});
