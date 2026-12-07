// ================================================================
// battle/combatLogFormat.js
// 服务端战报缓冲 combatLog[] → 前端「行动记录」面板可读文本（纯函数，可单测）。
//
// 后端字段真实路径：
//   appendCombatLog 写入 battle.combatLog（backend-gateway/src/routes/combat.ts:1015），
//   随 /state 与动作响应的 state 下发（同 serializeStateForViewer 的 log/… 出口），
//   前端在 NewBattleView.commitState() 落到 battleState.combatLog（NewBattleView.vue:3937）。
//
// 关键事实：combatLog 条目**并不都带 message**，例如
//   { type:'combat', caster, target, dmg, kind, skill, crit, t }
//   { type:'surprise_debt_skip', units:[], faction, message }
//   { type:'stealth_reveal', unitId, q, r, reason, at }   ← 破隐记录（另一施工正在加）
// 若直接把 entry.message 塞进面板，无 message 的条目会显示成 undefined/乱码，
// 或按未知类型被静默吞掉。故此处统一做「类型分支 + 兜底拼装」，绝不产出空串以外的乱码。
// ================================================================

import { revealReasonText } from './stealthReveals.js'

/** 面板支持的日志类型（模板 `log-<type>` 类名白名单；'stealth' / 'ambush' 为本轮新增样式） */
export const LOG_TYPES = new Set([
  'system', 'select', 'action', 'warn', 'error', 'info', 'deploy', 'move', 'attack', 'turn', 'stealth', 'ambush',
])

/** 破隐类战报的类型别名（服务端可能用任意一种命名，一律归一到 'stealth' 样式）
 *  已知实际值：`stealth_reveal`（P0-4.3 早期约定）与 `stealth_break`（网关落地值，
 *  条目形如 {type:'stealth_break', unitId, unit_name, q, r, reason, message}）。
 *  比较时先剥掉非字母字符，故 stealth_break / stealthBreak / stealth-break 均命中。 */
const REVEAL_LIKE_TYPES = new Set(['stealth', 'stealthreveal', 'stealthbreak', 'reveal', 'breakstealth', 'revealstealth'])
/** 已知破隐原因（用于把无类型但有 reason 的条目识别为破隐记录） */
const REVEAL_REASONS = new Set(['attack', 'proximity', 'scout'])

/** 类型键归一：小写 + 去掉非字母，兼容 snake_case / camelCase / 连字符三种写法 */
function typeKey(type) {
  return String(type || '').trim().toLowerCase().replace(/[^a-z]/g, '')
}

/** 前端本地已经记录过的类型：避免与 addLog 的本地战报重复成双行（'combat' 见下方 format） */
const LOCALLY_LOGGED_TYPES = new Set(['combat'])

/** 面板类型归一：白名单外的类型一律落 'info'，绝不产出 'log-undefined' */
export function normalizeLogType(type) {
  const t = String(type || '').trim().toLowerCase()
  if (LOG_TYPES.has(t)) return t
  if (REVEAL_LIKE_TYPES.has(typeKey(type))) return 'stealth'
  return 'info'
}

/** 模板用：返回 `log-xxx` 类名（含破隐样式 log-stealth） */
export function logEntryClass(entry) {
  return `log-${normalizeLogType(entry?.type)}`
}

/** 该条目是否属于「破隐记录」 */
export function isRevealLog(entry) {
  if (!entry || typeof entry !== 'object') return false
  const type = String(entry.type || '').trim().toLowerCase()
  if (type && REVEAL_LIKE_TYPES.has(typeKey(type))) return true
  // 无类型/未知类型但带破隐 reason 与坐标 → 仍按破隐渲染，避免被当未知类型吞掉
  return !type && REVEAL_REASONS.has(String(entry.reason || '').trim().toLowerCase())
}

/** 破隐记录的坐标串：'（3,4）'；坐标缺失时返回空串 */
function formatCoordLabel(entry) {
  const q = Number(entry?.q)
  const r = Number(entry?.r)
  if (!Number.isFinite(q) || !Number.isFinite(r)) return ''
  return `（${q},${r}）`
}

/** 兜底：把无 message 的未知条目拼成一句可读文本（只取原始标量字段，最多 4 项） */
function describeByFields(entry) {
  const skip = new Set(['t', 'type', 'kind', 'message', 'msg', 'text'])
  const parts = []
  for (const [k, v] of Object.entries(entry)) {
    if (skip.has(k)) continue
    const tv = typeof v
    if (tv !== 'string' && tv !== 'number' && tv !== 'boolean') continue
    if (v === '' || v === null || v === undefined) continue
    parts.push(`${k}=${v}`)
    if (parts.length >= 4) break
  }
  return parts.join(' ')
}

/**
 * combatLog 条目 → 面板可读文本。
 * @returns {string} 空串表示「不入面板」（前端本地已记录同内容的类型）
 */
export function formatCombatLogEntry(entry) {
  if (!entry || typeof entry !== 'object') return ''

  // ① 服务端已给文案：直接用（含另一施工的破隐记录若自带 message 的情况）
  for (const k of ['message', 'msg', 'text']) {
    const v = entry[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }

  const type = String(entry.type || entry.kind || '').trim().toLowerCase()

  // ② 破隐记录：无 message 时按 reason + 坐标拼装中文
  if (isRevealLog(entry)) {
    // unit_name 是网关 stealth_break 条目实际使用的字段名（snake_case）
    const who = entry.unitName || entry.unit_name || entry.name || entry.unitId || ''
    const coord = formatCoordLabel(entry)
    const why = revealReasonText(entry.reason)
    return `👻 ${who ? who + ' ' : ''}破隐${coord ? ' ' + coord : ''} · ${why}`
  }

  // ③ 前端本地已记录（攻击已在 addLog 里写过）→ 不入面板，避免双行
  if (LOCALLY_LOGGED_TYPES.has(type)) return ''

  // ④ 其它已知类型：用通用可读句式
  if (type === 'surprise_debt_skip') {
    const n = Array.isArray(entry.units) ? entry.units.length : 0
    return `奇袭代价：${n} 个单位跳过本回合行动`
  }

  // ⑤ 未知类型兜底：绝不显示 undefined / [object Object]
  const detail = describeByFields(entry)
  const label = type ? `战报·${type}` : '战报'
  return detail ? `${label}：${detail}` : label
}

/** 去重键：同一条服务端战报在每次 state 刷新中重复抵达时保持不变 */
export function combatLogKey(entry) {
  if (!entry || typeof entry !== 'object') return ''
  const parts = []
  for (const k of Object.keys(entry).sort()) {
    const v = entry[k]
    const tv = typeof v
    if (tv === 'string' || tv === 'number' || tv === 'boolean') parts.push(`${k}=${v}`)
    else if (Array.isArray(v)) parts.push(`${k}=[${v.map(x => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join('|')}]`)
  }
  return parts.join('&')
}
