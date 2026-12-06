#!/usr/bin/env node
/**
 * 双发审计门禁（double-fire audit）
 * ---------------------------------------------------------------
 * 目的：把「同一词条效果被两条独立路径各算一次」从人工判断固化为可复现断言。
 *
 * 背景（2026-12-06 勘定表 不确定 1 / 6）：
 *   - 路径甲：tag 派发 —— combat.ts 直接调 tagProcessor.processPhase(phase) + tagEffectApplier.applyTagEffects
 *   - 路径乙：raw handler —— hookChain.fireRaw(phase)，只跑 registerHandler 注册的原生处理器
 *   - 路径丙：被动直评 —— combat.ts::evaluatePassives，按 action_type==='passive' 且 trigger.type 取 effects
 *   前两条以「相位」为单位，只要两边的相位集合有交集，同一次结算就可能被算两遍。
 *
 * 断言：
 *   A1  tag 执行相位 ∩ raw 点火相位 = ∅（硬红线）
 *   A2  任一内置 tag 不得同时被两条相位路径覆盖
 *   A3  配置词条（43 条）编译后若有相位，该相位不得落在 raw 点火相位内
 *   A4  post_damage 相位下凡「另有 raw 同义实现」的 tag 必须进白名单
 *   A5  注册 handler 却从不点火的相位必须列在 KNOWN_DEAD_RAW 里（防静默死代码）
 *
 * 用法：node scripts/double-fire-audit.mjs        （失败 exit 1）
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const COMBAT_TS = process.env.DF_AUDIT_COMBAT_TS
  ? path.resolve(process.env.DF_AUDIT_COMBAT_TS)
  : path.join(ROOT, 'backend-gateway/src/routes/combat.ts');
const REACTION_HOOKS = path.join(
  ROOT,
  'services/combat-service/src/services/combatCore/reactionHooks.cjs',
);
const GLOSSARY_CFG = process.env.DF_AUDIT_GLOSSARY
  ? path.resolve(process.env.DF_AUDIT_GLOSSARY)
  : path.join(
      ROOT,
      'services/combat-service/src/config/glossary-skill-config.json',
    );

/** 词条键 ↔ 内置 tag id 别名（同义两套命名） */
const KEY_TO_BUILTIN = new Map([
  ['lucky', 'luck'],
  ['reactivate', 'reattack'],
  ['snatch', 'plunder'],
  ['duel', 'duel'],
  ['execute', 'execute'],
  ['block', null],
]);

/** 占位效果：无实际数值（value 非零或有时长即视为真实效果） */
const isPlaceholderEffect = (eff) =>
  Number(eff?.value ?? 0) === 0 &&
  Number(eff?.flat_value ?? 0) === 0 &&
  Number(eff?.fixed_rate_multiplier ?? 0) === 0 &&
  Number(eff?.rate_value ?? 0) === 0 &&
  !(Number(eff?.duration) > 0);

/** 有意保留、暂不点火的 raw 相位（可回退杠杆）；新增项必须写明理由 */
const KNOWN_DEAD_RAW = new Map([
  ['post_melee_damage', '斩杀已迁至 tag post_damage，此 raw 保留作紧急回退杠杆'],
]);

/**
 * post_damage 白名单语义：allowlist 是「放行清单」，不在其中的 tag 一律不执行。
 *  - 必须放行：execute（斩杀唯一执行路径，旧 raw post_melee_damage 已不再点火）
 *  - 必须不放行：plunder（抢夺另有 on_damage_dealt 的 raw 同义实现，放行即双发）
 */
const POST_DAMAGE_MUST_ALLOW = new Set(['execute']);
const POST_DAMAGE_MUST_EXCLUDE = new Set(['plunder']);

const failures = [];
const notes = [];
const fail = (code, msg) => failures.push(`${code} ${msg}`);

const combatSrc = fs.readFileSync(COMBAT_TS, 'utf8');
const hooksSrc = fs.readFileSync(REACTION_HOOKS, 'utf8');

const collect = (src, re) => {
  const out = new Set();
  for (const m of src.matchAll(re)) out.add(m[1]);
  return out;
};

// 路径甲：tag 真实执行相位（引号单双均需覆盖，否则换写法即静默漏检）
const tagExecPhases = collect(combatSrc, /processPhase\(\s*['"]([a-z_]+)['"]/g);
// 路径乙：raw 真实点火相位
const rawFirePhases = collect(combatSrc, /fireReaction\(\s*['"]([a-z_]+)['"]/g);
// raw 已注册 handler 相位
const rawRegisteredPhases = collect(hooksSrc, /registerHandler\(\s*['"]([a-z_]+)['"]/g);

// 白名单解析
const wlMatch = /POST_DAMAGE_TAG_ALLOWLIST\s*=\s*new Set<string>\(\[([^\]]*)\]\)/.exec(combatSrc);
const postDamageAllowlist = wlMatch
  ? wlMatch[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean)
  : [];

// 内置 tag
const registryMod = require(path.join(
  ROOT,
  'services/combat-service/src/services/combatCore/tagRegistry.cjs',
));
const builtinTags = registryMod.builtin || {};
const builtinPhaseOf = (id) => (builtinTags[id]?.trigger?.phase) || null;

// 配置词条编译产物
const glossaryCfg = JSON.parse(fs.readFileSync(GLOSSARY_CFG, 'utf8'));
const bridge = require(path.join(
  ROOT,
  'services/combat-service/src/services/combatCore/configTagBridge.cjs',
));
const skills = glossaryCfg.skills || {};
// 静音桥接器自带的逐条 console.warn，只取结构化结果
const origWarn = console.warn;
console.warn = () => {};
const bridgeOut = bridge.compileConfigSkillsToTags(skills, {
  builtinIds: Object.keys(builtinTags),
});
console.warn = origWarn;

// ── 报告 ────────────────────────────────────────────────
console.log('=== 双发审计 ===\n');
console.log('路径甲 tag 执行相位 :', [...tagExecPhases].sort().join(', ') || '(无)');
console.log('路径乙 raw 点火相位 :', [...rawFirePhases].sort().join(', ') || '(无)');
console.log('raw 已注册 handler  :', [...rawRegisteredPhases].sort().join(', ') || '(无)');

// A1 相位交集
const overlap = [...tagExecPhases].filter((p) => rawFirePhases.has(p)).sort();
console.log('\n相位交集（甲∩乙）   :', overlap.length ? overlap.join(', ') : '(空)');
if (overlap.length) {
  fail('A1', `tag 与 raw 共享相位 ${overlap.join('/')}，同一次结算可能被算两遍`);
}

// A2 内置 tag 逐条裁决
console.log('\n内置 tag 裁决：');
const doubleFired = [];
for (const id of Object.keys(builtinTags).sort()) {
  const phase = builtinPhaseOf(id);
  const byTag = phase ? tagExecPhases.has(phase) : false;
  const byRaw = phase ? rawFirePhases.has(phase) : false;
  let verdict;
  if (byTag && byRaw) {
    verdict = '双发';
    doubleFired.push(id);
  } else if (byTag) {
    verdict = phase === 'post_damage' && !postDamageAllowlist.includes(id)
      ? 'tag 执行（被白名单排除）'
      : '单路径 tag';
  } else if (byRaw) {
    verdict = 'tag 休眠 / raw 生效';
  } else {
    verdict = '双路径皆休眠';
  }
  console.log(`  ${id.padEnd(18)} ${String(phase).padEnd(16)} ${verdict}`);
}
if (doubleFired.length) {
  fail('A2', `内置 tag 双发：${doubleFired.join(', ')}`);
}

// A3 配置词条相位不得落进 raw 点火相位
const configDoubleFire = bridgeOut.compiled.filter((id) => {
  const ph = bridgeOut.tags[id]?.trigger?.phase;
  return ph && rawFirePhases.has(ph);
});
console.log(`\n配置词条：编译装载 ${bridgeOut.compiled.length} 条，跳过 ${bridgeOut.skipped.length} 条`);
if (configDoubleFire.length) {
  fail('A3', `配置词条相位与 raw 点火相位重叠：${configDoubleFire.join(', ')}`);
}

// A4 post_damage 放行/排除方向必须正确
const missingAllow = [...POST_DAMAGE_MUST_ALLOW].filter(
  (id) => !postDamageAllowlist.includes(id),
);
const wrongAllow = [...POST_DAMAGE_MUST_EXCLUDE].filter((id) =>
  postDamageAllowlist.includes(id),
);
if (missingAllow.length) {
  fail('A4', `post_damage 白名单漏放行（该 tag 将失去唯一执行路径）：${missingAllow.join(', ')}`);
}
if (wrongAllow.length) {
  fail('A4', `post_damage 白名单误放行（将与 raw 同义实现双发）：${wrongAllow.join(', ')}`);
}

// A5 注册但不点火的相位必须已登记为已知死装
const deadRegistered = [...rawRegisteredPhases].filter((p) => !rawFirePhases.has(p));
const unregisteredDead = deadRegistered.filter((p) => !KNOWN_DEAD_RAW.has(p));
console.log('注册但不点火相位    :', deadRegistered.join(', ') || '(无)');
for (const p of deadRegistered) {
  if (KNOWN_DEAD_RAW.has(p)) notes.push(`${p}：${KNOWN_DEAD_RAW.get(p)}`);
}
if (unregisteredDead.length) {
  fail('A5', `注册 handler 但从不点火且未登记理由：${unregisteredDead.join(', ')}`);
}

// A6 被动直评 vs 该词条的另一条真实执行路径（结构性双发）
// 成因：combat.ts::evaluatePassives 取 `const trig = skill.trigger || {}`，
//   当 trigger 是「字符串」（如 "on_kill"）时 trig.type === undefined，
//   于是被当作无条件被动接受（`if (trig.type && ...)` 不成立，不 continue），
//   在 技能/攻击/防御/移动 四个调用点都会把 effects 转成 statusEffect 挂上。
//   若该词条另有 raw handler 或内置 tag 执行，则同一效果被算两次。
const rawOwnedKeys = collect(hooksSrc, /unitHasSkill\(\s*[^,]+,\s*['"]([a-z_]+)['"]/g);
const builtinIds = new Set(Object.keys(builtinTags));

const passiveAccepted = [];
for (const [key, entry] of Object.entries(skills)) {
  if (!entry || typeof entry !== 'object') continue;
  const isPassive =
    entry.action_type === 'passive' ||
    (entry.trigger && entry.trigger.type === 'on_turn_start');
  if (!isPassive) continue;
  const trig = entry.trigger;
  const trigType = trig && typeof trig === 'object' ? trig.type : undefined;
  // trigger 为字符串 / 缺省 / type 命中白名单 → 均被接受
  const accepted = !trigType || trigType === 'on_turn_start' || trigType === 'unconditional';
  if (!accepted) continue;
  const alias = KEY_TO_BUILTIN.has(key) ? KEY_TO_BUILTIN.get(key) : key;
  const hasOtherPath = rawOwnedKeys.has(key) || (alias && builtinIds.has(alias));
  passiveAccepted.push({
    key,
    triggerIsString: typeof trig === 'string',
    raw: rawOwnedKeys.has(key),
    builtin: !!(alias && builtinIds.has(alias)),
    hasOtherPath,
    realEffect: (entry.effects || []).some((e) => !isPlaceholderEffect(e)),
  });
}

const structural = passiveAccepted.filter((p) => p.hasOtherPath);
const structuralReal = structural.filter((p) => p.realEffect);
console.log('\n被动直评接受词条数:', passiveAccepted.length);
console.log('其中另有执行路径（结构性双发）:', structural.map((p) => p.key).join(', ') || '(无)');
if (structuralReal.length) {
  fail(
    'A6',
    `结构性双发且已带真实数值（必然翻倍）：${structuralReal.map((p) => p.key).join(', ')}`,
  );
} else if (structural.length) {
  notes.push(
    `结构性双发 ${structural.length} 条但效果值全为 0 占位，当前数值影响为 0：${structural
      .map((p) => p.key)
      .join(', ')}`,
  );
}


console.log('');
if (notes.length) {
  console.log('已知死装（有意保留）：');
  notes.forEach((n) => console.log('  -', n));
  console.log('');
}
if (failures.length) {
  console.error('双发审计失败：');
  failures.forEach((f) => console.error('  ✗', f));
  process.exit(1);
}
console.log('双发审计通过：');
console.log('  · 相位级：tag 执行相位与 raw 点火相位互不重叠；');
if (structural.length && !structuralReal.length) {
  console.log(
    `  · 词条级：${structural.length} 条存在结构性双发，但效果值全为 0 占位，当前不产生数值翻倍。`,
  );
  console.log('    ⚠ 一旦这些词条落入真实数值，将立即双发，必须同批次补 trigger 归一。');
} else {
  console.log('  · 词条级：无结构性双发。');
}
process.exit(0);
