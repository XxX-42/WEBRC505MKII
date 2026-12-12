// Stable order shared by the Native HTTP and Browser worklet adapters.
// Measure -1 is free, 0 automatic, -2..-5 half through sixteenth notes.
export interface Rc505TrackSettings {
  startMode: number
  stopMode: number
  playMode: number
  measure: number
  loopSync: number
  loopMode: number
  tempoSync: number
  tempoMode: number
  speed: number
  inputMask: number
}

export interface Rc505Settings {
  tracks: Rc505TrackSettings[]
  fadeIn: number
  fadeOut: number
  loopLength: number
  singleChange: number
  speedChange: number
  syncAdjust: number
  allStart: number
  allStop: number
}

export function defaultRc505Settings(): Rc505Settings {
  return {
    tracks: Array.from({ length: 5 }, () => ({
      startMode: 0, stopMode: 0, playMode: 0, measure: -1,
      loopSync: 0, loopMode: 0, tempoSync: 0, tempoMode: 0, speed: 1, inputMask: 63,
    })),
    fadeIn: 2, fadeOut: 2, loopLength: 0, singleChange: 0,
    speedChange: 0, syncAdjust: 0, allStart: 31, allStop: 31,
  }
}

const trackKeys = ['startMode','stopMode','playMode','measure','loopSync','loopMode',
  'tempoSync','tempoMode','speed','inputMask'] as const
const globalKeys = ['fadeIn','fadeOut','loopLength','singleChange','speedChange',
  'syncAdjust','allStart','allStop'] as const

export function packRc505Settings(s: Rc505Settings): number[] {
  return [...s.tracks.flatMap(t => trackKeys.map(k => t[k])), ...globalKeys.map(k => s[k])]
}

// Reject the whole update, including out-of-range masks and malformed Memory data.
export function unpackRc505Settings(value: unknown): Rc505Settings | null {
  if (!Array.isArray(value) || value.length !== 58) return null
  const result = defaultRc505Settings()
  const max = [1,2,1,25362,1,2,1,1,2,127]
  const globalMax = [64,64,25362,2,1,1,31,31]
  for (let i = 0; i < 58; ++i) {
    const n = value[i]
    if (!Number.isInteger(n)) return null
    if (i < 50) {
      const k = i % 10
      if (n < (k === 3 ? -5 : 0) || n > max[k]!) return null
      result.tracks[Math.floor(i / 10)]![trackKeys[k]!] = n
    } else {
      if (n > globalMax[i - 50]! || (i < 52 ? n < -5 || n === -1 || n === 0 : n < 0)) return null
      result[globalKeys[i - 50]!] = n
    }
  }
  return result
}
