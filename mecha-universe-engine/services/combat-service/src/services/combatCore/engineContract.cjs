/**
 * engineContract.cjs — 引擎接线契约唯一真相源（2026-12-01）
 * ------------------------------------------------------------------
 * 解决的问题：
 *   编辑器挂点徽章曾在前端硬编码「骰分支内 applies_on 状态 = 断链」，
 *   而引擎侧 status 路由修复后徽章仍在误报；锚点中文名也是前端手写副本。
 *   这类「引擎已改、编辑器未改」的漂移，正是反复人工调试的根源。
 *
 * 本模块把接线判定所需的全部清单集中到战斗核心内，并**从源码/注册表
 * 自动提取**（绝不手写业务白名单）：
 *   - 消费端锚点：从 damagePipe / skillExecutor / buffManager 源码的
 *     getMatchingStatus(..., '<anchor>') 反向提取；
 *   - 可用 Handler：直接读 effectExecutor.handlers 的键；
 *   - 已知相位：直接读 phaseRegistry.KNOWN_PHASES；
 *   - IF 原子映射：直接读 tagCompiler.IF_ATOM_MAP；
 *   - 占位桩词条：按 configTagBridge.isPlaceholderTree 同口径枚举当前配置。
 *
 * 三个消费方共用本模块，确保口径永远一致：
 *   1. services/combat-service/test/effect-wiring.test.cjs（接线探针）
 *   2. backend-gateway GET /combat-glossary/contract（下发给编辑器）
 *   3. 任何未来的加载期校验 / CI 检查
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CORE = __dirname;

/** 消费端源码文件：getMatchingStatus 调用的唯一提取范围 */
const ANCHOR_SOURCE_FILES = Object.freeze([
  'damagePipe.cjs', 'skillExecutor.cjs', 'buffManager.cjs',
]);
const ANCHOR_RE = /getMatchingStatus\([^,]+,\s*[^,]+,\s*'([^']+)'\)/g;

/* ── 契约常量：来自引擎源码语义，不是业务白名单 ─────────────────── */
// tagCompiler.compile 的六段 + _walkPhaseTree 的 ORDER（六段定稿，删除已废弃 WHO）
const DECL_PHASES = Object.freeze(['WHEN', 'IF', 'ROLL']);   // 声明性：引擎明确不做副作用
const EXEC_PHASES = Object.freeze(['DO', 'AFTER', 'COST']);  // 效果性：经 atomRegistry → executeSync
// configTagBridge.adaptTree 注释：A 组时机原子 type 恒为 'trigger'，真实语义在 atom_key；
// _walkPhaseTree：IF 只取 type==='condition'；ROLL 段自身 atoms 不产生副作用。
const DECL_CATEGORIES = Object.freeze(['trigger', 'roll_segment', 'condition']);
/** 效果专属字段：出现在声明段即视为「效果误写进 WHEN/IF/ROLL，会静默丢失」 */
const EFFECT_ONLY_FIELDS = Object.freeze(['applies_on', 'target_stat', 'stat_type', 'modifier']);
/** 锚点中文文案（UI 用，后端统一下发，消除前端手写副本） */
const ANCHOR_LABELS = Object.freeze({
  attack: '攻击',
  attack_debuff_target: '攻击削弱',
  damage_dealt: '输出侧增伤',
  damage_taken: '受伤侧易伤',
  defense: '防御',
  mobility: '机动',
});
/** status 别名分流（与 effectExecutor._resolveHandlerType 同口径） */
const STATUS_ALIASES = Object.freeze({
  applies_on: 'apply_status',
  target_stat: 'modify_stat',
  unresolved: 'status_unresolved',
});
/**
 * 历史遗留「未接线结构键」棘轮（只减不增）。
 * 来源：2026-09-21 离线迁移生成的六段占位树（glossary-skill-config.json）。
 * 这是「已知技术债清单」，与合法锚点白名单语义相反：越小越好。
 */
const LEGACY_STRUCT_KEYS = Object.freeze([
  'roll_segments',        // sweep ROLL 段 atom_key：骰段声明，非点火相位
  'when_both_in_range',   // duel WHEN：决斗「双方均在射程内」条件，非点火相位
  'on_airdrop_received',  // lucky WHEN：与 KNOWN_PHASES.on_airdrop_receive 拼写不一致（历史脏数据）
]);
/** 非字符串 type（对象型 trigger）的历史脏数据棘轮，同样只减不增 */
const LEGACY_NON_STRING_TYPE = 2;

/** 锚点源码提取结果缓存：准静态信息只读一次盘，避免长驻进程每次装载都读源码 */
let _anchorCache = null;

/** 从消费端源码反向提取合法锚点（唯一真相源，禁止手工维护清单） */
function consumedAnchors() {
  if (_anchorCache) return new Set(_anchorCache);
  const set = new Set();
  for (const f of ANCHOR_SOURCE_FILES) {
    const src = fs.readFileSync(path.join(CORE, f), 'utf8');
    for (const m of src.matchAll(ANCHOR_RE)) set.add(m[1]);
  }
  if (!set.size) throw new Error('源码中未提取到任何消费端锚点');
  _anchorCache = set;
  return new Set(set);
}

/* ── T-44：被引擎硬编码消费的词条键（同名双表示判定依据） ─────────── */
// 与 consumedAnchors 同一原则：从源码反向提取，绝不手写 9 键白名单。
// 这些函数都以固定字符串取词条配置，是「运行时权威键」的可验证证据。
const RUNTIME_KEY_SOURCE_FILES = Object.freeze([
  'skillExecutor.cjs', 'reactionHooks.cjs', 'pendingResolvers.cjs',
  'damageModifiers.cjs', 'skillRegistry.cjs',
]);
const RUNTIME_KEY_RE = /(?:getSkillConfig|_getUniversalFields|registerSkill|unitHasSkill)\s*\(\s*(?:[^'")]+,\s*)?['"]([a-z][a-z0-9_]*)['"]/g;
let _skillKeyCache = null;

function consumedSkillKeys() {
  if (_skillKeyCache) return new Set(_skillKeyCache);
  const set = new Set();
  for (const f of RUNTIME_KEY_SOURCE_FILES) {
    let src;
    try { src = fs.readFileSync(path.join(CORE, f), 'utf8'); } catch (_) { continue; }
    for (const m of src.matchAll(RUNTIME_KEY_RE)) set.add(m[1]);
  }
  _skillKeyCache = set;
  return new Set(set);
}

/**
 * 从配置按显示名分组推导「同名双表示」清单。
 * 纯只读推导、纯增量：不写配置、不参与 collectAtoms / validateSkillEffects 口径。
 * authoritativeKey 优先取有源码硬编码消费证据的键，保证结论可复核而非拍脑袋。
 */
function collectDuplicatePairs(skills, runtimeKeys = consumedSkillKeys()) {
  const groups = new Map();
  for (const [key, sk] of Object.entries(skills || {})) {
    const name = (sk && typeof sk.name === 'string' && sk.name.trim()) ? sk.name.trim() : key;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(key);
  }
  const pairs = [];
  for (const [name, keys] of groups) {
    if (keys.length < 2) continue;
    const sorted = keys.slice().sort();
    const evidenced = sorted.filter((k) => runtimeKeys.has(k));
    const authoritativeKey = evidenced[0]
      || sorted.find((k) => !/[\u4e00-\u9fa5]/.test(k))
      || sorted[0];
    pairs.push({
      name,
      keys: sorted,
      authoritativeKey,
      specKeys: sorted.filter((k) => k !== authoritativeKey),
      runtimeEvidence: evidenced,
      evidence: evidenced.length
        ? `引擎源码硬编码消费：${evidenced.join('、')}`
        : '未在引擎源码检出硬编码消费，按非中文键推定（需人工复核）',
      inferred: evidenced.length === 0,
    });
  }
  return pairs.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

/** 仅供测试/配置热更新后强制失效，生产路径不调用 */
function clearContractCache() { _anchorCache = null; _skillKeyCache = null; }

/** 与 configTagBridge.isPlaceholderAtom 同构 */
function isPlaceholderAtom(a) {
  return !!(a && a.type === 'status' && !a.preset
    && Number(a.value) === 0 && !(Number(a.duration) > 0));
}
/** 与 configTagBridge.isPlaceholderTree 同构：DO 段全为占位原子 → 迁移占位桩 */
function isPlaceholderTree(tree) {
  const doSeg = Array.isArray(tree) ? tree.find((s) => s && s.phase === 'DO') : null;
  const atoms = (doSeg && doSeg.atoms) || [];
  return atoms.length > 0 && atoms.every(isPlaceholderAtom);
}

/** 契约指纹：清单变化时前端可感知（用于显示/缓存失效） */
function fingerprint(c) {
  const payload = JSON.stringify({
    anchors: c.anchors,
    handlers: c.handlers,
    knownPhases: c.knownPhases,
    ifAtomKeys: c.ifAtomKeys,
    placeholderTrees: c.placeholderTrees,
  });
  return crypto.createHash('sha1').update(payload).digest('hex').slice(0, 12);
}

/**
 * 构建完整契约清单。
 * 注意：configLoader.getGlossaryConfig() 会输出大量防御校验告警（与 T-07 同源），
 * 此处静音收集并只回传数量，避免污染网关日志。
 */
function buildContract() {
  const effectExecutor = require('./effectExecutor.cjs');
  const { KNOWN_PHASES } = require('./phaseRegistry.cjs');
  const { IF_ATOM_MAP } = require('./tagCompiler.cjs');
  const configLoader = require('./configLoader.cjs');

  const _warn = console.warn;
  let loadWarnings = 0;
  console.warn = () => { loadWarnings += 1; };
  let skills = {};
  try {
    skills = (configLoader.getGlossaryConfig() || {}).skills || {};
  } finally {
    console.warn = _warn;
  }

  const placeholders = Object.entries(skills)
    .filter(([, sk]) => isPlaceholderTree(sk && sk.tree))
    .map(([key]) => key)
    .sort();

  // ★ T-44：同名双表示清单。纯增量派生字段，不参与 fingerprint(5 项) 计算，
  //   也不触碰 collectAtoms / validateSkillEffects，保证契约指纹与加载期拒绝清单零漂移。
  const duplicatePairs = collectDuplicatePairs(skills, consumedSkillKeys());

  const contract = {
    source: 'services/combat-service/src/services/combatCore',
    anchorSourceFiles: [...ANCHOR_SOURCE_FILES],
    anchors: [...consumedAnchors()].sort(),
    anchorLabels: { ...ANCHOR_LABELS },
    handlers: Object.keys(effectExecutor.handlers).sort(),
    knownPhases: [...KNOWN_PHASES].sort(),
    ifAtomKeys: Object.keys(IF_ATOM_MAP).sort(),
    declPhases: [...DECL_PHASES],
    execPhases: [...EXEC_PHASES],
    declCategories: [...DECL_CATEGORIES],
    effectOnlyFields: [...EFFECT_ONLY_FIELDS],
    statusAliases: { ...STATUS_ALIASES },
    placeholderTrees: placeholders,
    legacyStructKeys: [...LEGACY_STRUCT_KEYS],
    legacyNonStringType: LEGACY_NON_STRING_TYPE,
    skillCount: Object.keys(skills).length,
    duplicatePairs,
    loadWarnings,
  };
  contract.fingerprint = fingerprint(contract);
  return contract;
}

/* ── 加载期效果契约校验（与接线探针共用同一套原子分类） ─────────── */
// 延迟 require：effectExecutor / atomRegistry 会反向依赖 configLoader，
// 顶层直接 require 会成环。此处只在调用时加载，那时 configLoader 已完整导出。
let _effectExecutorRef = null;
let _atomRegistryRef = null;
function getEffectExecutor() {
  if (!_effectExecutorRef) _effectExecutorRef = require('./effectExecutor.cjs');
  return _effectExecutorRef;
}
function getAtomRegistry() {
  if (!_atomRegistryRef) _atomRegistryRef = require('./atomRegistry.cjs');
  return _atomRegistryRef;
}

/**
 * 按引擎真实执行口径把全库原子分成三类：
 *   EXEC        执行链效果（会进入 effectExecutor.executeSync）
 *   STRUCT      结构声明原子（tree 的 WHEN/IF/ROLL，引擎不做副作用）
 *   PLACEHOLDER 被装载桥明确跳过的迁移占位桩
 * 接线探针与加载期校验器共用本函数，杜绝两套分类逻辑漂移。
 */
function collectAtoms(skills) {
  const atomRegistry = getAtomRegistry();
  const declaration = new Set(DECL_PHASES);
  const execution = new Set(EXEC_PHASES);
  const EXEC = [], STRUCT = [], PLACEHOLDER = [], skipped = [];

  const pushExec = (key, where, e, fromTree) => {
    if (!e || typeof e !== 'object') return;
    if (typeof e.type !== 'string') { skipped.push({ key, where }); return; }
    // DO/AFTER/COST 原子先经 atomRegistry 翻译（与 _walkPhaseTree.runAtoms 同口径）
    const resolved = fromTree ? ((atomRegistry.resolveAll([e]) || [])[0] || e) : e;
    EXEC.push({ key, where, e: resolved });
  };
  const pushStruct = (key, phase, atom, badPhase) => {
    if (!atom || typeof atom !== 'object') return;
    if (typeof atom.type !== 'string') { skipped.push({ key, where: `tree.${phase}` }); return; }
    // 与 tagCompiler.atomType / configTagBridge.adaptTree 同口径：atom_key 优先于 type
    const raw = atom.atom_key || atom.key || atom.type;
    STRUCT.push({ key, phase, atom, sem: typeof raw === 'string' ? raw : String(raw), badPhase: !!badPhase });
  };

  for (const [key, sk] of Object.entries(skills || {})) {
    (sk.effects || []).forEach((e) => pushExec(key, 'effects', e, false));
    for (const s of ((sk.roll || {}).segments || [])) {
      (s.effects || []).forEach((e) => pushExec(key, 'roll.segments', e, false));
      for (const sl of (s.subLanes || [])) (sl.atoms || []).forEach((e) => pushExec(key, 'roll.subLanes', e, false));
    }
    const tree = Array.isArray(sk.tree) ? sk.tree : [];
    const isStub = isPlaceholderTree(tree);
    for (const n of tree) {
      if (!n || typeof n !== 'object') continue;
      const phase = n.phase;
      // v2 兼容：_collectEntryEffects 读 seg.effects（不是 seg.atoms）
      (n.effects || []).forEach((e) => pushExec(key, `tree.${phase}.effects`, e, false));
      const atoms = n.atoms || [];
      if (declaration.has(phase)) {
        atoms.forEach((a) => pushStruct(key, phase, a, false));
      } else if (execution.has(phase)) {
        if (isStub) atoms.forEach((a) => PLACEHOLDER.push({ key, phase, type: a && a.type }));
        else atoms.forEach((a) => pushExec(key, `tree.${phase}`, a, true));
      } else {
        // 未知相位：绝不静默，交给校验器/探针报警
        atoms.forEach((a) => pushStruct(key, phase || '?', a, true));
      }
    }
  }
  return { EXEC, STRUCT, PLACEHOLDER, skipped };
}

/**
 * 加载期效果契约校验。拒绝三类写法：
 *   ① 效果经别名分流后无真实处理器（含 status 既无 applies_on 又无 target_stat）；
 *   ② applies_on 锚点不在消费端清单（配置写了、公式没读）；
 *   ③ 效果字段误写进声明段 / 未知相位（会被引擎静默跳过）。
 *
 * 返回 { available, violations, checked }。
 * available=false 表示契约源不可用（读盘失败等环境问题），调用方必须**跳过拒绝**、
 * 仅登记告警，绝不把环境抖动变成「整库配置不可用」。
 */
function validateSkillEffects(skills) {
  let anchors, effectExecutor;
  try {
    anchors = consumedAnchors();
    effectExecutor = getEffectExecutor();
  } catch (e) {
    return { available: false, reason: e.message, violations: [], checked: 0 };
  }
  const { EXEC, STRUCT } = collectAtoms(skills);
  const violations = [];
  const handlers = effectExecutor.handlers;
  const routeOf = (e) => {
    const { type, ...params } = e;
    return effectExecutor._resolveHandlerType(type, params).handlerType;
  };

  for (const { key, where, e } of EXEC) {
    if (typeof e.type !== 'string') continue;
    const handlerType = routeOf(e);
    if (!Object.prototype.hasOwnProperty.call(handlers, handlerType)) {
      violations.push({ key, where, type: e.type, reason: `路由「${handlerType}」无处理器（未知效果写法）` });
      continue;
    }
    if ((e.type === 'status' || e.type === 'apply_status') && e.applies_on && !anchors.has(e.applies_on)) {
      violations.push({ key, where, type: e.type, reason: `锚点「${e.applies_on}」无消费端（引擎契约清单未收录）` });
    }
  }
  for (const { key, phase, atom, badPhase } of STRUCT) {
    if (badPhase) {
      violations.push({ key, where: `tree.${phase}`, type: String(atom.type), reason: `未知相位「${phase}」，引擎会静默跳过` });
    }
    for (const f of EFFECT_ONLY_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(atom, f)) {
        violations.push({ key, where: `tree.${phase}`, type: String(atom.type), reason: `声明段携带效果字段「${f}」，会被静默丢弃` });
        break;
      }
    }
  }
  return { available: true, violations, checked: EXEC.length + STRUCT.length };
}

module.exports = {
  buildContract,
  consumedAnchors,
  clearContractCache,
  collectAtoms,
  validateSkillEffects,
  consumedSkillKeys,
  collectDuplicatePairs,
  isPlaceholderAtom,
  isPlaceholderTree,
  ANCHOR_SOURCE_FILES,
  DECL_PHASES,
  EXEC_PHASES,
  DECL_CATEGORIES,
  EFFECT_ONLY_FIELDS,
  ANCHOR_LABELS,
  STATUS_ALIASES,
  LEGACY_STRUCT_KEYS,
  LEGACY_NON_STRING_TYPE,
};
