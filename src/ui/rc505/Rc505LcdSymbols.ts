import type { LcdPoint, Rc505LcdRaster } from './Rc505LcdRaster'

/** Draw a category pictogram centered on the native LCD pixel grid. */
export function drawLcdCategorySymbol(raster: Pick<Rc505LcdRaster, 'fillRect' | 'line' | 'polygon' | 'circle'>, key: string, centerX: number, centerY: number): void {
  const x = Math.round(centerX), y = Math.round(centerY)
  const line = (x1: number, y1: number, x2: number, y2: number) => raster.line(x + x1, y + y1, x + x2, y + y2)
  const rect = (left: number, top: number, width: number, height: number) => raster.fillRect(x + left, y + top, width, height)
  const box = (left: number, top: number, right: number, bottom: number) => {
    line(left, top, right, top); line(right, top, right, bottom)
    line(right, bottom, left, bottom); line(left, bottom, left, top)
  }
  const poly = (points: readonly LcdPoint[], filled = false) => raster.polygon(points.map(([px, py]) => [x + px, y + py] as const), 1, filled)
  const circle = (cx: number, cy: number, radius: number, filled = false) => raster.circle(x + cx, y + cy, radius, 1, filled)

  switch (key) {
    case 'ctl-func':
      poly([[-12, -10], [-2, -10], [-3, -5], [-3, 5], [-11, 5], [-11, -5]])
      rect(-13, 7, 12, 2); box(2, -2, 12, 11); rect(4, 0, 7, 2); rect(4, 3, 7, 7); break
    case 'assign':
      circle(-8, -4, 6); rect(-11, 1, 7, 2); rect(-10, 5, 5, 2)
      for (const dx of [1, 9]) {
        rect(dx - 3, -2, 5, 2); rect(dx, -1, 2, 8)
        poly([[dx - 3, 6], [dx + 4, 6], [dx, 10]], true)
      }
      break
    case 'usb':
      rect(-9, 0, 17, 2); circle(-10, 0, 2, true); poly([[7, -3], [11, 0], [7, 3]], true)
      line(-5, 0, -1, -4); line(-1, -4, 3, -4); circle(4, -4, 1, true); line(-2, 1, 2, 5); rect(2, 4, 3, 3); break
    case 'midi':
      circle(0, 0, 8); line(-2, -8, -2, -6); line(2, -8, 2, -6)
      circle(-5, -1, 1, true); circle(-3, 3, 1, true); circle(0, 4, 1, true); circle(3, 3, 1, true); circle(5, -1, 1, true); break
    case 'start-here':
      box(-7, -7, 7, 7); poly([[-2, -4], [4, 0], [-2, 4]], true); break
    case 'project':
      poly([[-8, -5], [-2, -5], [0, -3], [8, -3], [8, 6], [-8, 6]]); line(-8, -2, 8, -2); break
    case 'performance':
      circle(-5, 0, 3, true); line(-1, 0, 1, 0); line(1, 0, 3, -5); line(3, -5, 5, 5); line(5, 5, 7, 0); line(7, 0, 8, 0); break
    case 'native-load':
      box(-5, -5, 5, 5); line(-2, -8, -2, -5); line(2, -8, 2, -5); line(-2, 5, -2, 8); line(2, 5, 2, 8)
      line(-8, -2, -5, -2); line(-8, 2, -5, 2); line(5, -2, 8, -2); line(5, 2, 8, 2)
      line(-3, 2, -1, -2); line(-1, -2, 1, 2); line(-2, 0, 0, 0); line(2, -2, 2, 2); line(2, 2, 4, 2); break
  }
}
