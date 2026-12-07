// ================================================================
// utils/anchorClamp.js
// 浮层「按锚点定位 + 边缘翻转 + 视口夹紧」唯一实现（M14 S4-1）。
//
// 问题：点击棋子弹出的行动菜单 / 结算预览卡直接 `left: clickX, top: clickY`，
//       点在右下角时卡片整块溢出到屏幕外（右下、右上、左下、左上四个角都触发）。
// 策略（顺序即优先级）：
//   ① 首选「锚点右下」：x = anchor + offset，y = anchor + offset；
//   ② 若右侧放不下 → **水平翻转**为「锚点左侧」（x = anchor - offset - width）；
//   ③ 若下方放不下 → **垂直翻转**为「锚点上方」（y = anchor - offset - height）；
//   ④ 翻转后仍越界（卡片比可视区还大）→ 夹紧到 [bounds.left+pad, bounds.right-pad-width]。
// 纯函数，无 DOM 依赖：调用方只需把 getBoundingClientRect 量到的尺寸传进来。
// ================================================================

/**
 * @param {object} o
 * @param {number} o.anchorX 锚点 X（与 bounds 同一坐标系：建议都用视口坐标）
 * @param {number} o.anchorY 锚点 Y
 * @param {number} o.width   浮层实测宽
 * @param {number} o.height  浮层实测高
 * @param {{left:number,top:number,right:number,bottom:number}} o.bounds 可用区域
 * @param {number} [o.offset=6] 浮层与锚点的间距
 * @param {number} [o.pad=8]    与可视区边缘的最小留白
 * @param {boolean} [o.allowFlip=true] 是否允许翻转（false = 只夹紧）
 * @returns {{x:number,y:number,flippedX:boolean,flippedY:boolean,clampedX:boolean,clampedY:boolean}}
 */
export function clampAnchoredLayer({
  anchorX = 0,
  anchorY = 0,
  width = 0,
  height = 0,
  bounds,
  offset = 6,
  pad = 8,
  allowFlip = true,
} = {}) {
  const b = normalizeBounds(bounds, anchorX, anchorY)
  const w = Math.max(0, Number(width) || 0)
  const h = Math.max(0, Number(height) || 0)
  const ax = Number(anchorX) || 0
  const ay = Number(anchorY) || 0

  // ① 默认右下
  let x = ax + offset
  let y = ay + offset
  let flippedX = false
  let flippedY = false

  // ② 右侧放不下 → 翻到左侧（仅当左侧确实放得下，否则落夹紧分支）
  if (x + w > b.right - pad) {
    const flipped = ax - offset - w
    if (allowFlip && flipped >= b.left + pad) {
      x = flipped
      flippedX = true
    }
  }
  // ③ 下方放不下 → 翻到上方
  if (y + h > b.bottom - pad) {
    const flipped = ay - offset - h
    if (allowFlip && flipped >= b.top + pad) {
      y = flipped
      flippedY = true
    }
  }

  // ④ 夹紧（卡片比可视区大时，优先保证左边/上边可见）
  const clampedX = clamp(x, b.left + pad, Math.max(b.left + pad, b.right - pad - w))
  const clampedY = clamp(y, b.top + pad, Math.max(b.top + pad, b.bottom - pad - h))

  return {
    x: clampedX,
    y: clampedY,
    flippedX,
    flippedY,
    clampedX: Math.abs(clampedX - x) > 0.5,
    clampedY: Math.abs(clampedY - y) > 0.5,
  }
}

/** 归一 bounds：允许传 rect（left/right/top/bottom）或 {x,y,w,h}；缺省回退到 [0, anchor] 之后的大区间 */
function normalizeBounds(bounds, anchorX, anchorY) {
  if (bounds && Number.isFinite(bounds.left) && Number.isFinite(bounds.top)
      && Number.isFinite(bounds.right) && Number.isFinite(bounds.bottom)) {
    return bounds
  }
  if (bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
    return {
      left: bounds.x,
      top: bounds.y,
      right: bounds.x + (Number(bounds.w ?? bounds.width) || 0),
      bottom: bounds.y + (Number(bounds.h ?? bounds.height) || 0),
    }
  }
  // 无 bounds（如服务端渲染/单测）：给一个足够大的区域，等价于「只做右下定位」
  return {
    left: -Infinity,
    top: -Infinity,
    right: Number(anchorX) + 1e6,
    bottom: Number(anchorY) + 1e6,
  }
}

function clamp(v, lo, hi) {
  if (v < lo) return lo
  if (v > hi) return hi
  return v
}

/** 便捷：把 DOM 元素的视口坐标换成 bounds（少写一行重复代码） */
export function boundsOfViewport(width = 0, height = 0) {
  const w = Number(width) || (typeof window !== 'undefined' ? window.innerWidth : 0)
  const h = Number(height) || (typeof window !== 'undefined' ? window.innerHeight : 0)
  return { left: 0, top: 0, right: w, bottom: h }
}
