#!/usr/bin/env node
/**
 * rules-default-freeze.test.mjs — 数值配置层「默认值冻结」测试（D9 / D14 / D15）
 * ==========================================================================
 * 目的
 * ----
 * 用户要求「涉及数值的做成可以调整的样子」（D9），但 D14 明确：配置层
 * **默认值 = 现行行为值**，接入后必须「行为零变化」，防止有人借「配置化」
 * 顺手改了数值，导致分不清是重构还是改规则。本脚本把任务书 §二 的
 * 数值默认值写成期望常量（见 scripts/rules-default-expectations.mjs），
 * 一旦配置层默认值与现行值不符即阻断。
 *
 * 本波边界
 * --------
 * A 代理（kernel）正在并行产出 rulesConfig.ts，本波可能尚未编译出
 * shared-kernel/dist/rulesConfig.js。此时**优雅跳过**（打印「待第二波接线」
 * 与期望常量清单，退出 0），不得让整条门禁失败；同时用一份「由期望常量
 * 生成的 mock 默认对象」自检检查器本身（明确标注为自检，不冒充冻结通过）。
 * 第二波编译后本脚本自动转为严格冻结模式。
 *
 * 用法：node scripts/rules-default-freeze.test.mjs [--verbose]
 * 退出码：0 全绿 / 优雅跳过；1 默认值被改动
 * 敏感度自证：RULES_FREEZE_MUTATE=1 node scripts/rules-default-freeze.test.mjs
 *             （故意把一处默认值改坏，本脚本必须变红、退出 1）
 */
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { EXPECTED_DEFAULTS, freezeCheck, pickDefaults } from './rules-default-expectations.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const VERBOSE = process.argv.includes('--verbose')
const MUTATE = process.env.RULES_FREEZE_MUTATE === '1'

// ---------------------------------------------------------------
// 动态探测 rulesConfig（try/catch，模块不存在 → 优雅跳过）
// ---------------------------------------------------------------
const PRIMARY = [
  'shared-kernel/dist/rulesConfig.js',
  'shared-kernel/dist/rules-config.js',
]
const INDEX = 'shared-kernel/dist/index.js'
let mod = null
let modPath = ''
for (const rel of PRIMARY) {
  try {
    mod = await import('file://' + resolve(ROOT, rel))
    modPath = rel
    break
  } catch {
    // 模块尚未编译 —— 待第二波接线
  }
}
if (!mod) {
  // index.js 里本来就有 DEFAULT_RANGE_BY_CATEGORY 等「含 default 字样」的既有导出，
  // 不能据此判定配置层已接线；只有出现配置层专属符号才算 re-export 完成。
  try {
    const m = await import('file://' + resolve(ROOT, INDEX))
    const hasRulesExport = Object.keys(m).some((k) =>
      /^(RULES_|rules|rulesConfig|getRules|defaultRules|DEFAULT_RULES)/i.test(k))
    if (hasRulesExport) { mod = m; modPath = INDEX }
  } catch { /* index.js 也不存在 —— 待第二波接线 */ }
}

/** 按点路径写值（首别名可能是 `coverage_shape.width` 这类嵌套键） */
function setPath(root, dotted, value) {
  const segs = dotted.split('.')
  let cur = root
  for (let i = 0; i < segs.length - 1; i++) {
    if (!cur[segs[i]] || typeof cur[segs[i]] !== 'object') cur[segs[i]] = {}
    cur = cur[segs[i]]
  }
  cur[segs[segs.length - 1]] = value
}

/** 由期望常量生成一份 mock 默认对象，仅用于「检查器自检」 */
function mockFromExpectations(exps) {
  const obj = {}
  for (const e of exps) {
    const v = e.expectKind === 'objectKeys'
      ? Object.fromEntries(e.expectKeys.map((x) => [x, 0]))
      : e.expectKind === 'tiers3' ? { easy: {}, normal: {}, hard: {} } : e.expect
    setPath(obj, e.aliases[0], v)
  }
  return obj
}

console.log('── 数值配置层默认值冻结 (D9/D14/D15) ──')
console.log(`   任务书 §二 期望常量 ${EXPECTED_DEFAULTS.length} 项`)

let pass = 0
let fail = 0
let unwired = 0
let frozenCount = 0
const failures = []

function record(results, label) {
  for (const r of results) {
    if (r.status === 'frozen') {
      pass++
      frozenCount++
      if (VERBOSE) console.log(`  ok   [${label}] ${r.key} ≡ ${JSON.stringify(r.expected)} (${r.path})`)
    } else if (r.status === 'MISMATCH') {
      fail++
      failures.push(`[${label}] ${r.key} 默认值被改动：期望 ${JSON.stringify(r.expected)} / 实际 ${JSON.stringify(r.actual)} (${r.path})${r.note ? ' — ' + r.note : ''}`)
    } else {
      unwired++
      if (VERBOSE) console.log(`  ⏭   [${label}] ${r.key} 键未接线（待第二波补键，不算失败）`)
    }
  }
}

// ---------------------------------------------------------------
// A. 检查器自检：干净 mock 应全 frozen；改坏一处应出现 MISMATCH
//    （证明冻结逻辑不是恒真，且模块尚未产出时脚本仍有意义）
// ---------------------------------------------------------------
{
  const target = EXPECTED_DEFAULTS.find((e) => typeof e.expect === 'number' && !e.approx && e.expectKind === undefined)
  const clean = mockFromExpectations(EXPECTED_DEFAULTS)
  // 注入模式：连「自检用的干净 mock」也改坏，确保配置层尚未产出时注入同样会变红
  if (MUTATE) {
    setPath(clean, target.aliases[0], target.expect + 1)
    console.log(`   ⚠ RULES_FREEZE_MUTATE=1 已注入「${target.key} 默认值偏移」，本轮预期为红`)
  }
  const cleanResults = freezeCheck(EXPECTED_DEFAULTS, clean)
  const cleanFrozen = cleanResults.filter((r) => r.status === 'frozen').length
  if (cleanFrozen === EXPECTED_DEFAULTS.length) pass++
  else { fail++; failures.push(`检查器自检：mock 仅 ${cleanFrozen}/${EXPECTED_DEFAULTS.length} 项 frozen（注入模式下预期）`) }

  const broken = structuredClone(clean)
  setPath(broken, target.aliases[0], target.expect + 1) // 故意把一项数值改坏
  const badResults = freezeCheck(EXPECTED_DEFAULTS, broken)
  const mismatch = badResults.filter((r) => r.status === 'MISMATCH')
  if (mismatch.length >= 1) pass++
  else { fail++; failures.push('敏感度自证失败：改坏一项默认值后检查器未报 MISMATCH') }
  if (VERBOSE) console.log(`  ok   敏感度负例：改坏 ${target.key} → 检查器报出 ${mismatch.length} 条 MISMATCH`)
}

// ---------------------------------------------------------------
// B. 真实配置层默认值冻结（模块存在时严格生效）
// ---------------------------------------------------------------
if (!mod) {
  console.log('  ⏭ 待第二波接线：shared-kernel/dist/rulesConfig.js 尚未编译，' +
    `${EXPECTED_DEFAULTS.length} 项默认值冻结跳过（不计入通过、不阻断门禁）`)
  console.log('     期望常量清单（D14 现行行为值，供第二波接线核对）：')
  for (const e of EXPECTED_DEFAULTS) {
    const v = e.expectKind === 'objectKeys' ? `映射表[${e.expectKeys.join('/')}]`
      : e.expectKind === 'tiers3' ? '三档结构'
        : JSON.stringify(e.expect)
    console.log(`       - ${e.key}: ${v}${e.note ? '  // ' + e.note : ''}`)
  }
} else {
  const picked = pickDefaults(mod)
  if (!picked) {
    console.log(`  ⏭ 待第二波接线：${modPath} 已存在但未找到默认配置对象（键名待对齐），跳过冻结`)
  } else {
    console.log(`   加载 ${modPath} → 默认配置对象 via ${picked.via}`)
    let actual = picked.obj
    if (MUTATE) {
      // 敏感度注入：模拟「有人配置化时偷偷改了一个数」（深拷贝，绝不写回生产配置）
      try { actual = structuredClone(picked.obj) } catch { actual = JSON.parse(JSON.stringify(picked.obj)) }
      const t = EXPECTED_DEFAULTS.find((e) => typeof e.expect === 'number' && !e.approx && !e.expectKind)
      setPath(actual, t.aliases[0], t.expect + 1)
    }
    record(freezeCheck(EXPECTED_DEFAULTS, actual), '冻结')
  }
}

// ---------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------
console.log(`  覆盖：检查器自检 + 敏感度负例 2 条 / 冻结判定 ${frozenCount + unwired + failures.filter((f) => f.startsWith('[冻结]')).length} 项（frozen ${frozenCount} / unwired ${unwired} / MISMATCH ${failures.filter((f) => f.startsWith('[冻结]')).length}）`)
if (fail === 0) {
  console.log(mod
    ? `✅ ${pass}/${pass} — 默认值冻结断言全绿（含 ${frozenCount} 项严格冻结）`
    : `✅ ${pass}/${pass} — 检查器自检通过；配置层待第二波接线，冻结断言优雅跳过`)
  process.exit(0)
}
console.log(`❌ 存在 ${fail} 处默认值被改动：`)
failures.slice(0, 40).forEach((f) => console.log('  ✗ ' + f))
process.exit(1)
