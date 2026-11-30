/**
 * effect-executor-failure-visibility.test.cjs
 * T-04 切口1（提交 28f45c4）的永久回归测试。
 *
 * 锁定两件事：
 *   1. 修复本身：handler 显式失败必须透出（缺 target_stat → missing_stat_type），
 *      成功路径行为不变，executeSingle 的 await 调用仍兼容。
 *   2. 已知边界：其它 async handler 在 executeSync 中仍返回 Promise、仍被记成功。
 *      该用例故意断言「当前仍是假成功」，**未来若修复了 async 边界，本用例会失败，
 *      届时应把它改写为「async 也能透出失败」的正向断言**——以此防止误以为已根治。
 *
 * 本测试只读，不写任何配置文件（与 combatCore 下三个会写生产配置的测试不同）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const effectExecutor = require(path.join(CORE, 'effectExecutor.cjs'));

const mkUnit = () => ({ id: 'e1', unitId: 'e1', hp: 20, max_hp: 20, statusEffects: [], _meta: {} });

test('切口1：缺 target_stat 的 status 原子必须显式失败（不再假成功）', () => {
  const u = mkUnit();
  const r = effectExecutor.executeSync(
    [{ type: 'status', applies_on: 'mobility', modifier: 'mobility_debuff', value: -5, duration: 1, target: 'target' }],
    { unit: u, target: u, skillType: '投掷' });
  assert.strictEqual(r.applied.length, 1);
  assert.strictEqual(r.applied[0].success, false);
  assert.strictEqual(r.applied[0].reason, 'missing_stat_type');
  assert.deepStrictEqual(r.log, ['status:fail']);
  assert.strictEqual(u.statusEffects.length, 0, '失败时不得写回状态');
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

test('切口1：executeSingle 对缺 target_stat 返回 success:false 而非抛异常', async () => {
  const u = mkUnit();
  const r = await effectExecutor.executeSingle(
    { type: 'status', applies_on: 'mobility', value: -5, duration: 1, target: 'target' },
    { unit: u, target: u, skillType: '投掷' });
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.reason, 'missing_stat_type');
  assert.strictEqual(u.statusEffects.length, 0);
});

test('边界登记：async handler 在 executeSync 中仍无法表达失败（待后续切口修复）', () => {
  const u = mkUnit();
  // direct_damage 为 async，executeSync 同步调用拿到 Promise，result.success 为 undefined，
  // 因而仍落入 success:true 分支。此断言锁定**当前边界**，不是认可该行为。
  const r = effectExecutor.executeSync([{ type: 'direct_damage' }], { unit: u, target: null, skillType: 'x' });
  assert.strictEqual(r.applied[0].success, true,
    'async handler 仍是假成功（已知边界）。若此用例失败，说明 async 边界已被修复，请改写为正向断言。');
});
