/**
 * 验证：ROLL 分支（编辑器写入 tree.ROLL.branches）被引擎 _walkPhaseTree 真实执行。
 * 复刻 collectToDraft 产物形状：连续区间 → lower/upper；不连续骰面 → 多个分支；未命中补集 → 按面 miss 分支。
 * 运行：node scripts/verify-roll-branch-tree.cjs
 */
const SkillExecutor = require('../services/combat-service/src/services/combatCore/skillExecutor.cjs');
const DiceService = require('../services/combat-service/src/services/combatCore/diceService.cjs');

function baseUnit(id, over = {}) {
  return Object.assign({ id, q: 0, r: 0, faction: 'earth', role: 'attack', maxHp: 100, hp: 100, attack: 10, armor: 0, defense: 0, mobility: 0, statusEffects: [], skills: [] }, over);
}
function enemy(id, q, over = {}) {
  return Object.assign({ id, q, r: 0, faction: 'maxion', role: 'defense', maxHp: 20, hp: 20, attack: 5, armor: 0, defense: 0, mobility: 0, statusEffects: [], skills: [] }, over);
}
function run(skillDef, dice, caster, targets) {
  const exec = new SkillExecutor();
  const context = { allUnits: [caster, ...targets], battleState: { terrainDefs: {} } };
  const orig = DiceService.roll;
  DiceService.roll = () => dice;
  let res;
  try { res = exec.executeUniversalSkill(skillDef.id || 't', caster, targets[0], context, skillDef); }
  finally { DiceService.roll = orig; }
  return res;
}
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (x ? '  ' + JSON.stringify(x) : '')); } };

const DMG = (v) => ({ type: 'direct_damage', atom_key: 'direct_damage', damage_mode: 'override', flat_value: v, fixed_rate_multiplier: 1, armor_pen: 0 });

// 场景A：连续区间 6 / 4-5 + 未命中补集（lower/upper）
console.log('\n=== 场景A：连续区间 + 未命中补集 ===');
{
  const sk = {
    id: 'rolltree', name: '掷骰分叉', action_type: 'attack', base_damage: 0, schema_version: 2,
    tree: [
      { phase: 'WHEN', atoms: [] }, { phase: 'IF', atoms: [] },
      { phase: 'ROLL', atoms: [{ type: 'roll_segment', atom_key: 'roll_segment', effectType: 'roll_segment', values: { sides: 6, method: 'single' } }],
        branches: [
          { label: '大成功', color: '#ff5d73', lower: 6, upper: 6, effects: [DMG(-10)] },
          { label: '中等', color: '#ffb000', lower: 4, upper: 5, effects: [DMG(-5)] },
          { label: '未命中·全失效', miss: true, lower: 1, upper: 1, effects: [] },
          { label: '未命中·全失效', miss: true, lower: 2, upper: 2, effects: [] },
          { label: '未命中·全失效', miss: true, lower: 3, upper: 3, effects: [] }
        ] },
      { phase: 'DO', atoms: [] }, { phase: 'AFTER', atoms: [] }, { phase: 'COST', atoms: [] }
    ]
  };
  const t = (dice, exp) => { const c = baseUnit('c'), e = enemy('e1', 1); run(sk, dice, c, [e]); ok(`roll=${dice} → hp=${exp}`, e.hp === exp, { hp: e.hp }); };
  t(6, 10); t(5, 15); t(4, 15); t(3, 20); t(2, 20); t(1, 20);
}

// 场景B：不连续骰面 [6]+[4] + all_or_nothing（补集按面拆 miss 分支：1,2,3,5）
console.log('\n=== 场景B：不连续骰面 + all_or_nothing ===');
{
  const sk = {
    id: 'rolltree2', name: '掷骰分叉2', action_type: 'attack', base_damage: 0, schema_version: 2,
    roll: { all_or_nothing: true },
    tree: [
      { phase: 'WHEN', atoms: [] }, { phase: 'IF', atoms: [] },
      { phase: 'ROLL', atoms: [{ type: 'roll_segment', atom_key: 'roll_segment', effectType: 'roll_segment', values: { sides: 6, method: 'single' } }],
        branches: [
          { label: '暴击', color: '#ff5d73', lower: 6, upper: 6, effects: [DMG(-10)] },
          { label: '命中', color: '#ffb000', lower: 4, upper: 4, effects: [DMG(-7)] },
          { label: '未命中·全失效', miss: true, lower: 1, upper: 1, effects: [] },
          { label: '未命中·全失效', miss: true, lower: 2, upper: 2, effects: [] },
          { label: '未命中·全失效', miss: true, lower: 3, upper: 3, effects: [] },
          { label: '未命中·全失效', miss: true, lower: 5, upper: 5, effects: [] }
        ] },
      { phase: 'DO', atoms: [] }, { phase: 'AFTER', atoms: [] }, { phase: 'COST', atoms: [] }
    ]
  };
  const t = (dice, exp) => { const c = baseUnit('c'), e = enemy('e1', 1); run(sk, dice, c, [e]); ok(`roll=${dice} → hp=${exp}`, e.hp === exp, { hp: e.hp }); };
  t(6, 10); t(4, 13); t(5, 20); t(1, 20); t(3, 20); t(2, 20);
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail ? 1 : 0);
