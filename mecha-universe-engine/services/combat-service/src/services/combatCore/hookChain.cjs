/**
 * HookChain - 钩子链系统
 * 
 * 职责:
 * 1. 管理战斗中的钩子点（对应 trigger.phase 枚举值）
 * 2. 按优先级排序执行注册的词条处理器
 * 3. 实现条件检查与效果执行流水线
 * 4. 支持中断机制（interrupt）
 */

const tagRegistry = require('./tagRegistry.cjs');
const ConditionEvaluator = require('./conditionEvaluator.cjs');
const EffectExecutor = require('./effectExecutor.cjs');
const DiceService = require('./diceService.cjs');
// ★ 大爆炸 2026-09-22：效果与条件执行委托生产层（保留 M1/M3/M4 已上线语义）。
//   HookChain 仅负责相位派发 / 优先级排序（register 已排序）/ interrupt 短路（execute 处理）。
const tagProcessor = require('./tagProcessor.cjs');
const tagEffectApplier = require('./tagEffectApplier.cjs');

class HookChain {
  constructor() {
    // 定义所有钩子点（对应 trigger.phase）
// ★[COR-06] 契约收口锚点：hooks 相位表：成为唯一相位真相源并导出给 COR-02 消费（细则见 docs/契约篇阶段一执行细则-锚点版-2026-11-30.md）
    this.hooks = {
      // 轮次/回合钩子
      round_start: [],      // 轮次开始
      turn_start: [],       // 回合开始
      turn_end: [],         // 回合结束
      
      // 攻击阶段钩子
      pre_attack: [],       // 攻击前
      on_attack: [],        // 攻击时
      post_attack: [],      // 攻击后
      
      // 伤害阶段钩子
      pre_damage: [],       // 伤害计算前
      on_damage: [],        // 伤害计算时
      post_damage: [],      // 伤害结算后
      
      // 击杀/死亡钩子
      on_kill: [],          // 击杀时
      on_death: [],         // 死亡时
      
      // 受击/防御钩子
      on_defended: [],      // 被攻击时
      on_damage_taken: [],  // 受到伤害时
      on_ally_attacked: [], // 友军被攻击时
      
      // 移动钩子
      movement_check: [],   // 移动判定
      movement_end: [],      // 移动结束
      
      // 特殊钩子
      on_airdrop_receive: [], // 获得空投
      on_buff_expire: [],   // Buff过期

      // ★ 大爆炸 2026-09-22：扩展为 fired 集合的并集（补齐 fireReaction 使用但原 hooks 缺失的相位）
      on_attacked: [],              // 目标被攻击时
      on_action_order_changed: [],  // 行动顺序变更
      on_battle_start: [],          // 战斗开始
      on_target_selected: [],       // 目标被选中（通用合法性预检）
      on_item_pickup: [],           // 拾取空投（on_airdrop_receive 的别名，供 fireReaction 直迁）

      // ★ 大爆炸 2026-09-22：fireReaction 原触发名别名（combat.ts 17 处调用不改名即可路由）
      //   这些名与上方 canonical hook 名不同，但同一相位语义；注册为独立键使 fireRaw(R名) 可命中。
      on_round_start: [],           // ← round_start
      on_turn_end: [],              // ← turn_end
      on_attack_start: [],          // ← on_attack
      pre_damage_apply: [],         // ← pre_damage
      on_unit_turn_start: [],       // ← turn_start
      on_damage_dealt: [],          // ← on_damage
      post_melee_damage: [],        // ← post_damage
      on_move_path: [],             // ← movement_check
    };
    
    // 执行上下文缓存
    this.context = null;
  }

  /**
   * 注册词条到指定钩子
   * @param {string} phase - 钩子阶段
   * @param {object} tag - 词条定义
   * @param {function} handler - 处理函数
   */
  register(phase, tag, handler) {
    if (!this.hooks[phase]) {
      console.warn(`[HookChain] 未知钩子阶段: ${phase}`);
      return;
    }
    
    this.hooks[phase].push({
      tag,
      handler,
      priority: tag.params?.priority || 0
    });
    
    // 按优先级排序（高优先级在前）
    this.hooks[phase].sort((a, b) => b.priority - a.priority);
  }

  /**
   * 从注册表自动加载词条到对应钩子（幂等：保留 raw handler，仅重建 tag 驱动项，可重复调用）
   */
  loadFromRegistry() {
    const phases = Object.keys(this.hooks);
    
    phases.forEach(phase => {
      // 移除旧的 tag 驱动处理器（保留 reactionHooks 注册的 raw handler），避免重复注册
      this.hooks[phase] = this.hooks[phase].filter(h => h.raw);
      const tags = tagRegistry.getTagsForPhase(phase);
      tags.forEach(tag => {
        this.hooks[phase].push({
          tag,
          handler: this.createTagHandler(tag),
          priority: tag.params?.priority || 0,
          raw: false,
        });
      });
    });
    
    console.log('[HookChain] 已从注册表加载词条');
    return this.getSummary();
  }

  /**
   * 创建词条处理器
   * @param {object} tag - 词条定义
   * @returns {function} 处理函数
   */
  /**
   * 创建词条处理器（★ 大爆炸 2026-09-22 重写：委托生产层）
   * 仅保留相位派发 / 优先级（register 已排序）/ interrupt 短路（execute 处理）；
   * 条件判定与效果执行委托 tagProcessor.processPhase + tagEffectApplier.applyTagEffects，
   * 以保留 M1/M3/M4 已上线的语义（op 表、PHASE_ORDER 仲裁、pending、归属门控）。
   * 调用方需在 context._mutators 提供本相位允许的状态变更口函数集。
   */
  createTagHandler(tag) {
    return async (context) => {
      const phase = (tag.trigger && tag.trigger.phase) || tag.phase;
      const decisions = tagProcessor.processPhase(phase, context);
      if (!decisions || decisions.length === 0) {
        return { triggered: false, reason: 'conditions_not_met' };
      }
      const mutators = (context && context._mutators) || {};
      const out = tagEffectApplier.applyTagEffects(phase, context, decisions, mutators);
      const result = {
        triggered: true,
        tag: tag.id,
        name: tag.name,
        applied: out.applied,
        pending: out.pending,
        logs: out.logs,
        success: Array.isArray(out.applied) && out.applied.every(r => r && r.applied !== false),
      };
      // 中断信号：声明 interrupt 且本次成功 → 触发短路（execute 据此 break）
      if (tag.params && tag.params.interrupt && result.success) {
        result.interrupt = true;
      }
      return result;
    };
  }

  /**
   * 检查词条触发条件 - 使用 ConditionEvaluator
   * @param {object} tag - 词条定义
   * @param {object} context - 执行上下文
   * @returns {boolean} 是否满足条件
   */
  async checkConditions(tag, context) {
    return ConditionEvaluator.evaluate(tag.conditions, context);
  }

  /**
   * 执行词条效果 - 使用 EffectExecutor
   * @param {object} tag - 词条定义
   * @param {object} context - 执行上下文
   * @returns {object} 执行结果汇总
   */
  async executeEffects(tag, context) {
    const results = await EffectExecutor.execute(tag.effects, context);
    return {
      success: results.every(r => r.success !== false),
      results
    };
  }

  /**
   * 掷骰
   * @param {number} sides - 骰子面数
   * @returns {number}
   */
  rollDice(sides = 6) {
    return DiceService.roll(sides);
  }

  /**
   * 执行钩子链
   * @param {string} phase - 钩子阶段
   * @param {object} context - 执行上下文
   * @returns {object} 执行结果汇总
   */
  async execute(phase, context) {
    if (!this.hooks[phase]) {
      return { phase, executed: [], errors: [`未知阶段: ${phase}`] };
    }
    
    const hooks = this.hooks[phase];
    const results = [];
    const errors = [];
    
    // 设置当前上下文
    this.context = context;
    
    for (const hook of hooks) {
      try {
        const result = await hook.handler(context);
        results.push(result);
        
        // 处理中断
        if (result.interrupt) {
          results.push({ interrupted: true, by: hook.tag.id });
          break;
        }
      } catch (error) {
        console.error(`[HookChain] 执行词条失败: ${hook.tag.id}`, error);
        errors.push({ tag: hook.tag.id, error: error.message });
      }
    }
    
    // 清理上下文
    this.context = null;
    
    return {
      phase,
      executed: results.length,
      results,
      errors: errors.length > 0 ? errors : undefined
    };
  }

  /**
   * 快速执行指定阶段的词条（不注册，直接执行）
   * @param {string} phase - 钩子阶段
   * @param {object} context - 执行上下文
   * @returns {object}
   */
  async executePhase(phase, context) {
    // 获取该阶段的所有词条
    const tags = tagRegistry.getTagsForPhase(phase);
    const results = [];
    
    for (const tag of tags) {
      const handler = this.createTagHandler(tag);
      const result = await handler(context);
      results.push(result);
      
      // 处理中断
      if (result.interrupt) {
        break;
      }
    }
    
    return {
      phase,
      total: tags.length,
      triggered: results.filter(r => r.triggered).length,
      results
    };
  }

  /**
   * 获取钩子链摘要
   */
  getSummary() {
    return Object.entries(this.hooks).map(([phase, hooks]) => ({
      phase,
      count: hooks.length,
      tags: hooks.map(h => ({ id: h.tag.id, priority: h.priority }))
    }));
  }

  /**
   * 清空所有钩子
   */
  clear() {
    Object.keys(this.hooks).forEach(phase => {
      this.hooks[phase] = [];
    });
    this.context = null;
  }

  /**
   * ★ 大爆炸 2026-09-22：注册「原生 handler」（非 tag 驱动）。
   * 用于把 reactionHandlers 的相位行为原样收口进 HookChain，
   * 使其与 tag 驱动的处理器共用同一总线，且不改动任何调用点的返回值语义。
   * @param {string} phase 钩子阶段（同 this.hooks 键）
   * @param {function} fn 处理器 (ctx)=>result|null
   * @param {object} opts { id, priority }
   */
  registerHandler(phase, fn, opts = {}) {
    if (!this.hooks[phase]) {
      console.warn(`[HookChain] 未知钩子阶段: ${phase}`);
      return;
    }
    this.hooks[phase].push({
      tag: { id: opts.id || ('raw:' + phase), name: opts.id || ('raw:' + phase) },
      handler: fn,
      priority: opts.priority || 0,
      raw: true,
    });
  }

  /**
   * ★ 大爆炸 2026-09-22：单 handler 派发（严格等价旧 reactionHandlers.fire）。
   * 只跑 raw handler，返回其值（r || null），不触达 tag 驱动处理器，
   * 从而保留调用点对返回对象（如 {pending:false}）的既有消费逻辑。
   * @param {string} trigger 钩子阶段
   * @param {object} ctx 上下文
   * @returns {any|null}
   */
  fireRaw(trigger, ctx) {
    const hooks = this.hooks[trigger];
    if (!hooks) return null;
    for (const h of hooks) {
      if (!h.raw) continue;
      try {
        return h.handler(ctx) || null;
      } catch (e) {
        console.error(`[HookChain] fireRaw "${trigger}" 执行异常:`, e.message);
        return null;
      }
    }
    return null;
  }
}

// 单例导出
module.exports = new HookChain();
