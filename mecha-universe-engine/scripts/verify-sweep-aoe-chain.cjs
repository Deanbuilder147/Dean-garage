/**
 * B′ 验证：扫射走通「技能链 AOE 完整链路」
 * 运行：node scripts/verify-sweep-aoe-chain.cjs
 *
 * 链路：编辑器/配置(glossary) → skillExecutor(roll.segments 门控) → trigger_entry 调度
 *      → 子技能完整执行 → _executeAreaSkill(形状命中) → targets[] → 网关逐目标写回
 *
 * ★ 忠实模拟生产：引擎只拿到 toExecutorUnit 的**扁平副本**，引擎内直写 hp 对真实单位无效；
 *   伤害必须经 final_damage / targets[] 由"网关"写回，才证明链路真的通。
 */
const path = require('path');
const fs = require('fs');
const SkillExecutor = require('../services/combat-service/src/services/combatCore/skillExecutor.cjs');
const DiceService = require('../services/combat-service/src/services/combatCore/diceService.cjs');

const cfgPath = path.join(__dirname, '..', 'services', 'combat-service', 'src', 'config', 'glossary-skill-config.json');
const glossary = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const SWEEP = glossary.skills.sweep;

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra !== undefined ? JSON.stringify(extra) : ''}`); }
};

// 真实战况单位（等价 battle.units 里的对象，只有网关写回才会变）
function realUnit(id, q, faction, over = {}) {
  return Object.assign({
    id, unitId: id, position: { q, r: 0 },
    currentStats: { hp: 20, maxHp: 20, attack: 10, defense: 0 },
    armor: 0, mobility: 0, faction, role: 'attack', skills: [], statusEffects: [],
  }, over);
}
// 等价网关 toExecutorUnit：扁平副本
function toExecutorUnit(u) {
  const s = u.currentStats || {};
  return {
    id: u.unitId ?? u.id, q: u.position?.q ?? 0, r: u.position?.r ?? 0,
    hp: s.hp ?? 0, max_hp: s.maxHp ?? s.hp ?? 0,
    attack: s.attack ?? 0, melee: s.attack ?? 0, ranged: s.attack ?? 0,
    defense: s.defense ?? 0, armor: u.armor ?? 0, mobility: u.mobility ?? 0,
    faction: u.faction, role: u.role, statusEffects: [], skills: [], _meta: {},
  };
}
// 网关写回（等价 combat.ts Phase 32-AOE）
function gatewayWriteBack(res, realMap, primaryId) {
  const applied = {};
  if (Array.isArray(res.targets) && res.targets.length) {
    res.targets.forEach((t) => {
      const ru = realMap[String(t.unitId)];
      if (!ru) return;
      const d = Number(t.finalDamage) || 0;
      if (d > 0) { ru.currentStats.hp -= d; applied[t.unitId] = d; }
    });
  } else if (Number(res.final_damage) > 0) {
    const ru = realMap[primaryId];
    if (ru) { ru.currentStats.hp -= Number(res.final_damage); applied[primaryId] = Number(res.final_damage); }
  }
  return applied;
}

function run(dice, realCaster, realEnemies) {
  const exec = new SkillExecutor();
  const casterEx = toExecutorUnit(realCaster);
  const enemyEx = realEnemies.map(toExecutorUnit);
  const allUnits = [casterEx, ...enemyEx];
  const context = { allUnits, battleState: { terrainDefs: {} } };
  const origRoll = DiceService.roll;
  DiceService.roll = () => dice;
  let res;
  try { res = exec.executeUniversalSkill('sweep', casterEx, enemyEx[0], context, SWEEP); }
  finally { DiceService.roll = origRoll; }
  const realMap = {};
  [realCaster, ...realEnemies].forEach((u) => { realMap[u.id] = u; });
  const applied = gatewayWriteBack(res, realMap, realEnemies[0].id);
  return { res, applied };
}

console.log('\n=== B′ 扫射技能链 AOE 全链验证 ===');

// 1. 骰 1-3：精准单体 —— 单体 final_damage 写回
{
  const c = realUnit('caster', 0, 'earth');
  const e1 = realUnit('e1', 1, 'maxion'), e2 = realUnit('e2', 2, 'maxion'), e3 = realUnit('e3', 3, 'maxion');
  const { res, applied } = run(2, c, [e1, e2, e3]);
  ok('case1 单体分支: final_damage=2', Number(res.final_damage) === 2, { fd: res.final_damage });
  ok('case1 单体分支: 主目标扣 2（网关写回 20→18）', e1.currentStats.hp === 18, { e1: e1.currentStats.hp });
  ok('case1 单体分支: 其它目标不受影响', e2.currentStats.hp === 20 && e3.currentStats.hp === 20, { e2: e2.currentStats.hp, e3: e3.currentStats.hp });
}

// 2. 骰 4-6：范围扫射 —— 形状内每目标各 2，经 targets[] 逐目标写回
{
  const c = realUnit('caster', 0, 'earth');
  const e1 = realUnit('e1', 1, 'maxion'), e2 = realUnit('e2', 2, 'maxion'), e3 = realUnit('e3', 3, 'maxion');
  const { res, applied } = run(5, c, [e1, e2, e3]);
  ok('case2 范围分支: result.targets 产出 3 条', Array.isArray(res.targets) && res.targets.length === 3, { t: res.targets && res.targets.length });
  ok('case2 范围分支: 每目标 finalDamage=2', Array.isArray(res.targets) && res.targets.every((t) => t.finalDamage === 2), res.targets);
  ok('case2 范围分支: 三目标各扣 2（20→18）', e1.currentStats.hp === 18 && e2.currentStats.hp === 18 && e3.currentStats.hp === 18, { e1: e1.currentStats.hp, e2: e2.currentStats.hp, e3: e3.currentStats.hp });
  ok('case2 范围分支: hit_count=3', res.hit_count === 3, { hc: res.hit_count });
}

// 3. 每目标伤害一致性（★ 已知缺口 G6：技能链攻击路径未接入 DamagePipe，
//    护甲/防御不参与减伤；本用例只断言「各目标一致」，不声称减伤生效）
{
  const c = realUnit('caster', 0, 'earth');
  const e1 = realUnit('e1', 1, 'maxion', { armor: 5 }), e2 = realUnit('e2', 2, 'maxion', { armor: 5 }), e3 = realUnit('e3', 3, 'maxion', { armor: 5 });
  [e1, e2, e3].forEach((u) => { u.currentStats.defense = 3; });
  const { res } = run(5, c, [e1, e2, e3]);
  const per = Array.isArray(res.targets) ? res.targets.map((t) => t.finalDamage) : [];
  ok('case3 一致性: targets 仍产出 3 条', per.length === 3, per);
  ok('case3 一致性: 各目标伤害相等（AOE 逐目标独立同参结算）', per.every((d) => d === per[0] && d > 0), per);
}

// 4. 形状外目标不被命中（形状是静态 right 三格，左后方敌人不在形状内）
{
  const c = realUnit('caster', 0, 'earth');
  const e1 = realUnit('e1', -1, 'maxion');   // 左侧：不在 "right" 形状内
  const { res } = run(5, c, [e1]);
  ok('case4 形状外: 不产出 3 条 targets（形状仅 right）', !(Array.isArray(res.targets) && res.targets.length === 3), { t: res.targets && res.targets.length });
}

// ───────── 缺口修复验证（G6 护甲 / 均摊浮动 / 友军过滤 / 形状基准） ─────────
function runInline(def, dice, realCaster, realEnemies) {
  const exec = new SkillExecutor();
  const casterEx = toExecutorUnit(realCaster);
  const enemyEx = realEnemies.map(toExecutorUnit);
  const context = { allUnits: [casterEx, ...enemyEx], battleState: { terrainDefs: {} } };
  const origRoll = DiceService.roll;
  DiceService.roll = () => dice;
  let res;
  try { res = exec.executeUniversalSkill(def.id, casterEx, enemyEx[0], context, def); }
  finally { DiceService.roll = origRoll; }
  const realMap = {};
  [realCaster, ...realEnemies].forEach((u) => { realMap[u.id] = u; });
  gatewayWriteBack(res, realMap, realEnemies[0].id);
  return res;
}

// 5. 均摊随命中数浮动：2 目标 → 6/2 = 各 3（旧实现恒为每目标一份完整伤害）
{
  const c = realUnit('caster', 0, 'earth');
  const e1 = realUnit('e1', 1, 'maxion'), e2 = realUnit('e2', 2, 'maxion');
  const { res } = run(5, c, [e1, e2]);
  ok('case5 均摊: 2 目标各 3（6/2）', e1.currentStats.hp === 17 && e2.currentStats.hp === 17, { e1: e1.currentStats.hp, e2: e2.currentStats.hp });
  ok('case5 均摊: 总伤害守恒 6', res.targets.reduce((a, t) => a + t.finalDamage, 0) === 6, res.targets);
}

// 6. G6 护甲生效：use_main_pipe 开启后，护甲参与减伤（保底 1）
{
  const c = realUnit('caster', 0, 'earth');
  const e1 = realUnit('e1', 1, 'maxion', { armor: 5 }), e2 = realUnit('e2', 2, 'maxion', { armor: 5 }), e3 = realUnit('e3', 3, 'maxion', { armor: 5 });
  run(5, c, [e1, e2, e3]);
  ok('case6 护甲: 有甲目标伤害降至保底 1（20→19）', e1.currentStats.hp === 19 && e2.currentStats.hp === 19 && e3.currentStats.hp === 19, { e1: e1.currentStats.hp, e2: e2.currentStats.hp, e3: e3.currentStats.hp });
}

// 7. 友军同样作为目标（aoe_target_filter:'all'）
{
  const c = realUnit('caster', 0, 'earth');
  const ally = realUnit('a1', 2, 'earth'); // 同阵营，位于形状内
  const e1 = realUnit('e1', 1, 'maxion');
  const def = {
    id: 't_aoe_all', label: 'AOE·含友军', action_type: 'attack', base_damage: 2, category: 'ranged',
    no_roll_mult: true, aoe_target_filter: 'all',
    map_cannon: { directions: { right: [[1, 0], [2, 0], [3, 0]] } },
  };
  const res = runInline(def, 5, c, [e1, ally]);
  const ids = (res.targets || []).map((t) => String(t.unitId));
  ok('case7 友军过滤: filter=all 时友军被命中', ids.includes('a1'), ids);
  ok('case7 友军过滤: 友军确实扣血（20→18）', ally.currentStats.hp === 18, { a1: ally.currentStats.hp });
}

// 8. 形状基准：aoe_origin='target'（以主目标为中心，而非施法者）
{
  const c = realUnit('caster', 0, 'earth');
  const e1 = realUnit('e1', 1, 'maxion'); // 主目标（原点）
  const e3 = realUnit('e3', 3, 'maxion'); // 在以目标为原点的形状内（1+2=3）
  const def = {
    id: 't_aoe_origin', label: 'AOE·以目标为中心', action_type: 'attack', base_damage: 2, category: 'ranged',
    no_roll_mult: true, aoe_origin: 'target',
    map_cannon: { directions: { right: [[1, 0], [2, 0]] } },
  };
  const res = runInline(def, 5, c, [e1, e3]);
  const ids = (res.targets || []).map((t) => String(t.unitId));
  ok('case8 形状基准: 原点为目标时命中其前方格（e3）', ids.includes('e3'), ids);
  ok('case8 形状基准: 原点自身（e1）不被命中', !ids.includes('e1'), ids);
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail ? 1 : 0);
