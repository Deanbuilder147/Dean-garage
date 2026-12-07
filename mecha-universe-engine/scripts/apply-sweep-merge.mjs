#!/usr/bin/env node
/**
 * apply-sweep-merge.mjs — M57：扫射按《词条设计》4.1 合并成单条
 * ------------------------------------------------------------------
 * 文档 4.1 现行定义：
 *   掷骰判定 = **不掷骰**（删除原 1-3 / 4-6 分支）
 *   效果执行 = 对命中区域内**所有单位（敌我双方）**均摊伤害；**不做机动值判定**
 *   后效 = 无；代价 = 无
 *
 * 现状是「本体无形状 + 掷骰调度两个子词条」：
 *   1-3 → sweep_precise（单体 2 伤）
 *   4-6 → sweep_area（正右 3 格直线，均摊）
 * 两个分支即文档要删的那两个分支的实现载体 → 随之退场（快照进 _meta.retired_skills）。
 *
 * 本批只做「结构 + 规则」，**不动形状与射程**：
 *   形状仍是 map_cannon 的 right 组（仅正右有范围），真扇形要等内核 sector 枚举 +
 *   方向约定修正（属地图批）。射程也不能单改 2——射程 2 配 3 格形状会自相矛盾，
 *   这正是原报告 §4.1 写的「射程和形状必须同批次改」。
 *
 * 用法：node scripts/apply-sweep-merge.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CFG_PATH = path.join(ROOT, 'services/combat-service/src/config/glossary-skill-config.json');
const IMPORT_PATH = path.join(ROOT, 'services/combat-service/src/config/glossary-entries-import.json');

const APPLY = process.argv.includes('--apply');
const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf-8'));
const S = cfg.skills;

if (!S.sweep || !S.sweep_precise || !S.sweep_area) {
  console.error('✗ 主配置里 sweep / sweep_precise / sweep_area 不齐，可能已合并过');
  process.exit(1);
}

const beforeCount = Object.keys(S).length;
const old = S.sweep;
const area = S.sweep_area;

// ── ① 本体改造：删骰表与分派，补均摊 + 跳机动差 + 友伤 ──
delete old.roll;
delete old.__segment_model__;
old.description = '对命中区域内所有单位（敌我双方）均摊伤害；伤害计算不做机动值判定（跳过机动差）。'
  + '由「1-3 单体 / 4-6 范围」的掷骰分支合并而来（《词条设计-2026-12-07》4.1 取消掷骰）。';
old.action_type = 'attack';
old.base_damage = Number(area.base_damage) || 2;
old.no_roll_mult = true;          // 不掷骰 → 不吃骰点倍率
old.skip_mobility = true;         // 文档 4.1 / 11.2 阶段⑥
old.aoe_origin = 'self';          // 以施法者为形状原点（扇形应朝目标方向）
old.aoe_target_filter = 'all';    // 文档 4.1「友军同样作为目标，这是扫射的代价所在」
old.aoe_split = {
  mode: 'equally',
  total: Number(area.aoe_split && area.aoe_split.total) || 6,
  rounding: 'ceil',               // 文档 4.1 已定：向上取整
  min_per_target: 1,
  base: 'attack',                 // 均摊攻击力，均摊后仍走完整伤害通道
};
old.target = { type: 'AREA_ENEMY', filter: { unit_types: [], status: 'none' } };
// 形状沿用 sweep_area 的 map_cannon（不动形状，只承接）
old.aoe = JSON.parse(JSON.stringify(area.aoe || { center: null, spread: 0, radius: 0 }));
old.map_cannon = JSON.parse(JSON.stringify(area.map_cannon || { directions: {} }));
// 六段树：删 ROLL 段（不再掷骰），保留 WHEN 与 COST
if (Array.isArray(old.tree)) {
  old.tree = old.tree.filter((seg) => seg && seg.phase !== 'ROLL')
    .map((seg) => (seg.phase === 'COST'
      ? { phase: 'COST', atoms: [{ type: 'skip_mobility', atom_key: 'skip_mobility', scope: 'this_attack' }] }
      : seg));
}
old.engine_meta = Object.assign({}, old.engine_meta || {}, {
  type: 'active',
  label: '扫射',
  category: 'ranged',
  description: old.description,
  no_roll_mult: true,
  skip_mobility: true,
  aoe_origin: 'self',
  aoe_target_filter: 'all',
  aoe_split: JSON.parse(JSON.stringify(old.aoe_split)),
  _note: {
    merge: 'M57 按《词条设计》4.1 合并：删除 1-3/4-6 掷骰分支，统一为「敌我双方均摊 + 跳过机动差」',
    shape: '形状仍是 map_cannon 的 right 组（仅正右有范围）。真扇形需内核 sector 枚举 + 方向约定修正，属地图批；射程同步收 2 须与形状同批',
  },
});
old.needs_engine_feature = [
  'aoe_shape_sector: 扇形/锥形内核枚举（当前只有正右 3 格直线，属地图批）',
];

// ── ② 两个子词条退场：整份快照进 _meta.retired_skills ──
cfg._meta = cfg._meta || {};
cfg._meta.retired_skills = Array.isArray(cfg._meta.retired_skills) ? cfg._meta.retired_skills : [];
for (const key of ['sweep_precise', 'sweep_area']) {
  const snap = JSON.parse(JSON.stringify(S[key]));
  cfg._meta.retired_skills.push({
    key,
    retired_at: '2026-12-07',
    retired_by: 'M57',
    why: '《词条设计-2026-12-07》4.1 取消掷骰：1-3 / 4-6 两个分支不存在了，承载它们的派生子词条随之退场',
    actual_owner: 'sweep（已合并为单条：均摊伤害 + 跳过机动差 + 敌我双方）',
    snapshot: snap,
  });
  delete S[key];
}

const afterCount = Object.keys(S).length;
console.log(`词条数：${beforeCount} → ${afterCount}（退场 sweep_precise / sweep_area）`);
console.log('新 sweep =', JSON.stringify({
  action_type: old.action_type,
  base_damage: old.base_damage,
  no_roll_mult: old.no_roll_mult,
  skip_mobility: old.skip_mobility,
  aoe_origin: old.aoe_origin,
  aoe_target_filter: old.aoe_target_filter,
  aoe_split: old.aoe_split,
  aoe: old.aoe,
  map_cannon: old.map_cannon,
  tree: (old.tree || []).map((t) => t.phase),
  roll: old.roll,
}, null, 1));

// ── ③ 导入桥同步删（否则下次导入按「主配置缺哪个键就补回哪个」复活） ──
const imp = fs.existsSync(IMPORT_PATH) ? JSON.parse(fs.readFileSync(IMPORT_PATH, 'utf-8')) : null;
let impRemoved = [];
if (imp && imp.skills) {
  for (const key of ['sweep_precise', 'sweep_area']) {
    if (key in imp.skills) { delete imp.skills[key]; impRemoved.push(key); }
  }
}
console.log('导入桥清理：', impRemoved.length ? impRemoved.join(', ') : '（无对应键）');

if (!APPLY) {
  console.log('\n[干跑] 未写盘。加 --apply 生效。');
  process.exit(0);
}
fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2) + '\n');
if (imp) fs.writeFileSync(IMPORT_PATH, JSON.stringify(imp, null, 2) + '\n');
console.log('\n✓ 已写盘');
