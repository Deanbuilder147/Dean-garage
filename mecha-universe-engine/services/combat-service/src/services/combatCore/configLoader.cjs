/**
 * configLoader.cjs — 词条库配置热加载器 (Phase 10)
 *
 * 提供运行时重新加载词条库中枢配置的能力。
 * 调用 getGlossaryConfig() 总是返回最新的 JSON 数据。
 * 配合 API 写入端点，实现编辑后无需重启容器即可生效。
 *
 * saveGlossaryConfig 采用深度合并策略：
 *   - 将传入数据与磁盘现有配置深度合并后写入
 *   - 确保部分更新不会丢失其他字段
 */

const path = require('path');
const fs = require('fs');
// ★ M49-B：词条键名解析（中文名 / 设计文档英文标识 → 运行时主键）。
//   该模块只吃 (input, cfg) 两个参数、不反向依赖本模块，故无循环引用。
const { resolveSkillKey } = require('./skillKeyResolver.cjs');

// ★ T-13（2026-12-01）：写入口支持环境变量隔离。
//   生产默认路径不变；测试在 require 本模块**之前**设置 GLOSSARY_CONFIG_PATH 指向临时副本，
//   即可避免 saveGlossaryConfig 把「合并视图（含导入桥 31 条）」固化写回生产主配置。
//   背景：atomRegistry.gateway/integration、triggerSpawn 三个测试此前直接写生产配置，
//   一次全量测试即向主配置写入 1758 行（31 条导入词条被合并固化）。
const CONFIG_PATH = process.env.GLOSSARY_CONFIG_PATH || path.resolve(__dirname, '../../config/glossary-skill-config.json');
// ★ 临时导入：词条卡.xlsx 全量词条（glossary-entries-import.json）。
//   由 scripts/gen-glossary-import.py 生成，键与主配置不冲突；此处合并进 skills 视图，
//   不动主配置磁盘文件，后续整批迁出到词条库编辑器时删除此段即可。
// ★[COR-08] 契约收口锚点：临时导入桥。S4 已完成「失败显性化 + 迁出登记」；
//   阶段二整批迁出到词条库编辑器后删除本锚点至 getImportBridgeStatus 的整段。
//   （细则见 docs/契约篇阶段一执行细则-锚点版-2026-11-30.md）
const IMPORT_PATH = path.resolve(__dirname, '../../config/glossary-entries-import.json');

// ★[COR-08] S4（2026-11-30）：临时导入桥「显性失败 + 迁出登记」。
//   设计约束：getGlossaryConfig 是战斗运行时热加载路径（gateway 启动装载 + 10s 节流热装载），
//   返回结构与行为必须 100% 兼容，因此失败只登记到模块级可见清单，绝不 throw、绝不改返回对象。
//   getImportBridgeStatus() 为只读访问器，供加载报告 / 词条面板在阶段二接线消费。
const IMPORT_BRIDGE_MIGRATION = Object.freeze({
    anchor: 'COR-08',
    phase: '阶段二',
    action: '整批迁出到词条库编辑器（/glossary-forge-crystal）后，删除本导入桥与 config/glossary-entries-import.json',
    generator: 'scripts/gen-glossary-import.py',
});
let _importBridgeFailures = [];
function recordImportBridgeFailure(reason, severity = 'error') {
    _importBridgeFailures.push({ key: 'COR-08:importBridge', reason, severity, visible: true });
    if (typeof console !== 'undefined' && console.warn) {
        console.warn(`[ConfigLoader] 显性失败 COR-08:importBridge: ${reason}（severity=${severity}）`);
    }
}
function getImportBridgeStatus() {
    return {
        ...IMPORT_BRIDGE_MIGRATION,
        importPath: IMPORT_PATH,
        failures: _importBridgeFailures.slice(),
    };
}

// ★ T-43（2026-12-01）：加载期效果契约校验。
//   约束同 COR-08：getGlossaryConfig 是战斗运行时热加载路径，绝不 throw；
//   非法词条仅从「合并视图」剔除并显性登记，磁盘原始数据不动。
//   engineContract 会在函数内延迟 require effectExecutor（后者反向依赖本模块），
//   因此这里同样用延迟 require，杜绝加载期循环依赖。
let _effectContractViolations = [];
let _effectContractUnavailable = null;
let _effectContractModule = null;
function getEffectContractModule() {
    if (!_effectContractModule) _effectContractModule = require('./engineContract.cjs');
    return _effectContractModule;
}
/** 只读访问器：供编辑器加载报告展示被拒绝的词条与环境降级原因 */
function getEffectContractViolations() {
    return {
        violations: _effectContractViolations.slice(),
        unavailable: _effectContractUnavailable,
    };
}

/**
 * Phase A 防御校验器（单一写入口挂载，非路由层）。
 * 安全降级：shared-kernel 未构建/不可用时静默跳过，绝不阻断装载。
 * 校验器在模块加载时解析一次（热路径不再重复 require）。
 */
let _validateGlossaryConfig = null;
let _validatorInit = false;
function getGlossaryValidator() {
    if (_validatorInit) return _validateGlossaryConfig;
    _validatorInit = true;
    try {
        const contracts = require('@mecha/shared-kernel/contracts');
        if (typeof contracts.validateGlossaryConfig === 'function') {
            _validateGlossaryConfig = contracts.validateGlossaryConfig;
        }
    } catch (e) {
        // shared-kernel 不可用时跳过校验（防御性，不影响装载）
    }
    return _validateGlossaryConfig;
}

// ★ P0-7（2026-12-07）：加载期「射程合理性」硬闸。
//   口径唯一（与 skillExecutor / 前端同源）：maxRange = 分类基准 + bonus_range；
//   minRange = min_range ?? 分类基准 min。分类基准唯一源是 shared-kernel hexMath 的
//   DEFAULT_RANGE_BY_CATEGORY / DEFAULT_MIN_RANGE_BY_CATEGORY（本文件禁止写数字字面量）。
//   与 Phase A / T-43 的区别：那两处只告警或剔除坏词条；本闸同样剔除，但**必报错可见**
//   （violations 供只读访问器消费），且校验器不可用时显性登记，绝不静默放行。
let _rangeSanityViolations = [];
let _rangeSanityDeps;
function getRangeSanityDeps() {
    if (_rangeSanityDeps !== undefined) return _rangeSanityDeps;
    try {
        // 延迟 require：hexKey 从 shared-kernel dist 取射程真相源；沙箱未构建时降级不阻断装载
        const hk = require('./hexKey.cjs');
        _rangeSanityDeps = {
            getSkillRangeFields: hk.getSkillRangeFields,
            resolveSkillCategory: hk.resolveSkillCategory,
            rangeBaseByCategory: hk.DEFAULT_RANGE_BY_CATEGORY,
        };
    } catch (e) {
        _rangeSanityDeps = null;
    }
    return _rangeSanityDeps;
}

/** 只读访问器：本轮装载被射程硬闸拦下的词条（供加载报告 / 词条面板消费） */
function getRangeSanityViolations() {
    return { violations: _rangeSanityViolations.slice(), available: !!getRangeSanityDeps() };
}

function _segmentModelFlag(entry) {
    return !!(entry && entry.__segment_model__ === true);
}

/**
 * P0-7 射程合理性校验（纯函数，可单测）。
 * @returns {{available:boolean, reason?:string, violations:Array}}
 * 违规码：
 *   RANGE_INVERTED          —— min > max（按唯一口径换算后比较）
 *   AUTO_WITH_TARGET_RANGE  —— auto（自动化/辅助）类出现目标射程语义：max 必须等于分类基准 0
 *   SEGMENT_MODEL_MISMATCH  —— 同名词条的中英双份「分段模型标记」不一致
 */
function validateRangeSanity(skills, deps) {
    const d = deps || getRangeSanityDeps();
    if (!d) {
        return { available: false, reason: 'shared-kernel hexMath 不可用（射程基准唯一源缺失）', violations: [] };
    }
    const violations = [];
    const entries = skills || {};
    const autoBase = d.rangeBaseByCategory.auto;
    for (const [key, e] of Object.entries(entries)) {
        if (!e || typeof e !== 'object') continue;
        const rf = d.getSkillRangeFields(e);
        const cat = d.resolveSkillCategory(e);
        if (rf.minRange > rf.maxRange) {
            violations.push({
                code: 'RANGE_INVERTED', key, category: cat,
                minRange: rf.minRange, maxRange: rf.maxRange,
                reason: `${key}: 射程倒置 min=${rf.minRange} > max=${rf.maxRange}（分类=${cat}，口径=max 基准+bonus_range / min=min_range??基准）`,
            });
        }
        // auto 类不得有目标语义：max 必须为分类基准（0=自身格），否则等于给被动/辅助挂了射程
        if (cat === 'auto' && rf.maxRange !== autoBase) {
            violations.push({
                code: 'AUTO_WITH_TARGET_RANGE', key, category: cat,
                minRange: rf.minRange, maxRange: rf.maxRange, expectedMax: autoBase,
                reason: `${key}: auto 类不得携带目标射程语义，max=${rf.maxRange} 应为 ${autoBase}`,
            });
        }
    }
    // 同名词条的中英双份：分段模型标记必须一致（否则中文键走单体直伤、英文键走分段调度）
    for (const [key, e] of Object.entries(entries)) {
        if (!e || typeof e !== 'object') continue;
        const zhKey = e.name || e.label;
        if (!zhKey || zhKey === key) continue;
        const twin = entries[zhKey];
        if (!twin || typeof twin !== 'object') continue;
        const a = _segmentModelFlag(e);
        const b = _segmentModelFlag(twin);
        if (a !== b) {
            violations.push({
                code: 'SEGMENT_MODEL_MISMATCH', key, twinKey: zhKey,
                keyFlag: a, twinFlag: b,
                reason: `${key}(${a}) 与同名词条 ${zhKey}(${b}) 的 __segment_model__ 标记不一致`,
            });
        }
    }
    return { available: true, violations };
}

/**
 * 深度合并两个对象
 * - 对于普通值，新值覆盖旧值
 * - 对于对象，递归合并
 * - 对于数组，新数组替换旧数组
 */
function deepMerge(target, source) {
    if (!source || typeof source !== 'object') return source;
    if (!target || typeof target !== 'object') return source;

    // 数组 vs 对象类型不一致时禁止递归合并：
    // 例如旧值 [[0,0,0]] 与新值 {right:[...]} 合并会产出 {"0":[0,0,0], right:[...]} 脏键，
    // 导致 map_cannon.directions 等结构被污染且永远无法清除。类型不同一律以新值为准。
    if (Array.isArray(target) !== Array.isArray(source)) return source;

    const result = { ...target };
    for (const key of Object.keys(source)) {
        const sv = source[key];
        const tv = result[key];
        if (sv && typeof sv === 'object' && !Array.isArray(sv)
            && tv && typeof tv === 'object' && !Array.isArray(tv)) {
            result[key] = deepMerge(tv, sv);
        } else {
            // 新值为数组/标量，或新旧类型不一致 → 整体替换（可正确"删键"）
            result[key] = sv;
        }
    }
    return result;
}

function getGlossaryConfig(raw) {
    try {
        // ★[COR-08] S4 修订（独立验收 P3）：重置必须在外层 try 第一行。
        //   原位置在 JSON.parse 之后，主配置读取/解析失败会跳到外层 catch，
        //   导致 _importBridgeFailures 沿用上一轮状态（状态污染）。
        //   热加载 10s 一次，每次调用无论如何都先清空，保证报告反映「本次装载」。
        _importBridgeFailures = [];
        _effectContractViolations = [];
        _effectContractUnavailable = null;
        _rangeSanityViolations = [];
        const rawData = fs.readFileSync(CONFIG_PATH, 'utf-8');
        const data = JSON.parse(rawData);
        // ★ 临时合并：词条卡导入文件（若磁盘存在且含 skills）。不动主配置，仅合并视图。
        //   COR-08 S4：三类异常（读取失败 / JSON 损坏 / 缺 skills）一律显性登记，绝不静默跳过。
        try {
            if (fs.existsSync(IMPORT_PATH)) {
                const imp = JSON.parse(fs.readFileSync(IMPORT_PATH, 'utf-8'));
                if (imp && imp.skills && typeof imp.skills === 'object') {
                    // ★ T-02（2026-12-01）：导入桥幂等——主配置已含该词条时不再覆盖合并。
                    //   31 条导入词条已整批迁入主配置（本步），主配置成为唯一数据源；
                    //   本桥仅保留作历史记录与回滚路径，不再改变运行时合并视图。
                    //   迁移前（主配置 12 条）toMerge=31；迁移后（主配置 43 条）toMerge=0，
                    //   两种情况下合并视图均为 43 条且逐字段一致，故 T-07 快照指纹不变。
                    const toMerge = {};
                    for (const [k, v] of Object.entries(imp.skills)) {
                        if (!data.skills[k]) toMerge[k] = v;
                    }
                    if (Object.keys(toMerge).length) {
                        data.skills = Object.assign({}, data.skills, toMerge);
                    }
                } else {
                    recordImportBridgeFailure('导入文件存在但缺少合法 skills 对象，已跳过合并', 'warn');
                }
            }
        } catch (ie) {
            recordImportBridgeFailure(`导入文件合并失败（已跳过合并）：${ie.message}`);
        }
        // Phase A 防御校验：仅告警，绝不阻断装载
        const validate = getGlossaryValidator();
        if (validate) {
            try {
                const res = validate(data);
                if (res && res.warnings && res.warnings.length) {
                    console.warn('[ConfigLoader] 词条配置防御校验告警:', res.warnings.join(' | '));
                }
            } catch (ve) {
                // 校验异常不影响装载
            }
        }
        // ★ T-43：加载期效果契约校验（清单来自 engineContract，与接线探针同源）。
        //   拒绝装载的是「词条」，不是整份配置：坏词条不进合并视图，其余词条照常可用。
        try {
            const chk = getEffectContractModule().validateSkillEffects(data.skills || {});
            if (!chk.available) {
                // 环境性读盘失败（如沙箱凭证过期）：只登记告警，绝不因此拒绝任何词条
                _effectContractUnavailable = chk.reason;
                console.warn(`[ConfigLoader] 效果契约校验器不可用（${chk.reason}），本轮跳过拒绝，仅告警`);
            } else {
                const rejected = new Set();
                for (const v of chk.violations) {
                    _effectContractViolations.push(v);
                    if (v.key && v.key !== '*' && data.skills[v.key]) rejected.add(v.key);
                }
                // raw=true 表示「原始磁盘视图」，供保存路径比对，必须保持零剔除
                if (raw !== true) for (const k of rejected) delete data.skills[k];
                if (chk.violations.length) {
                    console.warn(`[ConfigLoader] 效果契约校验拒绝装载 ${rejected.size} 个词条：${[...rejected].join('、') || '（仅结构告警）'}`);
                }
            }
        } catch (ce) {
            // 校验器异常绝不阻断装载（同 Phase A 安全降级）
            _effectContractUnavailable = ce.message;
        }
        // ★ P0-7：加载期射程合理性硬闸。
        //   与上面两处的差别：射程倒置/auto 带射程/中英分段标记不一致属于**结构性错误**，
        //   会让运行时按错误射程或错误模型结算（实测 lucky/reactivate 曾为 1~0、扫射曾退化为单体直伤），
        //   因此这里直接拒绝装载（剔除该词条并显性告警），而不是只打日志放行。
        //   原始磁盘视图（raw=true）保持零剔除，供保存路径比对与快照诊断。
        try {
            const rs = validateRangeSanity(data.skills || {});
            if (!rs.available) {
                console.warn(`[ConfigLoader] 射程校验器不可用（${rs.reason}），本轮跳过射程拒绝，仅告警`);
            } else if (rs.violations.length) {
                _rangeSanityViolations = rs.violations.slice();
                const bad = new Set();
                // 双份不一致的歧义是「整对」的：两侧都不得进运行时视图，否则仍会按错误模型结算
                for (const v of rs.violations) {
                    if (v.key) bad.add(v.key);
                    if (v.twinKey) bad.add(v.twinKey);
                }
                if (raw !== true) for (const k of bad) delete data.skills[k];
                console.warn(`[ConfigLoader] 射程合理性校验拒绝装载 ${bad.size} 个词条：${[...bad].join('、')}`);
                for (const v of rs.violations) console.warn(`  · [${v.code}] ${v.reason}`);
            }
        } catch (re) {
            // 校验器自身异常：登记并放行（绝不因校验器 bug 造成整体装载失败），但绝不静默
            console.warn(`[ConfigLoader] 射程校验器异常（本轮跳过射程拒绝）：${re.message}`);
        }
        // Phase C：六段式标准化（仅在请求 normalized 视图时补全；原始 JSON 不动）
        if (raw === true) return data;
        if (data && data.skills && typeof data.skills === 'object') {
            const out = {};
            for (const [k, v] of Object.entries(data.skills)) {
                out[k] = normalizeEntry(v, k);
            }
            data.skills = out;
        }
        return data;
    } catch (e) {
        console.error('[ConfigLoader] 读取配置文件失败:', e.message);
        return null;
    }
}

/**
 * Phase C：六段式标准化（读取时补全，绝不改行为）。
 * 现有词条用扁平字段(engine_meta/ap_cost/trigger/cast_range...)承载语义，
 * 此处映射到六段式(timing/conditions/target/roll/effects/cost)，
 * 使契约校验与六段式编辑器 UI 有一致真相源；引擎仍读旧扁平字段（读兼容）。
 * 仅新增字段，绝不删除/改写旧字段。
 */
function normalizeEntry(raw, key) {
    if (!raw || typeof raw !== 'object') return raw;
    const e = { ...raw };
    const em = raw.engine_meta || {};
    e.key = e.key || key;

    if (!e.timing) {
        e.timing = { trigger: raw.trigger || em.trigger || null };
    }
    if (!e.conditions) e.conditions = [];
    if (!e.target) {
        e.target = {
            shape: (raw.target && raw.target.shape) || em.target_shape || 'single',
            range: raw.cast_range != null ? raw.cast_range
                : (raw.max_range != null ? raw.max_range
                    : (raw.range != null ? raw.range : null)),
            count: (raw.target && raw.target.count) || em.target_count || 1,
        };
    }
    if (!e.roll) {
        e.roll = { mode: em.roll_mode || 'dice', generator: { method: em.roll_method || 'standard' } };
    }
    if (!e.cost) {
        e.cost = {
            ap: raw.ap_cost != null ? raw.ap_cost : (em.ap_cost != null ? em.ap_cost : 1),
            charges: em.charges != null ? em.charges : (em.limit_count != null ? em.limit_count : null),
            durability: em.durability != null ? em.durability : null,
            cooldown: em.cooldown != null ? em.cooldown : null,
            limit_scope: em.limit_scope || raw.limit_scope || 'MATCH',
        };
    }
    if (!e.effects) e.effects = Array.isArray(raw.effects) ? raw.effects : [];
    return e;
}

/**
 * Phase C：三型寿命管制（opt-in，默认不拦截，保证现有行为 100% 不变）。
 * limit_scope: MATCH(整局)/FACTION(阵营)/PERSONAL(单体)/PER_TURN(每回合)
 * 仅当 entry.cost.enforce === true 时生效（深度接线靠靶场实测迭代）。
 */
function checkCost(battle, unit, entry) {
    const cost = entry && entry.cost;
    if (!cost || cost.enforce !== true) return { ok: true };
    const scope = cost.limit_scope || 'MATCH';
    const cap = cost.charges != null ? cost.charges : (cost.durability != null ? cost.durability : null);
    if (cap == null) return { ok: true };
    battle._costUsage = battle._costUsage || {};
    const k = _usageKey(battle, unit, entry.key || entry.skill_key, scope);
    if ((battle._costUsage[k] || 0) >= cap) {
        return { ok: false, reason: `已达 ${scope} 寿命上限 ${cap}` };
    }
    return { ok: true };
}
function consumeCost(battle, unit, entry) {
    const cost = entry && entry.cost;
    if (!cost || cost.enforce !== true) return;
    const scope = cost.limit_scope || 'MATCH';
    battle._costUsage = battle._costUsage || {};
    const k = _usageKey(battle, unit, entry.key || entry.skill_key, scope);
    battle._costUsage[k] = (battle._costUsage[k] || 0) + 1;
}
function _usageKey(battle, unit, skillKey, scope) {
    if (scope === 'PERSONAL') return `personal:${unit?.unitId || unit?.id}:${skillKey}`;
    if (scope === 'FACTION') return `faction:${unit?.faction}:${skillKey}`;
    if (scope === 'PER_TURN') return `turn:${battle?.turn}:${unit?.faction}:${skillKey}`;
    return `match:${skillKey}`;
}

function saveGlossaryConfig(incomingConfig) {
    try {
        // 原子删除: 处理 _delete_skills 指令
        const deleteKeys = incomingConfig._delete_skills || [];
        if (deleteKeys.length > 0) {
            deleteSkills(deleteKeys);
            // 从 incomingConfig 中移除 _delete_skills，避免写入 JSON
            delete incomingConfig._delete_skills;
        }

        // 读取现有配置进行深度合并
        let existing = {};
        try {
            const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
            existing = JSON.parse(raw);
        } catch (e) {
            console.warn('[ConfigLoader] 读取现有配置失败，将创建新文件:', e.message);
        }

        // 深度合并：确保部分更新不丢失数据
        const merged = deepMerge(existing, incomingConfig);

        // 更新 meta
        merged._meta = merged._meta || {};
        merged._meta.date = new Date().toISOString().replace('T', ' ').substring(0, 19);
        if (!merged._meta.generated_from) {
            merged._meta.generated_from = 'API 写入';
        }

        const json = JSON.stringify(merged, null, 2);
        fs.writeFileSync(CONFIG_PATH, json, 'utf-8');
        console.log('[ConfigLoader] 配置已深度合并写入磁盘');
        return true;
    } catch (e) {
        console.error('[ConfigLoader] 写入配置文件失败:', e.message);
        return false;
    }
}

/**
 * 取词条配置：主键直查 → 失配则经映射层翻译。
 *
 * ★ M49-B（2026-12-07）：7 组中英双份合并后，中文键（格挡/斩杀/扫射…）已从配置里删除，
 *   设计档案并入对应英文条目的 design_record.source_snapshot。
 *   而引擎与网关有大量位置是按**中文名**或**设计文档英文标识**传进来的（单位技能槽、
 *   SURPRISE_REACTION_SKILL_KEYS、意图对账表、前端 /skill 请求…）。
 *   如果这里只做 `skills[skillType]` 直查，那些调用会一律落空——表现为
 *   「技能 X 未在词条库中定义」，是静默的功能失效。
 *   故在此接上 `skillKeyResolver`：主键优先，其次 canonical_key / name / aliases。
 *   （歧义时不猜，直接按未找到处理，与解析器的立场一致。）
 */
function resolveGlossaryKey(skillType, config) {
    if (!config || !config.skills || !skillType) return null;
    const s = String(skillType).trim();
    if (config.skills[s]) return s;
    try {
        const resolved = resolveSkillKey(s, config);
        if (resolved && config.skills[resolved]) return resolved;
    } catch (_) {
        // 同层命中多条 → 拒绝猜测
    }
    return null;
}

function getSkillConfig(skillType) {
    const config = getGlossaryConfig();
    const key = resolveGlossaryKey(skillType, config);
    if (key) {
        const skill = config.skills[key];
        // 合并方案 7.2（隐患1防御）：词条未带 v2 tree 时，运行时自动升维，
        // 保证 _walkPhaseTree 的 v2 路径"通电"；已带离线 tree 则原样返回（双写兼容）。
        // 注意：仅在读取视图升维，绝不写回磁盘原始 JSON（getGlossaryConfig(raw=true) 不受影响）。
        if (!(Number(skill.schema_version) === 2 && Array.isArray(skill.tree) && skill.tree.length)) {
            return autoPromoteV1ToV2(skill);
        }
        return skill;
    }
    return null;
}

function getSystemConfig(systemKey) {
    const config = getGlossaryConfig();
    if (config && config.systems && config.systems[systemKey]) {
        return config.systems[systemKey];
    }
    return null;
}


function deleteSkills(skillKeys) {
    if (!skillKeys || !Array.isArray(skillKeys) || skillKeys.length === 0) {
        console.warn('[ConfigLoader] deleteSkills: 无效的 keys 参数');
        return false;
    }
    try {
        const config = getGlossaryConfig();
        if (!config || !config.skills) return false;
        let deleted = 0;
        for (const key of skillKeys) {
            if (config.skills[key] !== undefined) {
                delete config.skills[key];
                deleted++;
            }
        }
        if (deleted > 0) {
            const json = JSON.stringify(config, null, 2);
            fs.writeFileSync(CONFIG_PATH, json, 'utf-8');
            console.log(`[ConfigLoader] 已删除 ${deleted} 个技能: [${skillKeys.join(', ')}]`);
        }
        return deleted > 0;
    } catch (e) {
        console.error('[ConfigLoader] deleteSkills 失败:', e.message);
        return false;
    }
}

module.exports = {
    getGlossaryConfig,
    saveGlossaryConfig,
    deleteSkills,
    getSkillConfig,
    getSystemConfig,
    checkCost,
    consumeCost,
    normalizeEntry,
    normalizeEffectAtom,
    autoPromoteV1ToV2,
    // ★[COR-08] S4 新增只读访问器（纯增量导出，不改变任何既有导出签名）
    getImportBridgeStatus,
    // ★ T-43：加载期效果契约违规只读访问器
    getEffectContractViolations,
    // ★ P0-7：加载期射程合理性校验器与违规只读访问器
    validateRangeSanity,
    getRangeSanityViolations,
};

/**
 * 合并方案 7.2（隐患1防御 · Week1 兜底）
 * 单个 effect 原子的归一化：字段清洗 + 类型兜底，必须与老路径
 * effectExecutor.executeSync 消费的字段结构同构，禁止私自改名/塞字段。
 * 注意：type 的真名重定向（status→modify_stat 等）由 effectExecutor
 * 内部 _resolveHandlerType 负责（老路径同源），此处只做基础清洗，
 * 不重复重定向，避免双定义漂移。
 */
function normalizeEffectAtom(raw) {
    if (!raw || typeof raw !== 'object') return raw;
    const type = raw.type || raw.action || 'unknown';
    return {
        ...raw,
        type,
        // 数值类字段兜底：保持与 executeSync 读取一致
        value: raw.value != null ? Number(raw.value) : (raw.flat_value != null ? Number(raw.flat_value) : 0),
        target: raw.target || raw.target_scope || 'target',
    };
}

/**
 * 合并方案 7.2（隐患1防御 · Week1 兜底）
 * 运行时把 v1 扁平词条（effects[] / trigger / ap_cost ...）升维为 v2 六段树。
 * 必须复用 normalizeEntry 已建立的字段映射口径，保证产出的 tree 与
 * 「离线迁移脚本生成的 tree」逐字段一致（可单测断言）。
 *
 * 产出约定（与 _walkPhaseTree 消费对齐）：
 *   WHEN  = 触发事件（trigger）
 *   IF    = 空（v1 无条件守卫时留空，不塞假条件）
 *   WHO   = 空（作用域由 target 配置承载，tree 不重复）
 *   ROLL  = 空（v1 掷骰由 effect 内部承载，顶层不提）
 *   DO    = 归一化后的 effects 原子列表
 *   COST  = 空（AP 消耗由引擎 action_type 调度层处理，tree 不重复）
 */
function autoPromoteV1ToV2(v1Skill) {
    if (!v1Skill || typeof v1Skill !== 'object') return v1Skill;
    if (Number(v1Skill.schema_version) === 2 && Array.isArray(v1Skill.tree) && v1Skill.tree.length) {
        return v1Skill; // 已是 v2，原样返回（双写验证期内不覆盖离线 tree）
    }
    const base = normalizeEntry(v1Skill, v1Skill.key || v1Skill.name);
    // 抽取 effects：兼容顶层 effects 与纯 Segment 模型的 roll.segments[].effects
    // （与 scripts/migrate-to-phase-tree.cjs 同构，保证双写一致性，杜绝隐患1静默失败）
    let rawEffects = Array.isArray(v1Skill.effects) ? v1Skill.effects : [];
    if (rawEffects.length === 0 && v1Skill.roll && Array.isArray(v1Skill.roll.segments)) {
        for (const seg of v1Skill.roll.segments) {
            if (Array.isArray(seg.effects)) rawEffects.push(...seg.effects);
        }
    }
    const normalizedAtoms = rawEffects.map(normalizeEffectAtom);
    return {
        ...v1Skill,
        schema_version: 2,
        tree: [
            { phase: 'WHEN', atoms: [{ type: base.timing && base.timing.trigger ? base.timing.trigger : 'active' }] },
            { phase: 'DO', atoms: normalizedAtoms },
        ],
    };
}
