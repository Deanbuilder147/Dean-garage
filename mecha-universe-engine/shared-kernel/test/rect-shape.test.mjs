#!/usr/bin/env node
/**
 * rect-shape.test.mjs — S1 火力覆盖 B 通用化 A 组（内核）矩形形状自检（node 直接运行）
 *
 * 覆盖（任务书 §4 裁定 1/2/3、§5 A 组行、§6 验收 1）：
 *   - 通用 AoeShape {kind:'rect',width,height}：computeAOECells / enumerateShapeCells /
 *     computeHitCells / enumerateSkillHitCells 全链路支持矩形；5×5 恰 25 格
 *   - 奇偶中心：奇数以目标格为中心，偶数向负方向多一格
 *     d ∈ [-floor(n/2), -floor(n/2)+n-1]（等价 -floor(n/2)..floor((n-1)/2)）
 *     —— 与任务书 §4 裁定 1 与 D 组 scripts/coverage-generic-parity.test.mjs 独立期望一致
 *   - 位置级三不变量：数量守恒 / 防误入(onlyActual) / 防漏格(onlyExpected) + 无重复格
 *   - mapBounds：对 rect 与 radius 裁剪，handDrawn 仍零裁剪
 *   - 纯函数性（同输入恒同输出 / 深冻结入参不 mutate / 结果不共享可变引用）
 *   - 敏感度负例：篡改宽高、篡改单格期望、显式 rect 与残留 radius 必不等价
 *   - 显式 aoe_mode==='rect' 优先于残留 radius / aoe_radius / map_cannon / range.mcShapes
 *   - 非法宽高（0/负数/小数/NaN/Infinity/字符串/布尔/缺失/aoe_rect 非对象）明确抛错，
 *     绝不静默变圆形；旧 radius / handDrawn / mapcannon / none 行为零变化
 *
 * 独立真值：expectedOffsets / expectedCells 只由宽高与原点算出，绝不调用被测内核。
 * 前置：主代理已重编译 shared-kernel/dist（含 hexMath / combatQuery 新导出）。
 * 用法：node shared-kernel/test/rect-shape.test.mjs
 * 退出码：0 全绿；1 存在失败。
 */
import assert from 'node:assert/strict';

import {
  computeAOECells,
  enumerateRectOffsets,
  assertRectSize,
  getHexKey,
  getHexesInRange,
} from '../dist/hexMath.js';
import {
  resolveSkillShape,
  enumerateShapeCells,
  computeHitCells,
  enumerateSkillHitCells,
} from '../dist/combatQuery.js';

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

// ==================================================================
// 独立真值（不 import 任何被测形状算法）
// ==================================================================

/** 矩形相对偏移：偶数向负方向多一格；dq 外层、dr 内层，顺序稳定。 */
function expectedOffsets(width, height) {
  const minDq = -Math.floor(width / 2);
  const minDr = -Math.floor(height / 2);
  const out = [];
  for (let dq = minDq; dq < minDq + width; dq++) {
    for (let dr = minDr; dr < minDr + height; dr++) {
      out.push({ dq, dr });
    }
  }
  return out;
}

/** 矩形绝对格；bounds 为 null 时不裁剪（模拟未提供 mapBounds）。 */
function expectedCells(origin, width, height, bounds = null) {
  return expectedOffsets(width, height)
    .map(({ dq, dr }) => ({ q: origin.q + dq, r: origin.r + dr }))
    .filter((c) => !bounds || (
      c.q >= 0 && c.q < bounds.width && c.r >= 0 && c.r < bounds.height
    ));
}

/** 位置级三不变量：数量守恒 / 防误入 / 防漏格，外加实际输出不得重复。 */
function assertSameCells(actual, expected, label) {
  const a = actual.map((c) => getHexKey(c.q, c.r));
  const e = expected.map((c) => getHexKey(c.q, c.r));
  const as = new Set(a);
  const es = new Set(e);
  assert.equal(a.length, as.size, `${label}：实际输出存在重复格`);
  assert.equal(e.length, es.size, `${label}：独立期望存在重复格`);
  const onlyActual = [...as].filter((k) => !es.has(k));
  const onlyExpected = [...es].filter((k) => !as.has(k));
  assert.equal(as.size, es.size, `${label}：格数不等 actual=${as.size} expected=${es.size}`);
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

const CASTER = Object.freeze({ q: 1, r: 1 });
const ORIGIN = Object.freeze({ q: 9, r: 9 });
const BOUNDS = Object.freeze({ width: 20, height: 20 });
const ORIGINS = Object.freeze([
  { q: 9, r: 9 }, { q: 5, r: 5 }, { q: 0, r: 0 }, { q: 19, r: 19 },
  { q: 0, r: 19 }, { q: 19, r: 0 }, { q: 9, r: 8 }, { q: -2, r: 3 },
]);
const SHAPES = Object.freeze([
  [5, 5], [3, 7], [7, 3], [1, 1], [4, 6], [6, 4], [2, 2], [4, 4], [8, 2], [3, 3],
]);
const rectShape = (width, height) => ({ kind: 'rect', width, height });

/** 显式 rect 配置 + 残留旧形状字段（用于证明「显式 rect 优先」、旧行为不受影响）。 */
function rectCfg(width, height, extra = {}) {
  return {
    aoe_mode: 'rect',
    aoe_rect: { width, height },
    aoe: { center: null, spread: 2, radius: 2 },
    aoe_radius: 2,
    aoe_origin: 'target',
    map_cannon: { directions: { right: [[1, 0], [2, 0], [3, 0]] } },
    range: { mcShapes: { '1': [[9, 9]] } },
    ...extra,
  };
}

console.log('── shared-kernel S1 火力覆盖 B：通用矩形形状 / 命中格 ──');

// ==================================================================
// 1. 5×5 = 25 格 / 全链路支持
// ==================================================================

test('computeAOECells(rect 5×5) 恰 25 格：多原点位置级三不变量（不裁剪）', () => {
  for (const origin of ORIGINS) {
    const actual = computeAOECells(CASTER, origin, rectShape(5, 5));
    assert.equal(actual.length, 25, `原点(${origin.q},${origin.r}) 必须 25 格`);
    assertSameCells(actual, expectedCells(origin, 5, 5), `5×5@(${origin.q},${origin.r})`);
  }
});

test('enumerateShapeCells / computeHitCells 与 computeAOECells 同源逐格相等', () => {
  for (const [w, h] of SHAPES) {
    for (const origin of ORIGINS) {
      const shape = rectShape(w, h);
      const base = computeAOECells(CASTER, origin, shape);
      assertSameCells(enumerateShapeCells(origin, shape), base, `${w}x${h} enumerateShapeCells`);
      assertSameCells(
        enumerateShapeCells(origin, shape, { casterCoord: CASTER, expandRings: 0 }),
        base,
        `${w}x${h} enumerateShapeCells(带选项)`,
      );
      const hit = computeHitCells({
        caster: { id: 'caster', q: 0, r: 0, faction: 'A' },
        targetCoord: origin,
        shape,
        units: [],
        targetFilter: 'all',
      });
      assertSameCells(hit.cells, base, `${w}x${h} computeHitCells.cells`);
      assert.deepEqual(
        hit.keys,
        hit.cells.map((c) => getHexKey(c.q, c.r)),
        `${w}x${h} keys 逐格对应`,
      );
      assert.equal(new Set(hit.keys).size, hit.keys.length, `${w}x${h} keys 不得重复`);
    }
  }
});

test('computeHitCells(rect) units 由同一批 cells 过滤（预览 ≡ 结算）', () => {
  const shape = rectShape(5, 5);
  const cells = enumerateShapeCells(ORIGIN, shape);
  const units = cells.map((c, i) => ({
    id: 'in-' + i, q: c.q, r: c.r, faction: i % 2 ? 'A' : 'B',
  }));
  units.push({ id: 'outside', q: 19, r: 19, faction: 'A' });
  const hit = computeHitCells({
    caster: { id: 'caster', q: 0, r: 0, faction: 'A' },
    targetCoord: ORIGIN,
    shape,
    units,
    targetFilter: 'all',
  });
  assertSameCells(hit.cells, cells, 'units 来源格');
  assert.deepEqual(
    hit.units.map((u) => u.id).sort(),
    units.filter((u) => u.id !== 'outside').map((u) => u.id).sort(),
    '命中单位必须与 cells 一一对应',
  );
  assert.ok(!hit.units.some((u) => u.id === 'outside'), '形状外单位不得命中');
});

// ==================================================================
// 2. 奇偶中心
// ==================================================================

test('奇数宽高以目标格为中心：对称偏移 / 中心格 / 格数守恒', () => {
  for (const [w, h] of [[5, 5], [3, 7], [7, 3], [1, 1], [9, 1]]) {
    const off = enumerateRectOffsets(w, h);
    assert.deepEqual(off, expectedOffsets(w, h), `${w}x${h} 偏移`);
    const dqs = [...new Set(off.map((o) => o.dq))].sort((a, b) => a - b);
    const drs = [...new Set(off.map((o) => o.dr))].sort((a, b) => a - b);
    // 用求和而非 -min 比较：宽高为 1 时 min=max=0，-0 与 0 在 Object.is 下不相等
    assert.equal(dqs[0] + dqs[dqs.length - 1], 0, `${w} 列必须中心对称`);
    assert.equal(drs[0] + drs[drs.length - 1], 0, `${h} 行必须中心对称`);
    assert.equal(off.length, w * h, `${w}x${h} 偏移数`);
    const cells = computeAOECells(CASTER, ORIGIN, rectShape(w, h));
    assert.ok(cells.some((c) => c.q === ORIGIN.q && c.r === ORIGIN.r), `${w}x${h} 必须含目标格`);
    assertSameCells(cells, expectedCells(ORIGIN, w, h), `${w}x${h} 奇数居中`);
  }
});

test('偶数宽高向负方向多一格：4 → -2..1 / 6 → -3..2，绝不向正方向多一格', () => {
  for (const [w, h] of [[4, 6], [6, 4], [2, 2], [4, 4], [8, 2]]) {
    const off = enumerateRectOffsets(w, h);
    assert.deepEqual(off, expectedOffsets(w, h), `${w}x${h} 偏移`);
    const dqs = [...new Set(off.map((o) => o.dq))].sort((a, b) => a - b);
    const drs = [...new Set(off.map((o) => o.dr))].sort((a, b) => a - b);
    assert.equal(dqs[0], -Math.floor(w / 2), `${w} 列负向下界`);
    assert.equal(drs[0], -Math.floor(h / 2), `${h} 行负向下界`);
    // 偶数：负向格数恰比正向格数多 1（|min| = max + 1）
    assert.equal(Math.abs(dqs[0]), dqs[dqs.length - 1] + 1, `${w} 列必须向负方向多一格`);
    assert.equal(Math.abs(drs[0]), drs[drs.length - 1] + 1, `${h} 行必须向负方向多一格`);
    assert.equal(off.length, w * h);
    assertSameCells(
      computeAOECells(CASTER, ORIGIN, rectShape(w, h)),
      expectedCells(ORIGIN, w, h),
      `${w}x${h} 偶数中心`,
    );
  }
  // 具体逐格对照（与 D 组独立验收同口径）：4×6 @(10,10) → q∈[8,11], r∈[7,12]
  const origin = { q: 10, r: 10 };
  const cells = new Set(
    computeAOECells(CASTER, origin, rectShape(4, 6)).map((c) => getHexKey(c.q, c.r)),
  );
  assert.equal(cells.size, 24);
  assert.ok(cells.has('8,7') && cells.has('11,12'), '4×6 期望 q∈[-2,1], r∈[-3,2]');
  assert.ok(!cells.has('12,10') && !cells.has('10,13'), '偶数宽高不得向正方向多一格');
});

// ==================================================================
// 3. 显式 rect 优先 / 旧行为零变化
// ==================================================================

test('显式 aoe_mode=rect 优先于残留 radius / aoe_radius / 地图炮 / mcShapes', () => {
  const cfg = rectCfg(5, 5);
  const s = resolveSkillShape(cfg, 3);
  assert.deepEqual(s.shape, rectShape(5, 5));
  assert.equal(s.source, 'rect');
  assert.deepEqual(s.originOffset, { q: 0, r: 0 }, 'rect 落点即形状中心');
  assert.equal(s.direction, 3, '方向原值 1–6，绝不 -1');
  const hit = enumerateSkillHitCells(ORIGIN, cfg, null, 0, BOUNDS);
  assert.equal(hit.cells.length, 25);
  assertSameCells(hit.cells, expectedCells(ORIGIN, 5, 5, BOUNDS), 'rect 压过残留旧形状');
  assert.equal(hit.shape.kind, 'rect');
  assert.equal(hit.source, 'rect');
  // 与残留 radius:2 的 19 格必须不等价（证明没有静默变圆形）
  const radiusCells = getHexesInRange(ORIGIN.q, ORIGIN.r, 2);
  assert.equal(radiusCells.length, 19);
  assert.throws(() => assertSameCells(hit.cells, radiusCells, 'rect vs 残留 radius'));
});

test('旧 radius / handDrawn / mapcannon / none 行为零变化（未显式 rect 时 aoe_rect 不生效）', () => {
  // (1) 无 aoe_mode → 隐式 radius；显式 aoe_mode='aoe' 同样 radius
  for (const cfg of [
    { aoe: { center: null, spread: 2 }, aoe_radius: 2, aoe_rect: { width: 7, height: 7 } },
    { aoe_mode: 'aoe', aoe: { center: null, spread: 2 }, aoe_radius: 2, aoe_rect: { width: 7, height: 7 } },
  ]) {
    const s = resolveSkillShape(cfg, 1);
    assert.equal(s.shape.kind, 'radius');
    assert.equal(s.shape.radius, 2);
    assert.equal(s.source, 'aoe');
    assertSameCells(
      enumerateSkillHitCells(ORIGIN, cfg, 1, 0, BOUNDS).cells,
      getHexesInRange(ORIGIN.q, ORIGIN.r, 2),
      '旧 radius 逐格不变',
    );
  }
  // (2) 地图炮 handDrawn（含 range.mcShapes 数字键覆盖）
  const mc = { map_cannon: { directions: { right: [[1, 0], [2, 0]] } }, aoe_rect: { width: 9, height: 9 } };
  const mcRes = resolveSkillShape(mc, 1);
  assert.equal(mcRes.shape.kind, 'handDrawn');
  assert.deepEqual(mcRes.shape.cells, [{ dq: 1, dr: 0 }, { dq: 2, dr: 0 }]);
  assert.equal(mcRes.source, 'map_cannon');
  assertSameCells(
    enumerateSkillHitCells(ORIGIN, mc, 1, 0, BOUNDS).cells,
    [{ q: 10, r: 9 }, { q: 11, r: 9 }],
    '旧 handDrawn 逐格不变',
  );
  // (3) 无形状
  for (const cfg of [null, undefined, {}, { aoe_mode: 'map_cannon', range: { mcShapes: {} } }]) {
    assert.deepEqual(resolveSkillShape(cfg, 4), {
      shape: { kind: 'handDrawn', cells: [] },
      originOffset: { q: 0, r: 0 },
      direction: 4,
      source: 'none',
    });
  }
  // (4) hexMath 层 mapcannon 旋转形状仍可用（dir=0 正右基准不旋转）
  assertSameCells(
    computeAOECells(CASTER, ORIGIN, {
      kind: 'mapcannon', baseShadowEast: [{ dq: 1, dr: 0 }, { dq: 2, dr: 0 }], dir: 0,
    }),
    [{ q: 10, r: 9 }, { q: 11, r: 9 }],
    '旧 mapcannon 逐格不变',
  );
});

// ==================================================================
// 4. mapBounds 裁剪
// ==================================================================

test('mapBounds 对 rect 裁剪：四角/部分相交/全界外原点逐格相等', () => {
  const edges = [
    { q: 0, r: 0 }, { q: 19, r: 19 }, { q: 0, r: 19 }, { q: 19, r: 0 }, { q: 1, r: 1 },
    { q: -2, r: 3 },                                   // 部分与地图相交：q=0 一列保留
    { q: -5, r: -5 }, { q: 25, r: 25 }, { q: -10, r: 25 }, // 全界外：正确结果为空集
  ];
  let clippedGroups = 0;
  let emptyGroups = 0;
  for (const [w, h] of [[5, 5], [4, 6], [1, 1]]) {
    for (const origin of edges) {
      const cfg = rectCfg(w, h);
      const expectedClipped = expectedCells(origin, w, h, BOUNDS);
      const clipped = enumerateSkillHitCells(origin, cfg, null, 0, BOUNDS);
      assertSameCells(
        clipped.cells, expectedClipped,
        `${w}x${h}@(${origin.q},${origin.r}) 裁剪`,
      );
      assert.ok(
        clipped.cells.every((c) => c.q >= 0 && c.q < 20 && c.r >= 0 && c.r < 20),
        `${w}x${h}@(${origin.q},${origin.r}) 不得有越界格`,
      );
      const unfiltered = enumerateSkillHitCells(origin, cfg, null, 0, null);
      assertSameCells(
        unfiltered.cells, expectedCells(origin, w, h),
        `${w}x${h}@(${origin.q},${origin.r}) 无 mapBounds`,
      );
      // 独立真值判定该组与地图的关系：全界外只允许空集；有交集且存在界外格才要求真实裁剪；
      // 完全在内（如 1×1@(1,1)）不得强求严格变少。
      const intersects = expectedClipped.length > 0;
      const shouldClip = expectedCells(origin, w, h).length > expectedClipped.length;
      if (!intersects) {
        assert.deepEqual(clipped.cells, [], `${w}x${h}@(${origin.q},${origin.r}) 全界外应为空集`);
        assert.deepEqual(clipped.keys, [], `${w}x${h}@(${origin.q},${origin.r}) keys 应为空`);
        assert.deepEqual(clipped.units, [], `${w}x${h}@(${origin.q},${origin.r}) units 应为空`);
        assert.ok(unfiltered.cells.length > 0, '全界外时无 mapBounds 仍须产生形状格');
        emptyGroups++;
      } else if (shouldClip) {
        assert.ok(
          clipped.cells.length > 0 && unfiltered.cells.length > clipped.cells.length,
          '与地图有交集的边界组必须发生真实裁剪且结果非空',
        );
        clippedGroups++;
      } else {
        assert.equal(unfiltered.cells.length, clipped.cells.length, '无界外格时不得裁剪');
      }
      assert.deepEqual(
        clipped.keys,
        clipped.cells.map((c) => getHexKey(c.q, c.r)),
      );
    }
  }
  assert.ok(clippedGroups > 0, '至少要有真实发生裁剪的边界组');
  assert.ok(emptyGroups > 0, '至少要有全界外 → 空集组');
  // 内部原点 5×5 不裁剪，恰 25 格
  assert.equal(enumerateSkillHitCells(ORIGIN, rectCfg(5, 5), null, 0, BOUNDS).cells.length, 25);
  assert.equal(enumerateSkillHitCells(ORIGIN, rectCfg(5, 5), null, 0, null).cells.length, 25);
});

test('全界外落点 → 空集：多形状 × 多原点，keys/units 同步为空且不误报', () => {
  const outOrigins = [
    { q: -5, r: -5 }, { q: -2, r: -5 }, { q: 25, r: 25 }, { q: 25, r: -5 }, { q: -10, r: 30 },
  ];
  let groups = 0;
  for (const [w, h] of [[5, 5], [4, 6], [1, 1], [8, 2]]) {
    for (const origin of outOrigins) {
      const cfg = rectCfg(w, h);
      const hit = enumerateSkillHitCells(origin, cfg, null, 0, BOUNDS);
      const label = `${w}x${h}@(${origin.q},${origin.r})`;
      assertSameCells(hit.cells, expectedCells(origin, w, h, BOUNDS), `${label} 全界外`);
      assert.deepEqual(hit.cells, [], `${label} 应为空集`);
      assert.deepEqual(hit.keys, [], `${label} keys 应为空`);
      assert.deepEqual(hit.units, [], `${label} units 应为空`);
      assert.equal(hit.shape.kind, 'rect', `${label} 形状仍为 rect`);
      assert.equal(hit.source, 'rect', `${label} source 仍为 rect`);
      assert.equal(
        enumerateSkillHitCells(origin, cfg, null, 0, null).cells.length, w * h,
        `${label} 无 mapBounds 时不得丢格`,
      );
      groups++;
    }
  }
  assert.equal(groups, 4 * 5);
});

test('mapBounds 口径不变：radius 仍裁剪 / handDrawn 仍零裁剪', () => {
  const bounds = { width: 3, height: 3 };
  const radiusCfg = { aoe: { center: null, spread: 2 }, aoe_radius: 2 };
  const r = enumerateSkillHitCells({ q: 0, r: 0 }, radiusCfg, 1, 0, bounds);
  assertSameCells(
    r.cells,
    getHexesInRange(0, 0, 2).filter((c) => c.q >= 0 && c.q < 3 && c.r >= 0 && c.r < 3),
    'radius 仍裁剪',
  );
  assert.ok(r.cells.every((c) => c.q >= 0 && c.q < 3 && c.r >= 0 && c.r < 3));
  const hCfg = { map_cannon: { directions: { right: [[-1, 0], [5, 0]] } } };
  const withBounds = enumerateSkillHitCells({ q: 0, r: 0 }, hCfg, 1, 0, bounds);
  const noBounds = enumerateSkillHitCells({ q: 0, r: 0 }, hCfg, 1, 0, null);
  assert.deepEqual(withBounds.cells, noBounds.cells, 'handDrawn 零裁剪');
  assertSameCells(withBounds.cells, [{ q: -1, r: 0 }, { q: 5, r: 0 }], 'handDrawn 界外格保留');
});

// ==================================================================
// 5. 非法宽高 / 绝不静默变圆形
// ==================================================================

test('非法宽高：resolveSkillShape / enumerateSkillHitCells 明确抛错且不回退 radius', () => {
  const invalidRects = [
    { width: 0, height: 5 }, { width: 5, height: 0 },
    { width: -1, height: 5 }, { width: 5, height: -3 },
    { width: 1.5, height: 5 }, { width: 5, height: 2.5 },
    { width: NaN, height: 5 }, { width: Infinity, height: 5 },
    { width: '5', height: 5 }, { width: true, height: 5 },
    { width: null, height: 5 }, { width: 5 },
    { height: 5 }, {}, { width: 5, height: '5' }, { width: 5.0001, height: 5 },
  ];
  for (const rect of invalidRects) {
    const cfg = { aoe_mode: 'rect', aoe_rect: rect };
    for (const [label, fn] of [
      ['resolveSkillShape', () => resolveSkillShape(cfg, 1)],
      ['enumerateSkillHitCells', () => enumerateSkillHitCells(ORIGIN, cfg, null, 0, BOUNDS)],
    ]) {
      let threw = null;
      try { fn(); } catch (e) { threw = e; }
      assert.ok(threw, `${label} 必须抛错：${JSON.stringify(rect)}`);
      assert.ok(threw instanceof RangeError || threw instanceof TypeError,
        `${label} 抛错类型须为 RangeError/TypeError：${JSON.stringify(rect)}`);
      assert.match(String(threw.message), /矩形宽高|aoe_rect|rect/,
        `${label} 抛错信息须可诊断：${JSON.stringify(rect)}`);
    }
  }
  // aoe_rect 缺失 / 非对象：同样抛错，绝不静默落到残留 radius
  for (const rect of [undefined, null, [], '5x5', 5, false]) {
    const cfg = { aoe_mode: 'rect', aoe: { spread: 2 }, aoe_radius: 2 };
    if (rect !== undefined) cfg.aoe_rect = rect;
    assert.throws(() => resolveSkillShape(cfg, 1), undefined,
      `aoe_rect=${String(rect)} 必须抛错`);
  }
});

test('computeAOECells / enumerateShapeCells / enumerateRectOffsets 非法形状直接抛错', () => {
  const invalidShapes = [
    rectShape(0, 5), rectShape(5, -1), rectShape(2.5, 5),
    rectShape(NaN, 5), rectShape(Infinity, 5), rectShape('5', 5),
  ];
  for (const shape of invalidShapes) {
    assert.throws(() => computeAOECells(CASTER, ORIGIN, shape), undefined, JSON.stringify(shape));
    assert.throws(() => enumerateShapeCells(ORIGIN, shape), undefined, JSON.stringify(shape));
    assert.throws(() => enumerateRectOffsets(shape.width, shape.height), undefined, JSON.stringify(shape));
    assert.throws(() => assertRectSize(shape.width, shape.height), undefined, JSON.stringify(shape));
  }
  assert.deepEqual(assertRectSize(5, 5), { width: 5, height: 5 });
  assert.equal(enumerateRectOffsets(5, 5).length, 25);
});

// ==================================================================
// 6. 纯函数 / 敏感度
// ==================================================================

test('纯函数性：同输入恒同输出 / 入参深冻结不被 mutate / 结果不共享可变引用', () => {
  const cfg = deepFreeze(rectCfg(5, 5));
  const snapshot = JSON.stringify(cfg);
  const args = [ORIGIN, cfg, null, 0, BOUNDS];
  const a = enumerateSkillHitCells(...args);
  const b = enumerateSkillHitCells(...args);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(cfg), snapshot);
  a.cells.push({ q: 999, r: 999 });
  a.keys.push('999,999');
  a.shape.width = 999;
  a.originOffset.q = 999;
  assert.deepEqual(enumerateSkillHitCells(...args), b, '结果 mutation 不得污染后续调用');
  assert.equal(JSON.stringify(cfg), snapshot);

  const s1 = resolveSkillShape(cfg, 2);
  const s2 = resolveSkillShape(cfg, 2);
  assert.deepEqual(s1, s2);
  s1.shape.width = 999;
  s1.originOffset.q = 999;
  assert.deepEqual(resolveSkillShape(cfg, 2), s2);

  const frozenShape = deepFreeze(rectShape(5, 5));
  assert.equal(computeAOECells(CASTER, ORIGIN, frozenShape).length, 25);
  assert.equal(enumerateShapeCells(ORIGIN, frozenShape).length, 25);

  const off1 = enumerateRectOffsets(5, 5);
  const off2 = enumerateRectOffsets(5, 5);
  assert.deepEqual(off1, off2);
  off1.push({ dq: 99, dr: 99 });
  off1[0].dq = 99;
  assert.equal(off2.length, 25, '枚举结果不得共享可变引用');
  assert.deepEqual(off2, expectedOffsets(5, 5));
});

test('敏感度自证：篡改宽高 / 篡改单格期望，等价断言必须失败', () => {
  const base = enumerateSkillHitCells(ORIGIN, rectCfg(5, 5), null, 0, BOUNDS);
  for (const [w, h] of [[7, 5], [5, 7], [3, 3], [4, 5], [6, 6], [1, 1]]) {
    const changed = enumerateSkillHitCells(ORIGIN, rectCfg(w, h), null, 0, BOUNDS);
    assert.equal(resolveSkillShape(rectCfg(w, h), 1).shape.width, w);
    assert.throws(() => assertSameCells(changed.cells, base.cells, `${w}x${h} 篡改宽高`));
    assert.notDeepEqual([...new Set(changed.keys)].sort(), [...new Set(base.keys)].sort());
  }
  const tampered = expectedCells(ORIGIN, 5, 5, BOUNDS);
  tampered[0] = { q: 999, r: 999 };
  assert.throws(() => assertSameCells(base.cells, tampered, '篡改单格期望'));
  // 篡改 aoe_rect 之外的旧字段（radius）不得影响 rect 结果
  const extraRadius = rectCfg(5, 5, { aoe_radius: 7, aoe: { center: { q: 9, r: 9 }, radius: 7 } });
  assertSameCells(
    enumerateSkillHitCells(ORIGIN, extraRadius, null, 0, BOUNDS).cells,
    base.cells,
    '残留 radius 字段对 rect 无影响',
  );
});

// ==================================================================
// 7. 方向无关 / expandRings / 大矩阵位置级三不变量
// ==================================================================

test('rect 方向无关：1–6 / null 命中格相同，direction 仍为 1–6 原值', () => {
  const cfg = rectCfg(4, 6);
  const ref = enumerateSkillHitCells(ORIGIN, cfg, null, 0, BOUNDS);
  assert.equal(ref.direction, null);
  for (let dir = 1; dir <= 6; dir++) {
    const r = enumerateSkillHitCells(ORIGIN, cfg, dir, 0, BOUNDS);
    assert.equal(r.direction, dir, `方向 ${dir} 绝不 -1`);
    assert.deepEqual(r.cells, ref.cells, `方向 ${dir} 命中格不得变化`);
    assert.deepEqual(r.shape, ref.shape);
  }
  assert.deepEqual(
    enumerateSkillHitCells(ORIGIN, cfg, undefined, 0, BOUNDS).cells,
    ref.cells,
  );
});

test('expandRings 对 rect 仍生效（复用既有 BFS 外扩）', () => {
  const cfg = rectCfg(1, 1);
  assert.equal(enumerateSkillHitCells(ORIGIN, cfg, null, 0, BOUNDS).cells.length, 1);
  const expanded = enumerateSkillHitCells(ORIGIN, cfg, null, 1, BOUNDS);
  assert.equal(expanded.cells.length, 7, '单格矩形外扩 1 圈 = 自身 + 6 邻居');
});

test('位置级三不变量大矩阵：10 形状 × 8 原点 × 有/无 mapBounds = 160 组', () => {
  let groups = 0;
  for (const [w, h] of SHAPES) {
    for (const origin of ORIGINS) {
      for (const bounds of [null, BOUNDS]) {
        const cfg = rectCfg(w, h);
        const hit = enumerateSkillHitCells(origin, cfg, null, 0, bounds);
        const label = `${w}x${h}@(${origin.q},${origin.r}) bounds=${bounds ? '20x20' : 'null'}`;
        assertSameCells(hit.cells, expectedCells(origin, w, h, bounds), label);
        assert.equal(hit.shape.kind, 'rect', `${label} shape`);
        assert.equal(hit.source, 'rect', `${label} source`);
        assert.deepEqual(hit.originOffset, { q: 0, r: 0 }, `${label} originOffset`);
        assert.deepEqual(hit.units, [], `${label} 影子不结算单位`);
        assert.deepEqual(
          hit.keys,
          hit.cells.map((c) => getHexKey(c.q, c.r)),
          `${label} keys 顺序`,
        );
        assert.equal(new Set(hit.keys).size, hit.keys.length, `${label} 重复格`);
        groups++;
      }
    }
  }
  assert.equal(groups, 10 * 8 * 2);
});

// ==================================================================
console.log(`  通过 ${pass} 项，失败 ${failures.length} 项`);
if (failures.length > 0) {
  console.log('\n失败明细：');
  failures.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('✅ 全绿 — 通用矩形形状 / 奇偶中心 / 边界裁剪 / 三不变量 / 纯函数 / 敏感度');
process.exit(0);
