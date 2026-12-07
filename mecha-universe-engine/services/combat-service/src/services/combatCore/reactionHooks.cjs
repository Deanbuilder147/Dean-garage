/**
 * reactionHooks.cjs — 大爆炸收口（2026-09-22）
 *
 * 原 reactionHandlers 各卡「相位派发行为」（斩杀/再动/抢夺检测/援助挂起/幸运/通用预检/联防/空投生成）
 * 原样搬入 HookChain 作为 raw handler，行为零改动。combat.ts 的 fireReaction 现已改派发到
 * HookChain.fireRaw，故本文件在 combat.ts 启动时 require 一次即完成注册（副作用）。
 *
 * 端点结算函数（resolveDuel/resolveSnatch/resolveCover/pickupAirdrops/isCollinearBlockade）见 pendingResolvers.cjs。
 */
const hookChain = require('./hookChain.cjs');
const P = require('./pendingResolvers.cjs');
const { unitHasSkill } = P;

function num(v, d = 0) { return typeof v === 'number' ? v : d; }
function rollD6(manual) { return manual != null ? manual : (1 + Math.floor(Math.random() * 6)); }
function getHp(u) { return u == null ? null : (u.hp != null ? u.hp : (u.currentStats && u.currentStats.hp)); }
function setHp(u, v) {
  if (!u) return;
  if (u.currentStats) u.currentStats.hp = v;
  u.hp = v;
}
const PASSABLE = new Set(['clear', 'plain', 'grass', 'road', 'low_cover', 'ruins']);
function isClearTerrain(terrain) {
  if (!terrain) return true;
  return PASSABLE.has(String(terrain).toLowerCase());
}

// H2 斩杀 execute（post_melee_damage）
hookChain.registerHandler('post_melee_damage', (ctx) => {
  const { caster, target, attackStat, dice } = ctx;
  if (attackStat && attackStat !== 'melee') return null;
  if (!unitHasSkill(caster, 'execute')) return null;
  const hp = getHp(target);
  if (hp == null || hp <= 0 || hp >= 5) return null;
  const roll = rollD6(dice);
  const success = roll > hp;
  if (success) {
    setHp(target, 0);
    if (ctx.log) ctx.log(`[execute] 斩杀成功！目标 HP=${hp}，掷骰=${roll} > ${hp}`);
    if (ctx.broadcast) ctx.broadcast('execute_lethal', { targetId: target.id || target.unitId, roll, hp });
    return { killed: true, killConfirmed: true, lethalRoll: roll };
  }
  if (ctx.log) ctx.log(`[execute] 斩杀失败，目标 HP=${hp}，掷骰=${roll} 未超过`);
  return { lethalRoll: roll, success: false };
}, { id: 'r:lethal' });

// H2 再动 reactivate（on_kill）
hookChain.registerHandler('on_kill', (ctx) => {
  const { caster, battleState } = ctx;
  if (!unitHasSkill(caster, 'reactivate')) return null;
  const round = ctx.round != null ? ctx.round : (battleState && battleState.round);
  if (caster._lastReactivationRound === round) return null; // no_consecutive
  caster._lastReactivationRound = round;
  // ★ M47（用户裁决 2026-12-07）：「除了『再动』技能或者裁判调整，应该没有第四种方式增加 ap」。
  //   —— 这条的前提是「再动」真的能加，而它此前**从来没加过**：旧实现写的是
  //   `currentStats.actionPoints / movePoints`，那是单位属性快照上的字段，全仓没有任何消费方；
  //   真正的行动点池是 `caster.action_points`（三桶：MOVE / ATTACK / DEFEND）。
  //   现在改为「整池恢复 + 解除待机」，恢复到的上限取该单位的登场值（没有则回退默认池）。
  //   注意：默认池数字必须与 Gateway 的 DEFAULT_ACTION_POINTS 一致，
  //   门禁 scripts/ap-economy.test.mjs 会比对这两处，改一处不改另一处会直接报红。
  const apPool = caster.action_points_initial || { MOVE: 1, ATTACK: 2, DEFEND: 1 };
  caster.action_points = { ...apPool }; // AP-WRITE:reactivate
  caster.standby = false;
  caster.extraTurn = true;
  caster.reactivatedRound = round;
  if (ctx.log) ctx.log('[reactivate] 再动！行动点已恢复为登场值，本回合可再次行动');
  if (ctx.broadcast) ctx.broadcast('reactivate', { unitId: caster.id || caster.unitId });
  return { reactivated: true };
}, { id: 'r:extra_turn' });

// H3 抢夺检测（on_damage_dealt，两段式第 1 段）
hookChain.registerHandler('on_damage_dealt', (ctx) => {
  const { caster, target, damage } = ctx;
  if (!unitHasSkill(caster, 'snatch')) return null;
  const best = P.getBestWeaponAttack(target);
  if (damage <= best) return null;
  return {
    canSnatch: true,
    bestWeaponAttack: best,
    targetWeapon: P.getTargetWeapon(target),
  };
}, { id: 'r:steal' });

// H? 援助挂起（on_ally_attacked）
hookChain.registerHandler('on_ally_attacked', (ctx) => {
  const { battleState, caster, target } = ctx; // caster=攻击者A, target=被击友军B
  if (!battleState || !battleState.units) return { pending: false };
  const helper = battleState.units.find(u => {
    if (u === target) return false;
    if (P.unitRoleOf(u) !== P.unitRoleOf(target)) return false;
    if (!unitHasSkill(u, 'cover')) return false;
    const range = Math.max(
      num((u.currentStats || u).melee), num((u.currentStats || u).ranged), 6
    );
    const d = P.cubeDist(u.position, target.position);
    return d <= range;
  });
  if (!helper) return { pending: false };
  battleState.pendingReaction = {
    type: 'cover',
    attackerId: caster.id || caster.unitId,
    victimId: target.id || target.unitId,
    helperId: helper.id || helper.unitId,
    expireAt: Date.now() + P.REACTION_WINDOW_MS,
    resolved: false,
    options: ['move_share', 'attack_counter', 'give_up'],
  };
  if (ctx.broadcast) ctx.broadcast('cover_pending', battleState.pendingReaction);
  if (ctx.log) ctx.log(`[cover] 友军 ${target.id || target.unitId} 受击，援助者 ${helper.id || helper.unitId} 收到反应窗口`);
  return { pending: true, helperId: helper.id || helper.unitId };
}, { id: 'r:cover' });

// H5 幸运 lucky（on_unit_turn_start）
hookChain.registerHandler('on_unit_turn_start', (ctx) => {
  const { caster, dice } = ctx;
  if (!unitHasSkill(caster, 'lucky')) return null;
  if (!caster._airdropBuff) return null; // 未获得空投增益不触发
  const roll = rollD6(dice);
  let effect;
  if (roll <= 2) effect = 'skip_attack';
  else if (roll <= 4) effect = 'allow_attack';
  else effect = 'extra_move_and_attack';
  caster._luckyEffect = effect;
  caster._luckyRoll = roll;
  if (ctx.log) ctx.log(`[lucky] 幸运掷骰=${roll} → ${effect}`);
  if (ctx.broadcast) ctx.broadcast('lucky_roll', { unitId: caster.id || caster.unitId, roll, effect });
  return { effect, roll };
}, { id: 'r:lucky' });

// A9/H1 通用「目标被选中」预检（on_target_selected）
hookChain.registerHandler('on_target_selected', (ctx) => {
  const caster = ctx && ctx.caster;
  const target = ctx && ctx.target;
  if (!caster || !target) return { ok: false, reason: 'MISSING_UNIT' };
  if (caster._destroyed || (typeof caster.hp === 'number' && caster.hp <= 0)) {
    return { ok: false, reason: 'CASTER_DOWN' };
  }
  if (target._destroyed || (typeof target.hp === 'number' && target.hp <= 0)) {
    return { ok: false, reason: 'TARGET_DOWN' };
  }
  const _uid = (u) => u == null ? null : String(u.id != null ? u.id : u.unit_id);
  if (_uid(caster) && _uid(caster) === _uid(target)) {
    return { ok: false, reason: 'SELF_TARGET' };
  }
  return { ok: true, reason: null };
}, { id: 'r:generic_target_select' });

// H6 联防（on_move_path）
hookChain.registerHandler('on_move_path', (ctx) => {
  const { cur, next, units } = ctx;
  return P.isCollinearBlockade(cur, next, units) ? { blocked: true } : null;
}, { id: 'r:zoc_block' });

// H4 空投生成（on_round_start，round>=2）
hookChain.registerHandler('on_round_start', (ctx) => {
  const { battleState, round } = ctx;
  if (round == null || round < 2) return { items: [], spawned: 0 };
  const map = battleState && battleState.map;
  const cols = (map && map.cols) || (map && map.width) || 20;
  const rows = (map && map.rows) || (map && map.height) || 20;
  const occupied = new Set();
  if (battleState.units) {
    for (const u of battleState.units) {
      if (u.position) occupied.add(P.getHexKey(u.position.q, u.position.r));
    }
  }
  if (Array.isArray(battleState.groundItems)) {
    for (const g of battleState.groundItems) occupied.add(P.getHexKey(g.q, g.r));
  }
  const count = rollD6();
  const spawned = [];
  const MAX_TRIES = count * 20;
  let tries = 0;
  while (spawned.length < count && tries < MAX_TRIES) {
    tries++;
    const q = Math.floor(Math.random() * cols);
    const r = Math.floor(Math.random() * rows);
    const key = P.getHexKey(q, r);
    if (occupied.has(key)) continue;
    const cell = map && map.cells && map.cells[r] && map.cells[r][q];
    const terrain = cell && (cell.terrain || cell.type);
    if (!isClearTerrain(terrain)) continue;
    occupied.add(key);
    spawned.push({
      q, r,
      items: [{ name: '补给箱', type: 'weapon', def: { type: 'airdrop_rifle', attack: 3, damage_kind_modifiers: { kinetic: 0, beam: 0 } } }],
      faction: null,
      spawned_round: round,
    });
  }
  if (!Array.isArray(battleState.groundItems)) battleState.groundItems = [];
  battleState.groundItems.push(...spawned);
  if (ctx.broadcast) ctx.broadcast('airdrop_spawn', { items: spawned, round });
  if (ctx.log) ctx.log(`[airdrop] 第 ${round} 轮空投 ${spawned.length} 个补给箱`);
  return { items: spawned, spawned: spawned.length };
}, { id: 'r:airdrop' });

module.exports = { registered: true };
