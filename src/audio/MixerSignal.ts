export type StereoPeak = readonly [number, number];
export type MixerSignal = {
  meter?: number;
  stereo?: StereoPeak;
  muted?: boolean;
  canMute?: boolean;
  inputLabel?: string;
  source?: string;
};

export function inputStrip(device: string): string {
  // Do not claim a USB mix is a particular physical microphone or instrument jack.
  const named = /^(MIC|INST) ?([12])\b/i.exec(device);
  return named ? named[1]!.toUpperCase() + named[2] : /RC-?505/i.test(device) ? 'USB' : 'AUDIO';
}

export function meterSignal(stereo?: StereoPeak, mono = false): MixerSignal {
  if (!stereo || stereo.length !== 2 || !stereo.every(n => Number.isFinite(n) && n >= 0)) return {};
  const meter = Math.max(...stereo);
  return mono ? { meter } : { stereo, meter };
}

/** Shared 1-dot peak marker. Hold time is an engineering choice, not a firmware measurement. */
export class MixerPeakHold {
  private readonly peaks = new Map<string, { peak: number; until: number }>();
  private identity = '';
  read(identity: string, channel: string, meter: number | undefined, now: number): number | undefined {
    if (this.identity !== identity) {
      this.peaks.clear();
      this.identity = identity;
    }
    if (meter === undefined || !Number.isFinite(meter) || meter < 0) {
      this.peaks.delete(channel);
      return undefined;
    }
    const prior = this.peaks.get(channel);
    if (prior && now < prior.until && prior.peak > meter) return prior.peak;
    this.peaks.set(channel, { peak: meter, until: now + 750 });
    return meter;
  }
}
