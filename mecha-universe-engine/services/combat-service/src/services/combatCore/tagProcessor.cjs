/**
 * TagProcessor - 词条处理器
 * 负责词条触发判定和效果执行
 */

const tagRegistry = require('./tagRegistry.cjs');
const DiceService = require('./diceService.cjs');
// ★ M2：迁移期桥接旧数据源（unit.skills）。旧链路用 unitHasSkill 判定「是否持有该能力」，
//   新链路用 equipped_tags / 部件 tags，两者不同源；不桥接会导致迁移后静默失效。
const { unitHasSkill } = require('./damageModifiers.cjs');

class TagProcessor {
  constructor() {
    this.registry = tagRegistry;
    // ★ 配置化（2026-09-21）：声明式 check 表 { [checkName]: { path: 'target.currentStats.hp' } }
    //   新增 check 无需后端写解析器，配置里声明字段路径即可。
    this.declaredChecks = {};
  }

  /**
   * 掷骰子
   * @param {number} sides - 骰子面数
   * @returns {number} 掷骰结果
   */
  rollDice(sides = 6) {
    return DiceService.roll(sides || 6);
  }

  /**
   * 获取检查项的值
   * @param {string} check - 检查项名称
   * @param {object} context - 上下文数据
   * @returns {*} 检查结果
   */
  resolveCheck(check, context) {
    const {
      attacker, target, battle,
      attackType, damageDealt, moveContext,
      currentRound, currentTurn
    } = context;

    const checkMap = {
      // 攻击类型
      attack_type: () => attackType,

      // HP相关
      target_hp: () => target?.hp || 0,
      self_hp: () => attacker?.hp || 0,

      // 射程相关
      target_in_range: () => context.targetInRange ?? false,
      self_in_target_range: () => context.selfInTargetRange ?? false,

      // 攻击值相关
      target_attack_max: () => this.getMaxAttack(target),
      self_attack_max: () => this.getMaxAttack(attacker),

      // 抢夺相关
      damage_dealt: () => damageDealt || 0,
      target_weapon_attack: () => this.getWeaponAttack(target),
      target_has_weapon: () => this.hasWeapon(target),

      // 移动相关
      move_action_used: () => context.moveActionUsed ?? false,
      moving_unit_faction: () => moveContext?.movingUnit?.faction || null,
      blocking_units_count: () => moveContext?.blockingUnits?.length || 0,
      blocking_units_aligned: () => this.checkAlignment(moveContext),

      // 援助相关
      ally_in_line_of_sight: () => context.allyInLineOfSight ?? false,
      ally_faction: () => context.allyFaction || null,
      ally_is_being_attacked: () => context.allyIsBeingAttacked ?? false,

      // 抗性相关
      has_armor: () => this.hasArmor(target),

      // ★ M2 前置（2026-09-20）：补齐 3 个此前「被 tags/*.cjs 引用、但无解析器」的 check。
      //   无解析器时 resolveCheck 返回 null → 条件恒不成立 → 对应 tag 永不触发，且表现为静默失效。
      //   注意：这 3 个词条当前仍由 reactionHandlers 承载（联防走寻路 isCollinearBlockade、
      //   援助=cover、再动=extra_turn 走 fireReaction），补解析器**只为 M2 迁移做准备**，
      //   不改变现有行为，不存在双发。
      defending_units_faction: () => this.roleOrFactionOf(
        (moveContext?.blockingUnits || context.blockingUnits || context.defendingUnits || [])[0]
      ),
      // 援助：self = 援助者（词条持有者 C）；未提供时返回 null（宁可不触发，也不误判为同阵营）
      self_faction: () => this.roleOrFactionOf(context.self || context.helper) ?? context.selfFaction ?? null,
      // 再动：本轮是否已用过额外回合。真实追踪见 reactionHandlers/extra_turn.cjs：
      //   caster._lastReactivationRound / caster.reactivatedRound 与当前轮次比对
      extra_turn_used_this_round: () => {
        if (context.extraTurnUsedThisRound != null) return !!context.extraTurnUsedThisRound;
        const round = currentRound ?? battle?.round ?? null;
        if (!attacker || round == null) return false;
        return attacker._lastReactivationRound === round || attacker.reactivatedRound === round;
      },
      armor_resistance_type: () => this.getArmorResistanceType(target),
      attack_damage_type: () => context.attackDamageType || 'kinetic',

      // 空投相关
      current_round: () => currentRound || 1,

      // 阵营相关
      target_faction: () => target?.faction || null
    };

    const resolver = checkMap[check];
    let value = null;
    if (resolver) {
      value = resolver();
    } else if (this.declaredChecks && this.declaredChecks[check]) {
      // ★ 配置化：声明式 check —— 按字段路径取值，新增 check 无需后端写解析器
      const decl = this.declaredChecks[check];
      value = (decl && decl.path) ? this.getByPath(context, decl.path) : null;
    }
    // ★ M4（2026-09-19）：字段漂移运行期断言。
    //   历史坑：has_armor 读 unit.equipment.left_arm、getMaxAttack 读 melee_attack，
    //   均与真实单位模型（equipState[] / melee）不符，且表现为「静默不触发」，极难排查。
    //   开启 COMBAT_TAG_DEBUG=1 后，若已知 check 在结构完整的单位上取到 null，即打印告警。
    if (value === null && resolver && process.env.COMBAT_TAG_DEBUG === '1') {
      console.warn(`[TAG_VOCAB_MISS] check=${check} 取值为 null：该 check 读取的字段可能不存在于真实单位模型`);
    }
    return value;
  }

  /**
   * 获取单位最大攻击值
   */
  getMaxAttack(unit) {
    if (!unit) return 0;
    // ★ 2026-09-18 字段命名兼容：战场单位的攻击字段实际叫 melee/ranged（或挂在 currentStats 下），
    //   而原实现只读 melee_attack/ranged_attack → getMaxAttack 恒为 0，
    //   使「决斗」的 self_hp < target_attack_max 条件永远不成立（决斗永不触发）。
    //   现按 顶层 → currentStats 顺序、两种命名都兜底。
    const cs = unit.currentStats || {};
    const melee = unit.melee_attack ?? unit.melee ?? cs.melee_attack ?? cs.melee ?? 0;
    const ranged = unit.ranged_attack ?? unit.ranged ?? cs.ranged_attack ?? cs.ranged ?? 0;
    return Math.max(Number(melee) || 0, Number(ranged) || 0);
  }

  /**
   * 获取单位武器攻击值
   */
  getWeaponAttack(unit) {
    if (!unit?.equipment?.left_hand?.attack) return 0;
    return unit.equipment.left_hand.attack;
  }

  /**
   * 检查单位是否有武器
   */
  hasWeapon(unit) {
    return unit?.equipment?.left_hand?.attack > 0;
  }

  /**
   * ★ 2026-09-18 改读真实装备模型 unit.equipState（数组）。
   * 原实现读 unit.equipment.left_arm/right_arm —— 该 schema 已被 unit.contract 停用
   * （契约中故意不定义），对真实单位恒为 undefined → has_armor 恒 false → 抗性永不触发。
   * 防具判定：type==='防具'(或 'armor') 且未破损且有可用耐久/HP/防御。
   */
  /**
   * ★ M3（2026-09-19）：部件「未破损（Active）」双重判定——与归属计算、抗性判定共用同一标准。
   *   (durability ?? 1) > 0 && !destroyed
   *   注：防具耐久归零时须同步置 destroyed:true，使「耐久扣减 / 抗性生效 / 部件破坏」三者自洽。
   */
  isPartActive(part) {
    if (!part) return false;
    if (part.destroyed === true) return false;
    const d = (part.durability === null || part.durability === undefined) ? 1 : Number(part.durability);
    return d > 0;
  }

  /** 取单位当前所有「未破损」的装备部件 */
  getActiveParts(unit) {
    const eq = Array.isArray(unit?.equipState) ? unit.equipState : [];
    return eq.filter((p) => this.isPartActive(p));
  }

  /**
   * ★ M3：动态派生单位的「有效词条归属集合」——不做静态展平，每次判定实时计算。
   *   OwnedTags = 机体天生词条(unit.equipped_tags) ∪ ⋃ 未破损部件所携带词条(part.tags)
   *   兼容：存量数据把抗性放在 equipState[].resistance 字段（而非 tag 名），
   *        此处映射为「该部件携带 resistance 词条」，无需改存量数据。
   *   效果：部件耐久打光 → 不再 Active → 其携带词条（含抗性）当场失效。
   */
  resolveOwnedTags(unit) {
    const owned = new Set();
    if (!unit) return owned;
    // 1) 机体天生词条
    const born = Array.isArray(unit.equipped_tags) ? unit.equipped_tags
      : (Array.isArray(unit.tags) ? unit.tags : []);
    for (const t of born) if (t) owned.add(String(t));
    // 2) 未破损部件携带的词条
    for (const p of this.getActiveParts(unit)) {
      if (Array.isArray(p.tags)) for (const t of p.tags) if (t) owned.add(String(t));
      // 兼容映射：resistance 字段 → resistance 词条
      if (p.resistance) owned.add('resistance');
    }
    return owned;
  }

  /**
   * 方案A：取单位的「逻辑阵营」—— role 优先、faction 回退。
   * 与 reactionHandlers/cover.cjs 的 unitRoleOf 同源（逻辑判定唯一依据）。
   */
  roleOrFactionOf(unit) {
    if (!unit) return null;
    if (unit.role != null) return unit.role;
    return unit.faction != null ? unit.faction : null;
  }

  /**
   * ★ 配置化：装载声明式 check（字段路径 → 值）。
   * @param {object} map 形如 { [checkName]: { path, label? } }
   */
  setDeclaredChecks(map) {
    this.declaredChecks = (map && typeof map === 'object') ? map : {};
    return Object.keys(this.declaredChecks).length;
  }

  /**
   * 按点分路径从 context 取值。首段可以是 context / target / attacker / battle / moveContext 等。
   * @returns {*} 取不到返回 null（保持与内置 check 一致的"null = 条件不成立"语义）
   */
  getByPath(context, pathExpr) {
    if (!pathExpr) return null;
    let cur = context;
    for (const p of String(pathExpr).split('.')) {
      if (cur == null) return null;
      if (p === 'context') { cur = context; continue; }
      cur = cur[p];
    }
    return cur === undefined ? null : cur;
  }

  /** 归属门控：该单位是否装配了指定词条 */
  ownsTag(unit, tagId) {
    if (!unit || !tagId) return false;
    return this.resolveOwnedTags(unit).has(String(tagId));
  }

  getArmorItem(unit) {
    const eq = Array.isArray(unit?.equipState) ? unit.equipState : null;
    if (eq) {
      // 统一用 isPartActive 判定（与 M3 归属计算同源），防具类型兼容中英文
      const armor = eq.find((e) => e
        && (e.type === '防具' || e.type === 'armor')
        && this.isPartActive(e));
      if (armor) return armor;
    }
    return null;
  }

  /**
   * 检查单位是否有防具（equipState 优先，旧 equipment.* 兜底）
   */
  hasArmor(unit) {
    if (this.getArmorItem(unit)) return true;
    return unit?.equipment?.left_arm?.defense > 0 ||
           unit?.equipment?.right_arm?.defense > 0;
  }

  /**
   * 获取防具抗性类型
   * ★ 未声明抗性时返回 null（原实现默认 'kinetic'，会导致任意带甲单位对实体伤害无差别 -2）。
   *   抗性必须显式声明（equipState[].resistance）才生效。
   */
  getArmorResistanceType(unit) {
    const armor = this.getArmorItem(unit);
    if (armor) return armor.resistance ?? armor.resistance_type ?? null;
    return unit?.equipment?.left_arm?.resistance_type ||
           unit?.equipment?.right_arm?.resistance_type ||
           null;
  }

  /**
   * 检查阻挡单位排列方式
   */
  checkAlignment(moveContext) {
    if (!moveContext?.blockingUnits) return null;
    // 简化：假设横向排列
    if (moveContext.blockingUnits.length >= 3) {
      return 'horizontal';
    }
    return null;
  }

  /**
   * 评估条件。支持两种形态：
   *   ① 旧版（兼容）：{ required: [{check, value|ref, operator}] } —— 隐含 AND
   *   ② 表达式树（2026-09-21）：{ and:[...], or:[...], not:{...} } —— 节点可任意嵌套
   *      叶子节点仍是 { check, value|ref, operator }；含 and/or/not 者为分组节点。
   * 注：OR/NOT 属 **IF 段内部**的布尔运算符，与六段（时序切分）不在同一层级。
   * @param {object} conditions
   * @param {object} context
   * @returns {boolean} 是否满足条件
   */
  evaluateConditions(conditions, context) {
    if (!conditions) return true;

    if (conditions.and || conditions.or || conditions.not) {
      if (conditions.and && !conditions.and.every(n => this.evalCondNode(n, context))) return false;
      if (conditions.or && !conditions.or.some(n => this.evalCondNode(n, context))) return false;
      if (conditions.not && this.evalCondNode(conditions.not, context)) return false;
      // 表达式树可与 required 并存：required 视为附加的 AND
      const req = conditions.required || [];
      return req.every(n => this.evalCondNode(n, context));
    }

    if (!conditions.required || conditions.required.length === 0) return true;
    return conditions.required.every(n => this.evalCondNode(n, context));
  }

  /** 条件节点求值：分组节点递归，叶子节点做比较 */
  evalCondNode(node, context) {
    if (!node) return true;
    if (node.and || node.or || node.not) return this.evaluateConditions(node, context);

    const actualValue = this.resolveCheck(node.check, context);
    // ref 本意是"交由 resolveCheck 解析的 context 派生值"（如 attack_damage_type / target_attack_max），
    // 而非字面量。解析不到时回退到字面量，兼容 reattack 等以 ref 作字面值（如 'enemy'）的写法。
    const compareValue = node.value !== undefined
      ? node.value
      : (node.ref !== undefined ? (this.resolveCheck(node.ref, context) ?? node.ref) : undefined);

    // operator 缺失（如 { check:'has_armor', value:true }）按相等比较，避免落入 default 直接判假
    switch (node.operator) {
      case '==': return actualValue === compareValue;
      case '!=': return actualValue !== compareValue;
      case '>': return actualValue > compareValue;
      case '<': return actualValue < compareValue;
      case '>=': return actualValue >= compareValue;
      case '<=': return actualValue <= compareValue;
      default: return actualValue === compareValue;
    }
  }

  /**
   * 执行掷骰效果
   * @param {object} diceConfig - 骰子配置
   * @returns {object} 掷骰结果
   */
  executeDice(diceConfig, context) {
    // 支持注入骰点（context.dice）用于确定性回归；未注入则走真实随机
    const manual = (context && context.dice != null) ? Number(context.dice) : null;
    const result = manual != null ? manual : this.rollDice(diceConfig.sides || 6);
    
    // 查找命中的选项
    if (diceConfig.choices) {
      for (const choice of diceConfig.choices) {
        if (result >= choice.range[0] && result <= choice.range[1]) {
          return { roll: result, choice, ...choice };
        }
      }
    }

    // outcomes 模式
    if (diceConfig.outcomes) {
      return { roll: result, outcomes: diceConfig.outcomes };
    }

    return { roll: result };
  }

  /**
   * 执行词条效果
   * @param {object} tag - 词条定义
   * @param {object} context - 上下文
   * @returns {object} 执行结果
   */
  executeEffects(tag, context) {
    const results = [];

    for (const effect of tag.effects) {
      // ★ 必须原样透传 effect 的全部字段（op / value / 原子参数…）。
      //   此前只保留 { type }，导致：①自定义 op 丢失 → NO_APPLIER；
      //   ②原子参数（如 flat_reduction）丢失 → 运行时取不到值（曾造成减伤 NaN）。
      //   已知 type 的 case 会在其后覆盖同名字段，故透传不影响既有语义。
      let result = { ...effect };

      switch (effect.type) {
        case 'instant_kill': {
          // 斩杀：掷骰 > 目标HP（严格大于）
          // ★ 与旧实现 reactionHandlers/lethal.cjs（roll > hp）保持一致，迁移不得改变赔率。
          //   注：tags/execute.cjs 卡面原写作 ">= target_hp"，与实装不符，已按实装口径订正为 ">"。
          const killRoll = this.executeDice(effect.dice, context);
          const thp = (context.target?.hp != null ? context.target.hp : context.target?.currentStats?.hp) || 0;
          const ok = killRoll.roll > thp;
          result = {
            ...result,
            roll: killRoll.roll,
            success: ok,
            targetHp: thp,
            message: ok
              ? `${tag.name}成功！掷骰 ${killRoll.roll} > 目标HP ${thp}`
              : `${tag.name}失败！掷骰 ${killRoll.roll} 未超过目标HP ${thp}，目标存活`
          };
          break;
        }

        case 'duel_resolution':
          // 决斗：双方掷骰比大小
          // ★ 2026-09-22 修复：补传 context——手动骰注入（context.dice，确定性回归/试跑用）
          //   此前仅 instant_kill 传了 context，其余掷骰效果一律忽略手动骰。
          const attackerRoll = this.executeDice(effect.dice, context);
          const defenderRoll = this.executeDice(effect.dice, context);
          result = {
            ...result,
            attackerRoll: attackerRoll.roll,
            defenderRoll: defenderRoll.roll,
            winner: attackerRoll.roll > defenderRoll.roll ? 'attacker' : 
                   attackerRoll.roll < defenderRoll.roll ? 'defender' : 'tie',
            message: attackerRoll.roll > defenderRoll.roll 
              ? '攻击方决斗胜利' 
              : attackerRoll.roll < defenderRoll.roll 
              ? '防御方决斗胜利' 
              : '决斗平局，同归于尽'
          };
          break;

        case 'plunder_attempt':
          // 抢夺
          const plunderRoll = this.executeDice(effect.dice, context);
          result = {
            ...result,
            roll: plunderRoll.roll,
            success: plunderRoll.result === 'success',
            message: plunderRoll.result === 'success'
              ? `${tag.name}成功！获得武器，伤害-10`
              : `${tag.name}失败`
          };
          break;

        case 'damage_bonus_dice':
          // 专注射击（及一切骰面分支伤害修正，如扫射）
          const focusRoll = this.executeDice(effect.dice, context);
          result = {
            ...result,
            roll: focusRoll.roll,
            damageBonus: focusRoll.damage_bonus,
            message: `专注射击：伤害+${focusRoll.damage_bonus}`
          };
          break;

        case 'luck_resolution':
          // 幸运
          const luckRoll = this.executeDice(effect.dice, context);
          result = {
            ...result,
            roll: luckRoll.roll,
            effects: luckRoll.effects,
            message: luckRoll.roll <= 2 ? '跳过本次攻击' :
                    luckRoll.roll <= 4 ? '正常攻击' : '额外移动+攻击'
          };
          break;

        case 'grant_extra_turn':
          // 再动
          result = {
            ...result,
            message: `${tag.name}触发！获得额外回合`,
            extraTurn: true
          };
          break;

        case 'assist_choice':
          // 援助：返回选项列表让玩家选择
          result = {
            ...result,
            choices: effect.choices,
            message: '选择援助方式'
          };
          break;

        case 'spawn_items':
          // 空投：生成物品
          const airdropRoll = this.executeDice(effect.dice, context);
          result = {
            ...result,
            roll: airdropRoll.roll,
            itemCount: airdropRoll.roll,
            itemTypes: effect.item_types,
            message: `空投：生成${airdropRoll.roll}个物品`
          };
          break;

        case 'block_movement':
          // 联防
          result = {
            ...result,
            message: `${tag.name}触发！移动被阻挡，需绕行`,
            blocked: true
          };
          break;

        case 'damage_reduction':
          // 抗性
          result = {
            ...result,
            reduction: effect.value,
            message: `${tag.name}：伤害-${effect.value}`
          };
          break;

        default:
          // ★ 配置化：自定义（未知）效果类型必须**原样保留 op/value/args**。
          //   此前只保留 {type}，把 op 丢掉 → TagEffectApplier 永远收不到 op，
          //   新配的效果一律落到 NO_APPLIER（表现为"配了但不生效"的静默失效）。
          result = { ...result, ...effect, message: `自定义效果(op=${effect.op || '未声明'})` };
      }

      results.push(result);
    }

    return results;
  }

  /**
   * 处理词条触发
   * @param {string} phase - 触发阶段
   * @param {object} context - 上下文
   * @returns {array} 触发结果列表
   */
  processPhase(phase, context) {
    const tags = this.registry.getTagsForPhase(phase);
    const results = [];

    for (const tag of tags) {
      // ★ M3：归属门控（opt-in）。仅对显式声明 requires_ownership 的词条生效，
      //   未声明者保持旧行为——避免 U1（装配 UI）/数据就绪前把既有词条一并关掉。
      if (tag?.params?.requires_ownership === true) {
        const ownerKey = tag.params.owner === 'caster' ? 'attacker' : 'target';
        const ownerUnit = ownerKey === 'attacker' ? context?.attacker : context?.target;
        const hasTag = this.ownsTag(ownerUnit, tag.id);
// ★[COR-07] 契约收口锚点：M2 legacy_skill_key 桥接：迁移期旧写法，阶段三删除（细则见 docs/契约篇阶段一执行细则-锚点版-2026-11-30.md）
        // ★ M2：legacy_skill_key 桥接。迁移期「技能(unit.skills)」与「词条(equipped_tags)」并存，
        //   未装配词条但持有同名技能 → 仍按旧语义触发，保证迁移不静默失效。
        const hasLegacy = tag.params.legacy_skill_key
          ? unitHasSkill(ownerUnit, tag.params.legacy_skill_key)
          : false;
        if (!hasTag && !hasLegacy) continue; // 未装配该词条且无对应技能 → 不触发
      }
      // 检查条件
      if (this.evaluateConditions(tag.conditions, context)) {
        // 执行效果
        const effects = this.executeEffects(tag, context);
        results.push({
          tagId: tag.id,
          tagName: tag.name,
          priority: tag.params.priority,
          effects
        });
      }
    }

    return results;
  }

  /**
   * 尝试触发特定词条
   * @param {string} tagId - 词条ID
   * @param {object} context - 上下文
   * @returns {object|null} 触发结果
   */
  tryTrigger(tagId, context) {
    const tag = this.registry.getById(tagId);
    if (!tag) return null;

    if (this.evaluateConditions(tag.conditions, context)) {
      return {
        tagId: tag.id,
        tagName: tag.name,
        effects: this.executeEffects(tag, context)
      };
    }

    return null;
  }
}

// 单例导出
module.exports = new TagProcessor();
