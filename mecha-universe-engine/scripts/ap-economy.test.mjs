#!/usr/bin/env node
/**
 * AP 经济门禁 —— 「每回合 2 点战术行动点，只有三种增补途径」的机器断言。
 *
 * 来源（用户裁决 2026-12-07）：
 *   「确保每回合自动刷新 2ap，除了『再动』技能或者裁判调整应该没有第四种方式增加 ap」
 *
 * 这条裁决有三层含义，本脚本逐层钉死：
 *   ① 基数：战术行动点每回合刷新 **2 点**（移动 1、防御 1 不变）。
 *   ② 来路封闭：代码里所有「写行动点」的位置必须显式声明用途（AP-WRITE 标记），
 *      允许的用途见下方 ALLOWED（增补类仅 init / reset / referee / reactivate 四种；
 *      其余全部是「消耗 / 清零 / 恢复」）。出现未标记、或标记了未知用途的写入 → FAIL。
 *   ③ 无免费动作：主动类词条（attack / debuff / buff / heal）不得出现「消耗 0 点」，
 *      否则「每回合 2 点」形同虚设（0 点技能可以无限放）。
 *
 * 反向自证：本脚本的每条断言都能真失败（把基数改回 1、把某条词条改回 0、
 *   删掉任意一个 AP-WRITE 标记，都会立刻 exit 1）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0;
const failures = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok ${pass} - ${name}`); }
  else { failures.push(`${name}${detail ? `：${detail}` : ''}`); console.log(`  not ok - ${name}${detail ? `：${detail}` : ''}`); }
};

// ─────────────────────────────────────────────────────────────
// ① 基数断言
// ─────────────────────────────────────────────────────────────
console.log('\n[1] 每回合行动点基数');
const factory = read('backend-gateway/src/battleStateFactory.ts');
const block = factory.match(/DEFAULT_ACTION_POINTS[^=]*=\s*\{([\s\S]*?)\}/);
ok('DEFAULT_ACTION_POINTS 存在', !!block);
const parsed = {};
if (block) {
  for (const m of block[1].matchAll(/(\w+)\s*:\s*(\d+)/g)) parsed[m[1]] = Number(m[2]);
}
ok('战术（ATTACK）每回合刷新 2 点', parsed.ATTACK === 2, `实际 ${parsed.ATTACK}`);
ok('移动（MOVE）为 1 点', parsed.MOVE === 1, `实际 ${parsed.MOVE}`);
ok('防御（DEFEND）为 1 点', parsed.DEFEND === 1, `实际 ${parsed.DEFEND}`);

// 再动里的回退池必须与上面一致（跨语言重复定义，必须机器比对，否则必然漂移）
const hooks = read('services/combat-service/src/services/combatCore/reactionHooks.cjs');
const fb = hooks.match(/caster\.action_points_initial\s*\|\|\s*\{([^}]*)\}/);
ok('再动的回退池存在', !!fb);
if (fb) {
  const pool = {};
  for (const m of fb[1].matchAll(/(\w+)\s*:\s*(\d+)/g)) pool[m[1]] = Number(m[2]);
  for (const k of ['MOVE', 'ATTACK', 'DEFEND']) {
    ok(`再动回退池 ${k} 与网关默认值一致`, pool[k] === parsed[k], `再动 ${pool[k]} vs 网关 ${parsed[k]}`);
  }
}

// ─────────────────────────────────────────────────────────────
// ② 来路封闭：所有写入点必须带 AP-WRITE 标记，且用途在允许清单内
// ─────────────────────────────────────────────────────────────
console.log('\n[2] 行动点写入点（只允许三种增补途径 + 初始化/重置/清零）');
/**
 * 允许的写入用途。分两类：
 *   【增补类】init 入场初始化 / reset 回合刷新 / referee 裁判改写 / reactivate 再动
 *            —— 这是「把点变多」的全部来路（用户裁决：只有回合刷新、再动、裁判三种，
 *            外加 init 是入场那一刻的初始化，不属于「增加」而是「从无到有」）。
 *   【减少类】consume 正常消耗 / standby-zero 待机清零 / wait-zero 客机待机清零 /
 *            debt-zero 奇袭代价跳过整回合
 *   【还原类】rehydrate 从战局快照恢复
 * 关键不在名字好不好听，而在于：任何**新**写法都必须先在这里登记，
 * 于是「偷偷加第四条途径」这件事在 CI 里过不去。
 */
const ALLOWED = new Set([
  'init', 'reset', 'referee', 'reactivate', 'rehydrate',
  'consume', 'standby-zero', 'wait-zero', 'debt-zero',
]);
// 只扫「活着」的源码；_legacy / _archive 是待删死代码，不参与约束（删除时整份移除）
const SCAN_DIRS = ['backend-gateway/src', 'services/combat-service/src'];
const SKIP_PATH = ['_legacy', '_archive', 'node_modules', '.test.', 'dist'];
const WRITE = /\.action_points\b(\s*=(?!=)|\[[^\]\n]+\]\s*[-+]?=)/;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (SKIP_PATH.some((s) => rel.includes(s))) continue;
    if (e.isDirectory()) walk(rel, out);
    else if (/\.(ts|cjs|mjs)$/.test(e.name)) out.push(rel);
  }
  return out;
}

const sites = [];
for (const dir of SCAN_DIRS) {
  for (const file of walk(dir)) {
    const lines = read(file).split('\n');
    lines.forEach((line, i) => {
      if (!WRITE.test(line)) return;
      if (/^\s*(\*|\/\/)/.test(line)) return; // 注释行不算
      const tag = line.match(/AP-WRITE:\s*([a-z-]+)/);
      sites.push({ file, line: i + 1, tag: tag ? tag[1] : null, text: line.trim() });
    });
  }
}
ok('至少扫到写入点（防扫描逻辑失效导致假绿）', sites.length >= 5, `实际 ${sites.length} 处`);
for (const s of sites) {
  ok(
    `${s.file}:${s.line} 写入点用途合法`,
    !!s.tag && ALLOWED.has(s.tag),
    s.tag ? `未知用途 ${s.tag}` : '缺少 AP-WRITE 标记（新增加 AP 的途径必须先过这道门）',
  );
}
const byTag = {};
for (const s of sites) byTag[s.tag] = (byTag[s.tag] || 0) + 1;
ok('「凭空加行动点」的用途不存在于代码中', !sites.some((s) => s.tag === 'grant' || s.tag === 'bonus'),
  '出现了 grant / bonus 类用途');

// 再动必须仍然是「恢复整池」，不能退回写属性快照（历史 bug：写了没人读的字段）
ok('再动写入的是行动点池而非属性快照', /caster\.action_points\s*=/.test(hooks) && !/st\.actionPoints\s*=/.test(hooks),
  '再动退回写 currentStats.actionPoints 就等于没补点');
ok('再动会解除待机', /caster\.standby\s*=\s*false/.test(hooks));

// ── 单位配置只能抬高不能压低 ────────────────────────────────────
// 历史 bug（M47 施工中发现）：createBattleUnit 曾用 `{ ...DEFAULT, ...params.actionPoints }` 展开，
// 而 Excel 导入器 / 旧单位编辑器产出的单位属性里带着 { MOVE:1, ATTACK:1 }，
// 于是「导入来的单位第一回合只有 1 点战术行动点，第二回合刷新后才变 2 点」。
const factoryNoDefault = factory.replace(/export const DEFAULT_ACTION_POINTS[\s\S]*?\n\};/, '');
ok('createBattleUnit 用 mergeActionPointPool 合并单位配置（不是直接展开覆盖）',
  /action_points:\s*mergeActionPointPool\(params\.actionPoints\)/.test(factory),
  '退回 {...DEFAULT, ...params.actionPoints} 会让旧数据的 1 点覆盖掉新标准 2 点');
ok('不再有「直接展开覆盖」的写法', !/\.\.\.params\.actionPoints/.test(factoryNoDefault),
  '出现 ...params.actionPoints 展开');
ok('mergeActionPointPool 取较大值而非覆盖', /Math\.max\(Number\(out\[k\] \?\? 0\) \|\| 0, n\)/.test(factory));

// ── 硬编码行动点池只允许出现在 DEFAULT_ACTION_POINTS 一处 ──────────
// 否则每多一份拷贝就多一个漂移源（本轮已清掉 Excel 导入器与部署兜底里的两份）。
const poolLiteral = /action_points\s*:\s*\{[^}\n]*\d/;
const strayPools = [];
const allScanned = SCAN_DIRS.flatMap((d) => walk(d));
for (const file of allScanned) {
  const body = file === 'backend-gateway/src/battleStateFactory.ts' ? factoryNoDefault : read(file);
  body.split('\n').forEach((line, i) => {
    if (/^\s*(\*|\/\/)/.test(line)) return;        // 注释
    if (line.includes('`')) return;                 // 模板字符串（日志文案）
    if (poolLiteral.test(line)) strayPools.push(`${file}:${i + 1} → ${line.trim().slice(0, 80)}`);
  });
}
ok('除 DEFAULT_ACTION_POINTS 外没有第二份硬编码行动点池', strayPools.length === 0, strayPools.join(' | '));

// ── 前端展示上限必须跟着后端走（跨语言重复定义，必须机器比对）──────────
const economy = read('frontend/src/battle/actionEconomy.js');
const feMax = economy.match(/const DEFAULT_MAX\s*=\s*\{([^}]*)\}/);
ok('前端 DEFAULT_MAX 存在', !!feMax);
if (feMax) {
  for (const m of feMax[1].matchAll(/(\w+)\s*:\s*(\d+)/g)) {
    ok(`前端展示上限 ${m[1]} 与后端一致`, Number(m[2]) === parsed[m[1]], `前端 ${m[2]} vs 后端 ${parsed[m[1]]}`);
  }
}

// ─────────────────────────────────────────────────────────────
// ③ 无免费主动动作
// ─────────────────────────────────────────────────────────────
console.log('\n[3] 词条消耗（主动类不得为 0 点）');
const cfg = JSON.parse(read('services/combat-service/src/config/glossary-skill-config.json'));
const ACTIVE = new Set(['attack', 'debuff', 'buff', 'heal']);
/**
 * ★ M57：attack 类里的「随攻击触发」白名单。
 * 背景：attack 类默认不许 0 点（防无限放）。但有一类词条不是独立动作 ——
 *   它附着在一次攻击声明上，行动点由那次攻击承担，词条自身再收一笔就是重复收费。
 *   《词条设计-2026-12-07》4.1 对扫射写「代价 无」，M48 续的裁决也是同一句
 *   「扫射/稳定/侦察作为武器/装备携带词条，应该是随相应技能触发的」。
 * 口子不开大：只登记 attack 类；debuff / buff / heal 一律不适用（投掷仍须 1 点）。
 * 登记项若已不再是 attack 或已改成收点 → 红（防过期）。
 */
const ATTACK_RIDING = {
  sweep: '扫射随武器攻击声明触发，AP 由那次攻击承担（《词条设计》4.1 代价「无」）',
};
const freeActives = [];
const staleRiding = [];
let activeCount = 0;
for (const [key, v] of Object.entries(cfg.skills || {})) {
  if (!v || typeof v !== 'object') continue;
  const at = String(v.action_type ?? '').toLowerCase();
  if (!ACTIVE.has(at)) continue;
  activeCount++;
  const ap = Number(v.cost?.ap ?? v.ap_cost ?? 0);
  const riding = at === 'attack' && Object.prototype.hasOwnProperty.call(ATTACK_RIDING, key);
  if (!(ap > 0) && !riding) freeActives.push(`${key}(${at})=${ap}`);
  if (riding && ap > 0) staleRiding.push(`${key}(${at})=${ap}`);
}
ok('存在主动类词条（防判定逻辑失效）', activeCount > 0, `实际 ${activeCount} 条`);
ok('主动类词条没有「消耗 0 点」的免费动作', freeActives.length === 0, freeActives.join(' / '));
// 登记表的两个方向都要守：登记了但不符（已收点/已改类型）→ 红；没登记却 0 点 attack → 上一条红
ok('「随攻击触发」豁免登记无过期项', staleRiding.length === 0,
  staleRiding.length ? `${staleRiding.join(' / ')} 已不再符合「attack + 0 点」，请从 ATTACK_RIDING 删除` : '');
ok('「随攻击触发」豁免只登记 attack 类', Object.keys(ATTACK_RIDING).every((k) => {
  const v = cfg.skills[k];
  return v && String(v.action_type ?? '').toLowerCase() === 'attack';
}), Object.keys(ATTACK_RIDING).filter((k) => {
  const v = cfg.skills[k];
  return !v || String(v.action_type ?? '').toLowerCase() !== 'attack';
}).join(' / '));

// ── 「改成 passive 就绕过上面那两条」这个口子必须堵上 ──────────────
// 背景：`ap_cost=0` 的主动词条会被上面拦住，但把 action_type 改成 passive 就能溜过去，
// 而 passive 词条在 /skill 里走的是「只回一句 XX 触发」的假成功分支，永远不会扣点。
// 于是「0 点的主动技能」换个类型就复活了（斩杀/抢夺 的中英双份正是这个形状）。
// 处理：passive 且 ap>0 的条目必须在此显式登记并写明原因；未登记 → 红；登记过期（已不再 passive+AP）→ 也红。
//
// ★ M61（2026-12-07 裁决）：原登记 10 条，其中 7 条已**定案不扣点**，`cost.ap` 与 `ap_cost` 双字段归零，
//   故从本表移除：execute / snatch / reactivate / 迷雾系统 / 增援 / 奇袭 / 隐匿。
//   裁决依据是文档对这几条的代价一律写「无」（奇袭写「下个回合整回合」）——
//   它们的共同点是**触发式**：斩杀、抢夺、再动挂条件事件，迷雾「回合开始前」掷点，
//   增援「友军受到攻击时」响应，奇袭「敌方发起攻击时」响应，隐匿是状态（回合开始自动进入）。
//   阵营六条里**只有火力覆盖**是「任意时机主动呼叫」，它保持 `cost.ap = 1`，扣点正确。
//   ⚠ 这几条将来若改回主动类（要进 /skill、要选目标、要过预检），0 点会被上面「主动类不得 0 点」
//   那道闸立刻拦下——这是有意的，别把它们加进 ATTACK_RIDING 白名单。
const PASSIVE_WITH_AP_REGISTRY = new Map([
  // 预置：将来会有真实入口，届时 AP 才生效（入口待做，见战斗界面改造批次）
  ['变形', '待新增入口：形态切换属主动操作'],
  ['援助', '弹窗响应式：敌方攻击友军时介入，不占自己的行动'],
  ['空投', '落点触发式：随机落在谁身上谁拾取'],
]);
const passiveWithAp = [];
for (const [key, v] of Object.entries(cfg.skills || {})) {
  if (!v || typeof v !== 'object') continue;
  if (String(v.action_type ?? '').toLowerCase() !== 'passive') continue;
  const ap = Number(v.cost?.ap ?? v.ap_cost ?? 0);
  if (ap > 0) passiveWithAp.push(key);
}
const unregistered = passiveWithAp.filter((k) => !PASSIVE_WITH_AP_REGISTRY.has(k));
ok('「被动却写着 AP」的条目全部已登记用途（防改成 passive 绕过免费动作检查）',
  unregistered.length === 0, unregistered.join(' / '));
const staleRegistry = [...PASSIVE_WITH_AP_REGISTRY.keys()].filter((k) => !passiveWithAp.includes(k));
ok('登记表没有过期项（已修好的条目要从登记表删掉）', staleRegistry.length === 0, staleRegistry.join(' / '));
ok('被动条目里没有「零成本主动技能」的漏网之鱼（登记数 = 实际数）',
  passiveWithAp.length === PASSIVE_WITH_AP_REGISTRY.size, `实际 ${passiveWithAp.length} 条 / 登记 ${PASSIVE_WITH_AP_REGISTRY.size} 条`);

// ─────────────────────────────────────────────────────────────
console.log(`\nAP 经济门禁：${pass} 项通过，${failures.length} 项失败`);
if (failures.length) {
  console.error('\n失败清单：');
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}
console.log('结论：每回合 2 点战术行动点；增补途径仅「回合刷新 / 再动 / 裁判」；无免费主动动作。');
