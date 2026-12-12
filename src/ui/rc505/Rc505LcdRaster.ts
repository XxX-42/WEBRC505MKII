export const RC505_LCD_WIDTH = 128
export const RC505_LCD_HEIGHT = 64

export type LcdPixel = 0 | 1
export type LcdInversion = readonly [left: number, top: number, right: number, bottom: number]
export type LcdPoint = readonly [number, number]
export type LcdRgb = readonly [number, number, number]

const byteOrderProbe = new Uint8Array(new Uint32Array([0x01020304]).buffer)
const littleEndian = byteOrderProbe[0] === 4
const pack = (rgb: LcdRgb): number => littleEndian
  ? (255 << 24) | (rgb[2] << 16) | (rgb[1] << 8) | rgb[0]
  : (rgb[0] << 24) | (rgb[1] << 16) | (rgb[2] << 8) | 255

/** A native-resolution, binary framebuffer. All drawing is clipped to the display. */
export class Rc505LcdRaster {
  readonly width: number
  readonly height: number
  readonly inversions: LcdInversion[] = []
  readonly pixels: Uint8Array
  private rgbaTarget?: Uint8ClampedArray
  private rgbaWords?: Uint32Array
  private directRgba?: Uint32Array
  private directPalette: readonly [number, number] = [0, 0]

  constructor(width = RC505_LCD_WIDTH, height = RC505_LCD_HEIGHT) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || !Number.isSafeInteger(width * height)) {
      throw new RangeError('LCD dimensions must be positive safe integers')
    }
    this.width = width
    this.height = height
    this.pixels = new Uint8Array(width * height)
  }

  private check(value: LcdPixel): void {
    if (value !== 0 && value !== 1) throw new RangeError('LCD pixels must be 0 or 1')
  }

  clear(value: LcdPixel = 0): void {
    this.check(value)
    this.inversions.length = 0
    this.pixels.fill(value)
    this.directRgba?.fill(this.directPalette[value])
  }

  setPixel(x: number, y: number, value: LcdPixel = 1): void {
    this.check(value)
    x = Math.round(x); y = Math.round(y)
    if (x >= 0 && x < this.width && y >= 0 && y < this.height) {
      const index = y * this.width + x
      this.pixels[index] = value
      if (this.directRgba) this.directRgba[index] = this.directPalette[value]
    }
  }

  fillRect(x: number, y: number, width: number, height: number, value: LcdPixel = 1): void {
    this.check(value)
    x = Math.round(x); y = Math.round(y); width = Math.round(width); height = Math.round(height)
    if (width <= 0 || height <= 0) return
    const left = Math.max(0, x), right = Math.min(this.width, x + width)
    const top = Math.max(0, y), bottom = Math.min(this.height, y + height)
    if (left >= right || top >= bottom) return
    const direct = this.directRgba
    const color = this.directPalette[value]
    for (let row = top; row < bottom; row++) {
      const start = row * this.width
      this.pixels.fill(value, start + left, start + right)
      direct?.fill(color, start + left, start + right)
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, value: LcdPixel = 1): void {
    this.check(value)
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1)
    const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1
    const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1
    let error = dx + dy
    while (true) {
      this.setPixel(x0, y0, value)
      if (x0 === x1 && y0 === y1) break
      const twice = 2 * error
      if (twice >= dy) { error += dy; x0 += sx }
      if (twice <= dx) { error += dx; y0 += sy }
    }
  }

  polygon(points: readonly LcdPoint[], value: LcdPixel = 1, filled = false): void {
    this.check(value)
    if (points.length < 2) return
    const vertices = points.map(([x, y]) => [Math.round(x), Math.round(y)] as const)
    if (filled && vertices.length >= 3) {
      const minY = Math.max(0, Math.min(...vertices.map(p => p[1])))
      const maxY = Math.min(this.height - 1, Math.max(...vertices.map(p => p[1])))
      for (let y = minY; y <= maxY; y++) {
        const crossings: number[] = []
        for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
          const [x1, y1] = vertices[j]!, [x2, y2] = vertices[i]!
          if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) crossings.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1))
        }
        crossings.sort((a, b) => a - b)
        for (let i = 0; i + 1 < crossings.length; i += 2) {
          const left = Math.ceil(crossings[i]!), right = Math.floor(crossings[i + 1]!)
          this.fillRect(left, y, right - left + 1, 1, value)
        }
      }
    }
    for (let i = 0; i < vertices.length; i++) {
      const [x0, y0] = vertices[i]!, [x1, y1] = vertices[(i + 1) % vertices.length]!
      this.line(x0, y0, x1, y1, value)
    }
  }

  circle(cx: number, cy: number, radius: number, value: LcdPixel = 1, filled = false): void {
    this.check(value)
    cx = Math.round(cx); cy = Math.round(cy); radius = Math.round(radius)
    if (radius < 0) return
    let x = radius, y = 0, error = 1 - radius
    while (x >= y) {
      if (filled) {
        this.fillRect(cx - x, cy + y, x * 2 + 1, 1, value); this.fillRect(cx - x, cy - y, x * 2 + 1, 1, value)
        this.fillRect(cx - y, cy + x, y * 2 + 1, 1, value); this.fillRect(cx - y, cy - x, y * 2 + 1, 1, value)
      } else {
        for (const [dx, dy] of [[x,y], [y,x], [-y,x], [-x,y], [-x,-y], [-y,-x], [y,-x], [x,-y]] as LcdPoint[]) this.setPixel(cx + dx, cy + dy, value)
      }
      y++
      if (error < 0) error += 2 * y + 1
      else { x--; error += 2 * (y - x) + 1 }
    }
  }

  /** Bind an aligned ImageData buffer for painting both representations in one pass. */
  bindRgba(target: Uint8ClampedArray, offRgb: LcdRgb, onRgb: LcdRgb): void {
    if (target.length !== this.pixels.length * 4 || target.byteOffset % 4 !== 0) {
      throw new RangeError('RGBA target must match the framebuffer and be word aligned')
    }
    this.writeRgba(target, offRgb, onRgb)
    this.directRgba = this.rgbaWords
    this.directPalette = [pack(offRgb), pack(onRgb)]
  }

  /** Expand the binary buffer into an existing RGBA buffer, with no allocation. */
  writeRgba(target: Uint8ClampedArray, offRgb: LcdRgb, onRgb: LcdRgb): void {
    if (target.length !== this.pixels.length * 4) throw new RangeError('RGBA buffer has incorrect length')
    // ImageData is normally aligned. Cache its packed view so repeated paints allocate nothing.
    if (target !== this.rgbaTarget) {
      this.rgbaTarget = target
      this.rgbaWords = target.byteOffset % 4 === 0
        ? new Uint32Array(target.buffer, target.byteOffset, this.pixels.length)
        : undefined
    }
    const off = pack(offRgb), on = pack(onRgb)
    const words = this.rgbaWords
    for (let y = 0; y < this.height; y++) {
      const end = (y + 1) * this.width
      let start = y * this.width
      while (start < end) {
        const value = this.pixels[start]
        let next = start + 1
        while (next < end && this.pixels[next] === value) next++
        if (words) words.fill(value ? on : off, start, next)
        else {
          const color = value ? onRgb : offRgb
          for (let i = start * 4; i < next * 4; i += 4) {
            target[i] = color[0]; target[i + 1] = color[1]; target[i + 2] = color[2]; target[i + 3] = 255
          }
        }
        start = next
      }
    }
  }
}
