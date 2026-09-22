/**
 * 2026-09-18：战场词条触发模拟（抗性 on_damage_taken / pre_attack）
 *
 * 目的：用**真实数据库里的单位** + **真实引擎模块**，验证抗性词条在战场结算中能否真正触发，
 *       并复现 combat.ts `runAttackInternal` 的接线顺序：
 *         点火 tagProcessor.processPhase('on_damage_taken')
 *       → 取 effects[].reduction 累加
 *       → finalDamage = max(0, raw - reduction)
 *       → 写回 HP（applyHpDelta 语义）
 *
 * 运行（必须在 gateway 容器内，才能访问 /data/mecha-universe.db）：
 *   docker cp scripts/simulateTagTrigger.cjs mecha-gateway:/app/scripts/
 *   docker exec mecha-gateway sh -c 'cd /app && node scripts/simulateTagTrigger.cjs'
 */
const { initDatabase, all } = require('../dist/db/sqlite.js');
const { createBattleUnit } = require('../dist/battleStateFactory.js');
const tagProcessor = require('/app/services/combat-service/src/services/combatCore/tagProcessor.cjs');

function safeParse(v) {
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return v;
}

/** 复现 runAttackInternal 中 on_damage_taken 的接线与写回 */
function simulateHit(target, attacker, rawDamage, damageKind) {
  const before = target.hp;
  const ctx = {
    attacker, target, battle: {},
    attackType: 'melee',
    attackDamageType: damageKind,   // ← 实际取 result.damage_kind（kinetic/beam/...）
    damageDealt: rawDamage,
  };
  const dtRes = tagProcessor.processPhase('on_damage_taken', ctx);
  let reduction = 0;
  (dtRes || []).forEach((r) => (r.effects || []).forEach((e) => {
    if (e.type === 'damage_reduction' && typeof e.reduction === 'number') reduction += e.reduction;
  }));
  const finalDamage = Math.max(0, rawDamage - reduction);
  target.hp = before - finalDamage;                       // applyHpDelta 语义
  if (target.currentStats) target.currentStats.hp = target.hp;
  const log = reduction > 0
    ? `[on_damage_taken] 抗性减伤 -${reduction}（伤害 ${rawDamage}→${finalDamage}）`
    : null;
  return { before, finalDamage, reduction, after: target.hp, log, triggered: (dtRes || []).map((r) => r.tagId) };
}

async function main() {
  await initDatabase();
  const units = all('SELECT id, name, owner_id, attributes, stats FROM units');

  // 1) 找一个带「防具」部件且已回填 resistance 的真实单位作为靶子
  let targetRow = null, targetParts = null, armorKey = null;
  for (const u of units) {
    const attr = safeParse(u.attributes);
    const parts = attr && attr.parts;
    if (!parts) continue;
    for (const k of Object.keys(parts)) {
      const p = parts[k] || {};
      if (String(p.normalizedType || p.type) === '防具' && p.resistance) {
        targetRow = u; targetParts = parts; armorKey = k; break;
      }
    }
    if (targetRow) break;
  }

  if (!targetRow) {
    console.log('❌ 未找到带「已回填抗性防具」的单位（请先跑 backfillArmorResistance.ts --default=kinetic --apply）');
    return;
  }

  const armorPart = targetParts[armorKey];
  console.log(`=== 靶子单位 ===\n${targetRow.name} (${targetRow.id})`);
  console.log(`防具部件[${armorKey}]: type=${armorPart.type} slot=${armorPart.slot} resistance=${armorPart.resistance}`);

  // 2) 用真实 createBattleUnit 构建战场单位（内部走 buildEquipmentFromParts）
  const target = createBattleUnit({
    unitId: targetRow.id, matrixId: targetRow.id, ownerId: targetRow.owner_id,
    position: { q: 1, r: 0 }, parts: targetParts,
    currentStats: { hp: 100, mobility: 5, range: 1 }, size: 'm', name: targetRow.name,
  });
  const attacker = createBattleUnit({
    unitId: '__atk__', matrixId: '__atk__', ownerId: targetRow.owner_id,
    position: { q: 0, r: 0 }, parts: {},
    currentStats: { hp: 100, mobility: 5, range: 1 }, size: 'm', name: '攻击者',
  });

  console.log('\n=== equipState（由 parts 真实构建，抗性是否透传是关键） ===');
  console.log(JSON.stringify(target.equipState, null, 1));

  // 3) 场景模拟
  console.log('\n=== 模拟：战场伤害结算 ===');
  const mk = () => { target.hp = 100; if (target.currentStats) target.currentStats.hp = 100; };

  mk();
  const s1 = simulateHit(target, attacker, 10, armorPart.resistance); // 与抗性匹配的伤害类型
  console.log(`[匹配抗性 ${armorPart.resistance}] 原始10 → 实际${s1.finalDamage} | HP ${s1.before}→${s1.after} | 触发=${JSON.stringify(s1.triggered)}`);
  console.log(`  战报行: ${s1.log || '(无减伤)'}`);

  mk();
  const other = armorPart.resistance === 'kinetic' ? 'beam' : 'kinetic';
  const s2 = simulateHit(target, attacker, 10, other);
  console.log(`[不匹配 ${other}]      原始10 → 实际${s2.finalDamage} | HP ${s2.before}→${s2.after} | 触发=${JSON.stringify(s2.triggered)}`);
  console.log(`  战报行: ${s2.log || '(无减伤，符合预期)'}`);

  mk();
  const s3 = simulateHit(attacker, target, 10, 'kinetic'); // 攻击者无防具
  console.log(`[无防具单位]        原始10 → 实际${s3.finalDamage} | HP ${s3.before}→${s3.after} | 触发=${JSON.stringify(s3.triggered)}`);

  // 4) pre_attack 相位（决斗/专注射击）可达性
  console.log('\n=== pre_attack 相位（决斗 / 专注射击）===');
  const preA = tagProcessor.processPhase('pre_attack', { attacker, target, attackType: 'melee', attackDamageType: 'kinetic' });
  console.log('按 runAttackInternal 现有 ctx（无射程信息）:', JSON.stringify(preA));
  const preB = tagProcessor.processPhase('pre_attack', {
    attacker, target, attackType: 'melee', attackDamageType: 'kinetic',
    targetInRange: true, selfInTargetRange: true,   // 决斗条件所需
  });
  console.log('补上射程信息后（决斗条件满足）:', JSON.stringify(preB).slice(0, 200));

  console.log('\n=== 结论 ===');
  console.log(s1.finalDamage === 10 - 2 && s2.finalDamage === 10 && s3.finalDamage === 10
    ? '✅ 抗性在战场结算中真实触发且仅在类型匹配时生效（-2），未匹配/无防具不减伤'
    : '❌ 结果不符合预期');
}

main().catch((e) => { console.error('模拟异常：', e); process.exit(1); });
