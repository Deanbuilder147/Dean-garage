/**
 * @mecha/shared-kernel — 大一统规则母体共享内核
 *
 * Phase 29-X 最高图腾令：全量重做 Monorepo 大一统规则母体引擎
 * 本模块为所有子包提供统一的枚举、类型与工具函数。
 *
 * @module @mecha/shared-kernel
 */

// 词元枚举（语法树基础积木）
export {
  LexicalToken,
  SyntaxTag,
  DamageType,
  BattlePhase,
  RoomStatus,
  PermissionLevel,
  UserRole,
  GenerationStatus,
  HexDirection,
  ErrorCode,
  ReviewStatus,
} from './tokens.js';

export type { LexicalTokenValue } from './tokens.js';

// Phase 29-P2: 定状补句式结构
export type {
  Qualifier,
  Adverbial,
  Complement,
  OrderClause,
  OrderClauseError,
} from './tokens.js';

// 通用类型
export type {
  HexCoord,
  PixelCoord,
  EntityId,
  ISODateTime,
  UserProfile,
  AuthPayload,
  LoginRequest,
  RegisterRequest,
  AuthResponse,
  UnitStats,
  UnitSkill,
  EntityMatrix,
  TerrainCell,
  BattlefieldMap,
  RoomPlayer,
  RoomSettings,
  Room,
  CreateRoomRequest,
  JoinRoomRequest,
  BattleUnit,
  RoyroyState,
  StatusEffect,
  BattleState,
  BattleLogEntry,
  SkillASTNode,
  SkillExecutionContext,
  SkillExecutionResult,
  WatchEvent,
} from './types.js';

// Phase 30-HexTruth: 六边形网格数学真相源（全栈唯一物理真相源）
export {
  hexDistance,
  hexDistanceCoord,
  getNeighbors,
  getHexesInRange,
  getHexKey,
  isTargetInRange,
  isTargetInRangeCoord,
  DEFAULT_RANGE_BY_CATEGORY,
  DEFAULT_MIN_RANGE_BY_CATEGORY,
  SKILL_LAYERS,
  SKILL_CATEGORY_FALLBACK,
  SKILL_LAYER_LABELS,
  resolveSkillCategory,
  getSkillRangeFields,
  type SkillRangeFields,
  computeAOECells,
  assertRectSize,
  enumerateRectOffsets,
  type AoeShape,
  rotateShadowEast,
} from './hexMath.js';

// ★ M48：词条射程字段落库消毒（废止绝对字段 + 转译 + 地雷体检）。
//   放在核心里是因为它和 getSkillRangeFields 是同一套口径的两端：
//   一个负责「读出来算什么」，一个负责「存进去写什么」，分开就会出现这次的地雷（显示 6、存成 9）。
export {
  sanitizeSkillRangeFields,
  DEPRECATED_ABSOLUTE_RANGE_FIELDS,
  type RangeSanitizeReport,
} from './skillRange.js';

// Phase 33-Contract: 强契约（Zod 运行时校验 + 统一诊断通道）
export * from './contracts/index.js';

// Phase A: 词表与契约统一 —— 战斗词条枚举唯一真相源
export * from './enums.js';

// U2/M4（2026-09-20）：词条条件「字段契约」唯一真相源（CI 断言 + 编辑器徽标共用）
export {
  CHECK_FIELD_MAP,
  getCheckFieldInfo,
  isCheckExpectMet,
  hasResolver,
  type CheckFieldInfo,
  type CheckSource,
} from './tagVocabulary.js';

// M6（2026-09-19）：ROLL 分支「取代式」保存期防呆校验（前后端唯一真相源）
export {
  lintRollReplacement,
  lintSkillReal,
  lintSkillCrystal,
  type LintIssue,
  type LintResult,
  type RollLintInput,
} from './skillLint.js';

// S1 / D9：规则数值配置层（默认值 = 现行行为值；运行时覆盖 / 读取 / 重置）
export {
  DEFAULT_RULES,
  RULES_KEY_LIST,
  getRules,
  getRule,
  overrideRules,
  resetRules,
  type RulesConfig,
  type RulesKey,
  type AIDifficultyTier,
} from './rulesConfig.js';

// S1 / D1：五个判定纯函数统一封装（射程派生 / 形状枚举 / 方向解析 / 目标过滤 / 命中集合）
// 注：AoeShape / SkillRangeFields / HexCoord 已在上方从 hexMath / types 导出，此处不重复导出。
export {
  deriveRangeFields,
  parseDirection,
  rotateShadowForDirection,
  enumerateShapeCells,
  filterTargets,
  computeHitCells,
  resolveSkillShape,
  enumerateSkillHitCells,
  type SkillShapeConfig,
  type ResolvedSkillShape,
  type SkillLike,
  type CasterContext,
  type RangeFields,
  type DirectionInfo,
  type TargetFilter,
  type CombatUnit,
  type ShapeEnumOptions,
  type FilterOptions,
  type HitCellsInput,
  type HitResult,
} from './combatQuery.js';
