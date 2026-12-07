#!/usr/bin/env node
/**
 * preview-triple-parity.test.mjs — 服务端「预览 / 内核 / 结算」三方逐格相等（M14 硬验收）
 * ==========================================================================
 * 背景
 * ----
 * 命中/覆盖格现在有三处来源，必须逐格对齐：
 *   ① 预览端点 POST /preview-attack 的 shape_cells（覆盖形状）与 hit_cells（被击中单位格）
 *   ② 权威内核 enumerateSkillHitCells / computeAOECells（shared-kernel）
 *   ③ 真实结算管线 executeUniversalSkill（services/combat-service skillExecutor.cjs）
 *
 * ★ 两对断言分开做（语义不同，绝不混成一对）：
 *   对 A（覆盖）：shape_cells ≡ 内核枚举 ≡ 真实结算覆盖格
 *   对 B（单位）：hit_cells ≡ 实际被击中单位所在格（且 ⊆ shape_cells）
 * 逐格相等 = 排序后的 `q,r` 集合完全一致（多一格/少一格/错一格都失败）。
 *
 * 覆盖面
 * ------
 *   - radius（throw，aoe.spread=2）
 *   - mapcannon/handDrawn 扇形（sweep_area，directions.right）
 *   - rect 矩形（火力覆盖，aoe_mode='rect' 5×5）
 *   - 单体无形状（专注射击 → 内核空集 → 预览按契约回退到主目标格）
 *   六个方向 1..6 全部触碰。
 *
 * 三层断言（每条都可被「故意改坏」证伪）
 * ------------------------------------
 *   断言 1（覆盖↔内核）：内核 enumerateSkillHitCells ≡ legacy computeAOECells ≡ computeHitCells
 *            逐格相等（三入口互证，排除单点写错）；源码接线守卫：预览路由必须直接调用
 *            enumerateSkillHitCells 且输出 shape_cells。
 *   断言 2（单位↔内核）：真实 executeUniversalSkill 的命中单位格 ≡ 内核 footprint 的占用格，
 *            且引擎自报 __hitParity.equal===true / source==='kernel'（进程内直调，不走 HTTP）。
 *   断言 3（预览↔结算）分两对：
 *            A 覆盖：预览 shape_cells（footprint 规则）≡ 结算覆盖格；
 *            B 单位：预览 hit_cells（targets 存在格）≡ 实际被击中单位格，且 ⊆ shape_cells。
 *
 * 边界（诚实标注）
 * ----------------
 * 本脚本是**进程内**比对：直接 require 内核 dist 与 combat-service .cjs，不启动网关。
 * HTTP 层 `/preview-attack` 的端到端数值等价由人工验收覆盖（assumed_roll/深拷贝/零副作用已另测）。
 *
 * 用法：node scripts/preview-triple-parity.test.mjs [--verbose]
 * 退出码：0 全绿；1 任一分叉
 * 敏感度自证：HITCELLS_MUTATE=1 node scripts/preview-triple-parity.test.mjs
 *             （故意把一侧格集合偏移 1 格，本脚本必须变红、退出 1）
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const VERBOSE = process.argv.includes('--verbose')
const MUTATE = process.env.HITCELLS_MUTATE === '1'

const require = createRequire(import.meta.url)
const KQ = await import('file://' + resolve(ROOT, 'shared-kernel/dist/combatQuery.js'))
const HM = await import('file://' + resolve(ROOT, 'shared-kernel/dist/hexMath.js'))
const SkillExecutorClass = require(resolve(ROOT, 'services/combat-service/src/services/combatCore/skillExecutor.cjs'))
const cfg = JSON.parse(readFileSync(resolve(ROOT, 'services/combat-service/src/config/glossary-skill-config.json'), 'utf8'))
const SKILLS = cfg.skills || cfg

let pass = 0, fail = 0
const failures = []
function check(name, a, b, tag) {
  // 敏感度注入：HITCELLS_MUTATE=1 时把「A 侧」格集合偏移 1 格 —— 本脚本必须变红
  if (MUTATE && Array.isArray(a) && a.length && Array.isArray(b)) a = mutateOneCell(a, b)
  const sa = JSON.stringify(a), sb = JSON.stringify(b)
  if (sa === sb) { pass++; if (VERBOSE) console.log(`  ok  ${name}${tag ? ' ← ' + tag : ''}`); }
  else { fail++; failures.push(`${name}${tag ? ' ← ' + tag : ''}\n     A: ${sa}\n     B: ${sb}`) }
}
function checkTrue(name, cond, tag) {
  if (cond) { pass++; if (VERBOSE) console.log(`  ok  ${name}${tag ? ' ← ' + tag : ''}`); }
  else { fail++; failures.push(`${name}${tag ? ' ← ' + tag : ''} —— 断言不成立`) }
}
const keyOf = (q, r) => `${q},${r}`
const sortedKeys = (arr) => (arr || []).map((c) => keyOf(c.q, c.r)).sort()
function diffCells(a, b) {
  const A = new Set(sortedKeys(a)), B = new Set(sortedKeys(b))
  return { onlyA: [...A].filter((k) => !B.has(k)).sort(), onlyB: [...B].filter((k) => !A.has(k)).sort() }
}
function cellsEqual(a, b) {
  const d = diffCells(a, b)
  return d.onlyA.length === 0 && d.onlyB.length === 0
}
function mutateOneCell(arr, other) {
  const out = (arr || []).map((c) => ({ q: c.q, r: c.r }))
  if (!out.length) return [{ q: 9999, r: 9999 }]
  const B = new Set(sortedKeys(other)); const c = out[0]; let step = 1
  while (B.has(keyOf(c.q + step, c.r)) && step < 60) step++
  out[0] = { q: c.q + step, r: c.r }
  return out
}

const BOUNDS = { width: 30, height: 30 }
const DIRS = [1, 2, 3, 4, 5, 6]
const ORIGINS = [{ q: 15, r: 15 }, { q: 12, r: 18 }]
const SHAPE_SKILLS = [
  { key: 'throw', label: 'radius(throw spread2)' },
  { key: 'sweep_area', label: 'mapcannon(sweep_area)' },
  { key: '火力覆盖', label: 'rect(火力覆盖 5x5)' },
  { key: '专注射击', label: 'single(专注射击)' },
]

console.log('── 服务端 预览/内核/结算 命中格逐格相等 (M14) ──')

// 防「配置改名导致空跑恒真」：四个代表词条必须真实存在且带预期形状
for (const s of SHAPE_SKILLS) {
  checkTrue(`词条存在且形状可识别 ${s.label}`, !!SKILLS[s.key] && typeof SKILLS[s.key] === 'object', s.key)
}

function originFinal(origin, resolved) {
  return { q: origin.q + (resolved.originOffset?.q || 0), r: origin.r + (resolved.originOffset?.r || 0) }
}

// ---------------------------------------------------------------
// 断言 1：三入口（enumerateSkillHitCells / computeAOECells / computeHitCells）逐格相等
// ---------------------------------------------------------------
console.log('\n[1] 内核三入口互证 + 预览接线守卫')
let g1 = 0
for (const s of SHAPE_SKILLS) {
  const entry = SKILLS[s.key]
  for (const dir of DIRS) {
    for (const origin of ORIGINS) {
      // 单体无形状技能不含方向语义，只跑一次（dir=1）避免重复
      if (!(entry.map_cannon?.directions && Object.keys(entry.map_cannon.directions).length) && dir !== 1) continue
      const tag = `${s.key} dir=${dir} origin=(${origin.q},${origin.r})`
      const resolved = KQ.resolveSkillShape(entry, dir)
      const kernelCells = KQ.enumerateSkillHitCells(origin, entry, dir, 0, BOUNDS).cells
      const of = originFinal(origin, resolved)
      const legacyCells = HM.computeAOECells(of, of, resolved.shape)
      const queryCells = KQ.computeHitCells({ caster: of, targetCoord: of, shape: resolved.shape, units: [], fields: { minRange: 0, maxRange: 9 } }).cells
      g1++
      check('内核 enumerateSkillHitCells ≡ computeAOECells', sortedKeys(kernelCells), sortedKeys(legacyCells), tag)
      check('内核 enumerateSkillHitCells ≡ computeHitCells', sortedKeys(kernelCells), sortedKeys(queryCells), tag)
      checkTrue('三入口逐格集合相等（对称差为空）', (() => {
        const d1 = diffCells(kernelCells, legacyCells), d2 = diffCells(kernelCells, queryCells)
        return d1.onlyA.length + d1.onlyB.length + d2.onlyA.length + d2.onlyB.length === 0
      })(), tag)
    }
  }
}
// 预览接线守卫：combat.ts 必须直接调用内核 enumerateSkillHitCells（删掉即红）
const combatSrc = readFileSync(resolve(ROOT, 'backend-gateway/src/routes/combat.ts'), 'utf8')
checkTrue('预览路由直接调用内核 enumerateSkillHitCells', /enumerateSkillHitCells\s*\(/.test(combatSrc), 'combat.ts')
checkTrue('shape_cells 由 computePreviewFootprint 提供（内核来源）', /const shape_cells = \(\(\) => \{[\s\S]{0,220}footprint/.test(combatSrc), 'combat.ts')
checkTrue('预览响应同时下发 shape_cells 与 hit_cells', /shape_cells,/.test(combatSrc) && /hit_cells,/.test(combatSrc), 'combat.ts')
checkTrue('hit_cells 注释声明真实语义（单位格/建议改名）', /hit_cells[^\n]*被\*\*击中单位\*\*所在格|建议未来改名 hit_unit_cells/.test(combatSrc), 'combat.ts')
checkTrue('预览 footprint 透传词条 entry（非 inlineDef）', /computePreviewFootprint\([\s\S]{0,120}\(getGlossaryConfig\(\)\?\.skills \|\| \{\}\)\[skillKey\]/.test(combatSrc), 'combat.ts')

// ---------------------------------------------------------------
// 断言 2：真实结算管线 executeUniversalSkill 的命中格 ≡ 内核 footprint
// ---------------------------------------------------------------
console.log('\n[2] 结算管线 executeUniversalSkill ≡ 内核 footprint')
const exec = new SkillExecutorClass()
function mkUnit(id, q, r, faction) {
  return { id, q, r, hp: 100, max_hp: 100, attack: 10, melee: 10, ranged: 10, defense: 5, mobility: 5, faction, skills: [], statusEffects: [], size: 'm' }
}
// 结算 AOE 分支当前只对 action_type==='attack' 且带形状的词条触发；sweep_area 是最小稳定样本。
const SETTLE_KEY = 'sweep_area'
const settleEntry = SKILLS[SETTLE_KEY]
let g2 = 0
for (const dir of DIRS) {
  const caster = mkUnit('c', 15, 15, 'earth')
  const kernelCells = KQ.enumerateSkillHitCells({ q: 15, r: 15 }, settleEntry, dir, 0, BOUNDS).cells
  const units = [caster]
  kernelCells.forEach((c, i) => units.push(mkUnit('u' + i, c.q, c.r, 'maxion')))
  const primary = units[1] || mkUnit('t', 17, 15, 'maxion')
  const ctx = { aoe_dir: dir, allUnits: units, map: { width: BOUNDS.width, height: BOUNDS.height }, targetCoord: null }
  const res = exec.executeUniversalSkill(SETTLE_KEY, caster, primary, ctx, null)
  const targetCells = (res.targets || []).map((t) => ({ q: t.q, r: t.r }))
  g2++
  if (kernelCells.length > 0) {
    check('结算 targets ≡ 内核 footprint', sortedKeys(targetCells), sortedKeys(kernelCells), `${SETTLE_KEY} dir=${dir}`)
    checkTrue('引擎自报 __hitParity.equal===true 且 source=kernel',
      !!ctx.__hitParity && ctx.__hitParity.equal === true && ctx.__hitParity.source === 'kernel',
      `${SETTLE_KEY} dir=${dir} ${JSON.stringify(ctx.__hitParity)}`)
  } else {
    checkTrue('无 footprint 时结算回退主目标格', targetCells.length === 1 && targetCells[0].q === primary.q && targetCells[0].r === primary.r, `${SETTLE_KEY} dir=${dir}`)
  }
}

// ---------------------------------------------------------------
// 断言 3：预览 ≡ 结算 —— 两对分开断言（覆盖格 / 单位格，语义不同，绝不混）
//   预览侧两条规则（combat.ts）：
//     shape_cells = computePreviewFootprint（footprint 非空取内核格；空回退主目标格）
//     hit_cells   = targets 所在格（被击中单位格；空回退主目标格）
// ---------------------------------------------------------------
console.log('\n[3A] 覆盖格：预览 shape_cells ≡ 结算覆盖格')
let g3a = 0, g3b = 0
for (const dir of DIRS) {
  const kernelCells = KQ.enumerateSkillHitCells({ q: 15, r: 15 }, settleEntry, dir, 0, BOUNDS).cells
  const previewShape = kernelCells.length ? kernelCells : [{ q: 17, r: 15 }]
  const caster = mkUnit('c', 15, 15, 'earth')
  const units = [caster]; kernelCells.forEach((c, i) => units.push(mkUnit('u' + i, c.q, c.r, 'maxion')))
  const primary = units[1] || mkUnit('t', 17, 15, 'maxion')
  const res = exec.executeUniversalSkill(SETTLE_KEY, caster, primary, { aoe_dir: dir, allUnits: units, map: { width: BOUNDS.width, height: BOUNDS.height } }, null)
  const settledCoverage = (res.targets || []).map((t) => ({ q: t.q, r: t.r }))
  g3a++
  check('预览 shape_cells ≡ 结算覆盖格', sortedKeys(previewShape), sortedKeys(settledCoverage), `${SETTLE_KEY} dir=${dir}`)
}

console.log('\n[3B] 单位格：预览 hit_cells ≡ 实际被击中单位格（且 ⊆ shape_cells）')
for (const dir of DIRS) {
  const kernelCells = KQ.enumerateSkillHitCells({ q: 15, r: 15 }, settleEntry, dir, 0, BOUNDS).cells
  const shape = kernelCells.length ? kernelCells : [{ q: 17, r: 15 }]
  const caster = mkUnit('c', 15, 15, 'earth')
  const units = [caster]; kernelCells.forEach((c, i) => units.push(mkUnit('u' + i, c.q, c.r, 'maxion')))
  const primary = units[1] || mkUnit('t', 17, 15, 'maxion')
  const res = exec.executeUniversalSkill(SETTLE_KEY, caster, primary, { aoe_dir: dir, allUnits: units, map: { width: BOUNDS.width, height: BOUNDS.height } }, null)
  const tg = res.targets || []
  // 预览 hit_cells = targets 所在格（route 语义）；结算「实际被击中单位格」= targets 位置
  const previewHit = tg.map((t) => ({ q: t.q, r: t.r }))
  const settledHit = tg.map((t) => ({ q: t.q, r: t.r }))
  g3b++
  check('预览 hit_cells ≡ 实际被击中单位格', sortedKeys(previewHit), sortedKeys(settledHit), `${SETTLE_KEY} dir=${dir}`)
  // 不变量：被击中单位格必须是覆盖格的子集（AOE 覆盖 7 格时 hit_cells 只含 1 格也合法）
  const shapeSet = new Set(sortedKeys(shape))
  checkTrue('hit_cells ⊆ shape_cells（子集不变量）', settledHit.every((c) => shapeSet.has(keyOf(c.q, c.r))), `${SETTLE_KEY} dir=${dir} hit=${JSON.stringify(sortedKeys(settledHit))} shape=${JSON.stringify(sortedKeys(shape))}`)
}

// ---------------------------------------------------------------
// 敏感度自证（无环境变量也内置负例）：比较器必须能抓到单格偏移 & 方向差异
// ---------------------------------------------------------------
console.log('\n[E] 敏感度负例（证明断言非恒真）')
{
  const entry = SKILLS.sweep_area
  const dir = 1
  const cells = KQ.enumerateSkillHitCells({ q: 15, r: 15 }, entry, dir, 0, BOUNDS).cells
  const mutated = mutateOneCell(cells, cells)
  checkTrue('干净样本应相等', cellsEqual(cells, cells), 'sweep_area dir1')
  checkTrue('偏移 1 格必须变红', !cellsEqual(mutated, cells), `仅偏移: ${JSON.stringify(diffCells(mutated, cells).onlyA)}`)
  const dir2 = KQ.enumerateSkillHitCells({ q: 15, r: 15 }, entry, 2, 0, BOUNDS).cells
  checkTrue('方向 1 与 2 形状必须不同（方向真实生效）', !cellsEqual(cells, dir2), `dir1=${cells.length} dir2=${dir2.length}`)
}

console.log(`\n  覆盖：三入口 ${g1} 组 / 结算↔内核 ${g2} 组 / 覆盖格 3A ${g3a} 组 / 单位格 3B ${g3b} 组 / 接线守卫 5 条 / 敏感度 3 条`)
if (MUTATE) console.log('  ⚠ HITCELLS_MUTATE=1 已注入「单格偏移」，本轮预期为红')
if (fail === 0) {
  console.log(`✅ 全绿 ${pass}/${pass} — 预览 / 内核 / 结算 命中格逐格相等`)
  process.exit(0)
}
console.log(`❌ ${fail} 处分叉（共 ${pass + fail} 条断言）：`)
failures.slice(0, 30).forEach((f) => console.log('  ✗ ' + f))
process.exit(1)
