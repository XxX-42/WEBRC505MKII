import { createCable, type DeskCable, type Port } from './rc505CableDesk';

// Coordinates on the 1520px wiring desk, independent of panel zoom.
export const strip = { left: 644, top: 14, width: 252, height: 84, outlets: [85.3, 149.1, 212.9], center: 42.5 };
export const outlets: Port[] = strip.outlets.map((x, i) => ({
  id: 'ac-' + (i + 1), x: strip.left + x, y: strip.top + strip.center,
  label: 'AC ' + (i + 1), type: 'mains', radius: 23,
}));
const key = 'webrc505.dc-power.v1';
type Lead = { dc: boolean; outlet: string | null };
export type PowerPatch = { enabled: boolean; leads: Lead[] };

export function powerPatch(cables: readonly DeskCable[], enabled: boolean): PowerPatch {
  const leads = cables.filter(c => c.type === 'dc' && c.ends.some(e => e.portId))
    .map(c => ({ dc: c.ends[0].portId === 'dc-in', outlet: c.ends[1].portId }));
  return { enabled, leads };
}

export function restorePower(cables: DeskCable[], patch: PowerPatch) {
  const original = cables.find(c => c.type === 'dc')!;
  patch.leads.forEach(({ dc, outlet }, i) => {
    const cable = i === 0 ? original : createCable('dc', cables.length + 1, cables.length);
    cable.ends[0].portId = dc ? 'dc-in' : null;
    cable.ends[1].portId = outlet;
    if (i) cables.push(cable);
  });
  return cables;
}

export function readPower(): PowerPatch {
  const empty = { enabled: true, leads: [] };
  try {
    const raw = localStorage.getItem(key);
    if (!raw && localStorage.getItem('webrc505.dc-connected.v1') === 'true') {
      return { enabled: true, leads: [{ dc: true, outlet: outlets[0]!.id }] };
    }
    const stored = JSON.parse(raw ?? 'null');
    if (typeof stored?.enabled !== 'boolean' || !Array.isArray(stored.leads) || stored.leads.length > outlets.length + 1) return empty;
    const occupied = new Set<string>();
    for (const lead of stored.leads) {
      if (typeof lead?.dc !== 'boolean' || (!lead.dc && !lead.outlet)) return empty;
      if (lead.dc && occupied.has('dc-in')) return empty;
      if (lead.dc) occupied.add('dc-in');
      if (lead.outlet === null) continue;
      if (!outlets.some(p => p.id === lead.outlet) || occupied.has(lead.outlet)) return empty;
      occupied.add(lead.outlet);
    }
    return stored;
  } catch { return empty; }
}

export function savePower(patch: PowerPatch) {
  try { localStorage.setItem(key, JSON.stringify(patch)); }
  catch { /* Keep the desk usable when storage is blocked. */ }
}
