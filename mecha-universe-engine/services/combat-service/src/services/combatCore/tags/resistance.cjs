/**
 * 抗性 (resistance)
 * 触发阶段: on_damage_taken (受到伤害时)
 * 优先级: 30
 * 效果: 有匹配抗性的防具时伤害-2
 */

module.exports = {
  id: 'resistance',
  name: '抗性',

  trigger: {
    phase: 'on_damage_taken',
    timing: 'damage_calculation'
  },

  conditions: {
    required: [
      { check: 'has_armor', value: true },
      { check: 'armor_resistance_type', ref: 'attack_damage_type', operator: '==' }
    ],
    armor_declaration: {
      // ★ 2026-09-18 对齐 skillContract.DAMAGE_KINDS 权威口径（原 'energy' 非规范值，
      //   实为 'beam' 的别名；equipmentDurability 亦按 kinetic/beam 判定全身装甲与涂层）
      types: ['kinetic', 'beam'],
      value: 2
    }
  },

  effects: [{
    type: 'damage_reduction',
    value: 2,
    calculation: 'subtract_before_armor'
  }],

  params: {
    priority: 30,
    optional: false,
    stacking: false,
    armor_linked: true,
    // ★ M3（2026-09-19）：归属门控。抗性属「防御方」被动，须由目标单位实际装配才生效。
    //   归属来源：机体 equipped_tags ∪ 未破损部件 tags，以及兼容映射 equipState[].resistance。
    //   置 false 可退回旧行为（任何带甲单位都减伤）。
    owner: 'target',
    requires_ownership: true
  }
};
