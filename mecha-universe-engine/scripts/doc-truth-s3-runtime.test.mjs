#!/usr/bin/env node
/**
 * doc-truth-s3-runtime.test.mjs — 投掷 / 专注「按文档改造」之后的真实结算行为验收（M50）
 * ------------------------------------------------------------------
 * 前一道门禁（skill-archive-lossless.test.mjs [5]）只验**配置层**是否落在
 * 《词条设计-2026-12-07》4.2 / 6.4 的真值上。本门禁补的是另一半：
 * 配置真了，**跑起来真的会按文档结算**吗？
 *
 * 三条断言（全部经真实 SkillExecutor，不手写期望值）：
 *   [1] 专注施放后，施法者身上应出现 1 条输出侧增伤状态（+5），且来自真实配置
 *   [2] 紧接着一次远程攻击：伤害 = 基线 + 5，**不是 +10**
 *       （这是「配置改了、旧骰点通道还在偷偷加一遍」的双发体检）
 *   [3] 投掷命中 3 个目标：每个目标各挂 1 条「下次受伤 +5」，且**不再产生机动减益**
 *       （文档 4.2 删掉了 4-6「移动值 -5」分支）
 *   [4] 每条断言配造错自证，防止门禁恒真
 *
 * 运行：node --test scripts/doc-truth-s3-runtime.test.mjs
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
console.warn = () => {}; // 装载期防御校验告警与本测试无关
const SkillExecutor = require(path.join(CORE, 'skillExecutor.cjs'));
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
console.warn = _warn;

const DICE_NONE = { roll: 0, isSuccess: false, diceType: 6 };

function mkUnit(id, q = 0, r = 0) {
  return {
    id, unit_id: id, q, r, hp: 30, mobility: 0,
    melee: 10, ranged: 10, attack: 10, defense: 0, size: 'medium',
    statusEffects: [], skills: [], _meta: {},
  };
}

/** 静音执行（SkillExecutor 构造期会读盘并打印大量告警） */
function quiet(fn) {
  const w = console.warn;
  console.warn = () => {};
  try { return fn(); } finally { console.warn = w; }
}

/** 用真实配置施放一次「专注」（buff 路径，与线上同一个 _executeBuffSkill） */
function castFocus(caster, patchUf = null) {
  return quiet(() => {
    const exec = new SkillExecutor();
    const uf = exec._getUniversalFields('focused_fire');
    assert.ok(uf, '专注（focused_fire）取不到通用字段');
    const useUf = patchUf ? Object.assign({}, uf, patchUf(uf)) : uf;
    return {
      exec,
      uf: useUf,
      result: exec._executeBuffSkill('focused_fire', caster, caster, useUf, cfg.skills.focused_fire, DICE_NONE, {}),
    };
  });
}

/** 一次无骰点抖动的远程攻击（no_roll_mult 关掉倍率，伤害可逐值断言） */
function shootRanged(exec, attacker, defender) {
  const uf = {
    base_damage: 10, attack_stat: 'ranged', damage_kind: 'kinetic',
    effects: [], label: 'doc-truth-probe', no_roll_mult: true,
    success_bonus_damage: 0, maxRange: 9,
  };
  return quiet(() => exec._executeAttackSkill('doc_probe', attacker, defender, uf, {}, { roll: 4 }, 0, 0, {}));
}

const declsOf = (unit, anchor) => (unit.statusEffects || []).filter((s) => s && s.applies_on === anchor);

test('[1] 专注施放后施法者获得 1 条输出侧增伤（+5），数值来自真实配置', () => {
  const caster = mkUnit('focus_caster');
  castFocus(caster);
  const dd = declsOf(caster, 'damage_dealt');
  assert.equal(dd.length, 1, `专注应只挂 1 条输出侧状态，实际 ${dd.length} 条`);
  assert.equal(Number(dd[0].value), 5, '专注的加伤应为 +5（文档 6.4 已取消 +3/+5 随机）');
  // 方向字段在实例上叫 action_type（buildStatusInstance 把 uf.modifier 写进 action_type）
  assert.equal(String(dd[0].action_type || ''), 'damage_bonus', '专注是加伤（damage_bonus），不是减伤');

  // 造错自证：方向被写反 → 必须挂到错锚点、本断言必须挂
  const c2 = mkUnit('focus_broken');
  castFocus(c2, () => ({ applies_on: 'damage_taken' }));
  assert.equal(declsOf(c2, 'damage_dealt').length, 0, '方向被写反时不该再出现 damage_dealt 状态（防断言恒真）');
  assert.equal(declsOf(c2, 'damage_taken').length, 1, '写反后应挂在受伤侧，证明上面的 0 不是「什么都没挂」');
});

test('[2] 施放专注后一次攻击：伤害 = 基线 + 5，不是 +10（旧骰点通道不得重复加伤）', () => {
  const caster = mkUnit('focus_atk');
  const { exec, result } = castFocus(caster);
  assert.ok(result.triggered, '专注施放应成功触发');

  const base = shootRanged(exec, mkUnit('clean_atk'), mkUnit('clean_def'));
  const buffed = shootRanged(exec, caster, mkUnit('clean_def2'));
  assert.equal(base.final_damage, 10, `无状态基线应为 10，实际 ${base.final_damage}`);
  assert.equal(
    buffed.final_damage, 15,
    `专注应只加 5（=15），实际 ${buffed.final_damage}；若为 20 说明旧骰点通道与状态通道各算了一遍`
  );
  assert.ok(
    (buffed.triggered_status || []).some((id) => String(id).includes('focused_fire') || String(id).includes('focus')),
    '专注的状态必须进入 triggered_status，否则层数不会扣'
  );
});

test('[3] 投掷命中 3 个目标：各挂 1 条「下次受伤 +5」，不再有机动减益', () => {
  const out = quiet(() => {
    const exec = new SkillExecutor();
    const uf = exec._getUniversalFields('throw');
    assert.ok(uf, '投掷（throw）取不到通用字段');
    const targets = [mkUnit('t1', 1, 0), mkUnit('t2', 0, 1), mkUnit('t3', -1, 1)];
    return { uf, targets, res: exec._applyDebuffToAoeTargets('throw', mkUnit('thrower'), uf, cfg.skills.throw, DICE_NONE, targets) };
  });

  assert.equal(out.res.length, 3, `投掷应命中 3 个目标，实际 ${out.res.length}`);
  for (const t of out.targets) {
    const dt = declsOf(t, 'damage_taken');
    assert.equal(dt.length, 1, `${t.id} 应挂 1 条受伤侧状态，实际 ${dt.length}`);
    assert.equal(Number(dt[0].value), 5, `${t.id} 的易伤应为 +5`);
    assert.equal(String(dt[0].action_type || ''), 'vulnerability', `${t.id} 不能变成减伤（方向被写反）`);
    assert.equal(declsOf(t, 'mobility').length, 0, `${t.id} 不该再有「机动 -5」—— 文档 4.2 已删除该分支`);
  }

  // 造错自证：把 4-6 旧分支塞回效果栈 → 目标必须拿到机动减益
  //   注意：生产路径读的是 uf.effects（不是 cfg.effects），故造错也要打在 uf 上
  const out2 = quiet(() => {
    const exec = new SkillExecutor();
    const base = exec._getUniversalFields('throw');
    const uf = Object.assign({}, base, {
      effects: [...(base.effects || []), {
        _id: 'ef_legacy_mobility', type: 'status', polarity: 'debuff',
        applies_on: 'mobility', modifier: 'mobility_debuff', value: -5, duration: 1, target: 'target',
      }],
    });
    const targets = [mkUnit('x1', 1, 0)];
    return { targets, res: exec._applyDebuffToAoeTargets('throw', mkUnit('thrower2'), uf, cfg.skills.throw, DICE_NONE, targets) };
  });
  assert.equal(
    declsOf(out2.targets[0], 'mobility').length, 1,
    '旧分支被塞回来时必须真的生效（否则本断言恒真、验不出回归）'
  );
});

test('[4] 配置层已无骰表：两条词条都不再走分段模型', () => {
  for (const k of ['throw', 'focused_fire']) {
    assert.equal(cfg.skills[k].roll, undefined, `${k} 已按文档取消掷骰，roll 必须不存在`);
  }
});

test('[5] 真实状态实例的加/减伤方向（D17 在实盘实例上必须成立）', () => {
  const base = quiet(() => {
    const exec = new SkillExecutor();
    const uf = { base_damage: 10, attack_stat: 'ranged', damage_kind: 'kinetic', effects: [], label: 'dir-probe', no_roll_mult: true, success_bonus_damage: 0, maxRange: 9 };
    const shoot = (atk, def) => exec._executeAttackSkill('dir_probe', atk, def, uf, {}, { roll: 4 }, 0, 0, {});
    const inst = (k) => {
      const Buff = require(path.join(CORE, 'buffManager.cjs'));
      return Buff.buildStatusInstance(k, exec._getUniversalFields(k));
    };
    const clean = shoot(mkUnit('a0'), mkUnit('d0')).final_damage;
    const defWith = (k) => { const d = mkUnit('dd'); d.statusEffects.push(inst(k)); return shoot(mkUnit('aa'), d).final_damage; };
    const atkWith = (k) => { const a = mkUnit('aa'); a.statusEffects.push(inst(k)); return shoot(a, mkUnit('dd')).final_damage; };
    return { clean, guard: defWith('守护'), resist: defWith('抗性'), assist: atkWith('助攻') };
  });

  assert.equal(base.clean, 10, '基线应为 10');
  // ★ M51：文档 5.2 把守护改为「五回合 -3」，故基线 10 → 7（原为 -5 → 5）
  assert.equal(base.guard, 7, `守护（damage_reduction 3）应减到 7，实际 ${base.guard} —— 若为 13 说明开守护反而更疼`);
  assert.equal(base.resist, 8, `抗性（damage_reduction 2）应减到 8，实际 ${base.resist}`);
  assert.equal(base.assist, 13, `助攻（damage_bonus 3）应加到 13，实际 ${base.assist}`);

  // 造错自证：抹掉方向线索（modifier 与 action_type 都清掉）→ 守护必须退回「反而更疼」
  const broken = quiet(() => {
    const exec = new SkillExecutor();
    const Buff = require(path.join(CORE, 'buffManager.cjs'));
    const uf = { base_damage: 10, attack_stat: 'ranged', damage_kind: 'kinetic', effects: [], label: 'dir-probe2', no_roll_mult: true, success_bonus_damage: 0, maxRange: 9 };
    const s = Buff.buildStatusInstance('守护', exec._getUniversalFields('守护'));
    delete s.action_type;
    const d = mkUnit('dd2'); d.statusEffects.push(s);
    return exec._executeAttackSkill('dir_probe2', mkUnit('aa2'), d, uf, {}, { roll: 4 }, 0, 0, {}).final_damage;
  });
  assert.equal(broken, 13, '方向线索被抹掉时必须退回正向（证明 7 不是恒真）');
});
