// ================================================================
// battle/glossary/coverageExclusions.js
// 火力覆盖「免伤技能清单」（engine_meta.excluded_skills）的唯一真相源
// ----------------------------------------------------------------
// 引擎匹配口径（实测，不是猜）：
//   services/combat-service/src/services/combatCore/coverageDefense.cjs:15
//     const DEFENSE_PRIORITY = ['守护', '全覆式装甲', '抗性涂层'];
//   coverageDefense.cjs:109（consumed）/ :139（preview）
//     if (!excluded.includes(skillName)) continue;      // 逐字比较中文名
//   传递链：skillExecutor.cjs:184 取 cfg.engine_meta.excluded_skills 原样下传，
//   :1403 / :1404 交给 findCoverageDefense / consumeCoverageDefense。
//   rulesAdapter.cjs:121 的 fire_cover_exclusions 默认值同样是中文名数组
//   （['守护','全覆式装甲','抗性涂层']），与 kernel coverage_excluded_skills 值一致。
//
//   ★ 结论：存进 excluded_skills 的必须是词条的中文 name，不能是词条 key。
//     存 key（如 'guard'）或写错一个字，引擎永远匹配不上 —— 这就是此前
//     「纯文本框手打」把配置正确性变成拼写运气的根因。
//     本模块把「key → name」的解析收成一处，两个编辑台共用，不再各写一套。
//
// 职责（纯数据 + 纯函数，不 import vue、无状态）：
//   buildExclusionCandidates(skills)   词条库 {key: skill} → 可勾选候选（按 name 去重）
//   exclusionsFromRaw(raw, candidates) 已存数组 / 历史手打字符串 → 勾选态条目（含无法识别项）
//   annotateExclusions(entries, cands) 候选变化后重算 known 标记（不丢值、不改序）
//   serializeExclusions(entries)       条目 → string[]（与改前同形状，保序去重）
//   suggestionForUnknown(value, cands) 脏数据（存的是 key / 其它别名）→ 建议的中文名
// ================================================================

/**
 * 引擎真正会消费的三种免伤防御（与 coverageDefense.cjs:15 DEFENSE_PRIORITY 逐字一致）。
 * 只用于界面提示「勾了也不生效」，**不参与**候选生成或保存值。
 */
export const ENGINE_COVERAGE_DEFENSE_NAMES = Object.freeze(['守护', '全覆式装甲', '抗性涂层'])

/** 历史脏数据里可能出现的分隔符（原文本框口径：逗号 / 顿号 / 换行，另加常见变体） */
const SEPARATORS = /[、,，\n;；|]+/

/** 把任意形态的存量值拉平成「字符串数组」（保留脏数据，不做静默过滤） */
export function normalizeExcludedInput(raw) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? [raw] : [])
  const out = []
  list.forEach((v) => {
    if (v == null) return
    if (typeof v !== 'string') { if (String(v).trim()) out.push(String(v).trim()); return }
    v.split(SEPARATORS).map((s) => s.trim()).filter(Boolean).forEach((s) => out.push(s))
  })
  return out
}

/**
 * 词条库 → 勾选候选。
 * @param {Object} skills glossaryAPI.getConfig().glossary.skills（形如 {key: {name, ...}}）
 * @returns {Array<{key:string,name:string,keys:string[],engineConsumed:boolean}>}
 *   · 无 name 的词条（如 demo_skill_x）不进候选：引擎按 name 匹配，它本来就不可能生效；
 *   · 同名多 key（如 block / 格挡 都叫「格挡」）按 name 合并为一项，keys 保留全部别名，
 *     供「脏数据存的是 key」时给出反查建议。
 *   · 排序：引擎消费的三种置顶，其余按中文名排序，便于查找。
 */
export function buildExclusionCandidates(skills) {
  const byName = new Map()
  Object.entries(skills || {}).forEach(([key, sk]) => {
    const name = typeof sk?.name === 'string' ? sk.name.trim() : ''
    if (!name) return
    if (!byName.has(name)) {
      byName.set(name, { key, name, keys: [key], engineConsumed: ENGINE_COVERAGE_DEFENSE_NAMES.includes(name) })
    } else {
      const row = byName.get(name)
      if (!row.keys.includes(key)) row.keys.push(key)
    }
  })
  return [...byName.values()].sort((a, b) => (Number(b.engineConsumed) - Number(a.engineConsumed)) || a.name.localeCompare(b.name, 'zh'))
}

function candidateIndexes(candidates) {
  const byName = new Map()
  const byKey = new Map()
  ;(candidates || []).forEach((c) => {
    byName.set(c.name, c)
    ;(c.keys || [c.key]).forEach((k) => { if (!byKey.has(k)) byKey.set(k, c) })
  })
  return { byName, byKey }
}

function knownEntry(c) {
  return { value: c.name, known: true, key: c.key, name: c.name, engineConsumed: !!c.engineConsumed }
}

function unknownEntry(value) {
  return { value, known: false, key: '', name: '', engineConsumed: false }
}

/**
 * 存量值 → 勾选态条目。
 * 能反查到词条 name 的进已知条目（勾选）；反查不到的**原样保留**为 known:false，
 * 由界面单列「无法识别的条目」，绝不静默丢弃（否则一保存就把策划原配置吃掉）。
 * 顺序按原数组顺序；完全相同的重复值只保留第一条（引擎侧本来就 Set 去重）。
 */
export function exclusionsFromRaw(raw, candidates) {
  const { byName, byKey } = candidateIndexes(candidates)
  const entries = []
  const seen = new Set()
  normalizeExcludedInput(raw).forEach((value) => {
    if (seen.has(value)) return
    seen.add(value)
    entries.push(byName.get(value) ? knownEntry(byName.get(value)) : unknownEntry(value))
  })
  return entries
}

/** 候选清单变化后重算 known 标记：值不变、顺序不变，只是「原名是否已能反查到」 */
export function annotateExclusions(entries, candidates) {
  return exclusionsFromRaw(serializeExclusions(entries), candidates)
}

/** 条目 → 保存值。与改前契约完全一致：string[]，保序、去空、去重。 */
export function serializeExclusions(entries) {
  const out = []
  const seen = new Set()
  ;(entries || []).forEach((e) => {
    const v = typeof e === 'string' ? e.trim() : (e && typeof e.value === 'string' ? e.value.trim() : '')
    if (!v || seen.has(v)) return
    seen.add(v)
    out.push(v)
  })
  return out
}

/**
 * 脏数据建议：若存量字符串正好是某个词条的 key（或别名），返回该词条的中文名，否则 ''。
 * 仅作「一键改为中文名」提示用，绝不自动替换（自动替换＝静默改配置）。
 */
export function suggestionForUnknown(value, candidates) {
  const { byName, byKey } = candidateIndexes(candidates)
  if (byName.has(value)) return ''
  const hit = byKey.get(value)
  return hit && hit.name !== value ? hit.name : ''
}

/** 界面用：条目 → 展示串（未知条目原样显示，不隐藏） */
export function describeExclusions(entries) {
  return serializeExclusions(entries).join('、')
}
