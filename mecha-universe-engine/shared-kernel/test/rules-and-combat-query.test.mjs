#!/usr/bin/env node
/**
 * rules-and-combat-query.test.mjs — S1 第一波 kernel 自检（node 直接运行）
 *
 * 覆盖：
 *   A. 规则数值配置层 rulesConfig.ts
 *      - 默认值深冻结 / 快照不可 mutate
 *      - 默认值 = 现行行为值（13 类逐条）
 *      - 射程基准派生自 hexMath 唯一真相源、物理隔离
 *      - 未知键拒绝 / 类型不符拒绝（防漂移）
 *      - 覆盖生效且 DEFAULT_RULES 不被修改 / 点路径下钻 / resetRules 恢复
 *   B. 五个判定纯函数 combatQuery.ts
 *      - deriveRangeFields / parseDirection / enumerateShapeCells
 *      - filterTargets / computeHitCells（含辅助 rotateShadowForDirection）
 *
 * 前置：需先构建 shared-kernel 产出 dist/*.js（本波由 kernel-agent 执行）。
 * 用法：node shared-kernel/test/rules-and-combat-query.test.mjs
 * 退出码：0 全绿；1 存在失败。
 */
import assert from 'node:assert/strict';

import {
  DEFAULT_RULES,
  RULES_KEY_LIST,
  getRules,
  getRule,
  overrideRules,
  resetRules,
} from '../dist/rulesConfig.js';
import {
  DEFAULT_RANGE_BY_CATEGORY,
  getHexesInRange,
  rotateShadowEast,
  getHexKey,
} from '../dist/hexMath.js';
import {
  deriveRangeFields,
  parseDirection,
  rotateShadowForDirection,
  enumerateShapeCells,
  filterTargets,
  computeHitCells,
} from '../dist/combatQuery.js';

let pass = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push(`${name}\n      ${e && e.message ? e.message : String(e)}`);
    console.log('  FAIL ' + name);
  }
}

const keysOf = (arr) => arr.map((c) => getHexKey(c.q, c.r)).sort();

console.log('── shared-kernel S1：规则配置层 + 五个判定纯函数 ──');

// ==================================================================
// A. 配置层
// ==================================================================

test('默认值对象深冻结（含复合值）', () => {
  assert.equal(Object.isFrozen(DEFAULT_RULES), true);
  assert.equal(Object.isFrozen(getRules()), true);
  assert.equal(Object.isFrozen(getRules().ai_difficulty), true);
  assert.equal(Object.isFrozen(getRules().ai_difficulty.hard), true);
  assert.equal(Object.isFrozen(getRules().dice_multiplier_tiers), true);
  assert.equal(Object.isFrozen(getRules().coverage_shape), true);
  assert.equal(Object.isFrozen(getRules().range_base_by_category), true);
});

test('getRules() 快照不可 mutate（无法绕过覆盖）', () => {
  const before = getRule('crit_enabled');
  try { getRules().crit_enabled = true; } catch (_) { /* ESM 严格模式下冻结对象赋值抛 TypeError */ }
  try { getRules().ai_difficulty.hard.accuracy = 0.1; } catch (_) { /* 同上 */ }
  try { getRules().dice_multiplier_tiers.push(9.9); } catch (_) { /* 同上 */ }
  assert.equal(getRule('crit_enabled'), before);
  assert.equal(getRule('ai_difficulty.hard.accuracy'), 0.95);
  assert.equal(getRule('dice_multiplier_tiers').length, 6);
});

test('默认值 = 现行行为值（13 类逐条，D14/D15/D10）', () => {
  const r = getRules();
  // ★ M49 受控变更（用户裁决 2026-12-07）：range_base_by_category 由「基础三层」扩为「四层九值」。
  //   原因：配置里 synergy / chassis / faction_* 六类一直在，但旧表不认 → 落回 melee(1)。
  //   现显式声明。**数值一行未变**（六类原本就落 melee=1，现在仍为 1），只是不再是兜底副作用。
  assert.deepEqual({ ...r.range_base_by_category }, {
    melee: 1, ranged: 3, auto: 0,
    attack: 1, synergy: 1,
    faction_attack: 1, faction_defense: 1, faction_ambush: 1,
    chassis: 1,
  });
  assert.equal(r.mobility_diff_cap, 5);
  assert.equal(r.crit_enabled, false);             // D15 默认关
  assert.equal(r.crit_probability, 1 / 3);
  assert.equal(r.crit_multiplier_min, 0.8);
  assert.equal(r.crit_multiplier_max, 1.5);
  assert.equal(r.dice_multiplier_enabled, true);   // D15 默认开
  assert.deepEqual([...r.dice_multiplier_tiers], [0.6, 0.7, 0.8, 0.9, 1.0, 1.1]);
  assert.equal(r.min_damage, 1);
  assert.deepEqual({ ...r.armor_apply_by_damage_kind }, { kinetic: 1, beam: 1 }); // 类别→数值映射，非 boolean
  assert.equal(r.resistance_damage_reduction, 2);
  assert.equal(r.full_armor_damage_reduction, 3);
  assert.equal(r.resistance_coating_damage_reduction, 3);
  assert.equal(r.armor_absorb_per_hit, 3);
  assert.equal(r.durability_weapon_factor, 1);
  assert.equal(r.durability_vehicle_factor, 1);
  assert.equal(r.durability_armor_fixed, 5);
  assert.equal(r.durability_backpack_fixed, 5);
  assert.equal(r.hp_armor_factor, 2);
  assert.equal(r.hp_backpack_factor, 2);
  assert.equal(r.hp_mecha_factor, 5);              // D10
  assert.equal(r.hp_mecha_constant, 20);           // D10
  assert.equal(r.hp_royroy_factor, 3);
  assert.equal(r.durability_turn_decay, 1);
  assert.equal(r.vehicle_mobility_bonus_when_attacked, 4);
  assert.deepEqual({ ...r.coverage_shape }, { width: 5, height: 5 });
  assert.deepEqual([...r.coverage_excluded_skills], ['守护', '全覆式装甲', '抗性涂层']);
  assert.equal(r.ai_difficulty.easy.think_delay_ms, 500);
  assert.equal(r.ai_difficulty.easy.randomness, 0.3);
  assert.equal(r.ai_difficulty.normal.accuracy, 0.85);
  assert.equal(r.ai_difficulty.hard.damage_multiplier, 1.1);
  assert.equal(r.ai_difficulty.hard.taken_damage_multiplier, 0.9);
});

test('射程基准派生自 hexMath 唯一真相源且物理隔离', () => {
  assert.equal(getRule('range_base_by_category.melee'), DEFAULT_RANGE_BY_CATEGORY.melee);
  assert.equal(getRule('range_base_by_category.ranged'), DEFAULT_RANGE_BY_CATEGORY.ranged);
  assert.equal(getRule('range_base_by_category.auto'), DEFAULT_RANGE_BY_CATEGORY.auto);
  assert.notEqual(getRules().range_base_by_category, DEFAULT_RANGE_BY_CATEGORY);
});

test('RULES_KEY_LIST 覆盖 13 类、冻结、与实际键一致', () => {
  assert.equal(Object.isFrozen(RULES_KEY_LIST), true);
  const set = new Set(RULES_KEY_LIST);
  for (const k of [
    'range_base_by_category', 'mobility_diff_cap', 'crit_enabled', 'dice_multiplier_tiers',
    'min_damage', 'armor_apply_by_damage_kind', 'resistance_damage_reduction',
    'armor_absorb_per_hit', 'hp_mecha_constant', 'durability_turn_decay',
    'vehicle_mobility_bonus_when_attacked', 'coverage_shape', 'coverage_excluded_skills',
    'ai_difficulty',
  ]) assert.ok(set.has(k), '缺少键 ' + k);
  assert.equal(set.size, RULES_KEY_LIST.length);
  assert.equal(set.size, Object.keys(getRules()).length);
  for (const k of Object.keys(getRules())) assert.ok(set.has(k));
});

test('未知键拒绝（overrideRules / getRule）', () => {
  assert.throws(() => overrideRules({ not_a_real_key: 1 }), /未知键/);
  assert.throws(() => overrideRules({ crit_enabled: true, typo: 1 }), /未知键/);
  assert.throws(() => getRule('totally_unknown'), /未知配置键/);
  // 含非法键的覆盖不得污染任何合法键
  assert.equal(getRule('crit_enabled'), false);
});

test('覆盖值类型不符拒绝（防漂移）', () => {
  assert.throws(() => overrideRules({ crit_enabled: 'yes' }), /类型不符/);
  assert.throws(() => overrideRules({ min_damage: null }), /null\/undefined/);
  assert.throws(() => overrideRules({ ai_difficulty: 5 }), /类型不符/);
  assert.equal(getRule('min_damage'), 1);
});

test('覆盖生效且 DEFAULT_RULES 不被修改 / 复合值可扩展', () => {
  overrideRules({ crit_enabled: true, min_damage: 7, hp_mecha_constant: 99 });
  assert.equal(getRule('crit_enabled'), true);
  assert.equal(getRule('min_damage'), 7);
  assert.equal(getRule('hp_mecha_constant'), 99);
  assert.equal(DEFAULT_RULES.crit_enabled, false);
  assert.equal(DEFAULT_RULES.min_damage, 1);
  assert.equal(DEFAULT_RULES.hp_mecha_constant, 20);
  // 护甲按类别映射：整键替换以新增类别
  const armor = getRule('armor_apply_by_damage_kind');
  overrideRules({ armor_apply_by_damage_kind: { ...armor, plasma: 1 } });
  assert.equal(getRule('armor_apply_by_damage_kind.plasma'), 1);
  assert.equal(getRule('armor_apply_by_damage_kind.kinetic'), 1);
  // 覆盖后快照仍冻结
  assert.equal(Object.isFrozen(getRules()), true);
  assert.equal(Object.isFrozen(getRules().armor_apply_by_damage_kind), true);
});

test('getRule 点路径下钻', () => {
  assert.equal(getRule('ai_difficulty.hard.accuracy'), 0.95);
  assert.equal(getRule('dice_multiplier_tiers.0'), 0.6);
  assert.equal(getRule('coverage_shape.width'), 5);
  assert.throws(() => getRule('crit_enabled.foo'), /不可继续下钻/);
});

test('resetRules 恢复默认', () => {
  resetRules();
  assert.equal(getRule('crit_enabled'), false);
  assert.equal(getRule('min_damage'), 1);
  assert.equal(getRule('hp_mecha_constant'), 20);
  assert.equal(getRule('armor_apply_by_damage_kind.plasma'), undefined);
  assert.equal(Object.isFrozen(getRules()), true);
});

// ==================================================================
// B. 五个判定纯函数
// ==================================================================

test('deriveRangeFields 复用射程加法模型 / 分类归一 / 动态叠加', () => {
  assert.deepEqual(deriveRangeFields({ category: 'ranged', bonus_range: 2 }),
    { category: 'ranged', minRange: 1, maxRange: 5 });
  assert.deepEqual(deriveRangeFields({ type: '远程' }),
    { category: 'ranged', minRange: 1, maxRange: 3 });
  assert.deepEqual(deriveRangeFields({ category: 'melee' }),
    { category: 'melee', minRange: 1, maxRange: 1 });
  assert.deepEqual(deriveRangeFields({ category: 'auto' }),
    { category: 'auto', minRange: 0, maxRange: 0 });
  // ★ M49 受控变更：兜底分类由 melee 改为 attack（用户裁决「统一成 attack」）。
  //   attack 与 melee 的射程基准同为 1，故 maxRange/minRange 一格未变，只是标签不再谎称近战。
  assert.deepEqual(deriveRangeFields(null),
    { category: 'attack', minRange: 1, maxRange: 1 });
  assert.deepEqual(deriveRangeFields({ category: 'ranged', min_range: 3, bonus_range: 3 }),
    { category: 'ranged', minRange: 3, maxRange: 6 });
  assert.deepEqual(deriveRangeFields({ category: 'ranged', bonus_range: 1 },
    { passiveBonusRange: 1, envModifier: -1 }),
    { category: 'ranged', minRange: 1, maxRange: 4 });
  // ★ M49：非法分类兜底改为 attack（原 melee）；射程仍为 1~1，数值零变化
  assert.equal(deriveRangeFields({ category: 'support' }).category, 'attack');
  // ★ M49：九层全部被承认，保存不再被静默改写（逐层断言，防止有人把白名单改回三条）
  for (const layer of ['melee', 'ranged', 'auto', 'attack', 'synergy',
    'faction_attack', 'faction_defense', 'faction_ambush', 'chassis']) {
    assert.equal(deriveRangeFields({ category: layer }).category, layer,
      `分类「${layer}」被归化掉了 —— 白名单必须包含四层九值，否则保存会静默改写数据`);
  }
});

test('parseDirection 1–6 合法 / 非法值显式报错', () => {
  const labels = ['正右', '右下', '左下', '正左', '左上', '右上'];
  const keys = ['E', 'SE', 'SW', 'W', 'NW', 'NE'];
  for (let d = 1; d <= 6; d++) {
    const info = parseDirection(d);
    assert.equal(info.value, d);
    assert.equal(info.steps, d - 1);
    assert.equal(info.label, labels[d - 1]);
    assert.equal(info.key, keys[d - 1]);
  }
  assert.equal(parseDirection('3').value, 3);     // 数字字符串（前端载荷）
  assert.equal(parseDirection(' 5 ').value, 5);   // 带空白
  for (const bad of [0, 7, -1, 1.5, NaN, Infinity, '0', '7', 'abc', '3x', '', null, undefined, {}, true]) {
    assert.throws(() => parseDirection(bad), /非法方向值/, '应拒绝 ' + String(bad));
  }
});

test('rotateShadowForDirection 显式复用 rotateShadowEast（1–6 → 步数 0–5）', () => {
  const base = [{ dq: 1, dr: 0 }, { dq: 2, dr: 0 }, { dq: 1, dr: 1 }];
  for (let d = 1; d <= 6; d++) {
    assert.deepEqual(rotateShadowForDirection(base, d), rotateShadowEast(base, d - 1));
  }
  assert.throws(() => rotateShadowForDirection(base, 9), /非法方向值/);
});

test('enumerateShapeCells radius / 去重 / mapcannon / 邻接外扩', () => {
  const origin = { q: 5, r: 5 };
  const r1 = enumerateShapeCells(origin, { kind: 'radius', radius: 1 });
  assert.deepEqual(keysOf(r1), keysOf(getHexesInRange(5, 5, 1)));
  assert.equal(r1.length, 7); // 中心 + 6 邻居
  const dup = enumerateShapeCells(origin, {
    kind: 'handDrawn', cells: [{ dq: 0, dr: 0 }, { dq: 0, dr: 0 }, { dq: 1, dr: 0 }],
  });
  assert.equal(dup.length, 2); // 去重
  const mc = enumerateShapeCells(origin, {
    kind: 'mapcannon', baseShadowEast: [{ dq: 1, dr: 0 }, { dq: 2, dr: 0 }], dir: 0,
  });
  assert.equal(mc.length, 2);
  const expanded = enumerateShapeCells(origin, { kind: 'radius', radius: 1 }, { expandRings: 1 });
  assert.ok(expanded.length > r1.length);
  const expKeys = new Set(expanded.map((c) => getHexKey(c.q, c.r)));
  for (const c of r1) assert.ok(expKeys.has(getHexKey(c.q, c.r)), '外扩应包含原形状全部格');
});

test('六方向形状枚举均可产出（形状 × 六方向，不抛错）', () => {
  const base = [{ dq: 1, dr: 0 }, { dq: 2, dr: 0 }, { dq: 2, dr: 1 }];
  for (let d = 1; d <= 6; d++) {
    const info = parseDirection(d);
    const cells = enumerateShapeCells({ q: 5, r: 5 }, {
      kind: 'mapcannon', baseShadowEast: base, dir: info.steps,
    });
    assert.ok(cells.length >= 1 && cells.length <= base.length, '方向 ' + d + ' 应产出形状格');
  }
});

test('filterTargets 默认 enemy（友军不参与命中）/ 阵营 / 自身 / 射程 / 命中格', () => {
  const caster = { id: 'C', q: 0, r: 0, faction: 'A' };
  const units = [
    { id: 'E1', q: 1, r: 0, faction: 'B' },
    { id: 'E2', q: 3, r: 0, faction: 'B' },
    { id: 'F1', q: 1, r: 1, faction: 'A' },  // 友军
    { id: 'C',  q: 0, r: 0, faction: 'A' },  // 施法者自身
  ];
  assert.deepEqual(filterTargets(units, { caster }).map((u) => u.id), ['E1', 'E2']);
  assert.deepEqual(filterTargets(units, { caster, targetFilter: 'ally' }).map((u) => u.id), ['F1']);
  assert.deepEqual(filterTargets(units, { caster, targetFilter: 'all' }).map((u) => u.id), ['E1', 'E2', 'F1']);
  assert.deepEqual(filterTargets(units, { caster, fields: { minRange: 1, maxRange: 1 } }).map((u) => u.id), ['E1']);
  assert.deepEqual(filterTargets(units, { caster, hitCells: [{ q: 3, r: 0 }] }).map((u) => u.id), ['E2']);
  assert.deepEqual(filterTargets([...units, { id: 'X', faction: 'B' }], { caster }).map((u) => u.id), ['E1', 'E2']);
});

test('computeHitCells 预览 ≡ 结算同源 / 逐格相等 / rangeRing', () => {
  const caster = { id: 'C', q: 0, r: 0, faction: 'A' };
  const targetCoord = { q: 2, r: 0 };
  const shape = { kind: 'radius', radius: 1 };
  const units = [
    { id: 'E1', q: 2, r: 0, faction: 'B' },
    { id: 'E2', q: 3, r: 0, faction: 'B' },
    { id: 'F1', q: 2, r: 1, faction: 'A' },  // 友军，不参与命中
    { id: 'X',  q: 9, r: 9, faction: 'B' },  // 形状外
  ];
  const res = computeHitCells({ caster, targetCoord, shape, units, fields: { minRange: 1, maxRange: 5 } });
  assert.deepEqual(res.cells, enumerateShapeCells(targetCoord, shape)); // 与形状枚举逐格相等
  assert.deepEqual(res.keys, res.cells.map((c) => getHexKey(c.q, c.r)));
  assert.deepEqual(res.units.map((u) => u.id), ['E1', 'E2']);
  assert.deepEqual(res.rangeRing, getHexesInRange(0, 0, 5));
  // targetFilter='all' 时友军（落在形状内）也参与
  const all = computeHitCells({ caster, targetCoord, shape, units, targetFilter: 'all' });
  assert.ok(all.units.map((u) => u.id).includes('F1'));
});

test('五个纯函数同输入恒同输出（无状态泄漏）', () => {
  assert.deepEqual(deriveRangeFields({ category: 'ranged', bonus_range: 2 }),
                   deriveRangeFields({ category: 'ranged', bonus_range: 2 }));
  assert.deepEqual(parseDirection(4), parseDirection(4));
  assert.deepEqual(enumerateShapeCells({ q: 1, r: 1 }, { kind: 'radius', radius: 2 }),
                   enumerateShapeCells({ q: 1, r: 1 }, { kind: 'radius', radius: 2 }));
});

// ==================================================================
console.log(`  通过 ${pass} 项，失败 ${failures.length} 项`);
if (failures.length > 0) {
  console.log('\n失败明细：');
  failures.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('✅ 全绿 — 配置层与五个判定纯函数行为符合契约');
process.exit(0);
