import rearLayers from './rc505RearLayers.json';

export const panelWidth = 1520;
export const cableRowHeight = 192;
export const peripheralHeight = 174;
const rearScale = 1518 / 1576;

export const plugs = {
  'xlr-male': { width: 34, height: 113 },
  'xlr-female': { width: 34, height: 111 },
  ts: { width: 23, height: 141 },
  trs: { width: 23, height: 138 },
  din: { width: 33, height: 97 },
  'usb-b': { width: 27, height: 89 },
  'usb-a': { width: 25, height: 64 },
  dc: { width: 20, height: 89 },
  'mini-trs': { width: 14, height: 84 },
  adapter: { width: 45, height: 93 },
} as const;

type Plug = keyof typeof plugs;
type PortClass = 'mic' | 'instrument' | 'line' | 'phones' | 'control' | 'midi-in' | 'midi-out' | 'usb' | 'power' | 'mains';
type ExternalClass = 'xlr-out' | 'audio-out' | 'audio-in' | 'headphones' | 'pedal' | 'usb-host';
type Socket = PortClass | ExternalClass;
type Jacket = 'braid' | 'blue' | 'digital' | 'power';
export type Point = { x: number; y: number };
export type EndIndex = 0 | 1;

interface CableType {
  label: readonly [string, string];
  plugs: readonly [Plug, Plug];
  ports: readonly [readonly Socket[], readonly Socket[]];
  jacket: Jacket;
  thickness: number;
}

export const cableTypes = {
  xlr: { label: ['XLR 麦克风线', 'XLR mic cable'], plugs: ['xlr-male','xlr-female'], ports: [['mic'],['xlr-out']], jacket: 'braid', thickness: 7 },
  ts: { label: ['6.35 mm 单声道线', '6.35 mm TS'], plugs: ['ts','ts'], ports: [['instrument','line','audio-out','audio-in'],['instrument','line','audio-out','audio-in']], jacket: 'blue', thickness: 6 },
  trs: { label: ['6.35 mm 双声道线', '6.35 mm TRS'], plugs: ['trs','trs'], ports: [['instrument','line','audio-out','audio-in'],['instrument','line','audio-out','audio-in']], jacket: 'digital', thickness: 6 },
  phones: { label: ['耳机线', 'Headphone lead'], plugs: ['trs','mini-trs'], ports: [['phones'],['headphones']], jacket: 'digital', thickness: 4 },
  control: { label: ['控制／表情踏板线', 'Control / expression cable'], plugs: ['trs','trs'], ports: [['control','pedal'],['control','pedal']], jacket: 'blue', thickness: 5 },
  midi: { label: ['五针 MIDI 线', '5-pin MIDI cable'], plugs: ['din','din'], ports: [['midi-in','midi-out'],['midi-in','midi-out']], jacket: 'digital', thickness: 5 },
  usb: { label: ['USB-A 转 USB-B 线', 'USB-A to USB-B'], plugs: ['usb-b','usb-a'], ports: [['usb'],['usb-host']], jacket: 'digital', thickness: 5 },
  dc: { label: ['DC 电源线', 'DC power lead'], plugs: ['dc','adapter'], ports: [['power'],['mains']], jacket: 'power', thickness: 4 },
} satisfies Record<string, CableType>;

export type CableTypeId = keyof typeof cableTypes;
export type Port = Point & { id:string; label:string; type:Socket; radius:number; zhLabel?:string };
export type End = Point & { angle:number; portId:string | null };
export interface DeskCable {
  id: number;
  type: CableTypeId;
  ends: [End, End];
}

function portClass(id: string): PortClass {
  if (id.startsWith('mic-')) return 'mic';
  if (id.startsWith('inst-')) return 'instrument';
  if (/^(main|sub-)/.test(id)) return 'line';
  if (id === 'ctl-exp') return 'control';
  if (id === 'dc-in') return 'power';
  if (id === 'midi-in' || id === 'midi-out' || id === 'usb' || id === 'phones') return id;
  throw new Error('Unmapped rear connector: ' + id);
}
function portLabel(id: string): string {
  return (id === 'ctl-exp' ? 'CTL/EXP' : id.replace(/-/g, ' ')).toUpperCase();
}

export const rearPorts: readonly Port[] = rearLayers
  .filter(layer => layer.kind === 'port')
  .map(layer => ({
    id: layer.id,
    label: portLabel(layer.id),
    type: portClass(layer.id),
    x: 1 + (layer.x + layer.width / 2) * rearScale,
    // A recessed socket can sit above the center of its mounting plate.
    y: 1 + (layer.y + (layer.contactY ?? layer.height / 2)) * rearScale,
    radius: Math.min(23, layer.width * rearScale * 0.44),
  }));

export interface EndpointState {
  label?: string;
  state?: 'online' | 'offline' | 'pending' | 'idle';
  level?: number;
}

// The visible jack, drag target, keyboard target and seated plug all use this
// coordinate. External IDs describe the virtual device, never an OS device ID.
const peripherals = [
  ['mic-1', '麦克风 1', 'Mic 1', 'xlr-out', 0, false],
  ['mic-2', '麦克风 2', 'Mic 2', 'xlr-out', 0, false],
  ['guitar', '吉他', 'Guitar', 'audio-out', 1, false],
  ['keys', '键盘', 'Keys', 'audio-out', 2, true],
  ['main', '主音箱', 'Main speakers', 'audio-in', 7, true],
  ['sub-1', '辅助输出 1', 'Sub output 1', 'audio-in', 8, true],
  ['sub-2', '辅助输出 2', 'Sub output 2', 'audio-in', 8, true],
  ['phones', '耳机', 'Headphones', 'headphones', 6, false],
  ['pedal', '踏板', 'Pedal', 'pedal', 5, false],
  ['midi', 'MIDI 控制器', 'MIDI controller', 'midi-out', 4, false],
  ['pc', '电脑', 'Computer', 'usb-host', 3, false],
] as const;

export const deskDevices = peripherals.map(([name, zh, en, type, sprite, stereo], index) => {
  const x = 22 + (index + 0.5) * (panelWidth - 44) / peripherals.length;
  const ports: Port[] = (stereo ? ['L','R'] : ['']).map(side => ({
    id: 'desk-' + name + (side ? '-' + side.toLowerCase() : ''),
    label: (en + ' ' + side).trim(),
    zhLabel: (zh + ' ' + side).trim(),
    type, x: x + (side === 'L' ? -27 : side === 'R' ? 27 : 0), y: 219,
    radius: 17,
  }));
  return { id: ports[0]!.id, x, ports, sprite, label: [zh, en] as const };
});
export const deskPorts: readonly Port[] = deskDevices.flatMap(device => device.ports);
export const patchPorts: readonly Port[] = [...rearPorts, ...deskPorts];
export const isDeskPort = (id: string | null) => !!id?.startsWith('desk-');

export function createCable(type: CableTypeId, id: number, slot: number): DeskCable {
  const x = (slot % 4) * 375 + 36;
  const y = Math.floor(slot / 4) * cableRowHeight + 211 + peripheralHeight;
  return { id, type, ends: [
    { x: x + 27, y, angle: 68, portId: null },
    { x: x + 310, y: y - 6, angle: -72, portId: null },
  ] };
}

export function cableType(type: CableTypeId): CableType {
  return cableTypes[type];
}

export function plugDimensions(cable: DeskCable, end: EndIndex) {
  return plugs[cableType(cable.type).plugs[end]];
}

export function connectionIssue(cables: readonly DeskCable[], cable: DeskCable, end: EndIndex, port: Port): 'wrong' | 'occupied' | 'direction' | null {
  if (!cableType(cable.type).ports[end].includes(port.type)) return 'wrong';
  if (cables.some(item => item.ends.some((tip, index) => tip.portId === port.id && (item.id !== cable.id || index !== end)))) return 'occupied';
  const other = patchPorts.find(candidate => candidate.id === cable.ends[end === 0 ? 1 : 0].portId);
  if (other && isDeskPort(other.id) && isDeskPort(port.id)) return 'direction';
  const audioSource = (socket: Socket) => socket === 'line' || socket === 'audio-out';
  if (other && (
    (cable.type === 'midi' && other.type === port.type)
    || ((cable.type === 'ts' || cable.type === 'trs') && audioSource(other.type) === audioSource(port.type))
  )) return 'direction';
  return null;
}

const colors: Record<Jacket,string> = { braid:'#272933', blue:'#333d50', digital:'#31343c', power:'#25262b' };
const detail = (a:Point,b:Point,c:Point,d:Point,t:number): Point => {
  const u=1-t;
  return {
    x:u*u*u*a.x+3*u*u*t*b.x+3*u*t*t*c.x+t*t*t*d.x,
    y:u*u*u*a.y+3*u*u*t*b.y+3*u*t*t*c.y+t*t*t*d.y,
  };
};

export interface PlugPose extends Point {
  angle: number;
  height: number;
  width: number;
  anchor: number;
  /** Height above the horizontal patch panel, used for shadows only. */
  rise?: number;
  onPeripheral?: boolean;
  artwork: string;
}

function pointBehind(pose:PlugPose, offset:number): Point {
  const angle=pose.angle*Math.PI/180;
  return {x:pose.x+Math.sin(angle)*offset,y:pose.y-Math.cos(angle)*offset};
}

type Curve = [Point, Point, Point, Point];

interface Lead {
  contact: Point;
  tangent: Point;
  arch?: Curve;
  shadow?: Curve;
}

function cableLead(plug: PlugPose, opposite: PlugPose): Lead {
  if (plug.rise === undefined) {
    return {
      contact: pointBehind(plug, plug.anchor - 1),
      tangent: pointBehind(plug, plug.anchor + 1),
    };
  }

  // Straight overhead, the cable gland and the original socket share a center.
  const rise = plug.rise;
  const outlet = { x: plug.x, y: plug.y };
  const paired = opposite.rise !== undefined && !!opposite.onPeripheral === !!plug.onPeripheral;
  const far = paired ? opposite : pointBehind(opposite, opposite.anchor);
  const dx = far.x - plug.x;
  const direction = paired ? -Math.sign(dx) : Math.sign(dx) || 1;
  const spread = paired ? 48 : Math.min(125, Math.abs(dx) * 0.35 + 36);
  const bend = Math.max(35 - plug.x, Math.min(panelWidth - 35 - plug.x, direction * spread));
  // External sockets face down towards the cables. Rear sockets face up.
  const drop = paired ? 165 : plug.onPeripheral
    ? -Math.max(48, Math.min(128, (far.y - plug.y) * .38))
    : Math.max(105, Math.min(189, (plug.y - far.y) * 0.51));
  const contact = { x: plug.x + bend, y: outlet.y - drop };
  const neck = { x: outlet.x + bend * 0.69, y: outlet.y - drop * 0.19 };
  const sweep = paired ? 0 : Math.max(-45, Math.min(45, (far.x - contact.x) * 0.18));
  const shoulder = { x: contact.x - sweep, y: contact.y + drop * 0.29 };
  const tangent = {
    x: contact.x + (contact.x - shoulder.x) * 2,
    y: contact.y + (contact.y - shoulder.y) * 2,
  };
  // Project the same curve onto the table. Its shadow meets the jacket at touchdown.
  const shadowPoint = (point: Point, height: number) => ({
    x: point.x + 0.54 * height + 1,
    y: point.y + 0.42 * height + 3,
  });
  return {
    contact, tangent,
    arch: [outlet, neck, shoulder, contact],
    shadow: [shadowPoint(outlet, rise), shadowPoint(neck, rise + 24),
      shadowPoint(shoulder, 0), shadowPoint(contact, 0)],
  };
}

function trace(ctx: CanvasRenderingContext2D, curves: Curve[]) {
  ctx.beginPath();
  ctx.moveTo(curves[0]![0].x, curves[0]![0].y);
  for (const [, first, second, end] of curves) {
    ctx.bezierCurveTo(first.x,first.y,second.x,second.y,end.x,end.y);
  }
}

function castPlugShadow(ctx: CanvasRenderingContext2D, plug: PlugPose, lead: Lead, thickness: number) {
  if (!lead.shadow) return;
  const [top] = lead.shadow;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.shadowColor = '#05060aac';
  ctx.shadowBlur = 9;
  ctx.strokeStyle = 'rgba(1, 2, 5, 0.65)';
  ctx.lineWidth = plug.width * 0.83;
  ctx.beginPath();
  ctx.moveTo(plug.x, plug.y);
  ctx.lineTo(top.x, top.y);
  ctx.stroke();
  trace(ctx, [lead.shadow]);
  ctx.lineWidth = thickness + 3;
  ctx.strokeStyle = 'rgba(2, 3, 6, 0.66)';
  ctx.stroke();
  ctx.restore();
}

export function paintCable(ctx: CanvasRenderingContext2D, shadows: CanvasRenderingContext2D,
  cable: DeskCable, a:PlugPose, b:PlugPose, artwork:ReadonlyMap<string,HTMLImageElement>, onDesk:boolean): void {
  const art=cableType(cable.type);
  const firstLead = cableLead(a, b);
  const lastLead = cableLead(b, a);
  const start = firstLead.contact;
  const finish = lastLead.contact;
  const span = Math.hypot(finish.x - start.x, finish.y - start.y);
  const reach = Math.min(220, span * 0.39);
  function handle(plug: PlugPose, lead: Lead) {
    if (!lead.arch) return pointBehind(plug, plug.anchor + reach);
    const dx = lead.tangent.x - lead.contact.x;
    const dy = lead.tangent.y - lead.contact.y;
    const scale = Math.min(1, reach / Math.hypot(dx, dy));
    return { x:lead.contact.x + dx * scale, y:lead.contact.y + dy * scale };
  }
  const curves: Curve[] = [[start, handle(a, firstLead), handle(b, lastLead), finish]];
  if (onDesk && Math.abs(finish.x-start.x)<150 && Math.abs(finish.y-start.y)<55) {
    const centerX=(start.x+finish.x)/2;
    const centerY=Math.min(start.y,finish.y)-47;
    const radius=48;
    const tangent=radius*0.552;
    const right={x:centerX+radius,y:centerY};
    const top={x:centerX,y:centerY-radius};
    const left={x:centerX-radius,y:centerY};
    curves.splice(0,1,
      [start,pointBehind(a,a.height+34),{x:right.x,y:right.y+tangent},right],
      [right,{x:right.x,y:right.y-tangent},{x:top.x+tangent,y:top.y},top],
      [top,{x:top.x-tangent,y:top.y},{x:left.x,y:left.y-tangent},left],
      [left,{x:left.x,y:left.y+tangent},pointBehind(b,b.height+34),finish],
    );
  }
  const elevated = !!(firstLead.arch || lastLead.arch);
  const diameter = elevated ? art.thickness * 1.8 : art.thickness;
  castPlugShadow(shadows, a, firstLead, diameter);
  castPlugShadow(shadows, b, lastLead, diameter);
  shadows.save();
  shadows.translate(1, 3);
  trace(shadows, curves);
  shadows.lineCap = 'round';
  shadows.lineWidth = diameter + 1;
  shadows.strokeStyle = '#07080b90';
  shadows.shadowColor = '#08090dcc';
  shadows.shadowBlur = 5;
  shadows.stroke();
  shadows.restore();

  if (firstLead.arch) curves.unshift(firstLead.arch);
  if (lastLead.arch) {
    const [outlet, neck, shoulder, contact] = lastLead.arch;
    curves.push([contact, shoulder, neck, outlet]);
  }
  ctx.save();
  trace(ctx, curves);
  ctx.lineCap='round';
  ctx.strokeStyle='#11121a';
  ctx.lineWidth=diameter+0.8;
  ctx.stroke();
  ctx.strokeStyle=colors[art.jacket];
  ctx.lineWidth=diameter;
  ctx.stroke();
  const texture=artwork.get(art.jacket);
  if(texture?.naturalWidth) {
    let sample=0;
    for (const [from,first,second,to] of curves) {
      const estimate=Math.hypot(first.x-from.x,first.y-from.y)
        +Math.hypot(second.x-first.x,second.y-first.y)+Math.hypot(to.x-second.x,to.y-second.y);
      const steps=Math.max(12,Math.ceil(estimate/6));
      let prev=from;
      for(let i=1;i<=steps;i++){
        const next=detail(from,first,second,to,i/steps);
        const length=Math.hypot(next.x-prev.x,next.y-prev.y);
        if(length>0.15){
          ctx.save();
          ctx.translate((next.x+prev.x)/2,(next.y+prev.y)/2);
          ctx.rotate(Math.atan2(next.y-prev.y,next.x-prev.x));
          ctx.drawImage(texture,sample,0,32,texture.naturalHeight,-length/2-0.35,-diameter/2,length+0.7,diameter);
          ctx.restore();
          sample=(sample+11)%(texture.naturalWidth-32);
        }
        prev=next;
      }
    }
  }
  if (elevated) {
    // Light stays above and to the left, even where the cable turns back on itself.
    ctx.translate(-diameter * 0.16, -diameter * 0.14);
    trace(ctx, curves);
    ctx.strokeStyle = 'rgba(210, 224, 241, 0.14)';
    ctx.lineWidth = diameter * 0.44;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(245, 248, 255, 0.12)';
    ctx.lineWidth = diameter * 0.16;
    ctx.stroke();
  }
  ctx.restore();
}
