/**
 * rulesAdapter.cjs — 战斗数值「适配层」（S1 第一波 · D9 / D14 / D15）
 * ------------------------------------------------------------------
 * 定位：
 *   把 combat-service 本模块用到的战斗数值集中到一处，代码一律读本适配层，
 *   禁止散落硬编码；运行时可经「环境变量 / JSON 覆盖」调整，界面调整入口
 *   留待第二波接线。
 *
 * 本波次的边界（严格遵守《S1施工任务书》）：
 *   - 默认值 = 现行行为值（D14）：接入后「行为零变化」，任何默认值与线上不符都算违规。
 *   - D15：暴击开关默认「关」、投骰倍率开关默认「开」（线上内联公式无暴击、有投骰）。
 *   - 公式单通道是 S3：本文件只提供「读数值」的能力，不改写 damagePipe /
 *     skillExecutor 的公式结构，也不把两条伤害通道合并。
 *   - 不 import shared-kernel 的新模块（A 代理并行产出中）。第二波由主代理通过
 *     setOverrideProvider() 注入 shared-kernel/rulesConfig 的读取函数完成接线。
 *   - 本波只把 equipmentDurability.cjs 里可直接替换的硬编码改为走本适配层。
 *
 * 覆盖优先级（低 → 高，后者覆盖前者）：
 *   1. DEFAULTS（现行行为值，冻结）
 *   2. setOverrideProvider(fn) 注入的覆盖（第二波 shared-kernel 接线点）
 *   3. MECHA_COMBAT_RULES_FILE 指定的 JSON 覆盖文件（按 mtime 缓存）
 *   4. MECHA_COMBAT_RULES_JSON 内联 JSON 覆盖
 *   5. MECHA_COMBAT_RULE_<大写键名> 单键环境变量（最高优先级，便于临时调参）
 *
 * 键名统一小写下划线，与项目约定一致；未知键在覆盖源里被忽略（不报错），
 * 便于第二波配置层新增键。
 *
 * ---------------------------------------------------------------
 * ★ 方案 A（2026-12-03 主代理裁决）：kernel 键名 / 值形状归一化层
 * ---------------------------------------------------------------
 * 背景（实测）：把 shared-kernel/rulesConfig 的 28 键对象直接喂给
 * setOverrideProvider，只有 6 个同名键生效，其余 22 键被静默忽略
 * （B9/N05/N06「界面改了、实战不生效」同类事故）。本层把「静默忽略」
 * 变成「显式可核查」：normalizeKernelRules() 对未登记键 / 形状错误 /
 * 合并键源值不等 / 异步 provider 一律抛错，绝不静默丢弃。
 *
 * 本波边界：只提供归一化 + 完整性断言，**不接线、不启用注入**。
 * 第二波接线范例（ESM 先解析，provider 必须同步返回普通对象）：
 *   const kernel = await import('.../shared-kernel/dist/rulesConfig.js');
 *   const { rules, coverage } = normalizeKernelRules(kernel.getRules());
 *   assertKernelCoverage(coverage);            // 生效键数不足直接失败
 *   setOverrideProvider(() => rules);           // 同步闭包，禁止返回 Promise
 * 本文件依旧**不 import shared-kernel**，保持 combat-service 独立。
 *
 * ★ 补充裁决（2026-12-03，与 10 条规格并行，冲突处以补充裁决为准）：
 *   - coverage_excluded_skills → fire_cover_exclusions：kernel 与 adapter **值完全一致**
 *     （都是中文名数组 ['守护','全覆式装甲','抗性涂层']），只做键名映射 + 数组形状校验，
 *     **删除此前的中英名别名转换**（COVERAGE_EN_ALIASES），避免多做转换反而引入 bug。
 *   - 结构性「真转换」仅两处：armor_apply_by_damage_kind（对象→类别数组）、
 *     coverage_shape（{width,height} 对象→[w,h] 数组）；两者各带正向 + 形状错误反向断言。
 *   - ai_difficulty：顶层三档对象形状兼容，不做结构性形状转换，仅「键名 + 字段名改名/投影」
 *     （damage_multiplier→damage、taken_damage_multiplier→received，其余 3 维丢弃）；
 *     否则 adapter 消费端读 damage/received 会拿到 undefined（kernel 权威契约）。
 *   - DEFAULTS 30 键默认值由 test/rules-adapter-key-map.test.cjs 的全量快照临时冻结保护，
 *     第二波由主代理把冻结门禁正式扩展到 rulesAdapter.DEFAULTS（本波不改生产代码）。
 *
 * ★ 仅 combat 侧存在的 5 键（RULES_KEYS 中 kernel 28 键无对应，不删不改名，
 *   **须纳入第二波数值调整面板的并集清单**，否则这 5 项不可调）：
 *     crit_threshold(5) / weapon_counter_penalty(-2) /
 *     special_armor_reduction(3) ★耐久实际消费键 /
 *     usage_durability_cost(1)   ★耐久实际消费键（D13 结算链每槽 −1） /
 *     thruster_broken_mobility_factor(0.5)
 */
'use strict';

const fs = require('node:fs');

const RULE_ENV_PREFIX = 'MECHA_COMBAT_RULE_';
const RULES_JSON_ENV = 'MECHA_COMBAT_RULES_JSON';
const RULES_FILE_ENV = 'MECHA_COMBAT_RULES_FILE';

/**
 * 现行行为默认值（D14 冻结基线）。
 * 出处：damagePipe.cjs / diceService.cjs / damageModifiers.cjs /
 *       equipmentDurability.cjs / aiDifficulty.cjs / 《S1施工任务书》§二、总计划 §9.7.4。
 */
const DEFAULTS = Object.freeze({
    // ── 机动差 ──────────────────────────────────────────────
    mobility_diff_cap: 5,               // damagePipe 阶段2 封顶 +5（skillExecutor 内联为 +4，S3 统一前不改）

    // ── 暴击（D15 默认关；线上 /attack 内联公式不消费暴击）──
    crit_enabled: false,
    crit_probability: 1 / 3,            // 1d6 >= 5 → 1/3 概率
    crit_threshold: 5,                  // damagePipe.checkCrit 现行阈值
    crit_multiplier_min: 0.8,
    crit_multiplier_max: 1.5,

    // ── 投骰倍率（D15 默认开；线上 skillExecutor 内联公式有六档）──
    roll_multiplier_enabled: true,
    roll_multiplier_tiers: [0.6, 0.7, 0.8, 0.9, 1.0, 1.1],

    // ── 保底伤害 ────────────────────────────────────────────
    guaranteed_damage: 1,

    // ── 护甲 / 武器克制（按攻击类别映射，可扩展，禁止 boolean）──
    armor_damage_kinds: ['kinetic', 'beam'],
    weapon_counter_penalty: -2,         // damagePipe WEAPON_COUNTER_PENALTY（抗性固定减数 2）
    resistance_fixed_reduction: 2,     // damageModifiers.cjs 抗性 { [kind]: 2 }
    full_armor_reduction: 3,            // 全覆式装甲对实体 −3
    coating_reduction: 3,              // 抗性涂层对光束 −3
    armor_absorb_per_hit: 3,            // 防具每次抵消伤害 3
    special_armor_reduction: 3,         // 全覆式装甲/抗性涂层每次额外抵消 3（equipmentDurability.applyDamage）

    // ── 结构值 → HP / 耐久换算（D10 裁定：机体 ×5+20，设定器 ×10 作废）──
    unit_hp_mult: 5,
    unit_hp_flat: 20,
    royroy_hp_mult: 3,
    weapon_durability_mult: 1,
    thruster_durability_mult: 1,
    fixed_durability: 5,               // 防具/背包/特殊装备固定耐久 5
    equipment_hp_mult: 2,             // 防具/背包独立 HP = 结构 ×2

    // ── 耐久消耗（2026-12-03 用户裁定 / D13）──
    round_durability_cost: 1,          // 载具/背包每过自己一个回合 −1（与是否被攻击无关）
    usage_durability_cost: 1,          // D13：结算链每登记槽位 −1
    thruster_mobility_defense_bonus: 4, // 载具被攻击时机动判定 +4
    thruster_broken_mobility_factor: 0.5, // equipmentDurability._onEquipmentBroken 现行折算系数

    // ── 火力覆盖 ────────────────────────────────────────────
    fire_cover_shape: [5, 5],
    fire_cover_exclusions: ['守护', '全覆式装甲', '抗性涂层'],

    // ── AI 三档难度倍率（aiDifficulty.cjs 现行值）──
    ai_difficulty_multipliers: {
        easy: { damage: 0.8, received: 1.2 },
        normal: { damage: 1.0, received: 1.0 },
        hard: { damage: 1.1, received: 0.9 },
    },
});

/** 键名清单（键名用小写下划线，供第二波配置层/数值调整面板枚举） */
const RULES_KEYS = Object.freeze(Object.keys(DEFAULTS));

/* ══════════════════════════════════════════════════════════════
 * 方案 A：kernel 28 键 → adapter 键的归一化契约（纯数据，不 import kernel）
 * ══════════════════════════════════════════════════════════════ */

/**
 * 显式豁免白名单：仅此一键不落地到 adapter。
 * 理由：《S1施工任务书》§四.3 禁止新增第二份射程基准表，
 * 唯一真相源是 shared-kernel/src/hexMath.ts 的 DEFAULT_RANGE_BY_CATEGORY。
 */
const KERNEL_EXEMPT_KEYS = Object.freeze(['range_base_by_category']);

/** kernel 权威键清单（顺序照 shared-kernel/src/rulesConfig.ts 的 DEFAULT_RULES / RULES_KEY_LIST） */
const KERNEL_RULES_EXPECTED_KEYS = Object.freeze([
    'range_base_by_category', 'mobility_diff_cap', 'crit_enabled', 'crit_probability',
    'crit_multiplier_min', 'crit_multiplier_max', 'dice_multiplier_enabled',
    'dice_multiplier_tiers', 'min_damage', 'armor_apply_by_damage_kind',
    'resistance_damage_reduction', 'full_armor_damage_reduction',
    'resistance_coating_damage_reduction', 'armor_absorb_per_hit',
    'durability_weapon_factor', 'durability_vehicle_factor',
    'durability_armor_fixed', 'durability_backpack_fixed',
    'hp_armor_factor', 'hp_backpack_factor', 'hp_mecha_factor',
    'hp_mecha_constant', 'hp_royroy_factor', 'durability_turn_decay',
    'vehicle_mobility_bonus_when_attacked', 'coverage_shape',
    'coverage_excluded_skills', 'ai_difficulty',
]);

/** 方向：kernel 键 → adapter 键（27 项；豁免 1 项不在此表） */
const KERNEL_KEY_MAP = Object.freeze({
    mobility_diff_cap: 'mobility_diff_cap',
    crit_enabled: 'crit_enabled',
    crit_probability: 'crit_probability',
    crit_multiplier_min: 'crit_multiplier_min',
    crit_multiplier_max: 'crit_multiplier_max',
    dice_multiplier_enabled: 'roll_multiplier_enabled',
    dice_multiplier_tiers: 'roll_multiplier_tiers',
    min_damage: 'guaranteed_damage',
    armor_apply_by_damage_kind: 'armor_damage_kinds',
    resistance_damage_reduction: 'resistance_fixed_reduction',
    full_armor_damage_reduction: 'full_armor_reduction',
    resistance_coating_damage_reduction: 'coating_reduction',
    armor_absorb_per_hit: 'armor_absorb_per_hit',
    durability_weapon_factor: 'weapon_durability_mult',
    durability_vehicle_factor: 'thruster_durability_mult',
    durability_armor_fixed: 'fixed_durability',
    durability_backpack_fixed: 'fixed_durability',
    hp_armor_factor: 'equipment_hp_mult',
    hp_backpack_factor: 'equipment_hp_mult',
    hp_mecha_factor: 'unit_hp_mult',
    hp_mecha_constant: 'unit_hp_flat',
    hp_royroy_factor: 'royroy_hp_mult',
    durability_turn_decay: 'round_durability_cost',
    vehicle_mobility_bonus_when_attacked: 'thruster_mobility_defense_bonus',
    coverage_shape: 'fire_cover_shape',
    coverage_excluded_skills: 'fire_cover_exclusions',
    ai_difficulty: 'ai_difficulty_multipliers',
});

/**
 * 两处多对一：本波**不拆键**（拆键改数据/公式语义，属 S2，须独立提交）。
 * 两个源键值不等时显式抛错，防止分别调「防具/背包」时静默丢一个。
 */
const KERNEL_MERGED_GROUPS = Object.freeze([
    Object.freeze({
        sources: Object.freeze(['durability_armor_fixed', 'durability_backpack_fixed']),
        target: 'fixed_durability',
    }),
    Object.freeze({
        sources: Object.freeze(['hp_armor_factor', 'hp_backpack_factor']),
        target: 'equipment_hp_mult',
    }),
]);

/** P0 必映射：漏了它「载具/背包每过自己回合 −1」在线上永远扣 1（改了配置不生效） */
const KERNEL_P0_KEYS = Object.freeze(['durability_turn_decay']);

/**
 * 需值级处理的 kernel 键（对应 KERNEL_SHAPE_ADAPTERS 条目）：
 *   - 结构性「真转换」两处（对象↔数组，补充裁决点名必须真做）：
 *     armor_apply_by_damage_kind、coverage_shape；
 *   - 顶层形状兼容、仅字段名投影（非结构转换）：ai_difficulty（五维→{damage,received}）；
 *   - 形状校验 + 键名映射直通（无值转换）：coverage_excluded_skills。
 * 形状不匹配一律抛错，绝不静默丢弃。
 */
const KERNEL_SHAPE_KEYS = Object.freeze([
    'armor_apply_by_damage_kind', 'coverage_shape',
    'coverage_excluded_skills', 'ai_difficulty',
]);

/** 仅 combat 侧存在的 5 键，须纳入第二波数值调整面板并集清单 */
const COMBAT_ONLY_KEYS = Object.freeze([
    'crit_threshold', 'weapon_counter_penalty',
    'special_armor_reduction', 'usage_durability_cost',
    'thruster_broken_mobility_factor',
]);

/** 全量注入时的预期接线覆盖（生效键数断言的基线） */
const KERNEL_EXPECTED_COVERAGE = Object.freeze({
    total: 28,      // kernel 全量键
    exempt: 1,      // range_base_by_category（故意不落地）
    consumed: 27,   // 被归一化函数实际消费的 kernel 键
    applied: 25,    // 落地到 adapter 的键（4 个合并源键收敛成 2 个 → 少 2）
});

/* ── 内部状态 ─────────────────────────────────────────────── */
let _overrideProvider = null;
let _fileCache = { path: null, mtimeMs: null, value: {} };
const _warnedUnknown = new Set();

/** 深冻结默认值，防止调用方误改基线 */
(function deepFreeze(o) {
    for (const v of Object.values(o)) {
        if (v && typeof v === 'object') deepFreeze(v);
    }
    Object.freeze(o);
})(DEFAULTS);

function clone(v) {
    return (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
}

/**
 * 按默认值的类型把覆盖值强制转换；非法值返回 undefined（保留当前层的值）。
 * 数组/对象支持 JSON 字符串；boolean 支持 true/false/1/0/on/off/yes/no。
 */
function coerce(raw, exemplar) {
    if (raw == null) return undefined;
    if (typeof exemplar === 'number') {
        const n = Number(raw);
        return Number.isFinite(n) ? n : undefined;
    }
    if (typeof exemplar === 'boolean') {
        if (typeof raw === 'boolean') return raw;
        const s = String(raw).trim().toLowerCase();
        if (s === 'true' || s === '1' || s === 'on' || s === 'yes') return true;
        if (s === 'false' || s === '0' || s === 'off' || s === 'no') return false;
        return undefined;
    }
    if (Array.isArray(exemplar) || (exemplar && typeof exemplar === 'object')) {
        let v = raw;
        if (typeof raw === 'string') {
            try { v = JSON.parse(raw); } catch (_e) { return undefined; }
        }
        if (Array.isArray(exemplar)) return Array.isArray(v) ? v : undefined;
        return (v && typeof v === 'object' && !Array.isArray(v)) ? v : undefined;
    }
    return String(raw);
}

/**
 * 把部分覆盖合并进 base。
 * @param {Object} opts - { strict?:boolean, label?:string }
 *   strict=true（provider 层）：未知键 / 类型形状不符一律**抛错**，禁止静默丢弃；
 *   strict=false（env / JSON 层）：保持第一波原有宽松行为，D14 零变化。
 */
function applyOverrides(base, patch, opts = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
    const strict = !!opts.strict;
    const label = opts.label || 'patch';
    for (const key of Object.keys(patch)) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
            if (strict) {
                throw new RangeError(
                    `[rulesAdapter] ${label} 含未声明的 adapter 键 "${key}"（防静默忽略：合法键见 RULES_KEYS，共 ${RULES_KEYS.length} 个）`,
                );
            }
            continue;
        }
        const v = coerce(patch[key], DEFAULTS[key]);
        if (v === undefined) {
            if (strict) {
                throw new TypeError(`[rulesAdapter] ${label} 键 "${key}" 覆盖值类型/形状不符，已明确拒绝`);
            }
            continue;
        }
        base[key] = v;
    }
    return base;
}

/** Promise / thenable 探测（provider 契约：禁止异步） */
function isThenable(v) {
    return !!v && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';
}

/* ── 值形状归一化：不是只改字符串名，形状不符一律抛错 ────────────── */
const KERNEL_SHAPE_ADAPTERS = Object.freeze({
    /** kernel { kinetic:1, beam:1 } → adapter ['kinetic','beam']（对象 → 类别数组） */
    armor_apply_by_damage_kind(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new TypeError('[rulesAdapter] armor_apply_by_damage_kind 必须是对象映射 { kinetic:1, beam:1 }');
        }
        const kinds = Object.keys(raw);
        if (!kinds.length || kinds.some(k => !k || typeof k !== 'string')) {
            throw new TypeError('[rulesAdapter] armor_apply_by_damage_kind 必须含至少一个非空类别键');
        }
        if (kinds.some(k => !Number.isFinite(raw[k]))) {
            throw new TypeError('[rulesAdapter] armor_apply_by_damage_kind 每个类别的生效系数必须是数字（禁止 boolean）');
        }
        return kinds;
    },
    /** kernel { width:5, height:5 } → adapter [5,5]（对象 → 数组） */
    coverage_shape(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new TypeError('[rulesAdapter] coverage_shape 必须是 { width, height } 对象');
        }
        const { width, height } = raw;
        if (!Number.isFinite(width) || !Number.isFinite(height)) {
            throw new TypeError('[rulesAdapter] coverage_shape.width / .height 必须是有限数字');
        }
        return [width, height];
    },
    /**
     * 补充裁决：kernel / adapter 值完全一致（都是中文名数组），**只做键名映射 + 形状校验**，
     * 不做中英名转换（避免多做转换反而引入 bug）。非数组 / 非字符串元素属形状不匹配，一律抛错。
     */
    coverage_excluded_skills(raw) {
        if (!Array.isArray(raw)) {
            throw new TypeError('[rulesAdapter] coverage_excluded_skills 必须是字符串数组');
        }
        return raw.map((v) => {
            if (typeof v !== 'string' || !v.trim()) {
                throw new TypeError('[rulesAdapter] coverage_excluded_skills 元素必须是非空字符串');
            }
            return v.trim();
        });
    },
    /**
     * kernel 三档 × 五维 → adapter 三档 × { damage, received }（字段级投影，非结构性形状转换）。
     * 顶层形状兼容（都是三档对象），但内层字段名不同：只改键名会把五维对象原样灌给
     * ai_difficulty_multipliers，消费端读 damage / received 拿到 undefined，故必须投影。
     * 其余 3 维（think_delay_ms / randomness / accuracy）丢弃；形状不符一律抛错。
     */
    ai_difficulty(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new TypeError('[rulesAdapter] ai_difficulty 必须是三档对象');
        }
        const out = {};
        for (const [tier, v] of Object.entries(raw)) {
            if (!v || typeof v !== 'object' || Array.isArray(v)) {
                throw new TypeError(`[rulesAdapter] ai_difficulty.${tier} 必须是五维对象`);
            }
            const damage = v.damage_multiplier;
            const received = v.taken_damage_multiplier;
            if (!Number.isFinite(damage) || !Number.isFinite(received)) {
                throw new TypeError(
                    `[rulesAdapter] ai_difficulty.${tier} 缺少 damage_multiplier / taken_damage_multiplier（五维→二维投影）`,
                );
            }
            out[tier] = { damage, received };
        }
        if (Object.keys(out).length !== 3) {
            throw new TypeError('[rulesAdapter] ai_difficulty 必须恰好三档（easy / normal / hard）');
        }
        return out;
    },
});

/**
 * ★ 方案 A 核心：把 kernel 28 键对象归一化成 adapter 键名的部分覆盖对象。
 * 只做归一化，不接线、不启用注入；第二波由主代理调用后注入 setOverrideProvider。
 *
 * 严格契约（任何一条不满足即抛错，绝不静默忽略）：
 *   - 未登记的 kernel 键 → RangeError（除非在 KERNEL_EXEMPT_KEYS 显式豁免白名单）；
 *   - 值形状不匹配 → TypeError；
 *   - 两处合并键的两个源值不等 → RangeError；
 *   - 非豁免键没有被消费 → 接线完整性失败（生效键数不足直接失败，不 console.warn）。
 *
 * @param {Object} kernelRules - shared-kernel getRules() 的同步返回对象
 * @param {Object} [options] - { expectConsumed?:number } 可选生效键数下界
 * @returns {{ rules:Object, consumedKernelKeys:string[], exemptKeys:string[],
 *             mergedKeys:string[], appliedAdapterKeys:string[], coverage:Object }}
 */
function normalizeKernelRules(kernelRules, options = {}) {
    if (!kernelRules || typeof kernelRules !== 'object' || Array.isArray(kernelRules) || isThenable(kernelRules)) {
        throw new TypeError(
            '[rulesAdapter] normalizeKernelRules 需要同步的普通对象（禁止 Promise / 数组 / null）；ESM 请先 await import() 解析',
        );
    }
    const keys = Object.keys(kernelRules);
    // 1) 未登记键 → 显式抛错（豁免白名单是唯一例外）
    for (const k of keys) {
        if (KERNEL_EXEMPT_KEYS.includes(k)) continue;
        if (!Object.prototype.hasOwnProperty.call(KERNEL_KEY_MAP, k)) {
            throw new RangeError(
                `[rulesAdapter] kernel 键 "${k}" 未登记（防静默忽略）：请补进 KERNEL_KEY_MAP 或 KERNEL_EXEMPT_KEYS`,
            );
        }
    }

    const rules = {};
    const consumedKernelKeys = [];
    const exemptKeys = [];
    const mergedKeys = [];
    const mergedSources = new Set();
    for (const g of KERNEL_MERGED_GROUPS) for (const s of g.sources) mergedSources.add(s);

    // 2) 两处多对一：源值不等 → 抛错；相等（或只给一个源键）→ 落地一次
    for (const g of KERNEL_MERGED_GROUPS) {
        const present = g.sources.filter(s => Object.prototype.hasOwnProperty.call(kernelRules, s));
        if (present.length > 1) {
            const first = kernelRules[present[0]];
            const bad = present.slice(1).find(s => JSON.stringify(kernelRules[s]) !== JSON.stringify(first));
            if (bad) {
                throw new RangeError(
                    `[rulesAdapter] 合并键冲突：${present.map(s => `${s}=${JSON.stringify(kernelRules[s])}`).join(' / ')} 不相等，`
                    + `无法合并到 "${g.target}"（本波不拆键，属 S2 议题）`,
                );
            }
        }
        if (present.length) {
            const v = coerce(kernelRules[present[0]], DEFAULTS[g.target]);
            if (v === undefined) throw new TypeError(`[rulesAdapter] 合并键 "${g.target}" 值类型不符，已明确拒绝`);
            rules[g.target] = v;
            mergedKeys.push(...present);
        }
    }

    // 3) 逐键映射 + 值形状归一化
    for (const k of keys) {
        if (KERNEL_EXEMPT_KEYS.includes(k)) { exemptKeys.push(k); continue; }
        if (mergedSources.has(k)) { consumedKernelKeys.push(k); continue; } // 已由合并组处理
        const target = KERNEL_KEY_MAP[k];
        const raw = kernelRules[k];
        const converted = KERNEL_SHAPE_ADAPTERS[k] ? KERNEL_SHAPE_ADAPTERS[k](raw) : raw;
        const v = coerce(converted, DEFAULTS[target]);
        if (v === undefined) {
            throw new TypeError(`[rulesAdapter] kernel 键 "${k}" → "${target}" 归一化后类型/形状不符，已明确拒绝`);
        }
        rules[target] = v;
        consumedKernelKeys.push(k);
    }

    // 4) 生效键数自检：非豁免输入键必须全部被消费，少一个即失败
    const expectedConsumed = keys.length - exemptKeys.length;
    if (consumedKernelKeys.length !== expectedConsumed) {
        throw new Error(
            `[rulesAdapter] 接线完整性失败：应消费 ${expectedConsumed} 个 kernel 键，实际 ${consumedKernelKeys.length}`,
        );
    }
    const appliedAdapterKeys = Object.keys(rules);
    const coverage = {
        total: keys.length,
        exempt: exemptKeys.length,
        consumed: consumedKernelKeys.length,
        applied: appliedAdapterKeys.length,
    };
    if (options.expectConsumed != null && coverage.consumed !== options.expectConsumed) {
        throw new Error(`[rulesAdapter] 生效键数不足：期望 ${options.expectConsumed}，实际 ${coverage.consumed}`);
    }
    return { rules, consumedKernelKeys, exemptKeys, mergedKeys, appliedAdapterKeys, coverage };
}

/** 注入后生效键数断言：不足直接抛错（防 B1 式静默断链，不 console.warn） */
function assertKernelCoverage(coverage, expected = KERNEL_EXPECTED_COVERAGE) {
    if (!coverage || typeof coverage !== 'object') {
        throw new TypeError('[rulesAdapter] assertKernelCoverage 需要 normalizeKernelRules 的 coverage 对象');
    }
    for (const k of ['total', 'exempt', 'consumed', 'applied']) {
        if (coverage[k] !== expected[k]) {
            throw new Error(
                `[rulesAdapter] 注入后生效键数断言失败：${k} 期望 ${expected[k]} / 实际 ${coverage[k]}（防 B1 式静默断链）`,
            );
        }
    }
    if (coverage.consumed + coverage.exempt !== coverage.total) {
        throw new Error('[rulesAdapter] 注入后生效键数断言失败：consumed + exempt ≠ total');
    }
    return true;
}

/** 注入式覆盖源（第二波 shared-kernel 接线点）；必须同步返回普通对象 */
function setOverrideProvider(fn) {
    if (fn != null && typeof fn !== 'function') {
        throw new TypeError('[rulesAdapter] setOverrideProvider 需要函数（禁止直接传 Promise / 对象）');
    }
    if (fn && (isThenable(fn) || (fn.constructor && fn.constructor.name === 'AsyncFunction'))) {
        throw new TypeError(
            '[rulesAdapter] provider 必须是同步函数：禁止 async 函数 / Promise；ESM 请先 await import() 解析后再包同步闭包',
        );
    }
    _overrideProvider = fn || null;
}
function clearOverrideProvider() { _overrideProvider = null; }

/** 读 MECHA_COMBAT_RULES_FILE 指定的 JSON 文件（mtime 缓存，支持运行时热改） */
function readFileOverrides() {
    const file = process.env[RULES_FILE_ENV];
    if (!file) return {};
    let mtimeMs = null;
    try { mtimeMs = fs.statSync(file).mtimeMs; } catch (_e) { _fileCache = { path: file, mtimeMs: null, value: {} }; return {}; }
    if (_fileCache.path === file && _fileCache.mtimeMs === mtimeMs) return _fileCache.value;
    let value = {};
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object') value = parsed;
    } catch (e) {
        console.warn(`[rulesAdapter] 覆盖文件解析失败，回退默认值: ${e.message}`);
    }
    _fileCache = { path: file, mtimeMs, value };
    return value;
}

/** 读 MECHA_COMBAT_RULES_JSON 内联 JSON */
function readInlineJsonOverrides() {
    const raw = process.env[RULES_JSON_ENV];
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
        console.warn(`[rulesAdapter] ${RULES_JSON_ENV} 解析失败，忽略: ${e.message}`);
        return {};
    }
}

/** 读 MECHA_COMBAT_RULE_<KEY> 单键环境变量（最高优先级） */
function readEnvKeyOverrides() {
    const patch = {};
    for (const key of RULES_KEYS) {
        const envKey = RULE_ENV_PREFIX + key.toUpperCase();
        if (Object.prototype.hasOwnProperty.call(process.env, envKey)) {
            patch[key] = process.env[envKey];
        }
    }
    return patch;
}

/**
 * 取当前全量规则数值快照（每次返回新对象，调用方可安全修改；不缓存结果以便运行时调参）。
 * @returns {Object} 键名见 RULES_KEYS
 */
function getRules() {
    const out = {};
    for (const key of RULES_KEYS) out[key] = clone(DEFAULTS[key]);
    if (_overrideProvider) {
        const providerPatch = _overrideProvider();
        if (isThenable(providerPatch)) {
            throw new TypeError(
                '[rulesAdapter] provider 返回了 Promise/thenable：必须同步返回普通对象（禁止静默跳过）',
            );
        }
        // provider 层严格：未知键 / 形状不符一律抛错，杜绝「接线了但没生效」
        applyOverrides(out, providerPatch, { strict: true, label: 'provider' });
    }
    applyOverrides(out, readFileOverrides());
    applyOverrides(out, readInlineJsonOverrides());
    applyOverrides(out, readEnvKeyOverrides());
    return out;
}

/**
 * 读取单个规则值（equipmentDurability.cjs 等消费端使用）。
 * 未知键返回 undefined 并只告警一次（便于第二波配置层新增键，不抛断生产）。
 */
function getRule(key) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
        if (!_warnedUnknown.has(key)) {
            _warnedUnknown.add(key);
            console.warn(`[rulesAdapter] 未知规则键 "${key}"，请先在 DEFAULTS 声明`);
        }
        return undefined;
    }
    return getRules()[key];
}

/** 清掉文件覆盖缓存（测试 / 热更新用）；环境变量每次 fresh 读，无缓存 */
function clearCache() { _fileCache = { path: null, mtimeMs: null, value: {} }; }

module.exports = {
    DEFAULTS,
    RULES_KEYS,
    RULE_ENV_PREFIX,
    RULES_JSON_ENV,
    RULES_FILE_ENV,
    getRules,
    getRule,
    setOverrideProvider,
    clearOverrideProvider,
    clearCache,
    // ── 方案 A：kernel 键名 / 值形状归一化（第二波接线用，本波不启用注入）──
    KERNEL_EXEMPT_KEYS,
    KERNEL_RULES_EXPECTED_KEYS,
    KERNEL_KEY_MAP,
    KERNEL_MERGED_GROUPS,
    KERNEL_P0_KEYS,
    KERNEL_SHAPE_KEYS,
    COMBAT_ONLY_KEYS,
    KERNEL_EXPECTED_COVERAGE,
    normalizeKernelRules,
    assertKernelCoverage,
};
