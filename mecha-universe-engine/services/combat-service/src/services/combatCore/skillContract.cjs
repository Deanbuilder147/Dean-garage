'use strict';
/**
 * skillContract.cjs — 词条/技能统一数据契约（唯一真相源）
 *
 * 本模块是《Mecha Universe 词条规范与核心解析对齐方案》的契约层。
 * 设计目标（渐进式迁移）：
 *   1. 同时接受「新契约」(key/name/dice_branches…) 与「旧内部字段」
 *      (id/label/target_filter/cast_range 数字…)，统一规整为内部结构，
 *      使旧 9 技能零改动即可继续运行（兼容层）。
 *   2. 为动态注册表 / Branch Evaluator / damage_kind 修复提供
 *      常量与规整/校验/序列化工具。
 *
 * 注意：本文件为纯新增模块，不修改任何现有消费者。旧字段（bonus /
 * hp_threshold_percent / stat_comparison 等技能专属键）通过展开拷贝保留，
 * 确保具名 EXECUTORS 在过渡期仍可读取其专属字段。
 *
 * 契约规范（三大板块）：
 *   名称分类：key / name / category(melee|ranged|automation|support)
 *   基础属性：target_scope / cast_range(数值或{min,max}) / skill_shape
 *   投骰多判定：has_dice / dice_type / dice_branches[]
 *     每个分支：points（离散点数 number 或 区间 [min,max] 的数组，可并存）
 *              effects（核心6项动作词：damage/damage_bonus/heal/apply_status/mobility_mod/accuracy_mod）
 */

// ───────────────────────── 枚举常量 ─────────────────────────
// 分类真相：四层九值（与 shared-kernel/src/hexMath.ts 的 SKILL_LAYERS 逐项一致）
//   基础层   melee（近战）/ ranged（远程）/ auto（自动化，含辅助/随动）
//   特殊层   attack（特殊·攻击）/ synergy（特殊·协同）
//   阵营层   faction_attack（进攻）/ faction_defense（防守）/ faction_ambush（偷袭）
//   加成层   chassis（特殊加成，机体自带、不占槽）
// automation/support 为 auto 的录入别名，special 已废除（爆炸/范围伤害由词条设定）。
// ★ M49（用户裁决 2026-12-07）：旧词表只认三条，于是 synergy / chassis / faction_* 六类
//   每次保存都被兜底改写成 melee —— 数据被静默改写，而这六类正是《词条设计-2026-12-07》
//   归类总表的原文。现全部收编为合法值；识别不出来归 attack（用户裁决「统一成 attack」）。
//   attack 与 melee 射程基准同为 1，故兜底换名不改变任何一格射程。
const SKILL_CATEGORIES = [
  'melee', 'ranged', 'auto',
  'attack', 'synergy',
  'faction_attack', 'faction_defense', 'faction_ambush',
  'chassis',
];
/** 分类兜底值（用户裁决 2026-12-07「统一成 attack」） */
const SKILL_CATEGORY_FALLBACK = 'attack';
const CATEGORY_LABELS = {
  melee: '近战',
  ranged: '远程',
  auto: '自动化',
  attack: '特殊·攻击',
  synergy: '特殊·协同',
  faction_attack: '阵营·进攻',
  faction_defense: '阵营·防守',
  faction_ambush: '阵营·偷袭',
  chassis: '特殊加成'
};

const TARGET_SCOPES = ['enemy', 'ally', 'enemy_equipment', 'ally_equipment'];
const TARGET_SCOPE_LABELS = {
  enemy: '敌方单位',
  ally: '友方单位',
  enemy_equipment: '敌方装备',
  ally_equipment: '友方装备'
};

const SKILL_SHAPES = ['single', 'fan', 'linear', 'concentric'];
const SKILL_SHAPE_LABELS = {
  single: '单点',
  fan: '扇形',
  linear: '条形',
  concentric: '同心圆'
};

// 核心 6 项动作词（dice_branches[].effects[].action）
const BRANCH_ACTIONS = ['damage', 'damage_bonus', 'heal', 'apply_status', 'mobility_mod', 'accuracy_mod'];
const BRANCH_ACTION_LABELS = {
  damage: '直接伤害',
  damage_bonus: '追加伤害',
  heal: '治疗',
  apply_status: '施加状态',
  mobility_mod: '机动修正',
  accuracy_mod: '命中修正'
};

const DAMAGE_KINDS = ['kinetic', 'beam', 'explosive', 'corrosive', 'thermal'];
const DAMAGE_KIND_LABELS = {
  kinetic: '动能',
  beam: '光束',
  explosive: '爆炸',
  corrosive: '腐蚀',
  thermal: '热熔'
};

const DICE_TYPES = [4, 6, 8, 10, 12, 20];

// ───────────────────── 兼容映射（旧↔新） ─────────────────────
const LEGACY_FILTER_TO_SCOPE = {
  enemy: 'enemy',
  ally: 'ally',
  self: 'ally',
  all: 'enemy'
};
const SCOPE_TO_LEGACY_FILTER = {
  enemy: 'enemy',
  ally: 'ally',
  enemy_equipment: 'enemy',
  ally_equipment: 'ally'
};
const LEGACY_RANGE_TO_SHAPE = {
  radial: 'concentric',
  directional_beam: 'linear',
  cone: 'fan',
  single: 'single'
};
const SHAPE_TO_LEGACY_RANGE = {
  single: 'single',
  fan: 'cone',
  linear: 'directional_beam',
  concentric: 'radial'
};

// 伤害种类别名归一（修复 beam↔energy 历史错配：energy 统一视作 beam）
const DAMAGE_KIND_ALIASES = {
  energy: 'beam',
  laser: 'beam',
  em: 'beam'
};

// ─────────────────────── 工具函数 ───────────────────────
function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function normalizeDamageKind(dk) {
  if (!dk) return 'kinetic';
  const k = String(dk).toLowerCase();
  if (DAMAGE_KINDS.includes(k)) return k;
  return DAMAGE_KIND_ALIASES[k] || 'kinetic';
}

/**
 * 解析词条/攻击的伤害种类（配置驱动权威来源）。
 * 优先读取 skillData.damage_kind（经别名归一），缺失时回退 fallbackWeaponType，
 * 再缺失默认 'kinetic'。彻底切断 "weaponType 即 damage_kind" 的历史误用。
 *
 * @param {Object} skillData - 词条通用字段（含 damage_kind），如 skillUf
 * @param {string} [fallbackWeaponType] - 兜底武器类型（attacker.weaponType）
 * @returns {string} 归一后的伤害种类
 */
function getDamageType(skillData = {}, fallbackWeaponType) {
  const dk = skillData && skillData.damage_kind;
  if (dk) return normalizeDamageKind(dk);
  if (fallbackWeaponType) return normalizeDamageKind(fallbackWeaponType);
  return 'kinetic';
}

function normalizeEffect(e = {}) {
  return {
    action: BRANCH_ACTIONS.includes(e.action) ? e.action : 'damage',
    value: num(e.value, 0),
    status: e.status || null, // 供 apply_status 使用
    target: e.target || 'enemy' // 供 heal/mobility_mod 定向
  };
}

/**
 * 将一个点数条目规整为 {kind:'exact'|'range', ...}。
 * 支持：number（离散点数）、[min,max]（区间）、{kind,value|min,max}（显式）。
 * 非法返回 null。
 */
function normalizePoint(p) {
  if (p == null) return null;
  if (typeof p === 'number') return { kind: 'exact', value: p };
  if (Array.isArray(p) && p.length >= 2) {
    const min = Math.min(num(p[0], 0), num(p[1], 0));
    const max = Math.max(num(p[0], 0), num(p[1], 0));
    return { kind: 'range', min, max };
  }
  if (typeof p === 'object') {
    if (p.kind === 'range') {
      const min = Math.min(num(p.min, 0), num(p.max, 0));
      const max = Math.max(num(p.min, 0), num(p.max, 0));
      return { kind: 'range', min, max };
    }
    if (p.kind === 'exact') return { kind: 'exact', value: num(p.value, 0) };
  }
  return null;
}

function normalizeBranch(b = {}) {
  let points = [];
  if (Array.isArray(b.points)) {
    points = b.points.map(normalizePoint).filter(Boolean);
  }
  // 旧契约兼容：condition_range:[min,max] → points:[区间]
  if (points.length === 0 && Array.isArray(b.condition_range) && b.condition_range.length >= 2) {
    const pp = normalizePoint(b.condition_range);
    if (pp) points = [pp];
  }
  return {
    points,
    effects: Array.isArray(b.effects) ? b.effects.map(normalizeEffect) : []
  };
}

/**
 * 从输入抽取新投骰模型（顶层 has_dice/dice_type/dice_branches 或旧 dice_mechanics）。
 * 返回 { has_dice, dice_type, dice_branches }。
 */
function normalizeDiceBlocks(src = {}) {
  const fromLegacy = src.dice_mechanics && typeof src.dice_mechanics === 'object' ? src.dice_mechanics : null;
  const has_dice = Boolean(src.has_dice) || Boolean(fromLegacy && fromLegacy.has_dice);
  const diceTypeRaw = src.dice_type != null ? src.dice_type : fromLegacy ? fromLegacy.dice_type : 6;
  const dice_type = DICE_TYPES.includes(num(diceTypeRaw, 6)) ? num(diceTypeRaw, 6) : 6;
  let branches = [];
  if (Array.isArray(src.dice_branches)) branches = src.dice_branches.map(normalizeBranch);
  else if (fromLegacy && Array.isArray(fromLegacy.branches)) branches = fromLegacy.branches.map(normalizeBranch);
  return { has_dice, dice_type, dice_branches: branches };
}

/**
 * 将任意输入（新契约 / 旧内部字段）规整为内部统一结构。
 * 保留所有旧专属字段，并补齐新契约字段，使两端消费者在过渡期均可读取。
 */
function normalizeSkill(raw = {}) {
  const src = Object.assign({}, raw);
  if (!src || typeof src !== 'object') src = {};

  const key = src.key || src.id || '';
  const name = src.name || src.label || '';

  // ★ M49：命中四层九值原样保留；识别不出来归 attack（用户裁决「统一成 attack」），
  //   不再静默改写成 melee。刻意不设 automation/support→auto 别名：那会把基准 1 偷改成 0。
  let category = typeof src.category === 'string' ? src.category.trim() : '';
  if (!SKILL_CATEGORIES.includes(category)) category = SKILL_CATEGORY_FALLBACK;

  // 目标维度：优先新契约 src.target.type（前端编辑器输出 {type, filter}），
  // 回退旧的 src.target_scope / src.target_filter，最后回退 enemy。
  const TT_TO_SCOPE = {
    SELF: { target_scope: 'self', target_filter: 'self' },
    SINGLE_ENEMY: { target_scope: 'enemy', target_filter: 'enemy' },
    AREA_ENEMY: { target_scope: 'enemy', target_filter: 'enemy' },
    SINGLE_ALLY: { target_scope: 'ally', target_filter: 'ally' },
    AREA_ALLY: { target_scope: 'ally', target_filter: 'ally' },
    ALL_UNITS: { target_scope: 'all', target_filter: 'all' }
  };
  let target_scope = src.target_scope;
  let target_filter = src.target_filter;
  if (src.target && src.target.type) {
    const mapped = TT_TO_SCOPE[src.target.type];
    if (mapped) {
      target_scope = mapped.target_scope;
      target_filter = mapped.target_filter;
    }
    // 若旧式 filter 存在则保留其约束（unit_types/status）
    if (src.target.filter) target_filter = target_filter; // 已与 scope 对齐，约束信息在 src.target.filter 透传
  }
  if (!TARGET_SCOPES.includes(target_scope)) {
    target_scope = LEGACY_FILTER_TO_SCOPE[target_filter] || 'enemy';
  }
  if (!target_filter) target_filter = SCOPE_TO_LEGACY_FILTER[target_scope] || 'enemy';

  // cast_range 支持数值或 {min,max}
  let castRange = { min: 0, max: 0 };
  if (src.cast_range && typeof src.cast_range === 'object') {
    castRange = { min: num(src.cast_range.min, 0), max: num(src.cast_range.max, 0) };
  } else if (typeof src.cast_range === 'number') {
    castRange = { min: 0, max: src.cast_range };
  } else if (typeof src.min_cast_range === 'number' || typeof src.cast_range === 'number') {
    castRange = { min: num(src.min_cast_range, 0), max: num(src.cast_range, 0) };
  }
  if (castRange.min > castRange.max) {
    castRange = { min: castRange.max, max: castRange.min };
  }

  let skill_shape = src.skill_shape;
  let range_type = src.range_type;
  if (!SKILL_SHAPES.includes(skill_shape)) skill_shape = LEGACY_RANGE_TO_SHAPE[range_type] || 'single';
  if (!range_type) range_type = SHAPE_TO_LEGACY_RANGE[skill_shape] || 'radial';

  const dice = normalizeDiceBlocks(src);

  const out = Object.assign({}, src, {
    key,
    name,
    category,
    target_scope,
    target_filter,
    cast_range: castRange,
    min_cast_range: castRange.min,
    skill_shape,
    range_type,
    damage_kind: normalizeDamageKind(src.damage_kind),
    base_damage: num(src.base_damage, 0),
    // 打击范围：从前端编辑器 obj.aoe {center, spread} 派生引擎消费的 aoe_radius / aoe_center
    aoe_radius: num(src.aoe && src.aoe.spread, 0),
    aoe_center: (src.aoe && src.aoe.center) || null,
    // 地图炮六向图层（前端 obj.map_cannon.directions）透传，供引擎未来命中判定使用
    map_cannon: src.map_cannon || null,
    status_effects: Array.isArray(src.status_effects) ? src.status_effects : [],
    action_type: src.action_type || 'attack',
    attack_stat: src.attack_stat || 'melee',
    accuracy_mod: num(src.accuracy_mod, 0),
    evasion_mod: num(src.evasion_mod, 0),
    height_bonus_per_diff: num(src.height_bonus_per_diff, 0),
    requires_unmoved: Boolean(src.requires_unmoved),
    requires_stealth: Boolean(src.requires_stealth),
    type: src.type || 'active',
    deterministic: src.deterministic !== false,
    trigger: src.trigger || null,
    // 新投骰模型命名空间（供 Branch Evaluator 读取）
    dice
  });
  // 顶层镜像（仅在新模型启用时覆盖，避免污染旧 dice_type 字符串）
  if (dice.has_dice) {
    out.has_dice = dice.has_dice;
    out.dice_type = dice.dice_type;
    out.dice_branches = dice.dice_branches;
  }

  // 效果级作用对象：将每个 effect 的 target_type 规整为 (target_scope, target_filter)，
  // 与词条级语义对齐，使 skillExecutor 谓语处理器可用 ef.target_scope 覆盖词条级落点。
  if (Array.isArray(src.effects)) {
    out.effects = src.effects.map((e) => {
      const ef = Object.assign({}, e);
      const tt = ef.target_type || (out.target_scope ? null : null);
      const mapped = TT_TO_SCOPE[tt];
      if (mapped) {
        ef.target_scope = mapped.target_scope;
        ef.target_filter = mapped.target_filter;
      } else {
        // 未配置效果级作用对象时回退词条级
        ef.target_scope = ef.target_scope || out.target_scope;
        ef.target_filter = ef.target_filter || out.target_filter;
      }
      return ef;
    });
  }

  return out;
}

/**
 * Schema 校验。返回 { valid, errors, normalized }。
 * 缺字段不报错（由 normalizeSkill 补默认），仅对非法枚举 / 分支结构报错。
 */
function validateSkill(raw = {}) {
  const errors = [];
  const key = raw.key || raw.id;
  if (!key || typeof key !== 'string' || !key.trim()) {
    errors.push('缺少唯一标识 key（或旧字段 id）');
  }
  if (!raw.name && !raw.label) errors.push('缺少展示名 name（或旧字段 label）');
  // ★ M49：九层合法值放行（与本模块 normalizeSkill 的归一白名单严格同一份）。
  if (raw.category && !SKILL_CATEGORIES.includes(raw.category)) {
    errors.push(`category 非法: ${raw.category}`);
  }
  if (raw.target_scope && !TARGET_SCOPES.includes(raw.target_scope)) {
    errors.push(`target_scope 非法: ${raw.target_scope}`);
  }
  if (raw.skill_shape && !SKILL_SHAPES.includes(raw.skill_shape)) {
    errors.push(`skill_shape 非法: ${raw.skill_shape}`);
  }

  const srcDice = raw.dice_branches != null
    ? { has_dice: raw.has_dice, dice_type: raw.dice_type, dice_branches: raw.dice_branches }
    : (raw.dice_mechanics && typeof raw.dice_mechanics === 'object'
        ? { has_dice: raw.dice_mechanics.has_dice, dice_type: raw.dice_mechanics.dice_type, dice_branches: raw.dice_mechanics.branches }
        : null);
  const hasDice = srcDice ? Boolean(srcDice.has_dice) : false;
  if (hasDice) {
    const diceType = num(srcDice.dice_type, 6);
    if (!DICE_TYPES.includes(diceType)) {
      errors.push(`dice_type 非法: ${diceType}（允许 ${DICE_TYPES.join('/')}）`);
    }
    const branches = Array.isArray(srcDice.dice_branches) ? srcDice.dice_branches : [];
    if (branches.length === 0) {
      errors.push('has_dice 为 true 时至少需要一个判定分支 (dice_branches)');
    }
    branches.forEach((b, i) => {
      const points = (b && Array.isArray(b.points) ? b.points : [])
        .concat(b && Array.isArray(b.condition_range) ? [b.condition_range] : []);
      if (points.length === 0) {
        errors.push(`dice_branches[${i}] 未配置任何生效点数（points）`);
      }
      const effects = (b && Array.isArray(b.effects)) ? b.effects : [];
      if (effects.length === 0) {
        errors.push(`dice_branches[${i}] 未配置任何《判定效果》`);
      }
      effects.forEach((e, j) => {
        const act = e && e.action;
        if (!BRANCH_ACTIONS.includes(act)) {
          errors.push(`dice_branches[${i}].effects[${j}].action 非法: ${act}`);
        }
      });
    });
  }

  return { valid: errors.length === 0, errors, normalized: normalizeSkill(raw) };
}

/**
 * 序列化为纯「新契约」JSON（供前端回显 / 存储），剥离旧专属过渡字段。
 */
function toContract(skill = {}) {
  const n = normalizeSkill(skill);
  return {
    key: n.key,
    name: n.name,
    category: n.category,
    target_scope: n.target_scope,
    cast_range: { min: n.cast_range.min, max: n.cast_range.max },
    skill_shape: n.skill_shape,
    damage_kind: n.damage_kind,
    base_damage: n.base_damage,
    status_effects: n.status_effects,
    action_type: n.action_type,
    has_dice: n.dice.has_dice,
    dice_type: n.dice.dice_type,
    dice_branches: n.dice.dice_branches.map((b) => ({
      points: b.points.map((p) => (p.kind === 'range'
        ? { kind: 'range', min: p.min, max: p.max }
        : { kind: 'exact', value: p.value })),
      effects: b.effects.map((e) => ({
        action: e.action,
        value: e.value,
        ...(e.status ? { status: e.status } : {}),
        ...(e.target && e.target !== 'enemy' ? { target: e.target } : {})
      }))
    }))
  };
}

module.exports = {
  SKILL_CATEGORIES,
  SKILL_CATEGORY_FALLBACK,
  CATEGORY_LABELS,
  TARGET_SCOPES,
  TARGET_SCOPE_LABELS,
  SKILL_SHAPES,
  SKILL_SHAPE_LABELS,
  BRANCH_ACTIONS,
  BRANCH_ACTION_LABELS,
  DAMAGE_KINDS,
  DAMAGE_KIND_LABELS,
  DICE_TYPES,
  DAMAGE_KIND_ALIASES,
  LEGACY_FILTER_TO_SCOPE,
  SCOPE_TO_LEGACY_FILTER,
  LEGACY_RANGE_TO_SHAPE,
  SHAPE_TO_LEGACY_RANGE,
  normalizeDamageKind,
  getDamageType,
  normalizeSkill,
  validateSkill,
  toContract
};
