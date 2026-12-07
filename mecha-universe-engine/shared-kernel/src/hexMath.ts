/**
 * @mecha/shared-kernel — hexMath（六边形网格数学真相源）
 *
 * 全栈唯一物理真相源：所有服务（map-service / combat-service / frontend / gateway）
 * 的六边形距离、邻居、范围枚举、坐标 Key 都必须取自本模块，禁止在各自包内
 * 另写副本（历史教训：曾存在 map-service.HexUtils.hexDistance、
 * skillExecutor._hexDistance、aiStrategies.hexDistance 三份同源副本分别维护，
 * 改一忘二即导致射程校验与寻路/AI 悄悄分叉）。
 *
 * 坐标系：Even-R Offset（尖顶，偶数行右移半格）
 *   - 列 q、行 r；r % 2 === 0 为偶数行，整体右移半格
 *   - 立方第三轴 s = -q - r（仅计算用，不存储）
 *
 * 本模块为纯函数、零外部依赖。编译产出：
 *   - dist/hexMath.js  (ESM，给 frontend / map-service / gateway 用)
 *   - dist/hexMath.cjs (CommonJS，给 combat-service 的 .cjs 核心用)
 */

import type { HexCoord } from './types.js';

/**
 * Even-R offset → axial 转换。
 * 坐标本质是偶行偏移(offset)，必须先转轴向再用立方距离，
 * 否则直接对 offset 套轴向公式会得到错误距离。
 */
function offsetToAxial(q: number, r: number): { q: number; r: number } {
  return { q: q - (r + (r & 1)) / 2, r };
}

/**
 * 六边形网格距离（Even-R offset → axial → cube 距离）。
 * 返回两格之间的最短 hex 步数。
 */
export function hexDistance(
  q1: number,
  r1: number,
  q2: number,
  r2: number,
): number {
  const a = offsetToAxial(q1, r1);
  const b = offsetToAxial(q2, r2);
  const dq = Math.abs(a.q - b.q);
  const dr = Math.abs(a.r - b.r);
  const ds = Math.abs(a.q + a.r - b.q - b.r);
  return Math.max(dq, dr, ds);
}

/**
 * 便捷重载：直接传坐标对象。
 */
export function hexDistanceCoord(a: HexCoord, b: HexCoord): number {
  return hexDistance(a.q, a.r, b.q, b.r);
}

/**
 * 获取某格的六个邻居（Even-R，奇偶行分支）。
 * 与前端 frontend/src/utils/hexUtils.js 的 getHexNeighbors 必须逐字节一致。
 */
export function getNeighbors(q: number, r: number): HexCoord[] {
  const dirs =
    r % 2 === 0
      ? [
          { q: 1, r: 0 },
          { q: 1, r: -1 },
          { q: 0, r: -1 },
          { q: -1, r: 0 },
          { q: 0, r: 1 },
          { q: 1, r: 1 },
        ]
      : [
          { q: 1, r: 0 },
          { q: 0, r: -1 },
          { q: -1, r: -1 },
          { q: -1, r: 0 },
          { q: -1, r: 1 },
          { q: 0, r: 1 },
        ];
  return dirs.map((d) => ({ q: q + d.q, r: r + d.r }));
}

/**
 * 枚举以 (centerQ, centerR) 为中心、半径 range 内的所有格（含中心）。
 * ★ 2026-12-02 改造（方案乙·全量过滤）：遍历中心周围 (2R+1)² 候选矩形，
 * 逐格用 hexDistance（本文件唯一测距真相）判定 <= range 才收录。
 * 旧实现按 axial 范围环枚举后，把 axial 偏移直接加到 offset 中心上，
 * 缺少 axial→offset 回转，导致「数量对、位置错」（R(R+1)/2 格误入 + 同数漏格）。
 * 性能：R=5 仅 121 次距离计算，20×20 / 100×100 地图均可忽略。
 * 与 frontend/src/utils/hexUtils.js 的同名函数逐字一致。
 */
export function getHexesInRange(
  centerQ: number,
  centerR: number,
  range: number,
): HexCoord[] {
  const results: HexCoord[] = [];
  for (let dq = -range; dq <= range; dq++) {
    for (let dr = -range; dr <= range; dr++) {
      const q = centerQ + dq;
      const r = centerR + dr;
      // 唯一判定口径：与 hexDistance 同源，杜绝「画圈器」与「尺子」分叉
      if (hexDistance(centerQ, centerR, q, r) <= range) {
        results.push({ q, r });
      }
    }
  }
  return results;
}

/**
 * 坐标唯一 Key。前后端同构，禁止混用 `${q}_${r}`、反引号模板等写法，
 * 否则地形 Key 拼写漂移导致静默回退 'moon'。
 */
export function getHexKey(q: number, r: number): string {
  return q + ',' + r;
}

// ============================================================
// 战场模拟 AOE 命中格推导（2026-08-11 /glossary-studio 重构 Phase 1-1）
// 解决 #2「选取点受射程限、作用范围可超射程」：
//   以 targetCoord 为原点展开作用范围，半径独立于 maxRange（不受射程约束）。
// 复用 hexDistance / getHexesInRange / getHexKey，纯函数、零副作用。
// ============================================================

/**
 * AOE 形状描述（相对原点 targetCoord 的表达，或地图炮六向补全）。
 * - handDrawn : 用户在 AOE 视图手绘的阴影，cells 为相对 targetCoord 的偏移 {dq,dr} 列表
 * - radius    : 以 targetCoord 为原点、半径 radius 的六边形全覆盖（半径独立 maxRange）
 * - mapcannon : 地图炮六向补全，baseShadowEast 为正右基准阴影偏移列表，
 *               dir 为顺时针旋转步数（0=正右，每步 60°，与 DIRECTIONS/computeDirection 对齐）
 * - rect      : 通用矩形（S1 火力覆盖 B，任务书 §4 裁定 1）。以 targetCoord 为原点，
 *               width 列 × height 行；奇数宽高以目标格为中心，偶数宽高向负方向多一格。
 *               5×5 只是配置特例，不是写死分支。宽高必须是正整数（见 assertRectSize）。
 * - sector    : 扇形（《扇式候选对比-2026-12-05》定案 A 案，开口 ±60°）。
 *               以 targetCoord 为扇心（施法者），direction 为 1–6 方向编号，
 *               length 为沿轴长度 L。判定是**纯整数**的：把格差拆成两条侧邻射线
 *               各走 a / b 步，0 <= a,b <= L 且非原点即落在扇内。格数 (L+1)² − 1，
 *               每圈 2k+1（L=2 → 3+5 = 8 格；L=3 → 3+5+7 = 15 格，与 A 案样张一致）。
 *               ★ 与 mapcannon 的根本差别：sector 在**轴向**空间展开，与原点所在行的
 *                 奇偶无关；mapcannon 的偏移列表是「offset 相加」，只对偶行正确。
 */
export type AoeShape =
  | { kind: 'handDrawn'; cells: Array<{ dq: number; dr: number }> }
  | { kind: 'radius'; radius: number }
  | { kind: 'mapcannon'; baseShadowEast: Array<{ dq: number; dr: number }>; dir: number }
  | { kind: 'rect'; width: number; height: number }
  | { kind: 'sector'; length: number; direction: number };

/**
 * S1 火力覆盖 B 通用化：矩形宽高校验（唯一真相源，纯函数）。
 * width/height 必须是 number 类型的正整数（有限、>=1、无小数）。
 * 非法值一律显式抛 RangeError，绝不静默回退成 radius 圆形 / 0 格，也不宽松吞掉
 * 数字字符串、布尔、null、undefined、数组、NaN、Infinity、小数、0、负数。
 * 返回规范化后的新对象，不 mutate 入参。
 */
export function assertRectSize(
  width: unknown,
  height: unknown,
  where = 'hexMath.assertRectSize',
): { width: number; height: number } {
  const isPositiveInt = (v: unknown): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v > 0;
  if (!isPositiveInt(width) || !isPositiveInt(height)) {
    throw new RangeError(
      `[${where}] 非法矩形宽高 width=${String(width)} height=${String(height)}：` +
      'width/height 必须是正整数（number 类型且 >= 1）',
    );
  }
  return { width, height };
}

/**
 * 矩形 AOE 相对偏移列表（唯一真相源，纯函数、零副作用、返回全新数组）。
 * 中心规则（任务书 §4 裁定 1）：
 *   奇数宽高：以目标格为中心（5 → dq -2..2；7 → -3..3）。
 *   偶数宽高：向负方向多一格（4 → dq -2..1；6 → -3..2）。
 *   统一公式：d ∈ [-floor(n/2), -floor(n/2) + n - 1]（等价 -floor(n/2)..floor((n-1)/2)）。
 * 顺序稳定：dq 外层、dr 内层。dq/dr 直接作用于 Even-R offset 的 q/r（方块即 offset 矩形）。
 */
export function enumerateRectOffsets(
  width: number,
  height: number,
): Array<{ dq: number; dr: number }> {
  const { width: w, height: h } = assertRectSize(width, height, 'hexMath.enumerateRectOffsets');
  const minDq = -Math.floor(w / 2);
  const minDr = -Math.floor(h / 2);
  const out: Array<{ dq: number; dr: number }> = [];
  for (let dq = minDq; dq < minDq + w; dq++) {
    for (let dr = minDr; dr < minDr + h; dr++) {
      out.push({ dq, dr });
    }
  }
  return out;
}

/**
 * 六个方向编号（1–6）的轴向单位向量。顺序与项目全局口径一致：
 * 1 正右 / 2 右下 / 3 左下 / 4 正左 / 5 左上 / 6 右上（顺时针，屏幕 Y 向下）。
 * ★ 方向编号 → 向量的映射**只在这里定义一次**，其他任何地方不得自行推算。
 */
const SECTOR_AXIS_BY_DIR: ReadonlyArray<readonly [number, number]> = [
  [1, 0],   // 1 正右
  [0, 1],   // 2 右下
  [-1, 1],  // 3 左下
  [-1, 0],  // 4 正左
  [0, -1],  // 5 左上
  [1, -1],  // 6 右上
];

/**
 * 扇形两条侧邻射线的基向量：U 为轴向逆时针一侧、V 为顺时针一侧。
 * 约束 **U + V === 轴向量**（扇式的整数判定全靠这条恒等式）。
 * 第 i 项与 SECTOR_AXIS_BY_DIR[i] 配对，不得单独改动。
 */
const SECTOR_SIDE_U_BY_DIR: ReadonlyArray<readonly [number, number]> = [
  [1, -1],  // 1 正右 → 逆时针侧 = 右上
  [1, 0],   // 2 右下 → 逆时针侧 = 正右
  [0, 1],   // 3 左下 → 逆时针侧 = 右下
  [-1, 1],  // 4 正左 → 逆时针侧 = 左下
  [-1, 0],  // 5 左上 → 逆时针侧 = 正左
  [0, -1],  // 6 右上 → 逆时针侧 = 左上
];

const SECTOR_SIDE_V_BY_DIR: ReadonlyArray<readonly [number, number]> = [
  [0, 1],   // 1 正右 → 顺时针侧 = 右下
  [-1, 1],  // 2 右下 → 顺时针侧 = 左下
  [-1, 0],  // 3 左下 → 顺时针侧 = 正左
  [0, -1],  // 4 正左 → 顺时针侧 = 左上
  [1, -1],  // 5 左上 → 顺时针侧 = 右上
  [1, 0],   // 6 右上 → 顺时针侧 = 正右
];

/**
 * 扇式沿轴长度校验（唯一真相源，纯函数）。
 * 必须是 number 类型的正整数（有限、>=1、无小数）；非法值显式抛 RangeError，
 * 绝不静默回退成 0 格或半径形状。
 */
export function assertSectorLength(
  length: unknown,
  where = 'hexMath.assertSectorLength',
): number {
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 1) {
    throw new RangeError(
      `[${where}] 非法扇形沿轴长度 ${String(length)}：必须是 >= 1 的正整数（number 类型）`,
    );
  }
  return length;
}

/** 方向值 1–6 校验（纯函数）：非法一律抛 RangeError，不猜、不夹取、不默认成 1 */
export function assertDirectionNumber(
  direction: unknown,
  where = 'hexMath.assertDirectionNumber',
): number {
  const n = typeof direction === 'string' && direction.trim() !== ''
    ? Number(direction)
    : direction;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 6) {
    throw new RangeError(
      `[${where}] 非法方向值 ${String(direction)}：必须是 1–6 的整数` +
      '（1 正右 / 2 右下 / 3 左下 / 4 正左 / 5 左上 / 6 右上）',
    );
  }
  return n;
}

/**
 * 扇形覆盖格（绝对坐标，纯整数、零三角函数、与原点所在行奇偶无关）。
 *
 * 判定（《扇式候选对比-2026-12-05》A 案）：
 *   把「扇心 → 目标格」的轴向位移拆成两条侧邻射线的整数组合
 *       disp = a * U + b * V
 *   **0 <= a <= L 且 0 <= b <= L** 即落在扇内（U、V 为方向的两条侧邻射线，
 *   L 为沿轴长度）。扇心自身不算命中格。
 *
 * 为什么必须在轴向里算：offset 空间里「相邻」的位移随行奇偶变化
 * （偶行向 NE 是 (+1,−1)，奇行向 NE 是 (0,−1)），把偏移列表直接相加
 * 只有偶行是对的 —— 这正是旧 mapcannon 六向补不齐的根因。轴向是坐标不变量空间，
 * 换算成绝对格时才转回 offset，故与扇心所在行无关。
 *
 * 返回顺序稳定：a 外层升序、b 内层升序；已剔除扇心；不裁剪地图边界
 * （与 handDrawn 同口径，越界格原样保留，由调用方按 mapBounds 自行决定）。
 */
export function enumerateSectorCells(
  centerQ: number,
  centerR: number,
  length: unknown,
  direction: unknown,
): HexCoord[] {
  const L = assertSectorLength(length, 'hexMath.enumerateSectorCells');
  const dir = assertDirectionNumber(direction, 'hexMath.enumerateSectorCells');
  const [uq, ur] = SECTOR_SIDE_U_BY_DIR[dir - 1];
  const [vq, vr] = SECTOR_SIDE_V_BY_DIR[dir - 1];

  const center = offsetToAxial(centerQ, centerR);
  const out: HexCoord[] = [];
  for (let a = 0; a <= L; a++) {
    for (let b = 0; b <= L; b++) {
      if (a === 0 && b === 0) continue;
      const aq = center.q + a * uq + b * vq;
      const ar = center.r + a * ur + b * vr;
      const off = axialToOffset(aq, ar);
      out.push({ q: off.q, r: off.r });
    }
  }
  return out;
}

/**
 * 两格之间的方向编号（1–6），同格返回 null。**方向量化的唯一真相源。**
 *
 * 历史坑一：前端旧实现直接 `atan2(Δr, Δq)` 拿 offset 差值当正交坐标，
 *   于是竖邻 (0,−1)（应判左上=5）被判成右上=6；后端另写了一套近似公式，两端各错一半。
 * 历史坑二：改成同一个 atan2 公式后两端仍会分叉 —— `(a*180)/π` 与 `a*(180/π)`
 *   在浮点结合律上差最后一位，正好把「30° / 210°」这类**扇区边界**上的格判到两边去
 *   （实测 (0,0)→(−1,−1) 内核判 4、前端判 5）。
 *
 * 现行做法：**完全不用三角函数**。把轴向位移与六个轴向单位向量做立方内积
 *   取最大者即为最近方向；边界打平时取编号较小的一侧（与旧 atan2 + floor 的
 *   取向一致）。内积公式 `2·aq·bq + aq·br + ar·bq + 2·ar·br` 是整数运算，
 *   两端各算一遍必得同一个整数，不存在浮点误差。
 *
 * 返回值与 SECTOR_AXIS_BY_DIR 严格对齐：轴向 (1,0)→1、(0,1)→2、(−1,1)→3、
 * (−1,0)→4、(0,−1)→5、(1,−1)→6。
 */
export function directionBetween(
  fromQ: number,
  fromR: number,
  toQ: number,
  toR: number,
): number | null {
  if (fromQ === toQ && fromR === toR) return null;
  const a = offsetToAxial(fromQ, fromR);
  const b = offsetToAxial(toQ, toR);
  return axialDeltaToDirection(b.q - a.q, b.r - a.r);
}

/**
 * 轴向位移 → 方向编号（1–6）。纯整数，零浮点。
 * 六个轴向单位向量的立方内积取最大；并列时取编号较小者。
 * 位移为 (0,0) 时返回 null（没有方向）。
 */
export function axialDeltaToDirection(dq: number, dr: number): number | null {
  if (dq === 0 && dr === 0) return null;
  let bestDot = -Infinity;
  let bestDir = 1;
  for (let i = 0; i < 6; i++) {
    const [aq, ar] = SECTOR_AXIS_BY_DIR[i];
    // 立方内积：cube(q,r) = (q, −q−r, r)，两向量的点积展开后即为下式（整数）
    const dot = 2 * dq * aq + dq * ar + dr * aq + 2 * dr * ar;
    if (dot > bestDot) {
      bestDot = dot;
      bestDir = i + 1;
    }
  }
  return bestDir;
}

/**
 * 计算 AOE 最终命中的六角格集合（绝对坐标）。
 * @param casterCoord 施法者坐标（用于校验目标点是否在射程内，由调用方决定，本函数不强制）
 * @param targetCoord AOE 原点（玩家在射程环带内点的目标格）
 * @param aoeShape    AOE 形状（见 AoeShape；rect 由 enumerateRectOffsets 展开，宽高非法即抛错）
 * @returns 命中格绝对坐标数组（已去重）
 */
export function computeAOECells(
  casterCoord: HexCoord,
  targetCoord: HexCoord,
  aoeShape: AoeShape,
): HexCoord[] {
  const tQ = targetCoord.q;
  const tR = targetCoord.r;
  let rel: Array<{ dq: number; dr: number }> = [];

  if (aoeShape.kind === 'radius') {
    // 等价于以 targetCoord 为圆心的六边形范围（半径独立于 maxRange）
    return getHexesInRange(tQ, tR, aoeShape.radius);
  } else if (aoeShape.kind === 'rect') {
    // 矩形：以 targetCoord 为原点展开 width×height 方块；宽高非法由 enumerateRectOffsets 显式抛错
    rel = enumerateRectOffsets(aoeShape.width, aoeShape.height);
  } else if (aoeShape.kind === 'sector') {
    // 扇形：在轴向空间展开，直接返回绝对格（不经 offset 相加，故与行奇偶无关）
    return enumerateSectorCells(tQ, tR, aoeShape.length, aoeShape.direction);
  } else if (aoeShape.kind === 'handDrawn') {
    rel = aoeShape.cells || [];
  } else {
    // mapcannon：以正右基准阴影 rotate(dir * 60°) 顺时针补全
    rel = rotateShadowEast(aoeShape.baseShadowEast || [], aoeShape.dir || 0);
  }

  const seen = new Set<string>();
  const out: HexCoord[] = [];
  for (const off of rel) {
    const q = tQ + (off.dq || 0);
    const r = tR + (off.dr || 0);
    const key = getHexKey(q, r);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ q, r });
  }
  return out;
}

/**
 * 地图炮阴影旋转：以正右(dir=0)基准阴影，顺时针按 60°×dir 步长旋转。
 * 在 Even-R offset 坐标系中，顺时针旋转等价于对偏移做旋转矩阵变换。
 * 简化实现：以 targetCoord 为中心，把每个相对偏移 (dq,dr) 绕原点旋转 60°×dir。
 * 采用 axial 旋转（旋转 60° 的 cube 坐标循环变换），再转回 offset。
 */
export function rotateShadowEast(
  baseShadowEast: Array<{ dq: number; dr: number }>,
  dir: number,
): Array<{ dq: number; dr: number }> {
  const steps = ((dir % 6) + 6) % 6;
  return baseShadowEast.map(({ dq, dr }) => {
    // offset → axial
    const ax = dq - (dr + (dr & 1)) / 2;
    const ar = dr;
    // cube
    let cq = ax;
    let cr = ar;
    let cs = -ax - ar;
    // 每步 60° 顺时针旋转：(q,r,s) → (-s,-q,-r) 是逆时针；顺时针用 (r,s,q)
    for (let i = 0; i < steps; i++) {
      const nq = -cs;
      const nr = -cq;
      const ns = -cr;
      cq = nq;
      cr = nr;
      cs = ns;
    }
    // cube → axial → offset
    const offQ = cq + (cr + (cr & 1)) / 2;
    const offR = cr;
    return { dq: offQ, dr: offR };
  });
}

// ============================================================
// Phase 31-RangeNormalize：射程校验纯函数（三端共用真相源）
// ============================================================
// 历史问题：前端 getSkillRange+validTargets、网关 /skill 跳过校验、
// executeUniversalSkill 内部 hexDistance 校验 三套口径不一致，
// 反击/决斗经 executeUniversalSkill 内部路径会硬吃 out_of_range 静默失败。
// 现统一抽到此纯函数，三端共用，杜绝"前端能选后端打不出"。
//
// 设计约束：
//   - 不引入未实现的"地形射程修正"（height_bonus_per_diff 是伤害加成非射程加成）；
//     terrainContext 参数预留为可选扩展点，当前仅透传，不改变判定。
//   - 纯函数、零外部依赖，可被 frontend(ESM) / gateway(TS) / combat-core(CJS) 共用。

/**
 * 技能射程归一化字段（由各端的 _getUniversalFields / getSkillRange 产出）。
 */
export interface SkillRangeFields {
  /** 最小施放距离（含自身格时为 0） */
  minRange: number;
  /** 最大施放距离 */
  maxRange: number;
}

/**
 * 判定目标是否在技能射程内。
 *
 * @param sourceQ/sourceR 施放者坐标
 * @param targetQ/targetR 目标坐标
 * @param fields 归一化射程字段 { minRange, maxRange }
 * @param terrainContext 预留扩展点（地形射程修正等），当前未使用
 * @returns true=在射程内，false=越界（dist < minRange 或 dist > maxRange）
 */
export function isTargetInRange(
  sourceQ: number,
  sourceR: number,
  targetQ: number,
  targetR: number,
  fields: SkillRangeFields,
  _terrainContext?: unknown,
): boolean {
  const dist = hexDistance(sourceQ, sourceR, targetQ, targetR);
  return dist >= fields.minRange && dist <= fields.maxRange;
}

/**
 * 便捷重载：直接传坐标对象 + 归一化射程字段。
 */
export function isTargetInRangeCoord(
  source: HexCoord,
  target: HexCoord,
  fields: SkillRangeFields,
  terrainContext?: unknown,
): boolean {
  return isTargetInRange(source.q, source.r, target.q, target.r, fields, terrainContext);
}

// ============================================================
// ★ Phase 31-RangeNormalize 治本（三不原则真相源）
// 历史教训：DEFAULT_RANGE_BY_CATEGORY 曾散落在 4 处（前端 NewBattleView /
// 引擎 skillExecutor / 网关 normalizer / 网关 glossary），且数值互相打架
// （前端/引擎基础攻击=6，技能默认表=3），导致"远程到底是 3 还是 6"永远对不上。
// 现**唯一真相源**收敛于此：
//   - 各端（gateway / combat-core / 前端镜像）一律 import 本段，禁止本地再写副本。
//   - 远程唯一真相值 = 3（2026-08-02 终态裁定）。
//   - 数据源（normalizer / glossary）未配置射程时**必须保持 undefined**，
//     交由下游 _getUniversalFields / getSkillRange 经本表动态兜底，
//     绝不允许在数据源把 cast_range 写死成 1/3（否则下游兜底被废，陷阱1复发）。
// ============================================================

/**
 * ★ 词条分层（唯一真相源）——四层九值，直接对应《词条设计-2026-12-07》的归类总表。
 *
 *   ┌ 基础层   melee（近战）/ ranged（远程）/ auto（自动化）
 *   ├ 特殊层   attack（特殊·攻击）/ synergy（特殊·协同）
 *   ├ 阵营层   faction_attack（进攻）/ faction_defense（防守）/ faction_ambush（偷袭）
 *   └ 加成层   chassis（特殊加成，机体自带、不占槽）
 *
 * ★ M49（用户裁决 2026-12-07）为什么要有这张表：
 *   配置里**本来就已经**是这九个值，一个不多一个不少；但代码白名单只认三条（melee/ranged/auto），
 *   于是 synergy / chassis / faction_* 每次保存都被兜底改写成 melee —— 数据被静默改写，
 *   而这六个值恰恰是设计文档四层归类的原文。修法不是把九层拍平，而是**把九层收编为合法值**，
 *   让「文档写什么、库里就存什么、保存后还是什么」。
 *   （曾有一批 category='attack' 的记录，经查全部是同名中英双份里的中文空壳，M49-B 已随空壳删除。）
 *
 * ★ 兜底（用户裁决「统一成 attack」）：识别不出来的分类一律归 attack，**不再谎称 melee**。
 *   attack 的射程基准与 melee 同为 1，所以兜底值换名**不改变任何一格射程**。
 */
export const SKILL_LAYERS = Object.freeze([
  'melee',
  'ranged',
  'auto',
  'attack',
  'synergy',
  'faction_attack',
  'faction_defense',
  'faction_ambush',
  'chassis',
]) as readonly string[];

/** 分类兜底值：无法识别时归此值（用户裁决 2026-12-07「统一成 attack」） */
export const SKILL_CATEGORY_FALLBACK = 'attack';

/** 九层的中文名（界面标签唯一来源；阵营层按战术席位命名，不按三个国家） */
export const SKILL_LAYER_LABELS: Record<string, string> = {
  melee: '近战',
  ranged: '远程',
  auto: '自动化',
  attack: '特殊·攻击',
  synergy: '特殊·协同',
  faction_attack: '阵营·进攻',
  faction_defense: '阵营·防守',
  faction_ambush: '阵营·偷袭',
  chassis: '特殊加成',
};

/**
 * ★ 技能分类 → 默认最大射程（唯一真相源）。
 * 基础层三条有各自的基准：melee=1 / ranged=3 / auto=0（自身格）。
 * 其余六层（特殊/阵营/加成）**一律基准 1**——它们本来就不靠基准射程表达距离，
 * 距离写在词条自己的 min_range / bonus_range 里（如火力覆盖全场 5×5、援助按视距）。
 *
 * ★ 为什么给六层也写 1 而不是留空：过去它们不在表里 → 落回 melee=1，数值一样。
 *   显式写出来，是为了让「基准 1」成为**声明**而不是**兜底副作用**，
 *   今后任何人改 melee 的基准都不会顺手改掉阵营技的射程。
 * "爆炸/范围伤害"不再作为类型，一律由词条设定（见 getSkillRangeFields 的词条优先）。
 * automation 仅是 auto 的录入别名（resolveSkillCategory 已归一为 auto），不在此占用条目。
 */
export const DEFAULT_RANGE_BY_CATEGORY: Record<string, number> = {
  melee: 1,
  ranged: 3, // ★ 唯一真相值（2026-08-02 裁定，曾误为 6 导致与技能表打架）
  auto: 0,
  // ── 特殊层 ──
  attack: 1,
  synergy: 1,
  // ── 阵营层 ──
  faction_attack: 1,
  faction_defense: 1,
  faction_ambush: 1,
  // ── 加成层 ──
  chassis: 1,
};

/**
 * ★ 技能分类 → 默认最小射程（唯一真相源）。
 * auto 允许自身格=0；其余八层最小=1（远程可由词条下调到 0）。
 */
export const DEFAULT_MIN_RANGE_BY_CATEGORY: Record<string, number> = {
  melee: 1,
  ranged: 1,
  auto: 0,
  attack: 1,
  synergy: 1,
  faction_attack: 1,
  faction_defense: 1,
  faction_ambush: 1,
  chassis: 1,
};

/**
 * ★ 统一推导技能分类（唯一真相源，消灭字段脱节陷阱4）。
 * 兼容数据链路中各处写法：category / type('ranged'|'远程') / typeLabel('远程'|'自动化')
 * / attack_type[] / action_type[]。任何一端都只调本函数，杜绝因字段名不同而读 undefined 落 ??1。
 */
export function resolveSkillCategory(skill: {
  category?: string;
  type?: string;
  typeLabel?: string;
  attack_type?: string | string[];
  action_type?: string | string[];
} | null | undefined): string {
  if (!skill) return SKILL_CATEGORY_FALLBACK;
  const type = (skill.type || '').toString().toLowerCase();
  const typeLabel = (skill.typeLabel || '').toString().toLowerCase();
  // ★ 2026-12-07 修正：别名值域曾漏「自动」「近战」两词。
  //   编辑器（NewUnitEditorView.makeUnitSkill）写入的是中文 type：'近战' / '远程' / '自动'，
  //   而旧实现只认 '自动化'，于是「自动」类技能兜底落到 melee（基准 1），
  //   本该是 auto（基准 0）→ 自动类（助攻/守护/阻碍/侦察）射程被整体算大 1 格。
  //   此处补齐中英别名，四端同步（frontend/src/utils/hexUtils.js 为此文件的唯一合法镜像）。
  if (type === 'ranged' || type === '远程' || typeLabel === '远程') return 'ranged';
  if (type === 'auto' || type === '自动化' || type === '自动' || typeLabel === '自动化' || typeLabel === '自动') return 'auto';
  if (type === 'melee' || type === '近战' || typeLabel === '近战') return 'melee';
  const atList: string[] = [];
  const pushAt = (v: string | string[] | undefined) => {
    if (Array.isArray(v)) atList.push(...v);
    else if (typeof v === 'string') atList.push(v);
  };
  pushAt(skill.attack_type);
  pushAt(skill.action_type);
  if (atList.includes('ranged')) return 'ranged';
  if (atList.includes('auto') || atList.includes('automation') || atList.includes('support')) return 'auto';
  // ★ M49（用户裁决 2026-12-07）：分类白名单由 3 条扩容到**四层九值**（SKILL_LAYERS）。
  //   旧实现只认 melee/ranged/auto，导致 synergy / chassis / faction_* 六类每次保存都被
  //   兜底改写成 melee —— 数据被静默改写，而这六类正是《词条设计》归类总表的原文。
  //   现在：命中九层就原样返回（标签不再被偷偷换掉）；识别不出来的归 attack（用户裁决），
  //   不再谎称 melee。attack 与 melee 射程基准同为 1，因此**兜底换名不改变任何一格射程**。
  // ★ 刻意不为 category 设别名（automation/support→auto）：那会让基准 1 变 0，
  //   属于借「归一」偷偷改数值。别名只用于 type/action_type（历史上就是那么写的）。
  const cat = typeof skill.category === 'string' ? skill.category.trim() : '';
  if (cat && SKILL_LAYERS.includes(cat)) return cat;
  return SKILL_CATEGORY_FALLBACK;
}

/**
 * ★ 由技能对象推导归一化射程字段（唯一真相源，三端共用）。
 * 最大射程 = BASE_RANGE_BY_CATEGORY[category] + (Number(bonus_range)||0)
 * 最小射程 = 配置了 min_range 则优先使用，否则 DEFAULT_MIN_RANGE_BY_CATEGORY[category]
 * ★ 裁定 6.1 红线：严禁读取 cast_range / range / max_range / range_max / rangeLabel 等绝对射程字段。
 *   min_range 与 bonus_range 是合法的相对射程字段（最小/最大加成），予以保留。
 */
export function getSkillRangeFields(
  skill: {
    category?: string;
    type?: string;
    typeLabel?: string;
    attack_type?: string | string[];
    action_type?: string | string[];
    bonus_range?: number | string;
    extra_range?: number | string;
    min_range?: number | string;
  } | null | undefined,
  // ★ 隐患 7.3 预留：施法者状态/环境对射程的动态叠加（如被动+1、迷雾-1）。当前传 null 即可。
  casterContext?: { passiveBonusRange?: number; envModifier?: number } | null,
): SkillRangeFields {
  const cat = resolveSkillCategory(skill);
  const baseRange = DEFAULT_RANGE_BY_CATEGORY[cat];
  const baseMin = DEFAULT_MIN_RANGE_BY_CATEGORY[cat];
  if (!skill) return { minRange: baseMin, maxRange: baseRange };
  // ============================================================
  // ★ 射程加法模型（裁定 6.1）：
  //   maxRange = 类型基准射程(DEFAULT_RANGE_BY_CATEGORY) + bonusRange
  //   1) 类型基准：近战=1 / 远程=3 / 自动化=0。
  //   2) bonusRange = Number(skill.bonus_range || skill.extra_range) || 0。
  //   ★ 彻底切断历史绝对射程字段：cast_range / range / max_range / range_max / rangeLabel，一律不读取。
  //   3) 最小射程：配置了 min_range 则优先采用，否则用分类基准 baseMin（近战/远程=1, auto=0）。
  //      min_range 是合法相对字段（表达 3~6 格狙击等盲区），非被废除的绝对字段。
  //   4) 动态叠加（隐患 7.3 预留）：casterContext.passiveBonusRange / envModifier 加进 maxRange。
  // ============================================================
  const bonusRaw = (skill as any).bonus_range ?? (skill as any).extra_range;
  let bonusRange = Number(bonusRaw) || 0;
  const ctx = casterContext || (skill as any).__casterContext;
  if (ctx) {
    bonusRange += (Number((ctx as any).passiveBonusRange) || 0) + (Number((ctx as any).envModifier) || 0);
  }
  const maxRange = baseRange + bonusRange;
  const minRaw = (skill as any).min_range;
  const minRange = (minRaw != null) ? (Number(minRaw) || 0) : baseMin;
  return { minRange, maxRange };
}

// ============================================================
// ★ I-6：视线阻挡（LoS）几何真相源（服务端权威）
// 消费 TerrainCellContract.elevation / blocks_sight（注意非 height）。
// ============================================================

/** cube round：把小数 cube 坐标四舍五入到最近整数格（保证 q+r+s===0） */
function cubeRound(x: number, y: number, z: number): { q: number; r: number; s: number } {
  let rx = Math.round(x);
  let ry = Math.round(y);
  let rz = Math.round(z);
  const dx = Math.abs(rx - x);
  const dy = Math.abs(ry - y);
  const dz = Math.abs(rz - z);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy > dz) ry = -rx - rz;
  else rz = -rx - ry;
  return { q: rx, r: ry, s: rz };
}

/** axial → offset（Even-R）反变换 */
function axialToOffset(q: number, r: number): { q: number; r: number } {
  return { q: q + (r + (r & 1)) / 2, r };
}

/**
 * 六角格直线插值（cube lerp + cube round）。
 * 返回从 from 到 to（含两端）的直线经过的所有格的 offset 坐标序列。
 * 与前端 frontend/src/utils/hexUtils.js 的 hexLineDraw 必须逐字节一致。
 */
export function hexLineDraw(
  fromQ: number, fromR: number,
  toQ: number, toR: number,
): { q: number; r: number }[] {
  const a = offsetToAxial(fromQ, fromR);
  const b = offsetToAxial(toQ, toR);
  const aCube = { q: a.q, r: a.r, s: -a.q - a.r };
  const bCube = { q: b.q, r: b.r, s: -b.q - b.r };
  const n = hexDistance(fromQ, fromR, toQ, toR);
  if (n === 0) return [{ q: fromQ, r: fromR }];
  const result: { q: number; r: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const c = cubeRound(
      aCube.q + (bCube.q - aCube.q) * t,
      aCube.r + (bCube.r - aCube.r) * t,
      aCube.s + (bCube.s - aCube.s) * t,
    );
    const off = axialToOffset(c.q, c.r);
    result.push(off);
  }
  return result;
}

/** LoS 容差：中间格高程低于观察者视线高程多少以内仍视为不阻挡（俯瞰裕度） */
export const LOS_TOLERANCE = 1;

/**
 * 服务端权威视线判定。
 * @param fromQ/fromR 观察者坐标；toQ/toR 目标坐标
 * @param grid Map<getHexKey, { elevation:number, blocks_sight:boolean }>
 * @param opts.sightRange 观察者 sightRange（单位属性），超出即不可见
 * @param opts.viewerEye 观察者所在格高程（默认取 grid 中该格 elevation）
 * @returns true=视线可达（可见），false=被阻挡（不可见）
 */
export function computeLoS(
  fromQ: number, fromR: number,
  toQ: number, toR: number,
  grid: Map<string, { elevation: number; blocks_sight: boolean }>,
  opts: { sightRange?: number; viewerEye?: number } = {},
): boolean {
  const dist = hexDistance(fromQ, fromR, toQ, toR);
  if (opts.sightRange != null && dist > opts.sightRange) return false;
  const line = hexLineDraw(fromQ, fromR, toQ, toR);
  const viewerEye = opts.viewerEye ?? grid.get(getHexKey(fromQ, fromR))?.elevation ?? 0;
  // 逐格检查（跳过起点与终点本身）
  for (let i = 1; i < line.length - 1; i++) {
    const cell = grid.get(getHexKey(line[i].q, line[i].r));
    if (!cell) continue;
    if (cell.blocks_sight) return false;
    // 高程阻挡：中间格明显高出观察者视线（超过容差）则遮断俯瞰
    if (cell.elevation - viewerEye > LOS_TOLERANCE) return false;
  }
  return true;
}
