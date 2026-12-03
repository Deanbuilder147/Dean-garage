'use strict';

/**
 * S1 火力覆盖 B 通用化后端测试。
 * 通过 Module._load 注入配置与矩形内核桩，不依赖 shared-kernel dist。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const EXECUTOR_PATH = path.join(CORE, 'skillExecutor.cjs');
const REGISTRY_PATH = path.join(CORE, 'factionSkillRegistry.cjs');
const KQ = '@mecha/shared-kernel/combatQuery';

function rectCells(origin, cfg, _dir, _rings, bounds) {
  if (!cfg || cfg.aoe_mode !== 'rect' || !cfg.aoe_rect) return [];
  const width = Number(cfg.aoe_rect.width);
  const height = Number(cfg.aoe_rect.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return [];
  const startQ = origin.q - Math.floor(width / 2);
  const startR = origin.r - Math.floor(height / 2);
  const cells = [];
  for (let q = startQ; q < startQ + width; q++) {
    for (let r = startR; r < startR + height; r++) {
      if (bounds && (q < 0 || r < 0 || q >= bounds.width || r >= bounds.height)) continue;
      cells.push({ q, r });
    }
  }
  return cells;
}

const skills = {
  coverage_test: {
    key: 'coverage_test',
    label: '通用固定范围',
    name: '通用固定范围',
    type: 'active',
    category: 'ranged',
    action_type: 'attack',
    base_damage: 5,
    min_range: 1,
    max_range: 20,
    cast_range: 20,
    bonus_range: 20,
    aoe_mode: 'rect',
    aoe_rect: { width: 3, height: 3 },
    aoe: { radius: 2 }, // 旧圆形字段不得覆盖显式 rect
    aoe_origin: 'target',
    aoe_target_filter: 'all',
    engine_meta: {
      fixed_damage: true,
      include_caster: true,
      excluded_skills: [],
      once_per_match: false,
      targeting_range: 'map',
      custom_marker: 'raw-pass-through',
    },
  },
  coverage_no_caster: {
    key: 'coverage_no_caster',
    label: '默认排除自身',
    name: '默认排除自身',
    type: 'active',
    category: 'ranged',
    action_type: 'attack',
    base_damage: 5,
    min_range: 1,
    max_range: 20,
    cast_range: 20,
    bonus_range: 20,
    aoe_mode: 'rect',
    aoe_rect: { width: 3, height: 3 },
    aoe_origin: 'target',
    aoe_target_filter: 'all',
    engine_meta: { fixed_damage: true },
  },
  coverage_once: {
    key: 'coverage_once',
    label: '整场一次',
    name: '整场一次',
    type: 'active',
    category: 'ranged',
    action_type: 'attack',
    base_damage: 5,
    min_range: 1,
    max_range: 20,
    cast_range: 20,
    bonus_range: 20,
    aoe_mode: 'rect',
    aoe_rect: { width: 3, height: 3 },
    aoe_origin: 'target',
    aoe_target_filter: 'all',
    engine_meta: { fixed_damage: true, include_caster: true, once_per_match: true, targeting_range: 'map' },
  },
  coverage_defenses: {
    key: 'coverage_defenses',
    label: '排除防御',
    name: '排除防御',
    type: 'active',
    category: 'ranged',
    action_type: 'attack',
    base_damage: 5,
    min_range: 1,
    max_range: 20,
    cast_range: 20,
    bonus_range: 20,
    aoe_mode: 'rect',
    aoe_rect: { width: 3, height: 3 },
    aoe_origin: 'target',
    aoe_target_filter: 'all',
    engine_meta: {
      fixed_damage: true,
      include_caster: true,
      excluded_skills: ['守护', '全覆式装甲', '抗性涂层'],
      targeting_range: 'map',
    },
  },
  coverage_short_range: {
    key: 'coverage_short_range',
    label: '普通格子射程',
    name: '普通格子射程',
    type: 'active',
    category: 'ranged',
    action_type: 'attack',
    base_damage: 5,
    min_range: 1,
    max_range: 1,
    cast_range: 1,
    aoe_mode: 'rect',
    aoe_rect: { width: 1, height: 1 },
    aoe_origin: 'target',
    aoe_target_filter: 'all',
    engine_meta: { fixed_damage: true },
  },
  stable_test: {
    key: 'stable_test',
    label: '稳定',
    name: '稳定',
    type: 'active',
    category: 'auto',
    action_type: 'buff',
    engine_meta: { once_per_match: true },
  },
  legacy_area: {
    key: 'legacy_area',
    label: '旧范围路径',
    name: '旧范围路径',
    type: 'active',
    category: 'ranged',
    action_type: 'attack',
    base_damage: 7,
    min_range: 1,
    max_range: 20,
    cast_range: 20,
    bonus_range: 20,
    aoe_mode: 'aoe',
    aoe: { radius: 1 },
    aoe_origin: 'target',
    aoe_target_filter: 'enemy',
  },
  火力覆盖: {
    key: '火力覆盖',
    label: '火力覆盖',
    name: '火力覆盖',
    type: 'active',
    category: 'ranged',
    action_type: 'attack',
    base_damage: 5,
    min_range: 1,
    max_range: 20,
    cast_range: 20,
    bonus_range: 20,
    aoe_mode: 'rect',
    aoe_rect: { width: 5, height: 5 },
    aoe_origin: 'target',
    aoe_target_filter: 'all',
    engine_meta: {
      fixed_damage: true,
      include_caster: true,
      excluded_skills: ['守护', '全覆式装甲', '抗性涂层'],
      once_per_match: true,
      targeting_range: 'map',
    },
  },
  守护: {
    key: '守护',
    label: '守护',
    name: '守护',
    type: 'auto',
    category: 'auto',
    action_type: 'buff',
    applies_on: 'damage_taken',
    modifier: 'damage_reduction',
    consumption: { mode: 'counter', count: 3 },
  },
};

const glossaryConfig = { skills, dice: {} };
const configLoaderStub = {
  getSkillConfig: (key) => skills[key] || null,
  getGlossaryConfig: () => glossaryConfig,
  getSystemConfig: () => ({}),
  saveGlossaryConfig: () => {},
  checkCost: () => ({ ok: true }),
  consumeCost: () => {},
};

const originalLoad = Module._load;
let kernelMode = 'rect';
Module._load = function (request, parent, isMain) {
  if (request === './configLoader.cjs' || request.endsWith('/configLoader.cjs')) return configLoaderStub;
  if (request === KQ) {
    return {
      enumerateSkillHitCells: (...args) => {
        if (kernelMode === 'throw') throw new Error('kernel unavailable');
        return { cells: kernelMode === 'empty' ? [] : rectCells(...args) };
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const SkillExecutor = require(EXECUTOR_PATH);
const FactionSkillRegistry = require(REGISTRY_PATH);

test.after(() => {
  Module._load = originalLoad;
  kernelMode = 'rect';
});

function unit(id, q, r, faction = 'A', extra = {}) {
  return { id, q, r, faction, hp: 100, max_hp: 100, mobility: 0, equipment: {}, statusEffects: [], ...extra };
}

function context(allUnits, battleState = {}, targetCoord = { q: 5, r: 5 }, extra = {}) {
  return { allUnits, battleState, targetCoord, map: { width: 20, height: 20 }, ...extra };
}

function run(key, caster, target, ctx, opts = {}, inlineDef = null) {
  const executor = new SkillExecutor();
  // 固定伤害若误入旧攻击管线立即失败，证明骰点/机动/武器/地形没有被消费。
  executor._executeAttackSkill = () => { throw new Error('fixed damage must not enter attack pipe'); };
  return executor.executeUniversalSkill(key, caster, target, ctx, inlineDef, opts);
}

test('engine_meta 原样透传，通用字段可消费', () => {
  const executor = new SkillExecutor();
  const uf = executor._getUniversalFields(skills.coverage_test);
  assert.strictEqual(uf.engine_meta, skills.coverage_test.engine_meta);
  assert.equal(uf.engine_meta.custom_marker, 'raw-pass-through');
  assert.equal(uf.fixed_damage, true);
  assert.equal(uf.include_caster, true);
  assert.deepEqual(uf.excluded_skills, []);
  assert.equal(uf.once_per_match, false);
  assert.equal(uf.targeting_range, 'map');
  assert.equal(uf.aoe_mode, 'rect');
  assert.strictEqual(uf.aoe_rect, skills.coverage_test.aoe_rect);
});

test('targetCoord 为原点：自身/友军/敌军统一固定 5 伤，不受武器机动和地形影响', () => {
  const caster = unit('caster', 4, 5, 'A', { mobility: 99 });
  const ally = unit('ally', 5, 5, 'A');
  const enemy = unit('enemy', 5, 6, 'B', { mobility: 99 });
  const outside = unit('outside', 8, 8, 'B');
  const ctx = context([caster, ally, enemy, outside], {}, { q: 5, r: 5 }, {
    weaponMobility: 99,
    isWeaponAttack: true,
    terrainMap: { '5,5': 'mountain', '5,6': 'mountain' },
  });
  const result = run('coverage_test', caster, { q: 5, r: 5 }, ctx);
  assert.equal(result.triggered, true);
  assert.deepEqual(result.targets.map((t) => t.unitId).sort(), ['ally', 'caster', 'enemy']);
  assert.ok(result.targets.every((t) => t.finalDamage === 5));
  assert.equal(result.fixed_damage, true);
  assert.equal(ctx.__hitParity.source, 'kernel');
});

test('targeting_range=map 才免射程；普通 targetCoord 仍按原射程拒绝', () => {
  const caster = unit('caster', 1, 1, 'A');
  const near = unit('near', 2, 1, 'B');
  const far = unit('far', 18, 18, 'B');
  const shortFar = run('coverage_short_range', caster, null, context([caster, near, far], {}, { q: 18, r: 18 }));
  assert.equal(shortFar.triggered, false);
  assert.equal(shortFar.out_of_range, true);
  assert.deepEqual(shortFar.targets, []);
  const shortNear = run('coverage_short_range', caster, null, context([caster, near, far], {}, { q: 2, r: 1 }));
  assert.equal(shortNear.triggered, true);
  assert.deepEqual(shortNear.targets.map((t) => t.unitId), ['near']);
  const mapFar = run('coverage_test', caster, null, context([caster, near, far], {}, { q: 18, r: 18 }));
  assert.equal(mapFar.triggered, true);
  assert.deepEqual(mapFar.targets.map((t) => t.unitId), ['far']);
});

test('矩形内核异常时 legacy 兜底仍按 rect 展开，不退化成圆形', () => {
  kernelMode = 'throw';
  try {
    const caster = unit('caster', 0, 0, 'A');
    const enemy = unit('enemy', 5, 5, 'B');
    const ctx = context([caster, enemy]);
    const result = run('coverage_test', caster, null, ctx);
    assert.equal(result.triggered, true);
    assert.deepEqual(result.targets.map((t) => t.unitId), ['enemy']);
    assert.equal(ctx.__hitParity.source, 'legacy');
  } finally {
    kernelMode = 'rect';
  }
});

test('include_caster 缺省 false：自身不进入目标集合', () => {
  const caster = unit('caster', 4, 5, 'A');
  const enemy = unit('enemy', 5, 5, 'B');
  const result = run('coverage_no_caster', caster, { q: 5, r: 5 }, context([caster, enemy]));
  assert.deepEqual(result.targets.map((t) => t.unitId), ['enemy']);
});

test('固定范围空格正常返回空目标，不用主目标/格子保底制造假命中', () => {
  const caster = unit('caster', 0, 0, 'A');
  const result = run('coverage_test', caster, { q: 5, r: 5 }, context([caster]));
  assert.equal(result.triggered, true);
  assert.deepEqual(result.targets, []);
  assert.equal(result.hit_count, 0);
  assert.equal(result.final_damage, 0);
});

test('非法整数/越界坐标明确拒绝且不写 once 状态、不产生伤害', () => {
  const caster = unit('caster', 0, 0, 'A');
  const enemy = unit('enemy', 5, 5, 'B');
  const battleState = {};
  const fractional = run('coverage_once', caster, { q: 5, r: 5 }, context([caster, enemy], battleState, { q: 5.5, r: 5 }));
  assert.equal(fractional.code, 'INVALID_COORD');
  assert.equal(fractional.triggered, false);
  assert.deepEqual(fractional.targets, []);
  const outside = run('coverage_once', caster, { q: 5, r: 5 }, context([caster, enemy], battleState, { q: 20, r: 5 }));
  assert.equal(outside.code, 'OUT_OF_BOUNDS');
  assert.equal(outside.triggered, false);
  assert.equal(battleState.usedMatchSkills, undefined);
});

test('once_per_match 第一次写入真实 battleState，第二次拒绝且无伤害', () => {
  const caster = unit('caster', 0, 0, 'A');
  const enemy = unit('enemy', 5, 5, 'B');
  const battleState = {};
  const ctx = context([caster, enemy], battleState);
  const first = run('coverage_once', caster, { q: 5, r: 5 }, ctx);
  assert.equal(first.triggered, true);
  assert.ok(battleState.usedMatchSkills.includes('coverage_once'));
  const second = run('coverage_once', caster, { q: 5, r: 5 }, ctx);
  assert.equal(second.triggered, false);
  assert.equal(second.code, 'ALREADY_USED_MATCH_SKILL');
  assert.deepEqual(second.targets, []);
  assert.equal(second.final_damage, 0);
});

test('once_per_match 射程失败不消耗次数', () => {
  const caster = unit('caster', 0, 0, 'A');
  const enemy = unit('enemy', 5, 5, 'B');
  const battleState = {};
  const inlineDef = {
    ...skills.coverage_once,
    bonus_range: 0,
    max_range: 1,
    cast_range: 1,
    aoe_rect: { width: 1, height: 1 },
    engine_meta: { ...skills.coverage_once.engine_meta, targeting_range: '' },
  };
  const result = run('coverage_once', caster, null, context([caster, enemy], battleState, { q: 5, r: 5 }), {}, inlineDef);
  assert.equal(result.triggered, false);
  assert.equal(result.out_of_range, true);
  assert.equal(battleState.usedMatchSkills, undefined);
});

test('once_per_match 仅范围层消费，稳定等非范围技能保持原语义', () => {
  const caster = unit('caster', 0, 0, 'A');
  const battleState = {};
  const first = new SkillExecutor().executeUniversalSkill('stable_test', caster, null, { battleState });
  const second = new SkillExecutor().executeUniversalSkill('stable_test', caster, null, { battleState });
  assert.equal(first.triggered, true);
  assert.equal(second.triggered, true);
  assert.equal(battleState.usedMatchSkills, undefined);
});

test('pure 预览不写 once_per_match 状态', () => {
  const caster = unit('caster', 0, 0, 'A');
  const battleState = {};
  const result = run('coverage_once', caster, { q: 5, r: 5 }, context([caster], battleState), { pure: true });
  assert.equal(result.triggered, true);
  assert.equal(battleState.usedMatchSkills, undefined);
});

test('守护命中免伤后完全失效，记录 consumed，后续守护不可再施放', () => {
  const caster = unit('caster', 0, 0, 'A');
  const guard = { id: 'st_守护_damage_taken_damage_reduction', source: '守护', label: '守护', applies_on: 'damage_taken', modifier: 'damage_reduction', consumption: { mode: 'counter', remaining: 3, max: 3 } };
  const unrelated = { id: 'st_助攻', source: '助攻', applies_on: 'damage_dealt', consumption: { mode: 'counter', remaining: 2 } };
  const target = unit('guard', 5, 5, 'B', { statusEffects: [guard, unrelated] });
  const battleState = {};
  const result = run('coverage_defenses', caster, { q: 5, r: 5 }, context([caster, target], battleState));
  const hit = result.targets.find((t) => t.unitId === 'guard');
  assert.equal(hit.finalDamage, 0);
  assert.equal(hit.blockedBy, '守护');
  assert.equal(hit.coverageDefense.remainingCharges, 0);
  assert.equal(guard.consumption.remaining, 0);
  assert.ok(!target.statusEffects.includes(guard));
  assert.ok(target.statusEffects.includes(unrelated));
  assert.deepEqual(target._meta.coverage_consumed_skills, ['守护']);
  assert.deepEqual(battleState._meta.coverage_consumed_skills, ['守护']);
  const reuse = new SkillExecutor().executeUniversalSkill('守护', target, null, { battleState });
  assert.equal(reuse.code, 'COVERAGE_CONSUMED_SKILL');
  assert.equal(reuse.triggered, false);
});

test('pure 预览只识别防御，不消耗守护/装备/元信息', () => {
  const caster = unit('caster', 0, 0, 'A');
  const guard = { source: '守护', label: '守护', consumption: { mode: 'counter', remaining: 3 } };
  const target = unit('guard', 5, 5, 'B', {
    statusEffects: [guard],
    equipment: { full_armor: { durability: 5 }, coating: { durability: 5 } },
  });
  const before = structuredClone(target);
  const battleState = {};
  const result = run('coverage_defenses', caster, { q: 5, r: 5 }, context([caster, target], battleState), { pure: true });
  const hit = result.targets.find((t) => t.unitId === 'guard');
  assert.equal(hit.finalDamage, 0);
  assert.equal(hit.blockedBy, '守护');
  assert.deepEqual(target, before);
  assert.equal(battleState._meta, undefined);
});

test('全覆式装甲命中免伤并失效，不误伤涂层或无关装备', () => {
  const caster = unit('caster', 0, 0, 'A');
  const target = unit('armor', 5, 5, 'B', { equipment: { full_armor: { durability: 5 }, coating: { durability: 5 }, unrelated: { durability: 5 } } });
  const result = run('coverage_defenses', caster, { q: 5, r: 5 }, context([caster, target]));
  const hit = result.targets.find((t) => t.unitId === 'armor');
  assert.equal(hit.finalDamage, 0);
  assert.equal(hit.blockedBy, '全覆式装甲');
  assert.equal(target.equipment.full_armor, false);
  assert.deepEqual(target.equipment.coating, { durability: 5 });
  assert.deepEqual(target.equipment.unrelated, { durability: 5 });
  assert.deepEqual(target._meta.coverage_consumed_skills, ['全覆式装甲']);
});

test('抗性涂层命中免伤并失效', () => {
  const caster = unit('caster', 0, 0, 'A');
  const target = unit('coating', 5, 5, 'B', { equipment: { coating: true, shield_gen: true } });
  const result = run('coverage_defenses', caster, { q: 5, r: 5 }, context([caster, target]));
  const hit = result.targets.find((t) => t.unitId === 'coating');
  assert.equal(hit.finalDamage, 0);
  assert.equal(hit.blockedBy, '抗性涂层');
  assert.equal(target.equipment.coating, false);
  assert.equal(target.equipment.shield_gen, true);
  assert.deepEqual(target._meta.coverage_consumed_skills, ['抗性涂层']);
});

test('旧非固定范围路径仍调用旧攻击管线并保留主目标保底', () => {
  kernelMode = 'empty';
  try {
    const caster = unit('caster', 0, 0, 'A');
    const target = unit('target', 5, 5, 'B');
    const executor = new SkillExecutor();
    let calls = 0;
    executor._executeAttackSkill = () => { calls++; return { final_damage: 7, message: 'legacy' }; };
    const result = executor.executeUniversalSkill('legacy_area', caster, target, context([caster, target]));
    assert.equal(calls, 1);
    assert.deepEqual(result.targets.map((t) => t.unitId), ['target']);
    assert.equal(result.targets[0].finalDamage, 7);
    assert.equal(result.fixed_damage, false);
  } finally {
    kernelMode = 'rect';
  }
});

test('factionSkillRegistry.artillery 删除 params，旧 execute 委托通用执行器', () => {
  const skill = FactionSkillRegistry.getFactionSkill('earth', 'artillery');
  assert.equal(skill.id, 'artillery');
  assert.equal(skill.name, '火力覆盖');
  assert.ok(skill.trigger);
  assert.equal(skill.params, undefined);
  const caster = unit('caster', 0, 0, 'A');
  const enemy = unit('enemy', 5, 5, 'B');
  const battleState = {};
  const result = skill.execute({ caster, targetCoord: { q: 5, r: 5 }, units: [caster, enemy], battleState });
  assert.equal(result.type, '火力覆盖');
  assert.equal(result.fixed_damage, true);
  assert.equal(result.targets.find((t) => t.unitId === 'enemy').finalDamage, 5);
  assert.ok(battleState.usedMatchSkills.includes('火力覆盖'));
});
