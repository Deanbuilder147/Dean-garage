/**
 * 技能分类唯一入口（被动 / 主动判定）。
 *
 * ★ 为什么需要这个模块：改造前 5 个视图函数各自写了一份**英文键**白名单
 *   `['counter','block','assist','guard','blockade','scout','execute','duel','snatch',
 *     'full_armor','coating','reactivate','lucky']`，而词条库 `skills` 的主键是**中文**
 *   （反击/格挡/长柄/…），`unit.skills[].type` 落库时也是中文。
 *   结果：`passiveTypes.has(s.type)` 命中率 **0** —— 主动技能列表里混进全部被动词条，
 *   被动列表永远为空。这不是命名不统一，是功能失效。
 *
 * 口径（与 `battle/threatRange.js` 的「只认 action_type、不靠中文猜」保持一致）：
 *   1. 优先读网关在 `/state` 里派生的结构化字段 `action_type`（见 combatStateView.enrichSkillForView）。
 *      `action_type === 'passive'` 即被动；有值且不是 passive → 一律主动（含 attack/heal/buff/debuff/...）。
 *   2. `action_type` 缺失（旧 state / 老存档）→ 回退**中文主键**集合（下方 PASSIVE_SKILL_NAMES），
 *      **不再使用英文键集合**（英文键里 blockade / snatch / lucky / reactivate 本身已是废弃旧键）。
 *   3. 两边都对不上 → 视为主动（宁可在主动列表里多一条可点但会被后端拒绝的技能，
 *      也不要把真正的主动技能藏进被动列表）。
 *
 * 禁止在任何视图里再写一份技能类型字面量白名单；要改规则只改这里。
 */

/** 结构化类型字段的权威取值 */
export const PASSIVE_ACTION_TYPE = 'passive'

/**
 * 中文主键回退集合 —— 取值依据：
 * `services/combat-service/src/config/glossary-skill-config.json` 的 `skills`
 * 中「主键为中文且 action_type === 'passive'」的条目（2026-12 快照，共 19 条）。
 * 已核对：中文主键里没有「同名不同 action_type」的歧义项
 * （斩杀 / 抢夺 / 专注射击在配置里是 attack，故**不**在此集合）。
 * 配置改动后请同步本节，不要凭记忆补名字。
 */
export const PASSIVE_SKILL_NAMES = new Set([
  '反击', '格挡', '长柄', '扫射', '稳定', '侦察', '全覆式装甲', '抗性涂层', '变形',
  '决斗', '幸运', '再动', '援助', '空投', '联防', '迷雾系统', '增援', '奇袭', '隐匿',
])

/** 取技能的可读标识（用于中文主键回退匹配）：key > skill_key > type > name */
function skillIdentifiers(skill) {
  const out = []
  for (const v of [skill.key, skill.skill_key, skill.skillKey, skill.type, skill.name]) {
    if (typeof v === 'string' && v.trim()) out.push(v.trim())
  }
  return out
}

/** 结构化 action_type 归一（缺失返回 ''） */
export function actionTypeOf(skill) {
  const raw = skill?.action_type ?? skill?.actionType
  if (raw === null || raw === undefined) return ''
  return String(raw).trim().toLowerCase()
}

/**
 * 是否被动技能。
 * @param {object|null|undefined} skill
 * @returns {boolean}
 */
export function isPassiveSkill(skill) {
  if (!skill || typeof skill !== 'object') return false
  const actionType = actionTypeOf(skill)
  if (actionType) return actionType === PASSIVE_ACTION_TYPE
  // 旧数据：`type`/`key` 直接写了规范词 'passive' 也算（不是那 13 个旧英文键）
  const idents = skillIdentifiers(skill).map((s) => s.toLowerCase())
  if (idents.includes(PASSIVE_ACTION_TYPE)) return true
  return skillIdentifiers(skill).some((s) => PASSIVE_SKILL_NAMES.has(s))
}

/** 主动技能（战术行动列表用） */
export function isActiveSkill(skill) {
  return !isPassiveSkill(skill)
}

/**
 * 「自动化自身技能」键集合：这类技能由 `POST /api/combat/:id/skill` 直发（不需选目标/走攻击流程）。
 *
 * 取值依据（逐条核过 `glossary-skill-config.json` 与 `skillExecutor._executeXxx` 分派）：
 *   · 助攻 = buff   → `_executeBuffSkill`
 *   · 守护 = buff   → `_executeBuffSkill`
 *   · 阻碍 = debuff → `_executeDebuffSkill`
 * 英文键（assist/guard/blockade）只作老存档/旧快照的兼容保留，配置里已无这些主键。
 *
 * ★ AP 三方不一致（如实记录，勿在本文件下结论、勿顺手「修」）：
 *   1. 配置 `glossary-skill-config.json`：三条都是 `cost.ap = 1`（要扣 1 点），另带 `cost.charges`
 *      5 / 3 / 3 与 `limit_scope: "MATCH"`；
 *   2. 《词条设计-2026-12-07》：特殊词条原则上不耗 AP（仅专注 1 / 狙击 2 / 稳定合计 2 例外），
 *      助攻/守护/阻碍属协同层 → 应为 0；
 *   3. 当前实现：`/skill` 路由全程不调 `consumeActionPoint`（AP 只在 /attack、DEFEND、MOVE 扣）
 *      → 实际 0 AP。
 *   三方互斥，已在交付总账登记待裁。**此处既不补 `consumeActionPoint`，也不清理配置字段**；
 *   要动先查总账确认裁决结论，不要据「不扣 AP」判定路由错误，也不要据「配置写了 1」就补扣。
 *
 * ★ 施放次数（按 team-lead 定稿原文照录，勿改写口径）：施放次数上限由引擎侧 S5
 *   （`skillExecutor` 的 charges 扣减，按 skill_key 索引、**不看 `cost.enforce`**）生效，5/3/3 次；
 *   `configLoader` 的 `checkCost`/`consumeCost`（含 `limit_scope`）因 43 条里**没有一条**
 *   `cost.enforce === true` 而空转，属另一处空转；AP 三者皆不扣，与配置 `cost.ap=1`
 *   及设计稿「特殊词条不耗 AP」三方不一致，已登记待裁。
 */
export const AUTOMATION_SELF_KEYS = new Set([
  '助攻', '守护', '阻碍',
  'assist', 'guard', 'blockade',
])

/**
 * 永不走 `/skill` 的键（显式黑名单，只用于挡老存档）：
 *   · 侦察 / scout 在配置里是 `action_type: 'passive'` → `/skill` 会命中
 *     `_executePassiveSkill`，该分支只回 `triggered:true` +「XX 触发」+ bonus_value，
 *     **不施加任何效果**＝假成功；
 *   · 侦察的真实链路是网关 `revealByScoutSkill`（跳过移动 + 破隐范围暴露），与 `/skill` 无关；
 *   · 侦察作为被动已被 `isPassiveSkill` 滤出「战术行动」列表，用户本就点不到。
 * 为什么要单独列：`action_type` 缺失的老存档里 key 可能是英文 `'scout'`，
 * 中文回退集合匹配不到英文键，必须靠这张表挡一道，否则会掉进上面那个假成功分支。
 */
export const NEVER_AUTOMATION_SELF_KEYS = new Set(['侦察', 'scout'])

/** 是否「自动化自身技能」（决定走 /skill 直发还是走攻击流程） */
export function isAutomationSelfSkill(skill) {
  if (!skill || typeof skill !== 'object') return false
  // 守卫①：被动一律不走 /skill
  if (isPassiveSkill(skill)) return false
  const idents = skillIdentifiers(skill)
  // 守卫②：显式黑名单（专挡无 action_type、key 为英文 'scout' 的老存档）
  if (idents.some((s) => NEVER_AUTOMATION_SELF_KEYS.has(s) || NEVER_AUTOMATION_SELF_KEYS.has(s.toLowerCase()))) {
    return false
  }
  const key = skill.key ?? skill.skill_key ?? skill.skillKey ?? skill.id
  if (key !== null && key !== undefined && AUTOMATION_SELF_KEYS.has(String(key))) return true
  // 老存档只有中文类型、没有 key 的情况（type 即词条主键）
  const type = skill.type
  return type !== null && type !== undefined && AUTOMATION_SELF_KEYS.has(String(type))
}

/**
 * 「需要选目标、但仍应经 POST /skill 施放」的**显式白名单**。
 *
 * ★ 为什么是白名单而不是「action_type === 'debuff' 一网打尽」：
 *   `glossary-skill-config.json` 里 `action_type === 'debuff'` 的词条共 4 条 ——
 *   `投掷` / `throw` / `狙击` / `阻碍`。其中：
 *     · 投掷（spread=1、aoe_origin=target、target_filter=enemy）是**范围减益**，
 *       /attack 的 buildSkillDef 会把它重建成通用攻击 def（action_type:'attack'，
 *       丢掉 aoe / aoe_origin / target_filter / roll），实测打出 12 点伤害、targets=null、
 *       一个状态都挂不上 —— 机制从未生效，必须改道 /skill；
 *     · 狙击（单体、无 aoe）与 阻碍（自身减益，已在自动化白名单内）当前依赖攻击管线的
 *       既有单体行为，改道会改变手感，**本轮不改**。
 *   按 action_type 一网打尽会把狙击一起带走，故这里用**显式白名单**先只放投掷。
 *   注释口径（按 team-lead 原文）：本轮只把 `action_type=debuff` 的**主动范围**词条改道
 *   `/skill`；狙击/阻碍虽同为 debuff 但当前依赖攻击管线的单体行为，未纳入，登记待评估。
 *   英文键 `throw` 是同一词条的另一份键（老存档可能落这个 key），一并放行。
 */
export const TARGETED_SKILL_DISPATCH_KEYS = new Set(['投掷', 'throw'])

/** 该词条是否命中「需要选目标走 /skill」的显式白名单 */
function isTargetedSkillDispatchEntry(skill) {
  const idents = skillIdentifiers(skill).map((s) => s.trim())
  if (idents.some((s) => TARGETED_SKILL_DISPATCH_KEYS.has(s))) return true
  return idents.some((s) => TARGETED_SKILL_DISPATCH_KEYS.has(s.toLowerCase()))
}

/**
 * `buff` / `heal` 且**目标非自身** → 也应走 /skill（不是攻击管线）。
 * 判据只用结构化字段，不猜中文：`target_filter` / `target_scope` 显式声明为
 * `ally` / `enemy` / `all`（或 `both`）才算「目标非自身」；
 * 显式 `self` / `self_only` 或**没有声明**（无法证明打别人）一律交回原管线，
 * 避免把「未声明目标的自身增益」误改道。
 */
function isForeignTargetBuffOrHeal(skill) {
  const at = actionTypeOf(skill)
  if (at !== 'buff' && at !== 'heal') return false
  const filter = String(skill.target_filter ?? skill.targetFilter ?? '').trim().toLowerCase()
  const scope = String(skill.target_scope ?? skill.targetScope ?? '').trim().toLowerCase()
  if (filter === 'self' || filter === 'self_only' || scope === 'self' || scope === 'self_only') return false
  const FOREIGN = new Set(['ally', 'enemy', 'all', 'both'])
  return FOREIGN.has(filter) || FOREIGN.has(scope)
}

/**
 * 该词条是否**应经 `POST /api/combat/:id/skill` 施放**（而不是走普通攻击管线 `/attack`）。
 *
 * 这是「施放路由」的唯一判定入口，视图里禁止再写第二套判据。含义：
 *   true  → 走 `/skill`（增益/减益/治疗类由引擎的 buff/heal/debuff 执行器结算）
 *   false → 保持现状走 `/attack`（攻击类，含扫射、狙击、阻碍等既有单体行为）
 *
 * 判据（结构化字段优先，单条链路合并，不写两套）：
 *   ① 被动 → false（/skill 的 passive 分支只回「XX 触发」= 假成功，见 NEVER_AUTOMATION_SELF_KEYS）；
 *   ② 既有「自动化自身技能」白名单（助攻/守护/阻碍 buff·debuff，见 isAutomationSelfSkill）→ true；
 *   ③ `action_type === 'debuff'` 的**范围**主动词条，显式白名单 TARGETED_SKILL_DISPATCH_KEYS（投掷）→ true；
 *   ④ `action_type === 'buff' / 'heal'` 且目标非自身 → true；
 *   ⑤ `action_type === 'attack'` 或缺失 → false（保持现状）。
 *
 * @param {object|null|undefined} skill
 * @returns {boolean}
 */
export function isSkillDispatchSkill(skill) {
  if (!skill || typeof skill !== 'object') return false
  // ① 被动一律不走 /skill
  if (isPassiveSkill(skill)) return false
  // ② 既有自动化自身技能白名单（助攻/守护/阻碍，含侦察黑名单守卫）
  if (isAutomationSelfSkill(skill)) return true
  // ③ 本轮唯一新增的「需要选落点的 debuff」：投掷（显式白名单，理由见上）
  if (isTargetedSkillDispatchEntry(skill)) return true
  // ④ buff / heal 且目标非自身
  if (isForeignTargetBuffOrHeal(skill)) return true
  // ⑤ 攻击类 / action_type 缺失 → 保持原攻击管线
  return false
}

/**
 * 该「走 /skill 的词条」是否**需要先在地图上选目标/落点**。
 *   · 助攻 / 守护 / 阻碍（自动化自身技能）→ false：点一下即施放，不需要目标；
 *   · 投掷 → true：`aoe_origin: 'target'`，落点由玩家选中的单位格决定。
 * 视图据此二选一：false 立即 `castAutomationSkill(skill, null)`，
 * true 进入既有「选目标」流程，命中目标后再由 `isSkillDispatchSkill` 分支改走 `/skill`。
 */
export function skillDispatchNeedsTarget(skill) {
  if (!isSkillDispatchSkill(skill)) return false
  if (isAutomationSelfSkill(skill)) return false
  return true
}

/**
 * 一次遍历拆成两组（避免每个调用点再各写一遍 filter 谓词）。
 * @returns {{active:Array, passive:Array}}
 */
export function splitSkillsByPassive(skills) {
  const active = []
  const passive = []
  for (const s of Array.isArray(skills) ? skills : []) {
    if (!s) continue
    ;(isPassiveSkill(s) ? passive : active).push(s)
  }
  return { active, passive }
}
