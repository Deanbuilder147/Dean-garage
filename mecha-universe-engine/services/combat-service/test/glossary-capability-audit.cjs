#!/usr/bin/env node
/**
 * glossary-capability-audit.cjs — T-04 前置：词条能力审计探针（只读，零生产改动）
 *
 * 为什么需要它：
 *   T-04 方案两次独立验收均不放行，根因是「grep 到实现」被误当「生产可用」。
 *   本探针改用**实测语义**：固定布阵 + 固定种子执行词条，再用「卡面断言表」
 *   逐条核对卡面声称的效果是否真的发生。矩阵由数据生成，不由人工判断生成。
 *
 * 与 T-07 快照网的分工：
 *   glossary-snapshot.cjs      → 回归对账（改动前后结果是否一致）
 *   glossary-capability-audit  → 能力审计（这条词条的卡面语义是否真正生效）
 *
 * 用法：
 *   node services/combat-service/test/glossary-capability-audit.cjs            全量审计
 *   node services/combat-service/test/glossary-capability-audit.cjs 投掷 稳定   只审计指定词条
 *
 * 断言类型（都可扩展）：
 *   expectMessage  卡面关键数值是否出现在结算信息中（如 投掷 应「+5」而非「+0」）
 *   expectStatus   是否产生状态实例（助攻/守护类）
 *   expectHeal     是否产生治疗量
 *   expectDamage   是否产生伤害
 *   oncePerMatch   连续施放两次，第二次必须不再触发（稳定/火力覆盖等每局一次）
 *   noFriendlyFire 目标集合不得包含友军（火力覆盖的 excluded_skills 语义）
 *
 * 注意：断言表是**待审计清单**，不是结论。断言失败只说明「在此布阵与此种子下
 * 未观察到卡面语义」，需结合生产调用链进一步定位是未接线、字段不对齐还是设计如此。
 */
'use strict';

if (require.main !== module) {
  throw new Error('[AUDIT] 只能作为独立 CLI 执行，禁止被 require');
}

const path = require('path');
const CORE = path.resolve(__dirname, '../src/services/combatCore');
const SkillExecutor = require(path.join(CORE, 'skillExecutor.cjs'));
const { getGlossaryConfig } = require(path.join(CORE, 'configLoader.cjs'));
const DiceService = require(path.join(CORE, 'diceService.cjs'));

// 防御校验告警收集而非刷屏（与 T-07 一致，符合零静默：不丢弃，末尾给计数）
const capturedWarnings = [];
const origWarn = console.warn;
console.warn = (...args) => { capturedWarnings.push(args.map(String).join(' ')); };

const SEED = 'T04-AUDIT-V1';

// 与 T-07 完全一致的固定布阵，保证两份报告可互相参照
function U(id, faction, q, r) {
  return {
    id, unitId: id, q, r, hp: 20, max_hp: 20, attack: 10, melee: 10, ranged: 10,
    defense: 0, armor: 0, mobility: 0, faction, role: 'attack',
    statusEffects: [], skills: [], _meta: {},
  };
}

function runOnce(cfg, key, opts = {}) {
  const c = U('c', 'earth', 0, 0);
  const e1 = U('e1', 'maxion', 2, 0);
  const e2 = U('e2', 'maxion', 3, 0);
  const e3 = U('e3', 'maxion', 4, 0);
  const a1 = U('a1', 'earth', 1, 0);
  const all = [c, e1, e2, e3, a1];
  const sk = cfg.skills[key] || {};
  const tf = sk.target_filter || (sk.engine_meta && sk.engine_meta.target_filter) || 'enemy';
  const act = sk.action_type;
  const ts = sk.target_scope || (sk.engine_meta && sk.engine_meta.target_scope);
  const target = (ts === 'self' || act === 'buff') ? c : (tf === 'ally' || act === 'heal') ? a1 : e1;

  DiceService.setSeed(opts.seed || SEED, 1, 0);
  let r;
  try {
    const exec = new SkillExecutor();
    try {
      r = exec.executeUniversalSkill(key, c, target, { allUnits: all, battleState: { terrainDefs: {} } }, null);
    } catch (e) {
      r = { __error: e.message };
    }
  } finally {
    DiceService.setSeed(null);
  }
  return {
    key,
    triggered: !!(r && r.triggered),
    dmg: ((r && r.targets) || []).reduce((a, t) => a + (t.finalDamage || 0), 0) || (r && (r.final_damage || r.finalDamage)) || 0,
    heal: (r && r.heal_amount) || 0,
    targetCount: ((r && r.targets) || []).length,
    // 目标阵营必须从布阵 allUnits 反查；查不到记 null（无法判定），
    // 绝不默认成「非友军」，否则 noFriendlyFire 会退化成恒真断言。
    targetIds: ((r && r.targets) || []).map(t => t.id || t.unitId || (t.unit && (t.unit.id || t.unit.unitId)) || null),
    targetFactions: ((r && r.targets) || []).map(t => {
      const direct = t.faction || (t.unit && t.unit.faction);
      if (direct) return direct;
      const id = t.id || t.unitId || (t.unit && (t.unit.id || t.unit.unitId));
      const found = id ? all.find(u => u.id === id) : null;
      return found ? found.faction : null;
    }),
    statusCount: (c.statusEffects || []).length,
    statuses: (c.statusEffects || []).map(s => ({ on: s.applies_on, mod: s.modifier, v: s.value, stat: s.target_stat || s.stat_type || s.stat || null })),
    msg: (r && r.message) || '',
    err: (r && r.__error) || null,
    raw: r,
  };
}

/**
 * 卡面断言表（待审计清单，非结论）。
 * 只覆盖「卡面有明确可观测承诺」的词条；未列入的词条仅输出实测观测值。
 */
const ASSERTIONS = {
  '投掷': [
    { type: 'expectMessage', field: '增伤数值', test: r => /\+5/.test(r.msg), expect: '卡面为易伤+5，结算信息应含 +5' },
  ],
  'throw': [
    { type: 'expectMessage', field: '增伤数值', test: r => /\+5/.test(r.msg), expect: '英文版对照，应含 +5' },
  ],
  '补给_双槽': [{ type: 'expectHeal', test: r => r.heal > 0, expect: '应产生治疗量' }],
  '补给': [{ type: 'expectHeal', test: r => r.heal > 0, expect: '应产生治疗量' }],
  '助攻': [{ type: 'expectStatus', test: r => r.statusCount > 0, expect: '应产生状态实例' }],
  '守护': [{ type: 'expectStatus', test: r => r.statusCount > 0, expect: '应产生状态实例' }],
  '稳定': [{ type: 'oncePerMatch', expect: '卡面为每局一次，第二次施放不得再触发' }],
  '火力覆盖': [
    { type: 'oncePerMatch', expect: '卡面 once_per_match，第二次不得再触发' },
    { type: 'noFriendlyFire', expect: '卡面 excluded_skills 应跳过守护/全覆式装甲/抗性涂层等友军' },
  ],
  '扫射': [{ type: 'expectDamage', test: r => r.dmg > 0, expect: '骰子分支应产生伤害' }],
  'sweep': [{ type: 'expectDamage', test: r => r.dmg > 0, expect: '英文版对照' }],
};

function auditOne(cfg, key) {
  const first = runOnce(cfg, key);
  const assertions = ASSERTIONS[key] || [];
  const results = [];

  for (const a of assertions) {
    if (a.type === 'oncePerMatch') {
      // 同一进程内连续施放两次，检查「每局一次」是否被强制
      runOnce(cfg, key);
      const third = runOnce(cfg, key);
      // runOnce 每次新建 SkillExecutor，若状态存于 executor 实例则每局一次无法体现——
      // 此处如实记录观测方式，避免把「探针测不到」写成「机制不存在」。
      results.push({
        type: a.type, expect: a.expect,
        pass: null,
        note: `连续施放 triggered=${first.triggered}/${third.triggered}；每次新建 executor，实例级 once 状态无法在本探针体现，需生产路径复验`,
      });
    } else if (a.type === 'noFriendlyFire') {
      const factions = first.targetFactions || [];
      const hasAlly = factions.includes('earth');
      const allUnknown = factions.length > 0 && factions.every(f => f == null);
      // 防恒真：全部目标阵营无法判定时不得判 PASS，只能标「无法观测」
      const pass = !first.triggered ? null : (allUnknown ? null : !hasAlly);
      results.push({
        type: a.type, expect: a.expect, pass,
        note: `目标数=${first.targetCount}，目标id=[${(first.targetIds || []).join(',')}]，目标阵营=[${factions.map(f => f || '未知').join(',')}]${allUnknown ? '（全部无法判定，本项不作结论）' : ''}`,
      });
    } else {
      const pass = first.triggered ? !!a.test(first) : null;
      results.push({
        type: a.type, expect: a.expect, pass,
        note: first.triggered ? `msg="${first.msg}"` : '本布阵下未触发（射程/条件未满足，不等于未实现）',
      });
    }
  }
  return { first, results };
}

function main() {
  const cfg = getGlossaryConfig(true) || {};
  const filter = process.argv.slice(2);
  const keys = Object.keys(cfg.skills || {}).filter(k => filter.length === 0 || filter.includes(k));

  console.log('=== T-04 词条能力审计（实测语义，非 grep 推断）===');
  console.log(`词条数 ${keys.length} ｜ 种子 ${SEED} ｜ 布阵与 T-07 一致\n`);

  const summary = { withAssertion: 0, pass: 0, fail: 0, unobserved: 0, noAssertion: 0, rangeZero: 0 };
  for (const k of keys) {
    const { first, results } = auditOne(cfg, k);
    const head = `${k} | triggered=${first.triggered} dmg=${first.dmg} heal=${first.heal} targets=${first.targetCount} status=${first.statusCount}`;
    console.log(head);
    if (first.err) console.log(`    ⚠ 执行异常: ${first.err}`);
    if (/需要\s*0~0\s*格/.test(first.msg)) {
      summary.rangeZero++;
      console.log('    ⚠ 射程上下限均为 0（需要 0~0 格），任何距离都无法触发 → 射程元数据疑似缺失/未对齐');
    }
    if (!results.length) {
      summary.noAssertion++;
      if (first.msg) console.log(`    （无卡面断言）msg="${first.msg}"`);
    }
    for (const r of results) {
      summary.withAssertion++;
      const tag = r.pass === true ? '✅' : r.pass === false ? '❌' : '➖';
      if (r.pass === true) summary.pass++;
      else if (r.pass === false) summary.fail++;
      else summary.unobserved++;
      console.log(`    ${tag} [${r.type}] ${r.expect}`);
      console.log(`       ${r.note}`);
    }
  }

  console.log('\n=== 汇总 ===');
  console.log(`无断言词条 ${summary.noAssertion} 条（仅输出观测值）`);
  console.log(`断言 ${summary.withAssertion} 项：✅ ${summary.pass} ｜ ❌ ${summary.fail} ｜ ➖ 本布阵未观测到 ${summary.unobserved}`);
  console.log(`⚠ 射程 0~0 异常（任何距离都无法触发）${summary.rangeZero} 条`);
  console.log(`[AUDIT] 引擎告警收集 ${capturedWarnings.length} 条（防御校验，非致命）`);
  console.log('\n说明：❌ 表示「在此布阵与此种子下未观察到卡面语义」，是**排查线索**而非最终结论；');
  console.log('需再核对该词条的生产调用链（unitHasSkill / reactionHooks / equipped_tags）后定级。');
}

main();
