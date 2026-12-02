/**
 * equipment-durability-round.test.cjs — S1 第一波 B 组（combat-core）耐久口径单元测试
 * ------------------------------------------------------------------
 * 覆盖《S1施工任务书》交付 2（D13 / 2026-12-03 用户裁定）与交付 3（D9/D14 数值适配层）：
 *   1. 载具每过自己一个回合 −1（与是否被攻击无关）
 *   2. 背包每过自己一个回合 −1；武器/防具/Royroy 不受 consumeRoundDurability 影响
 *   3. 同一 settlementId 不重复扣、Set 去重（同槽登记多次只扣 1）
 *   4. 预览/预演不扣（preview 不写状态、不标记结算 id，真实结算随后照常扣）
 *   5. 适配层默认值 = 现行行为值；环境变量覆盖可调且默认值可恢复
 *
 * 运行：node --test services/combat-service/test/equipment-durability-round.test.cjs
 * 或：  node services/combat-service/test/equipment-durability-round.test.cjs
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const durability = require(path.join(CORE, 'equipmentDurability.cjs'));
const rulesAdapter = require(path.join(CORE, 'rulesAdapter.cjs'));

/** 构造带新模型 equipState 的单位（slot 显式声明，避免与默认 left/right/extra 槽混淆） */
function makeUnit(id, equipList, extra = {}) {
    return {
        id,
        unit_id: id,
        hp: 30,
        attack: 10,
        defense: 0,
        mobility: 6,
        statusEffects: [],
        equipState: equipList.map((e, i) => ({
            slot: e.slot || `slot_${i}`,
            name: e.slot || `slot_${i}`,
            type: e.type,                     // 中文类型，register() 内 TYPE_MAP 映射
            durability: e.durability,
            maxDurability: e.maxDurability ?? e.durability,
            hp: e.hp ?? 0,
            maxHp: e.hp ?? 0,
            attack: e.attack || 0,
            defense: e.defense || 0,
            mobility: e.mobility || 0,
            destroyed: false,
        })),
        ...extra,
    };
}

const SLOT = {
    weapon: 'w1',
    armor: 'a1',
    thruster: 't1',
    support: 's1',
};

function standardUnit(id = 'u1') {
    return makeUnit(id, [
        { slot: SLOT.weapon, type: '武器', durability: 3 },
        { slot: SLOT.armor, type: '防具', durability: 5 },
        { slot: SLOT.thruster, type: '载具', durability: 3 },
        { slot: SLOT.support, type: '背包', durability: 5 },
    ]);
}

function beforeEach() {
    durability.reset();
    rulesAdapter.clearOverrideProvider();
    rulesAdapter.clearCache();
    for (const k of Object.keys(process.env)) {
        if (k.startsWith(rulesAdapter.RULE_ENV_PREFIX)) delete process.env[k];
    }
    delete process.env[rulesAdapter.RULES_JSON_ENV];
    delete process.env[rulesAdapter.RULES_FILE_ENV];
}

test('载具：每过自己一个回合扣 1，与是否被攻击无关；武器/防具不受影响', () => {
    beforeEach();
    const u = standardUnit('round-vehicle');
    durability.register(u);

    const r1 = durability.consumeRoundDurability(u);
    assert.equal(r1.round_cost, 1, '默认每回合扣减值应为 1');
    assert.equal(r1.changes.length, 2, '载具 + 背包两个槽位各扣 1');
    assert.equal(durability.getDurability(u, SLOT.thruster), 2, '载具 3→2');
    assert.equal(durability.getDurability(u, SLOT.weapon), 3, '武器不受回合扣减影响');
    assert.equal(durability.getDurability(u, SLOT.armor), 5, '防具不受回合扣减影响');
    assert.equal(u.equipState[2].durability, 2, 'equipState 同步回写，供前端耐久条展示');
    assert.ok(r1.message.includes('回合耐久结算'), '返回信息便于写战报');

    // 第二次「自己的回合」，依然没有任何攻击发生 → 再扣 1
    const r2 = durability.consumeRoundDurability(u);
    assert.equal(durability.getDurability(u, SLOT.thruster), 1);
    assert.equal(r2.total_consumed, 2);
    assert.equal(durability.getDurability(u, SLOT.weapon), 3);
    assert.equal(durability.getDurability(u, SLOT.armor), 5);
});

test('背包：每过自己一个回合扣 1；Royroy 单位无载具/背包时零扣减', () => {
    beforeEach();
    const u = standardUnit('round-backpack');
    durability.register(u);

    const r = durability.consumeRoundDurability(u);
    const support = r.changes.find(c => c.slot === SLOT.support);
    assert.ok(support, '背包槽必须出现在扣减明细中');
    assert.equal(support.type, 'support');
    assert.equal(support.before, 5);
    assert.equal(support.after, 4);
    assert.equal(support.consumed, 1);
    assert.equal(durability.getDurability(u, SLOT.support), 4);
    assert.equal(u.equipState[3].durability, 4);

    // Royroy 单位（只有武器 + 防具）：本方法只按装备类型过滤，不把 Royroy 当装备槽
    const royroy = makeUnit('royroy-1', [
        { slot: SLOT.weapon, type: '武器', durability: 3 },
        { slot: SLOT.armor, type: '防具', durability: 5 },
    ], { unit_type: 'royroy', is_royroy: true });
    durability.register(royroy);
    const rr = durability.consumeRoundDurability(royroy);
    assert.equal(rr.changes.length, 0, 'Royroy 不受此方法影响');
    assert.equal(rr.total_consumed, 0);
    assert.equal(durability.getDurability(royroy, SLOT.weapon), 3);
    assert.equal(durability.getDurability(royroy, SLOT.armor), 5);
});

test('D13：同一次结算每槽扣 1、Set 去重；同一 settlementId 不重复扣', () => {
    beforeEach();
    const u = standardUnit('usage-dedup');
    durability.register(u);

    // 同一槽位在结算链里被读到 3 次（武器数值参与攻击力/机动/命中判定）→ 只扣 1
    assert.equal(durability.registerUsage(u, SLOT.weapon).registered, true);
    assert.equal(durability.registerUsage(u, SLOT.weapon).registered, false, '重复登记由 Set 去重');
    assert.equal(durability.registerUsage(u, SLOT.weapon).reason, 'already_registered');
    assert.equal(durability.registerUsage(u, SLOT.thruster).registered, true);

    const r = durability.commitUsage(u, 'settlement-A');
    assert.equal(r.committed, true);
    assert.equal(r.changes.length, 2, '两个不同槽位各扣 1');
    assert.equal(durability.getDurability(u, SLOT.weapon), 2);
    assert.equal(durability.getDurability(u, SLOT.thruster), 2);
    assert.equal(r.total_consumed, 2);
    assert.ok(r.message.includes('settlement-A'), '返回扣减明细便于写战报');

    // 同一 settlementId 再次提交（重试/重复回调）→ 幂等，绝不第二次扣
    const dup = durability.commitUsage(u, 'settlement-A');
    assert.equal(dup.committed, false);
    assert.equal(dup.reason, 'duplicate_settlement');
    assert.deepEqual(dup.changes, []);
    assert.equal(durability.getDurability(u, SLOT.weapon), 2);
    assert.equal(durability.getDurability(u, SLOT.thruster), 2);

    // 新的结算 id 可正常再扣（证明去重是按 settlementId 而非全局冻结）
    durability.registerUsage(u, SLOT.support);
    const r2 = durability.commitUsage(u, 'settlement-B');
    assert.equal(r2.committed, true);
    assert.equal(durability.getDurability(u, SLOT.support), 4);
});

test('D13：预览/预演不扣（登记无副作用），真实结算随后照常扣', () => {
    beforeEach();
    const u = standardUnit('usage-preview');
    durability.register(u);

    durability.registerUsage(u, SLOT.weapon);
    durability.registerUsage(u, SLOT.armor);

    const pv = durability.commitUsage(u, 'preview-1', { preview: true });
    assert.equal(pv.committed, false);
    assert.equal(pv.preview, true);
    assert.equal(pv.reason, 'preview_no_commit');
    assert.equal(pv.planned.length, 2);
    assert.deepEqual(pv.changes, []);
    assert.equal(durability.getDurability(u, SLOT.weapon), 3, '预览不写状态');
    assert.equal(durability.getDurability(u, SLOT.armor), 5, '预览不写状态');
    assert.equal(u.equipState[0].durability, 3, '预览不回写 equipState');

    // 预览不标记 settlementId：用同一 id 走真实结算仍能扣（不是「预览把 id 占了」）
    const real = durability.commitUsage(u, 'preview-1');
    assert.equal(real.committed, true);
    assert.equal(real.changes.length, 2);
    assert.equal(durability.getDurability(u, SLOT.weapon), 2);
    assert.equal(durability.getDurability(u, SLOT.armor), 4);

    // 结算链失败/预览结束后可显式丢弃登记，避免泄漏到下一次结算
    durability.registerUsage(u, SLOT.thruster);
    assert.equal(durability.discardUsage(u).discarded, 1);
    assert.equal(durability.commitUsage(u, 'settlement-X').changes.length, 0);
    assert.equal(durability.getDurability(u, SLOT.thruster), 3);
});

test('D9/D14：适配层默认值 = 现行行为值，环境变量覆盖可调且可恢复', () => {
    beforeEach();
    const rules = rulesAdapter.getRules();
    assert.equal(rules.mobility_diff_cap, 5);
    assert.equal(rules.crit_enabled, false, 'D15 暴击开关默认关');
    assert.equal(rules.roll_multiplier_enabled, true, 'D15 投骰倍率开关默认开');
    assert.deepEqual(rules.roll_multiplier_tiers, [0.6, 0.7, 0.8, 0.9, 1.0, 1.1]);
    assert.equal(rules.guaranteed_damage, 1);
    assert.equal(rules.armor_absorb_per_hit, 3);
    assert.equal(rules.round_durability_cost, 1);
    assert.ok(rulesAdapter.RULES_KEYS.includes('usage_durability_cost'));

    // 默认口径下「防具每次抵消 3」行为零变化
    // 注意：applyDamage 只认固定三槽（left_hand/right_hand/extra），此处用 left_hand 命名槽位
    const defender = makeUnit('adapter-armor', [
        { slot: 'left_hand', type: '防具', durability: 5, hp: 10 },
    ]);
    durability.register(defender);
    const r0 = durability.applyDamage(defender, 10, 'kinetic');
    assert.equal(r0.absorbed, 3);
    assert.equal(r0.remaining_damage, 7);
    assert.equal(durability.getDurability(defender, 'left_hand'), 4);

    // 环境变量覆盖：可调 + 按结算链生效
    process.env[rulesAdapter.RULE_ENV_PREFIX + 'ROUND_DURABILITY_COST'] = '2';
    assert.equal(rulesAdapter.getRule('round_durability_cost'), 2);
    const u = standardUnit('adapter-override');
    durability.register(u);
    const r = durability.consumeRoundDurability(u);
    assert.equal(durability.getDurability(u, SLOT.thruster), 1, '载具 3→1（覆盖为每回合 2）');
    assert.equal(durability.getDurability(u, SLOT.support), 3, '背包 5→3（覆盖为每回合 2）');
    assert.equal(r.round_cost, 2);

    // 注入式覆盖源（第二波 shared-kernel 接线点）优先级低于单键 env
    rulesAdapter.setOverrideProvider(() => ({ round_durability_cost: 7, guaranteed_damage: 9 }));
    assert.equal(rulesAdapter.getRule('round_durability_cost'), 2, '单键 env 优先级最高');
    assert.equal(rulesAdapter.getRule('guaranteed_damage'), 9, '注入源生效');

    delete process.env[rulesAdapter.RULE_ENV_PREFIX + 'ROUND_DURABILITY_COST'];
    rulesAdapter.clearOverrideProvider();
    assert.equal(rulesAdapter.getRule('round_durability_cost'), 1, '清除覆盖后回到现行默认值');
    // 默认值对象不可被调用方改写
    assert.throws(() => { rulesAdapter.DEFAULTS.guaranteed_damage = 99; }, TypeError);
});
