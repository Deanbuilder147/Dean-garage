// ================================================================
// battle/threatRange.js
// M14 S4-3 敌方「威胁范围」层 —— 纯数据 + 纯绘制，可脱离 Vue 单测。
//
// ★ 口径（必须与 UI 文案一致，不得含糊）：
//   威胁格 = 敌方单位（当前可见、未阵亡）以其「当前站位 + 当前射程」
//            直接覆盖到的格子。它是**几何事实**，不是 AI 计划。
//
// 为什么不做「AI 下回合计划」层：
//   网关只在内部写 battle.aiActions（backend-gateway/src/routes/combat.ts:497/537/569/592），
//   而 serializeStateForViewer 的白名单从不下发该字段 → 前端根本没有权威数据可读。
//   凭空补一套「预测意图」就是把猜测画成事实，故改为「威胁范围」。
//
// 为什么不做推断：
//   不估算「移动后再攻击」的可达范围、不估算技能冷却/资源、不把可能落点画成圈。
//   未命中的格子一律不画（宁可少画，不可假画）。
//
// 计数语义：
//   cells.get(key).count = 覆盖该格的「敌单位个数」（同一单位多个技能只计一次，
//   不是技能次数），因此数字永远可追溯到具体单位，不是概率/权重。
//
// 视觉与移动环区分（M14 S4-4 已占用青蓝 / 琥珀）：
//   威胁层用「绛红色 + 斜线填空 + 点线描边」（count≥2 才加斜线与数字徽标），
//   靠「形状（斜线/点线）+ 数字」而非仅色相区分，色弱/单色截图也可辨认。
// ================================================================
import { getHexesInRange, hexDistance, getSkillRangeFields, DEFAULT_RANGE_BY_CATEGORY, HEX_RADIUS } from '../utils/hexUtils.js'

/** UI 上必须逐字显示的免责口径（团队裁定：不能让玩家误读为 AI 计划） */
export const THREAT_LAYER_NOTE = '按敌方当前射程与站位推算，不是 AI 计划'
/** 覆盖数 ≥ 该值才标数字徽标（单格 1 由配色已能看出，避免满图数字） */
export const THREAT_BADGE_MIN = 2
/** 威胁层配色（与移动环的青蓝/琥珀、技能环的冷蓝明确区隔） */
export const THREAT_STYLE = {
  fill: 'rgba(226,45,70,0.10)',
  fillStrong: 'rgba(226,45,70,0.17)',
  hatch: 'rgba(226,45,70,0.20)',
  stroke: 'rgba(255,110,128,0.55)',
  badgeBg: 'rgba(58,4,12,0.82)',
  badgeBorder: 'rgba(255,110,128,0.85)',
  badgeText: '#ff9fb0',
}

/** 这些技能类型不构成「攻击威胁」（自身增益/被动/自动化），不计入射程。
 *  ★ 真实落库数据是中文 type（NewUnitEditorView.makeUnitSkill → `type: s.type || '自动'`），
 *    故中英两份别名都要收；只写英文会在实盘上把「自动」技能当成近战威胁圈（多画一圈假圈）。 */
const NON_ATTACK_SKILL_TYPES = new Set([
  'passive', 'aura', 'trait', 'support', 'auto', 'automation', 'heal', 'buff',
  '被动', '光环', '特性', '辅助', '支援', '自动', '自动化', '治疗', '回复', '增益',
])

function toFinite(v) {
  // 显式拒绝 null / undefined / ''：Number(null)===0 会把「缺坐标」伪造成 (0,n) 威胁圈
  if (v === null || v === undefined || v === '') return NaN
  const n = Number(v)
  return Number.isFinite(n) ? n : NaN
}

/**
 * 基础攻击射程：以单位 range 做近战/远程分类信号（与组件 isBasicRanged 同口径），
 * 数值一律取 DEFAULT_RANGE_BY_CATEGORY（hexUtils 内的唯一真相源），不写字面量。
 */
export function basicAttackRangeOf(unit) {
  const r = toFinite(unit?.range)
  return (Number.isFinite(r) && r > 1) ? DEFAULT_RANGE_BY_CATEGORY.ranged : DEFAULT_RANGE_BY_CATEGORY.melee
}

/**
 * 一个敌单位的威胁环形区间集合：[{min,max,skill}]。
 * 命中判定 = ∃区间 使 min ≤ 六角距离 ≤ max（近战/远程/地图炮各自成立即算威胁）。
 * @param {object|null} unit
 * @returns {Array<{min:number,max:number,skill:string|null}>}
 */
export function enemyThreatSpans(unit) {
  // 基础攻击（无技能时也成立）
  const spans = [{ min: 0, max: basicAttackRangeOf(unit), skill: null }]
  const skills = Array.isArray(unit?.skills) ? unit.skills : []
  for (const sk of skills) {
    if (!sk || typeof sk !== 'object') continue
    // ★ 首选网关在 /state 里派生的 action_type（A · skills[] 元数据，见 combatStateView.enrichSkillForView）：
    //   只有 attack 类才构成威胁；这是权威口径，不再靠 type 的中文值猜。
    const actionType = (sk.action_type || sk.actionType || '').toString().toLowerCase()
    if (actionType) {
      if (actionType !== 'attack') continue
    } else {
      // 旧数据回退（state 尚未派生 action_type 时）：按类型/伤害类型粗筛，宁多勿漏。
      const typeKey = (sk.type || sk.typeLabel || '').toString().toLowerCase()
      if (NON_ATTACK_SKILL_TYPES.has(typeKey)) continue
    }
    // 纯治疗/回复类：damageType=HEAL（编辑器 inferDamageType 按属性推导）→ 不是威胁
    const damageType = (sk.damageType || sk.damage_type || '').toString().toUpperCase()
    if (damageType === 'HEAL') continue
    // 词条侧目标过滤：target_filter（新）/ targetType（旧）任一为 ally/self → 增益友方 ≠ 威胁
    const targetFilter = (sk.target_filter || sk.targetFilter || '').toString().toLowerCase()
    const targetType = (sk.targetType || sk.target_type || '').toString().toLowerCase()
    if (['ally', 'self'].includes(targetFilter) || ['ally', 'self'].includes(targetType)) continue
    const f = getSkillRangeFields(sk)
    if (!Number.isFinite(f.maxRange) || f.maxRange <= 0) continue // auto 类 (0) 不构成威胁
    // 技能名：优先派生 key（key ?? skill_key ?? name），缺失时不编造
    spans.push({ min: Math.max(0, Number(f.minRange) || 0), max: f.maxRange, skill: sk.key || sk.skill_key || sk.name || null })
  }
  return spans
}

/**
 * 汇总威胁格：key=`q,r` → { count, names }。
 * @param {{enemies?:Array, width?:number, height?:number}} opts
 * @returns {{cells:Map<string,{count:number,names:string[]}>, enemyCount:number, cellCount:number, maxCover:number}}
 */
export function buildThreatMap({ enemies, width, height } = {}) {
  const cells = new Map()
  const list = Array.isArray(enemies) ? enemies : []
  let enemyCount = 0
  let maxCover = 0
  for (const u of list) {
    const q = toFinite(u?.q)
    const r = toFinite(u?.r)
    if (!Number.isFinite(q) || !Number.isFinite(r)) continue // 缺坐标 → 不产生任何格（拒绝 Number(null)=0）
    const own = new Set()
    for (const span of enemyThreatSpans(u)) {
      if (!Number.isFinite(span.max) || span.max <= 0) continue
      for (const h of getHexesInRange(q, r, span.max)) {
        if (Number.isFinite(width) && (h.q < 0 || h.q >= width)) continue
        if (Number.isFinite(height) && (h.r < 0 || h.r >= height)) continue
        const d = hexDistance(q, r, h.q, h.r)
        if (d === 0) continue            // 自身所在格不算被自己威胁
        if (d < span.min) continue        // min_range 盲区：打不到就不画
        own.add(`${h.q},${h.r}`)
      }
    }
    if (own.size === 0) continue
    enemyCount++
    for (const key of own) {
      const cur = cells.get(key)
      if (cur) {
        cur.count++
        cur.names.push(u.name || '敌单位')
      } else {
        cells.set(key, { count: 1, names: [u.name || '敌单位'] })
      }
    }
  }
  for (const v of cells.values()) if (v.count > maxCover) maxCover = v.count
  return { cells, enemyCount, cellCount: cells.size, maxCover }
}

/** 单元格文案（悬停/无障碍标题用）：明确列出是哪几个单位覆盖 */
export function coverageText(entry) {
  if (!entry || !entry.count) return ''
  const names = (entry.names || []).filter(Boolean)
  if (entry.count === 1) return `可被 ${names[0] || '1 个敌单位'} 覆盖`
  return `可被 ${entry.count} 个敌单位覆盖：${names.join('、')}`
}

// ---------------- 绘制（纯 Canvas，无 Vue 依赖） ----------------

function hexPath(ctx, cx, cy, radius) {
  ctx.beginPath()
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 2
    const px = cx + radius * Math.cos(a)
    const py = cy + radius * Math.sin(a)
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
}

/**
 * 画一格威胁填充（在 ISO 平面内调用，cx/cy 为 flat 坐标）。
 * count≥2 → 加斜线填空（形状维度区分于移动环的纯色填充）。
 * @param {{cx:number,cy:number,count?:number,radius?:number,alpha?:number}} opts
 *   alpha<1 用于「移动模式把威胁层压到背景」（团队裁定 0.45），移动环仍是主信息。
 */
export function paintThreatCell(ctx, { cx, cy, count = 1, radius = HEX_RADIUS, alpha = 1 } = {}) {
  const r = Number.isFinite(Number(radius)) ? Number(radius) : HEX_RADIUS
  const a = Number.isFinite(Number(alpha)) ? Math.max(0, Math.min(1, Number(alpha))) : 1
  const strong = count >= THREAT_BADGE_MIN
  ctx.save()
  if (a < 1) ctx.globalAlpha = a
  hexPath(ctx, cx, cy, r)
  ctx.fillStyle = strong ? THREAT_STYLE.fillStrong : THREAT_STYLE.fill
  ctx.fill()
  if (strong) {
    ctx.save()
    ctx.clip()
    ctx.strokeStyle = THREAT_STYLE.hatch
    ctx.lineWidth = 1
    const step = 7
    for (let i = -r; i <= r; i += step) {
      ctx.beginPath()
      ctx.moveTo(cx + i - r, cy - r)
      ctx.lineTo(cx + i + r, cy + r)
      ctx.stroke()
    }
    ctx.restore()
  }
  // 点线描边（压在填充之上，保证逐格可清点；与填充同 alpha，避免「边亮内虚」）
  hexPath(ctx, cx, cy, r)
  ctx.strokeStyle = THREAT_STYLE.stroke
  ctx.lineWidth = 1.5
  ctx.setLineDash([2, 4])
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()
}

/**
 * 覆盖计数徽标（屏幕像素空间，文字不随 ISO 剪切变形）。
 * 只有 count ≥ THREAT_BADGE_MIN 才画 —— 数字永远对应「几个敌单位」，不是概率。
 * alpha：移动模式整体压暗时徽标只压到 0.75（数字是最后的可读锚点，不能和填充一起糊掉）。
 */
export function paintThreatBadge(ctx, { flatX, flatY, count, iso, s = 1, ox = 0, oy = 0, radius = HEX_RADIUS, alpha = 1 } = {}) {
  if (!Number.isFinite(count) || count < THREAT_BADGE_MIN) return false
  if (!iso || !Number.isFinite(Number(flatX)) || !Number.isFinite(Number(flatY))) return false
  const a = Number.isFinite(Number(alpha)) ? Math.max(0, Math.min(1, Number(alpha))) : 1
  const badgeAlpha = Math.max(a, 0.75)
  const screenX = ox + s * (iso.scaleX * flatX + iso.shearX * flatY)
  const screenY = oy + s * (iso.shearY * flatX + iso.scaleY * flatY)
  const bx = screenX + s * radius * 0.55
  const by = screenY - s * radius * 0.55
  const br = Math.max(7, Math.min(13, 8.5 * s))
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  if (badgeAlpha < 1) ctx.globalAlpha = badgeAlpha
  // 外圈暗色晕：徽标常压在单位棋子上，先铺一圈暗底保证数字在任意精灵上都可读
  ctx.beginPath()
  ctx.arc(bx, by, br + 2.5, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(6,4,8,0.55)'
  ctx.fill()
  ctx.beginPath()
  ctx.arc(bx, by, br, 0, Math.PI * 2)
  ctx.fillStyle = THREAT_STYLE.badgeBg
  ctx.fill()
  ctx.strokeStyle = THREAT_STYLE.badgeBorder
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.fillStyle = THREAT_STYLE.badgeText
  ctx.font = `bold ${Math.round(br * 1.15)}px monospace`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(`×${count}`, bx, by)
  ctx.restore()
  return true
}
