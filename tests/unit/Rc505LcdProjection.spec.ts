import { describe, expect, it } from 'vitest'
import { Rc505LcdProjection } from '../../src/ui/rc505/Rc505LcdProjection'

const off = [1, 2, 3] as const, on = [20, 30, 40] as const

describe('Rc505LcdProjection', () => {
  it('preserves a quarter-coverage thin stroke where nearest sampling misses it', () => {
    const p = new Rc505LcdProjection(4, 4, 1, 1)
    const source = new Uint8Array(16)
    for (let y = 0; y < 4; y++) source[y * 4] = 1
    const target = new Uint8ClampedArray(4)
    p.writeRgba(source, target, off, on)
    expect(Array.from(target)).toEqual([20, 30, 40, 255])
    source[0] = 0
    p.writeRgba(source, target, off, on)
    expect(Array.from(target)).toEqual([1, 2, 3, 255])
  })
  it('weights fractional source overlap and enlarges with nearest sampling', () => {
    const p = new Rc505LcdProjection(3, 1, 2, 2, 0.5)
    const target = new Uint8ClampedArray(16)
    p.writeRgba(new Uint8Array([0, 1, 0]), target, off, on)
    expect(Array.from(target)).toEqual([1, 2, 3, 255, 1, 2, 3, 255, 1, 2, 3, 255, 1, 2, 3, 255])
    p.writeRgba(new Uint8Array([1, 0, 1]), target, off, on)
    expect(Array.from(target)).toEqual([20, 30, 40, 255, 20, 30, 40, 255, 20, 30, 40, 255, 20, 30, 40, 255])
  })
  it('handles an unaligned reusable buffer and rejects mismatched sizes', () => {
    const p = new Rc505LcdProjection(1, 1, 1, 1)
    const target = new Uint8ClampedArray(new ArrayBuffer(5), 1, 4)
    p.writeRgba(new Uint8Array([1]), target, off, on)
    expect(Array.from(target)).toEqual([20, 30, 40, 255])
    expect(() => p.writeRgba(new Uint8Array(2), target, off, on)).toThrow(RangeError)
  })
})

it.each([1, 2, 4, 8, 16])('preserves inverse foreground at the same phase for %ix', scale => {
  const width = 32 * scale, height = 18 * scale
  const projection = new Rc505LcdProjection(width, height, 47, 26, .22)
  const normal = new Uint8Array(width * height).map((_, i) => Number((i % 7) < 2))
  const inverted = normal.map(v => 1 - v)
  const a = new Uint8ClampedArray(47 * 26 * 4), b = a.slice()
  projection.writeRgba(normal, a, off, on)
  projection.writeRgba(inverted, b, on, off, [[0, 0, width, height]])
  expect(b).toEqual(a)
  expect(inverted.every((v, index) => v === 1 - normal[index]!)).toBe(true)
  projection.writeRgba(normal, b, off, on)
  expect(b).toEqual(a)
})
