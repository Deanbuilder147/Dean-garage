#!/usr/bin/env node
/**
 * throw-share-runtime.test.mjs — 投掷「均摊伤害」真实结算验收（M54）
 * ------------------------------------------------------------------
 * 配置层门禁已验「投掷不再有骰表、只剩一条易伤」（M50）。本门禁补的是另一半：
 * 文档 4.2 要求的**伤害那一半**（对命中区域内均摊伤害、不做机动值判定）到底跑不跑。
 *
 * 背景：改造前 `_applyDebuffToAoeTargets` 恒写 `finalDamage: 0`，
 *   投掷实际是「纯减益技」—— 配置写着均摊伤害，代码一分伤害都不给。
 *
 * 断言（全部经真实 SkillExecutor，不手写期望值）：
 *   [1] 命中 3 个 → 每人 ceil(5/3)=2（向上取整），且每个仍各挂 1 条「下次受伤 +5」
 *   [2] 命中 1 个 → 全额 5
 *   [3] 命中 6 个 → ceil(5/6)=1（最小 1，不会取整成 0）
 *   [4] 跳过机动差：守方机动远高于攻方时伤害不塌（关掉 skip_mobility 必须塌 → 防恒真）
 *   [5] 伤害与易伤两条通道互不吞噬：被打过的目标再挨一发，伤害 +5
 *   [6] 造错自证：抽掉 aoe_split → 伤害必须回落到 0
 *
 * 运行：node --test scripts/throw-share-runtime.test.mjs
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

const DICE_NONE = { roll: 0, isSuccess: false, diceType: 6 };

function mkUnit(id, q = 0, r = 0, extra = {}) {
  return {
    id, unit_id: id, q, r, hp: 30, mobility: 0,
    melee: 10, ranged: 10, attack: 10, defense: 0, size: 'medium',
    // M56 起 friendliness 有语义，默认统一定成敌方阵营，避免 undefined===undefined 把所有人判成友军
    faction: 'maxion',
    statusEffects: [], skills: [], _meta: {}, ...extra,
  };
}

function quiet(fn) {
  const w = console.warn;
  const l = console.log;
  console.warn = () => {};
  console.log = () => {};
  try { return fn(); } finally { console.warn = w; console.log = l; }
}

/** 直接打投掷的范围结算层（均摊逻辑就住在这里），目标集合显式给出 */
function throwAt(targets, { ufPatch = null, caster = null } = {}) {
  return quiet(() => {
    const exec = new SkillExecutor();
    const base = exec._getUniversalFields('throw');
    assert.ok(base, '投掷（throw）取不到通用字段');
    const uf = ufPatch ? ufPatch(base) : base;
    const res = exec._applyDebuffToAoeTargets('throw', caster || mkUnit('thrower', 0, 0, { faction: 'earth' }), uf, cfg.skills.throw, DICE_NONE, targets, {});
    return { exec, uf, res };
  });
}

const dmgOf = (res) => res.map((t) => t.finalDamage);
const declsOf = (unit, anchor) => (unit.statusEffects || []).filter((s) => s && s.applies_on === anchor);

test('[1] 命中 3 个：每人向上取整 2 点，且各挂 1 条「下次受伤 +5」', () => {
  const targets = [mkUnit('t1', 1, 0), mkUnit('t2', 0, 1), mkUnit('t3', -1, 1)];
  const { uf, res } = throwAt(targets);

  assert.equal(uf.base_damage, 5, '伤害池应取配置既有 base_damage=5');
  assert.deepEqual(dmgOf(res), [2, 2, 2], `5÷3 向上取整应为 2，实际 ${JSON.stringify(dmgOf(res))}`);
  assert.equal(res[0].split_share, 2, '每人份额应下发');
  assert.equal(res[0].split_pool, 5, '伤害池应下发');

  for (const t of targets) {
    const dt = declsOf(t, 'damage_taken');
    assert.equal(dt.length, 1, `${t.id} 应仍挂 1 条易伤（伤害通道不得吞掉状态通道）`);
    assert.equal(Number(dt[0].value), 5, `${t.id} 的易伤仍为 +5`);
    assert.equal(declsOf(t, 'mobility').length, 0, `${t.id} 不该有「机动 -5」——文档 4.2 已删除该分支`);
  }
});

test('[2] 命中 1 个：全额 5（文档「命中 1 个单位时全额」）', () => {
  const { res } = throwAt([mkUnit('solo', 1, 0)]);
  assert.deepEqual(dmgOf(res), [5], `单个目标应吃全额 5，实际 ${JSON.stringify(dmgOf(res))}`);
});

test('[3] 命中 6 个：向下取整会变 0，向上取整取最小 1', () => {
  const targets = Array.from({ length: 6 }, (_, i) => mkUnit(`m${i}`, i, 0));
  const { res } = throwAt(targets);
  assert.deepEqual(dmgOf(res), [1, 1, 1, 1, 1, 1], `5÷6 应向上取整到 1（最小 1），实际 ${JSON.stringify(dmgOf(res))}`);
});

test('[4] 跳过机动差：守方机动远高于攻方，伤害不塌；关掉开关必须塌（防恒真）', () => {
  // 攻方机动 0、守方机动 10 → 若不跳过，机动差 -10 会把全额 5 压成负数
  const slow = mkUnit('missile_bait', 1, 0, { mobility: 10 });
  const skipOn = throwAt([slow]).res[0].finalDamage;
  assert.equal(skipOn, 5, `跳过机动差后应为全额 5，实际 ${skipOn}`);

  // 同一发伤害在「不跳过」时必须塌 —— 直接对照 _executeAttackSkill，证明这个开关真的在起作用
  const pair = quiet(() => {
    const exec = new SkillExecutor();
    const uf = {
      base_damage: 5, attack_stat: 'ranged', damage_kind: 'kinetic',
      effects: [], label: 'mob-probe', no_roll_mult: true, success_bonus_damage: 0, maxRange: 9,
    };
    const shoot = (extra) => exec._executeAttackSkill(
      'mob_probe', mkUnit('slowpoke', 0, 0, { mobility: 0 }), mkUnit('runner', 1, 0, { mobility: 10 }),
      Object.assign({}, uf, extra), {}, { roll: 4 }, 0, 0, {},
    ).final_damage;
    return { on: shoot({ skip_mobility: true }), off: shoot({}) };
  });
  assert.equal(pair.on, 5, '开关打开时应与均摊值一致（5）');
  assert.ok(pair.off < 5, `开关关掉后机动差必须生效（应 <5），实际 ${pair.off} —— 否则本断言恒真`);

  // 公式明细也要如实标注，前端不能看到「机动差 0」却不知为何
  const formula = throwAt([mkUnit('probe', 1, 0, { mobility: 5 })]).res[0].damageFormula || [];
  const mob = formula.find((f) => f.label === '机动差修正');
  assert.ok(mob && mob.value === 0, '公式明细里机动差修正应为 0');
  assert.match(String(mob.desc), /跳过机动差/, '公式明细需说明「跳过机动差」');
});

test('[5] 伤害通道与易伤通道互不吞噬：被打过再挨一发，多吃 5', () => {
  const victim = mkUnit('v', 1, 0);
  const { exec } = throwAt([victim]);
  assert.equal(declsOf(victim, 'damage_taken').length, 1, '先被投掷应挂上易伤');

  const probeUf = {
    base_damage: 10, attack_stat: 'ranged', damage_kind: 'kinetic',
    effects: [], label: 'share-probe', no_roll_mult: true, success_bonus_damage: 0, maxRange: 9,
  };
  const shoot = (def) => quiet(() => exec._executeAttackSkill('share_probe', mkUnit('shooter'), def, probeUf, {}, { roll: 4 }, 0, 0, {})).final_damage;
  assert.equal(shoot(mkUnit('clean')), 10, '无状态基线 10');
  assert.equal(shoot(victim), 15, '易伤 +5 必须生效（=15），说明伤害没有把状态通道挤掉');
});

test('[6] 造错自证：抽掉 aoe_split → 伤害回落到 0（证明 2 不是恒真）', () => {
  const targets = [mkUnit('z1', 1, 0), mkUnit('z2', 0, 1), mkUnit('z3', -1, 1)];
  const { res } = throwAt(targets, { ufPatch: (base) => Object.assign({}, base, { aoe_split: null }) });
  assert.deepEqual(dmgOf(res), [0, 0, 0], '没有 aoe_split 时不应凭空产生伤害');
  assert.equal(declsOf(targets[0], 'damage_taken').length, 1, '但没有 aoe_split 时易伤仍要挂（减益是 4.2 的另一半）');
});

test('[7] 端到端：落点周围 1 格全命中，且落点那格必须在覆盖里（aoe.center 不得偏移）', () => {
  const out = quiet(() => {
    const exec = new SkillExecutor();
    const uf = exec._getUniversalFields('throw');
    const mk = (id, q, r, faction) => Object.assign(mkUnit(id, q, r), { faction });
    const caster = mk('caster', 5, 5, 'p1');
    const landing = mk('landing', 10, 10, 'p2');
    const around = [mk('n1', 11, 10, 'p2'), mk('n2', 10, 11, 'p2'), mk('n3', 9, 10, 'p2')];
    const ctx = { allUnits: [caster, landing, ...around], targetCoord: { q: 10, r: 10 }, map: { width: 20, height: 20 } };
    const res = exec._executeDebuffSkill('throw', caster, landing, uf, cfg.skills.throw, DICE_NONE, ctx);
    return { uf, res };
  });

  // 画布中心是 (9,9)，落点相对偏移必须为 0，否则覆盖形状整体错一格
  assert.deepEqual(out.uf.aoe_center, { q: 0, r: 0 }, '投掷的落点偏移必须为 0（aoe.center 写画布中心 9,9）');
  const hitIds = out.res.targets.map((t) => t.unitId).sort();
  assert.deepEqual(hitIds, ['landing', 'n1', 'n2', 'n3'], `落点及其 3 个邻格都应命中，实际 ${hitIds}`);
  assert.deepEqual(dmgOf(out.res.targets), [2, 2, 2, 2], '4 个命中 → 5÷4 向上取整 2');
  assert.equal(out.res.final_damage, 8, '汇总应为 8（每人 2）');

  // 造错自证：把配置里的落点中心改回旧的绝对格 {8,8}（偏移 -1,-1）→ 落点格必须掉出覆盖
  //   注意形状由内核 enumerateSkillHitCells 读 **cfg.aoe** 决定，uf.aoe_center 只兜底，
  //   所以造错要打在 cfg 上（打在 uf 上验不出东西，这正是这条自证第一次红掉的原因）。
  const broken = quiet(() => {
    const exec = new SkillExecutor();
    const uf = exec._getUniversalFields('throw');
    const badCfg = Object.assign({}, cfg.skills.throw, { aoe: { center: { q: 8, r: 8 }, spread: 1 } });
    const mk = (id, q, r, faction) => Object.assign(mkUnit(id, q, r), { faction });
    const landing = mk('landing2', 10, 10, 'p2');
    const ctx = {
      allUnits: [mk('c2', 5, 5, 'p1'), landing, mk('m1', 11, 10, 'p2')],
      targetCoord: { q: 10, r: 10 }, map: { width: 20, height: 20 },
    };
    const res = exec._executeDebuffSkill('throw', mk('c2b', 5, 5, 'p1'), landing, uf, badCfg, DICE_NONE, ctx);
    return res.targets.map((t) => t.unitId);
  });
  assert.ok(!broken.includes('landing2'), '偏移 -1,-1 时落点格必须掉出覆盖（否则本断言恒真）');
});

test('[8] 友伤开启（M56）：友军进命中集合、参与均摊、照样挂易伤', () => {
  const enemies = [mkUnit('e1', 1, 0), mkUnit('e2', 0, 1), mkUnit('e3', -1, 1)];
  const ally = mkUnit('a1', 1, 1, { faction: 'earth' });
  const { res } = throwAt([...enemies, ally]);

  assert.equal(res.length, 4, `应命中 4 个目标（3 敌 + 1 友），实际 ${res.length}`);
  assert.deepEqual(dmgOf(res), [2, 2, 2, 2], `5÷4 向上取整应为 2，实际 ${JSON.stringify(dmgOf(res))}`);
  assert.deepEqual(res.map((t) => t.friendly), [false, false, false, true], '友军必须被标记成 friendly');

  // 文档 4.2：「下次受伤 +5」对友军同样生效
  const dt = declsOf(ally, 'damage_taken');
  assert.equal(dt.length, 1, '友军也必须挂 1 条易伤');
  assert.equal(Number(dt[0].value), 5, '友军的易伤同样是 +5');

  // 造错自证：把过滤退回 enemy → 友军必须掉出集合
  //   注意过滤发生在上一层的 _resolveDebuffAoeTargets（_applyDebuffToAoeTargets 收到的已是命中集合），
  //   所以自证要打在上游，否则验的是空气。
  const strict = quiet(() => {
    const exec = new SkillExecutor();
    const uf = Object.assign({}, exec._getUniversalFields('throw'), { aoe_target_filter: 'enemy' });
    const caster = mkUnit('c', 5, 5, { faction: 'earth' });
    const enemy = mkUnit('x1', 10, 10);
    const ally = mkUnit('x2', 11, 10, { faction: 'earth' });
    const ctx = { allUnits: [caster, enemy, ally], targetCoord: { q: 10, r: 10 }, map: { width: 20, height: 20 } };
    return exec._resolveDebuffAoeTargets('throw', caster, enemy, uf, cfg.skills.throw, 1, ctx).targets.map((t) => t.id);
  });
  assert.deepEqual(strict, ['x1'], '过滤退回 enemy 时友军不该进集合（否则本断言恒真）');
});

test('[9] 端到端：战报要把「含几个友军」说出来', () => {
  const out = quiet(() => {
    const exec = new SkillExecutor();
    const uf = exec._getUniversalFields('throw');
    assert.equal(uf.aoe_target_filter, 'all', '投掷的友伤开关必须开着（M56）');
    const caster = mkUnit('caster', 5, 5, { faction: 'earth' });
    const enemy = mkUnit('landing', 10, 10, { faction: 'maxion' });
    const ally = mkUnit('buddy', 11, 10, { faction: 'earth' });
    const ctx = { allUnits: [caster, enemy, ally], targetCoord: { q: 10, r: 10 }, map: { width: 20, height: 20 } };
    const res = exec._executeDebuffSkill('throw', caster, enemy, uf, cfg.skills.throw, DICE_NONE, ctx);
    return { res, enemy, ally };
  });

  const ids = out.res.targets.map((t) => t.unitId).sort();
  assert.deepEqual(ids, ['buddy', 'landing'], `落点与邻格友军都应命中，实际 ${ids}`);
  assert.equal(out.res.friendly_hit_count, 1, '战报要能数出友军数量');
  assert.match(String(out.res.message), /含 1 个友军/, `战报必须写明含友军，实际：${out.res.message}`);
  assert.ok(
    (out.res.log || []).some((l) => String(l).includes('含友军 1')),
    '日志也要标明友军数',
  );
  // 友军挨完这一下，身上必须真的有易伤
  assert.equal(declsOf(out.ally, 'damage_taken').length, 1, '友军必须真的被挂上易伤');
});
