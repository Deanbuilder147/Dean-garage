/**
 * 触发器映射表（批次1 · 1.2）
 * 编辑器 TIMING 枚举 ↔ 引擎 fireReaction 事件名。
 *
 * ⚠ 状态声明（2026-12-06 阶段A 复核）
 * ----------------------------------------------------------------
 * ① **本表当前零消费方**：`resolveEditorTrigger` / `EDITOR_TIMING_TO_ENGINE` /
 *    `ENGINE_TO_EDITOR_TIMING` 在 backend-gateway/src、services、shared-kernel、
 *    scripts、frontend 内引用数均为 0（仅 dist 编译产物存在）。
 *    它是「文档型常量」，**不参与任何派发**。改动本表不会改变线上行为。
 * ② **权威在别处**：真实点火集合是 `routes/combat.ts` 里 `fireReaction('<相位>')`
 *    的实际字面量（当前 18 个）。本表只是映射意向，**不得**反过来当成点火清单。
 * ③ 2026-12-06 修正了 4 处错值（此前会误导接线）：
 *    - on_turn_start → 引擎实点为 `on_unit_turn_start`（不是同名）
 *    - on_airdrop_received → 引擎实点为 `on_airdrop_receive`（数个 d）
 *    - post_melee_damage → 引擎已无此点火点（斩杀迁至 tag post_damage）
 *    - on_step_point → 引擎从未有点火点
 *    后两者列入 NO_ENGINE_IGNITION，接线前必须先在 combat.ts 补点火。
 *
 * 背景：Phase A 曾宣称「编辑器枚举 ≡ shared-kernel TIMING ≡ 引擎事件名」三头对齐，
 * 实测三头并不一致（编辑器 13 / TIMING 37 / 实际点火 18）。该说法已废止。
 *
 * 新增接线点时必须：① 在 shared-kernel TIMING 加键 → ② 跑 sync-enums.mjs 同步前端镜像
 * → ③ 在此表登记 → ④ 在 combat.ts GATEWAY_KNOWN_TRIGGERS 登记（启动自检）
 * → ⑤ 跑 `npm run test:trigger-map`（本表目标事件必须真实存在于点火集合）。
 */

// 编辑器 TIMING 选项 → 引擎 fireReaction 事件名（键即编辑器语义，值为引擎实点）
export const EDITOR_TIMING_TO_ENGINE: Record<string, string> = {
  on_attacked: 'on_attacked',
  on_damage_dealt: 'on_damage_dealt',
  post_melee_damage: 'post_melee_damage',   // 引擎无点火点，见 NO_ENGINE_IGNITION
  on_kill: 'on_kill',
  on_attack_start: 'on_attack_start',
  on_target_selected: 'on_target_selected',
  on_turn_start: 'on_unit_turn_start',      // ★ 修正：实点带 unit_ 前缀
  on_round_start: 'on_round_start',
  on_ally_attacked: 'on_ally_attacked',
  on_move_path: 'on_move_path',
  on_step_point: 'on_step_point',           // 引擎无点火点，见 NO_ENGINE_IGNITION
  on_airdrop_received: 'on_airdrop_receive', // ★ 修正：实点为 receive
  none: 'none',
};

/**
 * 编辑器可选、但引擎**没有任何点火点**的时机。
 * 接线（在本表之外真正派发）前必须先到 combat.ts 补 fireReaction，否则词条永不触发。
 */
export const NO_ENGINE_IGNITION: Record<string, string> = {
  post_melee_damage: '斩杀已迁至 tag post_damage；raw handler 仅保留为紧急回退杠杆，不再点火',
  on_step_point: '引擎从未实现逐格移动点火；需要逐格事件请用 on_move_path',
};

// 反向映射：引擎事件 → 编辑器 TIMING 选项（引擎回写 UI 用）
export const ENGINE_TO_EDITOR_TIMING: Record<string, string> = Object.fromEntries(
  Object.entries(EDITOR_TIMING_TO_ENGINE).map(([k, v]) => [v, k]),
);

// 复合触发：编辑器单一时机概念的原子，实际需「事件 + 条件」组合表达。
// 这些并非独立引擎事件，由 WHEN 事件 + IF 条件（CONDITION_TYPE）复合承载。
export const COMPOSITE_TRIGGERS: Record<string, { when: string; ifCond?: string; note: string }> = {
  // A11 低血量触发：受击/造成伤害后，IF 自身 HP < 阈值
  low_hp: {
    when: 'on_damage_dealt',
    ifCond: 'hp_compare',
    note: 'B2 HP<阈值；由 WHEN(on_damage_dealt) + IF(hp_compare) 复合，非单一引擎 trigger',
  },
  // A12 每局限次：任意事件 + limit_scope=match 复合
  per_match_limit: {
    when: 'on_attacked',
    note: 'A12 每局限次 = 任意事件 + limit_scope=match（由 battle_id/round 计数钳制）',
  },
  // H1 目标被选中预检：on_target_selected 即通用合法性闸门（见 generic_target_select.cjs）
  target_selected_precheck: {
    when: 'on_target_selected',
    note: 'on_target_selected 由 generic_target_select 注册为通用预检（目标存在/未阵亡/非自杀），与 duel 解耦',
  },
};

/** 解析编辑器时机键 → 引擎事件名（复合触发返回其主事件名） */
export function resolveEditorTrigger(timingKey: string): string {
  return EDITOR_TIMING_TO_ENGINE[timingKey] ?? timingKey;
}
