#!/usr/bin/env node
/**
 * apply-sweep-sector.mjs — M58 配置迁移脚本（一次性，可审计）
 * ==========================================================
 * 依据
 * ----
 * 《词条设计-2026-12-07》4.1 扫射：释放范围「扇形 2 格」；「射程后续手动调整，
 *   当前记扇形 2 格」。配套《扇式候选对比-2026-12-05》定案 A 案：
 *   开口 ±60°、边界压在东北/东南两条格方向上、判定全程整数、每圈 2k+1 格
 *   （沿轴 1→2 为 3+5 = 8 格；1→3 为 3+5+7 = 15 格，与样张一致）。
 *
 * 改什么
 * ------
 *   1. aoe_mode: 'sector' + aoe_sector { length: 2 }  ← 真扇形，内核新枚举
 *   2. 删 map_cannon（原 right 单组：只有正右有范围，dir 2–6 空集；且 offset 相加
 *      只对偶数行正确，本身就是错的）
 *   3. bonus_range: -1  ← 射程 3（ranged 基准）→ 2。形状与射程同批改：
 *      射程 2 配 3 格形状会自相矛盾（够不到自己形状的末端）
 *   4. needs_engine_feature 清空（扇形能力已在内核落地）
 *   5. engine_meta._note.shape 更新为当前事实
 *
 * 不动什么
 * --------
 *   base_damage / aoe_split / skip_mobility / aoe_target_filter / aoe_origin
 *   全部保持 M57 的口径，不动数值。design_record.source_snapshot 是历史档案，一字不改。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CONFIG = path.resolve(
  'services/combat-service/src/config/glossary-skill-config.json',
);
const IMPORT = path.resolve(
  'services/combat-service/src/config/glossary-entries-import.json',
);

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');

const beforeMd5 = md5(CONFIG);
const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf-8'));
const S = cfg.skills || {};

if (!S.sweep) {
  console.error('✗ 主配置里没有 sweep，可能已迁移过');
  process.exit(1);
}
if (S.sweep.aoe_mode === 'sector') {
  console.error('✗ sweep 已是 sector，重复执行会洗掉审计痕迹');
  process.exit(1);
}

const beforeCount = Object.keys(S).length;
const w = S.sweep;

// ① 真扇形
w.aoe_mode = 'sector';
w.aoe_sector = { length: 2 };

// ② 删掉错误的 map_cannon（right 单组 + offset 相加只对偶行有效）
delete w.map_cannon;

// ③ 射程 3 → 2（ranged 基准 3 + bonus −1）
w.min_range = 1;
w.bonus_range = -1;

// ④ 能力已落地，缺口清单清空
w.needs_engine_feature = [];

// ⑤ 口径说明更新为当前事实
if (w.engine_meta && typeof w.engine_meta === 'object') {
  w.engine_meta.aoe_mode = 'sector';
  w.engine_meta.aoe_sector = { length: 2 };
  w.engine_meta._note = {
    ...(w.engine_meta._note || {}),
    merge: 'M57 按《词条设计》4.1 合并：删除 1-3/4-6 掷骰分支，统一为「敌我双方均摊 + 跳过机动差」',
    shape: 'M58 换真扇形：内核 sector 形状（±60° / 整数判定 / 与行奇偶无关），沿轴长度 2 → 8 格（3+5）；射程同步收 2',
  };
}

// ⑥ 描述补上形状与射程，避免读者再去翻文档
w.description =
  '对命中区域内所有单位（敌我双方）均摊伤害；伤害计算不做机动值判定（跳过机动差）。'
  + '释放范围：扇形 2 格（±60°，沿轴 2 → 8 格），射程 2。'
  + '由「1-3 单体 / 4-6 范围」的掷骰分支合并而来（《词条设计-2026-12-07》4.1 取消掷骰）。';

const afterCount = Object.keys(S).length;
if (beforeCount !== afterCount) {
  console.error(`✗ 条目数不应变化：${beforeCount} → ${afterCount}`);
  process.exit(1);
}

fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + '\n', 'utf-8');

// 导入桥是第二真相源：主配置缺哪个键就补回哪个键。
// 本批没删键，但仍要确认导入桥里没有 sweep 的旧形状副本，否则运行时会把它补回来。
let importTouched = false;
if (fs.existsSync(IMPORT)) {
  const imp = JSON.parse(fs.readFileSync(IMPORT, 'utf-8'));
  const tbl = imp.skills || imp;
  const hasLegacy = tbl && typeof tbl === 'object' && (tbl['扫射'] || tbl.sweep);
  if (hasLegacy) {
    if (tbl['扫射']) { delete tbl['扫射']; importTouched = true; }
    if (tbl.sweep) { delete tbl.sweep; importTouched = true; }
  }
  const dump = JSON.stringify(tbl);
  if (/map_cannon/.test(dump) && /sweep/i.test(dump)) {
    importTouched = true;
    for (const k of Object.keys(tbl)) {
      if (k === 'sweep' || k === '扫射' || /sweep/i.test(k)) delete tbl[k];
    }
  }
  if (importTouched) fs.writeFileSync(IMPORT, JSON.stringify(imp, null, 2) + '\n', 'utf-8');
}

const afterMd5 = md5(CONFIG);
console.log(`词条数：${beforeCount}（未变）`);
console.log(`MD5：${beforeMd5.slice(0, 8)} → ${afterMd5.slice(0, 8)}`);
console.log(`sweep：aoe_mode=sector / length=2 / bonus_range=${w.bonus_range} / map_cannon 已删`);
console.log(`导入桥：${importTouched ? '已清理 sweep 旧副本' : '无 sweep 条目，无需清理'}`);
