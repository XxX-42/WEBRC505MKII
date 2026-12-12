import { describe, expect, it, vi } from 'vitest';
import { NativeAudioEngine } from '../../src/audio/NativeAudioEngine';
import type { NativeBridgeClient, NativeCatalogSlotConfig, NativeStatus } from '../../src/audio/NativeBridgeClient';
import { renderedCatalogWrite } from '../helpers/nativeCatalogReadback';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const controls = (id: string, minimum: number, maximum: number, defaultValue: number) =>
  ({ id, minimum, maximum, defaultValue, smoothingMs: 0, discrete: false, label: id });

function setup(path: 'input' | 'track') {
  const engine = new (NativeAudioEngine as unknown as { new(): NativeAudioEngine })();
  const internal = engine as unknown as {
    bridge: NativeBridgeClient; applyStatus(status: NativeStatus): void; hydrateNativeCatalogFromStatus(status: NativeStatus): void;
    pollHandle: number | null; pollStatus(handle: number): Promise<void>;
  };
  const bank = (['A', 'B', 'C', 'D'] as const).map(slot =>
    renderedCatalogWrite({ path, slot, effectId: 'pitch_bend', bypassed: false, parameters: { official_bend: 50, range: 12 } }));
  const available = [
    ['pitch_bend', [controls('official_bend', 0, 100, 50)]],
    ['reverse_reverb', [controls('official_time', 0.1, 10, 3), controls('official_pre_delay', 0, 500, 500),
      controls('official_gate_time', 0.1, 1, 0.5)]],
    ['phaser', [controls('official_depth', 0, 100, 50)]],
  ] as const;
  const status = (): NativeStatus => structuredClone({
    ok: true, engineRunning: true, state: 'Empty', nativeTracks: [], nativeFx: {
      catalogGraphAvailable: true, parameterSchemaVersion: 1, catalogParameterReplacement: true,
      liveSharedCatalogReplacement: true, implementedCatalogEffects: available.map(([id]) => id),
      catalogEffectAvailability: available.map(([effectId, officialParameters]) => ({
        effectId, input: true, track: true, parameters: [], legacyParameterAliases: [], officialParameters,
      })),
      [path === 'input' ? 'inputCatalogSlots' : 'catalogSlots']: bank,
    },
  }) as unknown as NativeStatus;
  internal.applyStatus(status());
  internal.hydrateNativeCatalogFromStatus(status());
  const write = vi.spyOn(internal.bridge, 'setCatalogSlot').mockImplementation(async (config: NativeCatalogSlotConfig) => {
    const previous = bank.find(item => item.slot === config.slot)!;
    const next = renderedCatalogWrite(config, previous);
    delete next.parameters!.official_bpm;
    delete next.parameters!.official_quarter_notes_per_measure;
    Object.assign(previous, next, { appliedRevision: previous.appliedRevision, appliedBypassed: previous.appliedBypassed });
    return status();
  });
  function render(index = 0) {
    bank[index]!.appliedRevision = bank[index]!.requestedRevision;
    bank[index]!.appliedBypassed = bank[index]!.bypassed;
    internal.applyStatus(status());
  }
  return { engine, internal, write, render, status };
}

describe.each(['input', 'track'] as const)('Native continuous %s FX controls', path => {
  it('accepts a drag during a bypass ACK and rejects a late pre-render poll', async () => {
    const { engine, internal, status, render, write } = setup(path);
    engine.setFxActive(path, 0, false);
    await settle();
    expect(engine.getCatalogFxSlotStatus(path, 0)).toMatchObject({
      appliedBypassed: false, pendingApply: true, bypassOnlyPending: true,
    });
    const late = status();
    internal.pollHandle = 7;
    vi.spyOn(internal.bridge, 'getStatus').mockResolvedValueOnce(late);
    const read = internal.pollStatus(7);
    render();
    await read;
    internal.pollHandle = null;
    expect(engine.getCatalogFxSlotStatus(path, 0)).toMatchObject({
      appliedBypassed: true, acknowledged: true, pendingApply: false,
    });
    internal.applyStatus(status());
    engine.setFxActive(path, 0, true);
    await settle();
    expect(engine.getCatalogFxSlotStatus(path, 0).bypassOnlyPending).toBe(true);
    for (const official_bend of [51, 62, 73]) {
      engine.setCatalogFxParameters(path, 0, { official_bend, range: 12 });
      await settle();
    }
    expect(write).toHaveBeenCalledTimes(2);
    render();
    await settle();
    expect(write).toHaveBeenCalledTimes(3);
    render();
    expect(engine.getCatalogFxSlotStatus(path, 0)).toMatchObject({
      appliedBypassed: false, acknowledged: true, pendingApply: false, acknowledgedParameters: { official_bend: 73 },
    });
  });

  it('prevents overlapping polls and recovers a missed bypass ACK without replay', async () => {
    const { engine, internal, status, render, write } = setup(path);
    let fail!: (reason: Error) => void;
    const pending = new Promise<NativeStatus>((_, reject) => { fail = reject; });
    const get = vi.spyOn(internal.bridge, 'getStatus').mockReturnValueOnce(pending).mockImplementation(async () => status());
    internal.pollHandle = 7;
    engine.setFxActive(path, 0, false);
    await settle();
    await internal.pollStatus(7);
    expect(get).toHaveBeenCalledTimes(1);
    fail(new Error('status delayed'));
    await settle();
    expect(engine.getUiStatus().engineRunning).toBe(true);
    render();
    await internal.pollStatus(7);
    expect(get).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(1);
    expect(engine.getCatalogFxSlotStatus(path, 0)).toMatchObject({ appliedBypassed: true, acknowledged: true, pendingApply: false });
  });

  it('coalesces a drag while awaiting render and retains other named controls', async () => {
    const { engine, internal, write, render, status } = setup(path);
    const edit = (official_bend: number) => engine.setCatalogFxParameters(path, 0,
      engine.getCatalogFxParameterSnapshot(path, 0, 0, { official_bend })!);
    const oldPoll = status();
    edit(51);
    await settle();
    for (const target of [55, 58, 70, 62]) {
      edit(target);
      await settle();
      if (target === 55) internal.applyStatus(oldPoll);
    }
    internal.applyStatus(status());
    expect(write).toHaveBeenCalledTimes(1);
    expect(engine.getCatalogFxSlotStatus(path, 0)).toMatchObject({
      acknowledged: false, requestedParameters: { official_bend: 62, range: 12 },
    });
    render();
    await settle();
    expect(write.mock.calls.map(([config]) => config.parameters?.official_bend)).toEqual([51, 62]);
    render();
    expect(engine.getCatalogFxSlotStatus(path, 0)).toMatchObject({
      acknowledged: true, acknowledgedParameters: { official_bend: 62, range: 12 }, appliedBypassed: false,
    });
  });

  it('waits for the adjacent slot to render before changing type and accepts the first REV RVB edit', async () => {
    const { engine, write, render } = setup(path);
    engine.setCatalogFxParameters(path, 1, { official_bend: 84, range: 12 });
    await settle();
    engine.setFxType(path, 0, 'PHASER');
    await settle();
    engine.setFxType(path, 0, 'REVERSE REVERB (EXPERIMENTAL)');
    const snapshot = engine.getCatalogFxParameterSnapshot(path, 0, 0,
      { official_time: 3.3, official_pre_delay: 480, official_gate_time: 0.6 })!;
    expect(snapshot).not.toHaveProperty('official_bpm');
    engine.setCatalogFxParameters(path, 0, snapshot);
    await settle();
    expect(write).toHaveBeenCalledTimes(1);
    render(1);
    await settle();
    expect(write.mock.calls.map(([config]) => config.effectId)).toEqual(['pitch_bend', 'reverse_reverb']);
    expect(write.mock.calls[1]![0].parameters).toMatchObject({ official_bpm: expect.any(Number),
      official_time: 3.3, official_pre_delay: 480, official_gate_time: 0.6 });
    render();
    expect(engine.getCatalogFxSlotStatus(path, 0)).toMatchObject({
      acknowledged: true, acknowledgedEffectId: 'reverse_reverb', appliedBypassed: false,
    });
  });
});
