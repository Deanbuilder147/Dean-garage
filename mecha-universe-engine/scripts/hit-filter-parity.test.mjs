#!/usr/bin/env node
/**
 * hit-filter-parity.test.mjs — 范围命中的「打谁」只由 aoe_target_filter 决定（M55）
 * ------------------------------------------------------------------
 * 病的由来：结算侧与预览侧都写成
 *   结算 `uf.target_filter || uf.aoe_target_filter`
 *   预览 `entry.target_filter ?? entry.aoe_target_filter`
 * 而 target_filter 恒有值（_getUniversalFields 默认 'enemy'），于是 aoe_target_filter
 * 永远排在后面取不到 —— 实测「设 aoe_target_filter='all' 友军仍不进命中集合」，
 * 友伤开关整条是死的。两个字段语义本就不同：
 *   target_filter      = 单体选谁（SINGLE_ENEMY 那层）
 *   aoe_target_filter  = 范围打谁
 *
 * 本门禁两件事：
 *   行为：aoe_target_filter 真的能改命中集合；target_filter 不再影响范围命中（解耦）
 *   源码：结算 / 预览两侧的取值表达式必须逐字同口径，防止再次漂移
 *
 * 运行：node --test scripts/hit-filter-parity.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.resolve(__dirname, '../services/combat-service/src/services/combatCore');
const EXEC_PATH = path.join(CORE, 'skillExecutor.cjs');
const GW_PATH = path.resolve(__dirname, '../backend-gateway/src/routes/combat.ts');
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');

const _warn = console.warn;
console.warn = () => {};
const SkillExecutor = require(EXEC_PATH);
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
console.warn = _warn;

function quiet(fn) {
  const w = console.warn; const l = console.log;
  console.warn = () => {}; console.log = () => {};
  try { return fn(); } finally { console.warn = w; console.log = l; }
}

const mkUnit = (id, q, r, faction) => ({
  id, unit_id: id, q, r, hp: 30, mobility: 0, melee: 10, ranged: 10, attack: 10,
  defense: 0, size: 'medium', statusEffects: [], skills: [], faction, _meta: {},
});

/** 落点 (10,10) 放敌方；(11,10) 放友军；半径 1 同时覆盖两者 */
function resolveWith(patch) {
  return quiet(() => {
    const exec = new SkillExecutor();
    const uf = Object.assign({}, exec._getUniversalFields('throw'), patch);
    const caster = mkUnit('caster', 5, 5, 'p1');
    const enemy = mkUnit('enemy1', 10, 10, 'p2');
    const ally = mkUnit('ally1', 11, 10, 'p1');
    const ctx = { allUnits: [caster, enemy, ally], targetCoord: { q: 10, r: 10 }, map: { width: 20, height: 20 } };
    const res = exec._resolveDebuffAoeTargets('throw', caster, enemy, uf, cfg.skills.throw, 1, ctx);
    return { filter: res.filter, ids: res.targets.map((t) => t.id).sort(), cells: res.cells.length };
  });
}

test('[1] 现状基线：投掷已开友伤（M56），敌我双方都进命中集合', () => {
  const r = resolveWith({});
  assert.equal(r.filter, 'all', '投掷现配置为 aoe_target_filter=all（文档 4.2 敌我双方）');
  assert.deepEqual(r.ids, ['ally1', 'enemy1'], `敌我双方都应命中，实际 ${r.ids}`);
  assert.equal(r.cells, 7, '半径 1 应展开 7 格');
});

test('[2] 开关双向可控：改成 enemy 只命中敌方，改 ally 只命中友军', () => {
  const enemyOnly = resolveWith({ aoe_target_filter: 'enemy' });
  assert.equal(enemyOnly.filter, 'enemy');
  assert.deepEqual(enemyOnly.ids, ['enemy1'], `enemy 过滤应只命中敌方，实际 ${enemyOnly.ids}`);

  const allyOnly = resolveWith({ aoe_target_filter: 'ally' });
  assert.equal(allyOnly.filter, 'ally');
  assert.deepEqual(allyOnly.ids, ['ally1'], `ally 过滤应只命中友军，实际 ${allyOnly.ids}`);
});

test('[3] 解耦：target_filter 不再影响范围命中（两个字段各管一段）', () => {
  const r = resolveWith({ target_filter: 'enemy' });
  assert.equal(r.filter, 'all', `单设 target_filter 不得改变范围过滤，实际 ${r.filter}`);
  assert.deepEqual(r.ids, ['ally1', 'enemy1'], '范围命中集合必须不受 target_filter 影响');
});

/** 从源码里抠出「范围过滤」那行赋值，返回表达式文本 */
function filterExprOf(src) {
  const m = src.match(/const\s+filter\s*=\s*String\(([^;]+?)\)(?:\.toLowerCase\(\))?;/);
  assert.ok(m, '源码里找不到 const filter = String(...) 赋值');
  return m[1].replace(/\s+/g, ' ').trim();
}

function checkExpr(expr) {
  // 判据只有一句：把所有 aoe_target_filter 挖掉之后，如果还剩一个裸的 target_filter，
  // 就说明它仍在当兜底（= 又被短路）。比堆正则可靠，也不会被 `as any` / 可选链骗过去。
  const usesAoe = expr.includes('aoe_target_filter');
  const stripped = expr.replace(/aoe_target_filter/g, '');
  const fallsBackToTarget = /\btarget_filter\b/.test(stripped);
  return { usesAoe, fallsBackToTarget };
}

test('[4] 源码口径：结算与预览两侧都只认 aoe_target_filter，不得回退 target_filter', () => {
  const pairs = [
    ['结算 skillExecutor._resolveDebuffAoeTargets', EXEC_PATH],
    ['预览 previewNonAttackHitUnits', GW_PATH],
  ];
  for (const [label, file] of pairs) {
    const expr = filterExprOf(fs.readFileSync(file, 'utf-8'));
    const c = checkExpr(expr);
    assert.ok(c.usesAoe, `${label} 的过滤表达式应读 aoe_target_filter，实际：${expr}`);
    assert.ok(!c.fallsBackToTarget, `${label} 不得回退 target_filter（会再次短路友伤开关），实际：${expr}`);
  }

  // 造错自证：把旧写法喂进同一判据 → 必须被判死
  const legacy = 'uf.target_filter || uf.aoe_target_filter || \'enemy\'';
  assert.ok(checkExpr(legacy).fallsBackToTarget, '旧写法必须被判成「回退 target_filter」，否则本断言恒真');
  const legacyGw = '(entry as any)?.target_filter ?? (entry as any)?.aoe_target_filter ?? \'enemy\'';
  assert.ok(checkExpr(legacyGw).fallsBackToTarget, '预览侧旧写法同样必须被判死');
});
