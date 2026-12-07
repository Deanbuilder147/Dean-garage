'use strict';

/**
 * skillKeyResolver.cjs — 词条「任意输入字符串 → 运行时主键」唯一解析器
 * 建立日期：2026-12-07（关键词名权威映射层 · 词条键名统一施工）
 *
 * ── 为什么要这一层 ─────────────────────────────────────────────
 * 设计文档 `设计资料/词条设计-2026-12-07.md` 附录 A 给 29 条词条定了英文标识
 * （counter / block / reach / supply / …），但运行时配置
 * `services/combat-service/src/config/glossary-skill-config.json` 的 43 条词条
 * 历史上以**中文键**为主。结果是「按文档找推进去，配置里找不到」。
 *
 * 本模块只做**翻译**，不做改名：
 *   · 配置里的主键（skills 的 key）**永不改变**——它是运行时唯一身份，
 *     引擎有多处按主键取条目（configLoader.getSkillConfig、effectExecutor 等）。
 *   · 中文名逐字匹配的地方（coverageDefense.cjs 的 DEFENSE_PRIORITY
 *     ['守护','全覆式装甲','抗性涂层'] 与 excluded.includes(skillName)、网关
 *     isStealthCapableUnit）依赖中文**名字**，改名会把这些规则打断。
 *   · `补给` 一名两用（`补给_双槽` 近战治疗 / `补给` 拜隆月面阵营被动），改名会撞车。
 *   故新增的是「映射层」：每条目可选 canonical_key（设计文档英文标识）+ aliases（旧键/旧名）。
 *
 * ── 解析优先级（AMBIQUITY 策略，显式且被门禁固化）────────────────
 *   ① 主键精确匹配（tier 1）
 *   ② canonical_key 精确匹配（tier 2）
 *   ③ 条目 name 精确匹配（tier 3）
 *   ④ aliases 命中（tier 4）
 * 第一个「有命中」的层级决定结果；同一层内命中 ≥2 条 → **抛错**，绝不随便挑一条。
 *
 * 已知的两类跨层碰撞（不是 bug，是配置实况；靠上面的层级顺序唯一化）：
 *   A. `格挡` / `扫射` / `投掷` / `斩杀` / `决斗` / `抢夺` / `专注射击` / `再动` / `幸运`
 *      这 9 组是「同名词条的中英双份」：英文键条目（block/sweep/…）带完整六段树与效果、
 *      是运行时真正结算的那份；中文键条目是展示/占位副本（tree 为空）。
 *      二者的 name 完全相同，所以 `格挡` 同时是「`格挡` 的主键」和「`block` 的 name」。
 *      → 主键层优先：resolveSkillKey('格挡') === '格挡'，resolveSkillKey('block') === 'block'。
 *      理由：key 是运行时唯一身份，别名/名字不得劫持别人的主键；这也符合
 *      设计文档「后台以英文标识为准」的分工（英文条目 = canonical_key 持有者）。
 *      该碰撞已被门禁 `scripts/key-alias-coverage.test.mjs` 断言固化。
 *   B. `补给`：既是 `补给`（faction_defense，拜隆月面阵营被动，canonical=moon_supply）
 *      的主键，又（口语上）指 `补给_双槽`（近战治疗，dual_slot，canonical=supply）。
 *      → 规则：**严禁**把裸字符串 `补给` 写进任何条目的 aliases；近战那条必须写全称
 *      「补给（双槽）」（= 它的 name，同时也是它的 aliases 之一）。
 *      于是 resolveSkillKey('补给') === '补给'（月面补给），
 *      resolveSkillKey('补给（双槽）') === '补给_双槽'。无歧义、双向可逆。
 *      门禁 (d) 会拦住「把 补给 塞进 补给_双槽 的 aliases」这类劫持。
 *
 * ── 不做/做不到的事（如实登记）────────────────────────────────
 *   · 本模块不把 9 组中英双份「合一」。`扫射` 与 `sweep` 仍解析到两条不同条目；
 *     canonical_key 只标出「哪条是设计词条的代表」，不代表两条已完成合并。
 *   · 不做 fuzzy / 去空格 / 大小写归一：拼错就是 null，避免「差不多就中」的隐性歧义。
 */

/** 解析优先级（门禁会断言这四个层级的存在与顺序） */
const KEY_RESOLUTION_PRIORITY = Object.freeze(['primary_key', 'canonical_key', 'name', 'aliases']);

/** 同一层内命中多条时抛出；绝不「随便挑一条」 */
class SkillKeyAmbiguityError extends Error {
  constructor(input, tier, candidates) {
    super(
      `[skillKeyResolver] 输入「${input}」在同一层级「${tier}」命中 ${candidates.length} 条词条：` +
        `${candidates.join('、')}；拒绝猜测，请显式消歧（改写 aliases/canonical_key 或改用主键）`
    );
    this.name = 'SkillKeyAmbiguityError';
    this.input = input;
    this.tier = tier;
    this.candidates = candidates.slice();
  }
}

/** 取出 skills 表：既接受整份 cfg（{ skills } ），也接受 skills 表本身 */
function skillTable(cfg) {
  if (!cfg || typeof cfg !== 'object') return {};
  const t = cfg.skills && typeof cfg.skills === 'object' ? cfg.skills : cfg;
  return t && typeof t === 'object' ? t : {};
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== '';
}

/**
 * 解析输入 → 运行时主键。
 * @param {string} input 英文 canonical_key / 中文主键 / 条目 name / aliases 任一字符串
 * @param {object} cfg   整份词条配置（含 skills）或 skills 表
 * @returns {string|null} 主键；命中不了返回 null
 * @throws {SkillKeyAmbiguityError} 同一层级命中多条（配置自身有歧义）
 */
function resolveSkillKey(input, cfg) {
  if (!isNonEmptyString(input)) return null;
  const s = input.trim();
  const skills = skillTable(cfg);

  // ① 主键精确匹配：命中即为答案，且必然唯一（对象 key 天然唯一）
  if (Object.prototype.hasOwnProperty.call(skills, s)) return s;

  // ②③④ 依次检索，取第一个非空层级；层内多条 → 抛错
  const pick = (tier, test) => {
    const hits = [];
    for (const key of Object.keys(skills)) {
      const entry = skills[key];
      if (entry && typeof entry === 'object' && test(entry)) hits.push(key);
    }
    if (hits.length > 1) throw new SkillKeyAmbiguityError(s, tier, hits);
    return hits.length === 1 ? hits[0] : null;
  };

  const byCanonical = pick('canonical_key', (e) => isNonEmptyString(e.canonical_key) && e.canonical_key.trim() === s);
  if (byCanonical) return byCanonical;

  const byName = pick('name', (e) => isNonEmptyString(e.name) && e.name.trim() === s);
  if (byName) return byName;

  const byAlias = pick(
    'aliases',
    (e) => Array.isArray(e.aliases) && e.aliases.some((a) => isNonEmptyString(a) && a.trim() === s)
  );
  if (byAlias) return byAlias;

  return null;
}

/**
 * 主键 → canonical_key（设计文档英文标识）。
 * @param {string} primaryKey 配置里的主键
 * @param {object} cfg
 * @returns {string|null} 无映射/不存在该条目 → null
 */
function getCanonicalKey(primaryKey, cfg) {
  if (!isNonEmptyString(primaryKey)) return null;
  const skills = skillTable(cfg);
  const entry = skills[primaryKey.trim()];
  if (!entry || typeof entry !== 'object') return null;
  return isNonEmptyString(entry.canonical_key) ? entry.canonical_key.trim() : null;
}

/**
 * 诊断用：返回某个输入的解析轨迹（不抛错），供门禁/排查打印。
 * @returns {{input:string, tier:string|null, key:string|null, candidates:string[]}}
 */
function explainSkillKey(input, cfg) {
  const out = { input, tier: null, key: null, candidates: [] };
  if (!isNonEmptyString(input)) return out;
  const s = input.trim();
  const skills = skillTable(cfg);
  if (Object.prototype.hasOwnProperty.call(skills, s)) {
    out.tier = 'primary_key';
    out.key = s;
    out.candidates = [s];
    return out;
  }
  const tiers = [
    ['canonical_key', (e) => isNonEmptyString(e.canonical_key) && e.canonical_key.trim() === s],
    ['name', (e) => isNonEmptyString(e.name) && e.name.trim() === s],
    ['aliases', (e) => Array.isArray(e.aliases) && e.aliases.some((a) => isNonEmptyString(a) && a.trim() === s)],
  ];
  for (const [tier, test] of tiers) {
    const hits = Object.keys(skills).filter((k) => {
      const e = skills[k];
      return e && typeof e === 'object' && test(e);
    });
    if (hits.length) {
      out.tier = tier;
      out.candidates = hits;
      out.key = hits.length === 1 ? hits[0] : null;
      return out;
    }
  }
  return out;
}

/**
 * 枚举配置里「所有被声明过的输入字符串」及其所属层级（门禁用来做歧义全扫描）。
 * @returns {Array<{input:string, tier:string, owner:string}>}
 */
function listDeclaredInputs(cfg) {
  const skills = skillTable(cfg);
  const seen = new Map(); // `${tier}\u0000${input}` → owner
  const push = (input, tier, owner) => {
    if (!isNonEmptyString(input)) return;
    const k = `${tier}\u0000${input.trim()}`;
    if (!seen.has(k)) seen.set(k, owner);
    else if (seen.get(k) !== owner) seen.set(k, `${seen.get(k)}|${owner}`);
  };
  for (const key of Object.keys(skills)) {
    const e = skills[key];
    if (!e || typeof e !== 'object') continue;
    push(key, 'primary_key', key);
    push(e.canonical_key, 'canonical_key', key);
    push(e.name, 'name', key);
    if (Array.isArray(e.aliases)) for (const a of e.aliases) push(a, 'aliases', key);
  }
  return [...seen.entries()].map(([k, owner]) => {
    const [tier, input] = k.split('\u0000');
    return { input, tier, owner };
  });
}

module.exports = {
  resolveSkillKey,
  getCanonicalKey,
  explainSkillKey,
  listDeclaredInputs,
  skillTable,
  SkillKeyAmbiguityError,
  KEY_RESOLUTION_PRIORITY,
};
