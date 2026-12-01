/**
 * effect-executor-failure-visibility.test.cjs
 * T-04 切口1（提交 28f45c4）的永久回归测试。
 *
 * 锁定两件事：
 *   1. 修复本身：handler 显式失败必须透出（缺 target_stat → missing_stat_type），
 *      成功路径行为不变，executeSingle 的 await 调用仍兼容。
 *   2. T-14（2026-12-01）：19 个 async handler 已全部改同步（内部无 await 或 await 可安全去除），
 *      executeSync 失败检测同时兼容 ok:false / locked:false 协议；
 *      direct_damage 无目标时回落施法者真实扣血，属设计如此而非假成功。
 *
 * 本测试只读，不写任何配置文件（与 combatCore 下三个会写生产配置的测试不同）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const effectExecutor = require(path.join(CORE, 'effectExecutor.cjs'));

const mkUnit = () => ({ id: 'e1', unitId: 'e1', hp: 20, max_hp: 20, statusEffects: [], _meta: {} });

test('契约收口：带 applies_on 的 status 走状态实例通道，成功写回（原断链已修复）', () => {
  const u = mkUnit();
  const r = effectExecutor.executeSync(
    [{ type: 'status', applies_on: 'mobility', modifier: 'mobility_debuff', value: -5, duration: 1, target: 'target' }],
    { unit: u, target: u, skillType: '投掷' });
  assert.strictEqual(r.applied.length, 1);
  assert.strictEqual(r.applied[0].success, true);
  assert.deepStrictEqual(r.log, ['status:ok']);
  assert.strictEqual(u.statusEffects.length, 1, '状态必须真实写回');
  assert.strictEqual(u.statusEffects[0].applies_on, 'mobility');
  assert.strictEqual(u.statusEffects[0].value, -5);
  assert.strictEqual(u.statusEffects[0].consumption.mode, 'duration');
});

test('切口1：带 target_stat 的对照仍成功且写回状态（行为不变）', () => {
  const u = mkUnit();
  const r = effectExecutor.executeSync(
    [{ type: 'status', target_stat: 'MOBILITY', value: -5, duration: 1, target: 'target' }],
    { unit: u, target: u, skillType: '投掷' });
  assert.strictEqual(r.applied[0].success, true);
  assert.deepStrictEqual(r.log, ['status:ok']);
  assert.strictEqual(u.statusEffects.length, 1);
  assert.strictEqual(u.statusEffects[0].stat_type, 'MOBILITY');
  assert.strictEqual(u.statusEffects[0].value, -5);
});

test('切口1：executeSingle 的 await 调用对同步 handler 仍兼容', async () => {
  const u = mkUnit();
  const r = await effectExecutor.executeSingle(
    { type: 'status', target_stat: 'MOBILITY', value: -5, duration: 1, target: 'target' },
    { unit: u, target: u, skillType: '投掷' });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.modified_stat, 'MOBILITY');
  assert.strictEqual(u.statusEffects.length, 1);
});

test('契约收口：既无 applies_on 又无 target_stat 的 status 显式失败，绝不静默', async () => {
  const u = mkUnit();
  const r = await effectExecutor.executeSingle(
    { type: 'status', value: -5, duration: 1, target: 'target' },
    { unit: u, target: u, skillType: 'x' });
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.reason, 'unknown_effect_type');
  assert.strictEqual(u.statusEffects.length, 0, '失败时不得写回状态');
});

test('T-14：async handler 已全部改同步，无单位时 grant_extra_turn 显式失败', () => {
  const u = mkUnit();
  const r = effectExecutor.executeSync([{ type: 'grant_extra_turn' }], { unit: null, target: null, skillType: 'x' });
  assert.strictEqual(r.applied[0].success, false);
  assert.strictEqual(r.applied[0].reason, 'unit_not_found');
});

test('T-14：equipment_lock 缺 unit/slot 经 locked:false 协议显式失败', () => {
  const u = mkUnit();
  const r = effectExecutor.executeSync([{ type: 'equipment_lock' }], { unit: null, skillType: 'x' });
  assert.strictEqual(r.applied[0].success, false);
  assert.strictEqual(r.applied[0].reason, 'missing unit/slot');
});

test('T-14：direct_damage 无目标时回落施法者并真实扣血（设计如此，非假成功）', () => {
  const u = mkUnit();
  const r = effectExecutor.executeSync([{ type: 'direct_damage', amount: 5 }], { unit: u, target: null, skillType: 'x' });
  assert.strictEqual(r.applied[0].success, true);
  assert.strictEqual(u.hp, 15, '无目标时回落到施法者并真实扣血（20→15），success:true 是真实生效而非假成功');
});
