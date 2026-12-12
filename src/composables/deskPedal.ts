import { onScopeDispose, watch } from 'vue';
import type { AudioMode } from '../audio/AudioEngine';
import { blankBinding, targetMode, type MidiBinding } from '../audio/deskMidi';
import type { PedalId } from '../ui/rc505/Rc505Preferences';
import { readPedal } from './useRc505Preferences';
import { useRc505Controls } from './useRc505Controls';

type Action = (binding: MidiBinding, value: number, fromPedal: boolean) => Promise<unknown>;
type Listener = (id: PedalId, value: number) => void;
let listener: Listener | undefined;
export function sendPedal(id: PedalId, value: number) {
  if (Number.isFinite(value)) listener?.(id, Math.round(Math.min(127, Math.max(0, value))));
}

export function useDeskPedal(mode: () => AudioMode, connected: () => boolean, action: Action) {
  const held = new Set<PedalId>();
  const handle: Listener = (id, value) => {
    if (!connected()) return;
    if (id.startsWith('CTL')) {
      if (value < 64) { held.delete(id); return; }
      if (held.has(id)) return;
      held.add(id);
    }
    const target = readPedal(mode(), id);
    if (target === 'OFF') return;
    void action({ ...blankBinding(0), enabled: true, target, mode: targetMode(target) }, value, true)
      .catch(error => useRc505Controls().reportError('CTL/EXP', String(error)));
  };
  listener = handle;
  watch([mode, connected], () => held.clear(), { flush: 'sync' });
  onScopeDispose(() => { if (listener === handle) listener = undefined; });
}
