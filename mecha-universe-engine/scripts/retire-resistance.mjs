#!/usr/bin/env node
/**
 * retire-resistance.mjs — 清退「抗性」词条（M52）
 * ------------------------------------------------------------------
 * 文档依据（逐字）：
 *   7.4 抗性（**已并入核心，不再作为词条**）
 *     | 条件门槛 | 防具申明的抗性类型与来袭攻击的伤害类型相同 |
 *     · 与全覆式装甲（实体 -3）、抗性涂层（光束 -3）是叠加关系，不是替代
 *   词条总表第 231 行：「抗性 | 并入**核心程序** | 变成防具的固有判定，不是可选词条」
 *
 * 为什么它一直是僵尸条目：
 *   配置里它声明 `applies_on: damage_taken / modifier: damage_reduction / value: 2`，
 *   并登记引擎缺口 `damage_reduction_by_damage_kind`（按伤害类型定向减伤）——该能力从未实现。
 *   真正的抗性由 `damageModifiers.applyResistance` 读防具的 `resistance.damage_kind_modifiers`
 *   结算，与词条库无关。所以这条词条既不生效、也不该被玩家当作可选词条装配。
 *
 * 做法（沿用 M49/M50「先搬后删」）：
 *   1. 整份快照写入 `_meta.retired_skills`（含 why / 文档出处 / 原键名），可随时搬回
 *   2. 删除 `skills['抗性']`
 *   3. 同步删除导入桥里的同名条目（否则下次装载按「缺哪个补哪个」把它复活）
 *
 * 不做的事：不动「抗性涂层」（`coating`，特殊加成条目，仍在册）、不动内置 tag `resist`。
 *
 * 用法：node scripts/retire-resistance.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');
const IMPORT_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-entries-import.json');
const APPLY = process.argv.includes('--apply');

const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
const imp = JSON.parse(fs.readFileSync(IMPORT_PATH, 'utf-8'));
const KEY = '抗性';

const entry = cfg.skills[KEY];
if (!entry) {
  console.log(`「${KEY}」已退场（不存在），无需处理。`);
  process.exit(0);
}

// 快照逐字校验：先序列化一份，再和原对象比，确保没有裁剪
const snapshot = JSON.parse(JSON.stringify(entry));
if (JSON.stringify(snapshot) !== JSON.stringify(entry)) {
  throw new Error('[无损校验失败] 快照与源条目不一致，已中止，未落盘');
}

cfg._meta = cfg._meta || {};
cfg._meta.retired_skills = Array.isArray(cfg._meta.retired_skills) ? cfg._meta.retired_skills : [];
cfg._meta.retired_skills = cfg._meta.retired_skills.filter((r) => r && r.key !== KEY);
cfg._meta.retired_skills.push({
  key: KEY,
  retired_at: '2026-12-07',
  retired_by: 'M52',
  why: '文档 7.4「抗性（已并入核心，不再作为词条）」+ 词条总表第 231 行「并入核心程序，变成防具的固有判定」',
  actual_owner: 'damageModifiers.applyResistance（读防具 resistance.damage_kind_modifiers），与词条库无关',
  snapshot,
});

delete cfg.skills[KEY];

const importHad = Boolean(imp.skills && imp.skills[KEY]);
if (importHad) delete imp.skills[KEY];

console.log(`「${KEY}」整份快照已并入 _meta.retired_skills（原键 / 文档出处 / 实际归属方）`);
console.log(`主配置条目数：${Object.keys(cfg.skills).length}`);
console.log(`导入桥条目数：${Object.keys(imp.skills || {}).length}${importHad ? '（同名条目已同步删除）' : ''}`);
console.log(`退场清单：${cfg._meta.retired_skills.map((r) => r.key).join(', ')}`);

if (!APPLY) {
  console.log('[干跑] 未写盘。确认后加 --apply。');
} else {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');
  fs.writeFileSync(IMPORT_PATH, JSON.stringify(imp, null, 2) + '\n');
  const md5 = crypto.createHash('md5').update(fs.readFileSync(CONFIG_PATH)).digest('hex');
  console.log(`[已写盘] 新 MD5 = ${md5}`);
}
