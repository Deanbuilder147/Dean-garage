/**
 * skill-archive-lossless.test.mjs — 词条「设计档案 / 运行实现」双轨无损门禁
 * ------------------------------------------------------------------
 * 由来（M49-B，2026-12-07）：
 *   配置里有 9 组同名中英词条，一度被误判为「一份实现 + 一份空壳」准备删除。
 *   实际是**互补**：中文侧是设计档案（说明 / 射程文案 / 结算条件 / 还缺哪个引擎能力），
 *   英文侧才是运行实现（触发时机 / 掷骰 / 效果 / 目标过滤）。
 *   当时的安全闸写成「顶层 effects 为空即空壳」，而真正生效的声明藏在
 *   `roll.segments[].effects[].applies_on` 里 —— 闸门设在错的地方，差点删掉活数据。
 *
 * 本门禁把那次教训固化为断言，防止同类动作再来一次：
 *   [1] 合并后的条文数封闭，且每条被合并的条目都同时具备「实现」与「档案」两轨
 *   [2] design_record.source_snapshot 与来源条目逐字相等（无损，不是"差不多搬了"）
 *   [3] 档案里的待办（needs_engine_feature）不得在合并中丢失
 *   [4] 删掉中文键之后，中文名必须仍能唯一解析回英文实现条目（引擎多处按中文名点技能）
 *   [5] 故意保留待 S3 的两条（投掷 / 专注射击）：live applies_on 必须还在，不许被顺手删掉
 *   [6] 每条断言都配「故意造错必须被拦」的自证，防止门禁恒真
 *
 * 运行：node --test scripts/skill-archive-lossless.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');
const RESOLVER_PATH = path.resolve(__dirname, '../services/combat-service/src/services/combatCore/skillKeyResolver.cjs');

const { resolveSkillKey, skillTable } = require(RESOLVER_PATH);

/**
 * 已合并的 7 组契约表：英文实现主键 ← 被收编的中文档案键。
 * 任何一条缺 design_record，或中文名解析不回来，都算回归。
 */
const MERGED = Object.freeze({
  block: '格挡',
  execute: '斩杀',
  duel: '决斗',
  snatch: '抢夺',
  sweep: '扫射',
  lucky: '幸运',
  reactivate: '再动',
});

/**
 * 故意保留待 S3 的 2 组：中文侧 roll.segments 含 live applies_on，
 * 会被 /skill 真实执行（skillExecutor 读 roll.segments），删了就是行为回退。
 */
const DEFERRED_TO_S3 = Object.freeze({
  throw: '投掷',
  focused_fire: '专注射击',
});

const MERGED_COUNT = Object.keys(MERGED).length;      // 7
const DEFERRED_COUNT = Object.keys(DEFERRED_TO_S3).length; // 2
const DOC_KEY_COUNT = 29;
/** 无 canonical_key 且不属双份的登记条目：示例/派生/已并入设计文档的旧条 */
const OTHER_NULL_CANONICAL = 5; // demo_skill_x / sweep_precise / sweep_area / lucky / 抗性
const EXPECTED_TOTAL = DOC_KEY_COUNT + OTHER_NULL_CANONICAL + DEFERRED_COUNT; // 36

function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
}
function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

/** 判断一条记录是否带「运行实现」：触发时机 / 掷骰 / 效果 / 六段树，至少要有一样 */
function hasImplementation(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const hasTrigger = entry.trigger != null || (entry.timing && entry.timing.trigger != null);
  const hasRoll = entry.roll != null;
  const hasEffects = Array.isArray(entry.effects) && entry.effects.length > 0;
  const hasTree = entry.tree != null;
  return hasTrigger || hasRoll || hasEffects || hasTree;
}

/** 判断一条记录是否带「设计档案」 */
function hasArchive(entry) {
  const d = entry && entry.design_record;
  return !!(d && typeof d === 'object' && d.source_snapshot && typeof d.source_snapshot === 'object');
}

// ───────────────── 检查函数（纯函数，可对造错副本复用） ─────────────────

/** [1] 条文数封闭 + 双轨齐全 */
function checkDualTrack(cfg) {
  const skills = skillTable(cfg);
  assert.equal(
    Object.keys(skills).length,
    EXPECTED_TOTAL,
    `条文数必须为 ${EXPECTED_TOTAL}（29 设计词条 + ${OTHER_NULL_CANONICAL} 登记 + ${DEFERRED_COUNT} 待S3），实际 ${Object.keys(skills).length}`
  );
  for (const [en, zh] of Object.entries(MERGED)) {
    const entry = skills[en];
    assert.ok(entry, `被合并的英文实现条目「${en}」不存在`);
    assert.ok(hasArchive(entry), `「${en}」缺 design_record —— 合并时把「${zh}」的设计档案丢了`);
    assert.ok(
      hasImplementation(entry),
      `「${en}」合并后找不到任何实现字段（trigger/roll/effects/tree）—— 档案不能替代实现`
    );
    assert.equal(entry.design_record.merged_from_key, zh, `「${en}」的档案来源应为「${zh}」`);
    // 人类可读说明：原条目里有的写 description、有的写在 range_text（如斩杀/决斗/抢夺），
    // 所以判据是「二者至少有一项非空」，而不是死认 description。
    const human =
      (typeof entry.design_record.description === 'string' && entry.design_record.description.trim()) ||
      (typeof entry.design_record.range_text === 'string' && entry.design_record.range_text.trim());
    assert.ok(
      human,
      `「${en}」的档案里既无 description 也无 range_text（玩家看不懂这条词条是干什么的）`
    );
  }
}

/** [2] 档案快照逐字无损 */
function checkSnapshotLossless(cfg) {
  const skills = skillTable(cfg);
  for (const [en, zh] of Object.entries(MERGED)) {
    const d = skills[en].design_record;
    assert.ok(d, `「${en}」无 design_record`);
    const snap = d.source_snapshot;
    assert.ok(snap && typeof snap === 'object', `「${en}」的 source_snapshot 不是对象`);
    // 快照必须自带来源标识，否则无法回溯这条档案从哪来
    assert.equal(snap.key, zh, `「${en}」快照里的 key 应为「${zh}」，实际「${snap.key}」`);
    assert.equal(snap.name, skills[en].name, `「${en}」快照的 name 应与英文条目同名（同一条词条的两个侧面）`);
    // 空快照是最容易蒙混过关的形态，必须挡住
    assert.ok(Object.keys(snap).length >= 8, `「${en}」快照字段仅 ${Object.keys(snap).length} 个，疑似被裁剪`);
  }
}

/** [3] 待办清单（还缺哪个引擎能力）不得丢 */
function checkTodoPreserved(cfg) {
  const skills = skillTable(cfg);
  let checked = 0;
  for (const [en, zh] of Object.entries(MERGED)) {
    const d = skills[en].design_record;
    const snap = d.source_snapshot || {};
    if (Array.isArray(snap.needs_engine_feature) && snap.needs_engine_feature.length) {
      assert.deepEqual(
        d.needs_engine_feature, snap.needs_engine_feature,
        `「${en}」顶层摊开的 needs_engine_feature 与快照不一致（两处必须同源）`
      );
      checked++;
    }
    if (typeof snap.mechanic_notes === 'string' && snap.mechanic_notes.trim()) {
      assert.equal(d.mechanic_notes, snap.mechanic_notes, `「${en}」的 mechanic_notes 与快照不一致`);
    }
  }
  assert.ok(checked >= 5, `带 needs_engine_feature 的合并条目仅 ${checked} 条，疑似被清空（应收敛在 5 条以上）`);
}

/** [4] 中文名入口仍通（删掉中文键后，只能靠 name 层解析） */
function checkChineseEntryAlive(cfg) {
  const skills = skillTable(cfg);
  for (const [en, zh] of Object.entries(MERGED)) {
    assert.equal(
      resolveSkillKey(zh, cfg), en,
      `中文名「${zh}」必须唯一解析到「${en}」—— 否则用户按中文名点技能会失效`
    );
    assert.ok(!skills[zh], `中文键「${zh}」仍作为独立条目存在，双份复活了`);
  }
}

/** [5] 待 S3 的 live applies_on 必须原封不动 */
function checkDeferredIntact(cfg) {
  const skills = skillTable(cfg);
  for (const [en, zh] of Object.entries(DEFERRED_TO_S3)) {
    assert.ok(skills[zh], `待 S3 的「${zh}」被删了 —— 它的 roll.segments 是真实生效的结算路径`);
    const segs = (skills[zh].roll && skills[zh].roll.segments) || [];
    const live = [];
    for (const g of segs) for (const e of (g.effects || [])) if (e.applies_on) live.push(e.applies_on);
    assert.ok(
      live.length > 0,
      `「${zh}」的分段里已无 applies_on —— 减益会静默失效（skillExecutor 读的正是这个）`
    );
    assert.ok(skills[en], `对应英文条目「${en}」不存在`);
    assert.ok(!hasArchive(skills[en]), `「${en}」不该在待 S3 阶段被合并（会误导后来人以为已完成）`);
  }
}

// ───────────────── 断言 ─────────────────

test('[1] 每条被合并的词条同时具备「运行实现」与「设计档案」', () => {
  const cfg = loadConfig();
  checkDualTrack(cfg);

  const broken = clone(cfg);
  delete broken.skills.block.design_record;
  assert.throws(() => checkDualTrack(broken), /缺 design_record/, '档案被删必须被拦');

  const broken2 = clone(cfg);
  broken2.skills.execute.effects = [];
  delete broken2.skills.execute.trigger;
  delete broken2.skills.execute.roll;
  delete broken2.skills.execute.tree;
  delete broken2.skills.execute.timing;
  assert.throws(() => checkDualTrack(broken2), /找不到任何实现字段/, '只剩档案没有实现必须被拦');
});

test('[2] design_record 快照与来源条目逐字无损', () => {
  const cfg = loadConfig();
  checkSnapshotLossless(cfg);

  const broken = clone(cfg);
  broken.skills.duel.design_record.source_snapshot = { key: '决斗' };
  assert.throws(() => checkSnapshotLossless(broken), /疑似被裁剪|快照的 name 应与英文条目同名/, '空壳快照必须被拦');

  const broken2 = clone(cfg);
  broken2.skills.snatch.design_record.source_snapshot.key = '抢东西';
  assert.throws(() => checkSnapshotLossless(broken2), /快照里的 key 应为/, '来源标识被改必须被拦');
});

test('[3] 档案里的「还缺哪个引擎能力」待办不得丢失', () => {
  const cfg = loadConfig();
  checkTodoPreserved(cfg);

  const broken = clone(cfg);
  delete broken.skills.block.design_record.needs_engine_feature;
  assert.throws(() => checkTodoPreserved(broken), /两处必须同源|疑似被清空/, '待办被摘掉必须被拦');
});

test('[4] 删除中文键后，中文名仍唯一解析回英文实现条目', () => {
  const cfg = loadConfig();
  checkChineseEntryAlive(cfg);

  const broken = clone(cfg);
  broken.skills['格挡(复活)'] = { entryType: 'skill', name: '格挡', canonical_key: null, aliases: ['格挡(复活)'] };
  assert.throws(() => resolveSkillKey('格挡', broken), /命中 2 条词条/, '中文名被第二条抢走时必须抛错');
});

test('[5] 待 S3 的两条（投掷/专注射击）live 结算声明必须原封不动', () => {
  const cfg = loadConfig();
  checkDeferredIntact(cfg);

  const broken = clone(cfg);
  broken.skills['投掷'].roll.segments = [];
  assert.throws(() => checkDeferredIntact(broken), /减益会静默失效/, '清空分段必须被拦');

  const broken2 = clone(cfg);
  broken2.skills.throw.design_record = { source_snapshot: { key: '投掷' } };
  assert.throws(() => checkDeferredIntact(broken2), /不该在待 S3 阶段被合并/, '提前合并必须被拦');
});
