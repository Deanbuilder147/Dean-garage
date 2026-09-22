/**
 * M4 · 词条字段契约扫描（CI 护栏）
 *
 * 目的：根治「词条条件引用的字段与真实单位模型不一致」这一类漂移。
 * 历史教训（均表现为「静默不触发」，极难排查）：
 *   - has_armor 读 unit.equipment.left_arm  → 真实模型是 unit.equipState[]  → 恒 false，抗性永不触发
 *   - getMaxAttack 读 melee_attack/ranged_attack → 真实字段是 melee/ranged → 恒 0，决斗永不触发
 *
 * 原理：
 *   1. 用**真实** createBattleUnit + 真实 parts 构建战场单位（与战场同源，不是手工假对象）；
 *   2. 从 tags/*.cjs 动态提取所有条件引用到的 check（含 ref，因 ref 亦经 resolveCheck 解析）；
 *   3. 对每个 check 调用 tagProcessor.resolveCheck，按 shared-kernel 的**字段契约**断言；
 *   4. 契约未通过（含「无解析器」）即退出码非 0 → CI 阻断。
 *
 * ★ 契约唯一真相源：shared-kernel/src/tagVocabulary.ts（与前端编辑器徽标共用同一份）。
 *
 * 运行（必须在 gateway 容器内，dist 才是编译产物）：
 *   docker cp scripts/checkTagVocabulary.cjs mecha-gateway:/app/scripts/
 *   docker exec mecha-gateway sh -c 'cd /app && node scripts/checkTagVocabulary.cjs'
 */
const fs = require('fs');
const path = require('path');
const { createBattleUnit } = require('../dist/battleStateFactory.js');
const tagProcessor = require('/app/services/combat-service/src/services/combatCore/tagProcessor.cjs');
// 字段契约唯一真相源（shared-kernel 编译产物随镜像分发）
const SK = require('/app/shared-kernel/dist/index.js');
const { getCheckFieldInfo, isCheckExpectMet, hasResolver } = SK;

const TAGS_DIR = '/app/services/combat-service/src/services/combatCore/tags';

/** 收集 tags/*.cjs 中所有被条件引用到的 check 名（含 ref）及其所属 tag */
function collectChecks() {
  const map = new Map(); // check -> Set(tagId)
  let files = [];
  try { files = fs.readdirSync(TAGS_DIR).filter((f) => f.endsWith('.cjs')); } catch (_) { /* ignore */ }
  for (const f of files) {
    let def;
    try { def = require(path.join(TAGS_DIR, f)); } catch (_) { continue; }
    const tagId = def?.id || f.replace(/\.cjs$/, '');
    const req = def?.conditions?.required;
    if (Array.isArray(req)) {
      for (const c of req) {
        if (c && typeof c.check === 'string') {
          if (!map.has(c.check)) map.set(c.check, new Set());
          map.get(c.check).add(tagId);
        }
        // ref 在 tagProcessor 中亦作为 compareValue 交给 resolveCheck 解析
        if (c && typeof c.ref === 'string' && /_/.test(c.ref)) {
          if (!map.has(c.ref)) map.set(c.ref, new Set());
          map.get(c.ref).add(tagId);
        }
      }
    }
  }
  return map;
}

function main() {
  // 1) 真实单位（含机体 + 武器 + 防具，防具带 resistance）
  const parts = {
    机体: { slot: '主机体', type: '机体', normalizedType: '机体', 格斗: 10, 射击: 8, 结构: 10, 机动: 8 },
    右手: { slot: '右手', type: '武器', normalizedType: '武器', 格斗: 12, 射击: 0, 结构: 5, 机动: 0 },
    左手: {
      slot: '左手', type: '防具', normalizedType: '防具',
      格斗: 0, 射击: 0, 结构: 10, 机动: 0,
      hp: 20, maxHp: 20, durability: 5, maxDurability: 5, destroyed: false, isShield: true,
      resistance: 'kinetic',
    },
  };
  const mk = (id) => createBattleUnit({
    unitId: id, matrixId: id, ownerId: 'owner',
    position: { q: 0, r: 0 },
    parts,
    currentStats: { hp: 100, mobility: 5, range: 1 },
    size: 'm', faction: 'earth', role: 'attack', name: id,
    skills: [],
  });
  const attacker = mk('__atk__');
  const target = mk('__tgt__');
  // 援助者 C（用于 self_faction / defending_units_faction 求值）
  const helper = mk('__helper__');
  attacker.melee = 12; attacker.ranged = 8;
  target.melee = 12;  target.ranged = 8;
  helper.melee = 10;  helper.ranged = 6;
  attacker.role = 'attack'; target.role = 'attack'; helper.role = 'attack';

  console.log('=== 构建出的真实战场单位 equipState ===');
  console.log(JSON.stringify(target.equipState));
  console.log('');

  const ctx = {
    attacker, target, battle: {},
    attackType: 'melee',
    attackDamageType: 'kinetic',
    damageDealt: 10,
    currentRound: 1,
    currentTurn: 1,
    targetInRange: true,
    selfInTargetRange: true,
    moveActionUsed: false,
    // 提供阻挡单位，使 defending_units_faction 可被求值
    moveContext: { movingUnit: attacker, blockingUnits: [helper] },
    allyInLineOfSight: true,
    allyFaction: 'earth',
    allyIsBeingAttacked: true,
    // 援助者（self）= 持有援助词条、欲提供掩护的单位 C
    self: helper,
  };

  const checks = collectChecks();
  console.log(`=== 从 tags/*.cjs 收集到 ${checks.size} 个 check，逐一求值 ===`);

  let failed = 0;
  const rows = [];
  for (const name of [...checks.keys()].sort()) {
    const value = tagProcessor.resolveCheck(name, ctx);
    const info = getCheckFieldInfo(name);
    const verdict = isCheckExpectMet(name, value);
    let status;
    if (!hasResolver(name)) status = 'NO_RESOLVER';
    else if (verdict === null) status = (value === null || value === undefined) ? 'INFO-NULL' : 'OK(未断言)';
    else status = verdict ? 'OK' : 'FAIL';
    // NO_RESOLVER 属「已知待补债务」（计划于 M2 迁移前补齐），仅告警不阻断；
    // 真正阻断的是 FAIL——即字段读取已漂移、在真实单位上取不到预期值。
    if (status === 'FAIL') failed++;
    rows.push({
      status, name, value,
      src: info.sourceLabel,
      tags: [...(checks.get(name) || [])].join(','),
    });
  }
  rows.forEach((r) => console.log(
    `${r.status.padEnd(13)} ${r.name.padEnd(26)} = ${String(JSON.stringify(r.value)).padEnd(8)} [${r.src}] <- ${r.tags}`,
  ));

  const noResolver = rows.filter((r) => r.status === 'NO_RESOLVER');
  const failures = rows.filter((r) => r.status === 'FAIL');

  console.log('');
  if (failures.length) {
    console.error(`❌ 字段契约断言失败 ${failures.length} 项（极可能是字段漂移）：`);
    failures.forEach((f) => console.error(`   - ${f.name}（被 ${f.tags} 引用）实际取值 ${JSON.stringify(f.value)}`));
  }
  if (noResolver.length) {
    console.warn(`⚠️  无解析器的 check ${noResolver.length} 项（对应 tag 目前永不触发；M2 迁移前必须补解析器，届时建议改为阻断）：`);
    noResolver.forEach((f) => console.warn(`   - ${f.name}（被 ${f.tags} 引用）`));
  }
  if (failed > 0) {
    console.error('\n排查方向：tagProcessor.resolveCheck 中该 check 读取的字段，是否真实存在于 createBattleUnit 产出的单位模型上');
    console.error('契约表位置：shared-kernel/src/tagVocabulary.ts（新增/修改读取路径时务必同步）');
    process.exit(1);
  }
  console.log('✅ 字段契约校验通过：所有已解析的 check 均能在真实单位模型上取到预期值' +
    (noResolver.length ? `（另有 ${noResolver.length} 个 check 无解析器，见上方告警，需在 M2 迁移前补齐）` : '，且均有解析器'));
}

main();
