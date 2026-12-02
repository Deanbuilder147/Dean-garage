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
// 汇总
// ---------------------------------------------------------------
console.log(`  覆盖：距离 256 组 / 邻居 24 组 / 范围枚举 24 组 / 分类 27 组 / 射程 ${skillKeys.length + RANGE_CASES.length} 组`)
if (fail === 0) {
  console.log(`✅ 全绿 ${pass}/${pass} — 前端镜像与权威内核对同一输入给出同一答案`)
  process.exit(0)
}
console.log(`❌ 存在 ${fail} 处分叉（共 ${pass + fail} 组断言）：`)
failures.slice(0, 40).forEach((f) => console.log('  ✗ ' + f))
if (failures.length > 40) console.log(`  … 另有 ${failures.length - 40} 处未列出`)
process.exit(1)
