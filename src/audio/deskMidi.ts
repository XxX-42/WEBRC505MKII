import type { MidiNoteEvent } from './MidiInputController';

export interface MidiBinding {
  enabled: boolean;
  /** Empty source means any connected input. Channel zero follows RX CH CTL. */
  portId: string;
  channel: number;
  type: 'note' | 'cc';
  number: number;
  target: string;
  mode: 'momentary' | 'toggle' | 'continuous';
  locked: boolean;
}
export interface DeskMessage {
  portId: string;
  channel: number;
  type: 'note' | 'cc' | 'pc';
  number: number;
  value: number;
}
export const midiTargets: readonly string[] = [
  ...[1,2,3,4,5].flatMap(id => ['rec','stop','fx','level'].map(action => `track.${id}.${action}`)),
  'all.start', 'all.stop', 'master.level',
  ...['inputFx','trackFx'].flatMap(path => Array.from('ABCD').flatMap(slot => ['switch','knob'].map(action => `${path}.${slot}.${action}`))),
];

export function midiTargetLabel(target: string): string {
  const [path, id, action] = target.split('.');
  if (path === 'track') return 'TR' + id + ' ' + (action === 'rec' ? 'REC/PLAY' : action?.toUpperCase());
  if (path === 'master') return 'MASTER OUT';
  if (path === 'all') return 'ALL ' + id?.toUpperCase();
  return (path === 'inputFx' ? 'IN' : 'TR') + ' FX ' + id + (action === 'switch' ? ' SW' : ' KNOB');
}

export function targetMode(target: string): MidiBinding['mode'] {
  return /\.(knob|level)$/.test(target) ? 'continuous' : 'toggle';
}
export const switchTarget = (target: string) => /\.(switch|fx)$/.test(target);
export const assignCc = (n: number) => (n >= 1 && n <= 31) || (n >= 64 && n <= 95);

export function blankBinding(i: number): MidiBinding {
  return { enabled:false, locked:false, portId:'', channel:0, type:'cc', number:i + 1, target:'track.1.rec', mode:'toggle' };
}
export function parseMidiBindings(raw: unknown, global = false): MidiBinding[] {
  if (raw === undefined) return Array.from({ length:16 }, (_,i) => blankBinding(i));
  if (!Array.isArray(raw) || raw.length !== 16) throw new Error('Invalid MIDI assignments');
  return raw.map((b: MidiBinding) => {
    if (!b || typeof b !== 'object' || typeof b.enabled !== 'boolean' || typeof b.locked !== 'boolean' ||
       (!global && b.locked) || typeof b.portId !== 'string' || b.portId.length > 512 ||
       !Number.isInteger(b.channel) || b.channel < 0 || b.channel > 16 || !['cc','note'].includes(b.type) ||
       !Number.isInteger(b.number) || b.number < 0 || b.number > 127 || !midiTargets.includes(b.target) ||
       !(b.mode === targetMode(b.target) || (b.mode === 'momentary' && switchTarget(b.target)))) {
      throw new Error('Invalid MIDI assignment');
    }
    const {enabled, locked, portId, channel, type, number, target, mode} = b;
    return {enabled, locked, portId, channel, type, number, target, mode};
  });
}

export function sourceKey(b: Pick<DeskMessage,'portId'|'channel'|'type'|'number'>) {
  return JSON.stringify([b.portId,b.channel,b.type,b.number]);
}

/** Expand logical DIN/USB sources before resolving conflicts. An imported Memory cannot set a global lock. */
export function resolveMidiBindings(ports: string[], channel: number, expanded: boolean,
  memory: readonly MidiBinding[], globals: readonly MidiBinding[]): MidiBinding[] {
  const winners = new Map<string, MidiBinding>();
  const order = expanded
    ? [...globals.filter(b => b.locked), ...memory, ...globals.filter(b => !b.locked)]
    : memory.filter(b => b.type === 'cc' && assignCc(b.number));
  for (const b of order) {
    if (!b.enabled) continue;
    for (const portId of ports) {
      if (b.portId && portId !== b.portId) continue;
      const candidate = { ...b, portId, channel: b.channel || channel };
      const key = sourceKey(candidate);
      if (!winners.has(key)) winners.set(key,candidate);
    }
  }
  return [...winners.values()];
}

export function decodeDeskMessage(portId: string, d: ArrayLike<number>): DeskMessage | undefined {
  const status = d[0] ?? 0;
  const kind = status & 240;
  const type = kind === 0x90 || kind === 0x80 ? 'note' : kind === 0xb0 ? 'cc' : kind === 0xc0 ? 'pc' : null;
  if (!type || d.length !== (type === 'pc' ? 2 : 3)) return;
  const n = d[1]!, value = type === 'pc' ? 127 : kind === 0x80 ? 0 : d[2]!;
  if (!Number.isInteger(n) || n < 0 || n > 127 || !Number.isInteger(value) || value < 0 || value > 127) return;
  return {portId,channel:(status & 15)+1,type,number:n,value};
}

interface Dispatch {
  note: (note: MidiNoteEvent) => void;
  action: (binding: MidiBinding, value: number) => void;
  memory: (slot: number) => void;
}

/** Preserve ownership of held controls until release, including disconnect and Memory changes. */
export class DeskMidiDispatcher {
  private readonly notes = new Map<string, DeskMessage>();
  private readonly held = new Map<string, MidiBinding>();
  private readonly callbacks: Dispatch;
  constructor(callbacks: Dispatch) { this.callbacks = callbacks; }

  dispatch(message: DeskMessage, timestamp: number, config: {
    bindings: MidiBinding[]; notes:boolean; voiceChannel:number; programChange:boolean; controlChannel:number;
  }) {
    const { type, channel, number, value } = message;
    if (type === 'pc') {
      if (config.programChange && channel === config.controlChannel && number < 99) this.callbacks.memory(number + 1);
      return;
    }
    if (type === 'cc' && (number === 120 || number === 123)) {
      this.release(message.portId);
      return;
    }
    const key = sourceKey(message);
    const binding = this.held.get(key) ?? config.bindings.find(b => sourceKey(b) === key);
    if (binding) {
      if (binding.mode === 'continuous') { this.callbacks.action(binding,value); return; }
      if (value >= (type === 'cc' ? 64 : 1)) {
        if (!this.held.has(key)) {
          this.held.set(key,binding);
          this.callbacks.action(binding,value);
        }
      } else this.releaseControl(key,binding);
    } else if (type === 'note' && config.notes && channel === config.voiceChannel) {
      if (value === 0) this.releaseNote(key,timestamp);
      else {
        const heldElsewhere = [...this.notes.entries()].some(([k,n]) => k !== key && n.number === number && n.channel === channel);
        this.notes.set(key,message);
        if (!heldElsewhere) this.callbacks.note({channel,note:number,velocity:value/127,noteOn:true,timeStampMs:timestamp});
      }
    }
  }
  release(portId?: string) {
    for (const [key,b] of this.held) if (!portId || b.portId === portId) this.releaseControl(key,b);
    for (const [key,n] of this.notes) if (!portId || n.portId === portId) this.releaseNote(key,performance.now());
  }
  private releaseControl(key:string,b:MidiBinding) {
    if (this.held.delete(key) && b.mode === 'momentary' && switchTarget(b.target)) this.callbacks.action(b,0);
  }
  private releaseNote(key:string,timeStampMs:number) {
    const n = this.notes.get(key);
    if (!n) return;
    this.notes.delete(key);
    if (![...this.notes.values()].some(other => other.number === n.number && other.channel === n.channel))
      this.callbacks.note({channel:n.channel,note:n.number,velocity:0,noteOn:false,timeStampMs});
  }
}
