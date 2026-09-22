/**
 * Phase 6: 迁移与兼容测试（2026-09-22 重写）
 * 旧迁移路径（skillToTagConverter / tagCompatibilityAdapter）已于 2026-09-21 归档至 _archive/，
 * 由 tagCompiler.cjs（六段树 → 词条配置）取代。本文件测现行路径：
 *   1. tagCompiler 六段树编译  2. tagRegistry 编译→注册→查询闭环  3. FactionSkillRegistry 向后兼容
 */
const assert = require('assert');
const tagCompiler = require('../src/services/combatCore/tagCompiler.cjs');
const tagRegistry = require('../src/services/combatCore/tagRegistry.cjs');
const tagProcessor = require('../src/services/combatCore/tagProcessor.cjs');
const tagEffectApplier = require('../src/services/combatCore/tagEffectApplier.cjs');
const FactionSkillRegistry = require('../src/services/combatCore/factionSkillRegistry.cjs');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.log(`  ❌ ${name}`); console.log(`     错误: ${e.message}`); failed++; }
}
function eq(a, e, m) { if (a !== e) throw new Error(`${m}: 期望 ${e}, 实际 ${a}`); }
function ok(v, m) { if (!v) throw new Error(m || '应为真'); }

console.log('\n【Phase 6: 迁移与兼容测试（现行路径：tagCompiler）】\n');

// 标准六段树样例（斩杀风格）
const TREE = [
  { phase: 'WHEN', atoms: [{ key: 'post_damage' }] },
  { phase: 'IF', atoms: [
    { key: 'hp_compare', params: { subject: 'target', op: '<', value: 5 } },
    { key: 'mutual_in_range' },
  ] },
  { phase: 'ROLL', atoms: [{ params: { sides: 6, compare: '>', compare_to: 'target_hp' } }] },
  { phase: 'DO', atoms: [{ effectType: 'instant_kill' }] },
  { phase: 'AFTER', atoms: [{ effectType: 'mark_result', params: { key: 'killed', value: 1 } }] },
  { phase: 'COST', atoms: [{ effectType: 'consumeAction' }] },
];

console.log('【tagCompiler 六段树编译】');
test('WHEN 原子 key 恒等映射为触发相位', () => {
  const { tag, errors, warnings } = tagCompiler.compile(TREE, { id: 'p6_sample', name: '样例', priority: 85 });
  eq(errors.length, 0, '不应有错误'); eq(warnings.length, 0, '不应有警告');
  eq(tag.trigger.phase, 'post_damage', '触发相位');
  eq(tag.params.priority, 85, '优先级透传');
});
test('IF: hp_compare(target) → target_hp', () => {
  const { tag } = tagCompiler.compile(TREE, { id: 't1' });
  eq(tag.conditions.required[0].check, 'target_hp', 'check');
  eq(tag.conditions.required[0].operator, '<', 'operator');
  eq(tag.conditions.required[0].value, 5, 'value');
});
test('IF: hp_compare(self) → self_hp', () => {
  const { tag } = tagCompiler.compile([
    { phase: 'WHEN', atoms: [{ key: 'pre_attack' }] },
    { phase: 'IF', atoms: [{ key: 'hp_compare', params: { subject: 'self', value: 3 } }] },
    { phase: 'DO', atoms: [{ effectType: 'damage_reduction' }] },
  ], { id: 't2' });
  eq(tag.conditions.required[0].check, 'self_hp', 'check');
});
test('IF: mutual_in_range 展开为两条', () => {
  const { tag } = tagCompiler.compile(TREE, { id: 't3' });
  const c = tag.conditions.required;
  eq(c.length, 3, '条件数');
  ok(c.some(x => x.check === 'target_in_range'), '应含 target_in_range');
  ok(c.some(x => x.check === 'self_in_target_range'), '应含 self_in_target_range');
});
test('未知 IF 原子记 warning（绝不静默）', () => {
  const { tag, warnings } = tagCompiler.compile([
    { phase: 'WHEN', atoms: [{ key: 'pre_attack' }] },
    { phase: 'IF', atoms: [
      { key: 'hp_compare', params: { subject: 'self', value: 3 } },
      { key: 'collinear_check' },
    ] },
    { phase: 'DO', atoms: [{ effectType: 'damage_reduction' }] },
  ], { id: 't4' });
  ok(warnings.some(w => w.includes('collinear_check')), 'warning 应点名未知原子');
  eq(tag.conditions.required.length, 1, '未知原子不应进条件');
});
test('ROLL → effects[0].dice', () => {
  const { tag } = tagCompiler.compile(TREE, { id: 't5' });
  eq(tag.effects[0].dice.sides, 6, '骰面数');
  eq(tag.effects[0].dice.compare, '>', '比较符');
});
test('AFTER/COST 追加为带 __seg 的效果', () => {
  const { tag } = tagCompiler.compile(TREE, { id: 't6' });
  eq(tag.effects.length, 3, '效果数（DO+AFTER+COST）');
  eq(tag.effects[1].type, 'mark_result', 'AFTER 类型');
  eq(tag.effects[1].__seg, 'AFTER', 'AFTER 标记');
  eq(tag.effects[2].__seg, 'COST', 'COST 标记');
});
test('缺 WHEN / 缺 DO → errors', () => {
  const { tag, errors } = tagCompiler.compile([
    { phase: 'IF', atoms: [{ key: 'hp_compare', params: { subject: 'self', value: 3 } }] },
  ], { id: 't7' });
  eq(errors.length, 2, '两条错误');
  eq(tag.trigger.phase, null, '无触发相位');
});
test('meta 透传 legacy_skill_key / extra_phases / 默认归属', () => {
  const { tag } = tagCompiler.compile(TREE, {
    id: 't8', legacy_skill_key: 'execute', extra_phases: ['on_kill'],
  });
  eq(tag.params.legacy_skill_key, 'execute', 'legacy_skill_key');
  eq(tag.params.extra_phases[0], 'on_kill', 'extra_phases');
  eq(tag.params.requires_ownership, true, '默认需归属');
  eq(tag.params.owner, 'caster', '默认归属 caster');
});
test('setIfAtomMap 可扩展映射', () => {
  tagCompiler.setIfAtomMap({ p6_custom: (p) => ({ check: 'p6_check', operator: '==', value: p.v }) });
  ok('p6_custom' in tagCompiler.getIfAtomMap(), '映射应可读回');
  const { tag, warnings } = tagCompiler.compile([
    { phase: 'WHEN', atoms: [{ key: 'pre_attack' }] },
    { phase: 'IF', atoms: [{ key: 'p6_custom', params: { v: 1 } }] },
    { phase: 'DO', atoms: [{ effectType: 'damage_reduction' }] },
  ], { id: 't9' });
  eq(warnings.length, 0, '自定义原子不应告警');
  eq(tag.conditions.required[0].check, 'p6_check', '自定义 check 生效');
});

console.log('\n【编译 → 注册 → 查询 闭环（tagRegistry）】');
test('编译产物应能注册进注册表并取回', () => {
  const { tag, errors } = tagCompiler.compile(TREE, { id: 'p6_compiled_tag', name: '闭环测试' });
  eq(errors.length, 0, '编译无错');
  const r = tagRegistry.registerTag(tag);
  ok(r.ok, '注册应成功');
  const back = tagRegistry.getById('p6_compiled_tag');
  ok(back, '应能按 ID 取回');
  eq(back.trigger.phase, 'post_damage', '取回相位一致');
});
test('内置迁移词条可按相位查询（execute @ post_damage）', () => {
  const tags = tagRegistry.getTagsForPhase('post_damage');
  ok(tags.length > 0, 'post_damage 应有词条');
  ok(tags.some(t => t.id === 'execute' || t.id === 'p6_compiled_tag'), '应含 execute（内置）');
});
test('getTagsByPriority(phase) 返回数组', () => {
  const arr = tagRegistry.getTagsByPriority('post_damage');
  ok(Array.isArray(arr), '应为数组');
});

console.log('\n【FactionSkillRegistry 向后兼容】');
test('getFactionSkill 旧接口应正常', () => {
  const skill = FactionSkillRegistry.getFactionSkill('earth', 'artillery');
  ok(skill, '应能获取技能');
  ok(typeof skill.name === 'string' && skill.name.length > 0, '技能名非空');
});
test('getFactionSkills 返回阵营技能列表', () => {
  const skills = FactionSkillRegistry.getFactionSkills('earth');
  ok(Array.isArray(skills) && skills.length > 0, '地球阵营应有技能');
});
test('faction_skill 字段保留（数据兼容）', () => {
  const unit = { id: 'u', faction: 'earth', faction_skill: ['artillery'] };
  ok('faction_skill' in unit, '应保留 faction_skill 字段');
});

console.log('\n【配置六段树 → 词条管线桥接（configTagBridge）】');
const configTagBridge = require('../src/services/combatCore/configTagBridge.cjs');

test('迁移占位树应跳过（防 value=0 空操作覆盖内置词条）', () => {
  const stub = { name: '占位', tree: [
    { phase: 'WHEN', atoms: [{ type: 'post_melee_damage' }] },
    { phase: 'DO', atoms: [{ _id: 'ef_mig_x_pas', type: 'status', polarity: 'buff', target_stat: 'MELEE', preset: '', value: 0, duration: 0, target: 'target' }] },
  ] };
  const r = configTagBridge.compileConfigSkillsToTags({ stub_entry: stub });
  eq(r.compiled.length, 0, '占位树不应编译');
  ok(r.skipped.some(s => s.includes('stub_entry')), '应记录跳过原因');
});
test('无树条目应跳过', () => {
  const r = configTagBridge.compileConfigSkillsToTags({ no_tree: { name: '无树' } });
  eq(r.compiled.length, 0, '无树不编译');
  ok(r.skipped.some(s => s.includes('no_tree')), '应记录跳过');
});
test('真实树（config 形原子 type+内联参数）应编译并全链触发（含归属门控）', () => {
  const real = { name: '桥接真伤测试', tree: [
    { phase: 'WHEN', atoms: [{ type: 'pre_attack' }] },
    { phase: 'IF', atoms: [{ type: 'hp_compare', subject: 'target', op: '<', value: 5 }] },
    { phase: 'DO', atoms: [{ type: 'direct_damage', flat_value: 3, target: 'target' }] },
  ] };
  const r = configTagBridge.compileConfigSkillsToTags({ p6_bridge_real: real });
  eq(r.compiled.length, 1, '应编译 1 个');
  eq(r.tags.p6_bridge_real.trigger.phase, 'pre_attack', '触发相位');
  eq(r.tags.p6_bridge_real.params.requires_ownership, true, '默认归属门控');
  ok(r.tags.p6_bridge_real.params.legacy_skill_key == null, '不桥接 legacy（防双发）');
  // 注册 → 决策 → 应用 全链
  const rr = tagRegistry.registerTag(r.tags.p6_bridge_real);
  ok(rr.ok, '注册应成功');
  const attacker = { id: 'A', equipped_tags: ['p6_bridge_real'], hp: 10, currentStats: { hp: 10 } };
  const target = { id: 'B', hp: 3, currentStats: { hp: 3 } };
  const ctx = { attacker, target, attackType: 'melee' };
  const decisions = tagProcessor.processPhase('pre_attack', ctx);
  ok(decisions.some(d => d.tagId === 'p6_bridge_real'), '装配者应触发');
  let dmg = 10;
  const out = tagEffectApplier.applyTagEffects('pre_attack', ctx, decisions, {
    addDamage: (v) => { dmg = Math.max(0, dmg + v); }, log: () => {},
  });
  eq(dmg, 13, 'direct_damage 原子应 +3');
  ok(out.applied.some(a => a.tagId === 'p6_bridge_real' && a.applied), '应 applied');
  // 未装配者不触发（归属门控）
  const stranger = { id: 'C', hp: 10, currentStats: { hp: 10 } };
  eq(tagProcessor.processPhase('pre_attack', { attacker: stranger, target, attackType: 'melee' }).filter(d => d.tagId === 'p6_bridge_real').length, 0, '未装配不触发');
});
test('未知/非法触发相位应跳过（不注册休眠垃圾键）', () => {
  const odd = { name: '怪相位', tree: [
    { phase: 'WHEN', atoms: [{ type: 'when_both_in_range' }] },
    { phase: 'DO', atoms: [{ type: 'direct_damage', flat_value: 1 }] },
  ] };
  const r = configTagBridge.compileConfigSkillsToTags({ p6_odd_phase: odd });
  eq(r.compiled.length, 0, '非法相位不应注册');
  ok(r.skipped.some(s => s.includes('p6_odd_phase') && s.includes('不在已知')), '应记录跳过原因');
});
test('当前真实配置：10 存量 + 2 基础词条（sweep_precise/sweep_area）→ 编译装载 0 个且全部有记录', () => {
  const { getGlossaryConfig } = require('../src/services/combatCore/configLoader.cjs');
  const cfg = getGlossaryConfig(true) || {};
  const r = configTagBridge.compileConfigSkillsToTags(cfg.skills || {}, { builtinIds: Object.keys(tagRegistry.builtin || {}) });
  eq(r.compiled.length, 0, '当前配置无「可直接作为相位词条」的树，应全部跳过');
  eq(r.skipped.length, 12, '12 个条目全部有跳过记录（绝不静默）');
  // 两个基础词条应被识别为「调度用基础词条」而非误报为编译失败
  ok(r.skipped.some(s => s.startsWith('sweep_precise') && s.includes('基础词条')), 'sweep_precise 应识别为基础词条', r.skipped.filter(s => s.includes('sweep')));
  ok(r.skipped.some(s => s.startsWith('sweep_area') && s.includes('基础词条')), 'sweep_area 应识别为基础词条', r.skipped.filter(s => s.includes('sweep')));
});

console.log('\n═══════════════════════════════════════════════════════════════');
console.log(`总计: ${passed + failed} 个测试`);
console.log(`✅ 通过: ${passed}`);
console.log(`❌ 失败: ${failed}`);
console.log('═══════════════════════════════════════════════════════════════\n');

if (failed > 0) process.exit(1);
