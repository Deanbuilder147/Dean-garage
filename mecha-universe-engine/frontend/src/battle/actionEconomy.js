// ================================================================
// battle/actionEconomy.js
// 动作经济三色标记（M14 S4-6）——纯数据层，色盲可辨。
//
// 数据来源：unit.action_points = { MOVE, ATTACK, DEFEND }（后端初始化 MOVE 1 / ATTACK 2 / DEFEND 1，
// 见 backend-gateway/src/battleStateFactory.ts 的 DEFAULT_ACTION_POINTS；跳过回合时三者清零）。
// 前端只读，不写回、不参与门控（门控仍走 isMyTurn / apStore）。
//
// 色盲可辨原则：**不靠色相单一维度**——每一类同时具备
//   ① 不同形状（● 圆 / ▲ 三角 / ■ 方）
//   ② 不同汉字（移 / 攻 / 防）
//   ③ 不同色相（青蓝 / 琥珀 / 紫）
// 任意两项丢失仍可区分（单色打印、色盲模拟、去色缩略图都成立）。
// ================================================================

/** 三类行动点的唯一元数据表 */
export const AP_META = [
  { key: 'MOVE', glyph: '●', short: '移', label: '移动', hint: '移动行动点：走一步消耗 1 点' },
  { key: 'ATTACK', glyph: '▲', short: '攻', label: '攻击', hint: '攻击行动点：攻击 / 攻击类技能各消耗 1 点（每回合 2 点）' },
  { key: 'DEFEND', glyph: '■', short: '防', label: '防御', hint: '防御行动点：进入防御姿态消耗 1 点' },
]

/** 缺省上限：后端未下发时的兜底展示值（与 DEFAULT_ACTION_POINTS 一致；ATTACK 为 2 见 M47） */
const DEFAULT_MAX = { MOVE: 1, ATTACK: 2, DEFEND: 1 }

/** 稳健取数：非数字/负数一律按 0，避免出现 NaN 徽标 */
function toCount(v, fallback = 0) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.trunc(n))
}

/**
 * 生成三枚行动点徽标的数据。
 * @param {object|null} unit 选中单位（读 unit.action_points；也兼容顶层字段）
 * @returns {Array<{key:string,glyph:string,short:string,label:string,hint:string,value:number,max:number,empty:boolean}>}
 */
export function apChips(unit) {
  const apRaw = unit?.action_points
  const ap = (apRaw && typeof apRaw === 'object') ? apRaw : null
  // 上限优先取「登场值快照」：它是裁判改写与靶场调试（99 点）的真实天花板。
  // 否则会出现「已用掉 1 点、还剩 1 点，却显示 1/1」这种自相矛盾。
  const initRaw = unit?.action_points_initial
  const init = (initRaw && typeof initRaw === 'object') ? initRaw : null
  return AP_META.map((meta) => {
    const value = ap ? toCount(ap[meta.key], DEFAULT_MAX[meta.key]) : DEFAULT_MAX[meta.key]
    const ceil = toCount(init?.[meta.key], DEFAULT_MAX[meta.key])
    // 上限用于「已用/未用」判断；靶场可配 99，不设硬上限，只保证展示一致
    const max = Math.max(value, ceil)
    return {
      ...meta,
      value,
      max,
      empty: value <= 0,
      used: value <= 0,
      title: `${meta.label} ${value}/${max} —— ${meta.hint}`,
    }
  })
}
