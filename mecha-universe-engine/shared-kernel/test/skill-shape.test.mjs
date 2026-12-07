#!/usr/bin/env node
/**
 * skill-shape.test.mjs — S1 第二波 A 组（内核）形状解析自检（node 直接运行）
 *
 * 覆盖（任务书 §4.1 / §4.2 / §5 A 组行）：
 *   - 方向名映射 6 向（right:1 … rightup:6）、方向 1–6 原值绝不 -1
 *   - map_cannon.directions 与 range.mcShapes 两种数据源、两种格子形态
 *   - aoe 靶心（显式 aoe_mode / 隐式 spread>0 / center 绝对格转相对 / uf.aoe_center）
 *   - 无形状返回 none、mapBounds 仅 radius 裁剪 / handDrawn 零裁剪、direction 缺省、originOffset
 *   - 纯函数性（同输入恒同输出 / 入参不被 mutate / 结果不共享可变引用）
 *   - 与后端现行算法逐格相等：独立复刻 skillExecutor.cjs L177–217 翻译层
 *     与 L1153–1175 shapeCells（不 import 被测代码），多配置 × 6 方向 × 多原点
 *   - 敏感度自证：篡改偏移后等价断言必须失败
 *
 * 前置：主代理已重编译 shared-kernel/dist（含 combatQuery.js 新导出）。
 * 用法：node shared-kernel/test/skill-shape.test.mjs
 * 退出码：0 全绿；1 存在失败。
 */
import assert from 'node:assert/strict';

import {
  resolveSkillShape,
  enumerateSkillHitCells,
} from '../dist/combatQuery.js';
import {
  getHexKey,
  hexDistanceCoord,
} from '../dist/hexMath.js';

let pass = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push(`${name}\n      ${e && e.message ? e.message : String(e)}`);
    console.log('  FAIL ' + name);
  }
}

const DIR_NAME_TO_NUM = Object.freeze({
  right: 1, rightdown: 2, leftdown: 3, left: 4, leftup: 5, rightup: 6,
});
const DIR_NUM_TO_NAME = Object.freeze(
  Object.fromEntries(Object.entries(DIR_NAME_TO_NUM).map(([k, v]) => [v, k])),
);

/** 三不变量：数量守恒 / 防误入（onlyActual） / 防漏格（onlyExpected） */
function assertSameCells(actual, expected, label) {
  const a = new Set(actual.map((c) => getHexKey(c.q, c.r)));
  const e = new Set(expected.map((c) => getHexKey(c.q, c.r)));
  const onlyActual = [...a].filter((k) => !e.has(k));
  const onlyExpected = [...e].filter((k) => !a.has(k));
  assert.equal(a.size, e.size, `${label}：格数不等 actual=${a.size} expected=${e.size}`);
  assert.deepEqual(onlyActual, [], `${label}：多格 ${onlyActual.join(' ')}`);
  assert.deepEqual(onlyExpected, [], `${label}：漏格 ${onlyExpected.join(' ')}`);
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj)) deepFreeze(v);
  }
  return obj;
}

// ==================================================================
// 后端现行算法的独立复刻（逐行对照，不 import 被测内核实现）
// ==================================================================

/** 复刻 skillExecutor.cjs L177–217：_getUniversalFields 的落库形状翻译层 */
function backendTranslate(cfg) {
  const DIR_MAP = {
    right: 1, rightdown: 2, leftdown: 3, left: 4, leftup: 5, rightup: 6,
  };
  let aoe_mode = cfg.aoe_mode || '';
  const mcShapes = {};
  const mc = cfg.map_cannon && cfg.map_cannon.directions;
  if (mc && typeof mc === 'object') {
    Object.keys(DIR_MAP).forEach((k) => {
      const cells = (mc[k] || []).map((c) =>
        Array.isArray(c) ? { q: Number(c[0]), r: Number(c[1]) }
          : { q: Number(c.q), r: Number(c.r) });
      if (cells.length) mcShapes[DIR_MAP[k]] = cells;
    });
  }
  const nativeMc = cfg.range && cfg.range.mcShapes;
  if (nativeMc && typeof nativeMc === 'object') {
    Object.keys(nativeMc).forEach((k) => {
      const cells = (nativeMc[k] || []).map((c) =>
        Array.isArray(c) ? { q: Number(c[0]), r: Number(c[1]) }
          : { q: Number(c.q), r: Number(c.r) });
      if (cells.length) mcShapes[k] = cells;
    });
  }
  const aoe = cfg.aoe && typeof cfg.aoe === 'object' ? cfg.aoe : null;
  const aoeRadius = (aoe && (Number(aoe.radius) > 0 || Number(aoe.spread) > 0))
    ? (Number(aoe.radius) || Number(aoe.spread)) : 0;
  if (!aoe_mode) {
    if (Object.keys(mcShapes).length > 0) aoe_mode = 'map_cannon';
    else if (aoeRadius > 0) aoe_mode = 'aoe';
  }
  return {
    aoe_mode,
    range: { mcShapes },
    aoe_radius: aoeRadius || cfg.aoe_radius || 0,
    aoe_center: aoe
      ? {
        q: Number(aoe.center?.q ?? aoe.center?.[0] ?? 9) - 9,
        r: Number(aoe.center?.r ?? aoe.center?.[1] ?? 9) - 9,
      }
      : null,
  };
}

/** 复刻 skillExecutor.cjs L1153–1175：_executeAreaSkill 的 shapeCells（仅形状部分） */
function backendShapeCells(uf, originUnit, fireDir, mapW, mapH) {
  const mcShapes = uf.range && uf.range.mcShapes;
  let shapeCells = [];
  if (mcShapes && fireDir != null && mcShapes[String(fireDir)]) {
    shapeCells = mcShapes[String(fireDir)].map((p) => ({
      q: originUnit.q + (Array.isArray(p) ? p[0] : (p.q ?? 0)),
      r: originUnit.r + (Array.isArray(p) ? p[1] : (p.r ?? 0)),
    }));
  }
  if ((!shapeCells.length || uf.aoe_mode === 'aoe') && uf.aoe_mode === 'aoe' && uf.aoe_center) {
    const cq = (originUnit.q || 0) + Number(uf.aoe_center.q);
    const cr = (originUnit.r || 0) + Number(uf.aoe_center.r);
    const rad = Number(uf.aoe_radius) || 1;
    shapeCells = [];
    for (let q = 0; q < mapW; q++) {
      for (let r = 0; r < mapH; r++) {
        if (hexDistanceCoord({ q: cq, r: cr }, { q, r }) <= rad) shapeCells.push({ q, r });
      }
    }
  }
  return shapeCells;
}

// ==================================================================
// 形状配置样本（生产 4 条带形状词条的形状子集 + 构造样本，均为只读数据）
//   ★ 2026-12-07：带形状词条 3→4 —— 投掷 aoe.spread 0→1（用户裁决「投掷命中半径 2→1、
//     减益可复数命中」），故 throw / 投掷 / sweep_area / 火力覆盖 四条。
// ==================================================================

/**
 * 投掷(throw)：aoe 靶心，center 画布绝对格 (8,8) → 相对偏移 (-1,-1)，spread 1
 * ★ 2026-12-07 受控更正：spread / aoe_radius 2→1（与现网一致；旧样本镜像的是已不存在的
 *   radius=2 配置，拿它当「生产基准」会得出与现网相反的结论——19 格 vs 7 格）。
 *   注意 center 仍为 {8,8}（相对 -1,-1 偏移）是**已知欠账**，本样本按生产原样保留，不在此修。
 */
const PROD_THROW = Object.freeze({
  aoe: { center: { q: 8, r: 8 }, spread: 1 },
  map_cannon: { directions: [] },
  aoe_radius: 1,
});
/** 扫射·范围均摊：map_cannon.directions，生产仅 right 一组三格 */
const PROD_SWEEP = Object.freeze({
  aoe: { center: null, spread: 0, radius: 0 },
  map_cannon: { directions: { right: [[1, 0], [2, 0], [3, 0]] } },
});
/** 火力覆盖：aoe 靶心 center null → (0,0)，radius/spread 2，aoe_origin=target */
const PROD_COVERAGE = Object.freeze({
  aoe: { center: null, spread: 2, radius: 2 },
  map_cannon: { directions: {} },
  aoe_radius: 2,
  aoe_origin: 'target',
});
/** 构造：六方向各写死不同偏移（数组格写法） */
const SIX_DIRS = Object.freeze({
  aoe: { center: null, spread: 0, radius: 0 },
  map_cannon: {
    directions: {
      right: [[1, 0], [2, 0]],
      rightdown: [[1, 1], [2, 2]],
      leftdown: [[-1, 1], [-2, 2]],
      left: [[-1, 0], [-2, 0]],
      leftup: [[0, -1], [-1, -2]],
      rightup: [[1, -1], [2, -2]],
    },
  },
});
/** 构造：range.mcShapes 数字键直写，混合 [q,r] 与 {q,r} 两种格子形态 */
const NATIVE_MC = Object.freeze({
  aoe: { center: null, spread: 0, radius: 0 },
  range: {
    mcShapes: {
      '1': [{ q: 1, r: 0 }, [2, 0]],
      '2': [[0, 1], { q: 0, r: 2 }],
      '3': [{ q: -1, r: 1 }],
      '4': [[-1, 0]],
      '5': [{ q: 0, r: -1 }],
      '6': [[1, -1]],
    },
  },
});
/** 构造：显式 aoe_mode='aoe' 且同时有地图炮形状 → 后端靶心无条件覆盖 shapeCells */
const AOE_OVER_MC = Object.freeze({
  aoe_mode: 'aoe',
  aoe: { center: { q: 10, r: 9 }, spread: 2 },
  map_cannon: { directions: { right: [[5, 5]], leftup: [[-3, -3]] } },
  aoe_radius: 2,
});
/** 构造：隐式靶心让位给地图炮（后端翻译层推导 aoe_mode='map_cannon'） */
const MC_OVER_AOE = Object.freeze({
  aoe: { center: { q: 9, r: 9 }, spread: 1 },
  map_cannon: { directions: { right: [[1, 0], [2, 0]] } },
  aoe_radius: 1,
});

console.log('── shared-kernel S1 第二波：落库技能形状解析 / 命中格 ──');

// ==================================================================
// 1. 方向名映射 / 方向原值
// ==================================================================

test('方向名映射 6 向逐字一致（right:1 … rightup:6）', () => {
  const origin = { q: 7, r: 6 };
  for (const [name, dir] of Object.entries(DIR_NAME_TO_NUM)) {
    const r = enumerateSkillHitCells(origin, SIX_DIRS, dir);
    const expected = SIX_DIRS.map_cannon.directions[name]
      .map(([dq, dr]) => ({ q: origin.q + dq, r: origin.r + dr }));
    assertSameCells(r.cells, expected, `方向名 ${name}`);
    assert.equal(r.direction, dir);
    assert.equal(r.source, 'map_cannon');
    assert.equal(r.shape.kind, 'handDrawn');
    assert.deepEqual(r.originOffset, { q: 0, r: 0 });
  }
});

test('方向 1–6 原值贯穿 resolveSkillShape，绝不 dir-1', () => {
  for (let dir = 1; dir <= 6; dir++) {
    const r = resolveSkillShape(SIX_DIRS, dir);
    assert.equal(r.direction, dir, `方向 ${dir} 被改写`);
    const raw = SIX_DIRS.map_cannon.directions[DIR_NUM_TO_NAME[dir]];
    assert.deepEqual(r.shape.cells, raw.map(([dq, dr]) => ({ dq, dr })));
  }
});

// ==================================================================
// 2. 两种数据源 / 两种格子形态
// ==================================================================

test('map_cannon.directions 与 range.mcShapes 两种数据源 + [q,r]/{q,r} 两种形态', () => {
  const origin = { q: 4, r: 4 };
  for (const [label, cfg, source] of [
    ['map_cannon.directions', SIX_DIRS, 'map_cannon'],
    ['range.mcShapes', NATIVE_MC, 'range.mcShapes'],
  ]) {
    const r = resolveSkillShape(cfg, 2);
    assert.equal(r.source, source, label);
    const uf = backendTranslate(cfg);
    assertSameCells(
      enumerateSkillHitCells(origin, cfg, 2, 0, { width: 20, height: 20 }).cells,
      backendShapeCells(uf, origin, 2, 20, 20),
      label,
    );
  }
  // 逐格归一：数组与对象写法产出同样的 {dq,dr}
  const mixed = resolveSkillShape({
    range: { mcShapes: { '1': [[3, -2]] } },
  }, 1);
  assert.deepEqual(mixed.shape.cells, [{ dq: 3, dr: -2 }]);
  const mixed2 = resolveSkillShape({
    range: { mcShapes: { '1': [{ q: 3, r: -2 }] } },
  }, 1);
  assert.deepEqual(mixed2.shape.cells, [{ dq: 3, dr: -2 }]);
});

test('range.mcShapes 数字键覆盖同方向 map_cannon.directions（与翻译层顺序一致）', () => {
  const cfg = {
    map_cannon: { directions: { right: [[9, 9]] } },
    range: { mcShapes: { '1': [[4, 0]] } },
  };
  const r = enumerateSkillHitCells({ q: 2, r: 2 }, cfg, 1);
  assert.equal(r.source, 'range.mcShapes');
  assertSameCells(r.cells, [{ q: 6, r: 2 }], 'native 覆盖');
  assertSameCells(
    r.cells,
    backendShapeCells(backendTranslate(cfg), { q: 2, r: 2 }, 1, 20, 20),
    'native 覆盖 vs 后端',
  );
});

// ==================================================================
// 3. aoe 靶心 / originOffset
// ==================================================================

test('aoe 靶心：center 绝对格转相对偏移 / center 数组 / null / 缺省 / uf.aoe_center', () => {
  const r = resolveSkillShape(PROD_THROW, 3);
  assert.equal(r.shape.kind, 'radius');
  // ★ 2026-12-07：生产投掷半径 2→1（原 19 格 → 7 格）
  assert.equal(r.shape.radius, 1);
  assert.deepEqual(r.originOffset, { q: -1, r: -1 });
  assert.equal(r.source, 'aoe');
  assert.equal(r.direction, 3);

  assert.deepEqual(
    resolveSkillShape({ aoe: { center: [11, 7], spread: 1 } }, 6).originOffset,
    { q: 2, r: -2 },
  );
  assert.deepEqual(
    resolveSkillShape({ aoe: { center: null, spread: 2 } }, 1).originOffset,
    { q: 0, r: 0 },
  );
  assert.deepEqual(
    resolveSkillShape({ aoe: { spread: 2 } }, 1).originOffset,
    { q: 0, r: 0 },
  );
  const uf = { aoe_mode: 'aoe', aoe_radius: 2, aoe_center: { q: 2, r: -3 }, range: { mcShapes: {} } };
  const ufR = resolveSkillShape(uf, 5);
  assert.deepEqual(ufR.originOffset, { q: 2, r: -3 });
  assert.equal(ufR.shape.radius, 2);
});

test('靶心绝对格：origin = originCoord + originOffset，逐格与后端复刻相等', () => {
  const bounds = { width: 20, height: 20 };
  const uf = backendTranslate(PROD_THROW);
  const originA = { q: 5, r: 5 };
  const originB = { q: 6, r: 6 };
  const a = enumerateSkillHitCells(originA, PROD_THROW, 1, 0, bounds);
  const b = enumerateSkillHitCells(originB, PROD_THROW, 1, 0, bounds);
  assertSameCells(a.cells, backendShapeCells(uf, originA, 1, 20, 20), '原点(5,5)');
  assertSameCells(b.cells, backendShapeCells(uf, originB, 1, 20, 20), '原点(6,6)');
  // center (8,8) → 相对 (-1,-1)：命中格集合以 origin + (-1,-1) 为中心
  assert.ok(a.cells.some((c) => c.q === 4 && c.r === 4));
  assert.ok(b.cells.some((c) => c.q === 5 && c.r === 5));
  // ★ 2026-12-07：本样本只用来「隔离偏移这一个变量」，半径必须与 PROD_THROW 一致（2→1），
  //   否则比较的是半径差而不是偏移差（7 格 vs 19 格必红）。断言形式未变：仍逐格相等。
  const noOffset = {
    aoe: { center: { q: 9, r: 9 }, spread: 1 },
    map_cannon: { directions: [] },
    aoe_radius: 1,
  };
  // 同一绝对中心 (4,4)：带 (-1,-1) 偏移 @(5,5) ≡ 无偏移 @(4,4)
  assertSameCells(
    a.cells,
    enumerateSkillHitCells({ q: 4, r: 4 }, noOffset, 1, 0, bounds).cells,
    'originOffset 生效',
  );
  // 偏移确实改变了命中格（无偏移 @(5,5) 中心是 (5,5)，与 (4,4) 不同）
  assert.throws(() => assertSameCells(
    a.cells,
    enumerateSkillHitCells(originA, noOffset, 1, 0, bounds).cells,
    'offset 对比',
  ));
});

test('显式 aoe_mode=aoe 覆盖地图炮形状；隐式靶心让位给地图炮', () => {
  assert.equal(resolveSkillShape(AOE_OVER_MC, 1).source, 'aoe');
  assert.equal(resolveSkillShape(AOE_OVER_MC, 1).shape.kind, 'radius');
  const r = resolveSkillShape(MC_OVER_AOE, 1);
  assert.equal(r.source, 'map_cannon');
  assert.equal(r.shape.kind, 'handDrawn');
  assert.deepEqual(r.originOffset, { q: 0, r: 0 });
});

test('uf 翻译后结构（aoe_center 相对偏移 / range.mcShapes）与后端逐格相等', () => {
  const origin = { q: 6, r: 6 };
  const ufAoe = { aoe_mode: 'aoe', aoe_radius: 2, aoe_center: { q: -1, r: -1 }, range: { mcShapes: {} } };
  assertSameCells(
    enumerateSkillHitCells(origin, ufAoe, 3, 0, { width: 20, height: 20 }).cells,
    backendShapeCells(ufAoe, origin, 3, 20, 20),
    'uf aoe_center',
  );
  const ufMc = {
    aoe_mode: 'map_cannon', aoe_radius: 0, aoe_center: { q: 0, r: 0 },
    range: { mcShapes: { '2': [{ q: 1, r: 0 }, { q: 2, r: 0 }] } },
  };
  const actual = enumerateSkillHitCells(origin, ufMc, 2, 0, { width: 20, height: 20 });
  assert.equal(actual.source, 'range.mcShapes');
  assertSameCells(actual.cells, backendShapeCells(ufMc, origin, 2, 20, 20), 'uf mcShapes');
});

// ==================================================================
// 4. 无形状 / 边界 / 缺省方向 / expandRings
// ==================================================================

test('无形状配置 → source: none + 空 handDrawn + 空 cells/keys/units', () => {
  const cases = [
    null, undefined, {},
    { aoe: { center: null, spread: 0, radius: 0 }, map_cannon: { directions: {} } },
    { aoe_mode: 'map_cannon', range: { mcShapes: {} } },
  ];
  for (const cfg of cases) {
    const r = resolveSkillShape(cfg, 4);
    assert.equal(r.source, 'none');
    assert.deepEqual(r.shape, { kind: 'handDrawn', cells: [] });
    assert.deepEqual(r.originOffset, { q: 0, r: 0 });
    const h = enumerateSkillHitCells({ q: 3, r: 3 }, cfg, 4, 0, { width: 20, height: 20 });
    assert.deepEqual(h.cells, []);
    assert.deepEqual(h.keys, []);
    assert.deepEqual(h.units, []);
  }
});

test('mapBounds 仅对 radius 生效：0<=q<width && 0<=r<height；handDrawn 零裁剪', () => {
  const cfg = { aoe: { center: null, spread: 2 }, map_cannon: { directions: {} }, aoe_radius: 2 };
  const origin = { q: 0, r: 0 };
  const bounds = { width: 3, height: 3 };
  const withBounds = enumerateSkillHitCells(origin, cfg, 1, 0, bounds);
  assert.ok(withBounds.cells.every((c) => c.q >= 0 && c.q < 3 && c.r >= 0 && c.r < 3));
  assertSameCells(
    withBounds.cells,
    backendShapeCells(backendTranslate(cfg), origin, 1, 3, 3),
    '3×3 边界',
  );
  const without = enumerateSkillHitCells(origin, cfg, 1, 0, null);
  const implicit = enumerateSkillHitCells(origin, cfg, 1);
  assert.deepEqual(without.cells, implicit.cells);
  assert.ok(without.cells.some((c) => c.q < 0 || c.r < 0 || c.q >= 3 || c.r >= 3));
  assert.ok(without.cells.length > withBounds.cells.length);
  // handDrawn 不受 mapBounds 影响（口径对齐后端 L1156–1161）：界外格原样保留
  const hCfg = { map_cannon: { directions: { right: [[-1, 0], [5, 0]] } } };
  const h = enumerateSkillHitCells({ q: 0, r: 0 }, hCfg, 1, 0, bounds);
  const hNoBounds = enumerateSkillHitCells({ q: 0, r: 0 }, hCfg, 1, 0, null);
  assert.deepEqual(h.cells, hNoBounds.cells);
  assertSameCells(
    h.cells,
    backendShapeCells(backendTranslate(hCfg), { q: 0, r: 0 }, 1, 3, 3),
    'handDrawn 零裁剪',
  );
});

test('direction 缺省（null/undefined）按 1 解析形状，返回 direction 仍为 null', () => {
  const explicit = enumerateSkillHitCells({ q: 4, r: 4 }, SIX_DIRS, 1);
  for (const d of [null, undefined]) {
    const implicit = enumerateSkillHitCells({ q: 4, r: 4 }, SIX_DIRS, d);
    assert.equal(implicit.direction, null);
    assert.deepEqual(implicit.cells, explicit.cells);
    assert.deepEqual(implicit.shape, explicit.shape);
    assert.equal(implicit.source, 'map_cannon');
  }
  assert.equal(resolveSkillShape(SIX_DIRS).direction, null);
  assert.equal(resolveSkillShape(SIX_DIRS, null).direction, null);
  // 靶心模式同样不把缺省方向 -1
  assert.equal(enumerateSkillHitCells({ q: 4, r: 4 }, PROD_THROW).direction, null);
});

test('expandRings 透传 enumerateShapeCells（复用既有 BFS 外扩）', () => {
  const cfg = { map_cannon: { directions: { right: [[1, 0]] } } };
  const base = enumerateSkillHitCells({ q: 5, r: 5 }, cfg, 1);
  const expanded = enumerateSkillHitCells({ q: 5, r: 5 }, cfg, 1, 1);
  assert.equal(base.cells.length, 1);
  assert.equal(expanded.cells.length, 7); // 原点 + 6 邻居
});

// ==================================================================
// 5. 纯函数性
// ==================================================================

test('纯函数性：同输入恒同输出 / 入参深冻结不被 mutate / 结果不共享可变引用', () => {
  const cfg = deepFreeze(JSON.parse(JSON.stringify(SIX_DIRS)));
  const snapshot = JSON.stringify(cfg);
  const args = [{ q: 5, r: 5 }, cfg, 2, 0, { width: 20, height: 20 }];
  const a = enumerateSkillHitCells(...args);
  const b = enumerateSkillHitCells(...args);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(cfg), snapshot);
  a.cells.push({ q: 999, r: 999 });
  a.shape.cells.push({ dq: 999, dr: 999 });
  assert.deepEqual(enumerateSkillHitCells(...args), b);

  const s1 = resolveSkillShape(cfg, 3);
  const s2 = resolveSkillShape(cfg, 3);
  assert.deepEqual(s1, s2);
  s1.shape.cells.push({ dq: 999, dr: 999 });
  assert.deepEqual(resolveSkillShape(cfg, 3), s2);
  assert.equal(JSON.stringify(cfg), snapshot);
});

// ==================================================================
// 6. 与后端现行算法逐格相等（多配置 × 6 方向 × 多原点）
// ==================================================================

test('与后端现行 shapeCells 逐格相等：7 组配置 × 6 方向 × 4 原点', () => {
  const cases = [
    ['投掷（生产 radius + center 绝对格）', PROD_THROW],
    ['扫射·范围均摊（生产 map_cannon 仅 right）', PROD_SWEEP],
    ['火力覆盖（生产 radius + center null）', PROD_COVERAGE],
    ['构造六向 map_cannon', SIX_DIRS],
    ['构造 range.mcShapes 混合格写法', NATIVE_MC],
    ['显式 aoe_mode=aoe 覆盖地图炮', AOE_OVER_MC],
    ['隐式靶心让位给地图炮', MC_OVER_AOE],
  ];
  const origins = [{ q: 5, r: 5 }, { q: 0, r: 0 }, { q: 9, r: 9 }, { q: 18, r: 17 }];
  const bounds = { width: 20, height: 20 };
  let groups = 0;
  for (const [name, cfg] of cases) {
    for (const origin of origins) {
      for (let dir = 1; dir <= 6; dir++) {
        const uf = backendTranslate(cfg);
        const expected = backendShapeCells(uf, origin, dir, bounds.width, bounds.height);
        // 主代理裁定：mapBounds 过滤仅对 radius 生效、handDrawn 零裁剪（对齐后端
        // L1156–1161 / L1164–1175）。故所有配置统一传 mapBounds 仍逐格相等；
        // 原点 (18,17) 专门覆盖边界 handDrawn 形状越界不被裁剪的场景。
        const shadow = enumerateSkillHitCells(origin, cfg, dir, 0, bounds);
        const label = `${name} 原点(${origin.q},${origin.r}) 方向${dir}`;
        assertSameCells(shadow.cells, expected, label);
        // 内核自身不变量：keys 与 cells 一一对应、无重复格
        assert.equal(shadow.keys.length, shadow.cells.length, `${label} keys 长度`);
        assert.equal(new Set(shadow.keys).size, shadow.keys.length, `${label} 重复格`);
        assert.deepEqual(
          shadow.keys,
          shadow.cells.map((c) => getHexKey(c.q, c.r)),
          `${label} keys 顺序`,
        );
        assert.equal(shadow.direction, dir, `${label} 方向原值`);
        assert.deepEqual(shadow.units, [], `${label} 影子不结算单位`);
        groups++;
      }
    }
  }
  assert.equal(groups, 7 * 6 * 4);
});

test('mapBounds 口径对齐后端：handDrawn 边界不裁剪、radius 边界正确裁剪', () => {
  const bounds = { width: 20, height: 20 };
  // (1) handDrawn：边界原点 (18,17) + 扫射 right 3 格 + mapBounds → 均为 3 格、零裁剪
  const sweep = { map_cannon: { directions: { right: [[1, 0], [2, 0], [3, 0]] } } };
  const origin = { q: 18, r: 17 };
  const current = backendShapeCells(backendTranslate(sweep), origin, 1, 20, 20);
  const shadow = enumerateSkillHitCells(origin, sweep, 1, 0, bounds);
  assert.equal(current.length, 3, '后端现行 = 3 格');
  assert.equal(shadow.cells.length, 3, '内核 = 3 格');
  assertSameCells(shadow.cells, current, 'handDrawn 边界原点零裁剪');
  assert.ok(shadow.cells.some((c) => c.q >= 20), '界外格 q>=20 必须保留');
  // 未提供 mapBounds 也不裁剪，与提供时完全一致
  assertSameCells(
    enumerateSkillHitCells(origin, sweep, 1, 0, null).cells,
    current,
    'handDrawn 无 mapBounds',
  );
  // (2) radius：四个边界原点仍裁剪到 [0,20)²，且与后端全地图展开逐格相等
  const cfg = { aoe: { center: null, spread: 2 }, map_cannon: { directions: {} }, aoe_radius: 2 };
  const uf = backendTranslate(cfg);
  for (const o of [{ q: 0, r: 0 }, { q: 19, r: 19 }, { q: 0, r: 19 }, { q: 19, r: 0 }]) {
    const r = enumerateSkillHitCells(o, cfg, 1, 0, bounds);
    assert.ok(
      r.cells.every((c) => c.q >= 0 && c.q < 20 && c.r >= 0 && c.r < 20),
      `radius (${o.q},${o.r}) 不得有越界格`,
    );
    assertSameCells(r.cells, backendShapeCells(uf, o, 1, 20, 20), `radius 原点(${o.q},${o.r})`);
  }
  const unfiltered = enumerateSkillHitCells({ q: 0, r: 0 }, cfg, 1, 0, null);
  assert.ok(unfiltered.cells.some((c) => c.q < 0 || c.r < 0), '未提供 mapBounds 时 radius 也不过滤');
  assert.ok(
    unfiltered.cells.length > enumerateSkillHitCells({ q: 0, r: 0 }, cfg, 1, 0, bounds).cells.length,
  );
});

test('敏感度自证：篡改一个方向偏移后等价性断言必须失败', () => {
  const cfg = { map_cannon: { directions: { right: [[1, 0], [2, 0]] } } };
  const origin = { q: 5, r: 5 };
  const expected = backendShapeCells(backendTranslate(cfg), origin, 1, 20, 20);
  const tampered = { map_cannon: { directions: { right: [[1, 0], [9, 0]] } } };
  const actual = enumerateSkillHitCells(origin, tampered, 1, 0, { width: 20, height: 20 });
  assert.throws(() => assertSameCells(actual.cells, expected, 'tampered'));
});

// ==================================================================
// 7. S1 火力覆盖 B 通用化追加的兼容断言（仅新增，旧断言零改动）
//    显式 aoe_mode:'rect' 为纯增量分支；旧 radius / handDrawn / none
//    的解析与命中格必须逐格不变。矩形全量自测见 rect-shape.test.mjs。
// ==================================================================

test('[追加] 显式 rect 5×5：25 格 / source=rect / originOffset={0,0} / 方向原值', () => {
  const cfg = {
    aoe_mode: 'rect',
    aoe_rect: { width: 5, height: 5 },
    aoe: { center: null, spread: 2, radius: 2 },
    aoe_radius: 2,
    aoe_origin: 'target',
    map_cannon: { directions: { right: [[1, 0], [2, 0]] } },
  };
  const s = resolveSkillShape(cfg, 4);
  assert.deepEqual(s.shape, { kind: 'rect', width: 5, height: 5 });
  assert.equal(s.source, 'rect');
  assert.deepEqual(s.originOffset, { q: 0, r: 0 });
  assert.equal(s.direction, 4, '方向 1–6 原值，绝不 -1');
  const r = enumerateSkillHitCells({ q: 9, r: 9 }, cfg, null, 0, { width: 20, height: 20 });
  assert.equal(r.cells.length, 25);
  assert.equal(r.shape.kind, 'rect');
  assert.equal(r.source, 'rect');
  assert.ok(r.cells.every((c) => c.q >= 7 && c.q <= 11 && c.r >= 7 && c.r <= 11));
  assert.equal(new Set(r.keys).size, 25);
});

test('[追加] 显式 rect 优先于残留 radius / map_cannon，绝不静默变圆形', () => {
  const cfg = {
    aoe_mode: 'rect',
    aoe_rect: { width: 5, height: 5 },
    aoe: { center: null, spread: 2, radius: 2 },
    aoe_radius: 2,
    map_cannon: { directions: { right: [[1, 0], [2, 0]] } },
  };
  const r = enumerateSkillHitCells({ q: 9, r: 9 }, cfg, 1, 0, { width: 20, height: 20 });
  assert.equal(r.source, 'rect');
  assert.equal(r.cells.length, 25);
  const radius = enumerateSkillHitCells(
    { q: 9, r: 9 },
    { aoe: { center: null, spread: 2 }, aoe_radius: 2 },
    1, 0, { width: 20, height: 20 },
  );
  assert.equal(radius.shape.kind, 'radius');
  assert.equal(radius.cells.length, 19);
  assert.throws(() => assertSameCells(r.cells, radius.cells, 'rect vs 圆形'));
});

test('[追加] mapBounds 对 rect 与 radius 裁剪、handDrawn 仍零裁剪', () => {
  const bounds = { width: 3, height: 3 };
  const rectCfg = { aoe_mode: 'rect', aoe_rect: { width: 5, height: 5 } };
  const rectHit = enumerateSkillHitCells({ q: 0, r: 0 }, rectCfg, null, 0, bounds);
  assert.equal(rectHit.cells.length, 9, '5×5 边界裁剪为 3×3');
  assert.ok(rectHit.cells.every((c) => c.q >= 0 && c.q < 3 && c.r >= 0 && c.r < 3));
  assert.equal(
    enumerateSkillHitCells({ q: 0, r: 0 }, rectCfg, null, 0, null).cells.length,
    25,
    '未提供 mapBounds 时 rect 不裁剪',
  );
  const radiusHit = enumerateSkillHitCells(
    { q: 0, r: 0 },
    { aoe: { center: null, spread: 2 }, aoe_radius: 2 },
    1, 0, bounds,
  );
  assert.ok(radiusHit.cells.every((c) => c.q >= 0 && c.q < 3 && c.r >= 0 && c.r < 3));
  const hCfg = { map_cannon: { directions: { right: [[-1, 0], [5, 0]] } } };
  assert.deepEqual(
    enumerateSkillHitCells({ q: 0, r: 0 }, hCfg, 1, 0, bounds).cells,
    enumerateSkillHitCells({ q: 0, r: 0 }, hCfg, 1, 0, null).cells,
    'handDrawn 零裁剪',
  );
});

test('[追加] 非法 rect 宽高明确抛错；旧配置行为完全不变', () => {
  for (const rect of [
    { width: 0, height: 5 }, { width: 5, height: -1 }, { width: 5, height: 1.5 },
  ]) {
    const cfg = { aoe_mode: 'rect', aoe_rect: rect, aoe: { spread: 2 }, aoe_radius: 2 };
    assert.throws(() => resolveSkillShape(cfg, 1), undefined, JSON.stringify(rect));
    assert.throws(
      () => enumerateSkillHitCells({ q: 9, r: 9 }, cfg, 1, 0, { width: 20, height: 20 }),
      undefined, JSON.stringify(rect),
    );
  }
  // 携带 aoe_rect 但未显式 aoe_mode:'rect'：仍按旧 radius / handDrawn / none 解析
  assert.equal(
    resolveSkillShape({ aoe: { spread: 2 }, aoe_rect: { width: 7, height: 7 } }, 1).shape.kind,
    'radius',
  );
  assert.equal(resolveSkillShape(SIX_DIRS, 1).source, 'map_cannon');
  assert.equal(resolveSkillShape({}, 1).source, 'none');
  assert.equal(resolveSkillShape(PROD_SWEEP, 1).shape.kind, 'handDrawn');
  assert.equal(resolveSkillShape(PROD_COVERAGE, 1).shape.kind, 'radius');
  assert.equal(resolveSkillShape(PROD_THROW, 1).shape.kind, 'radius');
});

// ==================================================================
console.log(`  通过 ${pass} 项，失败 ${failures.length} 项`);
if (failures.length > 0) {
  console.log('\n失败明细：');
  failures.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('✅ 全绿 — 落库形状解析 / 命中格与后端现行算法逐格相等');
process.exit(0);
