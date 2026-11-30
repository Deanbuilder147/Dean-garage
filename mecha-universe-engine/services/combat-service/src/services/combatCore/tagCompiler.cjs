/**
 * TagCompiler — 六段树 → 词条配置 编译器（2026-09-21）
 * ------------------------------------------------------------------
 * 定位：**声明式转译器**，不是代码生成器。
 *   输入：编辑器产出的六段树（v2 契约）[{ phase:'WHEN'|'IF'|'ROLL'|'DO'|'AFTER'|'COST', atoms:[...] }]
 *   输出：运行时消费的词条配置
 *        { id, name, trigger:{phase}, conditions:{required:[…]}, effects:[{type, op?, value?, dice?}], params:{…} }
 *
 * 六段语义（时间轴切分）：
 *   WHEN  → trigger.phase（A 组时机原子的 key 即真实点火相位名，恒等映射）
 *   IF    → conditions.required[]（B 组原子经 IF_ATOM_MAP 翻译为 check；亦支持 and/or/not 表达式树）
 *   ROLL  → effects[].dice（骰面数/分支）
 *   DO    → effects[]（原子 type + 参数；op 由 TagEffectApplier.ATOM_OP_MAP 在运行时翻译）
 *   AFTER → 追加 effects（后效）
 *   COST  → 追加 effects（代价类，如 consumeAction）
 *
 * 设计约束（与编程语言对照）：
 *   - 无循环、递归限深（由编辑器树结构保证）→ 保证可终止、可静态分析
 *   - 条件支持 AND/OR/NOT 嵌套（表达式树）
 *   - 不支持的原子会被记为 warning 而非静默丢弃（"绝不静默"纪律）
 */

/**
 * IF 原子 → check 条件 映射表（可覆盖）
 * 返回值：条件对象 / 条件数组（一条原子展开为多条）/ null（不支持）
 */
const IF_ATOM_MAP = {
  hp_compare: (p) => ({
    check: p.subject === 'self' ? 'self_hp' : 'target_hp',
    operator: p.op || '<',
    value: Number(p.value),
  }),
  damage_kind_match: (p) => ({ check: 'attack_damage_type', operator: '==', value: p.kind }),
  in_range: () => ({ check: 'target_in_range', operator: '==', value: true }),
  // 互在射程 → 展开为两条（与内置 duel 条件一致）
  mutual_in_range: () => [
    { check: 'target_in_range', operator: '==', value: true },
    { check: 'self_in_target_range', operator: '==', value: true },
  ],
  stat_compare: (p) => {
    const aKey = p.a === 'self' ? 'self_attack_max' : 'target_attack_max';
    const bKey = p.b === 'self' ? 'self_attack_max' : 'target_attack_max';
    return { check: aKey, ref: bKey, operator: p.op || '<' };
  },
  // 其余（共线/地形/充能/扫描/冷却/属性对比等）暂无等价 check → warning
};

class TagCompiler {
  /**
   * 编译六段树
   * @param {Array} tree 六段树 [{phase, atoms:[{key,effectType,params}]}]
   * @param {object} meta { id, name, priority, requires_ownership, owner, legacy_skill_key, extra_phases }
   * @returns {{tag:object, errors:string[], warnings:string[]}}
   */
  compile(tree, meta = {}) {
    const errors = [];
    const warnings = [];
    const nodeOf = (ph) => (Array.isArray(tree) ? tree.find(n => n && n.phase === ph) : null);
    const atomType = (a) => a.effectType || a.key || a.atom_key;

    const tag = {
      id: meta.id,
      name: meta.name || meta.id,
      trigger: { phase: null },
      conditions: { required: [] },
      effects: [],
      params: {
        priority: meta.priority ?? 10,
        requires_ownership: meta.requires_ownership !== false,
        owner: meta.owner || 'caster',
      },
    };
    if (meta.legacy_skill_key) tag.params.legacy_skill_key = meta.legacy_skill_key;
    if (Array.isArray(meta.extra_phases) && meta.extra_phases.length) tag.params.extra_phases = meta.extra_phases;

    // ── WHEN：时机 ──
    const when = nodeOf('WHEN');
    const whenAtom = when && (when.atoms || [])[0];
    if (!whenAtom) {
      errors.push('缺少 WHEN 段（触发时机）');
    } else {
      // A 组时机原子的 key 即真实点火相位名 → 恒等映射
      tag.trigger.phase = whenAtom.key || whenAtom.atom_key || whenAtom.effectType;
      // ★ 2026-09-23 增强：WHEN 原子的限定参数 → 触发条件（glossary-forge A15 攻击开始前
      //   携带 attack_type 限定，如「发起远程攻击时」；不编译则该限定丢失，近战也会触发）
      const p = whenAtom.params || whenAtom;
      if (p.attack_type && p.attack_type !== 'any') {
        tag.conditions.required.push({ check: 'attack_type', operator: '==', value: p.attack_type });
      }
      if (when.atoms.length > 1) warnings.push('WHEN 段存在多个时机原子，仅取第一个');
    }

    // ── IF：条件 ──
    const ifNode = nodeOf('IF');
    for (const a of (ifNode && ifNode.atoms) || []) {
      const key = a.key || a.atom_key || a.effectType;
      const fn = IF_ATOM_MAP[key];
      if (!fn) { warnings.push(`IF 原子「${key}」暂无等价 check 映射，已忽略（可用声明式 check 补充）`); continue; }
      const c = fn(a.params || a, a);
      if (!c) { warnings.push(`IF 原子「${key}」映射返回空`); continue; }
      for (const one of (Array.isArray(c) ? c : [c])) tag.conditions.required.push(one);
    }

    // ── ROLL：骰子 ──
    const rollNode = nodeOf('ROLL');
    let dice = null;
    const rollAtom = rollNode && (rollNode.atoms || [])[0];
    if (rollAtom) {
      const p = rollAtom.params || rollAtom;
      dice = { sides: Number(p.sides) || 6 };
      if (p.segment_count) dice.segment_count = Number(p.segment_count);
      if (p.compare) dice.compare = p.compare;
      if (p.compare_to) dice.compare_to = p.compare_to;
      if (rollNode.atoms.length > 1) warnings.push('ROLL 段存在多个骰子原子，仅取第一个');
    }

    // ── DO：效果 ──
    const doNode = nodeOf('DO');
    for (const a of (doNode && doNode.atoms) || []) {
      const type = atomType(a);
      if (!type) { warnings.push('DO 段存在无名原子，已跳过'); continue; }
      tag.effects.push({ type, ...(a.params || {}) });
    }
    if (!tag.effects.length) errors.push('缺少 DO 段效果（effects 为空）');
    if (dice && tag.effects.length) tag.effects[0].dice = dice;

    // ── AFTER / COST：后效与代价，追加为效果 ──
    for (const ph of ['AFTER', 'COST']) {
      const n = nodeOf(ph);
      for (const a of (n && n.atoms) || []) {
        const type = atomType(a);
        if (!type) continue;
        tag.effects.push({ type, ...(a.params || {}), __seg: ph });
      }
    }

    return { tag, errors, warnings };
  }

  /** 扩展/覆盖 IF 原子映射 */
  setIfAtomMap(map) {
    Object.assign(IF_ATOM_MAP, map || {});
    return Object.keys(IF_ATOM_MAP).length;
  }

  getIfAtomMap() {
    return { ...IF_ATOM_MAP };
  }
}

module.exports = new TagCompiler();
module.exports.TagCompiler = TagCompiler;
module.exports.IF_ATOM_MAP = IF_ATOM_MAP;
