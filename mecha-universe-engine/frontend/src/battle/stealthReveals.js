// ================================================================
// battle/stealthReveals.js
// 破隐事件（P0-4.3）前端消费 —— 纯函数，无 Vue 依赖，便于单测自证。
//
// 后端字段真实路径（勿猜）：
//   GET /api/combat/:battleId/state → { battle: serializeStateForViewer(...) }
//   该出口的**顶层**字段 stealthReveals：
//     backend-gateway/src/utils/combatStateView.ts:216  stealthReveals: reveals
//   reveals 元素形状（backend-gateway/src/routes/combat.ts:4067 breakStealth 写入）：
//     { unitId: string, q: number, r: number, reason: 'attack'|'proximity'|'scout', at: number(ms) }
//   单位上另有镜像字段 stealth_revealed_at / stealth_revealed_q / stealth_revealed_r
//   （本模块只用数组流，不做坐标推断，避免与镜像字段口径分叉）。
//
// 存在期策略（本题定的合理值）：
//   破隐标记 = 「某人刚刚在这里被发现了」的一次性提示，属过去时事件，不与回合绑定。
//   故用**墙钟寿命**而非回合数：REVEAL_TTL_MS=20s 内全亮，最后 REVEAL_FADE_MS=6s 线性淡出。
//   理由：一次攻击/移动交互后，20 秒足够玩家用余光扫到，又远短于一次回合思考时间，
//   不会把地图长期钉花；同一坐标最多保留 1 个标记（见 ingestReveals 的坐标键）。
// ================================================================

/** 破隐原因 → 中文说明（后端 reason 枚举见 combat.ts breakStealth 调用点） */
export const REVEAL_REASON_TEXT = {
  attack: '发动攻击暴露',
  proximity: '敌军逼近暴露',
  scout: '被侦察发现',
}

/** 标记寿命（毫秒）：整段存在期 */
export const REVEAL_TTL_MS = 20000
/** 末段淡出时长（毫秒） */
export const REVEAL_FADE_MS = 6000
/** 同时保留的最大标记数（按 at 取最新） */
export const REVEAL_MAX_MARKS = 8

/** reason 文案（未知 reason 不显示乱码，回退中性文案） */
export function revealReasonText(reason) {
  const key = String(reason || '').trim()
  return REVEAL_REASON_TEXT[key] || '破隐'
}

/** 坐标键：同一坐标只保留一个标记 */
export function revealKey(q, r) {
  return `${Number(q)},${Number(r)}`
}

/**
 * 破隐标记透明度（0 = 不画）。
 * 注意用「服务端事件时间 at」而非本地到达时间，避免每次 state 刷新把寿命续期。
 */
export function revealAlpha(at, now = Date.now(), ttl = REVEAL_TTL_MS, fade = REVEAL_FADE_MS) {
  const born = Number(at)
  if (!Number.isFinite(born)) return 0
  const age = now - born
  if (age < 0) return 1 // 时钟偏差兜底：服务端时间略超前时按「刚开始」处理
  if (age >= ttl) return 0
  const fadeStart = Math.max(0, ttl - fade)
  if (age <= fadeStart) return 1
  return Math.max(0, (ttl - age) / fade)
}

/** 坐标归一到数字：null / undefined / '' / NaN 一律拒绝（Number(null)===0 会伪造 (0,n) 标记） */
function toCoord(v) {
  if (v === null || v === undefined || v === '') return NaN
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : NaN
}

/**
 * 合并服务端 stealthReveals 到本地标记表。
 * 语义：
 *   · 幂等——同一事件（同坐标 + 同 at）在后续每次 state 刷新中重复抵达时**不续期**，
 *     否则环形缓冲（后端保留最近 40 条）会让标记永不过期。
 *   · 不叠加——同坐标新事件（at 更新）只更新既有标记的 at/reason，不新增第二个。
 *   · 剔除——已过 TTL 的旧标记不进入结果集（进入战场时不会补画历史破隐）。
 *
 * @param {Array} current 本地既有标记
 * @param {Array} incoming state.stealthReveals
 * @param {number} now 当前墙钟（便于测试注入）
 * @returns {{ marks: Array, added: number }}
 */
export function ingestReveals(current, incoming, now = Date.now()) {
  const map = new Map()
  for (const m of Array.isArray(current) ? current : []) {
    if (!m) continue
    if (revealAlpha(m.at, now) <= 0) continue // 过期即弃
    map.set(revealKey(m.q, m.r), m)
  }

  let added = 0
  for (const ev of Array.isArray(incoming) ? incoming : []) {
    if (!ev) continue
    const q = toCoord(ev.q)
    const r = toCoord(ev.r)
    if (!Number.isFinite(q) || !Number.isFinite(r)) continue // 无坐标事件不可标记
    const at = Number(ev.at)
    if (!Number.isFinite(at)) continue
    if (revealAlpha(at, now) <= 0) continue // 抵达即过期（陈旧事件不画）

    const key = revealKey(q, r)
    const prev = map.get(key)
    if (prev) {
      if (at > Number(prev.at)) {
        // 同坐标的**新**破隐事件：只更新，不新增（去重不叠加）
        map.set(key, { ...prev, at, reason: String(ev.reason || prev.reason || ''), unitId: String(ev.unitId ?? prev.unitId ?? '') })
      }
      continue
    }
    map.set(key, { q, r, at, reason: String(ev.reason || ''), unitId: String(ev.unitId ?? '') })
    added++
  }

  const marks = [...map.values()]
    .sort((a, b) => Number(a.at) - Number(b.at))
    .slice(-REVEAL_MAX_MARKS)
  return { marks, added }
}

/** 标记配色（按 reason 区分，均为 r,g,b 三元组字符串，绘制时与 alpha 拼接） */
export const REVEAL_REASON_COLOR = {
  attack: '255,122,69', // 橙红：主动出手暴露
  proximity: '255,197,61', // 琥珀：被逼近暴露
  scout: '64,196,255', // 青蓝：被侦察发现
}

export function revealColor(reason) {
  return REVEAL_REASON_COLOR[String(reason || '').trim()] || '255,255,255'
}

/**
 * flat（尖顶平面坐标）→ 屏幕像素。
 * 与单元/特效渲染同一条公式：NewBattleView.vue drawVisualEffects / draw units
 *   screenX = ox + s*(iso.scaleX*flatX + iso.shearX*flatY)
 *   screenY = oy + s*(iso.shearY*flatX + iso.scaleY*flatY)
 */
export function flatToScreen(flatX, flatY, iso = {}, s = 1, ox = 0, oy = 0) {
  const scaleX = Number(iso.scaleX ?? 1)
  const scaleY = Number(iso.scaleY ?? 1)
  const shearX = Number(iso.shearX ?? 0)
  const shearY = Number(iso.shearY ?? 0)
  return {
    x: ox + s * (scaleX * flatX + shearX * flatY),
    y: oy + s * (shearY * flatX + scaleY * flatY),
  }
}

/**
 * 六边形 6 个顶点（尖顶、与格子同形）的屏幕坐标数组。
 * 供破隐标记画「这个格子被发现了」的轮廓；顶点顺序与 drawHexPath 一致
 * （-90° 起、每 60° 一个），保证与地形格轮廓重合。
 */
export function hexCornerScreenPoints(flatX, flatY, radius, iso = {}, s = 1, ox = 0, oy = 0) {
  const pts = []
  for (let i = 0; i < 6; i++) {
    const ang = (Math.PI / 3) * i - Math.PI / 2
    pts.push(flatToScreen(flatX + radius * Math.cos(ang), flatY + radius * Math.sin(ang), iso, s, ox, oy))
  }
  return pts
}

/**
 * 在已 setTransform 为单位矩阵的 ctx 上画一个破隐标记（屏幕像素空间）。
 * 只做 canvas 2D 基本操作，无 Vue/DOM 依赖 → 可用假 ctx 单测，也可在裸 canvas 页面目视自证。
 *
 * 视觉三件套（要求「不要只写数字」）：
 *   ① 与格子同形的虚线六边形圈 + 半透明填充（深色衬底 + 亮色主线双层描边，任何地形上可见）
 *   ② 中心脉冲点 + 扩散环（强调「就在这里」）
 *   ③ 文字说明：《单位名》破隐 · 原因（深色底衬 + 亮色描边，压在任何图层上都读得清）
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{flatX:number, flatY:number, radius:number, at:number, reason?:string,
 *          unitName?:string, now?:number, iso?:object, s?:number, ox?:number, oy?:number}} opts
 * @returns {number} 本次实际使用的透明度（0 = 未绘制）
 */
export function paintRevealMarker(ctx, opts) {
  const {
    flatX, flatY, radius = 24, at, reason, unitName = '',
    now = Date.now(), iso = {}, s = 1, ox = 0, oy = 0, occupied = null,
  } = opts || {}
  if (!ctx || !Number.isFinite(Number(flatX)) || !Number.isFinite(Number(flatY))) return 0
  const a = revealAlpha(at, now)
  if (a <= 0.01) return 0

  const rgb = revealColor(reason)
  const center = flatToScreen(flatX, flatY, iso, s, ox, oy)
  const pulse = 0.5 + 0.5 * Math.sin(now / 240)

  // ① 六边形轮廓
  const pts = hexCornerScreenPoints(flatX, flatY, radius, iso, s, ox, oy)
  ctx.beginPath()
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
  ctx.closePath()
  ctx.fillStyle = `rgba(${rgb},${0.16 * a})`
  ctx.fill()
  ctx.setLineDash([Math.max(3, 7 * s), Math.max(2, 4 * s)])
  ctx.strokeStyle = `rgba(3,10,26,${0.8 * a})`
  ctx.lineWidth = Math.max(3, 6 * s)
  ctx.stroke()
  ctx.strokeStyle = `rgba(${rgb},${0.95 * a})`
  ctx.lineWidth = Math.max(1.5, 2.5 * s)
  ctx.stroke()
  ctx.setLineDash([])

  // ② 中心脉冲点 + 扩散环
  ctx.beginPath()
  ctx.arc(center.x, center.y, Math.max(2, 4.5 * s * (0.85 + 0.3 * pulse)), 0, Math.PI * 2)
  ctx.fillStyle = `rgba(${rgb},${0.9 * a})`
  ctx.fill()
  ctx.beginPath()
  ctx.arc(center.x, center.y, Math.max(6, radius * s * (0.35 + 0.25 * pulse)), 0, Math.PI * 2)
  ctx.strokeStyle = `rgba(${rgb},${0.45 * a * (1 - pulse)})`
  ctx.lineWidth = Math.max(1, 2 * s)
  ctx.stroke()

  // ③ 文字说明（单位名过长时截断，避免一个超长机名把半张地图糊掉）
  const rawName = String(unitName || '').trim()
  const name = rawName.length > 8 ? `${rawName.slice(0, 8)}…` : rawName
  const label = `${name ? name + ' ' : ''}破隐 · ${revealReasonText(reason)}`
  const fontPx = Math.max(10, Math.round(11 * s))
  ctx.font = `600 ${fontPx}px "Fira Code", "PingFang SC", monospace`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const tw = ctx.measureText ? ctx.measureText(label).width : label.length * fontPx * 0.6
  const bw = tw + Math.max(10, 8 * s)
  const bh = fontPx + Math.max(6, 5 * s)
  const bx = center.x
  let by = center.y - Math.max(14, radius * s * 0.78)
  // 防互相压字：多个破隐同时出现时，标签按「上移一层」错开（occupied 由调用方跨标记传递）
  if (Array.isArray(occupied)) {
    for (let guard = 0; guard < 6; guard++) {
      const rect = { x1: bx - bw / 2, x2: bx + bw / 2, y1: by - bh / 2, y2: by + bh / 2 }
      const overlap = occupied.some((o) => !(rect.x2 < o.x1 || rect.x1 > o.x2 || rect.y2 < o.y1 || rect.y1 > o.y2))
      if (!overlap) { occupied.push(rect); break }
      by -= bh + 3
    }
  }
  ctx.fillStyle = `rgba(4,8,18,${0.74 * a})`
  ctx.fillRect(bx - bw / 2, by - bh / 2, bw, bh)
  ctx.strokeStyle = `rgba(${rgb},${0.85 * a})`
  ctx.lineWidth = Math.max(1, 1.4 * s)
  ctx.strokeRect(bx - bw / 2, by - bh / 2, bw, bh)
  ctx.fillStyle = `rgba(255,255,255,${0.96 * a})`
  ctx.fillText(label, bx, by)
  return a
}


