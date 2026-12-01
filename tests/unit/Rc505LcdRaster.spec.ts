import { describe, expect, it } from 'vitest'
import { Rc505LcdRaster } from '../../src/ui/rc505/Rc505LcdRaster'

const at = (raster: Rc505LcdRaster, x: number, y: number) => raster.pixels[y * raster.width + x]

describe('Rc505LcdRaster', () => {
  it('clips rectangles and enforces binary writes', () => {
    const r = new Rc505LcdRaster()
    r.fillRect(-2, -1, 4, 3)
    expect(r.pixels.reduce((a, b) => a + b, 0)).toBe(4)
    expect(at(r, 1, 1)).toBe(1)
    r.setPixel(1, 1, 0)
    expect(at(r, 1, 1)).toBe(0)
    expect(() => r.clear(2 as 0)).toThrow(RangeError)
  })
  it('draws inclusive lines, filled polygons, and circles', () => {
    const r = new Rc505LcdRaster()
    r.line(1, 1, 3, 3)
    expect([at(r, 1, 1), at(r, 2, 2), at(r, 3, 3)]).toEqual([1, 1, 1])
    r.polygon([[5, 5], [9, 5], [9, 9], [5, 9]], 1, true)
    expect(at(r, 7, 7)).toBe(1)
    expect(at(r, 9, 9)).toBe(1)
    r.circle(20, 20, 3, 1, true)
    expect(at(r, 20, 20)).toBe(1)
    expect(at(r, 23, 20)).toBe(1)
    expect(at(r, 24, 20)).toBe(0)
  })
  it('allocates and clips at the selected physical resolution', () => {
    for (const factor of [1, 2, 4, 8, 16]) {
      const r = new Rc505LcdRaster(128 * factor, 64 * factor)
      expect(r.pixels.length).toBe(128 * 64 * factor * factor)
      r.fillRect(r.width - 1, r.height - 1, 2, 2)
      expect(r.pixels[r.pixels.length - 1]).toBe(1)
      const rgba = new Uint8ClampedArray(r.pixels.length * 4)
      r.writeRgba(rgba, [2, 3, 4], [5, 6, 7])
      expect(Array.from(rgba.slice(-4))).toEqual([5, 6, 7, 255])
      expect(Array.from(rgba.slice(0, 4))).toEqual([2, 3, 4, 255])
    }
    expect(() => new Rc505LcdRaster(0, 64)).toThrow(RangeError)
  })
  it('handles an unaligned output view and palette changes', () => {
    const r = new Rc505LcdRaster(2, 1)
    const rgba = new Uint8ClampedArray(new ArrayBuffer(9), 1, 8)
    r.setPixel(1, 0)
    r.writeRgba(rgba, [10, 20, 30], [40, 50, 60])
    expect(Array.from(rgba)).toEqual([10, 20, 30, 255, 40, 50, 60, 255])
    r.writeRgba(rgba, [1, 2, 3], [4, 5, 6])
    expect(Array.from(rgba)).toEqual([1, 2, 3, 255, 4, 5, 6, 255])
  })
  it('expands into a reusable opaque RGBA buffer', () => {
    const r = new Rc505LcdRaster()
    const rgba = new Uint8ClampedArray(128 * 64 * 4)
    r.setPixel(1, 0)
    r.writeRgba(rgba, [1, 2, 3], [4, 5, 6])
    expect(Array.from(rgba.slice(0, 8))).toEqual([1, 2, 3, 255, 4, 5, 6, 255])
    r.clear(1)
    r.writeRgba(rgba, [1, 2, 3], [4, 5, 6])
    expect(Array.from(rgba.slice(0, 4))).toEqual([4, 5, 6, 255])
    expect(() => r.writeRgba(new Uint8ClampedArray(4), [0, 0, 0], [1, 1, 1])).toThrow(RangeError)
  })
})



it('paints a bound ImageData buffer without a separate conversion pass', () => {
  const frame = new Rc505LcdRaster(256, 128)
  const out = new Uint8ClampedArray(frame.width * frame.height * 4)
  const expected = new Uint8ClampedArray(out.length)
  const off = [39, 39, 106] as const
  const on = [238, 240, 255] as const
  frame.bindRgba(out, off, on)
  frame.clear()
  frame.fillRect(-2, 2, 15, 16)
  frame.circle(50, 20, 5, 1, true)
  frame.line(0, 0, 63, 60)
  frame.setPixel(60, 60)
  frame.fillRect(4, 4, 4, 4, 0)
  frame.writeRgba(expected, off, on)
  expect(out.every((value, index) => value === expected[index])).toBe(true)
})
