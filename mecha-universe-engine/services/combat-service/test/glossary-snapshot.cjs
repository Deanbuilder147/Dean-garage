#!/usr/bin/env node
/**
 * glossary-snapshot.cjs — T-07 词条快照测试网 + 同种子回放对账
 *
 * 阶段二第一前置项（2026-12-01）。纯增量测试基建，**不修改任何生产代码**。
 *
 * 用法：
 *   node services/combat-service/test/glossary-snapshot.cjs --update              生成/更新基线
 *   node services/combat-service/test/glossary-snapshot.cjs --check               回归对账（默认；差异→exit 1）
 *   node services/combat-service/test/glossary-snapshot.cjs --verify-sensitivity  自证「抓得住真实回归」
 *
 * 设计要点（吸取阶段一 assertPhaseKeys 恒真自检的教训）：
 *   1. 固定种子 DiceService.setSeed 执行全部词条；每次执行前重置，逐条隔离。
 *   2. 快照只取稳定标量字段，绝不纳入 Date.now()/随机 id（buffManager:311、
 *      effectExecutor:1693 会生成，故 statuses 仅保留 on/mod/v）。
 *   3. 内建「未播种随机调用计数」：临时包裹 Math.random 只计数不改返回值。
 *      实测 助攻/守护 走 buffManager.cjs:311 生成 status 实例 id（urc=1），
 *      但该 id 未纳入快照字段、双跑一致，故登记进 KNOWN_UNSEEDED_RANDOM 白名单。
 *      白名单外的任何新直调一律 FAIL，且 --update 拒绝将其洗进基线（红线不放水）。
 *   4. --check 内建同种子双跑确定性校验；并比对配置指纹，配置变更显性提示。
 *   5. --verify-sensitivity 是**反恒真自证**：对真实结果注入 4 类变异，
 *      逐一断言 diff 函数必须报差异；再换种子断言敏感词条结果确实变化。
 *      若某类变异「改了却仍判通过」，则测试网无效，直接 FAIL。
 *   6. --check 亦内建一次「换种子敏感性」断言（P2-1 整改）：若 43 条在
 *      两粒不同种子下结果完全一致，说明骰点/随机链路已退化（例如
 *      DiceService.roll 被冻结为常量），--check 直接 FAIL。避免日常只跑
 *      --check 时漏掉骰点链路整体退化。
 *
 * 已知边界（如实登记，不隐瞒）：
 *   1. 快照覆盖的是 executeUniversalSkill 单条结算路径，不含完整战斗多回合、
 *      不含 pendingResolvers / reactionHooks 的全局 Math.random 直调路径。
 *   2. 43 条词条共享同一 (SEED_TAG, round=1, step=0) 种子起点，只覆盖单一
 *      骰点分支（如扫射 1-3 / 4-6 仅覆盖 3 这一支），非多回合 / 多骰点
 *      序列组合。属覆盖范围窄，非不稳定来源（P2-2 补登）。
 */
'use strict';

// P3-3 整改：本脚本是独立 CLI（顶层覆写 console.warn、多处 process.exit），
// 若被 require 进长驻进程会吞掉宿主告警并杀掉宿主。放在所有 require/覆写之前。
if (require.main !== module) {
  throw new Error('[T07] glossary-snapshot.cjs 只能作为独立 CLI 执行，禁止被 require');
}

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const BASELINE_PATH = path.resolve(__dirname, '__snapshots__/glossary-snapshot.baseline.json');
const SEED_TAG = 'T07-SNAPSHOT-V1';
const ALT_SEED_TAG = 'T07-SNAPSHOT-ALT';
const SCHEMA = 'glossary-snapshot/v1';

/**
 * 已登记的「未播种随机直调」白名单（2026-12-01 实测定位）。
 *
 * 助攻 / 守护 走 SkillExecutor._executeBuffSkill → BuffManager.buildStatusInstance
 * (buffManager.cjs:311)，该处用 `Date.now() + Math.random()` 生成 status 实例 id。
 * 该 id **未被纳入快照字段**（normalize 只保留 on/mod/v），故随机值不渗入对账结果，
 * 双跑仍完全一致 —— 已由 --check 第 1 项与 --verify-sensitivity 证明。
 *
 * 红线不放水：任何白名单外的新直调词条一律视为回归并 FAIL；
 * --update 亦拒绝把新直调洗进基线。若将来这些 id 需要进入快照，
 * 须先把 id 生成接入 DiceService（登记为迁出清单 T-11）。
 */
// ★ T-11（2026-12-01）：白名单已清空。
//   助攻/守护 的 status 实例 id 已由 Date.now()+Math.random() 改为确定性组成
//   （'st_'+skillType+'_'+appliesOn+'_'+actionType，见 buffManager.cjs:311），
//   二者不再产生未播种随机直调（urc=0），故不再有需要豁免的词条。
//   空白名单意味着「全部词条结算都必须在已播种随机源内」：任何新未播种直调
//   都会被 --check 判 FAIL、被 --update 拒绝洗进基线（红线不放水）。
const KNOWN_UNSEEDED_RANDOM = Object.freeze([]);

// 引擎自带防御校验告警会持续刷屏（limit_scope MATCH / timing.trigger manual）。
// 不丢弃：收集进数组，必要时可查，符合「零静默」。
const capturedWarnings = [];
const origWarn = console.warn;
console.warn = (...args) => { capturedWarnings.push(args.map(String).join(' ')); };

const SkillExecutor = require(path.join(CORE, 'skillExecutor.cjs'));
const { getGlossaryConfig } = require(path.join(CORE, 'configLoader.cjs'));
const DiceService = require(path.join(CORE, 'diceService.cjs'));

// ── 未播种随机源探测（只计数，不改返回值，不改变行为） ──
let unseededRandomCalls = 0;
const origMathRandom = Math.random;
function withRandomCount(fn) {
  unseededRandomCalls = 0;
  Math.random = function (...a) {
    unseededRandomCalls++;
    return origMathRandom.apply(this, a);
  };
  try { return fn(); } finally { Math.random = origMathRandom; }
}

// ── 固定布阵（与 scripts/test-glossary-entry.cjs 完全一致，保证快照可比） ──
function U(id, faction, q, r) {
  return {
    id, unitId: id, q, r, hp: 20, max_hp: 20, attack: 10, melee: 10, ranged: 10,
    defense: 0, armor: 0, mobility: 0, faction, role: 'attack',
    statusEffects: [], skills: [], _meta: {},
  };
}

/** 结算结果规范化：只保留稳定字段 */
function normalize(r, caster) {
  const targets = (r && r.targets) || [];
  return {
    triggered: !!(r && r.triggered),
    dmg: targets.reduce((a, t) => a + (t.finalDamage || 0), 0)
      || (r && (r.final_damage || r.finalDamage)) || 0,
    heal: (r && r.heal_amount) || 0,
    n: targets.length,
    tds: targets.map(t => t.finalDamage || 0),
    // 故意不取 id：buffManager.cjs:311 的 id 含 Date.now() + Math.random，不稳定
    st: (caster.statusEffects || []).map(s => ({ on: s.applies_on, mod: s.modifier, v: s.value })),
    msg: (r && r.message) || '',
    err: (r && r.__error) || null,
    urc: unseededRandomCalls,
  };
}

function runOne(cfg, key, seedTag) {
  const c = U('c', 'earth', 0, 0);
  const e1 = U('e1', 'maxion', 2, 0);
  const e2 = U('e2', 'maxion', 3, 0);
  const e3 = U('e3', 'maxion', 4, 0);
  const a1 = U('a1', 'earth', 1, 0);
  const all = [c, e1, e2, e3, a1];
  const sk = cfg.skills[key];
  const tf = sk.target_filter || (sk.engine_meta && sk.engine_meta.target_filter) || 'enemy';
  const act = sk.action_type;
  const ts = sk.target_scope || (sk.engine_meta && sk.engine_meta.target_scope);
  const target = (ts === 'self' || act === 'buff') ? c : (tf === 'ally' || act === 'heal') ? a1 : e1;

  let r;
  DiceService.setSeed(seedTag, 1, 0);
  try {
    r = withRandomCount(() => {
      const exec = new SkillExecutor();
      try {
        return exec.executeUniversalSkill(key, c, target,
          { allUnits: all, battleState: { terrainDefs: {} } }, null);
      } catch (e) {
        return { __error: e.message };
      }
    });
  } finally {
    DiceService.setSeed(null); // 复位，绝不污染其他调用方
  }
  return normalize(r, c);
}

function collect(seedTag) {
  const cfg = getGlossaryConfig(true) || {};
  const keys = Object.keys(cfg.skills || {});
  const entries = {};
  for (const k of keys) entries[k] = runOne(cfg, k, seedTag);
  return { cfg, keys, entries };
}

function fingerprint(cfg) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(cfg.skills || {}))
    .digest('hex');
}

/** 逐字段差异比对；返回人类可读差异清单 */
function diffEntries(base, cur) {
  const diffs = [];
  const keys = new Set([...Object.keys(base || {}), ...Object.keys(cur || {})]);
  for (const k of [...keys].sort()) {
    if (!(k in (base || {}))) { diffs.push(`+ 新增词条 ${k}`); continue; }
    if (!(k in (cur || {}))) { diffs.push(`- 缺失词条 ${k}`); continue; }
    const a = base[k], b = cur[k];
    const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const f of [...fields].sort()) {
      const av = JSON.stringify(a[f]), bv = JSON.stringify(b[f]);
      if (av !== bv) diffs.push(`~ ${k}.${f}: 基线 ${av} → 当前 ${bv}`);
    }
  }
  return diffs;
}

function checkDeterminism() {
  const a = collect(SEED_TAG), b = collect(SEED_TAG);
  const bad = a.keys.filter(k => JSON.stringify(a.entries[k]) !== JSON.stringify(b.entries[k]));
  const urc = a.keys.filter(k => a.entries[k].urc > 0);
  return { bad, urc, entries: a.entries, keys: a.keys, cfg: a.cfg };
}

// ── 命令实现 ──
function cmdUpdate() {
  const d = checkDeterminism();
  if (d.bad.length) {
    origWarn(`[T07] 拒绝生成基线：${d.bad.length} 条非确定性 → ${d.bad.join(', ')}`);
    process.exit(1);
  }
  // 拒绝把白名单外的新直调「洗」进基线（否则红线可被 --update 绕过）
  const unknownUrc = d.urc.filter(k => !KNOWN_UNSEEDED_RANDOM.includes(k));
  if (unknownUrc.length) {
    origWarn(`[T07] 拒绝生成基线：出现白名单外的未播种随机直调 → ${unknownUrc.join(', ')}`);
    origWarn('       须先接入 DiceService，或在源码定位并证明稳定后显式登记进 KNOWN_UNSEEDED_RANDOM。');
    process.exit(1);
  }
  const baseline = {
    schema: SCHEMA,
    seedTag: SEED_TAG,
    configFingerprint: fingerprint(d.cfg),
    skillCount: d.keys.length,
    unseededRandomEntries: d.urc,
    generatedAt: new Date().toISOString(),
    entries: d.entries,
  };
  fs.mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n', 'utf-8');
  // 写出后立即自复现，防止「基线本身不可复现」
  const again = collect(SEED_TAG);
  const selfDiff = diffEntries(baseline.entries, again.entries);
  console.log(`[T07] 基线已写入: ${path.relative(process.cwd(), BASELINE_PATH)}`);
  console.log(`[T07] 词条 ${d.keys.length} 条 | 未播种随机词条 ${d.urc.length} 条 | 双跑一致 ✅`);
  console.log(`[T07] 写后自复现: ${selfDiff.length === 0 ? '✅ 零差异' : '❌ ' + selfDiff.join(' | ')}`);
  console.log(`[T07] 引擎告警收集 ${capturedWarnings.length} 条（防御校验，非致命）`);
  process.exit(selfDiff.length === 0 ? 0 : 1);
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) {
    console.error('[T07] 基线不存在，请先运行 --update');
    process.exit(2);
  }
  return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf-8'));
}

function cmdCheck() {
  const base = readBaseline();
  if (base.schema !== SCHEMA) { console.error('[T07] 基线 schema 不匹配:', base.schema); process.exit(2); }
  const d = checkDeterminism();

  let failed = false;
  // 1) 确定性
  if (d.bad.length) {
    console.log(`❌ 同种子双跑不一致 ${d.bad.length} 条: ${d.bad.join(', ')}`);
    failed = true;
  } else {
    console.log(`✅ 同种子双跑一致（${d.keys.length} 条）`);
  }
  // 2) 未播种随机源：白名单外一律 FAIL（红线不放水）
  const unknownUrc = d.urc.filter(k => !KNOWN_UNSEEDED_RANDOM.includes(k));
  if (unknownUrc.length) {
    console.log(`❌ 白名单外的新未播种随机直调 ${unknownUrc.length} 条: ${unknownUrc.join(', ')}`);
    console.log('   → 这些词条无法回放，须先接入 DiceService 或显式登记并证明稳定。');
    failed = true;
  } else if (d.urc.length) {
    console.log(`✅ 已登记白名单内直调 ${d.urc.length} 条: ${d.urc.join(', ')}`);
    console.log('   → 来源 buffManager.cjs:311 的 status 实例 id（Date.now+Math.random），');
    console.log('     未纳入快照字段，双跑一致已证明随机值不渗入对账结果；登记为 T-11 待接入。');
  } else {
    console.log('✅ 全部词条结算均在已播种随机源内（urc=0）');
  }
  // 3) 配置指纹
  const fp = fingerprint(d.cfg);
  if (fp !== base.configFingerprint) {
    console.log('⚠ 词条配置指纹已变更（可能为有意改动，也可能是回归，须人工确认）');
    console.log(`  基线 ${base.configFingerprint.slice(0, 16)}… → 当前 ${fp.slice(0, 16)}…`);
  } else {
    console.log('✅ 配置指纹与基线一致');
  }
  if (d.keys.length !== base.skillCount) {
    console.log(`❌ 词条数变化: 基线 ${base.skillCount} → 当前 ${d.keys.length}`);
    failed = true;
  }
  // 4) 逐字段对账
  const diffs = diffEntries(base.entries, d.entries);
  if (diffs.length) {
    console.log(`❌ 快照回归 ${diffs.length} 处:`);
    diffs.slice(0, 40).forEach(x => console.log('   ' + x));
    if (diffs.length > 40) console.log(`   … 另有 ${diffs.length - 40} 处`);
    failed = true;
  } else {
    console.log(`✅ 快照逐字段对账通过（${d.keys.length} 条 × 9 字段）`);
  }
  // 5) 换种子敏感性（P2-1 整改：防止骰点链路退化时 --check 单独跑仍 PASS）
  //    比较同一次运行的两粒种子结果，不依赖磁盘基线，避免基线过期造成假性满足。
  const alt = collect(ALT_SEED_TAG);
  const changed = d.keys.filter(k => JSON.stringify(d.entries[k]) !== JSON.stringify(alt.entries[k]));
  if (changed.length === 0) {
    console.log('❌ 换种子后全部词条结果完全不变：骰点/随机链路疑似退化（如 DiceService.roll 被冻结为常量）');
    console.log('   → 请检查 diceService.cjs / skillExecutor.cjs 的掷骰链路，或运行 --verify-sensitivity 复核。');
    failed = true;
  } else {
    console.log(`✅ 换种子产生可观测差异（${changed.length} 条），随机链路敏感`);
  }
  console.log(`[T07] 引擎告警收集 ${capturedWarnings.length} 条（防御校验，非致命）`);
  console.log(failed ? '\n[T07] 结果: FAIL' : '\n[T07] 结果: PASS');
  process.exit(failed ? 1 : 0);
}

/** 反恒真自证：证明 diff 与快照确实抓得住真实变化 */
function cmdVerifySensitivity() {
  const base = readBaseline();
  const d = checkDeterminism();
  const results = [];

  // A. 4 类变异，逐一断言 diff 必须报差异
  const sampleKey = d.keys[0];
  const original = JSON.parse(JSON.stringify(base.entries));
  const variants = [
    ['数值改动', e => { e[sampleKey].dmg = (Number(e[sampleKey].dmg) || 0) + 999; }],
    ['触发态翻转', e => { e[sampleKey].triggered = !e[sampleKey].triggered; }],
    ['字段删除', e => { delete e[sampleKey].msg; }],
    ['词条缺失', e => { delete e[sampleKey]; }],
  ];
  for (const [label, mutate] of variants) {
    const tampered = JSON.parse(JSON.stringify(original));
    mutate(tampered);
    const caught = diffEntries(original, tampered).length > 0;
    results.push([`变异可检出 · ${label}`, caught]);
  }

  // B. 完全一致的副本必须零差异（防止 diff 恒真「见谁都报错」）
  results.push(['未改动时零误报', diffEntries(original, JSON.parse(JSON.stringify(original))).length === 0]);

  // C. 同种子双跑一致
  results.push([`同种子双跑确定（${d.keys.length} 条）`, d.bad.length === 0]);

  // D. 换种子后，至少 1 条敏感词条与同一次运行结果不同 —— 证明快照真能反映执行变化
  //    P3-2 整改：比较 d.entries（本次运行）vs alt.entries（另一粒种子），
  //    不再用磁盘基线，避免基线过期/被篡改时假性满足。
  const alt = collect(ALT_SEED_TAG);
  const changed = d.keys.filter(k => JSON.stringify(d.entries[k]) !== JSON.stringify(alt.entries[k]));
  results.push([`换种子产生可观测差异（${changed.length} 条）`, changed.length > 0]);

  // E. 未播种随机源：白名单外必须为空（新增直调必被抓）
  const unknownUrc = d.urc.filter(k => !KNOWN_UNSEEDED_RANDOM.includes(k));
  results.push(['白名单外无新增随机直调', unknownUrc.length === 0]);
  // F/G 防「空集恒真」（P3-1 整改）：先断言白名单条目数 == 实测 urc 集合，
  // 且每个白名单词条确在本次结果中，再遍历常量本身（不是 d.urc.every(...)）。
  // ★ T-11：白名单已清空（助攻/守护 的 status id 已确定性化，不再有未播种直调）。
  //   空白名单时改为断言「全量无未播种直调」（urc=0），仍具判别力而非空集恒真。
  const urcSet = new Set(d.urc);
  const whitelistIntact = KNOWN_UNSEEDED_RANDOM.length === 0
    ? d.urc.length === 0
    : (KNOWN_UNSEEDED_RANDOM.length === d.urc.length
        && KNOWN_UNSEEDED_RANDOM.every(k => urcSet.has(k) && !!d.entries[k]));
  // F. 白名单内词条的随机值确实未渗入快照（同种子双跑逐条证明）；
  //    空白名单时等价于「全量无未播种直调」（urc=0）。
  const whiteStable = whitelistIntact && KNOWN_UNSEEDED_RANDOM.every(k => {
    const a = runOne(d.cfg, k, SEED_TAG);
    const b = runOne(d.cfg, k, SEED_TAG);
    return JSON.stringify(a) === JSON.stringify(b);
  });
  results.push([
    KNOWN_UNSEEDED_RANDOM.length === 0
      ? '全量无未播种随机直调（urc=0，T-11 已消除白名单）'
      : `白名单 ${KNOWN_UNSEEDED_RANDOM.length} 条在册且随机值未渗入快照（逐条双跑一致）`,
    whiteStable,
  ]);
  // G. 快照字段集合稳定：绝不含 id / 时间戳类字段（否则白名单「未渗入」证明不成立）
  //    注：助攻/守护 自身吃已播种骰子，换种子结果本就应变化，故不在此断言「不漂移」。
  //    空白名单时改为校验**全部**词条的字段集合（非空集恒真）。
  const STABLE_FIELDS = ['triggered', 'dmg', 'heal', 'n', 'tds', 'st', 'msg', 'err', 'urc'].sort();
  const fieldsClean = KNOWN_UNSEEDED_RANDOM.length === 0
    ? d.keys.every(k => JSON.stringify(Object.keys(d.entries[k]).sort()) === JSON.stringify(STABLE_FIELDS))
    : (whitelistIntact && KNOWN_UNSEEDED_RANDOM.every(k =>
        JSON.stringify(Object.keys(d.entries[k]).sort()) === JSON.stringify(STABLE_FIELDS)));
  results.push([
    KNOWN_UNSEEDED_RANDOM.length === 0
      ? '全部词条快照字段集合稳定（无 id/时间字段）'
      : '白名单内词条快照字段集合稳定（无 id/时间字段）',
    fieldsClean,
  ]);

  let ok = true;
  console.log('=== T-07 反恒真自证（证明测试网不是摆设）===');
  for (const [label, pass] of results) {
    console.log(`${pass ? '✅' : '❌'} ${label}`);
    if (!pass) ok = false;
  }
  console.log(`\n[T07] 敏感度自证: ${ok ? 'PASS' : 'FAIL'}（${results.filter(r => r[1]).length}/${results.length} 项）`);
  process.exit(ok ? 0 : 1);
}

// ── 入口 ──
const arg = process.argv[2] || '--check';
if (arg === '--update') cmdUpdate();
else if (arg === '--check') cmdCheck();
else if (arg === '--verify-sensitivity') cmdVerifySensitivity();
else {
  console.error('用法: node glossary-snapshot.cjs [--update|--check|--verify-sensitivity]');
  process.exit(2);
}
