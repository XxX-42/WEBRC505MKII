import { expect, test } from '@playwright/test';
import { startJsCapture } from './jsCaptureFixture';

test('real Browser Memory stages FX and jointly acknowledged gates before replacing five PCM loops', async ({ page }) => {
  await startJsCapture(page);
  const result = await page.evaluate(async () => {
    const load = (path: string) => (new Function('path', 'return import(path)') as (path: string) => Promise<any>)(path);
    const { engine: facade, TrackAudio, transport } = window.__rc505JsCapture;
    const engine = (facade.tracks[0] as any).engine;
    const runtime = engine.createRc505MemoryRuntime();
    const tracks = engine.tracks.slice();
    const seed = (base: number) => {
      const buffers = tracks.map((_: unknown, index: number) => {
        const buffer = engine.context.createBuffer(2, 4096 + index, engine.context.sampleRate);
        buffer.getChannelData(0).fill(base + index / 10); buffer.getChannelData(1).fill(-base - index / 10); return buffer;
      });
      const result = TrackAudio.restoreProjectBuffersAtomically(tracks, buffers);
      if (!result.ok) throw new Error(result.reason);
    };
    seed(0.1);
    engine.tracks[0].track.playLevel = 73;
    engine.setFxType('input', 0, 'FILTER'); engine.setFxNamedParameters('input', 0, { frequency: 0.4, resonance: 0.2 }); engine.setFxActive('input', 0, true);
    engine.setTrackFxType(2, 0, 'DSP LPF'); engine.setTrackFxNamedParameters(2, 0, { cutoffHz: 700, q: 0.8, mix: 0.75 }); engine.setTrackFxActive(2, 0, true);
    const deadline = performance.now() + 12000;
    while (!runtime.canSwitch().allowed || !engine.getTrackFxApply(1)[0].available) {
      if (performance.now() > deadline) throw new Error(runtime.canSwitch().reason || engine.getTrackFxApply(1)[0].error);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // Publish a non-default clock to the source FX, as Memory does on recall.
    // Before the first clock event, fresh 4/4 slots omit quarterNotesPerMeasure.
    transport.setBpm(117);
    await engine.setTrackFxApply(1, false);
    const document = await runtime.capture();
    const savedFx = structuredClone(engine.captureMemoryConfiguration().fx);
    await engine.setTrackFxApply(1, true);
    seed(0.7); engine.tracks[0].track.playLevel = 18;
    const before = runtime.revision();
    const prepared = await runtime.prepare(document, before);
    const preparationUntouched = runtime.revision() === before && engine.getTrackFxApply(1)[0].applied === true
      && tracks[0].getProjectPcmSnapshot().channelData[0][0] === Math.fround(0.7);
    await prepared.commit(); await prepared.dispose();
    const panelModule = await load('/src/composables/useFxPanelState.ts');
    const privateModule = await load('/src/composables/useBrowserTrackFxState.ts');
    const beforeHydration = runtime.revision();
    await panelModule.adoptCommittedBrowserFxState(engine.captureMemoryConfiguration());
    const hydrationDidNotWrite = beforeHydration === runtime.revision();
    const sharedUi = panelModule.useFxPanelState('input');
    const privateUi = privateModule.useBrowserTrackFxState();
    privateUi.selectTarget(2);
    const hydratedUi = { sharedType: sharedUi.slots.value[0].type, sharedActive: sharedUi.slots.value[0].active,
      privateType: privateUi.slots.value[0].type, privateCutoff: privateUi.slots.value[0].namedParameters.cutoffHz };
    const recalledFx = structuredClone(engine.captureMemoryConfiguration().fx);
    sharedUi.slots.value[0].namedParametersByType.FILTER.frequency = 0.55;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const afterParameterEdit = engine.captureMemoryConfiguration();
    return {
      preparationUntouched,
      identitiesRetained: tracks.every((track: unknown, index: number) => engine.tracks[index] === track),
      pcm: tracks.map((track: any) => track.getProjectPcmSnapshot().channelData[0][0]),
      level: tracks[0].track.playLevel,
      gate: engine.getTrackFxApply(1)[0],
      savedFx, recalledFx, hydrationDidNotWrite, hydratedUi,
      editedParameters: afterParameterEdit.fx.input[0].parameters,
      privateCutoffAfterEdit: afterParameterEdit.fx.privateTracks[1][0].parameters.cutoffHz,
      noOldUndo: tracks.every((track: any) => !track.canUndo && !track.canRedo),
      contextState: engine.context.state,
    };
  });
  expect(result.preparationUntouched).toBe(true);
  expect(result.identitiesRetained).toBe(true);
  expect(result.pcm).toEqual([0.1, 0.2, 0.3, 0.4, 0.5].map(Math.fround));
  expect(result.level).toBe(73); expect(result.gate.applied).toBe(false);
  expect(result.gate.inputAppliedRevision).toBe(result.gate.trackAppliedRevision);
  expect(result.gate.pending).toBe(false); expect(result.recalledFx).toEqual(result.savedFx); expect(result.noOldUndo).toBe(true);
  expect(result.hydrationDidNotWrite).toBe(true);
  expect(result.hydratedUi).toEqual({ sharedType: 'FILTER', sharedActive: true, privateType: 'DSP LPF', privateCutoff: 700 });
  expect(result.editedParameters).toMatchObject({ frequency: 0.55, resonance: 0.2 });
  expect(result.privateCutoffAfterEdit).toBe(700);
  expect(result.contextState).toBe('running');
});
