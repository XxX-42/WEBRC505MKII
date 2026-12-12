/** Stable desk IDs are independent of driver names and browser enumeration order. */
export type PatchMode = 'physical' | 'select';
export type Direction = 'input' | 'output';
export interface DeskLink { type: string; a: string | null; b: string | null }
export interface DeskBinding {
  deviceId: string;
  deviceName?: string;
  backend?: 'ASIO' | 'WASAPI';
  channel: number;
  channelCount: 1 | 2;
  tracks?: number[];
  thru?: boolean;
  rhythm?: boolean;
}
export interface AudioRoute extends DeskBinding {
  portId: string;
  rearPortId?: string;
  direction: Direction;
  connected: boolean;
  gain?: number;
  side?: 'left' | 'right';
}
export interface RoutingGraph { audioRoutes: AudioRoute[] }
export interface RoutingStatus {
  portId: string;
  online: boolean;
  level?: number;
  error?: string;
  underruns?: number;
  overruns?: number;
  driftPpm?: number;
}
export interface DeskJack {
  id: string;
  direction: Direction;
  ports: string[];
  label: [string, string];
}
export const deskJacks: DeskJack[] = [
  { id: 'desk-mic-1', direction: 'input', ports: ['desk-mic-1'], label: ['麦克风 1','Microphone 1'] },
  { id: 'desk-mic-2', direction: 'input', ports: ['desk-mic-2'], label: ['麦克风 2','Microphone 2'] },
  { id: 'desk-guitar', direction: 'input', ports: ['desk-guitar'], label: ['吉他','Guitar'] },
  { id: 'desk-keys-l', direction: 'input', ports: ['desk-keys-l','desk-keys-r'], label: ['键盘','Keyboard'] },
  { id: 'desk-pc-in', direction: 'input', ports: ['desk-pc'], label: ['USB 输入','USB input'] },
  { id: 'desk-phones', direction: 'output', ports: ['desk-phones'], label: ['耳机','Headphones'] },
  { id: 'desk-main-l', direction: 'output', ports: ['desk-main-l','desk-main-r'], label: ['主音箱','Main speakers'] },
  { id: 'desk-sub-1-l', direction: 'output', ports: ['desk-sub-1-l','desk-sub-1-r'], label: ['辅助输出 1','Sub output 1'] },
  { id: 'desk-sub-2-l', direction: 'output', ports: ['desk-sub-2-l','desk-sub-2-r'], label: ['辅助输出 2','Sub output 2'] },
  { id: 'desk-pc-out', direction: 'output', ports: ['desk-pc'], label: ['USB 输出','USB output'] },
];

export type DeskBindings = Record<string, DeskBinding>;
export function parseDeskOverrides(raw: unknown): DeskBindings {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid desk routing.');
  const result: DeskBindings = {};
  for (const [id, item] of Object.entries(raw)) {
    const b = item as DeskBinding;
    if (!deskJacks.some(j => j.id === id) || !b || typeof b.deviceId !== 'string' || !b.deviceId || b.deviceId.length > 1024
      || (b.backend !== undefined && b.backend !== 'ASIO' && b.backend !== 'WASAPI')
      || (b.deviceName !== undefined && typeof b.deviceName !== 'string')
      || !Number.isSafeInteger(b.channel) || b.channel < 1 || b.channel > 1024
      || (b.channelCount !== 1 && b.channelCount !== 2)
      || (b.tracks !== undefined && (!Array.isArray(b.tracks) || new Set(b.tracks).size !== b.tracks.length ||
        b.tracks.some(track => !Number.isInteger(track) || track < 1 || track > 5)))
      || [b.thru,b.rhythm].some(flag => flag !== undefined && typeof flag !== 'boolean')) {
      throw new Error('Invalid desk interface or channel.');
    }
    const {deviceId,deviceName,backend,channel,channelCount,tracks,thru,rhythm} = b;
    result[id] = {deviceId,channel,channelCount,...(deviceName ? {deviceName} : {}),...(backend ? {backend} : {}),
      ...(tracks ? {tracks:[...tracks]} : {}), ...(thru !== undefined ? {thru} : {}), ...(rhythm !== undefined ? {rhythm} : {})};
  }
  return result;
}

/** A dangling plug never completes a circuit. Either cable end may be picked up first. */
export function peer(links: readonly DeskLink[], id: string): string | undefined {
  const link = links.find(l => l.a === id || l.b === id);
  return (link?.a === id ? link.b : link?.a) ?? undefined;
}
export function buildDeskGraph(bindings: DeskBindings, links: readonly DeskLink[], mode: PatchMode,
  gain: (id:string) => number = () => 1): RoutingGraph {
  const audioRoutes: AudioRoute[] = [];
  for (const jack of deskJacks) {
    const binding = bindings[jack.id];
    if (!binding) continue;
    const [l,r] = jack.ports.map(p => peer(links,p));
    const rearPortId = l || r;
    const side = mode === 'physical' && jack.ports.length === 2 && (!!l !== !!r) ? (l ? 'left' : 'right') : undefined;
    audioRoutes.push({...binding, portId:jack.id, direction:jack.direction,
      connected: mode === 'select' || !!rearPortId, rearPortId, side,
      gain: rearPortId ? gain(rearPortId) : 1});
  }
  return {audioRoutes};
}

/** Host status may spell out defaults that were omitted from the request. */
export function sameDeskPatch(live: AudioRoute[] | null | undefined, proposed: AudioRoute[]): boolean {
  if (!live || live.length !== proposed.length) return false;
  const signature = (r: AudioRoute) => JSON.stringify([
    r.direction,r.backend,r.deviceId,r.channel,r.channelCount,r.connected,r.side || '',
    r.rearPortId || '',r.gain ?? 1,r.thru ?? true,r.rhythm ?? true,
    [...(r.tracks ?? [1,2,3,4,5])].sort(),
  ]);
  return proposed.every(r => live.some(other => r.portId === other.portId && signature(r) === signature(other)));
}
