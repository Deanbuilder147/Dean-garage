#!/usr/bin/env node
/**
 * skill-shape-parity.test.mjs — 技能形状「内核新算法 ≡ 现行结算」逐格相等（S1 第二波 / D 组验证网）
 * ==========================================================================
 * 目标（任务书 §5.3 / §4.2 / §8 第 4 项）
 * --------------------------------------------------------------------
 * 用户已批准「统一前端预览高亮与后端结算命中判定，只留一套算法」。本脚本是
 * D 组独立验证网：把后端 skillExecutor.cjs 现行 `_executeAreaSkill` 的
 * `shapeCells` 算法（L1153–1175）**逐行独立复刻**成「现行结算」基准，再断言
 * 内核新增 `enumerateSkillHitCells`（dist ESM）与之**逐格相等**：
 *
 *   现行结算（本脚本独立复刻，不 import skillExecutor / 不 import 被测转换）
 *       ≡ 内核 enumerateSkillHitCells（唯一被测入口）
 *       ⇒ 前端预览（C 组接线后直接调 enumerateSkillHitCells，与内核同源）
 *       ≡ 现行结算
 *
 * 前端镜像 ≡ 内核 由既有 scripts/preview-settlement-parity.test.mjs 覆盖；
 * 三方（内核 / 前端预览 / 现行结算）在 C 组接线后同源，故本脚本专攻最关键
 * 的一条边「内核新算法 ≡ 现行结算」，且**不依赖 B/C 组实现、不 import 被测
 * 代码以外的任何东西**，避免自证。
 *
 * 逐格相等 = 位置级三不变量（参照 shape-direction-contract.test.mjs）
 * --------------------------------------------------------------------
 *   1) 数量守恒 —— 内核格数 == 现行结算去重格数，且两侧自身无重复；
 *   2) 防误入 onlyShadow —— 内核多出（现行结算没有）的格必须为 0；
 *   3) 防漏格 onlyCurrent —— 内核缺少（现行结算有）的格必须为 0。
 * 另叠加「排序后 q,r 数组完全一致」的逐格相等断言，绝不以 .length 代替逐格比对，
 * 并在外扩包围盒逐格探针「形状外一格不得入集」（L1 教训：数量对、位置错）。
 *
 * 「现行结算」基准：逐行独立复刻 skillExecutor.cjs（不 import 它）
 * --------------------------------------------------------------------
 * 翻译层 _getUniversalFields L177–218：
 *   · DIR_MAP = { right:1, rightdown:2, leftdown:3, left:4, leftup:5, rightup:6 }
 *     （与 L178–180 逐字一致）
 *   · map_cannon.directions 方向名 → mcShapes[1–6]（仅 cells.length>0 才写）
 *   · 兼容 range.mcShapes 数字键直写
 *   · aoe.radius/spread>0 → aoe_mode='aoe'；否则有 mcShapes → 'map_cannon'
 *   · aoe_center = { center.q−9, center.r−9 }（center 缺省 9,9 → {0,0}），
 *     仅当 aoe 非 null 时存在（center=null 亦按 ??9 归 {0,0}）
 *   · aoe_radius = aoeRadius || cfg.aoe_radius || 0
 * 结算层 _executeAreaSkill L1153–1175：
 *   · originUnit = 传入的 originCoord（aoe_origin==='target' 时由调用方传主目标坐标，
 *     契约 §4.1；本网 3 个原点即 3 个 originUnit）
 *   · fireDir = 显式方向 1–6 原值（复刻 explicitDir 分支，绝不 -1）
 *   · 地图炮：mcShapes[String(fireDir)] 逐格 originUnit + {q,r}；取不到 → 空数组
 *     （★ 现行地图炮分支**不做** mapBounds 裁剪）
 *   · 靶心 aoe_mode==='aoe' 且 aoe_center 存在：
 *       cq = originUnit.q + aoe_center.q, cr = originUnit.r + aoe_center.r
 *       rad = Number(aoe_radius) || 1
 *       在 0<=q<mapW × 0<=r<mapH 内逐格 `hexDistanceCoord <= rad` 展开
 *       （★ 隐含 mapW×mapH 边界裁剪）
 * 口径核实：hexKey.cjs 全量 re-export 内核 hexMath；hexDistanceCoord(a,b)
 *   ≡ hexDistance(a.q,a.r,b.q,b.r)（hexMath.ts:51–53），与 getHexesInRange
 *   内部同源（Even-R offset→axial→cube）。故本脚本复刻用 dist/hexMath.js 的
 *   hexDistance，与后端 hexDistanceCoord 逐格等价（另有恒执行口径自证）。
 *
 * 「契约 vs 代码现实」不符点（已逐条核对，回报主代理）
 * --------------------------------------------------------------------
 * (a) 批准口径「地图炮六向各写死一组偏移 / 选右下扫右下那几格」，但生产落库
 *     `sweep_area.map_cannon.directions` **只有 right 一向**（dir=1）；
 *     dir=2..6 现行结算 mcShapes 查不到 → shapeCells 空集。本网忠实复刻此现实。
 * (b) 后端地图炮 handDrawn **不裁剪** mapBounds（L1156–1161 直接叠加 origin），
 *     仅靶心 radius 在 mapW×mapH 内展开（L1164–1175 隐含裁剪）。契约 §4.2 原写
 *     「对 cells 统一过滤」，靠边界原点会分叉。**主代理 2026-12-03 裁定本波必修**：
 *     A 组已把内核 mapBounds 过滤限定为仅 radius 生效、handDrawn 零裁剪
 *     （combatQuery.ts:589 / dist combatQuery.js:396）。本网 ORIGINS 增至 4 处、
 *     含边界原点 (19,19)，E 段显式断言 handDrawn 越界 3 格不裁剪、radius 裁剪到
 *     [0,20)²，主网不再靠安全区规避该差异。
 * (c) `throw`(投掷) 的 aoe.center = {q:8,r:8} 而非画布中心 {9,9}，
 *     故 originOffset = {-1,-1}（非零），半径 spread=2。
 * (d) `火力覆盖` aoe.center=null（缺省 {9,9}→{0,0}）、aoe_origin='target'。
 * (e) `长柄` 的 map_cannon.directions 是字符串 "cross"，后端翻译层判据
 *     `typeof mc === 'object'` 会跳过，不算形状，归入 40 条无形状。
 *
 * 防空洞（主代理补充规格）：主网里大量是「空集 ≡ 空集」或「同一 radius 重复
 *   6 次」，全绿可能只是 0≡0 恒真。故 A2 段显式统计并断言非空组/空集组均存在
 *   且都被完整逐格断言（不跳过、不判失败），打印计数；敏感度负例只在非空组做。
 *   D 段覆盖前端真实调用 direction=null：throw 的 null 与 1–6 共 7 次结果逐格
 *   相等，且都 ≡ 复刻基准（radius=2 / 20×20 裁剪 = 19 格）。火力覆盖
 *   (aoe_origin='target') 本波前端不预览，但主网仍完整覆盖、不删。
 *
 * 用法：node scripts/skill-shape-parity.test.mjs [--verbose]
 * 退出码：0 全绿（含「主网待接线」SKIP 态）；1 存在逐格分叉 / 三不变量被破坏
 * 敏感度自证：SKILL_PARITY_MUTATE=1 node scripts/skill-shape-parity.test.mjs
 *             （故意把内核输出单格偏移 + 篡改复刻的半径/偏移，本脚本必须变红、退出 1）
 *             兼容别名 SHAPE_MUTATE=1（与既有 shape-direction-contract 同族）。
 * 依赖：dist/combatQuery.js 需含 enumerateSkillHitCells（A 组落地 + 主代理
 *       build:kernel 后生效）；未编译时主网优雅 SKIP 并醒目提示，不假绿、不阻断。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const VERBOSE = process.argv.includes('--verbose')
// 敏感度注入：主变量 SKILL_PARITY_MUTATE，兼容既有脚本同族别名 SHAPE_MUTATE
const MUTATE = process.env.SKILL_PARITY_MUTATE === '1' || process.env.SHAPE_MUTATE === '1'

// 基础六角数学（复刻现行结算的唯一允许依赖）：hexDistance / getHexesInRange /
// getHexKey / hexDistanceCoord 均取自共享内核真相源，禁止另写第二套公式。
const K = await import('file://' + resolve(ROOT, 'shared-kernel/dist/hexMath.js'))
// 唯一被测入口 + 既有方向解析契约（parseDirection 非法值抛 RangeError）
let Q = null
try {
  Q = await import('file://' + resolve(ROOT, 'shared-kernel/dist/combatQuery.js'))
} catch { /* 待主代理 build:kernel */ }
const HAS_ENUM = !!(Q && typeof Q.enumerateSkillHitCells === 'function')
const HAS_PARSE = !!(Q && typeof Q.parseDirection === 'function')

// 生产词条配置：只读，绝不修改（MD5 红线 cc922a7a7a93959983eff511b69feaf7）
const cfgPath = resolve(ROOT, 'services/combat-service/src/config/glossary-skill-config.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
const skills = cfg.skills || cfg
const skillKeys = Object.keys(skills).filter((k) => skills[k] && typeof skills[k] === 'object')

let pass = 0
let fail = 0
let skipped = 0
const failures = []

function check(name, a, b, inputDesc) {
  const sa = JSON.stringify(a)
  const sb = JSON.stringify(b)
  if (sa === sb) {
    pass++
    if (VERBOSE) console.log(`  ok   ${name}${inputDesc ? ' ← ' + inputDesc : ''}`)
  } else {
    fail++
    failures.push(`${name}${inputDesc ? ' ← ' + inputDesc : ''}\n     期望: ${sa}\n     实际: ${sb}`)
  }
}
function checkTrue(name, cond, inputDesc) {
  if (cond) {
    pass++
    if (VERBOSE) console.log(`  ok   ${name}${inputDesc ? ' ← ' + inputDesc : ''}`)
  } else {
    fail++
    failures.push(`${name}${inputDesc ? ' ← ' + inputDesc : ''} —— 断言不成立`)
  }
}

const keyOf = (q, r) => `${q},${r}`
const cellKeys = (arr) => (arr || []).map((c) => keyOf(c.q, c.r))
const sortedKeys = (arr) => cellKeys(arr).sort()
const sameSet = (a, b) => {
  const A = new Set(cellKeys(a)), B = new Set(cellKeys(b))
  if (A.size !== B.size) return false
  for (const k of A) if (!B.has(k)) return false
  return true
}

function bboxOf(set) {
  let minQ = Infinity, maxQ = -Infinity, minR = Infinity, maxR = -Infinity
  for (const k of set) {
    const [q, r] = k.split(',').map(Number)
    if (q < minQ) minQ = q
    if (q > maxQ) maxQ = q
    if (r < minR) minR = r
    if (r > maxR) maxR = r
  }
  if (!Number.isFinite(minQ)) return [0, 0, 0, 0]
  return [minQ, maxQ, minR, maxR]
}

/** 敏感度注入：把集合的一个格挪到「确定不属于期望集合」的最近位置 */
function mutateOneCell(arr, expected) {
  if (!arr || !arr.length) return [{ q: 9999, r: 9999 }]
  const out = arr.map((c) => ({ q: c.q, r: c.r }))
  const c = out[0]
  let step = 1
  while (expected.has(keyOf(c.q + step, c.r)) && step < 50) step++
  out[0] = { q: c.q + step, r: c.r }
  return out
}

/**
 * 位置级三不变量检查器（shadow=内核输出, cur=现行结算基准）。
 * 返回：数量守恒 / 防误入 onlyShadow / 防漏格 onlyCurrent / 外扩探针。
 */
function parityInvariants(shadowArr, curArr) {
  const curKeys = cellKeys(curArr)
  const shKeys = cellKeys(shadowArr)
  const curSet = new Set(curKeys)
  const shSet = new Set(shKeys)
  const onlyShadow = [...shSet].filter((k) => !curSet.has(k)).sort()   // 内核误入（多格）
  const onlyCurrent = [...curSet].filter((k) => !shSet.has(k)).sort()  // 内核漏格
  const dupShadow = shKeys.length - shSet.size
  const dupCur = curKeys.length - curSet.size
  const countOk = shKeys.length === curSet.size && dupShadow === 0 && dupCur === 0
  // 形状(cur)外一格不得入 shadow：外扩包围盒逐格探针
  let intruders = 0
  const [minQ, maxQ, minR, maxR] = bboxOf(curSet)
  for (let q = minQ - 1; q <= maxQ + 1; q++) {
    for (let r = minR - 1; r <= maxR + 1; r++) {
      const k = keyOf(q, r)
      if (!curSet.has(k) && shSet.has(k)) intruders++
    }
  }
  return { countOk, onlyShadow, onlyCurrent, dupShadow, dupCur, intruders, curSet }
}

// ---------------------------------------------------------------
// 常量：方向 / 原点 / 地图边界
//   ORIGINS = 3 处安全区（奇数行 r=5,3 / 偶数行 r=10，覆盖 Even-R 奇偶行）
//           + 1 处边界原点 BOUNDARY_ORIGIN=(19,19)。
//   ★ 主代理裁定（本波必修）：内核 mapBounds 仅对 radius 生效、handDrawn 零裁剪
//     （对齐后端 L1156–1161 不裁剪 / L1164–1175 隐含裁剪）。边界原点让 sweep_area
//     地图炮 3 格整体落在 q>19 越界区，专测「handDrawn 不裁剪」；靶心 radius 裁剪。
//     主网不再靠安全区规避该口径差异，E 段另补显式断言并打印边界组数。
// ---------------------------------------------------------------
const DIR_MAP = { right: 1, rightdown: 2, leftdown: 3, left: 4, leftup: 5, rightup: 6 }
const DIRS = [1, 2, 3, 4, 5, 6]
const BOUNDARY_ORIGIN = { q: 19, r: 19 }
const ORIGINS = [
  { q: 5, r: 5 }, { q: 10, r: 10 }, { q: 8, r: 3 },
  BOUNDARY_ORIGIN,
]
const BOUNDS = { width: 20, height: 20 }

// ---------------------------------------------------------------
// 生产词条筛选：3 条带形状 / 40 条无形状
//   判据（任务书 §5.3）：map_cannon.directions 非空 / range.mcShapes 非空 /
//   aoe.radius|spread>0。与后端翻译层 `typeof mc === 'object'` 同口径，
//   故字符串 "cross"（长柄）与空数组 [] / 空对象 {} 均不算形状。
// ---------------------------------------------------------------
function hasShape(skill) {
  const mc = skill.map_cannon && skill.map_cannon.directions
  const mcNonEmpty = mc && typeof mc === 'object' &&
    Object.keys(DIR_MAP).some((k) => Array.isArray(mc[k]) && mc[k].length > 0)
  const rmc = skill.range && skill.range.mcShapes
  const rmcNonEmpty = rmc && typeof rmc === 'object' &&
    Object.keys(rmc).some((k) => Array.isArray(rmc[k]) && rmc[k].length > 0)
  const aoe = skill.aoe && typeof skill.aoe === 'object' ? skill.aoe : null
  const aoeNonZero = !!aoe && (Number(aoe.radius) > 0 || Number(aoe.spread) > 0)
  return !!(mcNonEmpty || rmcNonEmpty || aoeNonZero)
}
const shapedKeys = skillKeys.filter((k) => hasShape(skills[k]))
const plainKeys = skillKeys.filter((k) => !hasShape(skills[k]))

// ---------------------------------------------------------------
// 【复刻 1/2】翻译层 _getUniversalFields L177–218（逐行独立实现）
//   返回 _executeAreaSkill 实际消费的 4 个字段：
//   { aoe_mode, mcShapes, aoe_radius, aoe_center }
// ---------------------------------------------------------------
function translateUniversalFields(skill) {
  let aoe_mode = skill.aoe_mode || ''
  const mcShapes = {}
  // L184–192：map_cannon.directions 方向名 → mcShapes[1–6]（逐格归一 {q,r}）
  const mc = skill.map_cannon && skill.map_cannon.directions
  if (mc && typeof mc === 'object') {
    Object.keys(DIR_MAP).forEach((k) => {
      const cells = (mc[k] || []).map((c) =>
        Array.isArray(c) ? { q: Number(c[0]), r: Number(c[1]) }
                         : { q: Number(c.q), r: Number(c.r) })
      if (cells.length) mcShapes[DIR_MAP[k]] = cells
    })
  }
  // L194–202：兼容 range.mcShapes 数字键直写
  const nativeMc = skill.range && skill.range.mcShapes
  if (nativeMc && typeof nativeMc === 'object') {
    Object.keys(nativeMc).forEach((k) => {
      const cells = (nativeMc[k] || []).map((c) =>
        Array.isArray(c) ? { q: Number(c[0]), r: Number(c[1]) }
                         : { q: Number(c.q), r: Number(c.r) })
      if (cells.length) mcShapes[k] = cells
    })
  }
  // L203–209：aoe.radius/spread>0 视为靶心；否则有 mcShapes 视为地图炮
  const aoe = skill.aoe && typeof skill.aoe === 'object' ? skill.aoe : null
  const aoeRadius = (aoe && (Number(aoe.radius) > 0 || Number(aoe.spread) > 0))
    ? (Number(aoe.radius) || Number(aoe.spread)) : 0
  if (!aoe_mode) {
    if (Object.keys(mcShapes).length > 0) aoe_mode = 'map_cannon'
    else if (aoeRadius > 0) aoe_mode = 'aoe'
  }
  // L213–216：aoe_radius 兜底 + aoe.center 画布绝对格 → 相对偏移（center − 9,9）
  const aoe_radius = aoeRadius || skill.aoe_radius || 0
  const aoe_center = aoe
    ? { q: Number(aoe.center?.q ?? aoe.center?.[0] ?? 9) - 9,
        r: Number(aoe.center?.r ?? aoe.center?.[1] ?? 9) - 9 }
    : null
  return { aoe_mode, mcShapes, aoe_radius, aoe_center }
}

/**
 * 【复刻 2/2】现行结算 _executeAreaSkill L1153–1175 的 shapeCells（逐行独立实现）。
 *   originCoord = originUnit；dir = fireDir（1–6 原值，绝不 -1）；
 *   bounds = { width: mapW, height: mapH }。
 *   tamper（仅敏感度负例用）：{ radiusDelta } 篡改靶心半径 / { offsetDelta }
 *   篡改地图炮首格偏移，用于证明复刻算法对「半径 / 偏移」参数敏感。
 * 不 import skillExecutor、不 import 任何内核形状枚举/转换，避免自证。
 */
function currentShapeCells(skill, originCoord, dir, bounds, tamper = {}) {
  const uf = translateUniversalFields(skill)
  const originUnit = originCoord
  let shapeCells = []
  // L1154–1155：显式方向 1–6 原值（本网只测显式方向，不复刻 dirOf 自动量化）
  const fireDir = dir
  // L1156–1161：地图炮 —— 按方向查 mcShapes[String(fireDir)]，逐格 originUnit + {q,r}
  if (uf.mcShapes && fireDir != null && uf.mcShapes[String(fireDir)]) {
    shapeCells = uf.mcShapes[String(fireDir)].map((p) => ({
      q: originUnit.q + (Array.isArray(p) ? p[0] : (p.q ?? 0)),
      r: originUnit.r + (Array.isArray(p) ? p[1] : (p.r ?? 0)),
    }))
    if (tamper.offsetDelta && shapeCells.length) {
      shapeCells = shapeCells.map((c, i) => i === 0 ? { q: c.q + tamper.offsetDelta, r: c.r } : c)
    }
  }
  // L1164–1175：靶心 aoe_mode==='aoe' —— 中心 originUnit + aoe_center，
  //   在 mapW×mapH 内逐格 hexDistanceCoord <= rad 展开（隐含边界裁剪）
  if ((!shapeCells.length || uf.aoe_mode === 'aoe') && uf.aoe_mode === 'aoe' && uf.aoe_center) {
    const cq = (originUnit.q || 0) + Number(uf.aoe_center.q)
    const cr = (originUnit.r || 0) + Number(uf.aoe_center.r)
    const rad = (Number(uf.aoe_radius) || 1) + (tamper.radiusDelta || 0)
    const mapW = bounds.width
    const mapH = bounds.height
    shapeCells = []
    for (let q = 0; q < mapW; q++) {
      for (let r = 0; r < mapH; r++) {
        // hexDistanceCoord({q:cq,r:cr},{q,r}) ≡ hexDistance(cq,cr,q,r)（hexMath.ts:51–53）
        if (K.hexDistance(cq, cr, q, r) <= rad) shapeCells.push({ q, r })
      }
    }
  }
  return shapeCells
}

/** 独立尺子：用 getHexesInRange + mapBounds 裁剪重建靶心期望（恒执行，验证复刻靶心不写错） */
function radiusTruth(center, rad, bounds) {
  return K.getHexesInRange(center.q, center.r, rad)
    .filter((c) => c.q >= 0 && c.q < bounds.width && c.r >= 0 && c.r < bounds.height)
    .map((c) => ({ q: c.q, r: c.r }))
}

console.log('── 技能形状逐格相等 · 内核 enumerateSkillHitCells ≡ 现行结算 (S1 第二波 / D 组) ──')
console.log(`   生产词条 ${skillKeys.length} 条 → 带形状 ${shapedKeys.length} 条 [${shapedKeys.join(', ')}] / 无形状 ${plainKeys.length} 条`)
console.log(`   方向 ${DIRS.length} 个(1–6 原值) / 原点 ${ORIGINS.length} 处 / 地图 ${BOUNDS.width}×${BOUNDS.height}`)
console.log(`   主网 = ${shapedKeys.length} × ${DIRS.length} × ${ORIGINS.length} = ${shapedKeys.length * DIRS.length * ORIGINS.length} 组`)

// ---------------------------------------------------------------
// S0. 筛选自证（恒执行，不依赖被测函数）
// ---------------------------------------------------------------
check('生产词条总数 = 43', skillKeys.length, 43)
check('带形状词条数 = 3', shapedKeys.length, 3)
check('无形状词条数 = 40', plainKeys.length, 40)
checkTrue('3 条带形状词条键符合生产事实',
  ['throw', 'sweep_area', '火力覆盖'].every((k) => shapedKeys.includes(k)),
  shapedKeys.join(', '))
check('方向名映射逐字一致 skillExecutor.cjs:178–180', DIR_MAP,
  { right: 1, rightdown: 2, leftdown: 3, left: 4, leftup: 5, rightup: 6 })

// ---------------------------------------------------------------
// S1. 复刻算法自证（恒执行）：逐条核对 translate + shapeCells 与后端一致
// ---------------------------------------------------------------
let selfChecks = 0
{
  const ufThrow = translateUniversalFields(skills.throw)
  const ufCover = translateUniversalFields(skills['火力覆盖'])
  const ufSweep = translateUniversalFields(skills.sweep_area)
  check('throw.center−9,9 = {-1,-1}', ufThrow.aoe_center, { q: -1, r: -1 }, 'center={8,8}'); selfChecks++
  check('throw.aoe_mode = aoe', ufThrow.aoe_mode, 'aoe'); selfChecks++
  check('throw.aoe_radius = 2', ufThrow.aoe_radius, 2); selfChecks++
  check('火力覆盖.center 缺省 → {0,0}', ufCover.aoe_center, { q: 0, r: 0 }, 'center=null'); selfChecks++
  check('火力覆盖.aoe_mode = aoe', ufCover.aoe_mode, 'aoe'); selfChecks++
  check('火力覆盖.aoe_radius = 2', ufCover.aoe_radius, 2); selfChecks++
  // 主代理补充口径：aoe_origin='target' → 复刻/内核的 originUnit 即主目标坐标，
  // 本网 3 个原点对火力覆盖而言就是 3 个主目标坐标（对齐后端 L1152），保持覆盖不删。
  check('火力覆盖.aoe_origin = target（形状原点=主目标坐标）',
    skills['火力覆盖'].aoe_origin, 'target'); selfChecks++
  check('3 条带形状词条均无落库 aoe_mode（靠翻译层推断）',
    [skills.throw, skills.sweep_area, skills['火力覆盖']].map((s) => s.aoe_mode || ''),
    ['', '', '']); selfChecks++
  check('sweep_area.aoe_mode = map_cannon', ufSweep.aoe_mode, 'map_cannon'); selfChecks++
  check('sweep_area.mcShapes 仅 right(键 1)', Object.keys(ufSweep.mcShapes).sort(), ['1']); selfChecks++
  check('sweep_area.right 偏移 [[1,0],[2,0],[3,0]]',
    ufSweep.mcShapes['1'].map((c) => [c.q, c.r]), [[1, 0], [2, 0], [3, 0]]); selfChecks++

  // hexDistanceCoord ≡ hexDistance 口径自证（抽样，坐实复刻用 hexDistance 忠实）
  if (typeof K.hexDistanceCoord === 'function') {
    let eq = true
    for (let q = 0; q < 8 && eq; q++) {
      for (let r = 0; r < 8; r++) {
        if (K.hexDistanceCoord({ q: 4, r: 4 }, { q, r }) !== K.hexDistance(4, 4, q, r)) { eq = false; break }
      }
    }
    checkTrue('hexDistanceCoord ≡ hexDistance（后端口径=内核测距）', eq)
    selfChecks++
  }

  // 靶心：复刻 currentShapeCells ≡ getHexesInRange+裁剪（独立尺子）
  for (const k of shapedKeys) {
    const uf = translateUniversalFields(skills[k])
    if (uf.aoe_mode !== 'aoe' || !uf.aoe_center) continue
    for (const o of ORIGINS) {
      const center = { q: (o.q || 0) + Number(uf.aoe_center.q), r: (o.r || 0) + Number(uf.aoe_center.r) }
      const rad = Number(uf.aoe_radius) || 1
      const cur = currentShapeCells(skills[k], o, 1, BOUNDS)
      const truth = radiusTruth(center, rad, BOUNDS)
      check(`复刻靶心 ≡ getHexesInRange+裁剪 ${k}@(${o.q},${o.r})`, sortedKeys(cur), sortedKeys(truth))
      selfChecks++
    }
  }

  // 地图炮：dir=1 命中 right 3 格（证明按 1–6 原值查表、未被 -1）；dir=2..6 现行结算空集
  for (const o of ORIGINS) {
    const cur1 = currentShapeCells(skills.sweep_area, o, 1, BOUNDS)
    check(`sweep_area dir=1 = origin+{1,0},{2,0},{3,0} @(${o.q},${o.r})`,
      sortedKeys(cur1),
      [keyOf(o.q + 1, o.r), keyOf(o.q + 2, o.r), keyOf(o.q + 3, o.r)].sort())
    selfChecks++
    for (const d of [2, 3, 4, 5, 6]) {
      check(`sweep_area dir=${d} 现行结算空集 @(${o.q},${o.r})`,
        sortedKeys(currentShapeCells(skills.sweep_area, o, d, BOUNDS)), [])
      selfChecks++
    }
  }
}

// ---------------------------------------------------------------
// S2. parseDirection 既有契约不回退（恒执行，dist 现有导出）
// ---------------------------------------------------------------
let parseChecks = 0
if (!HAS_PARSE) {
  console.log('  ⏭ 待接线：combatQuery.parseDirection 未编译，方向解析断言跳过')
  skipped++
} else {
  for (const d of DIRS) {
    const info = Q.parseDirection(d)
    check(`parseDirection(${d}).value 原值不被 -1`, info.value, d)
    check(`parseDirection(${d}).steps = value-1`, info.steps, d - 1)
    parseChecks += 2
  }
  check('parseDirection("3") 数字字符串合法', Q.parseDirection('3').value, 3); parseChecks++
  for (const bad of [0, 7, -1, 1.5, 2.5, '0', '7', '', 'abc', null, undefined, NaN]) {
    let threw = false
    try { Q.parseDirection(bad) } catch (e) { threw = e instanceof RangeError }
    checkTrue(`parseDirection 非法值抛 RangeError ← ${String(bad)}`, threw)
    parseChecks++
  }
}

// ---------------------------------------------------------------
// A. 主网：3 条带形状 × 6 方向 × 3 原点 = 54 组逐格相等 + 位置级三不变量
// ---------------------------------------------------------------
let parityGroups = 0
let nonEmptyGroups = 0   // 内核输出非空的主网组数（防空洞：证明确有格在逐格比较）
let emptyGroups = 0      // 内核输出空集的主网组数（0≡0 仍完整断言、不跳过、不判失败）
let nonEmptyCells = 0    // 非空组累计格数（观测）
let holeChecks = 0       // 防空洞断言条数
let nullDirChecks = 0    // direction=null 前端真实调用路径断言条数
let mainSkipped = 0
if (!HAS_ENUM) {
  const n = shapedKeys.length * DIRS.length * ORIGINS.length
  console.log(`  ⏭ 待接线：dist/combatQuery.js 未导出 enumerateSkillHitCells（A 组落地 + 主代理 build:kernel 后生效），主网 ${n} 组 SKIP`)
  mainSkipped += n
  skipped++
}
for (const k of shapedKeys) {
  const skill = skills[k]
  for (const dir of DIRS) {
    for (const o of ORIGINS) {
      const tag = `${k} dir=${dir} origin=(${o.q},${o.r})`
      const cur = currentShapeCells(skill, o, dir, BOUNDS)
      const curSet = new Set(cellKeys(cur))
      if (!HAS_ENUM) { parityGroups++; continue }

      const res = Q.enumerateSkillHitCells(o, skill, dir, 0, BOUNDS)
      // 防空洞统计：用未污染的内核原始输出计数。空集组仍完整参与下面所有
      // 逐格相等 / 三不变量断言（0≡0 是与后端一致的正确行为，不跳过、不判失败）。
      const rawCount = (res.cells || []).length
      if (rawCount > 0) { nonEmptyGroups++; nonEmptyCells += rawCount } else emptyGroups++
      // 敏感度注入：故意把内核输出单格偏移，验证逐格相等/三不变量必须变红
      const shadow = MUTATE
        ? mutateOneCell(res.cells, curSet)
        : (res.cells || [])
      parityGroups++

      // ① 逐格相等：排序后 q,r 数组完全一致（不是只比 .length）
      check(`内核 ≡ 现行结算 逐格相等 ${tag}`, sortedKeys(shadow), sortedKeys(cur))
      // ② 三不变量（数量守恒 / 防误入 onlyShadow / 防漏格 onlyCurrent 均为 0）
      const inv = parityInvariants(shadow, cur)
      checkTrue(`数量守恒 ${tag}`, inv.countOk,
        `内核 ${cellKeys(shadow).length} / 现行 ${curSet.size}，内核重复 ${inv.dupShadow}、现行重复 ${inv.dupCur}`)
      check(`防误入 onlyShadow = 0 ${tag}`, inv.onlyShadow, [])
      check(`防漏格 onlyCurrent = 0 ${tag}`, inv.onlyCurrent, [])
      checkTrue(`形状外一格不得入集 ${tag}`, inv.intruders === 0, `探针命中 ${inv.intruders} 格`)
      // ③ 方向 1–6 原值不被 -1（契约 §4.1/§4.3）
      check(`direction 1–6 原值不被 -1 ${tag}`, res.direction, dir)
    }
  }
}

// ---------------------------------------------------------------
// A2. 防空洞断言（主代理补充）：54 组里大量是「空集 ≡ 空集」或「同一 radius
//     重复 6 次」，全绿可能只是 0≡0 恒真。此处显式统计并断言非空组存在、
//     空集组存在且被完整断言，证明逐格比较真的在比格；敏感度负例只在非空组做。
// ---------------------------------------------------------------
if (HAS_ENUM) {
  // 随 ORIGINS.length 自动调整：2 条靶心(throw/火力覆盖)全方向全原点 +
  // sweep dir1 全原点 = 非空；sweep dir2–6 全原点 = 空集。
  const expNonEmpty = 2 * DIRS.length * ORIGINS.length + ORIGINS.length
  const expEmpty = (DIRS.length - 1) * ORIGINS.length
  check('主网总组数 = 非空组 + 空集组', nonEmptyGroups + emptyGroups, parityGroups)
  checkTrue('至少存在非空组（防空洞）', nonEmptyGroups > 0, `非空 ${nonEmptyGroups} / 空集 ${emptyGroups}`)
  checkTrue('确实覆盖空集组（0≡0 未跳过、未判失败）', emptyGroups > 0, `空集 ${emptyGroups} 组`)
  check('非空组数 = 2 靶心×6向×N原点 + sweep dir1×N原点', nonEmptyGroups, expNonEmpty)
  check('空集组数 = sweep dir2–6(5)×N原点', emptyGroups, expEmpty)
  checkTrue('非空组累计格数 > 0', nonEmptyCells > 0, `累计 ${nonEmptyCells} 格`)
  holeChecks += 6
  console.log(`   主网非空组 ${nonEmptyGroups} 组（累计 ${nonEmptyCells} 格） / 空集组 ${emptyGroups} 组（0≡0 均逐格断言、未跳过未判失败）`)
}

// ---------------------------------------------------------------
// B. 40 条无形状词条 × 6 方向：不产生形状格（source==='none' 或 cells 为空）
// ---------------------------------------------------------------
let plainGroups = 0
if (!HAS_ENUM) {
  const n = plainKeys.length * DIRS.length
  console.log(`  ⏭ 待接线：无形状词条 ${n} 组断言 SKIP（依赖 enumerateSkillHitCells）`)
  mainSkipped += n
}
for (const k of plainKeys) {
  for (const dir of DIRS) {
    const tag = `${k} dir=${dir}`
    if (!HAS_ENUM) { plainGroups++; continue }
    const res = Q.enumerateSkillHitCells(ORIGINS[0], skills[k], dir, 0, BOUNDS)
    plainGroups++
    checkTrue(`无形状不产格 ${tag}`,
      !!res && (res.source === 'none' || (Array.isArray(res.cells) && res.cells.length === 0)),
      res ? `source=${res.source} cells=${(res.cells || []).length}` : 'res 为空')
  }
}

// ---------------------------------------------------------------
// C. 敏感度自证（内置负例，恒执行）：证明比较器不是「恒真比较器」
//    · 干净样本通过、单格偏移变红
//    · 复刻算法「半径 +1 / 偏移 +1」篡改后与干净输出逐格不等（半径 / 偏移敏感）
// ---------------------------------------------------------------
let sensChecks = 0
{
  const o = ORIGINS[0]
  const clean = currentShapeCells(skills.throw, o, 1, BOUNDS)
  const es = new Set(cellKeys(clean))
  const bad = mutateOneCell(clean, es)
  // ★ 主代理补充：敏感度必须在非空组上做（空集上改偏移/半径测不出分叉）。
  //   本段样本取 throw 靶心 radius=2 → 19 格，是主网里的非空组，确证有效。
  checkTrue('敏感度负例样本非空（改偏移/半径才有效）', clean.length > 0, `样本 ${clean.length} 格`)
  check('敏感度负例样本 = 19 格（throw radius=2 / 20×20 裁剪）', clean.length, 19)
  sensChecks += 2
  checkTrue('敏感度·干净样本通过', parityInvariants(clean, clean).onlyShadow.length === 0 && parityInvariants(clean, clean).onlyCurrent.length === 0)
  checkTrue('敏感度·单格偏移应变红', parityInvariants(bad, clean).onlyShadow.length > 0 || parityInvariants(bad, clean).onlyCurrent.length > 0)
  sensChecks += 2
  // 半径篡改：throw 靶心 radius +1
  const radBad = currentShapeCells(skills.throw, o, 1, BOUNDS, { radiusDelta: 1 })
  checkTrue('敏感度·半径 +1 篡改应被逐格比较抓到', !sameSet(clean, radBad),
    `干净 ${es.size} 格 / 篡改 ${new Set(cellKeys(radBad)).size} 格`)
  sensChecks++
  // 偏移篡改：sweep_area 地图炮首格 q +1
  const mcClean = currentShapeCells(skills.sweep_area, o, 1, BOUNDS)
  const mcBad = currentShapeCells(skills.sweep_area, o, 1, BOUNDS, { offsetDelta: 1 })
  checkTrue('敏感度·偏移 +1 篡改应被逐格比较抓到', !sameSet(mcClean, mcBad))
  sensChecks++
}

// ---------------------------------------------------------------
// D. 前端真实调用路径（主代理补充）：投掷 throw 在 selectedAoeDir=null 时
//    调 enumerateSkillHitCells(direction=null)。契约 §4.2：direction 为 null
//    时按 1（正右）解析形状、返回的 direction 仍记 null；radius 形状方向无关，
//    故 null 与 1–6 共 7 次结果应逐格相等，且都 ≡ 独立复刻的后端现行基准
//    （radius=2 / 20×20 裁剪 = 19 格）。防「null 方向被误当成方向型形状」回归。
//    火力覆盖(aoe_origin='target') 本波前端不预览，但主网 54 组仍完整覆盖它
//    （影子比对与验证网均不删，属「三类词条都验、只是前端不画」）。
// ---------------------------------------------------------------
if (!HAS_ENUM) {
  console.log('  ⏭ 待接线：direction=null 7 次逐格相等断言 SKIP（依赖 enumerateSkillHitCells）')
  skipped++
} else {
  const o = ORIGINS[0]
  const bench = currentShapeCells(skills.throw, o, 1, BOUNDS) // 复刻后端现行基准（radius 与方向无关）
  check('throw.radius=2 现行基准 = 19 格（六边形 1+6+12）', bench.length, 19); nullDirChecks++
  const DIR_ARGS = [null, ...DIRS]
  const results = DIR_ARGS.map((d) => Q.enumerateSkillHitCells(o, skills.throw, d, 0, BOUNDS))
  // ① 7 次都 ≡ 独立复刻基准
  results.forEach((res, i) => {
    check(`throw dir=${String(DIR_ARGS[i])} ≡ 现行基准(19格)`, sortedKeys(res.cells), sortedKeys(bench))
    nullDirChecks++
  })
  // ② 7 次彼此逐格相等（以 direction=null 那次为首参照）
  results.forEach((res, i) => {
    if (i === 0) return
    check(`throw 7次结果逐格相等 null≡${DIR_ARGS[i]}`, sortedKeys(results[0].cells), sortedKeys(res.cells))
    nullDirChecks++
  })
  // ③ direction 返回口径：null 仍记 null；1–6 仍为原值（不被 -1、不被回灌成 1）
  results.forEach((res, i) => {
    check(`throw direction 返回口径 ← ${String(DIR_ARGS[i])}`, res.direction, DIR_ARGS[i])
    nullDirChecks++
  })
  // ④ null 方向解析成 radius（非方向型形状），source 仍为 aoe、shape 为 radius
  check('throw dir=null 解析为 aoe 靶心形状（source）', results[0].source, 'aoe'); nullDirChecks++
  check('throw dir=null 解析为 radius 形状（kind）', results[0].shape && results[0].shape.kind, 'radius'); nullDirChecks++
}

// ---------------------------------------------------------------
// E. 边界原点（主代理裁定：mapBounds 口径差本波必修，主网不再靠安全区规避）
//    ORIGINS 含 BOUNDARY_ORIGIN=(19,19)：主网已含 3 词条 × 6 方向 = 18 组边界组
//    并逐格断言；此处补显式断言 + 打印边界组数：
//      · sweep_area(handDrawn)：越界 3 格 q>19 原样保留（不裁剪），内核 ≡ 现行复刻；
//      · throw / 火力覆盖(radius)：全部格裁剪到 [0,20)²，内核 ≡ 现行复刻。
//    复刻逻辑保持不变（handDrawn 不裁剪、radius 在 mapW×mapH 内展开）。
// ---------------------------------------------------------------
let boundaryChecks = 0
if (!HAS_ENUM) {
  console.log('  ⏭ 待接线：边界原点断言 SKIP（依赖 enumerateSkillHitCells）')
  skipped++
} else {
  const bo = BOUNDARY_ORIGIN
  const boundaryGroups = shapedKeys.length * DIRS.length
  console.log(`   边界原点 (${bo.q},${bo.r})：主网含 ${boundaryGroups} 组边界组（3 词条 × 6 方向），不再靠安全区规避 mapBounds 差异`)
  // ① handDrawn 不裁剪：sweep_area dir=1 = origin+{1,0},{2,0},{3,0} = 3 格，含越界格
  const curMc = currentShapeCells(skills.sweep_area, bo, 1, BOUNDS)
  const resMc = Q.enumerateSkillHitCells(bo, skills.sweep_area, 1, 0, BOUNDS)
  check('边界·sweep handDrawn 现行结算 = 3 格（不裁剪）', curMc.length, 3)
  check('边界·sweep handDrawn 内核 = 3 格（不裁剪）', (resMc.cells || []).length, 3)
  check('边界·sweep handDrawn 内核 ≡ 现行（3 格不裁剪）', sortedKeys(resMc.cells), sortedKeys(curMc))
  checkTrue('边界·sweep handDrawn 含 q>=20 越界格（证零裁剪）',
    (resMc.cells || []).some((c) => c.q >= BOUNDS.width || c.r >= BOUNDS.height),
    JSON.stringify(sortedKeys(resMc.cells)))
  boundaryChecks += 4
  // ② radius 裁剪：throw / 火力覆盖 每方向内核 ≡ 现行复刻，且所有格在 [0,20)²、裁后非空
  for (const k of ['throw', '火力覆盖']) {
    for (const d of DIRS) {
      const cur = currentShapeCells(skills[k], bo, d, BOUNDS)
      const res = Q.enumerateSkillHitCells(bo, skills[k], d, 0, BOUNDS)
      check(`边界·${k} radius dir=${d} 内核 ≡ 现行`, sortedKeys(res.cells), sortedKeys(cur))
      checkTrue(`边界·${k} radius dir=${d} 全部格裁剪到 [0,20)²`,
        (res.cells || []).every((c) => c.q >= 0 && c.q < BOUNDS.width && c.r >= 0 && c.r < BOUNDS.height),
        JSON.stringify(sortedKeys(res.cells).slice(0, 4)))
      checkTrue(`边界·${k} radius dir=${d} 裁后非空`, (res.cells || []).length > 0)
      boundaryChecks += 3
    }
  }
}

if (MUTATE) {
  console.log('   ⚠ SKILL_PARITY_MUTATE/SHAPE_MUTATE=1 已注入「内核单格偏移」（本轮预期为红、退出 1）')
}
// 主网因未编译而 SKIP 时，MUTATE 无法在主网制造红；显式兜底一条失败，
// 保证「MUTATE=1 必以退出码 1 结束」的敏感度契约在任何 dist 状态下都成立。
if (MUTATE && !HAS_ENUM) {
  fail++
  failures.push('MUTATE=1 但主网 SKIP（enumerateSkillHitCells 未编译）：敏感度主网验证无法完成，须 build:kernel 后复跑')
}

// ---------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------
console.log(
  `  覆盖：筛选自证 5 条 / 复刻自证 ${selfChecks} 条 / parseDirection ${parseChecks} 条` +
  ` / 主网逐格相等 ${parityGroups} 组（每组 6 条：逐格+数量+防误入+防漏格+探针+方向）` +
  ` / 防空洞断言 ${holeChecks} 条 / 无形状 ${plainGroups} 组 / null方向7次 ${nullDirChecks} 条` +
  ` / 敏感度负例 ${sensChecks} 条 / 边界原点 ${boundaryChecks} 条` +
  ` / SKIP ${skipped} 段（主网 ${mainSkipped} 组）`,
)
if (HAS_ENUM) {
  console.log(`  防空洞：非空组 ${nonEmptyGroups} 组（累计 ${nonEmptyCells} 格）/ 空集组 ${emptyGroups} 组（0≡0 均逐格断言、未跳过未判失败）—— 非空组存在，逐格比较非恒真`)
  console.log(`  边界：主网含 ${shapedKeys.length * DIRS.length} 组边界原点 (${BOUNDARY_ORIGIN.q},${BOUNDARY_ORIGIN.r})；sweep handDrawn 3 格零裁剪 / throw·火力覆盖 radius 裁剪到 [0,20)² —— 不再靠安全区规避差异`)
}
if (!HAS_ENUM) {
  console.log('  ⚠ 主网 SKIP：dist/combatQuery.js 尚无 enumerateSkillHitCells —— 本轮仅恒执行断言生效；')
  console.log('    须 A 组落地 + 主代理 npm run build:kernel 后重跑，主网逐格相等才算真验。')
}
if (fail === 0) {
  console.log(`✅ 全绿 ${pass}/${pass} — ${HAS_ENUM ? '内核 enumerateSkillHitCells ≡ 现行结算 shapeCells 逐格相等' : '恒执行断言无分叉（主网待接线）'}`)
  process.exit(0)
}
console.log(`❌ 存在 ${fail} 处逐格分叉 / 断言破坏（共 ${pass + fail} 条断言）：`)
failures.slice(0, 40).forEach((f) => console.log('  ✗ ' + f))
if (failures.length > 40) console.log(`  … 另有 ${failures.length - 40} 处未列出`)
process.exit(1)
