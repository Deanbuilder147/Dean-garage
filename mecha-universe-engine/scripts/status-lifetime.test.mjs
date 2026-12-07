#!/usr/bin/env node
/**
 * status-lifetime.test.mjs — 状态「寿命」口径门禁（M51）
 * ------------------------------------------------------------------
 * 由来：`triggered_status` 早就在收集、`BuffManager.consumeStatus` 早就实现，
 * 但生产**零调用点** —— 「用后即消」「每次消耗 1 次计数」全部空转：
 * 投掷的易伤挂上去永不消失、阻碍的 3 次永远用不完、专注的 +5 会一直续着。
 *
 * 这条门禁锁两件事：
 *   ① **配置层**：每条状态声明的寿命必须与《词条设计-2026-12-07》一致
 *      （助攻 5 回合 / 守护 −3 且 5 回合 / 阻碍 3 次 + 5 回合 / 投掷·专注 一次）
 *   ② **行为层**：寿命真的会走完 —— 用后即消打完就掉、次数制扣满就掉、回合窗到期就掉
 *
 * 没有 ② 的话，① 全绿也只是「字段写对了但没人读」，正是这次踩的坑。
 *
 * 运行：node --test scripts/status-lifetime.test.mjs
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
const BuffManager = require(path.join(CORE, 'buffManager.cjs'));
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
console.warn = _warn;

const quiet = (fn) => {
  const w = console.warn;
  console.warn = () => {};
  try { return fn(); } finally { console.warn = w; }
};

const mkUnit = (id) => ({
  id, unit_id: id, q: 0, r: 0, hp: 60, mobility: 0,
  melee: 10, ranged: 10, attack: 10, defense: 0, size: 'medium',
  statusEffects: [], skills: [], _meta: {},
});

function instanceOf(key) {
  return quiet(() => {
    const exec = new SkillExecutor();
    return BuffManager.buildStatusInstance(key, exec._getUniversalFields(key));
  });
}

/**
 * 文档真值表。新增任何 applies_on 状态都必须登记在这里，
 * 否则 [0] 的封闭性断言会红 —— 逼着后来人先想清楚「这条活多久」。
 */
const LIFETIME = Object.freeze({
  '助攻': { mode: 'duration', duration: 5, why: '文档 5.1「持续 5 回合后自动移除」' },
  '守护': { mode: 'duration', duration: 5, value: 3, why: '文档 5.2「五回合 -3」（原为三次 -5）' },
  '阻碍': { mode: 'counter', count: 3, expires: 5, why: '文档 5.3「满 3 次或 5 回合到期，先到先失效」' },
  'throw': { mode: 'counter', count: 1, why: '文档 4.2「用后即消」' },
  'focused_fire': { mode: 'counter', count: 1, why: '文档 6.4「仅作用于下一次攻击，用后消除」' },
});

/**
 * 待退场清单：文档已判定「不再是词条」，但清退会牵动条目数与运行库引用，另立批次。
 * 显式登记而不是静默豁免 —— 这样「它该走」这件事始终留在门禁上可追溯。
 */
const DEFERRED_RETIRE = Object.freeze({
  '抗性': '文档 7.4「抗性（已并入核心，不再作为词条）」：应清退，届时条目数 34 → 33',
});

test('[0] 封闭性：凡是声明了 applies_on 的词条都必须登记寿命口径', () => {
  const declared = [];
  for (const [k, s] of Object.entries(cfg.skills)) {
    if (s && typeof s.applies_on === 'string' && s.applies_on) declared.push(k);
    for (const e of (s && s.effects) || []) if (e && e.applies_on) { declared.push(k); break; }
  }
  const uniq = [...new Set(declared)].sort();
  const registered = Object.keys(LIFETIME).sort();
  const retire = Object.keys(DEFERRED_RETIRE);
  for (const k of retire) {
    assert.ok(!registered.includes(k), `「${k}」同时出现在寿命表与待退场表，口径矛盾`);
  }
  assert.deepEqual(uniq, [...registered, ...retire].sort(),
    `声明状态锚点的词条必须与「寿命表 + 待退场表」一一对应。声明=${uniq.join(',')} 登记=${[...registered, ...retire].join(',')}`);
});

test('[1] 配置层：每条状态的寿命与文档一致', () => {
  for (const [key, want] of Object.entries(LIFETIME)) {
    const inst = instanceOf(key);
    assert.ok(inst, `「${key}」构造不出状态实例`);
    assert.equal(inst.consumption && inst.consumption.mode, want.mode,
      `「${key}」寿命模式应为 ${want.mode}（${want.why}）`);
    if (want.mode === 'duration') {
      assert.equal(inst.consumption.max, want.duration, `「${key}」应持续 ${want.duration} 回合（${want.why}）`);
    } else {
      assert.equal(inst.consumption.max, want.count, `「${key}」应为 ${want.count} 次（${want.why}）`);
    }
    if (want.expires != null) {
      assert.equal(inst.expires_after_turns, want.expires, `「${key}」应带 ${want.expires} 回合的到期窗（${want.why}）`);
    } else {
      assert.equal(inst.expires_after_turns, undefined, `「${key}」不该有回合窗（单约束）`);
    }
    if (want.value != null) {
      assert.equal(Number(inst.value), want.value, `「${key}」的数值应为 ${want.value}（${want.why}）`);
    }
  }
});

test('[2] 双约束不得与 duration 同时写（否则一回合扣两次）', () => {
  for (const [key, s] of Object.entries(cfg.skills)) {
    if (s && s.expires_after_turns != null && s.consumption && s.consumption.mode === 'duration') {
      assert.fail(`「${key}」同时写了 duration 与 expires_after_turns，会一回合递减两次`);
    }
  }
});

test('[3] 行为层·用后即消：专注只作用于下一次攻击', () => {
  const out = quiet(() => {
    const exec = new SkillExecutor();
    const atk = mkUnit('a');
    const uf = exec._getUniversalFields('focused_fire');
    exec._executeBuffSkill('focused_fire', atk, atk, uf, {}, { roll: 0, isSuccess: false, diceType: 6 }, {});
    const shoot = (def) => exec._executeAttackSkill('probe', atk, def, {
      base_damage: 10, attack_stat: 'ranged', damage_kind: 'kinetic', effects: [],
      label: 'probe', no_roll_mult: true, success_bonus_damage: 0, maxRange: 9,
    }, {}, { roll: 4 }, 0, 0, {}).final_damage;
    const first = shoot(mkUnit('d1'));
    const leftAfterFirst = atk.statusEffects.length;
    const second = shoot(mkUnit('d2'));
    return { first, second, leftAfterFirst };
  });

  assert.equal(out.first, 15, `专注应让第一击为 15，实际 ${out.first}`);
  assert.equal(out.leftAfterFirst, 0, '专注用掉后必须从身上移除（用后消除）');
  assert.equal(out.second, 10, `第二击应回到 10（状态已消），实际 ${out.second}`);
});

test('[4] 行为层·次数制：阻碍扣满 3 次即失效', () => {
  const left = quiet(() => {
    const exec = new SkillExecutor();
    const def = mkUnit('d');
    def.statusEffects.push(instanceOf('阻碍'));
    const shoot = (i) => exec._executeAttackSkill('probe', mkUnit('a' + i), def, {
      base_damage: 10, attack_stat: 'ranged', damage_kind: 'kinetic', effects: [],
      label: 'probe', no_roll_mult: true, success_bonus_damage: 0, maxRange: 9,
    }, {}, { roll: 4 }, 0, 0, {});
    const seq = [];
    for (let i = 1; i <= 4; i++) { shoot(i); seq.push(def.statusEffects.filter((s) => s.source === '阻碍').length); }
    return seq;
  });
  assert.deepEqual(left, [1, 1, 0, 0], `阻碍应在第 3 次后失效，实际序列 ${JSON.stringify(left)}`);
});

test('[5] 行为层·回合窗：阻碍 5 回合到期即失效（先到先失效的另一条出口）', () => {
  const seq = quiet(() => {
    const def = mkUnit('d');
    def.statusEffects.push(instanceOf('阻碍'));
    const s = [];
    for (let t = 1; t <= 6; t++) { BuffManager.tickStatus(def); s.push(def.statusEffects.filter((x) => x.source === '阻碍').length); }
    return s;
  });
  assert.deepEqual(seq, [1, 1, 1, 1, 0, 0], `阻碍应在第 5 回合到期消失，实际序列 ${JSON.stringify(seq)}`);
});

test('[6] 行为层·回合制：助攻/守护不参与次数扣减，只按回合走', () => {
  const out = quiet(() => {
    const exec = new SkillExecutor();
    const atk = mkUnit('a');
    for (const k of ['助攻', '守护']) {
      const uf = exec._getUniversalFields(k);
      exec._executeBuffSkill(k, atk, atk, uf, {}, { roll: 0, isSuccess: false, diceType: 6 }, {});
    }
    const before = atk.statusEffects.length;
    exec._executeAttackSkill('probe', atk, mkUnit('d'), {
      base_damage: 10, attack_stat: 'ranged', damage_kind: 'kinetic', effects: [],
      label: 'probe', no_roll_mult: true, success_bonus_damage: 0, maxRange: 9,
    }, {}, { roll: 4 }, 0, 0, {});
    const afterAttack = atk.statusEffects.length;
    for (let t = 0; t < 5; t++) BuffManager.tickStatus(atk);
    return { before, afterAttack, afterTicks: atk.statusEffects.length };
  });
  assert.equal(out.before, 2, '助攻 + 守护 应各挂 1 条状态');
  assert.equal(out.afterAttack, 2, '打一次不该扣掉回合制状态（否则 5 回合就白写了）');
  assert.equal(out.afterTicks, 0, '过 5 回合应全部到期');
});

test('[7] 造错自证：扣减必须只认 counter 模式', () => {
  const out = quiet(() => {
    const exec = new SkillExecutor();
    const u = mkUnit('u');
    const dur = instanceOf('助攻');           // duration 5
    u.statusEffects.push(dur);
    const fake = { id: 'fake_counter', applies_on: 'damage_dealt', action_type: 'damage_bonus', value: 1, consumption: { mode: 'counter', remaining: 1, max: 1 } };
    u.statusEffects.push(fake);
    exec._consumeTriggeredStatus(u, [dur, fake]);
    return u.statusEffects.map((s) => s.id);
  });
  assert.ok(!out.includes('fake_counter'), 'counter 状态必须被扣掉');
  assert.ok(out.includes(instanceOf('助攻').id), 'duration 状态不该被这次扣减动到（回合末才 tick）');
});
