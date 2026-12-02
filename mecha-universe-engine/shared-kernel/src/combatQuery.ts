/**
 * @mecha/shared-kernel — combatQuery（五个判定纯函数统一封装）
 *
 * 决策依据（S1 施工任务书 2026-12-03 / 总计划 §2 §3 §9 D1 D2 D4）：
 *   - D1：射程 / 形状 / 方向 / 目标过滤 / 命中集合收敛为 shared-kernel 唯一入口，
 *         让两视图两路由都消费（第二波接线；本波只做纯增量，不改既有行为）。
 *   - D2：预览格集合 ≡ 结算命中集合「逐格相等」。computeHitCells 的 cells 即权威
 *         命中格集合，units 由同一批 cells 过滤而来，二者同源，天然逐格相等。
 *
 * 硬约束：
 *   - 全部复用 hexMath.ts 既有导出，禁止重写六角数学、禁止复制射程基准表；
 *     若既有实现不足，只做薄封装补齐，不改动 hexMath.ts 的任何既有行为。
 *   - 五个函数均为纯函数（无副作用、无模块级可变状态、同输入恒同输出）。
 *   - 「扫射范围分支友军不参与命中」为定稿语义：filterTargets 默认 enemy，
 *     不得改回友军参与命中。
 *
 * 复用清单（全部有显式调用点）：
 *   getSkillRangeFields / resolveSkillCategory  → deriveRangeFields
 *   computeAOECells / rotateShadowEast          → enumerateShapeCells / rotateShadowForDirection
 *   getHexesInRange / getNeighbors / getHexKey  → enumerateShapeCells / computeHitCells（薄封装补齐）
 *   hexDistance                                 → filterTargets / computeHitCells
 *
 * 方向口径（与 frontend hexUtils.DIRECTIONS / skillExecutor L176 一致）：
 *   1=正右(E) 2=右下(SE) 3=左下(SW) 4=正左(W) 5=左上(NW) 6=右上(NE)，顺时针。
 *   rotateShadowEast 的 dir 是「0=正右基准，每步 60°」，故方向 1–6 → 步数 0–5（dir-1）。
 *
 * 方向口径「接线分层」警示（第二波统一消费内核时必读，2026-12-03）：
 *   同一个方向值在链路的两个边界语义不同，切勿混用：
 *   (a) 传输 / 引擎边界：前端 aoe_dir → /attack 与 /skill → context.aoe_dir →
 *       skillExecutor.explicitDir / mcShapes[fireDir]，一律 **1–6 原值**。
 *       gateway.normalizeAoeDir 已按 1–6 校验、引擎按 [1,6] 消费；此处绝不可 -1，
 *       否则 0 被判非法、1–5 整体错位一格。
 *   (b) 内核形状枚举边界：AoeShape.dir / rotateShadowEast 的 dir 是「旋转步数 0–5」
 *       （0=正右基准）。若把 context.aoe_dir 直接接到 enumerateShapeCells /
 *       computeHitCells 的 mapcannon 形状，必须在此处先做一次
 *       parseDirection(aoe_dir).steps（即 dir-1）或用 rotateShadowForDirection，
 *       否则形状整体转错一格。
 *   简言之：路由透传保留 1–6；仅「进内核旋转」时才转 0–5，两者不可互相回灌。
 *
 * 本模块零外部依赖（只依赖 hexMath / types）。编译产出：
 *   - dist/combatQuery.js (ESM)  ·  build:cjs 需由主代理补入以产出 dist/combatQuery.cjs
 */

import {
  getSkillRangeFields,
  resolveSkillCategory,
  computeAOECells,
  rotateShadowEast,
  hexDistance,
  getNeighbors,
  getHexesInRange,
  getHexKey,
  type AoeShape,
  type SkillRangeFields,
} from './hexMath.js';
import type { HexCoord } from './types.js';

// 直接消费本模块的调用方可一并拿到这些类型
export type { AoeShape, SkillRangeFields, HexCoord };

// ============================================================
// 类型
// ============================================================

/** 技能对象（deriveRangeFields 入参；兼容数据链路各字段名，与 hexMath 一致） */
export interface SkillLike {
  category?: string;
  type?: string;
  typeLabel?: string;
  attack_type?: string | string[];
  action_type?: string | string[];
  bonus_range?: number | string;
  extra_range?: number | string;
  min_range?: number | string;
  [extra: string]: unknown;
}

/** 施法者状态对射程的动态叠加（hexMath 预留扩展点） */
export interface CasterContext {
  passiveBonusRange?: number;
  envModifier?: number;
}

/** ① 射程派生结果：在 hexMath.SkillRangeFields 基础上补上归一分类 */
export interface RangeFields extends SkillRangeFields {
  category: string;
}

/** ② 方向解析结果 */
export interface DirectionInfo {
  /** 规范化方向值 1–6 */
  value: number;
  /** rotateShadowEast 旋转步数 0–5（value-1，正右=0） */
  steps: number;
  /** 短键 E/SE/SW/W/NW/NE */
  key: string;
  /** 中文方位 */
  label: string;
}

/** ④ 目标过滤口径（默认 enemy = 扫射范围分支友军不参与命中，定稿语义） */
export type TargetFilter = 'enemy' | 'ally' | 'all';

/** 战斗单位：只声明判定链需要的最小字段，其余字段原样透传 */
export interface CombatUnit {
  q: number;
  r: number;
  id: string;
  faction?: string;
  team?: string;
  role?: string;
  side?: string;
  [extra: string]: unknown;
}

/** ③ 形状枚举选项 */
export interface ShapeEnumOptions {
  /** 供 computeAOECells 的施法者坐标（该函数不强制射程校验，仅透传） */
  casterCoord?: HexCoord;
  /** 薄封装补齐：把形状边缘再向外扩 N 圈邻居（复用 getNeighbors），默认 0 */
  expandRings?: number;
}

/** ④ 目标过滤选项 */
export interface FilterOptions {
  /** 施法者（用于排除自身、判定敌我、作为射程原点） */
  caster?: CombatUnit;
  /** 阵营口径，默认 'enemy'（红线：友军不参与命中） */
  targetFilter?: TargetFilter;
  /** 归一化射程字段；提供则对目标做射程过滤 */
  fields?: { minRange?: number; maxRange?: number } | null;
  /** 射程原点，默认取 caster 坐标 */
  origin?: HexCoord;
  /** 命中格集合；提供则只保留落在这些格内的单位 */
  hitCells?: HexCoord[] | null;
}

/** ⑤ 命中集合入参 */
export interface HitCellsInput {
  caster: CombatUnit;
  /** 形状原点（扫射=施法者前一格 / 投掷=射程内落点） */
  targetCoord: HexCoord;
  shape: AoeShape;
  units: readonly CombatUnit[];
  targetFilter?: TargetFilter;
  fields?: { minRange?: number; maxRange?: number } | null;
  expandRings?: number;
}

/** ⑤ 命中集合结果 */
export interface HitResult {
  /** 形状覆盖的命中格（预览 ≡ 结算 的权威集合，已去重、顺序稳定） */
  cells: HexCoord[];
  /** 与 cells 一一对应的 getHexKey */
  keys: string[];
  /** 落在命中格且通过过滤的单位（结算对象），保持输入顺序 */
  units: CombatUnit[];
  /** 施法者射程环带（提供 fields.maxRange 时给出，供 UI 预览；复用 getHexesInRange） */
  rangeRing?: HexCoord[];
}

// ============================================================
// ① 射程派生
// ============================================================

/**
 * 由技能对象推导归一化射程字段 + 归一分类。
 * 纯薄封装：直接委托 getSkillRangeFields（加法模型 / 词条优先 / 禁用绝对射程字段）
 * 与 resolveSkillCategory（分类归一），不重写数学、不复制射程基准表。
 */
export function deriveRangeFields(
  skill: SkillLike | null | undefined,
  casterContext?: CasterContext | null,
): RangeFields {
  const category = resolveSkillCategory(skill);
  const fields = getSkillRangeFields(skill, casterContext);
  return { category, minRange: fields.minRange, maxRange: fields.maxRange };
}

// ============================================================
// ② 方向解析
// ============================================================

const DIRECTION_META: ReadonlyArray<Readonly<{ key: string; label: string }>> = [
  { key: 'E',  label: '正右' }, // 1
  { key: 'SE', label: '右下' }, // 2
  { key: 'SW', label: '左下' }, // 3
  { key: 'W',  label: '正左' }, // 4
  { key: 'NW', label: '左上' }, // 5
  { key: 'NE', label: '右上' }, // 6
];

/**
 * 解析方向值 1–6，非法值显式抛 RangeError（纯函数、无副作用）。
 * 接受 number 与「数字字符串」（如前端载荷里的 '3'）；0 / 7 / 负数 / 小数 /
 * 非数字 / null / undefined 一律拒绝。
 */
export function parseDirection(value: unknown): DirectionInfo {
  let n: number;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else n = NaN;
  if (!Number.isInteger(n) || n < 1 || n > 6) {
    throw new RangeError(
      `[combatQuery.parseDirection] 非法方向值 ${String(value)}：必须是 1–6 的整数（正右=1 / 右下=2 / 左下=3 / 正左=4 / 左上=5 / 右上=6）`,
    );
  }
  const meta = DIRECTION_META[n - 1];
  return { value: n, steps: n - 1, key: meta.key, label: meta.label };
}

/**
 * 方向 1–6 → 地图炮阴影旋转后的相对偏移列表。
 * 显式复用 rotateShadowEast（正右基准 dir=0 顺时针每步 60°），把「方向编号」
 * 与「旋转步数」的 off-by-one 收敛在此一处，避免各端各自 -1。
 */
export function rotateShadowForDirection(
  baseShadowEast: Array<{ dq: number; dr: number }>,
  direction: unknown,
): Array<{ dq: number; dr: number }> {
  const info = parseDirection(direction);
  return rotateShadowEast(baseShadowEast, info.steps);
}

// ============================================================
// ③ 形状枚举
// ============================================================

function dedupeCells(cells: readonly HexCoord[]): HexCoord[] {
  const seen = new Set<string>();
  const out: HexCoord[] = [];
  for (const c of cells) {
    const k = getHexKey(c.q, c.r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ q: c.q, r: c.r });
  }
  return out;
}

/** 薄封装补齐：用 getNeighbors 做 BFS 外扩，把形状边缘向外扩 N 圈（computeAOECells 不支持）。 */
function expandByNeighbors(cells: readonly HexCoord[], rings: number): HexCoord[] {
  const seen = new Set<string>();
  for (const c of cells) seen.add(getHexKey(c.q, c.r));
  const all: HexCoord[] = cells.map((c) => ({ q: c.q, r: c.r }));
  let frontier: HexCoord[] = all.slice();
  for (let ring = 0; ring < rings; ring++) {
    const next: HexCoord[] = [];
    for (const c of frontier) {
      for (const n of getNeighbors(c.q, c.r)) {
        const k = getHexKey(n.q, n.r);
        if (seen.has(k)) continue;
        seen.add(k);
        const cell: HexCoord = { q: n.q, r: n.r };
        all.push(cell);
        next.push(cell);
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  return all;
}

/**
 * 枚举形状覆盖的绝对格（已去重、顺序稳定）。
 * 直接委托 computeAOECells（其内部已复用 getHexesInRange 处理 radius、
 * 复用 rotateShadowEast 处理 mapcannon），并对结果再做一层去重；
 * 另以 expandRings 做 BFS 邻接外扩（复用 getNeighbors）补齐既有实现的不足。
 */
export function enumerateShapeCells(
  origin: HexCoord,
  shape: AoeShape,
  options: ShapeEnumOptions = {},
): HexCoord[] {
  const caster = options.casterCoord ?? origin;
  const base = computeAOECells(caster, origin, shape);
  const rings = Math.max(0, Math.floor(Number(options.expandRings) || 0));
  const cells = rings > 0 ? expandByNeighbors(base, rings) : base;
  return dedupeCells(cells);
}

// ============================================================
// ④ 目标过滤
// ============================================================

/** 阵营字段兼容 faction / team / role / side，缺省视为空串。 */
function factionOf(u: CombatUnit): string {
  const f = u.faction ?? u.team ?? u.role ?? u.side;
  return f == null ? '' : String(f);
}

/**
 * 目标过滤：自身 / 阵营 / 射程 / 命中格 四重过滤，保持输入顺序。
 * 默认 targetFilter='enemy' —— 呼应「扫射范围分支友军不参与命中」定稿语义，
 * 严禁改回友军参与命中。
 * 复用 hexDistance 做射程判定、getHexKey 做命中格判定。
 */
export function filterTargets(
  units: readonly CombatUnit[],
  options: FilterOptions = {},
): CombatUnit[] {
  const filter: TargetFilter = options.targetFilter ?? 'enemy';
  const caster = options.caster;
  const casterFaction = caster ? factionOf(caster) : '';
  const hitSet = options.hitCells && options.hitCells.length > 0
    ? new Set(options.hitCells.map((c) => getHexKey(c.q, c.r)))
    : null;
  const fields = options.fields ?? null;
  const origin = options.origin ?? (caster ? { q: caster.q, r: caster.r } : null);

  const out: CombatUnit[] = [];
  for (const u of units ?? []) {
    if (!u) continue;
    if (caster && u.id === caster.id) continue;           // 排除施法者自身
    if (u.q == null || u.r == null) continue;             // 忽略无坐标单位
    if (caster) {
      if (filter === 'enemy' && factionOf(u) === casterFaction) continue; // 友军不参与命中
      if (filter === 'ally' && factionOf(u) !== casterFaction) continue;
      // filter === 'all'：不做阵营过滤
    }
    if (fields && origin) {
      const dist = hexDistance(origin.q, origin.r, u.q, u.r);
      const min = fields.minRange ?? 0;
      const max = fields.maxRange ?? Number.POSITIVE_INFINITY;
      if (dist < min || dist > max) continue;
    }
    if (hitSet && !hitSet.has(getHexKey(u.q, u.r))) continue;
    out.push(u);
  }
  return out;
}

// ============================================================
// ⑤ 命中集合
// ============================================================

/**
 * 命中集合统一入口：形状枚举 → 目标过滤，一条链产出预览与结算共用的权威数据。
 * cells 由 enumerateShapeCells 生成（复用 computeAOECells / rotateShadowEast /
 * getHexesInRange / getNeighbors），units 由同一批 cells 经 filterTargets 过滤
 * （复用 hexDistance），因此「预览格集合 ≡ 结算命中集合」逐格相等（D2）。
 * fields.maxRange 存在时附赠 rangeRing（复用 getHexesInRange）供 UI 画射程圈。
 */
export function computeHitCells(input: HitCellsInput): HitResult {
  const cells = enumerateShapeCells(input.targetCoord, input.shape, {
    casterCoord: { q: input.caster.q, r: input.caster.r },
    expandRings: input.expandRings,
  });
  const keys = cells.map((c) => getHexKey(c.q, c.r));
  const units = filterTargets(input.units, {
    caster: input.caster,
    targetFilter: input.targetFilter,
    fields: input.fields,
    hitCells: cells,
  });
  const result: HitResult = { cells, keys, units };
  const maxRange = input.fields?.maxRange;
  if (typeof maxRange === 'number' && Number.isFinite(maxRange)) {
    result.rangeRing = getHexesInRange(
      input.caster.q,
      input.caster.r,
      Math.max(0, Math.floor(maxRange)),
    );
  }
  return result;
}
