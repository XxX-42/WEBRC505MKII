// Separable Lanczos-3 in premultiplied RGBA. Filtering the alpha with the
// colour keeps the metal rim clean against the dark cutout.
function resizeAxis(src: Float32Array, width: number, height: number, size: number) {
  const scale = width / size;
  const support = Math.max(1, scale);
  const dst = new Float32Array(size * height * 4);
  for (let x = 0; x < size; x++) {
    const center = (x + 0.5) * scale - 0.5;
    const start = Math.max(0, Math.ceil(center - 3 * support));
    const end = Math.min(width - 1, Math.floor(center + 3 * support));
    const weights = [];
    let sum = 0;
    for (let i = start; i <= end; i++) {
      const t = (i - center) * Math.PI / support;
      const weight = t === 0 ? 1 : 3 * Math.sin(t) * Math.sin(t / 3) / (t * t);
      weights.push(weight);
      sum += weight;
    }
    // Transpose each pass so the second pass can reuse the same row filter.
    for (let y = 0; y < height; y++) {
      let r = 0, g = 0, b = 0, a = 0;
      let pos = (y * width + start) * 4;
      for (const weight of weights) {
        r += src[pos++]! * weight;
        g += src[pos++]! * weight;
        b += src[pos++]! * weight;
        a += src[pos++]! * weight;
      }
      const index = (x * height + y) * 4;
      dst[index] = r / sum;
      dst[index + 1] = g / sum;
      dst[index + 2] = b / sum;
      dst[index + 3] = a / sum;
    }
  }
  return dst;
}

export function sampleRearPart(image: HTMLImageElement, width: number, height: number): HTMLCanvasElement | undefined {
  const surface = document.createElement('canvas');
  surface.width = image.naturalWidth;
  surface.height = image.naturalHeight;
  const ctx = surface.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, surface.width, surface.height);
  const pixels = new Float32Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]!;
    pixels[i] = data[i]! * alpha;
    pixels[i + 1] = data[i + 1]! * alpha;
    pixels[i + 2] = data[i + 2]! * alpha;
    pixels[i + 3] = alpha;
  }
  const rows = resizeAxis(pixels, surface.width, surface.height, width);
  const scaled = resizeAxis(rows, surface.height, width, height);
  const result = new ImageData(width, height);
  for (let i = 0; i < scaled.length; i += 4) {
    const alpha = scaled[i + 3]!;
    if (alpha < 0.5) continue;
    result.data[i] = scaled[i]! / alpha;
    result.data[i + 1] = scaled[i + 1]! / alpha;
    result.data[i + 2] = scaled[i + 2]! / alpha;
    result.data[i + 3] = alpha;
  }
  surface.width = width;
  surface.height = height;
  ctx.putImageData(result, 0, 0);
  return surface;
}
