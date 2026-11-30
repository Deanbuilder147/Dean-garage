#!/usr/bin/env node
/**
 * test-glossary-entry.cjs — 单词条试玩助手
 * 用法: node scripts/test-glossary-entry.cjs <词条key> [roll] [目标距离q]
 *   <词条key> 见 glossary-entries-import.json 的 skills 键（多为拼音 slug，如 sweep/火力覆盖→火力覆盖 中文键也可用）
 *   [roll]     可选，固定掷骰点数（1-6），不填则随机
 *   [目标距离] 可选，敌人放置的 q 坐标（默认 2）
 *
 * 默认布阵：施法者(c/earth) 在 (0,0)，敌人(e1/e2/e3/maxion) 沿 +q 排开，友军(a1/earth) 在 (1,0)。
 * 输出：triggered / final_damage 汇总 / heal / targets 数 / 写回的 status / 错误信息 / 引擎 message。
 */
const BASE = '../services/combat-service/src/services/combatCore/';
// 压制引擎自带的防御校验告警（与 getGlossaryConfig 始终打印的 limit_scope/manual 告警），保持输出干净
console.warn = () => {};
const SkillExecutor = require(BASE + 'skillExecutor.cjs');
const { getGlossaryConfig } = require(BASE + 'configLoader.cjs');
const DiceService = require(BASE + 'diceService.cjs');

const key = process.argv[2];
const roll = process.argv[3] ? Number(process.argv[3]) : null;
const dist = process.argv[4] ? Number(process.argv[4]) : 2;

if (!key) { console.error('用法: node scripts/test-glossary-entry.cjs <词条key> [roll] [目标距离]'); process.exit(1); }

const cfg = getGlossaryConfig(true);
if (!cfg.skills[key]) { console.error('未找到词条 key:', key, '\n可用:', Object.values(cfg.skills).map(s => s.name).join(' / ')); process.exit(1); }

function U(id, f, q, r, over = {}) {
  return Object.assign({ id, unitId: id, q, r, hp: 20, max_hp: 20, attack: 10, melee: 10, ranged: 10, defense: 0, armor: 0, mobility: 0, faction: f, role: 'attack', statusEffects: [], skills: [], _meta: {} }, over);
}
const c = U('c', 'earth', 0, 0);
const e1 = U('e1', 'maxion', dist, 0);
const e2 = U('e2', 'maxion', dist + 1, 0);
const e3 = U('e3', 'maxion', dist + 2, 0);
const a1 = U('a1', 'earth', 1, 0);
const all = [c, e1, e2, e3, a1];

// 友军/自身向词条默认把目标指向友军 a1 / 自身 c，而非敌人 e1
const sk = cfg.skills[key];
const tf = sk.target_filter || (sk.engine_meta && sk.engine_meta.target_filter) || 'enemy';
const act = sk.action_type;
const ts = sk.target_scope || (sk.engine_meta && sk.engine_meta.target_scope);
let target;
if (ts === 'self' || act === 'buff') target = c;            // 自身增益：打自己（距离0）
else if (tf === 'ally' || act === 'heal') target = a1;     // 治疗/友军：打友军
else target = e1;                                           // 默认敌人

const exec = new SkillExecutor();
const orig = DiceService.roll;
if (roll) DiceService.roll = () => roll;
let r;
try { r = exec.executeUniversalSkill(key, c, target, { allUnits: all, battleState: { terrainDefs: {} } }, null); }
catch (err) { r = { __error: err.message, stack: err.stack }; }
if (roll) DiceService.roll = orig;

const sum = (r && r.targets) ? r.targets.reduce((a, t) => a + (t.finalDamage || 0), 0) : (r && (r.final_damage || r.finalDamage || 0));
console.log('词条:', key, '|', cfg.skills[key].name);
console.log('triggered :', r && r.triggered);
console.log('final_dmg :', sum);
console.log('heal      :', r && r.heal_amount || 0);
console.log('targets   :', r && r.targets ? r.targets.length : 0);
console.log('statuses  :', JSON.stringify(c.statusEffects.map(s => ({ on: s.applies_on, mod: s.modifier, v: s.value }))));
if (r && r.__error) console.log('ERROR     :', r.__error);
console.log('message   :', (r && r.message) || '');
