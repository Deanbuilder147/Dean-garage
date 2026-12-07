/**
 * Phase 29-CombatStart — 大一统战斗路由（3006 网关执政）
 *
 * 接管原 mecha-combat:3004 的全部职责：
 * - 战斗创建与初始化
 * - 战前设置（胜利条件/ACE单位/部署池）
 * - 战斗状态 CRUD
 * - 单位行动点管理
 * - 伤害计算管道
 *
 * @module routes/combat
 */

import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validateBody } from '../middleware/validateBody.js';
import { BattlefieldMapContract } from '@mecha/shared-kernel';
import { z } from 'zod';
import { get } from '../db/sqlite.js';
import {
  createBattleUnit,
  createBattleState,
  consumeActionPoint,
  hasActionPoints,
  resetAllActionPoints,
  markStandbyIfDone,
  resolveRole,
  getRoleUnits,
  isUnitAlive,
  TURN_ROLES,
  LEGACY_FACTION_TO_ROLE,
  DEFAULT_ACTION_POINTS,
} from '../battleStateFactory.js';
import { BattlePhase, ReviewStatus, GenerationStatus, UserRole } from '@mecha/shared-kernel';
import {
  saveBattleSnapshot,
  loadBattleSnapshot,
  clearBattleSnapshot,
  fromPlainState,
  reconcileBattle,
} from '../combatSnap.js';
import type { BattleState, BattleUnit, HexCoord, UnitStats } from '@mecha/shared-kernel';
import { getSkillRangeFields, resolveSkillCategory, enumerateSkillHitCells } from '@mecha/shared-kernel';
import { getSkillExecutor, getEffectExecutor, getEquipmentDurabilityManager } from '../combatBridge.js';
import { logger } from '../utils/logger.js';
import { pickUnitId, pickId } from '../utils/combatId.js';
import { sanitizeSkillContext, normalizeAoeDir } from '../utils/skillDto.js';
// ★ P0-3：战斗态视角裁切唯一出口 + 柔性鉴权（/state 无 token 按观众放行，无效 token 仍 401）
import {
  isUnitStealthed,
  resolveStateViewer,
  serializeStateForViewer,
  viewerCanSeeUnit,
} from '../utils/combatStateView.js';
import { authenticateOptional } from '../utils/optionalAuth.js';
import { createRequire } from 'module';

// ★ M04 跨路由断言：/attack 与 /skill 都必须能把前端显式方向 1–6 透传到引擎 context.aoe_dir。
//   两条路由一律经同一个 normalizeAoeDir（1–6 类型校验，非法值 → null 忽略，不崩溃），
//   且在 sanitizeSkillContext 之后显式回填，不再依赖字段展开顺序；
//   context.aoe_dir 亦由 CONTEXT_ALLOWLIST 放行并同样经 1–6 校验（见 utils/skillDto.ts）。
//   下列启动期自检把「1–6 均可透传」固化为可执行断言，防止任一路由日后悄悄退化。
for (const _aoeDirProbe of [1, 2, 3, 4, 5, 6]) {
  if (normalizeAoeDir(_aoeDirProbe) !== _aoeDirProbe || normalizeAoeDir(String(_aoeDirProbe)) !== _aoeDirProbe) {
    throw new Error(`[M04] /attack 与 /skill 的 aoe_dir 1–6 透传断言失败: ${_aoeDirProbe}`);
  }
}

// H1~H7 反应钩子注册表与联防纯函数（F 基础：文件隔离，零侵入主链路）
const nodeRequire = createRequire(import.meta.url);
// ★ 大爆炸 2026-09-22：R 链路行为已原样收口进 HookChain（reactionHooks.cjs 注册 raw handler），
//   fireReaction 改派发到 hookChain.fireRaw；端点结算函数改从 pendingResolvers 导入。
//   生产 3 相位（pre_attack/on_damage_taken/post_damage）仍走 tagProcessor+tagEffectApplier（见 runAttackInternal），
//   其底层同样经 HookChain 委托的生产层，总线已统一。
const hookChain = nodeRequire('../../services/combat-service/src/services/combatCore/hookChain.cjs');
nodeRequire('../../services/combat-service/src/services/combatCore/reactionHooks.cjs'); // 副作用：注册 8 个 R 行为 raw handler
const fireReaction = (trigger: string, ctx: any) => hookChain.fireRaw(trigger, ctx);
const P = nodeRequire('../../services/combat-service/src/services/combatCore/pendingResolvers.cjs');
// ★ 2026-09-22 方案乙补完：编辑器六段树 → tagCompiler → 词条管线的桥接（跳过迁移占位树）
const configTagBridge = nodeRequire('../../services/combat-service/src/services/combatCore/configTagBridge.cjs');
const isCollinearBlockade = P.isCollinearBlockade;
const { resolveDuel, duelCheck } = P;
const { resolveSnatch } = P;
const { resolveCover } = P;
const { pickupAirdrops } = P;
const BuffManager = nodeRequire('../../services/combat-service/src/services/combatCore/buffManager.cjs');
const atomRegistry = nodeRequire('../../services/combat-service/src/services/combatCore/atomRegistry.cjs');
// ★ 激活死层（防双发·统一收口）：标准 tag 处理器。仅用于 pre_attack / on_damage_taken 等
//   与 reactionHandlers 无重叠的相位；它只"决策"不"改值"，需调用方手动应用返回的效果。
const tagProcessor = nodeRequire('../../services/combat-service/src/services/combatCore/tagProcessor.cjs');
// ★ M1：词条效果应用层（把「effect type → 状态变更」集中实现，调用方只声明 mutators）
const tagEffectApplier = nodeRequire('../../services/combat-service/src/services/combatCore/tagEffectApplier.cjs');

// ★ 大爆炸 2026-09-22：M2 迁移开关（TAG_MIGRATION_EXECUTE）退役——tag 侧 execute 为唯一斩杀路径。
//   原"环境开关二选一"（tag 管线 vs 旧 post_melee_damage 派发）双路径已无必要：tag 斩杀经
//   2026-09-22 审计修复（op 翻译丢单位实参 + markResult 补齐）后语义完整且有测试覆盖。
//   仍保留 tagId 白名单：post_damage 同相位还挂有 plunder（PENDING），一并放行会与
//   on_damage_dealt 的 steal（raw handler）双发——plunder 迁移完成前继续排除。
const POST_DAMAGE_TAG_ALLOWLIST = new Set<string>(['execute']);

// ── Phase B：事件总线归一 ──────────────────────────────────────
// 网关层面"官方点火清单"。任何 register(trigger) 不在该清单内 → 启动自检告警（死代码旁路防护）。
// 新增接线点时务必同步登记到此清单，否则自检会告警。
const GATEWAY_KNOWN_TRIGGERS = [
  'on_attacked', 'on_attack_start', 'on_target_selected', 'on_damage_dealt',
  'on_kill', 'on_round_start',
  // ── RESERVED 预留埋点（Phase 8 清单收口核查）：以下 trigger 已登记于清单，
  //    但当前 combat.ts 无 fireReaction 点火点、reactionHandlers 也无 register。
  //    保留以允许未来接线时通过自检；请勿误读为「已接通」。
  'on_counterattack', 'on_reaction', 'on_after_skill_resolve', 'on_phase',
  'on_move', 'on_faction_skill', 'on_visibility_changed',
  'on_move_path', 'on_item_pickup', 'on_turn_end', 'pre_damage_apply',
  'on_action_order_changed', 'on_unit_turn_start', 'post_melee_damage', 'on_ally_attacked',
  'on_battle_start', // ★ Phase 7.3：补登 combat.ts 第3171行点火点，消除自检「不在点火清单」误告警
];
// ★ 大爆炸 2026-09-22：统一收口到 HookChain。装载注册表词条 + 注册 reactionHooks 的 raw handler，
// 启动时打印总线摘要（替代原 reactionHandlers 自检）。后续 /attack 运行时 ensureTagConfigFresh 也会再装载一次。
hookChain.loadFromRegistry();
if (process.env.COMBAT_REACTION_DEBUG === '1') {
  const sum = hookChain.getSummary().filter((s: any) => s.count > 0);
  const total = sum.reduce((a: number, s: any) => a + s.count, 0);
  console.log(`[combat.ts] HookChain 总线自检：已装载 ${total} 个处理器，覆盖 ${sum.length} 个相位`);
}
const { evaluateVictory } = nodeRequire('../../services/combat-service/src/services/combatCore/victoryChecker.cjs');
const { getHexKey } = nodeRequire('../../services/combat-service/src/services/combatCore/hexKey.cjs');
const DiceService = nodeRequire('../../services/combat-service/src/services/combatCore/diceService.cjs');
// ★ Week3：每战局掷骰 nonce 计数器（确定性种子第三步），保证同战局不同攻击步骤的掷骰序列可复现且互不串扰。
const _battleDiceNonce = new Map<string, number>();
const { getGlossaryConfig, saveGlossaryConfig, checkCost, consumeCost } = nodeRequire('../../services/combat-service/src/services/combatCore/configLoader.cjs');

// ★ 词条配置化（2026-09-21）：把编辑器（存储A）里配置的词条定义 / 声明式 check 装载进标准 tag 链路，
//   使策划新建词条**无需后端改码**即可参与触发与结算（方案乙）。
//   tags   : { [id]: { name, trigger:{phase}, conditions:{required:[{check,value|ref,operator}]},
//                      effects:[{ op:'addDamage'|'setDamage'|'kill'|..., value|args }],
//                      params:{ priority, requires_ownership, owner, legacy_skill_key, extra_phases } } }
//   checks : { [checkName]: { path: 'target.currentStats.hp' } }   ← 新增 check 免写解析器
function loadTagConfigFromGlossary(): void {
  try {
    const cfg = (typeof getGlossaryConfig === 'function' ? getGlossaryConfig() : null) || {};
    const reg = tagProcessor.registry;
    if (cfg.tags && typeof cfg.tags === 'object' && reg && typeof reg.loadFromConfig === 'function') {
      const r = reg.loadFromConfig(cfg.tags);
      console.log(`[TagConfig] 配置化词条装载 ${r.loaded} 个` + (r.errors && r.errors.length ? `，跳过的非法定义：${JSON.stringify(r.errors)}` : ''));
    }
    // ★ 2026-09-22 方案乙补完：编辑器六段树（cfg.skills[].tree）→ tagCompiler → 词条管线。
    //   迁移占位树 / 无树 / 编译失败一律跳过并记录（绝不静默）；真实树编译装载（配置优先覆盖内置）。
    //   编译产物 requires_ownership=true 且不桥接 legacy_skill_key——仅对显式装配（equipped_tags）
    //   的单位生效，杜绝与技能链（skillExecutor）及 R 链 raw handler 双发。
    if (cfg.skills && typeof cfg.skills === 'object' && reg && typeof reg.loadFromConfig === 'function') {
      const bridge = configTagBridge.compileConfigSkillsToTags(cfg.skills, { builtinIds: Object.keys(reg.builtin || {}) });
      if (bridge.compiled.length) {
        const r = reg.loadFromConfig(bridge.tags);
        console.log(`[TagConfig] 六段树编译装载 ${r.loaded} 个（${bridge.compiled.join(',')}）`);
      }
      if (bridge.skipped.length) console.log(`[TagConfig] 六段树跳过 ${bridge.skipped.length} 个：${bridge.skipped.join(' | ')}`);
      if (bridge.warnings.length) console.warn(`[TagConfig] 六段树告警：${bridge.warnings.join(' | ')}`);
      // ★ T-04a：把「设计如此」与「待迁移/真问题」分开输出，避免 43 条全被误读为错误。
      if (bridge.notices && bridge.notices.length) {
        console.log(`[TagConfig] 设计如此（不注册相位词条）${bridge.notices.length} 条：${bridge.notices.map((n: any) => `${n.key}=${n.reason}`).join(' | ')}`);
      }
      if (bridge.errors && bridge.errors.length) {
        console.warn(`[TagConfig] 待迁移/真问题 ${bridge.errors.length} 条（占位树/无有效六段树，详见 failures）`);
      }
    }
    if (cfg.checks && typeof cfg.checks === 'object') {
      const n = tagProcessor.setDeclaredChecks(cfg.checks);
      if (n) console.log(`[TagConfig] 声明式 check 装载 ${n} 个`);
    }
  } catch (err: any) {
    console.warn('[TagConfig] 装载失败（忽略，回退内置词条）:', err && err.message);
  }
}
let __tagConfigLoadedAt = 0;
/** 热装载：节流 10s，使编辑器保存后无需重启网关即可生效 */
function ensureTagConfigFresh(): void {
  const now = Date.now();
  if (now - __tagConfigLoadedAt < 10000) return;
  __tagConfigLoadedAt = now;
  loadTagConfigFromGlossary();
  // ★ 大爆炸 2026-09-22：配置词条装载后同步进 HookChain 总线（幂等，保留 raw handler）
  hookChain.loadFromRegistry();
}
loadTagConfigFromGlossary();
import { pushBattleState } from '../services/commPush.js';
import { applySizeConfigOverride, snapshotSizeConfig, applySizeHp } from '../unitSize.js';

// ============================================
// 战局获取统一入口（第3步：路由重构 / 重启重hydration）
// 内存优先 → 内存缺失但 DB 有 in_progress 快照则重建回内存 → 否则 null。
// 调用点只需把 `requireBattle(battleId)` 换成 `requireBattle(battleId)`，
// 保留原有 `if (!battle) { 404 }` 块即可，rehydrate 逻辑内聚于此。
// 同步（与 combatSnap 防呆纪律一致，避免 44 处遗留悬空 Promise）。
// ============================================
function requireBattle(battleId: string): any | null {
  // 1) 内存优先（用裸 Map.get，避免与下方 rehydrate 形成递归）
  const mem = battleStore.get(battleId);
  if (mem) return mem;
  // 2) 内存缺失 → 尝试从 DB 快照重建（解决服务重启后幽灵 404）
  try {
    const plain = loadBattleSnapshot(battleId);
    if (plain) {
      const rebuilt = fromPlainState(plain);
      reconcileBattle(rebuilt); // 隐患一加固：清算超时僵尸 pendingSurprise
      battleStore.set(battleId, rebuilt); // 写回内存，后续调用直接命中
      logger.info({ msg: `[requireBattle] 从 DB 快照重建战局 ${ battleId } units= ${ rebuilt.units?.size ?? 0 }` });
      return rebuilt;
    }
  } catch (e: any) {
    logger.error({ msg: `[requireBattle] rehydrate 失败 ${ battleId } ${ e?.message || e }` });
  }
  return null;
}

// ============================================
// 内存战局快照回滚脚手架（重构方案 1.3 Step A — 第一道可逆闸门）
// 作用：为「读改写回」类脆弱操作提供异常状态下的顶层引用替换还原，
//       彻底杜绝隐性战局数据损坏（半更新态）。
// 边界：battle 必须是纯数据（实测含 units:Map，structuredClone 支持 Map；
//       BattleUnit 经 toExecutorUnit 验证为纯数据）。回滚用 Object.assign
//       顶层替换，确保 Map 引用也一并还原，不可用逐字段 merge。
// 注意：仅覆盖【内存战局】；元数据(房间/部署池)落盘仍走 sql.js 手动事务。
// ============================================
function withBattleRollback<T>(battle: any, fn: () => T): T {
  const snap = structuredClone(battle); // 操作前深拷贝快照（须先验证 battle 纯净度）
  try {
    return fn();
  } catch (e: any) {
    Object.assign(battle, snap);        // 顶层引用替换，Map 等结构一并还原
    logger.error({ msg: '[withBattleRollback] 战局写回回滚', battleId: battle?.id, err: e?.message || e });
    throw e;
  }
}

// ============================================
// 阵营角色轮转管理（阶段二规则）
// 轮转以「角色」(attack/defense/ambush) 为单位，不以势力(earth/balon/maxion)为依据。
// 旧战局( factionTurnOrder 仍是势力键 ) 或缺少 factionRoles 时，运行时迁移。
// ============================================
/**
 * 依据「实际已部署单位」重建 factionRoles（faction→role），使其与战局完全一致。
 * 权威数据源：battle.factionRolesConfig（来自 room.rules.factionRoles，结构 role→[factions]）。
 * 规则（优先级）：
 *   1) 房间配置 factionRolesConfig：配置里覆盖到的已部署阵营 → 对应角色（唯一权威，绝不反向覆盖）；
 *   2) 遗留映射 LEGACY_FACTION_TO_ROLE（仅作未覆盖阵营的兜底，不覆盖配置）；
 *   3) 其余未分配阵营 → 按优先级(attack/defense/ambush)填入尚无人占用的角色。
 * 这样 GM 在整备室配置的“阵营↔角色”映射在开战后始终生效，且不再被硬编码 earth/maxion/balon 覆盖。
 */
function reconcileFactionRoles(battle: BattleState): void {
  const order = (battle.factionTurnOrder || []).filter((r: string) => TURN_ROLES.includes(r as typeof TURN_ROLES[number]));
  const deployed = new Set<string>();
  if (battle.units && typeof (battle.units as any).values === 'function') {
    for (const u of (battle.units as any).values()) {
      if (u && u.faction != null) deployed.add(String(u.faction));
    }
  }
  const fr: Record<string, string> = {};
  const roleHasFaction: Record<string, boolean> = {};

  // 1) 权威：房间配置的 factionRoles（role→[factions]），整备室一路透传而来
  const cfg = ((battle as any).factionRolesConfig && typeof (battle as any).factionRolesConfig === 'object')
    ? (battle as any).factionRolesConfig
    : {};
  for (const [role, factions] of Object.entries(cfg)) {
    if (!order.includes(role as typeof TURN_ROLES[number])) continue;
    const fa = Array.isArray(factions) ? factions : [factions];
    for (const f of fa) {
      const fs = String(f);
      if (deployed.has(fs) && !fr[fs]) {
        fr[fs] = role;
        roleHasFaction[role] = true;
      }
    }
  }
  // 2) 遗留映射（仅兜底，绝不覆盖配置已分配的阵营）
  for (const f of deployed) {
    if (fr[f]) continue;
    const legacy = LEGACY_FACTION_TO_ROLE[f as keyof typeof LEGACY_FACTION_TO_ROLE];
    if (legacy && order.includes(legacy) && !roleHasFaction[legacy]) {
      fr[f] = legacy;
      roleHasFaction[legacy] = true;
    }
  }
  // 3) 剩余未分配阵营 → 尚无人占用的角色（按优先级）
  const priority = ['attack', 'defense', 'ambush'] as const;
  for (const f of deployed) {
    if (fr[f]) continue;
    const target = priority.find(r => order.includes(r) && !roleHasFaction[r]);
    fr[f] = target || 'attack';
    roleHasFaction[fr[f]] = true;
  }
  battle.factionRoles = fr;
}

function ensureTurnModel(battle: BattleState): void {
  // 归一化 factionTurnOrder 仅保留合法角色
  const order = (battle.factionTurnOrder || []).filter((r: string) => TURN_ROLES.includes(r as typeof TURN_ROLES[number]));
  if (order.length) battle.factionTurnOrder = order;
  else battle.factionTurnOrder = [...TURN_ROLES];
  // 始终根据实际部署重建 factionRoles（修复空 {} / 漏传 / 角色错位）
  reconcileFactionRoles(battle);
  if (battle.activeFactionIndex == null) battle.activeFactionIndex = 0;
  // 确保 activeFaction 合法（旧势力键或越界则拉回首位）
  if (!battle.factionTurnOrder.includes(battle.activeFaction as typeof TURN_ROLES[number])) {
    battle.activeFaction = battle.factionTurnOrder[0] || 'attack';
  }
  // 同步 activeFactionIndex 到新 order
  const ni = battle.factionTurnOrder.indexOf(battle.activeFaction as typeof TURN_ROLES[number]);
  if (ni >= 0) battle.activeFactionIndex = ni;
}

/** 新一轮副作用：统一重置 AP（已在 advanceTurn 内完成）+ 空投生成与拾取结算 */
function applyNewRoundEffects(battle: BattleState): void {
  try {
    fireReaction('on_round_start', { battleState: battle, round: battle.round, log: () => {}, broadcast: () => {} });
    if (Array.isArray(battle.units)) {
      for (const u of battle.units) {
        fireReaction('on_item_pickup', { battleState: battle, unit: u });
        // ★ 补点火 2026-09-22：on_airdrop_receive（获得空投瞬间）——此前 lucky 词条注册于此相位却无点火，永久休眠。
        //   pickupAirdrops 成功（返回 1）时点火；当前无 raw handler，fireRaw 返回 null，仅预留挂接。
        if (pickupAirdrops(battle, u as any) > 0) {
          fireReaction('on_airdrop_receive', { battleState: battle, caster: u, target: u, unit: u, round: battle.round });
        }
      }
    } else if (battle.units && typeof (battle.units as any).forEach === 'function') {
      (battle.units as any).forEach((u: any) => {
        fireReaction('on_item_pickup', { battleState: battle, unit: u });
        if (pickupAirdrops(battle, u) > 0) {
          fireReaction('on_airdrop_receive', { battleState: battle, caster: u, target: u, unit: u, round: battle.round });
        }
      });
    }
  } catch (e) { logger.error({ msg: `[airdrop/H4] ${ JSON.stringify((e as any)?.message) }` }); }
  // 清除上一轮遗留的「防御姿态」减伤（持续到该单位下个自己的回合开始 = 新一轮时点）
  try {
    const unitsArr = Array.isArray(battle.units) ? battle.units : (battle.units && typeof (battle.units as any).forEach === 'function' ? Array.from((battle.units as any).values()) : []);
    for (const u of unitsArr) {
      if (u && Array.isArray(u.statusEffects)) {
        u.statusEffects = u.statusEffects.filter((s: any) => s.source !== 'defend_action');
      }
    }
  } catch (e2) { logger.error({ msg: `[defend/clear] ${ JSON.stringify((e2 as any)?.message) }` }); }
}

/**
 * 推进到下一个「有存活棋子」的角色；跨过末尾则进入新一轮（重置行动点）。
 *
 * ★ P0-5（2026-12 修正）：欠债的消费**收敛进本函数**——推进完就立刻按单位清算
 *   （见 skipDebtTurns）。历史上只有 /end-turn 一个消费点，AI 阵营推进（runAiTurn）
 *   与全员待机自动推进（maybeAutoAdvance）两条路径都不消费，nextTurnSkip 会一直残留。
 *   现在三条路径共用同一出口，不再各自漏接。
 */
function advanceTurn(battle: BattleState): { isNewRound: boolean; skippedUnits: string[] } {
  const order = (battle.factionTurnOrder && battle.factionTurnOrder.length)
    ? battle.factionTurnOrder
    : ([...TURN_ROLES] as string[]);
  const n = order.length;
  const startIdx = battle.activeFactionIndex || 0;
  let isNewRound = false;
  for (let step = 1; step <= n; step++) {
    const nextIdx = (startIdx + step) % n;
    if (startIdx + step >= n) isNewRound = true; // 越过末尾回到起点 = 新一轮
    const role = order[nextIdx];
    if (getRoleUnits(battle, role).length > 0) {
      if (isNewRound) {
        battle.round += 1;
        resetAllActionPoints(battle);
      }
      battle.activeFactionIndex = nextIdx;
      battle.activeFaction = role;
      battle.turn = (battle.turn || 0) + 1;
      for (const u of getRoleUnits(battle, role)) {
        (u as unknown as { standby?: boolean }).standby = false;
        // 上一轮「欠债跳过」标记随新回合作废（本回合是否有债见下方 skipDebtTurns 重新判定）
        (u as unknown as { debtSkipActive?: boolean }).debtSkipActive = false;
      }
      // 结算本单位回合的奇袭代价（按单位跳过，见 skipDebtTurns 注释）
      const debt = skipDebtTurns(battle);
      return { isNewRound, skippedUnits: debt.skippedUnits };
    }
  }
  return { isNewRound: false, skippedUnits: [] };
}

/**
 * ★ P0-5 奇袭代价「跳过**该单位**自己的下回合」的消费实现（按单位跳过）。
 *
 * 语义（2026-12 修正，team-lead 裁定）：旧实现是「阵营内任一单位欠债 → **整个阵营**被跳过」，
 *   同阵营无辜单位的回合会被一起吞掉，与词条设计 §10.2「跳过自己的下个回合」不符。
 *   新口径只剥夺**欠债单位自身**的本轮行动权：
 *     ① action_points 全清零 → /move（NO_MOVE_AP）、/attack（NO_ATTACK_AP）的 AP 门控自然拦下；
 *     ② standby = true → 同阵营其他单位照常行动，全员待机时 maybeAutoAdvance 照常跳轮；
 *     ③ debtSkipActive = true → AI 路径用 force+skipConsume 绕过 AP 门控，必须显式认这个标记
 *        （见 runAiTurn 的循环头）。
 *   本函数不再推进回合（旧实现会 advanceTurn，导致 skip 与 advance 纠缠）；
 *   它由 advanceTurn 在切换到新阵营后统一调用，/end-turn、runAiTurn、maybeAutoAdvance 三条
 *   路径因此共用同一消费点。
 */
function skipDebtTurns(battle: BattleState): { skippedUnits: string[] } {
  const skippedUnits: string[] = [];
  const role = battle.activeFaction;
  if (!role) return { skippedUnits };
  for (const u of getRoleUnits(battle, role) as any[]) {
    if ((u as any).nextTurnSkip !== true) continue;
    // ① 只跳过欠债单位自己：**全部**行动点清零（MOVE/ATTACK/DEFEND，保留键形状，
    //    不新增字段）—— 只清 MOVE/ATTACK 会留下 DEFEND，等于"还能防御"，不算跳过整个回合。
    const ap: Record<string, number> = { ...(u.action_points || {}) };
    for (const k of Object.keys(ap)) ap[k] = 0;
    u.action_points = ap; // AP-WRITE:debt-zero 奇袭代价：整回合跳过（清零，不增补）
    // ② 标记待机，使「同阵营全员欠债」时自动跳轮通道仍然生效
    (u as any).standby = true;
    // ③ AI 路径（force + skipConsume 绕过 AP）唯一能识别的跳过标记
    (u as any).debtSkipActive = true;
    (u as any).nextTurnSkip = false;          // 一次性：消费即清
    (u as any).surpriseDebtLock = false;      // 回合被跳过后解锁，允许下次再响应奇袭
    (u as any).nextTurnMovePenalty = 0;       // 红骰惩罚随本回合一起作废
    skippedUnits.push(String((u as any).unitId ?? (u as any).id ?? ''));
  }
  if (skippedUnits.length > 0) {
    appendCombatLog(battle, {
      type: 'surprise_debt_skip',
      units: skippedUnits,
      faction: String(role),
      message: `奇袭代价：${skippedUnits.length} 个单位跳过本回合行动`,
    });
  }
  return { skippedUnits };
}

/**
 * Phase 6：服务端驱动的 AI 回合。
 *
 * 遍历指定角色下所有有行动点的存活单位，对每个单位循环行动直到无法再动：
 *  - 若射程内有存活敌方 → 复用 runAttackInternal 执行攻击（force 绕过回合/AP 门控）
 *  - 否则用 tsFindPath 走向最近敌方的射程内格
 * 每一步都记录进 battle.aiActions 并通过 battleStore.set 推送全量快照，
 * 客户端据此平滑补间位移与播放受击飘字，而非瞬移/瞬砍。
 *
 * 该函数被 end-turn 在切到 AI 角色后异步触发（不阻塞 HTTP 响应）。
 */
/**
 * ★ Phase 7.1 AI 技能策略优选
 * 从单位的 attack 类技能中，依据【射程覆盖 / AOE 覆盖 / 预估伤害】给每个候选打分，
 * 返回最优技能（含 key/skill_key）。若无任何 attack 技能则兜底取 skills[0]。
 * @param battle 战局（用于统计 AOE 覆盖的敌方数量）
 * @param unit  AI 行动单位
 * @param nearest 当前锁定的最近敌方
 */
function aiPickAttackSkill(battle: any, unit: any, nearest: any): any {
  const skills = Array.isArray(unit.skills) ? unit.skills : [];
  const atkSkills = skills.filter(
    (s: any) => s && (s.attack_type === 'attack' || s.action_type === 'attack' || s.category === 'attack'),
  );
  const pool = atkSkills.length > 0 ? atkSkills : skills;
  if (pool.length === 0) return null;
  if (pool.length === 1) {
    const s = pool[0];
    return { key: s.key || s.skill_key || s.id, skill: s };
  }
  const nearestPos = nearest?.position || { q: 0, r: 0 };
  let best: any = null;
  let bestScore = -Infinity;
  for (const s of pool) {
    let score = 0;
    // 1) 射程覆盖：能命中最近敌 → +2
    const rf = getSkillRangeFields(s);
    const maxR = rf?.maxRange ?? (s.cast_range ?? unit.range ?? 1);
    const minR = rf?.minRange ?? 1;
    const dToNearest = hexDist(unit.position, nearestPos);
    if (dToNearest >= minR && dToNearest <= maxR) score += 2;
    // 2) AOE 覆盖：技能带 aoe/area 且能波及 ≥2 敌 → +3
    const aoeR = (s.aoe ?? s.area ?? s.radius ?? 0);
    if (aoeR > 0) {
      const selfRole = resolveRole(battle.factionRoles || {}, unit.faction);
      const extra = Array.from(battle.units.values()).filter(
        (e: any) => isUnitAlive(e)
          && resolveRole(battle.factionRoles || {}, e.faction) !== selfRole
          && hexDist(nearestPos, e.position) <= aoeR,
      ).length;
      if (extra >= 2) score += 3;
    }
    // 3) 预估伤害：粗略取 power/base_damage/effects 中的最大值，加权 +dmg/10
    const dmg = Math.max(
      Number(s.power) || 0,
      Number(s.base_damage) || 0,
      ...(Array.isArray(s.effects) ? s.effects.map((ef: any) => Number(ef?.value) || 0) : [0]),
    );
    score += dmg / 10;
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return best ? { key: best.key || best.skill_key || best.id, skill: best } : null;
}

async function runAiTurn(battle: BattleState, role: string, depth: number = 0): Promise<void> {
  try {
    // 防御：全 AI 战局或异常时限制连续 AI 推进行数（避免死循环）
    if (depth > 40) { logger.warn({ msg: '[ai/turn] 超出最大 AI 推进深度，中止' }); return; }
    // 清空上一轮 AI 增量，本次重新累积
    battle.aiActions = [];
    const units = getRoleUnits(battle, role).filter((u: any) => isUnitAlive(u));
    for (const unit of units) {
      if (!isUnitAlive(unit)) continue;
      // ★ P0-5：欠债单位本回合被跳过（AI 用 force+skipConsume 绕过 AP 门控，必须显式认标记）
      if ((unit as any).debtSkipActive === true) continue;
      let acted = true;
      let guard = 0;
      while (acted && guard < 4) {
        guard++;
        acted = false;
        // 找最近存活敌方（角色键 ≠ 自身角色）
        const enemies = Array.from(battle.units.values()).filter(
          (e: any) => isUnitAlive(e) && resolveRole(battle.factionRoles || {}, e.faction) !== role,
        );
        if (enemies.length === 0) break;
        let nearest: any = null;
        let best = Infinity;
        for (const e of enemies) {
          const d = hexDist(unit.position, e.position);
          if (d < best) { best = d; nearest = e; }
        }
        if (!nearest) break;
        const range = (unit as any).range ?? (unit as any).currentStats?.range ?? 1;
        if (best <= range) {
          // 攻击：★ Phase 7.1 AI 策略优选技能（射程/AOE/伤害）
          const pick = aiPickAttackSkill(battle, unit, nearest);
          const skillKey = pick?.key
            || (Array.isArray((unit as any).skills) && (unit as any).skills[0]
              && ((unit as any).skills[0].key || (unit as any).skills[0].id));
          const from = { q: unit.position.q, r: unit.position.r };
          const res = await runAttackInternal(battle, {
            attackerId: (unit as any).unitId,
            targetId: (nearest as any).unitId,
            skillKey,
            force: true,
            skipConsume: true,
          });
          battle.aiActions = battle.aiActions || [];
          const cr = res?.result || {};
          battle.aiActions.push({
            type: 'attack',
            unitId: (unit as any).unitId,
            from,
            targetId: (nearest as any).unitId,
            skillKey,
            combat_result: {
              ...cr,
              killed: !!cr.killed,
              killed_targets: Array.isArray(cr.killedTargets) ? cr.killedTargets : [],
              // 阶段 6：机动/姿态数据透传（与 /attack 响应一致，读 damagePipe.stages）
              mobility_diff: (cr && cr.stages) ? (cr.stages.mobility_diff ?? 0) : 0,
              sniper_mobility_reduction: (cr && cr.stages) ? (cr.stages.sniper_mobility_reduction ?? 0) : 0,
              height_bonus: (cr && cr.stages) ? (cr.stages.height_bonus ?? 0) : 0,
              attacker_stance: ((unit as any).stance) ? String((unit as any).stance) : null,
              defender_stance: ((nearest as any).stance) ? String((nearest as any).stance) : null,
            },
          });
          battleStore.set(battle.id, battle);
          acted = true;
        } else {
          // 移动：寻路到最近敌射程内（路径上限 = range+2 搜索半径）
          const path = tsFindPath(battle, unit.position, nearest.position, Number(range) + 2);
          if (path && path.length > 1) {
            const steps = Math.max(1, (unit as any).moveRange || (unit as any).mobility || 3);
            const idx = Math.min(steps, path.length - 1);
            const target = path[idx] || path[path.length - 1];
            const from = { q: unit.position.q, r: unit.position.r };
            unit.position = { q: target.q, r: target.r };
            (unit as any).q = target.q;
            (unit as any).r = target.r;
            battle.aiActions = battle.aiActions || [];
            battle.aiActions.push({
              type: 'move',
              unitId: (unit as any).unitId,
              from,
              to: { q: target.q, r: target.r },
            });
            battleStore.set(battle.id, battle);
            acted = true;
          } else {
            break;
          }
        }
      }
    }
    // AI 本角色行动完毕：推进到下一角色（可能跨入新一轮）
    const adv2 = advanceTurn(battle);
    if (adv2.isNewRound) applyNewRoundEffects(battle);
    const v2 = evaluateVictory(battle);
    if (v2.victory) {
      (battle as any).status = 'finished';
      try { clearBattleSnapshot(battle.id); } catch { /* ignore */ }
    }
    battle.aiActions = battle.aiActions || [];
    battle.aiActions.push({ type: 'end_turn', unitId: '' });
    battleStore.set(battle.id, battle);
    // 若下一角色仍是 AI 控制，链式触发其回合；否则停手交由玩家/客户端接手
    if (!v2.victory && Array.isArray(battle.aiRoles) && battle.aiRoles.includes(battle.activeFaction)) {
      await runAiTurn(battle, battle.activeFaction, depth + 1);
    }
  } catch (e) {
    logger.error({ msg: `[ai/turn] ${ (e as any)?.message }` });
  }
}

/**
 * 被动调度器：在单位每次"开始行动"时调用。
 * 遍历该单位所有 action_type==='passive' 的技能，校验 trigger.type 与 trigger.condition，
 * 条件满足且本回合未触发过，则将技能的 effects 转写为运行时 statusEffect 写入单位，
 * 并产出战报日志（供前端透传"XX 被动自动触发"）。
 *
 * 触发模型（与 shared-kernel TriggerContract 对齐）：
 *  - trigger.type 须为 'on_turn_start' 或省略（行动时触发）。其它时机（on_damage_taken 等）此处不处理。
 *  - trigger.condition（可选）：
 *      hp_below_pct            当前 HP/MaxHP*100 < 该值
 *      distance_less_than      与最近敌方六角距离 ≤ 该值
 *      distance_greater_than   与最近敌方六角距离 ≥ 该值
 *    所有给定的阈值条件需同时满足。
 */
function evaluatePassives(unit: any, battle: any): any[] {
  const logs: any[] = [];
  if (!unit || !battle) return logs;
  const selfRole = resolveRole(battle.factionRoles, unit.faction);
  const skills = Array.isArray(unit.skills) ? unit.skills : (safeParseValue(unit.skills) || []);
  const passives = skills.filter(
    (s: any) => s && (s.action_type === 'passive' || s.trigger?.type === 'on_turn_start'),
  );
  if (passives.length === 0) return logs;

  // 本回合去重：避免一次行动多次结算时重复叠加同一被动
  const fired = (unit as any)._passiveFired ?? {};
  if (fired.round !== battle.round) {
    (unit as any)._passiveFired = { round: battle.round, keys: new Set<string>() };
  }
  const firedKeys = (unit as any)._passiveFired.keys as Set<string>;

  // 最近敌方距离
  let nearestEnemyDist = Infinity;
  for (const e of battle.units.values()) {
    if (!e || e === unit) continue;
    if ((e.currentStats?.hp ?? 0) <= 0) continue;
    if (resolveRole(battle.factionRoles, e.faction) === selfRole) continue; // 仅敌方
    if (!unit.position || !e.position) continue;
    const d = hexDist(unit.position, e.position);
    if (d < nearestEnemyDist) nearestEnemyDist = d;
  }

  for (const skill of passives) {
    const skillKey = skill.key || skill.skill_key || skill.id || skill.name;
    if (firedKeys.has(String(skillKey))) continue; // 本回合已触发
    const trig = skill.trigger || {};
    if (trig.type && trig.type !== 'on_turn_start' && trig.type !== 'unconditional') continue;

    const cond = trig.condition || {};
    let ok = true;
    if (typeof cond.hp_below_pct === 'number') {
      const maxHp = unit.currentStats?.maxHp ?? unit.maxHp ?? 0;
      const hp = unit.currentStats?.hp ?? unit.hp ?? 0;
      const pct = maxHp > 0 ? (hp / maxHp) * 100 : 100;
      if (!(pct < cond.hp_below_pct)) ok = false;
    }
    if (ok && typeof cond.distance_less_than === 'number') {
      if (!(nearestEnemyDist <= cond.distance_less_than)) ok = false;
    }
    if (ok && typeof cond.distance_greater_than === 'number') {
      if (!(nearestEnemyDist >= cond.distance_greater_than)) ok = false;
    }
    if (!ok) continue;

    // 条件满足：把 effects 转写为运行时 statusEffect
    const effects = Array.isArray(skill.effects) ? skill.effects : [];
    for (const eff of effects) {
      if (!eff) continue;
      const fx = {
        label: skill.name || skill.name || skillKey,
        key: String(skillKey),
        source: String(skillKey),
        trigger: { type: 'unconditional', attack_type: eff.type, damage_kind: eff.damage_kind },
        applies_on: eff.applies_on || 'defense',
        consumption: eff.consumption || { mode: 'duration', value: eff.consumption?.value ?? 1 },
        mode: eff.mode || 'restore',
        target_type: eff.target_type || 'self',
        value: eff.value ?? null,
        flat_value: eff.flat_value ?? null,
        fixed_rate_multiplier: eff.fixed_rate_multiplier ?? null,
        armor_pen: eff.armor_pen ?? null,
        fixed_mod: eff.fixed_mod ?? null,
        rate_value: eff.rate_value ?? null,
        base: eff.base ?? null,
        duration: eff.duration ?? null,
        trigger_scope: eff.trigger_scope || null,
        meta: { passive: true, fromTrigger: trig.type || 'on_turn_start' },
      };
      unit.statusEffects = Array.isArray(unit.statusEffects) ? unit.statusEffects : [];
      unit.statusEffects.push(fx);
    }

    firedKeys.add(String(skillKey));
    logs.push({
      type: 'passive_triggered',
      // ★ P0 修复：unit 是 BattleUnit（主键 unitId），没有 id → 此前日志 unit_id 恒 undefined
      unit_id: (unit as any).unitId ?? (unit as any).id,
      unit_name: unit.name,
      skill_key: String(skillKey),
      skill_name: skill.name || String(skillKey),
      trigger: trig.type || 'on_turn_start',
      condition: cond,
    });
  }
  return logs;
}

/**
 * 效果堆栈分头路由（双阵营主目标核心）：
 * 把技能自身的 effects 数组按每个 effect 的 target_type 路由到对应阵营的单位，
 * 转写为运行时 statusEffect 写入。这样「对友方产生效果1、对敌方产生效果2」的
 * 双阵营技能只需在词条编辑器里让两个 effect 分别设为 SINGLE_ALLY / SINGLE_ENEMY，
 * 而玩家释放时只需选一个敌方主目标（友方自动按施法者阵营寻找）。
 *
 * target_type 语义：
 *  SELF / 缺省   → 施法者自身
 *  SINGLE_ALLY   → 施法者阵营第一个存活友军
 *  AREA_ALLY     → 施法者阵营全部存活友军
 *  SINGLE_ENEMY  → 主目标（primaryTarget，应为敌方）
 *  AREA_ENEMY    → 敌方全体存活单位
 *  ALL_UNITS     → 战局全体存活单位
 * 返回写入的战报日志数组。
 */
function routeEffectStackToTargets(skill: any, casterUnit: any, primaryTarget: any, battle: any): any[] {
  const logs: any[] = [];
  if (!skill || !battle) return logs;
  const effects = Array.isArray(skill.effects) ? skill.effects : [];
  if (effects.length === 0) return logs;

  const casterRole = resolveRole(battle.factionRoles, casterUnit.faction);
  const allies: any[] = [];
  const enemies: any[] = [];
  for (const u of battle.units.values()) {
    if (!u || u === casterUnit) continue;
    if ((u.currentStats?.hp ?? 0) <= 0) continue;
    const r = resolveRole(battle.factionRoles, u.faction);
    if (r === casterRole) allies.push(u); else enemies.push(u);
  }

  const pickTargets = (tt: string): any[] => {
    switch (tt) {
      case 'SELF': return [casterUnit];
      case 'SINGLE_ALLY': return allies.length ? [allies[0]] : [];
      case 'AREA_ALLY': return allies;
      case 'SINGLE_ENEMY': return primaryTarget ? [primaryTarget] : (enemies.length ? [enemies[0]] : []);
      case 'AREA_ENEMY': return enemies;
      case 'ALL_UNITS': return [casterUnit, ...allies, ...enemies];
      default: return [casterUnit];
    }
  };

  const skillKey = skill.key || skill.skill_key || skill.id || skill.name || 'effect_stack';
  for (const eff of effects) {
    if (!eff) continue;
    const targets = pickTargets(eff.target_type || 'SELF');
    if (targets.length === 0) continue;
    for (const tu of targets) {
      const fx = {
        label: skill.name || skillKey,
        key: String(skillKey),
        source: String(skillKey),
        trigger: { type: 'unconditional', attack_type: eff.type, damage_kind: eff.damage_kind },
        applies_on: eff.applies_on || 'defense',
        consumption: eff.consumption || { mode: 'duration', value: eff.consumption?.value ?? 1 },
        mode: eff.mode || 'restore',
        target_type: eff.target_type || 'SELF',
        value: eff.value ?? null,
        flat_value: eff.flat_value ?? null,
        fixed_rate_multiplier: eff.fixed_rate_multiplier ?? null,
        armor_pen: eff.armor_pen ?? null,
        fixed_mod: eff.fixed_mod ?? null,
        rate_value: eff.rate_value ?? null,
        base: eff.base ?? null,
        duration: eff.duration ?? null,
        trigger_scope: eff.trigger_scope || null,
        meta: { routed_effect: true, fromSkill: skillKey },
      };
      tu.statusEffects = Array.isArray(tu.statusEffects) ? tu.statusEffects : [];
      tu.statusEffects.push(fx);
    }
    logs.push({
      type: 'effect_routed',
      skill_key: String(skillKey),
      effect_type: eff.type,
      target_type: eff.target_type || 'SELF',
      targets: pickTargets(eff.target_type || 'SELF').map((t: any) => t.id || t.unitId),
    });
  }
  return logs;
}

/**
 * 自动跳轮检查：
 * - 当前角色已无存活棋子 → 跳过
 * - 当前角色所有存活棋子均已「待机(standby)」→ 跳到下一角色
 * 返回是否发生了跳轮。
 */
function maybeAutoAdvance(battle: BattleState): boolean {
  ensureTurnModel(battle);
  const role = battle.activeFaction;
  const us = getRoleUnits(battle, role);
  if (us.length === 0 || us.every(u => (u as unknown as { standby?: boolean }).standby === true)) {
    const adv = advanceTurn(battle);
    if (adv.isNewRound) applyNewRoundEffects(battle);
    return true;
  }
  return false;
}

// 从战局 cells 构建 "q,r"→terrainId 地形图，供 .cjs 攻击引擎计算掩体减伤
function buildTerrainMap(battle: any): Record<string, string> {
  const map: Record<string, string> = {};
  const cells = battle?.map?.cells || battle?.cells || battle?.battlefield_state?.cells || [];
  for (const c of cells) {
    if (c && c.q != null && c.r != null) map[getHexKey(c.q, c.r)] = c.terrain || 'moon';
  }
  return map;
}

// 方案A：部署时解析单位轮转角色(attack/defense/ambush)。
// 优先 battle.factionRoles（已 reconcile）→ 其次 factionRolesConfig（role->factions[]）→ 兜底 attack。
function resolveUnitRole(battle: any, faction: string | undefined): string {
  if (battle?.factionRoles && faction != null && battle.factionRoles[faction]) return battle.factionRoles[faction];
  const cfg = battle?.factionRolesConfig;
  if (cfg && typeof cfg === 'object') {
    for (const [role, fa] of Object.entries(cfg)) {
      const arr = Array.isArray(fa) ? fa : [fa];
      if (faction != null && arr.includes(faction)) return role;
    }
  }
  return 'attack';
}

// 将地图内容(单元格包围盒)平移到 gridW×gridH 画布中心，保证战场打开时居中。
// 中心 = ((gridW-1)/2, (gridH-1)/2)；50×50 → (24.5, 24.5)。
// 偏移量按 cells 包围盒计算，cells 与 spawn_points 同移（与编辑器重定位逻辑一致）；
// 已居中的地图 dq=dr=0 → 原样返回（幂等，可重复创建战局）。
function centerMapInGrid(rawCells: any[], rawSpawns: any[], gridW: number, gridH: number) {
  let cells = Array.isArray(rawCells) ? rawCells : [];
  let spawns = Array.isArray(rawSpawns) ? rawSpawns : [];
  if (!cells.length) return { cells, spawns };
  let minQ = Infinity, maxQ = -Infinity, minR = Infinity, maxR = -Infinity;
  for (const c of cells) {
    if (c && c.q != null && c.r != null) {
      if (c.q < minQ) minQ = c.q;
      if (c.q > maxQ) maxQ = c.q;
      if (c.r < minR) minR = c.r;
      if (c.r > maxR) maxR = c.r;
    }
  }
  if (!isFinite(minQ)) return { cells, spawns };
  const cq = (minQ + maxQ) / 2;
  const cr = (minR + maxR) / 2;
  const dq = Math.round((gridW - 1) / 2 - cq);
  const dr = Math.round((gridH - 1) / 2 - cr);
  if (dq === 0 && dr === 0) return { cells, spawns };
  const shiftCell = (c: any) => (c && c.q != null && c.r != null ? { ...c, q: c.q + dq, r: c.r + dr } : c);
  const shiftSpawn = (p: any) => (p && p.q != null && p.r != null ? { ...p, q: p.q + dq, r: p.r + dr } : p);
  return {
    cells: cells.map(shiftCell),
    spawns: spawns.map(shiftSpawn),
  };
}
import { terrainCost } from './terrainCosts.js';

const router = Router();

// ============================================
// 内存战局存储（Phase 29-P2: 后续迁移至 Redis/PostgreSQL）
// ============================================

// ============================================
// Batch A 任务1.0/1.2: 推送与战报缓冲（P8）
// 用子类包装 battleStore：每次 set 自动把权威态推到 comm（单向数据管道，
// 覆盖 attack/move/skill/action/end-turn/deploy 等所有 mutation 路由）。
// ============================================
class PushBattleStore extends Map<string, BattleState> {
  set(key: string, value: BattleState): this {
    const r = super.set(key, value);
    // fire-and-forget：不 await；推送失败被 commPush 内部 try/catch 吞掉，不影响主链路
    pushBattleState(key, value);
    // 第2步：每次权威态变更即同步落库快照（覆盖 deploy/recall/end-deployment/move/
    // attack/skill/damage/end-turn/victory/seed 所有 mutation 路由）。
    // ★ A-5：CAS 乐观锁——每次写回自动携带 _version（并发写冲突则拒绝落库，避免半更新态覆盖）。
    // 同步调用（与 combatSnap 防呆纪律一致）；失败被吞，不影响主链路。
    try {
      const baseVersion = Number((value as any)._version ?? 0);
      const nextVersion = baseVersion + 1;
      (value as any)._version = nextVersion;
      const casOk = saveBattleSnapshot(key, value, baseVersion);
      if (!casOk) {
        logger.warn({ msg: `[PushBattleStore] CAS 冲突 ${ key } base=${ baseVersion }（丢弃落库，内存态保留）` });
      }
    } catch (e: any) {
      logger.error({ msg: `[PushBattleStore] saveBattleSnapshot 失败 ${ key } ${ e?.message || e }` });
    }
    return r;
  }
}
const battleStore = new PushBattleStore();

/**
 * ★ A-5：applyPatch —— 唯一状态写回出口（原子事务 + 增量 Diff + CAS）。
 *
 * 职责：
 *  1. 五条不变量守卫（HP/占位/越界/悬空 unitId/批内双写），任一违反则整体回滚。
 *  2. 原子性：先在内存克隆上应用 patches，全部通过后才提交 battleStore.set；
 *     失败则回滚（Object.assign 顶层替换受影响单位子集，恢复 _meta 等活路径）。
 *  3. 增量 Diff：生成 { version, baseVersion, patches[] } 挂到 battle._lastDiff，
 *     供 comm 增量广播（替代整局全量推送，逐步演进）。
 *  4. CAS 乐观锁：调 saveBattleSnapshot 时携带 expectedVersion，并发写冲突则拒绝落库。
 *
 * @param battleId 战局 id
 * @param patches PatchContract.statePatch 数组（{unitId, field, op, value}）
 * @param opts.fromPhase 调用来源标记（'skill'|'attack'|...），仅日志
 */
function applyPatch(battleId: string, patches: any[], opts: { fromPhase?: string } = {}): { ok: boolean; error?: string } {
  const battle = requireBattle(battleId);
  if (!battle) return { ok: false, error: 'BATTLE_NOT_FOUND' };
  const units = battle.units instanceof Map ? battle.units : new Map();
  const width = battle.map?.attributes?.get?.('width') ?? battle.map?.width ?? 100;
  const height = battle.map?.attributes?.get?.('height') ?? battle.map?.height ?? 100;

  // ---- 1. 预检：悬空 unitId（不变量4） ----
  for (const p of patches) {
    if (!units.has(String(p.unitId))) {
      logger.warn({ msg: `[applyPatch] 悬空 unitId 拒绝 ${ battleId } ${ p.unitId }` });
      return { ok: false, error: 'ORPHAN_UNIT_ID' };
    }
  }

  // ---- 2. 克隆受影响单位子集，准备原子应用（不变量5：批内双写检测） ----
  const touched = new Map<string, any>();
  for (const p of patches) {
    const id = String(p.unitId);
    if (!touched.has(id)) {
      const u = units.get(id);
      touched.set(id, structuredClone(u));
    }
  }
  // 批内双写：同一 unitId 同一 field 出现多次 → 视为非法（非幂等）
  const seen = new Set<string>();
  for (const p of patches) {
    const k = `${p.unitId}:${p.field}`;
    if (seen.has(k)) {
      logger.warn({ msg: `[applyPatch] 批内双写拒绝 ${ battleId } ${ k }` });
      return { ok: false, error: 'BATCH_DOUBLE_WRITE' };
    }
    seen.add(k);
  }

  // ---- 3. 应用 patches（在克隆上） + 不变量守卫 ----
  const applied: { unitId: string; field: string; value: number }[] = [];
  for (const p of patches) {
    const u = touched.get(String(p.unitId));
    const stats = u.currentStats || (u.currentStats = {});
    const cur = Number(stats[p.field] ?? 0);
    let next = cur;
    if (p.op === 'set') next = Number(p.value);
    else if (p.op === 'add') next = cur + Number(p.value);
    else if (p.op === 'sub') next = cur - Number(p.value);

    // 不变量1：HP 边界
    if (p.field === 'hp') {
      const maxHp = Number(u.currentStats?.max_hp ?? u.currentStats?.maxHp ?? 0);
      if (next < 0) next = 0;
      if (maxHp > 0 && next > maxHp) next = maxHp;
    }
    // 不变量2/3 占位与越界：仅对 position 变更做校验（field 为 position 时 value 为 {q,r}）
    if (p.field === 'position') {
      const pos = p.value;
      if (pos && (pos.q < 0 || pos.r < 0 || pos.q >= width || pos.r >= height)) {
        logger.warn({ msg: `[applyPatch] 越界拒绝 ${ battleId }`, pos });
        return { ok: false, error: 'OUT_OF_BOUNDS' };
      }
    }
    stats[p.field] = next;
    applied.push({ unitId: String(p.unitId), field: p.field, value: next });
  }

  // ---- 4. 提交：写回受影响的单位子集（顶层替换，保留 Map 引用） ----
  for (const [id, u] of touched) {
    units.set(id, u);
  }

  // ---- 5. 增量 Diff 生成（version/baseVersion/patches） ----
  const baseVersion = Number((battle as any)._version ?? 0);
  const version = baseVersion + 1;
  (battle as any)._version = version;
  (battle as any)._lastDiff = {
    version,
    baseVersion,
    battleId,
    patches: applied.map((a) => ({ unitId: a.unitId, field: a.field, value: a.value })),
  };

  // ---- 6. 落库（CAS 乐观锁） ----
  try {
    const ok = saveBattleSnapshot(battleId, battle, baseVersion);
    if (!ok) {
      logger.warn({ msg: `[applyPatch] CAS 冲突 ${ battleId } base=${ baseVersion }` });
      return { ok: false, error: 'CAS_CONFLICT' };
    }
  } catch (e: any) {
    logger.error({ msg: `[applyPatch] saveBattleSnapshot 失败 ${ battleId } ${ e?.message || e }` });
    return { ok: false, error: 'SNAPSHOT_FAILED' };
  }

  // ---- 7. 触发实时推送（整局 + 增量 diff 一并携带，逐步演进） ----
  battleStore.set(battleId, battle);
  logger.info({ msg: `[applyPatch] 写回成功 ${ battleId } patches=${ patches.length } v=${ version }`, fromPhase: opts.fromPhase });
  return { ok: true };
}

/** P8：向战局追加一条战报（combatLog[] 缓冲），随推送流携带给前端。 */
function appendCombatLog(battle: any, entry: any): void {
  if (!battle) return;
  battle.combatLog = Array.isArray(battle.combatLog) ? battle.combatLog : [];
  battle.combatLog.push({ ...entry, t: Date.now() });
  if (battle.combatLog.length > 200) battle.combatLog.shift();
}

/**
 * ★ HP 写回统一入口：顶层 hp/maxHp 与 currentStats.hp 同源（项目契约，见 createBattleUnit）。
 * 攻击/治疗/反击/分担等所有伤害结算必须经由本函数，确保：
 *   1. currentStats.hp 被扣减（引擎内部读 currentStats.hp 做存活/胜利判定）；
 *   2. 顶层 bu.hp 同步扣减（前端 normalizeBattleState 仅当顶层 hp===undefined 才回灌 currentStats，
 *      而 createBattleUnit 已注入顶层 hp，故若不在此同步顶层，前端棋子 HP 永远显示初始满血）。
 * @param bu       BattleUnit（来自 battle.units.get）
 * @param delta    伤害为负、治疗为正
 * @param maxHp    可选，提供则用其钳制治疗上限；缺省用 currentStats.maxHp
 */
function applyHpDelta(bu: any, delta: number, maxHp?: number): number {
  if (!bu) return 0;
  const st = bu.currentStats || (bu.currentStats = {});
  const before = st.hp ?? 0;
  // delta 符号约定：负值=扣血，正值=治疗；统一用 before + delta。
  let next = before + delta;
  if (delta < 0) next = Math.max(0, next);                 // 扣血下限 0
  else if (delta > 0) {                                     // 治疗上限
    const cap = (maxHp ?? st.maxHp ?? before);
    if (cap > 0) next = Math.min(cap, next);
  }
  st.hp = next;
  // 同步顶层（前端直接读取顶层 hp，且 dead 判定依赖顶层）
  bu.hp = next;
  if (next <= 0) bu.killed = true;
  return next;
}

/**
 * ★ P0-3：战斗态对外视图的**唯一出口**（取代原 getStateView）。
 *
 * 四个 state 出口必须全部走本函数，禁止各处自行拼 units：
 *   ① GET  /api/combat/:battleId/state
 *   ② POST /api/combat/:battleId/attack          （响应体 state）
 *   ③ POST /api/combat/:battleId/stealth         （响应体 state）
 *   ④ POST /api/combat/:battleId/move            （移动伏击中断分支 state）
 *
 * 视角由 JWT 推导（resolveStateViewer），绝不从 query/body 取：
 *   dominator / referee → 上帝视角；本局某阵营指挥 → 该阵营视角；其余/无 token → 观众。
 * 裁切与破隐共用 isUnitStealthed(unit)，隐匿口径唯一。
 *
 * @param battle 战局（内存态）
 * @param req    当前请求（仅取 req.auth；缺失即观众）
 */
function stateViewFor(battle: any, req?: Request): any {
  const viewer = resolveStateViewer(battle, (req as any)?.auth);
  return serializeStateForViewer(battle, viewer, { serializeSurprise: serializePending });
}

// ============================================
// Batch B 任务2.2: 集中化指令门控（canIssueCommand）
// 替代散落的内联 faction 校验，统一承载：
//   - neutral 单位始终可行动
//   - 当前激活阵营可行动
//   - REFEREE / DOMINATOR 的 Override Bypass 特权（GM 越权放行）
// ============================================
function canIssueCommand(battle: any, unit: any, reqUser?: any): boolean {
  if (!battle || !unit) return false;
  const f = unit.faction;
  if (f === 'neutral') return true; // neutral 单位不受阵营轮转限制
  if (battle.activeFaction && resolveRole(battle.factionRoles, f) === battle.activeFaction) return true;

  const uid = String(reqUser?.userId || reqUser?.user?.userId || '');
  // 战局身份快照（开战瞬间固化，防中途后台改 role 越权作弊）；缺失时回退实时 token role（兼容旧战局）
  const snap = (battle as any).state_snapshot?.roles?.[uid];
  const liveRole = (reqUser?.role || reqUser?.user?.role || '').toUpperCase();
  const role = (snap?.role || liveRole).toUpperCase();
  // GM / 裁判越权放行：只读开战瞬间固化的账号 role 快照
  if (role === 'REFEREE' || role === 'DOMINATOR') return true;
  // 代打机制（2026-07-30）：房主（isHost）可代理场上任意棋子，无视回合门控。
  // 2026-08-05 解耦：仅当房主未作为普通玩家下场（identity_role !== 'player'）时生效，
  // 避免房主亲自 1v1 时仍持有操控对方棋子的「合法开挂」特权。
  if (battle.hostId && uid && String(uid) === String(battle.hostId)) {
    const hostIdentity = snap?.identity_role || 'referee'; // 未下场默认 referee（纯代打）
    if (hostIdentity !== 'player') return true;
  }
  return false;
}

// ============================================
// ★ 战局创建端点（Phase 29-CombatStart 补齐）
// ============================================

/**
 * POST /api/combat
 * 战局发令枪 — 创建新战局，生成 battleId 并注册空沙盒
 *
 * 前端 NewPreparationRoom.vue:267 调用 combatAPI.createBattle({ battlefield_id })
 */
// Phase 30-Cover: 防御性 JSON.parse（DB 字段可能为 TEXT 字符串，未解析会被按字符拆解成脏数据）
function safeParseValue(v: any): any {
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch { return v; }
  }
  return v;
}

// ★ B.7 Gateway 预注入校验器（难度 / H-Safe 数值护栏）— 实现见 battleGuards.ts
import { preInjectBattleGuards } from './battleGuards.js';

// ============================================
// ★ 阶段 B：坐标语义统一（Even-R Offset 真理源）
// 前端 (q,r) 为 Even-R Offset 坐标（pointyTopCenter 渲染 / pointyTopToHex 点击均走 offset）。
// 后端寻路 / 相邻 / 距离必须统一到 offset，禁止用 axial 固定向量（会与前端渲染错位）。
// 换算 B（已 node 校验：所有 6 个 offset 邻居 cube 距离均为 1）：
//   offset(q,r) → axial = { q: q - (r + (r&1))/2, r }
// ============================================

/** Even-R offset 邻居方向表：与前端 hexUtils.getHexNeighbors 完全一致（含奇偶行分支） */
function getEvenROffsetDirs(q: number, r: number): [number, number][] {
  if (r % 2 === 0) {
    return [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]];
  }
  return [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]];
}

/** Even-R offset → axial（用于正确的六边形距离计算） */
function offsetToAxial(q: number, r: number): { q: number; r: number } {
  return { q: q - (r + (r & 1)) / 2, r };
}

/** Even-R offset 六边形距离（cube 距离，等价于先转 axial 再算） */
function hexDistanceOffset(
  q1: number, r1: number, q2: number, r2: number
): number {
  const a = offsetToAxial(q1, r1);
  const b = offsetToAxial(q2, r2);
  const dq = Math.abs(a.q - b.q);
  const dr = Math.abs(a.r - b.r);
  const ds = Math.abs(a.q + a.r - b.q - b.r);
  return Math.max(dq, dr, ds);
}

// ============================================
// 阶段一：六边形 BFS 路径回溯（供移动轨迹逐段行走）
// ============================================
function tsFindPath(state: any, from: any, to: any, maxRange: number): Array<{ q: number; r: number }> | null {
  const cells = state?.map?.cells || state?.cells || [];
  const cellSet = new Set(cells.map((c: any) => `${c.q},${c.r}`));
  const terrainOf: Record<string, string> = {};
  for (const c of cells) terrainOf[`${c.q},${c.r}`] = c.terrain;

  const occ = new Set<string>();
  for (const u of state.units.values()) {
    if (u.unitId !== from.unitId && u.position) occ.add(`${u.position.q},${u.position.r}`);
  }
  if (occ.has(`${to.q},${to.r}`)) return null;
  // H6 联防：同阵营严格共线单位列表（一次构建，供邻居扩展复用）
  const zocUnits: any[] = Array.from(state.units.values()).map((u: any) => ({
    faction: u.faction ?? u.ownerId,
    position: u.position ?? u,
  }));

  const startKey = `${from.q},${from.r}`;
  const goalKey = `${to.q},${to.r}`;
  // ★ 地形加权 Dijkstra：dist = 累计移动消耗（普通地形 1 点/格，特殊地形更多）。
  // maxRange = 移动力总预算（移动值本身，单位：移动点），与前端高亮 BFS 对齐。
  // best[key] = 到达该格的最小累计消耗；queue 按累计消耗升序取最小扩展。
  const best = new Map<string, number>([[startKey, 0]]);
  const prev = new Map<string, any>();
  const queue: any[] = [{ q: from.q, r: from.r, cost: 0 }];
  let reached = from.q === to.q && from.r === to.r;

  while (queue.length) {
    queue.sort((a: any, b: any) => a.cost - b.cost);
    const cur = queue.shift();
    if (cur.cost > (best.get(`${cur.q},${cur.r}`) ?? Infinity)) continue;
    if (cur.q === to.q && cur.r === to.r) { reached = true; break; }

    const dirs = getEvenROffsetDirs(cur.q, cur.r);
    for (const [dq, dr] of dirs) {
      const nq = cur.q + dq, nr = cur.r + dr;
      const nk = `${nq},${nr}`;
      if (cellSet.size > 0 && !cellSet.has(nk)) continue;
      if (occ.has(nk)) continue;
      // H6 联防：严格共线边阻塞（越界格保护已在纯函数内）
      try {
        if (isCollinearBlockade(cur, { q: nq, r: nr }, zocUnits)) continue;
      } catch (e) { /* 保护：异常不阻断寻路 */ }
      const enterCost = terrainCost(terrainOf[nk]);
      if (enterCost >= 99) continue; // wall 等不可通行
      const nCost = cur.cost + enterCost;
      if (nCost > maxRange) continue;
      if (nCost >= (best.get(nk) ?? Infinity)) continue;
      best.set(nk, nCost);
      prev.set(nk, cur);
      queue.push({ q: nq, r: nr, cost: nCost });
    }
  }

  if (!reached) return null;
  // 回溯路径
  const path: Array<{ q: number; r: number }> = [];
  let node: any = { q: to.q, r: to.r };
  while (node) {
    path.unshift({ q: node.q, r: node.r });
    node = prev.get(`${node.q},${node.r}`);
  }
  return path.length ? path : null;
}

// B-4 Macro 边界：地图加载入口全量 safeParse（battlefield_id 必填、英文键）
router.post('/api/combat', authenticate, validateBody(z.object({ battlefield_id: z.string().min(1) })), (req: Request, res: Response) => {
  const { battlefield_id } = req.body || {};

  if (!battlefield_id) {
    // ★ C1 参数强一致：检测驼峰误写 battlefieldId，给出明确开发者提示避免静默 400
    if (req.body && 'battlefieldId' in req.body) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'battlefield_id 为必填项；检测到请求体中使用了驼峰误写 battlefieldId，参数名不匹配，请统一使用 snake_case 的 battlefield_id',
        hint: 'expected_key: battlefield_id, got_key: battlefieldId',
      });
      return;
    }
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'battlefield_id 为必填项' });
    return;
  }

  // Phase 30-Fix: 从数据库加载真实战场地图数据
  const bfRow = get('SELECT * FROM maps WHERE id = ?', [battlefield_id]) as any;
  if (!bfRow) {
    res.status(404).json({ error: 'BATTLEFIELD_NOT_FOUND', message: `战场 ${battlefield_id} 不存在` });
    return;
  }

  const battleId = uuidv4();

  // 用真实地图数据构建 map 对象（取代旧空壳 {width:0, height:0, cells:[]}）
  const battleMap = {
    id: String(battlefield_id),
    name: bfRow.name || `battlefield-${battlefield_id}`,
    width: 50,
    height: 50,
    // 居中：把地图内容(单元格包围盒)平移到 50×50 画布中心(24.5,24.5)，保证战场打开即居中
    ...(() => {
      const _centered = centerMapInGrid(
        JSON.parse(bfRow.cells || '[]'),
        JSON.parse(bfRow.spawn_points || '[]'),
        50, 50
      );
      return { cells: _centered.cells, spawn_points: _centered.spawns };
    })(),
    is_public_copy: Boolean(bfRow.is_public_copy),
    is_public: Boolean(bfRow.is_public),
    review_status: bfRow.review_status || 'pending',
    generation_status: bfRow.generation_status || 'complete',
    attributes: new Map(Object.entries(JSON.parse(bfRow.attributes || '{}'))),
  };

  const battle = createBattleState({
    id: battleId,
    map: battleMap,
    units: [],
    factionTurnOrder: (req.body && Array.isArray(req.body.factionTurnOrder)) ? req.body.factionTurnOrder as string[] : [],
    factionRoles: (req.body && req.body.factionRoles && typeof req.body.factionRoles === 'object') ? req.body.factionRoles as Record<string, string> : {},
  });

  battleStore.set(battleId, battle);

  logger.info({ msg: `[Gateway:3006] [BATTLE CREATE] 战局 ${battleId} 已创建 | battlefield=${battlefield_id} (${bfRow.name}) | 地图尺寸: ${bfRow.width}×${bfRow.height} | user=${req.auth?.username || '?'}` });

  res.status(201).json({
    success: true,
    battle: { id: battleId, battlefield_id, mapName: bfRow.name },
  });
});

// ============================================================
// 测试靶场：独立内存战局，复用正式战斗渲染与全部行动接口
// 边界：不读取/写入 maps、units、rooms，不修改词条生产配置。
// ============================================================
const TEST_RANGE_SIZE = 20;
const testRangeOwners = new Map<string, string>();

function testRangeNum(value: any, fallback: number, min = 0, max = 9999): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

function testRangeSkills(raw: any): any[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: any[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const key = String(item.key || item.skill_key || item.skillKey || item.id || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const maxRange = testRangeNum(item.cast_range ?? item.max_range ?? item.range_max ?? item.range, 1, 0, 20);
    const minRange = testRangeNum(item.range_min ?? item.min_range, Math.min(1, maxRange), 0, maxRange);
    out.push({
      ...item,
      id: key,
      key,
      skill_key: key,
      name: String(item.name || key),
      type: String(item.type || item.category || 'ranged'),
      category: String(item.category || item.type || 'ranged'),
      slot: String(item.slot || 'main'),
      cast_range: maxRange,
      max_range: maxRange,
      range_min: minRange,
      range_max: maxRange,
      range: maxRange,
      description: String(item.description || ''),
    });
  }
  return out;
}

// 靶场机体四维（格斗/射击/结构/机动）清洗；兼容旧版「直接结算值」配置反推四维
function testRangeCore(raw: any, fallback: any): any {
  if (raw && raw.格斗 === undefined && raw.结构 === undefined && raw.attack !== undefined) {
    const oldRange = testRangeNum(raw.range, 3, 1, 20);
    return {
      格斗: testRangeNum(Math.floor((Number(raw.attack) - 5) / 2), fallback.格斗, 0, 999),
      射击: testRangeNum((oldRange - 1) * 25, fallback.射击, 0, 999),
      结构: testRangeNum(Math.floor((Number(raw.hp) - 20) / 5), fallback.结构, 0, 999),
      机动: testRangeNum(raw.mobility, fallback.机动, 0, 999),
    };
  }
  return {
    格斗: testRangeNum(raw?.格斗, fallback.格斗, 0, 999),
    射击: testRangeNum(raw?.射击, fallback.射击, 0, 999),
    结构: testRangeNum(raw?.结构, fallback.结构, 0, 999),
    机动: testRangeNum(raw?.机动, fallback.机动, 0, 999),
  };
}

// 四维 → 战斗层 UnitStats（宪法红线公式，与单位编辑器 normalizeForm / excel-schema-normalizer 同口径）
// 攻击=总格斗*2+5；HP=结构*5+20；护甲=floor(结构*0.25)；射程=1+floor(总射击/25)；
// 移动力/机动基准=机体机动；防御与护盾按现行规则恒为 0。
// ★ D10 裁定（2026-12-03）：机体 HP 以「结构 ×5+20」为准，设定器「结构 ×10」已作废；存量单位不重算（公式不改）。
function testRangeStatsFromCore(core: any): any {
  const hp = core.结构 * 5 + 20;
  return {
    hp, maxHp: hp,
    armor: Math.floor(core.结构 * 0.25),
    shield: 0,
    attack: core.格斗 * 2 + 5,
    defense: 0,
    speed: core.机动,
    mobility: core.机动,
    range: 1 + Math.floor(core.射击 / 25),
  };
}

// 完整 7 部件装备：主机体承载四维，其余部件四维置 0，
// 保证「总格斗/总射击」恰为用户填写值；部件结构值保留以支撑装备耐久与抗性链路。
function testRangeEquipment(core: any, stats: any): Record<string, any> {
  const common = { hp: 100, maxHp: 100, durability: 100, maxDurability: 100, destroyed: false };
  const zero = { 格斗: 0, 射击: 0, 结构: 0, 机动: 0 };
  return {
    body: { ...common, ...zero, slot: 'main', name: '测试机体', type: '机体', normalizedType: '机体',
      格斗: core.格斗, 射击: core.射击, 结构: core.结构, 机动: core.机动, hp: stats.hp, maxHp: stats.hp },
    left: { ...common, ...zero, slot: 'left', name: '测试近战武器', type: '武器', normalizedType: '武器', defense: 0 },
    right: { ...common, ...zero, slot: 'right', name: '测试远程武器', type: '武器', normalizedType: '武器', defense: 0 },
    extra: { ...common, ...zero, slot: 'extra', name: '测试追加武器', type: '武器', normalizedType: '武器', defense: 0 },
    armor: { ...common, ...zero, slot: 'armor', name: '测试装甲', type: '防具', normalizedType: '防具',
      结构: core.结构, defense: 0, 防御: 0, isShield: true },
    backpack: { ...common, ...zero, slot: 'backpack', name: '测试推进背包', type: '背包', normalizedType: '背包',
      结构: core.结构, isShield: true },
    royroy: { ...common, ...zero, slot: 'royroy', name: '测试浮游辅机', type: '跟随', normalizedType: '跟随',
      结构: core.结构 },
  };
}

function buildTestRangeBattle(battleId: string, ownerId: string, config: any): any {
  const size = TEST_RANGE_SIZE;
  const cells = Array.from({ length: size * size }, (_, i) => {
    const q = i % size;
    const r = Math.floor(i / size);
    return { q, r, terrain: 'plain', elevation: 0, passable: true, terrain_hp: 0, is_destructible: false, max_hp: 0, destroyed_transform_to: 'plain' };
  });
  const map = {
    id: `test-range-map-${battleId}`,
    name: '测试靶场',
    width: size,
    height: size,
    cells,
    spawn_points: [{ q: 10, r: 10 }],
    attributes: new Map(),
    is_public_copy: false,
    is_public: false,
    review_status: ReviewStatus.APPROVED,
    generation_status: GenerationStatus.COMPLETED,
  };
  const tester = config?.tester || {};
  const testerCore = testRangeCore(tester, { 格斗: 12, 射击: 60, 结构: 16, 机动: 8 });
  const testerStats = testRangeStatsFromCore(testerCore);
  const parts = testRangeEquipment(testerCore, testerStats);
  const testerUnit = createBattleUnit({
    unitId: 'test-mecha',
    matrixId: 'test-mecha',
    ownerId,
    position: { q: testRangeNum(tester.q, 10, 0, 19), r: testRangeNum(tester.r, 10, 0, 19) },
    currentStats: testerStats,
    skills: testRangeSkills(tester.skills),
    statusEffects: [],
    actionPoints: { MOVE: 99, ATTACK: 99, DEFEND: 99 },
    faction: 'earth',
    role: 'attack',
    factionRoles: { earth: 'attack', maxion: 'defense' },
    name: '测试机',
    codename: 'TEST_MECHA',
    unitCode: 'DEFAULT',
    type: 'melee',
    size: 'm',
    viewUrls: {},
    parts,
    equipped_tags: Array.isArray(tester.equipped_tags) ? tester.equipped_tags : [],
    range: testerStats.range,
    main_射击: testerCore.射击,
    main_格斗: testerCore.格斗,
    main_机动: testerCore.机动,
  });
  // 靶场移动力按机体机动直接校准；装备仍完整保留，供词条条件与装备耐久链路消费。
  testerUnit.mobility = testerStats.mobility;
  testerUnit.moveRange = testerStats.mobility;
  testerUnit.currentStats.mobility = testerStats.mobility;
  (testerUnit as any).main_结构 = testerCore.结构;
  (testerUnit as any).armor = testerStats.armor;
  (testerUnit as any).energy = 10;

  const targetConfigs = Array.isArray(config?.targets) ? config.targets.slice(0, 12) : [];
  const targets = targetConfigs.map((raw: any, index: number) => {
    const friendly = raw?.faction === 'friend' || raw?.faction === 'earth';
    const core = testRangeCore(raw, { 格斗: 8, 射击: 25, 结构: 16, 机动: 5 });
    const stats = testRangeStatsFromCore(core);
    const targetParts = testRangeEquipment(core, stats);
    const unit = createBattleUnit({
      unitId: `target-${index + 1}`,
      matrixId: `target-${index + 1}`,
      ownerId,
      position: { q: testRangeNum(raw?.q, 13 + (index % 4), 0, 19), r: testRangeNum(raw?.r, 10 + Math.floor(index / 4), 0, 19) },
      currentStats: stats,
      skills: testRangeSkills(raw?.skills),
      statusEffects: [],
      actionPoints: { MOVE: 99, ATTACK: 99, DEFEND: 99 },
      faction: friendly ? 'earth' : 'maxion',
      role: friendly ? 'attack' : 'defense',
      factionRoles: { earth: 'attack', maxion: 'defense' },
      name: String(raw?.name || `${friendly ? '友军' : '敌军'}靶机-${index + 1}`),
      codename: `TARGET_${index + 1}`,
      unitCode: 'DEFAULT',
      type: 'melee',
      size: 'm',
      viewUrls: {},
      parts: targetParts,
      equipped_tags: [],
      range: stats.range,
      main_射击: core.射击,
      main_格斗: core.格斗,
      main_机动: core.机动,
    });
    unit.mobility = stats.mobility;
    unit.moveRange = stats.mobility;
    unit.currentStats.mobility = stats.mobility;
    (unit as any).main_结构 = core.结构;
    (unit as any).armor = stats.armor;
    (unit as any).energy = 10;
    return unit;
  });

  const battle = createBattleState({
    id: battleId,
    map,
    units: [testerUnit, ...targets],
    factionTurnOrder: ['attack'],
    factionRoles: { earth: 'attack', maxion: 'defense' },
    aiRoles: [],
  });
  battle.phase = BattlePhase.COMBAT;
  battle.turn = 1;
  battle.round = 1;
  battle.activeFaction = 'attack';
  battle.activeFactionIndex = 0;
  battle.aiRoles = [];
  (battle as any).hostId = ownerId;
  (battle as any).testRange = true;
  ensureTurnModel(battle);
  igniteBattleStart(battle);
  return battle;
}

router.post('/api/combat/test-range', authenticate, (req: Request, res: Response) => {
  const battleId = `range-${uuidv4()}`;
  const ownerId = req.auth!.userId;
  const battle = buildTestRangeBattle(battleId, ownerId, req.body || {});
  testRangeOwners.set(battleId, ownerId);
  battleStore.set(battleId, battle);
  res.status(201).json({ success: true, battleId });
});

router.post('/api/combat/test-range/:battleId/configure', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  if (!testRangeOwners.has(battleId)) {
    res.status(404).json({ success: false, error: 'TEST_RANGE_NOT_FOUND', message: '测试靶场不存在，请重新进入' });
    return;
  }
  if (testRangeOwners.get(battleId) !== req.auth!.userId) {
    res.status(403).json({ success: false, error: 'FORBIDDEN', message: '只能修改自己的测试靶场' });
    return;
  }
  const battle = buildTestRangeBattle(battleId, testRangeOwners.get(battleId)!, req.body || {});
  battleStore.set(battleId, battle);
  res.json({ success: true, battleId });
});

router.post('/api/combat/test-range/:battleId/terrain-cell', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const battle = requireBattle(battleId);
  if (!battle || !(battle as any).testRange || !testRangeOwners.has(battleId)) {
    res.status(404).json({ success: false, error: 'TEST_RANGE_NOT_FOUND' });
    return;
  }
  if (testRangeOwners.get(battleId) !== req.auth!.userId) {
    res.status(403).json({ success: false, error: 'FORBIDDEN', message: '只能修改自己的测试靶场' });
    return;
  }
  const q = testRangeNum(req.body?.q, -1, -1, 19);
  const r = testRangeNum(req.body?.r, -1, -1, 19);
  const terrain = String(req.body?.terrain || 'plain');
  if (q < 0 || r < 0) {
    res.status(400).json({ success: false, error: 'INVALID_COORD' });
    return;
  }
  const cell = (battle.map.cells || []).find((c: any) => Number(c.q) === q && Number(c.r) === r);
  if (!cell) {
    res.status(404).json({ success: false, error: 'CELL_NOT_FOUND' });
    return;
  }
  cell.terrain = terrain;
  cell.terrain_id = terrain;
  cell.terrain_hp = testRangeNum(req.body?.terrain_hp, 0);
  cell.is_destructible = Boolean(req.body?.is_destructible);
  cell.max_hp = testRangeNum(req.body?.max_hp, cell.terrain_hp);
  cell.destroyed_transform_to = String(req.body?.destroyed_transform_to || 'plain');
  battleStore.set(battleId, battle);
  res.json({ success: true, cell: { ...cell } });
});

/**
 * GET /api/combat
 * 列出所有活跃战局（调试用）
 */
router.get('/api/combat', (_req: Request, res: Response) => {
  const battles = Array.from(battleStore.values()).map(b => ({
    id: b.id,
    phase: b.phase,
    turn: b.turn,
    unitCount: b.units.size,
  }));
  res.json({ battles });
});

// ============================================
// ★ 战前设置端点（Phase 29-CombatStart 补齐，自 3004 移植）
// ============================================

/**
 * POST /api/combat/:battleId/victory-conditions
 * 绑定战局胜利条件
 *
 * 前端调用: combatAPI.setVictoryConditions(battleId, { conditions, hold_round, ... })
 */

/**
 * A5 防腐层（Anti-Corruption Layer）
 * ------------------------------------------------------------------
 * 前端整备室发送的是「扁平」形状：
 *   { conditions:[...], hold_round, target_q, target_r }
 * 而 combat-service 的 victoryChecker 实际读取：
 *   vc.facility.{q,r,hp,faction,attacker,holder,owner,capturer}
 * 字段名错位导致 facility 恒为 undefined → destroy_facility / hold_position 永不触发。
 *
 * 此函数在写入 battle 元数据前，把扁平字段合成 victoryChecker 期望的 facility 对象，
 * 不改动核心消费端 victoryChecker，纯网关侧形状适配。
 * - hp 默认正值(100)：设施须被攻击至 0 才获胜，避免开局即胜。
 * - 若 payload 已携带 facility（未来扩展），以其为准，不覆盖。
 */
function normalizeVictoryConditions(body: any): any {
  const conditions = Array.isArray(body?.conditions) ? body.conditions.slice() : [];
  const vc: any = { ...body, conditions };
  const needFacility = conditions.includes('destroy_facility') || conditions.includes('hold_position');
  if (needFacility) {
    const toNum = (v: any) => (v === undefined || v === null || v === '' ? undefined : Number(v));
    const q = toNum(body.target_q ?? (body.facility && body.facility.q));
    const r = toNum(body.target_r ?? (body.facility && body.facility.r));
    const hp = typeof body.facility_hp === 'number'
      ? body.facility_hp
      : (body.facility && typeof body.facility.hp === 'number' ? body.facility.hp : 100);
    vc.facility = {
      q,
      r,
      hp,
      faction: body.facility_faction ?? (body.facility && body.facility.faction),
      attacker: body.facility_attacker ?? (body.facility && body.facility.attacker),
      holder: body.facility_holder ?? (body.facility && body.facility.holder),
      owner: body.facility_owner ?? (body.facility && body.facility.owner),
      capturer: body.facility_capturer ?? (body.facility && body.facility.capturer),
    };
  }
  return vc;
}

router.post('/api/combat/:battleId/victory-conditions', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const conditions = req.body;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  // ★ A5 防腐层：将前端扁平形状(conditions/hold_round/target_q/target_r)转换为
  //   victoryChecker 引擎期望的 facility 对象（destroy_facility/hold_position 依赖）。
  const normalized = normalizeVictoryConditions(conditions);

  // 快照回滚闸门：挂载胜利条件 + 触发实时推送，任一步异常即还原 battle
  withBattleRollback(battle, () => {
    // 将胜利条件挂载到 battle 元数据上
    (battle as any).victoryConditions = normalized;

    logger.info({ msg: `[Gateway:3006] [VICTORY CONDS] 战局 ${battleId} 胜利条件已绑定: ${ JSON.stringify(normalized) }` });

    battleStore.set(battleId, battle); // 触发实时推送：胜利条件绑定
  });

  res.json({ success: true, battleId, victoryConditions: normalized });
});

/**
 * POST /api/combat/:battleId/ace-unit
 * 绑定当前战局的玩家 ACE 专属机体
 *
 * 前端调用: combatAPI.setAceUnit(battleId, { faction, unitId })
 * ★ P0 命名统一(C2/C3): 双接收兜底 unit_id ?? unitId，内部统一 unitId
 */
router.post('/api/combat/:battleId/ace-unit', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const faction = req.body?.faction;
  const unitId = pickUnitId(req.body); // 阶段三：pickId 收口（双命名兜底 + 归一化）

  if (!faction || !unitId) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'faction 和 unitId 为必填项' });
    return;
  }

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  // 初始化 ACE 存储并绑定
  if (!(battle as any).aceUnits) {
    (battle as any).aceUnits = {};
  }
  (battle as any).aceUnits[faction] = unitId;

  logger.info({ msg: `[Gateway:3006] [ACE UNIT] 战局 ${battleId} ACE 已绑定: faction=${faction}, unitId=${unitId}` });

  battleStore.set(battleId, battle); // 触发实时推送：ACE 机体绑定

  res.json({ success: true, battleId, aceUnits: (battle as any).aceUnits });
});

/**
 * POST /api/combat/:battleId/pending-units
 * 注入战前整备完成的待部署单位池
 *
 * 前端调用: combatAPI.setPendingUnits(battleId, { units: [...] })
 */

/**
 * A7 部署池装备形状 sanitize。
 * 确保 unit.equipment 是普通对象；对每个槽位携带的 damage_kind_modifiers 归一为
 * 5 个标准伤害类型(kinetic/beam/explosive/corrosive/thermal) 的数值对象，缺失键补 0、
 * 非数值 coerce 为 0，避免脏数据导致减伤功能失效（A7 中等风险数据归一化）。
 */
const DKM_KEYS = ['kinetic', 'beam', 'explosive', 'corrosive', 'thermal'];
function sanitizeEquipment(equipment: any): any {
  if (!equipment || typeof equipment !== 'object' || Array.isArray(equipment)) return {};
  const out: any = {};
  for (const [slot, val] of Object.entries(equipment)) {
    if (!val || typeof val !== 'object') continue;
    const slotObj: any = { ...(val as any) };
    const dkmRaw = (val as any).damage_kind_modifiers;
    const dkm: any = {};
    for (const k of DKM_KEYS) {
      const v = dkmRaw && typeof dkmRaw === 'object' ? dkmRaw[k] : undefined;
      dkm[k] = (typeof v === 'number' && Number.isFinite(v)) ? v : 0;
    }
    slotObj.damage_kind_modifiers = dkm;
    out[slot] = slotObj;
  }
  return out;
}

// 房间开战时由 rooms 路由调用：确保 battleStore 中存在该战局（含地图），并预置部署池 pendingUnits。
// 这样 NewBattleView 进入时 getBattleState 命中已有战局，pendingUnits 不会被兜底 createBattle 清空。
export function seedRoomBattle(battleId: string, mapId: string | null, pendingUnits: any[], factionRolesConfig: any = null, hostId: string | null = null, players: any[] = []): void {
  let battle = requireBattle(battleId);
  if (!battle) {
    let battleMap: any = { id: mapId || 'default', name: 'battlefield', width: 50, height: 50, cells: [], spawn_points: [] };
    if (mapId) {
      const bfRow = get('SELECT * FROM maps WHERE id = ?', [mapId]) as any;
      if (bfRow) {
        battleMap = {
          id: String(mapId),
          name: bfRow.name || `battlefield-${mapId}`,
          width: 50,
          height: 50,
          ...(() => {
            const _centered = centerMapInGrid(
              JSON.parse(bfRow.cells || '[]'),
              JSON.parse(bfRow.spawn_points || '[]'),
              50, 50
            );
            return { cells: _centered.cells, spawn_points: _centered.spawns };
          })(),
          is_public_copy: Boolean(bfRow.is_public_copy),
          is_public: Boolean(bfRow.is_public),
          review_status: bfRow.review_status || 'pending',
          generation_status: bfRow.generation_status || 'complete',
          attributes: new Map(Object.entries(JSON.parse(bfRow.attributes || '{}'))),
        };
      }
    }
    battle = createBattleState({
      id: battleId,
      map: battleMap,
      units: [],
      factionTurnOrder: [],
      factionRoles: {},
    });
    battleStore.set(battleId, battle);
  }
  (battle as any).pendingUnits = Array.isArray(pendingUnits) ? pendingUnits : [];
  // 代打机制：房主身份（isHost）锁定，供 canIssueCommand / 战争迷雾豁免判定
  (battle as any).hostId = hostId || (battle as any).hostId || null;
  // 权威阵营↔角色配置（来自 room.rules.factionRoles），开战部署完成后供 reconcileFactionRoles 使用
  (battle as any).factionRolesConfig = (factionRolesConfig && typeof factionRolesConfig === 'object') ? factionRolesConfig : null;
  // 战局身份快照（2026-08-05 安全加固）：开战瞬间定格每个参战玩家的账号 role + 房间内 identity_role，
  // 局内 canIssueCommand / resolveSurpriseChoice 只读此快照，杜绝中途后台改账号 role 的越权作弊。
  // 随 battles.state_snapshot 自动落库（下方 battleStore.set 触发 saveBattleSnapshot）。
  const snapRoles: Record<string, { role: string; identity_role: string }> = {};
  for (const p of (Array.isArray(players) ? players : [])) {
    const uid = String(p?.userId || p?.user_id || '');
    if (!uid) continue;
    snapRoles[uid] = {
      role: String(p?.accountRole || p?.role || 'user').toUpperCase(),
      identity_role: String(p?.identityRole || p?.identity_role || 'player'),
    };
  }
  (battle as any).state_snapshot = {
    ...((battle as any).state_snapshot || {}),
    roles: snapRoles,
    hostId: (battle as any).hostId || null,
  };
  // 重新写入以触发 PushBattleStore.set → 自动 saveBattleSnapshot 落库
  battleStore.set(battleId, battle);

  // ★ 2.0B.1 战斗初始化：将所有对局单位显式注册进装备耐久管理器。
  // 数据真相源为 unit.equipState（活路径），register 将耐久快照载入 _state，
  // 供结算时 applyDamage / consumeWeaponDurability 与 K1 lockDurability 读写。
  // （注册自带自动守卫：若结算时仍未注册，耐久模块会按 equipState 即时装载。）
  try {
    const edMgr = getEquipmentDurabilityManager();
    const initUnits = Array.isArray(pendingUnits) ? pendingUnits.slice() : [];
    if (battle.units && typeof (battle.units as any).forEach === 'function') {
      (battle.units as any).forEach((u: any) => { if (u) initUnits.push(u); });
    } else if (battle.units && typeof (battle.units as any).values === 'function') {
      (battle.units as any).values().forEach((u: any) => { if (u) initUnits.push(u); });
    }
    initUnits.forEach((u: any) => { try { edMgr.register(u); } catch (_) { /* 单个单位注册失败不影响整体 */ } });
  } catch (_) { /* 耐久注册失败不应阻断开局 */ }

  logger.info({ msg: `[Gateway:3006] [seedRoomBattle] battle=${battleId} 预置部署池 ${((battle as any).pendingUnits || []).length} 个单位；hostId=${hostId || '缺省'}；factionRolesConfig=${factionRolesConfig ? '已注入' : '缺省'}；快照角色数=${Object.keys(snapRoles).length}` });
}

// 清除内存中的对局（房间删除/对局解散时调用，由 rooms 路由在 dominator 或房主删除房间时触发）
export function clearBattle(battleId: string): void {
  if (battleStore.has(battleId)) {
    battleStore.delete(battleId);
    logger.info({ msg: `[Gateway:3006] [clearBattle] 已清除内存对局 battle=${battleId}` });
  }
}

// B-4 Macro 边界：pending-units 提交入口全量 safeParse（units 数组必填）
router.post('/api/combat/:battleId/pending-units', authenticate, validateBody(z.object({ units: z.array(z.any()).min(1) })), (req: Request, res: Response) => {
  const { battleId } = req.params;
  const { units: rawUnits } = req.body || {};

  if (!rawUnits || !Array.isArray(rawUnits)) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'units 数组为必填项' });
    return;
  }

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  // A7 落库前装备形状 sanitize（3 槽位 + damage_kind_modifiers 归一）
  const sanitizedUnits = rawUnits.map((u: any) => {
    const statsObj = (typeof u?.stats === 'string') ? safeParseValue(u.stats) : (u?.stats || {});
    const baseHp = (statsObj && typeof statsObj.hp === 'number' && statsObj.hp > 0) ? statsObj.hp : 100;
    const sizedHp = applySizeHp(baseHp, u?.size || 'm');
    return {
      ...u,
      equipment: sanitizeEquipment(u?.equipment),
      // 顶层 hp/maxHp 同源修正，供前端直接读取（避免部署池单位误判阵亡标灰）
      hp: (typeof u?.hp === 'number' && u.hp > 0) ? u.hp : sizedHp,
      maxHp: (typeof u?.maxHp === 'number' && u.maxHp > 0) ? u.maxHp : sizedHp,
    };
  });

  // 将待部署单位存入沙盒（deploy 阶段正式注入战场坐标）
  (battle as any).pendingUnits = sanitizedUnits;

  logger.info({ msg: `[Gateway:3006] [PENDING UNITS] 战局 ${battleId} 已接收 ${rawUnits.length} 个待部署单位` });

  res.json({
    success: true,
    battleId,
    pendingCount: rawUnits.length,
  });
});

// ============================================
// 战斗状态端点（原有）
// ============================================

/**
 * GET /api/combat/:battleId/state
 * 拉取战局状态快照（★ P0-3：鉴权 + 视角裁切）
 *
 * 鉴权口径（authenticateOptional）：
 *   - 无 token      → 放行，按「观众」裁切（只拿非隐匿单位）
 *   - 有效 token    → 按身份裁切（dominator/referee 全量；本局阵营指挥 = 自家隐匿 + 全场非隐匿）
 *   - 无效/过期 token → 401（不降级为观众，防伪造探测）
 * 视角只由 JWT 推导，**不接受** ?viewer= / ?userId= 之类的 query 覆盖。
 */
router.get('/api/combat/:battleId/state', authenticateOptional, (req: Request, res: Response) => {
  const battleId = req.params.battleId;
  const battle = requireBattle(battleId);

  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  // D3 兜底：清除过期僵尸 pending（timer 未触发时的双保险）
  reapStalePending(battle);

  // ★ 唯一出口：视角裁切 + Map→Record 序列化（含 pendingSurprise 的可见性过滤）
  res.json(stateViewFor(battle, req));
});

/**
 * POST /api/combat/:battleId/initialize
 * 初始化战局快盒 — 所有单位注入 action_points = { MOVE: 1, ATTACK: 2, DEFEND: 1 }
 */
router.post('/api/combat/:battleId/initialize', authenticate, (req: Request, res: Response) => {
  const battleId = req.params.battleId;
  const { map, units: rawUnits } = req.body;

  if (!map || !rawUnits || !Array.isArray(rawUnits)) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'map 和 units 数组为必填项' });
    return;
  }

  if (battleStore.has(battleId)) {
    res.status(409).json({ error: 'BATTLE_EXISTS', message: `战局 ${battleId} 已存在` });
    return;
  }

  // ★ B.7 Gateway 预注入校验器：难度归一化 + H-Safe 数值护栏
  // 在进入引擎 zygote 前，对 difficulty 与所有单位的数值（currentStats / statusEffects）
  // 做合法化与钳制，阻断词链条目/快照造成的属性爆炸或负值穿透。
  const guard = preInjectBattleGuards(req.body);

  const units: BattleUnit[] = guard.units.map((u: any) => {
    const bu = createBattleUnit({
      unitId: u.unitId,
      matrixId: u.matrixId,
      ownerId: u.ownerId,
      position: u.position as HexCoord,
      // 防御性解析：DB 字段可能为 TEXT 字符串
      currentStats: safeParseValue(u.currentStats) as UnitStats,
      skills: safeParseValue(u.skills) ?? [],
      statusEffects: safeParseValue(u.statusEffects) ?? [],
      // 🟢 默认注入标准行动点积木
      actionPoints: u.actionPoints,
      // Phase 30-Cover: 战场端渲染补全字段
      faction: u.faction,
      // 方案A：重载/快照载入时同样写入轮转角色
      role: resolveRole(u.factionRoles, u.faction),
      name: u.name,
      codename: u.codename,
      unitCode: u.unitCode ?? u.codename,
      type: u.type,
      viewUrls: (() => { const v = safeParseValue(u.view_urls ?? u.viewUrls); return (v && typeof v === 'object') ? v : undefined })(),
      // 单位体型（体积）：透传，缺省 m
      size: u.size,
      // 机体基础属性（编辑器原始值）：射击/格斗/机动，供前端单位卡片展示
      main_射击: u.main_射击,
      main_格斗: u.main_格斗,
      main_机动: u.main_机动,
      // ★ M5（2026-09-19）：补齐 parts 透传。
      //   此前 initialize 建单位时不传 parts → buildEquipmentFromParts(undefined) → equipState 为空，
      //   导致从快照/重载恢复的战斗里，装备耐久、独立 HP、防具抗性全部失效（与 deploy-unit 不一致）。
      //   与 deploy-unit（本文件约 3321 行）保持同源：attributes.parts 优先，回退顶层 parts。
      parts: safeParseValue(u.attributes)?.parts ?? safeParseValue(u.parts) ?? undefined,
      // ★ M3/U1：词条装配透传（归属门控依据）；兼容直接放在 attributes 内
      equipped_tags: Array.isArray(u.equipped_tags) ? u.equipped_tags
        : (safeParseValue(u.attributes)?.equipped_tags ?? undefined),
    });
    // 登场即隐匿：从存档/快照载入的偷袭单位同样开局即隐匿
    if (isStealthCapableUnit(u, u.factionRoles)) applySpawnStealth(bu);
    return bu;
  });

  const battle = createBattleState({
    id: battleId,
    map,
    units,
    factionTurnOrder: (req.body && Array.isArray(req.body.factionTurnOrder)) ? req.body.factionTurnOrder as string[] : [],
    factionRoles: (req.body && req.body.factionRoles && typeof req.body.factionRoles === 'object') ? req.body.factionRoles : {},
  });

  battleStore.set(battleId, battle);

  logger.info({ msg: `[Gateway:3006] [BATTLE INIT] 战局 ${battleId} 已初始化，${units.length} 个单位就位 | action_points: { MOVE: 1, ATTACK: 2, DEFEND: 1 }` });

  res.json({
    success: true,
    battleId,
    unitCount: units.length,
    phase: battle.phase,
  });
});

/**
 * POST /api/combat/:battleId/action-points/consume
 *
 * ★ M38（用户裁决 2026-12-07）：本接口**保留**，但定位改为「裁判改写通道」，不是玩家接口。
 *   用途：遇到特殊局面，裁判可跳过核心计算程序，直接对战场上任意机体（含敌方）的战术数值
 *        手动增减。当前覆盖**行动点**；HP / 装备耐久余额同属这条通道的后续扩展项（尚未施工）。
 *   三条纪律（缺一不可）：
 *     ① 身份：只认 referee（裁判）/ dominator（主宰）。未登录 401，玩家 403 —— 严禁再退回只挡未登录。
 *     ② 双向：amount 正数 = 扣减，负数 = 回补（回补同样受上限钳制，不是无限加）。
 *     ③ 上限 = 该单位**登场时**的行动点（action_points_initial），下限 0。
 *        绝不允许借裁判通道把行动力堆到超过出场值。
 *   审计：每次改写都落 logger（操作者 / 单位 / 桶 / 改前改后），事后可追。
 *   铁律：**不得**被任何常规动作链路当作扣点手段 —— 常规扣点一律走各自结算处的 consumeActionPoint。
 */
router.post(
  '/api/combat/:battleId/action-points/consume',
  authenticate,
  requireRole(UserRole.REFEREE, UserRole.DOMINATOR),
  (req: Request, res: Response) => {
    const { battleId } = req.params;
    const { unitId, action, amount = 1 } = req.body;

    const battle = requireBattle(battleId);
    if (!battle) {
      res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
      return;
    }

    const unit = battle.units.get(unitId);
    if (!unit) {
      res.status(404).json({ error: 'UNIT_NOT_FOUND' });
      return;
    }

    const key = String(action ?? '');
    const knownKeys = Object.keys({ ...DEFAULT_ACTION_POINTS, ...(unit.action_points || {}) });
    if (!key || !knownKeys.includes(key)) {
      res.status(400).json({
        error: 'INVALID_ACTION',
        message: `未知的行动点类型 ${key || '(空)'}，本局可用：${knownKeys.join(' / ')}`,
      });
      return;
    }
    const delta = Number(amount);
    if (!Number.isFinite(delta) || delta === 0) {
      res.status(400).json({
        error: 'INVALID_AMOUNT',
        message: `amount 必须是非零数字（正数扣减 / 负数回补），收到 ${String(amount)}`,
      });
      return;
    }

    // 上限：登场值（老战局缺该字段 → 回退默认值，绝不回退到「当前值」以免把上限锁死）
    const ceilRaw = unit.action_points_initial?.[key] ?? DEFAULT_ACTION_POINTS[key] ?? 0;
    const ceil = Number(ceilRaw);
    const before = Number(unit.action_points?.[key] ?? 0);
    const after = Math.min(ceil, Math.max(0, before - delta));
    unit.action_points = { ...(unit.action_points || {}), [key]: after }; // AP-WRITE:referee

    logger.info({
      msg: `[REFEREE][M38] 行动点改写 战局 ${battleId} 单位 ${unitId} ${key} ${before} → ${after}`
        + `（请求 ${delta > 0 ? '扣' : '补'} ${Math.abs(delta)}，上限 ${ceil}）`
        + ` 操作者 ${(req as any).auth?.username ?? (req as any).auth?.userId ?? '?'}`
        + `(${(req as any).auth?.role ?? '?'})`,
    });

    battleStore.set(battleId, battle); // 触发实时推送：裁判改写立即同步给所有客户端

    res.json({
      success: true,
      unitId,
      action: key,
      // consumed 沿用旧字段名（正数=扣减量，负数=回补量），兼容既有调用方；clamped 表示是否被上下限吃掉
      consumed: delta,
      before,
      remaining: unit.action_points,
      ceiling: ceil,
      clamped: before - delta !== after,
      by: 'referee',
    });
  },
);

/**
 * GET /api/combat/:battleId/action-points/:unitId
 * 查询单位当前行动点状态
 */
router.get('/api/combat/:battleId/action-points/:unitId', (req: Request, res: Response) => {
  const { battleId, unitId } = req.params;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    return;
  }

  const unit = battle.units.get(unitId);
  if (!unit) {
    res.status(404).json({ error: 'UNIT_NOT_FOUND' });
    return;
  }

  res.json({
    unitId,
    action_points: unit.action_points,
    canMove: hasActionPoints(unit, 'MOVE'),
    canAttack: hasActionPoints(unit, 'ATTACK'),
  });
});

/**
 * POST /api/combat/:battleId/end-turn
 * 结束回合：重置所有单位行动点为 { MOVE: 1, ATTACK: 2, DEFEND: 1 }
 */
router.post('/api/combat/:battleId/end-turn', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    return;
  }

  const order = battle.factionTurnOrder || [];
  if (order.length === 0) {
    // 兼容旧战局（无阵营顺序）：退化为全重置 + turn+1
    resetAllActionPoints(battle);
    battle.turn += 1;
    const victoryResultLegacy = evaluateVictory(battle);
    if (victoryResultLegacy.victory) {
      (battle as any).status = 'finished';
      clearBattleSnapshot(battleId); // 隐患二：终局清快照，避免 SQLite 膨胀
    }
    return res.json({
      success: true,
      battleId,
      turn: battle.turn,
      round: battle.round,
      activeFaction: battle.activeFaction,
      victory: victoryResultLegacy,
      message: '无阵营顺序配置，行动点已统一重置',
    });
  }

  // 角色制轮转：迁移旧模型 + 跳过空角色 + 跨末尾进入新一轮
  ensureTurnModel(battle);
  const endedFaction = battle.activeFaction; // 记录刚结束的阵营，回合末清除其 Buff
  // ★ P0-5 奇袭代价消费点：advanceTurn 内部已调用 skipDebtTurns（按单位跳过），
  //   此处只做日志；adv.skippedUnits 即本轮被跳过行动的单位。
  const adv = advanceTurn(battle);
  if (adv.skippedUnits.length > 0) {
    logger.info({ msg: `[Gateway:3006] [SURPRISE DEBT] 战局 ${battleId} 跳过欠债单位回合: ${adv.skippedUnits.join(',')}` });
  }
  // 若新阵营的存活单位**全员**被欠债跳过（全部 standby），沿用既有「全员待机自动跳轮」通道
  //   继续推进到下一个能动的阵营；maybeAutoAdvance 内部自处理新一轮副作用（不重复 applyNewRoundEffects）。
  {
    const maxHops = Math.max(1, (battle.factionTurnOrder || []).length) * 2;
    for (let hop = 0; hop < maxHops; hop++) {
      if (!maybeAutoAdvance(battle)) break;
    }
  }
  // Phase E：on_action_order_changed 点火（行动序切换后）—— 供行动债/结算序反应器接管
  fireReaction('on_action_order_changed', {
    battleState: battle,
    newCurrentFaction: battle.currentFaction,
    newTurn: battle.turn,
    advanceResult: adv,
  });
  // 回合末清账（原「扣 1 点 ATTACK」的 nextTurnApPenalty 通道已删除）：
  //   ① 红骰机动惩罚是一次性的，到自己回合末即失效（未移动也不跨回合留存）；
  //   ② 解除奇袭债锁，允许下次再触发奇袭。
  if (endedFaction) {
    for (const u of battle.units.values()) {
      if (u.faction !== endedFaction) continue;
      (u as any).nextTurnMovePenalty = 0;
      (u as any).surpriseDebtLock = false;
    }
  }
  // 回合末清除：对被结束阵营的单位 tick Buff（本功能机动 Buff + 既有 defense/attack Buff 一并清理，拔出萝卜带出泥）
  if (endedFaction) {
    for (const u of battle.units.values()) {
      if (u.faction === endedFaction) {
        BuffManager.tickBuffs(u); BuffManager.tickStatus(u);
        // ★ st:new 2026-09-22：on_buff_expire 点火（Buff 过期瞬间）—— 暂无 handler，预留挂接点
        fireReaction('on_buff_expire', { battleState: battle, unit: u });
      }
    }
    // Phase B：on_turn_end 点火（刚结束阵营的回合末）—— 供结算类反应器接管
    fireReaction('on_turn_end', { battleState: battle, endedFaction, endedUnits: Array.from(battle.units.values()).filter((u: any) => u.faction === endedFaction) });
  }
  // 新一轮：空投生成与拾取结算（行动点已在 advanceTurn 内统一重置）
  if (adv.isNewRound) applyNewRoundEffects(battle);
  // 单阵营结束：不重置 AP，仅切换 activeFaction（新一轮已在 advanceTurn 内重置）

  // 实时胜利条件结算（回合切换后可能触发，如据守满轮/全歼）
  const victoryResult = evaluateVictory(battle);
  if (victoryResult.victory) {
    (battle as any).status = 'finished';
    clearBattleSnapshot(battleId); // 隐患二：终局清快照，避免 SQLite 膨胀
  }

  logger.info({ msg: `[Gateway:3006] [TURN END] 战局 ${battleId} 阵营切换 → ${battle.activeFaction} | Round ${battle.round} | ${adv.isNewRound ? '统一重置AP' : '仅切换阵营'}` });

  battleStore.set(battleId, battle); // 触发实时推送：阵营切换/AP 重置/胜利判定

  // Phase 6：若下一个行动角色属于 AI 控制，则异步驱动 AI 回合（不阻塞本次 HTTP 响应）。
  // runAiTurn 内部每步都会 battleStore.set 推送全量快照，客户端据此平滑播放敌方行动。
  const nextRole = battle.activeFaction;
  if (!victoryResult.victory && Array.isArray(battle.aiRoles) && battle.aiRoles.includes(nextRole)) {
    // fire-and-forget：AI 回合与 HTTP 响应并行，客户端通过 WS 增量快照接管表现层
    Promise.resolve().then(() => runAiTurn(battle, nextRole)).catch((e) => {
      logger.error({ msg: `[ai/turn/dispatch] ${ (e as any)?.message }` });
    });
  }

  res.json({
    success: true,
    battleId,
    turn: battle.turn,
    round: battle.round,
    activeFaction: battle.activeFaction,
    activeFactionIndex: battle.activeFactionIndex,
    factionTurnOrder: battle.factionTurnOrder,
    message: adv.isNewRound
      ? `进入第 ${battle.round} 轮，行动点已统一重置`
      : `切换到阵营 ${battle.activeFaction}`,
      victory: victoryResult,
  });
});

/**
 * Phase 29-P2: 伤害计算端点（技能测试 / 正式伤害管道）
 */
router.post('/api/combat/:battleId/damage', async (req: Request, res: Response) => {
  const { battleId } = req.params;
  const { caster, target, clauses } = req.body;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    return;
  }

  if (!caster || !target || !clauses) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'caster, target, clauses 为必填项' });
    return;
  }

  try {
    const { computeDamage } = await import('../damagePipe.js');
    const result = computeDamage(
      clauses,
      caster as BattleUnit,
      target as BattleUnit,
      () => Math.floor(Math.random() * 6) + 1,
    );
    res.json({ success: true, result });
  } catch (err) {
    logger.error({ msg: `[Gateway:3006] [DAMAGE ERROR] 战局 ${battleId}: ${ err }` });
    res.status(500).json({ success: false, error: String(err) });
  }
});

/**
 * 桥接 .cjs 核心战斗引擎：将网关 BattleUnit 适配为 skillExecutor 期望的扁平化单位形状。
 */
function toExecutorUnit(u: any): any {
  const s = u?.currentStats || u?.stats || {};
  return {
    id: u?.unitId ?? u?.id,
    q: u?.position?.q ?? u?.q ?? 0,
    r: u?.position?.r ?? u?.r ?? 0,
    hp: s.hp ?? 0,
    max_hp: s.maxHp ?? s.max_hp ?? s.hp ?? 0,
    attack: s.attack ?? 0,
    melee: s.attack ?? s.melee ?? 0,
    ranged: s.attack ?? s.ranged ?? 0,
    defense: s.defense ?? 0,
    // ★ 2026-08-06 契约修复：前端计算并落库 stats.armor，damagePipe 也确实读 armor 参与减伤，
    //   但此转换层此前未透传 → 引擎内 armor 恒 undefined，护甲属性全程无效。
    armor: s.armor ?? 0,
    shield: s.shield ?? 0,
    mobility: s.mobility ?? 0,
    // A 修复：faction 表达政治/战局阵营（earth/balon...），ownerId 仅表达玩家归属，二者彻底分离
    faction: u?.faction ?? u?.ownerId ?? 'neutral',
    // B&C 收敛：统一以 snake_case 透传引擎，兼容上游 camel（evasion/accuracy/max_hp）命名
    evasion_mod: s.evasion_mod ?? s.evasion ?? 0,
    accuracy_mod: s.accuracy_mod ?? s.accuracy ?? 0,
    equipment: u?.equipment ?? {},
    equipState: u?.equipState ?? [],
    has_moved: u?.has_moved ?? false,
    stealth: u?.stealth ?? false,
    z: u?.z ?? u?.height ?? 0,
    height: u?.height ?? 0,
    skills: u?.skills ?? [],
    // 结构化 statusEffects（自动化技能统一模型）——传入引擎供动态提取
    statusEffects: (u && Array.isArray(u.statusEffects)) ? [...u.statusEffects] : [],
    // 体型（体积）：透传给引擎以计算体型克制减伤/机动补偿
    size: u?.size ?? 'm',
    // ★ A-5 (A-2)：活路径元信息 _meta（含 C-6 lockedDurability）必须透传引擎，
    // 否则引擎结算副本丢失状态锁，导致"已锁装备被维修/复用"的幽灵行为。
    // 结构化克隆避免引擎改副本污染内存态。
    _meta: u?._meta ? structuredClone(u._meta) : undefined,
  };
}

/**
 * 将引擎结算产生的 statusEffects 变更写回战局单位：
 *  - 始终以引擎返回的 exeCaster/exeTarget（其 statusEffects 已被引擎按统一模型修改）为准写回真实单位；
 *  - 消费被命中触发的 status（result.triggered_status）层数（counter 模式 remaining--，归零移除）。
 * 引擎保持纯函数（不回写），此处负责把"单向数据管道"的末端结果落盘。
 */
function applyStatusEffectsWriteback(casterUnit: any, exeCaster: any, targetUnit: any, exeTarget: any, result: any) {
  const ids = (result && result.triggered_status) || [];
  if (exeCaster && casterUnit) {
    BuffManager.consumeStatuses(exeCaster, ids);
    casterUnit.statusEffects = exeCaster.statusEffects;
    // ★ 闭环：引擎可能在 _meta.flags 写入阻断/状态锁等标记（如 block_movement），
    //   必须回写真实单位，否则 /move 等消费侧读不到。structuredClone 避免副本污染。
    if (exeCaster._meta) casterUnit._meta = structuredClone(exeCaster._meta);
  }
  if (exeTarget && targetUnit) {
    BuffManager.consumeStatuses(exeTarget, ids);
    targetUnit.statusEffects = exeTarget.statusEffects;
    if (exeTarget._meta) targetUnit._meta = structuredClone(exeTarget._meta);
  }
}

/**
 * POST /api/combat/:battleId/skill
 * 桥接 services/combat-service 的 .cjs 核心战斗引擎执行技能施法/结算。
 * 真实战斗路径现经 .cjs（含海豹骰子掷骰 + 多分支命中），替代此前未在生产生效的 TS 死代码。
 *
 * Body（沿用 /damage 约定的「客户端直传单位对象」模式）：
 *  - skillType: string (必填)        词条库技能 key
 *  - caster: object (必填)            施法单位（扁平化形状；或提供 casterUnitId 从战局取）
 *  - target: object (可选)            目标单位（self/无目标技能可省略；或提供 targetUnitId）
 *  - context: object (可选)           附加上下文（allUnits / battleState 等，透传给 .cjs）
 *  - skillDefinition: object (可选)   内联技能定义（has_dice + dice_branches 等），
 *        请求级注入 .cjs 实时 config，用于测试掷骰分支而不污染持久配置
 *  - casterUnitId / targetUnitId: string (可选) 从内存战局取单位并回写伤害/治疗
 */
// 注：原 resolveSkillRange() 已移除。射程判定统一由前端"选中目标"阶段（getSkillRange + validTargets 门控）权威完成，
// 结算端不再重复解析/校验距离，避免两套数据源不一致导致合法目标被 OUT_OF_RANGE 误杀（距离坍缩）。

// ============================================================
// 武器类装备机动值加成（机动差公式扩展）
// 规则：若攻击来源是武器类装备（技能槽 left/right/extra，或基础 melee/ranged 攻击），
// 则攻击方机动值需叠加该武器(们)的机动值，再与防御方机动做差。
// 攻击方机动优势带来的增伤由引擎封顶 +4；防御方优势减伤无上限。
// ============================================================
const WEAPON_SLOTS = ['left', 'right', 'extra'];

/**
 * ★ C-6：装备活路径统一 helper。
 * 返回未损毁且耐久 > 0 的装备列表（拦截 destroyed / durability<=0），
 * computeWeaponMobilityBonus 与 getEquipmentAttackStat 共用，消除重复拦截逻辑。
 */
function activeEquip(exeCaster: any): any[] {
  const eq = (exeCaster && exeCaster.equipState) || [];
  return eq.filter((e: any) => e && !e.destroyed && (e.durability ?? 0) > 0);
}

/** ★ C-6：装备槽位是否已被锁定（lockedDurability 状态锁） */
function isEquipmentLocked(unit: any, slotKey: string): boolean {
  const locked = unit?._meta?.lockedDurability;
  return !!(locked && locked[slotKey]);
}

/** ★ C-6：锁定装备槽位（三写原子：destroyed=true / durability=0 / _meta.lockedDurability[slot]=true） */
function applyEquipmentLock(unit: any, slotKey: string): void {
  if (!unit) return;
  const eq = unit.equipState || (unit.equipState = []);
  const target = eq.find((e: any) => e && String(e.slot || '') === slotKey);
  if (target) {
    target.destroyed = true;
    target.durability = 0;
  }
  unit._meta = unit._meta || { lockedDurability: {} };
  unit._meta.lockedDurability = unit._meta.lockedDurability || {};
  unit._meta.lockedDurability[slotKey] = true;
}

function coverageEquipmentSlot(blockedBy: string): string | null {
  if (blockedBy === '全覆式装甲') return 'special_full_armor';
  if (blockedBy === '抗性涂层') return 'special_coating';
  return null;
}

function serializeUsedMatchSkills(battle: any): string[] {
  const used = battle && battle.usedMatchSkills;
  if (Array.isArray(used)) return [...new Set(used.map((v: any) => String(v)))];
  if (used instanceof Set) return [...used].map((v: any) => String(v));
  if (used instanceof Map) return [...used.keys()].map((v: any) => String(v));
  if (used && typeof used === 'object') {
    return Object.keys(used).filter((k) => used[k] === true || Number(used[k]) > 0);
  }
  return [];
}

function computeWeaponMobilityBonus(exeCaster: any, skillSlot: any): { mobility: number; isWeapon: boolean } {
  const eq = activeEquip(exeCaster);
  // 2.0B.2：已损毁（destroyed）或耐久归零的武器不再提供任何机动加成（由 activeEquip 拦截）
  const weapons = eq.filter((e: any) => e && (e.type === '武器' || e.type === 'weapon' || String(e.type || '').toLowerCase() === 'weapon'));
  if (!weapons.length) return { mobility: 0, isWeapon: false };
  // 是否武器来源：基础攻击(skillSlot 为空)或技能槽属于武器槽
  const isWeapon = !skillSlot || WEAPON_SLOTS.includes(skillSlot);
  if (!isWeapon) return { mobility: 0, isWeapon: false };
  // 优先按技能槽匹配具体武器；无法匹配则汇总所有武器机动
  let list = weapons as any[];
  if (skillSlot && WEAPON_SLOTS.includes(skillSlot)) {
    const matched = weapons.filter((w: any) => {
      const s = String(w.slot || '');
      const bare = s.replace(/_hand$/, '');
      return s.includes(skillSlot) || bare.includes(skillSlot) || skillSlot.includes(bare) || bare === skillSlot;
    });
    if (matched.length) list = matched;
  }
  const mobility = list.reduce((a: number, w: any) => a + Number(w.mobility || 0), 0);
  return { mobility, isWeapon: true };
}

// ============================================
// 装备携带技能的基础伤害加成：若发动的技能由装备(武器/防具/载具/背包)携带，
// 则叠加该装备的 格斗/射击 值（仅按技能来源槽位匹配的具体装备计入；机体槽不计入，避免与基础值重复）。
// ============================================
const EQ_TYPES = ['武器', '防具', '载具', '背包'];
function getEquipmentAttackStat(casterUnit: any, skillSlot: any, isRanged: boolean): number {
  const parts = (casterUnit && casterUnit.parts) || null;
  if (!parts || !skillSlot) return 0;
  // 2.0B.2：已损毁或耐久归零的装备槽，其攻击加成一律失效（由 activeEquip 给出活路径列表）
  const active = activeEquip(casterUnit);
  const disabledSlots = new Set<string>();
  active.forEach((e: any) => {
    if (e.slot) disabledSlots.add(String(e.slot));
    if (e.name) disabledSlots.add(String(e.name));
  });
  const bare = String(skillSlot).replace(/_hand$/, '');
  let total = 0;
  for (const p of Object.values(parts) as any[]) {
    if (!p || typeof p !== 'object') continue;
    const t = String(p.normalizedType || p.type || '').trim();
    if (!EQ_TYPES.includes(t)) continue; // 仅装备类计入（机体不计入，避免与基础值重复）
    const ps = String(p.slot || '');
    if (disabledSlots.has(ps) || disabledSlots.has(String(p.name || ''))) continue; // 2.0B.2：损毁槽不计入攻击
    const pb = ps.replace(/_hand$/, '');
    const matched = ps === skillSlot || pb === bare || ps.includes(bare) || bare.includes(pb);
    if (!matched) continue;
    const v = isRanged ? (p.射击 ?? p.ranged ?? 0) : (p.格斗 ?? p.melee ?? 0);
    total += Number(v) || 0;
  }
  return total;
}

// ============================================
/** 词条解析（与 /skill 既有口径一致：key → canonical_key → 单位自带技能副本） */
function resolveSkillGlossaryEntry(skillKey: any, skillId: any, casterBattleUnit: any): any {
  const skills: Record<string, any> = (getGlossaryConfig()?.skills || {}) as Record<string, any>;
  const owned = (casterBattleUnit?.skills || []).find(
    (s: any) => s && (s.id === skillKey || s.key === skillKey || s.skill_key === skillKey || s.id === skillId),
  );
  return skills[skillKey]
    || (owned && (skills[owned.key] || skills[owned.canonical_key]))
    || owned
    || null;
}

/**
 * ★ M40（用户裁决 2026-12-07）：「**AP 以配置为准**」。
 *
 * 背景：文档里的 AP 列是项目后期才补的，配置里的 ap_cost 才是早期就存在的口径，
 *   两者长期不同源。用户裁定以**配置**为准，文档让位（历史冲突已作废）。
 *
 * 因此这里**不再有白名单、不再有"哪三条特殊"**：
 *   · 配置写几分就扣几分（cost.ap 由 configLoader 从 ap_cost / engine_meta.ap_cost 归一）；
 *   · 缺失或非数字 → **0**，不在代码里替配置编默认值，否则又造出第二套口径；
 *   · 预检与扣减共用同一个 resolveSkillApCost，只有一处真相。
 *
 * 若某个词条不想耗 AP，正确做法是**改配置**，不是回来加白名单。
 */
function resolveSkillApCost(entry: any): number {
  const n = Number(entry?.cost?.ap);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

// ★ M34（用户裁决 2026-12）：「需要设置登录才能操作，否则只能旁观」——
//   写接口（/attack /skill /stealth）一律强制 authenticate（无 token → 401）；
//   只读的 GET /state 仍走 authenticateOptional（旁观必须仍能看，这是用户明确要的）。
//   靶场页路由 /test-range/:id? 带 meta.requiresAuth:true，用户必然已登录；client.js 拦截器自动附 token。
router.post('/api/combat/:battleId/skill', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const {
    skillType,
    caster,
    target,
    context,
    skillDefinition,
    casterUnitId,
    targetUnitId,
    targetCoord,
    // 兼容前端真实攻击载荷字段名（NewBattleView.executeAttack / executeSkillAttack）
    attacker_id,
    target_id,
    skill_id,
    attack_type,
    aoe_dir,
  } = req.body || {};

  // skillType 可由前端 skill_id（UUID）或 attack_type（melee/ranged）兜底
  const skillKey = skillType || skill_id || attack_type || null;

  if (!skillKey) {
    res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'skillType 为必填项' });
    return;
  }

  const battle = requireBattle(battleId);
  if (!battle) { res.status(404).json({ success: false, error: 'BATTLE_NOT_FOUND' }); return; }

  let safeTargetCoord: { q: number; r: number } | null = null;
  if (targetCoord !== undefined && targetCoord !== null) {
    if (targetUnitId || target_id) {
      res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'targetCoord 与 targetUnitId/target_id 不能同时提供' });
      return;
    }
    const q = targetCoord?.q;
    const r = targetCoord?.r;
    const mapBounds = battle?.map || context?.map || null;
    const mapWidth = Number(mapBounds?.width);
    const mapHeight = Number(mapBounds?.height);
    if (!Number.isInteger(q) || !Number.isInteger(r)) {
      res.status(400).json({ success: false, error: 'INVALID_COORD', message: 'targetCoord.q/r 必须为整数' });
      return;
    }
    if (!Number.isInteger(mapWidth) || !Number.isInteger(mapHeight) || mapWidth <= 0 || mapHeight <= 0) {
      res.status(400).json({ success: false, error: 'MAP_BOUNDS_UNAVAILABLE', message: '战局地图缺少有效宽高' });
      return;
    }
    if (q < 0 || r < 0 || q >= mapWidth || r >= mapHeight) {
      res.status(400).json({ success: false, error: 'OUT_OF_BOUNDS', message: 'targetCoord 超出地图范围' });
      return;
    }
    safeTargetCoord = { q, r };
  }

  let exeCaster: any;
  let exeTarget: any = null;
  let writeBackTarget: any = null;
  let casterBattleUnit: any = null;

  const casterId = casterUnitId || attacker_id;
  const targetId = targetUnitId || target_id;
  let passiveLogsSkill: any[] = [];

  if (casterId) {
    if (!battle) { res.status(404).json({ success: false, error: 'BATTLE_NOT_FOUND' }); return; }
    const u = battle.units.get(String(casterId));
    if (!u) { res.status(404).json({ success: false, error: 'CASTER_UNIT_NOT_FOUND' }); return; }
    exeCaster = toExecutorUnit(u);
    casterBattleUnit = u;
    // 被动调度器：技能施放单位开始行动时按 trigger 条件自动发动被动技能
    passiveLogsSkill = evaluatePassives(u, battle);
    // 阵营轮转门控（角色制）：仅当前行动角色的单位可攻击；单人沙盒模式放开
    ensureTurnModel(battle);
    const owners = new Set<string>();
    for (const su of battle.units.values()) if (su.ownerId) owners.add(su.ownerId);
    if (owners.size > 1 && battle.activeFaction && !canIssueCommand(battle, u, (req as any).user)) {
      res.status(400).json({ success: false, error: 'NOT_YOUR_TURN', message: `当前行动阵营为 ${battle.activeFaction}` });
      return;
    }
  } else if (caster) {
    exeCaster = caster;
  } else {
    res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: '需提供 casterUnitId/caster' });
    return;
  }

  if (safeTargetCoord) {
    // 格子目标只作为范围原点，绝不写回单位 HP。
    exeTarget = { ...safeTargetCoord };
  } else if (targetId) {
    if (!battle) { res.status(404).json({ success: false, error: 'BATTLE_NOT_FOUND' }); return; }
    const u = battle.units.get(String(targetId));
    if (!u) { res.status(404).json({ success: false, error: 'TARGET_UNIT_NOT_FOUND' }); return; }
    exeTarget = toExecutorUnit(u);
    writeBackTarget = u;
  } else if (target) {
    exeTarget = target;
  }

  // ★ M40（用户裁决 2026-12-07「AP 以配置为准」）：不再有白名单，全部按词条配置的 cost.ap 扣。
  //   - 取值：resolveSkillApCost(词条)，缺失即 0；预检与扣减同源，唯一开关仍是 skillApCost。
  //   - 扣桶：复用现成的 ATTACK 桶（DEFAULT_ACTION_POINTS 只有 MOVE/ATTACK/DEFEND，
  //     新增 SKILL 桶会连带改回合重置与前端 AP 显示，风险不成比例）。
  //   - 时机：结算完成后扣（M39，见下方 consume）；这里只做预检，不足直接 400，绝不静默放行。
  //   - 想调整某词条的消耗：改配置，不改代码。
  let skillApCost = 0;
  if (casterBattleUnit) {
    const apEntry = resolveSkillGlossaryEntry(skillKey, skill_id, casterBattleUnit);
    skillApCost = resolveSkillApCost(apEntry);
    if (skillApCost > 0 && !hasActionPoints(casterBattleUnit, 'ATTACK', skillApCost)) {
      res.status(400).json({
        success: false,
        error: 'NOT_ENOUGH_AP',
        message: `动作点不足：${skillKey} 需要 ${skillApCost} 点攻击动作点，当前剩余 ${casterBattleUnit.action_points?.ATTACK ?? 0} 点`,
      });
      return;
    }
  }

  // ★ Phase 31-RangeNormalize：射程判定由前端"选中目标"阶段权威完成（getSkillRange + validTargets 门控），
  // 网关层不重复校验（避免双重拒绝：前端已选 + 内部 executeUniversalSkill 已用 isTargetInRange 兜底）。
  // 内部路径（反击/决斗/治疗等）经 executeUniversalSkill 内的 isTargetInRange 统一校验，
  // 三端共用 shared-kernel 纯函数，杜绝口径分叉。选中即视为已通过射程判定。

  try {
    // ★ C-6：E 组（装备携带）技能预检——若技能来源装备槽已被 lockedDurability 锁定，
    // 显式返回 EQUIPMENT_LOCKED，杜绝"武器已炸仍在放技能"的幽灵加成。
    const _skillSlot = (casterBattleUnit?.skills || []).find((s: any) => s && (s.id === skillKey || s.key === skillKey || s.skill_key === skillKey))?.slot;
    if (casterBattleUnit && _skillSlot && isEquipmentLocked(casterBattleUnit, _skillSlot)) {
      res.status(400).json({ success: false, error: 'EQUIPMENT_LOCKED', message: `装备槽 ${_skillSlot} 已损毁锁定，技能不可用` });
      return;
    }
    // ★ Week3：确定性掷骰入口——以 (battleId, round, nonce) 注入种子，使同一战斗同一步必产出相同掷骰序列，战报可重放。
    // nonce 为每战局独立递增计数器（模块级 Map 维护），保证单次攻击内部多次掷骰序列确定且不同攻击间互不干扰。
    if (!_battleDiceNonce.has(battleId)) _battleDiceNonce.set(battleId, 0);
    const diceNonce = _battleDiceNonce.get(battleId)! + 1;
    _battleDiceNonce.set(battleId, diceNonce);
    DiceService.setSeed(battleId, battle.round || 1, diceNonce);
    const executor = getSkillExecutor();
    // Phase B：on_attack_start 点火（攻击发起前、目标已锁定）—— 供决斗/掩护/ZOC 等反应器接管
    if (casterBattleUnit && writeBackTarget) {
      fireReaction('on_attack_start', {
        caster: casterBattleUnit, target: writeBackTarget, battle, skillKey,
        pendingAction: (battle as any).pendingAction || null,
      });
      // S2：补齐 on_attacked 点火（目标被攻击时）—— 此前仅登记于 GATEWAY_KNOWN_TRIGGERS 却从未点火
      fireReaction('on_attacked', {
        caster: casterBattleUnit, target: writeBackTarget, battle, skillKey,
        pendingAction: (battle as any).pendingAction || null,
      });
      // ★ st:new 2026-09-22：on_defended 点火（防御/格挡成功时）—— 暂无 handler，预留挂接点
      fireReaction('on_defended', {
        caster: casterBattleUnit, target: writeBackTarget, battle, skillKey,
        pendingAction: (battle as any).pendingAction || null,
      });
    }
    // Phase C：三型寿命管制（opt-in；仅 entry.cost.enforce===true 时拦截，默认不影响现有词条）
    if (casterBattleUnit && writeBackTarget) {
      const entry = (getGlossaryConfig().skills || {})[skillKey];
      if (entry) {
        const costCheck = checkCost(battle, casterBattleUnit, entry);
        if (!costCheck.ok) {
          res.status(400).json({ success: false, error: 'COST_LIMIT_REACHED', message: costCheck.reason });
          return;
        }
        (req as any).__costEntry = entry; // 结算成功后扣减
      }
    }
    // 武器类装备机动值加成：基础攻击(skillSlot 为空)或武器槽技能 → 叠加武器机动
    const ownedSkillForWeapon = (exeCaster?.skills || []).find((s: any) => s && (s.id === skillKey || s.key === skillKey || s.skill_key === skillKey || s.id === skill_id));
    const weaponInfo = computeWeaponMobilityBonus(exeCaster, ownedSkillForWeapon?.slot || null);
    const executorUnits = battle ? Array.from(battle.units.values()).map(toExecutorUnit) : (context?.allUnits || []);
    // 施法者必须与 allUnits 中的自身是同一对象，避免 include_caster 命中时防御消耗被后续写回覆盖。
    const executorCasterIndex = executorUnits.findIndex((u: any) => String(u?.id) === String(exeCaster?.id));
    if (executorCasterIndex >= 0) executorUnits[executorCasterIndex] = exeCaster;
    // 单位目标同样复用 allUnits 中的副本，避免多目标防御消耗被后续单目标状态写回覆盖。
    const executorTargetIndex = executorUnits.findIndex((u: any) => String(u?.id) === String(exeTarget?.id));
    if (executorTargetIndex >= 0 && writeBackTarget) exeTarget = executorUnits[executorTargetIndex];
    const result = executor.executeUniversalSkill(
      skillKey,
      exeCaster,
      exeTarget,
      {
        ...sanitizeSkillContext(context), // 阶段三：DTO 白名单剥离伪造战局字段，仅放行安全元数据
        allUnits: executorUnits,
        battleState: battle || context?.battleState || null,
        map: battle?.map || context?.map || null,
        targetCoord: safeTargetCoord,
        terrainMap: battle ? buildTerrainMap(battle) : (context?.terrainMap || null),
        weaponMobility: weaponInfo.mobility,
        isWeaponAttack: weaponInfo.isWeapon,
        // ★ M04 地图炮方向选择：前端显式 aoe_dir（1-6）透传给战斗引擎。
        //   与 /attack 共用 normalizeAoeDir，跨路由断言见文件顶部；非法值 → null 忽略不崩溃。
        aoe_dir: normalizeAoeDir(aoe_dir),
      },
      skillDefinition || null,
    );

    if (result?.code === 'ALREADY_USED_MATCH_SKILL' || result?.code === 'COVERAGE_CONSUMED_SKILL') {
      res.status(409).json({
        success: false,
        error: result.code,
        message: result.message,
        result,
      });
      return;
    }

    // ★ M39：行动点扣减已下移到本段结算**全部完成之后**（状态写回 / 破隐 / 胜负判定之后），
    //   见下方「M39 统一扣点时机」区块。此处只保留寿命消耗与诊断落盘。

    // Phase C：结算成功后扣减三型寿命（opt-in；entry.cost.enforce===true 才实际扣减）
    if ((req as any).__costEntry) {
      try { consumeCost(battle, casterBattleUnit, (req as any).__costEntry); } catch (_) { /* 不影响主链路 */ }
    }

    // ★ 2026-08-06 Phase 33-Contract：结算诊断落盘。
    //   引擎侧的 diagnostics（如 UNKNOWN_PREDICATE）在此同步到服务端 logger，
    //   前端经 result.diagnostics 渲染黄色警告条，彻底消除静默吞失败。
    if (result && Array.isArray((result as any).diagnostics) && (result as any).diagnostics.length) {
      const diags = (result as any).diagnostics;
      const level = diags.some((d: any) => d.level === 'error') ? 'error' : 'warn';
      logger[level]({
        msg: `[SKILL DIAGNOSTICS] 战局 ${battleId} 技能 ${skillKey}`,
        diagnostics: diags,
      });
    }

    // ★ Phase 32-AOE：多目标批量写回（形状驱动范围技能）
    //   当 result.targets 存在时遍历所有命中单位扣血 + 状态挂接；否则回落单目标写回。
    if (result && result.triggered !== false) {
      if (Array.isArray(result.targets) && result.targets.length > 0) {
        // ★ 索引键双兜底：executorUnits 由 toExecutorUnit 产出（id = unitId ?? id），
        //   但若混入未经转换的 BattleUnit（只有 unitId、没有 id），单用 u.id 会让整张表
        //   退化成键 "undefined" → 下面按 t.unitId 查询全部落空，多目标状态写回整条丢失。
        const executorUnitById = new Map<string, any>(
          (executorUnits as any[]).filter(Boolean).map((u: any) => [String(u.id ?? u.unitId), u]),
        );
        result.targets.forEach((t: any) => {
          const bu = battle ? battle.units.get(String(t.unitId)) : null;
          if (!bu) return;
          if (t.blockedBy) {
            // 排除防御消耗发生在引擎副本；仅对实际挡下的目标回写状态/装备/元信息。
            const source = executorUnitById.get(String(t.unitId));
            if (source) {
              if (Array.isArray(source.statusEffects)) bu.statusEffects = structuredClone(source.statusEffects);
              if (source._meta) bu._meta = structuredClone(source._meta);
              if (source.equipment) bu.equipment = structuredClone(source.equipment);
            }
            const equipmentSlot = coverageEquipmentSlot(String(t.blockedBy));
            if (equipmentSlot) {
              // 特殊装备除关闭开关外，还必须锁耐久管理器，杜绝旧 _state 继续参与后续减免。
              applyEquipmentLock(bu, equipmentSlot);
              try { getEquipmentDurabilityManager().lockDurability(bu, equipmentSlot); } catch (_) { /* 锁失败不阻断免伤主流程 */ }
              // 自身命中时后续 caster 状态写回仍以引擎副本为准，必须把状态锁同步回副本，避免覆盖丢失。
              if (source) source._meta = structuredClone(bu._meta);
            }
          }
          if (typeof t.finalDamage === 'number' && t.finalDamage > 0) {
            // ★ 统一 HP 写回（同步顶层 hp 与 currentStats.hp，使前端棋子真实扣血）
            applyHpDelta(bu, -t.finalDamage);
            t.killed = ((bu.currentStats?.hp ?? 0) <= 0);
            // ★ 2.0B.3 防御侧：受击触发防具耐久消耗（铠甲归零自动破损并移除加成，同步回写 equipState）
            try { getEquipmentDurabilityManager().applyDamage(bu, t.finalDamage, result.damage_kind); } catch (_) { /* 耐久不影响 HP 主流程 */ }
          }
          if (Array.isArray(t.statusEffects) && t.statusEffects.length) {
            // ★ AOE 减益修复：逐字段重建会丢 `applies_on`，而 BuffManager.getMatchingStatus 只认
            //   `applies_on`，导致多目标减益除主目标外全部沦为惰性状态（界面上挂上了、实际不生效）；
            //   本处改为按 t.unitId 从 executorUnits 取源副本、**整份克隆透传**（与上面 blockedBy 分支同写法），
            //   保住 applies_on / modifier / consumption 以及引擎侧新增字段。
            const source = executorUnitById.get(String(t.unitId));
            if (source && Array.isArray(source.statusEffects)) {
              bu.statusEffects = structuredClone(source.statusEffects);
            } else {
              // 理论上不应发生（result.targets 必来自 allUnits）；不静默丢状态，显式告警后再兜底挂接。
              logger.warn({
                msg: `[AOE] 多目标状态写回找不到引擎副本，退化为字段重建（可能丢 applies_on）战局 ${battleId} 技能 ${skillKey}`,
                unitId: t.unitId,
              });
              const list = bu.statusEffects || (bu.statusEffects = []);
              t.statusEffects.forEach((se: any) => {
                list.push({
                  status: se.status,
                  value: se.value,
                  stacks: se.stacks || 1,
                  duration: se.duration || 3,
                  appliedAt: Date.now(),
                  source: skillKey,
                });
              });
            }
          }
        });
      } else if (writeBackTarget) {
        // Phase B：pre_damage_apply 点火（伤害/治疗写回前）—— 供减免/转移/均摊等反应器介入
        fireReaction('pre_damage_apply', {
          caster: casterBattleUnit, target: writeBackTarget, battle, skillKey,
          result, pendingAction: (battle as any).pendingAction || null,
        });
        // 回写伤害/治疗到内存战局目标单位（单目标）★ 统一经 applyHpDelta 同步顶层
        if (typeof result.final_damage === 'number' && result.final_damage > 0) {
          applyHpDelta(writeBackTarget, -result.final_damage);
          // ★ 2.0B.3 防御侧：受击触发防具耐久消耗（铠甲归零自动破损并移除加成，同步回写 equipState）
          try { getEquipmentDurabilityManager().applyDamage(writeBackTarget, result.final_damage, result.damage_kind); } catch (_) { /* 耐久不影响 HP 主流程 */ }
        }
        if (typeof result.heal_amount === 'number' && result.heal_amount > 0) {
          applyHpDelta(writeBackTarget, result.heal_amount);
        }
      }
    }

    // ★ 2.0B.3 攻击侧武器耐久消耗（/skill 路径）：造成伤害时武器 -1（被锁定槽由 isLocked 钳 0）
    if (result && result.final_damage > 0 && !result.dodged) {
      try { getEquipmentDurabilityManager().consumeWeaponDurability(casterBattleUnit); } catch (_) { /* 耐久不影响主流程 */ }
    }
    // 反击伤害写回施法者（仅当施法者取自战局单位）★ 统一经 applyHpDelta 同步顶层
    if (casterBattleUnit && result && result.counter_triggered && result.counter_damage > 0) {
      applyHpDelta(casterBattleUnit, -result.counter_damage);
    }

    // 双阵营效果堆栈路由：当技能自身携带 effects 数组（纯效果组 / target_scope=both|all），
    // 按每个 effect 的 target_type 分头命中敌友单位，补挂 statusEffect（与 DSL 引擎结算互补，互不重复）。
    const ownedSkillForRouting = (casterBattleUnit?.skills || []).find(
      (s: any) => s && (s.id === skillKey || s.key === skillKey || s.skill_key === skillKey || s.id === skill_id),
    );
    const routingLogs: any[] = [];
    if (ownedSkillForRouting && Array.isArray(ownedSkillForRouting.effects) && ownedSkillForRouting.effects.length) {
      const scope = ownedSkillForRouting.target_scope;
      if (scope === 'both' || scope === 'all' || !ownedSkillForRouting.order) {
        const rl = routeEffectStackToTargets(ownedSkillForRouting, casterBattleUnit, writeBackTarget, battle);
        routingLogs.push(...rl);
      }
    }

    // 结构化 statusEffects 写回（buff/debuff 生成实例 或 attack 消费的层数扣减）
    // 多目标场景：target 端的 status 已由上方批量写回处理，此处仅处理 caster 端（反击类）。
    applyStatusEffectsWriteback(casterBattleUnit, exeCaster, writeBackTarget, exeTarget, result);

    // ★ P0-4 破隐条件①（收敛后）：只有**攻击类**技能破隐。
    //   旧口径「释放任意主动技能即破隐」已废弃 —— 治疗/增益/减益/支援/进入隐匿等非攻击主动技
    //   不再暴露自己（设计明确：隐匿只被「攻击 / 敌方贴近 1 格 / 被侦查命中」三者打破）。
    //   进入隐匿类白名单（STEALTH_ENTER_KEYS）本身仍不破隐（它们是"保持隐匿"）。
    if (casterBattleUnit) {
      const entryForStealth = (getGlossaryConfig()?.skills || {})[skillKey] || ownedSkillForRouting;
      // 条件①：攻击类技能 → 施法者自身破隐
      if (isUnitStealthed(casterBattleUnit)
        && !STEALTH_ENTER_KEYS.includes(String(skillKey))
        && isAttackSkillEntry(entryForStealth, String(skillKey))) {
        breakStealth(casterBattleUnit, 'attack-skill', battle);
      }
      // 条件③：侦查类技能命中 → 暴露其半径内的敌方隐匿单位（与施法者自身是否隐匿无关）
      revealByScoutSkill(battle, casterBattleUnit, entryForStealth, String(skillKey));
    }

    // 实时胜利条件结算（技能攻击击杀后可能触发）
    const skillVictory = evaluateVictory(battle);
    if (skillVictory.victory) {
      (battle as any).status = 'finished';
      clearBattleSnapshot(battleId); // 隐患二：终局清快照，避免 SQLite 膨胀
    }

    // 火力覆盖整场一次：usedMatchSkills 为权威状态，同时同步前端既有冷却字典门控。
    if (result && result.triggered !== false && (skillKey === '火力覆盖' || skillKey === 'fire_cover')) {
      (battle as any).factionCooldowns = (battle as any).factionCooldowns || {};
      (battle as any).factionCooldowns.fireCoverageUsed = true;
    }

    // ★ M39 统一扣点时机（用户裁决 2026-12-07）：一个动作**结算完成之后**再扣，哪怕结算伤害为 0。
    //   本处位置即「结算完成」：状态写回、破隐、胜负判定均已落地，只剩广播与响应。
    //   两个前提缺一不可，否则退回「先扣后失败」：
    //     · 结算未发生（引擎无结果 / triggered === false：射程外、条件不足、充能耗尽）→ 不扣；
    //     · 结算已完成（哪怕 0 伤害、零目标、被打断效果为空）→ 照扣，这正是本次裁决要统一的点。
    //   预检（上方 hasActionPoints）与扣减同口径，唯一开关仍是 skillApCost（白名单，见 M37）。
    if (skillApCost > 0 && casterBattleUnit && result && result.triggered !== false) {
      const apDeducted = consumeActionPoint(casterBattleUnit, 'ATTACK', skillApCost);
      // ★ M40：扣点后必须补待机判定。/attack 一直有，"技能"这条路此前漏了 ——
      //   结果是"移动 + 放技能"把两类用满却不会自动待机，这条单位还能继续被点。
      if (apDeducted) markStandbyIfDone(casterBattleUnit);
      if (!apDeducted) {
        // 预检已挡（并发/中途改动导致），此处不静默：告警并给出显式日志，战局内 AP 不变。
        logger.warn({
          msg: `[M39] 动作点扣减失败（预检通过但结算后余额不足）战局 ${battleId} 技能 ${skillKey} 需 ${skillApCost} 点`,
          unitId: (casterBattleUnit as any)?.unitId,
          ap: (casterBattleUnit as any)?.action_points,
        });
      }
    }

    battleStore.set(battleId, battle); // 触发实时推送：技能结算（HP/状态/AP/破隐/胜负）

    res.json({
      success: true,
      battleId,
      skillType: skillKey,
      engine: 'combat-service/.cjs',
      result,
      usedMatchSkills: serializeUsedMatchSkills(battle),
      factionCooldowns: (battle as any).factionCooldowns,
      victory: skillVictory,
      passive_triggers: (typeof passiveLogsSkill !== 'undefined' && passiveLogsSkill.length) ? passiveLogsSkill : undefined,
      effect_routes: routingLogs.length ? routingLogs : undefined,
    });
  } catch (err: any) {
    logger.error({ msg: `[Gateway:3006] [SKILL ERROR] 战局 ${battleId}: ${ err }` });
    res.status(500).json({ success: false, error: String(err?.message || err) });
  }
});

// ============================================
// 任务 4.3 — 两阶段中断状态机（反应奇袭；资格见 canRespondSurprise，反应键=奇袭/反击/格挡/block）
// 暴露：maybeInterceptSurprise / resolveSurpriseChoice / forceSettleOnTimeout /
//       disposePendingSurprise / reapStalePending / runAttackInternal / serializePending
// 状态载体：(battle as any).pendingSurprise = {
//   attackerId, defenderId, reactors[], lockedReactorId, phase, timerId,
//   deadline, createdAt, originalRequest{attacker_id,target_id,attack_type,skill_id,skill_key,skill_name,context,skillKey,inlineDef}, byRole
// }
// 依赖（同模块作用域）：getSkillExecutor / toExecutorUnit / buildTerrainMap /
//   applyStatusEffectsWriteback / fireReaction / evaluateVictory / applySizeTacticBuff /
//   consumeActionPoint / markStandbyIfDone / hasActionPoints / resolveRole /
//   hexDistanceOffset / battleStore / getGlossaryConfig /
//   computeWeaponMobilityBonus / getEquipmentAttackStat
// 注：当前 Gateway 无 WS 推送通道（commPush 未接线），客户端经 GET /state 轮询 pendingSurprise。
// ============================================

const SURPRISE_TIMEOUT_MS = 10000;

// ============================================
// ★ P0-2 拆掉奇袭的「假触发门」
// 历史实现：const OVERWATCH_SKILL_KEY = 'tactical_overwatch'，并以
//   cfg?.skills?.[OVERWATCH_SKILL_KEY] + unitHasSkill(u, OVERWATCH_SKILL_KEY) 判定响应资格。
// 事实：`tactical_overwatch` 在 services/combat-service/src/config/glossary-skill-config.json 的
//   skills 里**根本不存在**（该文件 43 个键：block/格挡/反击/奇袭/隐匿/侦察/…，无 tactical_overwatch），
//   于是 findSurpriseReactors 永远返回空 → 整套奇袭状态机（pendingSurprise / QTE / 10s 倒计时）
//   永不点火，是彻头彻尾的假触发门。
//
// 词条设计 §10.2「奇袭」的真实口径：
//   响应资格 = ① 该单位处于隐匿（unit.stealth === true） 且 ② 具备「反应类能力」。
// 反应类能力取配置里**真实存在**的键（见下方 SURPRISE_REACTION_SKILL_KEYS，均已 grep 确认）：
//   奇袭   —— faction_ambush / trigger=enemy_attack，奇袭本身（唯一的"正牌"反应词条）
//   反击   —— melee passive / timing.trigger=on_attacked / engine_meta.counter_damage=2（被攻击时打回去）
//   格挡   —— melee passive / trigger=on_attacked / roll 4-6 减伤 2（被攻击时反应）
//   block  —— 「格挡」的英文字面重复键（同名同义，历史上并存，一并承认）
// 判定同时要求「键存在于当前配置」与「单位持有该技能」：配置里删掉词条后，单位即便残留
// 同名字段也不再放行（避免硬编码凭据复活）。
// ============================================
const SURPRISE_REACTION_SKILL_KEYS = ['奇袭', '反击', '格挡', 'block'] as const;

/** 配置中真实存在的反应类词条键（每次调用实时读配置，支持编辑器热改） */
function reactionSkillKeysInConfig(cfg: any): string[] {
  const skills = cfg?.skills || {};
  return SURPRISE_REACTION_SKILL_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(skills, k));
}

/**
 * 奇袭响应资格（词条设计 §10.2 奇袭）—— 唯一判定入口。
 *
 * ★ 口径说明（team-lead 裁定 2026-12）：触发面比旧实现宽 —— 旧代码用不存在的
 *   tactical_overwatch 键 + 「仅 ambush 角色」双重门，实际永不点火；现口径回到设计原文
 *   「凡处于隐匿且持反应键者均可响应」，因此**持格挡 / 反击的隐匿单位也会进入奇袭候选**
 *   （不再限定 ambush 阵营角色）。这是有意放宽，非回归；仍由射程裁剪 + 非队友过滤 + 债务锁收敛。
 *
 * @param unit 待判定单位（战场内存态）
 * @param cfg  glossary 配置（getGlossaryConfig()）
 * @returns true = 该单位可在敌方攻击时被选为奇袭反应者
 */
function canRespondSurprise(unit: any, cfg: any): boolean {
  if (!unit) return false;
  // ① 隐匿：与视角裁切共用同一判定口径（isUnitStealthed），杜绝两套隐身判定
  if (!isUnitStealthed(unit)) return false;
  // ② 反应类能力：配置中真实存在 且 单位持有
  const keys = reactionSkillKeysInConfig(cfg);
  if (keys.length === 0) {
    // 配置被改坏（反应词条全删）→ 显式告警，不再静默假装"没人能响应"
    logger.warn({ msg: '[P0-2] glossary 中不存在任何反应类词条键（奇袭/反击/格挡/block），奇袭将无人可响应' });
    return false;
  }
  return keys.some((k) => unitHasSkill(unit, k));
}

/**
 * ★ M36 —— 已废弃为判定依据，现按反应者自身移动范围逐单位判定（见 findSurpriseReactors）。
 *   保留函数本体（不删）仅为历史可追溯与兼容引用；返回的全局值不再参与任何射程裁剪。
 *   历史根因（已核实）：systems.ambush.activation_range 键实际不存在；反应类词条
 *   （奇袭 faction_ambush → 兜底 melee、反击/格挡/block 皆 melee）最大射程恒为 1，
 *   故本函数实际恒返回 1，末尾兜底 6 永不达。
 *
 * 反应射程：systems.ambush.activation_range 为系统层参数（首选）；
 * 否则取反应类词条声明的最大射程（getSkillRangeFields 派生）；最后兜底 6。
 * 注：历史读的 tactical_overwatch 键不存在，改为遍历真实反应键。
 */
function getOverwatchRange(battle: any): number {
  const cfg = getGlossaryConfig();
  const amb = cfg?.systems?.ambush;
  if (amb && typeof amb.activation_range === 'number' && amb.activation_range > 0) return amb.activation_range;
  let best = 0;
  for (const key of reactionSkillKeysInConfig(cfg)) {
    const skill = cfg?.skills?.[key];
    if (!skill) continue;
    const rf = getSkillRangeFields(skill);
    if (typeof rf.maxRange === 'number' && rf.maxRange > best) best = rf.maxRange;
  }
  return best > 0 ? best : 6;
}

/**
 * 可用响应分支（纯函数，供自检与 findSurpriseReactors 共用）：
 *   双方都在射程内 → replace / counter / giveup 三选一
 *   仅能打到攻击方 → counter / giveup
 *   仅能打到防御方 → replace / giveup
 *   都打不到       → （上游已 continue，不会进入候选）
 */
function computeSurpriseChoices(aInRange: boolean, bInRange: boolean): string[] {
  if (aInRange && bInRange) return ['replace', 'counter', 'giveup'];
  if (aInRange) return ['counter', 'giveup'];
  if (bInRange) return ['replace', 'giveup'];
  return [];
}

// ★ P0-2 启动期自检已被**真实链路断言**取代（见 assertReactorsResolvable）。
//   旧 IIFE 只测纯函数 computeSurpriseChoices(true,true) 是否返回三支 —— 它恒真（函数体就是
//   硬编码的 return ['replace','counter','giveup']），对「三个分支在真实战局里能否走到」毫无
//   证明力：真正的断点在 reactors[].unitId（曾写成 u.id → undefined），它完全测不到。

function unitInRange(cUnit: any, targetUnit: any, range: number): boolean {
  if (!cUnit?.position || !targetUnit?.position) return false;
  return hexDistanceOffset(cUnit.position.q, cUnit.position.r, targetUnit.position.q, targetUnit.position.r) <= range;
}

function unitHasSkill(u: any, key: string): boolean {
  const skills = u?.skills;
  if (!Array.isArray(skills)) return false;
  return skills.some((s: any) =>
    s?.key === key || s?.skill_key === key || s?.id === key || s?.name === key || s === key,
  );
}

function reactorIsAI(u: any): boolean {
  return !!(u && ((u as any).isAI === true || u.faction === 'neutral'));
}

/** 同一方（队友）判定：同 ownerId 或同战术角色 → 不构成奇袭（奇袭只对敌方发动） */
function sameSideAs(unit: any, other: any, battle: any): boolean {
  if (!unit || !other) return false;
  if (unit.ownerId != null && other.ownerId != null && String(unit.ownerId) === String(other.ownerId)) return true;
  const ra = resolveRole(battle.factionRoles, unit.faction);
  const rb = resolveRole(battle.factionRoles, other.faction);
  return !!ra && ra === rb;
}

/**
 * ★ M36 反应者自身移动范围（逐单位判定用）。
 * 取值**照抄**本文件 /move 路由已有的那套（见 movementRange）：
 *   moveRange 优先（机体+载具+背包合计 = currentStats.speed）→ 缺/0 回退 mobility（仅机体）
 *   → 最后兜底 3；下限 1 防锁死（currentStats.speed 未注入时 moveRange=0）。
 * 不叠加 buffMob / scoutMob：那是「本人回合实际还能走多远」的临时增益，不是机体移动力。
 */
function reactorMovementRange(u: any): number {
  const rawMob = (u?.moveRange && u.moveRange > 0)
    ? u.moveRange
    : (u?.mobility || 3);
  return Math.max(1, Math.round(Number(rawMob) || 0));
}

/**
 * ★ M36 systems.ambush.activation_range 截断上限（存在且 > 0 时取 min(自身移动范围, 该值)）。
 * 该键当前不存在 → 返回 Infinity（纯按自身移动范围，不截断）。
 */
function surpriseActivationCap(cfg: any): number {
  const raw = Number(cfg?.systems?.ambush?.activation_range);
  return Number.isFinite(raw) && raw > 0 ? raw : Infinity;
}

// D2 资格检索 + 并发仲裁（单一最高机动锁定）
function findSurpriseReactors(battle: any, attackerUnit: any, defenderUnit: any): any[] {
  const cfg = getGlossaryConfig();
  // ★ M36（用户原话「奇袭的距离要不改成奇袭机体移动范围内？」）：
  //   不再用全局 getOverwatchRange（见其注释：实际恒为 1），改为**逐单位**用该反应者
  //   自身的移动范围判定「靠自己的移动力能不能够到目标」；activation_range 存在时作上限截断。
  const activationCap = surpriseActivationCap(cfg);
  const reactors: any[] = [];
  for (const u of battle.units.values()) {
    if (!u || u === attackerUnit || u === defenderUnit) continue;
    const st = u.currentStats;
    if (!st || st.hp <= 0) continue; // 存活
    // ★ P0-2：唯一资格口径 —— 隐匿 + 反应类能力（canRespondSurprise 内部完成两项判定）
    if (!canRespondSurprise(u, cfg)) continue;
    if (sameSideAs(u, attackerUnit, battle)) continue; // 只对敌方发动奇袭（队友不响应）
    const role = resolveRole(battle.factionRoles, u.faction);
    if ((u as any).surpriseDebtLock === true) continue; // 债务锁死禁止再触发
    // ★ M36：本反应者自己的移动范围（activation_range 存在时截断）
    const moveRange = Math.max(1, Math.min(reactorMovementRange(u), activationCap));
    const aInRange = attackerUnit
      ? unitInRange(u, attackerUnit, moveRange) && (attackerUnit.currentStats?.hp ?? 0) > 0
      : false;
    const bInRange = defenderUnit
      ? unitInRange(u, defenderUnit, moveRange) && (defenderUnit.currentStats?.hp ?? 0) > 0
      : false;
    if (!aInRange && !bInRange) continue; // 移动范围裁剪（D2/D9-3，M36 改逐单位口径）
    reactors.push({
      // ★ P0 修复：BattleUnit 的主键是 unitId（见 battleStateFactory.createBattleUnit），
      //   结构上**没有 id 字段**。此前写成 u.id → reactors[].unitId 恒为 undefined，
      //   导致 lockedReactorId=undefined、resolveSurpriseChoice 查不到锁定者 →
      //   玩家与主宰一律 403 OWNER_MISMATCH，replace/counter/giveup 三支全部不可达。
      unitId: u.unitId,
      role,
      mobility: st.mobility ?? 0,
      // ★ M36：本次判定实际使用的移动范围（便于 QTE 面板/自检复核）
      moveRange,
      aInRange,
      bInRange,
      available_choices: computeSurpriseChoices(aInRange, bInRange),
    });
  }
  assertReactorsResolvable(battle, reactors);
  return reactors;
}

/**
 * ★ P0-2 真实链路断言（取代旧的纯函数同义反复自检）。
 *
 * 断言对象是**真实战局里刚构建出来的 reactors**，而不是硬编码的布尔组合：
 *   ① 每项 unitId 必须是非空字符串（BattleUnit 主键 = unitId）；
 *   ② 该 id 必须能在 battle.units 里查到 —— 查不到就意味着 lockedReactorId 会指向空气，
 *      resolveSurpriseChoice 的 owner 鉴权必然 403 OWNER_MISMATCH，三支全不可达。
 * 不满足即抛错（宁可 500 也不能退化成「等 10 秒超时自动放弃」的静默失效）。
 */
function assertReactorsResolvable(battle: any, reactors: any[]): void {
  const units = battle?.units;
  const has = (id: string): boolean => {
    if (!units) return false;
    if (typeof units.get === 'function') return !!units.get(id);
    if (Array.isArray(units)) return (units as any[]).some((u) => u && String(u.unitId ?? u.id ?? '') === id);
    return false;
  };
  for (const r of reactors) {
    const id = (r as any)?.unitId;
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error(`[P0-2] 奇袭反应者缺少合法 unitId（实际=${String(id)}）；replace/counter/giveup 将全部不可达`);
    }
    if (!has(id)) {
      throw new Error(`[P0-2] 奇袭反应者 ${id} 无法在 battle.units 中解析；锁定者鉴权必然 OWNER_MISMATCH`);
    }
    if (!Array.isArray((r as any)?.available_choices) || (r as any).available_choices.length === 0) {
      throw new Error(`[P0-2] 奇袭反应者 ${id} 没有任何可响应分支`);
    }
  }
}

function pickLockedReactor(reactors: any[]): any {
  if (reactors.length === 0) return null;
  return reactors.reduce((best, cur) => (cur.mobility > best.mobility ? cur : best), reactors[0]);
}

// 构建技能定义：优先复用 /attack 已算好的 skillKey/inlineDef（重放无损）；否则按 attack_type/skill_id 推导
function buildSkillDef(battle: any, body: any): { skillKey: string; inlineDef: any; error?: any } {
  if (body?.skillKey && body?.inlineDef) return { skillKey: body.skillKey, inlineDef: body.inlineDef };
  const { attack_type, skill_id } = body || {};
  const casterUnit = battle?.units?.get(String(body?.attackerId));
  const exeCaster = casterUnit ? toExecutorUnit(casterUnit) : null;
  let skillKey = attack_type === 'skill' ? (skill_id || null) : (attack_type === 'ranged' ? 'ranged' : 'melee');
  let inlineDef: any = null;
  if (attack_type === 'skill' && skill_id) {
    const allSkills = battle?.skills || getGlossaryConfig()?.skills || {};
    const sk = allSkills[skill_id] || Object.values(allSkills).find((s: any) => s?.id === skill_id);
    if (sk) {
      skillKey = sk.key || sk.id || skill_id;
      const isRanged = sk.category === 'ranged' || /远程|ranged|射击|shot/i.test(String(sk.type || '')) || sk.damageType === 'ENERGY';
      inlineDef = {
        type: 'active',
        label: sk.name || skillKey,
        category: isRanged ? 'ranged' : 'melee',
        action_type: 'attack',
        attack_stat: isRanged ? 'ranged' : 'melee',
        damage_kind: sk.damageType === 'ENERGY' ? 'energy' : 'kinetic',
        // ★ 归拢：射程统一由 getSkillRangeFields（shared-kernel 真相源）派生，不再写死 BASIC_*_RANGE
        // 派生值 cast_range/max_range/min_range 仅作为引擎兼容字段，值来自派生结果（非来源写死），严禁回退读取为真相
        ...(() => {
          const rf = getSkillRangeFields(sk);
          return { cast_range: rf.maxRange, max_range: rf.maxRange, min_cast_range: rf.minRange, min_range: rf.minRange };
        })(),
        base_damage: (isRanged ? (sk.ranged || sk.attack || 0) : (sk.melee || sk.attack || 0)) + getEquipmentAttackStat(casterUnit, (sk as any)?.slot ?? null, isRanged),
        dice_type: '1d6',
        success_line: DiceService.getConfig().hitCheck?.successLine ?? 4,
        success_bonus_damage: 0,
        is_manual_roll: false,
        target_filter: 'enemy',
        requires_hit: true,
        height_bonus_enabled: true,
      };
    }
  } else {
    // 攻击必须由技能承载，不存在"普通攻击"概念：拒绝无 skill_id 的 ranged/melee 基础攻击。
    return { skillKey: '', inlineDef: null, error: { status: 400, body: { success: false, error: 'SKILL_REQUIRED', message: '攻击必须由技能承载：attack_type=skill 且携带 skill_id' } } };
  }
  if (!skillKey) {
    return { skillKey: '', inlineDef: null, error: { status: 400, body: { success: false, error: 'VALIDATION_ERROR', message: 'skill_key/skill_id/attack_type 不能为空' } } };
  }
  return { skillKey, inlineDef };
}

// D6 复用：真实结算核心（从 /attack try-block 抽出）
// opts: { attackerId, targetId, attack_type, skill_id, skill_key, skill_name, context,
//         skillKey?, inlineDef?, isSurpriseResolution?, skipConsume?, ambushBonusDamage?, force? }
// ★ P0-5：damageMultiplier 通道已整体删除（奇袭不再用固定倍率），改为 ambushBonusDamage ——
//   「奇袭骰」算出的**加法**加成，且必须加在最终伤害（所有减伤之后），故其落点在下方
//   on_damage_taken 结算之后、applyHpDelta 之前，而不是执行器返回后立刻乘算。
function runAttackInternal(battle: any, opts: any): any {
  const { attackerId, targetId } = opts;
  const casterUnit = battle.units.get(String(attackerId));
  const writeBackTarget = battle.units.get(String(targetId));
  if (!casterUnit) return { ok: false, code: 'CASTER_UNIT_NOT_FOUND', status: 404 };
  if (!writeBackTarget) return { ok: false, code: 'TARGET_UNIT_NOT_FOUND', status: 404 };

  const def = buildSkillDef(battle, { ...opts, skillKey: opts.skillKey, inlineDef: opts.inlineDef });
  if (def.error) return { ok: false, ...def.error };
  const { skillKey, inlineDef } = def;

  // 阵营轮转门控（角色制）：单人沙盒放开；多人时仅当前行动角色可攻击。
  // force 或 isSurpriseResolution（奇袭结算链在"非锁定者自身回合"代为攻击）时绕过。
  if (!opts.force && !opts.isSurpriseResolution) {
    ensureTurnModel(battle);
    const owners = new Set<string>();
    for (const su of battle.units.values()) if (su.ownerId) owners.add(su.ownerId);
    if (owners.size > 1 && battle.activeFaction && resolveRole(battle.factionRoles, casterUnit.faction) !== battle.activeFaction) {
      return { ok: false, code: 'NOT_YOUR_TURN', status: 400, message: `当前行动阵营为 ${battle.activeFaction}` };
    }
  }

  // AP 门控（skipConsume/force 跳过：奇袭重放/恢复原攻击由调用方负责；D9-6）
  if (!opts.force && !opts.skipConsume && !hasActionPoints(casterUnit, 'ATTACK')) {
    return { ok: false, code: 'NO_ATTACK_AP', status: 400, message: '无可用攻击行动点' };
  }

  const exeCaster = toExecutorUnit(casterUnit);
  const exeTarget = toExecutorUnit(writeBackTarget);

  try {
    const executor = getSkillExecutor();
    const ownedSkillForWeapon = (exeCaster?.skills || []).find((s: any) => s && (s.id === skillKey || s.key === skillKey || s.skill_key === skillKey));
    // ★ C-6：装备槽锁定预检（EQUIPMENT_LOCKED），与 /skill 路由一致
    if (ownedSkillForWeapon?.slot && isEquipmentLocked(casterUnit, ownedSkillForWeapon.slot)) {
      return { ok: false, code: 'EQUIPMENT_LOCKED', status: 400, message: `装备槽 ${ownedSkillForWeapon.slot} 已损毁锁定，技能不可用` };
    }
    ensureTagConfigFresh(); // 配置化词条热装载（节流 10s）
    const weaponInfo = computeWeaponMobilityBonus(exeCaster, ownedSkillForWeapon?.slot || null);
    // ★ 激活死层（防双发·统一收口）：pre_attack 相位通电（决斗/专注射击）
    //   reactionHandlers 未注册 pre_attack（仅 post_melee_damage/on_damage_dealt/on_kill/
    //   on_ally_attacked/on_unit_turn_start）→ 与旧派发零重叠，不会双发。
    //   tagProcessor 仅"决策"不"改值"，故效果由本函数按返回值显式应用（见下方「pre_attack 效果应用」段）。
    // ★ 射程信息：决斗条件依赖 target_in_range / self_in_target_range，必须由本函数补齐，
    //   否则 TagProcessor 取到 context.targetInRange ?? false → 决斗永不触发。
    const rfPre = ownedSkillForWeapon ? getSkillRangeFields(ownedSkillForWeapon as any) : null;
    const attackerRange = rfPre?.maxRange ?? (casterUnit as any)?.range ?? 1;
    const targetRange = (writeBackTarget as any)?.range ?? 1;
    const preDist = (casterUnit?.position && writeBackTarget?.position)
      ? hexDistanceOffset(casterUnit.position.q, casterUnit.position.r, writeBackTarget.position.q, writeBackTarget.position.r)
      : Number.POSITIVE_INFINITY;
    const preAttackResults = tagProcessor.processPhase('pre_attack', {
      attacker: casterUnit,
      target: writeBackTarget,
      battle,
      attackType: opts.attack_type,
      attackDamageType: opts.attack_type === 'ranged' ? 'beam' : 'kinetic',
      targetInRange: preDist <= attackerRange,
      selfInTargetRange: preDist <= targetRange,
      // 专注射击条件：本次未使用移动动作（行动池 MOVE 仍有余量即视为未移动）
      moveActionUsed: ((casterUnit as any)?.action_points?.MOVE ?? 1) <= 0,
    });
    // ★ AOE 减益修复配套：把传给引擎的 allUnits 副本**保留引用**（此前是内联字面量，
    //   引擎把减益状态写在那些副本上，网关却拿不到 → 只能按字段重建、丢 applies_on）。
    //   仍是同一数组、同一批对象，引擎行为零变化。
    const battleUnitsForExecutor = Array.from(battle.units.values()).map(toExecutorUnit);
    const result = executor.executeUniversalSkill(
      skillKey,
      exeCaster,
      exeTarget,
      {
        ...sanitizeSkillContext(opts.context), // 阶段三：DTO 白名单剥离伪造战局字段，仅放行安全元数据
        allUnits: battleUnitsForExecutor,
        battleState: battle,
        terrainMap: buildTerrainMap(battle),
        weaponMobility: weaponInfo.mobility,
        isWeaponAttack: weaponInfo.isWeapon,
        // ★ M04（照 /skill 写法）：在 sanitizeSkillContext 之后显式回填地图炮方向，
        //   保证 /attack 顶层 aoe_dir 与 context.aoe_dir 都能透传 1–6，不依赖字段展开顺序。
        //   顶层优先（与 /skill 一致）：顶层存在即以顶层为准，非法值 → null 忽略、不回退 context；
        //   顶层缺省（如旧奇袭 pending 数据）才取 context.aoe_dir；绝不崩溃。
        aoe_dir: normalizeAoeDir(opts.aoe_dir !== undefined ? opts.aoe_dir : (opts.context as any)?.aoe_dir),
      },
      inlineDef || null,
      // ★ M14 干跑预览：opts.__pure 透传引擎的「纯计算模式」（不消费排除防御、不标记 once_per_match），
      //   真实攻击 opts.__pure 缺省 → 传 undefined，行为零变化。
      opts.__pure === true ? { pure: true } : undefined,
    );

    // ★ P0-5：奇袭固定倍率通道（原 D9-7 ×1.5 乘法）已删除。
    //   奇袭伤害加成改由「黑红骰」产出，且是加法、加在最终伤害（见下方写回区的 ambushBonusDamage）。
    //   理由：乘法会与减伤/抗性顺序耦合（先乘后减 ≠ 先减后乘），设计明确要求"最终伤害额外增加"。

    // 反应事件容器（★必须先于写回区声明：on_damage_taken 抗性留痕在下方就要 push，避免 TDZ 崩溃）
    const reactionEvents: any[] = [];
    const reactionLog: string[] = [];

    // ★ pre_attack 效果应用（防双发：pre_attack 在 reactionHandlers 无任何注册，本处是唯一应用点）
    //   - 专注射击(focused_shot) → effect: damage_bonus_dice，取 damageBonus 加到最终伤害。
    //   - 决斗(duel) → effect: duel_resolution，tag 声明 interrupt:true：
    //       防御方胜 → 本次攻击伤害归零（攻击方攻击不继续）；攻击方胜 → 正常结算；
    //       平局     → 仅记录，不自动执行卡面"同归于尽"（致死语义需设计确认，避免误杀）。
    //     注：玩家主动决斗仍走专用端点 /resolve-duel（reactionHandlers/duel.cjs，不经过本函数），
    //       与本处的自动判定互不干扰，不会双发。
    // 本函数只声明"本次结算允许的状态变更口"，具体效果实现全部在 TagEffectApplier。
    if (result) {
      const preCtx: any = {
        attacker: casterUnit, target: writeBackTarget, battle,
        attackType: opts.attack_type,
        attackDamageType: opts.attack_type === 'ranged' ? 'beam' : 'kinetic',
      };
      tagEffectApplier.applyTagEffects('pre_attack', preCtx, preAttackResults, {
        addDamage: (n: number) => {
          if (typeof result.final_damage === 'number') result.final_damage = Math.max(0, result.final_damage + n);
        },
        setDamage: (n: number) => { result.final_damage = Math.max(0, n); },
        // 致死：经 applyHpDelta 同步顶层 hp 与 currentStats.hp（前端棋子真实阵亡、evaluateVictory 能读到）
        kill: (u: any) => {
          if (!u) return;
          const hp = u.currentStats?.hp ?? u.hp ?? 0;
          if (hp > 0) applyHpDelta(u, -hp);
          if (u === writeBackTarget) result.killed = true;
        },
        // 代价：放弃本回合移动（consumeActionPoint 不足返回 false，不扣成负数；
        //      MOVE+ATTACK 用满后由既有 markStandbyIfDone 置待机）
        consumeAction: (u: any, key: string) => consumeActionPoint(u, key, 1),
        markResult: (k: string, v: any) => { result[k] = v; },
        log: (msg: string) => reactionLog.push(msg),
      });
    }

    // ★ Phase 32-AOE：多目标批量写回（runAttackInternal 路径）
    if (result && result.triggered !== false) {
      if (Array.isArray(result.targets) && result.targets.length > 0) {
        result.killedTargets = [];
        // ★ 索引键双兜底（同 /skill 路径）：副本 id = unitId ?? id，避免整表退化成键 "undefined"
        const aoeExecutorUnitById = new Map<string, any>(
          (battleUnitsForExecutor as any[]).filter(Boolean).map((u: any) => [String(u.id ?? u.unitId), u]),
        );
        result.targets.forEach((t: any) => {
          const bu = battle ? battle.units.get(String(t.unitId)) : null;
          if (!bu) return;
          if (typeof t.finalDamage === 'number' && t.finalDamage > 0) {
            // ★ M1：on_damage_taken 效果经 TagEffectApplier 应用（抗性减伤等）
            let aoeDmg = t.finalDamage;
            const dtCtx: any = {
              attacker: casterUnit, target: bu, battle,
              attackType: opts.attack_type,
              attackDamageType: result?.damage_kind || (opts.attack_type === 'ranged' ? 'beam' : 'kinetic'),
              damageDealt: t.finalDamage,
            };
            tagEffectApplier.applyTagEffects('on_damage_taken', dtCtx, tagProcessor.processPhase('on_damage_taken', dtCtx), {
              addDamage: (n: number) => { aoeDmg = Math.max(0, aoeDmg + n); },
              setDamage: (n: number) => { aoeDmg = Math.max(0, n); },
              log: (msg: string) => reactionLog.push(msg),
            });
            t.finalDamage = aoeDmg;
            // ★ P0-5 奇袭骰加成（加法）：仅落在主目标（targetId 对应项），避免群伤整体膨胀；
            //   位置严格在 on_damage_taken（抗性/格挡减伤）之后、HP 写回之前 = 「最终伤害值」。
            if (opts.ambushBonusDamage && String(t.unitId) === String(targetId)) {
              t.finalDamage = Math.max(0, t.finalDamage + Number(opts.ambushBonusDamage));
            }
            // ★ 统一 HP 写回（同步顶层 hp 与 currentStats.hp，使前端棋子真实扣血）
            applyHpDelta(bu, -t.finalDamage);
            t.killed = ((bu.currentStats?.hp ?? 0) <= 0);
            if (t.killed) (result.killedTargets as string[]).push(String(t.unitId));
            // ★ 2.0B.3 防御侧：受击触发防具耐久消耗（铠甲归零自动破损并移除加成，同步回写 equipState）
            try { getEquipmentDurabilityManager().applyDamage(bu, t.finalDamage, result.damage_kind); } catch (_) { /* 耐久不影响 HP 主流程 */ }
          }
          if (Array.isArray(t.statusEffects) && t.statusEffects.length) {
            // ★ AOE 减益修复：逐字段重建会丢 `applies_on`，而 BuffManager.getMatchingStatus 只认
            //   `applies_on`，导致多目标减益除主目标外全部沦为惰性状态；
            //   本处改为按 t.unitId 取引擎副本、整份克隆源副本透传（与 /skill 路径同口径）。
            const source = aoeExecutorUnitById.get(String(t.unitId));
            if (source && Array.isArray(source.statusEffects)) {
              bu.statusEffects = structuredClone(source.statusEffects);
            } else {
              logger.warn({
                msg: `[AOE] /attack 多目标状态写回找不到引擎副本，退化为字段重建（可能丢 applies_on）`,
                unitId: t.unitId,
                skillKey,
              });
              const list = bu.statusEffects || (bu.statusEffects = []);
              t.statusEffects.forEach((se: any) => {
                list.push({
                  status: se.status,
                  value: se.value,
                  stacks: se.stacks || 1,
                  duration: se.duration || 3,
                  appliedAt: Date.now(),
                  source: skillKey,
                });
              });
            }
          }
        });
        // 主目标（writeBackTarget）死亡 → 置顶层 killed
        if (writeBackTarget && (writeBackTarget.currentStats?.hp ?? 0) <= 0) {
          result.killed = true;
        }
      } else if (writeBackTarget) {
        // 单目标写回 ★ 统一经 applyHpDelta 同步顶层
        if (typeof result.final_damage === 'number' && result.final_damage > 0) {
          // ★ M1：on_damage_taken 效果经 TagEffectApplier 应用（抗性减伤等）
          const dtCtx: any = {
            attacker: casterUnit, target: writeBackTarget, battle,
            attackType: opts.attack_type,
            attackDamageType: result?.damage_kind || (opts.attack_type === 'ranged' ? 'beam' : 'kinetic'),
            damageDealt: result.final_damage,
          };
          tagEffectApplier.applyTagEffects('on_damage_taken', dtCtx, tagProcessor.processPhase('on_damage_taken', dtCtx), {
            addDamage: (n: number) => { result.final_damage = Math.max(0, result.final_damage + n); },
            setDamage: (n: number) => { result.final_damage = Math.max(0, n); },
            log: (msg: string) => reactionLog.push(msg),
          });
          // ★ P0-5 奇袭骰加成（加法）：严格加在 on_damage_taken（抗性/格挡减伤）之后、HP 写回之前，
          //   即「所有减伤之后的最终伤害值」。绝不再用乘法倍率（顺序耦合会放大减伤前的数值）。
          if (opts.ambushBonusDamage) {
            result.final_damage = Math.max(0, result.final_damage + Number(opts.ambushBonusDamage));
          }
          applyHpDelta(writeBackTarget, -result.final_damage);
        }
        if (typeof result.heal_amount === 'number' && result.heal_amount > 0) {
          applyHpDelta(writeBackTarget, result.heal_amount);
        }
        // ★ Phase 7.1：单目标击杀标记（hp 归零且造成过伤害）
        if ((result.final_damage ?? 0) > 0 && (writeBackTarget.currentStats?.hp ?? 0) <= 0) {
          result.killed = true;
        }
        // ★ st:new 2026-09-22：on_death 点火（单位死亡写回后）—— 暂无 handler，预留挂接点
        if (result.killed) {
          fireReaction('on_death', { battleState: battle, caster: casterUnit, target: writeBackTarget });
        }
      }
    }
    // ★ 2.0B.3 攻击侧武器耐久消耗：每次攻击 -1（被锁定槽不可被消耗，由 isLocked 钳 0）
    if (result && result.triggered !== false && !result.dodged) {
      try { getEquipmentDurabilityManager().consumeWeaponDurability(casterUnit); } catch (_) { /* 耐久不影响攻击主流程 */ }
    }
    if (casterUnit && result && result.counter_triggered && result.counter_damage > 0) {
      applyHpDelta(casterUnit, -result.counter_damage);
    }

    applyStatusEffectsWriteback(casterUnit, exeCaster, writeBackTarget, exeTarget, result);

    // ★ M39（用户裁决 2026-12-07）：行动点统一「一个动作结算完成之后再扣，哪怕结算伤害为 0」。
    //   判定分开两件事，不得混：
    //     · 动作**被拒绝**（引擎 triggered === false：射程外/条件不足/充能耗尽；或根本没拿到结果）→ 不扣；
    //     · 动作**执行完毕**（有结果，哪怕 final_damage 为 0、被闪避、零目标）→ 照扣。
    //   位置钉死：必须在本函数的伤害/状态写回之后（上面已全部完成），绝不再前移到判定之前。
    if (!opts.skipConsume && result && result.triggered !== false) {
      // ★ M40（「AP 以配置为准」）必须两条路同口径：/attack 与 /skill 读同一份配置。
      //   此前这里硬编码 1，于是配置写 0 的词条（扫射·精准单体 / 扫射·范围均摊）走 /attack
      //   仍被扣 1 点，与 /skill 的说法自相矛盾——UI 上大部分攻击恰好走的是这条路。
      //   查不到词条（真·普通攻击 / 内联 def）才回退 1：普攻就是一次战术行动。
      const apEntryForAttack = resolveSkillGlossaryEntry(skillKey, opts.skill_id, casterUnit);
      const attackApCost = apEntryForAttack ? resolveSkillApCost(apEntryForAttack) : 1;
      if (attackApCost > 0) consumeActionPoint(casterUnit, 'ATTACK', attackApCost);
      markStandbyIfDone(casterUnit);
    }

    // ===== H2/H3/H5 反应钩子派发（斩杀/再动/抢夺/援助/幸运）=====
    // 【去重与桥接门控 · 严防双发雪崩】
    // 以下 5 个 fireReaction 触发是这些词条的【唯一生效实现】：
    //   post_melee_damage=斩杀 / on_damage_dealt=抢夺 / on_kill=再动 / on_ally_attacked=援助 / on_unit_turn_start=幸运。
    // 标准 tag 系统（tags/execute, tags/plunder, tags/reattack, tags/assist, tags/luck）虽挂在
    //   post_damage / on_kill / on_ally_attacked / turn_start 上，但 tagProcessor 仅"决策"不"改值"
    //   （instant_kill 不置 HP=0、plunder_attempt 不夺武、grant_extra_turn 不授回合），属未接执行器的空壳。
    // 因此：斩杀/抢夺/再动/援助/幸运 继续走 reactionHandlers（唯一真相源），其对应标准 tag 保持休眠；
    //   绝不再补 fire tagProcessor('post_damage'/'on_kill'/'on_ally_attacked')，否则与旧派发双发雪崩。
    // 新通电的死层仅限与 reactionHandlers 无重叠的相位：pre_attack（决斗/专注射射）、on_damage_taken（抗性）。
    // （reactionEvents/reactionLog 已在上方写回区前声明，此处仅挂广播/日志闭包）
    const broadcast = (evt: string, payload: any) => { reactionEvents.push({ evt, payload }); };
    const rlog = (m: string) => { reactionLog.push(m); };
    // 合并 pre_attack 通电留痕（仅可视化，不应用效果；防双发）
    (preAttackResults || []).forEach((r: any) => {
      if (r && r.effects && r.effects.length) {
        reactionLog.push(`[pre_attack] ${r.tagName}: ${(r.effects || []).map((e: any) => e.message || e.type).join('; ')}`);
      }
    });
    const dmg = result?.final_damage ?? 0;
    const reactionCtx: any = {
      battleState: battle,
      caster: casterUnit,
      target: writeBackTarget,
      damage: dmg,
      damageKind: result?.damage_kind,
      attackStat: result?.attack_stat,
      round: battle.round,
      log: rlog, broadcast,
    };
    // H5 幸运：攻击方回合行动权限分支
    let luckyEffect: any = null;
    if (casterUnit && dmg >= 0) {
      const lucky = fireReaction('on_unit_turn_start', { ...reactionCtx, caster: casterUnit });
      if (lucky) luckyEffect = lucky.effect;
    }
    // H3 抢夺（两段式）：检测可抢夺并暂存 pendingSnatch
    if (writeBackTarget && dmg > 0) {
      const snatch = fireReaction('on_damage_dealt', reactionCtx);
      if (snatch && snatch.canSnatch) {
        (battle as any).pendingSnatch = {
          attackerId: casterUnit?.unitId,
          targetId: writeBackTarget?.unitId,
          damage: dmg,
          bestWeaponAttack: snatch.bestWeaponAttack,
          targetWeapon: snatch.targetWeapon,
        };
      }
    }
    // H2 斩杀：近战伤害结算后，目标 HP<5 掷骰致死
    // ★ 大爆炸 2026-09-22：M2 迁移完成，execute 恒走标准 tag 管线（post_damage）。
    //   TAG_MIGRATION_EXECUTE 环境开关退役（双路径删除）；旧 post_melee_damage 派发不再
    //   点火（reactionHooks 的 lethal raw handler 保留注册，作紧急回退杠杆）。
    //   白名单机制保留：plunder 未迁移前排除，防与 on_damage_dealt 的 steal 双发。
    if (writeBackTarget && dmg > 0) {
      {
        const pdCtx: any = {
          attacker: casterUnit,
          target: writeBackTarget,
          battle,
          attackType: opts.attack_type,
          attackDamageType: opts.attack_type === 'ranged' ? 'beam' : 'kinetic',
          damageDealt: dmg,
        };
        const pdResults = tagProcessor
          .processPhase('post_damage', pdCtx)
          .filter((r: any) => POST_DAMAGE_TAG_ALLOWLIST.has(r.tagId));
        if (pdResults.length) {
          const pdOut: any = tagEffectApplier.applyTagEffects('post_damage', pdCtx, pdResults, {
            // 斩杀致死：把 HP 直接归零（经 applyHpDelta 保证顶层与 currentStats 同步，
            // 使下方 on_kill 判定 hp<=0 成立 → 再动能正常接续）
            kill: (u: any) => {
              const hp = (u?.currentStats?.hp ?? u?.hp ?? 0);
              if (hp > 0) applyHpDelta(u, -hp);
            },
            // 汲取类（resource_recovery 原子）：治疗攻击方
            heal: (n: number) => {
              const amt = Math.max(0, Math.round(Number(n) || 0));
              if (amt > 0 && casterUnit) applyHpDelta(casterUnit, amt);
              return amt > 0;
            },
            // 抢夺「接受后伤害减半」（refund_damage 原子）：ratio 已在 applier 按本次伤害折算为绝对值
            refundDamage: (n: number) => {
              const amt = Math.max(0, Math.round(Number(n) || 0));
              if (!amt || !writeBackTarget) return false;
              applyHpDelta(writeBackTarget, amt);
              if (typeof result?.final_damage === 'number') {
                result.final_damage = Math.max(0, result.final_damage - amt);
              }
              return true;
            },
            // 待决交互（援助/抢夺/幸运）：挂起到 battle + 广播弹窗，10s 超时按「放弃」处理
            // 注：第二段结算需走 resolvePending（配套端点待建，见 docs 方案第九节）
            pendInteraction: (info: any) => {
              const pend = {
                ...(info || {}),
                attackerId: (casterUnit as any)?.unitId ?? (casterUnit as any)?.id ?? null,
                expireAt: Date.now() + 10000,
                resolved: false,
              };
              // rawDamage：本次实际伤害，供第二段按"伤害减半"回补（resolvePending plunder 分支消费）
              pend.rawDamage = dmg;
              if (battle) (battle as any).pendingTagReaction = pend;
              broadcast('tag_pending', pend);
              reactionLog.push(`[pending] ${info?.tagName || info?.kind || '待决交互'}：等待玩家选择（10s 超时自动放弃）`);
              return true;
            },
            markResult: (k: string, v: any) => { if (result) (result as any)[k] = v; },
            log: (msg: string) => reactionLog.push(msg),
          });
          // 前端战报/弹窗依赖 execute_lethal 事件（旧链路由 lethal.cjs 广播），迁移后须补齐
          if (pdOut?.applied?.some((a: any) => a.tagId === 'execute' && a.applied)) {
            broadcast('execute_lethal', { targetId: (writeBackTarget as any)?.unitId ?? (writeBackTarget as any)?.id });
          }
        }
      }
    }
    // 击杀 → 再动（reactivate）
    if (writeBackTarget && (writeBackTarget.currentStats?.hp ?? 0) <= 0) {
      fireReaction('on_kill', reactionCtx);
    }
    // 援助：友军受击 → pending_reaction
    if (writeBackTarget && dmg > 0) {
      fireReaction('on_ally_attacked', { ...reactionCtx, caster: casterUnit, target: writeBackTarget });
    }

    // 体型机动补偿：被更大机体攻击 → 防守方挂临时机动 Buff
    if (writeBackTarget && result?.sizeTactic && result.sizeTactic.amount > 0) {
      BuffManager.applyBuff(writeBackTarget, BuffManager.BUFF_TYPES.MOBILITY, result.sizeTactic.amount, 1);
    }

    return {
      ok: true,
      isSurpriseResolution: !!opts.isSurpriseResolution,
      casterUnit,
      writeBackTarget,
      result,
      reactionEvents,
      reactionLog,
      pendingSnatch: (battle as any).pendingSnatch ?? null,
      pendingReaction: (battle as any).pendingReaction ?? null,
      victoryResult: evaluateVictory(battle),
      luckyEffect,
    };
  } catch (err: any) {
    logger.error({ msg: `[Gateway:3006] [ATTACK ERROR] 战局 ${battle?.id}: ${ err }` });
    return { ok: false, code: 'ATTACK_EXEC_ERROR', status: 500, message: String(err?.message || err) };
  }
}

/**
 * ★ 2026-12 运行时实证修复：奇袭 replace / counter 的内联技能定义。
 *
 * 症状（真实链路实测）：状态机跑通了（200 + AP 剥夺 + 记债 + 破隐 + 掷骰），但反应者那一下
 * **伤害恒为 0**。根因在 buildSkillDef：它只认 attack_type==='skill' 的 skill_id，
 * 其余一律退化成 skillKey='melee'/'ranged' + inlineDef=null，而 glossary 里并没有
 * 'melee'/'ranged' 词条 → 引擎落到 _defaultUniversalFields（base_damage 缺省）→ 0 伤害。
 * 于是「先攻/替换攻击」与奇袭骰的黑点加成全是空转。此处按 /attack 的同一口径
 * （getSkillRangeFields 派生射程 + 机体属性叠装备攻击）补出内联定义并随 runAttackInternal 传入。
 */
function buildInlineDefForOwnedSkill(casterUnit: any, owned: any): any {
  const exeCaster = toExecutorUnit(casterUnit);
  const isRanged = /远程|ranged|射击|shot/i.test(String(owned?.type || ''))
    || owned?.category === 'ranged'
    || owned?.damageType === 'ENERGY';
  const rf = getSkillRangeFields(owned);
  return {
    type: 'active',
    label: owned?.name || owned?.key,
    category: isRanged ? 'ranged' : 'melee',
    action_type: 'attack',
    attack_stat: isRanged ? 'ranged' : 'melee',
    damage_kind: owned?.damageType === 'ENERGY' ? 'energy' : 'kinetic',
    cast_range: rf.maxRange,
    min_cast_range: rf.minRange,
    max_range: rf.maxRange,
    min_range: rf.minRange,
    base_damage: (isRanged ? (exeCaster.ranged || exeCaster.attack || 0) : (exeCaster.melee || exeCaster.attack || 0))
      + getEquipmentAttackStat(casterUnit, (owned as any)?.slot ?? null, isRanged),
    dice_type: '1d6',
    success_line: DiceService.getConfig().hitCheck?.successLine ?? 4,
    success_bonus_damage: 0,
    is_manual_roll: false,
    target_filter: 'enemy',
    requires_hit: true,
    height_bonus_enabled: true,
  };
}

// D9-2/C 重放载荷校验：解析 C 自选技能并做二次射程校验（D9-3）
function resolveSelectedSkill(battle: any, selectedSkillId: any, cUnit: any, targetUnit: any, mode: string): any {
  if (!selectedSkillId) {
    // 攻击必须由技能承载，不存在"普通攻击"概念：未选技能直接拒绝。
    return { error: { status: 400, body: { success: false, error: 'SKILL_REQUIRED', message: '请先选择技能后再发起攻击' } } };
  }
  const owned = (cUnit.skills || []).find((s: any) =>
    s?.id === selectedSkillId || s?.key === selectedSkillId || s?.skill_key === selectedSkillId,
  );
  if (!owned) return { error: { status: 400, body: { success: false, error: 'SKILL_NOT_OWNED', message: 'C 不拥有所选技能' } } };
  const skillKey = owned.key || owned.skill_key || owned.name || selectedSkillId;
  // ★ 射程唯一真相源：由 getSkillRangeFields（shared-kernel）按【类型+词条】派生。
  // 不再做"远程护栏"二次修正——射程只取决于类型(远程=3/近战=1/auto=0)与词条显式数值覆盖。
  const rf = getSkillRangeFields(owned);
  const range = rf.maxRange;
  if (!unitInRange(cUnit, targetUnit, range)) {
    return { error: { status: 400, body: { success: false, error: 'INVALID_CHOICE', message: '所选技能射程不足以覆盖目标（D9-3 二次校验）' } } };
  }
  const at = /远程|ranged|shot/i.test(String(owned.type || '')) || owned.category === 'ranged' ? 'ranged' : 'melee';
  return {
    attack_type: at,
    skill_id: selectedSkillId,
    skill_key: skillKey,
    // ★ 必须带内联定义，否则反应者这一击 0 伤害（见 buildInlineDefForOwnedSkill 注释）
    inlineDef: buildInlineDefForOwnedSkill(cUnit, owned),
  };
}

// ============================================
// ★ P0-5 奇袭「黑红骰」
// 词条设计 §10.2 奇袭 · 先攻分支：
//   「先于原攻击对原攻击方进攻并掷点：
//     点数为黑(2/3/5/6)：本次攻击的伤害值额外增加骰子点数的一半（向上取整）
//     点数为红(1/4)    ：你下次可移动的距离减少此骰子的点数值」
// 实现要点：
//   - 先攻发动前掷**一次** d6；复用项目唯一骰子实现 DiceService.roll（种子与 /skill 同口径：
//     (battleId, round, nonce) 确定性可复现），绝不自己造 Math.random。
//   - 点数一经掷出即锁定：红骰不重掷、不因后续结算失败回滚、多次奇袭不叠加。
//   - 黑骰加成是**加法**，加在最终伤害（见 runAttackInternal 的 ambushBonusDamage 落点）。
// ============================================
interface AmbushRoll {
  roll: number;
  color: 'black' | 'red';
  /** 黑骰：本次攻击最终伤害额外增加值（ceil(点数/2)） */
  damageBonus: number;
  /** 红骰：下一次自己回合可移动距离减少值（= 点数） */
  movePenalty: number;
}

function rollAmbushDie(battle: any): AmbushRoll {
  const battleId = String(battle?.id ?? 'unknown');
  if (!_battleDiceNonce.has(battleId)) _battleDiceNonce.set(battleId, 0);
  const nonce = _battleDiceNonce.get(battleId)! + 1;
  _battleDiceNonce.set(battleId, nonce);
  DiceService.setSeed(battleId, battle?.round || 1, nonce);
  const roll = DiceService.roll('1d6');
  const isBlack = roll === 2 || roll === 3 || roll === 5 || roll === 6;
  return isBlack
    ? { roll, color: 'black', damageBonus: Math.ceil(roll / 2), movePenalty: 0 } // 2→+1 3→+2 5→+3 6→+3
    : { roll, color: 'red', damageBonus: 0, movePenalty: roll };                 // 1/4 → 机动惩罚
}

/**
 * 红骰机动惩罚落点（一次性、不叠加）：
 *   写入 unit.nextTurnMovePenalty，由 /move 在自己的下一次移动时扣减并清零。
 *   不叠加：已有惩罚时取较大值（两次红骰不累加，符合"一次性、不叠加"）。
 */
function applyAmbushRedDice(cUnit: any, pips: number): void {
  if (!cUnit || !(pips > 0)) return;
  const cur = Number((cUnit as any).nextTurnMovePenalty) || 0;
  (cUnit as any).nextTurnMovePenalty = Math.max(cur, pips);
}

/**
 * 奇袭代价（P0-5 第 3 条）：不再扣 1 点 ATTACK AP，而是**跳过该单位自己整个下回合**。
 * 赋值点：本函数（nextTurnSkip = true）；
 * 消费点：skipDebtTurns（由 advanceTurn 在切换到新阵营后统一调用，因此 /end-turn、
 *   runAiTurn(AI 阵营推进)、maybeAutoAdvance(全员待机自动推进) 三条路径共用同一出口）。
 * 保留既有 recordDebt 机制与 surpriseDebtLock（防同一单位连续触发奇袭）。
 */
function recordDebt(cUnit: any): void {
  (cUnit as any).nextTurnSkip = true;   // ★ 跳过自己整个下回合（消费见 skipDebtTurns）
  (cUnit as any).surpriseDebtLock = true;
}

/** 剥离不可序列化字段（timerId 等） */
function serializePending(pend: any): any {
  if (!pend) return null;
  return {
    attackerId: pend.attackerId,
    defenderId: pend.defenderId,
    reactors: pend.reactors,
    lockedReactorId: pend.lockedReactorId,
    phase: pend.phase,
    createdAt: pend.createdAt,
    deadline: pend.deadline,
    byRole: pend.byRole,
    available_choices:
      (pend.reactors || []).find((r: any) => String(r.unitId) === String(pend.lockedReactorId))?.available_choices || [],
  };
}

// D1/D3 挂载待处理奇袭；返回 { interrupted, surprise }
function maybeInterceptSurprise(battleId: string, battle: any, originalRequest: any): { interrupted: boolean; surprise?: any } {
  if ((battle as any).pendingSurprise) {
    return { interrupted: true, surprise: serializePending((battle as any).pendingSurprise) };
  }
  const attackerUnit = battle.units.get(String(originalRequest.attacker_id));
  const defenderUnit = battle.units.get(String(originalRequest.target_id));
  if (!attackerUnit || !defenderUnit) return { interrupted: false };

  const reactors = findSurpriseReactors(battle, attackerUnit, defenderUnit);
  if (reactors.length === 0) return { interrupted: false };

  const locked = pickLockedReactor(reactors);
  const now = Date.now();
  const pend: any = {
    attackerId: originalRequest.attacker_id,
    defenderId: originalRequest.target_id,
    reactors,
    lockedReactorId: locked.unitId,
    byRole: locked.role,
    phase: 'waiting',
    createdAt: now,
    deadline: now + SURPRISE_TIMEOUT_MS,
    originalRequest,
  };
  // D3 Timer Trap：挂起立即启动 10s 倒计时；超时强制清算
  pend.timerId = setTimeout(() => forceSettleOnTimeout(battleId, battle), SURPRISE_TIMEOUT_MS);
  (battle as any).pendingSurprise = pend;
  return { interrupted: true, surprise: serializePending(pend) };
}

// D3/D5 超时清算 = 全部 giveup → 恢复原攻击（A 尚未消耗 ATTACK AP）
function forceSettleOnTimeout(battleId: string, battle?: any): void {
  const b = battle || requireBattle(battleId);
  if (!b) return;
  const pend = (b as any).pendingSurprise;
  if (!pend || pend.phase === 'settling' || pend.phase === 'done') return;
  if (pend.timerId) clearTimeout(pend.timerId);
  pend.phase = 'settling';
  const req = pend.originalRequest;
  // ★ P0-6：移动伏击超时（等价于全员放弃）同样没有「原攻击」可恢复，
  //   绝不能重放 attacker_id === target_id 的请求（那是自己打自己），直接结束本次伏击。
  if (req?.__moveAmbush === true) {
    pend.phase = 'done';
    (b as any).pendingSurprise = null;
    return;
  }
  // 快照回滚闸门：结算攻击若抛错，还原战局且保留 pendingSurprise='settling'
  // （不置 done），避免半更新态卡死，可重试或下次超时再清算。
  withBattleRollback(b, () => {
    runAttackInternal(b, {
      attackerId: req.attacker_id,
      targetId: req.target_id,
      attack_type: req.attack_type,
      skill_id: req.skill_id,
      skill_key: req.skill_key,
      skill_name: req.skill_name,
      context: req.context,
      aoe_dir: req.aoe_dir, // ★ M04：奇袭恢复原攻击时显式方向一并重放
      skillKey: req.skillKey,
      inlineDef: req.inlineDef,
      isSurpriseResolution: true,
      skipConsume: false,
    });
    pend.phase = 'done';
    (b as any).pendingSurprise = null;
  });
}

// D4 响应分支决策
// D-4.3 服务端鉴权加固：role 取自 token(req.auth.role)，userId 取自 token(req.auth.userId)
//   取代原 body.referee 信任，绑定 unit.ownerId 防冒充代投。
function resolveSurpriseChoice(battle: any, unitId: any, choice: string, selectedSkillId: any, role?: string, userId?: string): any {
  const pend = (battle as any).pendingSurprise;
  if (!pend) return { ok: false, code: 'NO_PENDING_SURPRISE', status: 409 };
  if (pend.phase === 'settling' || pend.phase === 'done') return { ok: false, code: 'ALREADY_SETTLED', status: 409 };

  const lockedUnit = battle.units.get(String(pend.lockedReactorId));
  const lockedIsAI = reactorIsAI(lockedUnit);
  const lockedOwner = lockedUnit?.ownerId;

  // 鉴权绑定：① 合法拥有者本人响应；② GM(REFEREE/DOMINATOR) 仅可代投 AI/neutral 锁定者（D9-8）
  // 2026-08-05 安全加固：isGM 改读开战瞬间固化的身份快照，杜绝中途后台改 role 越权代投。
  // 快照缺失时回退入参 role（兼容旧战局）。
  // ★ 2026-12-07 修复（P0）：角色比较必须归一大小写后再判。
  //   JWT 里账号 role 是**小写**（'dominator' / 'referee'），旧实现拿大写字面量直接比
  //   → GM 代投恒 403 OWNER_MISMATCH（实测三分支全拒，只能换同主号才投得出去）。
  //   与 canIssueCommand 的 (snap?.role || liveRole).toUpperCase() 保持同一口径。
  const snapRole = (battle as any)?.state_snapshot?.roles?.[String(userId)]?.role || role || '';
  const gmRole = String(snapRole || '').toUpperCase();
  const isGM = gmRole === 'REFEREE' || gmRole === 'DOMINATOR';
  const isOwner = userId != null && lockedOwner != null && String(userId) === String(lockedOwner);
  if (!isOwner && !(isGM && lockedIsAI)) {
    return { ok: false, code: 'OWNER_MISMATCH', status: 403, message: '仅锁定反应者的拥有者(或 GM 代投 AI)可响应' };
  }
  // 锁定反应者一致性：unitId 必须等于 lockedReactorId（防误调/越权）
  if (pend.lockedReactorId !== String(unitId)) {
    return { ok: false, code: 'NOT_LOCKED_REACTOR', status: 409, message: 'unitId 必须为锁定反应者(lockedReactorId)' };
  }

  const reactor = pend.reactors.find((r: any) => String(r.unitId) === String(pend.lockedReactorId));
  if (!reactor) return { ok: false, code: 'REACTOR_NOT_FOUND', status: 404 };
  if (!reactor.available_choices.includes(choice)) {
    return { ok: false, code: 'INVALID_CHOICE', status: 400, message: 'choice 不在 available_choices 中（保持 pending）' };
  }

  // D9-3 二次射程校验（玩家自选 skill_id）：校验失败 400 并保持 pending
  const cUnit = battle.units.get(String(pend.lockedReactorId));
  const aUnit = battle.units.get(String(pend.attackerId));
  const bUnit = battle.units.get(String(pend.defenderId));
  if (choice === 'replace' || choice === 'counter') {
    const targetForSkill = choice === 'replace' ? bUnit : aUnit;
    const sel = resolveSelectedSkill(battle, selectedSkillId, cUnit, targetForSkill, choice);
    if (sel.error) {
      // ★ 2026-12-07 修复：resolveSelectedSkill 返回的是 { error: { status, body: { error, message } } }，
      //   而本函数与路由是按 { ok, status, code, message } 消费的 —— 旧代码直接 `return sel.error`，
      //   导致 outcome.code / outcome.message 全为 undefined，接口只回一个光秃秃的 {"success":false}，
      //   前端只能显示「未知错误」。此处统一归一，错误码与文案原样透出。
      const e: any = sel.error;
      const b: any = e?.body || {};
      return {
        ok: false,
        code: b.error || e?.code || 'SKILL_INVALID',
        status: e?.status || b.status || 400,
        message: b.message || e?.message || '所选技能不可用于本次反应',
      };
    } // 保持 pending（未 clearTimeout 前已在此分支前拦截）
    // 通过校验则暂存，供下方使用
    (pend as any)._selectedSkill = sel;
  }

  if (pend.timerId) clearTimeout(pend.timerId);
  pend.phase = 'settling';

  const req = pend.originalRequest;
  const outcome: any = { choice, reactorId: String(pend.lockedReactorId) };
  // ★ P0-6：移动伏击标记。`/move` 复用同一套 pendingSurprise 时传入
  //   { attacker_id: unit.unitId, target_id: unit.unitId, __moveAmbush: true }，
  //   历史实现中全仓无人消费该标记，导致「恢复原攻击」分支用 attacker==target 的自身参数重放攻击
  //   → 单位自己打自己（自伤）。移动伏击**没有「原攻击」可恢复**（原攻击是"移动"这个动作本身，
  //   而移动已被中断且不结算伤害），因此该分支必须直接结束本次伏击响应、不发起任何攻击。
  const isMoveAmbush = req?.__moveAmbush === true;

  if (choice === 'giveup') {
    if (isMoveAmbush) {
      // 移动伏击 + 放弃：不恢复任何攻击（原请求 attacker_id === target_id，重放即自伤）
      outcome.resume = null;
      outcome.moveAmbushSettled = true;
    } else {
      // 恢复原攻击（A 未消耗）
      outcome.resume = runAttackInternal(battle, {
        attackerId: pend.attackerId,
        targetId: pend.defenderId,
        attack_type: req.attack_type,
        skill_id: req.skill_id,
        skill_key: req.skill_key,
        skill_name: req.skill_name,
        context: req.context,
        aoe_dir: req.aoe_dir, // ★ M04：奇袭恢复原攻击时显式方向一并重放
        skillKey: req.skillKey,
        inlineDef: req.inlineDef,
        isSurpriseResolution: true,
        skipConsume: false,
      });
    }
  } else if (choice === 'replace') {
    // 以 C 攻 B 重放；A 的攻击被剥夺 → 记债锁
    // ★ P0-6：移动伏击下 A（= 移动者）并没有"待剥夺的攻击"，且 target 即 A 本人，
    //   故跳过 AP 剥夺（仅记录奇袭代价），攻击目标仍为 pend.defenderId（移动者）。
    recordDebt(cUnit);
    const sel = (pend as any)._selectedSkill;
    outcome.replace = runAttackInternal(battle, {
      attackerId: String(pend.lockedReactorId),
      targetId: pend.defenderId,
      attack_type: sel.attack_type,
      skill_id: sel.skill_id,
      skill_key: sel.skill_key,
      // ★ 内联定义 + skillKey 同传：否则 buildSkillDef 退化成不存在的 'melee'/'ranged'，伤害恒 0
      skillKey: sel.skill_key,
      inlineDef: sel.inlineDef,
      context: {},
      isSurpriseResolution: true,
      skipConsume: false,
    });
    // ★ M39：A 的行动点剥夺改到**结算之后**（原先在重放之前扣，属"先扣后结算"，与统一口径冲突）。
    //   谁付账的语义一字未改（仍是 A 被剥夺 1 点战术行动点），只把时机挪到结算完成之后。
    // ★ 2026-12-07 用户裁决（勿"顺手修正"）：这里的剥夺**不看**奇袭那一击是否真的打出。
    //   被伏击方无条件损失 1 点战术行动点——这是「被伏击的代价」，不是「行动消耗」，
    //   因此不受 M39 的"被拒绝就不扣"约束。裁决理由（用户原话）：这样能保证偷袭者更快拉到仇恨，
    //   偷袭席位的基础策略本就是高收益高风险，所以倾向让偷袭在单次行动里更有分量。
    if (!isMoveAmbush) {
      consumeActionPoint(aUnit, 'ATTACK', 1);
      markStandbyIfDone(aUnit);
    }
  } else if (choice === 'counter') {
    // ★ P0-6：移动伏击下 A（移动者）没有"待剥夺的攻击"，跳过 AP 剥夺
    recordDebt(cUnit);
    const sel = (pend as any)._selectedSkill;
    // ★ P0-5：先攻发动前掷一次黑红骰（固定 ×1.5 倍率已删除）
    //   黑骰 → 本次攻击最终伤害 +ceil(点数/2)（加法，落在所有减伤之后）
    //   红骰 → 无伤害加成，改记「下一次自己回合可移动距离 −点数」（一次性、不叠加、不重掷）
    const ambushRoll = rollAmbushDie(battle);
    if (ambushRoll.color === 'red') applyAmbushRedDice(cUnit, ambushRoll.movePenalty);
    outcome.ambushRoll = ambushRoll;
    outcome.counter = runAttackInternal(battle, {
      attackerId: String(pend.lockedReactorId),
      targetId: pend.attackerId,
      attack_type: sel.attack_type,
      skill_id: sel.skill_id,
      skill_key: sel.skill_key,
      // ★ 同 replace：必须带内联定义，否则黑骰加成无处可加（0 伤害 +0 仍是 0）
      skillKey: sel.skill_key,
      inlineDef: sel.inlineDef,
      context: {},
      isSurpriseResolution: true,
      skipConsume: false,
      ambushBonusDamage: ambushRoll.damageBonus,
    });
    const aDead = (aUnit.currentStats?.hp ?? 1) <= 0;
    if (isMoveAmbush) {
      // ★ P0-6：移动伏击没有「原攻击」可恢复 —— 直接结束本次伏击响应，绝不重放 attacker==target 的自伤攻击。
      outcome.moveAmbushSettled = true;
    } else if (aDead) {
      outcome.counterKilled = true; // A→B 原攻击 nullify
    } else {
      // 恢复原攻击（A 已消耗，skipConsume + force 绕过待机门控；D9-6）
      outcome.resume = runAttackInternal(battle, {
        attackerId: pend.attackerId,
        targetId: pend.defenderId,
        attack_type: req.attack_type,
        skill_id: req.skill_id,
        skill_key: req.skill_key,
        skill_name: req.skill_name,
        context: req.context,
        aoe_dir: req.aoe_dir, // ★ M04：奇袭恢复原攻击时显式方向一并重放
        skillKey: req.skillKey,
        inlineDef: req.inlineDef,
        isSurpriseResolution: true,
        skipConsume: true,
        force: true,
      });
    }
    // ★ M39：A 的行动点剥夺统一挪到**整段奇袭结算完成之后**（先攻 + 恢复原攻击都已落地）。
    //   语义不变：仍是 A 被剥夺 1 点战术行动点，只是不再"先扣后结算"。
    //   注：上面恢复原攻击仍用 skipConsume:true —— A 的这次攻击由本行统一付账，不能付两次。
    // ★ 2026-12-07 用户裁决（勿"顺手修正"）：同 replace 分支——被伏击方无条件损失 1 点，
    //   不因奇袭那一击被引擎拒绝而豁免。这是「被伏击的代价」而非「行动消耗」。
    if (!isMoveAmbush) {
      consumeActionPoint(aUnit, 'ATTACK', 1);
      markStandbyIfDone(aUnit);
    }
  }

  // D9-4 强制显形（破隐条件①的奇袭形态）：发动奇袭（replace/counter）后无论结果 C 强制显形；
  // giveup 不动 stealth。统一走 breakStealth → 登记破隐坐标（P0-4.3），不再裸置 false。
  if (choice !== 'giveup' && cUnit) breakStealth(cUnit, 'surprise', battle);

  pend.phase = 'done';
  (battle as any).pendingSurprise = null;
  return { ok: true, outcome };
}

/** D3 兜底：战局终止/掉线时释放 pending（当前无 delete 路由，供 /state reap 与未来 dispose 调用） */
function disposePendingSurprise(battleId: string): void {
  const b = requireBattle(battleId);
  if (!b) return;
  const pend = (b as any).pendingSurprise;
  if (pend?.timerId) clearTimeout(pend.timerId);
  (b as any).pendingSurprise = null;
}

/** D3 兜底：清除已过期的僵尸 pending（timer 未触发时的双保险）。
 * （重hydration 的 reconcile 由 combatSnap 自包含实现，见 combatSnap.reconcileBattle） */
function reapStalePending(battle: any): void {
  const pend = (battle as any).pendingSurprise;
  if (pend && pend.phase === 'waiting' && Date.now() > pend.deadline) {
    forceSettleOnTimeout(battle.id, battle);
  }
}

// ============================================
// ★ 阶段 B·审计报告 #1 修复：补齐缺失的 /attack 主路由
// 前端 NewBattleView.executeAttack / executeSkillAttack 调用 combatAPI.attack
// → POST /api/combat/:battleId/attack。此前该路由不存在(404)，攻击真实路径未接通，
// 导致 #2/#3 距离校验无法在游戏内生效。本路由复用 /skill 的 .cjs 执行引擎 + 距离校验，
// 并把响应结构对齐前端期望（combat_result.final_damage / attacker_direction / surprise_triggered）。
// Body：attacker_id / target_id / attack_type(melee|ranged|skill) / skill_id(UUID，技能攻击时) / context
// ============================================
// ★ M34：写接口强制鉴权（无 token → 401），仅旁观 /state 保留 authenticateOptional。
router.post('/api/combat/:battleId/attack', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const {
    attacker_id,
    target_id,
    attack_type,
    skill_id,
    skill_key,
    skill_name,
    context,
    // ★ M04：前端地图炮显式方向（1-6）此前在 /attack 被丢弃，导致方向选择失灵；
    //   与 /skill 同口径解构，经 normalizeAoeDir 校验后透传给引擎（见 runAttackInternal）。
    aoe_dir,
  } = req.body || {};

  // ★ M04：1–6 类型校验——合法方向原样透传，非法值忽略为 null（不拒绝整次攻击、不崩溃）。
  //   与 /skill 共用同一归一化器，跨路由断言见文件顶部。
  const safeAoeDir = normalizeAoeDir(aoe_dir);

  if (!attacker_id) {
    res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'attacker_id 为必填项' });
    return;
  }

  const battle = requireBattle(battleId);
  if (!battle) { res.status(404).json({ success: false, error: 'BATTLE_NOT_FOUND' }); return; }

  const casterUnit = battle.units.get(String(attacker_id));
  if (!casterUnit) { res.status(404).json({ success: false, error: 'CASTER_UNIT_NOT_FOUND' }); return; }
  const exeCaster = toExecutorUnit(casterUnit);

  // 被动调度器：攻击单位开始行动时按 trigger 条件自动发动被动技能
  const passiveLogsAttack = evaluatePassives(casterUnit, battle);

  let exeTarget: any = null;
  let writeBackTarget: any = null;
  if (target_id) {
    const tu = battle.units.get(String(target_id));
    if (!tu) { res.status(404).json({ success: false, error: 'TARGET_UNIT_NOT_FOUND' }); return; }
    exeTarget = toExecutorUnit(tu);
    writeBackTarget = tu;
  }

  // 解析技能 key：技能攻击需 skill_id(UUID) → glossary key；基础攻击用 melee/ranged 并内联定义
  let skillKey: any;
  let inlineDef: any = null;
  if (attack_type === 'skill') {
    // 系统级兜底：支持按 id / key / name 任意一种身份解析拥有技能，
    // 不再因缺少 skill_id 直接返回 VALIDATION_ERROR，确保整个技能系统不会因标识问题整体崩坏。
    const owned =
      (exeCaster.skills || []).find((s: any) => skill_id && s.id === skill_id) ||
      (exeCaster.skills || []).find((s: any) => skill_key && (s.key === skill_key || s.skill_key === skill_key)) ||
      (exeCaster.skills || []).find((s: any) => skill_name && s.name === skill_name);
    if (owned) {
      // 优先用归属技能自身的射程定义交给引擎；保证 UI/高亮/校验/结算同源
      skillKey = owned?.key || owned?.skill_key || owned?.name || skill_id;
      // ★ 射程唯一真相源：一律由 getSkillRangeFields 派生（类型基准 + 词条显式射程）。
      // 废除旧 `?? 1` 写死——任何缺失/误填都不应把远程炮压成 1 格。
      const rf = getSkillRangeFields(owned);
      const realRange = rf.maxRange;
      const realMin = rf.minRange;
      const isRanged = /远程|ranged|射击|shot/i.test(String(owned.type || '')) || owned.damageType === 'ENERGY';
      inlineDef = {
        type: 'active',
        label: owned.name,
        category: isRanged ? 'ranged' : 'melee',
        action_type: 'attack',
        attack_stat: isRanged ? 'ranged' : 'melee',
        damage_kind: owned.damageType === 'ENERGY' ? 'energy' : 'kinetic',
        cast_range: realRange,
        min_cast_range: realMin,
        max_range: realRange,
        min_range: realMin,
        base_damage: (isRanged ? (exeCaster.ranged || exeCaster.attack || 0) : (exeCaster.melee || exeCaster.attack || 0)) + getEquipmentAttackStat(casterUnit, (owned as any)?.slot ?? null, isRanged),
        dice_type: '1d6',
        success_line: DiceService.getConfig().hitCheck?.successLine ?? 4,
        success_bonus_damage: 0,
        is_manual_roll: false,
        target_filter: 'enemy',
        requires_hit: true,
        height_bonus_enabled: true,
      };
    } else {
      // 未在本体拥有技能列表中命中：把请求的身份当作 glossary 键交给引擎解析完整定义；
      // 引擎若也无法命中则退化为基础远程攻击定义，保证技能攻击永不因解析失败而阻断。
      skillKey = skill_key || skill_name || skill_id || null;
      if (!skillKey) {
        res.status(400).json({ success: false, error: 'SKILL_IDENTIFIER_MISSING', message: '技能攻击需提供 skill_id / skill_key / skill_name 之一' });
        return;
      }
      inlineDef = {
        type: 'active',
        label: String(skillKey),
        category: 'ranged',
        action_type: 'attack',
        attack_stat: 'ranged',
        damage_kind: /能量|energy|光束|beam|电磁|em/i.test(String(skill_key || skill_name || '')) ? 'energy' : 'kinetic',
        // 退化兜底：category:'ranged' 经 getSkillRangeFields 派生（基准 3），不再写死 cast_range:2
        ...(() => {
          const rf = getSkillRangeFields({ category: 'ranged' });
          return { cast_range: rf.maxRange, max_range: rf.maxRange, min_cast_range: rf.minRange, min_range: rf.minRange };
        })(),
        base_damage: (exeCaster.ranged || exeCaster.attack || 0) + getEquipmentAttackStat(casterUnit, null, true),
        dice_type: '1d6',
        success_line: DiceService.getConfig().hitCheck?.successLine ?? 4,
        success_bonus_damage: 0,
        is_manual_roll: false,
        target_filter: 'enemy',
        requires_hit: true,
        height_bonus_enabled: true,
      };
    }
  } else {
    // 攻击必须由机体携带的技能承载，不存在"普通攻击"概念。
    // 不接受无 skill_id 的 ranged/melee 基础攻击分支。
    res.status(400).json({
      success: false,
      error: 'SKILL_REQUIRED',
      message: '攻击必须由技能承载：请提供 attack_type=skill 并携带 skill_id / skill_key / skill_name',
    });
    return;
  }

  // ★ Phase 31-RangeNormalize：射程判定由前端"选中目标"阶段权威完成（getSkillRange + validTargets 门控）。
  // 内部 executeUniversalSkill 已用 isTargetInRange（shared-kernel 纯函数）兜底校验，
  // 三端共用同一套函数，杜绝"前端能选后端打不出"。选中即视为已通过射程判定。

  // 任务 4.3 — 奇袭拦截（D9-1: 奇袭结算链内 __surpriseResolution 跳过拦截，避免套娃）
  if (!(req.body as any).__surpriseResolution) {
    // ★ P1 修复（2026-12）：奇袭中断的两条响应体此前直接吐 serializePending 原文（reactors/
    //   lockedReactorId/attackerId/defenderId 全裸奔）。unitId 修好后这就是一条真实的泄漏通道
    //   （隐匿反应者的 id 会被吐给任何发起攻击的人）。此处统一改走唯一裁切出口 stateViewFor，
    //   其 surprise 已按 viewer 剔除不可见反应者/攻守 id。
    const existing = (battle as any).pendingSurprise;
    if (existing && existing.phase !== 'done') {
      res.status(409).json({
        success: false,
        error: 'SURPRISE_IN_PROGRESS',
        message: '当前战局存在进行中的奇袭中断，请等待结算或响应',
        surprise: stateViewFor(battle, req).surprise,
      });
      return;
    }
    const intercept = maybeInterceptSurprise(battleId, battle, {
      attacker_id,
      target_id,
      attack_type,
      skill_id,
      skill_key,
      skill_name,
      context,
      aoe_dir: safeAoeDir, // ★ M04：奇袭挂起后恢复原攻击时方向不丢失
      skillKey,
      inlineDef,
    });
    if (intercept.interrupted) {
      // 触发推送，让 reactor（其他客户端）经 socket 收到 pendingSurprise 并弹出 QTE
      battleStore.set(battleId, battle);
      // ★ P1：中断响应同样过裁切（反应者按定义都是攻击方的敌方，故观众视角下不应出现其 id）
      const view = stateViewFor(battle, req);
      res.status(200).json({
        success: false,
        interrupted: true,
        surprise: view.surprise,
        viewer: view.viewer,
      });
      return;
    }
  }

  const r = runAttackInternal(battle, {
    attackerId: attacker_id,
    targetId: target_id,
    attack_type,
    skill_id,
    skill_key,
    skill_name,
    context: context || {},
    aoe_dir: safeAoeDir, // ★ M04：/attack 显式方向（1-6）透传，与 /skill 同口径
    skillKey,
    inlineDef,
    isSurpriseResolution: !!(req.body as any).__surpriseResolution,
  });
  if (!r.ok) {
    res.status(r.status || 400).json({ success: false, error: r.code, message: r.message });
    return;
  }

  const { casterUnit: cu, writeBackTarget: wbt, result, reactionEvents, reactionLog, pendingSnatch, pendingReaction, victoryResult, luckyEffect } = r;

  // D9-10 隐匿规则（破隐条件①）：真实攻击（非奇袭重放）强制破隐。
  // 统一走 breakStealth → 登记破隐坐标（P0-4.3），保证攻击破隐与邻近破隐同源同广播。
  if (cu && !r.isSurpriseResolution) breakStealth(cu, 'attack', battle);

  // P8：追加战报缓冲（随推送流携带给前端）
  appendCombatLog(requireBattle(battleId), {
    type: 'combat',
    caster: (cu as any)?.id ?? (cu as any)?.unitId,
    target: (wbt && ((wbt as any).id ?? (wbt as any).unitId)) || null,
    dmg: result?.final_damage ?? 0,
    kind: result?.damage_kind,
    skill: skill_key ?? null,
    crit: result?.is_crit ?? false,
  });

  // 触发实时推送：攻击结算（破隐/战损/战报）已落到内存态，必须 set 才经 comm 广播给各客户端
  battleStore.set(battleId, battle);

  // 隐患二收尾：攻击击杀触发终局 → 清快照，避免 SQLite 膨胀
  if (victoryResult && (victoryResult as any).victory) {
    (battle as any).status = 'finished';
    clearBattleSnapshot(battleId);
  }

  // 响应结构对齐前端消费（combat_result.final_damage / surprise_triggered）
  res.json({
    success: true,
    attacker_id: (cu as any)?.id ?? (cu as any)?.unitId ?? attacker_id,
    target_id: (wbt && ((wbt as any).id ?? (wbt as any).unitId)) || target_id,
    combat_result: {
      triggered: result?.triggered ?? true,
      final_damage: result?.final_damage ?? 0,
      is_crit: !!result?.is_crit,
      killed: !!result?.killed,
      killed_targets: Array.isArray(result?.killedTargets) ? result.killedTargets : [],
      dodged: result?.dodged ?? false,
      counter_triggered: result?.counter_triggered ?? false,
      counter_damage: result?.counter_damage ?? 0,
      attack_type: result?.attack_type,
      attack_stat: result?.attack_stat,
      damage_kind: result?.damage_kind,
      dice: result?.dice ?? null,
      message: result?.message ?? '',
      formula: result?.formula ?? null,
      sizeBanner: result?.sizeBanner ?? null,
      sizeTactic: result?.sizeTactic ?? null,
      // ★ Phase 32-AOE：多目标结算汇总（地图炮/AOE 命中全体）透传给前端弹窗
      targets: Array.isArray(result?.targets) ? result.targets : null,
      hit_count: result?.hit_count ?? 0,
      aoe_mode: result?.aoe_mode ?? null,
      // ── 阶段 6：机动差值与姿态数据透传（严格对齐 damagePipe.stages，禁止臆造字段） ──
      mobility_diff: (result && result.stages) ? (result.stages.mobility_diff ?? 0) : 0,
      sniper_mobility_reduction: (result && result.stages) ? (result.stages.sniper_mobility_reduction ?? 0) : 0,
      height_bonus: (result && result.stages) ? (result.stages.height_bonus ?? 0) : 0,
      attacker_stance: (casterUnit && casterUnit.stance) ? String(casterUnit.stance) : null,
      defender_stance: (writeBackTarget && writeBackTarget.stance) ? String(writeBackTarget.stance) : null,
    },
    skill_id: skill_id ?? null,
    surprise_triggered: false,
    engine: 'combat-service/.cjs',
    reaction_events: reactionEvents,
    reaction_log: reactionLog,
    lucky_effect: luckyEffect,
    pending_snatch: pendingSnatch ?? null,
    pending_reaction: pendingReaction ?? null,
    victory: victoryResult,
    interrupted: false,
    passive_triggers: passiveLogsAttack.length ? passiveLogsAttack : undefined,
    // ★ P0-3 出口②：攻击结算后的 state 与 /state 同源（统一视角裁切）。
    //   注：本路由未挂 authenticate（保持既有「无 token 可攻击」行为），故无 token 时
    //   req.auth 缺失 → 按观众裁切；前端攻击后统一 refreshState() 拉 /state，不依赖本字段。
    state: stateViewFor(battle, req),
  });
});

// ============================================
// ★ M14：结算预览（干跑）—— POST /api/combat/:battleId/preview-attack
//
// 目的：让前端「结算预览卡」显示**权威**预计伤害，而不是在 Vue 里重算
//   `base_damage - mitigation`（那必然与结算管线分叉）。M14 验收原文是
//   「预览数值与结算一致」，本端点保证一致的方式只有一条：**跑同一条结算管线**。
//
// 零副作用的三道保险（缺一不可）：
//   ① 战局深拷贝：units / combatLog / stealthReveals / aiActions / log / map 全部克隆，
//      runAttackInternal 的 HP 写回、状态挂接、胜负判定全落在克隆体上；
//   ② 引擎纯计算模式：runAttackInternal 传 __pure → executeUniversalSkill(..., {pure:true})，
//      不消费「排除防御」、不标记 once_per_match；
//   ③ 骰子隔离：预览期间把共享 DiceService 的 roll/rollDetails/rollMany/check 临时替换为固定点数，
//      finally 还原（同 glossary.ts 靶场既有做法）。因此**不推进全局 PRNG 序列、
//      也不占用 _battleDiceNonce**——玩家反复预览无法刷出想要的真实骰点。
//   预览不含真实骰面，故响应里 dice_required 明确标出并按 assumed_roll 计算（默认=命中线 4）。
// ============================================

/** 预览用深拷贝：优先 structuredClone，遇不可克隆值退回 JSON，最后退回原引用（只读语义下仍安全） */
function cloneForPreview<T>(v: T): T {
  if (v === undefined || v === null) return v;
  try { return structuredClone(v); } catch { /* fallthrough */ }
  try { return JSON.parse(JSON.stringify(v)); } catch { /* fallthrough */ }
  return v;
}

/** 构建预览用战局副本：单位表与所有可写缓冲全部克隆，奇袭状态机不参与预览 */
function cloneBattleForPreview(battle: any): any {
  const src: any = battle?.units;
  const list: any[] = (src && typeof src.values === 'function')
    ? Array.from(src.values())
    : (Array.isArray(src) ? src : []);
  const units = new Map<string, any>();
  for (const u of list) {
    if (!u) continue;
    units.set(String(u.unitId ?? u.id ?? ''), cloneForPreview(u));
  }
  return {
    ...battle,
    units,
    // 以下都是「真实结算会被写入」的缓冲/事件流，必须克隆（否则预览会污染真实战报）
    combatLog: cloneForPreview(Array.isArray(battle?.combatLog) ? battle.combatLog : []),
    stealthReveals: cloneForPreview(Array.isArray(battle?.stealthReveals) ? battle.stealthReveals : []),
    aiActions: cloneForPreview(Array.isArray(battle?.aiActions) ? battle.aiActions : []),
    log: cloneForPreview(Array.isArray(battle?.log) ? battle.log : []),
    map: cloneForPreview(battle?.map),
    // 奇袭中断带 setTimeout 句柄且是异步状态机，预览一概不参与（预览也不该被奇袭打断）
    pendingSurprise: null,
  };
}

/**
 * 在「骰子被钉死」的前提下跑一次真实结算管线。
 * 返回 { ok, result, ... }，与 runAttackInternal 同构。
 */
function runPreviewPipeline(battle: any, opts: any, assumedRoll: number): any {
  const dice: any = DiceService as any;
  // ① 骰子面钉死：roll/rollDetails/rollMany 一律返回 assumedRoll；check 一律命中。
  const FNS = ['roll', 'rollDetails', 'rollMany', 'check'] as const;
  const saved: Array<{ fn: string; had: boolean; val: any }> = [];
  for (const fn of FNS) {
    saved.push({ fn, had: Object.prototype.hasOwnProperty.call(dice, fn), val: (dice as any)[fn] });
    if (fn === 'roll') (dice as any)[fn] = () => assumedRoll;
    else if (fn === 'rollDetails') (dice as any)[fn] = () => [assumedRoll];
    else if (fn === 'rollMany') (dice as any)[fn] = () => [assumedRoll];
    else (dice as any)[fn] = () => true; // check：按「命中」处理，与 assumedRoll>=successLine 的默认假设一致
  }
  // ② 暴击关死：DamagePipe.checkCrit 用 `roll(6) >= critThreshold`，而 crit 倍率取自 Math.random，
  //    若 assumedRoll>=5 会触发随机暴击 → 预览自身变得不可复现（同一请求两次结果不同）。
  //    预览语义是「以指定骰面估算、不含暴击随机」，故把阈值临时抬到不可能命中，finally 还原。
  //    config 是原型上的 getter（无 setter），实例赋值会被严格模式拒绝 → 用 defineProperty 建自有属性，
  //    finally 删除该自有属性即恢复原型 getter 的实时读 glossary 行为。
  const cfgHadOwn = Object.prototype.hasOwnProperty.call(dice, 'config');
  const cfgSaved = dice.config;
  let cfgPatched = false;
  try {
    Object.defineProperty(dice, 'config', {
      value: { ...(cfgSaved || {}), critThreshold: 999 },
      configurable: true, writable: true, enumerable: false,
    });
    cfgPatched = true;
  } catch { /* 极端只读环境：退化为允许随机暴击，仍不影响零副作用 */ }
  const clone = cloneBattleForPreview(battle);
  try {
    return runAttackInternal(clone, {
      ...opts,
      // 预览不做轮次/AP 门控（门控只否决行动，不影响伤害数值），也不进奇袭状态机
      force: true,
      skipConsume: true,
      isSurpriseResolution: true,
      __pure: true,
    });
  } finally {
    for (const s of saved) {
      if (s.had) (dice as any)[s.fn] = s.val;
      else delete (dice as any)[s.fn];  // 原型方法：删掉自有属性即恢复原型查找
    }
    if (cfgPatched) {
      if (cfgHadOwn) Object.defineProperty(dice, 'config', { value: cfgSaved, configurable: true, writable: true, enumerable: false });
      else { try { delete dice.config; } catch { /* noop */ } } // 原型 getter：删掉自有属性即恢复
    }
  }
}

/**
 * 预览「覆盖格」——直接用权威内核 enumerateSkillHitCells 算形状footprint，
 * 与 skillExecutor 结算侧（combat-core L1351）调用的是**同一个内核函数**，绝不另写形状公式。
 *
 * 只在能唯一确定 origin/direction 时返回 footprint，否则返回 null 交由结算 targets 兜底：
 *   - radius(靶心) ：origin = aoe_origin==='target' ? 主目标 : 施法者；方向无关
 *   - rect(矩形)   ：origin = 主目标（契约 §4.1）；方向无关
 *   - mapcannon    ：必须显式 aoe_dir 1..6 才可算；未给方向时引擎会按目标方位自动量化，
 *                    这段量化只存在于引擎内，预览端不重写，改由 targets 兜底（避免第二套方向算法）
 */
function computePreviewFootprint(
  battle: any, caster: any, target: any, entry: any, aoeDirRaw: any,
): Array<{ q: number; r: number }> | null {
  if (!entry || typeof entry !== 'object') return null;
  const aoe = entry.aoe && typeof entry.aoe === 'object' ? entry.aoe : {};
  const hasRadius = Number(aoe.radius) > 0 || Number(aoe.spread) > 0 || Number(entry.aoe_radius) > 0;
  const hasRect = entry.aoe_mode === 'rect' && entry.aoe_rect && typeof entry.aoe_rect === 'object';
  const dirs = entry.map_cannon && entry.map_cannon.directions;
  const hasMapCannon = !!(dirs && typeof dirs === 'object' && Object.keys(dirs).length);
  if (!hasRadius && !hasRect && !hasMapCannon) return null;
  const dir = normalizeAoeDir(aoeDirRaw);
  if (hasMapCannon && dir == null) return null; // 方向未知 → 不重写引擎的方位量化
  const originRaw = entry.aoe_origin === 'target' ? (target || caster) : caster;
  if (!originRaw) return null;
  const oq = Number(originRaw?.position?.q ?? originRaw?.q);
  const or_ = Number(originRaw?.position?.r ?? originRaw?.r);
  if (!Number.isFinite(oq) || !Number.isFinite(or_)) return null;
  const bounds = battle?.map && Number(battle.map.width) > 0 && Number(battle.map.height) > 0
    ? { width: Number(battle.map.width), height: Number(battle.map.height) } : null;
  try {
    const res = enumerateSkillHitCells({ q: oq, r: or_ }, entry, dir == null ? null : dir, 0, bounds);
    const cells = (res?.cells || []).map((c: any) => ({ q: Number(c.q), r: Number(c.r) }))
      .filter((c: any) => Number.isFinite(c.q) && Number.isFinite(c.r));
    return cells.length ? cells : null;
  } catch {
    return null; // 内核异常（如 rect 配置非法）→ 不阻断预览，交由 targets 兜底
  }
}

/**
 * ★ 2026-12-07：**非攻击类词条**（`action_type !== 'attack'`：debuff / buff / heal / passive）
 * 的预览命中集合 —— 与结算侧减益执行器**同一套过滤口径**，绝不另写第二套。
 *
 * 结算侧权威实现：`services/combat-service/src/services/combatCore/skillExecutor.cjs`
 *   `_resolveDebuffAoeTargets`：
 *     覆盖格 = 内核 `enumerateSkillHitCells`；
 *     目标   = 覆盖格 ∩ 存活 ∩ target_filter（enemy 默认 / ally / all）∩ 排除施法者（include_caster 例外）。
 * 本函数逐条照搬（存活判定同样读 currentStats.hp/hp/current_hp，NaN 视为存活；
 * faction 同样取 `faction ?? ownerId`），因此 `hit_cells ⊆ shape_cells` 恒成立，
 * 且「预览命中单位集合 ≡ 结算命中单位集合」。
 *
 * 只算**命中单位集合**，不算效果数值：效果依赖掷骰分支（如投掷 1-3 易伤 / 4-6 机动），
 * 预览不伪造掷骰，故不承诺效果。
 */
function previewNonAttackHitUnits(
  battle: any, casterUnit: any, entry: any, shapeCells: Array<{ q: number; r: number }>,
): { units: any[]; filter: string; includeCaster: boolean } {
  // ★ M55（2026-12-07）：与结算侧 skillExecutor._resolveDebuffAoeTargets 逐字同口径 ——
  //   范围命中只认 aoe_target_filter。旧写法 `entry.target_filter ?? entry.aoe_target_filter`
  //   会被恒有值的 target_filter（默认 'enemy'）短路，使友伤开关永远无效。
  const filter = String((entry as any)?.aoe_target_filter ?? 'enemy').toLowerCase();
  const includeCaster = Boolean(entry?.engine_meta?.include_caster ?? entry?.include_caster);
  const hitSet = new Set((shapeCells || []).map((c) => `${Number(c.q)},${Number(c.r)}`));
  if (!hitSet.size) return { units: [], filter, includeCaster };
  const casterId = String(casterUnit?.unitId ?? casterUnit?.id ?? '');
  const casterFaction = String(casterUnit?.faction ?? casterUnit?.ownerId ?? '');
  const rawUnits: any[] = battle?.units && typeof battle.units.values === 'function'
    ? Array.from(battle.units.values())
    : (Array.isArray(battle?.units) ? battle.units : []);
  const out: any[] = [];
  for (const u of rawUnits) {
    if (!u) continue;
    const uid = String(u.unitId ?? u.id ?? '');
    if (uid === casterId && !includeCaster) continue;   // 硬约束：默认排除施法者自身
    const stats = u.currentStats || u.stats || {};
    const hp = Number(u.hp ?? u.current_hp ?? stats.hp);
    if (Number.isFinite(hp) && hp <= 0) continue;        // 只认存活单位
    const q = Number(u?.position?.q ?? u?.q);
    const r = Number(u?.position?.r ?? u?.r);
    if (!Number.isFinite(q) || !Number.isFinite(r)) continue;
    if (!hitSet.has(`${q},${r}`)) continue;
    const f = String(u.faction ?? u.ownerId ?? '');
    if (filter === 'enemy' && f === casterFaction) continue;
    if (filter === 'ally' && f !== casterFaction) continue;
    out.push({ unitId: uid, name: u.name ?? null, q, r, hp_before: Number(stats.hp ?? 0) });
  }
  return { units: out, filter, includeCaster };
}

router.post('/api/combat/:battleId/preview-attack', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const { target_id, attack_type, skill_id, skill_name, context, aoe_dir, assumed_roll } = req.body || {};
  // 技能身份：兼容 snake_case / camelCase（前端既有两种写法都有）
  const skill_key = req.body?.skill_key ?? (req.body as any)?.skillKey ?? null;
  // 未显式给 attack_type 但给了技能身份时，按技能攻击处理（预览只支持技能承载的攻击，与 /attack 同规则）
  const atkType = attack_type || (skill_id || skill_key || skill_name ? 'skill' : undefined);
  // ★ 与 /attack 同形：attacker_id / target_id 是 /attack 的规范字段名，必须先认；
  //   再兜底 camelCase 与 caster/target 惯例。pickId 逐候选归一（含字符串直传）。
  const attackerId = pickId(
    req.body?.attacker_id, (req.body as any)?.attackerId,
    (req.body as any)?.casterUnitId, (req.body as any)?.caster_unit_id,
    (req.body as any)?.caster_id, (req.body as any)?.unitId, (req.body as any)?.unit_id,
  );
  const targetId = pickId(
    req.body?.target_id, (req.body as any)?.targetId,
    (req.body as any)?.targetUnitId, (req.body as any)?.target_unit_id,
    (req.body as any)?.target,
  );

  if (!attackerId) { res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'attacker_id 为必填项' }); return; }

  const battle = requireBattle(battleId);
  if (!battle) { res.status(404).json({ success: false, error: 'BATTLE_NOT_FOUND' }); return; }

  const casterUnit: any = battle.units.get(String(attackerId));
  if (!casterUnit) { res.status(404).json({ success: false, error: 'CASTER_UNIT_NOT_FOUND' }); return; }

  // ★ 权限：复用 canIssueCommand（与 /move /stealth 同口径），否则 403
  if (!canIssueCommand(battle, casterUnit, (req as any).user ?? (req as any).auth)) {
    res.status(403).json({ success: false, error: 'NOT_YOUR_TURN', message: '无权预览该单位的攻击（非当前行动阵营且非所有者/裁判）' });
    return;
  }

  const targetUnit: any = targetId ? battle.units.get(String(targetId)) : null;
  if (targetId && !targetUnit) { res.status(404).json({ success: false, error: 'TARGET_UNIT_NOT_FOUND' }); return; }

  // ★ 反隐匿探测：目标若为「看不见的隐匿单位」，一律按不存在处理（404），
  //   绝不能因为「能预览」就把它暴露给敌方/观众。
  if (targetUnit) {
    const viewer = resolveStateViewer(battle, (req as any).auth);
    if (isUnitStealthed(targetUnit) && !viewerCanSeeUnit(viewer, targetUnit)) {
      res.status(404).json({ success: false, error: 'TARGET_UNIT_NOT_FOUND', message: '目标单位不存在或不可见' });
      return;
    }
  }

  // 技能身份解析：与 /attack 同口径（skill_id → skill_key → skill_name）
  let skillKey: any = null;
  let inlineDef: any = null;
  if (atkType === 'skill') {
    const owned = (casterUnit.skills || []).find((s: any) => skill_id && s.id === skill_id)
      || (casterUnit.skills || []).find((s: any) => skill_key && (s.key === skill_key || s.skill_key === skill_key))
      || (casterUnit.skills || []).find((s: any) => skill_name && s.name === skill_name);
    if (owned) {
      skillKey = owned.key || owned.skill_key || owned.name || skill_id;
      inlineDef = buildInlineDefForOwnedSkill(casterUnit, owned);
    } else {
      skillKey = skill_key || skill_name || skill_id || null;
      if (!skillKey) {
        res.status(400).json({ success: false, error: 'SKILL_IDENTIFIER_MISSING', message: '技能攻击需提供 skill_id / skill_key / skill_name 之一' });
        return;
      }
    }
  } else {
    res.status(400).json({ success: false, error: 'SKILL_REQUIRED', message: '攻击必须由技能承载：请提供 attack_type=skill 并携带 skill_id / skill_key / skill_name' });
    return;
  }

  // 预览骰面：默认取命中线（等价于「命中但无额外骰面加成」）；显式 assumed_roll(1-6) 可指定
  const successLine = (DiceService as any).getConfig?.().hitCheck?.successLine ?? 4;
  const reqRoll = Number(assumed_roll);
  const assumedRoll = (Number.isFinite(reqRoll) && reqRoll >= 1 && reqRoll <= 6) ? Math.round(reqRoll) : successLine;

  // ★ 2026-12-07：**非攻击类词条分支**（`action_type !== 'attack'`：debuff / buff / heal / passive）
  //
  //   背景：本端点原先把一切词条都丢给 runAttackInternal，而 /attack 的 buildSkillDef 会把
  //   词条重建成通用攻击 def（action_type:'attack'，丢掉 aoe / aoe_origin / target_filter / roll），
  //   于是「投掷」实测预览出 1 个目标、7 点假伤害，与 shape_cells 的 7 格自相矛盾。
  //   非攻击类词条的真实语义是「在覆盖形状内给命中单位挂状态，不产生伤害」，攻击管线根本表达不了。
  //
  //   本分支只承诺两件事（多一件都不承诺）：
  //     ① 覆盖格 shape_cells —— 仍由内核 enumerateSkillHitCells 给出（与结算同函数，未改动）；
  //     ② 命中单位集合 —— shape_cells ∩ 存活 ∩ target_filter ∩ 排除施法者
  //        （与结算侧 _resolveDebuffAoeTargets 同一套过滤，见 previewNonAttackHitUnits）。
  //   final_damage 一律 null（不拿 0 冒充伤害）；效果数值依赖掷骰分支，预览不伪造掷骰。
  const entryForPreview: any = (getGlossaryConfig()?.skills || {})[skillKey as any] || null;
  const previewActionType = String(
    entryForPreview?.action_type ?? (inlineDef as any)?.action_type ?? '',
  ).trim().toLowerCase();
  // ★ 只把**主动**非攻击类（debuff / buff / heal）纳入本分支，`passive` 一律留在原管线：
  //   glossary 里 `扫射` / `sweep` 的 action_type 是 **passive**（不是 attack），若把
  //   「!== 'attack'」一网打尽，它们的预览会从「攻击管线算出的伤害」掉成「null 伤害 + 范围过滤」，
  //   属零回归红线内的行为变更。被动词条本就不在前端战术行动列表里（点不到、不预览），
  //   故排除 passive 不影响本批目标。
  const NON_ATTACK_ACTION_TYPES = new Set(['debuff', 'buff', 'heal']);
  if (NON_ATTACK_ACTION_TYPES.has(previewActionType)) {
    const footprint = computePreviewFootprint(battle, casterUnit, targetUnit, entryForPreview, aoe_dir);
    const shapeCells = (() => {
      if (footprint) return footprint.map((c) => ({ q: c.q, r: c.r }));
      const fallback: Array<{ q: number; r: number }> = [];
      if (targetUnit?.position) fallback.push({ q: Number(targetUnit.position.q), r: Number(targetUnit.position.r) });
      else if (context?.targetCoord) {
        const { q, r } = context.targetCoord;
        if (Number.isFinite(q) && Number.isFinite(r)) fallback.push({ q, r });
      }
      return fallback;
    })();
    const { units: hitUnits, filter: hitFilter } = previewNonAttackHitUnits(
      battle, casterUnit, entryForPreview, shapeCells,
    );
    const targets = hitUnits.map((u) => ({
      unitId: u.unitId,
      name: u.name,
      q: u.q,
      r: u.r,
      // 非攻击类不产生伤害：null，不是 0（0 会被前端当成「打中但掉 0 血」）
      final_damage: null,
      hp_before: u.hp_before,
      hp_after_estimate: u.hp_before,
      killed: false,
      blockedBy: null,
      status_effects_expected: true,
      message: null,
    }));
    res.json({
      success: true,
      preview: true,
      read_only: true,
      battleId,
      attacker: { unitId: String(attackerId), name: casterUnit.name ?? null },
      target: targetUnit ? { unitId: String(targetId), name: targetUnit.name ?? null } : null,
      skill: { key: skillKey ?? null, id: skill_id ?? null, name: skill_name ?? inlineDef?.label ?? null },
      action_type: previewActionType,
      // 不产生伤害：null + 显式说明字段（不拿 0 冒充伤害）
      final_damage: null,
      total_damage: null,
      damage_applicable: false,
      damage_note: `该词条 action_type=${previewActionType}，不产生伤害；效果由引擎的减益/增益执行器按掷骰分支挂状态。预览只承诺「命中单位集合」与「覆盖格」，不承诺效果数值。`,
      targets,
      // 覆盖形状格（内核权威，与结算同一入口）；hit_cells ⊆ shape_cells 恒成立
      shape_cells: shapeCells,
      hit_cells: hitUnits.map((u) => ({ q: u.q, r: u.r, unitId: u.unitId, final_damage: null })),
      hit_filter: hitFilter,
      hit_count: hitUnits.length,
      // 骰面：非攻击类不走命中骰 → 不适用（不伪造掷骰）
      dice_required: false,
      dice_included: false,
      assumed_roll: null,
      assumed_roll_applicable: false,
      assumed_roll_note: '不适用：非攻击类词条不掷命中骰；效果分支的骰面不参与预览',
      hit_success_line: successLine,
      triggered: true,
      dodged: false,
      is_crit: false,
      attack_type: atkType,
      attack_stat: null,
      damage_kind: null,
      message: `[预览] ${entryForPreview?.label || skillKey}（${previewActionType}）：覆盖 ${shapeCells.length} 格，命中 ${hitUnits.length} 个单位（过滤 ${hitFilter}，排除施法者）`,
      formula: null,
      sizeBanner: null,
      sizeTactic: null,
    });
    return;
  }

  // 预览绝不写日志/推送：这里捕获任何异常，避免半途状态泄漏到响应外
  try {
    const r = runPreviewPipeline(battle, {
      attackerId: String(attackerId),
      targetId: targetId ? String(targetId) : undefined,
      attack_type: atkType,
      skill_id,
      skill_key,
      skill_name,
      context: context || {},
      aoe_dir: normalizeAoeDir(aoe_dir),
      skillKey,
      inlineDef,
    }, assumedRoll);

    if (!r || r.ok === false) {
      res.status(400).json({ success: false, error: r?.code || 'PREVIEW_FAILED', message: r?.message || '预览结算失败' });
      return;
    }

    const result: any = r.result || {};
    const targets: any[] = Array.isArray(result.targets) && result.targets.length
      ? result.targets.map((t: any) => {
        const bu: any = battle.units.get(String(t.unitId));
        const hpBefore = Number(bu?.currentStats?.hp ?? 0);
        const dmg = Number(t.finalDamage ?? t.final_damage ?? 0);
        return {
          unitId: String(t.unitId ?? ''),
          q: t.q ?? bu?.position?.q ?? null,
          r: t.r ?? bu?.position?.r ?? null,
          final_damage: dmg,
          hp_before: hpBefore,
          hp_after_estimate: Math.max(0, hpBefore - dmg),
          killed: hpBefore > 0 && dmg >= hpBefore,
          blockedBy: t.blockedBy ?? null,
          message: t.message ?? null,
        };
      })
      : (targetUnit ? [{
        unitId: String(targetId),
        q: targetUnit.position?.q ?? null,
        r: targetUnit.position?.r ?? null,
        final_damage: Number(result.final_damage ?? 0),
        hp_before: Number(targetUnit.currentStats?.hp ?? 0),
        hp_after_estimate: Math.max(0, Number(targetUnit.currentStats?.hp ?? 0) - Number(result.final_damage ?? 0)),
        killed: Number(targetUnit.currentStats?.hp ?? 0) > 0 && Number(result.final_damage ?? 0) >= Number(targetUnit.currentStats?.hp ?? 0),
        blockedBy: null,
        message: result.message ?? null,
      }] : []);

    // ── 命中格 vs 覆盖格（★ 两者语义不同，务必分开消费）──
    //   shape_cells：真正的覆盖形状 footprint，**来自内核** enumerateSkillHitCells（禁止自算）；
    //                单目标/无形状技能回退为「主目标所在格」。
    //   hit_cells  ：被**击中单位**所在格（targets 的 q/r），不是覆盖形状！AOE 覆盖 7 格时它只含
    //                实际被命中的单位格（可能 1 格）。保留此字段兼容前端；建议未来改名 hit_unit_cells。
    //                绝不可用 hit_cells 叠 AOE 覆盖预览（会 7 格画成 1 格）——覆盖请用 shape_cells。
    const footprint = computePreviewFootprint(
      battle, casterUnit, targetUnit, (getGlossaryConfig()?.skills || {})[skillKey], aoe_dir,
    );
    const shape_cells = (() => {
      if (footprint) return footprint.map((c) => ({ q: c.q, r: c.r }));
      const fallback: Array<{ q: number; r: number }> = [];
      for (const t of targets) if (t.q != null && t.r != null) fallback.push({ q: t.q, r: t.r });
      if (!fallback.length && targetUnit?.position) fallback.push({ q: Number(targetUnit.position.q), r: Number(targetUnit.position.r) });
      if (!fallback.length && context?.targetCoord) {
        const { q, r } = context.targetCoord;
        if (Number.isFinite(q) && Number.isFinite(r)) fallback.push({ q, r });
      }
      return fallback;
    })();
    const hit_cells = (() => {
      const cells = new Map<string, any>();
      for (const t of targets) {
        if (t.q == null || t.r == null) continue;
        cells.set(`${t.q},${t.r}`, { q: t.q, r: t.r, unitId: t.unitId, final_damage: t.final_damage });
      }
      if (cells.size === 0 && context?.targetCoord) {
        const { q, r } = context.targetCoord;
        if (Number.isFinite(q) && Number.isFinite(r)) cells.set(`${q},${r}`, { q, r, unitId: null, final_damage: null });
      }
      return Array.from(cells.values());
    })();

    const diceRequired = !!(result.dice || result.roll != null || result.hitCheckEnabled);
    const totalDamage = targets.reduce((s, t) => s + Number(t.final_damage || 0), 0);

    res.json({
      success: true,
      preview: true,
      read_only: true,
      battleId,
      attacker: { unitId: String(attackerId), name: casterUnit.name ?? null },
      target: targetUnit ? { unitId: String(targetId), name: targetUnit.name ?? null } : null,
      skill: { key: skillKey ?? null, id: skill_id ?? null, name: skill_name ?? inlineDef?.label ?? null },
      // ★ 权威预计伤害：就是结算管线算出来的那个值（不是估算）
      final_damage: Number(result.final_damage ?? totalDamage ?? 0),
      total_damage: totalDamage,
      targets,
      // 覆盖形状格（内核权威；用于 AOE 覆盖高亮）—— 与 hit_cells 语义不同，见上方注释
      shape_cells,
      // 被击中「单位」所在格（不是覆盖形状；AOE 时通常只是 shape_cells 的子集）
      hit_cells,
      // 骰面口径（诚实标注）：预览不掷真实骰
      dice_required: diceRequired,
      dice_included: false,
      assumed_roll: diceRequired ? assumedRoll : null,
      hit_success_line: successLine,
      triggered: result.triggered !== false,
      dodged: !!result.dodged,
      is_crit: !!result.is_crit,
      attack_type: result.attack_type ?? atkType,
      attack_stat: result.attack_stat ?? null,
      damage_kind: result.damage_kind ?? null,
      message: result.message ?? '',
      // 结算公式明细直接透传，预览卡可逐项展开（与真实结算同一份 formula）
      formula: result.formula ?? null,
      sizeBanner: result.sizeBanner ?? null,
      sizeTactic: result.sizeTactic ?? null,
    });
  } catch (e: any) {
    logger.error({ msg: `[PREVIEW] 战局 ${battleId} 预览失败: ${e?.message || e}` });
    res.status(500).json({ success: false, error: 'PREVIEW_FAILED', message: String(e?.message || e) });
  }
});

// ============================================
// 任务 4.3 — 奇袭响应路由
// GET  /api/combat/:battleId/surprise-choice  → 拉取当前 pendingSurprise（前端轮询）
// POST /api/combat/:battleId/surprise-choice  → 锁定反应者响应（replace/counter/giveup）
//   Body: { unitId, choice, skill_id?, referee? }
//   REFEREE（referee:true）仅可代投 AI/neutral 锁定者（D9-8）
// ============================================
router.get('/api/combat/:battleId/surprise-choice', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const battle = requireBattle(battleId);
  if (!battle) { res.status(404).json({ success: false, error: 'BATTLE_NOT_FOUND' }); return; }
  // ★ P1 修复（2026-12）：本接口此前直接回 serializePending 原文，不过任何裁切 →
  //   隐匿反应者的 unitId / lockedReactorId 会吐给任一登录用户。现统一走 stateViewFor：
  //   上帝视角全见、阵营视角只见自家隐匿单位、观众视角把隐匿反应者与其 available_choices 一并剔除。
  const view = stateViewFor(battle, req);
  res.json({ success: true, battleId, surprise: view.surprise, viewer: view.viewer });
});

router.post('/api/combat/:battleId/surprise-choice', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  // 阶段三：pickId 收口（camelCase/snake_case 双接收兜底，内部统一 unitId）
  const unitId = pickUnitId(req.body);
  const { choice, skill_id } = req.body || {};
  if (!battleId) { res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'battleId 必填' }); return; }
  if (!unitId || !choice) { res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'unitId/choice 必填' }); return; }
  const battle = requireBattle(battleId);
  if (!battle) { res.status(404).json({ success: false, error: 'BATTLE_NOT_FOUND' }); return; }
  const outcome = resolveSurpriseChoice(battle, unitId, choice, skill_id, req.auth?.role, req.auth?.userId);
  if (!outcome.ok) {
    // ★ 2026-12-07：兜底不让 code/message 变 undefined（否则前端只能显示「未知错误」）。
    //   下方各分支尽量自带 message；缺失时给可读默认值，绝不回 {"success":false} 光体。
    res.status(outcome.status || 400).json({
      success: false,
      error: outcome.code || 'SURPRISE_CHOICE_FAILED',
      message: outcome.message || '奇袭响应处理失败',
    });
    return;
  }
  const out = outcome.outcome || {};
  // 触发实时推送：奇袭结算（QTE 响应/反应者攻击/清 pendingSurprise）已落到内存态，set 才广播
  battleStore.set(battleId, battle);
  res.json({
    success: true,
    battleId,
    choice,
    reactorId: out.reactorId,
    counterKilled: out.counterKilled ?? false,
    // ★ P0-5：先攻黑红骰结果（前端据此播报"黑点+伤害 / 红点-机动"）
    ambushRoll: out.ambushRoll ?? null,
    // ★ 2026-12：反应者那一击（replace/counter）的结算摘要。此前响应完全不透出，
    //   外面只能靠 /state 的 HP 差反推，无法判断「先攻到底打没打出去」。
    combat_result: (() => {
      const r = out.counter || out.replace || null;
      const res = r?.result || null;
      if (!res) return null;
      return {
        kind: out.counter ? 'counter' : 'replace',
        final_damage: res.final_damage ?? 0,
        is_crit: !!res.is_crit,
        killed: !!res.killed,
        dodged: !!res.dodged,
        message: res.message ?? '',
      };
    })(),
    // ★ 反应者发动奇袭后强制显形（破隐条件①）—— 明示给前端播报
    reactorStealthBroke: (out.choice && out.choice !== 'giveup') ? true : false,
    // ★ P0-6：移动伏击已结算（无"原攻击"可恢复，不发起任何攻击）
    moveAmbushSettled: out.moveAmbushSettled ?? false,
    surprise: null,
    victory: out.resume?.victoryResult ?? out.replace?.victoryResult ?? out.counter?.victoryResult ?? null,
  });
});

// ============================================
// ★ Phase 30-Deploy: 单位部署端点 — 将 pendingUnit 注入战场
// ============================================

/**
 * POST /api/combat/:battleId/deploy-unit
 * 在部署阶段将单位放在六角格 (q,r) 坐标上
 * 前端 NewBattleView.deployToHex → combatAPI.deployUnit
 */
// 识别"偷袭/隐匿单位"：战术角色为 ambush（方案A 下偷袭方），或携带 stealth 系列词条/技能
// （stealth_initiate / stealth_ambush / stealth_camouflage 等）。用于"登场即隐匿"。
// ★ 修正（2026-07-31）：隐匿资格以「战术角色 role」为准，不再依赖固有阵营 faction。
//   旧逻辑误将 maxion 固有阵营直接判为隐匿，导致方案A 下 defense→maxion 的防守方被误隐。
function isStealthCapableUnit(unitData: any, factionRoles?: Record<string, string>): boolean {
  if (!unitData) return false;
  // 严格把关：仅战术角色为 ambush 的阵营单位才享"登场即隐匿"被动
  const role = (factionRoles && unitData.faction != null)
    ? resolveRole(factionRoles, unitData.faction)
    : '';
  if (role === 'ambush') return true;
  const rawTags = [
    ...(Array.isArray(unitData.skills)
      ? unitData.skills
      : (typeof unitData.skills === 'string' ? (safeParseValue(unitData.skills) ?? []) : [])),
    ...(Array.isArray(unitData.equipped_tags)
      ? unitData.equipped_tags
      : (typeof unitData.equipped_tags === 'string' ? (safeParseValue(unitData.equipped_tags) ?? []) : [])),
  ];
  const joined = rawTags
    // ★ P1 修复（2026-12）：身份取值顺序必须是 key → skill_key → name → **id 最后**。
    //   编辑器（frontend NewUnitEditorView.makeUnitSkill）给每个技能生成随机 id，
    //   旧顺序把随机 id 排在最前 → 「隐匿」这个词永远选不上，真实单位部署后 stealth 恒为 false
    //   （服务端视角裁切、破隐判定在真实数据上全部空转）。id 是随机值，不是身份。
    .map((t: any) => (typeof t === 'string' ? t : (t?.key || t?.skill_key || t?.name || t?.id || '')))
    .join(',')
    .toLowerCase();
  return /stealth|隐匿|潜行|偷袭/.test(joined);
}

// ★ P1 自证（可失败的断言，取代「写下就恒真」的注释）：
//   ① 带随机 id、但 key/name 为隐匿 → 必须判 true（旧取值顺序会误判 false）；
//   ② 只有随机 id 含 stealth 字样、key/name 与隐匿无关 → 不得仅凭 id 命中。
(() => {
  const withRandomId = { skills: [{ id: 'sk_9f2a7c', key: '隐匿', name: '隐匿' }] };
  if (!isStealthCapableUnit(withRandomId)) {
    throw new Error('[隐匿自检] 带随机 skill id 的「隐匿」技能未被识别（取值顺序是否又把 id 排到了 key/name 之前？）');
  }
  const idOnly = { skills: [{ id: 'stealth_initiate', key: 'basic_melee', name: '基础格斗' }] };
  if (isStealthCapableUnit(idOnly)) {
    throw new Error('[隐匿自检] 仅凭随机 id 中的 stealth 字样判定了隐匿；id 不得作为身份');
  }
})();

// 给单位打上"登场即隐匿"标记（不耗 AP、不依赖按钮）
function applySpawnStealth(unit: any): void {
  (unit as any).stealth = true;
  (unit as any).stealthData = { type: 'conceal', duration: -1, appliedAt: Date.now(), auto: true };
}

// 进入隐匿类技能（白名单）：释放这些技能不破隐（它们本身就是进入/保持隐匿）
const STEALTH_ENTER_KEYS = ['stealth_initiate', 'enter_stealth', 'stealth_ambush'];

// ============================================
// ★ P0-4 破隐收敛为「三条件」（设计口径）：
//   ① 发动攻击（含攻击类技能；/attack 与 /skill 的攻击分支）
//   ② 任一敌方存活单位进入其距离 1 以内（邻近暴露；本常量即该阈值）
//   ③ 被侦查类技能命中（侦察/扫描类词条）
// 明确**不再破隐**的旧口径：
//   - 非攻击类主动技（治疗/增益/减益/进入隐匿等）一律不破隐 —— 见 /skill 路由的破隐分支；
//   - 移动本身不破隐（/move 只做「邻近暴露」全量扫描，不改动移动者自身 stealth）。
// 阈值 2 → 1：与词条「相邻格才被识破」一致，避免隔一格就被看穿。
// ============================================
const STEALTH_PROXIMITY_RANGE = 1;

/**
 * 判定词条是否为「攻击类」（P0-4 破隐条件①的判据）。
 * 口径：action_type / type / category / engine_meta.type 任一命中攻击语义 → 攻击类；
 *       任一命中 passive / auto / faction_ambush / faction_defense / synergy / chassis → 非攻击类。
 * 例：专注射击(attack) → true；补给(faction_defense)、格挡(passive)、奇袭(faction_ambush) → false。
 * 词条缺失时退化为按技能键名的语义猜测，避免"查不到配置就永不破隐"。
 */
function isAttackSkillEntry(entry: any, skillKey?: string): boolean {
  if (!entry || typeof entry !== 'object') {
    return /attack|strike|shot|snipe|射击|炮击|斩|狙击|扫射/i.test(String(skillKey || ''));
  }
  const actionType = String(entry.action_type ?? entry.engine_meta?.action_type ?? '').toLowerCase();
  const type = String(entry.type ?? '').toLowerCase();
  const category = String(entry.category ?? '').toLowerCase();
  const engineType = String(entry.engine_meta?.type ?? '').toLowerCase();
  const nonAttack = [actionType, type, category, engineType].some((v) =>
    /passive|auto|faction_ambush|faction_defense|synergy|chassis/.test(v),
  );
  if (nonAttack) return false;
  return /attack|melee|ranged|faction_attack/.test([actionType, type, category].join('|'));
}

/**
 * 强制破隐（唯一入口）：置 stealth=false，记录原因/时间，并**即刻登记破隐坐标**。
 *
 * ★ P0-4.3 破隐广播方案（复用既有通道，不新建 WS）：
 *   本仓网关没有自己的 WS；唯一推送链路是
 *     battleStore.set(battleId, battle) → commPush.pushBattleState → comm-service 迷雾过滤 → Socket.io 广播。
 *   故 breakStealth 不直接发 socket，而是把"破隐事实 + 坐标"写进战斗态：
 *     ① battle.stealthReveals[] 追加 { unitId, q, r, reason, at }（环形上限 100 条）；
 *     ② 单位上镜像 stealth_revealed_at / stealth_revealed_q / stealth_revealed_r。
 *   所有调用方在破隐后都会 battleStore.set（/move、/attack、/skill、奇袭结算均已 set），
 *   下一次全量 state 即携带上述字段（经 serializeStateForViewer 的 stealthReveals 出口），
 *   前端据此播放显形特效/坐标标记。
 */
function breakStealth(unit: any, reason: string, battle?: any): void {
  if (!isUnitStealthed(unit)) return;
  const now = Date.now();
  const q = unit?.position?.q ?? unit?.q ?? null;
  const r = unit?.position?.r ?? unit?.r ?? null;
  (unit as any).stealth = false;
  (unit as any).stealthData = {
    ...((unit as any).stealthData || {}),
    brokenAt: now,
    reason,
  };
  // ② 单位镜像字段（前端可直接读，无需扫事件流）
  (unit as any).stealth_revealed_at = now;
  (unit as any).stealth_revealed_q = q;
  (unit as any).stealth_revealed_r = r;
  // ① 战局事件流（含坐标；供前端集中消费/回放）
  if (battle) {
    const list = Array.isArray((battle as any).stealthReveals) ? (battle as any).stealthReveals : ((battle as any).stealthReveals = []);
    list.push({ unitId: String((unit as any).unitId ?? (unit as any).id ?? ''), q, r, reason, at: now });
    if (list.length > 100) list.shift();
    // ★ P2 修复（2026-12）：前端目前 0 处读 stealthReveals / stealth_revealed_* 镜像字段，
    //   「破隐」在玩家侧完全不可感知。这里同时写一条战报（combatLog 由 commPush 随推送流下发、
    //   前端 logStore 统一消费），即便前端永远不读上面那套字段，战报里也能看到
    //   「某某破隐于 (q,r)」。
    const unitName = String((unit as any).name ?? (unit as any).codename ?? (unit as any).unitCode ?? (unit as any).unitId ?? (unit as any).id ?? '未知单位');
    appendCombatLog(battle, {
      type: 'stealth_break',
      unitId: String((unit as any).unitId ?? (unit as any).id ?? ''),
      unit_name: unitName,
      q,
      r,
      reason,
      message: `${unitName} 破隐于 (${q},${r})`,
    });
  }
  logger.info({ msg: `[Gateway:3006] [STEALTH] 单位 ${(unit as any).unitId ?? (unit as any).id} 破隐 reason=${reason} @(${q},${r})` });
}

// 邻近暴露扫描（破隐条件②）：任一隐匿单位若被敌方(不同 ownerId)存活单位停在距离 ≤ threshold 内则破隐。
// 覆盖"任一敌方存活单位进入其距离 1"的破隐判据（无论谁移动靠近，都在移动后全量扫描）。
function exposeStealthByProximity(battle: any, threshold = STEALTH_PROXIMITY_RANGE): void {
  if (!battle?.units) return;
  for (const h of battle.units.values()) {
    if (!isUnitStealthed(h)) continue;
    let exposed = false;
    for (const o of battle.units.values()) {
      if (o === h) continue;
      const st = o.currentStats;
      if (!st || st.hp <= 0) continue; // 仅存活单位可暴露
      if (o.ownerId && h.ownerId && o.ownerId === h.ownerId) continue; // 同主(队友)不算暴露
      if (!o.position) continue;
      const d = hexDistanceOffset(o.position.q, o.position.r, h.position.q, h.position.r);
      if (d <= threshold) { exposed = true; break; }
    }
    if (exposed) breakStealth(h, 'proximity', battle);
  }
}

/**
 * 破隐条件③：被侦查类技能命中 → 暴露。
 * 判定：词条声明了 engine_meta.reveal_radius，或键名/名称命中「侦察/扫描/reveal/scan/scout」。
 * 半径：engine_meta.reveal_radius（侦察=3，对应 3×3 暴露）→ 缺省 3。
 * 作用范围：以施法者当前位置为圆心，仅破隐**敌方**（不同 ownerId）隐匿单位。
 */
function revealByScoutSkill(battle: any, caster: any, entry: any, skillKey: string): void {
  if (!battle?.units || !caster) return;
  const revealRadius = Number(entry?.engine_meta?.reveal_radius);
  const isScout = Number.isFinite(revealRadius) && revealRadius > 0
    || /侦察|扫描|侦查|reveal|scan|scout/i.test(`${skillKey}|${entry?.name || ''}|${entry?.label || ''}`);
  if (!isScout) return;
  const radius = (Number.isFinite(revealRadius) && revealRadius > 0) ? revealRadius : 3;
  const cq = caster?.position?.q ?? caster?.q;
  const cr = caster?.position?.r ?? caster?.r;
  if (cq === undefined || cr === undefined) return;
  for (const h of battle.units.values()) {
    if (h === caster || !isUnitStealthed(h) || !h.position) continue;
    const st = h.currentStats;
    if (!st || st.hp <= 0) continue;
    if (h.ownerId && caster.ownerId && String(h.ownerId) === String(caster.ownerId)) continue; // 不暴露队友
    if (hexDistanceOffset(cq, cr, h.position.q, h.position.r) <= radius) {
      breakStealth(h, 'scout', battle); // 条件③
    }
  }
}

router.post('/api/combat/:battleId/deploy-unit', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  // 阶段三：pickId 收口（camelCase/snake_case 双接收兜底，内部统一 unitId）
  const unitId = pickUnitId(req.body);
  const { q, r, unit_data } = req.body || {};

  if (!unitId || q === undefined || r === undefined) {
    logger.error({ msg: `[DEPLOY-UNIT] 400 拦截: 缺必填参数 | req.body= ${ JSON.stringify(req.body) }` });
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'unitId, q, r 为必填项' });
    return;
  }

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  // ★ P-3+ DK4：部署锁定门控——非部署阶段（已进入 BATTLE_LOADING/COMBAT）一律 409 DEPLOY_LOCKED，
  // 杜绝"看完站位再补放"与赛后补放。先关门后验货的关门体现。
  if (battle.phase !== BattlePhase.DEPLOYMENT) {
    res.status(409).json({ error: 'DEPLOY_LOCKED', message: '部署阶段已锁定，无法再放置单位' });
    return;
  }

  // 从 pendingUnits 中查找并移除；找不到时回退到请求体 unit_data
  // （覆盖：前端回退池 / pending-units 静默失败 / 重复部署场景）
  const pending: any[] = (battle as any).pendingUnits || [];
  const idx = pending.findIndex((u: any) => String(u.id) === String(unitId));
  const deployCandidate = idx >= 0 ? pending[idx] : unit_data;
  const deployMeta = deployCandidate?._meta || safeParseValue(deployCandidate?.attributes)?._meta;
  const consumedEquipment = Array.isArray(deployMeta?.coverage_consumed_skills)
    ? deployMeta.coverage_consumed_skills
    : [];
  if (consumedEquipment.includes('全覆式装甲') || consumedEquipment.includes('抗性涂层')) {
    res.status(409).json({ success: false, error: 'COVERAGE_CONSUMED_EQUIPMENT', message: '该单位的排除防御已挡过火力覆盖，本场不可重新部署' });
    return;
  }
  let unitData: any;
  if (idx >= 0) {
    [unitData] = pending.splice(idx, 1);
    (battle as any).pendingUnits = pending;
  } else if (unit_data) {
    unitData = unit_data;
    logger.warn({ msg: `[DEPLOY-UNIT] 单位 ${unitId} 不在部署池，回退使用请求体 unit_data 创建` });
  } else {
    res.status(404).json({ error: 'UNIT_NOT_IN_POOL', message: '该单位不在部署池中' });
    return;
  }

  // Phase 30-Cover: 七视图 URL 优先取 unitData（部署池），回退到请求体 unit_data
  const rawViewUrls = unitData.view_urls ?? unitData.viewUrls ?? unit_data?.view_urls ?? unit_data?.viewUrls
  const viewUrls = (() => {
    const v = safeParseValue(rawViewUrls)
    return (v && typeof v === 'object') ? v : undefined
  })()

  const deployedUnit = createBattleUnit({
    unitId: String(unitData.id),
    matrixId: unitData.matrixId || unitData.matrix_id || String(unitData.id),
    ownerId: unitData.ownerId || unitData.owner_id || req.auth!.userId,
    position: { q: Number(q), r: Number(r) },
    // 防御性解析：避免 stats/skills/viewUrls 为原始字符串导致按字符拆解
    currentStats: safeParseValue(unitData.stats ?? unit_data?.stats) ?? { attack: 10, defense: 10, mobility: 5, speed: 5, hp: 100 },
    skills: safeParseValue(unitData.skills ?? unit_data?.skills) ?? [],
    statusEffects: [],
    // ★ 靶场需要：允许 unit_data 覆盖行动点配置（如调试用 99）。
    //   ★ M47：不再在这里兜底写死一份旧池——缺省交给 createBattleUnit 的
    //     mergeActionPointPool 处理（MOVE 1 / ATTACK 2 / DEFEND 1，且覆盖只能抬高不能压低）。
    //     此前写死 { MOVE:1, ATTACK:1, DEFEND:1 } 会把战术点压回 1 点。
    actionPoints: safeParseValue(unitData.actionPoints ?? unit_data?.actionPoints) ?? undefined,
    // Phase 30-Cover: 战场端渲染补全字段（faction/name/codename/type + 七视图 viewUrls）
    faction: unitData.faction ?? unit_data?.faction,
    // 方案A：部署即写入轮转角色（与 factionRoles 还原同源），作为后续逻辑判定依据
    role: resolveUnitRole(battle, unitData.faction ?? unit_data?.faction),
    name: unitData.name ?? unit_data?.name,
    codename: unitData.codename ?? unit_data?.codename,
    unitCode: unitData.unitCode ?? unitData.codename ?? unit_data?.unitCode ?? unit_data?.codename,
    type: unitData.type ?? unit_data?.type,
    viewUrls,
    // 单位体型（体积）：优先取部署池，回退请求体
    size: unitData.size ?? unit_data?.size,
    // 机体基础属性（编辑器原始值）：射击/格斗/机动，供前端单位卡片展示
    main_射击: unitData.main_射击 ?? unit_data?.main_射击,
    main_格斗: unitData.main_格斗 ?? unit_data?.main_格斗,
    main_机动: unitData.main_机动 ?? unit_data?.main_机动,
    // 阶段二：传入归一化部件以构建装备耐久/独立 HP 状态
    parts: safeParseValue(unitData.attributes)?.parts ?? safeParseValue(unit_data?.attributes)?.parts,
    // ★ M3/U1：词条装配透传（归属门控依据）
    equipped_tags: (() => {
      const arr = unitData.equipped_tags ?? safeParseValue(unitData.attributes)?.equipped_tags
        ?? unit_data?.equipped_tags ?? safeParseValue(unit_data?.attributes)?.equipped_tags;
      return Array.isArray(arr) ? arr : undefined;
    })(),
  });

  battle.units.set(String(unitId), deployedUnit);

  // 登场即隐匿（用户需求）：偷袭/隐匿单位部署时直接进入隐匿，无需按钮、不耗 AP。
  // 破隐只认三条件（P0-4 收敛后）：① 发动攻击（/attack 或 /skill 的攻击类技能）；
  //   ② 任一敌方存活单位进入其距离 STEALTH_PROXIMITY_RANGE(=1) 内（移动后 proximity 全量扫描）；
  //   ③ 被侦查类技能命中（/skill 的 revealByScoutSkill）。非攻击主动技与移动本身均不破隐。
  if (isStealthCapableUnit(unitData, battle.factionRoles)) applySpawnStealth(deployedUnit);

  logger.info({ msg: `[Gateway:3006] [DEPLOY] 单位 ${unitId} 部署到 (${q},${r}) | 战局 ${battleId} | 池剩余 ${pending.length}` });

  battleStore.set(battleId, battle); // 触发实时推送：单位登场（含隐匿状态）

  res.json({
    success: true,
    battleId,
    unitId: unitId,
    position: { q, r },
    poolRemaining: pending.length,
  });
});

/**
 * ★ P-3+：统一点火序列（Ignition Tick）。
 * 把"进入战斗"的全部一次性结算收敛到单一函数，保证时序可复现、与操作顺序无关：
 *  - round=1 / 先攻阵营 / 行动序初始化
 *  - 用已 reconcile 的 factionRoles 回填每个单位轮转角色（敌我/可见/胜负判定一致）
 *  - 触发 ON_BATTLE_START 反应（初始 Buff / 词条到期时间统一锚定）
 * 单一原子事务：调用方在 BATTLE_LOADING 关门后调用，随后 battleStore.set（A-5 CAS 自动覆盖）。
 */
function igniteBattleStart(battle: any): void {
  battle.turn = 1;
  battle.round = 1;
  battle.activeFactionIndex = 0;
  battle.activeFaction = (battle.factionTurnOrder && battle.factionTurnOrder[0]) || '';
  ensureTurnModel(battle);
  for (const u of battle.units.values()) {
    (u as unknown as { role?: string }).role = resolveRole(battle.factionRoles, (u as unknown as { faction?: string }).faction);
  }
  // ON_BATTLE_START 统一点火：初始 Buff / 词条计时统一锚定（与操作顺序无关，可复现）
  try {
    fireReaction('on_battle_start', { battleState: battle, round: 1, log: () => {}, broadcast: () => {} });
  } catch (e: any) {
    logger.error({ msg: `[igniteBattleStart] on_battle_start 反应失败 ${ e?.message || e }` });
  }
}

/**
 * POST /api/combat/:battleId/end-deployment
 * 结束部署阶段，切换到战斗阶段
 * ★ P-3+：三段式门控（DEPLOYMENT → BATTLE_LOADING → COMBAT）：先关门后验货，再统一点火。
 */
router.post('/api/combat/:battleId/end-deployment', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  // ★ P-3+ DK3：仅房主可点火（hostId 非空时必须匹配），否则 403
  if (battle.hostId && battle.hostId !== (req.auth && (req.auth as any).userId)) {
    res.status(403).json({ error: 'FORBIDDEN', message: '只有房主可结束部署并进入战斗' });
    return;
  }
  // ★ P-3+ DK3：幂等 + 已点火则返回 409 DEPLOY_LOCKED（杜绝重复点火/赛后补放）
  if (battle.phase === BattlePhase.COMBAT) {
    res.status(409).json({ error: 'DEPLOY_LOCKED', message: '战斗已在进行，部署已锁定' });
    return;
  }

  // ★ P-3+：先关门（DEPLOYMENT → BATTLE_LOADING），进入验货态，deploy-unit 此时即 409
  battle.phase = BattlePhase.BATTLE_LOADING;

  // ★ P-3+：验货（先关门后验货）——单位数 > 0 才允许点火
  if (!battle.units || battle.units.size === 0) {
    battle.phase = BattlePhase.DEPLOYMENT; // 验货失败回滚
    res.status(400).json({ error: 'NO_UNITS_DEPLOYED', message: '尚未部署任何单位，无法进入战斗' });
    return;
  }

  // ★ P-3+：统一点火序列（Ignition Tick）——回合/先攻/角色回填/ON_BATTLE_START，单一原子事务
  try {
    igniteBattleStart(battle);
  } catch (e: any) {
    battle.phase = BattlePhase.DEPLOYMENT; // 点火失败回滚关门
    logger.error({ msg: `[DEPLOY END] 点火失败回滚 ${ battleId } ${ e?.message || e }` });
    res.status(500).json({ error: 'IGNITION_FAILED', message: '战斗点火失败' });
    return;
  }
  battle.phase = BattlePhase.COMBAT;

  logger.info({ msg: `[Gateway:3006] [DEPLOY END] 战局 ${battleId} 部署阶段结束 → 进入战斗 | ${battle.units.size} 个单位` });

  battleStore.set(battleId, battle); // 触发实时推送：进入战斗阶段/重置回合

  res.json({
    success: true,
    battleId,
    phase: battle.phase,
    unitCount: battle.units.size,
  });
});

// ============================================
// ★ 局内读取端点（Phase 29-Rescure 终极收官补齐）
// ============================================

/**
 * GET /api/combat/:battleId/deploy-pool
 * 拉取待部署机甲池镜像（前端 BattleMainView.loadDeployPool 依赖）
 *
 * 读取上一轮 POST /pending-units 写入的沙盒数据，无损回传前端。
 */
router.get('/api/combat/:battleId/deploy-pool', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  const pendingUnits = (battle as any).pendingUnits || [];

  logger.info({ msg: `[Gateway:3006] [DEPLOY POOL] 战局 ${battleId} 返回 ${pendingUnits.length} 个待部署单位` });

  res.json({
    success: true,
    battleId,
    units: pendingUnits,
    count: pendingUnits.length,
  });
});

/**
 * GET /api/combat/:battleId/victory-conditions
 * 拉取当前战局的胜利断言条件
 *
 * 读取 POST /viction-conditions 写入的胜利条件配置。
 */
router.get('/api/combat/:battleId/victory-conditions', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  const conditions = (battle as any).victoryConditions || null;

  logger.info({ msg: `[Gateway:3006] [GET VICTORY CONDS] 战局 ${battleId} ${ conditions ? '有胜利条件' : '(空)' }` });

  res.json({
    success: true,
    battleId,
    victoryConditions: conditions,
  });
});

/**
 * GET /api/combat/:battleId/faction-cooldowns
 * 返回各阵营战术指令运行时冷却计数 CD 字典
 *
 * 运行时数据：记录每方每个战术技能的剩余冷却回合数。
 * 格式: { earth: { orbital_bombardment: 0, ... }, mars: { ... } }
 */
router.get('/api/combat/:battleId/faction-cooldowns', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  // 初始化或读取阵营冷却字典（首次访问返回全零）
  if (!(battle as any).factionCooldowns) {
    (battle as any).factionCooldowns = {
      earth: {},
      mars: {},
      neutral: {},
    };
  }

  const cooldowns = (battle as any).factionCooldowns;

  logger.info({ msg: `[Gateway:3006] [FACTION CDs] 战局 ${battleId} 冷却状态: ${ JSON.stringify(cooldowns) }` });

  res.json({
    success: true,
    battleId,
    factionCooldowns: cooldowns,
  });
});

// ============================================
// 内部工具：重置阵营冷却（供 end-turn 等调用）
// ============================================

/**
 * POST /api/combat/:battleId/faction-cooldowns/tick
 * 回合结束时递减所有阵营冷却计数（内部管道端点）
 */
router.post('/api/combat/:battleId/faction-cooldowns/tick', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND', message: `战局 ${battleId} 不存在` });
    return;
  }

  const cds = (battle as any).factionCooldowns || {};
  
  // 所有阵营所有技能 CD -1（最小归零）
  for (const faction of Object.keys(cds)) {
    if (!cds[faction] || typeof cds[faction] !== 'object') continue; // 跳过 fireCoverageUsed 等布尔门控
    for (const skill of Object.keys(cds[faction])) {
      if (cds[faction][skill] > 0) {
        cds[faction][skill] -= 1;
      }
    }
  }

  (battle as any).factionCooldowns = cds;

  logger.info({ msg: `[Gateway:3006] [CD TICK] 战局 ${battleId} 全阵营冷却递减完成` });

  battleStore.set(battleId, battle); // 触发实时推送：阵营冷却递减

  res.json({
    success: true,
    battleId,
    factionCooldowns: cds,
  });
});

// ============================================
// Phase 30-地图炮: 方向射线命中判定器
// ============================================

/**
 * directional_beam 命中判定 — 六角格射线碰撞算法
 *
 * 从 caster 坐标 (q0, r0) 沿 direction 方向发射一条宽度为 width 的射线。
 * 遍历战场所有单位，判断是否在射线路径上。
 *
 * @param q0 施法者 q
 * @param r0 施法者 r
 * @param direction 射线方向 { dq, dr } (六角格方向向量)
 * @param length   射线长度 (六角格数)
 * @param width    射线宽度 (垂直偏移格数，0 = 精确线)
 * @param units    战场单位 Map
 * @returns 被命中的单位 ID 列表
 */
function getDirectionalBeamHits(
  q0: number, r0: number,
  direction: { dq: number; dr: number },
  length: number, width: number,
  units: Map<string, BattleUnit>
): string[] {
  const hits: string[] = [];

  // Even-R offset 六边形距离（阶段 B：统一 offset 语义）
  function hexDist(q1: number, r1: number, q2: number, r2: number): number {
    return hexDistanceOffset(q1, r1, q2, r2);
  }

  // 点到线段的六角格距离
  function pointToBeamDist(tq: number, tr: number): number {
    // 计算目标在射线方向上的投影
    const dot = (tq - q0) * direction.dq + (tr - r0) * direction.dr;
    // 投影在射线长度内
    if (dot < 0 || dot > length) return Infinity;
    // 垂直距离（六角坐标空间近似）
    const perpDq = (tq - q0) - direction.dq * dot;
    const perpDr = (tr - r0) - direction.dr * dot;
    return hexDist(0, 0, perpDq, perpDr);
  }

  for (const [unitId, unit] of units) {
    const { q, r } = unit.position;
    const dist = pointToBeamDist(q, r);
    if (dist <= width + 0.5) hits.push(unitId);
  }

  return hits;
}

/**
 * POST /api/combat/:battleId/beam-hits
 * 查询方向射线命中哪些单位（不执行伤害，纯查询）
 *
 * Body: { casterUnitId, direction: { dq, dr }, length, width }
 */
router.post('/api/combat/:battleId/beam-hits', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const { casterUnitId, direction, length, width } = req.body || {};

  const battle = requireBattle(battleId);
  if (!battle) {
    res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    return;
  }

  if (!casterUnitId || !direction || length === undefined) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'casterUnitId, direction, length 为必填项' });
    return;
  }

  const caster = battle.units.get(String(casterUnitId));
  if (!caster) {
    res.status(404).json({ error: 'UNIT_NOT_FOUND' });
    return;
  }

  const beamWidth = width ?? 0;
  const hits = getDirectionalBeamHits(
    caster.position.q, caster.position.r,
    direction, length, beamWidth,
    battle.units
  );

  logger.info({ msg: `[Gateway:3006] [BEAM HITS] 战局 ${battleId} 射线命中 ${hits.length} 个单位` });

  res.json({
    success: true,
    battleId,
    casterPosition: caster.position,
    direction, length, width: beamWidth,
    hits,
  });
});

/**
 * POST /api/combat/:battleId/move
 * 阶段一：移动单位并返回完整六边形路径（供前端逐段行走 + 动态朝向）。
 * 移动范围 = 机体+载具(耐久>0)+背包(耐久>0)（移动力直接等于有效机动总和）。
 */
// ============================================
// ★ Royroy 浮游辅机动作（阶段二规则6）
// ============================================

/** Even-R Offset 六角格距离（阶段 B：统一 offset 语义，offset→axial 后取 cube 距离） */
function hexDist(a: { q: number; r: number }, b: { q: number; r: number }): number {
  return hexDistanceOffset(a.q, a.r, b.q, b.r);
}

router.post('/api/combat/:battleId/action', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const { actionType, params = {} } = req.body || {};
  const battle = requireBattle(battleId);
  if (!battle) return res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
  // 角色制轮转模型迁移（旧战局势力键 → 角色键），保证门控正确
  ensureTurnModel(battle);

  if (actionType === 'wait') {
    // 待机：标记该单位 standby，若同角色全员待机则自动跳到下一阵营
    const unit_id = params?.unitId ?? params?.unit_id; // ★ P0 双接收兜底
    const u = battle.units.get(String(unit_id));
    if (!u) return res.status(404).json({ error: 'UNIT_NOT_FOUND' });
    if (battle.activeFaction && !canIssueCommand(battle, u, (req as any).user)) {
      return res.status(400).json({ error: 'NOT_YOUR_TURN', message: `当前行动阵营为 ${battle.activeFaction}` });
    }
    (u as unknown as { standby?: boolean }).standby = true;
    u.action_points = { MOVE: 0, ATTACK: 0, DEFEND: 0 };   // AP-WRITE:wait-zero 待机 = 终结该单位本轮
    battleStore.set(battleId, battle); // 触发实时推送：待机/阵营切换
    const advanced = maybeAutoAdvance(battle);
    return res.json({
      success: true,
      actionType,
      unitId: unit_id,
      standby: true,
      advanced,
      activeFaction: battle.activeFaction,
      activeFactionIndex: battle.activeFactionIndex,
      round: battle.round,
      turn: battle.turn,
      message: advanced ? '全员待机，自动切换到下一阵营' : '已待机',
    });
  }

  if (actionType === 'defend') {
    // 防御：清零行动点（终结本轮）+ 标记 standby（走全员待机自动跳阵营）+ 写入持续减伤 statusEffect
    const unit_id = params?.unitId ?? params?.unit_id; // ★ P0 双接收兜底
    const u = battle.units.get(String(unit_id));
    if (!u) return res.status(404).json({ error: 'UNIT_NOT_FOUND' });
    if (battle.activeFaction && !canIssueCommand(battle, u, (req as any).user)) {
      return res.status(400).json({ error: 'NOT_YOUR_TURN', message: `当前行动阵营为 ${battle.activeFaction}` });
    }
    // 被动调度器：防御单位开始行动时按 trigger 条件自动发动被动技能
    const passiveLogsDefend = evaluatePassives(u, battle);
    // ① 写入「防御姿态」减伤 statusEffect（value=3，applies_on='defense'，与 guard 同源）
    u.statusEffects = Array.isArray(u.statusEffects) ? u.statusEffects : [];
    u.statusEffects = u.statusEffects.filter((s: any) => s.source !== 'defend_action'); // 去重，避免连点叠加
    u.statusEffects.push({
      id: `defend_${u.unitId}_${Date.now()}`,
      type: 'defense',
      duration: 1,
      remainingTurns: 1,
      params: {},
      // 以下字段为运行时减伤管道 / 清理逻辑所需（StatusEffect 类型未声明，引擎按 any 读取）
      source: 'defend_action',
      label: '防御姿态',
      action_type: 'defense_buff',
      value: 3,                                   // 每次受击 -3
      consumption: { mode: 'duration', remaining: 1, max: 1 },
      trigger: { type: 'unconditional', attack_type: null, damage_kind: null },
      applies_on: 'defense',
    } as any);
    // ② ★ M39：行动点改在「防御姿态写入完成」（即本次动作结算完毕）之后再扣，不再前置。
    consumeActionPoint(u, 'DEFEND', 1);
    // ③ 系统级兜底：三类行动点用满任意两类即进入待机（如已移动则本次防御后自动待机）
    markStandbyIfDone(u);
    battleStore.set(battleId, battle); // 触发实时推送：防御姿态/AP/待机
    const advanced = maybeAutoAdvance(battle);
    return res.json({
      success: true,
      actionType,
      unitId: unit_id,
      standby: !!(u as unknown as { standby?: boolean }).standby,
      advanced,
      activeFaction: battle.activeFaction,
      activeFactionIndex: battle.activeFactionIndex,
      round: battle.round,
      turn: battle.turn,
      message: '进入防御姿态',
      passive_triggers: passiveLogsDefend.length ? passiveLogsDefend : undefined,
    });
  }

  if (actionType === 'deploy_royroy') {
    const unit_id = params?.unitId ?? params?.unit_id; // ★ P0 双接收兜底
    const { q, r } = params;
    const host = battle.units.get(String(unit_id));
    if (!host) return res.status(404).json({ error: 'UNIT_NOT_FOUND' });
    const roy = host.royroy;
    if (!roy) return res.status(400).json({ error: 'NO_ROYROY', message: '该单位无 Royroy' });
    if (roy.status === 'destroyed') return res.status(400).json({ error: 'ROYROY_DESTROYED', message: 'Royroy 已损毁，本局不可再部署' });
    if (roy.deployed) return res.status(400).json({ error: 'ALREADY_DEPLOYED' });
    if ((roy.cooldownRound ?? 0) > battle.round) return res.status(400).json({ error: 'COOLDOWN', message: `冷却中，第 ${roy.cooldownRound} 轮后可再部署` });
    if (roy.hp <= 0) return res.status(400).json({ error: 'HP_ZERO' });
    // 行动阶段门控：宿主须为当前 activeFaction
    if (battle.activeFaction && resolveRole(battle.factionRoles, host.faction) !== battle.activeFaction) {
      return res.status(400).json({ error: 'NOT_YOUR_TURN', message: `当前行动阵营为 ${battle.activeFaction}` });
    }
    const target = { q: Number(q), r: Number(r) };
    const targetKey = getHexKey(target.q, target.r);
    const cells = new Set((battle.map?.cells || []).map((c: any) => getHexKey(c.q, c.r)));
    if (!cells.has(targetKey)) return res.status(400).json({ error: 'INVALID_CELL' });
    if (hexDist(host.position, target) !== 1) return res.status(400).json({ error: 'NOT_ADJACENT', message: 'Royroy 必须部署在主机相邻格' });
    const occupied = new Set<string>();
    for (const u of battle.units.values()) if (u.position) occupied.add(getHexKey(u.position.q, u.position.r));
    for (const u of battle.units.values()) if (u.royroy?.deployed && u.royroy.q !== undefined) occupied.add(getHexKey(u.royroy.q, u.royroy.r));
    if (occupied.has(targetKey)) return res.status(400).json({ error: 'CELL_OCCUPIED' });
    // 部署：不消耗任何 AP
    roy.deployed = true;
    roy.status = 'deployed';
    roy.q = target.q;
    roy.r = target.r;
    // ★ A8 阵营继承：部署时强制透传母机的 faction / ownerId，确保 Royroy
    //   能被战斗核心的友军/敌军识别与归属逻辑正确处理（含未来纳入目标集合）。
    roy.faction = host.faction;
    roy.ownerId = host.ownerId;
    battleStore.set(battleId, battle); // 触发实时推送：Royroy 部署上场
    return res.json({ success: true, actionType, unitId: unit_id, royroy: roy, battleId });
  }

  if (actionType === 'retrieve_royroy') {
    const unit_id = params?.unitId ?? params?.unit_id; // ★ P0 双接收兜底
    const host = battle.units.get(String(unit_id));
    if (!host) return res.status(404).json({ error: 'UNIT_NOT_FOUND' });
    const roy = host.royroy;
    if (!roy) return res.status(400).json({ error: 'NO_ROYROY' });
    if (roy.status === 'destroyed') return res.status(400).json({ error: 'ROYROY_DESTROYED' });
    if (!roy.deployed) return res.status(400).json({ error: 'NOT_DEPLOYED' });
    if (roy.hp <= 0) return res.status(400).json({ error: 'HP_ZERO', message: 'HP 为 0 不可回收' });
    if (battle.activeFaction && resolveRole(battle.factionRoles, host.faction) !== battle.activeFaction) {
      return res.status(400).json({ error: 'NOT_YOUR_TURN', message: `当前行动阵营为 ${battle.activeFaction}` });
    }
    if (roy.q === undefined || roy.r === undefined || hexDist(host.position, { q: roy.q, r: roy.r }) !== 1) {
      return res.status(400).json({ error: 'NOT_ADJACENT', message: '回收需 Royroy 处于主机相邻格' });
    }
    // 回收：不消耗 AP，回血至满，冷却 round+2
    roy.deployed = false;
    roy.status = 'inactive';
    roy.hp = roy.maxHp;
    roy.cooldownRound = battle.round + 2;
    roy.q = undefined;
    roy.r = undefined;
    battleStore.set(battleId, battle); // 触发实时推送：Royroy 回收
    return res.json({ success: true, actionType, unitId: unit_id, royroy: roy, cooldownRound: roy.cooldownRound, battleId });
  }

  if (actionType === 'damage_royroy') {
    const unit_id = params?.unitId ?? params?.unit_id; // ★ P0 双接收兜底
    const { dmg } = params;
    const host = battle.units.get(String(unit_id));
    if (!host) return res.status(404).json({ error: 'UNIT_NOT_FOUND' });
    const roy = host.royroy;
    if (!roy || !roy.deployed) return res.status(400).json({ error: 'NO_DEPLOYED_ROYROY' });
    const d = Number(dmg) || 0;
    roy.hp = Math.max(0, roy.hp - d);
    if (roy.hp <= 0) {
      roy.status = 'destroyed';
      roy.deployed = false;
      roy.q = undefined;
      roy.r = undefined;
      battleStore.set(battleId, battle); // 触发实时推送：Royroy 损毁
      return res.json({ success: true, actionType, unitId: unit_id, destroyed: true, royroy: roy, battleId });
    }
    battleStore.set(battleId, battle); // 触发实时推送：Royroy 受击
    return res.json({ success: true, actionType, unitId: unit_id, destroyed: false, royroy: roy, battleId });
  }

  return res.status(400).json({ error: 'UNKNOWN_ACTION', message: `未知 actionType: ${actionType}` });
});

router.post('/api/combat/:battleId/move', authenticate, (req: Request, res: Response) => {
  try {
    const battleId = req.params.battleId;
    const unit_id = pickUnitId(req.body); // 阶段三：pickId 收口（双命名兜底 + 归一化）
    const { target_q, target_r } = req.body || {};
    const state = requireBattle(battleId);
    if (!state) return res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    // 角色制轮转模型迁移（旧战局势力键 → 角色键）
    ensureTurnModel(state);
    const unit = state.units.get(String(unit_id));
    if (!unit) return res.status(404).json({ error: 'UNIT_NOT_FOUND' });

    // ★ 定身/移动阻断拦截（G_block_movement 消费侧闭环）：
    // 读取施动单位 _meta.flags.block_movement 与到期回合 block_movement_until。
    // 若处于阻断生效期（标记为真且未到期），直接拒绝移动，不进入寻路/AP 消耗。
    const bmFlags = unit?._meta?.flags;
    if (bmFlags && bmFlags.block_movement === true) {
      const until = typeof bmFlags.block_movement_until === 'number' ? bmFlags.block_movement_until : Infinity;
      const curRound = typeof state.round === 'number' ? state.round : (state.turnOrder?.round ?? 0);
      if (curRound <= until) {
        return res.status(400).json({
          ok: false,
          code: 'MOVEMENT_BLOCKED',
          message: '单位已被定身/阻断移动',
          until_round: until === Infinity ? null : until,
        });
      }
    }

    // 阵营轮转门控：仅当前 activeFaction(角色) 的单位可移动
    if (state.activeFaction && resolveRole(state.factionRoles, unit.faction) !== state.activeFaction) {
      return res.status(400).json({ error: 'NOT_YOUR_TURN', message: `当前行动阵营为 ${state.activeFaction}` });
    }

    // 被动调度器：本单位开始行动（移动）时按 trigger 条件自动发动被动技能
    const passiveLogsMove = evaluatePassives(unit, state);

    // P0：移动行动点校验（每轮回合仅 1 次移动）
    if (!hasActionPoints(unit, 'MOVE')) {
      return res.status(400).json({ success: false, error: 'NO_MOVE_AP', message: '移动行动点已用完（每轮回合仅 1 次移动）' });
    }

    const from = unit.position;
    // 移动范围 = 移动力总预算（移动值本身，单位：移动点）。
    // 普通地形每格消耗 1 点，特殊地形更多；tsFindPath 按地形加权 Dijkstra 在预算内寻路。
    // 预算优先取 moveRange（机体+载具+背包合计，即 currentStats.speed）；
    // moveRange 缺/0 时回退 mobility（仅机体），最后兜底 3。
    // 重要：currentStats.speed 未注入时 moveRange=0，故用真值判断 + 下限 1 防锁死。
    const rawMob = (unit.moveRange && unit.moveRange > 0)
      ? unit.moveRange
      : (unit.mobility || 3);
    // 体型机动补偿 Buff：被更大机体攻击后，下回合移动 +N（由 BuffManager 写入）
    const buffMob = ((unit as any).mobility_buff && (unit as any).mobility_buff_turns > 0) ? ((unit as any).mobility_buff || 0) : 0;
    // 侦察机动增益：从 statusEffects(applies_on='mobility'，持续 duration) 读取
    const scoutMob = Array.isArray((unit as any).statusEffects)
      ? (unit as any).statusEffects
          .filter((s: any) => s && s.applies_on === 'mobility' && s.consumption && s.consumption.mode === 'duration')
          .reduce((a: number, s: any) => a + (Number(s.value) || 0), 0)
      : 0;
    let movementRange = Math.max(1, Math.round(Number(rawMob) + Number(buffMob) + Number(scoutMob)));
    // ★ P0-5 红骰机动惩罚（奇袭骰 1/4）：下一次自己回合可移动距离 −点数，一次性、不叠加。
    //   在寻路预算上直接扣减（下限 1，防锁死）；真正落地成功后才清零（见下方「消费」处），
    //   因此被伏击中断或 OUT_OF_RANGE 的移动不会白白吃掉惩罚。
    const ambushMovePenalty = Math.max(0, Number((unit as any).nextTurnMovePenalty) || 0);
    if (ambushMovePenalty > 0) movementRange = Math.max(1, movementRange - ambushMovePenalty);

    const path = tsFindPath(
      state,
      { q: from.q, r: from.r, unitId: unit.unitId },
      { q: target_q, r: target_r },
      movementRange,
    );
    if (!path) return res.status(400).json({ error: 'OUT_OF_RANGE' });

    // Phase B：on_move_path 点火（路径已确认合法、落地前）—— 供 ZOC/阻碍等反应器接管路径结算
    fireReaction('on_move_path', { battleState: state, unit, from, to: { q: target_q, r: target_r }, path });

    // Batch D 任务4.2: 移动触发伏击 — 若目的地落入敌方隐身 overwatch 单位射程，
    // 复用 4.3 双段中断状态机（pendingSurprise + 10s 倒计时）发起伏击。
    const fromPos = { q: from.q, r: from.r };
    // 临时把单位摆到目的地做射程判定；判定后复位，未触发则按正常流程移动。
    unit.position = { q: target_q, r: target_r };
    unit.q = target_q; unit.r = target_r;
    const ambush = maybeInterceptSurprise(battleId, state, {
      attacker_id: unit.unitId,
      target_id: unit.unitId,
      attack_type: 'melee',
      __moveAmbush: true,
    });
    if (ambush.interrupted) {
      // 伏击中断移动：单位保持原位，等待前端走 surprise-choice 结算（ambusher 攻击 mover）
      unit.position = fromPos;
      unit.q = fromPos.q; unit.r = fromPos.r;
      // 触发推送：让 reactor（其他客户端）经 socket 收到 pendingSurprise 并弹出 QTE
      battleStore.set(battleId, state);
      // ★ P1：中断响应里的 surprise 与 state 一样必须过裁切（此前 surprise 直接吐原文）
      const interruptView = stateViewFor(state, req);
      return res.json({
        success: true,
        ambushed: true,
        interrupted: true,
        surprise: interruptView.surprise,
        unitId: unit_id,
        // ★ P0-3 出口④：移动伏击中断 state 同样走统一视角裁切
        state: interruptView,
      });
    }
    unit.position = fromPos;
    unit.q = fromPos.q; unit.r = fromPos.r;

    unit.position = { q: target_q, r: target_r };
    // A5-hold_position 契约对齐：顶层 q/r 与 position 同步（victoryChecker 读顶层）
    unit.q = target_q;
    unit.r = target_r;
    // ★ P0-5 消费红骰机动惩罚：移动已真正落地（未被伏击中断），一次性清零、不叠加
    if (ambushMovePenalty > 0) (unit as any).nextTurnMovePenalty = 0;

    // 阶段二规则6：auto Royroy 随主机移动后自动重定位至邻域空格（不消耗主机 MOVE）
    if (unit.royroy?.deployed && unit.royroy.isAuto) {
      const cells = new Set((state.map?.cells || []).map((c: any) => `${c.q},${c.r}`));
      const occupied = new Set<string>();
      for (const u of state.units.values()) if (u.position) occupied.add(`${u.position.q},${u.position.r}`);
      for (const u of state.units.values()) if (u !== unit && u.royroy?.deployed && u.royroy.q !== undefined) occupied.add(`${u.royroy.q},${u.royroy.r}`);
      const dirs = getEvenROffsetDirs(target_q, target_r);
      for (const [dq, dr] of dirs) {
        const nq = target_q + dq, nr = target_r + dr, nk = `${nq},${nr}`;
        if (cells.has(nk) && !occupied.has(nk)) { unit.royroy.q = nq; unit.royroy.r = nr; break; }
      }
    }

    // P0：消费移动行动点
    consumeActionPoint(unit, 'MOVE', 1);
    // 三类行动点用满任意两类即进入待机（系统级兜底，覆盖所有移动路径）
    markStandbyIfDone(unit);

    // ★ P0-4 破隐条件②：移动完成后全量扫描——若任一敌方存活单位进入某隐匿单位距离 1 内则暴露。
    //   注意：**移动本身不破隐**（移动者自身 stealth 不因移动改变），这里只裁决"贴近暴露"。
    //   破隐坐标由 breakStealth 写入 battle.stealthReveals，随下方 battleStore.set 广播。
    exposeStealthByProximity(state, STEALTH_PROXIMITY_RANGE);

    // 触发实时推送：移动（落位/AP 消耗/待机/破隐）已落到内存态，set 才经 comm 广播
    battleStore.set(battleId, state);

    res.json({
      success: true,
      unitId: unit_id,
      from,
      to: { q: target_q, r: target_r },
      path,
      passive_triggers: passiveLogsMove.length ? passiveLogsMove : undefined,
    });
  } catch (err: any) {
    res.status(500).json({ error: 'MOVE_FAILED', message: err?.message || String(err) });
  }
});

// ============================================
// 临时验收路由（第 0/1 步验收用，验收后删除）
// GET /api/debug/test-snapshot/:battleId
//   读取内存战局 → 落库快照 → 读出 plain → 重建 dummyBattle → 返回类型校验
// O4 安全门控：调试路由仅允许非生产环境访问，防止生产泄漏战局内部数据
// ============================================
router.get('/api/debug/test-snapshot/:battleId', (req: Request, res: Response) => {
  // 生产环境一律拒绝（即便误部署也不会暴露内部战局数据）
  if (process.env.NODE_ENV === 'production') {
    res.status(404).json({ error: 'NOT_FOUND', message: '调试端点不在生产环境提供' });
    return;
  }
  try {
    const { battleId } = req.params;
    const battle = requireBattle(battleId);
    if (!battle) {
      res.status(404).json({ ok: false, error: `战局 ${battleId} 不在内存中（服务重启后内存战局会清空，请先开一局再测）` });
      return;
    }
    // 1) 落库快照
    saveBattleSnapshot(battleId, battle);
    // 2) 从 DB 读出 pure 态
    const plain = loadBattleSnapshot(battleId);
    if (!plain) {
      res.status(500).json({ ok: false, error: 'loadBattleSnapshot 返回 null（DB 写入或读出失败）' });
      return;
    }
    // 3) 重建 dummyBattle
    const dummyBattle = fromPlainState(plain);
    // 临时诊断：dump 部署池(pendingUnits)与已部署单位的关键字段，定位标灰根因
    const dumpUnit = (u: any) => ({
      id: u?.id, name: u?.name,
      faction: u?.faction, role: u?.role,
      hp: u?.hp, maxHp: u?.maxHp,
      currentStatsHp: u?.currentStats?.hp,
      dead: u?.dead,
    });
    const pending = (battle as any).pendingUnits || [];
    const deployed = battle.units instanceof Map ? Array.from(battle.units.values()) : [];
    res.json({
      ok: true,
      battleId,
      originalUnitsIsMap: battle.units instanceof Map,
      rebuiltUnitsIsMap: dummyBattle && dummyBattle.units instanceof Map,
      originalUnitCount: battle.units instanceof Map ? battle.units.size : 0,
      rebuiltUnitCount: dummyBattle && dummyBattle.units instanceof Map ? dummyBattle.units.size : 0,
      snapshotAt: plain.__snapshot_at || null,
      diag: {
        pendingCount: pending.length,
        pendingSample: pending.slice(0, 8).map(dumpUnit),
        deployedCount: deployed.length,
        deployedSample: deployed.slice(0, 8).map(dumpUnit),
      },
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

// ============================================
// Phase 30-DiceUnify: 骰子工坊全局参数读写
// GET  /api/combat/dice-config  → 当前骰子引擎参数
// PUT  /api/combat/dice-config  → 保存并热更新（写入 glossary.dice，DiceService 实时读取）
// ============================================
router.get('/api/combat/dice-config', (req: Request, res: Response) => {
  try {
    res.json({ ok: true, config: DiceService.getConfig() });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

router.put('/api/combat/dice-config', authenticate, (req: Request, res: Response) => {
  try {
    const incoming = req.body || {};
    const cfg = getGlossaryConfig() || {};
    cfg.dice = {
      rollMult: incoming.rollMult,
      critThreshold: incoming.critThreshold,
      critMin: incoming.critMin,
      critMax: incoming.critMax,
      availableDiceTypes: incoming.availableDiceTypes,
      manualRollDefault: incoming.manualRollDefault,
      hitCheck: incoming.hitCheck,
    };
    const ok = saveGlossaryConfig(cfg);
    if (!ok) {
      res.status(500).json({ ok: false, error: '写入配置文件失败' });
      return;
    }
    DiceService.getConfig(); // 触发实时重读
    res.json({ ok: true, config: DiceService.getConfig() });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

// ============================================
// 原子注册表：语义名 → handler 真相源透传（六段式编辑器 / 方案 A 对接入口）
// GET /api/combat/atom-registry  → 返回 atomRegistry.listMeta()（语义名 + handlerKey + kind + params + guard + desc）
//     可选 ?resolve=<type> 直接对单个语义原子做一次 resolve 预览（翻译后的引擎 effect）
// ============================================
router.get('/api/combat/atom-registry', (req: Request, res: Response) => {
  try {
    // 刷新 entry_id 校验器：基于当前词条库 key 集合（skills/specials/factions/statuses...）
    const glossary = getGlossaryConfig() || {};
    const entryKeys = new Set<string>();
    for (const bucket of ['skills', 'specials', 'factions', 'statuses', 'equipment', 'passives']) {
      const m = glossary[bucket];
      if (m && typeof m === 'object') for (const k of Object.keys(m)) entryKeys.add(k);
    }
    atomRegistry.setEntryValidator((id: string) => entryKeys.has(id));

    const wantResolve = typeof req.query.resolve === 'string' ? req.query.resolve : undefined;
    if (wantResolve) {
      const preview = atomRegistry.resolve({ type: wantResolve });
      res.json({ ok: true, semantic: wantResolve, resolved: preview });
      return;
    }
    res.json({ ok: true, atoms: atomRegistry.listMeta() });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

// ============================================
// 体型工坊：尺寸 / 受击系数全局参数读写
// GET  /api/combat/size-config  → 当前尺寸相关参数（渲染缩放/HP/机动/受击/七视图盒子）
// PUT  /api/combat/size-config  → 保存并热更新（写入 glossary.size，applySizeConfigOverride 实时生效）
// ============================================
router.get('/api/combat/size-config', (req: Request, res: Response) => {
  try {
    res.json({ ok: true, config: snapshotSizeConfig() });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

router.put('/api/combat/size-config', authenticate, (req: Request, res: Response) => {
  try {
    const incoming = req.body || {};
    const cfg = getGlossaryConfig() || {};
    cfg.size = {
      renderScale: incoming.renderScale,
      hpFactor: incoming.hpFactor,
      mobFactor: incoming.mobFactor,
      hitFactor: incoming.hitFactor,
      sevenBox: incoming.sevenBox,
    };
    const ok = saveGlossaryConfig(cfg);
    if (!ok) {
      res.status(500).json({ ok: false, error: '写入配置文件失败' });
      return;
    }
    applySizeConfigOverride(cfg.size); // 实时热更新内存覆盖
    res.json({ ok: true, config: snapshotSizeConfig() });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

// ============================================
// Batch B 任务4.1: 进入隐匿（stealth_initiate）
// ① 登场即隐匿：deploy-unit / 载入存档时，isStealthCapableUnit 命中即 applySpawnStealth
//    （不耗 AP、不依赖按钮），满足"偷袭单位登场时即生效"。
// ② 手动入口：前端 → 后端 enter_stealth。★ P1-5 对齐定稿（《词条设计-2026-12-07》§10.1）：
//    - 隐匿是**阵营技，不耗 AP**（特殊词条原则上不耗 AP）——历史上扣 1 MOVE AP 的逻辑已删除；
//    - 结束条件只有"破隐三条件"，**没有回合到期**：进入时写 duration:-1（与 applySpawnStealth 同口径，
//      语义=「直到破隐」）；历史写死 duration:2 属摆设（全仓无任何倒计时消费方），已改；
//    - 获得条件写死「本方处于偷袭席位 + 本场尚未攻击过」，故入口有守卫（见下），
//      历史上"破隐后可随时重新隐匿"的做法不再允许。
// 破隐三条件（P0-4 收敛后，唯一口径；实现见 breakStealth / exposeStealthByProximity / revealByScoutSkill）：
//   ① 发动攻击：/attack 真实攻击（D9-10）+ /skill 的攻击类技能 + 奇袭结算强制显形；
//   ② 任一敌方存活单位进入其距离 STEALTH_PROXIMITY_RANGE(=1) 内（/move 后 proximity 全量扫描）；
//   ③ 被侦查类技能命中（侦察/reveal 词条 → revealByScoutSkill 按 reveal_radius 暴露）。
// 已明确**不**破隐：非攻击类主动技（治疗/增益/减益/支援）、移动本身、进入隐匿类技能（STEALTH_ENTER_KEYS）。
// 每次破隐均登记坐标（battle.stealthReveals + 单位 stealth_revealed_*），随 battleStore.set 广播。
// 复用核心裁决现有 enter_stealth 通道，不新建第二套隐身体系。
// ============================================

/**
 * 「本场是否攻击过」—— 只用既有痕迹判定，不新增状态位（P1-5）。
 *
 * 依据（逐条）：本仓**没有** hasAttacked 类字段——battleStateFactory 明确「彻底废除 hasMoved/hasAttacked
 * 硬编码布尔值」，全仓 grep 只有这句注释，无运行时字段。故只能读现有记录，三处任一命中即视为已攻击：
 *   ① battle.combatLog[] {type:'combat', caster:<unitId>}：/attack 结算后追加的唯一攻击战报
 *      （combat.ts 的 appendCombatLog 调用点之一）。注意 /skill 路由不写 combatLog，
 *      故「非隐匿单位只用 /skill 打过」这种情形此处判不出来（已知缺口，注释在此标明）；
 *   ② battle.stealthReveals[] {unitId, reason:'attack'}：隐匿单位一旦攻击必破隐并留痕，能覆盖 /skill；
 *   ③ 单位镜像 unit.stealthData.reason === 'attack'（breakStealth 写入，随单位持久）。
 */
function hasUnitAttackedThisBattle(battle: any, unit: any): boolean {
  const id = String(unit?.unitId ?? unit?.id ?? '');
  if (!id) return false;
  if ((unit as any)?.stealthData?.reason === 'attack') return true;
  const reveals = Array.isArray(battle?.stealthReveals) ? battle.stealthReveals : [];
  if (reveals.some((ev: any) => ev && String(ev.unitId) === id && ev.reason === 'attack')) return true;
  const logs = Array.isArray(battle?.combatLog) ? battle.combatLog : [];
  return logs.some((e: any) => e && e.type === 'combat' && String(e.caster) === id);
}

// ★ M34：写接口强制鉴权（无 token → 401）；/state 仍为 authenticateOptional（旁观可见）。
router.post('/api/combat/:battleId/stealth', authenticate, (req: Request, res: Response) => {
  const { battleId } = req.params;
  const unitId = pickUnitId(req.body); // 阶段三：pickId 收口（双命名兜底 + 归一化）
  const { mode } = req.body || {};
  if (!battleId) { res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'battleId 必填' }); return; }
  if (!unitId) { res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'unitId 必填' }); return; }

  const battle = requireBattle(battleId);
  if (!battle) { res.status(404).json({ success: false, error: 'BATTLE_NOT_FOUND' }); return; }
  const unitList: any[] = battle.units instanceof Map ? Array.from(battle.units.values()) : (Array.isArray(battle.units) ? battle.units : []);
  const unit: any = unitList.find((u: any) => String(u.unitId ?? u.id) === String(unitId));
  if (!unit) { res.status(404).json({ success: false, error: 'UNIT_NOT_FOUND' }); return; }

  if (!canIssueCommand(battle, unit, (req as any).user)) {
    res.status(403).json({ success: false, error: 'NOT_YOUR_TURN', message: '该单位当前阵营不可行动' });
    return;
  }

  const effectExecutor = getEffectExecutor();
  if (!effectExecutor || !effectExecutor.handleEnterStealth) {
    res.status(500).json({ success: false, error: 'ENGINE_UNAVAILABLE' });
    return;
  }

  let outcome: any;
  if (mode === 'exit') {
    // ★ 非设计内能力（仅供调试）：§10.1 的破隐只有「攻击 / 邻近 / 侦察」三条件，
    //   没有「自己走出来」这一条。本分支保留只为调试与联调（靶场需要主动恢复未隐匿态），
    //   不得在 UI 上作为正规操作暴露，也不要据此认为"手动脱隐"是规则能力。
    outcome = effectExecutor.handleExitStealth({ reason: 'manual' }, { unit });
  } else {
    // ★ P1-5 入口守卫：定稿的获得条件 =「本方处于偷袭席位 + 本场尚未攻击过」，且不可重复进入。
    //   ① 战术席位必须是 ambush（用 resolveRole，与轮转/登场隐匿同一口径，不新造判定）
    const seatRole = resolveRole(battle.factionRoles || {}, unit.faction);
    if (seatRole !== 'ambush') {
      res.status(400).json({
        success: false,
        error: 'STEALTH_SEAT_REQUIRED',
        message: `隐匿为偷袭席位专属阵营技：本单位所在席位为 ${seatRole || '未知'}，仅 ambush 席位可进入隐匿`,
      });
      return;
    }
    //   ② 本场尚未攻击过（依据见 hasUnitAttackedThisBattle 注释）
    if (hasUnitAttackedThisBattle(battle, unit)) {
      res.status(400).json({
        success: false,
        error: 'STEALTH_ALREADY_ATTACKED',
        message: '本场已攻击过，隐匿不可再次获得（定稿：本方处于偷袭席位且本场尚未攻击过）',
      });
      return;
    }
    //   ③ 已在隐匿中不重复进入
    if (isUnitStealthed(unit)) {
      res.status(400).json({
        success: false,
        error: 'STEALTH_ALREADY_ACTIVE',
        message: '该单位已处于隐匿状态，无需重复进入',
      });
      return;
    }
    // ★ P1-5：不再扣 1 MOVE AP（隐匿是阵营技，不耗 AP）。
    // duration:-1 = 直到破隐（与 applySpawnStealth 一致）；历史上的 2 没有任何消费方，属死参数。
    outcome = effectExecutor.handleEnterStealth({ type: 'conceal', duration: -1 }, { unit });
  }

  if (!outcome || !outcome.success) {
    res.status(400).json({ success: false, error: 'STEALTH_FAILED', message: outcome?.reason || '隐匿操作失败' });
    return;
  }

  battleStore.set(battleId, battle); // 触发自动推送（含 combatLog）
  res.json({ success: true, battleId, unitId, mode: mode || 'enter', stealth: unit.stealth, action_points: unit.action_points, state: stateViewFor(battle, req) });
});

export default router;

// ===== 特殊触发词条：交互式反应路由（决斗/抢夺/援助 两段式结算）=====

// H1 决斗预检：选目标时由前端调用，返回 { canDuel, reason }
router.post('/api/combat/:battleId/duel-check', (req: any, res: any) => {
  try {
    const { battleId } = req.params;
    const battle = requireBattle(battleId);
    if (!battle) return res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    // ★ P0 双接收兜底：caster_unit_id ?? casterUnitId / target_unit_id ?? targetUnitId
    const caster_unit_id = req.body?.casterUnitId ?? req.body?.caster_unit_id;
    const target_unit_id = req.body?.targetUnitId ?? req.body?.target_unit_id;
    const casterUnit = battle.units.get(String(caster_unit_id));
    const targetUnit = battle.units.get(String(target_unit_id));
    if (!casterUnit || !targetUnit) return res.status(400).json({ error: 'UNIT_NOT_FOUND' });
    // 批次1·1.1：on_target_selected 现由 generic_target_select 注册为通用预检（与 duel 解耦）。
    // 先过通用闸门（目标存在/未阵亡/非自杀），失败直接拒绝发动；duel 专属门槛仍由 duelCheck 驱动。
    const pre = fireReaction('on_target_selected', { battleState: battle, caster: casterUnit, target: targetUnit });
    if (pre && pre.ok === false) {
      return res.json({ canDuel: false, reason: pre.reason });
    }
    const result = duelCheck(casterUnit, targetUnit);
    return res.json({ canDuel: result.canDuel, reason: result.reason || null });
  } catch (err: any) {
    return res.status(500).json({ error: 'DUEL_CHECK_FAILED', message: err?.message || String(err) });
  }
});

// 决斗结算：双方掷 1d6 比大小（D2 建议值：替代普通攻击）
router.post('/api/combat/:battleId/resolve-duel', (req: any, res: any) => {
  try {
    const { battleId } = req.params;
    const battle = requireBattle(battleId);
    if (!battle) return res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    // ★ P0 双接收兜底：caster_unit_id ?? casterUnitId / target_unit_id ?? targetUnitId
    const caster_unit_id = req.body?.casterUnitId ?? req.body?.caster_unit_id;
    const target_unit_id = req.body?.targetUnitId ?? req.body?.target_unit_id;
    const { manual_caster, manual_target } = req.body || {};
    const casterUnit = battle.units.get(String(caster_unit_id));
    const targetUnit = battle.units.get(String(target_unit_id));
    if (!casterUnit || !targetUnit) return res.status(400).json({ error: 'UNIT_NOT_FOUND' });
    const pre = duelCheck(casterUnit, targetUnit);
    if (!pre.canDuel) return res.status(400).json({ error: 'DUEL_NOT_ALLOWED', reason: pre.reason });
    // Phase B：决斗改事件驱动——resolve-duel 即一次攻击发起，复用 on_attack_start 反应器
    fireReaction('on_attack_start', { caster: casterUnit, target: targetUnit, battle, skillKey: 'DUEL_RESOLUTION' });
    const ctx: any = {
      battleState: battle, caster: casterUnit, target: targetUnit,
      round: battle.round, log: () => {}, broadcast: () => {},
    };
    const r = resolveDuel(ctx, manual_caster, manual_target);
    battleStore.set(battleId, battle); // 触发实时推送：决斗结算（HP 变动）
    return res.json({
      outcome: r.outcome,
      caster_roll: r.casterRoll,
      target_roll: r.targetRoll,
      caster_hp: casterUnit.currentStats?.hp,
      target_hp: targetUnit.currentStats?.hp,
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'RESOLVE_DUEL_FAILED', message: err?.message || String(err) });
  }
});

// 抢夺结算（两段式第 2 段）：接受则本次伤害减半 + 获得目标主手武器（仅内存态）
router.post('/api/combat/:battleId/resolve-snatch', (req: any, res: any) => {
  try {
    const { battleId } = req.params;
    const battle = requireBattle(battleId);
    if (!battle) return res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    // ★ P0 双接收兜底：caster_unit_id ?? casterUnitId / target_unit_id ?? targetUnitId
    const caster_unit_id = req.body?.casterUnitId ?? req.body?.caster_unit_id;
    const target_unit_id = req.body?.targetUnitId ?? req.body?.target_unit_id;
    const { accept } = req.body || {};
    const casterUnit = battle.units.get(String(caster_unit_id));
    const targetUnit = battle.units.get(String(target_unit_id));
    if (!casterUnit || !targetUnit) return res.status(400).json({ error: 'UNIT_NOT_FOUND' });
    const pending = (battle as any).pendingSnatch;
    if (!pending || pending.attackerId !== casterUnit.unitId || pending.targetId !== targetUnit.unitId) {
      return res.status(400).json({ error: 'NO_PENDING_SNATCH' });
    }
    let result: any = { accepted: false };
    if (accept) {
      const ctx: any = {
        battleState: battle, caster: casterUnit, target: targetUnit,
        round: battle.round, log: () => {}, broadcast: () => {},
      };
      result = resolveSnatch(ctx, pending.damage);
      // 把"本次伤害减半"回灌到已写回的目标 HP ★ 统一经 applyHpDelta 同步顶层
      // 减半 = 实际比原伤害少扣 diff，应把少扣的部分加回（diff>0 治疗方向）
      const diff = pending.damage - (result.halvedDamage ?? pending.damage);
      if (diff !== 0) applyHpDelta(targetUnit, diff);
      void casterUnit; void targetUnit;
    }
    (battle as any).pendingSnatch = null;
    battleStore.set(battleId, battle); // 触发实时推送：抢夺结算（HP/清除 pendingSnatch）
    return res.json({
      accepted: Boolean(accept),
      halvedDamage: result.halvedDamage ?? pending.damage,
      success: result.success ?? false,
      target_hp: targetUnit.currentStats?.hp,
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'RESOLVE_SNATCH_FAILED', message: err?.message || String(err) });
  }
});

// 援助结算（两段式第 2 段）：瞬移分担 / 反击 / 放弃（10s 超时权威由 resolveCover 内部判定）
router.post('/api/combat/:battleId/resolve-cover', (req: any, res: any) => {
  try {
    const { battleId } = req.params;
    const battle = requireBattle(battleId);
    if (!battle) return res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    const { choice } = req.body || {};
    const ctx: any = { battleState: battle, log: () => {}, broadcast: () => {} };
    const result = resolveCover(ctx, choice || 'give_up');
    battleStore.set(battleId, battle); // 触发实时推送：援助结算
    return res.json({ resolved: result.resolved, choice: result.choice, shared: result.shared, countered: result.countered });
  } catch (err: any) {
    return res.status(500).json({ error: 'RESOLVE_COVER_FAILED', message: err?.message || String(err) });
  }
});

// ★ 待决交互（PENDING）第二段：通用 tag 结算端点（援助 assist / 抢夺 plunder / 幸运 luck）
//   第一段由 post_damage 的 pendInteraction 挂起到 battle.pendingTagReaction 并广播 tag_pending；
//   本端点按玩家选择结算。**超时以 expireAt 绝对时间戳为权威判定**（与 cover.cjs 同策略），
//   setTimeout 仅作触发器——避免时钟/请求延迟导致误判。
router.post('/api/combat/:battleId/resolve-tag-pending', (req: any, res: any) => {
  try {
    const { battleId } = req.params;
    const battle = requireBattle(battleId);
    if (!battle) return res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    const pend = (battle as any).pendingTagReaction;
    if (!pend) return res.status(409).json({ resolved: false, reason: 'NO_PENDING' });
    if (pend.resolved) return res.status(409).json({ resolved: false, reason: 'ALREADY_RESOLVED' });

    const expired = Date.now() > Number(pend.expireAt || 0);
    let choice = req.body?.choice;
    if (expired) choice = { mode: 'give_up', accept: false }; // 超时 → 按"放弃"继续

    const units: any = (battle as any).units;
    const getUnit = (id: any) => (units && typeof units.get === 'function' && id != null ? units.get(String(id)) : null);
    const target = getUnit(pend.targetId);
    const attacker = getUnit(pend.attackerId);

    const logs: string[] = [];
    const out: any = tagEffectApplier.resolvePending(
      pend.kind || pend.tagName,
      choice,
      { target, attacker, helper: attacker, rawDamage: Number(pend.rawDamage || 0), battle },
      {
        // 抢夺「接受」→ 回补本次伤害的一半（伤害已扣过，故回补=把血加回来）
        refundDamage: (v: number) => {
          const amt = Math.max(0, Math.round(Number(v) || 0));
          if (amt > 0 && target) applyHpDelta(target, amt);
          return amt > 0;
        },
        // 抢夺 → 转移武器部件（目标 → 攻击方）
        transferWeapon: (from: any, to: any) => {
          if (!from || !to) return false;
          const eq = Array.isArray(from.equipState) ? from.equipState : null;
          if (!eq) return false;
          const idx = eq.findIndex((p: any) => p && (p.type === '武器' || p.type === 'weapon') && !p.destroyed);
          if (idx < 0) return false;
          const [weapon] = eq.splice(idx, 1);
          if (!Array.isArray(to.equipState)) to.equipState = [];
          to.equipState.push(weapon);
          return true;
        },
        addDamage: (v: number) => {
          const amt = Math.round(Number(v) || 0);
          if (amt !== 0 && target) applyHpDelta(target, -amt);
          return true;
        },
        consumeAction: () => true,
        log: (m: string) => logs.push(m),
      },
    );

    (battle as any).pendingTagReaction = null;
    battleStore.set(battleId, battle); // 触发实时推送
    return res.json({ resolved: true, expired, kind: pend.kind || pend.tagName, choice, logs, reason: out?.reason || null });
  } catch (err: any) {
    return res.status(500).json({ error: 'RESOLVE_TAG_PENDING_FAILED', message: err?.message || String(err) });
  }
});

// ★ 靶场用：设置指定格子的地形（供测试「脚底地形」的掩体/地形减伤）。
//   原理：/attack 会把 buildTerrainMap(battle) 传给引擎，而地形图从 battle.map.cells[].terrain 构建。
router.post('/api/combat/:battleId/terrain-cell', authenticate, (req: any, res: any) => {
  try {
    const { battleId } = req.params;
    const battle = requireBattle(battleId);
    if (!battle) return res.status(404).json({ error: 'BATTLE_NOT_FOUND' });
    const cellsIn = req.body?.cells;
    if (!Array.isArray(cellsIn) || !cellsIn.length) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'cells 必填（[{q,r,terrain}]）' });
    }
    const b: any = battle;
    b.map = b.map || {};
    if (!Array.isArray(b.map.cells)) b.map.cells = [];
    const applied: string[] = [];
    for (const c of cellsIn) {
      const q = Number(c?.q), r = Number(c?.r);
      if (!Number.isFinite(q) || !Number.isFinite(r) || !c?.terrain) continue;
      const found = b.map.cells.find((x: any) => Number(x.q) === q && Number(x.r) === r);
      if (found) found.terrain = c.terrain;
      else b.map.cells.push({ q, r, terrain: c.terrain });
      applied.push(`${q},${r}=${c.terrain}`);
    }
    battleStore.set(battleId, battle); // 触发实时推送
    const tm = buildTerrainMap(battle);
    return res.json({ success: true, applied, terrainMapCount: Object.keys(tm).length, terrainMap: tm });
  } catch (err: any) {
    return res.status(500).json({ error: 'TERRAIN_SET_FAILED', message: err?.message || String(err) });
  }
});
