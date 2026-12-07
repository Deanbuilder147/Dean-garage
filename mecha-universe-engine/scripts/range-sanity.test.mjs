#!/usr/bin/env node
/**
 * range-sanity.test.mjs — P0-7 加载期射程合理性硬闸的自测与反恒真自证
 * ==========================================================================
 * 被测对象：services/combat-service/src/services/combatCore/configLoader.cjs
 *          导出的 validateRangeSanity() / getRangeSanityViolations() 与
 *          getGlossaryConfig() 的「拒绝装载」行为。
 *
 * 口径（唯一真相源，本脚本不写任何射程数字字面量）：
 *   maxRange = DEFAULT_RANGE_BY_CATEGORY[category] + bonus_range
 *   minRange = min_range ?? DEFAULT_MIN_RANGE_BY_CATEGORY[category]
 *   基准一律从 shared-kernel/dist/hexMath.js 导入。
 *
 * 断言矩阵（三类违规 × 正例/对照）：
 *   a) RANGE_INVERTED          射程倒置 min>max 必须被拦；等值合法样本不得误报
 *   b) AUTO_WITH_TARGET_RANGE  auto 类 max≠0（携带目标语义）必须被拦；max=0 不得误报
 *   c) SEGMENT_MODEL_MISMATCH  中英双份 __segment_model__ 不一致必须被拦；一致不得误报
 *
 * 反恒真自证（防「恒真断言」摆设）：
 *   1. 每个正例都配一条**对照**（合法样本不得报错），校验器若恒假/恒真都会变红；
 *   2. 端到端硬闸：把加载器指向一份故意非法的临时配置，断言非法词条
 *      **真的进不了运行时合并视图**（证明是拦截而非只打日志）；
 *   3. 生产配置零违规：断言 43 条真实词条全绿（证明修复真实生效，不是空集恒真）。
 *
 * 用法：node scripts/range-sanity.test.mjs [--verbose]
 * 退出码：0 全绿；1 存在失败
 */
import { fileURLToPath } from 'node:url'
import { dirname, resolve, join } from 'node:path'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const require = createRequire(import.meta.url)
const VERBOSE = process.argv.includes('--verbose')

// ── 射程基准唯一源：shared-kernel（禁止本地写数字） ──────────────
const K = await import('file://' + resolve(ROOT, 'shared-kernel/dist/hexMath.js'))
const { DEFAULT_RANGE_BY_CATEGORY, DEFAULT_MIN_RANGE_BY_CATEGORY, getSkillRangeFields } = K
const AUTO_MAX = DEFAULT_RANGE_BY_CATEGORY.auto
const AUTO_MIN = DEFAULT_MIN_RANGE_BY_CATEGORY.auto
const MELEE_MAX = DEFAULT_RANGE_BY_CATEGORY.melee
const PROD_CONFIG = resolve(ROOT, 'services/combat-service/src/config/glossary-skill-config.json')

// ── 端到端硬闸样本：故意非法的临时配置（不动生产盘） ────────────
//    注：min_range / bonus_range 均以内核基准为锚派生，避免写死数值。
const LEGAL_SAMPLE = {
  key: 'sample_legal_melee', entryType: 'skill', name: '样本·合法近战',
  category: 'melee', bonus_range: 0, action_type: 'attack', effects: [],
}
const ILL_INVERTED = {
  key: 'sample_ill_inverted', entryType: 'skill', name: '样本·射程倒置',
  // auto 基准 max=0，min 却写成基准之上 > max → 1~0 倒置（与 lucky/reactivate 原缺陷同型）
  category: 'auto', bonus_range: 0, min_range: AUTO_MIN + 1, action_type: 'passive', effects: [],
}
const ILL_AUTO_RANGE = {
  key: 'sample_ill_auto_range', entryType: 'skill', name: '样本·auto 带射程',
  // auto 类不得有目标语义：bonus_range 一旦为正，max 就脱离基准 0
  category: 'auto', bonus_range: DEFAULT_RANGE_BY_CATEGORY.ranged - AUTO_MAX, action_type: 'passive', effects: [],
}
const PAIR_ZH = '样本·分段双份'
const ILL_PAIR_EN = {
  key: 'sample_ill_pair_en', entryType: 'skill', name: PAIR_ZH,
  category: 'ranged', bonus_range: 0, action_type: 'passive', __segment_model__: true, effects: [],
  roll: { mode: 'dice', segments: [] },
}
const ILL_PAIR_ZH = {
  key: PAIR_ZH, entryType: 'skill', name: PAIR_ZH,
  category: 'ranged', bonus_range: 0, action_type: 'passive', effects: [],
  roll: { segments: [] },
}
const TMP_CONFIG = join(os.tmpdir(), `range-sanity-gate-${process.pid}.json`)
fs.writeFileSync(TMP_CONFIG, JSON.stringify({
  skills: {
    [LEGAL_SAMPLE.key]: LEGAL_SAMPLE,
    [ILL_INVERTED.key]: ILL_INVERTED,
    [ILL_AUTO_RANGE.key]: ILL_AUTO_RANGE,
    [ILL_PAIR_EN.key]: ILL_PAIR_EN,
    [ILL_PAIR_ZH.key]: ILL_PAIR_ZH,
  },
}, null, 2), 'utf-8')
// 必须在 require 加载器之前设置（CONFIG_PATH 在模块初始化时读取）
process.env.GLOSSARY_CONFIG_PATH = TMP_CONFIG

const CONFIG_LOADER = resolve(ROOT, 'services/combat-service/src/services/combatCore/configLoader.cjs')
const loader = require(CONFIG_LOADER)

// ── 极简断言机（与 scripts/*.test.mjs 同风格，便于 CI 汇总） ─────
let pass = 0
let fail = 0
const failures = []
function checkTrue(name, cond, detail) {
  if (cond) {
    pass++
    if (VERBOSE) console.log(`  ok   ${name}`)
  } else {
    fail++
    failures.push(`${name} —— 断言不成立${detail ? '：' + detail : ''}`)
  }
}
function codes(result) {
  return (result && result.violations ? result.violations : []).map((v) => v.code)
}
function hasCode(result, code) {
  return codes(result).includes(code)
}

// ==================================================================
// a) 射程倒置 min > max
// ==================================================================
{
  const rf = getSkillRangeFields(ILL_INVERTED)
  // 前置：样本本身确实倒置（按内核唯一口径换算）——否则后面的断言是空转
  checkTrue('a) 前置：非法样本按内核口径确为倒置（min>max）',
    rf.minRange > rf.maxRange, `min=${rf.minRange} max=${rf.maxRange}`)
  const res = loader.validateRangeSanity({ [ILL_INVERTED.key]: ILL_INVERTED })
  checkTrue('a) 射程倒置必须被拦（RANGE_INVERTED）',
    res.available === true && hasCode(res, 'RANGE_INVERTED'), JSON.stringify(codes(res)))

  // 对照：同分类、min 走基准 → 不得误报（防恒真）
  const legal = { key: 'sample_legal_auto', category: 'auto', bonus_range: 0 }
  const res2 = loader.validateRangeSanity({ [legal.key]: legal })
  const rf2 = getSkillRangeFields(legal)
  checkTrue('a) 对照：合法 auto 样本（min/max 均走基准）不得误报',
    res2.available === true && rf2.minRange === rf2.maxRange && codes(res2).length === 0,
    `rf=${JSON.stringify(rf2)} codes=${JSON.stringify(codes(res2))}`)
}

// ==================================================================
// b) auto 类不得有目标语义（max 必须为 0）
// ==================================================================
{
  const rf = getSkillRangeFields(ILL_AUTO_RANGE)
  checkTrue('b) 前置：非法样本 max 已脱离 auto 基准',
    rf.maxRange !== AUTO_MAX, `max=${rf.maxRange} 基准=${AUTO_MAX}`)
  const res = loader.validateRangeSanity({ [ILL_AUTO_RANGE.key]: ILL_AUTO_RANGE })
  checkTrue('b) auto 类带目标射程必须被拦（AUTO_WITH_TARGET_RANGE）',
    res.available === true && hasCode(res, 'AUTO_WITH_TARGET_RANGE'), JSON.stringify(codes(res)))

  const legal = { key: 'sample_legal_auto2', category: 'auto', bonus_range: 0 }
  const res2 = loader.validateRangeSanity({ [legal.key]: legal })
  checkTrue('b) 对照：auto 类 max 等于基准 0 不得误报',
    res2.available === true && !hasCode(res2, 'AUTO_WITH_TARGET_RANGE'), JSON.stringify(codes(res2)))

  // 反向对照：近战带 1 格射程是合法的（证明 b 只针对 auto，不是无差别拒绝一切射程）
  const melee = { key: 'sample_legal_melee2', category: 'melee', bonus_range: 0 }
  const res3 = loader.validateRangeSanity({ [melee.key]: melee })
  checkTrue('b) 对照：非法则只对 auto 生效（近战基准射程不得被误判为 auto 语义）',
    getSkillRangeFields(melee).maxRange === MELEE_MAX
      && codes(res3).filter((c) => c === 'AUTO_WITH_TARGET_RANGE').length === 0,
    JSON.stringify(codes(res3)))
}

// ==================================================================
// c) 同名词条中英双份：分段模型标记必须一致
// ==================================================================
{
  const res = loader.validateRangeSanity({ [ILL_PAIR_EN.key]: ILL_PAIR_EN, [ILL_PAIR_ZH.key]: ILL_PAIR_ZH })
  checkTrue('c) 双份分段模型标记不一致必须被拦（SEGMENT_MODEL_MISMATCH）',
    res.available === true && hasCode(res, 'SEGMENT_MODEL_MISMATCH'), JSON.stringify(codes(res)))

  const twinOk = { ...ILL_PAIR_ZH, __segment_model__: true }
  const res2 = loader.validateRangeSanity({ [ILL_PAIR_EN.key]: ILL_PAIR_EN, [ILL_PAIR_ZH.key]: twinOk })
  checkTrue('c) 对照：双份标记一致（均 true）不得误报',
    res2.available === true && !hasCode(res2, 'SEGMENT_MODEL_MISMATCH'), JSON.stringify(codes(res2)))
}

// ==================================================================
// 生产配置零违规（P0-7 倒置已清 / P0-8 标记已补 / P1-2 槽位已补）
// ==================================================================
{
  const prod = JSON.parse(fs.readFileSync(PROD_CONFIG, 'utf-8'))
  const res = loader.validateRangeSanity(prod.skills || {})
  checkTrue(`生产配置：${Object.keys(prod.skills || {}).length} 条词条射程三类违规为零`,
    res.available === true && res.violations.length === 0,
    (res.violations || []).map((v) => v.reason).slice(0, 5).join(' | '))

  for (const k of ['lucky', 'reactivate']) {
    const e = prod.skills[k]
    const rf = getSkillRangeFields(e)
    checkTrue(`生产配置：${k} 倒置已清（${rf.minRange}~${rf.maxRange}，min_range 走分类基准）`,
      !!e && !Object.prototype.hasOwnProperty.call(e, 'min_range')
        && rf.minRange === AUTO_MIN && rf.maxRange === AUTO_MAX,
      e ? JSON.stringify(rf) : '词条缺失')
  }

  const sweepFlag = !!(prod.skills.sweep && prod.skills.sweep.__segment_model__ === true)
  // ★ M49-B：中文键「扫射」已合并进 sweep（设计档案存 design_record，两边的分段本就逐字相同），
  //   原「sweep 与 扫射 两条标记一致」的断言对象已不存在，改为断言合并结果本身。
  const mergedSweep = !!(prod.skills.sweep && prod.skills.sweep.design_record
    && prod.skills.sweep.design_record.merged_from_key === '扫射')
  // ★ M57：文档 4.1 取消掷骰 → sweep 不再有 roll 段，`__segment_model__` 随之退场。
  //   判据改为「无 segment 标记 + 无 roll 段 + 仍是单条 attack」，与合并档案三者同时成立。
  const sweepNoSegment = !!(prod.skills.sweep && prod.skills.sweep.__segment_model__ === undefined
    && prod.skills.sweep.roll === undefined && prod.skills.sweep.action_type === 'attack')
  checkTrue('生产配置：sweep 已取消掷骰分段（无 __segment_model__ / 无 roll / 仍是 attack），且已收编「扫射」档案',
    sweepNoSegment && mergedSweep, `sweepSegment=${sweepFlag} noSeg=${sweepNoSegment} merged=${mergedSweep}`)

  const dualSlotKeys = Object.keys(prod.skills).filter((k) => prod.skills[k] && prod.skills[k].dual_slot === true)
  const slotsMissing = dualSlotKeys.filter((k) => !(prod.skills[k].cost && prod.skills[k].cost.slots === 2))
  checkTrue(`生产配置：dual_slot 词条均已带 cost.slots=2（${dualSlotKeys.join('、')}）`,
    dualSlotKeys.length > 0 && slotsMissing.length === 0, `缺失: ${slotsMissing.join('、')}`)
}

// ==================================================================
// 端到端硬闸自证：非法词条真的进不了运行时合并视图（不是只打日志）
// ==================================================================
{
  const cfg = loader.getGlossaryConfig()
  checkTrue('端到端：加载器可正常返回合并视图', !!cfg && !!cfg.skills)
  const skills = (cfg && cfg.skills) || {}
  checkTrue('端到端：合法样本照常装载（硬闸不误伤正常词条）', !!skills[LEGAL_SAMPLE.key])
  const leaked = [ILL_INVERTED.key, ILL_AUTO_RANGE.key, ILL_PAIR_EN.key, ILL_PAIR_ZH.key]
    .filter((k) => skills[k])
  checkTrue('端到端：4 条非法样本全部被拒绝装载（证明是拦截而非仅日志）',
    leaked.length === 0, `泄漏: ${leaked.join('、')}`)

  const st = loader.getRangeSanityViolations()
  const wantCodes = ['RANGE_INVERTED', 'AUTO_WITH_TARGET_RANGE', 'SEGMENT_MODEL_MISMATCH']
  const got = new Set((st.violations || []).map((v) => v.code))
  checkTrue('端到端：违规访问器登记了三类违规码（供加载报告显性消费）',
    wantCodes.every((c) => got.has(c)), [...got].join(','))
}

// ==================================================================
// 反恒真自证：校验器既非恒真也非恒假
// ==================================================================
{
  const clean = { skills: { [LEGAL_SAMPLE.key]: LEGAL_SAMPLE } }
  const dirty = { skills: { [LEGAL_SAMPLE.key]: LEGAL_SAMPLE, [ILL_INVERTED.key]: ILL_INVERTED } }
  const cleanRes = loader.validateRangeSanity(clean.skills)
  const dirtyRes = loader.validateRangeSanity(dirty.skills)
  checkTrue('反恒真：干净样本 0 违规',
    cleanRes.available === true && cleanRes.violations.length === 0, JSON.stringify(codes(cleanRes)))
  checkTrue('反恒真：注入 1 条非法 → 违规数 > 0 且只命中被注入的那条',
    dirtyRes.available === true && dirtyRes.violations.length > 0
      && dirtyRes.violations.every((v) => v.key === ILL_INVERTED.key),
    JSON.stringify(dirtyRes.violations.map((v) => v.key)))
  checkTrue('反恒真：干净样本与脏样本判定不同（校验器不恒真/不恒假）',
    cleanRes.violations.length !== dirtyRes.violations.length)
}

// ── 清理临时配置（只删本脚本自己创建的临时文件） ────────────────
try { fs.unlinkSync(TMP_CONFIG) } catch (e) { /* 忽略 */ }

console.log('=== P0-7 射程合理性硬闸 · 自测与反恒真自证 ===')
if (fail === 0) {
  console.log(`✅ 全绿 ${pass}/${pass} —— 三类违规均被拦，合法样本零误报，生产配置零违规`)
  process.exit(0)
}
console.log(`❌ ${fail} 处失败（共 ${pass + fail} 条断言）：`)
failures.slice(0, 20).forEach((f) => console.log('  ✗ ' + f))
process.exit(1)
