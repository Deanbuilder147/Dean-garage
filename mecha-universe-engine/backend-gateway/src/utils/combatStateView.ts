/**
 * 战斗态「视角裁切」唯一实现 —— P0-3
 * ------------------------------------------------------------------
 * 背景：/state 无鉴权且全量下发 units，隐匿单位（unit.stealth === true）形同虚设；
 *       同时 /attack、/stealth、/move 各自拼装 state，口径不一致。
 *
 * 本模块提供**唯一出口** serializeStateForViewer(battle, viewer)：
 *   四个出口（/state、/attack 的 state、/stealth 的 state、/move 移动伏击的 state）
 *   必须全部走它，禁止四处各写一遍。
 *
 * 视角三分（viewer 只由 JWT 推导，绝不从 query/body 取，防伪造）：
 *   god      : 账号 role ∈ {DOMINATOR, REFEREE}（优先读开战瞬间固化的 state_snapshot.roles 快照）
 *              → 全部单位
 *   faction  : 该用户在局内有单位（unit.ownerId === userId）→ 认定为本局某阵营指挥
 *              → 自家阵营的隐匿单位 + 全场非隐匿单位
 *   spectator: 无 token / 不属于本局 → 只拿非隐匿单位
 *
 * 隐匿判定唯一入口 isUnitStealthed(unit)：裁切与破隐共用同一口径。
 * 真实字段：unit.stealth === true（见 combat.ts applySpawnStealth / breakStealth）。
 */

import { createRequire } from 'module';
import { logger } from './logger.js';

export type StateViewerKind = 'god' | 'faction' | 'spectator';

/**
 * 词条库加载器（CJS，延迟 require）。只用于给 skills[] 补派生元数据（action_type/target_filter），
 * 读取失败一律返回 null —— 绝不因词条库不可用而阻断 /state 主链路。
 * 路径口径与 routes/combat.ts 完全一致（backend-gateway/dist/utils 与 dist/routes 同深度）。
 */
let _cfgLoader: { getGlossaryConfig?: () => any } | null | undefined;
function getGlossarySkillsLive(): Record<string, any> | null {
  try {
    if (_cfgLoader === undefined) {
      const req = createRequire(import.meta.url);
      _cfgLoader = req('../../services/combat-service/src/services/combatCore/configLoader.cjs');
    }
    const cfg = _cfgLoader && typeof _cfgLoader.getGlossaryConfig === 'function' ? _cfgLoader.getGlossaryConfig() : null;
    return (cfg && cfg.skills && typeof cfg.skills === 'object') ? cfg.skills : null;
  } catch {
    return null;
  }
}

/**
 * 单个技能「只加不删」派生补全（A · state.skills[] 元数据）：
 *   - key           = 现有 key ?? skill_key ?? name（三级兜底；不覆盖已有值）
 *   - action_type   = 词条库真实字段（仅当原对象缺该字段时补）
 *   - target_filter = 词条库真实字段（仅当原对象缺该字段时补）
 *   - type 及其它字段保持原值，绝不归一化/删除（type 的中文值 近战/远程/自动 仍是真相）
 * targetType 词条侧无直接真相，不臆造；由 action_type + target_filter 表达。
 */
function enrichSkillForView(s: any, skillsMap: Record<string, any> | null): any {
  if (!s || typeof s !== 'object') return s;
  const out: any = { ...s };
  const key = out.key ?? out.skill_key ?? out.name;
  if (out.key == null && key != null) out.key = key;
  if (skillsMap && key != null) {
    const entry = skillsMap[key] || (out.name != null ? skillsMap[out.name] : null) || null;
    if (entry) {
      if (out.action_type == null && entry.action_type != null) out.action_type = entry.action_type;
      if (out.target_filter == null && entry.target_filter != null) out.target_filter = entry.target_filter;
    }
  }
  return out;
}

/** 对 unit.skills[] 批量派生；非数组（如未解析的 JSON 字符串）原样返回，不改变形状。 */
function enrichSkillsForView(skills: any): any {
  if (!Array.isArray(skills)) return skills;
  const map = getGlossarySkillsLive();
  return skills.map((s) => enrichSkillForView(s, map));
}

export interface StateViewer {
  kind: StateViewerKind;
  /** 当前访问者 userId（观众为 null） */
  userId: string | null;
  /** kind === 'faction' 时该访问者指挥的阵营集合（正常情况下只有一个） */
  factions: string[];
}

/** 鉴权载荷最小形状（AuthPayload 结构兼容，避免 utils 依赖 middleware 类型） */
export interface AuthLike {
  userId?: string;
  role?: string;
}

/** 上帝视角角色（与 middleware/auth.ts 的 UserRole 同义，转大写比较） */
const GOD_ROLES = new Set(['DOMINATOR', 'REFEREE']);

/** 单位集合归一：battle.units 可能是 Map 也可能是数组（快照重建后两种都出现过） */
function iterUnits(battle: any): any[] {
  const u = battle?.units;
  if (!u) return [];
  if (typeof u.values === 'function') return Array.from(u.values());
  if (Array.isArray(u)) return u;
  return [];
}

/** 单位 ID 归一（unitId 为引擎主键，id 为历史/前端字段） */
function unitIdOf(unit: any): string {
  return String(unit?.unitId ?? unit?.id ?? '');
}

/**
 * 隐匿判定唯一入口（P0-3 第 4 条）：
 *   真实字段 = unit.stealth === true（由 applySpawnStealth 置真、breakStealth 置假）。
 *   裁切（本模块）与破隐（combat.ts breakStealth/exposeStealthByProximity）共用本函数，
 *   杜绝「一边判 stealthData、一边判 stealth」的口径分叉。
 */
export function isUnitStealthed(unit: any): boolean {
  return !!unit && (unit as any).stealth === true;
}

/**
 * 由 JWT 载荷推导视角。
 * @param battle 战局
 * @param auth   req.auth（无 token 时为 undefined/null → 观众）
 */
export function resolveStateViewer(battle: any, auth?: AuthLike | null): StateViewer {
  const uid = auth?.userId ? String(auth.userId) : '';
  if (!uid) return { kind: 'spectator', userId: null, factions: [] };

  // 账号角色：优先读开战瞬间固化的快照（防中途改 role 越权看全图），缺失时回退实时 token
  const snapRole = battle?.state_snapshot?.roles?.[uid]?.role;
  const role = String(snapRole || auth?.role || '').toUpperCase();
  if (GOD_ROLES.has(role)) return { kind: 'god', userId: uid, factions: [] };

  // 本局阵营指挥：以「局内是否有单位归其所有」为唯一凭据（unit.ownerId）
  const factions = new Set<string>();
  for (const u of iterUnits(battle)) {
    if (u && u.ownerId != null && String(u.ownerId) === uid && u.faction != null) {
      factions.add(String(u.faction));
    }
  }
  if (factions.size === 0) return { kind: 'spectator', userId: uid, factions: [] };
  return { kind: 'faction', userId: uid, factions: [...factions] };
}

/** 该视角能否看见此单位 */
export function viewerCanSeeUnit(viewer: StateViewer, unit: any): boolean {
  if (viewer.kind === 'god') return true;
  if (!isUnitStealthed(unit)) return true;
  // 阵营视角：自家阵营的隐匿单位可见
  return viewer.factions.includes(String(unit?.faction ?? ''));
}

/**
 * 视角自检断言（P0-3 第 5 条）：
 *   观众视角下，响应体里不得出现任何隐匿单位 id；阵营视角下不得出现**他家**隐匿单位 id。
 * 覆盖已知的 id 泄漏面：units 键、pendingSurprise 的 reactors/lockedReactorId/attackerId/defenderId。
 * 生产环境只记错误日志不抛（避免一处泄漏把观战端打成 500），非生产环境直接抛错以便测试即刻暴露。
 */
function assertNoStealthLeak(view: any, viewer: StateViewer, stealthedIds: Set<string>, visibleStealthedIds: Set<string>): void {
  if (viewer.kind === 'god') return; // 上帝视角本就允许看见
  const forbidden = new Set([...stealthedIds].filter((id) => !visibleStealthedIds.has(id)));
  if (forbidden.size === 0) return;

  const leaks: string[] = [];
  for (const id of Object.keys(view.units || {})) {
    if (forbidden.has(id)) leaks.push(`units[${id}]`);
  }
  const s = view.surprise;
  if (s) {
    for (const r of (Array.isArray(s.reactors) ? s.reactors : [])) {
      if (r && forbidden.has(String(r.unitId))) leaks.push(`surprise.reactors[${r.unitId}]`);
    }
    for (const k of ['attackerId', 'defenderId', 'lockedReactorId']) {
      const v = s[k];
      if (v != null && forbidden.has(String(v))) leaks.push(`surprise.${k}=${v}`);
    }
  }
  if (leaks.length === 0) return;

  const msg = `[P0-3 自检] 视角 ${viewer.kind} 泄漏隐匿单位 id：${leaks.join(', ')}`;
  if (process.env.NODE_ENV !== 'production') throw new Error(msg);
  logger.error({ msg });
}

/**
 * 唯一序列化出口：把战局裁切成某视角可见的对外 state。
 *
 * 输出形状与历史 GET /state 响应完全一致（units 为 Record<id, unit>），
 * 以免前端 refreshState 解析路径变化；额外附加 stealthReveals（P0-4.3 破隐事件，供前端读坐标）。
 *
 * @param opts.serializeSurprise 由 combat.ts 注入（剥离 timerId 等不可序列化字段），
 *                               本模块不复制该逻辑，避免两处实现漂移。
 */
export function serializeStateForViewer(
  battle: any,
  viewer: StateViewer,
  opts: { serializeSurprise?: (pend: any) => any; maxReveals?: number } = {},
): any {
  const all = iterUnits(battle);
  const stealthedIds = new Set<string>();
  const visibleStealthedIds = new Set<string>();
  const units: Record<string, any> = {};

  for (const u of all) {
    const id = unitIdOf(u);
    if (isUnitStealthed(u)) {
      stealthedIds.add(id);
      if (viewerCanSeeUnit(viewer, u)) visibleStealthedIds.add(id);
    }
    if (!viewerCanSeeUnit(viewer, u)) continue;

    const copy: any = { ...u };
    // A · skills[] 派生补全（只加不删；可见单位才下发，隐匿裁切不变）
    if (Array.isArray(u.skills)) copy.skills = enrichSkillsForView(u.skills);
    // 展开 Royroy 状态为前端既有顶层字段（与历史 /state 行为一致）
    if (u.royroy) {
      copy.royroy_deployed = u.royroy.deployed;
      copy.royroy_q = u.royroy.q;
      copy.royroy_r = u.royroy.r;
      copy.royroy_status = u.royroy.status;
    }
    units[id] = copy;
  }

  // 奇袭中断状态：非上帝视角必须剔除不可见反应者，否则隐匿单位 id 从 reactors 泄漏
  let surprise: any = null;
  if (battle?.pendingSurprise && typeof opts.serializeSurprise === 'function') {
    const raw = opts.serializeSurprise(battle.pendingSurprise);
    // ★ 必须浅拷贝后再裁剪：serializePending 返回的 reactors 与战局内 pendingSurprise 共享引用，
    //   就地过滤会污染真实战局（观众请求一次就会把反应者从 pendingSurprise 里抹掉）。
    surprise = raw ? { ...raw, reactors: Array.isArray(raw.reactors) ? [...raw.reactors] : [] } : null;
    if (surprise && viewer.kind !== 'god') {
      const visible = new Set(Object.keys(units));
      surprise.reactors = (Array.isArray(surprise.reactors) ? surprise.reactors : [])
        .filter((r: any) => r && visible.has(String(r.unitId)));
      surprise.available_choices = (surprise.reactors as any[])
        .find((r: any) => String(r.unitId) === String(surprise.lockedReactorId))?.available_choices || [];
      if (surprise.lockedReactorId != null && !visible.has(String(surprise.lockedReactorId))) {
        surprise.lockedReactorId = null;
      }
      // 攻守双方 id 同样可能指向隐匿单位（移动伏击的"攻击方"就是移动者本人），一并抹除
      for (const k of ['attackerId', 'defenderId']) {
        if (surprise[k] != null && !visible.has(String(surprise[k]))) surprise[k] = null;
      }
    }
  }

  // 破隐事件（P0-4.3）：只下发可见单位的破隐坐标，避免把隐匿单位的坐标顺带泄出去
  const revealCap = opts.maxReveals ?? 40;
  const reveals = (Array.isArray(battle?.stealthReveals) ? battle.stealthReveals : [])
    .filter((ev: any) => ev && (viewer.kind === 'god' || Object.prototype.hasOwnProperty.call(units, String(ev.unitId))))
    .slice(-revealCap);

  const view: any = {
    id: battle?.id,
    phase: battle?.phase,
    turn: battle?.turn,
    activeUnitId: battle?.activeUnitId,
    units,
    map: battle?.map,
    log: battle?.log,
    // 战报缓冲（combatLog[]）：前端 logStore 统一消费（NewBattleView 读 battleState.combatLog）。
    // P2 修复配套：破隐现在会写一条 combatLog（"某某破隐于 (q,r)"），若不随视图下发，
    // 该战报在轮询 /state 的客户端上永远看不到（commPush 推送链路当前未接线）。
    // 上限 80 条：与 appendCombatLog 的 200 条环形缓冲取尾，控制响应体体积。
    combatLog: Array.isArray(battle?.combatLog) ? battle.combatLog.slice(-80) : [],
    startedAt: battle?.startedAt,
    // 阶段二规则：阵营轮转状态（前端据此高亮当前阵营、门控操作）
    factionTurnOrder: battle?.factionTurnOrder || [],
    factionRoles: battle?.factionRoles || {},
    activeFaction: battle?.activeFaction || '',
    activeFactionIndex: battle?.activeFactionIndex || 0,
    round: battle?.round || 1,
    surprise,
    // ★ P0-4.3：破隐事件流（含坐标），随下一次全量 state 抵达前端
    stealthReveals: reveals,
    // 视角标记：前端可据此决定是否绘制迷雾（观众/阵营视角下隐匿单位已被剔除）
    viewer: { kind: viewer.kind, userId: viewer.userId, factions: viewer.factions },
  };

  assertNoStealthLeak(view, viewer, stealthedIds, visibleStealthedIds);
  return view;
}
