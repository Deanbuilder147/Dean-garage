#!/usr/bin/env node
/**
 * glossary-range-roundtrip.test.mjs — 词条射程「保存往返不漂移」门禁（M48）
 * ==========================================================================
 * 来源：E-01 / E-02 / E-06（词条锻造编辑器把射程算错并写坏库）。
 *
 * 真实事故复现：
 *   狙击在配置里是 min_range=4 + bonus_range=3 → 引擎派生 4~6 格。
 *   旧界面把「射程上限」算成 min_range + bonus_range = 7（漏了类型基准那一层），
 *   保存时又写死 min_range=1、bonus_range=上限-1=6，
 *   于是存回去变成 1~9：**盲区消失、上限 +3**，且全库 43 条一起漂移、界面无撤销。
 *
 * 本门禁不去「点一次保存」验证，而是把那条往返链路算出来：
 *   配置 → 派生(读) → 界面上限 → 折算(写) → 再派生 → 必须与第一次完全相同。
 *   任何一环用错基准，逐条比对就会红，并指名是哪条词条、差多少格。
 *
 * 断言矩阵：
 *   [1] 消毒行为：max_range / range_max / range 必须被删除，不得作为射程真相源落库
 *   [2] 生产配置卫生：43 条里不得再有这些废止字段
 *   [3] 全库往返：每一条词条「读完再存」后射程逐格不变（本门禁的核心）
 *   [4] 反例自证：旧折算公式必须被判为漂移（防「恒真」摆设）
 *   [5] 前端源码：不得再出现自造公式与写死 min_range=1
 *
 * 前置：npm run build:kernel（读 shared-kernel/dist）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const K = await import('file://' + path.join(ROOT, 'shared-kernel/dist/hexMath.js'));
const S = await import('file://' + path.join(ROOT, 'shared-kernel/dist/skillRange.js'));

let pass = 0;
const failures = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok ${pass} - ${name}`); }
  else { failures.push(`${name}${detail ? `：${detail}` : ''}`); console.log(`  not ok - ${name}${detail ? `：${detail}` : ''}`); }
};

const CFG_PATH = 'services/combat-service/src/config/glossary-skill-config.json';
const cfg = JSON.parse(read(CFG_PATH));
const skills = cfg.skills || {};
const DEPRECATED = S.DEPRECATED_ABSOLUTE_RANGE_FIELDS;

const range = (s) => K.getSkillRangeFields(s);

/**
 * 模拟「前端读取 → 用户不动 → 保存」这一整条链路。
 * 这里刻意逐字照抄 GlossaryForgeCrystalView.vue 的读写实现，
 * 一旦那边被改回自造公式，本函数就与实现不符 —— 所以另有一条源码断言盯着它（[5]）。
 */
function roundtrip(skill) {
  const clone = JSON.parse(JSON.stringify(skill));
  // 读：界面拿到的上限（含自动类归零）
  const before = range(clone);
  const cat = K.resolveSkillCategory(clone);
  const baseRange = Number(K.DEFAULT_RANGE_BY_CATEGORY[cat] ?? 1);
  const shownMax = Math.min(9, Math.max(0, Number(before.maxRange) || 0));
  // 写：只写加成（允许负加成——配置里确有比基准更短的词条，如专注射击 3-2=1）
  if (cat === 'auto') {
    clone.bonus_range = 0;
    clone.min_range = 0;
  } else {
    clone.bonus_range = shownMax - baseRange;
    const curMin = Number(clone.min_range);
    if (!Number.isFinite(curMin)) clone.min_range = Number(K.DEFAULT_MIN_RANGE_BY_CATEGORY[cat] ?? 1);
    if (clone.min_range > shownMax) clone.min_range = shownMax;
  }
  S.sanitizeSkillRangeFields(clone, 'roundtrip');
  return { before, shownMax, after: range(clone), written: clone };
}

// ─────────────────────────────────────────────
console.log('\n[1] 废止字段消毒');
{
  const a = { category: 'ranged', type: '远程', bonus_range: 3, max_range: 6, range_max: 6, range: 6 };
  const rep = S.sanitizeSkillRangeFields(a, 't1');
  ok('max_range / range_max / range 三个字段都被删除',
    !('max_range' in a) && !('range_max' in a) && !('range' in a),
    `残留 ${Object.keys(a).filter((k) => DEPRECATED.includes(k)).join(',') || '无'}`);
  ok('已有 bonus_range 时不会被废止字段二次累加', Number(a.bonus_range) === 3, `实际 bonus_range=${a.bonus_range}`);

  const b = { category: 'ranged', type: '远程', max_range: 6 };
  S.sanitizeSkillRangeFields(b, 't2');
  ok('没有 bonus_range 时把 max_range 转译成加成（6 格远程 → bonus 3）', Number(b.bonus_range) === 3, `实际 ${b.bonus_range}`);

  const c = { category: 'ranged', type: '远程', min_range: 1, bonus_range: 6 };
  const rep3 = S.sanitizeSkillRangeFields(c, 't3');
  ok('「min_range=1 且 bonus 过大」会被体检告警', rep3.warnings.length > 0, '没有产生任何告警');
}

// ─────────────────────────────────────────────
console.log('\n[2] 生产配置卫生（全量词条不得带废止射程字段）');
{
  const dirty = [];
  for (const [key, v] of Object.entries(skills)) {
    if (!v || typeof v !== 'object') continue;
    for (const dep of DEPRECATED) {
      if (v[dep] != null) dirty.push(`${key}.${dep}=${v[dep]}`);
    }
  }
  ok('生产配置里没有 max_range / range_max / range', dirty.length === 0, dirty.join(' / '));
}

// ─────────────────────────────────────────────
console.log('\n[3] 全库往返：读完再存，射程逐格不变');
{
  const drift = [];
  let checkable = 0;
  for (const [key, v] of Object.entries(skills)) {
    if (!v || typeof v !== 'object') continue;
    const { before, shownMax, after } = roundtrip(v);
    checkable++;
    if (before.maxRange !== after.maxRange || before.minRange !== after.minRange) {
      drift.push(
        `${key}: 保存前 ${before.minRange}~${before.maxRange} → 保存后 ${after.minRange}~${after.maxRange}`
        + `（界面显示上限 ${shownMax}）`,
      );
    }
  }
  // ★ M49-B：下限随合并调整 40 → 34（条目总数 43 → 36）。保留下限的目的是防「扫描逻辑失效导致假绿」，
  //   所以下限贴着实际条数留一点余量，而不是死盯历史数字。
  // ★ M52：34 → 33（抗性退场）；★ M57：33 → 31（扫射合并，sweep_precise / sweep_area 退场）。
  ok('至少检查到 31 条词条（防扫描逻辑失效导致假绿）', checkable >= 31, `实际 ${checkable} 条`);
  ok('没有任何一条词条因保存而漂移', drift.length === 0, drift.slice(0, 6).join(' | '));
}

// ─────────────────────────────────────────────
console.log('\n[4] 反例自证（旧折算公式必须被判为漂移）');
{
  // 旧实现：min_range 当基准、bonus = 上限 - 1，且 min_range 写死 1
  const sniper = { category: 'ranged', type: '远程', min_range: 4, bonus_range: 3 };
  const oldRead = (sniper.min_range || 1) + (sniper.bonus_range || 0); // 旧读法：7（实际应为 6）
  const oldWrite = { ...sniper, min_range: 1, bonus_range: Math.max(0, oldRead - 1) };
  const after = range(oldWrite);
  ok('旧公式下狙击会从 4~6 漂移成 1~9（反例成立，说明本门禁不是恒真）',
    oldRead === 7 && after.minRange === 1 && after.maxRange === 9,
    `旧读法 ${oldRead}、旧写法派生 ${after.minRange}~${after.maxRange}`);
  const good = roundtrip(sniper);
  ok('新公式下同一条狙击保持 4~6', good.after.minRange === 4 && good.after.maxRange === 6,
    `实际 ${good.after.minRange}~${good.after.maxRange}`);
}

// ─────────────────────────────────────────────
console.log('\n[5] 前端源码：不得再自投射程公式');
{
  const vue = read('frontend/src/views/GlossaryForgeCrystalView.vue');
  // 只扫代码行：注释里保留「旧写法是 base.min_range=1」这类历史说明是必要的，不能因此误报
  const codeLines = vue.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const code = codeLines.join('\n');
  ok('读侧走 getSkillRangeFields（镜像函数）', code.includes('getSkillRangeFields(skill)'));
  ok('读侧不再用 min_range + bonus_range 当上限', !/\(skill\.min_range\s*\|\|\s*1\)\s*\+\s*\(skill\.bonus_range/.test(code));
  ok('保存侧不再写死 min_range=1（代码行）', !/\.min_range\s*=\s*1\b/.test(code));
  ok('保存侧按「上限 − 基准」折算', /targetMax\s*-\s*baseRange/.test(code));
  ok('允许负加成（比基准短的词条不得被裁成基准）', /bonus_range\s*=\s*targetMax\s*-\s*baseRange/.test(code));
  ok('自动类保存时加成归零（否则会被加载期硬闸拒绝）', /cat === 'auto'/.test(code) && /base\.bonus_range\s*=\s*0/.test(code));
}

// ─────────────────────────────────────────────
console.log(`\n射程往返门禁：${pass} 项通过，${failures.length} 项失败`);
if (failures.length) {
  console.error('\n失败清单：');
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}
console.log('结论：废止射程字段不再落库；全库 43 条「读完再存」射程逐格不变。');
