'use strict';

/**
 * 火力覆盖等范围技能的排除防御。
 *
 * 只识别词条排除清单中明确声明的三种防御：
 *   - 守护：单位 statusEffects 中 source/label 等身份字段精确匹配，并仍有可用层数；命中后完全失效；
 *   - 全覆式装甲：unit.equipment.full_armor；
 *   - 抗性涂层：unit.equipment.coating。
 *
 * 命中后本发免伤，并令对应防御完全失效。记录写入 unit._meta.coverage_consumed_skills，
 * 供技能施放与部署链路拦截“挡过本场不可再用/部署”的词条。
 */

const DEFENSE_PRIORITY = ['守护', '全覆式装甲', '抗性涂层'];

function normalizeExcludedSkills(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim()))];
}

function statusIdentity(status) {
  if (!status || typeof status !== 'object') return '';
  const direct = [
    status.source,
    status.label,
    status.name,
    status.key,
    status.skill_key,
    status.skillKey,
    status.status,
  ].find((v) => typeof v === 'string' && v.trim());
  return direct ? direct.trim() : '';
}

function statusCharges(status) {
  if (!status || typeof status !== 'object') return 0;
  const consumption = status.consumption;
  if (consumption && typeof consumption === 'object') {
    const raw = consumption.remaining ?? consumption.charges ?? consumption.count;
    if (raw != null) {
      const n = Number(raw);
      return Number.isFinite(n) ? Math.max(0, n) : 0;
    }
    if (consumption.mode === 'duration') {
      const n = Number(status.remainingTurns ?? status.duration ?? 0);
      return Number.isFinite(n) ? Math.max(0, n) : 0;
    }
  }
  const raw = status.remaining ?? status.remainingCharges ?? status.charges ?? status.remainingTurns;
  if (raw != null) {
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  }
  // 旧状态没有层数字段时按一层处理，避免已挂载的守护永远无法触发。
  return 1;
}

function equipmentActive(value) {
  if (!value || value === false) return false;
  if (value === true) return true;
  if (typeof value !== 'object') return false;
  if (value.destroyed === true || value.disabled === true || value.broken === true || value.consumed === true) return false;
  if (value.active === false || value.enabled === false || value.is_active === false) return false;
  if (['destroyed', 'disabled', 'broken', 'consumed'].includes(String(value.status || '').toLowerCase())) return false;
  if (value.durability != null && Number(value.durability) <= 0) return false;
  if (value.hp != null && Number(value.hp) <= 0) return false;
  return true;
}

function recordConsumedSkill(unit, skillName) {
  if (!unit || !skillName) return;
  unit._meta = unit._meta || {};
  const list = Array.isArray(unit._meta.coverage_consumed_skills)
    ? unit._meta.coverage_consumed_skills
    : (unit._meta.coverage_consumed_skills = []);
  if (!list.includes(skillName)) list.push(skillName);
}

function consumeGuard(unit, status) {
  if (!unit || !Array.isArray(unit.statusEffects)) return 0;
  const index = unit.statusEffects.indexOf(status);
  if (index < 0) return 0;
  // 2026-12-03 裁定：守护挡下火力覆盖后本场完全失效，不保留剩余层数。
  const consumption = status.consumption;
  if (consumption && typeof consumption === 'object') {
    for (const key of ['remaining', 'charges', 'count']) {
      if (consumption[key] != null) consumption[key] = 0;
    }
  }
  for (const key of ['remaining', 'remainingCharges', 'charges', 'remainingTurns', 'duration']) {
    if (status[key] != null) status[key] = 0;
  }
  unit.statusEffects.splice(index, 1);
  return 0;
}

/**
 * 查找并消耗一个生效的排除防御。
 * @returns {{blockedBy:string, consumed:boolean, remainingCharges:number|null}|null}
 */
function consumeCoverageDefense(unit, excludedSkills) {
  const excluded = normalizeExcludedSkills(excludedSkills);
  if (!unit || excluded.length === 0) return null;

  for (const skillName of DEFENSE_PRIORITY) {
    if (!excluded.includes(skillName)) continue;

    if (skillName === '守护') {
      const status = (Array.isArray(unit.statusEffects) ? unit.statusEffects : [])
        .find((s) => statusIdentity(s) === skillName && statusCharges(s) > 0);
      if (status) {
        const remainingCharges = consumeGuard(unit, status);
        recordConsumedSkill(unit, skillName);
        return { blockedBy: skillName, consumed: true, remainingCharges };
      }
      continue;
    }

    const equipmentKey = skillName === '全覆式装甲' ? 'full_armor' : 'coating';
    const equipment = unit.equipment && unit.equipment[equipmentKey];
    if (equipmentActive(equipment)) {
      unit.equipment[equipmentKey] = false;
      recordConsumedSkill(unit, skillName);
      return { blockedBy: skillName, consumed: true, remainingCharges: 0 };
    }
  }

  return null;
}

/** 只读识别，供预览/展示使用；不消耗状态。 */
function findCoverageDefense(unit, excludedSkills) {
  const excluded = normalizeExcludedSkills(excludedSkills);
  if (!unit || excluded.length === 0) return null;
  for (const skillName of DEFENSE_PRIORITY) {
    if (!excluded.includes(skillName)) continue;
    if (skillName === '守护') {
      const status = (Array.isArray(unit.statusEffects) ? unit.statusEffects : [])
        .find((s) => statusIdentity(s) === skillName && statusCharges(s) > 0);
      if (status) return { blockedBy: skillName, remainingCharges: statusCharges(status) };
    } else {
      const key = skillName === '全覆式装甲' ? 'full_armor' : 'coating';
      if (equipmentActive(unit.equipment && unit.equipment[key])) {
        return { blockedBy: skillName, remainingCharges: 0 };
      }
    }
  }
  return null;
}

module.exports = {
  DEFENSE_PRIORITY,
  normalizeExcludedSkills,
  findCoverageDefense,
  consumeCoverageDefense,
};
