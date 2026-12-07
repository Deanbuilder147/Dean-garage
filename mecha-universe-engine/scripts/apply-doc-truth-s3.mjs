#!/usr/bin/env node
/**
 * apply-doc-truth-s3.mjs — 投掷 / 专注 按《词条设计-2026-12-07》改造并合并双份（M50）
 * ------------------------------------------------------------------
 * 用户裁决：「统一按照文档为准，不要再问」。
 *
 * 文档依据（逐字抄录，改动全部对齐这两段）：
 *
 *   《词条设计-2026-12-07》4.2 投掷 `throw`
 *     触发时机 | 战术行动 · 攻击声明
 *     条件门槛 | 无
 *     掷骰判定 | **不掷骰**（删除原分支）
 *     效果执行 | 对命中区域内敌我双方均摊伤害、**不做机动值判定**；
 *                且所有被命中的目标**下次受到的伤害 +5**
 *     后效    | 每个命中目标各挂一层「下次受伤 +5」，用后即消
 *     代价    | 无
 *     附注    | 保留了原表 1-3 分支里「下次受伤 +5」，删掉了 4-6 分支「移动值 -5」；
 *               「下次受伤 +5」对友军同样生效；落点覆盖半径由 2 收到 1（六角 7 格）
 *
 *   《词条设计-2026-12-07》6.4 专注 `focused_shot`（旧配置写 focused_fire）
 *     触发时机 | 攻击声明时
 *     条件门槛 | 使用远程武器
 *     掷骰判定 | 不掷骰（取消掷骰分支）
 *     效果执行 | **下个攻击射程 +1、伤害 +5**
 *     后效    | 仅作用于下一次攻击，用后消除
 *     代价    | **1 AP**
 *     附注    | **改名「专注」**，原名「专注射击」既长又与「狙击」容易看混；
 *               从「随机 +3 / +5」改为固定 +5 并加射程
 *
 * 本脚本做四件事：
 *   1. throw：删整张分段表与 4-6「机动 -5」分支，改成单一「下次受伤 +5、用后即消」，
 *             同步树节点 DO 原子（否则树里仍留着 duration 3 的旧原子）
 *   2. focused_fire：改名「专注」、规范键写 focused_shot、按 buff 口径编码
 *             （applies_on=damage_dealt / modifier=damage_bonus / value=5），删除骰表
 *   3. 把两条中文档案无损并入 design_record（同 M49-B 手法：整份快照 + 逐字校验），
 *      并额外存一份「词条卡.xlsx 导入池」快照，随后删除中文键
 *   4. 同步清理导入桥 glossary-entries-import.json 的同名中文条目
 *      （M49 教训：主配置删了、导入桥没删 → 下一次装载按「缺哪个补哪个」把条目复活）
 *
 * 不做的事（登记为 needs_engine_feature，不在此静默发明）：
 *   · 投掷的「对敌我双方均摊伤害（含友伤、跳过机动差）」：当前结算只挂减益、只打敌方。
 *   · 专注的「下一次攻击射程 +1」：射程不是状态锚点，攻击可达格尚未读状态。
 *   · 两条的「用后即消 / 用后消除」：consumeStatus 有实现但生产零调用点，
 *     目前只能用 duration:1（回合末过期）近似。
 *   · AP：投掷文档写「代价 无」，但 0 点会被「主动类词条不得 0 点」硬闸拒绝（等于无限放），
 *     故保持 1 AP，与「程序按普通动作算」的既有口径一致。
 *
 * 用法：node scripts/apply-doc-truth-s3.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');
const IMPORT_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-entries-import.json');
const APPLY = process.argv.includes('--apply');

const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
const imp = JSON.parse(fs.readFileSync(IMPORT_PATH, 'utf-8'));
const S = cfg.skills;

/** 档案字段（与 M49-B 同一份口径） */
const ARCHIVE_FIELDS = ['description', 'range_text', 'mechanic_notes', 'needs_engine_feature', 'engine_meta', 'category', 'type', 'aoe'];

function assertLossless(snapshot, source, tag) {
  if (JSON.stringify(snapshot) !== JSON.stringify(source)) {
    throw new Error(`[无损校验失败]「${tag}」快照与源条目不一致，已中止，未落盘`);
  }
}

function absorbArchive(en, zh, importLeft) {
  const record = {
    merged_from_key: zh.key,
    merged_at: '2026-12-07',
    merged_by: 'M50',
    merge_rule: '中文侧=设计档案，英文侧=运行实现；档案整份快照；实现按《词条设计-2026-12-07》重写',
  };
  for (const f of ARCHIVE_FIELDS) if (zh[f] !== undefined) record[f] = zh[f];
  record.source_snapshot = JSON.parse(JSON.stringify(zh));
  assertLossless(record.source_snapshot, zh, zh.key);
  if (importLeft) {
    record.import_snapshot = JSON.parse(JSON.stringify(importLeft));
    assertLossless(record.import_snapshot, importLeft, `${zh.key}（导入池）`);
    record.import_snapshot_rule = '词条卡.xlsx 导入池里同名中文条目的整份快照，随本次合并一并退场，仅供追溯';
  }
  en.design_record = record;
}

const log = [];

// ───────────────────────── 1. 投掷 throw ─────────────────────────
{
  const s = S.throw;
  const oldDur = (s.effects && s.effects[0] && s.effects[0].duration != null) ? s.effects[0].duration : '?';

  // 文档：不掷骰（删除原分支）→ 整张分段表连同 4-6「移动值 -5」一并作废
  delete s.roll;

  // 文档：每个命中目标各挂一层「下次受伤 +5」，用后即消
  const vuln = {
    _id: 'ef_doc_throw_vuln',
    type: 'status',
    polarity: 'debuff',
    applies_on: 'damage_taken',
    modifier: 'vulnerability',
    value: 5,
    duration: 1,
    target: 'target',
  };
  s.effects = [JSON.parse(JSON.stringify(vuln))];

  // 树节点必须同步：DO 段旧原子带着 target_stat/duration 3，不同步就会「配置一套、树一套」
  s.tree = [
    { phase: 'WHEN', atoms: [{ type: { type: 'none', value: '' } }] },
    { phase: 'DO', atoms: [JSON.parse(JSON.stringify(vuln))] },
  ];

  // 文档：释放范围 1~3 格，落点覆盖半径 1（六角 7 格）
  s.min_range = 1;
  s.bonus_range = 0;
  if (s.aoe) s.aoe.spread = 1;

  // 文案按文档重写（旧文案承诺「掷骰决定效果」，已作废）
  s.description = '1~3格，落点周围1格内敌我双方均摊伤害（跳过机动差）；所有被命中目标下次受伤+5，用后即消';
  if (s.engine_meta) {
    s.engine_meta.description = s.description;
    if (s.engine_meta._note) {
      s.engine_meta._note.effect = '原 roll→do 分支（1-3 加伤 / 4-6 减移动）已按《词条设计-2026-12-07》4.2 删除，现为单一状态原子';
      s.engine_meta._note.value = '出处=原文「下次受伤 +5」的量化数值';
    }
  }
  s.mechanic_notes = '不掷骰；落点周围1格内敌我双方均摊伤害并跳过机动差；每个被命中目标各挂一层「下次受伤+5」，用后即消。'
    + '《词条设计-2026-12-07》4.2 已删除原 4-6「移动值-5」分支（与阻碍重复且无射程支撑）。';
  s.needs_engine_feature = [
    'aoe_damage_sharing: 落点范围内敌我双方均摊伤害（含友伤、跳过机动差）',
    'aoe_target_include_allies: 落点覆盖集合需含友军单位（当前只取敌方）',
    'use_once_consumption: 「用后即消」需 consumeStatus 有生产调用点（当前 counter 模式无调用者）',
  ];

  log.push(`throw 投掷：删除分段表与 4-6 分支 → 不掷骰`);
  log.push(`  效果：damage_taken/vulnerability/+5，duration ${oldDur} → 1（文档「用后即消」）`);
  log.push(`  tree.DO 原子已同步为新效果（原来是 target_stat:DMG_TAKEN / duration ${oldDur}）`);
  log.push(`  AP 保持 ${s.cost && s.cost.ap}（文档「代价 无」，但 0 点会被硬闸拒绝）`);
}

// ───────────────────────── 2. 专注 focused_fire ─────────────────────────
{
  const s = S.focused_fire;

  // 文档：改名「专注」；规范键 focused_shot（旧配置写 focused_fire）
  s.name = '专注';
  s.label = '专注';
  s.canonical_key = 'focused_shot';
  s.aliases = Array.from(new Set(['focused_shot', 'focused_fire', '专注射击', '专注']));

  // 文档：不掷骰（取消掷骰分支）
  delete s.roll;

  // 文档：效果是「下一次攻击伤害 +5」的自增益，不是独立伤害 → 与助攻/守护同一 buff 口径
  s.action_type = 'buff';
  s.category = 'attack';           // 文档表 6.4 归类「特殊·攻击」
  s.type = 'active';
  s.applies_on = 'damage_dealt';
  s.modifier = 'damage_bonus';
  s.value = 5;
  s.effects = [];
  s.tree = [];
  s.target = { type: 'SELF', filter: { unit_types: [], status: 'none' } };
  s.range_text = '/';              // 自身增益，本身不占射程

  // 旧「专注射击」的字段全部作废：定值伤 4、放弃移动前置、-2 射程、单体敌军
  delete s.bonus;
  delete s.base_damage;
  delete s.requires;
  delete s.bonus_range;
  delete s.min_range;
  delete s.attack_stat;
  delete s.target_filter;
  s.requires_unmoved = false;

  s.description = '攻击声明时使用：下一次攻击射程 +1、伤害 +5（用后消除）';
  if (s.engine_meta) s.engine_meta = { trigger: 'on_attack_declare', applies_to_next_attack: true };
  s.mechanic_notes = '不掷骰，固定 +5 并加射程（随机加成在战棋里是坏设计，玩家无法据此决策）。'
    + '射程 +1 是本条真正的价值：能把 4 格射程够到 5 格，改变站位格局。'
    + '《词条设计-2026-12-07》6.4 改名「专注」，原名「专注射击」作废。';
  s.needs_engine_feature = [
    'next_attack_range_bonus: 「下一次攻击射程 +1」需攻击可达格读取状态（射程不是状态锚点）',
    'use_once_consumption: 「用后消除」需 consumeStatus 有生产调用点（当前 counter 模式无调用者）',
  ];

  log.push(`focused_fire → 「专注」：规范键 ${s.canonical_key}，运行键保留 focused_fire（引擎硬编码引用）`);
  log.push(`  取消掷骰；action_type attack → buff；射程 -2 → 「下一次攻击 +1」`);
  log.push(`  效果：damage_dealt/damage_bonus/+5（自身），旧「定值伤害 4」作废`);
  log.push(`  AP 保持 ${s.cost && s.cost.ap}（文档 1 AP）`);
}

// ───────────────────────── 3. 档案合并 + 删中文键（主配置 + 导入桥） ─────────────────────────
for (const [enKey, zhKey] of [['throw', '投掷'], ['focused_fire', '专注射击']]) {
  const zh = S[zhKey];
  const importLeft = imp.skills ? imp.skills[zhKey] : null;
  if (zh) {
    absorbArchive(S[enKey], zh, importLeft);
    delete S[zhKey];
    log.push(`${enKey} ← 收编「${zhKey}」设计档案（整份快照，逐字校验通过），主配置中文键已删除`);
  } else {
    log.push(`${zhKey} 主配置已合并（不存在），跳过`);
  }
  if (imp.skills && imp.skills[zhKey]) {
    delete imp.skills[zhKey];
    log.push(`  导入桥「${zhKey}」已删除（否则下次装载会把它补回，条目复活）`);
  }
}

console.log(log.join('\n'));
console.log(`\n主配置条目数：${Object.keys(S).length}`);
console.log(`导入桥条目数：${Object.keys(imp.skills || {}).length}`);

if (!APPLY) {
  console.log('[干跑] 未写盘。确认后加 --apply。');
} else {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');
  fs.writeFileSync(IMPORT_PATH, JSON.stringify(imp, null, 2) + '\n');
  const md5 = crypto.createHash('md5').update(fs.readFileSync(CONFIG_PATH)).digest('hex');
  console.log(`[已写盘] 主配置新 MD5 = ${md5}`);
}
