import { describe, expect, it } from 'vitest'
import { defaultRc505Settings, packRc505Settings, unpackRc505Settings } from '../../src/audio/rc505Settings'

describe('RC-505 shared transport parameter contract', () => {
  it('preserves the five independent tracks and explicit mask order', () => {
    const s = defaultRc505Settings()
    const row = [0,0,0,-1,0,0,0,0,1,63]
    expect(packRc505Settings(s)).toEqual([...Array(5).fill(row).flat(), 2,2,0,0,0,0,31,31])
    s.tracks[4]!.inputMask = 64
    s.tracks[1]!.measure = -5
    s.fadeOut = -2
    s.allStart = 0b10100
    s.allStop = 0b01010
    const values = packRc505Settings(s)
    const roundTrip = unpackRc505Settings(values)
    expect(roundTrip).toEqual(s)
    expect(roundTrip!.tracks[4]).not.toBe(s.tracks[4])
    expect(values[49]).toBe(64)
    expect(values.slice(56)).toEqual([20,10])
  })
  it('rejects a bad field anywhere without partial restoration', () => {
    const values = packRc505Settings(defaultRc505Settings())
    for (let i = 0; i < values.length; i++) {
      for (const invalid of [-6, 0.5, Infinity, NaN, 25363, null, '0']) {
        expect(unpackRc505Settings(values.map((v,k) => k === i ? invalid : v))).toBeNull()
      }
    }
    expect(unpackRc505Settings(values.slice(1))).toBeNull()
    expect(unpackRc505Settings([...values, 0])).toBeNull()
    for (const [index, value] of [[1,3],[2,2],[5,3],[8,3],[9,128],[50,0],[51,-1],[56,32]] as const) {
      expect(unpackRc505Settings(values.map((v,k) => k === index ? value : v))).toBeNull()
    }
  })
})
