/**
 * configTagBridge — 配置六段树 → 词条管线 桥接（2026-09-22 · 方案乙补完）
 * ------------------------------------------------------------------
 * 背景：
 *   - glossary-skill-config.json 的 `skills` 是技能链数据（skillExecutor 玩家主动触发），
 *     其中 `tree` 字段为六段树；2026-09-21 的离线迁移为 9 个存量技能生成了
 *     **占位树**（DO 段全部为 value=0 的 status 占位原子，_id 带 pas 后缀），无真实行为。
 *   - 词条管线的配置入口 `cfg.tags`（预编译 tag 格式）目前为空，等待编辑器产出。
 *   - tagCompiler（六段树 → tag 配置）生产零调用 —— 本模块补上这段接线。
 *
 * 职责：
 *   1. 把 cfg.skills 中**真实的**六段树编译为 tag 定义（经 tagCompiler）；
 *   2. **跳过迁移占位树**（防止 value=0 空操作以同 id 覆盖内置真实词条，如 execute）；
 *   3. 原子字段适配：配置树原子用 `type` + 内联参数，tagCompiler 读 `key/effectType` + `params`；
 *   4. 绝不静默：跳过/告警全部返回给调用方记录。
 *
 * 安全约定：
 *   - 编译产物 requires_ownership=true（默认）：仅对显式装配该词条（equipped_tags）的单位生效；
 *   - **不桥接 legacy_skill_key**：防与技能链（skillExecutor）及 R 链 raw handler 双发；
 *   - 同 id 覆盖内置遵循注册表"配置优先"既有语义，但对内置 id 的覆盖会显式告警。
 */
const tagCompiler = require('./tagCompiler.cjs');

/** 已知 HookChain 相位（canonical + fireReaction 别名）；用于编译后告警"落点无人读取" */
// ★[COR-02] 契约收口锚点：S3 已完成——本地 31 项 Set 副本删除，改为从零依赖
//   phaseRegistry.cjs 导入（与 COR-06 hookChain.this.hooks 同源，唯一运行时相位真相源）。
//   不直接 require hookChain.cjs 的真实理由（s3s5-verifier P2-1 校正）：
//   combat.ts:56 已先加载 hookChain，重链本就在网关进程内，「拖入重链」说法不成立；
//   真实收益是保持本桥接器可独立 require（3 个测试直接引用）并规避单例构造期耦合/成环风险。
//   （细则见 docs/契约篇阶段一执行细则-锚点版-2026-11-30.md）
const { KNOWN_PHASES, assertPhaseKeys } = require('./phaseRegistry.cjs');
// 装载期自检：与 hookChain 构造期断言成对，未来任一方改回硬编码清单会立即显性告警。
assertPhaseKeys([...KNOWN_PHASES], 'configTagBridge.KNOWN_PHASES');

/** 迁移占位原子：type='status' 且无 preset、value=0、无 duration */
function isPlaceholderAtom(a) {
  return !!(a && a.type === 'status' && !a.preset
    && Number(a.value) === 0 && !(Number(a.duration) > 0));
}

/** DO 段全部为占位原子 → 整树视为迁移占位桩，跳过 */
function isPlaceholderTree(tree) {
  const doSeg = (Array.isArray(tree) ? tree.find(s => s && s.phase === 'DO') : null);
  const atoms = (doSeg && doSeg.atoms) || [];
  return atoms.length > 0 && atoms.every(isPlaceholderAtom);
}

// ────────────────────────────────────────────────────────────────
// ★ T-04a（2026-12-01）：「设计如此」归类的护栏判定。
//   原则：只有同时满足全部证据才允许降为 info，绝不把「缺字段/缺段」一概当作正常设计。
// ────────────────────────────────────────────────────────────────

/** 骰子分支调度器：segment_dispatch 标记 + 非空 roll.segments + 分支引用的子词条全部存在 */
function isSegmentDispatcher(entry, skills) {
  const meta = (entry && entry.engine_meta) || {};
  const segs = (entry && entry.roll && entry.roll.segments) || [];
  if (meta.model !== 'segment_dispatch' && !(entry && entry.__segment_model__)) return false;
  if (!segs.length) return false;
  const refs = segs.flatMap(g => ((g && g.effects) || [])
    .filter(e => e && e.type === 'trigger_entry').map(e => e.entry_key));
  return refs.length > 0 && refs.every(k => !!(skills && skills[k]));
}

/** 主动技能：engine_meta.type='active' 且 timing.trigger 为对象（被误写进 WHEN 的{type,value}） */
function isActiveSkill(entry) {
  const meta = (entry && entry.engine_meta) || {};
  const trig = entry && entry.timing && entry.timing.trigger;
  return meta.type === 'active' && !!trig && typeof trig === 'object';
}

/** 基础词条（反向引用图）：自身无有效树，但被其它词条的 trigger_entry 引用 */
function isTriggerEntryBasis(key, skills) {
  for (const [otherKey, other] of Object.entries(skills || {})) {
    if (otherKey === key) continue;
    const segs = (other && other.roll && other.roll.segments) || [];
    for (const g of segs) {
      for (const e of ((g && g.effects) || [])) {
        if (e && e.type === 'trigger_entry' && e.entry_key === key) return true;
      }
    }
  }
  return false;
}

/**
 * 原子字段适配：编辑器契约原子（glossary-forge 产出 {type, atom_key, ...params}）
 * → tagCompiler 期望（key/effectType + params）。
 * ★ 2026-09-23 修复：atom_key 优先于 type——A 组时机原子 type 恒为 'trigger'，
 *   真实语义在 atom_key（如 'pre_attack'）；取 type 会把触发相位编译成 'trigger'。
 * params 落一份完整副本，保证 DO 段 effects 能携带内联参数（value/target_stat/duration…）。
 */
function adaptTree(tree) {
  return (tree || []).map(seg => ({
    phase: seg && seg.phase,
    atoms: ((seg && seg.atoms) || []).map(a => ({
      ...a,
      key: a.atom_key || a.key || a.type,
      effectType: a.effectType || a.atom_key || a.type,
      params: a.params || { ...a },
    })),
  }));
}

/**
 * 编译 cfg.skills 中的真实六段树为 tag 定义集合。
 * @param {object} skills cfg.skills（{ [key]: { name?, tree?, ... } }）
 * @param {object} [opts] { builtinIds?: Set<string>|string[] } 用于覆盖告警
 * @returns {{ tags: object, compiled: string[], skipped: string[], warnings: string[],
 *             failures: Array<{key,reason,severity,visible}>,
 *             notices: Array<{key,reason,severity,visible}>,
 *             errors: Array<{key,reason,severity,visible}> }}
 *   failures 为 COR-01 / S2 引入的显性失败清单（**全量**，含 error+info，与 skipped 一一对应）；
 *   notices 为 T-04a 引入的「设计如此（info）」子集；errors 为「真问题（error）」子集。
 */
function compileConfigSkillsToTags(skills, opts = {}) {
  const tags = {};
  const compiled = [];
  const skipped = [];
  const warnings = [];
  // ★ COR-01 S2（2026-11-30）：显性失败清单。skipped 保持字符串数组以兼容既有测试与调用方；
  //   新增 failures 结构化清单 + 每条 console.warn，杜绝「跳过无感」。
  const failures = [];
  // ★ T-04a：notices 为「设计如此（info）」子集，errors 为「真问题（error）」子集。
  //   failures/skipped 仍保持**全量**（含 error+info），以兼容 phase6 等测试对
  //   `skipped.length=词条总数` 的断言，以及 combat.ts 现有消费方式（只读 skipped/warnings）。
  const notices = [];
  const recordFailure = (key, reason, severity = 'error') => {
    skipped.push(`${key}: ${reason}`);
    failures.push({ key, reason, severity, visible: true });
    if (severity === 'info') notices.push({ key, reason, severity, visible: true });
    if (typeof console !== 'undefined' && console.warn) {
      console.warn(`[configTagBridge] 显性失败 ${key}: ${reason}（severity=${severity}）`);
    }
  };
  const builtinIds = opts.builtinIds instanceof Set ? opts.builtinIds : new Set(opts.builtinIds || []);

  for (const [key, entry] of Object.entries(skills || {})) {
// ★[COR-01] 契约收口锚点：静默跳过块：skipped.push 改为显性失败清单（阶段一核心改造）（细则见 docs/契约篇阶段一执行细则-锚点版-2026-11-30.md）
    if (!entry || typeof entry !== 'object') { recordFailure(key, '非对象条目'); continue; }
    if (!Array.isArray(entry.tree) || !entry.tree.length) {
      // ★ T-04a：基础词条（被 trigger_entry 调度的空树词条）属设计如此，降 info；
      //   须以反向引用图证明，不能把所有空树都当成基础词条。
      if (isTriggerEntryBasis(key, skills)) {
        recordFailure(key, '基础词条（被 trigger_entry 调度），不单独装载为相位词条', 'info');
      } else {
        recordFailure(key, '无六段树');
      }
      continue;
    }
    if (isPlaceholderTree(entry.tree)) { recordFailure(key, '迁移占位树（DO 段全为 value=0 status 占位原子），跳过以防空操作覆盖内置词条'); continue; }
    // ★ 2026-09-23：基础词条（调度用）识别——无 WHEN 段的条目不是「相位触发词条」，而是由
    //   trigger_entry（G10 词条联动）调度的独立效果载体（如 sweep_precise / sweep_area）。
    //   此前会被记成「编译失败（缺少 WHEN 段）」，把正常设计误报为错误；现给出准确归类。
    const hasWhen = entry.tree.some(s => s && s.phase === 'WHEN' && (s.atoms || []).length > 0);
    if (!hasWhen) { recordFailure(key, '基础词条（无 WHEN 段）——由 trigger_entry 调度，不单独装载为相位词条', 'info'); continue; }

    const meta = {
      id: String(key),
      name: entry.name || String(key),
      priority: Number(entry.priority) > 0 ? Number(entry.priority) : 10,
      requires_ownership: true,   // 仅显式装配（equipped_tags）的单位可触发
      owner: 'caster',
      legacy_skill_key: null,     // 刻意不桥接：防与技能链 / R raw handler 双发
    };
    const { tag, errors, warnings: cw } = tagCompiler.compile(adaptTree(entry.tree), meta);
    for (const e of errors || []) warnings.push(`${key}: 编译错误 ${e}`);
    for (const w of cw || []) warnings.push(`${key}: ${w}`);
    if ((errors || []).length) {
      // ★ T-04a：骰子分支调度器（segment_dispatch + 合法 segments + 子条目存在）属设计如此。
      if (isSegmentDispatcher(entry, skills)) {
        recordFailure(key, '骰子分支调度器（无 DO 段，分支由 trigger_entry 调度子词条）', 'info');
      } else {
        recordFailure(key, `编译失败（${errors.join(';')}）`);
      }
      continue;
    }

    if (!tag.trigger.phase || !KNOWN_PHASES.has(tag.trigger.phase)) {
      // 非法/未知触发相位（如迁移残缺数据 timing.trigger 为对象 → '[object Object]'，
      // 或动作型 'active'）→ 不注册：注册只会落入无人读取的垃圾相位键。
      // 相位日后接线时，ensureTagConfigFresh 热装载（10s 节流）会自动拾起。
      // ★ T-04a：主动技能（engine_meta.type=active 且 timing.trigger 为对象）本就不该注册为相位词条。
      if (isActiveSkill(entry)) {
        recordFailure(key, '主动技能（engine_meta.type=active，timing.trigger 为对象），不注册为相位词条', 'info');
      } else {
        recordFailure(key, `触发相位「${String(tag.trigger.phase)}」不在已知 HookChain 相位表，跳过（待相位接线后自动装载）`);
      }
      continue;
    }
    if (builtinIds.has(meta.id)) {
      warnings.push(`${key}: 与内置词条同 id，按「配置优先」将覆盖内置定义`);
    }
    tags[meta.id] = tag;
    compiled.push(meta.id);
  }

  // ★ T-04a：failures 保持全量（legacy 兼容），另提供 notices（设计如此）与 errors（真问题）两个子集。
  const errors = failures.filter(f => f.severity !== 'info');
  return { tags, compiled, skipped, warnings, failures, notices, errors };
}

module.exports = { compileConfigSkillsToTags, isPlaceholderTree, adaptTree, KNOWN_PHASES };
