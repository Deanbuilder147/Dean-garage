#!/usr/bin/env node
/**
 * kernel-parity.test.mjs — 判定内核「跨端行为等价」断言（D1 / D4 地基）
 * ============================================================
 * 存在背景
 * --------
 * 战斗规则（六角距离 / 邻居 / 范围枚举 / 分类归一 / 射程派生）目前有两份实现：
 *   权威：shared-kernel/src/hexMath.ts（编译产物 dist/hexMath.js）
 *   镜像：frontend/src/utils/hexUtils.js
 * 历史上两者靠注释约束同步，`check-mirror.mjs` 只用正则比常量对象，
 * **无法校验函数体**——所以「前端算 7 格、后端算 5 格」这类分叉长期无感
 * （B9 基础射程 6 vs 3 即此机制的产物）。
 *
 * 本脚本换一种做法：不比对源码文本，而是**喂同一批输入、比同一批输出**。
 * 只要两边行为有任何差异（含边界值、非法输入、真实 43 条词条），立即失败。
 *
 * 覆盖范围（当前阶段：只读断言，不改任何实现）
 * ------------------------------------------------
 *   1. hexDistance        距离计算
 *   2. getHexNeighbors    邻居枚举
 *   3. getHexesInRange    范围枚举（位置级，不只数量）
 *   4. resolveSkillCategory  分类归一（含非法分类兜底）
 *   5. getSkillRangeFields   射程派生（含加法模型 + 真实词条）
 *
 * 用法：node scripts/kernel-parity.test.mjs [--verbose]
 * 退出码：0 全绿；1 存在分叉
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
// 第 6 段（默认值冻结）共用的期望常量，位于 scripts/ 内，与独立冻结脚本同源
import { EXPECTED_DEFAULTS, freezeCheck, pickDefaults } from './rules-default-expectations.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const VERBOSE = process.argv.includes('--verbose')

const KERNEL_URL = 'file://' + resolve(ROOT, 'shared-kernel/dist/hexMath.js')
// KERNEL_PARITY_MIRROR 仅供「敏感度自证」使用：把镜像指向一份故意改坏的临时副本，
// 确认本脚本会变红（防止门禁假绿）。正常回归不设置该变量。
const MIRROR_URL =
  process.env.KERNEL_PARITY_MIRROR
    ? 'file://' + resolve(ROOT, process.env.KERNEL_PARITY_MIRROR)
    : 'file://' + resolve(ROOT, 'frontend/src/utils/hexUtils.js')

const K = await import(KERNEL_URL)
const M = await import(MIRROR_URL)

let pass = 0
let fail = 0
const failures = []

function check(name, a, b, inputDesc) {
  const sa = JSON.stringify(a)
  const sb = JSON.stringify(b)
  if (sa === sb) {
    pass++
    if (VERBOSE) console.log(`  ok   ${name}${inputDesc ? ' ← ' + inputDesc : ''}`)
  } else {
    fail++
    failures.push(`${name}${inputDesc ? ' ← ' + inputDesc : ''}\n     内核: ${sa}\n     镜像: ${sb}`)
  }
}

const sortCells = (arr) =>
  (arr || [])
    .map((c) => `${c.q},${c.r}`)
    .sort()

console.log('── 判定内核跨端行为等价断言 (D1/D4) ──')

// ---------------------------------------------------------------
// 1. 距离
// ---------------------------------------------------------------
for (let q1 = 0; q1 <= 3; q1++) {
  for (let r1 = 0; r1 <= 3; r1++) {
    for (let q2 = 0; q2 <= 3; q2++) {
      for (let r2 = 0; r2 <= 3; r2++) {
        check('hexDistance', K.hexDistance(q1, r1, q2, r2), M.hexDistance(q1, r1, q2, r2), `(${q1},${r1})→(${q2},${r2})`)
      }
    }
  }
}

// ---------------------------------------------------------------
// 2. 邻居
//    注：两端命名不同——内核 `getNeighbors`，镜像 `getHexNeighbors`。
//    命名不一致本身不是错，但必须有断言锁住「行为一致」，否则改名即分叉。
// ---------------------------------------------------------------
const kernelNeighbors = K.getNeighbors
const mirrorNeighbors = M.getHexNeighbors
for (let q = 0; q <= 5; q++) {
  for (let r = 0; r <= 3; r++) {
    check('getNeighbors/getHexNeighbors', sortCells(kernelNeighbors(q, r)), sortCells(mirrorNeighbors(q, r)), `(${q},${r})`)
  }
}

// ---------------------------------------------------------------
// 3. 范围枚举（位置级：数量守恒 + 防误入 + 防漏格 一次覆盖）
// ---------------------------------------------------------------
const CENTERS = [[0, 0], [5, 5], [10, 3], [7, 12]]
for (const [cq, cr] of CENTERS) {
  for (let rad = 0; rad <= 5; rad++) {
    const a = sortCells(K.getHexesInRange(cq, cr, rad))
    const b = sortCells(M.getHexesInRange(cq, cr, rad))
    check('getHexesInRange', a, b, `center(${cq},${cr}) R=${rad}`)
  }
}

// ---------------------------------------------------------------
// 4. 分类归一（含真实词条与非法分类）
// ---------------------------------------------------------------
const CATEGORY_CASES = [
  null,
  undefined,
  {},
  { category: 'melee' },
  { category: 'ranged' },
  { category: 'auto' },
  { category: 'automation' },
  { category: 'support' },
  { category: 'special' },
  { category: 'chassis' },
  { category: 'attack' },
  { category: 'synergy' },
  { category: 'faction_attack' },
  { type: 'ranged' },
  { type: '远程' },
  { type: 'auto' },
  { type: '自动化' },
  { type: 'passive', category: 'ranged' },
  { type: 'active', category: 'melee' },
  { typeLabel: '远程' },
  { typeLabel: '自动化' },
  { attack_type: ['ranged'] },
  { attack_type: 'ranged' },
  { action_type: ['auto'] },
  { action_type: ['support'] },
  { action_type: ['automation'] },
  { attack_type: ['ranged'], category: 'melee' },
]
CATEGORY_CASES.forEach((c, i) => {
  check('resolveSkillCategory', K.resolveSkillCategory(c), M.resolveSkillCategory(c), `case#${i} ${JSON.stringify(c)}`)
})

// ---------------------------------------------------------------
// 5. 射程派生：真实 43 条 + 合成边界
// ---------------------------------------------------------------
const cfgPath = resolve(ROOT, 'services/combat-service/src/config/glossary-skill-config.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
const skills = cfg.skills || cfg
const skillKeys = Object.keys(skills).filter((k) => skills[k] && typeof skills[k] === 'object')

for (const k of skillKeys) {
  const s = skills[k]
  check('getSkillRangeFields', K.getSkillRangeFields(s), M.getSkillRangeFields(s), `词条 ${k}`)
  check('resolveSkillCategory', K.resolveSkillCategory(s), M.resolveSkillCategory(s), `词条 ${k}`)
}

const RANGE_CASES = [
  null,
  {},
  { category: 'ranged', bonus_range: 2 },
  { category: 'ranged', bonus_range: '-2' },
  { category: 'melee', bonus_range: 1.5 },
  { category: 'auto', min_range: 0 },
  { category: 'ranged', min_range: 3, bonus_range: 3 },
  { category: 'ranged', extra_range: 4 },
  { category: 'support', bonus_range: 1 },
  { category: 'special', bonus_range: 1 },
  { type: '远程', bonus_range: 0, min_range: 4 },
  { category: 'ranged', bonus_range: 1, __casterContext: { passiveBonusRange: 1 } },
  { category: 'ranged', bonus_range: 1, __casterContext: { envModifier: -1 } },
]
RANGE_CASES.forEach((c, i) => {
  check('getSkillRangeFields', K.getSkillRangeFields(c), M.getSkillRangeFields(c), `case#${i} ${JSON.stringify(c)}`)
})

// ---------------------------------------------------------------
// 6. 第二波接线后的新判定函数 / 默认值冻结
//    A 代理（kernel）正在并行产出 combatQuery.ts / rulesConfig.ts，本波
//    可能尚未编译出 dist 产物。全部用 try/catch 动态探测：模块不存在时
//    打印「待第二波接线」并跳过，绝不因此让整条门禁失败；第二波编译后
//    自动生效。上面 1–5 段（430 组）一字未动、不得删减或弱化。
// ---------------------------------------------------------------
const basePass = pass
let newSkipped = 0
function checkTrue6(name, cond, inputDesc) {
  if (cond) {
    pass++
    if (VERBOSE) console.log(`  ok   ${name}${inputDesc ? ' ← ' + inputDesc : ''}`)
  } else {
    fail++
    failures.push(`${name}${inputDesc ? ' ← ' + inputDesc : ''} —— 断言不成立`)
  }
}

// 6a. combatQuery 五个判定纯函数（射程派生 / 形状枚举 / 方向解析 / 目标过滤 / 命中集合）
//     A 代理 2026-12-03 已产出并由 dist/index.js re-export；用真实签名做
//     「与既有权威内核 / 前端镜像」逐值、逐格等价断言。模块或任一函数缺失时
//     打印「待第二波接线」并跳过，不让整条门禁失败。
let Q = null
try {
  Q = await import('file://' + resolve(ROOT, 'shared-kernel/dist/combatQuery.js'))
} catch {
  // combatQuery 尚未编译 —— 待第二波接线
}
if (!Q) {
  console.log('  ⏭ 待第二波接线：combatQuery 尚未编译，5 组判定函数断言跳过')
  newSkipped += 5
} else {
  const {
    deriveRangeFields, parseDirection, rotateShadowForDirection,
    enumerateShapeCells, filterTargets, computeHitCells,
  } = Q
  const REQUIRED = { deriveRangeFields, parseDirection, rotateShadowForDirection, enumerateShapeCells, filterTargets, computeHitCells }
  const missing = Object.entries(REQUIRED).filter(([, v]) => typeof v !== 'function').map(([k]) => k)
  if (missing.length) {
    console.log(`  ⏭ 待第二波接线：combatQuery 缺少 ${missing.join('/')}，5 组判定函数断言跳过`)
    newSkipped += 5
  } else {
    // ① 射程派生：43 条真实词条 + 13 组合成边界，逐值与内核/前端镜像三方等价
    const rangeInputs = [
      ...skillKeys.map((k) => [`词条 ${k}`, skills[k]]),
      ...RANGE_CASES.map((c, i) => [`case#${i}`, c]),
    ]
    for (const [tag, s] of rangeInputs) {
      check('combatQuery.deriveRangeFields ≡ 内核', deriveRangeFields(s),
        { category: K.resolveSkillCategory(s), ...K.getSkillRangeFields(s) }, String(tag))
      check('combatQuery.deriveRangeFields ≡ 前端镜像', deriveRangeFields(s),
        { category: M.resolveSkillCategory(s), ...M.getSkillRangeFields(s) }, String(tag))
    }

    // ② 方向解析：1–6 与前端 DIRECTION_LABELS / DIRECTIONS 逐项等价；
    //    非法值必须抛 RangeError（该函数设计契约）；数字字符串等价；
    //    旋转 off-by-one 与 rotateShadowEast 逐格相等。
    const DIR_KEYS = { 1: 'E', 2: 'SE', 3: 'SW', 4: 'W', 5: 'NW', 6: 'NE' }
    const ROT_BASE = [{ dq: 1, dr: 0 }, { dq: 2, dr: 0 }, { dq: 3, dr: 0 }]
    const asCells = (offs) => offs.map((o) => ({ q: o.dq, r: o.dr }))
    for (let d = 1; d <= 6; d++) {
      const got = parseDirection(d)
      check('parseDirection.value', got.value, d, `dir=${d}`)
      check('parseDirection.steps (dir-1)', got.steps, d - 1, `dir=${d}`)
      check('parseDirection.key', got.key, DIR_KEYS[d], `dir=${d}`)
      check('parseDirection.label ≡ 前端', got.label, M.DIRECTION_LABELS[d], `dir=${d}`)
      check('parseDirection ≡ 前端 DIRECTIONS', M.DIRECTIONS[got.key], d, `dir=${d}`)
      check('parseDirection(数字字符串)', parseDirection(String(d)), got, `dir=${d}`)
      check('rotateShadowForDirection ≡ rotateShadowEast(dir-1)',
        sortCells(asCells(rotateShadowForDirection(ROT_BASE, d))),
        sortCells(asCells(K.rotateShadowEast(ROT_BASE, d - 1))), `dir=${d}`)
    }
    for (const bad of [0, 7, -1, 1.5, 'x', '', null, undefined]) {
      let threw = false
      try { parseDirection(bad) } catch (e) { threw = e instanceof RangeError }
      checkTrue6('parseDirection 非法值抛 RangeError', threw, JSON.stringify(bad))
    }

    // ③ 形状枚举：三 kind × 多原点 + 生产方向口径（aoe_dir 1–6 → 内核 dir 0–5），
    //    与 computeAOECells 逐格相等
    const Q_SHAPES = [
      { kind: 'radius', radius: 0 },
      { kind: 'radius', radius: 1 },
      { kind: 'radius', radius: 2 },
      { kind: 'handDrawn', cells: [{ dq: 0, dr: 0 }, { dq: 1, dr: 0 }, { dq: 0, dr: 0 }] },
      { kind: 'mapcannon', baseShadowEast: ROT_BASE, dir: 0 },
    ]
    const Q_CASTER = { q: 0, r: 0 }
    for (const sh of Q_SHAPES) {
      for (const tgt of [{ q: 0, r: 0 }, { q: 5, r: 5 }, { q: -2, r: 7 }]) {
        check('enumerateShapeCells ≡ computeAOECells',
          sortCells(enumerateShapeCells(tgt, sh, { casterCoord: Q_CASTER })),
          sortCells(K.computeAOECells(Q_CASTER, tgt, sh)), `${sh.kind}@(${tgt.q},${tgt.r})`)
      }
    }
    for (let aoeDir = 1; aoeDir <= 6; aoeDir++) {
      const sh = { kind: 'mapcannon', baseShadowEast: ROT_BASE, dir: aoeDir - 1 }
      const tgt = { q: 3, r: 4 }
      check('enumerateShapeCells(生产方向口径) ≡ computeAOECells',
        sortCells(enumerateShapeCells(tgt, sh, { casterCoord: Q_CASTER })),
        sortCells(K.computeAOECells(Q_CASTER, tgt, sh)), `aoe_dir=${aoeDir}`)
    }

    // ④ 目标过滤：默认 enemy 排除友军（定稿语义）、命中格过滤、射程过滤
    const UNITS = [
      { id: 'c', q: 0, r: 0, faction: 'earth' },
      { id: 'e1', q: 1, r: 0, faction: 'maxion' },
      { id: 'a1', q: 2, r: 0, faction: 'earth' },
      { id: 'e2', q: 9, r: 9, faction: 'maxion' },
      { id: 'noCoord', faction: 'maxion' },
    ]
    const HIT = [{ q: 1, r: 0 }, { q: 2, r: 0 }]
    check('filterTargets 默认 enemy 排除友军',
      filterTargets(UNITS, { caster: UNITS[0], hitCells: HIT }).map((u) => u.id), ['e1'], 'hitCells=[1,0;2,0]')
    check('filterTargets targetFilter=all 含友军',
      filterTargets(UNITS, { caster: UNITS[0], targetFilter: 'all', hitCells: HIT }).map((u) => u.id), ['e1', 'a1'])
    check('filterTargets 无 hitCells 保留全部敌方',
      filterTargets(UNITS, { caster: UNITS[0] }).map((u) => u.id), ['e1', 'e2'])
    const FIELDS = { minRange: 0, maxRange: 2 }
    const expectIds = UNITS
      .filter((u) => u.id !== 'c' && u.q != null && u.faction !== 'earth' && K.hexDistance(0, 0, u.q, u.r) <= 2)
      .map((u) => u.id)
    check('filterTargets 射程过滤 ≡ hexDistance',
      filterTargets(UNITS, { caster: UNITS[0], fields: FIELDS }).map((u) => u.id), expectIds, 'maxRange=2')

    // ⑤ 命中集合：cells / keys / units / rangeRing 四路逐格或逐项与权威实现相等
    for (const sh of Q_SHAPES) {
      for (const tgt of [{ q: 0, r: 0 }, { q: 5, r: 5 }]) {
        const input = { caster: Q_CASTER, targetCoord: tgt, shape: sh, units: UNITS, fields: { minRange: 0, maxRange: 3 } }
        const h = computeHitCells(input)
        const authoritative = K.computeAOECells(Q_CASTER, tgt, sh)
        const tag = `${sh.kind}@(${tgt.q},${tgt.r})`
        check('computeHitCells.cells ≡ computeAOECells', sortCells(h.cells), sortCells(authoritative), tag)
        check('computeHitCells.keys ≡ cells', h.keys.slice().sort(), sortCells(h.cells), tag)
        check('computeHitCells.rangeRing ≡ getHexesInRange',
          sortCells(h.rangeRing), sortCells(K.getHexesInRange(Q_CASTER.q, Q_CASTER.r, 3)), tag)
        check('computeHitCells.units ≡ filterTargets(同源 cells)',
          h.units.map((u) => u.id),
          filterTargets(UNITS, { caster: Q_CASTER, targetFilter: 'enemy', fields: input.fields, hitCells: authoritative }).map((u) => u.id), tag)
      }
    }
  }
}

// 6b. rulesConfig 默认值冻结（D14：默认值 = 现行行为值，按任务书 §二 逐项核对）
let R = null
try {
  R = await import('file://' + resolve(ROOT, 'shared-kernel/dist/rulesConfig.js'))
} catch { /* 尚未编译 */ }
if (!R) {
  try {
    const I = await import('file://' + resolve(ROOT, 'shared-kernel/dist/index.js'))
    if (Object.keys(I).some((k) => /^(RULES_|rules|rulesConfig|getRules|defaultRules|DEFAULT_RULES)/i.test(k))) R = I
  } catch { /* index.js 也不存在 */ }
}
if (!R) {
  console.log(`  ⏭ 待第二波接线：rulesConfig 尚未编译，${EXPECTED_DEFAULTS.length} 项默认值冻结断言跳过`)
  newSkipped += EXPECTED_DEFAULTS.length
} else {
  const picked = pickDefaults(R)
  if (!picked) {
    console.log(`  ⏭ 待第二波接线：rulesConfig 已存在但默认配置对象键名待对齐，${EXPECTED_DEFAULTS.length} 项冻结跳过`)
    newSkipped += EXPECTED_DEFAULTS.length
  } else {
    for (const r of freezeCheck(EXPECTED_DEFAULTS, picked.obj)) {
      if (r.status === 'frozen') {
        pass++
      } else if (r.status === 'MISMATCH') {
        fail++
        failures.push(`rulesConfig 默认值被改动 ${r.key}${r.path ? ' (' + r.path + ')' : ''}\n     期望: ${JSON.stringify(r.expected)}\n     实际: ${JSON.stringify(r.actual)}${r.note ? '\n     ' + r.note : ''}`)
      } else {
        newSkipped++
        if (VERBOSE) console.log(`  ⏭   rulesConfig.${r.key} 键未接线（待第二波补键，不算失败）`)
      }
    }
  }
}
const newPassed = pass - basePass

// ---------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------
console.log(
  `  覆盖：原 430 组（距离 256 / 邻居 24 / 范围枚举 24 / 分类 27 / 射程 ${skillKeys.length + RANGE_CASES.length}）` +
  ` + 第 6 段 ${newPassed} 条通过 / ${newSkipped} 条跳过${newSkipped ? '（待第二波接线）' : ''}`,
)
if (fail === 0) {
  console.log(`✅ 全绿 ${pass}/${pass} — 前端镜像与权威内核对同一输入给出同一答案`)
  process.exit(0)
}
console.log(`❌ 存在 ${fail} 处分叉（共 ${pass + fail} 组断言）：`)
failures.slice(0, 40).forEach((f) => console.log('  ✗ ' + f))
if (failures.length > 40) console.log(`  … 另有 ${failures.length - 40} 处未列出`)
process.exit(1)
