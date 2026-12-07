#!/usr/bin/env node
/**
 * apply-throw-share.mjs — M54：投掷「均摊伤害」第 1 步的配置落地
 * ------------------------------------------------------------------
 * 依据《词条设计-2026-12-07》4.2 / 11.2：
 *   「对命中区域内敌我双方均摊伤害、**不做机动值判定**」
 *   「均摊取整：总伤害 ÷ 命中单位数，向上取整，最小 1。命中 1 个单位时全额。」
 *   「扫射与投掷跳过机动值差额计算，直接进入额外值阶段。」
 *
 * 本次只改「打中之后怎么算」，**不改命中谁**（敌我双方纳入命中集合是第 2 步）：
 *   + skip_mobility : 跳过机动差（阶段⑥）
 *   + no_roll_mult  : 不掷骰 → 不吃骰点倍率抖动
 *   + aoe_split     : 伤害池取 base_damage（不写 total，避免双写分叉），向上取整、最小 1
 *   - needs_engine_feature 摘掉已落地的 aoe_damage_sharing，保留 aoe_target_include_allies
 *
 * 用法：node scripts/apply-throw-share.mjs [--apply]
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

const s = cfg.skills.throw;
if (!s) { console.error('✗ 主配置找不到 throw'); process.exit(1); }

const before = {
  skip_mobility: s.skip_mobility,
  no_roll_mult: s.no_roll_mult,
  aoe_split: s.aoe_split,
  needs: s.needs_engine_feature,
};

s.skip_mobility = true;
s.no_roll_mult = true;
s.aoe_split = { mode: 'equally', rounding: 'ceil', min_per_target: 1 };
if (Array.isArray(s.needs_engine_feature)) {
  s.needs_engine_feature = s.needs_engine_feature.filter((n) => !String(n).startsWith('aoe_damage_sharing'));
}

// engine_meta 是同一词条的另一份镜像，逐字保持同步（历史上双写分叉出过事故）
if (s.engine_meta && typeof s.engine_meta === 'object') {
  s.engine_meta.skip_mobility = true;
  s.engine_meta.no_roll_mult = true;
  s.engine_meta.aoe_split = JSON.parse(JSON.stringify(s.aoe_split));
}

// 导入池是「主配置缺哪个键就补回哪个」的桥，必须同步删/改，否则下次导入复活旧值
const imp = fs.existsSync(IMPORT_PATH) ? JSON.parse(fs.readFileSync(IMPORT_PATH, 'utf-8')) : null;
const impThrow = imp && imp.skills ? (imp.skills.throw || imp.skills['投掷']) : null;
if (impThrow && typeof impThrow === 'object') {
  impThrow.skip_mobility = true;
  impThrow.no_roll_mult = true;
  impThrow.aoe_split = JSON.parse(JSON.stringify(s.aoe_split));
  if (Array.isArray(impThrow.needs_engine_feature)) {
    impThrow.needs_engine_feature = impThrow.needs_engine_feature.filter((n) => !String(n).startsWith('aoe_damage_sharing'));
  }
}

console.log('投掷 · 改前 →', JSON.stringify(before, null, 1));
console.log('投掷 · 改后 →', JSON.stringify({
  skip_mobility: s.skip_mobility,
  no_roll_mult: s.no_roll_mult,
  aoe_split: s.aoe_split,
  needs: s.needs_engine_feature,
}, null, 1));

if (!APPLY) {
  console.log('\n[干跑] 未写盘。加 --apply 生效。');
  process.exit(0);
}

fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2) + '\n');
if (imp) fs.writeFileSync(IMPORT_PATH, JSON.stringify(imp, null, 2) + '\n');
console.log('\n✓ 已写盘（主配置 + 导入桥）');
