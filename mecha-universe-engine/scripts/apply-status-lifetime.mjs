#!/usr/bin/env node
/**
 * apply-status-lifetime.mjs — 状态「寿命」按《词条设计-2026-12-07》归一（M51-A）
 * ------------------------------------------------------------------
 * 背景：`triggered_status` 早就收集好了，`BuffManager.consumeStatus` 也早就实现了，
 * 但生产零调用点 → 「用后即消」从来没生效过。在接线之前必须先做一件事：
 * **把每条状态的寿命口径对齐文档**，否则一接线，助攻/守护/阻碍 会从「永久」直接
 * 塌成「生效一次」，那是把错的固化。
 *
 * 文档依据（逐字）：
 *
 *   5.1 助攻 `damage_assist`
 *     效果执行 | 给自己挂「伤害 +3」
 *     后效    | **持续 5 回合**后自动移除
 *     ·「后续五次」改为「持续 5 回合」：次数制在有多段攻击的技能上会被瞬间吃光
 *
 *   5.2 守护 `guard`
 *     效果执行 | 给自己挂「受到伤害 **-3**」
 *     后效    | **持续 5 回合**后自动移除
 *     ·「原为『三次 -5』，现为『五回合 -3』」
 *
 *   5.3 阻碍 `impede`
 *     条件门槛 | 触发次数未满 **3 次**，且仍在 **5 回合**内
 *     后效    | 每次消耗 1 次计数；满 3 次或 5 回合到期即失效（**先到先失效**）
 *
 *   4.2 投掷 `throw`：后效「每个命中目标各挂一层下次受伤 +5，**用后即消**」
 *   6.4 专注 `focus`：后效「仅作用于下一次攻击，**用后消除**」
 *
 * 所以寿命模型只有三类：
 *   A. 回合制  → consumption { mode:'duration', duration:N }   助攻 5 / 守护 5
 *   B. 次数制  → consumption { mode:'counter',  count:N }       投掷 1 / 专注 1 / 阻碍 3
 *   C. 双约束  → B + expires_after_turns:N（先到先失效）         阻碍 = counter 3 + 5 回合
 *
 * 本脚本只改配置：助攻 / 守护 / 阻碍 三条。投掷 / 专注 的 counter 1 已符合文档，不动。
 *
 * 用法：node scripts/apply-status-lifetime.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');
const APPLY = process.argv.includes('--apply');

const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
const S = cfg.skills;
const log = [];

function setLifetime(key, consumption, expiresAfterTurns) {
  const s = S[key];
  if (!s) throw new Error(`词条「${key}」不存在，已中止`);
  const before = JSON.stringify(s.consumption ?? null);
  s.consumption = consumption;
  if (expiresAfterTurns != null) s.expires_after_turns = expiresAfterTurns;
  else delete s.expires_after_turns;
  log.push(`${key}（${s.name}）：寿命 ${before} → ${JSON.stringify(s.consumption)}`
    + (expiresAfterTurns != null ? `，到期 ${expiresAfterTurns} 回合` : ''));
}

// ── 5.1 助攻：次数制 → 回合制（文档「持续 5 回合」）──
setLifetime('助攻', { mode: 'duration', duration: 5 }, null);

// ── 5.2 守护：三次 -5 → 五回合 -3（文档明写数值也变了）──
{
  const s = S['守护'];
  const before = s.value;
  s.value = 3;
  log.push(`守护（${s.name}）：减伤 ${before} → ${s.value}（文档「原为三次 -5，现为五回合 -3」）`);
}
setLifetime('守护', { mode: 'duration', duration: 5 }, null);

// ── 5.3 阻碍：无时间窗 → 3 次 + 5 回合双约束，先到先失效 ──
setLifetime('阻碍', { mode: 'counter', count: 3 }, 5);

// ── 投掷 / 专注：已是 counter 1（用后即消），此处只做显式化，值不变 ──
setLifetime('throw', { mode: 'counter', count: 1 }, null);
setLifetime('focused_fire', { mode: 'counter', count: 1 }, null);

console.log(log.join('\n'));
console.log(`\n条目数：${Object.keys(S).length}`);

if (!APPLY) {
  console.log('[干跑] 未写盘。确认后加 --apply。');
} else {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');
  const md5 = crypto.createHash('md5').update(fs.readFileSync(CONFIG_PATH)).digest('hex');
  console.log(`[已写盘] 新 MD5 = ${md5}`);
}
