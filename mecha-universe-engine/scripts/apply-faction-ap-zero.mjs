#!/usr/bin/env node
/**
 * apply-faction-ap-zero.mjs — M61 配置迁移脚本（一次性，可审计）
 * ==========================================================
 * 依据（2026-12-07 裁决）
 * ----------------------
 *   1. 删除「月面补给」`moon_supply`。它挂在防守席位下，但触发时机是「自己回合开始时、
 *      所在格为月面地形」自动回复 4 HP，既不是玩家主动施放，也不消耗任何资源——
 *      本质是地形规则，不是一个词条。留在词条库里只会让「防守阵营技」这个席位
 *      看起来有两条，实际只有增援一条可点。
 *   2. 触发式词条的 AP 归零。文档对这几条的代价一律写「无」（奇袭写「下个回合整回合」），
 *      配置里却统一写 1，属于纸面不一致。
 *
 * 为什么归零是安全的
 * ------------------
 *   AP 扣减只有一个入口 `resolveSkillApCost(entry)`，它读 `entry.cost.ap`，且只在
 *   `/api/combat/:id/skill` 与 `/attack` 两个 HTTP 端点里被调用。以下词条全部是
 *   `action_type: passive`，前端 `splitSkillsByPassive` 把它们分到「单位信息面板」
 *   （注释原文：不参与战术选择），被动效果由 `evaluatePassives()` 直评触发，
 *   该函数不读 `cost.ap`。因此这批数值当前不参与任何结算，改 0 是纯对齐，零行为变化。
 *
 *   反向也要守：`ap-economy` 门禁规定「主动类词条不得 0 点」。这里改的 7 条全是
 *   passive，不在 ACTIVE 集合（attack/debuff/buff/heal）内，不会误伤该闸。
 *   将来若有人把其中某条改成主动类，0 点会立刻被门禁抓到——这正是希望的行为。
 *
 * 改什么
 * ------
 *   1. 删 `补给`（canonical_key `moon_supply`），整份快照进 `_meta.retired_skills`
 *   2. `cost.ap` 与顶层 `ap_cost` 双字段 1 → 0，共 7 条：
 *        阵营·触发式：迷雾系统 / 增援 / 奇袭 / 隐匿
 *        特殊·条件触发：execute / snatch / reactivate
 *   3. 导入桥清池（第二真相源：主配置缺哪个键就补回哪个，不清会运行时复活）
 *
 * 不动什么
 * --------
 *   · 火力覆盖保持 `cost.ap = 1`：文档 8.1 写「本阵营回合内，任意时机主动呼叫」，
 *     是阵营六条里唯一真正主动释放的，扣点正确。
 *   · 决斗 `duel` 已是 0，不动。
 *   · 所有 `action_type` 一字不改。这一轮只改数值，不改类型——
 *     类型变更会切换执行路径（passive → 主动类要进 /skill、要选目标、要过预检），
 *     那是另一个量级的改动，必须单独成批。
 *   · `timing.trigger` 不动。触发条件的归一留到后续批次。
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

// ── 幂等守卫：已迁移过就退出，避免洗掉审计痕迹 ──
if (!S['补给']) {
  console.error('✗ 主配置里已没有「补给」，可能已迁移过');
  process.exit(1);
}
if (String(S['补给'].canonical_key) !== 'moon_supply') {
  console.error('✗ 名为「补给」的条目 canonical_key 不是 moon_supply，拒绝盲改');
  process.exit(1);
}

const beforeCount = Object.keys(S).length;

// ── ① 月面补给退场：整份快照进 retired_skills ──
cfg._meta = cfg._meta || {};
cfg._meta.retired_skills = Array.isArray(cfg._meta.retired_skills)
  ? cfg._meta.retired_skills
  : [];
cfg._meta.retired_skills.push({
  key: '补给',
  canonical_key: 'moon_supply',
  retired_at: '2026-12-07',
  retired_by: 'M61',
  why:
    '文档 8.4 触发时机为「自己回合开始时」、条件门槛「所在格为月面地形」，属于地形规则而非可施放词条；'
    + '挂防守席位但不主动释放、不消耗资源。2026-12-07 裁决删除。',
  actual_owner: '无（能力本身可留给地形系统实现，与词条库无关）',
  snapshot: S['补给'],
});
delete S['补给'];

// ── ② 触发式词条 AP 归零（双字段同改） ──
const ZERO_TARGETS = [
  // 阵营·触发式 / 状态
  '迷雾系统', '增援', '奇袭', '隐匿',
  // 特殊·条件触发
  'execute', 'snatch', 'reactivate',
];
const changed = [];
const skipped = [];
for (const k of ZERO_TARGETS) {
  const v = S[k];
  if (!v) {
    skipped.push(`${k}(不存在)`);
    continue;
  }
  const at = String(v.action_type || '').toLowerCase();
  if (at !== 'passive') {
    // 只处理被动词条；主动类 0 点会被 ap-economy 硬闸判红
    skipped.push(`${k}(${at}，非 passive，跳过)`);
    continue;
  }
  const beforeAp = v.cost && v.cost.ap;
  const beforeFlat = v.ap_cost;
  if (v.cost && typeof v.cost === 'object') v.cost.ap = 0;
  v.ap_cost = 0;
  changed.push(`${k}: cost.ap ${beforeAp}→0, ap_cost ${beforeFlat}→0`);
}

// ── ③ 导入桥清池 ──
let bridgeRemoved = 0;
if (fs.existsSync(IMPORT)) {
  const raw = fs.readFileSync(IMPORT, 'utf-8');
  const imp = JSON.parse(raw);
  const iskills = imp.skills || imp;
  if (iskills['补给']) {
    delete iskills['补给'];
    bridgeRemoved = 1;
    fs.writeFileSync(IMPORT, JSON.stringify(imp, null, 2) + '\n', 'utf-8');
  }
}

fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + '\n', 'utf-8');

const afterCount = Object.keys(S).length;
const afterMd5 = md5(CONFIG);

console.log('=== M61 配置迁移 ===');
console.log(`配置文件      : ${CONFIG.split('/').slice(-2).join('/')}`);
console.log(`条目数        : ${beforeCount} → ${afterCount}（−${beforeCount - afterCount}）`);
console.log(`导入桥清池    : ${bridgeRemoved ? '删 1 条（补给）' : '无需处理'}`);
console.log(`MD5           : ${beforeMd5.slice(0, 8)} → ${afterMd5.slice(0, 8)}`);
console.log('');
console.log('AP 归零（passive，零行为变化）：');
changed.forEach((x) => console.log('  · ' + x));
if (skipped.length) {
  console.log('跳过：');
  skipped.forEach((x) => console.log('  · ' + x));
}
console.log('');
console.log('保持不动：火力覆盖 ap=1（唯一主动释放的阵营技）、决斗 ap=0（原值）');
