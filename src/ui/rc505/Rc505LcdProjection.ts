import type { LcdInversion, LcdRgb } from './Rc505LcdRaster'

interface AxisCoverage {
  offsets: Uint32Array
  indices: Uint32Array
  weights: Float32Array
}

function coverage(source: number, output: number): AxisCoverage {
  const offsets = new Uint32Array(output + 1)
  const indices: number[] = []
  const weights: number[] = []
  const scale = source / output
  for (let p = 0; p < output; p++) {
    offsets[p] = indices.length
    if (scale <= 1) {
      indices.push(Math.min(source - 1, Math.floor((p + 0.5) * scale)))
      weights.push(1)
    } else {
      const start = p * scale, end = (p + 1) * scale
      for (let i = Math.floor(start); i < Math.ceil(end) && i < source; i++) {
        const weight = Math.min(end, i + 1) - Math.max(start, i)
        if (weight > 0) { indices.push(i); weights.push(weight / scale) }
      }
    }
  }
  offsets[output] = indices.length
  return { offsets, indices: Uint32Array.from(indices), weights: Float32Array.from(weights) }
}

const probe = new Uint8Array(new Uint32Array([0x01020304]).buffer)
const littleEndian = probe[0] === 4
const pack = (rgb: LcdRgb): number => littleEndian
  ? (255 << 24) | (rgb[2] << 16) | (rgb[1] << 8) | rgb[0]
  : (rgb[0] << 24) | (rgb[1] << 16) | (rgb[2] << 8) | 255

/** Area coverage for reductions, nearest pixel for enlargement. Output remains binary. */
export class Rc505LcdProjection {
  private readonly y: AxisCoverage
  private readonly firstColumn: Uint32Array
  private readonly lastColumn: Uint32Array
  private readonly firstWeight: Float32Array
  private readonly lastWeight: Float32Array
  private readonly rowPrefix: Uint32Array
  private readonly rowSample: Float32Array
  private readonly rowCoverage: Float32Array
  private readonly foregroundRow: Uint8Array
  private readonly negative: Uint8Array
  private readonly sampleX?: Uint32Array
  private readonly sampleY?: Uint32Array
  private target?: Uint8ClampedArray
  private packed?: Uint32Array

  readonly sourceWidth: number
  readonly sourceHeight: number
  readonly outputWidth: number
  readonly outputHeight: number
  readonly threshold: number

  constructor(sourceWidth: number, sourceHeight: number, outputWidth: number, outputHeight: number, threshold = 0.25, nativeGrid = false) {
    this.sourceWidth = sourceWidth
    this.sourceHeight = sourceHeight
    this.outputWidth = outputWidth
    this.outputHeight = outputHeight
    this.threshold = threshold
    if (![sourceWidth, sourceHeight, outputWidth, outputHeight].every(n => Number.isSafeInteger(n) && n > 0)) {
      throw new RangeError('LCD dimensions must be positive integers')
    }
    if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) throw new RangeError('LCD threshold must be in (0, 1]')
    // Sample inside each dot. Area pooling would thicken one-dot strokes
    // when the backing raster is larger than the physical LCD canvas.
    if (nativeGrid && outputWidth >= 128 && outputHeight >= 64) {
      this.sampleX = Uint32Array.from({ length: outputWidth }, (_, x) => Math.floor((x + .5) * sourceWidth / outputWidth))
      this.sampleY = Uint32Array.from({ length: outputHeight }, (_, y) => Math.floor((y + .5) * sourceHeight / outputHeight) * sourceWidth)
    }
    const x = coverage(sourceWidth, outputWidth)
    this.y = coverage(sourceHeight, outputHeight)
    this.firstColumn = new Uint32Array(outputWidth)
    this.lastColumn = new Uint32Array(outputWidth)
    this.firstWeight = new Float32Array(outputWidth)
    this.lastWeight = new Float32Array(outputWidth)
    this.rowPrefix = new Uint32Array(sourceWidth + 1)
    this.foregroundRow = new Uint8Array(sourceWidth)
    this.negative = new Uint8Array(outputWidth)
    this.rowSample = new Float32Array(outputWidth)
    this.rowCoverage = new Float32Array(outputWidth)
    for (let px = 0; px < outputWidth; px++) {
      const first = x.offsets[px]!, last = x.offsets[px + 1]! - 1
      this.firstColumn[px] = x.indices[first]!
      this.lastColumn[px] = x.indices[last]!
      this.firstWeight[px] = x.weights[first]!
      this.lastWeight[px] = x.weights[last]!
    }
  }

  writeRgba(source: Uint8Array, target: Uint8ClampedArray, offRgb: LcdRgb, onRgb: LcdRgb, inversions: readonly LcdInversion[] = []): void {
    if (source.length !== this.sourceWidth * this.sourceHeight || target.length !== this.outputWidth * this.outputHeight * 4) {
      throw new RangeError('LCD projection buffer has incorrect length')
    }
    if (target !== this.target) {
      this.target = target
      this.packed = target.byteOffset % 4 === 0 ? new Uint32Array(target.buffer, target.byteOffset, target.length / 4) : undefined
    }
    const off = pack(offRgb), on = pack(onRgb)
    if (this.sampleX && this.sampleY && this.packed) {
      let p = 0
      for (let y = 0; y < this.outputHeight; y++) {
        const row = this.sampleY[y]!
        for (let x = 0; x < this.outputWidth; x++) this.packed[p++] = source[row + this.sampleX[x]!] ? on : off
      }
      return
    }
    const y = this.y
    const rowSample = this.rowSample
    const rowCoverage = this.rowCoverage
    let previousRow = -1
    for (let py = 0; py < this.outputHeight; py++) {
      rowCoverage.fill(0)
      for (let yi = y.offsets[py]!; yi < y.offsets[py + 1]!; yi++) {
        const row = y.indices[yi]!
        if (row !== previousRow) {
          // Filter ink coverage in both polarities before applying the background.
          // Only copy rows intersecting inverse video. Never mutate the framebuffer.
          let normalized = false
          for (const [left, top, right, bottom] of inversions) {
            if (row < top || row >= bottom) continue
            const offset = row * this.sourceWidth
            if (!normalized) {
              for (let x = 0; x < this.sourceWidth; x++) this.foregroundRow[x] = source[offset + x]!
              normalized = true
            }
            for (let x = left; x < right; x++) this.foregroundRow[x] = 1 - source[offset + x]!
          }
          if (normalized) this.sampleRow(this.foregroundRow, 0)
          else this.sampleRow(source, row)
          previousRow = row
        }
        const weight = y.weights[yi]!
        for (let px = 0; px < this.outputWidth; px++) rowCoverage[px] = rowCoverage[px]! + rowSample[px]! * weight
      }
      this.negative.fill(0)
      const center = (py + .5) * this.sourceHeight / this.outputHeight
      const ratio = this.outputWidth / this.sourceWidth
      for (const [left, top, right, bottom] of inversions) {
        if (center >= top && center < bottom)
          this.negative.fill(1, Math.ceil(left * ratio - .5), Math.ceil(right * ratio - .5))
      }
      for (let px = 0; px < this.outputWidth; px++) {
        const lit = (rowCoverage[px]! + 1e-7 >= this.threshold) !== Boolean(this.negative[px])
        const index = py * this.outputWidth + px
        if (this.packed) this.packed[index] = lit ? on : off
        else {
          const color = lit ? onRgb : offRgb, i = index * 4
          target[i] = color[0]; target[i + 1] = color[1]; target[i + 2] = color[2]; target[i + 3] = 255
        }
      }
    }
  }

  private sampleRow(source: Uint8Array, row: number): void {
    const start = row * this.sourceWidth
    if (this.outputWidth >= this.sourceWidth) {
      for (let px = 0; px < this.outputWidth; px++) this.rowSample[px] = source[start + this.firstColumn[px]!]!
      return
    }
    // Every interior source pixel has the same weight. One prefix row replaces
    // the repeated inner scan across overlapping output pixel footprints.
    const prefix = this.rowPrefix
    let sum = 0
    for (let x = 0; x < this.sourceWidth; x++) {
      sum += source[start + x]!
      prefix[x + 1] = sum
    }
    const innerWeight = this.outputWidth / this.sourceWidth
    for (let px = 0; px < this.outputWidth; px++) {
      const left = this.firstColumn[px]!, right = this.lastColumn[px]!
      this.rowSample[px] = left === right ? source[start + left]!
        : source[start + left]! * this.firstWeight[px]! + source[start + right]! * this.lastWeight[px]!
          + (prefix[right]! - prefix[left + 1]!) * innerWeight
    }
  }

}
