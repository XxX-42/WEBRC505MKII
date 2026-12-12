import { Transport } from '../core/Transport';
import { decodeProjectArchive, projectArchiveManifestSha256 } from './projectArchive';
import { Rc505MemoryCommittedError, encodeRc505Memory, rc505MemoryContentKey, type Rc505Json, type Rc505MemoryDocument, type Rc505MemoryField, type Rc505MemoryRuntime } from './Rc505Memory';
import { isNativeHostIncarnationId, nativeProjectArchiveSha256, type NativeBridgeClient, type NativeCatalogSlotStatus, type NativeDubMode, type NativeStatus } from './NativeBridgeClient';
import { ProjectMemoryStore } from './projectMemoryStore';
import { checkedMemorySettings, memoryPlaybackFields } from './Rc505MemorySettings';
import { defaultRc505Settings, packRc505Settings } from './rc505Settings';

export interface NativeMemoryPort {
  bridge: NativeBridgeClient;
  status(): NativeStatus | null;
  editRevision(): string;
  archive(): Promise<Uint8Array>;
  publish(status: NativeStatus, synchronizeRhythmBpm?: boolean): void;
  install?(status: NativeStatus): void;
  syncRhythmBpm?(bpm: number, hostIncarnationId: string): Promise<boolean>;
  suppressTransportSync?(): () => void;
  /** Apply archive BPM without creating an ordinary user tempo intent. */
  applyTransportBpm?(bpm: number): void;
  /** Host publication is confirmed; invalidate previous-generation UI ACKs before any readback. */
  committed?(generation: number): void;
  pendingEdits?(): boolean;
  persistOperationIntent?(operationId: string, hostIncarnationId: string, expectedProjectContentRevision: number, archiveSha256: string): Promise<void>;
  readOperationIntent?(operationId: string): Promise<{ operationId: string; hostIncarnationId: string; expectedProjectContentRevision: number; archiveSha256: string } | null>;
  listOperationIntents?(): Promise<readonly { operationId: string; hostIncarnationId: string; expectedProjectContentRevision: number; archiveSha256: string }[]>;
  clearOperationIntent?(operationId: string): Promise<void>;
}
const copyJson = (value: unknown): Rc505Json => JSON.parse(JSON.stringify(value)) as Rc505Json;

function stopped(status: NativeStatus | null): { allowed: boolean; reason: string } {
  if (status?.rc505PendingFrame?.some(Boolean) || status?.rc505PendingStopMode?.some(Boolean)) {
    return { allowed: false, reason: 'Wait for scheduled Native track actions before switching Memory.' };
  }
  if (status?.nativeAutoRec?.tracks?.some((track) => track.armed)) {
    return { allowed: false, reason: 'Cancel every armed Native AUTO REC track before switching Memory.' };
  }
  const allowed = !!status?.engineRunning && status.nativeTracks?.length === 5
    && status.nativeTracks.every((track) => track.state === 'Empty' || track.state === 'Stopped');
  return { allowed, reason: allowed ? '' : 'Stop all five Native tracks before switching Memory.' };
}
function assertLoopTransportReadback(status: NativeStatus): void {
  const tracks = status.nativeTracks;
  const transports = status.nativeMemory?.loopTransports;
  if (!Array.isArray(tracks) || tracks.length !== 5 || !Array.isArray(transports) || transports.length !== 5) {
    throw new Error('Native host cannot confirm all five loop transport settings; Memory operation was refused.');
  }
  for (let index = 0; index < 5; index += 1) {
    const track = tracks.find((candidate) => candidate.trackId === index + 1);
    const requested = track?.loopTransportRequestedRevision;
    const applied = track?.loopTransportAppliedRevision;
    const fault = track?.loopTransportFaultRevision;
    const appliedOneShot = track?.loopTransportAppliedOneShot;
    const savedOneShot = transports[index]?.oneShot;
    const appliedReverse = track?.loopTransportAppliedReverse;
    const savedReverse = transports[index]?.reverse;
    if (typeof requested !== 'number' || typeof applied !== 'number' || typeof fault !== 'number'
      || !Number.isSafeInteger(requested) || !Number.isSafeInteger(applied) || !Number.isSafeInteger(fault)
      || (appliedOneShot !== undefined && typeof appliedOneShot !== 'boolean')
      || (savedOneShot !== undefined && typeof savedOneShot !== 'boolean')
      || ((appliedOneShot === undefined) !== (savedOneShot === undefined))) {
      throw new Error('Native host lacks complete loop transport revision/readback capability; Memory operation was refused.');
    }
    if (requested !== applied || (requested > 0 && fault === requested)) {
      throw new Error(`Wait for Track ${index + 1} Native loop transport callback acknowledgement before Memory capture or import.`);
    }
    // Older Native hosts had no 1SHOT control at all. Preserve their legacy
    // Memory compatibility only when both sides omit the field; the applied
    // revision pair is still required to prove the remaining transport config.
    if (appliedOneShot !== undefined && appliedOneShot !== savedOneShot) {
      throw new Error(`Track ${index + 1} Native loop transport readback is inconsistent; Memory operation was refused.`);
    }
    if ((appliedReverse !== undefined && typeof appliedReverse !== 'boolean')
      || (savedReverse !== undefined && typeof savedReverse !== 'boolean')
      || ((appliedReverse === undefined) !== (savedReverse === undefined))) {
      throw new Error('Native host lacks complete REVERSE readback capability; Memory operation was refused.');
    }
    if (appliedReverse !== undefined && appliedReverse !== savedReverse) {
      throw new Error(`Track ${index + 1} Native REVERSE readback is inconsistent; Memory operation was refused.`);
    }
  }
}
function assertNoPendingAutoRec(port: NativeMemoryPort, status: NativeStatus): void {
  if (status.nativeAutoRec?.tracks.some((track) => track.armed || track.armRequestedRevision > 0
    && (track.armAppliedRevision !== track.armRequestedRevision
      || track.triggerAppliedRevision < track.armRequestedRevision && track.cancelAppliedRevision < track.armRequestedRevision))
    || [1, 2, 3, 4, 5].some((trackId) => port.bridge.hasUnresolvedNativeAutoRecOperation(trackId, status))) {
    throw new Error('Cancel or reconcile every Native AUTO REC arm before Memory capture or switching.');
  }
}
// PAN is optional only as a complete capability: partial readback is never evidence.
function panSnapshot(port: NativeMemoryPort, status: NativeStatus): { values: number[]; revisions: number[] } | undefined {
  const tracks = status.nativeTracks ?? [];
  const memory = status.nativeMemory as (typeof status.nativeMemory & { trackPans?: number[] });
  const pans = tracks.map((track) => (track as typeof track & { pan?: { applied: number; requested: number; requestedRevision: number; appliedRevision: number; law: string } }).pan);
  const bridge = port.bridge as typeof port.bridge & { hasUnresolvedNativeTrackPanOperation?: (trackId: number, status: NativeStatus | null) => boolean };
  if ([1, 2, 3, 4, 5].some((id) => bridge.hasUnresolvedNativeTrackPanOperation?.(id, status))) {
    throw new Error('Reconcile pending Native PAN operations before Memory capture or switching.');
  }
  if (memory?.trackPans === undefined && pans.every((pan) => pan === undefined)) return undefined;
  if (tracks.length !== 5 || !Array.isArray(memory?.trackPans) || memory.trackPans.length !== 5) {
    throw new Error('Native host lacks complete PAN Memory readback.');
  }
  const revisions: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const pan = (tracks.find((track) => track.trackId === i + 1) as (typeof tracks)[number] & { pan?: { applied: number; requested: number; requestedRevision: number; appliedRevision: number; law: string } } | undefined)?.pan;
    const value = memory.trackPans[i];
    if (!pan || pan.law !== 'webaudio-stereo-v1' || !Number.isInteger(value) || value! < -50 || value! > 50 ||
        !Number.isInteger(pan.applied) || !Number.isInteger(pan.requested) || pan.applied < -50 || pan.applied > 50 || pan.requested < -50 || pan.requested > 50 ||
        !Number.isSafeInteger(pan.requestedRevision) || !Number.isSafeInteger(pan.appliedRevision) || pan.requestedRevision < 0 || pan.appliedRevision < 0) {
      throw new Error(`Native Track ${i + 1} PAN readback is incomplete or invalid.`);
    }
    if (pan.requestedRevision !== pan.appliedRevision || pan.requested !== pan.applied || pan.applied !== value) {
      throw new Error(`Wait for Native Track ${i + 1} PAN callback acknowledgement before Memory operations.`);
    }
    revisions.push(pan.appliedRevision);
  }
  return { values: [...memory.trackPans], revisions };
}
function schedulerReadback(status: NativeStatus): number[] | undefined {
  const { rc505Settings: wire, rc505SettingsRequestedRevision: requested, rc505SettingsAppliedRevision: applied } = status;
  if (wire === undefined && requested === undefined && applied === undefined) return undefined;
  if (!Number.isSafeInteger(requested) || requested! < 0 || requested !== applied) {
    throw new Error('Wait for Native RC-505 settings callback acknowledgement before Memory operations.');
  }
  const settings = checkedMemorySettings(wire);
  const sync = status.nativeMemory?.loopSync;
  if (sync && settings.tracks.some((track, i) => !!track.loopSync !== sync[i])) {
    throw new Error('Native RC-505 settings disagree with LOOP SYNC readback.');
  }
  return packRc505Settings(settings);
}

function nativeSettings(status: NativeStatus, pans?: number[]): Record<string, Rc505Json> {
  const native = status.nativeMemory;
  if (native?.version !== 1 || native.loopTransports.length !== 5 || !status.nativeRhythm) {
    throw new Error('Native host does not support atomic semantic Memory; update the host.');
  }
  assertLoopTransportReadback(status);
  const rc505Settings = schedulerReadback(status);
  const bounce = status.nativeBounce;
  if (!bounce || bounce.requestedRevision !== bounce.appliedRevision || bounce.bounceIn.length !== 5 || bounce.bounceTrack.length !== 5) {
    throw new Error('Wait for Native Bounce callback acknowledgement before Memory capture.');
  }
  if (status.mixerLevels?.length !== 7 || status.mixerLevels.some((value) => !Number.isInteger(value) || value < 0 || value > 200)) {
    throw new Error('Native host does not expose all seven mixer levels.');
  }
  const fx = status.nativeFx;
  const sources = [fx?.inputCatalogSlots, fx?.catalogSlots,
    ...Array.from({ length: 5 }, (_, index) => fx?.perTrackCatalogBanks?.find((bank) => bank.trackId === index + 1)?.slots)];
  const banks = sources.map((slots) => {
    if (slots?.length !== 4) throw new Error('Native Memory requires seven complete FX banks.');
    return slots.map((slot: NativeCatalogSlotStatus) => {
      if (!slot.parameters || slot.requestedRevision !== slot.appliedRevision || slot.bypassed !== slot.appliedBypassed
        || slot.controlFaulted || slot.processingFaulted || (!!slot.effectId && !slot.prepared)) {
        throw new Error('Wait for Native FX settings to be acknowledged before Memory capture.');
      }
      return { effectId: slot.effectId, parameters: { ...slot.parameters }, bypassed: slot.bypassed };
    });
  });
  const rhythm = status.nativeRhythm;
  const gates = status.nativeFx?.trackFxApply;
  if (gates?.length !== 5 || gates.some((gate) => gate.requested !== gate.applied || gate.requestedRevision !== gate.appliedRevision || gate.controlFaulted)) {
    throw new Error('Wait for all five Native FX gate acknowledgements before Memory capture.');
  }
  const record = status.nativeRecordPlay;
  if (record && (record.requestedRevision !== record.appliedRevision || !['REC->PLAY', 'REC->DUB'].includes(record.recAction))) {
    throw new Error('Wait for Native REC ACTION callback acknowledgement.');
  }
  if (native.recQuantize !== undefined &&
      (!['OFF', 'MEASURE'].includes(native.recQuantize) || record?.quantize !== native.recQuantize)) {
    throw new Error('Native REC QUANTIZE Memory readback is missing or inconsistent.');
  }
  if (native.loopSync !== undefined && (native.loopSync.length !== 5 || native.loopSync.some((enabled) => typeof enabled !== 'boolean'))) {
    throw new Error('Native LOOP SYNC Memory readback must contain five acknowledged track values.');
  }
  if (!rc505Settings && native.loopSync?.some(Boolean) && native.recQuantize !== 'MEASURE') {
    throw new Error('Native Memory cannot capture REC QUANTIZE OFF or unavailable with LOOP SYNC enabled.');
  }
  if (!rc505Settings && native.loopSync?.some(Boolean) && record?.recAction === 'REC->DUB') {
    throw new Error('Native Memory cannot capture REC->DUB with LOOP SYNC enabled; use REC->PLAY or disable LOOP SYNC.');
  }
  let autoRec: { enabled: boolean; sensitivity: number } | undefined;
  if (status.nativeAutoRec?.available === true) {
    const auto = status.nativeAutoRec;
    if (auto.detectorModel !== 'raw-peak-dbfs-v1' || auto.settings.requestedRevision !== auto.settings.appliedRevision
      || auto.tracks.some((track) => track.armed)
      || !Number.isInteger(auto.settings.sensitivity) || auto.settings.sensitivity < 1 || auto.settings.sensitivity > 100
      || native.autoRec?.enabled !== auto.settings.enabled || native.autoRec?.sensitivity !== auto.settings.sensitivity) {
      throw new Error('Wait for Native AUTO REC settings acknowledgement and cancel armed tracks before Memory capture.');
    }
    autoRec = { enabled: auto.settings.enabled, sensitivity: auto.settings.sensitivity };
  }
  const dubModes: NativeDubMode[] | undefined = native.dubModes === undefined
    ? undefined
    : native.dubModes.length === 5 && native.dubModes.every((mode): mode is NativeDubMode =>
      mode === 'OVERDUB' || mode === 'REPLACE1' || mode === 'REPLACE2')
      ? [...native.dubModes]
      : (() => { throw new Error('Native host returned invalid per-track DUB MODE Memory settings.'); })();
  if (dubModes) {
    for (let track = 1; track <= 5; track += 1) {
      const readback = status.nativeTracks?.find((item) => item.trackId === track)?.dubMode;
      if (!readback || readback.requested !== readback.applied || readback.requestedRevision !== readback.appliedRevision
        || readback.applied !== dubModes[track - 1]) {
        throw new Error(`Wait for Native Track ${track} DUB MODE callback acknowledgement before Memory capture.`);
      }
    }
  }
  return {
    ...(rc505Settings ? { rc505Settings } : {}),
    ...(record?.recActionAvailable ? { recAction: record.recAction } : {}),
    ...(autoRec ? { autoRec } : {}),
    ...(native.recQuantize === 'OFF' || native.recQuantize === 'MEASURE' ? { recQuantize: native.recQuantize } : {}),
    ...(native.loopSync?.length === 5 ? { loopSync: [...native.loopSync] } : {}),
    trackFxApply: gates.map((gate) => gate.applied), mixerLevels: [...status.mixerLevels],
    banks, loopTransports: copyJson(native.loopTransports), ...(dubModes ? { dubModes } : {}), ...(pans ? { trackPans: pans } : {}),
    bounce: native.bounce ? copyJson(native.bounce) : { bounceSw: false, bounceIn: [false, false, false, false, false], bounceTrack: [false, false, false, false, false] },
    rhythm: { enabled: rhythm.enabled, bpm: rhythm.bpm, kitIndex: rhythm.kitIndex, patternIndex: rhythm.patternIndex,
      variation: ['A', 'B', 'C', 'D'].indexOf(rhythm.variation), section: ['main', 'intro', 'ending', 'fill'].indexOf(rhythm.section),
      quantizeGrid: ['1/16', '1/8', '1/4'].indexOf(rhythm.quantizeGrid), swingPercent: rhythm.swingPercent, volume: rhythm.volume },
  };
}

function outputSettings(status: NativeStatus): Rc505Json {
  const source = status.nativeFx as unknown as Record<string, unknown>;
  const fx: Record<string, unknown> = {};
  for (const key of ['outputLowPassEnabled', 'outputHighPassEnabled', 'outputReverbEnabled', 'outputReverbWetMix',
    'outputReverbRt60Seconds', 'outputReverbDampingCutoffHz', 'fractionalDelay', 'compressor', 'chorus', 'phaser', 'autoPan']) {
    fx[key] = source[key];
  }
  const pitch = status.nativePitch;
  return copyJson({ fx, pitch: pitch ? { enabled: pitch.enabled, trackId: pitch.trackId, semitones: pitch.semitones,
    mode: pitch.mode, reversePlayback: pitch.reversePlayback } : null });
}

export function createNativeRc505MemoryRuntime(port: NativeMemoryPort): Rc505MemoryRuntime {
  let preservedExtensions: Record<string, Rc505Json> = {};
  let preservedFields: Rc505MemoryDocument['semantics']['fields'] = {};
  let preservedHostIncarnationId: string | null = null;
  const revision = () => {
    const status = port.status();
    return `${status?.hostIncarnationId ?? 'unknown'}:${status?.projectContentRevision ?? 'unknown'}:${Transport.getInstance().projectMutationRevision}:${port.editRevision()}:${status?.rc505SettingsRequestedRevision}:${status?.rc505SettingsAppliedRevision}:${JSON.stringify(status?.nativeTracks?.map((track) => (track as typeof track & { pan?: unknown }).pan) ?? null)}`;
  };
  let contentHost: string | undefined;
  let contentSettings = '';
  let contentStatus: NativeStatus | null = null;
  const contentRevision = () => {
    const status = port.status();
    if (status?.hostIncarnationId !== contentHost) {
      contentHost = status?.hostIncarnationId;
      contentStatus = null;
      contentSettings = '';
    }
    if (status && status !== contentStatus) {
      try {
        const settings = nativeSettings(status, panSnapshot(port, status)?.values);
        const rhythm = settings.rhythm as Record<string, Rc505Json>;
        const { enabled: _running, ...authoredRhythm } = rhythm;
        contentSettings = rc505MemoryContentKey({ ...settings, rhythm: authoredRhythm, output: outputSettings(status) });
        contentStatus = status;
      } catch {
        // A pending or invalid readback is never substituted for confirmed authored settings.
      }
    }
    const transport = Transport.getInstance();
    const pcm = status?.nativeTracks?.map(track => [track.trackId, track.contentRevision, track.loopLengthSamples]);
    const knownPcm = pcm?.length === 5 && pcm.every(track => Number.isSafeInteger(track[1]));
    return rc505MemoryContentKey([contentHost, transport.bpm, transport.timeSignature, transport.masterTrackId,
      transport.masterLoopLengthSamples, knownPcm ? pcm : status?.projectContentRevision, contentSettings]);
  };
  const assertStopped = (status: NativeStatus | null) => { const result = stopped(status); if (!result.allowed) throw new Error(result.reason); };
  return {
    revision,
    hostId: () => port.status()?.hostIncarnationId,
    contentRevision,
    isPristine: () => {
      const status = port.status();
      if (!status?.engineRunning || status.nativeTracks?.length !== 5 ||
          status.projectContentRevisionSnapshotStable !== true) return null;
      return status.nativeTracks.every(track => track.state === 'Empty' && track.loopLengthSamples === 0
        && Number.isSafeInteger(track.contentRevision) && track.contentRevision! <= 1);
    },
    canSwitch: () => {
      if (port.pendingEdits?.()) return { allowed: false, reason: 'Wait for pending Native FX or PAN edits before switching Memory.' };
      const status = port.status();
      try { if (status) { assertNoPendingAutoRec(port, status); panSnapshot(port, status); schedulerReadback(status); } }
      catch (error) { return { allowed: false, reason: error instanceof Error ? error.message : String(error) }; }
      if ([1, 2, 3, 4, 5].some((trackId) => port.bridge.hasUnresolvedNativeAutoRecOperation(trackId, status))) {
        return { allowed: false, reason: 'Cancel or reconcile every Native AUTO REC arm before switching Memory.' };
      }
      return stopped(status);
    },
    capture: async () => {
      if (port.pendingEdits?.()) throw new Error('Wait for pending Native FX or PAN edits before Memory capture.');
      const initial = await port.bridge.getStatus();
      if (!isNativeHostIncarnationId(initial.hostIncarnationId)) throw new Error('Native host incarnation is unavailable; Memory semantics cannot be safely captured.');
      if (preservedHostIncarnationId !== null && preservedHostIncarnationId !== initial.hostIncarnationId) {
        // Opaque data is meaningful only for the host that acknowledged its
        // import. A restarted host starts with a fresh semantic namespace.
        preservedExtensions = {};
        preservedFields = {};
        preservedHostIncarnationId = null;
      }
      if (!Number.isSafeInteger(initial.projectContentRevision) || initial.projectContentRevision! >= Number.MAX_SAFE_INTEGER) throw new Error('Native Memory revision is unavailable or exhausted.');
      assertStopped(initial);
      assertNoPendingAutoRec(port, initial);
      const initialPans = panSnapshot(port, initial);
      const settings = nativeSettings(initial, initialPans?.values);
      const before = initial.projectContentRevision;
      const local = port.editRevision();
      const transport = Transport.getInstance();
      const transportRevision = transport.projectMutationRevision;
      const tempo = transport.bpm;
      const meter: [number, number] = [...transport.timeSignature];
      const archive = await port.archive();
      const pcmManifestSha256 = await projectArchiveManifestSha256(archive);
      const after = await port.bridge.getStatus();
      assertStopped(after);
      assertNoPendingAutoRec(port, after);
      const afterPans = panSnapshot(port, after);
      if (initial.rc505SettingsAppliedRevision !== after.rc505SettingsAppliedRevision ||
          rc505MemoryContentKey(settings.rc505Settings) !== rc505MemoryContentKey(schedulerReadback(after))) {
        throw new Error('Native RC-505 settings changed during Memory capture.');
      }
      if (JSON.stringify(initialPans) !== JSON.stringify(afterPans)) throw new Error('Native PAN changed during Memory capture.');
      if (initial.hostIncarnationId !== after.hostIncarnationId || before !== after.projectContentRevision || after.projectContentRevisionSnapshotStable !== true
        || local !== port.editRevision() || transportRevision !== Transport.getInstance().projectMutationRevision) {
        throw new Error('Native Memory changed during capture.');
      }
      const fields: Record<string, Rc505MemoryField> = structuredClone(preservedFields);
      // NativeTrackProxy defaults are display placeholders, never device evidence.
      for (let track = 1; track <= 5; track += 1) {
        for (const key of ['level', 'pan', 'reverse', 'oneShot', 'tempoSync', 'measure', 'startMode', 'stopMode']) {
          fields[`track.${track}.${key}`] ??= { value: null, availability: 'unsupported', reason: 'Native host does not implement this hardware setting.' };
        }
        if (initialPans) fields[`track.${track}.pan`] = { value: initialPans.values[track - 1]!, availability: 'supported' };
        fields[`track.${track}.dubMode`] = settings.dubModes
          ? { value: (settings.dubModes as Rc505Json[])[track - 1]!, availability: 'supported' }
          : { value: null, availability: 'unsupported', reason: 'Native host does not implement DUB MODE Memory.' };
      }
      for (const address of ['record.overdubMode', 'record.quantize', 'play.allStart', 'play.allStop', 'routing.output', 'assign.controls', 'mixer.level']) {
        fields[address] ??= { value: null, availability: 'unsupported', reason: 'Native host does not implement this hardware setting.' };
      }
      for (let track = 1; track <= 5; track += 1) {
        fields[`track.${track}.level`] = { value: (settings.mixerLevels as Rc505Json[])[track + 1]!, availability: 'supported' };
        fields[`track.${track}.fxApply`] = { value: (settings.trackFxApply as Rc505Json[])[track - 1]!, availability: 'supported' };
      }
      fields['mixer.mainLevel'] = { value: (settings.mixerLevels as Rc505Json[])[0]!, availability: 'supported' };
      fields['mixer.masterLevel'] = { value: (settings.mixerLevels as Rc505Json[])[1]!, availability: 'supported' };
      if (settings.recAction !== undefined) fields['record.recAction'] = { value: settings.recAction, availability: 'supported' };
      fields['record.quantize'] = settings.recQuantize !== undefined
        ? { value: settings.recQuantize, availability: 'supported' }
        : { value: null, availability: 'unsupported', reason: 'Native host does not implement REC QUANTIZE Memory.' };
      fields['record.autoRecSw'] = settings.autoRec !== undefined
        ? { value: (settings.autoRec as { enabled: boolean }).enabled, availability: 'supported' }
        : { value: null, availability: 'unsupported', reason: 'Native host does not implement AUTO REC settings Memory.' };
      fields['record.autoRecSens'] = settings.autoRec !== undefined
        ? { value: (settings.autoRec as { sensitivity: number }).sensitivity, availability: 'supported' }
        : { value: null, availability: 'unsupported', reason: 'Native host does not implement AUTO REC settings Memory.' };
      fields['rhythm.settings'] = { value: settings.rhythm!, availability: 'supported' };
      fields['inputFx.bank'] = { value: (settings.banks as Rc505Json[])[0]!, availability: 'supported' };
      fields['trackFx.banks'] = { value: (settings.banks as Rc505Json[]).slice(1), availability: 'supported' };
      const bounceSettings = settings.bounce as { bounceSw: boolean; bounceIn: boolean[]; bounceTrack: boolean[] };
      fields['record.bounceSw'] = { value: bounceSettings.bounceSw, availability: 'supported' };
      for (let track = 1; track <= 5; track += 1) {
        if (settings.loopSync) fields[`track.${track}.loopSync`] = { value: (settings.loopSync as Rc505Json[])[track - 1] ? 'ON' : 'OFF', availability: 'supported' };
        else fields[`track.${track}.loopSync`] ??= { value: null, availability: 'unsupported', reason: 'Native host does not implement LOOP SYNC Memory.' };
        fields[`track.${track}.bounceIn`] = { value: bounceSettings.bounceIn[track - 1]!, availability: 'supported' };
        fields[`track.${track}.bounceTrack`] = { value: bounceSettings.bounceTrack[track - 1]!, availability: 'supported' };
      }
      if (settings.rc505Settings !== undefined) {
        for (const [address, value] of Object.entries(memoryPlaybackFields(checkedMemorySettings(settings.rc505Settings)))) {
          fields[address] = { value, availability: 'supported' };
        }
      }
      port.publish(after);
      return { version: 1, memoryNumber: null, name: '', archive,
        semantics: { tempo, meter, fields },
        extensions: { WEBRC: { ...structuredClone(preservedExtensions), pcmManifestSha256, nativeMemory: settings, nativeOutputState: outputSettings(initial) } } };
    },
    prepare: async (document: Rc505MemoryDocument, expectedRevision: string, source) => {
      if (port.pendingEdits?.() || revision() !== expectedRevision) throw new Error('Native Memory changed before preparation.');
      const transport = Transport.getInstance();
      const operationStartTransportMutationRevision = transport.projectMutationRevision;
      const expectedHostRevision = port.status()?.projectContentRevision;
      const expectedHostIncarnationId = port.status()?.hostIncarnationId;
      const current = await port.bridge.getStatus();
      assertStopped(current);
      // Internal slot changes retain the current live route. External project
      // files still require INPUT THRU off and cannot enable it.
      const thru = source === 'slot' && current.monitoringEnabled === true;
      if (current.monitoringEnabled !== thru) {
        throw new Error('Turn Native INPUT THRU off before opening a project.');
      }
      assertNoPendingAutoRec(port, current);
      assertLoopTransportReadback(current);
      const currentPans = panSnapshot(port, current);
      const currentScheduler = schedulerReadback(current);
      if (!isNativeHostIncarnationId(expectedHostIncarnationId) || !isNativeHostIncarnationId(current.hostIncarnationId) ||
          current.hostIncarnationId !== expectedHostIncarnationId ||
          current.projectContentRevision !== expectedHostRevision || current.projectContentRevisionSnapshotStable !== true) {
        throw new Error('Native Memory changed on the host before preparation.');
      }
      if (!document.extensions.WEBRC.nativeMemory) throw new Error('This Memory has no Native engine settings.');
      const settings = document.extensions.WEBRC.nativeMemory as Record<string, Rc505Json>;
      if (settings.rc505Settings !== undefined && !currentScheduler) {
        throw new Error('This Native host cannot restore RC-505 settings.');
      }
      const savedPans = settings.trackPans;
      if (savedPans !== undefined && (!Array.isArray(savedPans) || savedPans.length !== 5 ||
          savedPans.some((value) => !Number.isInteger(value) || (value as number) < -50 || (value as number) > 50))) {
        throw new Error('Native Memory requires five valid PAN values.');
      }
      if (savedPans !== undefined && !currentPans) throw new Error('This Native host does not support PAN Memory restore.');
      const targetPans = currentPans ? (savedPans as number[] | undefined) ?? [0, 0, 0, 0, 0] : undefined;
      if (savedPans !== undefined) {
        for (let track = 1; track <= 5; track += 1) {
          const field = document.semantics.fields[`track.${track}.pan`];
          if (field?.availability !== 'supported' || field.value !== (savedPans as number[])[track - 1]) {
            throw new Error(`Native Memory PAN semantic field for Track ${track} is missing or inconsistent.`);
          }
        }
      }
      const savedAutoRec = settings.autoRec === undefined ? { enabled: false, sensitivity: 50 }
        : settings.autoRec && typeof settings.autoRec === 'object' && !Array.isArray(settings.autoRec)
          && typeof (settings.autoRec as { enabled?: unknown }).enabled === 'boolean'
          && Number.isInteger((settings.autoRec as { sensitivity?: unknown }).sensitivity)
          && (settings.autoRec as { sensitivity: number }).sensitivity >= 1
          && (settings.autoRec as { sensitivity: number }).sensitivity <= 100
          ? { enabled: (settings.autoRec as { enabled: boolean }).enabled, sensitivity: (settings.autoRec as { sensitivity: number }).sensitivity }
          : (() => { throw new Error('Native Memory AUTO REC settings are invalid.'); })();
      if (current.nativeAutoRec?.available === true && settings.autoRec !== undefined) {
        const sw = document.semantics.fields['record.autoRecSw'];
        const sens = document.semantics.fields['record.autoRecSens'];
        if (sw?.availability !== 'supported' || sw.value !== savedAutoRec.enabled
          || sens?.availability !== 'supported' || sens.value !== savedAutoRec.sensitivity) {
          throw new Error('Native Memory AUTO REC semantic fields are missing or inconsistent.');
        }
      }
      if (settings.autoRec !== undefined && current.nativeAutoRec?.available !== true) {
        throw new Error('This Native host does not support AUTO REC Memory restore.');
      }
      const targetAutoRec = current.nativeAutoRec?.available === true ? savedAutoRec : undefined;
      if (targetAutoRec && (current.nativeAutoRec!.tracks.some((track) => track.armed)
        || current.nativeAutoRec!.settings.requestedRevision !== current.nativeAutoRec!.settings.appliedRevision)) {
        throw new Error('Cancel armed Native AUTO REC tracks and wait for settings acknowledgement before Memory import.');
      }
      const dubModes: NativeDubMode[] | undefined = settings.dubModes === undefined
        ? undefined
        : Array.isArray(settings.dubModes) && settings.dubModes.length === 5
          && settings.dubModes.every((mode): mode is NativeDubMode => mode === 'OVERDUB' || mode === 'REPLACE1' || mode === 'REPLACE2')
          ? [...settings.dubModes]
          : (() => { throw new Error('Native Memory requires five valid per-track DUB MODE values.'); })();
      if (dubModes && (!current.nativeMemory?.dubModes || current.nativeMemory.dubModes.length !== 5)) {
        throw new Error('The connected Native host does not support DUB MODE Memory restore.');
      }
      const expectedFields: Record<string, Rc505Json> = {
        'rhythm.settings': settings.rhythm!, 'inputFx.bank': (settings.banks as Rc505Json[])[0]!,
        'trackFx.banks': (settings.banks as Rc505Json[]).slice(1),
        'mixer.mainLevel': (settings.mixerLevels as Rc505Json[])[0]!, 'mixer.masterLevel': (settings.mixerLevels as Rc505Json[])[1]!,
      };
      if (settings.recAction !== undefined) expectedFields['record.recAction'] = settings.recAction;
      if (settings.autoRec !== undefined) {
        expectedFields['record.autoRecSw'] = savedAutoRec.enabled;
        expectedFields['record.autoRecSens'] = savedAutoRec.sensitivity;
      }
      if (settings.recQuantize !== undefined) expectedFields['record.quantize'] = settings.recQuantize;
      const targetRecQuantize = settings.recQuantize;
      const targetLoopSync = settings.loopSync;
      if (targetRecQuantize !== undefined && targetRecQuantize !== 'OFF' && targetRecQuantize !== 'MEASURE') {
        throw new Error('Native Memory REC QUANTIZE must be OFF or MEASURE.');
      }
      if (targetLoopSync !== undefined && (!Array.isArray(targetLoopSync) || targetLoopSync.length !== 5 ||
          targetLoopSync.some((enabled) => typeof enabled !== 'boolean'))) {
        throw new Error('Native Memory requires five LOOP SYNC booleans.');
      }
      const effectiveRecQuantize = targetRecQuantize ?? current.nativeMemory?.recQuantize;
      if (!currentScheduler && Array.isArray(targetLoopSync) && targetLoopSync.some(Boolean) && effectiveRecQuantize !== 'MEASURE') {
        throw new Error('Native Memory cannot combine REC QUANTIZE OFF or unavailable with LOOP SYNC; select MEASURE.');
      }
      const effectiveLoopSync = Array.isArray(targetLoopSync) ? targetLoopSync : current.nativeMemory?.loopSync;
      const effectiveRecAction = settings.recAction ?? current.nativeRecordPlay?.recAction;
      if (!currentScheduler && effectiveLoopSync?.some(Boolean) && effectiveRecAction === 'REC->DUB') {
        throw new Error('Native Memory cannot combine REC->DUB with LOOP SYNC; use REC->PLAY or disable LOOP SYNC.');
      }
      if (targetRecQuantize !== undefined) {
        const field = document.semantics.fields['record.quantize'];
        if (field?.availability !== 'supported' || field.value !== targetRecQuantize) {
          throw new Error('Native Memory REC QUANTIZE semantic field is missing or inconsistent.');
        }
      }
      if (Array.isArray(targetLoopSync)) {
        for (let track = 1; track <= 5; track += 1) {
          const field = document.semantics.fields[`track.${track}.loopSync`];
          const expected = targetLoopSync[track - 1] ? 'ON' : 'OFF';
          if (field?.availability !== 'supported' || field.value !== expected) {
            throw new Error(`Native Memory LOOP SYNC semantic field for Track ${track} is missing or inconsistent.`);
          }
        }
      }
      if (targetRecQuantize !== undefined && current.nativeMemory?.recQuantize !== undefined &&
          current.nativeRecordPlay?.quantize !== current.nativeMemory.recQuantize) {
        throw new Error('Connected Native host cannot confirm REC QUANTIZE before Memory import.');
      }
      if (Array.isArray(targetLoopSync) && current.nativeMemory?.loopSync?.length !== 5) {
        throw new Error('Connected Native host cannot confirm all five LOOP SYNC settings before Memory import.');
      }
      let targetScheduler: number[] | undefined;
      if (settings.rc505Settings !== undefined) {
        const playback = checkedMemorySettings(settings.rc505Settings);
        if (Array.isArray(targetLoopSync) && playback.tracks.some((track, i) => !!track.loopSync !== targetLoopSync[i])) {
          throw new Error('Native Memory RC-505 settings disagree with LOOP SYNC.');
        }
        for (const [address, value] of Object.entries(memoryPlaybackFields(playback))) {
          const field = document.semantics.fields[address];
          if (field?.availability !== 'supported' || rc505MemoryContentKey(field.value) !== rc505MemoryContentKey(value)) {
            throw new Error(`Native Memory RC-505 semantic field is missing or inconsistent: ${address}.`);
          }
          expectedFields[address] = value;
        }
        targetScheduler = packRc505Settings(playback);
      } else if (currentScheduler) {
        const legacy = defaultRc505Settings();
        if (Array.isArray(targetLoopSync)) legacy.tracks.forEach((track, i) => {
          if (targetLoopSync[i]) { track.loopSync = 1; track.loopMode = 1; }
        });
        targetScheduler = packRc505Settings(legacy);
      }
      const bounceSettings = settings.bounce as { bounceSw: boolean; bounceIn: boolean[]; bounceTrack: boolean[] };
      expectedFields['record.bounceSw'] = bounceSettings.bounceSw;
      for (let track = 1; track <= 5; track += 1) {
        if (Array.isArray(settings.loopSync) && settings.loopSync.length === 5) {
          expectedFields[`track.${track}.loopSync`] = settings.loopSync[track - 1] ? 'ON' : 'OFF';
        }
        expectedFields[`track.${track}.fxApply`] = (settings.trackFxApply as Rc505Json[])[track - 1]!;
        expectedFields[`track.${track}.level`] = (settings.mixerLevels as Rc505Json[])[track + 1]!;
        expectedFields[`track.${track}.bounceIn`] = bounceSettings.bounceIn[track - 1]!;
        expectedFields[`track.${track}.bounceTrack`] = bounceSettings.bounceTrack[track - 1]!;
        if (dubModes) expectedFields[`track.${track}.dubMode`] = dubModes[track - 1]!;
        if (savedPans) expectedFields[`track.${track}.pan`] = (savedPans as number[])[track - 1]!;
      }
      if (dubModes) {
        for (let track = 1; track <= 5; track += 1) {
          const field = document.semantics.fields[`track.${track}.dubMode`];
          if (field?.availability !== 'supported' || field.value !== dubModes[track - 1]) {
            throw new Error(`Native Memory DUB MODE semantic field for Track ${track} is missing or inconsistent.`);
          }
        }
      }
      for (const [address, field] of Object.entries(document.semantics.fields)) {
        if (field.availability === 'supported' && (!(address in expectedFields) || rc505MemoryContentKey(field.value) !== rc505MemoryContentKey(expectedFields[address]))) {
          throw new Error(`Native Memory has an unsupported or inconsistent semantic field: ${address}`);
        }
      }
      const decodedArchive = await decodeProjectArchive(document.archive);
      const importHostStatus = await port.bridge.getStatus();
      assertStopped(importHostStatus);
      if (importHostStatus.rc505SettingsAppliedRevision !== current.rc505SettingsAppliedRevision ||
          rc505MemoryContentKey(schedulerReadback(importHostStatus)) !== rc505MemoryContentKey(currentScheduler)) {
        throw new Error('Native RC-505 settings changed during Memory preparation.');
      }
      if (importHostStatus.monitoringEnabled !== thru) throw new Error('Native INPUT THRU changed before Memory preparation; no import was submitted.');
      if (JSON.stringify(panSnapshot(port, importHostStatus)) !== JSON.stringify(currentPans)) {
        throw new Error('Native PAN changed during Memory preparation; no import was submitted.');
      }
      if (!isNativeHostIncarnationId(importHostStatus.hostIncarnationId) ||
          importHostStatus.hostIncarnationId !== expectedHostIncarnationId ||
          importHostStatus.projectContentRevision !== expectedHostRevision) {
        throw new Error('Native host changed during Memory preparation; the prior Memory snapshot is preserved.');
      }
      if (decodedArchive.version === 2 && importHostStatus.projectArchiveV2Supported !== true) {
        throw new Error('This Native host does not advertise ProjectArchive v2 support; the archive was not uploaded and current loops were left unchanged. Use Browser mode or a Native host with v2 support.');
      }
      const savedTransport = decodedArchive.transport;
      const rhythm = settings.rhythm;
      if (!rhythm || typeof rhythm !== 'object' || Array.isArray(rhythm) || typeof rhythm.enabled !== 'boolean') {
        throw new Error('Native Memory Rhythm configuration is invalid.');
      }
      // PCM-only imports inherit the selected kit/pattern, but the project
      // tempo belongs to the incoming archive, not the previous Memory.
      const quietRhythm = { ...rhythm, enabled: false, bpm: decodedArchive.bpm };
      const targetExtensions = structuredClone(document.extensions.WEBRC);
      targetExtensions.nativeMemory = { ...settings, rhythm: quietRhythm,
        ...(targetScheduler ? { rc505Settings: targetScheduler } : {}) };
      const targetFields = structuredClone(document.semantics.fields);
      if (targetScheduler && settings.rc505Settings === undefined) {
        for (const [address, value] of Object.entries(memoryPlaybackFields(checkedMemorySettings(targetScheduler)))) {
          targetFields[address] = { value, availability: 'supported' };
        }
      }
      const rhythmField = targetFields['rhythm.settings'];
      if (rhythmField?.availability === 'supported') rhythmField.value = quietRhythm;
      const bytes = await encodeRc505Memory({ ...document,
        semantics: { ...document.semantics, fields: targetFields }, extensions: { WEBRC: targetExtensions } });
      if (revision() !== expectedRevision || transport.projectMutationRevision !== operationStartTransportMutationRevision) {
        throw new Error('Native Memory or transport changed during preparation; no import was submitted.');
      }
      const operationIntentStore = new ProjectMemoryStore();
      const oldIntents = port.listOperationIntents
        ? await port.listOperationIntents()
        : await operationIntentStore.listNativeImportOperationIntents();
      for (const oldIntent of oldIntents) {
        if (oldIntent.hostIncarnationId !== expectedHostIncarnationId) {
          throw new Error('A previous Native Memory operation belongs to another host incarnation; preserve it and resolve status before another import.');
        }
        const oldStatus = await port.bridge.getProjectArchiveImportStatusByOperationId(oldIntent.operationId, oldIntent.hostIncarnationId);
        if (oldStatus.operationId !== oldIntent.operationId || oldStatus.hostIncarnationId !== oldIntent.hostIncarnationId ||
            oldStatus.expectedProjectContentRevision !== oldIntent.expectedProjectContentRevision || oldStatus.archiveSha256 !== oldIntent.archiveSha256) {
          throw new Error('A previous Native Memory operation fingerprint did not match the host; no new import was submitted.');
        }
        if (oldStatus.state !== 'cancelled') {
          throw new Error(`Native Memory operation ${oldIntent.operationId} remains ${oldStatus.state}; query/export it before another import.`);
        }
        await operationIntentStore.clearNativeImportOperationIntent(oldIntent.operationId);
      }
      const operationId = createNativeMemoryOperationId();
      const archiveSha256 = await nativeProjectArchiveSha256(bytes);
      if (port.persistOperationIntent) await port.persistOperationIntent(operationId, expectedHostIncarnationId, expectedHostRevision!, archiveSha256);
      else await operationIntentStore.persistNativeImportOperationIntent(operationId, expectedHostIncarnationId, expectedHostRevision!, archiveSha256);
      const persistedIntent = port.readOperationIntent
        ? await port.readOperationIntent(operationId)
        : await operationIntentStore.readNativeImportOperationIntent(operationId);
      if (!persistedIntent || persistedIntent.operationId !== operationId || persistedIntent.hostIncarnationId !== expectedHostIncarnationId ||
          persistedIntent.expectedProjectContentRevision !== expectedHostRevision || persistedIntent.archiveSha256 !== archiveSha256) {
        throw new Error('Native Memory operation intent did not round-trip from durable storage; no archive was uploaded.');
      }
      const acceptance = await port.bridge.beginProjectArchiveImport(bytes, expectedHostRevision!, expectedHostIncarnationId, operationId);
      const { generation } = acceptance;
      let releaseTransportSync = port.suppressTransportSync?.() ?? (() => undefined);
      const releaseSuppression = (): void => {
        releaseTransportSync();
        releaseTransportSync = () => undefined;
      };
      let state: 'prepared' | 'committed' | 'disposed' = 'prepared';
      return {
        commit: async () => {
          if (state !== 'prepared' || revision() !== expectedRevision ||
              transport.projectMutationRevision !== operationStartTransportMutationRevision) {
            releaseSuppression();
            throw new Error('Native Memory candidate is stale because project or transport changed before commit.');
          }
          try {
          if (currentPans || currentScheduler) {
            const latest = await port.bridge.getStatus();
            assertStopped(latest);
            if (currentPans && JSON.stringify(panSnapshot(port, latest)) !== JSON.stringify(currentPans)) {
              throw new Error('Native PAN changed before Memory commit; the candidate was not committed.');
            }
            if (currentScheduler && (latest.rc505SettingsAppliedRevision !== current.rc505SettingsAppliedRevision ||
                rc505MemoryContentKey(schedulerReadback(latest)) !== rc505MemoryContentKey(currentScheduler))) {
              throw new Error('Native RC-505 settings changed before Memory commit.');
            }
          }
          await port.bridge.commitPreparedMemory(generation, acceptance.hostIncarnationId);
          const result = await port.bridge.waitForProjectArchiveImport(generation, acceptance.hostIncarnationId, 10_000);
          if (result.state === 'unavailable') throw new Error('Native host restarted during Memory commit; status is unverifiable and no follow-up sync was applied.');
          if (result.state !== 'committed') throw new Error(result.error || 'Native Memory generation was not committed.');
          // The same-incarnation committed ACK makes B the authoritative
          // opaque payload even if later readback or local synchronization
          // fails. Never let a prior candidate A leak into future captures.
          preservedExtensions = targetExtensions;
          preservedFields = targetFields;
          preservedHostIncarnationId = acceptance.hostIncarnationId;
          state = 'committed';
          try {
          port.committed?.(generation);
          const deadline = Date.now() + 10_000;
          const readbackAcknowledged = (status: NativeStatus): boolean => {
            if (targetScheduler) {
              if (status.rc505SettingsRequestedRevision !== status.rc505SettingsAppliedRevision) return false;
              if (rc505MemoryContentKey(schedulerReadback(status)) !== rc505MemoryContentKey(targetScheduler)) {
                throw new Error('Native Memory committed, but RC-505 settings failed same-host readback.');
              }
            }
            let readbackPans: ReturnType<typeof panSnapshot>;
            try { readbackPans = panSnapshot(port, status); } catch { return false; }
            const panAcknowledged = !targetPans || !!readbackPans && targetPans.every((value, index) => readbackPans!.values[index] === value);
            const gates = status.nativeFx?.trackFxApply;
            const bounce = status.nativeBounce;
            const bounceAcknowledged = bounce && bounce.requestedRevision === bounce.appliedRevision;
            const targetDubModes = (settings.dubModes as NativeDubMode[] | undefined)
              ?? (status.nativeMemory?.dubModes ? Array.from({ length: 5 }, () => 'OVERDUB' as NativeDubMode) : undefined);
            const dubModesAcknowledged = !targetDubModes || targetDubModes.length === 5
              && status.nativeMemory?.dubModes?.length === 5
              && targetDubModes.every((mode, index) => {
                const readback = status.nativeTracks?.find((track) => track.trackId === index + 1)?.dubMode;
                return status.nativeMemory!.dubModes![index] === mode && readback?.requested === mode && readback.applied === mode
                  && readback.requestedRevision === readback.appliedRevision;
              });
            const quantizeAcknowledged = targetRecQuantize === undefined ||
              (status.nativeRecordPlay?.quantize === targetRecQuantize &&
                status.nativeMemory?.recQuantize === targetRecQuantize);
            const loopSyncAcknowledged = !Array.isArray(targetLoopSync) ||
              (status.nativeMemory?.loopSync?.length === 5 &&
                targetLoopSync.every((enabled, index) => status.nativeMemory!.loopSync![index] === enabled));
            const autoRecAcknowledged = !targetAutoRec || (status.nativeAutoRec?.available === true
              && status.nativeAutoRec.settings.enabled === targetAutoRec.enabled
              && status.nativeAutoRec.settings.sensitivity === targetAutoRec.sensitivity
              && status.nativeAutoRec.settings.requestedRevision === status.nativeAutoRec.settings.appliedRevision
              && status.nativeMemory?.autoRec?.enabled === targetAutoRec.enabled
              && status.nativeMemory?.autoRec?.sensitivity === targetAutoRec.sensitivity
              && status.nativeAutoRec.tracks.every((track) => !track.armed));
            return Boolean(panAcknowledged && bounceAcknowledged && dubModesAcknowledged && gates?.length === 5
              && gates.every((gate) => gate.requestedRevision === gate.appliedRevision && gate.requested === gate.applied && !gate.controlFaulted)
              && quantizeAcknowledged && loopSyncAcknowledged && autoRecAcknowledged);
          };
          for (;;) {
            const status = await port.bridge.getStatus();
            if (!isNativeHostIncarnationId(status.hostIncarnationId) || status.hostIncarnationId !== acceptance.hostIncarnationId) {
              throw new Error('Native host restarted during Memory readback; generation status is unverifiable and no stale settings were installed.');
            }
            port.publish(status, false);
            if (status.monitoringEnabled !== thru || status.nativeRhythm?.enabled) {
              throw new Error('Native Memory committed, but stopped Rhythm and unchanged INPUT THRU could not be confirmed.');
            }
            if (targetRecQuantize !== undefined &&
                (status.nativeMemory?.recQuantize !== targetRecQuantize || status.nativeRecordPlay?.quantize !== targetRecQuantize)) {
              throw new Error('Native Memory committed, but REC QUANTIZE failed same-host readback.');
            }
            if (Array.isArray(targetLoopSync) && (status.nativeMemory?.loopSync?.length !== 5 ||
                !targetLoopSync.every((enabled, index) => status.nativeMemory!.loopSync![index] === enabled))) {
              throw new Error('Native Memory committed, but one or more LOOP SYNC tracks failed same-host readback.');
            }
            if (readbackAcknowledged(status)) {
              const acknowledgedPans = panSnapshot(port, status);
              if (targetScheduler) {
                for (const [index, track] of decodedArchive.tracks.entries()) {
                  const live = status.nativeTracks?.find(item => item.trackId === index + 1);
                  if (!track) {
                    if (live?.state !== 'Empty') throw new Error(`Native Track ${index + 1} was not cleared by Memory restore.`);
                    continue;
                  }
                  const metadata = await port.bridge.getTrackMetadata(index + 1);
                  const bpm = metadata.originalTempoBpm ?? null;
                  const original = track.originalTempoBpm;
                  if (metadata.trackId !== index + 1 || metadata.contentRevision !== live?.contentRevision ||
                      metadata.sampleRate !== track.sampleRate || metadata.frameCount !== track.frameCount ||
                      (bpm === null || original === null ? bpm !== original : Math.abs(bpm - original) > 0.0001)) {
                    throw new Error(`Native Track ${index + 1} PCM or original tempo failed Memory readback.`);
                  }
                }
              }
              if (transport.projectMutationRevision !== operationStartTransportMutationRevision) {
                throw new Error('Native Memory committed, but transport changed during callback acknowledgement; imported transport was not applied and archive BPM was not synchronized to Native rhythm, preserving the user edit.');
              }
              if (!status.nativeRhythm?.available) {
                throw new Error('Native Memory committed, but Native rhythm readback is unavailable; archive BPM was not synchronized and transport metadata was not applied.');
              }
              if (status.nativeRhythm.bpm !== document.semantics.tempo) {
                if (!port.syncRhythmBpm || !await port.syncRhythmBpm(document.semantics.tempo, acceptance.hostIncarnationId)) {
                  throw new Error('Native Memory committed, but archive BPM was not acknowledged by Native rhythm; transport metadata was not synchronized.');
                }
                if (transport.projectMutationRevision !== operationStartTransportMutationRevision) {
                  throw new Error('Native rhythm acknowledged archive BPM while the user changed transport; the user transport was preserved, and rhythm may still be set to the imported archive BPM.');
                }
              }
              // Close the window between the ACK poll and semantic installation
              // with a second, final readback from the same host incarnation.
              const finalStatus = await port.bridge.getStatus();
              if (targetScheduler && status.nativeTracks?.some(track =>
                finalStatus.nativeTracks?.find(item => item.trackId === track.trackId)?.contentRevision !== track.contentRevision)) {
                throw new Error('Native PCM changed during Memory readback.');
              }
              if (!isNativeHostIncarnationId(finalStatus.hostIncarnationId) || finalStatus.hostIncarnationId !== acceptance.hostIncarnationId) {
                throw new Error('Native host restarted before Memory installation; generation status is unverifiable and no stale settings were installed.');
              }
              if (transport.projectMutationRevision !== operationStartTransportMutationRevision) {
                throw new Error('Native Memory committed, but transport changed before final synchronization; imported transport was not applied and Native rhythm may remain at the imported archive BPM.');
              }
              if (readbackAcknowledged(finalStatus) && finalStatus.monitoringEnabled === thru &&
                  JSON.stringify(panSnapshot(port, finalStatus)) === JSON.stringify(acknowledgedPans) &&
                  finalStatus.nativeRhythm?.available === true && finalStatus.nativeRhythm.bpm === document.semantics.tempo) {
                // Commit opaque target metadata only after all ACKs survive the
                // final same-incarnation readback.
                preservedExtensions = targetExtensions;
                preservedFields = targetFields;
                preservedHostIncarnationId = acceptance.hostIncarnationId;
                port.publish(finalStatus, false);
                port.install?.(finalStatus);
                break;
              }
            }
            if (Date.now() >= deadline) throw new Error(`Memory generation ${generation} committed, but PAN, DUB MODE, Bounce, or FX gate render acknowledgements timed out.`);
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          if (transport.projectMutationRevision !== operationStartTransportMutationRevision) {
            throw new Error('Native Memory committed, but transport changed before local transport update; user values were preserved.');
          }
          transport.timeSignature = [...document.semantics.meter];
          transport.masterTrackId = savedTransport.masterTrackId;
          transport.measureLength = savedTransport.measureLengthSeconds;
          transport.masterLoopLengthSamples = savedTransport.masterLoopLengthSamples;
          if (port.applyTransportBpm) port.applyTransportBpm(document.semantics.tempo);
          else transport.setBpm(document.semantics.tempo);
          if (port.clearOperationIntent) await port.clearOperationIntent(operationId);
          else await operationIntentStore.clearNativeImportOperationIntent(operationId);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Rc505MemoryCommittedError(`Native Memory generation ${generation} committed; application synchronization failed: ${detail}`, generation, { cause: error });
          }
          } finally {
            releaseSuppression();
          }
        },
        dispose: async () => {
          try {
            if (state === 'prepared') await port.bridge.cancelProjectArchiveImport(generation, acceptance.hostIncarnationId);
          } finally {
            releaseSuppression();
            state = 'disposed';
          }
        },
      };
    },
  };
}

function createNativeMemoryOperationId(): string {
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') {
    throw new Error('Secure Native Memory operation identifiers are unavailable; no archive was uploaded.');
  }
  return crypto.randomUUID().replace(/-/g, '').toLowerCase();
}
