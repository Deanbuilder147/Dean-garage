/**
 * 决斗 (duel)
 * 触发阶段: pre_attack (攻击前)
 * 优先级: 10
 * 效果: 双方互相在射程内且HP都低于对方攻击值时，进入决斗模式
 */

module.exports = {
  id: 'duel',
  name: '决斗',

  trigger: {
    phase: 'pre_attack',
    timing: 'before_damage_calc'
  },

  conditions: {
    required: [
      { check: 'target_in_range', value: true, operator: '==' },
      { check: 'self_in_target_range', value: true, operator: '==' },
      { check: 'self_hp', ref: 'target_attack_max', operator: '<' },
      { check: 'target_hp', ref: 'self_attack_max', operator: '<' }
    ]
  },

  effects: [{
    type: 'duel_resolution',
    dice: {
      required: true,
      sides: 6,
      participants: ['attacker', 'defender'],
      outcomes: {
        'higher_wins': 'winner_continues_attack',
        'tie': 'both_dead'
      }
    }
  }],

  params: {
    priority: 10,
    optional: false,
    interrupt: true,
    // ★ 2026-09-21：开启归属门控。此前未声明 → 任何「互相在射程内且 HP 互低于对方攻击值」的
    //   一对单位都会自动进入决斗（严重过度触发）。
    //   归属方=攻击方（与 reactionHandlers/duel.cjs 的 duelCheck 一致：unitHasSkill(caster,'duel')）。
    requires_ownership: true,
    owner: 'caster',
    // 桥接旧数据源：旧链路判定依据是 unit.skills 中的 'duel'（玩家经 /resolve-duel 端点主动发起，
    //   与本处的攻击前自动判定不是同一次结算，故桥接不会重复）。
    legacy_skill_key: 'duel'
  }
};
