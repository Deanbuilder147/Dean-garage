/**
 * TagRegistry - 词条注册表
 * 管理所有词条定义，提供按阶段、优先级、效果类型查询
 */

const execute = require('./tags/execute.cjs');
const duel = require('./tags/duel.cjs');
const plunder = require('./tags/plunder.cjs');
const focusedShot = require('./tags/focused_shot.cjs');
const luck = require('./tags/luck.cjs');
const reattack = require('./tags/reattack.cjs');
const assist = require('./tags/assist.cjs');
const airdrop = require('./tags/airdrop.cjs');
const formationDefense = require('./tags/formation_defense.cjs');
const resistance = require('./tags/resistance.cjs');

/**
 * 内置词条的「附加触发相位」基线（无法从 trigger.phase 推导的多相位登记）。
 * 配置化词条若需多相位，可在定义中声明 extra_phases: ['x','y']。
 */
const BASE_BY_PHASE = {
  round_start: ['airdrop'],
  turn_start: ['luck'],
  pre_attack: ['duel', 'focused_shot'],
  post_damage: ['execute', 'plunder'],
  on_kill: ['reattack'],
  on_ally_attacked: ['assist'],
  on_damage_taken: ['resistance'],
  on_airdrop_receive: ['luck'],
  movement_check: ['formation_defense']
};

class TagRegistry {
  constructor() {
    // 内置词条（代码定义：兜底 + 默认集合）
    this.builtin = {
      execute,
      duel,
      plunder,
      focused_shot: focusedShot,
      luck,
      reattack,
      assist,
      airdrop,
      formation_defense: formationDefense,
      resistance
    };
    // ★ 配置化（2026-09-21）：this.tags = 内置 ∪ 配置装载；配置可覆盖同名内置。
    this.tags = { ...this.builtin };
    this.configTags = {};
    this.rebuildIndexes();
  }

  /** 依据 this.tags 重建全部索引（byPhase / byPriority / byEffect） */
  rebuildIndexes() {
    const byPhase = {};
    for (const k of Object.keys(BASE_BY_PHASE)) byPhase[k] = [...BASE_BY_PHASE[k]];
    const push = (phase, id) => {
      if (!phase) return;
      if (!byPhase[phase]) byPhase[phase] = [];
      if (!byPhase[phase].includes(id)) byPhase[phase].push(id);
    };
    for (const [id, tag] of Object.entries(this.tags)) {
      const t = tag || {};
      push(t.trigger && t.trigger.phase, id);
      const extras = (t.params && t.params.extra_phases) || t.extra_phases || [];
      if (Array.isArray(extras)) for (const p of extras) push(p, id);
    }
    this.byPhase = byPhase;

    this.byPriority = Object.entries(this.tags)
      .map(([id, t]) => ({
        id,
        name: (t && t.name) || id,
        priority: Number((t && t.params && t.params.priority) ?? 0) || 0,
      }))
      .sort((a, b) => (b.priority - a.priority) || String(a.id).localeCompare(String(b.id)));

    const byEffect = {};
    for (const [id, t] of Object.entries(this.tags)) {
      for (const e of ((t && t.effects) || [])) {
        const ty = e && e.type;
        if (!ty) continue;
        if (!byEffect[ty]) byEffect[ty] = [];
        if (!byEffect[ty].includes(id)) byEffect[ty].push(id);
      }
    }
    this.byEffect = byEffect;
  }

  /**
   * 单条注册（配置或代码均可调用）
   * @returns {{ok:boolean, id?:string, reason?:string}}
   */
  registerTag(def) {
    if (!def || !def.id) return { ok: false, reason: 'MISSING_ID' };
    if (!def.trigger || !def.trigger.phase) return { ok: false, reason: 'MISSING_PHASE' };
    if (!Array.isArray(def.effects) || !def.effects.length) return { ok: false, reason: 'MISSING_EFFECTS' };
    this.tags[def.id] = { ...def, params: { priority: 0, ...(def.params || {}) } };
    this.rebuildIndexes();
    return { ok: true, id: def.id };
  }

  /**
   * ★ 配置化装载：把配置中的词条定义并入注册表。
   *   使策划在编辑器里新建的词条**无需后端改码**即可参与触发。同 id 覆盖内置（配置优先）。
   * @param {object} map 形如 { [id]: tagDef }
   * @returns {{loaded:number, errors:string[]}}
   */
  loadFromConfig(map) {
    if (!map || typeof map !== 'object') return { loaded: 0, errors: [] };
    const errors = [];
    let loaded = 0;
    for (const [key, def] of Object.entries(map)) {
      if (!def || typeof def !== 'object') continue;
      const d = { ...def, id: def.id || key };
      const r = this.registerTag(d);
      if (r.ok) { this.configTags[d.id] = d; loaded++; }
      else errors.push(`${key}: ${r.reason}`);
    }
    return { loaded, errors };
  }

  /** 已装载的配置化词条数量（自检用） */
  getConfigCount() {
    return Object.keys(this.configTags || {}).length;
  }

  /**
   * 获取所有词条
   */
  getAll() {
    return Object.values(this.tags);
  }

  /**
   * 根据ID获取词条
   */
  getById(id) {
    return this.tags[id];
  }

  /**
   * 获取指定阶段的词条ID列表
   */
  getTagsByPhase(phase) {
    return this.byPhase[phase] || [];
  }

  /**
   * 获取指定阶段的完整词条
   */
  getFullTagsByPhase(phase) {
    const tagIds = this.getTagsByPhase(phase);
    return tagIds.map(id => this.tags[id]).filter(Boolean);
  }

  /**
   * 按优先级获取词条（从高到低）
   */
  getTagsByPriority(phase = null) {
    if (phase) {
      const tagIds = this.getTagsByPhase(phase);
      return this.byPriority.filter(t => tagIds.includes(t.id));
    }
    return [...this.byPriority];
  }

  /**
   * 获取指定效果类型的词条
   */
  getTagsByEffect(effectType) {
    const tagIds = this.byEffect[effectType] || [];
    return tagIds.map(id => this.tags[id]).filter(Boolean);
  }

  /**
   * 获取词条列表（按优先级排序）
   */
  getTagsForPhase(phase) {
    const tagIds = this.getTagsByPhase(phase);
    return this.byPriority
      .filter(t => tagIds.includes(t.id))
      .map(t => this.tags[t.id])
      .filter(Boolean);
  }

  /**
   * 获取词条中文名称
   */
  getTagName(id) {
    const tag = this.tags[id];
    return tag ? tag.name : id;
  }

  /**
   * 获取词条信息摘要
   */
  getSummary() {
    return {
      total: Object.keys(this.tags).length,
      byPhase: Object.fromEntries(
        Object.entries(this.byPhase).map(([k, v]) => [k, v.length])
      ),
      tags: Object.entries(this.tags).map(([id, tag]) => ({
        id,
        name: tag.name,
        phase: tag.trigger.phase,
        priority: tag.params.priority
      }))
    };
  }
}

// 单例导出
module.exports = new TagRegistry();
