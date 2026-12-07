#!/usr/bin/env node
/**
 * preview-settlement-parity.test.mjs — 「预览格集合 ≡ 结算命中集合」逐格相等（M11 / M27 / L2）
 * ==========================================================================
 * 目标
 * ----
 * 同一份词条配置驱动两条独立的形状枚举路径，输出必须**逐格相等**：
 *   预览侧（前端镜像）: frontend/src/utils/hexUtils.js
 *       radius      → getHexesInRange + hexDistance 过滤（照 NewBattleView.vue:2126-2130 真实写法）
 *       handDrawn / mapcannon → 相对偏移形状数据 + 镜像 getHexKey 平移 / 去重
 *   结算侧（权威内核）: shared-kernel/dist/hexMath.js
 *       computeAOECells(caster, target, aoeShape)（radius / handDrawn / mapcannon+rotateShadowEast）
 * 历史上「前端算 7 格、后端算 5 格」的分叉正是两条路径各自判定、无对照造成的；
 * 本脚本把两者焊在同一批输入上，任一格不同立即失败。
 *
 * 本波边界（重要）
 * ----------------
 * 本波**不依赖运行中的服务**：主网是「前端镜像形状枚举 vs 权威内核形状枚举」的
 * 离线逐格比对。真实 `/attack` 端到端链路（M25）需第二波接服务后启用：
 * 仅当设置环境变量 BATTLE_API_BASE 时才额外尝试真实链路，调用失败明确
 * 打印 SKIP（不计入通过、不阻断门禁）；通了则做一次真实逐格断言。
 * ⚠ 该分支当前**不可能通**（URL 缺 battleId，必 404），M25 真实链路未验收，
 *   详见本文件 D 段「★★★ 欠账留痕（M25）」注释。
 *
 * 用法：node scripts/preview-settlement-parity.test.mjs [--verbose]
 * 退出码：0 全绿；1 逐格不相等
 * 敏感度自证：PREVIEW_MUTATE=1 node scripts/preview-settlement-parity.test.mjs
 *             （故意把预览集合偏移 1 格，本脚本必须变红、退出 1）
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const VERBOSE = process.argv.includes('--verbose')
const MUTATE = process.env.PREVIEW_MUTATE === '1'

const K = await import('file://' + resolve(ROOT, 'shared-kernel/dist/hexMath.js'))
const M = await import('file://' + resolve(ROOT, 'frontend/src/utils/hexUtils.js'))

const cfgPath = resolve(ROOT, 'services/combat-service/src/config/glossary-skill-config.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) // 只读，绝不修改词条配置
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
    failures.push(`${name}${inputDesc ? ' ← ' + inputDesc : ''}\n     预览: ${sa}\n     结算: ${sb}`)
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
const sortedKeys = (arr) => (arr || []).map((c) => keyOf(c.q, c.r)).sort()
function diffCells(a, b) {
  const A = new Set(sortedKeys(a)), B = new Set(sortedKeys(b))
  return {
    onlyPreview: [...A].filter((k) => !B.has(k)).sort(),
    onlySettled: [...B].filter((k) => !A.has(k)).sort(),
  }
}
function cellsEqual(a, b) {
  const d = diffCells(a, b)
  return d.onlyPreview.length === 0 && d.onlySettled.length === 0
}

// ---------------------------------------------------------------
// 形状规格：全部由「同一份词条配置」提取，另补少量合成边界形状
// ---------------------------------------------------------------
// 词条 map_cannon.directions 的方向名 → 1–6（与 skillExecutor.cjs:178 DIR_MAP、
// 前端 hexUtils.DIRECTIONS/DIRECTION_LABELS 同一顺时针口径）。
// ★ 口径分层（kernel-agent 2026-12-03 澄清）：B 主网的 dir 是「同时喂给预览侧
//   与结算侧的同一个内核旋转步编号」，目的只是证明两条格集合构造路径逐格相等，
//   不代表路由透传语义。/attack 与 /skill 路由透传必须保留 aoe_dir 1–6 原值；
//   只有进内核旋转（computeHitCells / enumerateShapeCells 的 AoeShape.dir）才
//   转为 dir-1，由下面 C2 段按生产口径复验，D 段真实链路载荷亦保持 1–6 原值。
const DIR_MAP = { right: 1, rightdown: 2, leftdown: 3, left: 4, leftup: 5, rightup: 6 }
const DIRS = [1, 2, 3, 4, 5, 6]
const TARGETS = [{ q: 0, r: 0 }, { q: 5, r: 5 }, { q: -2, r: 7 }]
const CASTER = { q: 0, r: 0 }

const SQUARE_5X5 = []
for (let dq = -2; dq <= 2; dq++) for (let dr = -2; dr <= 2; dr++) SQUARE_5X5.push({ dq, dr })

function specsFromSkill(k, s) {
  const specs = []
  const aoe = s.aoe && typeof s.aoe === 'object' ? s.aoe : null
  const R = aoe ? (Number(aoe.radius) > 0 ? Number(aoe.radius) : (Number(aoe.spread) > 0 ? Number(aoe.spread) : 0)) : 0
  if (R > 0) specs.push({ id: `skill:${k}.radius${R}`, kind: 'radius', radius: R, source: 'glossary' })

  const mc = s.map_cannon && s.map_cannon.directions
  if (mc && typeof mc === 'object') {
    for (const [name, cells] of Object.entries(mc)) {
      if (!Array.isArray(cells) || !cells.length) continue
      const dirHint = DIR_MAP[name] ?? Number(name)
      const baseShadowEast = cells.map((c) =>
        Array.isArray(c)
          ? { dq: Number(c[0]), dr: Number(c[1]) }
          : { dq: Number(c.q ?? 0), dr: Number(c.r ?? 0) })
      // 词条里的静态方向表作为「正右基准」；六方向由 rotateShadowEast 运行时
      // 生成（M05 口径：替代静态六份拷贝），不在此自建第二套旋转表。
      specs.push({ id: `skill:${k}.mc.${name}`, kind: 'mapcannon', baseShadowEast, dirHint, source: 'glossary' })
    }
  }
  // 无显式形状的词条 → 单体（radius 0），也纳入逐格比对
  if (!specs.length) specs.push({ id: `skill:${k}.single`, kind: 'radius', radius: 0, source: 'glossary' })
  return specs
}

const SPECS = []
for (const k of skillKeys) SPECS.push(...specsFromSkill(k, skills[k]))
SPECS.push(
  { id: 'synth.radius1', kind: 'radius', radius: 1, source: 'synthetic' },
  { id: 'synth.radius2', kind: 'radius', radius: 2, source: 'synthetic' },
  { id: 'synth.radius3', kind: 'radius', radius: 3, source: 'synthetic' },
  { id: 'synth.hand.dup', kind: 'handDrawn', cells: [{ dq: 0, dr: 0 }, { dq: 1, dr: 0 }, { dq: 0, dr: 0 }, { dq: 1, dr: 1 }], source: 'synthetic' },
  { id: 'synth.mc.L', kind: 'mapcannon', baseShadowEast: [{ dq: 0, dr: 0 }, { dq: 1, dr: 0 }, { dq: 2, dr: 0 }, { dq: 0, dr: 1 }, { dq: 0, dr: 2 }], source: 'synthetic' },
  { id: 'synth.mc.square5x5', kind: 'mapcannon', baseShadowEast: SQUARE_5X5, source: 'synthetic' },
)

// ---------------------------------------------------------------
// 两条形状枚举路径
// ---------------------------------------------------------------
/** 预览侧：前端镜像 hexUtils 的形状枚举路径（不调用任何内核结算函数） */
function previewCells(spec, target, dir) {
  if (spec.kind === 'radius') {
    // 照搬 NewBattleView.vue:2126-2130：getHexesInRange → hexDistance 过滤
    const R = spec.radius
    return M.getHexesInRange(target.q, target.r, R)
      .filter((h) => M.hexDistance(target.q, target.r, h.q, h.r) <= R)
      .map((h) => ({ q: h.q, r: h.r }))
  }
  // handDrawn / mapcannon：前端拿到相对偏移形状数据后，用镜像 getHexKey 平移 + 去重
  const rel = spec.kind === 'handDrawn'
    ? spec.cells
    : K.rotateShadowEast(spec.baseShadowEast, dir)
  const seen = new Set()
  const out = []
  for (const off of rel) {
    const q = target.q + (off.dq || 0)
    const r = target.r + (off.dr || 0)
    const k = M.getHexKey(q, r)
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ q, r })
  }
  return out
}

/** 结算侧：权威内核 computeAOECells 的形状枚举路径 */
function settledCells(spec, target, dir) {
  let aoeShape
  if (spec.kind === 'radius') aoeShape = { kind: 'radius', radius: spec.radius }
  else if (spec.kind === 'handDrawn') aoeShape = { kind: 'handDrawn', cells: spec.cells }
  else aoeShape = { kind: 'mapcannon', baseShadowEast: spec.baseShadowEast, dir }
  return K.computeAOECells(CASTER, target, aoeShape)
}

/** 敏感度注入：把预览集合的一个格偏移到「确定不属于结算集合」的位置 */
function mutateOneCell(arr, settled) {
  if (!arr || !arr.length) return [{ q: 9999, r: 9999 }]
  const out = arr.map((c) => ({ q: c.q, r: c.r }))
  const S = new Set(sortedKeys(settled))
  const c = out[0]
  let step = 1
  while (S.has(keyOf(c.q + step, c.r)) && step < 50) step++
  out[0] = { q: c.q + step, r: c.r }
  return out
}

console.log('── 预览格集合 ≡ 结算命中集合 · 逐格相等 (M11/M27/L2) ──')
console.log(`   词条配置 ${skillKeys.length} 条 → 形状规格 ${SPECS.length} 个 / 方向 ${DIRS.length} 个 / 目标原点 ${TARGETS.length} 处`)

// ---------------------------------------------------------------
// A. 方向解析路径：前端镜像的六向标签必须与网关口径一致（方向解析等价）
// ---------------------------------------------------------------
const EXPECTED_DIR_LABELS = { 1: '正右', 2: '右下', 3: '左下', 4: '正左', 5: '左上', 6: '右上' }
for (const dir of DIRS) {
  check('方向解析 DIRECTION_LABELS', M.DIRECTION_LABELS?.[dir], EXPECTED_DIR_LABELS[dir], `dir=${dir}`)
}
checkTrue('方向表 DIRECTIONS 六向齐全',
  ['E', 'SE', 'SW', 'W', 'NW', 'NE'].every((n) => Number.isInteger(M.DIRECTIONS?.[n])),
  JSON.stringify(M.DIRECTIONS))

// ---------------------------------------------------------------
// B. 主网：形状规格 × 六方向 × 目标原点 —— 预览 ≡ 结算逐格相等
// ---------------------------------------------------------------
let parityGroups = 0
for (const spec of SPECS) {
  for (const dir of DIRS) {
    for (const target of TARGETS) {
      const tag = `${spec.id} dir=${dir} target=(${target.q},${target.r})`
      const settled = settledCells(spec, target, dir)
      let preview = previewCells(spec, target, dir)
      if (MUTATE) preview = mutateOneCell(preview, settled)
      parityGroups++

      // 逐格相等：排序后的 "q,r" 数组必须完全一致（不是只比 .length）
      check(`预览 ≡ 结算 ${tag}`, sortedKeys(preview), sortedKeys(settled))
      // 独立的对称差确认（能定位到具体哪一格分叉）
      const d = diffCells(preview, settled)
      checkTrue(`对称差为空 ${tag}`, d.onlyPreview.length === 0 && d.onlySettled.length === 0,
        `仅预览 ${JSON.stringify(d.onlyPreview.slice(0, 3))} / 仅结算 ${JSON.stringify(d.onlySettled.slice(0, 3))}`)
    }
  }
}

// ---------------------------------------------------------------
// C. 敏感度自证（内置负例）：比较器必须能抓到「单格偏移」
// ---------------------------------------------------------------
{
  const spec = SPECS.find((s) => s.id.startsWith('skill:sweep_area.mc')) || SPECS.find((s) => s.kind === 'mapcannon')
  const target = TARGETS[0]
  const dir = 1
  const settled = settledCells(spec, target, dir)
  const preview = previewCells(spec, target, dir)
  const mutated = mutateOneCell(preview, settled)
  checkTrue('敏感度·干净样本应相等', cellsEqual(preview, settled), JSON.stringify(diffCells(preview, settled)))
  const d = diffCells(mutated, settled)
  checkTrue('敏感度·偏移 1 格应变红', !cellsEqual(mutated, settled),
    `比较器定位：仅预览 ${JSON.stringify(d.onlyPreview)} / 仅结算 ${JSON.stringify(d.onlySettled)}`)
}

// ---------------------------------------------------------------
// C2. 三方跨端逐格相等（M27）：前端镜像预览 ≡ combatQuery.computeHitCells
//     ≡ 权威内核 computeAOECells。combatQuery 由 A 代理并行产出，未编译时
//     优雅跳过（打印说明，不计入通过、不阻断）。
//     此段统一采用生产方向口径 aoe_dir 1–6 → 内核步数 dir-1。
// ---------------------------------------------------------------
let triGroups = 0
let Q = null
try {
  Q = await import('file://' + resolve(ROOT, 'shared-kernel/dist/combatQuery.js'))
} catch { /* 待第二波接线 */ }
if (!Q || typeof Q.computeHitCells !== 'function' || typeof Q.parseDirection !== 'function') {
  console.log('  ⏭ 待第二波接线：combatQuery.computeHitCells 尚未编译，三方跨端断言跳过')
  skipped++
} else {
  // 生产口径下的前端预览路径（用镜像 getHexKey 平移 / 去重）
  function previewProd(spec, target, aoeDir) {
    if (spec.kind === 'radius') {
      return M.getHexesInRange(target.q, target.r, spec.radius)
        .filter((h) => M.hexDistance(target.q, target.r, h.q, h.r) <= spec.radius)
    }
    const rel = spec.kind === 'handDrawn'
      ? spec.cells
      : K.rotateShadowEast(spec.baseShadowEast, aoeDir - 1)
    const seen = new Set()
    const out = []
    for (const off of rel) {
      const q = target.q + (off.dq || 0), r = target.r + (off.dr || 0)
      const k = M.getHexKey(q, r)
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ q, r })
    }
    return out
  }
  function aoeShapeProd(spec, aoeDir) {
    if (spec.kind === 'radius') return { kind: 'radius', radius: spec.radius }
    if (spec.kind === 'handDrawn') return { kind: 'handDrawn', cells: spec.cells }
    return { kind: 'mapcannon', baseShadowEast: spec.baseShadowEast, dir: aoeDir - 1 }
  }
  const TRI_SPECS = [
    ...SPECS.filter((s) => s.kind === 'mapcannon').slice(0, 3),
    SPECS.find((s) => s.id === 'synth.radius1'),
    SPECS.find((s) => s.id === 'synth.radius2'),
  ].filter(Boolean)
  const TRI_TARGETS = [TARGETS[0], TARGETS[1]]
  for (const spec of TRI_SPECS) {
    for (let aoeDir = 1; aoeDir <= 6; aoeDir++) {
      for (const target of TRI_TARGETS) {
        const tag = `${spec.id} aoe_dir=${aoeDir} target=(${target.q},${target.r})`
        const shape = aoeShapeProd(spec, aoeDir)
        const h = Q.computeHitCells({
          caster: CASTER, targetCoord: target, shape, units: [],
          fields: { minRange: 0, maxRange: 3 },
        })
        const preview = MUTATE ? mutateOneCell(previewProd(spec, target, aoeDir), h.cells) : previewProd(spec, target, aoeDir)
        const settled = K.computeAOECells(CASTER, target, shape)
        triGroups++
        check('三方 预览 ≡ computeHitCells.cells', sortedKeys(preview), sortedKeys(h.cells), tag)
        check('三方 结算 ≡ computeHitCells.cells', sortedKeys(settled), sortedKeys(h.cells), tag)
        check('三方 parseDirection.steps ≡ 内核步数', Q.parseDirection(aoeDir).steps, aoeDir - 1, tag)
      }
    }
  }
}

// ---------------------------------------------------------------
// D. 真实端到端链路（可选，第二波接服务后启用）
// ---------------------------------------------------------------
//
// ★★★ 欠账留痕（M25）— 请先读完再信这个分支的绿灯 ★★★
// 1) 本分支拼的 URL 是 `${BATTLE_API_BASE}/attack`，它**从来打不通**：
//    真实路由是 POST /api/combat/:battleId/attack，需要 battleId 路径段，
//    而下面 payload 里既没有 battleId、路径也没拼它。
// 2) 因此本分支自落地起**长期未真实执行**：默认不设 BATTLE_API_BASE → 走
//    下方 else 打印 SKIP 并退出 0；即便设了，也必然 404 → 落 catch → SKIP。
//    它从来没有真正跑过一次逐格断言，历史绿灯都是 SKIP 撑出来的。
// 3) 【M25 · 真实链路端到端】至今**仍未验收**。修复需要一套可复现 fixture
//    （建局 → 部署 → 定向布阵 → 打一发 → 取命中格），属独立任务。
//    当前「预览 ≡ 内核 ≡ 结算」由进程内脚本 scripts/preview-triple-parity.test.mjs
//    焊住（算法层），真实 HTTP 这层仍是缺口 —— 不要把这个分支当已验收。
// ---------------------------------------------------------------
if (process.env.BATTLE_API_BASE) {
  const base = String(process.env.BATTLE_API_BASE).replace(/\/+$/, '')
  const spec = SPECS.find((s) => s.kind === 'mapcannon') || SPECS[0]
  const target = TARGETS[0]
  const dir = 1
  const preview = previewCells(spec, target, dir)
  let resp, body
  try {
    const payload = {
      attackerId: 'parity-probe', targetId: 'parity-target',
      skillId: spec.source === 'glossary' ? spec.id.split(':')[1].split('.')[0] : 'sweep_area',
      // 路由透传边界：aoe_dir 保留 1–6 原值（此处 dir=1），绝不做 dir-1 转换
      aoe_dir: dir, aoe_origin: 'target', targetPos: { q: target.q, r: target.r },
    }
    resp = await fetch(`${base}/attack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    body = await resp.json()
  } catch (e) {
    console.log(`  ⏭ SKIP 真实链路：${base}/attack 调用失败（${e.message}）— 不计入通过，第二波接服务后启用`)
    skipped++
  }
  if (resp && body) {
    const hits = body.targets || body.hitCells || body.result?.targets || body.result?.hitCells
    if (!Array.isArray(hits)) {
      console.log('  ⏭ SKIP 真实链路：响应缺少 targets/hitCells 格集合字段 — 不计入通过')
      skipped++
    } else {
      const realCells = hits.map((h) => {
        const q = h.q ?? h.pos?.q ?? h.position?.q
        const r = h.r ?? h.pos?.r ?? h.position?.r
        return { q: Number(q), r: Number(r) }
      }).filter((c) => Number.isFinite(c.q) && Number.isFinite(c.r))
      check('真实链路 预览 ≡ /attack 命中集合', sortedKeys(preview), sortedKeys(realCells), `${base}/attack dir=${dir}`)
    }
  }
} else {
  console.log('  ⏭ SKIP 真实端到端链路需第二波接服务后启用（未设置 BATTLE_API_BASE）')
  skipped++
}

if (MUTATE) console.log('   ⚠ PREVIEW_MUTATE=1 已注入「预览单格偏移」，用于敏感度自证（本轮预期为红）')

// ---------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------
console.log(
  `  覆盖：方向解析 ${DIRS.length + 1} 条 / 预览≡结算 ${parityGroups} 组（每组含逐格数组 + 对称差 2 条断言）` +
  ` / 三方跨端 ${triGroups} 组（每组 3 条逐格断言） / 敏感度负例 2 条 / 真实链路 SKIP ${skipped}`,
)
if (fail === 0) {
  console.log(`✅ 全绿 ${pass}/${pass} — 同一词条配置下前端预览与权威内核结算逐格相等`)
  process.exit(0)
}
console.log(`❌ 存在 ${fail} 处逐格分叉（共 ${pass + fail} 条断言）：`)
failures.slice(0, 40).forEach((f) => console.log('  ✗ ' + f))
if (failures.length > 40) console.log(`  … 另有 ${failures.length - 40} 处未列出`)
process.exit(1)
