/**
 * @mecha/shared-kernel — rulesConfig（战斗规则数值配置层）
 *
 * 决策依据（S1 施工任务书 2026-12-03 / 总计划 §1.10 §9）：
 *   - D9  ：所有战斗数值集中到一处默认值，代码一律读配置，禁止散落硬编码；
 *          提供运行时覆盖 + 读取入口，界面调整面板第二波接线。
 *   - D14 ：默认值 = 现行行为值，接入后「行为零变化」。本文件所有默认值均逐条
 *          对照现行代码/设定器落定，禁止擅自改数。
 *   - D15 ：暴击开关默认「关」、投骰倍率开关默认「开」（线上 40/43 条走内联公式：
 *          无暴击、有投骰；默认全开会造成未申报的规则变更）。
 *   - D10 ：机体 HP 采用代码现行公式「结构 × 5 + 20」，两个常数在此可调。
 *
 * 覆盖 13 类数值（任务书 §二），键名一律小写下划线。射程基准不另建第二份表，
 * 默认值直接派生自 hexMath.DEFAULT_RANGE_BY_CATEGORY（唯一真相源）。
 *
 * 特性：
 *   - 默认值对象 DEFAULT_RULES 深冻结，无法被修改；
 *   - getRules() 返回当前生效的深冻结快照（不可 mutate 绕过覆盖）；
 *   - getRule(path) 支持点路径下钻（如 ai_difficulty.hard.accuracy）；
 *   - overrideRules(partial) 运行时覆盖，未知键 / 类型不符一律抛错（防漂移）；
 *   - resetRules() 恢复默认；覆盖全程不修改 DEFAULT_RULES。
 *
 * ---------------------------------------------------------------
 * 第二波接线留档（与 combat-service/rulesAdapter.cjs 对齐，2026-12-03 实测）
 * ---------------------------------------------------------------
 * 本文件是数值唯一真相源；combat-service 的 rulesAdapter.cjs 是临时适配层，
 * 通过 setOverrideProvider(() => obj) 注入本模块读取结果。**两边键名 / 值形状并非
 * 一一对应**，第二波接线必须做映射，不能只做字符串改名、更不能整对象直灌：
 *
 * 1) 静默忽略风险（已实测）：把本模块 28 键对象直接喂给 setOverrideProvider，
 *    仅 6 个同名键生效（mobility_diff_cap / crit_enabled / crit_probability /
 *    crit_multiplier_min / crit_multiplier_max / armor_absorb_per_hit），其余 22 键
 *    被 rulesAdapter.applyOverrides 静默忽略（只认其 RULES_KEYS 且不报错）。
 *    → 表现为「接线了但没生效」。接线后须逐键断言生效，不能只看有无异常。
 *
 * 2) 两处多对一（D14 默认值下相等，暂无害；分别调参时 combat 侧单键无法表达，
 *    是否拆键由主代理裁决）：
 *      durability_armor_fixed(5) + durability_backpack_fixed(5) → fixed_durability(5)
 *      hp_armor_factor(2)        + hp_backpack_factor(2)        → equipment_hp_mult(2)
 *
 * 3) 值形状差异（映射须逐项处理；对象↔数组者 rulesAdapter.coerce 会拒收并静默忽略）：
 *      armor_apply_by_damage_kind { kinetic:1, beam:1 } ↔ armor_damage_kinds ['kinetic','beam']（对象↔数组）
 *      coverage_shape { width:5, height:5 }              ↔ fire_cover_shape [5,5]（对象↔数组）
 *      coverage_excluded_skills 中文名数组                ↔ fire_cover_exclusions 中文名数组（一致，无需转换）
 *      ai_difficulty 三档×5 维度 ↔ ai_difficulty_multipliers 三档×{damage,received}：
 *        顶层同为 3 键对象、形状兼容（coerce 不拒收、tiers3 通过，只需顶层改名）；
 *        但内层字段名（damage_multiplier/taken_damage_multiplier ↔ damage/received）
 *        与维度数（5 ↔ 2）不同，仍须字段级改名或投影，否则消费端读到 undefined。
 *      range_base_by_category：combat 侧故意不设（§四.3 禁止第二份射程表）→ 无需映射
 *
 * 4) equipmentDurability.cjs 实际消费 6 键，仅 armor_absorb_per_hit 与本文同名：
 *      fixed_durability / special_armor_reduction / thruster_broken_mobility_factor /
 *      round_durability_cost / usage_durability_cost
 *    其中 durability_turn_decay(1) → round_durability_cost 是「载具/背包每回合 −1」
 *    的真实来源，漏映射会导致「改了配置、线上仍扣 1」。thruster_broken_mobility_factor /
 *    usage_durability_cost 本配置层暂无对应项，是否纳入由主代理裁决。
 *
 * 5) provider 必须同步返回普通对象（本模块 getRules() 即同步）；若经 await import()
 *    注入，请先解析出同步闭包，切勿让 provider 返回 Promise（会被静默跳过）。
 *
 * 6) 冻结门禁覆盖边界（combat-agent 实测）：scripts/rules-default-freeze.test.mjs
 *    只动态 import dist/rulesConfig.js / index.js，不加载 rulesAdapter.cjs；
 *    用其 freezeCheck 对 rulesAdapter 的 DEFAULTS 跑 31 项期望 = 9 frozen / 22 unwired /
 *    0 MISMATCH（默认值零冲突），但 combat 侧 30 键目前无冻结保护。第二波接线后这些值
 *    会被真实消费，建议主代理把门禁扩到适配层或补别名。
 * ---------------------------------------------------------------
 *
 * 本模块为纯逻辑、零外部依赖（只依赖 hexMath 的射程基准表常量）。编译产出：
 *   - dist/rulesConfig.js (ESM)  ·  build:cjs 需由主代理补入以产出 dist/rulesConfig.cjs
 */

import { DEFAULT_RANGE_BY_CATEGORY } from './hexMath.js';

// ============================================================
// 类型
// ============================================================

/** AI 单档难度的倍率维度（对应 services/combat-service/.../aiDifficulty.cjs 的 5 个可调维度） */
export interface AIDifficultyTier {
  /** 思考延迟（毫秒） */
  think_delay_ms: number;
  /** 随机行动概率（随机性） */
  randomness: number;
  /** 攻击准确率 */
  accuracy: number;
  /** AI 造成的伤害倍率 */
  damage_multiplier: number;
  /** AI 承受的伤害倍率 */
  taken_damage_multiplier: number;
}

/**
 * 规则配置全量键。键名小写下划线，与项目约定一致。
 * 任何一条在别处被写成字面量，都算未完工（D9）。
 */
export interface RulesConfig {
  // §二.1 射程基准 melee/ranged/auto（=1/3/0，唯一真相源 DEFAULT_RANGE_BY_CATEGORY）
  range_base_by_category: Record<string, number>;
  // §二.2 机动差封顶 5
  mobility_diff_cap: number;
  // §二.3 暴击：开关 / 概率 / 倍率下限 / 上限（D15 默认关）
  crit_enabled: boolean;
  crit_probability: number;
  crit_multiplier_min: number;
  crit_multiplier_max: number;
  // §二.4 投骰倍率：开关 / 六档（D15 默认开）
  dice_multiplier_enabled: boolean;
  dice_multiplier_tiers: number[];
  // §二.5 保底伤害 1
  min_damage: number;
  // §二.6 护甲按攻击类别映射（D-D：类别→生效系数，1=完全生效=现行对所有类别一视同仁；
  //        类别集合可扩展，新增类别只加一行，不改代码；禁止写成 boolean）
  armor_apply_by_damage_kind: Record<string, number>;
  // §二.7 武器克制按类别固定减数（D-F）：抗性 2 / 全覆式装甲 3 / 抗性涂层 3
  resistance_damage_reduction: number;
  full_armor_damage_reduction: number;
  resistance_coating_damage_reduction: number;
  // §二.8 防具每次抵消伤害 3
  armor_absorb_per_hit: number;
  // §二.9 耐久换算：武器/载具系数、防具/背包固定值、防具/背包 HP 系数、
  //        机体 HP 公式（D10：×5+20）、Royroy HP 系数
  durability_weapon_factor: number;
  durability_vehicle_factor: number;
  durability_armor_fixed: number;
  durability_backpack_fixed: number;
  hp_armor_factor: number;
  hp_backpack_factor: number;
  hp_mecha_factor: number;
  hp_mecha_constant: number;
  hp_royroy_factor: number;
  // §二.10 载具 / 背包每过自己回合扣减 1
  durability_turn_decay: number;
  // §二.11 载具被攻击时机动判定加成 +4
  vehicle_mobility_bonus_when_attacked: number;
  // §二.12 火力覆盖：形状尺寸 5×5、排除清单（守护 / 全覆式装甲 / 抗性涂层）
  coverage_shape: { width: number; height: number };
  coverage_excluded_skills: string[];
  // §二.13 AI 三档难度倍率（见 aiDifficulty.cjs）
  ai_difficulty: Record<string, AIDifficultyTier>;
}

/** 合法配置键名联合类型 */
export type RulesKey = keyof RulesConfig;

// ============================================================
// 不可变工具
// ============================================================

function deepClone<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as object)) {
      out[key] = deepClone((value as Record<string, unknown>)[key]);
    }
    return out as unknown as T;
  }
  return value;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

// ============================================================
// 默认值（D14：逐条 = 现行行为值，禁止擅自改数）
// ============================================================

function buildDefaults(): RulesConfig {
  return {
    // 唯一真相源派生快照：绝不手写 { melee:1, ranged:3, auto:0 } 第二份字面量表。
    range_base_by_category: { ...DEFAULT_RANGE_BY_CATEGORY },

    mobility_diff_cap: 5,

    crit_enabled: false,       // D15
    crit_probability: 1 / 3,
    crit_multiplier_min: 0.8,
    crit_multiplier_max: 1.5,

    dice_multiplier_enabled: true,  // D15
    dice_multiplier_tiers: [0.6, 0.7, 0.8, 0.9, 1.0, 1.1],

    min_damage: 1,

    // 1 = 完全生效，等价现行「护甲对所有攻击类别一视同仁生效」（行为零变化）。
    // kinetic=实体 / beam=光束；新增攻击类别仅需在此加一行。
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
    hp_mecha_factor: 5,        // D10
    hp_mecha_constant: 20,     // D10
    hp_royroy_factor: 3,

    durability_turn_decay: 1,

    vehicle_mobility_bonus_when_attacked: 4,

    coverage_shape: { width: 5, height: 5 },
    coverage_excluded_skills: ['守护', '全覆式装甲', '抗性涂层'],

    ai_difficulty: {
      easy:   { think_delay_ms: 500,  randomness: 0.3,  accuracy: 0.7,  damage_multiplier: 0.8, taken_damage_multiplier: 1.2 },
      normal: { think_delay_ms: 1000, randomness: 0.15, accuracy: 0.85, damage_multiplier: 1.0, taken_damage_multiplier: 1.0 },
      hard:   { think_delay_ms: 1500, randomness: 0,    accuracy: 0.95, damage_multiplier: 1.1, taken_damage_multiplier: 0.9 },
    },
  };
}

/** 冻结的默认配置对象（模块级单例，永不被修改）。供「默认值冻结」测试直接断言。 */
export const DEFAULT_RULES: Readonly<RulesConfig> = deepFreeze(buildDefaults());

/**
 * 合法键名清单（冻结）。未知键拒绝以此为准，防止配置漂移。
 * ★ 第二波把这批键注入 combat-service/rulesAdapter.cjs 时，须按文件头
 *   「第二波接线留档」做键名 + 值形状映射，切勿整对象直灌（会被静默忽略）。
 */
export const RULES_KEY_LIST: readonly RulesKey[] = Object.freeze(
  Object.keys(DEFAULT_RULES) as RulesKey[],
);

/** 当前生效配置：默认值的独立深拷贝（深冻结），与 DEFAULT_RULES 物理隔离。 */
let currentRules: Readonly<RulesConfig> = deepFreeze(deepClone(DEFAULT_RULES));

// ============================================================
// 读取 / 覆盖 / 重置
// ============================================================

/** 取当前生效配置的只读快照（深冻结，调用方无法 mutate 绕过覆盖）。 */
export function getRules(): Readonly<RulesConfig> {
  return currentRules;
}

/**
 * 按键名或点路径读取单个配置值。
 *   getRule('crit_enabled')                       → boolean
 *   getRule('ai_difficulty.hard.accuracy')        → 0.95
 *   getRule('dice_multiplier_tiers.0')            → 0.6
 * 顶层键必须命中 RULES_KEY_LIST，否则抛错（防漂移）。
 */
export function getRule<T = unknown>(path: string): T {
  if (typeof path !== 'string' || path.length === 0) {
    throw new TypeError('[rulesConfig.getRule] path 必须是非空字符串');
  }
  const segments = path.split('.');
  const root = segments[0] as RulesKey;
  if (!(RULES_KEY_LIST as readonly string[]).includes(root)) {
    throw new RangeError(
      `[rulesConfig.getRule] 未知配置键 "${root}"（防漂移：只接受 RULES_KEY_LIST 中的键；合法键共 ${RULES_KEY_LIST.length} 个）`,
    );
  }
  let cur: unknown = (currentRules as Record<string, unknown>)[root];
  for (let i = 1; i < segments.length; i++) {
    if (cur === null || typeof cur !== 'object') {
      throw new RangeError(
        `[rulesConfig.getRule] 路径 "${path}" 在 "${segments.slice(0, i).join('.')}" 处不可继续下钻`,
      );
    }
    cur = (cur as Record<string, unknown>)[segments[i]];
  }
  return cur as T;
}

function typeMismatch(key: string, def: unknown, val: unknown): TypeError {
  return new TypeError(
    `[rulesConfig.overrideRules] 键 "${key}" 覆盖值类型不符：默认 ${Array.isArray(def) ? 'array' : typeof def}，收到 ${Array.isArray(val) ? 'array' : typeof val}`,
  );
}

/** 温和的类型一致性校验：防止把 boolean 覆盖成字符串、把对象覆盖成数字等漂移。 */
function assertCompatible(key: string, def: unknown, val: unknown): void {
  if (val === null || val === undefined) {
    throw new TypeError(`[rulesConfig.overrideRules] 键 "${key}" 不允许覆盖为 null/undefined`);
  }
  const defArr = Array.isArray(def);
  const valArr = Array.isArray(val);
  if (defArr !== valArr) throw typeMismatch(key, def, val);
  if (defArr) return;
  const defObj = typeof def === 'object';
  const valObj = typeof val === 'object';
  if (defObj !== valObj) throw typeMismatch(key, def, val);
  if (defObj) return;
  if (typeof def !== typeof val) throw typeMismatch(key, def, val);
}

/**
 * 运行时覆盖（仅接受顶层键；复合值整键替换以新增类别，例如：
 *   overrideRules({ armor_apply_by_damage_kind: { ...getRule('armor_apply_by_damage_kind'), plasma: 1 } })
 * ）。
 * - 未知键一律抛错；
 * - 覆盖值与默认值「大类」不符一律抛错；
 * - 全程不修改 DEFAULT_RULES，仅替换 currentRules 为新冻结快照。
 * 返回覆盖后的只读快照。
 */
export function overrideRules(partial: Partial<RulesConfig>): Readonly<RulesConfig> {
  if (partial === null || typeof partial !== 'object' || Array.isArray(partial)) {
    throw new TypeError('[rulesConfig.overrideRules] partial 必须是普通对象');
  }
  const keys = Object.keys(partial) as RulesKey[];
  for (const key of keys) {
    if (!(RULES_KEY_LIST as readonly string[]).includes(key)) {
      throw new RangeError(
        `[rulesConfig.overrideRules] 拒绝未知键 "${key}"（防漂移：合法键见 RULES_KEY_LIST，共 ${RULES_KEY_LIST.length} 个）`,
      );
    }
  }
  for (const key of keys) {
    assertCompatible(key, (DEFAULT_RULES as Record<string, unknown>)[key], (partial as Record<string, unknown>)[key]);
  }
  const next = deepClone(currentRules) as Record<string, unknown>;
  for (const key of keys) {
    next[key] = deepClone((partial as Record<string, unknown>)[key]);
  }
  currentRules = deepFreeze(next as unknown as RulesConfig);
  return currentRules;
}

/** 恢复默认值（重新从 DEFAULT_RULES 派生独立冻结快照）。 */
export function resetRules(): Readonly<RulesConfig> {
  currentRules = deepFreeze(deepClone(DEFAULT_RULES));
  return currentRules;
}
