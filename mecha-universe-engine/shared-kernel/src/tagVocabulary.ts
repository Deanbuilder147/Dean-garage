/**
 * U2 · 词条条件「字段契约」（前后端唯一真相源）
 * ------------------------------------------------------------------
 * 目的：把「每个 check 到底从运行时哪里取值」显式化，供两处消费：
 *   1. 后端 CI 脚本 checkTagVocabulary.cjs —— 断言取值是否符合预期（M4）；
 *   2. 前端编辑器 —— 条件字段旁显示取值来源徽标（U2），
 *      出现「运行时未找到该字段」时红色高亮并阻断保存。
 *
 * 历史教训（促使本模块诞生）：
 *   - has_armor 曾读 unit.equipment.left_arm → 真实模型是 unit.equipState[] → 恒 false，抗性永不触发；
 *   - getMaxAttack 曾读 melee_attack → 真实字段是 melee/ranged → 恒 0，决斗永不触发。
 *   两者都表现为「静默不触发」，靠人眼排查成本极高。
 *
 * 维护纪律：新增/修改 tagProcessor.resolveCheck 的读取路径时，必须同步本表。
 */

// ★[COR-10] 契约收口锚点：条件字段契约 U2：纳入统一契约包，与名实对齐表合并维护（细则见 docs/契约篇阶段一执行细则-锚点版-2026-11-30.md）
export type CheckSource = 'unit' | 'equip' | 'battle' | 'ctx' | 'unknown';

export interface CheckFieldInfo {
  check: string;
  /** 中文说明 */
  label: string;
  /** 取值来源分类 */
  source: CheckSource;
  /** 展示用来源文案 */
  sourceLabel: string;
  /** 运行时实际读取路径（可能多个，含兜底） */
  paths: string[];
  /** 关键断言（用于 CI；缺省表示仅作信息展示，不断言） */
  expect?: 'positive-number' | 'non-empty-string' | 'true';
  /** 备注（如已知的历史漂移 / 兼容性说明） */
  note?: string;
}

export const CHECK_FIELD_MAP: Record<string, CheckFieldInfo> = {
  attack_type: {
    check: 'attack_type', label: '攻击属性', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.attackType'],
  },
  target_hp: {
    check: 'target_hp', label: '目标 HP', source: 'unit', sourceLabel: '来自单位',
    paths: ['target.hp', 'target.currentStats.hp'], expect: 'positive-number',
  },
  self_hp: {
    check: 'self_hp', label: '自身 HP', source: 'unit', sourceLabel: '来自单位',
    paths: ['attacker.hp', 'attacker.currentStats.hp'], expect: 'positive-number',
  },
  target_attack_max: {
    check: 'target_attack_max', label: '目标攻击值', source: 'unit', sourceLabel: '来自单位',
    paths: ['target.melee', 'target.ranged', 'target.melee_attack', 'target.ranged_attack', 'target.currentStats.melee'],
    expect: 'positive-number',
    note: '历史漂移点：曾只读 melee_attack → 恒 0 → 决斗永不触发',
  },
  self_attack_max: {
    check: 'self_attack_max', label: '自身攻击值', source: 'unit', sourceLabel: '来自单位',
    paths: ['attacker.melee', 'attacker.ranged', 'attacker.melee_attack', 'attacker.ranged_attack', 'attacker.currentStats.melee'],
    expect: 'positive-number',
    note: '历史漂移点：同 target_attack_max',
  },
  has_armor: {
    check: 'has_armor', label: '是否装备防具', source: 'equip', sourceLabel: '来自装备',
    paths: ['unit.equipState[].type==="防具"', 'isPartActive(part)'],
    expect: 'true',
    note: '历史漂移点：曾读 unit.equipment.left_arm（该结构已停用）→ 恒 false → 抗性永不触发',
  },
  armor_resistance_type: {
    check: 'armor_resistance_type', label: '防具抗性类型', source: 'equip', sourceLabel: '来自装备',
    paths: ['unit.equipState[].resistance'], expect: 'non-empty-string',
  },
  attack_damage_type: {
    check: 'attack_damage_type', label: '伤害类型', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.attackDamageType'], expect: 'non-empty-string',
  },
  damage_dealt: {
    check: 'damage_dealt', label: '已造成伤害', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.damageDealt'], expect: 'positive-number',
  },
  target_faction: {
    check: 'target_faction', label: '目标阵营', source: 'unit', sourceLabel: '来自单位',
    paths: ['target.faction'], expect: 'non-empty-string',
  },
  current_round: {
    check: 'current_round', label: '当前轮次', source: 'battle', sourceLabel: '来自战局',
    paths: ['context.currentRound'], expect: 'positive-number',
  },
  target_in_range: {
    check: 'target_in_range', label: '目标在射程内', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.targetInRange'],
  },
  self_in_target_range: {
    check: 'self_in_target_range', label: '自身在目标射程内', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.selfInTargetRange'],
  },
  move_action_used: {
    check: 'move_action_used', label: '已使用移动', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.moveActionUsed'],
  },
  moving_unit_faction: {
    check: 'moving_unit_faction', label: '移动方阵营', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.moveContext.movingUnit.faction'],
  },
  blocking_units_count: {
    check: 'blocking_units_count', label: '阻挡单位数', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.moveContext.blockingUnits.length'],
  },
  blocking_units_aligned: {
    check: 'blocking_units_aligned', label: '阻挡排列方式', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.moveContext.blockingUnits'],
  },
  ally_in_line_of_sight: {
    check: 'ally_in_line_of_sight', label: '友军在视线内', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.allyInLineOfSight'],
  },
  ally_faction: {
    check: 'ally_faction', label: '友军阵营', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.allyFaction'],
  },
  ally_is_being_attacked: {
    check: 'ally_is_being_attacked', label: '友军正被攻击', source: 'ctx', sourceLabel: '来自战场上下文',
    paths: ['context.allyIsBeingAttacked'],
  },
  target_weapon_attack: {
    check: 'target_weapon_attack', label: '目标武器攻击值', source: 'equip', sourceLabel: '来自装备',
    paths: ['target.equipment.left_hand.attack'],
    note: '⚠ 仍读已停用的 equipment 结构（真实模型为 equipState[]），迁移时需一并改造',
  },
  target_has_weapon: {
    check: 'target_has_weapon', label: '目标是否持械', source: 'equip', sourceLabel: '来自装备',
    paths: ['target.equipment.left_hand.attack > 0'],
    note: '⚠ 同上，仍读已停用的 equipment 结构',
  },

  // ——— 2026-09-20 补齐解析器（原为无解析器，M2 迁移前必须补） ———
  // 方案A：阵营判定一律 role 优先、faction 回退（与 reactionHandlers/cover.cjs 同源）
  defending_units_faction: {
    check: 'defending_units_faction', label: '防守方阵营', source: 'unit', sourceLabel: '来自阻挡单位',
    paths: ['context.moveContext.blockingUnits[0].role', '.faction'],
    note: '联防(formation_defense)引用。注意：联防实际已在寻路层由 isCollinearBlockade 实现，movement_check 相位不点火',
  },
  self_faction: {
    check: 'self_faction', label: '自身阵营（援助者）', source: 'unit', sourceLabel: '来自单位',
    paths: ['context.self.role', 'context.self.faction', 'context.helper.role'],
    note: '援助(assist)引用；未提供 self/helper 时返回 null（宁可不触发，也不误判为同阵营）',
  },
  extra_turn_used_this_round: {
    check: 'extra_turn_used_this_round', label: '本轮已用过额外回合', source: 'unit', sourceLabel: '来自单位',
    paths: [
      'context.extraTurnUsedThisRound',
      'attacker._lastReactivationRound === round',
      'attacker.reactivatedRound === round',
    ],
    note: '再动(reattack)引用；追踪方式与 reactionHandlers/extra_turn.cjs 一致',
  },
};

export function getCheckFieldInfo(check: string): CheckFieldInfo {
  return CHECK_FIELD_MAP[check] || {
    check,
    label: check,
    source: 'unknown',
    sourceLabel: '⚠ 运行时未找到该字段',
    paths: [],
    note: '未登记的 check：请确认 tagProcessor.resolveCheck 是否已实现',
  };
}

/** 按契约断言取值是否符合预期；无 expect 定义时返回 null（表示仅展示） */
export function isCheckExpectMet(check: string, value: unknown): boolean | null {
  const info = CHECK_FIELD_MAP[check];
  if (!info || !info.expect) return null;
  switch (info.expect) {
    case 'positive-number': return typeof value === 'number' && value > 0;
    case 'non-empty-string': return typeof value === 'string' && value.length > 0;
    case 'true': return value === true;
    default: return null;
  }
}

/** 该 check 是否在运行时有解析器（无路径/未登记即视为无） */
export function hasResolver(check: string): boolean {
  const info = CHECK_FIELD_MAP[check];
  return !!(info && info.source !== 'unknown' && info.paths.length > 0);
}
