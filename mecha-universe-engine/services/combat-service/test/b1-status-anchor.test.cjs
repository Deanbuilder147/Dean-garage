/**
 * b1-status-anchor.test.cjs — B1「状态锚点补在了不跑的路上」防复发回归测试
 * ------------------------------------------------------------------
 * 在线 /attack 走 skillExecutor._executeAttackSkill 内联公式；damagePipe.cjs
 * 早已补齐 7 个 getMatchingStatus 锚点，但线上只消费 3 个 → 6 条声明 applies_on
 * 的词条（投掷/助攻/守护/阻碍/专注射击/抗性）状态挂上了、层数也会扣，伤害数字不变。
 *
 * 本测试三条防线：
 *   1. 源码层：从 skillExecutor.cjs **本文件**反向提取锚点，必须 7 个调用齐全
 *      （damagePipe 有而线上没有，正是 B1 的根因；全局白名单会掩盖这一点）。
 *   2. 行为层：给攻/守双方挂上 4 个缺失锚点的状态，线上内联公式必须真实改伤害，
 *      且 triggered_status 覆盖全部 7 个锚点（否则层数不会扣）。
 *   3. D17 方向层：按配置 modifier 分方向（damage_reduction 取负、其余取正），
 *      抗性 −2 / 守护 −5 / 助攻 +3 / 无状态 0；两侧（skillExecutor / damagePipe）
 *      同场景逐值相等，且 D17 源码块逐行等价（S3 合并时只需搬一份）。
 *
 * 运行：node --test services/combat-service/test/b1-status-anchor.test.cjs
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const SRC = fs.readFileSync(path.join(CORE, 'skillExecutor.cjs'), 'utf8');
const DP_SRC = fs.readFileSync(path.join(CORE, 'damagePipe.cjs'), 'utf8');
// 只读生产配置（MD5 红线），用于证明方向断言取自真实词条声明，而非测试里手写副本
const RAW_CFG = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../src/config/glossary-skill-config.json'), 'utf8'));
const ANCHOR_RE = /getMatchingStatus\([^,]+,\s*[^,]+,\s*'([^']+)'\)/g;
// ★ M53：前 7 个是伤害公式的锚点；第 8 个 'range' 是射程校验的锚点
//   （专注「下一次攻击射程 +1」），它不参与伤害公式，但同样必须由源码真实消费。
const EXPECTED = ['attack', 'attack_debuff_target', 'defense', 'mobility', 'damage_dealt', 'damage_taken', 'mobility', 'range'];

const _warn = console.warn;
console.warn = () => {}; // 装载期防御校验告警与本测试无关，静默
const SkillExecutor = require(path.join(CORE, 'skillExecutor.cjs'));
const DamagePipe = require(path.join(CORE, 'damagePipe.cjs'));
console.warn = _warn;

const U = (id, mobility = 6) => ({
    id, unit_id: id, q: 0, r: 0, hp: 30, mobility,
    melee: 10, ranged: 10, attack: 10, defense: 0, size: 'medium',
    statusEffects: [], skills: [], _meta: {},
});

function runAttack(attacker, defender) {
    const uf = {
        base_damage: 10, attack_stat: 'melee', damage_kind: 'kinetic',
        effects: [], label: 'b1-probe', no_roll_mult: true,
        success_bonus_damage: 0, maxRange: 1,
    };
    // 构造期即会 getGlossaryConfig()（内部装载期防御校验会 console.warn），一并静默
    const w = console.warn;
    console.warn = () => {};
    try {
        const exec = new SkillExecutor();
        return exec._executeAttackSkill('b1-probe', attacker, defender, uf, {}, { roll: 4 }, 0, 0, {});
    } finally {
        console.warn = w;
    }
}

test('B1 源码层：skillExecutor.cjs 本文件 7 个 getMatchingStatus 锚点齐全', () => {
    const found = [...SRC.matchAll(ANCHOR_RE)].map(m => m[1]);
    assert.deepStrictEqual(found, EXPECTED,
        '线上必须消费 7 个伤害锚点（mobility 攻/守各一次）+ 1 个射程锚点 range');
    for (const a of ['mobility', 'damage_dealt', 'damage_taken']) {
        assert.ok(found.includes(a), `缺失锚点 ${a} 会让 declares applies_on 的词条线上失效`);
    }
    assert.equal(found.filter(a => a === 'mobility').length, 2, 'mobility 必须攻方/守方各取一次');
});

test('B1 行为层：缺失锚点状态真实改伤害，且 triggered_status 覆盖全部锚点', () => {
    const clean = runAttack(U('atk'), U('def'));
    assert.equal(clean.final_damage, 10, '无状态时行为零变化（D14 基线）');
    assert.deepStrictEqual(clean.triggered_status, []);

    const attacker = U('atk2');
    const defender = U('def2');
    attacker.statusEffects.push({ id: 's_dd', applies_on: 'damage_dealt', value: 3 });
    attacker.statusEffects.push({ id: 's_mob_att', applies_on: 'mobility', value: 2 });
    defender.statusEffects.push({ id: 's_dt', applies_on: 'damage_taken', value: 5 });
    defender.statusEffects.push({ id: 's_mob_def', applies_on: 'mobility', value: -5 });
    const r = runAttack(attacker, defender);

    // +3(damage_dealt) +5(damage_taken) +4(机动差，内联公式既有 +4 封顶) = 12
    assert.equal(r.final_damage, 22, '输出侧/受伤侧/机动状态全部被线上公式消费');
    assert.ok(r.final_damage - clean.final_damage >= 8, '状态至少要产生可观测的伤害变化');
    for (const id of ['s_dd', 's_dt', 's_mob_att', 's_mob_def']) {
        assert.ok(r.triggered_status.includes(id), `${id} 必须进入 triggered_status 供调用方扣层数`);
    }
});

/* ── D17：按 modifier 分方向（damage_reduction 取负，其余取正） ───────── */

/** 递归收集某词条下声明 applies_on 的效果（只读配置，绝不写盘 / 不经 configLoader） */
function collectDecls(o, out = []) {
    if (Array.isArray(o)) {
        for (const v of o) collectDecls(v, out);
    } else if (o && typeof o === 'object') {
        if (typeof o.applies_on === 'string' && o.value != null) out.push(o);
        for (const v of Object.values(o)) collectDecls(v, out);
    }
    return out;
}

/** 状态实例直接取自生产配置（modifier / value 同源，避免测试手写副本漂移） */
function declFromConfig(skillKey, appliesOn, value) {
    const decl = collectDecls(RAW_CFG.skills[skillKey]).find(e => e.applies_on === appliesOn);
    assert.ok(decl, `配置 ${skillKey} 必须声明 ${appliesOn}`);
    assert.equal(Number(decl.value), value, `配置 ${skillKey}.${appliesOn} 的 value 应与方向断言一致`);
    return {
        id: `d17_${skillKey}`, applies_on: decl.applies_on,
        modifier: decl.modifier, value: Number(decl.value),
    };
}

/** damagePipe.calculate 中性场景：无防御/无暴击/无投骰，基线恒为 10 */
function pipeDamage(attackerStatus, defenderStatus) {
    const w = console.warn;
    console.warn = () => {};
    try {
        return DamagePipe.calculate({
            attack_type: 'melee', damage_kind: 'kinetic', suppressCrit: true,
            attacker: { melee: 10, attack: 10, mobility: 0, statusEffects: attackerStatus, bonuses: [] },
            defender: {
                mobility: 0, defense: 0, armor: 0,
                statusEffects: defenderStatus, equipment: {}, skills: [],
            },
            terrainDefs: {}, height_bonus_per_diff: 0,
        });
    } finally { console.warn = w; }
}

/**
 * 单条方向断言：两侧（skillExecutor 内联公式 / damagePipe 管道）同场景逐值相等，
 * 且 damagePipe 的 stages.damage_dealt_bonus / damage_taken_bonus 暴露同样的带符号值。
 */
function assertDirection({ name, skillKey, appliesOn, side, value, expected }) {
    const status = skillKey ? declFromConfig(skillKey, appliesOn, value) : null;
    const attackerStatus = (status && side === 'attacker') ? [status] : [];
    const defenderStatus = (status && side === 'defender') ? [status] : [];

    const a = U('atk_d17'), d = U('def_d17');
    a.statusEffects = attackerStatus;
    d.statusEffects = defenderStatus;
    const exec = runAttack(a, d);
    const pipe = pipeDamage(attackerStatus, defenderStatus);
    const execBase = runAttack(U('atk_base'), U('def_base')).final_damage;
    const pipeBase = pipeDamage([], []).final_damage;
    assert.equal(execBase, 10, `${name}：exec 基线必须 10`);
    assert.equal(pipeBase, 10, `${name}：pipe 基线必须 10`);

    assert.equal(exec.final_damage - execBase, expected, `${name}：线上公式增量方向`);
    assert.equal(pipe.final_damage - pipeBase, expected, `${name}：管道公式增量方向`);
    assert.equal(exec.final_damage, pipe.final_damage, `${name}：两侧同场景逐值相等`);
    assert.equal(pipe.stages.damage_dealt_bonus, side === 'attacker' ? expected : 0,
        `${name}：stages.damage_dealt_bonus`);
    assert.equal(pipe.stages.damage_taken_bonus, side === 'defender' ? expected : 0,
        `${name}：stages.damage_taken_bonus`);
    if (status) {
        assert.ok(exec.triggered_status.includes(status.id), `${name}：须计入 exec.triggered_status`);
        assert.ok(pipe.triggered_status.includes(status.id), `${name}：须计入 pipe.triggered_status`);
    }
}

// ★ M52：文档 7.4 已把「抗性」并入核心（防具固有判定），不再作为可选词条。
//   减伤方向（damage_reduction）由下面②守护覆盖；此处改为防回归守门：
//   谁要是把「抗性」当词条加回来，这条会立刻红。
test('D17 方向断言①：抗性词条已按文档 7.4 退场（减伤方向由守护覆盖）', () => {
    assert.equal(RAW_CFG.skills['抗性'], undefined,
        '「抗性」不应再作为词条存在（文档 7.4：已并入核心、变成防具的固有判定）');
    assert.ok(
        Array.isArray(RAW_CFG._meta && RAW_CFG._meta.retired_skills)
        && RAW_CFG._meta.retired_skills.some((r) => r && r.key === '抗性' && r.snapshot),
        '退场必须留底：_meta.retired_skills 里应有「抗性」的整份快照'
    );
});

test('D17 方向断言②：守护 damage_taken/damage_reduction/3 → −3（开守护不再更疼）', () => {
    // ★ M51：文档 5.2 把守护从「三次 -5」改为「五回合 -3」，数值随文档变更，方向断言同步
    assertDirection({ name: '守护', skillKey: '守护', appliesOn: 'damage_taken', side: 'defender', value: 3, expected: -3 });
});

test('D17 方向断言③：助攻 damage_dealt/damage_bonus/3 → +3', () => {
    assertDirection({ name: '助攻', skillKey: '助攻', appliesOn: 'damage_dealt', side: 'attacker', value: 3, expected: 3 });
});

test('D17 方向断言④：无状态 → 0（行为零变化，D14 基线不动）', () => {
    assertDirection({ name: '无状态', skillKey: null, appliesOn: null, side: null, value: 0, expected: 0 });
});

test('D17 反向护栏：投掷 damage_taken/vulnerability/5 仍为 +5（非 reduction 不得被误改成减伤）', () => {
    // M50：中文 archival 键「投掷」已并入 throw.design_record，运行条目改用英文键取样
    assertDirection({ name: '投掷', skillKey: 'throw', appliesOn: 'damage_taken', side: 'defender', value: 5, expected: 5 });
});

test('D17 源码层：damagePipe / skillExecutor 的 D17 块逐行等价，公式常数与 mobility 口径未动', () => {
    const extract = (src, label) => {
        const lines = src.split('\n');
        const s = lines.findIndex(l => l.includes('★ D17'));
        assert.ok(s >= 0, `${label} 必须存在 D17 块`);
        const e = lines.findIndex((l, i) => i > s && l.includes('const defenderMobilityMod'));
        assert.ok(e > s, `${label} D17 块必须覆盖 damageDealtBonus / damageTakenBonus / defenderMobilityMod`);
        return lines.slice(s, e + 1);
    };
    const execBlock = extract(SRC, 'skillExecutor');
    const pipeBlock = extract(DP_SRC, 'damagePipe');
    assert.ok(execBlock.length >= 10, 'D17 块不能是空壳');
    assert.deepStrictEqual(execBlock, pipeBlock, '两侧 reduce 逻辑必须逐行等价，S3 合并时才能只搬一份');

    for (const [label, src] of [['skillExecutor', SRC], ['damagePipe', DP_SRC]]) {
        assert.ok(src.includes("includes('reduction')"), `${label} 必须按 modifier 判定方向`);
        assert.ok(src.includes('signedStatusValue'), `${label} 必须共用同一带符号取值函数`);
        // mobility 未被 D17 改动：value 自带符号，仍直接相加
        assert.ok(src.includes('const mobilityBuffVal = _mobilityBuff.reduce((s, b) => s + (Number(b.value) || 0), 0);'),
            `${label} 的 mobility 攻方值不得被改动`);
    }
    // 不改公式常数：内联公式机动优势封顶仍为 +4
    assert.ok(SRC.includes('if (mobilityMod > 4) { mobilityMod = 4; mobilityCapped = true; }'),
        '机动差封顶 +4 属 S3 单通道议题，本波不得改');
});
