/**
 * rules-adapter-key-map.test.cjs — 方案 A：kernel 28 键 → adapter 30 键
 *                                  键名 / 值形状归一化完整性回归
 * ------------------------------------------------------------------
 * 防复发目标（主代理裁决）：把「直灌 28 键仅 6 键生效、22 键静默忽略」变成
 * 「显式可核查」——未登记键 / 形状错误 / 合并键冲突 / 异步 provider 一律抛错。
 *
 * 覆盖 10 条规格：
 *   1. 方向 kernel→adapter、RULES_KEYS 与已上线消费点零变化（D14）
 *   2. 接线完整性：全量 28 键 + 显式豁免白名单 + 未登记键抛错（正/反向）
 *   3. 值形状归一化，正/反向：
 *      · 结构性真转换两处：armor_apply_by_damage_kind（对象→数组）、coverage_shape（对象→数组）
 *      · ai_difficulty 顶层形状兼容，仅字段级改名/投影（damage_multiplier→damage 等），无结构转换
 *      · coverage_excluded_skills 中文名数组只做键名映射直通（补充裁决：删除中英名转换）
 *   4. 两处多对一不拆键、源值不等抛错
 *   5. durability_turn_decay → round_durability_cost（P0）
 *   6. combat 侧独有 5 键保留
 *   7. provider 同步契约：async / Promise 明确拒绝
 *   8. 注入后生效键数断言（不足直接失败，不 console.warn）
 *   9. 只归一化 + 测试，不接线、不启用注入
 *  10. 验收命令见文件末注释
 *
 * ★ 补充裁决②：新增 DEFAULTS 30 键默认值全量快照断言（纯测试侧，不 import shared-kernel、
 *   不改生产代码），作为第一波临时冻结保护——接线后这些值会被真实消费，缺口须在接线前堵上。
 *
 * 运行：node --test services/combat-service/test/rules-adapter-key-map.test.cjs
 */
'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ra = require(path.resolve(__dirname, '../src/services/combatCore/rulesAdapter.cjs'));

/**
 * kernel DEFAULT_RULES 的忠实样本（28 键，逐条照抄
 * shared-kernel/src/rulesConfig.ts buildDefaults()，2026-12-03）。
 * 测试刻意不 import shared-kernel，保持 combat-service 侧独立、规避 ESM/CJS 跨模块。
 */
const KERNEL_SAMPLE = {
    range_base_by_category: { melee: 1, ranged: 3, auto: 0 },
    mobility_diff_cap: 5,
    crit_enabled: false,
    crit_probability: 1 / 3,
    crit_multiplier_min: 0.8,
    crit_multiplier_max: 1.5,
    dice_multiplier_enabled: true,
    dice_multiplier_tiers: [0.6, 0.7, 0.8, 0.9, 1.0, 1.1],
    min_damage: 1,
    armor_apply_by_damage_kind: { kinetic: 1, beam: 1 },
    resistance_damage_reduction: 2,
    full_armor_damage_reduction: 3,
    resistance_coating_damage_reduction: 3,
    armor_absorb_per_hit: 3,
    durability_weapon_factor: 1,
    durability_vehicle_factor: 1,
    durability_armor_fixed: 5,
    durability_backpack_fixed: 5,
    hp_armor_factor: 2,
    hp_backpack_factor: 2,
    hp_mecha_factor: 5,
    hp_mecha_constant: 20,
    hp_royroy_factor: 3,
    durability_turn_decay: 1,
    vehicle_mobility_bonus_when_attacked: 4,
    coverage_shape: { width: 5, height: 5 },
    coverage_excluded_skills: ['守护', '全覆式装甲', '抗性涂层'],
    ai_difficulty: {
        easy: { think_delay_ms: 500, randomness: 0.3, accuracy: 0.7, damage_multiplier: 0.8, taken_damage_multiplier: 1.2 },
        normal: { think_delay_ms: 1000, randomness: 0.15, accuracy: 0.85, damage_multiplier: 1.0, taken_damage_multiplier: 1.0 },
        hard: { think_delay_ms: 1500, randomness: 0, accuracy: 0.95, damage_multiplier: 1.1, taken_damage_multiplier: 0.9 },
    },
};

const clone = (o) => JSON.parse(JSON.stringify(o));

afterEach(() => {
    ra.clearOverrideProvider();
    ra.clearCache();
    for (const k of Object.keys(process.env)) {
        if (k.startsWith(ra.RULE_ENV_PREFIX)) delete process.env[k];
    }
    delete process.env[ra.RULES_JSON_ENV];
    delete process.env[ra.RULES_FILE_ENV];
});

/* ── 1. 常量自洽与 D14 零变化 ───────────────────────────────── */
test('规格1/6：映射方向 kernel→adapter，28 键闭合、25 落地 + 5 独有 = 30 键', () => {
    const mapped = Object.keys(ra.KERNEL_KEY_MAP);
    const all = [...mapped, ...ra.KERNEL_EXEMPT_KEYS];
    assert.equal(mapped.length, 27);
    assert.equal(ra.KERNEL_EXEMPT_KEYS.length, 1);
    assert.equal(ra.KERNEL_EXEMPT_KEYS[0], 'range_base_by_category', '豁免白名单当前只此一键');
    assert.equal(all.length, 28);
    assert.equal(new Set(all).size, 28);
    assert.ok(ra.KERNEL_RULES_EXPECTED_KEYS.every(k => all.includes(k)), '权威 28 键必须全部登记');
    assert.equal(Object.keys(KERNEL_SAMPLE).length, 28, '测试样本必须与 kernel 28 键一致');

    const targets = new Set(Object.values(ra.KERNEL_KEY_MAP));
    assert.equal(targets.size, 25);
    assert.ok([...targets].every(t => ra.RULES_KEYS.includes(t)), '映射目标必须都是合法 adapter 键');
    assert.equal(targets.size + ra.COMBAT_ONLY_KEYS.length, ra.RULES_KEYS.length);
    assert.equal(ra.COMBAT_ONLY_KEYS.length, 5);
    assert.ok(ra.COMBAT_ONLY_KEYS.every(k => ra.RULES_KEYS.includes(k)), 'combat 独有 5 键不得删改');
    // 两个耐久实际消费键必须在独有清单里（第二波数值面板并集清单）
    assert.ok(ra.COMBAT_ONLY_KEYS.includes('special_armor_reduction'));
    assert.ok(ra.COMBAT_ONLY_KEYS.includes('usage_durability_cost'));
    // 形状键都已登记、P0 已登记
    assert.ok(ra.KERNEL_SHAPE_KEYS.every(k => ra.KERNEL_KEY_MAP[k]));
    assert.ok(ra.KERNEL_P0_KEYS.every(k => ra.KERNEL_KEY_MAP[k]));
});

test('规格2 正向：全量 28 键归一化 → 27 消费 / 1 豁免 / 25 落地，值与 DEFAULTS 零差异', () => {
    const r = ra.normalizeKernelRules(clone(KERNEL_SAMPLE));
    assert.deepStrictEqual(r.coverage, { total: 28, exempt: 1, consumed: 27, applied: 25 });
    assert.equal(ra.assertKernelCoverage(r.coverage), true);
    assert.deepStrictEqual(r.exemptKeys, ['range_base_by_category']);
    assert.equal(r.consumedKernelKeys.length, 27);
    assert.equal(r.appliedAdapterKeys.length, 25);
    assert.equal(r.mergedKeys.length, 4, '两处合并组共 4 个源键');
    assert.equal(Object.prototype.hasOwnProperty.call(r.rules, 'range_base_by_category'), false,
        '射程基准表不得在 combat 侧落地第二份');

    // D14：kernel 默认值归一化后必须与 adapter 默认值逐键严格相等（行为零变化）
    const expected = {};
    for (const k of r.appliedAdapterKeys) expected[k] = ra.DEFAULTS[k];
    assert.deepStrictEqual(r.rules, expected);
});

test('规格1/9：未接线时 getRules() 与 DEFAULTS 逐键严格相等（D14 行为零变化、本波不启用注入）', () => {
    assert.deepStrictEqual(ra.getRules(), ra.DEFAULTS);
    // equipmentDurability.cjs 的 6 个真实消费键保持现行值
    for (const [k, v] of Object.entries({
        armor_absorb_per_hit: 3, fixed_durability: 5, special_armor_reduction: 3,
        thruster_broken_mobility_factor: 0.5, round_durability_cost: 1, usage_durability_cost: 1,
    })) {
        assert.equal(ra.getRule(k), v, `${k} 未接线时必须保持现行默认值`);
    }
});

/**
 * ★ 补充裁决②：DEFAULTS 30 键默认值全量快照（第一波临时冻结保护）。
 * 背景：实测 freezeCheck(EXPECTED_DEFAULTS, ra.DEFAULTS) = 9 frozen / 22 unwired / 0 MISMATCH，
 * 默认值与任务书零冲突，但当时完全没有「防偷偷改值」的保护；第二波接线后这些值会被真实消费，
 * 缺口必须在接线前堵上。这里纯测试侧硬编码一份基线（不 import shared-kernel、不改生产代码），
 * 第二波由主代理把 E 侧冻结门禁正式扩展到 rulesAdapter.DEFAULTS。
 * 与规格 8「注入后生效键数断言」互补：一个守「注入有没有落地」，一个守「基线有没有被偷偷改」。
 */
const EXPECTED_DEFAULTS_SNAPSHOT = Object.freeze({
    mobility_diff_cap: 5,
    crit_enabled: false,
    crit_probability: 1 / 3,
    crit_threshold: 5,
    crit_multiplier_min: 0.8,
    crit_multiplier_max: 1.5,
    roll_multiplier_enabled: true,
    roll_multiplier_tiers: [0.6, 0.7, 0.8, 0.9, 1.0, 1.1],
    guaranteed_damage: 1,
    armor_damage_kinds: ['kinetic', 'beam'],
    weapon_counter_penalty: -2,
    resistance_fixed_reduction: 2,
    full_armor_reduction: 3,
    coating_reduction: 3,
    armor_absorb_per_hit: 3,
    special_armor_reduction: 3,
    unit_hp_mult: 5,
    unit_hp_flat: 20,
    royroy_hp_mult: 3,
    weapon_durability_mult: 1,
    thruster_durability_mult: 1,
    fixed_durability: 5,
    equipment_hp_mult: 2,
    round_durability_cost: 1,
    usage_durability_cost: 1,
    thruster_mobility_defense_bonus: 4,
    thruster_broken_mobility_factor: 0.5,
    fire_cover_shape: [5, 5],
    fire_cover_exclusions: ['守护', '全覆式装甲', '抗性涂层'],
    ai_difficulty_multipliers: {
        easy: { damage: 0.8, received: 1.2 },
        normal: { damage: 1.0, received: 1.0 },
        hard: { damage: 1.1, received: 0.9 },
    },
});

test('补充裁决②：DEFAULTS 30 键默认值全量快照冻结（防偷偷改值，第一波临时保护）', () => {
    assert.equal(Object.keys(EXPECTED_DEFAULTS_SNAPSHOT).length, 30);
    assert.equal(ra.RULES_KEYS.length, 30);
    assert.deepStrictEqual(Object.keys(ra.DEFAULTS), Object.keys(EXPECTED_DEFAULTS_SNAPSHOT),
        '键集合与顺序必须与快照一致（增删键同样要拦）');
    assert.deepStrictEqual(ra.DEFAULTS, EXPECTED_DEFAULTS_SNAPSHOT,
        'D14：默认值 = 现行行为值；任何改动须走独立裁决并同步本快照');
    // DEFAULTS 必须深冻结（生产侧防误改），含嵌套数组 / 对象
    assert.equal(Object.isFrozen(ra.DEFAULTS), true);
    assert.equal(Object.isFrozen(ra.DEFAULTS.roll_multiplier_tiers), true);
    assert.equal(Object.isFrozen(ra.DEFAULTS.ai_difficulty_multipliers.easy), true);
    assert.equal(Object.isFrozen(ra.DEFAULTS.fire_cover_exclusions), true);
    // 6 个耐久实际消费键 + D15 两个开关在快照里逐键点名复核
    for (const [k, v] of Object.entries({
        armor_absorb_per_hit: 3, fixed_durability: 5, special_armor_reduction: 3,
        thruster_broken_mobility_factor: 0.5, round_durability_cost: 1, usage_durability_cost: 1,
        crit_enabled: false, roll_multiplier_enabled: true,
    })) {
        assert.equal(ra.DEFAULTS[k], v, `${k} 快照值`);
    }
});

test('规格2 反向：未登记 kernel 键必须抛错，禁止静默忽略', () => {
    const bad = clone(KERNEL_SAMPLE);
    bad.some_new_kernel_key = 42;
    assert.throws(() => ra.normalizeKernelRules(bad), RangeError);
    assert.throws(() => ra.normalizeKernelRules({ definitely_not_a_kernel_key: 1 }), RangeError);
    // 豁免键本身不抛错
    assert.doesNotThrow(() => ra.normalizeKernelRules({ range_base_by_category: { melee: 1 } }));
    // 输入形状错误也抛错（Promise / 数组 / null）
    assert.throws(() => ra.normalizeKernelRules(null), TypeError);
    assert.throws(() => ra.normalizeKernelRules([]), TypeError);
    assert.throws(() => ra.normalizeKernelRules(Promise.resolve({})), TypeError);
});

/* ── 5. P0 必映射 ──────────────────────────────────────────── */
test('规格5 P0：durability_turn_decay → round_durability_cost（改了内核值线上必须跟着变）', () => {
    assert.equal(ra.KERNEL_KEY_MAP.durability_turn_decay, 'round_durability_cost');
    assert.deepStrictEqual([...ra.KERNEL_P0_KEYS], ['durability_turn_decay']);
    const s = clone(KERNEL_SAMPLE);
    s.durability_turn_decay = 3;
    const r = ra.normalizeKernelRules(s);
    assert.equal(r.rules.round_durability_cost, 3);
    assert.equal(ra.getRule('round_durability_cost'), 1, '未接线时仍为现行默认值（本波不启用注入）');
    // 端到端：经归一化后注入，consumeRoundDurability 的真实数值来源随之改变
    ra.setOverrideProvider(() => r.rules);
    assert.equal(ra.getRule('round_durability_cost'), 3);
});

/* ── 4. 两处多对一 ─────────────────────────────────────────── */
test('规格4：合并键源值相等时收敛为 1 键；不等时显式抛错（两处各测）', () => {
    const base = ra.normalizeKernelRules(clone(KERNEL_SAMPLE));
    assert.equal(base.rules.fixed_durability, 5);
    assert.equal(base.rules.equipment_hp_mult, 2);
    assert.equal(base.appliedAdapterKeys.filter(k => k === 'fixed_durability').length, 1);

    for (const [badKey, target] of [
        ['durability_backpack_fixed', 'fixed_durability'],
        ['hp_backpack_factor', 'equipment_hp_mult'],
    ]) {
        const s = clone(KERNEL_SAMPLE);
        s[badKey] = 99;
        assert.throws(() => ra.normalizeKernelRules(s), RangeError, `${badKey} 与同组源值不等必须抛错`);
        assert.equal(target, ra.KERNEL_MERGED_GROUPS.find(g => g.sources.includes(badKey)).target);
    }
    // 只给一个源键也合法（合并组不要求两个都在）
    const one = ra.normalizeKernelRules({ durability_backpack_fixed: 7 });
    assert.equal(one.rules.fixed_durability, 7);
    assert.equal(one.coverage.consumed, 1);
    assert.deepStrictEqual([...ra.KERNEL_MERGED_GROUPS].map(g => g.target),
        ['fixed_durability', 'equipment_hp_mult']);
});

/* ── 3. 值形状归一化：正向 + 反向，四处 ─────────────────────── */
test('规格3 正向①：armor_apply_by_damage_kind 对象 → armor_damage_kinds 类别数组', () => {
    const s = clone(KERNEL_SAMPLE);
    s.armor_apply_by_damage_kind = { kinetic: 1, beam: 1, plasma: 1 };
    const r = ra.normalizeKernelRules(s);
    assert.deepStrictEqual(r.rules.armor_damage_kinds, ['kinetic', 'beam', 'plasma']);
});
test('规格3 反向①：armor_apply_by_damage_kind 形状错误必须抛错', () => {
    for (const bad of [['kinetic', 'beam'], { kinetic: true }, '{"kinetic":1}', null]) {
        const s = clone(KERNEL_SAMPLE);
        s.armor_apply_by_damage_kind = bad;
        assert.throws(() => ra.normalizeKernelRules(s), TypeError);
    }
});

test('规格3 正向②：coverage_shape 对象 → fire_cover_shape 数组（补上一封实测到的第 4 处差异）', () => {
    const s = clone(KERNEL_SAMPLE);
    s.coverage_shape = { width: 7, height: 9 };
    const r = ra.normalizeKernelRules(s);
    assert.deepStrictEqual(r.rules.fire_cover_shape, [7, 9]);
    assert.ok(ra.KERNEL_SHAPE_KEYS.includes('coverage_shape'));
});
test('规格3 反向②：coverage_shape 形状错误必须抛错', () => {
    for (const bad of [[5, 5], { width: 5 }, { width: '5', height: 5 }, null]) {
        const s = clone(KERNEL_SAMPLE);
        s.coverage_shape = bad;
        assert.throws(() => ra.normalizeKernelRules(s), TypeError);
    }
});

test('规格3 正向③/补充裁决：coverage_excluded_skills 中文名数组只做键名映射直通，删除中英名转换', () => {
    const cn = ra.normalizeKernelRules(clone(KERNEL_SAMPLE));
    // kernel 与 adapter 值完全一致：原样落地到 fire_cover_exclusions，逐值不变
    assert.deepStrictEqual(cn.rules.fire_cover_exclusions, ra.DEFAULTS.fire_cover_exclusions);
    assert.deepStrictEqual(cn.rules.fire_cover_exclusions, KERNEL_SAMPLE.coverage_excluded_skills);
    // 补充裁决：删除中英名别名转换——任何字符串数组都原样透传，绝不改写值
    const arbitrary = clone(KERNEL_SAMPLE);
    arbitrary.coverage_excluded_skills = ['守护', '新技能A', 'guard'];
    const r = ra.normalizeKernelRules(arbitrary);
    assert.deepStrictEqual(r.rules.fire_cover_exclusions, ['守护', '新技能A', 'guard']);
    // 英文别名表已从生产代码删除、不再导出（避免多做转换反而引入 bug）
    assert.equal(Object.prototype.hasOwnProperty.call(ra, 'COVERAGE_EN_ALIASES'), false);
    assert.equal(ra.COVERAGE_EN_ALIASES, undefined);
});
test('规格3 反向③：coverage_excluded_skills 形状错误（非数组/非字符串元素）必须抛错', () => {
    for (const bad of [{ guard: true }, ['守护', 42], 'guard', ['', '守护']]) {
        const s = clone(KERNEL_SAMPLE);
        s.coverage_excluded_skills = bad;
        assert.throws(() => ra.normalizeKernelRules(s), TypeError);
    }
});

// 顶层形状兼容（都是三档对象，无对象↔数组结构转换）；仅「字段级改名/投影」
// damage_multiplier→damage、taken_damage_multiplier→received，其余 3 维丢弃。
// 若只改外层键名而不投影，消费端读 damage/received 会拿到 undefined（kernel 权威契约）。
test('规格3 正向④/补充裁决：ai_difficulty 顶层形状兼容，仅字段级改名投影（非结构转换）', () => {
    const r = ra.normalizeKernelRules(clone(KERNEL_SAMPLE));
    assert.deepStrictEqual(r.rules.ai_difficulty_multipliers, ra.DEFAULTS.ai_difficulty_multipliers);
    assert.deepStrictEqual(Object.keys(r.rules.ai_difficulty_multipliers), ['easy', 'normal', 'hard']);
    // 投影后内层只剩 damage / received 两维（不是原样灌入五维对象）
    assert.deepStrictEqual(Object.keys(r.rules.ai_difficulty_multipliers.easy).sort(), ['damage', 'received']);
    assert.equal(r.rules.ai_difficulty_multipliers.easy.damage, 0.8);
    assert.equal(r.rules.ai_difficulty_multipliers.easy.received, 1.2);
    const s = clone(KERNEL_SAMPLE);
    s.ai_difficulty.hard.damage_multiplier = 2.5;
    assert.equal(ra.normalizeKernelRules(s).rules.ai_difficulty_multipliers.hard.damage, 2.5);
});
test('规格3 反向④：ai_difficulty 缺投影字段 / 非三档 / 非对象必须抛错', () => {
    const s1 = clone(KERNEL_SAMPLE);
    delete s1.ai_difficulty.hard.taken_damage_multiplier;
    assert.throws(() => ra.normalizeKernelRules(s1), TypeError);
    const s2 = clone(KERNEL_SAMPLE);
    delete s2.ai_difficulty.hard;
    assert.throws(() => ra.normalizeKernelRules(s2), TypeError);
    const s3 = clone(KERNEL_SAMPLE);
    s3.ai_difficulty = [{ damage_multiplier: 1, taken_damage_multiplier: 1 }];
    assert.throws(() => ra.normalizeKernelRules(s3), TypeError);
});

/* ── 7. provider 同步契约 ──────────────────────────────────── */
test('规格7：async 函数 / Promise provider 明确拒绝；同步 provider 生效', () => {
    assert.throws(() => ra.setOverrideProvider(async () => ({})), TypeError, 'async 函数注册即拒绝');
    assert.throws(() => ra.setOverrideProvider(Promise.resolve({})), TypeError, '非函数注册拒绝');

    ra.setOverrideProvider(() => Promise.resolve({ crit_enabled: true }));
    assert.throws(() => ra.getRules(), TypeError, '返回 Promise 调用时拒绝（不再静默跳过）');
    ra.clearOverrideProvider();

    ra.setOverrideProvider(() => ({ crit_enabled: true }));
    assert.equal(ra.getRules().crit_enabled, true);
    // 严格 provider：未知 adapter 键抛错，杜绝「接线了但没生效」
    ra.setOverrideProvider(() => ({ not_a_rule: 1 }));
    assert.throws(() => ra.getRules(), RangeError);
    ra.clearOverrideProvider();
    assert.equal(ra.getRules().crit_enabled, ra.DEFAULTS.crit_enabled, '清除 provider 后回到默认值');
});

/* ── 8. 注入后生效键数断言 ─────────────────────────────────── */
test('规格8/9：全量哨兵注入后 25 键全部生效、5 独有键保持默认、豁免键不落地', () => {
    const s = clone(KERNEL_SAMPLE);
    for (const [k, v] of Object.entries(s)) {
        if (k === 'range_base_by_category') { s[k] = { melee: 9, ranged: 9, auto: 9 }; continue; }
        if (typeof v === 'number') s[k] = v + 100;
        else if (typeof v === 'boolean') s[k] = !v;
    }
    s.dice_multiplier_tiers = [1.1, 1.2, 1.3, 1.4, 1.5, 1.6];
    s.armor_apply_by_damage_kind = { plasma: 1, kinetic: 1, beam: 1 };
    s.coverage_shape = { width: 7, height: 9 };
    s.coverage_excluded_skills = ['守护', '抗性涂层']; // kernel 契约本就是中文名，只做键名映射直通
    s.ai_difficulty = {
        easy: { think_delay_ms: 1, randomness: 0, accuracy: 0.1, damage_multiplier: 2.1, taken_damage_multiplier: 2.2 },
        normal: { think_delay_ms: 2, randomness: 0, accuracy: 0.2, damage_multiplier: 2.3, taken_damage_multiplier: 2.4 },
        hard: { think_delay_ms: 3, randomness: 0, accuracy: 0.3, damage_multiplier: 2.5, taken_damage_multiplier: 2.6 },
    };
    // 两处合并键的两个源值因统一 +100 仍相等，合法

    const r = ra.normalizeKernelRules(s, { expectConsumed: 27 });
    assert.deepStrictEqual(r.coverage, { total: 28, exempt: 1, consumed: 27, applied: 25 });
    assert.equal(ra.assertKernelCoverage(r.coverage), true);

    // 本波测试内临时注入以验证覆盖率；生产侧接线仍留第二波（规格9）
    ra.setOverrideProvider(() => r.rules);
    const got = ra.getRules();
    let changed = 0;
    for (const k of r.appliedAdapterKeys) {
        if (JSON.stringify(got[k]) !== JSON.stringify(ra.DEFAULTS[k])) changed++;
    }
    assert.equal(changed, 25, '25 个落地键必须全部真实生效（防 B1 式静默断链）');
    assert.equal(got.round_durability_cost, 101, 'P0 键同样真实生效');
    for (const k of ra.COMBAT_ONLY_KEYS) {
        assert.deepStrictEqual(got[k], ra.DEFAULTS[k], `${k} 是 combat 独有，kernel 注入不应改变它`);
    }
    assert.equal(Object.prototype.hasOwnProperty.call(got, 'range_base_by_category'), false,
        '豁免键不得在 adapter 落地第二份射程基准表');
    ra.clearOverrideProvider();
});

test('规格8：生效键数不足 / coverage 被篡改时直接失败，不 console.warn', () => {
    const s = clone(KERNEL_SAMPLE);
    delete s.durability_turn_decay; // 少一个 P0 键
    assert.throws(() => ra.normalizeKernelRules(s, { expectConsumed: 27 }), /生效键数不足/);
    const r = ra.normalizeKernelRules(clone(KERNEL_SAMPLE));
    assert.throws(() => ra.assertKernelCoverage({ ...r.coverage, consumed: 26 }), /生效键数断言失败/);
    assert.throws(() => ra.assertKernelCoverage(null), TypeError);
});

/**
 * 验收（主代理统一执行）：
 *   npm run test:glossary
 *   node --test services/combat-service/test/b1-status-anchor.test.cjs \
 *              services/combat-service/test/equipment-durability-round.test.cjs
 *   node --test services/combat-service/test/rules-adapter-key-map.test.cjs
 *   md5 -q services/combat-service/src/config/glossary-skill-config.json   # 7bba17c9b5a0162abc327fb91cbac4b3（M44 火力覆盖 B 数据层）
 */
