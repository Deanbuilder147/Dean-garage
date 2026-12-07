#!/usr/bin/env node
/**
 * apply-focus-range.mjs — 专注补上「下一次攻击射程 +1」（M53）
 * ------------------------------------------------------------------
 * 文档依据（逐字）：
 *   《词条设计-2026-12-07》6.4 专注 `focused_shot`
 *     效果执行 | **下个攻击射程 +1、伤害 +5**
 *     后效    | 仅作用于下一次攻击，用后消除
 *     · 射程 +1 是本条**真正的价值**：它能把 4 格的射程够到 5 格，改变站位格局
 *
 * M50 已经把「伤害 +5」落成状态（damage_dealt / damage_bonus / 5），
 * 但「射程 +1」当时登记为引擎缺口：射程不是状态锚点，攻击可达格没有读状态。
 * 本脚本补上后半句：
 *   1. 专注再加一条状态：applies_on=range / modifier=range_bonus / value=1 / self
 *   2. 两条状态同源同寿命（counter 1，用后即消）
 *
 * 引擎侧配套（M53 同一提交）：
 *   · execute() 的射程校验对 attack 类叠加 _statusRangeBonus(unit)（只加攻击，不扩散给 heal/buff）
 *   · _executeAttackSkill 把 range 状态纳入消费列表（用后消除）
 *   · _executeBuffSkill 支持 effects[] 多条状态（专注是第一个用到的）
 *
 * 不做的事：不写死任何绝对射程字段（红线 6.1）；不改 DEFAULT_RANGE_BY_CATEGORY。
 *
 * 用法：node scripts/apply-focus-range.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');
const APPLY = process.argv.includes('--apply');

const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
const s = cfg.skills.focused_fire;
if (!s) throw new Error('专注（focused_fire）不存在，已中止');

const RANGE_DECL = {
  _id: 'ef_doc_focus_range',
  type: 'status',
  polarity: 'buff',
  applies_on: 'range',
  modifier: 'range_bonus',
  value: 1,
  duration: 1,
  target: 'self',
};

const before = JSON.stringify(s.effects || []);
const rest = (Array.isArray(s.effects) ? s.effects : []).filter((e) => e && e.applies_on !== 'range');
s.effects = [...rest, JSON.parse(JSON.stringify(RANGE_DECL))];

s.description = '攻击声明时使用：下一次攻击射程 +1、伤害 +5（用后消除）';
s.needs_engine_feature = (Array.isArray(s.needs_engine_feature) ? s.needs_engine_feature : [])
  .filter((x) => typeof x === 'string' && !x.startsWith('next_attack_range_bonus'));

console.log(`专注 effects：${before} → ${JSON.stringify(s.effects)}`);
console.log(`射程加成状态：applies_on=range / modifier=range_bonus / value=1 / target=self`);
console.log(`待办清单：${JSON.stringify(s.needs_engine_feature)}（next_attack_range_bonus 已落地，已摘除）`);
console.log(`条目数：${Object.keys(cfg.skills).length}`);

if (!APPLY) {
  console.log('[干跑] 未写盘。确认后加 --apply。');
} else {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');
  const md5 = crypto.createHash('md5').update(fs.readFileSync(CONFIG_PATH)).digest('hex');
  console.log(`[已写盘] 新 MD5 = ${md5}`);
}
