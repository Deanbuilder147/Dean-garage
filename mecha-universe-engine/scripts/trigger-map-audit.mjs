#!/usr/bin/env node
/**
 * 触发器词表审计（trigger-map audit）
 * ---------------------------------------------------------------
 * 目的：防止「编辑器时机 ↔ 引擎事件」再次出现三头不一致。
 *
 * 背景（2026-12-06 勘定表）：
 *   编辑器 triggerMap 13 条 / shared-kernel TIMING 37 条 / combat.ts 实际点火 18 条。
 *   实测 4 条映射指向不存在的事件，其中 2 条是硬错（差一个词）：
 *     on_turn_start        → 实点为 on_unit_turn_start
 *     on_airdrop_received  → 实点为 on_airdrop_receive
 *   另 2 条（post_melee_damage / on_step_point）引擎从未点火。
 *
 * 断言：
 *   T1  映射目标（除 none）必须真实存在点火点，否则须登记在 NO_ENGINE_IGNITION
 *   T2  映射键必须存在于 shared-kernel TIMING 枚举
 *   T3  词条数据里用到的 trigger 字符串必须存在于 TIMING 枚举（野值须显式登记）
 *   T4  NO_ENGINE_IGNITION 登记项必须确实无点火点（修好后须移除标注，防陈旧标签）
 *
 * 用法：node scripts/trigger-map-audit.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const COMBAT_TS = path.join(ROOT, 'backend-gateway/src/routes/combat.ts');
const TRIGGER_MAP = process.env.TM_AUDIT_TRIGGER_MAP
  ? path.resolve(process.env.TM_AUDIT_TRIGGER_MAP)
  : path.join(ROOT, 'backend-gateway/src/triggerMap.ts');
const ENUMS_TS = path.join(ROOT, 'shared-kernel/src/enums.ts');
const GLOSSARY_CFG = path.join(
  ROOT,
  'services/combat-service/src/config/glossary-skill-config.json',
);

/** 数据中已知的词表外取值：登记后只告警不失败，待落库归一阶段清洗 */
const KNOWN_ORPHAN_TRIGGERS = new Map([
  ['when_both_in_range', '决斗的野值：既不在 TIMING 也不在映射表；实际由 tag pre_attack 承载'],
]);

/**
 * 映射表里使用、但 TIMING 枚举尚未收录的编辑器键。
 * 这是「词表真的不一致」的证据，不是笔误：TIMING 只有 turn_start / round_start，
 * 且这两个名字在引擎里并非实点。阶段A 只登记，统一留待落库归一。
 * 特别注意 on_turn_start：combat.ts::evaluatePassives 以 `trigger.type === 'on_turn_start'`
 * 识别被动回合开始，因此**不能**简单改名成 turn_start，否则所有回合开始被动静默失效。
 */
const KNOWN_EDITOR_ONLY_KEYS = new Map([
  ['on_turn_start', 'TIMING 缺此键；被 evaluatePassives 当回合开始语义识别，改名须同改白名单'],
  ['on_round_start', 'TIMING 缺此键；引擎实点为 on_round_start，归一阶段补枚举或改键'],
]);

const failures = [];
const notices = [];
const fail = (code, msg) => failures.push(`${code} ${msg}`);

const read = (p) => fs.readFileSync(p, 'utf8');
const combatSrc = read(COMBAT_TS);
const mapSrc = read(TRIGGER_MAP);
const enumsSrc = read(ENUMS_TS);

/** 截取 export const <name> = { ... } 的对象字面量正文 */
function blockOf(src, name) {
  const start = src.indexOf(`export const ${name}`);
  if (start < 0) return '';
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(braceStart + 1, i);
    }
  }
  return '';
}

/** 从对象正文提取 `key: 'value'` 对 */
function pairsOf(body) {
  const out = [];
  for (const m of body.matchAll(/([A-Za-z_][\w]*)\s*:\s*['"]([^'"]*)['"]/g)) {
    out.push([m[1], m[2]]);
  }
  return out;
}

// 实际点火集合
const fired = new Set();
for (const m of combatSrc.matchAll(/fireReaction\(\s*['"]([a-z_]+)['"]/g)) fired.add(m[1]);

// 映射表
const mapping = pairsOf(blockOf(mapSrc, 'EDITOR_TIMING_TO_ENGINE'));
const noIgnition = new Set(pairsOf(blockOf(mapSrc, 'NO_ENGINE_IGNITION')).map(([k]) => k));

// TIMING 枚举值
const timingValues = new Set(pairsOf(blockOf(enumsSrc, 'TIMING')).map(([, v]) => v));

console.log('=== 触发器词表审计 ===\n');
console.log('实际点火事件数 :', fired.size);
console.log('映射表条目数   :', mapping.length);
console.log('TIMING 枚举值数:', timingValues.size);

// T1
console.log('\n映射目标是否存在点火点：');
for (const [editorKey, engineEvent] of mapping) {
  if (engineEvent === 'none') continue;
  const ok = fired.has(engineEvent);
  const declared = noIgnition.has(editorKey);
  console.log(
    `  ${editorKey.padEnd(22)} → ${engineEvent.padEnd(24)} ${
      ok ? '已点火' : declared ? '无点火点（已登记）' : '✗ 无点火点'
    }`,
  );
  if (!ok && !declared) {
    fail('T1', `${editorKey} → ${engineEvent}：引擎无该事件点火点，且未登记在 NO_ENGINE_IGNITION`);
  }
}

// T2
const missingInTiming = mapping.filter(
  ([k]) => k !== 'none' && !timingValues.has(k) && !KNOWN_EDITOR_ONLY_KEYS.has(k),
);
if (missingInTiming.length) {
  fail('T2', `映射键不在 TIMING 枚举内：${missingInTiming.map(([k]) => k).join(', ')}`);
}
for (const [k, reason] of KNOWN_EDITOR_ONLY_KEYS) {
  if (timingValues.has(k)) {
    fail('T2', `${k} 已补进 TIMING，登记陈旧，须从 KNOWN_EDITOR_ONLY_KEYS 移除`);
  } else {
    notices.push(`词表缺口 ${k}：${reason}`);
  }
}

// T3
const cfg = JSON.parse(read(GLOSSARY_CFG));
const usedTriggers = new Set();
for (const entry of Object.values(cfg.skills || {})) {
  const t = entry && entry.trigger;
  if (typeof t === 'string' && t) usedTriggers.add(t);
}
const orphans = [...usedTriggers].filter((t) => !timingValues.has(t));
console.log('\n数据实际使用的 trigger 字符串:', [...usedTriggers].sort().join(', ') || '(无)');
for (const t of orphans) {
  if (KNOWN_ORPHAN_TRIGGERS.has(t)) {
    notices.push(`野值 ${t}：${KNOWN_ORPHAN_TRIGGERS.get(t)}`);
  } else {
    fail('T3', `数据使用了词表外的 trigger「${t}」，且未登记为已知野值`);
  }
}

// T4
console.log('已登记无点火点      :', [...noIgnition].join(', ') || '(无)');
for (const key of noIgnition) {
  const target = mapping.find(([k]) => k === key)?.[1];
  if (!target) {
    fail('T4', `NO_ENGINE_IGNITION 的 ${key} 不在映射表中`);
  } else if (fired.has(target)) {
    fail('T4', `${key} 已登记为「无点火点」，但引擎实际已在点火（标签陈旧，须移除登记）`);
  }
}

console.log('');
if (notices.length) {
  console.log('已知偏差（不阻断）：');
  notices.forEach((n) => console.log('  -', n));
  console.log('');
}
if (failures.length) {
  console.error('触发器词表审计失败：');
  failures.forEach((f) => console.error('  ✗', f));
  process.exit(1);
}
console.log('触发器词表审计通过：映射目标全部真实存在点火点，词表外取值已登记。');
process.exit(0);
