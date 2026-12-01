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
    case 'track':
      circle(0, 0, 7); rect(1, 4, 7, 4); poly([[1, 3], [8, 5], [3, 9]], true); break
    case 'rec':
      circle(-4, -3, 4, true); poly([[1, -1], [8, 3], [1, 7]]); break
    case 'play':
      circle(-3, -2, 5); poly([[0, -3], [8, 2], [0, 7]], true); break
    case 'input-fx':
    case 'track-fx':
      box(-8, -8, 3, 4); line(-8, -2, 3, -2); rect(-5, -6, 2, 1); rect(0, -6, 2, 1)
      line(4, -4, 8, -4); line(8, -4, 8, 8); line(8, 8, -4, 8); line(-4, 8, -4, 5)
      if (key === 'track-fx') line(5, 1, 8, 1)
      break
    case 'rhythm':
      line(-7, -3, -7, 5); line(7, -3, 7, 5); line(-6, -5, 6, -5); line(-6, -1, 6, -1)
      line(-7, -3, -6, -5); line(7, -3, 6, -5); line(-7, -3, -6, -1); line(7, -3, 6, -1)
      line(-7, 5, -5, 7); line(-5, 7, 5, 7); line(5, 7, 7, 5); line(-3, 0, -3, 7); line(3, 0, 3, 7)
      line(-8, -8, -2, -3); line(8, -8, 2, -3); break
    case 'name':
      box(-8, -6, 8, 6); circle(-4, -2, 2); line(-7, 4, -6, 2); line(-6, 2, -2, 2); line(-2, 2, -1, 4)
      line(2, -3, 6, -3); line(2, 1, 6, 1); break
    case 'input':
      circle(-5, -2, 3); line(-3, -4, 3, -9); line(-1, -2, 5, -7); line(3, -9, 5, -7)
      circle(5, 2, 2); line(3, 4, -1, 8); line(4, 5, 1, 8); break
    case 'output':
      line(-8, 0, -8, -3); line(-8, -3, -6, -5); line(-6, -5, -3, -5); line(-3, -5, -1, -3); line(-1, -3, -1, 0)
      rect(-8, -1, 2, 4); rect(-3, -1, 2, 4); box(1, -1, 8, 6); circle(3, 2, 1, true); circle(6, 2, 1, true); break
    case 'mixer':
      line(-6, -8, -6, 8); line(0, -8, 0, 8); line(6, -8, 6, 8)
      rect(-8, -4, 5, 4); rect(-2, 2, 5, 4); rect(4, -2, 5, 4); break
    case 'ctl-func':
      poly([[-8, -7], [-1, -7], [-2, -3], [-2, 4], [-7, 4], [-7, -3]])
      line(-8, 6, 0, 6); box(2, -1, 8, 8); line(4, 2, 6, 2); break
    case 'assign':
      circle(-4, -3, 4); line(-6, 0, -6, 3); line(-2, 0, -2, 3); line(-6, 3, -2, 3); line(-5, 5, -3, 5)
      line(2, -1, 2, 6); line(7, -1, 7, 6); poly([[0, 4], [4, 4], [2, 8]], true); poly([[5, 4], [9, 4], [7, 8]], true); break
    case 'usb':
      line(-7, 0, 6, 0); circle(-7, 0, 2, true); poly([[5, -3], [9, 0], [5, 3]], true)
      line(-2, 0, 1, -5); line(1, -5, 3, -5); circle(4, -5, 1, true); line(0, 0, 3, 5); rect(3, 4, 3, 3); break
    case 'midi':
      circle(0, 0, 8); line(-2, -8, -2, -6); line(2, -8, 2, -6)
      circle(-5, -1, 1, true); circle(-3, 3, 1, true); circle(0, 4, 1, true); circle(3, 3, 1, true); circle(5, -1, 1, true); break
    case 'setup':
      circle(-5, 5, 3); circle(5, -5, 3); line(-3, 3, 3, -3); line(-1, 5, 5, -1); line(5, -8, 5, -5); line(5, -5, 8, -5); break
    case 'factory-reset':
      poly([[-8, 7], [-8, 0], [-4, -3], [0, 0], [4, -3], [6, -1], [6, -7], [8, -7], [8, 7]])
      rect(-5, 3, 2, 2); rect(0, 3, 2, 2); rect(5, 3, 2, 2); break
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
