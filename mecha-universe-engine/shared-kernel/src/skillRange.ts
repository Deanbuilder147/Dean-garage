/**
 * 词条射程字段的落库消毒（M48 / 对应 E-01、E-02、E-06）。
 *
 * 为什么单独抽成纯函数：
 *   1. 这段逻辑必须可被门禁直接调用，否则「保存后射程会不会漂移」只能靠人工点一次保存来验，
 *      而人工验证恰恰是这次地雷活下来的原因（点一次全库 43 条一起漂移、无撤销）。
 *   2. 它不依赖 Express / 数据库 / logger，能被任何调用方复用（词条保存、Excel 导入、配置热装载）。
 *
 * 权威口径（裁定第六章 + 裁定 6.1）：
 *   派生上限 = DEFAULT_RANGE_BY_CATEGORY[category] + bonus_range
 *   min_range 是「盲区」（狙击 4 格打不到 4 格以内），是数据，**不是**基准。
 *   绝对射程字段 cast_range / max_range / range_max / range 一律不得落库为真相源。
 *
 * 本函数只处理后三个（cast_range 的转译在 glossary 路由里已有一套历史实现，不在这里重复，
 * 避免两处规则漂移；两者口径完全一致，后续可合并）。
 */
import { DEFAULT_RANGE_BY_CATEGORY, resolveSkillCategory } from './hexMath.js';

/** 被禁止作为射程真相源的绝对字段（cast_range 由调用方单独处理） */
export const DEPRECATED_ABSOLUTE_RANGE_FIELDS = ['max_range', 'range_max', 'range'] as const;

export interface RangeSanitizeReport {
  /** 被删除的字段名 */
  dropped: string[];
  /** 被转译进 bonus_range 的字段名 */
  translated: string[];
  /** 需要调用方记录的问题（不做阻断，只提示） */
  warnings: string[];
}

/**
 * 原地消毒一个词条对象的射程字段。
 *
 * @param skill 词条对象（会被原地修改）
 * @param key   词条主键，仅用于告警文案
 * @returns 处理报告
 */
export function sanitizeSkillRangeFields(skill: any, key = ''): RangeSanitizeReport {
  const report: RangeSanitizeReport = { dropped: [], translated: [], warnings: [] };
  if (!skill || typeof skill !== 'object') return report;
  const label = key || String(skill.key ?? skill.name ?? '?');

  for (const dep of DEPRECATED_ABSOLUTE_RANGE_FIELDS) {
    if (skill[dep] == null) continue;
    const abs = Number(skill[dep]);
    delete skill[dep];
    report.dropped.push(dep);
    if (!Number.isFinite(abs) || abs < 0) {
      report.warnings.push(`词条 "${label}" 的废止字段 ${dep} 无法解析为数字，已丢弃。`);
      continue;
    }
    // 只有「没有显式加成」时才用它兜底转译。
    // 两个来源同时存在时相加会让射程翻倍（abs 本身就含基准，bonus 也含加成）。
    if (skill.bonus_range == null) {
      const cat = skill.category || resolveSkillCategory(skill) || 'ranged';
      const base = Number(DEFAULT_RANGE_BY_CATEGORY[cat] ?? 3);
      skill.category = cat;
      skill.bonus_range = Math.max(0, abs - base);
      report.translated.push(dep);
      report.warnings.push(
        `词条 "${label}" 携带废止字段 ${dep}=${abs}，已转译为 category=${cat}+bonus_range=${skill.bonus_range}（基准 ${base}）。`,
      );
    } else {
      report.warnings.push(
        `词条 "${label}" 携带废止字段 ${dep}=${abs}，已有 bonus_range=${skill.bonus_range}，直接丢弃该字段。`,
      );
    }
  }

  // 地雷体检：旧前端会把射程上限全折进 bonus_range 并把 min_range 写死 1。
  // 后端无法分辨「用户真的想去掉盲区」还是「界面折算」，所以只告警不阻断。
  const cat = (skill.category || resolveSkillCategory(skill)) as string;
  const base = Number(DEFAULT_RANGE_BY_CATEGORY[cat] ?? 1);
  const bonus = Number(skill.bonus_range) || 0;
  const min = Number(skill.min_range);
  if (min === 1 && base > 0 && bonus > base) {
    report.warnings.push(
      `词条 "${label}" 疑似被前端折算：min_range=1 且 bonus_range=${bonus} > 基准 ${base}`
        + `（派生上限 ${base + bonus}）。正确写法是 bonus_range = 上限 − 基准，且保留原盲区。`,
    );
  }
  return report;
}
