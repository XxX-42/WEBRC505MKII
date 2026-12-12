import { midiSyncConfig, type MidiSyncConfig, type MidiSyncPort, type MidiSyncService, type MidiSyncState } from './MidiSync';
import { nativeBridgeEndpoint } from './nativeBridgeEndpoint';

function isPortList(value: unknown): value is MidiSyncPort[] {
  return Array.isArray(value) && value.every(port => typeof port?.id === 'string' && port.id && typeof port.name === 'string');
}

function isState(state: Partial<MidiSyncState>): state is MidiSyncState {
  return isPortList(state.inputs) && isPortList(state.outputs)
    && typeof state.inputId === 'string' && typeof state.outputId === 'string'
    && typeof state.send === 'boolean' && typeof state.receive === 'boolean'
    && typeof state.receiving === 'boolean' && typeof state.transmitting === 'boolean'
    && ['off', 'rhythm', 'all'].includes(state.startMode ?? '')
    && ['off', 'waiting', 'locked', 'hold', 'relocking'].includes(state.clock ?? '')
    && (state.bpm === null || Number.isFinite(state.bpm));
}

/** The host owns both ports. Reading or closing the panel never changes a route. */
export class NativeMidiSync implements MidiSyncService {
  read(): Promise<MidiSyncState> {
    return this.request({ method: 'GET' });
  }

  async configure(config: MidiSyncConfig, expected?: MidiSyncState): Promise<MidiSyncState> {
    if ((config.send && !config.outputId) || (config.receive && !config.inputId)) {
      throw new Error('Select a port for each enabled MIDI direction.');
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (expected?.hostIncarnationId) headers['X-Native-Host-Incarnation'] = expected.hostIncarnationId;
    return this.request({
      method: 'POST', headers,
      body: JSON.stringify({ ...midiSyncConfig(config), revision: expected?.revision }),
    });
  }

  private async request(init: RequestInit): Promise<MidiSyncState> {
    const response = await fetch(`${nativeBridgeEndpoint()}/v1/midi/sync`, {
      ...init, cache: 'no-store', signal: AbortSignal.timeout(5000),
    });
    const state = await response.json() as Partial<MidiSyncState> & { ok?: boolean };
    if (!response.ok || state?.ok === false) {
      throw new Error(state?.error || `Native MIDI request failed (HTTP ${response.status}).`);
    }
    if (!state || !isState(state)) throw new Error('Invalid Native MIDI status.');
    return state;
  }
}
