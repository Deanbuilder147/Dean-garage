#!/usr/bin/env node
/**
 * rules-default-expectations.mjs — 任务书 §二「数值配置层默认值」期望常量（D14 / D15）
 * ==========================================================================
 * 这是**测试侧的唯一期望真相源**，被以下两个脚本共同 import，避免两份期望漂移：
 *   - scripts/rules-default-freeze.test.mjs    （交付 4：默认值冻结独立脚本）
 *   - scripts/kernel-parity.test.mjs 第 6b 段  （交付 3：门禁内的一组冻结断言）
 *
 * 只描述「现行行为值」，不含任何生产配置，不导入 / 不修改 rulesConfig 本身。
 * A 代理（kernel）产出的配置层键名尚未定，故每项带多个 aliases（小写下划线
 * 为主，兼容驼峰 / 嵌套点路径）；冻结判据是「按别名找到 → 值必须严格相等」。
 *
 * 决策依据：
 *   D9  所有战斗数值集中到配置层
 *   D14 默认值 = 现行行为值，接入后行为零变化
 *   D15 暴击开关默认关、投骰倍率开关默认开（40/43 条走内联公式，合并后
 *       默认全开会让 40 条突然多出暴击，属未申报规则变更）
 *   D10 机体 HP 公式 `结构 × 5 + 20`
 */

/**
 * 首别名为 A 代理（kernel）实际落地的键名（2026-12-03 编译产物对齐），
 * 其后保留通用别名，防止第二波重命名时冻结失效。
 * @type {Array<{key:string, aliases:string[], expect?:any, expectKind?:string, expectKeys?:string[], approx?:boolean, note?:string}>}
 */
export const EXPECTED_DEFAULTS = [
  // ── 射程基准（DEFAULT_RANGE_BY_CATEGORY 是唯一真相源，这里冻结数值，不另建表） ──
  { key: 'range_melee', aliases: ['range_base_by_category.melee', 'range_melee', 'default_range_melee', 'melee_range', 'range_by_category.melee'], expect: 1, note: '近战基准射程' },
  { key: 'range_ranged', aliases: ['range_base_by_category.ranged', 'range_ranged', 'default_range_ranged', 'ranged_range', 'range_by_category.ranged'], expect: 3, note: '远程基准射程（唯一真相值 3，曾误为 6）' },
  { key: 'range_auto', aliases: ['range_base_by_category.auto', 'range_auto', 'default_range_auto', 'auto_range', 'range_by_category.auto'], expect: 0, note: '自动化/辅助基准射程' },

  // ── 机动差 ──
  { key: 'mobility_diff_cap', aliases: ['mobility_diff_cap', 'mobility_cap', 'mobility_diff_max', 'max_mobility_diff', 'mobilityDiffCap'], expect: 5, note: '机动差封顶值' },

  // ── 暴击（D15：默认关） ──
  { key: 'crit_enabled', aliases: ['crit_enabled', 'critical_enabled', 'enable_crit', 'crit_switch', 'critEnabled'], expect: false, note: 'D15 暴击开关默认关' },
  { key: 'crit_chance', aliases: ['crit_probability', 'crit_chance', 'critical_chance', 'critChance'], expect: 1 / 3, approx: true, note: '暴击概率 1/3' },
  { key: 'crit_mult_min', aliases: ['crit_multiplier_min', 'crit_mult_min', 'critMultMin', 'crit_multiplier.lower'], expect: 0.8, note: '暴击倍率下限' },
  { key: 'crit_mult_max', aliases: ['crit_multiplier_max', 'crit_mult_max', 'critMultMax', 'crit_multiplier.upper'], expect: 1.5, note: '暴击倍率上限' },

  // ── 投骰倍率（D15：默认开） ──
  { key: 'dice_mult_enabled', aliases: ['dice_multiplier_enabled', 'dice_mult_enabled', 'roll_mult_enabled', 'enable_dice_mult'], expect: true, note: 'D15 投骰倍率开关默认开' },
  { key: 'dice_multipliers', aliases: ['dice_multiplier_tiers', 'dice_multipliers', 'dice_mult_table', 'roll_multipliers'], expect: [0.6, 0.7, 0.8, 0.9, 1.0, 1.1], note: '六档投骰倍率' },

  // ── 保底伤害 ──
  { key: 'min_damage', aliases: ['min_damage', 'damage_floor', 'guaranteed_damage', 'min_final_damage'], expect: 1, note: '保底伤害最小值' },

  // ── 护甲映射（按攻击类别，禁止 boolean；本波只冻结「映射表结构」） ──
  {
    key: 'armor_by_attack_kind',
    aliases: ['armor_apply_by_damage_kind', 'armor_by_attack_kind', 'armor_by_damage_kind', 'armor_map', 'armorByAttackKind'],
    expectKind: 'objectKeys', expectKeys: ['kinetic', 'beam'],
    note: '按攻击类别映射表（实体/光束，可扩展，禁止 boolean）',
  },
  { key: 'armor_offset', aliases: ['armor_absorb_per_hit', 'armor_offset', 'armor_reduction', 'armor_absorb'], expect: 3, note: '防具每次抵消伤害' },

  // ── 武器克制固定减数 x ──
  { key: 'counter_resist', aliases: ['resistance_damage_reduction', 'counter_resist', 'weapon_counter_resist'], expect: 2, note: '抗性：按类别固定减数 2' },
  { key: 'counter_full_armor', aliases: ['full_armor_damage_reduction', 'counter_full_armor', 'weapon_counter_full_armor'], expect: 3, note: '全覆式装甲：减数 3' },
  { key: 'counter_coating', aliases: ['resistance_coating_damage_reduction', 'counter_coating', 'weapon_counter_coating'], expect: 3, note: '抗性涂层：减数 3' },

  // ── 耐久：任务书 §二「武器/载具系数 ×1；防具/背包固定值 5；
  //    防具/背包 HP 系数 ×2；机体 HP ×5+20；Royroy HP ×3；每回合扣减 1」 ──
  { key: 'durability_weapon_factor', aliases: ['durability_weapon_factor', 'durability_weapon_mult', 'weapon_durability_mult'], expect: 1, note: '武器耐久系数 ×1' },
  { key: 'durability_vehicle_factor', aliases: ['durability_vehicle_factor', 'durability_vehicle_mult'], expect: 1, note: '载具耐久系数 ×1' },
  { key: 'durability_armor_fixed', aliases: ['durability_armor_fixed', 'durability_vehicle_base'], expect: 5, note: '防具耐久固定值 5' },
  { key: 'durability_backpack_fixed', aliases: ['durability_backpack_fixed', 'durability_bag_fixed'], expect: 5, note: '背包耐久固定值 5' },
  { key: 'hp_armor_factor', aliases: ['hp_armor_factor', 'armor_hp_mult', 'armor_bag_hp_mult'], expect: 2, note: '防具 HP 系数 ×2' },
  { key: 'hp_backpack_factor', aliases: ['hp_backpack_factor', 'hp_bag_factor'], expect: 2, note: '背包 HP 系数 ×2' },
  { key: 'hp_mecha_factor', aliases: ['hp_mecha_factor', 'mech_hp_mult', 'hp_mult'], expect: 5, note: 'D10 机体 HP 结构系数 ×5' },
  { key: 'hp_mecha_constant', aliases: ['hp_mecha_constant', 'mech_hp_base', 'hp_base'], expect: 20, note: 'D10 机体 HP 常数 +20' },
  { key: 'hp_royroy_factor', aliases: ['hp_royroy_factor', 'royroy_hp_mult'], expect: 3, note: 'Royroy HP 系数 ×3' },
  { key: 'durability_turn_decay', aliases: ['durability_turn_decay', 'durability_per_turn', 'vehicle_bag_durability_decay'], expect: 1, note: '载具/背包每回合扣减值 1' },

  // ── 载具 ──
  { key: 'vehicle_mobility_bonus', aliases: ['vehicle_mobility_bonus_when_attacked', 'vehicle_mobility_bonus', 'vehicle_mob_bonus'], expect: 4, note: '载具被攻击时机动判定加成 +4' },

  // ── 火力覆盖（5×5 精确形状 + 排除清单） ──
  { key: 'coverage_shape_width', aliases: ['coverage_shape.width', 'fire_coverage_size', 'fire_coverage_width'], expect: 5, note: '火力覆盖形状尺寸 5×5 宽' },
  { key: 'coverage_shape_height', aliases: ['coverage_shape.height', 'fire_coverage_height'], expect: 5, note: '火力覆盖形状尺寸 5×5 高' },
  { key: 'coverage_excluded_skills', aliases: ['coverage_excluded_skills', 'coverage_exclude_list'], expect: ['守护', '全覆式装甲', '抗性涂层'], note: '火力覆盖排除清单' },

  // ── AI 三档难度（具体倍率见 aiDifficulty.cjs，本波只冻结「三档结构」） ──
  {
    key: 'ai_difficulty_tiers',
    aliases: ['ai_difficulty', 'ai_difficulty_tiers', 'aiDifficulty', 'ai.tiers'],
    expectKind: 'tiers3',
    note: 'AI 三档难度倍率（思考延迟/随机性/准确率/伤害/承伤）',
  },
]

/**
 * 在配置对象里按别名递归查值（支持点路径 / 嵌套对象下探）。
 * 返回 { value, path } 或 undefined。
 */
export function findValue(obj, aliases, path = '', depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return undefined
  for (const alias of aliases) {
    if (alias.includes('.')) {
      let cur = obj
      let ok = true
      for (const seg of alias.split('.')) {
        if (cur == null || typeof cur !== 'object' || !(seg in cur)) { ok = false; break }
        cur = cur[seg]
      }
      if (ok) return { value: cur, path: alias }
    }
    if (Object.prototype.hasOwnProperty.call(obj, alias)) {
      return { value: obj[alias], path: path ? `${path}.${alias}` : alias }
    }
  }
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const found = findValue(v, aliases, path ? `${path}.${k}` : k, depth + 1)
      if (found) return found
    }
  }
  return undefined
}

/**
 * 冻结检查器：对每条期望按别名找值 → 找到即严格比对（值不符 = MISMATCH）。
 * 找不到任何别名 → unwired（接口尚未接线，不算失败，供第二波补键）。
 */
export function freezeCheck(expectations, actualObj) {
  const results = []
  for (const e of expectations) {
    const found = findValue(actualObj, e.aliases)
    if (!found) {
      results.push({ key: e.key, status: 'unwired', note: e.note })
      continue
    }
    let ok
    if (e.expectKind === 'objectKeys') {
      ok = !!found.value && typeof found.value === 'object' &&
        e.expectKeys.every((k) => Object.prototype.hasOwnProperty.call(found.value, k))
    } else if (e.expectKind === 'tiers3') {
      ok = !!found.value && typeof found.value === 'object' && Object.keys(found.value).length === 3
    } else if (e.approx) {
      ok = Math.abs(Number(found.value) - Number(e.expect)) < 1e-9
    } else {
      ok = JSON.stringify(found.value) === JSON.stringify(e.expect)
    }
    results.push({
      key: e.key, status: ok ? 'frozen' : 'MISMATCH',
      expected: e.expect, actual: found.value, path: found.path, note: e.note,
    })
  }
  return results
}

/**
 * 从 rulesConfig 模块里取出「默认配置对象」（多形态宽容探测）。
 * 兼容：具名常量导出 / default 导出 / getter 函数 / 嵌套 defaults 字段。
 */
export function pickDefaults(mod) {
  if (!mod) return undefined
  const preferred = [
    'RULES_DEFAULTS', 'DEFAULT_RULES', 'DEFAULT_RULES_CONFIG', 'DEFAULT_CONFIG',
    'rulesDefaults', 'defaultRules', 'defaultRulesConfig', 'RULES_CONFIG_DEFAULTS',
  ]
  for (const name of preferred) {
    if (mod[name] && typeof mod[name] === 'object' && !Array.isArray(mod[name])) return { obj: mod[name], via: name }
  }
  for (const name of ['getRulesConfig', 'getDefaultRules', 'getRuleDefaults', 'readRulesConfig']) {
    if (typeof mod[name] === 'function') {
      try {
        const v = mod[name]()
        if (v && typeof v === 'object') return { obj: v, via: `${name}()` }
      } catch { /* 换下一个 */ }
    }
  }
  if (mod.default && typeof mod.default === 'object') return { obj: mod.default, via: 'default' }
  // 兜底：模块本身就是一个默认配置对象（含若干数值字段）
  const numericLeaves = Object.values(mod).filter((v) => typeof v === 'number' || typeof v === 'boolean').length
  if (numericLeaves >= 3) return { obj: mod, via: 'module namespace' }
  return undefined
}
