// ================================================================
// battle/surpriseOutcome.js
// 反应奇袭结算 → 专属战报行（纯函数，可单测）。
//
// 数据来源（真实响应样本由 gateway-fix2 2026-12 实测提供，勿凭猜测编码）：
//   POST /api/combat/:id/surprise-choice →
//     { success, choice, reactorId, counterKilled,
//       ambushRoll: null | { roll, color:'black'|'red', damageBonus, movePenalty },
//       combat_result: null | { kind:'replace'|'counter', final_damage, is_crit, killed, dodged, message },
//       reactorStealthBroke: boolean, moveAmbushSettled, surprise, victory }
//
// ★ 三条硬口径（来自网关实测，搞错就是「黑骰看起来没生效」）：
//   1. 伤害一律取 combat_result.final_damage —— 落血值（含黑骰加成）。
//      **绝不**从 combat_result.message 里抠数字：message 是引擎原文，
//      含的是未加成的 base（样本里 message 写 13、final_damage 是 15）。
//   2. 骰面只取 ambushRoll；缺省（null）就只报伤害，不编骰点。
//   3. kind 只有 'replace' | 'counter'（giveup 时 combat_result 为 null）。
//      reactorStealthBroke 不在这里生成任何行 —— 破隐已由 combatLog 的
//      stealth_break 条目覆盖，再写一行会撞成两条破隐。
// ================================================================

/** 奇袭方式 → 战报前缀 */
export const SURPRISE_KIND_LABEL = {
  replace: '奇袭·替换',
  counter: '奇袭·先攻',
}

/** 奇袭方式 → 挨打的是谁（用于取名字） */
export const SURPRISE_TARGET_ROLE = {
  replace: { field: 'defenderId', label: '原目标' },
  counter: { field: 'attackerId', label: '原攻击方' },
}

function toNum(v, fallback = 0) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

/** 严格的数字归一：null / '' / undefined 一律 NaN（Number(null)===0 会伪造「roll=0」）
 *  —— 与破隐模块里踩过的同一个坑：字段缺省时不能被当成 0。 */
function toFiniteOrNaN(v) {
  if (v === null || v === undefined || v === '') return NaN
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : NaN
}

/** 骰面文案：黑骰给伤害加成，红骰给下回合移动惩罚；没有 ambushRoll 就返回空串 */
export function ambushRollText(ambushRoll) {
  if (!ambushRoll || typeof ambushRoll !== 'object') return ''
  const roll = toFiniteOrNaN(ambushRoll.roll)
  if (!Number.isFinite(roll)) return ''
  const color = String(ambushRoll.color || '').toLowerCase()
  const bonus = toNum(ambushRoll.damageBonus, 0)
  const penalty = toNum(ambushRoll.movePenalty, 0)
  if (color === 'black') return bonus > 0 ? `黑骰 roll=${roll}，伤害 +${bonus}` : `黑骰 roll=${roll}`
  if (color === 'red') return penalty > 0 ? `红骰 roll=${roll}，下回合移动 -${penalty}` : `红骰 roll=${roll}`
  return `roll=${roll}`
}

/**
 * 生成奇袭专属战报。
 *
 * @param {object} p
 * @param {'replace'|'counter'|'giveup'} p.choice 玩家选择
 * @param {object|null} p.combatResult 响应里的 combat_result
 * @param {object|null} p.ambushRoll   响应里的 ambushRoll
 * @param {{name?:string, id?:string}} [p.target] 被击中的单位（按 kind 由调用方解析）
 * @param {string} [p.targetRoleLabel] 目标角色中文（原目标 / 原攻击方）
 * @returns {{ ok:boolean, type:string, message:string, detail:object }}
 */
export function buildSurpriseOutcome({ choice, combatResult, ambushRoll, target, targetRoleLabel } = {}) {
  const empty = { ok: false, type: 'ambush', message: '', detail: {} }
  const cr = combatResult && typeof combatResult === 'object' ? combatResult : null
  if (!cr) return empty // giveup 或后端未回结算 → 由调用方决定是否提示，不在此编造

  const kind = String(cr.kind || choice || '').toLowerCase()
  const head = SURPRISE_KIND_LABEL[kind] || '奇袭'
  const dmg = Math.max(0, Math.trunc(toNum(cr.final_damage, 0)))
  const dodged = cr.dodged === true
  const killed = cr.killed === true
  const crit = cr.is_crit === true
  const tName = (target && (target.name || target.id)) ? (target.name || `Unit-${target.id}`) : '（未知单位）'
  const roleLabel = targetRoleLabel || (SURPRISE_TARGET_ROLE[kind]?.label ?? '目标')
  const rollText = ambushRollText(ambushRoll)

  let body
  if (dodged) {
    body = `对 ${tName} 未能击穿（0 伤害）`
  } else {
    body = `对 ${tName} 造成 ${dmg} 点伤害`
    if (crit) body += '（暴击）'
    if (killed) body += kind === 'counter' ? '，击杀 —— 原攻击取消' : '，击杀'
  }
  const message = `${head}：${body}${rollText ? `（${rollText}）` : ''}`

  const detail = {
    kind: kind || '',
    choice: String(choice || ''),
    final_damage: dmg,          // 落血值（含黑骰加成），不是 message 里的 base
    is_crit: crit,
    dodged,
    killed,
    target_role: roleLabel,
    target_name: tName,
    dice: rollText || '（响应未带 ambushRoll）',
    engine_message: typeof cr.message === 'string' ? cr.message : '',
  }

  return { ok: true, type: 'ambush', message, detail }
}
