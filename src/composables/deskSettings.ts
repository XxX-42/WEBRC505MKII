import { ref, shallowRef } from 'vue';
import type { PatchMode, RoutingGraph } from '../audio/DeskRouting';

export const deskEnabled = typeof location !== 'undefined' && new URLSearchParams(location.search).get('wiring') === '1' && new URLSearchParams(location.search).get('ui') !== 'replica';
export const deskPanel = ref('');
export const deskSummary = ref<string[]>([]);
export const deskMode = ref<PatchMode>('physical');
export const deskNativeGraph = shallowRef<RoutingGraph>();
export const deskRefresh = ref(0);
export function showDesk(id: string) {
  deskPanel.value = id === 'desk-pc' ? 'desk-pc-in'
    : ['desk-midi', 'desk-pedal'].includes(id) ? 'midi' : id === 'audio' ? 'desk-mic-1' : id;
}
