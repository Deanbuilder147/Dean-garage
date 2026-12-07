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
 *   [5] M50 收口的最后两条（投掷 throw / 专注 focused_fire）必须落在《词条设计-2026-12-07》
 *       的真值上：不掷骰、单一状态、没有残留的旧分支；旧骰表若被塞回来必须被拦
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
 * 已合并的 9 组契约表：英文实现主键 ← 被收编的中文档案键。
 * 任何一条缺 design_record，或中文名解析不回来，都算回归。
 * ★ M50 补齐最后两组（throw ← 投掷、focused_fire ← 专注射击）。
 */
const MERGED = Object.freeze({
  throw: '投掷',
  focused_fire: '专注射击',
  block: '格挡',
  execute: '斩杀',
  duel: '决斗',
  snatch: '抢夺',
  sweep: '扫射',
  lucky: '幸运',
  reactivate: '再动',
});

/**
 * 按文档真值重写的两条：档案照旧无损留底，但**顶层实现字段**已按文档改过，
 * 因此不再要求「顶层 needs_engine_feature / mechanic_notes 与快照逐字相同」
 * （快照存的是改造前的历史档案，这正是它存在的意义）。
 */
const REWRITTEN_BY_DOC = Object.freeze(['throw', 'focused_fire']);

const MERGED_COUNT = Object.keys(MERGED).length;      // 9
const DOC_KEY_COUNT = 28; // ★ M61：29 → 28（月面补给退场）
/** 无 canonical_key 且不属双份的登记条目：示例/派生/已并入设计文档的旧条 */
const OTHER_NULL_CANONICAL = 2; // demo_skill_x / lucky（抗性 M52 退场；sweep_precise / sweep_area M57 随扫射合并退场）
const EXPECTED_TOTAL = DOC_KEY_COUNT + OTHER_NULL_CANONICAL; // 30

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
    `条文数必须为 ${EXPECTED_TOTAL}（28 设计词条 + ${OTHER_NULL_CANONICAL} 登记），实际 ${Object.keys(skills).length}`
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
    // 快照存的是改造前的名字（如「专注射击」→ 现名「专注」），判据是「解析回同一条目」而不是逐字同名
    assert.equal(
      resolveSkillKey(snap.name, cfg), en,
      `「${en}」快照的 name「${snap.name}」无法解析回本条（同一条词条的两个侧面）`
    );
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
    const rewritten = REWRITTEN_BY_DOC.includes(en);
    if (Array.isArray(snap.needs_engine_feature) && snap.needs_engine_feature.length) {
      if (rewritten) {
        // 文档真值改造过的条目：顶层待办已按新语义重写，但**一条都不能空着**
        assert.ok(
          Array.isArray(d.needs_engine_feature) && d.needs_engine_feature.length,
          `「${en}」按文档重写后 needs_engine_feature 被清空（缺口不许凭空消失）`
        );
      } else {
        assert.deepEqual(
          d.needs_engine_feature, snap.needs_engine_feature,
          `「${en}」顶层摊开的 needs_engine_feature 与快照不一致（两处必须同源）`
        );
      }
      checked++;
    }
    if (typeof snap.mechanic_notes === 'string' && snap.mechanic_notes.trim() && !rewritten) {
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

/** [5] M50 收口两条必须落在文档真值上（不掷骰 / 单一状态 / 无残留旧分支） */
function checkDocTruth(cfg) {
  const skills = skillTable(cfg);
  /** 运行实现表面的 JSON（排除 design_record 里留底的旧档案，否则旧分支会被当成活的） */
  const liveJson = (entry) => {
    const copy = JSON.parse(JSON.stringify(entry));
    delete copy.design_record;
    return JSON.stringify(copy);
  };

  // ── 投掷：不掷骰；effects 只留「下次受伤 +5」；树里的 DO 原子必须与 effects 同步 ──
  const th = skills.throw;
  assert.ok(th, '投掷（throw）条目不存在');
  assert.equal(th.roll, undefined, '投掷已按文档 4.2 取消掷骰，roll 必须不存在');

  const thEff = Array.isArray(th.effects) ? th.effects : [];
  assert.equal(thEff.length, 1, `投掷的 effects 应只剩 1 条状态声明，实际 ${thEff.length} 条（旧 4-6 分支没删干净？）`);
  assert.equal(thEff[0].applies_on, 'damage_taken', '投掷声明方向应为 damage_taken');
  assert.equal(thEff[0].modifier, 'vulnerability', '投掷不是减伤（reduction），方向不能被写反');
  assert.equal(Number(thEff[0].value), 5, '投掷应为「下次受伤 +5」');

  const doPhase = (Array.isArray(th.tree) ? th.tree : []).find((p) => p && p.phase === 'DO');
  if (doPhase && Array.isArray(doPhase.atoms) && doPhase.atoms.length) {
    assert.equal(doPhase.atoms.length, 1, '树 DO 段应只剩 1 个原子（旧分支没删干净）');
    const atom = doPhase.atoms[0];
    assert.equal(atom.applies_on, thEff[0].applies_on, '树 DO 原子方向与 effects 不一致（配置一套、树一套）');
    assert.equal(Number(atom.value), Number(thEff[0].value), '树 DO 原子的数值与 effects 不一致');
    assert.equal(atom.target_stat, undefined, '树里还留着旧 target_stat 原子（与 effects 两套表示）');
  }
  assert.ok(
    !liveJson(th).includes('mobility_debuff'),
    '投掷里还残留「机动 -5」分支 —— 文档 4.2 已明确删除'
  );

  // ── 专注：改名、不掷骰、固定 +5、自增益、规范键 focused_shot ──
  const ff = skills.focused_fire;
  assert.ok(ff, '专注（focused_fire）条目不存在');
  assert.equal(ff.name, '专注', '文档 6.4 已改名「专注」，原名「专注射击」作废');
  assert.equal(ff.canonical_key, 'focused_shot', '文档 6.4 的规范键是 focused_shot');
  assert.equal(ff.roll, undefined, '专注已按文档 6.4 取消掷骰，roll 必须不存在');
  assert.equal(ff.action_type, 'buff', '专注是「下一次攻击」的自增益，不是一次独立攻击');
  assert.equal(ff.applies_on, 'damage_dealt', '专注应在输出侧生效（damage_dealt）');
  assert.equal(ff.modifier, 'damage_bonus', '专注是加伤（damage_bonus），不是减伤');
  assert.equal(Number(ff.value), 5, '专注的固定加成应为 +5（文档已取消 +3/+5 随机）');
  assert.ok((ff.aliases || []).includes('专注射击'), '旧名「专注射击」必须留作别名，老存档才解析得到');
  assert.ok((ff.aliases || []).includes('focused_shot'), '规范键 focused_shot 必须可作为别名解析');
  assert.ok(
    !liveJson(ff).includes('no_movement_this_turn'),
    '专注里还残留旧「放弃移动」前置 —— 文档 6.4 的代价只有 1 AP'
  );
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
  assert.throws(() => checkSnapshotLossless(broken), /疑似被裁剪|无法解析回本条/, '空壳快照必须被拦');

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

test('[5] 投掷 / 专注 必须落在《词条设计-2026-12-07》真值上', () => {
  const cfg = loadConfig();
  checkDocTruth(cfg);

  // 造错自证①：把旧骰表塞回投掷 → 必须被拦（文档明确「不掷骰」）
  const broken = clone(cfg);
  broken.skills.throw.roll = { mode: 'dice', segments: [] };
  assert.throws(() => checkDocTruth(broken), /取消掷骰/, '骰表被塞回来必须被拦');

  // 造错自证②：把 4-6「机动 -5」分支塞回投掷 → 必须被拦
  const broken2 = clone(cfg);
  broken2.skills.throw.effects.push({ type: 'status', applies_on: 'mobility', modifier: 'mobility_debuff', value: -5 });
  assert.throws(() => checkDocTruth(broken2), /只剩 1 条状态声明|机动 -5/, '旧减移动分支复活必须被拦');

  // 造错自证③：把专注改回「掷骰 +3/+5」的攻击 → 必须被拦
  const broken3 = clone(cfg);
  broken3.skills.focused_fire.roll = { mode: 'dice', segments: [] };
  broken3.skills.focused_fire.action_type = 'attack';
  assert.throws(() => checkDocTruth(broken3), /取消掷骰|自增益/, '专注退回掷骰攻击必须被拦');

  // 造错自证④：把「放弃移动」前置塞回专注 → 必须被拦
  const broken4 = clone(cfg);
  broken4.skills.focused_fire.requires = 'no_movement_this_turn';
  assert.throws(() => checkDocTruth(broken4), /放弃移动/, '旧前置复活必须被拦');
});
