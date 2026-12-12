import { ref, watch } from 'vue';

const key = 'webrc505.midiSystem.v1';
const defaults = { voiceChannel: 1, controlChannel: 1, programChange: true, notes: true };
function restore() {
  try {
    const item = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (item && [item.controlChannel,item.voiceChannel].every(n => Number.isInteger(n) && n >= 1 && n <= 16)
      && typeof item.programChange === 'boolean' && typeof item.notes === 'boolean') {
      return { voiceChannel: Number(item.voiceChannel), controlChannel: Number(item.controlChannel),
        programChange: Boolean(item.programChange), notes: Boolean(item.notes) };
    }
  } catch { /* Access blocked. */ }
  return defaults;
}
export const midiSystem = ref(restore());
watch(midiSystem, v => {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* In-memory settings. */ }
}, { deep:true });
