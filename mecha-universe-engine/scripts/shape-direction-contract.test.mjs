#!/usr/bin/env node
/**
 * shape-direction-contract.test.mjs — 形状 × 六方向 · 位置级三不变量（M24 / R11 / L1）
 * ==========================================================================
 * 存在背景
 * --------
 * 历史断言只查 `.length === 7`（见 scripts/hex-truth-contract.test.mjs 注释）：
 * axial 偏移未回转 Even-R offset 时「误入 1 格 + 漏 1 格，总数仍 7」，
 * 数量断言长期漏检（计划 §7.1 L1 明确列为教训）。本脚本把同样严格的
 * 位置级三不变量扩展到「AOE 形状 × 六个方向」：
 *
 *   1) 数量守恒 —— 输出格数 == 期望去重格数，且输出自身无重复（不多不少）；
 *   2) 防误入   —— 形状外一格不得入集（对外扩包围盒内每个非期望格逐格检查）；
 *   3) 防漏格   —— 形状内每格都在集合里（逐格成员检查）。
 *
 * 全部是「集合成员级」断言，绝不以 .length 代替逐格比对。
 *
 * 形状 / 方向真值来源（严格遵守「不自行重写六角数学」）
 * ------------------------------------------------------
 * 一律复用 shared-kernel/dist/hexMath.js 的既有导出：
 *   - computeAOECells  被测的形状枚举入口（radius / handDrawn / mapcannon）
 *   - rotateShadowEast 六向运行时旋转（作为 mapcannon 的期望偏移真值）
 *   - getHexesInRange  半径形状的直接对照
 *   - hexDistance      半径形状的独立尺子（外扩矩形内逐格测距生成期望）
 * 未引入任何第二套距离 / 旋转公式。对 rotateShadowEast 本身另用
 * 「旋转群性质」（6 步回恒等 / 可逆 / 每向格数守恒 / 每向无重复）
 * 做位置级交叉验证，覆盖 R11「offset / axial 回转再次出错」。
 *
 * 用法：node scripts/shape-direction-contract.test.mjs [--verbose]
 * 退出码：0 全绿；1 存在分叉 / 三不变量被破坏
 * 敏感度自证：SHAPE_MUTATE=1 node scripts/shape-direction-contract.test.mjs
 *             （故意把实际集合偏移 1 格，本脚本必须变红、退出 1）
 */
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const VERBOSE = process.argv.includes('--verbose')
// 敏感度注入：模拟「computeAOECells 被改坏，某一格位置错了」
const MUTATE = process.env.SHAPE_MUTATE === '1'

const K = await import('file://' + resolve(ROOT, 'shared-kernel/dist/hexMath.js'))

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
const offsetKeys = (arr) => (arr || []).map((o) => keyOf(o.dq, o.dr)).sort().join('|')

// ---------------------------------------------------------------
// 形状基准数据（测试数据，不是生产配置；不含任何射程基准表）
// 三种 AOE kind（radius / handDrawn / mapcannon）× 多规格
// ---------------------------------------------------------------
const SQUARE_5X5 = []
for (let dq = -2; dq <= 2; dq++) {
  for (let dr = -2; dr <= 2; dr++) SQUARE_5X5.push({ dq, dr })
}

const SHAPES = [
  { id: 'radius.R0', kind: 'radius', radius: 0 },
  { id: 'radius.R1', kind: 'radius', radius: 1 },
  { id: 'radius.R2', kind: 'radius', radius: 2 },
  { id: 'radius.R3', kind: 'radius', radius: 3 },
  { id: 'radius.R5', kind: 'radius', radius: 5 },
  { id: 'hand.single', kind: 'handDrawn', cells: [{ dq: 0, dr: 0 }] },
  { id: 'hand.line3', kind: 'handDrawn', cells: [{ dq: 1, dr: 0 }, { dq: 2, dr: 0 }, { dq: 3, dr: 0 }] },
  // 含重复格：测 computeAOECells 的去重路径（期望也去重）
  { id: 'hand.dup', kind: 'handDrawn', cells: [{ dq: 0, dr: 0 }, { dq: 1, dr: 0 }, { dq: 0, dr: 0 }, { dq: 1, dr: 1 }, { dq: 2, dr: -1 }] },
  // 含负偏移：测 offset → axial 回转在负坐标下的正确性（R11）
  { id: 'hand.negative', kind: 'handDrawn', cells: [{ dq: -1, dr: 0 }, { dq: -2, dr: 1 }, { dq: 0, dr: -2 }, { dq: 2, dr: -1 }] },
  // 真实词条 sweep_area 的 map_cannon.directions.right = [[1,0],[2,0],[3,0]]
  { id: 'mc.sweep_right', kind: 'mapcannon', baseShadowEast: [{ dq: 1, dr: 0 }, { dq: 2, dr: 0 }, { dq: 3, dr: 0 }] },
  { id: 'mc.L', kind: 'mapcannon', baseShadowEast: [{ dq: 0, dr: 0 }, { dq: 1, dr: 0 }, { dq: 2, dr: 0 }, { dq: 0, dr: 1 }, { dq: 0, dr: 2 }] },
  { id: 'mc.sector', kind: 'mapcannon', baseShadowEast: [{ dq: 0, dr: 0 }, { dq: 1, dr: 0 }, { dq: 1, dr: -1 }, { dq: 2, dr: 0 }, { dq: 2, dr: 1 }] },
  { id: 'mc.square5x5', kind: 'mapcannon', baseShadowEast: SQUARE_5X5 }, // 任务书 §二「火力覆盖 5×5」
]

// 主网六个方向：这里的 DIRS 是**喂给 computeAOECells / rotateShadowEast 的
// 内核旋转步编号**，不是网关 aoe_dir 原值。rotateShadowEast 以 ((dir%6)+6)%6
// 归一，1..6 恰好得到 6 个互不相同的旋转步（1,2,3,4,5,0），因此六个值即完整
// 覆盖六个几何方向（三不变量只关心「六个旋转各对不对」，与编号语义无关）。
//
// ★ 方向口径分层（kernel-agent 2026-12-03 澄清，第二波接线务必遵守）：
//   · /attack 与 /skill 路由透传边界：保留 aoe_dir 1–6 原值
//     （gateway.normalizeAoeDir 按 1–6 校验、skillExecutor.explicitDir 按 [1,6]
//       消费、mcShapes[fireDir] 以 1–6 为查表键；改成 0–5 会让 0 非法、1–5 错位）。
//   · 进内核旋转那一处：AoeShape.dir / rotateShadowEast 要的是 0–5 步数，
//     必须经 parseDirection(aoe_dir).steps 或 rotateShadowForDirection 转为 aoe_dir-1。
//   本脚本下面 B2 段的 96 组「生产口径」正是对这一转换的三不变量复验。
const DIRS = [1, 2, 3, 4, 5, 6]
// 目标原点含负坐标 / 奇偶行，专门抓 offset↔axial 回转错位
const TARGETS = [{ q: 0, r: 0 }, { q: 5, r: 5 }, { q: 3, r: 4 }, { q: -2, r: 7 }]
const CASTER = { q: 0, r: 0 }

function toAoeShape(shape, dir) {
  if (shape.kind === 'radius') return { kind: 'radius', radius: shape.radius }
  if (shape.kind === 'handDrawn') return { kind: 'handDrawn', cells: shape.cells }
  return { kind: 'mapcannon', baseShadowEast: shape.baseShadowEast, dir }
}

/**
 * 期望格集合（独立真值，绝不调用被测的 computeAOECells）：
 *  - radius    : 用 hexDistance 在外扩矩形内逐格测距生成（尺子与画圈器分离，
 *                可抓 getHexesInRange「数量对、位置错」）
 *  - handDrawn : 纯数据 cells 平移 + 去重
 *  - mapcannon : rotateShadowEast(base, dir) 平移 + 去重（复用权威导出）
 */
function expectedSet(shape, target, dir) {
  const out = new Set()
  if (shape.kind === 'radius') {
    const R = shape.radius
    for (let q = target.q - R - 1; q <= target.q + R + 1; q++) {
      for (let r = target.r - R - 1; r <= target.r + R + 1; r++) {
        if (K.hexDistance(target.q, target.r, q, r) <= R) out.add(keyOf(q, r))
      }
    }
    return out
  }
  let rel
  if (shape.kind === 'handDrawn') rel = shape.cells || []
  else rel = K.rotateShadowEast(shape.baseShadowEast || [], dir)
  for (const off of rel) out.add(keyOf(target.q + (off.dq || 0), target.r + (off.dr || 0)))
  return out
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

/**
 * 位置级三不变量检查器。返回 issues 数组（空 = 通过）。
 * 每一条都是集合成员级判断，不依赖 .length 作为唯一依据。
 */
function checkInvariants(actualArr, expected) {
  const issues = []
  const keys = cellKeys(actualArr)
  const actual = new Set(keys)

  // 1) 数量守恒：不多不少 + 输出自身无重复
  if (keys.length !== expected.size) issues.push(`数量守恒：实际 ${keys.length} / 期望 ${expected.size}`)
  if (actual.size !== keys.length) issues.push(`重复格 ${keys.length - actual.size} 个`)

  // 2) 防误入：集合内每格都必须属于形状
  for (const k of actual) {
    if (!expected.has(k)) issues.push(`误入 ${k}（形状外格出现在集合里）`)
  }
  //    形状外一格不得入集：外扩包围盒内所有「非期望格」逐格检查
  const [minQ, maxQ, minR, maxR] = bboxOf(expected)
  for (let q = minQ - 1; q <= maxQ + 1; q++) {
    for (let r = minR - 1; r <= maxR + 1; r++) {
      const k = keyOf(q, r)
      if (!expected.has(k) && actual.has(k)) issues.push(`形状外一格 ${k} 不得入集却出现`)
    }
  }

  // 3) 防漏格：形状内每格都在集合里
  for (const k of expected) {
    if (!actual.has(k)) issues.push(`漏格 ${k}`)
  }
  return issues
}

/** 敏感度注入：把实际集合的一个格偏移到「确定不属于形状」的最近位置 */
function mutateOneCell(arr, expected) {
  if (!arr || !arr.length) return [{ q: 9999, r: 9999 }]
  const out = arr.map((c) => ({ q: c.q, r: c.r }))
  const c = out[0]
  let step = 1
  while (expected.has(keyOf(c.q + step, c.r)) && step < 50) step++
  out[0] = { q: c.q + step, r: c.r }
  return out
}

console.log('── 形状 × 六方向 · 位置级三不变量 (M24/R11/L1) ──')
console.log(`   形状 ${SHAPES.length} 种 / 方向 ${DIRS.length} 个 / 目标原点 ${TARGETS.length} 处`)

// ---------------------------------------------------------------
// A. 主网：形状 × 六方向 × 目标原点 —— 位置级三不变量
// ---------------------------------------------------------------
let invariantGroups = 0
let probeCells = 0
for (const shape of SHAPES) {
  for (const dir of DIRS) {
    for (const target of TARGETS) {
      const tag = `${shape.id} dir=${dir} target=(${target.q},${target.r})`
      const expected = expectedSet(shape, target, dir)
      const clean = K.computeAOECells(CASTER, target, toAoeShape(shape, dir))
      // 注入只污染「三不变量检查器」的输入，其余对照仍用干净样本，
      // 使敏感度自证的失败信息全部指向三不变量本身。
      const actual = MUTATE ? mutateOneCell(clean, expected) : clean

      const issues = checkInvariants(actual, expected)
      invariantGroups++
      probeCells += (() => {
        const [minQ, maxQ, minR, maxR] = bboxOf(expected)
        return (maxQ - minQ + 3) * (maxR - minR + 3)
      })()
      checkTrue(`三不变量 ${tag}`, issues.length === 0, issues.slice(0, 3).join('；'))

      // 半径形状额外对照：computeAOECells(radius) 必须与 getHexesInRange 直接输出逐格相等
      if (shape.kind === 'radius') {
        const direct = K.getHexesInRange(target.q, target.r, shape.radius)
        check('radius ≡ getHexesInRange', cellKeys(clean).sort(), cellKeys(direct).sort(), tag)
      }
      // 非 mapcannon 形状：多余 dir 字段不得污染输出（防止有人把旋转误套到所有形状）
      if (shape.kind !== 'mapcannon') {
        const withDir = K.computeAOECells(CASTER, target, { ...toAoeShape(shape, dir), dir })
        check('dir 不污染非旋转形状', cellKeys(clean).sort(), cellKeys(withDir).sort(), tag)
      }
    }
  }
}

// ---------------------------------------------------------------
// B. 旋转群性质（位置级，覆盖 R11 offset/axial 回转再次出错）
//    只用 rotateShadowEast 导出，不引入第二套旋转公式。
// ---------------------------------------------------------------
let groupChecks = 0
for (const shape of SHAPES.filter((s) => s.kind === 'mapcannon')) {
  const base = shape.baseShadowEast
  const r0 = K.rotateShadowEast(base, 0)
  const uniqBase = new Set(base.map((o) => keyOf(o.dq, o.dr))).size
  check('旋转 6 步回恒等', offsetKeys(K.rotateShadowEast(base, 6)), offsetKeys(r0), shape.id)
  groupChecks++
  for (const dir of DIRS) {
    const r = K.rotateShadowEast(base, dir)
    checkTrue(`旋转格数守恒 ${shape.id} dir=${dir}`, r.length === base.length, `实际 ${r.length} / 期望 ${base.length}`)
    checkTrue(`旋转无重复格 ${shape.id} dir=${dir}`, new Set(r.map((o) => keyOf(o.dq, o.dr))).size === uniqBase)
    check(`旋转可逆 ${shape.id} dir=${dir}`, offsetKeys(K.rotateShadowEast(r, 6 - dir)), offsetKeys(r0))
    groupChecks += 3
  }
}
// dir=0 与 dir=6 归一等价（网关 6 / 内核 0 两种写法）
for (const shape of SHAPES.filter((s) => s.kind === 'mapcannon')) {
  check('dir 0≡6 归一', offsetKeys(K.rotateShadowEast(shape.baseShadowEast, 0)), offsetKeys(K.rotateShadowEast(shape.baseShadowEast, 6)), shape.id)
  groupChecks++
}

// ---------------------------------------------------------------
// B2. 生产方向口径（A 代理 combatQuery.parseDirection 定稿：aoe_dir 1–6
//     → rotateShadowEast 步数 0–5，即 dir-1）。主网 1..6 已覆盖六个不同
//     旋转步；此段按生产编号再跑一遍位置级三不变量，确保编号→步数的
//     off-by-one 不引入误入 / 漏格。
//     ★ 该转换**只**发生在「进内核旋转」这一处；/attack 与 /skill 的
//       路由透传、以及引擎 mcShapes 查表，仍一律保留 aoe_dir 1–6 原值。
// ---------------------------------------------------------------
let prodGroups = 0
for (const shape of SHAPES.filter((s) => s.kind === 'mapcannon')) {
  for (let aoeDir = 1; aoeDir <= 6; aoeDir++) {
    const kernelDir = aoeDir - 1
    for (const target of TARGETS) {
      const tag = `${shape.id} aoe_dir=${aoeDir}(内核dir=${kernelDir}) target=(${target.q},${target.r})`
      const expected = expectedSet(shape, target, kernelDir)
      const clean = K.computeAOECells(CASTER, target, toAoeShape(shape, kernelDir))
      const issues = checkInvariants(MUTATE ? mutateOneCell(clean, expected) : clean, expected)
      checkTrue(`生产口径三不变量 ${tag}`, issues.length === 0, issues.slice(0, 3).join('；'))
      prodGroups++
    }
  }
}

// ---------------------------------------------------------------
// C. 敏感度自证（内置负例）：检查器必须对「偏移 1 格」报错
//    —— 证明上面的全绿不是「恒真比较器」造成的假绿
// ---------------------------------------------------------------
{
  const shape = SHAPES.find((s) => s.id === 'mc.sweep_right')
  const target = TARGETS[0]
  const dir = 1
  const expected = expectedSet(shape, target, dir)
  const actual = K.computeAOECells(CASTER, target, toAoeShape(shape, dir))
  const mutated = mutateOneCell(actual, expected)
  const cleanIssues = checkInvariants(actual, expected)
  const badIssues = checkInvariants(mutated, expected)
  checkTrue('敏感度·干净样本应通过', cleanIssues.length === 0, cleanIssues.join('；'))
  checkTrue('敏感度·偏移 1 格应变红', badIssues.length > 0, `检查器报出 ${badIssues.length} 条：${badIssues.slice(0, 2).join('；')}`)
}

if (MUTATE) {
  console.log('   ⚠ SHAPE_MUTATE=1 已注入「单格偏移」，用于敏感度自证（本轮预期为红）')
}

// ---------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------
console.log(
  `  覆盖：三不变量 ${invariantGroups} 组（形状×方向×原点，累计形状外探针 ${probeCells} 格）` +
  ` / 生产口径 ${prodGroups} 组 / 旋转群性质 ${groupChecks} 条 / 敏感度负例 2 条`,
)
if (fail === 0) {
  console.log(`✅ 全绿 ${pass}/${pass} — 三形状 × 六方向位置级三不变量无分叉`)
  process.exit(0)
}
console.log(`❌ 存在 ${fail} 处破坏（共 ${pass + fail} 条断言）：`)
failures.slice(0, 40).forEach((f) => console.log('  ✗ ' + f))
if (failures.length > 40) console.log(`  … 另有 ${failures.length - 40} 处未列出`)
process.exit(1)
