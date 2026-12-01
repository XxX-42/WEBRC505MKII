import { describe, expect, it, vi } from 'vitest';
import type { AudioUiStatus, LatencyInfo } from '../../src/audio/AudioEngine';
import type { NativeCatalogFxSlotRuntime } from '../../src/audio/NativeAudioEngine';
import type { NativePitchStatus } from '../../src/audio/NativeBridgeClient';
import { readNativeLoadScreen } from '../../src/ui/rc505/nativeLoadScreen';

function fixture() {
  const ui: AudioUiStatus = { mode: 'native', bridgeAvailable: true, engineRunning: true, ready: true, message: '', lastError: '' };
  const latency: LatencyInfo = { mode: 'native', backend: null, sampleRate: 48_000, bufferFrames: 64,
    inputLatencyMs: null, outputLatencyMs: null, baseLatencyMs: null, estimatedMonitoringLatencyMs: null, roundTripLatencyMs: null,
    inputPeak: 0, outputPeak: 0, xrunsOrDropouts: 0, bridgeAvailable: true, engineRunning: true };
  const pitch: NativePitchStatus = { pitchCorrectionAvailable: true, pitchCorrectionImplemented: true, active: true, enabled: true,
    trackId: 1, mode: 'liveMonoKeepPitch', algorithm: 'cleanRoomYinPsola', reversePlayback: false, semitones: 2, frequencyHz: 0,
    confidence: 0, voiced: false, latencySamples: 0, fallbackReason: 'none', statusNote: '' };
  const slot: NativeCatalogFxSlotRuntime = { path: 'track', trackId: 0, slot: 'A', requestedBypassed: true,
    appliedBypassed: false, prepared: true, processingFaulted: false, controlFaulted: false, pendingApply: false,
    requestedRevision: 1, appliedRevision: 1, requestedEffectId: 'robot', acknowledgedEffectId: 'delay',
    requestedParameters: {}, acknowledgedParameters: {}, acknowledged: true, pendingRestart: false, error: '' };
  const reader = {
    getMode: vi.fn((): AudioUiStatus['mode'] => 'native'), getUiStatus: vi.fn(() => ui), getLatencyInfo: vi.fn(() => latency),
    isTrackAvailable: vi.fn(() => true), getTrackPlaybackProgress: vi.fn((_id: number): number | null => 0),
    getNativeTrackState: vi.fn((_id: number): 'Playing' | 'Stopped' => 'Playing'), getNativePitchStatus: vi.fn((): NativePitchStatus | null => pitch),
    getNativeCatalogFxSlotStatus: vi.fn((_path: 'input' | 'track', _index: number, id = 0) => ({ ...slot, appliedBypassed: id !== 0 })),
  };
  return { reader, ui, latency, pitch, slot };
}

describe('Native callback load LCD', () => {
  it('does not ask for any host snapshot in Browser mode', () => {
    const { reader } = fixture();
    reader.getMode.mockReturnValue('browser');
    expect(readNativeLoadScreen(reader).status).toBe('UNAVAILABLE');
    for (const [name, getter] of Object.entries(reader)) if (name !== 'getMode') expect(getter).not.toHaveBeenCalled();
  });

  it('keeps selected sample rate and block hidden while the host is offline', () => {
    const { reader, ui } = fixture();
    ui.bridgeAvailable = false;
    expect(readNativeLoadScreen(reader)).toMatchObject({ status: 'UNAVAILABLE', rate: '—', block: '—', deadline: '—' });
    expect(reader.getLatencyInfo).not.toHaveBeenCalled();
  });

  it('counts callback-confirmed shared slots, bypass and pitch and reports the measured budget', () => {
    const { reader } = fixture();
    expect(readNativeLoadScreen(reader)).toMatchObject({ status: 'DEADLINE RISK', rate: '48000 Hz', block: '64 fr',
      deadline: '1.333 ms', configuration: '5 TRK · 8 SHARED · 0 PRIVATE · LIVE_MONO' });
    expect(reader.getNativeCatalogFxSlotStatus).toHaveBeenCalledTimes(28);
  });

  it('reports risky PREAMP and ROBOT loads only after an applied readback', () => {
    const { reader, slot } = fixture();
    reader.getNativeCatalogFxSlotStatus.mockImplementation((_path, index, id = 0) => ({
      ...slot, appliedBypassed: id === 0, acknowledgedEffectId: index % 2 === 0 ? 'preamp' : 'robot',
    }));
    expect(readNativeLoadScreen(reader)).toMatchObject({ status: 'HEAVY FX RISK', configuration: '5 TRK · 0 SHARED · 20 PRIVATE · LIVE_MONO' });
    slot.pendingRestart = true;
    expect(readNativeLoadScreen(reader)).toMatchObject({ status: 'UNKNOWN', deadline: '1.333 ms', detail: expect.stringContaining('shared FX') });
  });

  it('distinguishes missing telemetry from silence and missing pitch from OFF', () => {
    const { reader, pitch } = fixture();
    reader.getTrackPlaybackProgress.mockImplementation(id => id === 3 ? null : 0);
    pitch.active = false;
    expect(readNativeLoadScreen(reader)).toMatchObject({ status: 'UNKNOWN', configuration: '? TRK · 8 SHARED · 0 PRIVATE · ?' });
    reader.getTrackPlaybackProgress.mockReturnValue(0);
    reader.getNativeTrackState.mockImplementation(id => id < 3 ? 'Playing' : 'Stopped');
    pitch.enabled = false;
    expect(readNativeLoadScreen(reader)).toMatchObject({ status: 'UNMEASURED', configuration: '2 TRK · 8 SHARED · 0 PRIVATE · OFF' });
  });

  it('does not report a deadline when the host provides no finite budget', () => {
    const { reader, latency } = fixture();
    latency.sampleRate = NaN;
    expect(readNativeLoadScreen(reader)).toMatchObject({ status: 'UNKNOWN', rate: '—', block: '64 fr', deadline: '—' });
  });
});
