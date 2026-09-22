/**
 * Equipment + DamagePipe Integration Test（2026-09-22 对齐现行 calculate(config) API）
 *
 * 原版基于三代前的 DamagePipe.resolve(attacker, target, 'melee') 位置参数 + breakdown 形状，
 * 且假设 DamagePipe 内消耗护甲耐久（该职责已移交 equipmentDurability 管理器）。
 * 现对齐现行契约：
 *   DamagePipe.calculate({ attacker, defender, attack_type, damage_kind, terrainDefs, suppressCrit })
 *   → { stages: { base_attack, mobility_diff, temp_attack, defense, armor_reduction, ... },
 *       final_damage, is_crit, crit_multiplier, triggered_status }
 * 装备参与方式：defender.armor（护甲值）/ defender.equipment.<slot>.damage_kind_modifiers（类型减免）；
 * 攻击方武器攻击由上游（skillExecutor）合并入 melee/ranged 或经 baseDamage 覆盖，管线不再单独读取。
 */
const DamagePipe = require('../src/services/combatCore/damagePipe.cjs');

let passed = 0, failed = 0;
function check(name, cond, extra) {
  console.log(`  ${cond ? '✅' : '❌'} ${name}${cond ? '' : '  实际: ' + JSON.stringify(extra)}`);
  cond ? passed++ : failed++;
}
// 确定性环境：中性地形 + 禁用暴击，排除一切随机源
const NEUTRAL_TERRAIN = { plain: { damage_kind_modifiers: { kinetic: 1.0, beam: 1.0 }, defense_bonus: 0 } };
const base = { attack_type: 'melee', damage_kind: 'kinetic', terrainDefs: NEUTRAL_TERRAIN, suppressCrit: true };

console.log('=== Equipment + DamagePipe Integration Test（现行 calculate API）===\n');

// ── S1：基础攻击 + 机动差 ──
console.log('S1: 基础攻击力 + 机动值差');
{
  const r = DamagePipe.calculate({ ...base,
    attacker: { melee: 8, mobility: 4 },
    defender: { mobility: 3 },
  });
  check('base_attack = 攻方格斗 8', r.stages.base_attack === 8, r.stages);
  check('mobility_diff = 4-3 = 1', r.stages.mobility_diff === 1, r.stages);
  check('temp_attack = 8+1 = 9', r.stages.temp_attack === 9, r.stages);
  check('final_damage = 9（无防御）', r.final_damage === 9, r);
  check('suppressCrit 禁用暴击', r.is_crit === false, r);
}

// ── S2：护甲减伤（defender.armor 进 defense.base）──
console.log('S2: 护甲减伤 + 保底伤害');
{
  const r = DamagePipe.calculate({ ...base,
    attacker: { melee: 6, mobility: 3 },
    defender: { mobility: 2, armor: 7 },
  });
  check('defense.armor = 7', r.stages.defense.armor === 7, r.stages.defense);
  check('defense.total 含护甲', r.stages.defense.total >= 7, r.stages.defense);
  check('伤害被护甲打穿 → 保底 1', r.final_damage === 1, r);
}

// ── S3：综合（格斗 + 机动差 + 护甲）──
console.log('S3: 综合伤害 = (10 + 4) - 5 = 9');
{
  const r = DamagePipe.calculate({ ...base,
    attacker: { melee: 10, mobility: 5 },
    defender: { mobility: 1, armor: 5 },
  });
  check('mobility_diff = min(5, 5-1) = 4', r.stages.mobility_diff === 4, r.stages);
  check('temp_attack = 14', r.stages.temp_attack === 14, r.stages);
  check('defense.total = 5', r.stages.defense.total === 5, r.stages.defense);
  check('final_damage = 9', r.final_damage === 9, r);
}

// ── S4：装备伤害类型减免（equipment.<slot>.damage_kind_modifiers）──
console.log('S4: 装备类型减免（coating 对 kinetic -2）');
{
  const r = DamagePipe.calculate({ ...base,
    attacker: { melee: 5, mobility: 3 },
    defender: { mobility: 2, equipment: { coating: { damage_kind_modifiers: { kinetic: 2 } } } },
  });
  check('armor_reduction = 2（涂层按伤害种类匹配）', r.stages.armor_reduction === 2, r.stages);
  check('final_damage = (5+1) - 0 - 2 = 4', r.final_damage === 4, r);
}

// ── S5：baseDamage 覆盖入口（Segment 固定伤害汇流）──
console.log('S5: baseDamage 覆盖（固定伤害接入主管线）');
{
  const r = DamagePipe.calculate({ ...base,
    baseDamage: 10,
    attacker: { melee: 99 },  // 应被 baseDamage 覆盖
    defender: { mobility: 2, armor: 3 },
  });
  check('base_attack 被 baseDamage 覆盖为 10', r.stages.base_attack === 10, r.stages);
  check('override 标记置位', r.stages.base_attack_override === true, r.stages);
  check('final_damage = 10 - 2(机动差: 0-2) - 3 = 5', r.final_damage === 5, r);
}

// ── S6：确定性（同输入两次结果一致）──
console.log('S6: 同输入确定性');
{
  const mk = () => DamagePipe.calculate({ ...base,
    attacker: { melee: 8, mobility: 4 }, defender: { mobility: 3, armor: 2 } });
  const a = mk(), b = mk();
  check('两次结算 final_damage 一致', a.final_damage === b.final_damage, [a.final_damage, b.final_damage]);
}

console.log(`\n=== 完成: ${passed} 通过 / ${failed} 失败 ===`);
if (failed > 0) process.exit(1);
