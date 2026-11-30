/**
 * 专注射击 (focused_shot)
 * 触发阶段: pre_attack (攻击前)
 * 优先级: 40
 * 效果: 远程攻击时放弃移动，掷骰获得伤害加成
 */

module.exports = {
  id: 'focused_shot',
  name: '专注射击',

  trigger: {
    phase: 'pre_attack',
    timing: 'before_damage_calc'
  },

  conditions: {
    required: [
      { check: 'attack_type', value: 'ranged', operator: '==' },
      { check: 'move_action_used', value: false, operator: '==' }
    ],
    action_cost: {
      give_up: 'move_action',
      remaining: false
    }
  },

  effects: [{
    type: 'damage_bonus_dice',
    dice: {
      required: true,
      sides: 6,
      choices: [
        { range: [1, 4], damage_bonus: 3 },
        { range: [5, 6], damage_bonus: 5 }
      ]
    }
  }],

  params: {
    priority: 40,
    optional: true,
    setup_phase: 'turn_start',
    // ★ 2026-09-21：开启归属门控。此前未声明 → 任何未移动的远程攻击方都白拿 +3/+5（过度触发）。
    requires_ownership: true,
    owner: 'caster',
    // ⚠ 刻意**不**桥接 legacy_skill_key：旧实现 applyFocusedFire（damageModifiers.cjs）
    //   仍在实时主链路 skillExecutor._executeAttackSkill 中生效（按 config 的 bonus_pct 并入），
    //   与本 tag 的固定 +3/+5 是两套并存模型。若桥接 'focused_fire'，持有该技能的单位会
    //   **两次加成**。故本 tag 仅对「真正装配了 focused_shot 词条」的单位生效。
    legacy_skill_key: null
  }
};
