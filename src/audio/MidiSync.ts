/** Host-level routing. Never serialize this into a loop Memory or project archive. */
export interface MidiSyncConfig {
  inputId: string;
  outputId: string;
  receive: boolean;
  send: boolean;
  startMode: 'off' | 'rhythm' | 'all';
}

export interface MidiSyncPort {
  id: string;
  name: string;
}

export interface MidiSyncState extends MidiSyncConfig {
  inputs: MidiSyncPort[];
  outputs: MidiSyncPort[];
  clock: 'off' | 'waiting' | 'locked' | 'hold' | 'relocking';
  bpm: number | null;
  receiving: boolean;
  transmitting: boolean;
  error: string | null;
  pulsesIn?: number;
  pulsesOut?: number;
  startsIn?: number;
  startsOut?: number;
  stopsIn?: number;
  stopsOut?: number;
  hostIncarnationId?: string;
  revision?: number;
}

export interface MidiSyncService {
  read(): Promise<MidiSyncState>;
  configure(config: MidiSyncConfig, expected?: MidiSyncState): Promise<MidiSyncState>;
  requestAccess?(): Promise<void>;
}

export function midiSyncConfig({ inputId, outputId, receive, send, startMode }: MidiSyncConfig): MidiSyncConfig {
  return { inputId, outputId, receive, send, startMode };
}

export function sameMidiSyncConfig(a: MidiSyncConfig, b: MidiSyncConfig): boolean {
  return a.inputId === b.inputId && a.outputId === b.outputId && a.receive === b.receive
    && a.send === b.send && a.startMode === b.startMode;
}
