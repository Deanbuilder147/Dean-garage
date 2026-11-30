/**
 * 「扫射」词条 · POST /tag-config/simulate 等价测试
 * ------------------------------------------------------------------
 * 复刻 simulate 端点逻辑（processPhase + applyTagEffects），并扩展断言：
 *   A. 骰 1-3（精准单体）→ 伤害 -2，不消耗移动
 *   B. 骰 4-6（范围压制）→ 伤害 -6，不消耗移动（负向修正不附加"放弃移动"）
 *   C. 近战攻击 → 不触发（attack_type == ranged 条件门控）
 *   D. 未装配词条 → 不触发（requires_ownership 归属门控）
 *   E. 与专注射击共存 → 优先级序 sweep(45) 先于 focused_shot(40)；
 *      负向(sweep)不耗移动、正向(focused_shot)耗移动
 *   F. 回归：专注射击单独触发仍消耗移动（正向路径不受语义修正影响）
 */
const BASE = '../src/services/combatCore';
const { getGlossaryConfig } = require(BASE + '/configLoader.cjs');
const tagRegistry = require(BASE + '/tagRegistry.cjs');
const tagProcessor = require(BASE + '/tagProcessor.cjs');
const tagEffectApplier = require(BASE + '/tagEffectApplier.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  console.log(`  ${cond ? '✅' : '❌'} ${name}${cond ? '' : '  实际: ' + JSON.stringify(extra)}`);
  cond ? pass++ : fail++;
};

// ═══ 注册扫射词条（自包含：编辑器产出的 tag 形状内联注册，不依赖持久化配置） ═══
// 注：用户指正真实编辑器是 /glossary-forge-crystal（产出 cfg.skills 六段树，经 configTagBridge
// 编译）；本文件改为自包含验证 tag 管线机制（骰面分支/优先级归位/生产休眠），不绑定具体编辑器产出。
const SWEEP_TAG = {
  id: 'sweep', name: '扫射',
  trigger: { phase: 'pre_attack' },
  conditions: { required: [{ check: 'attack_type', operator: '==', value: 'ranged' }] },
  effects: [{ type: 'damage_bonus_dice', dice: { sides: 6, choices: [
    { range: [1, 3], damage_bonus: -2, label: '精准单体' },
    { range: [4, 6], damage_bonus: -6, label: '范围压制' },
  ] } }],
  params: { priority: 45, requires_ownership: true, owner: 'caster' },
};
tagRegistry.registerTag(SWEEP_TAG);
console.log('【注册验证】');
const preAttack = tagRegistry.getTagsForPhase('pre_attack').map(t => `${t.id}(${t.params.priority})`);
console.log(`  pre_attack 相位序: ${preAttack.join(' > ')}`);
ok('sweep(45) 应排在 focused_shot(40) 之前', preAttack[0].startsWith('sweep') && preAttack.some(x => x.startsWith('focused_shot')), preAttack);

// ═══ simulate 等价（端点同款 processPhase + applyTagEffects） ═══
function simulate(phase, ctx, mutators) {
  const results = tagProcessor.processPhase(phase, ctx);
  const out = tagEffectApplier.applyTagEffects(phase, ctx, results, mutators);
  return { results, out };
}
const mkAttacker = (tags) => ({ id: 'A', equipped_tags: tags, hp: 10, currentStats: { hp: 10 }, mobility: 3 });
const mkTarget = () => ({ id: 'B', hp: 10, currentStats: { hp: 10 }, mobility: 2 });
const mkMut = (state) => ({
  addDamage: (n) => { state.dmg = Math.max(0, state.dmg + n); },
  setDamage: (n) => { state.dmg = Math.max(0, n); },
  consumeAction: (u, kind) => { state.consumed.push(kind); return true; },
  log: (m) => { state.logs.push(m); },
});

console.log('\n【A. 骰 1-3 精准单体 → 伤害 -2，不耗移动】');
{
  const st = { dmg: 10, consumed: [], logs: [] };
  const { results, out } = simulate('pre_attack',
    { attacker: mkAttacker(['sweep']), target: mkTarget(), attackType: 'ranged', moveActionUsed: false, dice: 2, damageDealt: 10 },
    mkMut(st));
  ok('sweep 触发', results.some(r => r.tagId === 'sweep'), results.map(r => r.tagId));
  ok('分支=精准单体 damageBonus -2', results[0].effects[0].damageBonus === -2, results[0].effects[0]);
  ok('伤害 10-2=8', st.dmg === 8, st.dmg);
  ok('负向修正不消耗移动', st.consumed.length === 0, st.consumed);
}

console.log('\n【B. 骰 4-6 范围压制 → 伤害 -6，不耗移动】');
{
  const st = { dmg: 10, consumed: [], logs: [] };
  const { results } = simulate('pre_attack',
    { attacker: mkAttacker(['sweep']), target: mkTarget(), attackType: 'ranged', moveActionUsed: false, dice: 5, damageDealt: 10 },
    mkMut(st));
  ok('分支=范围压制 damageBonus -6', results[0].effects[0].damageBonus === -6, results[0].effects[0]);
  ok('伤害 10-6=4', st.dmg === 4, st.dmg);
  ok('负向修正不消耗移动', st.consumed.length === 0, st.consumed);
}

console.log('\n【C. 近战 → 不触发（条件门控）】');
{
  const { results } = simulate('pre_attack',
    { attacker: mkAttacker(['sweep']), target: mkTarget(), attackType: 'melee', moveActionUsed: false, dice: 2, damageDealt: 10 },
    mkMut({ dmg: 10, consumed: [], logs: [] }));
  ok('近战不触发 sweep', !results.some(r => r.tagId === 'sweep'), results.map(r => r.tagId));
}

console.log('\n【D. 未装配 → 不触发（归属门控）】');
{
  const { results } = simulate('pre_attack',
    { attacker: mkAttacker([]), target: mkTarget(), attackType: 'ranged', moveActionUsed: false, dice: 2, damageDealt: 10 },
    mkMut({ dmg: 10, consumed: [], logs: [] }));
  ok('未装配不触发 sweep', !results.some(r => r.tagId === 'sweep'), results.map(r => r.tagId));
}

console.log('\n【E. 与专注射击共存（同骰 5）】');
{
  const st = { dmg: 10, consumed: [], logs: [] };
  const { results, out } = simulate('pre_attack',
    { attacker: mkAttacker(['sweep', 'focused_shot']), target: mkTarget(), attackType: 'ranged', moveActionUsed: false, dice: 5, damageDealt: 10 },
    mkMut(st));
  ok('两词条都触发', results.some(r => r.tagId === 'sweep') && results.some(r => r.tagId === 'focused_shot'), results.map(r => r.tagId));
  ok('sweep(45) 先于 focused_shot(40) 结算', out.applied[0].tagId === 'sweep', out.applied.map(a => a.tagId));
  ok('净伤害 10-6+5=9', st.dmg === 9, st.dmg);
  ok('仅专注射击消耗移动（正向）', JSON.stringify(st.consumed) === '["MOVE"]', st.consumed);
}

console.log('\n【F. 回归：专注射击单独触发仍消耗移动】');
{
  const st = { dmg: 10, consumed: [], logs: [] };
  simulate('pre_attack',
    { attacker: mkAttacker(['focused_shot']), target: mkTarget(), attackType: 'ranged', moveActionUsed: false, dice: 5, damageDealt: 10 },
    mkMut(st));
  ok('伤害 10+5=15', st.dmg === 15, st.dmg);
  ok('正向加成仍消耗移动', JSON.stringify(st.consumed) === '["MOVE"]', st.consumed);
}

console.log('\n【G. 生产现实：attackType=skill 时 sweep 休眠（无双发，但也无并存）】');
console.log('   前端所有攻击发 attack_type=skill（NewBattleView/MobileBattleView/靶场页一致），');
console.log('   网关 SKILL_REQUIRED 拒绝 melee/ranged 基础攻击；runAttackInternal 把 opts.attack_type');
console.log('   原样传给 pre_attack ctx（2475 行，无归一化）→ ctx.attackType 恒为 skill。');
console.log('   故 sweep/focused_shot 等「attack_type==ranged」条件的 tag 在生产路径永不触发 → 休眠。');
{
  const { results } = simulate('pre_attack',
    { attacker: mkAttacker(['sweep']), target: mkTarget(), attackType: 'skill', moveActionUsed: false, dice: 2, damageDealt: 10 },
    mkMut({ dmg: 10, consumed: [], logs: [] }));
  ok('生产路径 attackType=skill → sweep 不触发（与 sweep 技能无双发，但也无并存）', !results.some(r => r.tagId === 'sweep'), results.map(r => r.tagId));
}
console.log('\n═══ 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ═══');
process.exit(fail ? 1 : 0);
process.exit(fail ? 1 : 0);
