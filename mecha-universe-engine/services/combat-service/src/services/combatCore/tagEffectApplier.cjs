/**
 * M1 · 词条效果应用层（TagEffectApplier）
 * ------------------------------------------------------------------
 * 背景：tagProcessor.processPhase() 只产出"决策描述"（{tagId, effects:[{type,...}]}），
 *       **不修改任何战斗状态**。此前每个效果的真实应用都靠调用方（runAttackInternal）
 *       手写"读返回值 → 改状态"胶水，已实证的后果：
 *         - 抗性：接线了但 has_armor 读错字段 → 静默不触发
 *         - 决斗：接线了但 getMaxAttack 读错字段 → 静默不触发
 *       且每新增一个词条都要再写一遍胶水，漏接即"伪通电"。
 *
 * 本层职责：把「effect type → 状态变更」的实现集中到一处。
 *   - 调用方只声明本次结算**允许的状态变更口（mutators）**，不再手写应用逻辑；
 *   - 效果分两类：IMMEDIATE（即时副作用）/ PENDING（挂起交互，跨请求）；
 *   - 支持相位内顺序仲裁（byPhaseOrder）与中断/短路语义；
 *   - 未注册或无对应 mutator 的效果明确返回原因，**绝不静默无效**。
 *
 * 设计要点（评审确认）：
 *   1. 挂起交互**不阻断回合推进**，沿用项目既有 pending* + 独立 resolve 端点约定；
 *   2. 第二段（resolve）也必须走本层的 resolvePending，避免胶水再散落；
 *   3. 目标已死亡 → 后续伤害/致死类效果短路（TARGET_ALREADY_DEAD）。
 */

/** 相位内执行顺序（权威仲裁）。未定义时回退 tagRegistry.byPriority（降序）。 */
const PHASE_ORDER = {
  // 决斗是 interrupt 类（可令本次攻击中断），必须先于伤害加成结算
  pre_attack: ['duel', 'focused_shot'],
  // 对齐 Sheet2「抢夺 → 斩杀」；注意 tagRegistry.byPriority 是 execute(60) > plunder(50)，
  // 与本顺序相反，故此处显式锁定
  post_damage: ['plunder', 'execute'],
  on_damage_taken: ['resistance'],
};

/**
 * ★ 原子 → 状态变更口（op）映射表（2026-09-21 · 六段+原子模型）
 * 作用：编辑器里的原子（effectType）不必认识后端的 mutator 名，
 *       由本表把「策划看得懂的原子」翻译成「运行时状态变更口」。
 * 新增原子映射只需改这张表（可被配置覆盖 setAtomOpMap），无需改执行逻辑。
 *   op: 状态变更口名；valueKey: 从原子参数里取值的字段名；pending: 该原子属待决交互。
 */
// ★[COR-03] 契约收口锚点：ATOM_OP_MAP 翻译层：原子名=handler key 合一后删除（COR-04）（细则见 docs/契约篇阶段一执行细则-锚点版-2026-11-30.md）
const ATOM_OP_MAP = {
  // 伤害
  direct_damage:      { op: 'addDamage',      valueKey: 'flat_value' },
  damage_reduction:   { op: 'addDamage',      valueKey: 'flat_reduction', negate: true },
  refund_damage:      { op: 'refundDamage',   valueKey: 'ratio', ratioOf: 'damageDealt', capKey: 'cap' },
  // ★ 2026-09-22 审计修复：instant_kill 不再翻译为裸 op 'kill'——
  //   裸 op 路径会丢失作用单位（kill(undefined) 静默不生效）与 markResult('killed')，
  //   回落到下方内置 case 'instant_kill' 分支（kill(target) + markResult + 处决日志，
  //   掷骰失败守卫在前置已拦截）。显式声明 op:'kill' 的效果仍走 op 路径（经 _bindUnitArgs 绑定单位）。
  // 资源 / 装备
  resource_recovery:  { op: 'heal',           valueKey: 'amount' },
  plunder:            { op: 'transferWeapon' },
  spawn_items:        { op: 'spawnItems',     valueKey: 'itemCount' },
  spawn_unit:         { op: 'spawnItems',     valueKey: 'count' },
  // 状态 / 行动
  modify_stat:        { op: 'modifyStat',     valueKey: 'value' },
  grant_extra_turn:   { op: 'grantExtraTurn' },
  block_movement:     { op: 'blockMovement' },
  forfeit_move:       { op: 'consumeAction',  args: ['MOVE'] },
  // 待决交互（PENDING）
  player_optional:    { pending: true },
  interrupt_window:   { pending: true },
  assist_choice:      { pending: true },
  plunder_attempt:    { pending: true },
};

/** 需要玩家确认 / 二选一、跨请求完成的效果（PENDING） */
const PENDING_EFFECTS = new Set([
  'plunder_attempt',   // 抢夺：确认后伤害减半 + 转移武器
  'assist_choice',     // 援助：分摊 or 反击二选一
  'player_optional',   // 玩家可选发动
  'interrupt_window',  // 打断响应窗口（含奇袭方式二选一）
  'luck_resolution',   // 幸运：跳过攻击 / 正常 / 额外移动+攻击
]);

class TagEffectApplier {
  /**
   * 按相位内顺序整理待应用的结果
   * @param {string} phase
   * @param {Array} results tagProcessor.processPhase 的返回
   */
  orderResults(phase, results) {
    const list = (results || []).slice();
    const order = PHASE_ORDER[phase];
    if (!order) return list; // 回退：processPhase 已按 byPriority 降序
    // ★ 2026-09-22 修复（方案乙）：PHASE_ORDER 表内词条保持权威序（如 duel 先行、
    //   plunder→execute 锁序）；表外词条（编辑器新建）此前一律沉底导致优先级失效，
    //   现按其 priority 插入权威序中——遇到首个"优先级低于它"的权威词条时排到其前。
    const listed = [];
    for (const id of order) {
      for (const r of list) if (r.tagId === id) listed.push(r);
    }
    const listedSet = new Set(listed.map(r => r.tagId));
    const others = list
      .filter(r => !listedSet.has(r.tagId))
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    if (!listed.length) return others.length ? others : list;
    if (!others.length) return listed;
    const merged = [];
    let oi = 0;
    for (const l of listed) {
      while (oi < others.length && (others[oi].priority ?? 0) > (l.priority ?? 0)) {
        merged.push(others[oi++]);
      }
      merged.push(l);
    }
    while (oi < others.length) merged.push(others[oi++]);
    return merged;
  }

  isPending(type) {
    return PENDING_EFFECTS.has(type);
  }

  /** 覆盖 / 扩展「原子 → op」映射（配置化；与内置表合并） */
  setAtomOpMap(map) {
    this.atomOpMap = { ...ATOM_OP_MAP, ...(map || {}) };
    return Object.keys(this.atomOpMap).length;
  }

  /**
   * 应用某一相位的全部词条效果
   * @param {string} phase
   * @param {object} context 传给 tagProcessor 的同一份上下文（含 attacker/target）
   * @param {Array} results tagProcessor.processPhase 返回
   * @param {object} mutators 本次结算允许的状态变更口
   * @returns {{applied:Array, pending:Array, logs:string[]}}
   */
  applyTagEffects(phase, context, results, mutators) {
    const applied = [];
    const pending = [];
    const logs = [];
    const state = { halted: false };
    const m = this.wrapMutators(mutators, logs);

    for (const r of this.orderResults(phase, results)) {
      for (const e of (r.effects || [])) {
        if (this.isPending(e.type)) {
          pending.push({ tagId: r.tagId, tagName: r.tagName, effect: e });
          continue;
        }
        const out = this.applyOne(e, r, context, m, state);
        applied.push({ tagId: r.tagId, type: e.type, ...out });
      }
    }

    // 挂起去重：同一 (tagId + 目标) 在一次结算内只挂一次
    if (pending.length) {
      const seen = new Set();
      const uniq = [];
      for (const p of pending) {
        const key = `${p.tagId}|${context?.target?.unitId ?? context?.target?.id ?? ''}`;
        if (seen.has(key)) { applied.push({ tagId: p.tagId, type: p.effect.type, applied: false, reason: 'PENDING_DUPLICATE' }); continue; }
        seen.add(key);
        uniq.push(p);
        m.pendInteraction({
          kind: p.tagId,
          tagName: p.tagName,
          effect: p.effect,
          phase,
          round: context?.battle?.round ?? null,
          snapshotHp: context?.target?.currentStats?.hp ?? context?.target?.hp ?? null,
          targetId: context?.target?.unitId ?? context?.target?.id ?? null,
        });
      }
      pending.length = 0;
      pending.push(...uniq);
    }

    return { applied, pending, logs };
  }

  /**
   * ★ 单位型 op 的实参绑定（值型 op 返回 null，维持原 value 透传行为）。
   * 与内置 type 分支的调用口径一致，防止 ATOM_OP_MAP 翻译后丢失作用单位：
   *   kill(target) / grantExtraTurn(attacker) / blockMovement(target) /
   *   consumeAction(attacker, kind) / modifyStat(target, stat, value) / transferWeapon(attacker, target)
   */
  _bindUnitArgs(op, context, eff) {
    const target = context?.target;
    const attacker = context?.attacker;
    const rest = Array.isArray(eff.args) ? eff.args
      : (eff.value !== undefined ? [eff.value] : []);
    switch (op) {
      case 'kill': return [target];
      case 'grantExtraTurn': return [attacker];
      case 'blockMovement': return [target];
      case 'consumeAction': return [attacker, ...rest];
      case 'modifyStat': return [target, eff.stat ?? eff.target_stat ?? null, eff.value];
      case 'transferWeapon': return [attacker, target];
      default: return null; // 值型 op（addDamage/setDamage/heal/spawnItems/refundDamage…）不变
    }
  }

  /** 单个 IMMEDIATE 效果的应用 */
  applyOne(e, r, context, m, state) {
    const target = context?.target;
    const attacker = context?.attacker;

    // 短路守卫：前序原子已导致目标死亡 → 伤害/致死类直接跳过
    const dead = (target?.currentStats?.hp ?? target?.hp ?? 1) <= 0;
    if (dead && ['damage_reduction', 'damage_bonus_dice', 'instant_kill', 'duel_resolution'].includes(e.type)) {
      return { applied: false, reason: 'TARGET_ALREADY_DEAD' };
    }
    // 中断短路：被决斗等 interrupt 效果判定为本次攻击不继续
    if (state.halted && ['damage_bonus_dice', 'damage_reduction'].includes(e.type)) {
      return { applied: false, reason: 'HALTED_BY_INTERRUPT' };
    }

    // ★ 掷骰失败守卫（必须早于 op 翻译）：带骰子的效果若已判定失败，任何路径都不得生效。
    //   否则 instant_kill 经 ATOM_OP_MAP 翻译成 op:'kill' 后会绕过原 type 分支的 success 检查，
    //   造成「掷骰失败也斩杀」。
    if (e && e.success === false) {
      m.log(`[${r.tagId}] ${r.tagName}失败！掷骰 ${e.roll ?? '?'} 未通过，本次不生效`);
      return { applied: false, reason: 'ROLL_FAILED', roll: e.roll ?? null };
    }

    // ★ 原子 → op 翻译：effect 未显式声明 op 时，按 ATOM_OP_MAP 把「原子 effectType」
    //   翻译成运行时状态变更口。策划只需认识原子，不必认识 mutator 名。
    let eff = e;
    const aMap = this.atomOpMap || ATOM_OP_MAP;
    if (e && !e.op && e.type && aMap[e.type] && !aMap[e.type].pending) {
      const mp = aMap[e.type];
      const raw = (mp.valueKey && (e[mp.valueKey] ?? (e.params && e.params[mp.valueKey]))) ?? e.value;
      let val = (mp.negate && typeof raw === 'number') ? -raw : raw;
      // ratioOf：值是比例而非绝对值（如"返还本次伤害的 50%"）→ 按上下文字段折算
      if (mp.ratioOf && typeof val === 'number' && context && Number(context[mp.ratioOf]) > 0) {
        val = Math.round(Number(context[mp.ratioOf]) * val);
      }
      if (mp.capKey && typeof val === 'number' && Number(e[mp.capKey]) > 0) {
        val = Math.min(val, Number(e[mp.capKey]));
      }
      eff = { ...e, op: mp.op };
      if (mp.args) eff.args = mp.args;
      if (val !== undefined) eff.value = val;
    }

    // ★ 配置化（2026-09-21）：effect 可用 op 声明「调用哪个状态变更口」+ 参数，
    //   无需后端新增 case —— 这是"策划在编辑器配新效果、后端不改码"的关键。
    //   未声明 op 者继续走下方内置 type 分支（向后兼容既有词条）。
    if (eff && eff.op) {
      const opFn = m[eff.op];
      if (typeof opFn !== 'function') {
        m.log(`[${r.tagId}] op=${eff.op}：未注册的状态变更口（NO_APPLIER），本次不生效`);
        return { applied: false, reason: 'NO_APPLIER', op: eff.op };
      }
      if (dead && ['addDamage', 'setDamage'].includes(eff.op)) {
        return { applied: false, reason: 'TARGET_ALREADY_DEAD', op: eff.op };
      }
      if (state.halted && ['addDamage'].includes(eff.op)) {
        return { applied: false, reason: 'HALTED_BY_INTERRUPT', op: eff.op };
      }
      // ★ 2026-09-22 审计修复：单位型 op 绑定作用单位。
      //   此前 opFn(...args) 只透传 value；kill / grantExtraTurn / blockMovement /
      //   consumeAction / modifyStat / transferWeapon 等单位型 op 在无 valueKey 时
      //   args 为空 → m.kill(undefined) 静默不生效（tag 侧斩杀掷骰成功却永不致死）。
      //   现与内置 type 分支的调用口径对齐：kill(target) / grantExtraTurn(attacker) /
      //   blockMovement(target) / consumeAction(attacker, kind) / modifyStat(target, stat, value)。
      const unitArgs = this._bindUnitArgs(eff.op, context, eff);
      const args = unitArgs !== null ? unitArgs
        : (Array.isArray(eff.args) ? eff.args : (eff.value !== undefined ? [eff.value] : []));
      const ret = opFn(...args);
      m.log(`[${r.tagId}] ${r.tagName}：${eff.op}${args.length ? ' ' + JSON.stringify(args) : ''}`);
      return { applied: ret !== false, op: eff.op };
    }

    switch (e.type) {
      case 'damage_reduction': {
        const v = Number(e.reduction) || 0;
        if (!v) return { applied: false, reason: 'ZERO_VALUE' };
        m.addDamage(-v);
        // 文案含「<词条名>减伤 -N」，保持既有战报断言/回归用例可继续匹配
        const cur = (typeof m.getDamage === 'function') ? `（当前伤害 ${m.getDamage()}）` : '';
        m.log(`[${r.tagId}] ${r.tagName}减伤 -${v}${cur}`);
        return { applied: true, value: -v };
      }
      case 'damage_bonus_dice': {
        const v = Number(e.damageBonus) || 0;
        if (!v) return { applied: false, reason: 'ZERO_VALUE' };
        m.addDamage(v);
        // 专注射击代价：放弃本回合移动（卡面 action_cost.give_up = 'move_action'）。
        // ★ 2026-09-22 语义修正：仅**正向**加成（以移动换伤害的主动权衡）消耗移动行动；
        //   负向修正（伤害惩罚型掷骰，如扫射 1-3 精准 -2）不附加"放弃移动"代价。
        const gave = v > 0 ? m.consumeAction(attacker, 'MOVE') : false;
        m.log(`[${r.tagId}] ${r.tagName}：伤害 ${v >= 0 ? '+' : ''}${v}${gave ? '，已放弃本回合移动' : ''}`);
        return { applied: true, value: v };
      }
      case 'duel_resolution': {
        if (e.winner === 'defender') {
          m.setDamage(0);
          m.markResult('duel_lost', true);
          state.halted = true; // 本次攻击不继续 → 后续伤害加成短路
          m.log(`[${r.tagId}] 决斗：防御方胜，本次攻击被中断（伤害归零）`);
          return { applied: true, winner: 'defender', halted: true };
        }
        if (e.winner === 'tie') {
          // 卡面 outcomes.tie = 'both_dead'（同归于尽）
          m.kill(attacker);
          m.kill(target);
          m.setDamage(0);
          m.markResult('duel_tie_both_dead', true);
          m.markResult('killed', true);
          m.markResult('heal_amount', 0);
          state.halted = true;
          m.log(`[${r.tagId}] 决斗：平局 → 双方同归于尽（HP 均归零）`);
          return { applied: true, winner: 'tie', halted: true };
        }
        m.log(`[${r.tagId}] 决斗：攻击方胜，攻击继续`);
        return { applied: true, winner: 'attacker' };
      }
      case 'instant_kill': {
        // ★ M2：斩杀掷骰可能失败。旧实现 lethal.cjs 失败时仅记录、不致死；
        //   此处原先**无条件 kill**（无视 success）→ 迁移后会造成「掷骰失败也斩杀」的严重错杀。
        if (e.success === false) {
          m.log(`[${r.tagId}] ${r.tagName}失败！掷骰 ${e.roll ?? '?'} 未超过目标 HP，目标存活`);
          return { applied: false, reason: 'ROLL_FAILED', roll: e.roll ?? null };
        }
        m.kill(target);
        m.markResult('killed', true);
        m.log(`[${r.tagId}] ${r.tagName}：掷骰 ${e.roll ?? '?'} → 目标被处决`);
        return { applied: true, roll: e.roll ?? null };
      }
      case 'grant_extra_turn':
        if (!m.grantExtraTurn) return { applied: false, reason: 'NO_MUTATOR' };
        m.grantExtraTurn(attacker);
        m.log(`[${r.tagId}] ${r.tagName}：获得额外回合`);
        return { applied: true };
      case 'block_movement':
        if (!m.blockMovement) return { applied: false, reason: 'NO_MUTATOR' };
        m.blockMovement(target);
        m.log(`[${r.tagId}] ${r.tagName}：移动被阻挡`);
        return { applied: true };
      case 'spawn_items':
        if (!m.spawnItems) return { applied: false, reason: 'NO_MUTATOR' };
        m.spawnItems(Number(e.itemCount) || 0);
        m.log(`[${r.tagId}] ${r.tagName}：生成 ${e.itemCount} 个物品`);
        return { applied: true };
      case 'modify_stat':
        if (!m.modifyStat) return { applied: false, reason: 'NO_MUTATOR' };
        m.modifyStat(target, e.stat, e.value);
        return { applied: true };
      default:
        // 明确暴露"没接执行器"，杜绝静默无效
        m.log(`[${r.tagId}] ${e.type}：未注册效果执行器（NO_APPLIER），本次不生效`);
        return { applied: false, reason: 'NO_APPLIER' };
    }
  }

  /**
   * 两段式的第二段：玩家确认后结算
   * 守卫：目标已不在场/已死亡 → 平稳降级为"仅退款/取消"，绝不抛异常
   */
  resolvePending(kind, choice, context, mutators) {
    const logs = [];
    const m = this.wrapMutators(mutators, logs);
    const target = context?.target;
    const alive = !!target && (target.currentStats?.hp ?? target.hp ?? 0) > 0;

    if (!target) {
      m.log(`[resolve:${kind}] 目标不存在，交互已失效（幽灵交互拦截）`);
      return { applied: false, reason: 'TARGET_MISSING', logs };
    }
    if (!alive) {
      m.log(`[resolve:${kind}] 目标已阵亡/离场，降级为取消交互`);
      return { applied: false, reason: 'TARGET_NOT_ALIVE', logs };
    }

    switch (kind) {
      case 'plunder': {
        // 接受 → 本次伤害减半（回补差值）+ 转移武器；拒绝 → 不变
        if (choice && choice.accept) {
          const raw = Number(context.rawDamage) || 0;
          m.refundDamage(Math.floor(raw / 2));
          m.transferWeapon(target, context.attacker);
          m.log(`[resolve:plunder] 抢夺成功：伤害减半并夺取武器`);
          return { applied: true, halvedDamage: Math.floor(raw / 2), logs };
        }
        m.log(`[resolve:plunder] 已放弃抢夺`);
        return { applied: false, reason: 'DECLINED', logs };
      }
      case 'assist': {
        if (choice && choice.mode === 'share') { m.addDamage(-5); m.consumeAction(context.helper, 'MOVE'); }
        else if (choice && choice.mode === 'counter') { m.addDamage(5); }
        m.log(`[resolve:assist] 援助方式：${choice?.mode || '未选择'}`);
        return { applied: true, logs };
      }
      default:
        m.log(`[resolve:${kind}] 未注册的交互结算器（NO_RESOLVER）`);
        return { applied: false, reason: 'NO_RESOLVER', logs };
    }
  }

  /** 包装 mutators：缺失的口子降级为 no-op，避免调用方漏传导致崩溃 */
  wrapMutators(mutators, logs) {
    const noop = () => false;
    const m = mutators || {};
    return {
      addDamage: m.addDamage || noop,
      setDamage: m.setDamage || noop,
      kill: m.kill || noop,
      heal: m.heal || noop,
      consumeAction: m.consumeAction || noop,
      applyStatus: m.applyStatus || noop,
      refundDamage: m.refundDamage || noop,
      transferWeapon: m.transferWeapon || noop,
      grantExtraTurn: m.grantExtraTurn || noop,
      blockMovement: m.blockMovement || noop,
      spawnItems: m.spawnItems || noop,
      modifyStat: m.modifyStat || noop,
      markResult: m.markResult || noop,
      pendInteraction: m.pendInteraction || noop,
      log: (msg) => { logs.push(msg); if (typeof m.log === 'function') m.log(msg); },
    };
  }
}

module.exports = new TagEffectApplier();
