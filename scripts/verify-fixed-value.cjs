/**
 * verify-fixed-value.cjs — 「固定值」标记位验证
 *
 * 验证 effectExecutor.handleDirectDamage 新增的 is_fixed（或 damage_mode:'fixed'）：
 *  - 固定值：flat_value 作为死数字，不过管线、不叠加属性、不随机动/高地/地形浮动；
 *  - 范围固定值：每个目标吃满 flat_value（不按目标数均摊、不拆分）；
 *  - 对照：非固定（默认）走管线，会随机体机动差放大。
 */
const path = require('path');
const ENGINE = path.resolve(__dirname, '../mecha-universe-engine/services/combat-service/src/services/combatCore');
// effectExecutor.cjs 导出单例实例（module.exports = new EffectExecutor()），直接引用即可。
const ee = require(path.join(ENGINE, 'effectExecutor.cjs'));

function mkUnit(id, faction, hp) {
  return { id, faction, hp, max_hp: hp, mobility: 5, statusEffects: [] };
}

function baseCtx(caster, targets, extra = {}) {
  return {
    allUnits: [caster, ...targets],
    target: targets[0],
    attacker: caster,
    unit: caster,
    useMainPipe: true,
    segDamageAccum: 0,
    battleState: { terrainDefs: {} },
    ...extra,
  };
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}

function run() {
  // 场景A：固定值单体（高机动也不放大）
  {
    const caster = mkUnit('C', 'earth', 100); caster.mobility = 9;
    const t = mkUnit('E1', 'maxion', 50); t.mobility = 5;
    ee.executeSync([{ type: 'damage', flat_value: -2, is_fixed: true, target_scope: 'SINGLE_ENEMY' }], baseCtx(caster, [t]));
    const dealt = t.max_hp - t.hp;
    check('固定值单体: dealt==2（不随机动）', dealt === 2, `dealt=${dealt}`);
  }

  // 场景B：固定值范围（不拆分、每个吃满 6）
  {
    const caster = mkUnit('C', 'earth', 100);
    const e1 = mkUnit('E1', 'maxion', 50), e2 = mkUnit('E2', 'maxion', 50), e3 = mkUnit('E3', 'maxion', 50);
    ee.executeSync([{ type: 'damage', flat_value: -6, is_fixed: true, target_scope: 'AREA_ENEMY', split_mode: 'equal' }], baseCtx(caster, [e1, e2, e3]));
    const dealt = [e1, e2, e3].map((u) => u.max_hp - u.hp);
    check('固定值范围: 每个 dealt==6（不拆分不管线）', dealt.every((d) => d === 6), `dealt=[${dealt.join(',')}]`);
  }

  // 场景C：damage_mode:'fixed' 别名同样生效
  {
    const caster = mkUnit('C', 'earth', 100);
    const t = mkUnit('E1', 'maxion', 50);
    ee.executeSync([{ type: 'damage', flat_value: -3, damage_mode: 'fixed', target_scope: 'SINGLE_ENEMY' }], baseCtx(caster, [t]));
    const dealt = t.max_hp - t.hp;
    check('damage_mode:fixed 别名: dealt==3', dealt === 3, `dealt=${dealt}`);
  }

  // 场景D：对照——非固定默认走管线，随机动放大（> flat_value）
  {
    const caster = mkUnit('C', 'earth', 100); caster.mobility = 9;
    const t = mkUnit('E1', 'maxion', 50); t.mobility = 5;
    ee.executeSync([{ type: 'damage', flat_value: -2, target_scope: 'SINGLE_ENEMY' }], baseCtx(caster, [t]));
    const dealt = t.max_hp - t.hp;
    check('非固定单体(高机动): dealt>2（证明叠加属性）', dealt > 2, `dealt=${dealt}`);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n==== 结果: ${results.length - failed.length}/${results.length} 通过 ====`);
  if (failed.length) { console.error('失败:', failed.map((f) => f.name).join('; ')); process.exit(1); }
  console.log('🎯 固定值标记位验证通过');
}

run();
