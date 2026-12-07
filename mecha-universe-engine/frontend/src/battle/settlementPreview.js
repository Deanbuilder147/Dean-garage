// ================================================================
// battle/settlementPreview.js
// 结算预览卡的数据层（M14 S4-2）——**只搬运权威预览数据，绝不在前端重算伤害**。
//
// 权威来源（唯一）：
//   @mecha/shared-kernel 的 enumerateSkillHitCells
//   → shared-kernel/dist/combatQuery.js:419（源码 shared-kernel/src/combatQuery.ts）
//   它枚举的「命中格集合」与结算侧 computeAOECells 逐格相等，由
//   scripts/preview-settlement-parity.test.mjs 离线校验（含 PREVIEW_MUTATE=1 敏感度自证）。
//   本文件只做：调这个函数 + 把命中格与场上单位求交 + 起个中文说明。
//
// ⚠️ 伤害数字：权威实现已就绪 —— 网关 `POST /api/combat/:battleId/preview-attack`
//   （只读干跑、复用真实结算路径、零副作用、不吃骰子序列，返回 final_damage/targets/
//   hit_cells/dice_required/formula）。前端**只展示**该响应的值，绝不自行推算。
//   接口失败/被拒/未选技能 → 一律回到「预览不可用：<原因>」，不编数字。
//   本文件负责：构造请求体（buildPreviewRequest）、把响应翻成卡片文案（formatServerPreview）、
//   把错误码翻成中文原因（previewErrorText）—— 全部纯函数，可脱离 Vue 单测。
// ================================================================

import { enumerateSkillHitCells } from '@mecha/shared-kernel/combatQuery'

/** 伤害预估是否可用：true = 服务端 /preview-attack 已提供权威 final_damage */
export const DAMAGE_PREVIEW_AVAILABLE = true

/** 预览不可用时的固定文案（不要在这里编数字） */
export const DAMAGE_PREVIEW_UNAVAILABLE_TEXT = '预览不可用'
export const DAMAGE_PREVIEW_UNAVAILABLE_REASON = '服务端未提供权威伤害预估接口；前端不做伤害重算（避免「预览 8 实际 5」）'
/** 请求进行中的占位文案（不要用 0 / — 冒充数值） */
export const DAMAGE_PREVIEW_PENDING_TEXT = '估算中…'

/** 命中集合的来源标记，写进卡片便于自查这是权威数据而不是前端算术 */
export const HIT_PREVIEW_SOURCE = 'shared-kernel · enumerateSkillHitCells'

/**
 * 构造一次施法的权威命中预览。
 *
 * @param {object} p
 * @param {object} p.skill      当前选中的技能（可为 null = 普通攻击）
 * @param {{q:number,r:number}} p.caster 施法者坐标
 * @param {{q:number,r:number}} [p.target] 主目标坐标（aoe_origin === 'target' 的技能才用）
 * @param {number|null} [p.direction] 六向 1..6 或 null（自动）
 * @param {{width:number,height:number}} [p.board] 棋盘尺寸（越界格由内核裁剪）
 * @param {Array<{q:number,r:number,name?:string,unitId?:string}>} [p.units] 场上可见单位（用于命中单位统计）
 * @returns {{
 *   ok: boolean, reason?: string,
 *   cells: Array<{q:number,r:number}>,
 *   cellKeys: string[],
 *   hitUnits: Array<object>,
 *   damageAvailable: boolean,
 *   damageText: string,
 *   damageReason: string,
 *   source: string,
 *   origin: {q:number,r:number}|null,
 * }}
 */
export function buildSettlementPreview({
  skill = null,
  caster = null,
  target = null,
  direction = null,
  board = null,
  units = [],
} = {}) {
  const empty = {
    ok: false,
    reason: '',
    cells: [],
    cellKeys: [],
    hitUnits: [],
    damageAvailable: DAMAGE_PREVIEW_AVAILABLE,
    damageText: DAMAGE_PREVIEW_UNAVAILABLE_TEXT,
    damageReason: DAMAGE_PREVIEW_UNAVAILABLE_REASON,
    source: HIT_PREVIEW_SOURCE,
    origin: null,
  }

  if (!caster || !Number.isFinite(Number(caster.q)) || !Number.isFinite(Number(caster.r))) {
    return { ...empty, reason: '缺少施法者坐标' }
  }
  // 以目标为原点的形状（aoe_origin === 'target'）需要主目标坐标，否则不能预览（不猜）
  const needsTargetOrigin = !!(skill && (skill.aoe_origin === 'target' || skill?.aoe?.origin === 'target'))
  let origin = { q: Number(caster.q), r: Number(caster.r) }
  if (needsTargetOrigin) {
    if (!target || !Number.isFinite(Number(target.q)) || !Number.isFinite(Number(target.r))) {
      return { ...empty, reason: '该技能以主目标为原点，需先选定目标' }
    }
    origin = { q: Number(target.q), r: Number(target.r) }
  }

  let hit = null
  try {
    hit = enumerateSkillHitCells(
      origin,
      skill,
      // 方向值一律 1..6 原值或 null（与 NewBattleView 现有调用一致，绝不 -1/0..5）
      (Number.isInteger(direction) && direction >= 1 && direction <= 6) ? direction : null,
      0,
      board ? { width: board.width, height: board.height } : undefined,
    )
  } catch (e) {
    return { ...empty, reason: `内核形状查询不可用：${e?.message || e}` }
  }

  const cells = Array.isArray(hit?.cells) ? hit.cells.map((c) => ({ q: c.q, r: c.r })) : []
  const cellKeys = cells.map((c) => `${c.q},${c.r}`)
  const keySet = new Set(cellKeys)
  const hitUnits = (Array.isArray(units) ? units : []).filter(
    (u) => u && Number.isFinite(Number(u.q)) && Number.isFinite(Number(u.r)) && keySet.has(`${u.q},${u.r}`),
  )

  return {
    ...empty,
    ok: true,
    cells,
    cellKeys,
    hitUnits,
    origin,
  }
}

/**
 * 普通攻击（无技能形状）的预览：规则上就是「打一个目标」，命中集合 = 该目标所在格。
 * 这不是伤害公式推演，而是「单目标攻击」的规则定义，故可以如实给出；
 * 伤害仍然不可用。带技能时一律走 buildSettlementPreview（内核枚举形状）。
 */
export function buildSingleTargetPreview({ target = null, units = [] } = {}) {
  const base = {
    ok: false,
    reason: '',
    cells: [],
    cellKeys: [],
    hitUnits: [],
    damageAvailable: DAMAGE_PREVIEW_AVAILABLE,
    damageText: DAMAGE_PREVIEW_UNAVAILABLE_TEXT,
    damageReason: DAMAGE_PREVIEW_UNAVAILABLE_REASON,
    source: '普通攻击 · 单目标（无形状枚举）',
    origin: null,
  }
  if (!target || !Number.isFinite(Number(target.q)) || !Number.isFinite(Number(target.r))) {
    return { ...base, reason: '缺少目标坐标' }
  }
  const key = `${target.q},${target.r}`
  const hitUnits = (Array.isArray(units) ? units : []).filter(
    (u) => u && Number.isFinite(Number(u.q)) && Number.isFinite(Number(u.r)) && `${u.q},${u.r}` === key,
  )
  return {
    ...base,
    ok: true,
    cells: [{ q: Number(target.q), r: Number(target.r) }],
    cellKeys: [key],
    hitUnits: hitUnits.length ? hitUnits : [target],
    origin: { q: Number(target.q), r: Number(target.r) },
  }
}

/** 卡片上的「命中格 / 命中单位」文案（纯展示，不参与结算） */
export function previewSummary(preview) {
  if (!preview || !preview.ok) {
    return { cells: '—', units: '—', unitNames: '' }
  }
  const names = preview.hitUnits.map((u) => u.name || `Unit-${u.unitId ?? u.id ?? '?'}`).filter(Boolean)
  return {
    cells: String(preview.cells.length),
    units: String(preview.hitUnits.length),
    unitNames: names.slice(0, 3).join('、') + (names.length > 3 ? ` 等 ${names.length} 个` : ''),
  }
}

// ================================================================
// 权威伤害预览：POST /api/combat/:battleId/preview-attack
// 契约（gateway-fix2 定稿）：Body { attacker_id, target_id, attack_type:'skill',
//   skill_id|skill_key|skill_name, aoe_dir?, assumed_roll?, context? }
// Resp { success, preview:true, read_only:true, final_damage, total_damage, targets[],
//        hit_cells[], dice_required, dice_included:false, assumed_roll, hit_success_line,
//        is_crit:false, dodged, message, formula[] }
// 错误：403 NOT_YOUR_TURN / 404 TARGET_UNIT_NOT_FOUND（隐匿与不存在同码）/ 400 SKILL_REQUIRED
// ================================================================

/** 默认估算骰面：与契约「assumed_roll 默认 = 命中线 4」一致，不在前端另造数字 */
export const PREVIEW_DEFAULT_ASSUMED_ROLL = 4

/**
 * 构造 preview-attack 请求体。只搬运当前选中态，不做任何推算。
 * @param {{attackerId:(string|number), targetId:(string|number), skill?:object|null,
 *          aoeDir?:number|null, assumedRoll?:number}} p
 * @returns {object|null} null = 缺关键字段（调用方应显示「预览不可用」而不是发请求）
 */
export function buildPreviewRequest({
  attackerId = null, targetId = null, skill = null,
  aoeDir = null, assumedRoll = PREVIEW_DEFAULT_ASSUMED_ROLL,
} = {}) {
  const aId = attackerId === null || attackerId === undefined ? '' : String(attackerId)
  const tId = targetId === null || targetId === undefined ? '' : String(targetId)
  if (!aId || !tId) return null
  // 契约：普通攻击不走本端点（400 SKILL_REQUIRED）→ 未选技能就不发请求
  if (!skill || typeof skill !== 'object') return null
  const body = {
    attacker_id: aId,
    target_id: tId,
    attack_type: 'skill',
    assumed_roll: Number.isInteger(Number(assumedRoll)) && Number(assumedRoll) >= 1 && Number(assumedRoll) <= 6
      ? Number(assumedRoll)
      : PREVIEW_DEFAULT_ASSUMED_ROLL,
  }
  // 技能标识按契约三选一：id（单位技能实例）/ skill_key（词条锚点）/ name（兜底）
  const id = skill.id ?? null
  const key = skill.skill_key ?? skill.key ?? null
  const name = skill.name ?? null
  if (id) body.skill_id = String(id)
  else if (key) body.skill_key = String(key)
  else if (name) body.skill_name = String(name)
  if (!body.skill_id && !body.skill_key && !body.skill_name) return null
  // 地图炮方向：只放行 1..6 整数（与 /attack 同口径），其余不带该键
  if (Number.isInteger(Number(aoeDir)) && Number(aoeDir) >= 1 && Number(aoeDir) <= 6) {
    body.aoe_dir = Number(aoeDir)
  }
  return body
}

/** formula 数组 → 一行可读链路（卡片 note 槽）。默认 72 字：卡片 max-width 240px、字号 9.5px
 *  约 24 字/行，72 字≈3 行，避免公式链把卡片撑到挡住战场。
 *  ★ 兼容两种形状：引擎实际下发的是**数组** [{label,value,desc,isSubtotal?,isFinal?}]；
 *    这里也接受 { items: [...] } 形态，避免「以为对象/其实是数组」再踩一次。 */
export function formulaText(formula, maxLen = 72) {
  const list = Array.isArray(formula)
    ? formula
    : (Array.isArray(formula?.items) ? formula.items : [])
  if (list.length === 0) return ''
  const parts = list
    .map((f) => {
      if (!f || typeof f !== 'object') return ''
      const label = String(f.label ?? '').trim()
      const value = f.value === null || f.value === undefined || f.value === '' ? '' : String(f.value)
      return `${label}${value ? ` ${value}` : ''}`
    })
    .filter(Boolean)
  const joined = parts.join(' → ')
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 1)}…` : joined
}

/** 「该类词条不产生伤害」的固定文案 —— 绝不写成 0 伤害，也绝不写成「未知」 */
export const NO_DAMAGE_TEXT = '不产生伤害'

/**
 * 该预览是否「命中单位，但该词条不产生伤害」（debuff / buff / heal 等非攻击类）。
 *
 * 判据（结构化优先，任一成立即可）：
 *   ① 网关显式 `damage_applicable === false`；
 *   ② `final_damage === null` 且带非空 `damage_note`（网关说明「该类词条不产生伤害」）。
 *
 * ★ 禁止用 `final_damage === 0` 判定：「0」的意思是「打中了但掉 0 血」（未命中/减伤到 0），
 *   与「这个技能根本不做伤害结算」是两件事，混用会让玩家以为投掷打了 0 点伤害。
 */
export function isNoDamagePreview(preview) {
  if (!preview || typeof preview !== 'object') return false
  if (preview.damage_applicable === false) return true
  const hasNote = typeof preview.damage_note === 'string' && preview.damage_note.trim().length > 0
  return preview.final_damage === null && hasNote
}

/**
 * 把 /preview-attack 响应翻成卡片三个槽（damageText / damageReason / note）+ 附加字段。
 * 数字**只**取 final_damage（契约硬口径：不用 message 里的数字）；
 * 不含暴击、不含真实掷骰 → 在 damageReason 里明示，绝不冒充确定伤害。
 *
 * ★ 2026-12-07：三种情况必须分清，不许混（team-lead 裁定）：
 *   A. `final_damage` 有数值        → 正常显示伤害（下面原逻辑逐字不变）；
 *   B. `damage_applicable === false`→ 显示「不产生伤害」，**照常**显示覆盖格数与命中单位
 *      （或 `final_damage === null` 且带「不产生伤害」标记）。减益类这两项才是重点；
 *   C. 既无数值也无标记             → 才报「预览数据缺失」。
 * @returns {{ok:boolean, reason?:string, damageText?:string, damageReason?:string, note?:string,
 *            source?:string, targets?:Array, killed?:Array, diceRequired?:boolean,
 *            assumedRoll?:number|null, dodged?:boolean, noDamage?:boolean}}
 */
export function formatServerPreview(preview) {
  if (!preview || typeof preview !== 'object') return { ok: false, reason: '服务端未返回预览数据' }
  if (preview.preview !== true) return { ok: false, reason: '响应不是预览数据（缺少 preview:true）' }
  // ── B：非攻击类词条（不产生伤害）─────────────────────────────────────────────
  //   仍然 ok:true —— 卡片要照常渲染「覆盖 M 格 / 命中 N 个单位」，只有伤害槽换成固定文案。
  //   hit_cells / shape_cells 原样透传，随后由调用方的 serverHitSummary 按
  //   「shape 管格数、hit 管单位」的既有口径渲染，且 hit_cells ⊆ shape_cells 异常分支保持不变。
  if (isNoDamagePreview(preview)) {
    const actionType = String(preview.action_type ?? '').trim()
    const noteText = String(preview.damage_note ?? '').trim()
    // 网关已给出的 damage_note 本身就含「不承诺效果数值」的口径 → 原样用，不再叠一句重复话
    const reasonText = noteText
      || `该词条（${actionType || '非攻击类'}）不产生伤害：效果由减益/增益执行器按掷骰分支挂状态；预览只承诺覆盖格与命中单位，不承诺效果数值`
    return {
      ok: true,
      noDamage: true,
      actionType,
      damageText: NO_DAMAGE_TEXT,
      damageReason: reasonText,
      note: '只读干跑：不扣 HP/AP、不写战报、不消耗骰子序列',
      source: '服务端 POST /preview-attack（与真实结算同一管线）',
      targets: Array.isArray(preview.targets) ? preview.targets : [],
      hitCells: Array.isArray(preview.hit_cells) ? preview.hit_cells : [],
      shapeCells: Array.isArray(preview.shape_cells) ? preview.shape_cells : [],
      killed: [],
      diceRequired: false,
      assumedRoll: null,
      dodged: false,
      isCrit: false,
      formula: '',
      formulaRows: [],
    }
  }
  // ── A：有数值 → 原逻辑 ────────────────────────────────────────────────────
  const dmg = Number(preview.final_damage)
  // ── C：既无 final_damage 也无「不产生伤害」标记 → 真缺字段 ────────────────
  if (preview.final_damage === null || preview.final_damage === undefined || !Number.isFinite(dmg)) {
    return { ok: false, reason: '预览数据缺失（响应既无 final_damage，也无「不产生伤害」标记）' }
  }
  const targets = Array.isArray(preview.targets) ? preview.targets : []
  const hitCells = Array.isArray(preview.hit_cells) ? preview.hit_cells : []
  // ★ 治本字段（网关在建）：shape_cells = 真正的技能覆盖形状（来自内核 computeAOECells /
  //   enumerateSkillHitCells）。就绪后本函数自动优先用它，hit_cells 退为「确证几个单位被击中」。
  const shapeCells = Array.isArray(preview.shape_cells) ? preview.shape_cells : []
  const killed = targets.filter((t) => t && t.killed === true)
  const total = Number(preview.total_damage)
  const diceRequired = preview.dice_required === true
  const assumedRaw = Number(preview.assumed_roll)
  const assumedRoll = Number.isFinite(assumedRaw) ? assumedRaw : null
  const dodged = preview.dodged === true
  const isCrit = preview.is_crit === true

  // ★ 卡面必须自带「估算口径」——只给裸数字会让玩家当成确定伤害。
  //   口径链：骰面（dice_required 时不可省）→ 暴击（预览不掷第二颗骰）。
  const qualifiers = []
  if (diceRequired) qualifiers.push(assumedRoll ? `按骰面 ${assumedRoll} 估算` : '不含真实掷骰')
  if (!isCrit) qualifiers.push('不含暴击')
  const dmgText = dodged
    ? '0（未命中，0 伤害）'
    : `${dmg}${qualifiers.length ? `（${qualifiers.join('，')}）` : ''}${killed.length > 0 ? ' · 预计击杀' : ''}`

  const reasons = []
  if (diceRequired) {
    reasons.push(assumedRoll
      ? `骰面按 ${assumedRoll} 假定；真实骰面会按 rollMult 缩放（4→×0.9、6→×1.1）`
      : '真实掷骰结果未知，本次按命中线估算')
  } else {
    reasons.push('本次结算无需掷骰')
  }
  if (!isCrit) reasons.push('预览不掷暴击骰，故不含暴击')
  if (dodged) reasons.push('预览判为未命中')
  if (targets.length > 1 && Number.isFinite(total)) reasons.push(`共 ${targets.length} 个目标 / 合计 ${total} 点`)
  if (killed.length > 0) reasons.push(`预计击杀 ${killed.length} 个`)

  const formula = formulaText(preview.formula)
  const formulaRows = normalizeFormulaRows(preview.formula)
  const noteParts = []
  if (formula) noteParts.push(formula)
  noteParts.push('只读干跑：不扣 HP/AP、不写战报、不消耗骰子序列')

  return {
    ok: true,
    damageText: dmgText,
    damageReason: reasons.join('；'),
    note: noteParts.join(' · '),
    source: '服务端 POST /preview-attack（与真实结算同一管线）',
    targets,
    hitCells,
    shapeCells,
    killed,
    diceRequired,
    assumedRoll,
    dodged,
    isCrit,
    formula,
    formulaRows,
  }
}

/**
 * formula → 可展开的 key/value 行（卡片「伤害构成」区块用）。
 * 只做归一：不补字段、不改数值、不排序（顺序即结算推导顺序，打乱会误导）。
 * @returns {Array<{label:string, value:string, desc:string, kind:''|'subtotal'|'final'|'counter'|'size'}>}
 */
export function normalizeFormulaRows(formula) {
  const list = Array.isArray(formula) ? formula : (Array.isArray(formula?.items) ? formula.items : [])
  return list
    .filter((f) => f && typeof f === 'object')
    .map((f) => ({
      label: String(f.label ?? '').trim() || '项目',
      value: (f.value === null || f.value === undefined) ? '' : String(f.value),
      desc: String(f.desc ?? '').trim(),
      kind: f.isFinal ? 'final' : (f.isSubtotal ? 'subtotal' : (f.isCounter ? 'counter' : (f.isSizeDef ? 'size' : ''))),
    }))
}

/** 严格坐标归一：null / undefined / '' 一律 NaN（Number(null)===0 会伪造 (0,n) 格） */
function toCoord(v) {
  if (v === null || v === undefined || v === '') return NaN
  const n = Number(v)
  return Number.isFinite(n) ? n : NaN
}

/**
 * 命中格 / 命中单位的展示口径（团队定稿：两个字段表示两件不同的事，不再合并）。
 *
 *   `shape_cells` = **覆盖形状**（内核 enumerateSkillHitCells 输出，AOE「覆盖 7 格」用它叠图）。
 *   `hit_cells`   = **被击中单位所在格**（targets 的 q/r；AOE 时通常是 shape 的子集，且
 *                   `hit_cells ⊆ shape_cells` 是网关硬不变量）。
 *
 * ── 终局判据（写死，勿再翻转；sweep_area 方向1 = shape 3 格 / hit 1 格；rect 5×5 = shape 25 格）──
 *   1. 格数 / 叠图 / 覆盖形状 → **只认 shape_cells**。
 *   2. 单位名单 / 命中单位数 / 预计击杀 → **只认 hit_cells（及其 unitId / final_damage）**。
 *   3. shape_cells 缺失 → 回退内核 enumerateSkillHitCells（本函数返回 cells:null，
 *      由调用方用内核枚举格数兜底）；**绝不允许**拿 hit_cells 顶替形状。
 *   4. hit_cells.length > shape_cells.length → 网关坏了：返回 anomaly:true，
 *      调用方显示「预览数据异常」并 warn，**不许静默取任一**。
 *
 * `hitCount` = 有多少格「真的有单位」，用于「覆盖 M 格；其中 N 格有单位」这句**信息**（不是警告）。
 *   格子制技能（火力覆盖等）端点不回 unitId → 按 `hit_cells` 的 {q,r} 反查本地可见单位表，
 *   否则会得「覆盖 25 格 / 命中 0 个单位」这种自相矛盾的数。
 *
 * @returns {{cells:string|null, units:string|null, unitNames:string, source:'shape'|'none',
 *            shapeCount:number, targetCount:number, hitCount:number,
 *            mismatch:boolean, anomaly:boolean}}
 */
export function serverHitSummary({
  hitCells = [], shapeCells = [], targets = [], units = [], kernelCellCount = 0,
} = {}) {
  const coordCells = (arr) => (Array.isArray(arr) ? arr : [])
    .filter((c) => c && Number.isFinite(toCoord(c.q)) && Number.isFinite(toCoord(c.r)))
  const nameOf = (id, fallback) => {
    if (id === null || id === undefined || id === '') return fallback || ''
    const u = (Array.isArray(units) ? units : []).find((x) => x && String(x.id ?? x.unitId) === String(id))
    return u?.name || fallback || `Unit-${id}`
  }
  const shape = coordCells(shapeCells)
  const hit = coordCells(hitCells)
  const tgt = Array.isArray(targets) ? targets.filter((t) => t && t.unitId != null) : []
  const unitList = Array.isArray(units) ? units : []
  /**
   * 站位反查：**格子制技能**（如「火力覆盖」，请求体是 {skillType, casterUnitId, targetCoord}）
   * 预览时端点不带 targetUnitId，故 `targets: []` 且 `hit_cells` 只有一条 `{q,r,unitId:null}`。
   * 此时按 unitId 去重会得 0，哪怕那格真站着人 → 改用 {q,r} 反查本地可见单位表。
   */
  const unitAtCell = (c) => {
    const q = toCoord(c.q)
    const r = toCoord(c.r)
    return unitList.find((u) => u && toCoord(u.q) === q && toCoord(u.r) === r) || null
  }
  // 每个受击格解析出单位身份：端点给了 unitId 就用它，没给就按坐标反查
  const hitCellUnits = hit.map((c) => {
    const hasId = c.unitId !== null && c.unitId !== undefined && c.unitId !== ''
    if (hasId) return c.unitId
    const u = unitAtCell(c)
    return u ? (u.id ?? u.unitId ?? null) : null
  })
  const hitUnitIds = hitCellUnits.filter((id) => id !== null && id !== undefined && id !== '')
  // 单位身份：targets（带 killed/伤害明细）优先，其次 hit_cells 的 unitId / 站位反查（去重）
  const unitIds = tgt.length ? tgt.map((t) => t.unitId) : [...new Set(hitUnitIds)]
  const names = unitIds.map((id) => nameOf(id)).filter(Boolean)
  const kernelCount = Number.isFinite(Number(kernelCellCount)) ? Number(kernelCellCount) : 0
  const shapeCount = shape.length
  // 「N 格有单位」只数真的站着人的格（端点 unitId 为 null 的格子制回退格按站位算）
  const hitCount = hitUnitIds.length
  // 判据 4：受击格比覆盖格还多 → 字段语义被改坏了，交给调用方显式报异常
  const anomaly = shapeCount > 0 && hit.length > shapeCount
  return {
    // 判据 1：格数只来自 shape_cells；缺失 → null（调用方退回内核枚举），绝不拿 hit 顶替
    cells: shapeCount ? String(shapeCount) : null,
    // 判据 2：单位数只来自 targets / hit_cells 的 unitId（缺 unitId 时按该格站位反查）
    units: unitIds.length ? String(unitIds.length) : null,
    unitNames: names.slice(0, 3).join('、') + (names.length > 3 ? ` 等 ${names.length} 个` : ''),
    source: shapeCount ? 'shape' : 'none',
    shapeCount: kernelCount,
    targetCount: tgt.length,
    hitCount,
    anomaly,
    // shape_cells ≡ 内核覆盖格（应相等）→ 不等说明三方一致性门禁漏了一处
    mismatch: shapeCount > 0 && kernelCount > 0 && shapeCount !== kernelCount,
  }
}

/**
 * 信息行尾缀：「覆盖 M 格；其中 N 格有单位（可见范围内）」。
 * ★ 必须带「可见范围内」：单位身份靠预览受击格 + 本地可见单位表反查，
 *   隐匿未破的单位查不到 → 不写这四个字就会被读成断言「一共就这么多人」，
 *   而实际是「我只能看到这么多人」。这是诚实性修正，不是措辞美化。
 */
export function coverageNoteSuffix(hs) {
  if (!hs || !hs.cells) return ''
  return ` · 覆盖 ${hs.cells} 格；其中 ${hs.hitCount} 格有单位（可见范围内）`
}

/** 判据 4 命中时的固定文案 */
export const PREVIEW_SHAPE_ANOMALY_TEXT = '预览数据异常'

/**
 * 软校验（真保护，不是过渡物）：`hit_cells ⊆ shape_cells` 的硬不变量。
 * 网关刚改过这两个字段的语义，将来若有人把 hit_cells 改回「覆盖格」或把 shape 算错，
 * 这条 warn 会立刻叫出来。**不判相等** —— AOE 覆盖 7 格只回 1 格单位格是合法的。
 * @returns {{ok:boolean, stray:Array<{q:number,r:number}>, shapeCount:number, hitCount:number}}
 */
export function crossCheckHitCells({ hitCells = [], shapeCells = [] } = {}) {
  const keyOf = (c) => `${toCoord(c.q)},${toCoord(c.r)}`
  const shapeKeys = new Set(
    (Array.isArray(shapeCells) ? shapeCells : [])
      .filter((c) => c && Number.isFinite(toCoord(c.q)) && Number.isFinite(toCoord(c.r)))
      .map(keyOf),
  )
  // 受击格**不做合法性过滤**：坐标缺/乱本身就是异常，应落进 stray 报警，而不是被静默丢掉
  const hits = (Array.isArray(hitCells) ? hitCells : []).filter((c) => c && typeof c === 'object')
  const stray = hits.filter((c) => !shapeKeys.has(keyOf(c))).map((c) => ({ q: toCoord(c.q), r: toCoord(c.r) }))
  return { ok: stray.length === 0, stray, shapeCount: shapeKeys.size, hitCount: hits.length }
}

/** 「目标不可见」的固定文案（404 的正确拒绝，不写成故障语气） */
export const PREVIEW_TARGET_INVISIBLE_TEXT = '目标不可见（可能为隐匿单位）'

/**
 * 预览接口错误 → 中文原因。
 * 三条失败路径必须可区分（团队裁定）：403 不能指挥 / 404 目标不可见 / 网络与未知错误。
 */
export function previewErrorText(err) {
  const status = Number(err?.response?.status)
  const code = String(err?.response?.data?.error || '')
  // 无 response = 网络层失败（超时/断线/CORS），不要说成「服务端拒绝」
  if (!err?.response) return '网络或服务异常，未能取得估算'
  if (status === 403 || code === 'NOT_YOUR_TURN') return '不能指挥该单位（403）'
  if (status === 404 || code === 'TARGET_UNIT_NOT_FOUND') return PREVIEW_TARGET_INVISIBLE_TEXT
  if (code === 'SKILL_IDENTIFIER_MISSING' || code === 'SKILL_REQUIRED') return '需要选择技能（400）'
  if (code === 'VALIDATION_ERROR') return '缺少攻方单位参数（400）'
  if (code === 'PREVIEW_FAILED') return '服务端预览失败（500），本轮以实际结算为准'
  const msg = err?.response?.data?.message || err?.message || '未知错误'
  return `预览接口失败：${msg}`
}
