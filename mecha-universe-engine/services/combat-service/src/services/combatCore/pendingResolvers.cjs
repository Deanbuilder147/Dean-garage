/**
 * pendingResolvers.cjs — 大爆炸收口（2026-09-22）
 *
 * 从原 reactionHandlers 抽出的「显式结算端点」函数（两段式第 2 段 + 预检 + 联防纯函数），
 * 仍由 combat.ts 的 /resolve-duel、/resolve-snatch、/resolve-cover、空投拾取、寻路联防直接调用。
 * 这些函数不经由 fireReaction 相位派发，故大爆炸仅把 reactionHandlers 的「相位行为」迁走，
 * 本文件保留端点逻辑，行为与原 reactionHandlers/*.cjs 完全一致。
 *
 * 同时集中导出被 reactionHooks.cjs 复用的共享纯函数（unitRoleOf / cubeDist / isCollinearBlockade 等），
 * 避免 helper 重复定义。
 */
const { unitHasSkill } = require('./damageModifiers.cjs');

function num(v, d = 0) { return typeof v === 'number' ? v : d; }
function rollD6(manual) { return manual != null ? manual : (1 + Math.floor(Math.random() * 6)); }

// 轴向坐标 → 立方坐标（与前端 hexUtils 同口径）
function axialToCube(q, r) { return { x: q, z: r, y: -q - r }; }
function cubeDist(a, b) {
  if (!a || !b) return Infinity;
  const ac = axialToCube(a.q, a.r), bc = axialToCube(b.q, b.r);
  return Math.max(Math.abs(ac.x - bc.x), Math.abs(ac.y - bc.y), Math.abs(ac.z - bc.z));
}

// 方案A：取单位轮转角色，role 优先，faction 回退（逻辑判定唯一依据）
function unitRoleOf(u) {
  if (!u) return '';
  if (u.role != null) return u.role;
  return u.faction != null ? u.faction : '';
}

// ── 空投 ────────────────────────────────────────────────
function getHexKey(q, r) { return `${q},${r}`; }
const PASSABLE = new Set(['clear', 'plain', 'grass', 'road', 'low_cover', 'ruins']);
function isClearTerrain(terrain) {
  if (!terrain) return true;
  return PASSABLE.has(String(terrain).toLowerCase());
}

function pickupAirdrops(battleState, unit) {
  if (!battleState || !Array.isArray(battleState.groundItems) || !unit || !unit.position) return 0;
  const key = getHexKey(unit.position.q, unit.position.r);
  const idx = battleState.groundItems.findIndex(g => getHexKey(g.q, g.r) === key);
  if (idx < 0) return 0;
  const item = battleState.groundItems[idx];
  const def = (item.items && item.items[0] && item.items[0].def) || {};
  if (def && Object.keys(def).length) {
    if (!unit.equipment) unit.equipment = {};
    unit.equipment.right_hand = JSON.parse(JSON.stringify(def));
    unit.right_hand_type = def.type || null;
    unit.right_hand_melee = num(def.attack);
    unit.right_hand_ranged = num(def.attack);
    if (!Array.isArray(unit.equipState)) unit.equipState = [];
    unit.equipState = unit.equipState.filter(e => !(e && e.slot === 'right_hand'));
    unit.equipState.push({ slot: 'right_hand', ...def });
  }
  unit._airdropBuff = true; // 幸运卡门控标记
  battleState.groundItems.splice(idx, 1);
  return 1;
}

// ── 决斗 ────────────────────────────────────────────────
function statOf(u) {
  const s = u.currentStats || u;
  return {
    hp: num(s.hp),
    melee: num(s.melee),
    ranged: num(s.ranged),
    maxMelee: num(s.maxMelee),
    maxRanged: num(s.maxRanged),
  };
}
function duelCheck(caster, target) {
  if (!unitHasSkill(caster, 'duel')) return { canDuel: false, reason: 'no_skill' };
  const c = statOf(caster), t = statOf(target);
  const cRange = Math.max(c.melee, c.ranged);
  const tRange = Math.max(t.melee, t.ranged);
  const d = cubeDist(caster.position, target.position);
  if (d > cRange || d > tRange) return { canDuel: false, reason: 'out_of_range' };
  const cMax = Math.max(c.maxMelee || c.melee, c.maxRanged || c.ranged);
  const tMax = Math.max(t.maxMelee || t.melee, t.maxRanged || t.ranged);
  if (c.hp >= cMax || t.hp >= tMax) return { canDuel: false, reason: 'hp_not_below' };
  return { canDuel: true };
}
function resolveDuel(ctx, manualCaster, manualTarget) {
  const { caster, target } = ctx;
  const rc = rollD6(manualCaster);
  const rt = rollD6(manualTarget);
  let outcome;
  if (rc > rt) outcome = 'attacker_win';
  else if (rt > rc) outcome = 'defender_win';
  else outcome = 'both_die';

  if (outcome === 'attacker_win') {
    if (target.currentStats) target.currentStats.hp = 0;
    target.hp = 0;
  } else if (outcome === 'defender_win') {
    if (caster.currentStats) caster.currentStats.hp = 0;
    caster.hp = 0;
  } else {
    if (target.currentStats) target.currentStats.hp = 0;
    if (caster.currentStats) caster.currentStats.hp = 0;
    target.hp = 0; caster.hp = 0;
  }
  if (ctx.log) ctx.log(`[duel] 决斗：${rc} vs ${rt} → ${outcome}`);
  if (ctx.broadcast) ctx.broadcast('duel', { rc, rt, outcome });
  return { outcome, casterRoll: rc, targetRoll: rt };
}

// ── 抢夺（两段式第 2 段）────────────────────────────────
function getBestWeaponAttack(unit) {
  if (!unit) return 0;
  const eq = unit.equipment || {};
  const cand = [
    eq.right_hand && num(eq.right_hand.attack),
    eq.left_hand && num(eq.left_hand.attack),
    num(unit.right_hand_melee), num(unit.right_hand_ranged),
    num(unit.melee), num(unit.ranged),
  ].filter(v => v > 0);
  return cand.length ? Math.max(...cand) : 0;
}
function getTargetWeapon(unit) {
  if (!unit) return null;
  const eq = unit.equipment || {};
  return eq.right_hand || null;
}
function resolveSnatch(ctx, rawDamage) {
  const { caster, target } = ctx;
  if (!unitHasSkill(caster, 'snatch')) return { success: false };
  const roll = ctx.dice != null ? ctx.dice : (1 + Math.floor(Math.random() * 6));
  if (roll < 4) {
    if (ctx.log) ctx.log(`[snatch] 抢夺失败，掷骰=${roll} < 4`);
    return { success: false, roll };
  }
  const halved = Math.floor(rawDamage / 2);
  const stolen = getTargetWeapon(target);
  if (stolen) {
    if (!caster.equipment) caster.equipment = {};
    caster.equipment.right_hand = JSON.parse(JSON.stringify(stolen));
    caster.right_hand_type = stolen.type || null;
    caster.right_hand_melee = num(stolen.attack);
    caster.right_hand_ranged = num(stolen.attack);
    if (!Array.isArray(caster.equipState)) caster.equipState = [];
    caster.equipState = caster.equipState.filter(e => !(e && e.slot === 'right_hand'));
    caster.equipState.push({ slot: 'right_hand', ...stolen });
    if (target.equipment) {
      target.right_hand_type = null;
      target.right_hand_melee = 0;
      target.right_hand_ranged = 0;
      target.equipment.right_hand = {
        type: 'unarmed',
        attack: num(target.melee),
        damage_kind_modifiers: { kinetic: 0, beam: 0 },
      };
    }
  }
  if (ctx.log) ctx.log(`[snatch] 抢夺成功！掷骰=${roll}>=4，伤害减半 ${rawDamage}→${halved}，获得武器`);
  if (ctx.broadcast) ctx.broadcast('snatch', { by: caster.id || caster.unitId, from: target.id || target.unitId });
  return { success: true, roll, halvedDamage: halved, stolenWeapon: stolen };
}

// ── 援助（两段式第 2 段）────────────────────────────────
const REACTION_WINDOW_MS = 10000;
const SHARE_DAMAGE = 5;
const COUNTER_DAMAGE = 5;
function applyDamage(u, v) {
  const s = u.currentStats || u;
  if (s.hp != null) s.hp = Math.max(0, s.hp - v);
  if (u.hp != null) u.hp = Math.max(0, u.hp - v);
}
function markForfeitNextTurn(u, kind) {
  if (!u) return;
  u._forfeitNext = u._forfeitNext || {};
  u._forfeitNext[kind] = true;
}
function findLineCell(a, b, battleState) {
  if (!a || !b) return null;
  const N = 6;
  for (let i = 1; i < N; i++) {
    const t = i / N;
    const q = Math.round(a.q + (b.q - a.q) * t);
    const r = Math.round(a.r + (b.r - a.r) * t);
    if ((q === a.q && r === a.r) || (q === b.q && r === b.r)) continue;
    const occupied = battleState.units.some(u => u.position && u.position.q === q && u.position.r === r);
    if (!occupied) return { q, r };
  }
  return null;
}
function resolveCover(ctx, choice) {
  const { battleState } = ctx;
  const pr = battleState && battleState.pendingReaction;
  if (!pr || pr.resolved) return { resolved: false };
  if (Date.now() > pr.expireAt) choice = 'give_up';
  pr.resolved = true;
  const helper = battleState.units.find(u => (u.id || u.unitId) === pr.helperId);
  const victim = battleState.units.find(u => (u.id || u.unitId) === pr.victimId);
  const attacker = battleState.units.find(u => (u.id || u.unitId) === pr.attackerId);
  const result = { choice };
  if (choice === 'move_share') {
    const cell = findLineCell(victim && victim.position, attacker && attacker.position, battleState);
    if (cell && helper) { helper.position = { q: cell.q, r: cell.r }; }
    if (victim) applyDamage(victim, SHARE_DAMAGE);
    if (helper) applyDamage(helper, SHARE_DAMAGE);
    result.shared = SHARE_DAMAGE;
    markForfeitNextTurn(helper, 'move');
  } else if (choice === 'attack_counter') {
    if (attacker) applyDamage(attacker, COUNTER_DAMAGE);
    result.countered = COUNTER_DAMAGE;
    markForfeitNextTurn(helper, 'attack');
  }
  battleState.pendingReaction = null;
  if (ctx.broadcast) ctx.broadcast('cover_resolved', result);
  if (ctx.log) ctx.log(`[cover] 援助结算 choice=${choice}`);
  return result;
}

// ── 联防纯函数（寻路层复用）─────────────────────────────
function cubeEquals(a, b) { return a.x === b.x && a.y === b.y && a.z === b.z; }
function areCollinear(a, b) {
  return (a.x === b.x) || (a.y === b.y) || (a.z === b.z);
}
function blockerLines(units) {
  const byFaction = {};
  for (const u of units) {
    if (!u || !u.position) continue;
    const f = unitRoleOf(u) || 'neutral';
    (byFaction[f] = byFaction[f] || []).push(axialToCube(u.position.q, u.position.r));
  }
  const lines = [];
  for (const f in byFaction) {
    const arr = byFaction[f];
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        if (!areCollinear(arr[i], arr[j])) continue;
        const line = arr.filter(c => areCollinear(c, arr[i]) && areCollinear(c, arr[j]));
        const sorted = line.slice().sort((a, b) => (a.x - b.x) || (a.y - b.y) || (a.z - b.z));
        let consecutive = sorted.length >= 3;
        for (let k = 1; k < sorted.length; k++) {
          const d = Math.max(
            Math.abs(sorted[k].x - sorted[k - 1].x),
            Math.abs(sorted[k].y - sorted[k - 1].y),
            Math.abs(sorted[k].z - sorted[k - 1].z)
          );
          if (d !== 1) { consecutive = false; break; }
        }
        if (consecutive) lines.push(sorted);
      }
    }
  }
  return lines;
}
function crossesBlockerSeam(a, b, line) {
  const N = 8;
  const ac = axialToCube(a.q, a.r), bc = axialToCube(b.q, b.r);
  for (let i = 1; i < N; i++) {
    const t = i / N;
    const px = ac.x + (bc.x - ac.x) * t;
    const py = ac.y + (bc.y - ac.y) * t;
    const pz = ac.z + (bc.z - ac.z) * t;
    if (line.some(c => Math.abs(c.x - px) < 1e-6 && Math.abs(c.y - py) < 1e-6 && Math.abs(c.z - pz) < 1e-6)) {
      return false;
    }
    for (let k = 1; k < line.length; k++) {
      const m = {
        x: (line[k].x + line[k - 1].x) / 2,
        y: (line[k].y + line[k - 1].y) / 2,
        z: (line[k].z + line[k - 1].z) / 2,
      };
      if (Math.abs(m.x - px) < 1e-6 && Math.abs(m.y - py) < 1e-6 && Math.abs(m.z - pz) < 1e-6) {
        return true;
      }
    }
  }
  return false;
}
function isCollinearBlockade(cur, next, units) {
  if (!cur || !next || !Array.isArray(units)) return false;
  const lines = blockerLines(units);
  for (const line of lines) {
    if (crossesBlockerSeam(cur, next, line)) return true;
  }
  return false;
}

module.exports = {
  unitHasSkill,
  // 决斗
  duelCheck, resolveDuel,
  // 抢夺
  resolveSnatch, getBestWeaponAttack, getTargetWeapon,
  // 援助
  resolveCover, REACTION_WINDOW_MS,
  // 空投
  pickupAirdrops, getHexKey, isClearTerrain,
  // 联防
  isCollinearBlockade, unitRoleOf, cubeDist,
};
