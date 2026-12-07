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
 * S1 火力覆盖 B 通用化（任务书 §4 裁定 1/2/3）：新增通用矩形 AoeShape
 * {kind:'rect',width,height}。rect 是纯增量：旧 radius / handDrawn / mapcannon / none
 * 的解析与命中格逐格不变；只有显式 aoe_mode==='rect' 才进入矩形分支，
 * 且宽高非法一律抛错、绝不静默回退成圆形。矩形展开复用 hexMath 的
 * enumerateRectOffsets（不在本模块另写一份中心规则）。
 *
 * 复用清单（全部有显式调用点）：
 *   getSkillRangeFields / resolveSkillCategory  → deriveRangeFields
 *   computeAOECells / rotateShadowEast          → enumerateShapeCells / rotateShadowForDirection
 *   assertRectSize                               → resolveSkillShape（矩形宽高校验）
 *   computeAOECells(rect)                        → enumerateShapeCells（矩形展开由 hexMath.enumerateRectOffsets 承担）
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
  assertRectSize,
  hexDistance,
  getNeighbors,
  getHexesInRange,
  getHexKey,
  assertSectorLength,
  type AoeShape,
  type SkillRangeFields,
} from './hexMath.js';
import type { HexCoord } from './types.js';

// 直接消费本模块的调用方可一并拿到这些类型
export type { AoeShape, SkillRangeFields, HexCoord };
// 扇形与方向量化的实现留在 hexMath（唯一真相源），此处只做转发，
// 免得调用方为了一个方向值再去 import 第二个模块。
export {
  enumerateSectorCells,
  assertSectorLength,
  assertDirectionNumber,
  directionBetween,
} from './hexMath.js';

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
 * enumerateRectOffsets 处理 rect、rotateShadowEast 处理 mapcannon），并对结果
 * 再做一层去重；另以 expandRings 做 BFS 邻接外扩（复用 getNeighbors）补齐既有实现的不足。
 * rect 与其他形状共用同一条枚举链，因此预览 ≡ 结算的口径天然成立。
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
 * enumerateRectOffsets / getHexesInRange / getNeighbors），units 由同一批 cells 经 filterTargets 过滤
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

// ============================================================
// ⑥ 落库技能形状 → 内核形状（S1 第二波第一类：两端共用唯一转换）
// ============================================================
// 契约：设计资料/S1第二波施工任务书-2026-12-03.md §4.1 / §4.2。
// 增补契约：设计资料/S1火力覆盖B通用化施工任务书-2026-12-03.md §4 裁定 1/2/3
//           （通用 rect 形状 / 显式 aoe_mode:'rect' 优先 / mapBounds 对 rect 与 radius 裁剪）。
// 等价基准：skillExecutor.cjs L177–217（_getUniversalFields 落库形状翻译层）
//          + L1153–1175（_executeAreaSkill 的 shapeCells 计算）。
// 硬约束：
//   - 方向一律 1–6 原值，绝不 dir-1（本波 handDrawn 不进内核旋转）；
//   - 绝对格必须复用既有 enumerateShapeCells（→ computeAOECells / getHexesInRange），
//     禁止重写六角数学、禁止复制射程基准表；
//   - 两个函数均为纯函数：同输入恒同输出、不 mutate 入参、无模块级可变状态。
// 注：生产配置中 aoe.center 可能为 null、map_cannon.directions 可能为空数组 []，
//     类型声明按契约保持最小子集，运行时以宽松判空兼容这两种现实形态。
// ============================================================

/** 方向名 → 1–6，与 skillExecutor.cjs:178–180 逐字一致（只读常量） */
const SHAPE_DIR_NAME_MAP: Readonly<Record<string, number>> = Object.freeze({
  right: 1, rightdown: 2, leftdown: 3, left: 4, leftup: 5, rightup: 6,
});

/** 编辑器画布中心：aoe.center 是绝对格，落库需减此值得相对偏移（L214–216） */
const AOE_CANVAS_CENTER: Readonly<HexCoord> = Object.freeze({ q: 9, r: 9 });

/** 落库技能配置的最小形状子集（兼容 cfg 落库结构与 uf 翻译后结构） */
export interface SkillShapeConfig {
  map_cannon?: { directions?: Record<string, Array<[number, number] | { q: number; r: number }>> } | null;
  range?: { mcShapes?: Record<string, Array<[number, number] | { q: number; r: number }>> } | null;
  aoe?: { radius?: number; spread?: number; center?: { q: number; r: number } | [number, number] } | null;
  aoe_radius?: number;
  aoe_mode?: string;
  /** 通用矩形（S1 火力覆盖 B）：仅 aoe_mode==='rect' 时消费；宽高运行时严格校验为 number 正整数 */
  aoe_rect?: { width?: unknown; height?: unknown } | null;
  /** 扇形（扇式候选 A 案）：仅 aoe_mode==='sector' 时消费；length 为沿轴长度，运行时严格校验 */
  aoe_sector?: { length?: unknown } | null;
  aoe_center?: { q: number; r: number } | null;
  aoe_origin?: string;
  [key: string]: unknown;
}

/** 形状解析结果：内核形状 + 形状原点相对施法者的偏移 + 方向原值 + 数据来源 */
export interface ResolvedSkillShape {
  shape: AoeShape;                    // handDrawn / radius / rect / sector（本模块不产出 mapcannon 形状）
  originOffset: HexCoord;             // 形状原点相对施法者的偏移（rect 恒 {0,0}，落点即中心）
  direction: number | null;           // 1–6 原值，绝不 -1
  source: 'map_cannon' | 'range.mcShapes' | 'aoe' | 'rect' | 'sector' | 'none';
}

type StoredOffsetCell = [number, number] | { q: number; r: number };

function isNonEmptyCellList(value: unknown): value is StoredOffsetCell[] {
  return Array.isArray(value) && value.length > 0;
}

/** 逐格把落库 {q,r} / [q,r] 归一为相对偏移 {dq,dr}（与 L187–189 / L197–199 一致） */
function storedCellToRelative(cell: StoredOffsetCell): { dq: number; dr: number } {
  if (Array.isArray(cell)) {
    return { dq: Number(cell[0]) || 0, dr: Number(cell[1]) || 0 };
  }
  const c = cell as { q?: number; r?: number } | null;
  return { dq: Number(c?.q ?? 0) || 0, dr: Number(c?.r ?? 0) || 0 };
}

interface CollectedDirectionShapes {
  byDirection: Map<number, StoredOffsetCell[]>;
  fromDirections: boolean;
  fromNative: boolean;
}

/**
 * 汇总两种数据源到「方向 1–6 → 偏移组」：
 *   ① cfg.map_cannon.directions 的字符串方向名经 DIR_MAP 映射（L183–191）；
 *   ② cfg/uf.range.mcShapes 的数字键直写（L193–202），同键覆盖 ①（与翻译层顺序一致）。
 * 每次新建 Map，不读写模块级状态、不改动入参。
 */
function collectDirectionShapes(
  skill: SkillShapeConfig | null | undefined,
): CollectedDirectionShapes {
  const byDirection = new Map<number, StoredOffsetCell[]>();
  let fromDirections = false;
  let fromNative = false;

  const directions = skill?.map_cannon?.directions;
  if (directions && typeof directions === 'object' && !Array.isArray(directions)) {
    const src = directions as Record<string, unknown>;
    for (const name of Object.keys(SHAPE_DIR_NAME_MAP)) {
      const cells = src[name];
      if (isNonEmptyCellList(cells)) {
        byDirection.set(SHAPE_DIR_NAME_MAP[name], cells);
        fromDirections = true;
      }
    }
  }

  const native = skill?.range?.mcShapes;
  if (native && typeof native === 'object' && !Array.isArray(native)) {
    const src = native as Record<string, unknown>;
    for (const key of Object.keys(src)) {
      const dir = Number(key);
      if (!Number.isInteger(dir)) continue;  // 后端只按 String(fireDir) 取数字键
      const cells = src[key];
      if (isNonEmptyCellList(cells)) {
        byDirection.set(dir, cells);         // 与翻译层一致：native 覆盖同键
        fromNative = true;
      }
    }
  }
  return { byDirection, fromDirections, fromNative };
}

/** 靶心形状原点相对施法者的偏移：cfg 绝对格 / uf 相对偏移两种表示 */
function resolveAoeOriginOffset(
  skill: SkillShapeConfig,
  aoe: SkillShapeConfig['aoe'],
): HexCoord {
  // uf 翻译后：aoe_center 已是相对偏移（L216 的翻译结果），直接采用
  const ufCenter = skill.aoe_center;
  if (ufCenter && typeof ufCenter === 'object') {
    return { q: Number(ufCenter.q) || 0, r: Number(ufCenter.r) || 0 };
  }
  // cfg 落库：aoe.center 是画布绝对格（中心 9,9）→ center − {9,9}
  const center = aoe?.center;
  if (center && typeof center === 'object') {
    const cq = Array.isArray(center)
      ? Number(center[0])
      : Number((center as { q?: number }).q);
    const cr = Array.isArray(center)
      ? Number(center[1])
      : Number((center as { r?: number }).r);
    return {
      q: (Number.isFinite(cq) ? cq : AOE_CANVAS_CENTER.q) - AOE_CANVAS_CENTER.q,
      r: (Number.isFinite(cr) ? cr : AOE_CANVAS_CENTER.r) - AOE_CANVAS_CENTER.r,
    };
  }
  // center 缺省（含生产配置的 null）→ 画布中心 → {0,0}
  return { q: 0, r: 0 };
}

/**
 * 把落库形状配置 + 方向解析成内核 AoeShape；两端共用，禁止各自写一份转换。
 * 优先级（S1 火力覆盖 B 通用化后）：
 *   ⓪ 显式 rect（aoe_mode==='rect'）→ ① 靶心 radius → ② 地图炮 handDrawn → ③ 无形状（§4.2）。
 * ⓪ 是纯增量分支：只有 aoe_mode 字面等于 'rect' 才进入；旧配置（无该字段）
 * 的 radius / handDrawn / none 解析结果逐格不变。
 */
export function resolveSkillShape(
  skill: SkillShapeConfig | null | undefined,
  direction?: number | null,
): ResolvedSkillShape {
  // 方向一律 1–6 原值；缺省仅用于「按正右取形状」，返回值仍记 null，绝不 dir-1
  const shapeDirection: number = direction == null ? 1 : direction;
  const returnedDirection: number | null = direction == null ? null : direction;

  const empty = (): ResolvedSkillShape => ({
    shape: { kind: 'handDrawn', cells: [] },
    originOffset: { q: 0, r: 0 },
    direction: returnedDirection,
    source: 'none',
  });
  if (!skill || typeof skill !== 'object') return empty();

  // ⓪ 显式矩形（任务书 §4 裁定 2）：最高优先级，压过残留的 aoe.radius / aoe_radius /
  // map_cannon.directions / range.mcShapes。aoe_rect 缺失、非对象或宽高非法一律显式抛错，
  // 绝不静默回退成 radius 圆形（红线「不要静默变圆形」）。
  if (skill.aoe_mode === 'rect') {
    const rectCfg = skill.aoe_rect;
    if (!rectCfg || typeof rectCfg !== 'object' || Array.isArray(rectCfg)) {
      throw new TypeError(
        `[combatQuery.resolveSkillShape] aoe_mode='rect' 但 aoe_rect 缺失或不是对象：${String(rectCfg)}`,
      );
    }
    // 严格正整数校验（复用 hexMath 唯一真相源）；非法值抛 RangeError，不吞异常
    const { width, height } = assertRectSize(
      rectCfg.width,
      rectCfg.height,
      'combatQuery.resolveSkillShape',
    );
    return {
      shape: { kind: 'rect', width, height },
      // rect 以「玩家选中的落点」为中心，不读 aoe.center / aoe_center 画布偏移；
      // 调用方把落点坐标作为 originCoord 传入（aoe_origin='target' 契约 §4.1）。
      originOffset: { q: 0, r: 0 },
      direction: returnedDirection,
      source: 'rect',
    };
  }

  // ⓪′ 扇形（《扇式候选对比-2026-12-05》A 案）：与矩形同级，压过残留的 map_cannon /
  //   range.mcShapes / aoe.radius。origin 恒为扇心（施法者，aoe_origin='self'），
  //   方向由调用方按 1–6 原值传入（缺省取 1，与「按正右取形状」的旧契约一致）。
  //   aoe_sector 缺失 / 非对象 / length 非法一律显式抛错，绝不静默回退成圆形或空集。
  if (skill.aoe_mode === 'sector') {
    const secCfg = skill.aoe_sector;
    if (!secCfg || typeof secCfg !== 'object' || Array.isArray(secCfg)) {
      throw new TypeError(
        `[combatQuery.resolveSkillShape] aoe_mode='sector' 但 aoe_sector 缺失或不是对象：${String(secCfg)}`,
      );
    }
    const length = assertSectorLength(secCfg.length, 'combatQuery.resolveSkillShape');
    return {
      shape: { kind: 'sector', length, direction: shapeDirection },
      originOffset: { q: 0, r: 0 },
      direction: returnedDirection,
      source: 'sector',
    };
  }

  const { byDirection, fromDirections, fromNative } = collectDirectionShapes(skill);
  const aoe = skill.aoe && typeof skill.aoe === 'object' ? skill.aoe : null;
  // 与 L203–209 一致：正数 radius/spread 才算靶心；存在地图炮形状时隐式靶心让位
  const aoePositive = aoe
    ? (Number(aoe.radius) > 0 || Number(aoe.spread) > 0)
    : false;
  const aoeRadius = aoePositive
    ? (Number(aoe?.radius) || Number(aoe?.spread) || 0)
    : 0;
  const isRadiusMode = skill.aoe_mode === 'aoe'
    || (!skill.aoe_mode && aoePositive && byDirection.size === 0);

  // ① 靶心（radius）：与 L1164 对 shapeCells 的无条件覆盖等价；旧形状中优先级最高
  //   （显式 aoe_mode==='rect' 已在 ⓪ 提前返回，此处不再有矩形配置）
  if (isRadiusMode) {
    // 半径取 aoe.radius || aoe.spread || aoe_radius；末位 || 1 对齐后端
    // `rad = Number(uf.aoe_radius) || 1`（L1166），保证零半径病态配置也逐格相等
    const radius = aoeRadius || Number(skill.aoe_radius) || 1;
    return {
      shape: { kind: 'radius', radius },
      originOffset: resolveAoeOriginOffset(skill, aoe),
      direction: returnedDirection,
      source: 'aoe',
    };
  }

  // ② 地图炮（handDrawn）：按方向 1–6 原值取该组偏移，以施法者为原点（{0,0}）
  if (fromDirections || fromNative) {
    const cells = (byDirection.get(shapeDirection) ?? []).map(storedCellToRelative);
    return {
      shape: { kind: 'handDrawn', cells },
      originOffset: { q: 0, r: 0 },
      direction: returnedDirection,
      source: fromNative ? 'range.mcShapes' : 'map_cannon',
    };
  }

  // ③ 无形状
  return empty();
}

/**
 * 由「技能 + 方向」直接算出命中格（预览与结算的同一套算法入口）。
 * origin = originCoord + originOffset；cells 复用 enumerateShapeCells；
 * keys = cells.map(getHexKey)。
 * aoe_origin==='target' 时由调用方把主目标坐标作为 originCoord 传入；本函数不读
 *   aoe_origin，originCoord 直接作形状原点（契约 §4.1）。
 * ★ 口径对齐后端：地图炮偏移不裁剪（skillExecutor.cjs L1156–1161 直接叠加 origin），
 *   靶心半径在地图内展开（L1164–1175 隐含裁剪）。S1 火力覆盖 B 裁定 3：
 *   mapBounds 过滤对 radius 与 rect 生效（都按 0<=q<width && 0<=r<height 裁剪）；
 *   handDrawn 仍零裁剪、即使传入 mapBounds 也原样返回，保持第二波既定口径。
 */
export function enumerateSkillHitCells(
  originCoord: HexCoord,               // 施法者坐标；aoe_origin==='target' 时由调用方传主目标坐标（§4.1）
  skill: SkillShapeConfig | null | undefined,
  direction?: number | null,
  expandRings?: number,
  mapBounds?: { width: number; height: number } | null,
): HitResult & { shape: AoeShape; originOffset: HexCoord; direction: number | null; source: string } {
  const resolved = resolveSkillShape(skill, direction);
  const origin: HexCoord = {
    q: originCoord.q + resolved.originOffset.q,
    r: originCoord.r + resolved.originOffset.r,
  };
  let cells = enumerateShapeCells(origin, resolved.shape, {
    casterCoord: originCoord,
    expandRings,
  });
  // radius 与 rect 按 0<=q<width && 0<=r<height 裁剪（对齐后端全地图展开）；
  // handDrawn 偏移由后端直接叠加、不裁剪，此处保持一致，避免边界原点影子少格。
  if (mapBounds && (resolved.shape.kind === 'radius' || resolved.shape.kind === 'rect')) {
    const width = Number(mapBounds.width);
    const height = Number(mapBounds.height);
    cells = cells.filter(
      (c) => c.q >= 0 && c.q < width && c.r >= 0 && c.r < height,
    );
  }
  const keys = cells.map((c) => getHexKey(c.q, c.r));
  return {
    cells,
    keys,
    units: [],
    shape: resolved.shape,
    originOffset: resolved.originOffset,
    direction: resolved.direction,
    source: resolved.source,
  };
}
