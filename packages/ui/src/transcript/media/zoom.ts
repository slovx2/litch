// 灯箱的缩放算术：滚轮和捏合各缩多少、绕着哪一点缩。不碰页面，好单独测。
// 坐标都相对舞台中心：图在舞台里居中，再平移 offset；缩放时让指针下面的那一点留在指针下面。

export const SCALE_MIN = 0.05
export const SCALE_MAX = 8

export interface Point {
  x: number
  y: number
}

export const clampScale = (scale: number): number => Math.min(SCALE_MAX, Math.max(SCALE_MIN, scale))

/**
 * 一次滚轮事件缩放多少倍。触控板捏合在浏览器里是带 Ctrl 的滚轮，事件又密又小，按量连续缩；
 * 鼠标滚轮一格大约 100 像素，一格约 1.28 倍，单次封顶，免得一下跳太多。往上滚（deltaY < 0）是放大
 */
export function wheelFactor(deltaY: number, deltaMode: number, pinch: boolean): number {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY
  if (pinch) return Math.exp(-Math.max(-50, Math.min(50, pixels)) * 0.01)
  return Math.exp(-Math.max(-120, Math.min(120, pixels)) * 0.0025)
}

/** 从 scale 缩到 next 时，绕 point（相对舞台中心）缩放后的平移量 */
export function zoomAround(offset: Point, ratio: number, point: Point): Point {
  return {
    x: point.x - (point.x - offset.x) * ratio,
    y: point.y - (point.y - offset.y) * ratio,
  }
}

/** 两根手指之间的距离和中点 */
export function spread(a: Point, b: Point): { distance: number; middle: Point } {
  return {
    distance: Math.hypot(a.x - b.x, a.y - b.y),
    middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
  }
}
