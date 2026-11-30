/**
 * phaseRegistry.cjs — 运行时相位派发表「唯一真相源」
 *
 * 契约篇阶段一 S3 / COR-02 + COR-06（2026-11-30）
 *
 * 背景：相位清单此前存在两份完全相同的副本——
 *   - hookChain.cjs 的 this.hooks 字面量（31 键，值为空数组，用于相位派发）
 *   - configTagBridge.cjs 的 KNOWN_PHASES（31 项 Set，用于编译后落点校验）
 *   独立验收实测：两表 31=31，双向差集为空，且顺序一致。
 *
 * 设计约束（lead 裁决，修正 s3-scout 原建议；论证口径经 s3s5-verifier 复核后校正）：
 *   原建议让 configTagBridge 直接 require('./hookChain.cjs') 取相位表。
 *   hookChain.cjs 顶部确实 require 了 6 个重量级模块
 *   （tagRegistry / conditionEvaluator / effectExecutor / diceService /
 *     tagProcessor / tagEffectApplier）。
 *   ⚠️ 但**不能**说「会因此把重链拖进网关启动装载路径」——
 *   backend-gateway/src/routes/combat.ts:56 已在 :61 之前加载 hookChain.cjs，
 *   重链本就在网关进程内，再 require 一次不会新增依赖。该理由不成立，已作废。
 *
 *   零依赖方案的**真实收益**是两点：
 *   ① 保持 configTagBridge 可独立 require——3 个测试文件
 *      （phase6-migration / sweep-tag-pipeline / audit-tag-pipeline）
 *      直接引用它而不经网关；若它 require 单例 hookChain，测试会连带拉起整条生产链。
 *   ② 规避轻量桥接器对**单例** hookChain 构造期的硬耦合，以及初始化顺序/成环风险
 *      （hookChain 另被 index.cjs:12、reactionHooks.cjs:10、
 *        tagChainManager.cjs:11 反向引用）。
 *   → 改为本「零依赖纯数据模块」，两个消费方共同导入：零重依赖、零成环。
 *
 * 顺序约定：PHASE_KEYS 严格保持改造前 this.hooks 字面量的插入顺序。
 *   hookChain.cjs 的 Object.keys(this.hooks) 与 Object.entries(this.hooks)
 *   依赖该顺序；configTagBridge 的 KNOWN_PHASES 亦与本次序一致。
 *
 * 边界（重要）：本表是「运行时相位派发表」，不是「写入侧校验白名单」。
 *   tagDatabaseManager.cjs:108-115 另有 17 项 validPhases 用于校验写入词条库
 *   的 trigger.phase 并 throw，是 31 项的严格子集（不含 fireReaction 别名）。
 *   两者语义不同，本阶段不合并，登记为迁出清单 T-08 交阶段二裁决。
 *   若贸然并入会放宽写入校验、改变生产行为。
 */

'use strict';

/** 全部运行时相位（canonical 18 + 扩展示 5 + fireReaction 别名 8 = 31） */
const PHASE_KEYS = Object.freeze([
  // ── canonical：轮次/回合 ──
  'round_start', 'turn_start', 'turn_end',
  // ── 攻击阶段 ──
  'pre_attack', 'on_attack', 'post_attack',
  // ── 伤害阶段 ──
  'pre_damage', 'on_damage', 'post_damage',
  // ── 击杀 / 死亡 ──
  'on_kill', 'on_death',
  // ── 受击 / 防御 ──
  'on_defended', 'on_damage_taken', 'on_ally_attacked',
  // ── 移动 ──
  'movement_check', 'movement_end',
  // ── 特殊 ──
  'on_airdrop_receive', 'on_buff_expire',
  // ── 大爆炸 2026-09-22：扩展为 fired 集合并集 ──
  'on_attacked', 'on_action_order_changed', 'on_battle_start',
  'on_target_selected', 'on_item_pickup',
  // ── fireReaction 原触发名别名（combat.ts 17 处调用不改名即可路由）──
  'on_round_start', 'on_turn_end', 'on_attack_start', 'pre_damage_apply',
  'on_unit_turn_start', 'on_damage_dealt', 'post_melee_damage', 'on_move_path',
]);

/** configTagBridge 消费的 Set（编译后校验「落点无人读取」） */
const KNOWN_PHASES = new Set(PHASE_KEYS);

/**
 * 构造 hookChain 的空钩子表：每个相位一个**独立**数组。
 * 必须每次新建数组，避免多个 HookChain 实例共享同一数组引用。
 */
function createHookTable() {
  const table = {};
  for (const k of PHASE_KEYS) table[k] = [];
  return table;
}

/**
 * 装载期一致性自检（零静默，仅 console.warn，绝不 throw）。
 *
 * ⚠️ 如实说明（s3s5-verifier P3-1 校正）：**当前这是恒真自检**——
 *   hookChain 的 this.hooks 由 createHookTable() 从 PHASE_KEYS 生成，
 *   configTagBridge 的 KNOWN_PHASES 亦由 PHASE_KEYS 生成，
 *   两个消费方都不再持有独立副本，故传入的 keys 必然与真相源一致。
 *
 * 它的价值在**未来**：若有人把任一消费方改回硬编码清单、或新增相位时
 * 只改了一处而漏改 PHASE_KEYS，装载期即会显性告警，避免静默漂移。
 * 因此两个消费方均须调用（hookChain 构造期 / configTagBridge 模块装载期）。
 *
 * @returns {boolean} 是否一致
 */
function assertPhaseKeys(keys, label = 'unknown') {
  const actual = Array.isArray(keys) ? keys : [];
  const missing = PHASE_KEYS.filter(k => !actual.includes(k));
  const extra = actual.filter(k => !PHASE_KEYS.includes(k));
  const sameOrder = actual.length === PHASE_KEYS.length
    && PHASE_KEYS.every((k, i) => k === actual[i]);
  if (missing.length || extra.length || !sameOrder) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn(`[phaseRegistry] 相位清单漂移 @ ${label}: 缺失=[${missing}] 多出=[${extra}] 顺序一致=${sameOrder}`);
    }
    return false;
  }
  return true;
}

module.exports = { PHASE_KEYS, KNOWN_PHASES, createHookTable, assertPhaseKeys };
