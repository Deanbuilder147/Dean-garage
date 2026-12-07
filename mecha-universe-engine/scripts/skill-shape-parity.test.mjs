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
 * 翻译层 _getUniversalFields（现行 skillExecutor.cjs L229–276）：
 *   · DIR_MAP = { right:1, rightdown:2, leftdown:3, left:4, leftup:5, rightup:6 }
 *     （与 L232 逐字一致）
 *   · map_cannon.directions 方向名 → mcShapes[1–6]（仅 cells.length>0 才写）
 *   · 兼容 range.mcShapes 数字键直写
 *   · 仅当 aoe_mode 缺省时推断：有 mcShapes → 'map_cannon'；
 *     否则 aoe.radius/spread>0 → 'aoe'（★ 显式 aoe_mode 不被推断覆盖）
 *   · aoe_center = { center.q−9, center.r−9 }（center 缺省 9,9 → {0,0}），
 *     仅当 aoe 非 null 时存在（center=null 亦按 ??9 归 {0,0}）
 *   · aoe_radius = aoeRadius || cfg.aoe_radius || 0
 *   · ★ S1 火力覆盖 B：显式 aoe_mode='rect' + aoe_rect:{width,height} 原样透传
 *     （L269；旧 aoe.radius/spread/aoe_radius 清零，内核 resolveSkillShape ⓪ 优先消费）
 * 结算层 _executeAreaSkill（现行 shapeCells，L1276–1318）：
 *   · originUnit = 传入的 originCoord（aoe_origin==='target' 时由调用方传主目标坐标，
 *     契约 §4.1；本网 4 个原点即 4 个 originUnit）
 *   · fireDir = 显式方向 1–6 原值（复刻 explicitDir 分支，绝不 -1）
 *   · 地图炮：mcShapes[String(fireDir)] 逐格 originUnit + {q,r}；取不到 → 空数组
 *     （★ 现行地图炮分支**不做** mapBounds 裁剪）
 *   · ★ 显式 rect（L1286–1303，优先级最高、覆盖地图炮/靶心）：以 originUnit 为原点，
 *       dq ∈ [-floor(width/2), width-1-floor(width/2)]、dr 同理（等价
 *       -floor(n/2)..floor((n-1)/2)：奇数居中、偶数向负方向多一格），逐格按
 *       0<=q<mapW && 0<=r<mapH 裁剪；宽高非正整数 → 空集（后端兜底口径）
 *   · 靶心 aoe_mode==='aoe' 且 aoe_center 存在（L1304–1317，rect 的 else 分支）：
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
 *     `sweep.map_cannon.directions` **只有 right 一向**（dir=1；M57 起由本体承接，原属 sweep_area）；
 *     dir=2..6 现行结算 mcShapes 查不到 → shapeCells 空集。本网忠实复刻此现实。
 * (b) 后端地图炮 handDrawn **不裁剪** mapBounds（直接叠加 origin）；靶心 radius 与
 *     显式 rect 均在 mapW×mapH 内展开（隐含裁剪）。契约 §4.2 原写「对 cells 统一
 *     过滤」，靠边界原点会分叉。**主代理 2026-12-03 裁定**：内核 mapBounds 过滤对
 *     radius 与 rect 生效、handDrawn 零裁剪（S1 火力覆盖 B 裁定 3，
 *     combatQuery.ts:635）。本网 ORIGINS 增至 4 处、含边界原点 (19,19)，E 段显式
 *     断言 handDrawn 越界 3 格不裁剪、radius/rect 裁剪到 [0,20)²，主网不再靠安全区
 *     规避该差异。
 * (c) `throw`(投掷) 的 aoe.center = {q:8,r:8} 而非画布中心 {9,9}，
 *     故 originOffset = {-1,-1}（非零），半径 spread=2。
 * (d) S1 火力覆盖 B 数据层：`火力覆盖` 改走 aoe_mode='rect' + aoe_rect:{5,5}，
 *     旧 aoe.radius/spread/aoe_radius 清零；aoe.center=null（缺省 {9,9}→{0,0}），
 *     aoe_origin='target'，落点即形状中心（originOffset={0,0}）。5×5 是配置特例，
 *     本网复刻对任意 width/height 通用。
 * (e) `长柄` 的 map_cannon.directions 是字符串 "cross"，后端翻译层判据
 *     `typeof mc === 'object'` 会跳过，不算形状，归入 39 条无形状。
 *     ★ 2026-12-07：投掷 aoe.spread 0→1（用户裁决「半径 2→1、减益可复数命中」）后，
 *       带形状词条由 3 条变 4 条（throw / 投掷 / sweep_area / 火力覆盖），无形状 40→39。
 *       ★ M57：sweep_precise / sweep_area 退场、本体 sweep 承接形状，带形状回到 3 条、总数 31。
 *
 * 防空洞（主代理补充规格）：主网里大量是「空集 ≡ 空集」或「同一 radius 重复
 *   6 次」，全绿可能只是 0≡0 恒真。故 A2 段显式统计并断言非空组/空集组均存在
 *   且都被完整逐格断言（不跳过、不判失败），打印计数；敏感度负例只在非空组做。
 *   D 段覆盖前端真实调用 direction=null：throw 的 null 与 1–6 共 7 次结果逐格
 *   相等，且都 ≡ 复刻基准（radius=1 / 20×20 裁剪 = 7 格；2026-12-07 半径 2→1，
 *   原为 radius=2 = 19 格）。火力覆盖
 *   (aoe_origin='target') 现由两视图直接调 enumerateSkillHitCells 预览（裁定 11），
 *   主网与 E/F 段均完整覆盖、不删。
 *   F 段：rect 独立真值（不调用内核/复刻） + 奇偶中心 + 边界裁剪 + 显式 rect
 *   压过残留 radius/mcShapes + 宽高篡改敏感度，用内存样本真验，不改生产配置。
 *
 * 用法：node scripts/skill-shape-parity.test.mjs [--verbose]
 * 退出码：0 全绿（含「主网待接线」SKIP 态）；1 存在逐格分叉 / 三不变量被破坏
 * 敏感度自证：SKILL_PARITY_MUTATE=1 node scripts/skill-shape-parity.test.mjs
 *             （故意把内核输出单格偏移 + 篡改复刻的半径/偏移/矩形宽高，本脚本必须变红、退出 1）
 *             兼容别名 SHAPE_MUTATE=1（与既有 shape-direction-contract 同族）。
 * 依赖：dist/combatQuery.js 需含 enumerateSkillHitCells（A 组落地 + 主代理
 *       build:kernel 后生效）；未编译时主网优雅 SKIP 并醒目提示，不假绿、不阻断。
 * 数据层：生产配置切 aoe_mode='rect' / aoe_rect=5×5 / 旧 radius=0 后，S1 自证
 *       自动切到新口径；未切换时仍完整断言旧态并显式打印「待数据层」，绝不假绿。
 *       F 段始终用内存样本真验 rect，不落盘改配置。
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

// 生产词条配置：只读，绝不修改。
//   S1 火力覆盖 B 数据层 MD5（历史值）= 7bba17c9b5a0162abc327fb91cbac4b3（aoe_mode=rect /
//   aoe_rect=5×5 / 旧 radius·spread·aoe_radius 清零）；公式层基线 MD5 =
//   cc922a7a7a93959983eff511b69feaf7（任务书 §2 / 裁定 10，两段提交分别记录）。
const cfgPath = resolve(ROOT, 'services/combat-service/src/config/glossary-skill-config.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
const skills = cfg.skills || cfg
const skillKeys = Object.keys(skills).filter((k) => skills[k] && typeof skills[k] === 'object')

// ---------------------------------------------------------------
// S1 火力覆盖 B：数据层状态探测 + 内存样本（只读生产配置，绝不落盘修改）
//   · COVERAGE_RECT：生产配置是否已切 aoe_mode='rect' + aoe_rect（数据层落地标志）
//   · RECT_SAMPLE：落地后的 rect 形状（5×5、旧 radius 清零），F 段恒执行真验
//   · RECT_RESIDUE：故意残留 radius/mcShapes，证明显式 rect 优先级最高
// ---------------------------------------------------------------
const COVERAGE_KEY = '火力覆盖'
const COVERAGE = skills[COVERAGE_KEY] || {}
const COVERAGE_RECT = COVERAGE.aoe_mode === 'rect' &&
  !!COVERAGE.aoe_rect && typeof COVERAGE.aoe_rect === 'object' &&
  !Array.isArray(COVERAGE.aoe_rect)
const RECT_SAMPLE = Object.freeze({
  ...COVERAGE,
  aoe_mode: 'rect',
  aoe_rect: { width: 5, height: 5 },
  aoe: { center: null, radius: 0, spread: 0 },
  aoe_radius: 0,
  aoe_origin: 'target',
  map_cannon: { directions: {} },
})
const RECT_RESIDUE = Object.freeze({
  ...RECT_SAMPLE,
  aoe: { center: null, radius: 2, spread: 2 },
  aoe_radius: 2,
  map_cannon: { directions: { right: [[1, 0], [2, 0]] } },
  range: { mcShapes: { '1': [[9, 9]] } },
})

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
//     地图炮 3 格整体落在 q>19 越界区，专测「handDrawn 不裁剪」；radius / rect 裁剪。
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
// 生产词条筛选：4 条带形状 / 39 条无形状
//   ★ 2026-12-07：投掷 aoe.spread 0→1 后进入带形状集合（原 3 / 40）。
//   判据（任务书 §5.3）：map_cannon.directions 非空 / range.mcShapes 非空 /
//   aoe.radius|spread>0 / ★ 显式 aoe_mode==='rect' + aoe_rect 对象（S1 火力覆盖 B，
//   数据层把旧 radius 清零后火力覆盖仍必须算「带形状」）。
//   与后端翻译层 `typeof mc === 'object'` 同口径，故字符串 "cross"（长柄）与
//   空数组 [] / 空对象 {} 均不算形状；rect 只在 aoe_mode 字面为 'rect' 且
//   aoe_rect 为对象时成立（与内核 resolveSkillShape ⓪ 完全一致，不误认残留字段）。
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
  const rectCfg = skill.aoe_rect
  const rectExplicit = skill.aoe_mode === 'rect' && !!rectCfg &&
    typeof rectCfg === 'object' && !Array.isArray(rectCfg)
  // ★ M58 扇形：aoe_mode==='sector' 且 aoe_sector.length 为正整数才算带形状
  //   （与内核 resolveSkillShape ⓪′ 完全一致，不误认残留字段）
  const secCfg = skill.aoe_sector
  const sectorExplicit = skill.aoe_mode === 'sector' && !!secCfg &&
    typeof secCfg === 'object' && !Array.isArray(secCfg) &&
    Number.isInteger(Number(secCfg.length)) && Number(secCfg.length) >= 1
  return !!(mcNonEmpty || rmcNonEmpty || aoeNonZero || rectExplicit || sectorExplicit)
}
const shapedKeys = skillKeys.filter((k) => hasShape(skills[k]))
const plainKeys = skillKeys.filter((k) => !hasShape(skills[k]))

// ---------------------------------------------------------------
// 【复刻 1/2】翻译层 _getUniversalFields（逐行独立实现）
//   返回 _executeAreaSkill 实际消费的字段：
//   { aoe_mode, mcShapes, aoe_radius, aoe_center, aoe_rect }
//   ★ aoe_rect 为 S1 火力覆盖 B 新增：显式矩形配置原样保留，显式 aoe_mode
//     不参与旧 radius/mcShapes 推断（对齐后端 L263–269 与内核 resolveSkillShape ⓪）。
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
  // L269：显式矩形配置原样透传（不推断、不改写宽高），内核不可用时的后端
  // 兜底与内核 resolveSkillShape 共用同一奇偶中心规则。
  const rectCfg = skill.aoe_rect
  const aoe_rect = (rectCfg && typeof rectCfg === 'object' && !Array.isArray(rectCfg))
    ? { width: rectCfg.width, height: rectCfg.height }
    : null
  // ★ M58：扇形参数原样透传（不推断、不改写长度）
  const secCfg = skill.aoe_sector
  const aoe_sector = (secCfg && typeof secCfg === 'object' && !Array.isArray(secCfg))
    ? { length: secCfg.length }
    : null
  return { aoe_mode, mcShapes, aoe_radius, aoe_center, aoe_rect, aoe_sector }
}

/**
 * 【复刻 2/2】现行结算 _executeAreaSkill 的 shapeCells（逐行独立实现）。
 *   originCoord = originUnit；dir = fireDir（1–6 原值，绝不 -1）；
 *   bounds = { width: mapW, height: mapH }。
 *   ★ S1 火力覆盖 B：显式 rect 分支优先级最高（覆盖地图炮、与靶心互斥），
 *     按 d ∈ [-floor(n/2), n-1-floor(n/2)] 展开 width×height 并逐格裁剪，
 *     与后端 L1286–1303、内核 enumerateRectOffsets 同口径；宽高非正整数 → 空集。
 *   tamper（仅敏感度负例用）：{ radiusDelta } 篡改靶心半径 / { offsetDelta }
 *   篡改地图炮首格偏移 / { rectWidthDelta, rectHeightDelta } 篡改矩形宽高，
 *   用于证明复刻算法对「半径 / 偏移 / 矩形宽高」参数敏感。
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
  // ★ 显式矩形（L1286–1303）：优先级最高，整体覆盖地图炮 shapeCells，且互斥靶心。
  //   dq ∈ [-floor(width/2), width-1-floor(width/2)]、dr 同理；奇数居中、
  //   偶数向负方向多一格；逐格 0<=q<mapW && 0<=r<mapH 裁剪（后端隐含裁剪）。
  if (uf.aoe_mode === 'rect' && uf.aoe_rect) {
    const width = Number(uf.aoe_rect.width) + (tamper.rectWidthDelta || 0)
    const height = Number(uf.aoe_rect.height) + (tamper.rectHeightDelta || 0)
    const mapW = bounds.width
    const mapH = bounds.height
    shapeCells = []
    if (Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0) {
      // 独立区间：d ∈ [-floor(n/2), n-1-floor(n/2)]（奇数居中、偶数向负方向多一格）
      const minDq = -Math.floor(width / 2)
      const maxDq = width - 1 - Math.floor(width / 2)
      const minDr = -Math.floor(height / 2)
      const maxDr = height - 1 - Math.floor(height / 2)
      for (let dq = minDq; dq <= maxDq; dq++) {
        for (let dr = minDr; dr <= maxDr; dr++) {
          const q = Number(originUnit.q || 0) + dq
          const r = Number(originUnit.r || 0) + dr
          if (q < 0 || r < 0 || q >= mapW || r >= mapH) continue
          shapeCells.push({ q, r })
        }
      }
    }
  // ★ M58 扇形：本文件用「基向量展开」（逐格 = 扇心 + a·U + b·V），
  //   与后端 skillExecutor 的「反解 + 成员判定」是两种不同算法，互为交叉验证。
  //   全程轴向运算：offset 空间的相邻位移随行奇偶变化，偏移直接相加只对偶行成立。
  } else if (uf.aoe_mode === 'sector' && uf.aoe_sector) {
    const L = Number(uf.aoe_sector.length) + (tamper.sectorLengthDelta || 0)
    const SIDE_U = [[1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1]]
    const SIDE_V = [[0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1], [1, 0]]
    shapeCells = []
    if (Number.isInteger(L) && L >= 1 && fireDir >= 1 && fireDir <= 6) {
      const [uq, ur] = SIDE_U[fireDir - 1]
      const [vq, vr] = SIDE_V[fireDir - 1]
      const oq = Number(originUnit.q || 0), or = Number(originUnit.r || 0)
      const ax = oq - (or + (or & 1)) / 2
      const ar = or
      const seen = new Set()
      for (let a = 0; a <= L; a++) {
        for (let b = 0; b <= L; b++) {
          if (a === 0 && b === 0) continue
          const cq = ax + a * uq + b * vq
          const cr = ar + a * ur + b * vr
          const q = cq + (cr + (cr & 1)) / 2
          const r = cr
          const k = q + ',' + r
          if (seen.has(k)) continue
          seen.add(k)
          shapeCells.push({ q, r })
        }
      }
    }
  // 靶心 aoe_mode==='aoe' —— 中心 originUnit + aoe_center，
  //   在 mapW×mapH 内逐格 hexDistanceCoord <= rad 展开（隐含边界裁剪）
  } else if ((!shapeCells.length || uf.aoe_mode === 'aoe') && uf.aoe_mode === 'aoe' && uf.aoe_center) {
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

/**
 * ★ 独立尺子（S1 火力覆盖 B）：按任务书 §4 裁定 1 直接扫地图格重建矩形期望。
 *   d ∈ [-floor(n/2), n-1-floor(n/2)]（等价 -floor(n/2)..floor((n-1)/2)）：
 *   奇数居中、偶数向负方向多一格。扫 0<=q<mapW × 0<=r<mapH 天然完成裁剪。
 *   既不调用 currentShapeCells（复刻），也不调用内核，专防「复刻与内核同源写错」。
 */
function rectTruth(origin, width, height, bounds) {
  const minDq = -Math.floor(width / 2)
  const maxDq = width - 1 - Math.floor(width / 2)
  const minDr = -Math.floor(height / 2)
  const maxDr = height - 1 - Math.floor(height / 2)
  const out = []
  for (let q = 0; q < bounds.width; q++) {
    for (let r = 0; r < bounds.height; r++) {
      const dq = q - origin.q
      const dr = r - origin.r
      if (dq >= minDq && dq <= maxDq && dr >= minDr && dr <= maxDr) out.push({ q, r })
    }
  }
  return out
}

console.log('── 技能形状逐格相等 · 内核 enumerateSkillHitCells ≡ 现行结算 (S1 第二波 / D 组) ──')
console.log(`   生产词条 ${skillKeys.length} 条 → 带形状 ${shapedKeys.length} 条 [${shapedKeys.join(', ')}] / 无形状 ${plainKeys.length} 条`)
console.log(`   方向 ${DIRS.length} 个(1–6 原值) / 原点 ${ORIGINS.length} 处 / 地图 ${BOUNDS.width}×${BOUNDS.height}`)
console.log(`   主网 = ${shapedKeys.length} × ${DIRS.length} × ${ORIGINS.length} = ${shapedKeys.length * DIRS.length * ORIGINS.length} 组`)

// ---------------------------------------------------------------
// S0. 筛选自证（恒执行，不依赖被测函数）
// ---------------------------------------------------------------
// ★ M49-B：43 → 36（合并 7 组中英双份）；★ M50：36 → 34；★ M52：34 → 33（抗性按文档 7.4 退场）。
//   ★ M57：33 → 31（扫射按文档 4.1 取消掷骰，sweep_precise / sweep_area 两个派生子词条退场，
//     本体 sweep 直接承接 map_cannon 形状）。带形状仍 3 条（throw / sweep / 火力覆盖）。
check('生产词条总数 = 30', skillKeys.length, 30)
check('带形状词条数 = 3（throw spread=1 / sweep 扇形 / 火力覆盖 rect）', shapedKeys.length, 3)
check('无形状词条数 = 27（30 − 3）', plainKeys.length, 27)
checkTrue('3 条带形状词条键符合生产事实',
  ['throw', 'sweep', '火力覆盖'].every((k) => shapedKeys.includes(k)),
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
  const ufSweep = translateUniversalFields(skills.sweep)
  // ★ M54 更正：throw.aoe.center 由画布绝对格 {8,8} 改为画布中心 {9,9} → 相对偏移 {0,0}。
  //   旧值 {-1,-1} 让落点覆盖整体偏一格，真实落点格反而没被覆盖（实测 3 个邻格只命中 1 个）。
  //   历史上中文键「投掷」center=null 不受影响，但 M49-B 合并后 throw 成为唯一存活条目，
  //   这个偏移就从「另一份的欠账」变成了线上的真缺陷。
  check('throw.center−9,9 = {0,0}', ufThrow.aoe_center, { q: 0, r: 0 }, 'center={9,9}'); selfChecks++
  check('throw.aoe_mode = aoe', ufThrow.aoe_mode, 'aoe'); selfChecks++
  // ★ 2026-12-07 期望值变更：throw aoe.spread 2→1、aoe_radius 2→1（用户裁决「投掷命中半径 2→1」）。
  check('throw.aoe_radius = 1（2026-12-07 由 2 收到 1）', ufThrow.aoe_radius, 1); selfChecks++
  // ★ S1 火力覆盖 B 数据层口径：火力覆盖切 rect 后旧 radius 清零；rect 以落点为
  //   形状中心，aoe.center 仅保留为旧画布字段，不参与形状原点（originOffset={0,0}）。
  check('火力覆盖.center 缺省 → {0,0}（rect 不读 aoe.center 作原点）',
    ufCover.aoe_center,
    COVERAGE.aoe && typeof COVERAGE.aoe === 'object' ? { q: 0, r: 0 } : null,
    'center=null'); selfChecks++
  if (COVERAGE_RECT) {
    check('火力覆盖.aoe_mode = rect（显式矩形）', ufCover.aoe_mode, 'rect'); selfChecks++
    check('火力覆盖.aoe_rect = 5×5',
      [Number(ufCover.aoe_rect && ufCover.aoe_rect.width), Number(ufCover.aoe_rect && ufCover.aoe_rect.height)],
      [5, 5]); selfChecks++
    check('火力覆盖.aoe_radius = 0（旧 radius 清零）', ufCover.aoe_radius, 0); selfChecks++
    check('火力覆盖.aoe.radius/spread = 0（旧圆形近似清零）',
      [Number(COVERAGE.aoe?.radius ?? 0), Number(COVERAGE.aoe?.spread ?? 0)], [0, 0]); selfChecks++
    check('火力覆盖 hasShape 识别显式 rect（旧 radius 为 0 仍算带形状）',
      hasShape(COVERAGE), true); selfChecks++
    // ★ M58：sweep 落库 aoe_mode='sector'，不再是「靠翻译层推断」的形态
    check('throw 无落库 aoe_mode / sweep 显式 sector / 火力覆盖显式 rect',
      [skills.throw, skills.sweep, COVERAGE].map((s) => s.aoe_mode || ''),
      ['', 'sector', 'rect']); selfChecks++
  } else {
    // 数据层未切：仍完整断言旧态并显式标注「待数据层」，绝不静默假绿
    check('火力覆盖（数据层未切）沿用旧 radius 态 aoe_mode=aoe', ufCover.aoe_mode, 'aoe'); selfChecks++
    check('火力覆盖（数据层未切）旧 aoe_radius=2', ufCover.aoe_radius, 2); selfChecks++
    check('3 条带形状词条均无落库 aoe_mode（靠翻译层推断）',
      [skills.throw, skills.sweep, COVERAGE].map((s) => s.aoe_mode || ''),
      ['', '', '']); selfChecks++
    console.log('  ⏭ 待数据层：生产配置尚未切 aoe_mode=rect / aoe_rect=5×5 / 旧 radius=0；')
    console.log('    S1 旧态断言仍完整生效，F 段用内存样本真验 rect；数据层落地后本段自动切到 rect 口径。')
    skipped++
  }
  // 主代理补充口径：aoe_origin='target' → 复刻/内核的 originUnit 即落点坐标，
  // 本网 4 个原点对火力覆盖而言就是 4 个落点坐标（对齐后端 L1271），保持覆盖不删。
  check('火力覆盖.aoe_origin = target（形状原点=落点坐标）',
    COVERAGE.aoe_origin, 'target'); selfChecks++
  // ★ M58：扫射换真扇形 —— map_cannon（right 单组、offset 相加只对偶行成立）整体退场。
  check('sweep.aoe_mode = sector（M58 真扇形）', ufSweep.aoe_mode, 'sector'); selfChecks++
  check('sweep.aoe_sector.length = 2', Number(ufSweep.aoe_sector && ufSweep.aoe_sector.length), 2); selfChecks++
  check('sweep 已无 map_cannon 残留（不得靠旧字段兜底）',
    ufSweep.mcShapes && Object.keys(ufSweep.mcShapes).length, 0); selfChecks++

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

  // ★ M58 扇形：六个方向各 8 格（环 3 + 环 5），无一方向空集。
  //   旧地图炮只有 right 一组（dir 2–6 空集），换成 sector 后必须六个方向都成立，
  //   否则说明方向没进形状、或基向量表错位。
  for (const o of ORIGINS) {
    for (const d of [1, 2, 3, 4, 5, 6]) {
      const cur = currentShapeCells(skills.sweep, o, d, BOUNDS)
      check(`sweep dir=${d} = 8 格 @(${o.q},${o.r})`, cur.length, 8)
      selfChecks++
      // 每格都必须落在扇心 2 格内（沿轴 2 → 最远 2 格）
      const far = cur.filter((c) => K.hexDistance(o.q, o.r, c.q, c.r) > 2)
      check(`sweep dir=${d} 无超出 2 格的格 @(${o.q},${o.r})`, far.length, 0)
      selfChecks++
    }
    // 方向 1（正右）的环 1 必须恰好是「右上 / 正右 / 右下」三格 —— 位置级验证基向量
    const ring1 = currentShapeCells(skills.sweep, o, 1, BOUNDS)
      .filter((c) => K.hexDistance(o.q, o.r, c.q, c.r) === 1)
      .map((c) => keyOf(c.q, c.r)).sort()
    check(`sweep dir=1 环 1 = 正右三邻 @(${o.q},${o.r})`, ring1,
      K.getNeighbors(o.q, o.r)
        .filter((n) => [1, 2, 6].includes(K.directionBetween(o.q, o.r, n.q, n.r)))
        .map((n) => keyOf(n.q, n.r)).sort())
    selfChecks++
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
// A. 主网：4 条带形状 × 6 方向 × 4 原点 = 96 组逐格相等 + 位置级三不变量
//    ★ 2026-12-07：带形状 3→4（投掷 spread 0→1），组数 72→96；断言形式未放宽。
//    ★ 火力覆盖切 rect 后仍由 shapedKeys 全量参与，复刻/内核同走显式矩形分支。
// ---------------------------------------------------------------
let parityGroups = 0
let nonEmptyGroups = 0   // 内核输出非空的主网组数（防空洞：证明确有格在逐格比较）
let emptyGroups = 0      // 内核输出空集的主网组数（0≡0 仍完整断言、不跳过、不判失败）
const dirHitSet = new Set()   // 真正产出过格的方向编号（防「只有 1 向能用」）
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
      if (rawCount > 0) { nonEmptyGroups++; nonEmptyCells += rawCount; dirHitSet.add(dir) } else emptyGroups++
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
// A2. 防空洞断言（主代理补充）：72 组里大量是「空集 ≡ 空集」或「同一形状
//     重复 6 次」，全绿可能只是 0≡0 恒真。此处显式统计并断言非空组存在、
//     空集组存在且被完整断言，证明逐格比较真的在比格；敏感度负例只在非空组做。
//     ★ rect 与 radius 都是「方向无关、每方向非空」，故计数公式不变。
// ---------------------------------------------------------------
if (HAS_ENUM) {
  // 随 ORIGINS.length 自动调整：2 条方向无关形状(throw 靶心 / 火力覆盖 rect)
  // 全方向全原点 + sweep dir1 全原点 = 非空；sweep dir2–6 全原点 = 空集。
  // ★ 2026-12-07：方向无关形状 2→3（投掷 spread 0→1 后成为第 3 条），系数 2→3，
  //   非空组 52→76（=3×6×4+4）。公式形式不变，只更正事实性常量。
  // ★ M50：方向无关形状回到 2 条（throw 靶心 / 火力覆盖 rect）；投掷 已并入 throw。
  // ★ M58：sweep 换真扇形后六个方向都有形状，于是**空集组归零**。
  //   旧口径靠「sweep dir2–6 空集」制造 0≡0 组来证明「空集也被逐格断言」；
  //   现在没有空集组了，防空洞的方向反过来：必须证明「每条带形状词条 × 每个方向都非空」，
  //   否则说明某方向的形状压根没取到（这正是旧地图炮的老毛病）。
  const expNonEmpty = shapedKeys.length * DIRS.length * ORIGINS.length
  const expEmpty = 0
  check('主网总组数 = 非空组 + 空集组', nonEmptyGroups + emptyGroups, parityGroups)
  checkTrue('至少存在非空组（防空洞）', nonEmptyGroups > 0, `非空 ${nonEmptyGroups} / 空集 ${emptyGroups}`)
  check('每条带形状词条 × 每方向 × 每原点都必须非空（无一方向空集）', emptyGroups, expEmpty)
  check('非空组数 = 带形状词条数 × 6 向 × N 原点', nonEmptyGroups, expNonEmpty)
  checkTrue('六个方向都产生过格（非 1 向独大）',
    dirHitSet.size === DIRS.length, `命中方向 ${[...dirHitSet].sort().join(',')}`)
  checkTrue('非空组累计格数 > 0', nonEmptyCells > 0, `累计 ${nonEmptyCells} 格`)
  holeChecks += 6
  console.log(`   主网非空组 ${nonEmptyGroups} 组（累计 ${nonEmptyCells} 格） / 空集组 ${emptyGroups} 组（M58 起扇形六向全非空）/ 命中方向 ${[...dirHitSet].sort().join(',')}`)
}

// ---------------------------------------------------------------
// B. 39 条无形状词条 × 6 方向：不产生形状格（source==='none' 或 cells 为空）
//    ★ 2026-12-07：无形状 40→39（投掷 spread 0→1 移出）。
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
  //   本段样本取 throw 靶心 radius=1 → 7 格（2026-12-07 由 radius=2/19 格收到 1/7 格），
  //   仍是主网里的非空组，确证敏感度有效（非空 ⇔ 改偏移/半径能测出分叉）。
  checkTrue('敏感度负例样本非空（改偏移/半径才有效）', clean.length > 0, `样本 ${clean.length} 格`)
  check('敏感度负例样本 = 7 格（throw radius=1 / 20×20 裁剪）', clean.length, 7)
  sensChecks += 2
  checkTrue('敏感度·干净样本通过', parityInvariants(clean, clean).onlyShadow.length === 0 && parityInvariants(clean, clean).onlyCurrent.length === 0)
  checkTrue('敏感度·单格偏移应变红', parityInvariants(bad, clean).onlyShadow.length > 0 || parityInvariants(bad, clean).onlyCurrent.length > 0)
  sensChecks += 2
  // 半径篡改：throw 靶心 radius +1
  const radBad = currentShapeCells(skills.throw, o, 1, BOUNDS, { radiusDelta: 1 })
  checkTrue('敏感度·半径 +1 篡改应被逐格比较抓到', !sameSet(clean, radBad),
    `干净 ${es.size} 格 / 篡改 ${new Set(cellKeys(radBad)).size} 格`)
  sensChecks++
  // 长度篡改：sweep 扇形沿轴 2 → 3（8 格 → 15 格）。旧样本篡改的是地图炮首格偏移，
  //   M58 换 sector 后偏移概念不存在，改篡改沿轴长度——一样要求逐格比较必须变红。
  const seClean = currentShapeCells(skills.sweep, o, 1, BOUNDS)
  const seBad = currentShapeCells(skills.sweep, o, 1, BOUNDS, { sectorLengthDelta: 1 })
  checkTrue('敏感度·扇形沿轴 +1 篡改应被逐格比较抓到', !sameSet(seClean, seBad),
    `干净 ${new Set(cellKeys(seClean)).size} 格 / 篡改 ${new Set(cellKeys(seBad)).size} 格`)
  sensChecks++
}

// ---------------------------------------------------------------
// D. 前端真实调用路径（主代理补充）：投掷 throw 在 selectedAoeDir=null 时
//    调 enumerateSkillHitCells(direction=null)。契约 §4.2：direction 为 null
//    时按 1（正右）解析形状、返回的 direction 仍记 null；radius 形状方向无关，
//    故 null 与 1–6 共 7 次结果应逐格相等，且都 ≡ 独立复刻的后端现行基准
//    （radius=1 / 20×20 裁剪 = 7 格；2026-12-07 半径 2→1，原 19 格）。
//    防「null 方向被误当成方向型形状」回归。
//    火力覆盖(aoe_origin='target') 现由两视图直接调 enumerateSkillHitCells 预览
//    （裁定 11），主网 72 组与 F 段完整覆盖它；落点即形状中心，方向无关。
// ---------------------------------------------------------------
if (!HAS_ENUM) {
  console.log('  ⏭ 待接线：direction=null 7 次逐格相等断言 SKIP（依赖 enumerateSkillHitCells）')
  skipped++
} else {
  const o = ORIGINS[0]
  const bench = currentShapeCells(skills.throw, o, 1, BOUNDS) // 复刻后端现行基准（radius 与方向无关）
  // ★ 2026-12-07 期望值变更：throw 半径 2→1，六边形覆盖 1+6+12=19 → 1+6=7。
  check('throw.radius=1 现行基准 = 7 格（六边形 1+6）', bench.length, 7); nullDirChecks++
  const DIR_ARGS = [null, ...DIRS]
  const results = DIR_ARGS.map((d) => Q.enumerateSkillHitCells(o, skills.throw, d, 0, BOUNDS))
  // ① 7 次都 ≡ 独立复刻基准
  results.forEach((res, i) => {
    check(`throw dir=${String(DIR_ARGS[i])} ≡ 现行基准(7格)`, sortedKeys(res.cells), sortedKeys(bench))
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
//    ORIGINS 含 BOUNDARY_ORIGIN=(19,19)：主网已含 4 词条 × 6 方向 = 24 组边界组
//    （2026-12-07：带形状 3→4，18→24 组）
//    并逐格断言；此处补显式断言 + 打印边界组数：
//      · sweep(handDrawn)：越界 3 格 q>19 原样保留（不裁剪），内核 ≡ 现行复刻；
//      · throw(radius) / 火力覆盖(rect)：全部格裁剪到 [0,20)²，内核 ≡ 现行复刻。
//    复刻逻辑保持不变（handDrawn 不裁剪；radius / rect 在 mapW×mapH 内展开）。
// ---------------------------------------------------------------
let boundaryChecks = 0
if (!HAS_ENUM) {
  console.log('  ⏭ 待接线：边界原点断言 SKIP（依赖 enumerateSkillHitCells）')
  skipped++
} else {
  const bo = BOUNDARY_ORIGIN
  const boundaryGroups = shapedKeys.length * DIRS.length
  // ★ M57：带形状回到 3 条、总数 31，边界组 18（3 词条 × 6 方向）；组数由 shapedKeys 计算，此处只更正文案。
  console.log(`   边界原点 (${bo.q},${bo.r})：主网含 ${boundaryGroups} 组边界组（${shapedKeys.length} 词条 × 6 方向），不再靠安全区规避 mapBounds 差异`)
  // ① 扇形与手绘同档：不裁剪。boundary origin (19,19) + 沿轴 2 → 8 格，多数越界
  const curMc = currentShapeCells(skills.sweep, bo, 1, BOUNDS)
  const resMc = Q.enumerateSkillHitCells(bo, skills.sweep, 1, 0, BOUNDS)
  check('边界·sweep sector 现行结算 = 8 格（不裁剪）', curMc.length, 8)
  check('边界·sweep sector 内核 = 8 格（不裁剪）', (resMc.cells || []).length, 8)
  check('边界·sweep sector 内核 ≡ 现行（8 格不裁剪）', sortedKeys(resMc.cells), sortedKeys(curMc))
  checkTrue('边界·sweep sector 含 q>=20 越界格（证零裁剪）',
    (resMc.cells || []).some((c) => c.q >= BOUNDS.width || c.r >= BOUNDS.height),
    JSON.stringify(sortedKeys(resMc.cells)))
  boundaryChecks += 4
  // ② radius / rect 裁剪：throw(靶心) / 火力覆盖(显式矩形) 每方向内核 ≡ 现行复刻，
  //    且所有格在 [0,20)²、裁后非空（rect 5×5 在 (19,19) 裁为 3×3 = 9 格）
  for (const k of ['throw', '火力覆盖']) {
    for (const d of DIRS) {
      const cur = currentShapeCells(skills[k], bo, d, BOUNDS)
      const res = Q.enumerateSkillHitCells(bo, skills[k], d, 0, BOUNDS)
      check(`边界·${k} 裁剪 dir=${d} 内核 ≡ 现行`, sortedKeys(res.cells), sortedKeys(cur))
      checkTrue(`边界·${k} 裁剪 dir=${d} 全部格在 [0,20)²`,
        (res.cells || []).every((c) => c.q >= 0 && c.q < BOUNDS.width && c.r >= 0 && c.r < BOUNDS.height),
        JSON.stringify(sortedKeys(res.cells).slice(0, 4)))
      checkTrue(`边界·${k} 裁剪 dir=${d} 裁后非空`, (res.cells || []).length > 0)
      boundaryChecks += 3
    }
  }
}

// ---------------------------------------------------------------
// F. ★ S1 火力覆盖 B：rect 独立真值 / 奇偶中心 / 边界裁剪 / 显式优先级 / 敏感度
//    恒执行，不依赖生产配置是否已切 rect、不落盘改配置、不削弱 A–E 任何原断言。
//    rectTruth 独立尺子既不调用复刻 currentShapeCells、也不调用内核；复刻与内核
//    分别与它逐格相等，三方互证（复刻写错 / 内核分叉都会红）。
// ---------------------------------------------------------------
let rectChecks = 0
{
  const RECT_SHAPES = [[5, 5], [4, 6], [6, 4], [1, 1], [3, 7], [2, 2]]
  const rectSample = (w, h, extra = {}) => ({
    ...RECT_SAMPLE, aoe_rect: { width: w, height: h }, ...extra,
  })
  const SAFE = ORIGINS[1] // (10,10) 安全区：所有形状均不触边，格数 = w*h

  // F1. 独立真值自洽：格数守恒 + 奇偶中心（偶数向负方向多一格）
  for (const [w, h] of RECT_SHAPES) {
    const truth = rectTruth(SAFE, w, h, BOUNDS)
    check(`rectTruth ${w}×${h}@(${SAFE.q},${SAFE.r}) 恰 ${w * h} 格`, truth.length, w * h); rectChecks++
    const dqs = [...new Set(truth.map((c) => c.q - SAFE.q))].sort((a, b) => a - b)
    const drs = [...new Set(truth.map((c) => c.r - SAFE.r))].sort((a, b) => a - b)
    check(`rectTruth ${w}×${h} dq 区间下界 = -floor(w/2)`, dqs[0], -Math.floor(w / 2)); rectChecks++
    check(`rectTruth ${w}×${h} dq 区间上界 = w-1-floor(w/2)`, dqs[dqs.length - 1], w - 1 - Math.floor(w / 2)); rectChecks++
    check(`rectTruth ${w}×${h} dr 区间下界 = -floor(h/2)`, drs[0], -Math.floor(h / 2)); rectChecks++
    check(`rectTruth ${w}×${h} dr 区间上界 = h-1-floor(h/2)`, drs[drs.length - 1], h - 1 - Math.floor(h / 2)); rectChecks++
    if (w % 2 === 0) {
      checkTrue(`rectTruth ${w} 列偶数向负方向多一格`, Math.abs(dqs[0]) === dqs[dqs.length - 1] + 1); rectChecks++
    } else {
      checkTrue(`rectTruth ${w} 列奇数以目标格为中心`, dqs[0] + dqs[dqs.length - 1] === 0); rectChecks++
    }
    if (h % 2 === 0) {
      checkTrue(`rectTruth ${h} 行偶数向负方向多一格`, Math.abs(drs[0]) === drs[drs.length - 1] + 1); rectChecks++
    } else {
      checkTrue(`rectTruth ${h} 行奇数以目标格为中心`, drs[0] + drs[drs.length - 1] === 0); rectChecks++
    }
  }

  // F2. 复刻 ≡ 独立真值（6 形状 × 4 原点 × 6 方向 = 144 组，方向无关亦全程断言）
  for (const [w, h] of RECT_SHAPES) {
    for (const o of ORIGINS) {
      for (const d of DIRS) {
        const [rw, rh] = [w, h]
        const cur = currentShapeCells(rectSample(rw, rh), o, d, BOUNDS)
        check(`复刻 rect ≡ rectTruth ${rw}×${rh}@(${o.q},${o.r}) dir=${d}`,
          sortedKeys(cur), sortedKeys(rectTruth(o, rw, rh, BOUNDS))); rectChecks++
      }
    }
  }

  // F3. 内核 ≡ 独立真值 ≡ 复刻（HAS_ENUM 时；source/kind/方向/originOffset 一并核）
  if (!HAS_ENUM) {
    console.log('  ⏭ 待接线：rect 内核三方互证 SKIP（依赖 enumerateSkillHitCells）')
    skipped++
  } else {
    for (const [w, h] of RECT_SHAPES) {
      for (const o of ORIGINS) {
        for (const d of DIRS) {
          const sample = rectSample(w, h)
          const res = Q.enumerateSkillHitCells(o, sample, d, 0, BOUNDS)
          const truth = rectTruth(o, w, h, BOUNDS)
          const cur = currentShapeCells(sample, o, d, BOUNDS)
          const tag = `${w}×${h}@(${o.q},${o.r}) dir=${d}`
          check(`内核 rect ≡ rectTruth ${tag}`, sortedKeys(res.cells), sortedKeys(truth)); rectChecks++
          check(`内核 rect ≡ 现行复刻 ${tag}`, sortedKeys(res.cells), sortedKeys(cur)); rectChecks++
          check(`内核 rect source/kind = rect ${tag}`, [res.source, res.shape && res.shape.kind], ['rect', 'rect']); rectChecks++
          check(`内核 rect originOffset={0,0} ${tag}`, res.originOffset, { q: 0, r: 0 }); rectChecks++
          check(`内核 rect direction 1–6 原值 ${tag}`, res.direction, d); rectChecks++
          checkTrue(`内核 rect keys 逐格对应且无重复 ${tag}`,
            JSON.stringify(res.keys) === JSON.stringify((res.cells || []).map((c) => keyOf(c.q, c.r))) &&
            new Set(res.keys).size === (res.keys || []).length); rectChecks++
        }
      }
    }
  }

  // F4. 边界裁剪：四角 + 全界外（空集）三方一致；内部原点 5×5 恰 25 格
  const RECT_EDGES = [
    { q: 0, r: 0 }, { q: 19, r: 19 }, { q: 0, r: 19 }, { q: 19, r: 0 },
    { q: -5, r: -5 }, { q: 25, r: 25 },
  ]
  for (const o of RECT_EDGES) {
    const truth = rectTruth(o, 5, 5, BOUNDS)
    const cur = currentShapeCells(RECT_SAMPLE, o, 1, BOUNDS)
    check(`rect 边界复刻 ≡ rectTruth @(${o.q},${o.r})`, sortedKeys(cur), sortedKeys(truth)); rectChecks++
    checkTrue(`rect 边界全部格在 [0,20)² @(${o.q},${o.r})`,
      cur.every((c) => c.q >= 0 && c.q < BOUNDS.width && c.r >= 0 && c.r < BOUNDS.height)); rectChecks++
    if (HAS_ENUM) {
      const res = Q.enumerateSkillHitCells(o, RECT_SAMPLE, 1, 0, BOUNDS)
      check(`rect 边界内核 ≡ rectTruth @(${o.q},${o.r})`, sortedKeys(res.cells), sortedKeys(truth)); rectChecks++
      if (truth.length === 0) {
        check(`rect 全界外 → 内核空集 @(${o.q},${o.r})`, sortedKeys(res.cells), []); rectChecks++
        check(`rect 全界外 → keys/units 空 @(${o.q},${o.r})`, [res.keys.length, res.units.length], [0, 0]); rectChecks++
      }
    }
  }
  check('rect 内部原点 5×5 恰 25 格（独立真值）', rectTruth(SAFE, 5, 5, BOUNDS).length, 25); rectChecks++
  check('rect 边界原点 (19,19) 5×5 裁为 3×3 = 9 格（独立真值）',
    rectTruth(BOUNDARY_ORIGIN, 5, 5, BOUNDS).length, 9); rectChecks++

  // F5. 显式 rect 压过残留 radius / aoe_radius / map_cannon / range.mcShapes
  for (const o of ORIGINS) {
    for (const d of DIRS) {
      const clean = currentShapeCells(RECT_SAMPLE, o, d, BOUNDS)
      const residue = currentShapeCells(RECT_RESIDUE, o, d, BOUNDS)
      check(`显式 rect 压过残留旧形状（复刻）@(${o.q},${o.r}) dir=${d}`,
        sortedKeys(residue), sortedKeys(clean)); rectChecks++
      if (HAS_ENUM) {
        const cleanRes = Q.enumerateSkillHitCells(o, RECT_SAMPLE, d, 0, BOUNDS)
        const residueRes = Q.enumerateSkillHitCells(o, RECT_RESIDUE, d, 0, BOUNDS)
        check(`显式 rect 压过残留旧形状（内核）@(${o.q},${o.r}) dir=${d}`,
          sortedKeys(residueRes.cells), sortedKeys(cleanRes.cells)); rectChecks++
        check(`残留样本内核 ≡ rectTruth @(${o.q},${o.r}) dir=${d}`,
          sortedKeys(residueRes.cells), sortedKeys(rectTruth(o, 5, 5, BOUNDS))); rectChecks++
      }
    }
  }
  // 与残留 radius:2 圆形近似必须不等（防「静默变圆形」），只在安全区做恒等排除
  const roundTruth = radiusTruth(SAFE, 2, BOUNDS)
  check('残留 radius:2 圆形近似 = 19 格', roundTruth.length, 19); rectChecks++
  checkTrue('显式 rect 5×5 ≠ 残留 radius:2 圆形近似',
    !sameSet(rectTruth(SAFE, 5, 5, BOUNDS), roundTruth)); rectChecks++
  if (HAS_ENUM) {
    const rectRes = Q.enumerateSkillHitCells(SAFE, RECT_RESIDUE, 1, 0, BOUNDS)
    checkTrue('内核残留样本不得退化为圆形近似', !sameSet(rectRes.cells, roundTruth)); rectChecks++
  }

  // F6. 敏感度：宽高篡改 / 单格偏移 / 内核换宽高，比较器必须变红
  const clean = currentShapeCells(RECT_SAMPLE, SAFE, 1, BOUNDS)
  const cleanSet = new Set(cellKeys(clean))
  for (const delta of [
    { rectWidthDelta: 2 }, { rectHeightDelta: 2 },
    { rectWidthDelta: -2 }, { rectHeightDelta: -2 },
  ]) {
    const bad = currentShapeCells(RECT_SAMPLE, SAFE, 1, BOUNDS, delta)
    checkTrue(`敏感度·复刻 rect 宽高篡改 ${JSON.stringify(delta)} 应被逐格比较抓到`,
      !sameSet(clean, bad)); rectChecks++
  }
  checkTrue('敏感度·rect 干净样本三不变量自洽',
    parityInvariants(clean, clean).onlyShadow.length === 0 &&
    parityInvariants(clean, clean).onlyCurrent.length === 0); rectChecks++
  const shifted = mutateOneCell(clean, cleanSet)
  checkTrue('敏感度·rect 单格偏移应变红',
    parityInvariants(shifted, clean).onlyShadow.length > 0 ||
    parityInvariants(shifted, clean).onlyCurrent.length > 0); rectChecks++
  if (HAS_ENUM) {
    const baseRes = Q.enumerateSkillHitCells(SAFE, RECT_SAMPLE, 1, 0, BOUNDS)
    for (const [w, h] of [[7, 5], [5, 7], [3, 3], [4, 5], [6, 6]]) {
      const changed = Q.enumerateSkillHitCells(SAFE, rectSample(w, h), 1, 0, BOUNDS)
      checkTrue(`敏感度·内核 rect ${w}×${h} 不得与 5×5 恒等`,
        !sameSet(baseRes.cells, changed.cells)); rectChecks++
    }
    const tamperedKernel = mutateOneCell(baseRes.cells, cleanSet)
    checkTrue('敏感度·内核 rect 单格偏移 ≡ 复刻 应被三不变量抓到',
      parityInvariants(tamperedKernel, clean).onlyShadow.length > 0 ||
      parityInvariants(tamperedKernel, clean).onlyCurrent.length > 0); rectChecks++
  }

  // F7. 非法宽高：内核明确抛错、后端兜底空集（口径差异显式登记，绝不静默变圆形）
  for (const bad of [
    { width: 0, height: 5 }, { width: -1, height: 5 }, { width: 5, height: 1.5 },
    { width: NaN, height: 5 }, { width: Infinity, height: 5 }, { width: null, height: 5 },
  ]) {
    const sample = { ...RECT_SAMPLE, aoe_rect: bad }
    check(`复刻 rect 非法宽高 → 空集 ${JSON.stringify(bad)}`,
      sortedKeys(currentShapeCells(sample, SAFE, 1, BOUNDS)), []); rectChecks++
    if (HAS_ENUM) {
      let threw = false
      try { Q.enumerateSkillHitCells(SAFE, sample, 1, 0, BOUNDS) }
      catch (e) { threw = e instanceof RangeError || e instanceof TypeError }
      checkTrue(`内核 rect 非法宽高明确抛错 ${JSON.stringify(bad)}`, threw); rectChecks++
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
  ` / rect 独立真值/敏感度 ${rectChecks} 条` +
  ` / SKIP ${skipped} 段（主网 ${mainSkipped} 组）`,
)
if (HAS_ENUM) {
  console.log(`  防空洞：非空组 ${nonEmptyGroups} 组（累计 ${nonEmptyCells} 格）/ 空集组 ${emptyGroups} 组 / 六向全部产格 —— 逐格比较非恒真`)
  console.log(`  边界：主网含 ${shapedKeys.length * DIRS.length} 组边界原点 (${BOUNDARY_ORIGIN.q},${BOUNDARY_ORIGIN.r})；sweep handDrawn 3 格零裁剪 / throw(radius)·火力覆盖(${COVERAGE_RECT ? 'rect' : 'radius'}) 裁剪到 [0,20)² —— 不再靠安全区规避差异`)
  console.log(`  rect：${COVERAGE_RECT ? '生产配置已切 aoe_mode=rect / aoe_rect=5×5 / 旧 radius=0' : '生产配置待数据层切换（F 段用内存样本真验）'}；独立真值 -floor(n/2)..n-1-floor(n/2)，偶数向负方向多一格`)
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
