import type { MeasureSetting } from '../core/types';
import type { Rc505Json } from './Rc505Memory';
import { unpackRc505Settings, type Rc505Settings } from './rc505Settings';

export function checkedMemorySettings(values: unknown): Rc505Settings {
  const settings = unpackRc505Settings(values);
  if (!settings) throw new Error('Memory contains invalid RC-505 settings.');
  return settings;
}

export function browserMemoryMeasure(measure: number): MeasureSetting {
  if (measure === -1) return { type: 'FREE' };
  if (measure === 0) return { type: 'AUTO' };
  return { type: 'NOTE', value: measure < 0 ? `1/${2 ** (-measure - 1)}` : String(measure) };
}

/** Human-readable projections of the shared wire values. Device ports, clocks,
 * pending actions and render revisions are deliberately outside this schema. */
export function memoryPlaybackFields(settings: Rc505Settings): Record<string, Rc505Json> {
  const fields: Record<string, Rc505Json> = {
    'play.fadeIn': settings.fadeIn, 'play.fadeOut': settings.fadeOut, 'play.loopLength': settings.loopLength,
    'play.singleChange': settings.singleChange, 'play.speedChange': settings.speedChange,
    'play.syncAdjust': settings.syncAdjust, 'play.allStart': settings.allStart, 'play.allStop': settings.allStop,
  };
  settings.tracks.forEach((track, index) => {
    const key = `track.${index + 1}.`;
    fields[key + 'startMode'] = track.startMode ? 'FADE' : 'IMMEDIATE';
    fields[key + 'stopMode'] = ['IMMEDIATE', 'FADE', 'LOOP'][track.stopMode]!;
    fields[key + 'playMode'] = track.playMode ? 'SINGLE' : 'MULTI';
    fields[key + 'measure'] = { ...browserMemoryMeasure(track.measure) };
    fields[key + 'loopSyncSw'] = track.loopSync ? 'ON' : 'OFF';
    fields[key + 'loopSyncMode'] = ['IMMEDIATE', 'MEASURE', 'LOOP LENGTH'][track.loopMode]!;
    fields[key + 'tempoSyncSw'] = track.tempoSync ? 'ON' : 'OFF';
    fields[key + 'tempoSyncMode'] = track.tempoMode ? 'XFADE' : 'PITCH';
    fields[key + 'tempoSyncSpeed'] = ['HALF', 'NORMAL', 'DOUBLE'][track.speed]!;
    fields[key + 'inputMask'] = track.inputMask;
  });
  return fields;
}
