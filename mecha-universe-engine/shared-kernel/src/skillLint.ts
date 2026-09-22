/**
 * M6 · ROLL 分支「取代式」保存期防呆校验（前后端唯一真相源）
 * ------------------------------------------------------------------
 * 背景（引擎硬规则，见 services/combat-service/skillExecutor.cjs）：
 *   ROLL 一旦命中某个分支，主干的 DO / AFTER / COST **整段被跳过**，
 *   效果以「分支内部各自的 DO/AFTER/COST」为准。
 * 推论：**ROLL 非空 ⇒ 主干 DO/AFTER/COST 必须为空**。
 *   否则主干内容会被**静默丢弃**（不报错、不告警），策划极易误判为"词条没生效"。
 *
 * 本模块把该规则做成保存期（而非运行期）的显式校验：
 *   - 后端：POST /api/combat-glossary/config 落库前校验，违规即 400 拒绝（可 force 覆盖并记日志）；
 *   - 前端：编辑器保存前校验，违规即阻断并列出问题词条。
 * 两端共用本文件的同一份规则，杜绝"双端规则不一致"。
 */

export interface LintIssue {
  code: string;
  message: string;
  skillKey?: string;
}

export interface LintResult {
  errors: LintIssue[];
  warnings: LintIssue[];
  ok: boolean;
}

/** 归一化输入：避免前端(晶体形)与后端(真实形)结构差异导致规则分叉 */
export interface RollLintInput {
  /** 主干 DO / AFTER / COST 各段原子数 */
  mainCounts: { DO: number; AFTER: number; COST: number };
  /** ROLL 分支点集，如 [[1,3],[4,6]] */
  segments: Array<{ points?: number[] } | null | undefined>;
  /** 骰子面数，缺省 6 */
  sides?: number;
}

/**
 * 核心规则（唯一实现）。
 * 规则表：
 *   E_ROLL_REPLACE_MAIN  ROLL 非空且主干 DO/AFTER/COST 非空 → 主干会被静默丢弃（阻断）
 *   E_ROLL_BRANCH_MIN    ROLL 分支数 < 2 → 无法构成"命中/未命中"分叉（阻断）
 *   E_ROLL_RANGE_GAP     分支点集未覆盖 [1,sides] → 存在"未落入任何分支"的骰面（阻断）
 */
export function lintRollReplacement(input: RollLintInput, skillKey?: string): LintResult {
  const errors: LintIssue[] = [];
  const warnings: LintIssue[] = [];
  const segs = (input.segments || []).filter(Boolean) as Array<{ points?: number[] }>;
  const main = input.mainCounts || { DO: 0, AFTER: 0, COST: 0 };
  const mainTotal = (main.DO || 0) + (main.AFTER || 0) + (main.COST || 0);
  const sides = Number(input.sides) || 6;
  const tag = skillKey ? `「${skillKey}」` : '该词条';

  if (segs.length > 0 && mainTotal > 0) {
    errors.push({
      code: 'E_ROLL_REPLACE_MAIN',
      skillKey,
      message:
        `${tag}：ROLL 已有 ${segs.length} 个分支，命中分支会**整段取代**主干，` +
        `但主干 DO/AFTER/COST 仍有 ${mainTotal} 个原子（DO=${main.DO} AFTER=${main.AFTER} COST=${main.COST}）` +
        `——这些原子会被静默丢弃。请清空主干，或改用 ROLL 分支内部的 DO/AFTER/COST 表达。`,
    });
  }

  if (segs.length === 1) {
    errors.push({
      code: 'E_ROLL_BRANCH_MIN',
      skillKey,
      message: `${tag}：ROLL 只有 1 个分支，无法构成分叉（要求 ≥ 2 个分支且覆盖整个骰面区间）。`,
    });
  }

  if (segs.length >= 2) {
    const covered = new Set<number>();
    // ★ points 是「连续区间」而非离散点集：引擎取 min..max 作为该分支的命中区间
    //   （[1,3] 表示 1~3，见 GlossaryForgeCrystalView 的 crystalToReal 归并逻辑）。
    //   若按离散点判定会把 [1,3] 误判为只覆盖 {1,3}，从而误报区间缺失。
    for (const s of segs) {
      const seg = s as { points?: number[]; lower?: number; upper?: number };
      let lo: number;
      let hi: number;
      // 两种并存形态：
      //   - 编辑器晶体形：points 是「连续区间」，取 min..max（[1,3] 表示 1~3）
      //   - 落库/纯 Segment 形：lower / upper 显式端点（如 sweep 的 1-3 / 4-6 分支）
      const ps = (seg.points || []).map(Number).filter((n) => !Number.isNaN(n));
      if (ps.length) { lo = Math.min(...ps); hi = Math.max(...ps); }
      else if (typeof seg.lower === 'number' || typeof seg.upper === 'number') {
        lo = typeof seg.lower === 'number' ? seg.lower : 1;
        hi = typeof seg.upper === 'number' ? seg.upper : sides;
      } else continue;
      for (let i = lo; i <= hi; i++) covered.add(i);
    }
    const missing: number[] = [];
    for (let i = 1; i <= sides; i++) if (!covered.has(i)) missing.push(i);
    if (missing.length > 0) {
      errors.push({
        code: 'E_ROLL_RANGE_GAP',
        skillKey,
        message: `${tag}：ROLL 分支点集未覆盖骰面 1-${sides}，缺失点数 ${missing.join(',')} —— 掷出这些点数时该段无效果。`,
      });
    }
  }

  return { errors, warnings, ok: errors.length === 0 };
}

/** 适配器：真实落库形态（skill.tree = [{phase, atoms}]） */
export function lintSkillReal(skill: any, skillKey?: string): LintResult {
  const tree = Array.isArray(skill?.tree) ? skill.tree : [];
  const countOf = (phase: string) => {
    const n = tree.find((t: any) => t && t.phase === phase);
    return ((n && n.atoms) || []).length;
  };
  return lintRollReplacement(
    {
      mainCounts: { DO: countOf('DO'), AFTER: countOf('AFTER'), COST: countOf('COST') },
      segments: Array.isArray(skill?.roll?.segments) ? skill.roll.segments : [],
      sides: Number(skill?.roll?.sides) || 6,
    },
    skillKey ?? skill?.key,
  );
}

/** 适配器：编辑器晶体形态（sk.atoms = {WHEN:[],DO:[],...}） */
export function lintSkillCrystal(sk: any, skillKey?: string): LintResult {
  const atoms = sk?.atoms || {};
  const countOf = (phase: string) => ((atoms[phase] || []) as any[]).length;
  return lintRollReplacement(
    {
      mainCounts: { DO: countOf('DO'), AFTER: countOf('AFTER'), COST: countOf('COST') },
      segments: Array.isArray(sk?.roll?.segments) ? sk.roll.segments : [],
      sides: Number(sk?.roll?.sides) || 6,
    },
    skillKey,
  );
}
