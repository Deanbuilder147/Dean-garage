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

/** 从消费端源码反向提取合法锚点（唯一真相源，禁止手工维护清单） */
function consumedAnchors() {
  const set = new Set();
  for (const f of ANCHOR_SOURCE_FILES) {
    const src = fs.readFileSync(path.join(CORE, f), 'utf8');
    for (const m of src.matchAll(ANCHOR_RE)) set.add(m[1]);
  }
  return set;
}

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
    loadWarnings,
  };
  contract.fingerprint = fingerprint(contract);
  return contract;
}

module.exports = {
  buildContract,
  consumedAnchors,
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
