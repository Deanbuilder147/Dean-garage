/**
 * effect-contract-loader.test.cjs — 加载期效果契约校验（T-43，2026-12-01）
 * ------------------------------------------------------------------
 * 验证目标：坏效果写法在**装载期**就被拒绝，不会进入战斗运行时；
 * 且拒绝的是「词条」而非整份配置，好词条照常可用。
 *
 * 隔离红线（T-13）：所有读写都落在临时配置副本上，
 * 生产主配置与导入文件零改动（测试末尾核对生产 md5）。
 *
 * 反恒真自证：若校验器恒真（永不拒绝），「坏词条被剔除」断言必然失败；
 * 若校验器误伤，「好词条保留」与「零误报」断言必然失败。
 *
 * 运行：node services/combat-service/test/effect-contract-loader.test.cjs
 */
'use strict';

// ★ 必须在 require configLoader 之前设置 GLOSSARY_CONFIG_PATH
const { tmpConfigPath, prodConfigPath } = require('./helpers/isolatedConfig.cjs');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const configLoader = require(path.join(CORE, 'configLoader.cjs'));
const EC = require(path.join(CORE, 'engineContract.cjs'));

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
const prodMd5Before = md5(prodConfigPath);

const GOOD = { effects: [{ type: 'status', applies_on: 'damage_taken', value: 5, duration: 1, target: 'target' }] };
const BAD_UNKNOWN = { effects: [{ type: 'definitely_not_a_handler', value: 1 }] };
const BAD_ORPHAN = { effects: [{ type: 'status', applies_on: 'orphan_anchor', value: 5 }] };
const BAD_STATUS = { effects: [{ type: 'status', value: 5, duration: 1, target: 'target' }] };
const BAD_LEAK = { tree: [{ phase: 'WHEN', atoms: [{ type: 'trigger', applies_on: 'damage_taken' }] }] };

function writeSkills(skills) {
  fs.writeFileSync(tmpConfigPath, JSON.stringify({ version: '5.0', skills }, null, 2), 'utf8');
}
/** 装载期告警较多，静音收集，避免刷屏掩盖断言结论 */
function load(raw) {
  const w = console.warn;
  const warns = [];
  console.warn = (...a) => { warns.push(a.join(' ')); };
  try { return { cfg: configLoader.getGlossaryConfig(raw), warns }; }
  finally { console.warn = w; }
}

/* ── 1. 干净配置：零违规、零剔除 ──────────────────────────────── */
test('干净配置：零违规，词条全部装载', () => {
  writeSkills({ good_a: GOOD, good_b: GOOD });
  const { cfg } = load();
  // 视图会额外合并「导入桥」的历史词条（既有行为），故用包含语义断言
  assert.ok(cfg.skills.good_a && cfg.skills.good_b, '干净词条必须全部装载');
  const st = configLoader.getEffectContractViolations();
  assert.deepStrictEqual(st.violations, []);
  assert.strictEqual(st.unavailable, null);
});

/* ── 2. 四类坏写法：坏词条被拒绝，好词条保留 ──────────────────── */
test('四类非法效果写法在装载期被拒绝，好词条照常可用', () => {
  writeSkills({
    bad_unknown: BAD_UNKNOWN,
    bad_orphan: BAD_ORPHAN,
    bad_status: BAD_STATUS,
    bad_leak: BAD_LEAK,
    keep_me: GOOD,
  });
  const { cfg, warns } = load();
  for (const k of ['bad_unknown', 'bad_orphan', 'bad_status', 'bad_leak']) {
    assert.strictEqual(cfg.skills[k], undefined,
      `坏词条 ${k} 仍在合并视图中，说明校验器恒真（反恒真自证失败）`);
  }
  assert.ok(cfg.skills.keep_me, '合法词条不得被误伤（零误报）');
  const st = configLoader.getEffectContractViolations();
  assert.strictEqual(st.violations.length, 4, '四类坏写法必须各产生一条显性拒绝');
  const reasons = st.violations.map((v) => v.reason).join(' | ');
  assert.ok(reasons.includes('无处理器'), '未知类型必须被记录');
  assert.ok(reasons.includes('无消费端'), '孤立锚点必须被记录');
  assert.ok(reasons.includes('静默丢弃'), '声明段字段泄漏必须被记录');
  assert.ok(warns.some((w) => w.includes('拒绝装载')), '必须输出显性告警，不得静默');
});

/* ── 3. raw=true 是原始磁盘视图，零剔除 ───────────────────────── */
test('raw=true 原始视图零剔除，磁盘数据不被改写', () => {
  writeSkills({ bad_unknown: BAD_UNKNOWN, keep_me: GOOD });
  const { cfg } = load(true);
  // raw=true 是「原始磁盘视图」，校验仍登记违规但绝不剔除
  assert.ok(cfg.skills.bad_unknown && cfg.skills.keep_me);
  const onDisk = JSON.parse(fs.readFileSync(tmpConfigPath, 'utf8'));
  assert.ok(onDisk.skills.bad_unknown && onDisk.skills.keep_me);
});

/* ── 4. 校验器与探针共用同一套原子分类 ────────────────────────── */
test('校验器与接线探针共用 collectAtoms，结论一致', () => {
  writeSkills({ keep_me: GOOD, bad_unknown: BAD_UNKNOWN });
  const { EXEC, STRUCT } = EC.collectAtoms({
    keep_me: GOOD, bad_unknown: BAD_UNKNOWN,
  });
  const r = EC.validateSkillEffects({ keep_me: GOOD, bad_unknown: BAD_UNKNOWN });
  assert.strictEqual(r.checked, EXEC.length + STRUCT.length);
  assert.strictEqual(r.violations.length, 1);
  assert.strictEqual(r.violations[0].key, 'bad_unknown');
});

/* ── 5. 零误报：合法状态效果不被拒绝 ──────────────────────────── */
test('零误报：合法状态效果与声明原子不产生任何违规', () => {
  const clean = {
    throw_like: { roll: { segments: [{ lower: 1, upper: 3, effects: [GOOD.effects[0]] }] } },
    sweep_like: { tree: [{ phase: 'WHEN', atoms: [{ type: 'trigger', atom_key: 'pre_attack' }] }] },
  };
  const r = EC.validateSkillEffects(clean);
  assert.strictEqual(r.available, true);
  assert.deepStrictEqual(r.violations, [], `合法样本不得误报：${JSON.stringify(r.violations)}`);
});

/* ── 6. 隔离红线：生产配置 md5 不变 ───────────────────────────── */
test('隔离红线：临时副本测试前后生产配置 md5 完全一致', () => {
  assert.strictEqual(md5(prodConfigPath), prodMd5Before,
    '生产主配置被写入即视为破坏隔离红线');
});
