#!/usr/bin/env node
/**
 * sweep-merge-runtime.test.mjs — 扫射按《词条设计》4.1 合并成单条之后的真实验收（M57）
 * ------------------------------------------------------------------
 * 文档 4.1 现行定义三件事：不掷骰、敌我双方均摊伤害、不做机动值判定。
 * 改造前：本体无形状，掷骰 1-3 → sweep_precise（单体）/ 4-6 → sweep_area（正右均摊）。
 * 改造后：单条，绑骰表与两个派生子词条一起退场。
 *
 * 断言：
 *   [1] 配置层：无 roll、无子词条、均摊走 attack 通道、跳机动、友伤开
 *   [2] 行为：正右 3 格命中 3 个单位，均摊 6÷3=2
 *   [3] 跳过机动差：守方机动远高时不塌；关掉开关必须塌（防恒真）
 *   [4] 友伤：友军进命中集合、参与均摊、被标记
 *   [5] 造错自证：过滤退回 enemy → 友军消失
 *
 * 运行：node --test scripts/sweep-merge-runtime.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.resolve(__dirname, '../services/combat-service/src/services/combatCore');
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');

const _warn = console.warn;
console.warn = () => {};
const SkillExecutor = require(path.join(CORE, 'skillExecutor.cjs'));
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
console.warn = _warn;

const DICE = { roll: 4, isSuccess: true, diceType: 6 };

function quiet(fn) {
  const w = console.warn; const l = console.log;
  console.warn = () => {}; console.log = () => {};
  try { return fn(); } finally { console.warn = w; console.log = l; }
}

const mk = (id, q, r, faction = 'maxion', extra = {}) => ({
  id, unit_id: id, q, r, hp: 40, mobility: 0, melee: 10, ranged: 10, attack: 10,
  defense: 0, size: 'medium', statusEffects: [], skills: [], faction, _meta: {}, ...extra,
});

/**
 * M58 起扫射是**真扇形**（sector，沿轴 2 → 8 格，射程 2），不再是 map_cannon 的正右三格直线。
 * 施法者放 (5,5)，主目标放正右邻格 (6,5) → 方向自动量化为 1（正右），扇形覆盖
 * 右上 / 正右 / 右下三方共 8 格。环 1 的三格恰是 (6,5) 正右、(5,4) 右上、(5,6) 右下，
 * 用例把目标放在这三格上，命中数可控、算术可手算。
 */
function sweepAt(positions, { ufPatch = null } = {}) {
  return quiet(() => {
    const exec = new SkillExecutor();
    const base = exec._getUniversalFields('sweep');
    assert.ok(base, '扫射（sweep）取不到通用字段');
    const uf = ufPatch ? ufPatch(Object.assign({}, base)) : base;
    const caster = mk('caster', 5, 5, 'earth');
    const units = positions.map((p, i) => mk(p.id || `t${i + 1}`, p.q, p.r, p.faction || 'maxion', p.extra || {}));
    const ctx = {
      allUnits: [caster, ...units],
      map: { width: 20, height: 20 },
      terrainMap: {},
    };
    const res = exec._executeAreaSkill('sweep', caster, units[0], uf, cfg.skills.sweep, DICE, 0, 0, ctx);
    return { exec, uf, res, caster, units };
  });
}

test('[1] 配置层：无骰表、子词条已退场、均摊走攻击通道', () => {
  const s = cfg.skills.sweep;
  assert.equal(s.roll, undefined, '扫射已按文档 4.1 取消掷骰，roll 必须不存在');
  assert.equal(s.__segment_model__, undefined, '不再走分段模型');
  assert.equal(s.aoe_split && s.aoe_split.base, 'attack', '均摊要作用在攻击力上（完整伤害通道）');
  assert.equal(s.aoe_split && s.aoe_split.rounding, 'ceil', '文档 4.1：向上取整');
  assert.equal(s.skip_mobility, true, '文档 4.1：不做机动值判定');
  assert.equal(s.aoe_target_filter, 'all', '文档 4.1：友军同样作为目标');
  assert.equal(s.no_roll_mult, true, '不掷骰就不该吃骰点倍率');
  assert.equal(s.ap_cost, 0, '文档 4.1 代价「无」→ 0 AP（随武器攻击触发，不另收费）');
  // ★ M58：真扇形落库 + 射程同批收 2（《词条设计》4.1「扇形 2 格」）
  assert.equal(s.aoe_mode, 'sector', '扫射形状必须是内核 sector（真扇形），不是 map_cannon 的正右单组');
  assert.equal(s.aoe_sector && s.aoe_sector.length, 2, '沿轴长度 2 → 8 格（环 3 + 环 5）');
  assert.equal(s.map_cannon, undefined, '旧 map_cannon（right 单组）必须删除，不得留作兜底');
  assert.equal(s.bonus_range, -1, 'ranged 基准 3 + (−1) = 射程 2，与形状同批改');
  assert.equal(s.min_range, 1);

  for (const k of ['sweep_precise', 'sweep_area']) {
    assert.equal(cfg.skills[k], undefined, `${k} 应已退场`);
    const snap = (cfg._meta.retired_skills || []).find((r) => r.key === k);
    assert.ok(snap && snap.snapshot, `${k} 退场必须留快照（可回退）`);
    assert.equal(snap.retired_by, 'M57');
  }
});

test('[2] 行为：扇形环 1 三格命中 3 个单位，均摊 6÷3=2', () => {
  const { res } = sweepAt([
    { id: 'n1', q: 6, r: 5 },   // 正右（= 方向 1）
    { id: 'n2', q: 5, r: 4 },   // 右上（方向 6，扇式边界射线）
    { id: 'n3', q: 5, r: 6 },   // 右下（方向 2，扇式边界射线）
  ]);
  assert.ok(res.triggered, '扫射应成功触发');
  assert.deepEqual(res.targets.map((t) => t.unitId), ['n1', 'n2', 'n3'], `三个正右目标都应命中`);
  assert.deepEqual(res.targets.map((t) => t.finalDamage), [2, 2, 2], `6÷3 向上取整应为 2`);
  assert.equal(res.split_share, 2, '份额应下发到结果');
  assert.match(String(res.message), /各受 2 点均摊伤害/, `战报应说明均摊，实际：${res.message}`);
});

test('[3] 跳过机动差：守方机动远高时伤害不塌；关掉开关必须塌（防恒真）', () => {
  const fast = [{ id: 'runner', q: 6, r: 5, extra: { mobility: 12 } }];
  const on = sweepAt(fast);
  // 单目标 → 均摊池 6 全额
  assert.equal(on.res.targets[0].finalDamage, 6, `跳过机动差后应吃全额 6，实际 ${on.res.targets[0].finalDamage}`);

  // 反证要打在下层管道：范围结算内部会把 skip_mobility 强制置真（均摊语义固定），
  // 所以从 ufPatch 关它是关不掉的。直接用同一个伤害值跑 _executeAttackSkill 做对照。
  const pair = quiet(() => {
    const exec = new SkillExecutor();
    const uf = {
      base_damage: 6, attack_stat: 'ranged', damage_kind: 'kinetic',
      effects: [], label: 'sweep-mob-probe', no_roll_mult: true, success_bonus_damage: 0, maxRange: 9,
    };
    const shoot = (extra) => exec._executeAttackSkill(
      'sweep_probe', mk('slow', 5, 5, 'earth'), mk('fast', 6, 5, 'maxion', { mobility: 12 }),
      Object.assign({}, uf, extra), {}, DICE, 0, 0, {},
    ).final_damage;
    return { on: shoot({ skip_mobility: true }), off: shoot({}) };
  });
  assert.equal(pair.on, 6, '开关打开时应与均摊值一致（6）');
  assert.ok(pair.off < 6, `关掉 skip_mobility 后机动差必须生效（应 <6），实际 ${pair.off} —— 否则本断言恒真`);

  const formula = on.res.targets[0].damageFormula || [];
  const mob = formula.find((f) => f.label === '机动差修正');
  assert.ok(mob && mob.value === 0, '公式明细里机动差应为 0');
  assert.match(String(mob.desc), /跳过机动差/, '公式明细需说明「跳过机动差」');
});

test('[4] 友伤：友军进命中集合、参与均摊、被标记', () => {
  const { res } = sweepAt([
    { id: 'e1', q: 6, r: 5, faction: 'maxion' },
    { id: 'a1', q: 5, r: 6, faction: 'earth' },
    { id: 'e2', q: 5, r: 4, faction: 'maxion' },
  ]);
  assert.deepEqual(res.targets.map((t) => t.unitId), ['e1', 'a1', 'e2'], '友军必须进命中集合');
  assert.deepEqual(res.targets.map((t) => t.friendly), [false, true, false], '友军要被标记');
  assert.equal(res.friendly_hit_count, 1, '结果要能数出友军数量');
  assert.match(String(res.message), /含 1 个友军/, `战报要写明友军，实际：${res.message}`);
  assert.deepEqual(res.targets.map((t) => t.finalDamage), [2, 2, 2], '友军同样参与均摊（分母含它）');
});

test('[5] 造错自证：过滤退回 enemy → 友军消失、分母变小', () => {
  const { res } = sweepAt([
    { id: 'e1', q: 6, r: 5, faction: 'maxion' },
    { id: 'a1', q: 5, r: 6, faction: 'earth' },
    { id: 'e2', q: 5, r: 4, faction: 'maxion' },
  ], { ufPatch: (uf) => Object.assign(uf, { aoe_target_filter: 'enemy' }) });

  assert.deepEqual(res.targets.map((t) => t.unitId), ['e1', 'e2'], 'enemy 过滤下友军不该出现');
  // 2 个目标 → 6÷2=3，证明分母确实跟着变（不是恒 2）
  assert.deepEqual(res.targets.map((t) => t.finalDamage), [3, 3], '分母从 3 变 2，份额应 2→3');
});
