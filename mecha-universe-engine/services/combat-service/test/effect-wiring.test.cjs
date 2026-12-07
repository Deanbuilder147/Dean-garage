/**
 * effect-wiring.test.cjs — 全词条接线探针（2026-12-01 契约收口 / 当日口径修正）
 * ------------------------------------------------------------------
 * 背景：
 *   T-07 快照测试网核对的是「配置指纹 / 结算字段稳定性」，不检查
 *   「词条声明的效果能否被路由到有消费端的处理逻辑」。投掷与专注射击因此
 *   长期存在「状态写不出 / 写出后伤害公式也不读」的隐性断链，只能靠人工调试发现。
 *
 * ★ 当日口径修正：
 *   初版探针把 cfg.skills[*].tree[*].atoms 全量当作「效果」去要求
 *   effectExecutor 的 Handler，导致 8 个假阳性（on_attacked / trigger /
 *   roll_segment / post_melee_damage / when_both_in_range / on_damage_dealt /
 *   on_airdrop_received / on_kill）。核对引擎源码后确认这是**分类错配**：
 *     - tree 是六段式结构骨架，atoms 分两类：
 *       · WHEN / IF / ROLL 段 = 声明性原子（时机 / 条件 / 骰子）。
 *         skillExecutor._walkPhaseTree 明确「WHEN 仅记录」「ROLL 自身 atoms
 *         不产生副作用」「IF 只取 type==='condition'」；tagCompiler.compile
 *         把它们编译成 trigger.phase / conditions / dice，从不送 executeSync。
 *       · DO / AFTER / COST 段 = 效果原子，经 atomRegistry.resolveAll 翻译后
 *         才送 effectExecutor.executeSync（_walkPhaseTree.runAtoms）。
 *     - 且 configTagBridge.isPlaceholderTree 会整棵跳过「DO 段全为 value=0
 *       status 占位原子」的 2026-09-21 离线迁移占位桩。
 *     - effectExecutor._collectEntryEffects 的 v2 tree 兼容读的是 seg.effects
 *       而非 seg.atoms。
 *   因此探针必须按「执行链效果」与「结构声明原子」两条真相分别断言，
 *   而不是拿 handler 表去要求声明原子。
 *
 * 本探针覆盖全部词条，分五层断言：
 *   1. 路由层：执行链效果经别名分流后必须有真实 Handler（拦住「按字段猜错通道」）；
 *   2. 锚点层：声明 applies_on 的效果，锚点必须出现在消费端白名单
 *      （白名单从 damagePipe / skillExecutor / buffManager 源码的
 *        getMatchingStatus 调用反向提取，绝不手写副本，避免「配置写了、公式没读」）；
 *   3. 执行层：状态类效果用最小战场上下文实跑一次，必须成功并真实写回状态；
 *   4. 战报层：骰分支内的失败效果必须逐条透出，不得压成数量；
 *   5. 结构层：声明段原子不得携带效果字段（防「效果误写进 WHEN/IF/ROLL 静默
 *      丢失」），相位必须合法，未接线语义键用棘轮冻结、只减不增。
 *
 * 反恒真自证：故意构造坏效果 / 坏结构，验证各层探针确实会报警。
 * 若探针恒真（永远通过），自证失败，测试网本身即不可信。
 *
 * 运行：node services/combat-service/test/effect-wiring.test.cjs
 * 已纳入根目录 npm run test:glossary 一键回归。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const effectExecutor = require(path.join(CORE, 'effectExecutor.cjs'));
const configLoader = require(path.join(CORE, 'configLoader.cjs'));
// ★ 当日：契约清单与原子分类统一来自 engineContract.cjs，
//   探针 / 加载期校验 / 后端接口 / 编辑器四方同源，杜绝两套分类逻辑漂移
const EC = require(path.join(CORE, 'engineContract.cjs'));

/* ── 契约常量统一来自 engineContract.cjs（唯一真相源） ───────────── */
const CONTRACT = EC.buildContract();
const DECL_CATEGORIES = new Set(CONTRACT.declCategories);
const EFFECT_ONLY_FIELDS = CONTRACT.effectOnlyFields;
const LEGACY_STRUCT_KEYS = CONTRACT.legacyStructKeys;
const LEGACY_NON_STRING_TYPE = CONTRACT.legacyNonStringType;

function routeOf(effect) {
  const { type, ...params } = effect;
  return effectExecutor._resolveHandlerType(type, params).handlerType;
}
function hasHandler(handlerType) {
  return Object.prototype.hasOwnProperty.call(effectExecutor.handlers, handlerType);
}
const U = (id, faction, q, r) => ({
  id, faction, q, r, hp: 30, max_hp: 30, mobility: 6,
  melee: 10, ranged: 14, attack: 14, statusEffects: [], _meta: {},
});

// 装载期防御校验告警较多（与 T-07 同源），收集后静默，避免刷屏掩盖探针结论
const _warn = console.warn;
let warnings = [];
console.warn = (...a) => { warnings.push(a.join(' ')); };
const cfg = configLoader.getGlossaryConfig();
console.warn = _warn;

const ANCHORS = new Set(CONTRACT.anchors);
const { EXEC, STRUCT, PLACEHOLDER, skipped } = EC.collectAtoms(cfg.skills || {});

console.log(`[接线探针] 词条 ${Object.keys(cfg.skills || {}).length} 条 | 执行链效果 ${EXEC.length} 处 | 结构声明原子 ${STRUCT.length} 处 | 占位桩 ${PLACEHOLDER.length} 处 | 非字符串 type ${skipped.length} 处`);
console.log(`[接线探针] 消费端锚点（源码自动提取）：${[...ANCHORS].sort().join('、')}`);
console.log(`[接线探针] 装载期告警 ${warnings.length} 条（防御校验，非致命）`);

/* ── 1. 路由层 ─────────────────────────────────────────────────── */
test('路由层：执行链每个效果经别名分流后都有真实 Handler', () => {
  assert.ok(EXEC.length > 0, '必须枚举到执行链效果，否则探针恒真');
  const broken = EXEC.filter(({ e }) => !hasHandler(routeOf(e)))
    .map(({ key, where, e }) => `${key}/${where}/${e.type} → ${routeOf(e)}`);
  assert.deepStrictEqual(broken, [], `以下执行链效果无 Handler：\n${broken.join('\n')}`);
});

/* ── 2. 锚点层 ─────────────────────────────────────────────────── */
test('锚点层：所有 applies_on 声明都在消费端白名单内', () => {
  const declared = EXEC.filter(({ e }) => e.applies_on);
  assert.ok(declared.length > 0, '必须存在带锚点的效果，否则探针恒真');
  const orphan = declared.filter(({ e }) => !ANCHORS.has(e.applies_on))
    .map(({ key, where, e }) => `${key}/${where} → ${e.applies_on}`);
  assert.deepStrictEqual(orphan, [], `以下锚点无人消费：\n${orphan.join('\n')}`);
});

/* ── 3. 执行层 ─────────────────────────────────────────────────── */
test('执行层：状态类效果实跑成功且真实写回状态', () => {
  const statusEffects = EXEC.filter(({ e }) =>
    (e.type === 'status' || e.type === 'apply_status') && e.applies_on);
  assert.ok(statusEffects.length > 0, '必须存在状态类效果，否则探针恒真');
  for (const { key, where, e } of statusEffects) {
    const caster = U('c', 'earth', 0, 0);
    const target = U('t', 'maxion', 2, 0);
    const ally = U('a', 'earth', 3, 0);
    const ctx = {
      unit: caster, target, targetUnit: target, source: caster,
      attacker: caster, skillType: key, allUnits: [caster, target, ally],
    };
    const r = effectExecutor.executeSync([e], ctx);
    assert.strictEqual(r.applied.length, 1, `${key}/${where} 必须产出一个结算项`);
    assert.notStrictEqual(r.applied[0].success, false,
      `${key}/${where} 状态效果执行失败：${r.applied[0].reason}`);
    const written = [caster, target, ally].some((u) => (u.statusEffects || []).length > 0);
    assert.ok(written, `${key}/${where} 执行成功但未写回任何状态（伪成功）`);
  }
});

/* ── 4. 战报层 ─────────────────────────────────────────────────── */
test('战报层：骰分支内的失败效果必须逐条透出，不得压成数量', () => {
  const SkillExecutor = require(path.join(CORE, 'skillExecutor.cjs'));
  const exec = new SkillExecutor();
  const caster = U('c', 'earth', 0, 0);
  const target = U('t', 'maxion', 2, 0);
  const uf = {
    roll: {
      segments: [{
        lower: 1, upper: 6, label: '坏分支',
        effects: [{ type: 'status', value: 5, duration: 1, target: 'target' }],
      }],
    },
  };
  const out = exec._resolveRollSegments('probe', caster, target, uf, 3, { allUnits: [caster, target] }, {});
  assert.ok(out.failures.length > 0, '失败效果必须进入 failures');
  assert.ok(out.log.some((l) => String(l).includes('失败')), '日志必须含失败明细');
  assert.ok(out.log.some((l) => String(l).includes('成功 0')), '日志必须区分成功/失败数量');
});

/* ── 5. 结构层：防「效果误写进声明段而静默丢失」 ───────────────── */
test('结构层：六段相位合法，无未知相位', () => {
  assert.ok(STRUCT.length > 0, '必须枚举到结构声明原子，否则探针恒真');
  const bad = STRUCT.filter((s) => s.badPhase)
    .map((s) => `${s.key}/${s.phase}/${s.atom.type}`);
  assert.deepStrictEqual(bad, [], `以下原子位于未知相位（引擎会静默跳过）：\n${bad.join('\n')}`);
});

test('结构层：声明段不得携带效果专属字段（防效果静默丢失）', () => {
  const leaked = STRUCT.filter(({ atom }) =>
    EFFECT_ONLY_FIELDS.some((f) => Object.prototype.hasOwnProperty.call(atom, f)))
    .map(({ key, phase, atom }) => `${key}/${phase}/${atom.type}`);
  assert.deepStrictEqual(leaked, [],
    `以下声明段原子携带效果字段，会被 _walkPhaseTree 跳过而静默丢失：\n${leaked.join('\n')}`);
});

test('结构层：未接线语义键棘轮冻结，不得新增', () => {
  const known = new Set([...CONTRACT.knownPhases, ...CONTRACT.ifAtomKeys, ...DECL_CATEGORIES]);
  const unregistered = [...new Set(STRUCT.map((s) => s.sem).filter((s) => !known.has(s)))].sort();
  const newOnes = unregistered.filter((s) => !LEGACY_STRUCT_KEYS.includes(s));
  assert.deepStrictEqual(newOnes, [],
    `新增未接线结构键（必须先去 phaseRegistry 接线或显式记账）：\n${newOnes.join('\n')}`);
  assert.ok(unregistered.length <= LEGACY_STRUCT_KEYS.length,
    `未接线结构键数量不得增长：当前 ${unregistered.length} / 基线 ${LEGACY_STRUCT_KEYS.length}`);
  assert.ok(skipped.length <= LEGACY_NON_STRING_TYPE,
    `对象型 type 数量不得增长：当前 ${skipped.length} / 基线 ${LEGACY_NON_STRING_TYPE}`);
});

/* ── 加载期校验器一致性：探针与装载期必须用同一套真相 ─────────── */
test('加载期校验器：当前全库零违规，且与探针检查同一批原子', () => {
  const r = EC.validateSkillEffects(cfg.skills || {});
  assert.strictEqual(r.available, true, '契约源必须可用，否则校验器形同虚设');
  assert.ok(r.checked > 0, '必须真的校验了原子，否则校验器恒真');
  assert.deepStrictEqual(r.violations, [], `加载期拒绝清单异常：\n${JSON.stringify(r.violations)}`);
  assert.strictEqual(r.checked, EXEC.length + STRUCT.length,
    '校验器与探针必须检查同一批原子，数量不一致即两套分类逻辑已漂移');
});

/* ── 反恒真自证：证明探针不是摆设 ─────────────────────────────── */
test('自证·未知效果类型会被路由层拒绝', () => {
  const bad = { type: 'definitely_not_a_handler', value: 1 };
  assert.strictEqual(hasHandler(routeOf(bad)), false);
});

test('自证·未知锚点会被锚点层拒绝', () => {
  assert.strictEqual(ANCHORS.has('definitely_not_an_anchor'), false);
  assert.ok(ANCHORS.size >= 6, '消费端锚点必须能被源码提取，否则白名单为空导致探针失真');
});

test('自证·状态效果误删 applies_on 会被路由层拒绝（复现字段级回归）', () => {
  // 模拟投掷效果被误删 applies_on 后的形态：只剩 modifier / value
  const corrupted = { type: 'status', modifier: 'vulnerability', value: 5, duration: 1, target: 'area_2' };
  assert.strictEqual(hasHandler(routeOf(corrupted)), false);
});

test('自证·状态效果缺字段时执行层显式失败且状态未写回', () => {
  const caster = U('c', 'earth', 0, 0);
  const target = U('t', 'maxion', 2, 0);
  const r = effectExecutor.executeSync(
    [{ type: 'status', value: 5, duration: 1, target: 'target' }],
    { unit: caster, target, targetUnit: target, source: caster, skillType: 'probe', allUnits: [caster, target] });
  assert.strictEqual(r.applied[0].success, false);
  assert.strictEqual(caster.statusEffects.length + target.statusEffects.length, 0);
});

test('自证·未改动时零误报（正常状态效果全部通过三层探针）', () => {
  const normal = { type: 'status', applies_on: 'damage_taken', modifier: 'vulnerability', value: 5, duration: 1, target: 'area_2' };
  assert.strictEqual(hasHandler(routeOf(normal)), true);
  assert.strictEqual(ANCHORS.has(normal.applies_on), true);
});

test('自证·效果原子误写进 WHEN 段会被结构层拒绝', () => {
  const bad = { type: 'trigger', atom_key: 'pre_attack', applies_on: 'damage_taken', value: 5 };
  assert.ok(EFFECT_ONLY_FIELDS.some((f) => Object.prototype.hasOwnProperty.call(bad, f)),
    '构造的效果误写样本必须能被结构层识别，否则该层探针恒真');
});

test('自证·新增未接线结构键会被棘轮拒绝', () => {
  const known = new Set([...CONTRACT.knownPhases, ...CONTRACT.ifAtomKeys, ...DECL_CATEGORIES]);
  const fake = 'a_brand_new_unwired_key';
  assert.strictEqual(known.has(fake), false);
  assert.strictEqual(LEGACY_STRUCT_KEYS.includes(fake), false);
});

test('自证·加载期校验器会拒绝五类坏数据，合法样本零误报', () => {
  const bad = {
    a_unknown: { effects: [{ type: 'definitely_not_a_handler', value: 1 }] },
    b_orphan: { effects: [{ type: 'status', applies_on: 'not_an_anchor', value: 5 }] },
    c_status: { effects: [{ type: 'status', value: 5, duration: 1, target: 'target' }] },
    d_leak: { tree: [{ phase: 'WHEN', atoms: [{ type: 'trigger', applies_on: 'damage_taken', value: 5 }] }] },
    e_badphase: { tree: [{ phase: 'WHAT_EVER', atoms: [{ type: 'trigger' }] }] },
  };
  const r = EC.validateSkillEffects(bad);
  assert.strictEqual(r.violations.length, 5, `五类坏数据必须全部被检出，实际 ${r.violations.length}`);
  const good = EC.validateSkillEffects({
    f_good: { effects: [{ type: 'status', applies_on: 'damage_taken', value: 5, duration: 1, target: 'target' }] },
  });
  assert.deepStrictEqual(good.violations, [], '合法状态效果不得误报');
});

test('自证·探针与加载期校验器对同一坏效果同时报警', () => {
  const badEffect = { type: 'status', modifier: 'vulnerability', value: 5, duration: 1 };
  const badSkill = { probe_bad: { effects: [badEffect] } };
  assert.strictEqual(hasHandler(routeOf(badEffect)), false, '探针必须判定为无处理器');
  assert.ok(EC.validateSkillEffects(badSkill).violations.length > 0, '加载期校验器必须同时拒绝');
});

/* ── T-44：同名双表示清单（展示层去重的唯一依据） ────────────────── */
// ★ M49-B（2026-12-07）：7 组同名双份已合并（档案并入英文条目的 design_record、中文键删除），
//   清单由 9 对收敛为 2 对（投掷 / 专注射击，因 roll.segments 含 live applies_on 待 S3）。
// ★ M50（2026-12-07）：最后 2 对也按《词条设计-2026-12-07》4.2 / 6.4 取消掷骰后并入英文条目，
//   同名双表示**归零**（9 → 2 → 0）。全库口径同步 36 → 34。
test('契约清单·同名双表示归零（9→2→0），探针仍按全库 33 条检查', () => {
  const pairs = CONTRACT.duplicatePairs || [];
  assert.strictEqual(pairs.length, 0, `同名双表示应已归零，实际 ${pairs.length} 对（双份又复活了？）`);
  const runtimeKeys = EC.consumedSkillKeys();
  assert.ok(runtimeKeys.size >= 9, '必须能从引擎源码反向提取到运行时键，否则权威键判定不可信');
  for (const p of pairs) {
    assert.strictEqual(p.keys.length, 2, `${p.name} 应为一对两键`);
    assert.strictEqual(p.inferred, false, `${p.name} 的权威键必须有源码硬编码消费证据，不得靠推定`);
    assert.ok(runtimeKeys.has(p.authoritativeKey), `${p.name} 权威键 ${p.authoritativeKey} 未在源码检出`);
    assert.ok(p.keys.includes(p.authoritativeKey));
    assert.strictEqual(p.specKeys.length, 1);
  }
  // 与配置实际按显示名分组逐字核对，禁止手写清单漂移
  const groups = new Map();
  for (const [k, v] of Object.entries(cfg.skills || {})) {
    const n = (v && typeof v.name === 'string' && v.name.trim()) ? v.name.trim() : k;
    if (!groups.has(n)) groups.set(n, []);
    groups.get(n).push(k);
  }
  const actual = [...groups.entries()]
    .filter(([, ks]) => ks.length > 1)
    .map(([n, ks]) => n + ':' + ks.slice().sort().join(','))
    .sort();
  const fromContract = pairs.map(p => p.name + ':' + p.keys.join(',')).sort();
  assert.deepStrictEqual(fromContract, actual, '契约清单的重复对必须与配置实际分组逐字一致');
  // R1 红线：展示层去重不得改变探针口径，探针始终读全库条目
  // ★ M57：33 → 31（扫射按文档 4.1 取消掷骰，sweep_precise / sweep_area 退场）
  // ★ M61：31 → 30（月面补给退场，属地形规则非可施放词条）
  assert.strictEqual(Object.keys(cfg.skills || {}).length, 30,
    '探针必须仍按全库 30 条检查，不因前端折叠设计稿副本而漏检');

  // 反恒真自证：构造假同名对必须被识别；抹掉源码证据时必须显式标记 inferred，
  // 不得静默把「推定」伪装成「已验证」。
  const fake = EC.collectDuplicatePairs({
    aa_fake: { name: '伪造同名' }, bb_fake: { name: '伪造同名' },
  }, new Set());
  assert.strictEqual(fake.length, 1, '构造的假同名对必须被识别，否则重复对探测恒真');
  assert.strictEqual(fake[0].inferred, true, '无源码证据时必须显式标记 inferred，不得伪装成已验证');
});
