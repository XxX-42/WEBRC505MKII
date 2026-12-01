export type Rc505LedColor = 'off' | 'red' | 'green' | 'yellow' | 'pink' | 'blue' | 'white' | 'purple' | 'cyan';
export const RC505_LOOP_STATUS_PALETTE = [
  { label: 'OFF', color: 'off' },
  { label: 'RED', color: 'red' },
  { label: 'GREEN', color: 'green' },
  { label: 'AMBER', color: 'yellow' },
  { label: 'BLUE', color: 'blue' },
  { label: 'PURPLE', color: 'purple' },
  { label: 'CYAN', color: 'cyan' },
  { label: 'WHITE', color: 'white' },
] as const;
export type Rc505LoopStatusState = 'rec' | 'play' | 'dub' | 'stop' | 'blank';
export type Rc505LoopStatusColor = typeof RC505_LOOP_STATUS_PALETTE[number]['color'];
export type Rc505LoopStatusColors = Readonly<Record<Rc505LoopStatusState, Rc505LoopStatusColor>>;
export const DEFAULT_RC505_LOOP_STATUS_COLORS: Rc505LoopStatusColors = {
  rec: 'red', play: 'green', dub: 'yellow', stop: 'off', blank: 'off',
};

export type Rc505ControlLayer = 'NORMAL' | 'UNDO_REDO';
export type Rc505FxControlLayer = 'NORMAL' | 'EDIT' | 'BANK_SELECT';
export interface Rc505ResolvedControlState {
  enabled: boolean;
  selected: boolean;
  ledOn: boolean;
  ledColor: Rc505LedColor;
  hardwareRole: string;
  unavailableReason: string;
  /** Distinguishes observed semantics from an explicit visual approximation. */
  blink?: 'UNVERIFIED' | 'ENGINEERING_APPROXIMATION';
  /** Period used only when the state explicitly calls for a rendered blink. */
  ledBlinkPeriodMs?: number;
}
