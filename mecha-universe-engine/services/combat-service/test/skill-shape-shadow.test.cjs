/**
 * skill-shape-shadow.test.cjs — S1 第二波第二类（combat-core）内核接管正式判定测试
 * ------------------------------------------------------------------
 * 契约：《S1第二波第二类施工任务书-2026-12-03.md》§4 主代理裁定 / §6 验收标准
 *
 * ★ 与第一类的区别（语义已反转）：第一类影子是「纯观测、不参与结算」；
 *   第二类影子转正 —— 命中格正式由内核 enumerateSkillHitCells 提供，
 *   现行 shapeCells 降级为「逐格对照基准 + 内核异常时的兜底」。
 *
 * 覆盖：
 *   1. 33 条词条拆分（3 带形状 / 30 无形状）+ 生产配置 MD5 红线
 *      （M49-B：43 → 36；M50：36 → 34；M52 抗性退场：34 → 33，无形状 30）
 *   2. 4 条带形状词条 × 6 个显式方向：内核结果与现行逐格相等 + 通道全部入参
 *   3. 【反转·敏感度自证】篡改内核（多格/漏格/全空/无关格）→ 结算快照必须跟着变，
 *      证明 hitSet 真的消费内核结果；若不变即为「改了等于没改」的假绿
 *   4. aoe_dir 1–6 原值透传、绝不被 -1；mapBounds 从 context.map 透传（缺省 20）
 *   5. 内核不可用 / 抛错 / require 抛错 / 返回结构异常 → 回退现行算法、结算不中断、
 *      只记 { error, source:'legacy' }，结算结果与基线逐项一致
 *   6. 27 条无形状词条不产生形状格，且「至少结算主目标」保底仍生效
 *   7. 【反转】静态 + 动态守卫：hitSet 必须消费 settlementCells（内核结果）、
 *      不得再消费现行 shapeCells；方向不 -1；cfg / uf / context 其他字段不变
 *   8. 【条件】真实内核 enumerateSkillHitCells ≡ 现行 shapeCells 的 4×6 逐格相等
 *   9. 【反转】贴边原点 (18,17)：handDrawn 不裁剪，内核 3 格 ≡ 现行 3 格，
 *      hitUnits 由内核产生；内核被裁成 1 格 → 结算跟着变
 *  10. 切换点双重自证：静态确认接管语句在 try 内 + 动态三组（相等 / 空集 / 异常回退）
 *
 * 依赖说明：
 *   - T1–T7、T9、T10 通过 Module._load 注入 stub 内核，不依赖 dist/combatQuery.cjs；
 *     T5 的「内核无 enumerateSkillHitCells」正是容错场景。
 *   - T8 在 dist 提供 enumerateSkillHitCells 后自动生效（重编译后全绿），否则显式标注 SKIP。
 *   - T9 末尾真内核守卫在 A 组修正落地后自动转强断言。
 *   - 敏感度：SKILL_SHADOW_MUTATE=1 时 runArea 强制内核返回现行 shapeCells，
 *     模拟「内核被架空、结算退回旧路径」→ T3/T9 的 notDeepEqual 必红（EXIT=1）。
 *   - B 组不自行 build、不改 package.json。
 *
 * 运行：node --test services/combat-service/test/skill-shape-shadow.test.cjs
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const Module = require('node:module');

const CORE = path.resolve(__dirname, '../src/services/combatCore');
const CONFIG_PATH = path.resolve(__dirname, '../src/config/glossary-skill-config.json');
const EXECUTOR_PATH = path.join(CORE, 'skillExecutor.cjs');
const KQ = '@mecha/shared-kernel/combatQuery';
// ★ 配置 MD5 红线（受控变更，变更须登记在此处，禁止静默修改）
//   7bba17c9b5a0162abc327fb91cbac4b3 → 2026-12-07 P0-7/P0-8 受控变更：
//     ① lucky / reactivate 删除倒置的 min_range（auto 基准 0，原为 1~0）
//     ② 中文键「扫射」补 __segment_model__（对齐英文 sweep，否则骰 4-6 退化为单体直伤）
//     ③ 补给_双槽 / 侦察 显式补 cost.slots=2（双槽=占两槽，非执行两次）
//   cbbc0642b1a4d03285d662b5c22af8e7 → 2026-12-07 受控变更：**新增词条键名权威映射层**
//     本次变更内容 = 43 条词条各加 canonical_key（设计文档 `词条设计-2026-12-07.md`
//     附录 A 的英文标识，非设计词条为 null）+ aliases（旧键/旧名/canonical 反查串）。
//     **未改任何主键、未改任何 name、未改任何数值字段**（min_range/bonus_range/effect
//     /__segment_model__/cost 等一律不动）；纯新增 177 行，零删除。
//     逐条映射与门禁见 services/combat-service/src/services/combatCore/skillKeyResolver.cjs
//     与 scripts/key-alias-coverage.test.mjs。
//   → 2026-12-07 受控变更（用户裁决：投掷命中范围 2 格收到 1 格，且减益可命中复数目标）：
//     ① throw：aoe.spread 2→1、aoe_radius 2→1（engine_meta 镜像与顶层同步）、
//        aoe_range 2→1（与 spread 同义的历史重复项，不同步会让旧字段把半径拉回 2）、
//        补 aoe_origin="target"（词条语义是「目标周围」，不加则形状以施法者为原点）。
//     ② 投掷：aoe.spread 0→1，补 aoe_radius=1、target_filter="enemy"、aoe_origin="target"。
//     ③ 投掷 roll.segments[1-3].effects[].target："area_2"→"target"：范围由引擎经内核枚举
//        统一施加（内核半径 ≡ 预览 shape_cells），effect 侧的 area_N 是第二套半径来源，
//        留着会与实际半径打架、且会不分敌我把友军卷进来。
//     ④ 描述/mechanic_notes 的「2 格」同步改为「1 格」（口径一致，非数值）。
//     ⇒ 形状词条由 3 条变 4 条（投掷 进入带形状集合，throw 仍是双份里的另一条）。
//     **狙击 / 阻碍 等 spread=0 的词条一个字段都没动。**
//   7b9a0c5757ad1a9db3c0415bf4b24f3e → 2026-12-07 受控变更（M47 用户裁决：
//     「确保每回合自动刷新 2ap，除了『再动』技能或者裁判调整应该没有第四种方式增加 ap」）：
//     只改 3 条词条的 ap 消耗，0 → 1，共 6 个字段（ap_cost 与 cost.ap 各一处，两处必须同改）：
//       ① sweep_precise（扫射·精准单体）② sweep_area（扫射·范围均摊，M57 起并入 sweep 本体）③ 补给_双槽
//     理由：这三条是主动类（attack / buff），消耗 0 点等于「无限放」，
//       会让「每回合 2 点」这条规则形同虚设。门禁 scripts/ap-economy.test.mjs 第 [3] 段钉死。
//     **未改任何主键 / 名称 / 射程 / 形状 / 目标过滤字段。**
//   ff5f8c5aa72e64025cee70f3c834ab71 → 2026-12-07 受控变更（M48 用户裁决：
//     「a 组这 10 条的 ap 改为 0」——A 组 = 本来就是被动、玩家永远不该点击的词条）：
//     共 11 个键（8 条设计词条，中英双份一并处理）：
//       反击 / 格挡+block / 长柄 / 决斗+duel / 联防 / 幸运+lucky / 全覆式装甲 / 抗性涂层
//     这些是**受击或条件满足时自动触发**的词条，玩家没有「主动点它」这个动作，
//     写 1 点等于「看着有代价、实际永远不扣」，属伪配置。改 0 后语义为「被动不耗行动点」。
//     **未改 action_type、未改射程/形状/目标**；斩杀与抢夺（中文键是 attack）不在此列，
//     它们是可主动点击的攻击手段，改 0 会变成免费攻击，待定类型后再处理。
//   47ea5d38801b09d89359c15e3e018803 → 2026-12-07 受控变更（M48 / E-06 数据清洗）：
//     删除 13 条词条残留的废止字段 max_range（sweep / throw / 反击 / 格挡 / 长柄 /
//     补给_双槽 / 扫射 / 投掷 / 稳定 / 狙击 / 专注射击 / 火力覆盖 / 增援）。
//     依据：红线规定 max_range / range_max / range 不得作为射程真相源，引擎也不读它；
//     但 configLoader.normalizeEntry 会拿它兜底写 target.range，而 target.range 全仓无人消费，
//     所以删除**不改变任何结算行为**。附带收益：扫射的 max_range=2 与派生射程 3 长期矛盾
//     （2 其实是扇形宽度），删掉后库里只剩一套口径。
//     **未改 min_range / bonus_range / category，派生结果逐条不变**（门禁
//     scripts/glossary-range-roundtrip.test.mjs [2][3] 段逐条比对）。
//   5d12fae4779c0f3ea4a8039bd5df89cd → 2026-12-07 受控变更（M48 续）：
//     扫射+扫射(sweep) / 稳定 / 侦察 四条 ap_cost 与 cost.ap 由 1 改为 0。
//     依据（用户裁决）：「扫射/稳定/侦查作为武器/装备携带词条，应该是随相应技能触发的」——
//     既然是随武器攻击触发，费用由那次攻击承担，词条本身不该再挂一笔。
//     **只改这 4 个键的 AP 字段**，未改类型、未改射程。
const CONFIG_MD5 = '08a578105709462bfbf88cae25fa1eba';
// ★ 受控变更 2026-12-07（M61）：1d292dbc… → 08a57810…
//   内容：删「月面补给」`moon_supply`（防守席位下但触发时机是「自己回合开始时 / 所在格为
//     月面地形」自动回复 4 HP，属地形规则而非可施放词条；快照存 _meta.retired_skills）+ 导入桥清池；
//     触发式被动 7 条 `cost.ap`/`ap_cost` 双字段 1→0（execute / snatch / reactivate /
//     迷雾系统 / 增援 / 奇袭 / 隐匿，代价一律「无」，奇袭为「下个回合整回合」）。
//   条目数 31 → 30。**未改任何 action_type、未改射程、未改形状**，故带形状仍 3 条。
// ★ 受控变更 2026-12-07（M56）：278a9437… → c2aca42d…
//   内容：投掷开启友伤（文档 4.2「对命中区域内敌我双方均摊伤害」）——
//     aoe_target_filter: 'all'（engine_meta 同步），needs_engine_feature 清空。
// ★ 受控变更 2026-12-07（M57）：c2aca42d… → 1da08a1c…
//   内容：扫射按文档 4.1 取消掷骰合并成单条 —— sweep 承接 map_cannon 形状 + 均摊 + 跳过机动差 +
//     aoe_target_filter:'all'；sweep_precise / sweep_area 退场（快照存 _meta.retired_skills）。
// ★ 受控变更 2026-12-07（M58）：1da08a1c… → 1d292dbc…
//   内容：扫射换真扇形 —— aoe_mode='sector' + aoe_sector{length:2}；删 map_cannon（right 单组，
//     offset 相加只对偶行成立）；bonus_range -1 使射程 3→2（形状与射程同批改）。
//   只动 throw 一条，其余 32 条零字段变化。
// ★ 受控变更 2026-12-07（M53）：86409eb9… → 76879cd7…
//   内容：专注补上文档 6.4 的「下个攻击射程 +1」——effects[] 增一条
//   applies_on=range / modifier=range_bonus / value=1 / target=self；
//   同时摘掉两条词条里已落地的 use_once_consumption 待办。条目数 33 未变。
// ★ 受控变更 2026-12-07（M52）：cf862c10… → 86409eb9…
//   内容：按文档 7.4 清退「抗性」词条（已并入核心，不再作为可选词条），
//   整份快照存入 `_meta.retired_skills`；导入桥同名条目同步删除。条目数 34 → 33。
// ★ 受控变更 2026-12-07（M51-A）：bdd1dab6… → cf862c10…
//   内容：状态「寿命」按《词条设计-2026-12-07》第五章归一（只动寿命/数值字段）：
//     · 助攻：null → consumption{duration:5}（文档 5.1「持续 5 回合」）
//     · 守护：value 5 → 3，consumption{duration:5}（文档 5.2「五回合 -3」）
//     · 阻碍：consumption{counter:3} + expires_after_turns:5（文档 5.3「满 3 次或 5 回合」）
//     · throw / focused_fire：显式写 counter:1（值不变，文档 4.2 / 6.4「用后即消」）
//   词条条数 34 未变，形状/射程/锚点未动。
// ★ 受控变更 2026-12-07（M50）：6cd86919… → bdd1dab6…
//   内容：投掷 / 专注 两条按《词条设计-2026-12-07》改造并合并中英双份。
//     · throw：删分段表（不掷骰）与 4-6「移动 -5」分支，效果改 damage_taken/vulnerability/+5、
//       duration 3 → 1（文档「用后即消」），tree.DO 原子同步；射程 1~3 未动。
//     · focused_fire：改名「专注」、规范键写 focused_shot、取消掷骰、action_type attack → buff、
//       applies_on=damage_dealt / modifier=damage_bonus / value=5；旧「定值伤害 4」「放弃移动」「-2 射程」作废。
//     · 投掷 / 专注射击 两个中文键的设计档案并入 design_record（含导入池快照），条目数 36 → 34。
// ★ 受控变更 2026-12-07（M49-C）：6dc4a52a… → 6cd86919…
//   内容：给「补给_双槽」「侦察」两条加上 `tags: ['dual_slot']` 标记（用户裁决④「只加 tag」）。
//   只加标记字段，dual_slot / cost.slots / 效果 / 射程一律未动。
// ★ 受控变更 2026-12-07（M49-B）：21e1aa22… → 6dc4a52a…
//   内容：7 组中英双份合并 —— 中文侧设计档案整份收进对应英文条目的
//   `design_record.source_snapshot`（含 description / range_text / engine_meta /
//   mechanic_notes / needs_engine_feature），随后删除中文键；条目数 43 → 36。
//   **实现字段一个都没动**（trigger / roll / effects / target / 射程字段逐字不变）。
//   投掷 / 专注射击 两组因中文侧 roll.segments 含 live applies_on（/skill 真实执行），
//   故意保留待 S3，不在本次合并范围内。

// ConfigLoader 会对存量词条打印大量「非已知枚举值」告警，仅静音该前缀，保持测试输出干净
const origWarn = console.warn;
console.warn = (...args) => {
    if (typeof args[0] === 'string' && args[0].includes('[ConfigLoader]')) return;
    return origWarn(...args);
};

const SkillExecutor = require(EXECUTOR_PATH);
const { getHexKey, hexDistanceCoord } = require(path.join(CORE, 'hexKey.cjs'));
const RAW = require(CONFIG_PATH);

// ───────────────── 内核 stub 注入（只拦截 combatQuery 这一条 subpath） ─────────────────
const originalLoad = Module._load;
let kernelStub = {};        // 对象 = 假内核；null = 放行真实 require
let requireThrows = null;   // 非 null = 模拟 require 本身抛错
let lastCalls = [];         // 最近一次 installKernel 记录到的入参

Module._load = function (request, parent, isMain) {
    if (request === KQ) {
        if (kernelStub === null) return originalLoad.call(this, request, parent, isMain);
        if (requireThrows) throw requireThrows;
        return kernelStub;
    }
    return originalLoad.call(this, request, parent, isMain);
};

function installKernel(cellsFn) {
    lastCalls = [];
    requireThrows = null;
    kernelStub = {
        __mutatable: true,   // 标记：正常桩，可参与 SKILL_SHADOW_MUTATE 变异；容错桩（setKernelRaw/setRequireThrows）不带此标记
        enumerateSkillHitCells: (...args) => {
            lastCalls.push(args);
            return { cells: cellsFn(...args) };
        },
    };
}
function setKernelRaw(obj) { requireThrows = null; lastCalls = []; kernelStub = obj; }
function setRequireThrows(err) { requireThrows = err; lastCalls = []; kernelStub = {}; }
function useRealKernel() { kernelStub = null; requireThrows = null; lastCalls = []; }

test.after(() => {
    Module._load = originalLoad;
    console.warn = origWarn;
});

// ───────────────── 常量与工具 ─────────────────
const ALL_KEYS = Object.keys(RAW.skills || {});
// ★ 2026-12-07：投掷 aoe.spread 0→1（用户裁决「半径 2→1、减益可复数命中」）
//   → 它成为第 4 条带形状词条；中英双份 throw / 投掷 都进带形状集合。
// ★ M50：中文键「投掷」已并入 throw，带形状集合回到 3 条（throw / sweep_area / 火力覆盖）
// ★ M57：sweep_precise / sweep_area 退场，本体 sweep 直接承接 map_cannon，带形状仍 3 条。
const SHAPED_KEYS = ['throw', 'sweep', '火力覆盖'];
const UNSHAPED_KEYS = ALL_KEYS.filter(k => !SHAPED_KEYS.includes(k));
const DIRS = [1, 2, 3, 4, 5, 6];

/** 按 getHexKey 生成键集合（与现行 hitSet 的 `${q},${r}` 口径已被 T1 证明等价） */
function keySet(cells) {
    return new Set((cells || []).map(c => getHexKey(c.q, c.r)));
}

/**
 * 按 skillExecutor.cjs L1153–1175 **逐行独立复刻**「现行结算」shapeCells。
 * 只作为测试期望值 / 喂给影子通道的已知输入，不 import 被测实现，避免自证。
 * 这是现行结算路径的复刻，不是「落库形状 → 内核形状」转换（红线 §7.6）。
 */
function currentShapeCells(uf, originUnit, fireDir, mapW, mapH) {
    let cells = [];
    const mcShapes = uf.range && uf.range.mcShapes;
    if (mcShapes && fireDir != null && mcShapes[String(fireDir)]) {
        cells = mcShapes[String(fireDir)].map(p => ({
            q: originUnit.q + (Array.isArray(p) ? p[0] : (p.q ?? 0)),
            r: originUnit.r + (Array.isArray(p) ? p[1] : (p.r ?? 0)),
        }));
    }
    if (uf.aoe_mode === 'rect' && uf.aoe_rect) {
        const width = Number(uf.aoe_rect.width);
        const height = Number(uf.aoe_rect.height);
        const startQ = Number(originUnit.q || 0) - Math.floor(width / 2);
        const startR = Number(originUnit.r || 0) - Math.floor(height / 2);
        cells = [];
        if (Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0) {
            for (let q = startQ; q < startQ + width; q++) {
                for (let r = startR; r < startR + height; r++) {
                    if (q < 0 || r < 0 || q >= mapW || r >= mapH) continue;
                    cells.push({ q, r });
                }
            }
        }
    } else if (uf.aoe_mode === 'sector' && uf.aoe_sector) {
        // ★ M58 扇形：与内核「基向量展开」相对的另一种算法（反解 + 成员判定），
        //   两条路独立实现，任何符号/转置/边界口径偏差都会让 parity 变红。
        const L = Number(uf.aoe_sector.length);
        const d = fireDir != null ? fireDir : 1;
        const SIDE_U = [[1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1]];
        const SIDE_V = [[0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1], [1, 0]];
        cells = [];
        if (Number.isInteger(L) && L >= 1 && d >= 1 && d <= 6) {
            const [uq, ur] = SIDE_U[d - 1];
            const [vq, vr] = SIDE_V[d - 1];
            const oq = Number(originUnit.q || 0), or = Number(originUnit.r || 0);
            const ax = oq - (or + (or & 1)) / 2;
            const ar = or;
            for (let q = oq - 2 * L; q <= oq + 2 * L; q++) {
                for (let r = or - 2 * L; r <= or + 2 * L; r++) {
                    const cx = q - (r + (r & 1)) / 2;
                    const dq = cx - ax, dr = r - ar;
                    const a = dq * vr - dr * vq;
                    const b = uq * dr - ur * dq;
                    if (a === 0 && b === 0) continue;   // 扇心自身不算命中格
                    if (a >= 0 && b >= 0 && a <= L && b <= L) cells.push({ q, r });
                }
            }
        }
    } else if ((!cells.length || uf.aoe_mode === 'aoe') && uf.aoe_mode === 'aoe' && uf.aoe_center) {
        const cq = (originUnit.q || 0) + Number(uf.aoe_center.q);
        const cr = (originUnit.r || 0) + Number(uf.aoe_center.r);
        const rad = Number(uf.aoe_radius) || 1;
        cells = [];
        for (let q = 0; q < mapW; q++) {
            for (let r = 0; r < mapH; r++) {
                if (hexDistanceCoord({ q: cq, r: cr }, { q, r }) <= rad) cells.push({ q, r });
            }
        }
    }
    return cells;
}

/** 按 L1182–1190 复刻现行 hitUnits（结算链复刻，用于证明「内核 ≡ 现行」时行为零变化） */
function expectedHitUnits(uf, unit, target, allUnits, shapeCells) {
    const hitSet = new Set(shapeCells.map(c => `${c.q},${c.r}`));
    const tFilter = uf.aoe_target_filter || 'enemy';
    const hits = [];
    for (const u of allUnits) {
        if (!u) continue;
        if (u.id === unit.id) {
            if (!uf.include_caster) continue;
        } else {
            if (tFilter === 'enemy' && u.faction === unit.faction) continue;
            if (tFilter === 'ally' && u.faction !== unit.faction) continue;
        }
        if (u.q === undefined) continue;
        if (hitSet.has(`${u.q},${u.r}`)) hits.push(u);
    }
    if (hits.length === 0 && target) hits.push(target);   // L1189-1190 保底
    return hits.map(u => u.id);
}

/** 隔离下游伤害/状态计算，只保留 shapeCells → hitSet → hitUnits → targets 结算链 */
function makeExec() {
    const exec = new SkillExecutor();
    exec._executeAttackSkill = () => ({ final_damage: 7, message: 'stub' });
    exec._applyMainPipeDefense = (d) => d;
    exec._effectTriggerMet = () => false;
    return exec;
}

/**
 * 构造一次 _executeAreaSkill 的完整场景。
 * - map 可为 undefined（验证缺省回退 20）。
 * - coords 可覆盖施法者 / 主目标坐标（T9 用其把 originUnit 放到贴边位置）。
 */
function makeScenario(key, dir = 1, map = { width: 20, height: 20 }, coords = null) {
    const W = (map && map.width) || 20;
    const H = (map && map.height) || 20;
    const exec = makeExec();
    const cfg = RAW.skills[key];
    assert.ok(cfg, `词条 ${key} 必须存在于生产配置`);
    const uf = exec._getUniversalFields(cfg);
    uf.aoe_dir = dir;   // 模拟 executeUniversalSkill L459：context.aoe_dir → Number(...) → uf.aoe_dir（1-6 原值）

    const unit = { id: 'caster', q: coords?.unit?.q ?? 8, r: coords?.unit?.r ?? 8, faction: 'A', hp: 30 };
    const target = { id: 'primary', q: coords?.target?.q ?? 9, r: coords?.target?.r ?? 8, faction: 'B', hp: 20 };
    const originUnit = (uf.aoe_origin === 'target' && target) ? target : unit;   // L1152
    const expected = currentShapeCells(uf, originUnit, dir, W, H);
    const expectKeys = keySet(expected);

    // 形状内的敌人（避开施法者/主目标所在格）
    const inside = expected
        .filter(c => !(c.q === unit.q && c.r === unit.r) && !(c.q === target.q && c.r === target.r))
        .slice(0, 3)
        .map((c, i) => ({ id: `in${i}`, q: c.q, r: c.r, faction: 'B', hp: 20 }));

    // 形状外的格：前 3 个做「影子专用诱饵」（若影子参与 hitUnits 才可能被打到），后 2 个做常规格外单位
    const outside = [];
    for (let q = 0; q < W && outside.length < 5; q++) {
        for (let r = 0; r < H && outside.length < 5; r++) {
            if (expectKeys.has(`${q},${r}`)) continue;
            if (q === unit.q && r === unit.r) continue;
            if (q === target.q && r === target.r) continue;
            outside.push({ q, r });
        }
    }
    const shadowOnlyCells = outside.slice(0, 3);
    const shadowOnlyUnits = shadowOnlyCells.map((c, i) => ({ id: `shadowOnly${i}`, q: c.q, r: c.r, faction: 'B', hp: 20 }));
    const outsideUnits = outside.slice(3, 5).map((c, i) => ({ id: `out${i}`, q: c.q, r: c.r, faction: 'B', hp: 20 }));
    const ally = { id: 'ally', q: target.q, r: target.r + 1, faction: 'A', hp: 20 };

    const allUnits = [unit, target, ...inside, ...outsideUnits, ...shadowOnlyUnits, ally];
    // 火力覆盖等词条带 once_per_match：范围层现在要求真实战局状态，
    // 测试场景必须提供独立 battleState（每个场景一次，避免跨用例串状态）。
    const context = { allUnits, map, aoe_dir: dir, battleState: {} };
    const expectedHitIds = expectedHitUnits(uf, unit, target, allUnits, expected);

    return {
        exec, key, cfg, uf, unit, target, originUnit, expected, expectKeys,
        shadowOnlyCells, context, expectedHitIds, map, W, H, dir,
    };
}

function runArea(sc) {
    // ★ 敏感度变异：模拟「内核被架空、结算退回旧路径」。只作用于 installKernel 设置的
    //   正常桩（带 __mutatable 标记），不干扰 setKernelRaw / setRequireThrows 的容错场景；
    //   把篡改过的内核结果强制还原成现行 shapeCells → T3/T9/T10 的 notDeepEqual 必红，
    //   证明本组测试真的能抓到「切换是假绿」。
    if (process.env.SKILL_SHADOW_MUTATE === '1'
        && requireThrows === null
        && kernelStub && kernelStub.__mutatable === true
        && typeof kernelStub.enumerateSkillHitCells === 'function') {
        installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
    }
    const result = sc.exec._executeAreaSkill(
        sc.key, sc.unit, sc.target, sc.uf, sc.cfg,
        { roll: 0, isSuccess: true, diceType: 'd6' }, 0, 0, sc.context,
    );
    return { result, context: sc.context, parity: sc.context.__hitParity, calls: lastCalls };
}

/** 结算结果的完整快照（谁被命中 + 各自伤害 + 主目标伤害 + 命中数） */
function settlementSnapshot(result) {
    return {
        ids: result.targets.map(t => t.unitId),
        perTarget: result.targets.map(t => ({ unitId: t.unitId, finalDamage: t.finalDamage })),
        final_damage: result.final_damage,
        hit_count: result.hit_count,
        triggered: result.triggered,
        aoe_mode: result.aoe_mode,
    };
}

// ───────────────── 测试 1：43 条拆分 + MD5 红线 + getHexKey 口径 ─────────────────
test('T1 30 条 = 3 带形状 + 27 无形状；无形状词条现行 shapeCells 全空；配置 MD5 未变', () => {
    // ★ M49-B：43 → 36；★ M50：36 → 34；★ M52：34 → 33（抗性退场）；★ M57：33 → 31（扫射合并）；
    // ★ M61：31 → 30（月面补给退场，属地形规则非可施放词条），无形状 27
    assert.equal(ALL_KEYS.length, 30, '生产词条总数 30');
    assert.equal(SHAPED_KEYS.length, 3);
    assert.equal(UNSHAPED_KEYS.length, 27);
    for (const k of SHAPED_KEYS) assert.ok(ALL_KEYS.includes(k), `带形状词条 ${k} 必须在配置中`);

    const md5 = crypto.createHash('md5').update(fs.readFileSync(CONFIG_PATH)).digest('hex');
    assert.equal(md5, CONFIG_MD5, 'glossary-skill-config.json MD5 红线不得变动');

    // getHexKey(q,r) === `${q},${r}`：证明影子块（§5.1 模板串）与现行 hitSet 口径一致
    for (const c of [{ q: 0, r: 0 }, { q: 9, r: 8 }, { q: 19, r: 19 }, { q: -1, r: 3 }]) {
        assert.equal(getHexKey(c.q, c.r), `${c.q},${c.r}`);
    }

    // 用「现行算法」逐条核实：只有 3 条在任一显式方向产生格
    const exec = makeExec();
    const producing = [];
    for (const k of ALL_KEYS) {
        const uf = exec._getUniversalFields(RAW.skills[k]);
        const o = { q: 8, r: 8 };
        const counts = DIRS.map(d => currentShapeCells(uf, o, d, 20, 20).length);
        if (counts.some(n => n > 0)) producing.push(k);
    }
    assert.deepEqual(producing.sort(), [...SHAPED_KEYS].sort(), '仅 4 条带形状词条产生形状格');
});

// ───────────────── 测试 2：3 条 × 6 方向逐格相等 + 影子通道入参 ─────────────────
test('T2 3 条带形状词条 × 6 方向：内核正式判定与现行逐格相等（三不变量）+ 全部入参正确', () => {
    for (const key of SHAPED_KEYS) {
        for (const dir of DIRS) {
            const sc = makeScenario(key, dir);
            // 把「独立复刻的现行 shapeCells」作为已知正确输入喂给内核通道，
            // 验证通道自身的对照逻辑与接线；真实内核等价性由 T8 负责（dist 就绪后）。
            installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
            const { result, parity, calls } = runArea(sc);

            assert.ok(parity, `${key} dir=${dir} 必须写入 __hitParity`);
            assert.equal(parity.equal, true, `${key} dir=${dir} 内核与现行须逐格相等`);
            assert.equal(parity.source, 'kernel', `${key} dir=${dir} 本次结算必须走内核`);
            assert.equal(parity.current, sc.expectKeys.size, `${key} dir=${dir} 现行格数（对照基准）`);
            assert.equal(parity.shadow, sc.expectKeys.size, `${key} dir=${dir} 影子格数（数量守恒）`);
            assert.deepEqual(parity.onlyCurrent, [], `${key} dir=${dir} 无漏格`);
            assert.deepEqual(parity.onlyShadow, [], `${key} dir=${dir} 无多格`);
            assert.equal(parity.direction, dir, `${key} dir=${dir} parity.direction 为原值`);

            // 影子通道入参（契约 §5.1）：originCoord / skill / direction / expandRings / mapBounds
            assert.equal(calls.length, 1, `${key} dir=${dir} 内核只被调用一次`);
            const [originCoord, skill, direction, expandRings, mapBounds] = calls[0];
            assert.equal(originCoord.q, sc.originUnit.q, 'originCoord = L1152 的 originUnit（q）');
            assert.equal(originCoord.r, sc.originUnit.r, 'originCoord = L1152 的 originUnit（r）');
            assert.equal(skill, sc.cfg, 'skill = 落库 cfg 原对象（未浅合并、未改写）');
            assert.equal(direction, dir, 'direction = fireDir，1-6 原值');
            assert.equal(expandRings, 0, 'expandRings 固定 0');
            assert.deepEqual(mapBounds, { width: 20, height: 20 }, 'mapBounds = context.map');

            // hitUnits 仍完全由现行 shapeCells / hitSet 产生
            assert.deepEqual(result.targets.map(t => t.unitId), sc.expectedHitIds,
                `${key} dir=${dir} hitUnits 必须等于现行结算结果`);
        }
    }
});

// ───────────────── 测试 3：【反转·敏感度自证】内核结果决定 hitUnits ─────────────────
//   第一类契约是「篡改影子，结算一格不变」；第二类影子转正后必须反转为
//   「篡改内核，结算跟着变」。若篡改后仍与基线一致，说明 hitSet 根本没消费内核
//   ——「改了等于没改」的假绿，必须由本测试拦下。
test('T3 内核结果决定 hitUnits：篡改内核（换格/全空/多格/漏格）结算必须跟着变', () => {
    const key = '火力覆盖';
    const dir = 4;
    let sc = makeScenario(key, dir);
    installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
    const baseline = settlementSnapshot(runArea(sc).result);
    assert.ok(baseline.ids.length >= 1, '基线至少命中主目标');
    assert.equal(baseline.triggered, true);
    assert.deepEqual(baseline.ids, sc.expectedHitIds, '内核 ≡ 现行时，行为零变化');

    // ① 换格：内核只返回「诱饵单位」所在的 3 格 → 这 3 个单位必须进入结算。
    //    旧版（影子不参与结算）绝无可能，是「hitSet 消费内核」最锐利的铁证。
    const scSwap = makeScenario(key, dir);
    installKernel(() => scSwap.shadowOnlyCells.map(c => ({ q: c.q, r: c.r })));
    const swap = runArea(scSwap);
    assert.equal(swap.parity.equal, false, '换格后对照须检出不等');
    assert.equal(swap.parity.source, 'kernel', '本次结算走内核');
    assert.ok(swap.parity.onlyShadow.length > 0, '内核多出 3 格');
    const swapIds = swap.result.targets.map(t => t.unitId);
    for (const id of ['shadowOnly0', 'shadowOnly1', 'shadowOnly2']) {
        assert.ok(swapIds.includes(id), `${id} 必须因内核返回其所在格而进入结算（旧版绝不可能）`);
    }
    assert.notDeepEqual(settlementSnapshot(swap.result), baseline,
        '篡改内核后 targets / finalDamage / hit_count 必须变化');

    // ② 全空：火力覆盖是固定范围伤害，内核空集必须正常返回空目标，
    //    不得用主目标保底制造假命中（旧非固定范围路径的保底仍由 T6 保护）。
    const scEmpty = makeScenario(key, dir);
    installKernel(() => []);
    const empty = runArea(scEmpty);
    assert.equal(empty.parity.equal, false);
    assert.equal(empty.parity.shadow, 0);
    assert.equal(empty.parity.source, 'kernel');
    assert.deepEqual(empty.result.targets.map(t => t.unitId), [],
        '固定范围技能内核空集 → 空目标，不制造主目标保底');
    assert.notDeepEqual(settlementSnapshot(empty.result), baseline,
        '内核全空后结算必须变化');

    // ③ 多格：内核 = 现行 + 诱饵格 → 诱饵也进结算
    const scMore = makeScenario(key, dir);
    installKernel(() => [...scMore.expected.map(c => ({ q: c.q, r: c.r })), ...scMore.shadowOnlyCells]);
    const more = runArea(scMore);
    assert.equal(more.parity.equal, false);
    assert.ok(more.parity.onlyShadow.length > 0);
    assert.ok(more.result.targets.map(t => t.unitId).includes('shadowOnly0'),
        '内核多出的格上的单位必须进入结算');
    assert.notDeepEqual(settlementSnapshot(more.result), baseline,
        '内核多格后结算必须变化');

    // ④ 漏格：对照须检出漏格，且本次结算确实由内核（少 2 格）驱动
    const scLess = makeScenario(key, dir);
    installKernel(() => scLess.expected.slice(2).map(c => ({ q: c.q, r: c.r })));
    const less = runArea(scLess);
    assert.equal(less.parity.equal, false);
    assert.equal(less.parity.onlyCurrent.length, 2, '对照检出漏 2 格');
    assert.equal(less.parity.onlyShadow.length, 0);
    assert.equal(less.parity.source, 'kernel');
});

// ───────────────── 测试 4：aoe_dir 1-6 原值透传 + mapBounds 非缺省 ─────────────────
test('T4 aoe_dir 1-6 原值透传不被 -1；mapBounds 取 context.map（缺省回退 20）', () => {
    for (const dir of DIRS) {
        const sc = makeScenario('throw', dir);
        installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
        const { parity, calls } = runArea(sc);
        assert.equal(calls[0][2], dir, `内核收到的 direction 必须是 ${dir} 原值`);
        assert.notEqual(calls[0][2], dir - 1, '严禁 -1 转成 0-5');
        assert.equal(parity.direction, dir, '__hitParity.direction 必须是 1-6 原值');
        assert.equal(sc.context.aoe_dir, dir, 'context.aoe_dir 保持 1-6 原值');
        assert.equal(sc.uf.aoe_dir, dir, 'uf.aoe_dir 保持 1-6 原值');
    }
    assert.equal(DIRS[0], 1, '方向下界为 1（不是 0）');
    assert.equal(DIRS[5], 6, '方向上界为 6（不是 5）');

    // 非缺省 mapBounds：context.map 原样透传，且现行靶心展开也用同一尺寸
    const custom = makeScenario('火力覆盖', 2, { width: 12, height: 10 });
    installKernel(() => custom.expected.map(c => ({ q: c.q, r: c.r })));
    const r1 = runArea(custom);
    assert.deepEqual(r1.calls[0][4], { width: 12, height: 10 });
    assert.equal(r1.parity.equal, true, '非缺省边界下影子仍与现行逐格相等');

    // context.map 缺失 → 回退 20（与 _executeAreaSkill L1167-1168 同口径）
    const fallback = makeScenario('throw', 3, undefined);
    installKernel(() => fallback.expected.map(c => ({ q: c.q, r: c.r })));
    const r2 = runArea(fallback);
    assert.deepEqual(r2.calls[0][4], { width: 20, height: 20 });
    assert.equal(r2.parity.equal, true);
});

// ───────────────── 测试 5：容错（require 失败 / 内核抛错 / 返回异常） ─────────────────
test('T5 内核不可用 / 抛错 / require 失败 / 返回异常：回退现行算法，结算不中断且逐项一致', () => {
    const key = 'sweep';
    const dir = 1;   // 该词条仅方向 1 有形状（3 格），结算链最复杂（带 aoe_split）
    let sc = makeScenario(key, dir);
    installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
    const baseline = settlementSnapshot(runArea(sc).result);

    const cases = [
        {
            name: 'require 抛错（MODULE_NOT_FOUND）',
            setup: () => setRequireThrows(new Error('Cannot find module combatQuery.cjs')),
            errorIncludes: 'Cannot find module combatQuery.cjs',
        },
        {
            name: '内核模块存在但没有 enumerateSkillHitCells（当前 dist 真实状态）',
            setup: () => setKernelRaw({}),
            errorIncludes: 'is not a function',
        },
        {
            name: '内核函数主动抛错',
            setup: () => setKernelRaw({ enumerateSkillHitCells: () => { throw new Error('kernel-boom'); } }),
            errorIncludes: 'kernel-boom',
        },
        {
            name: '内核返回 undefined',
            setup: () => setKernelRaw({ enumerateSkillHitCells: () => undefined }),
            errorIncludes: 'cells',
        },
        {
            name: '内核返回缺少 cells 的对象',
            setup: () => setKernelRaw({ enumerateSkillHitCells: () => ({}) }),
            errorIncludes: 'map',
        },
    ];

    for (const c of cases) {
        sc = makeScenario(key, dir);
        c.setup();
        let out;
        assert.doesNotThrow(() => { out = runArea(sc); }, `${c.name}：绝不能 throw 到外层`);
        assert.ok(out.parity, `${c.name}：仍写入 __hitParity`);
        assert.ok(typeof out.parity.error === 'string' && out.parity.error.includes(c.errorIncludes),
            `${c.name}：error 内容应包含 "${c.errorIncludes}"，实际 ${JSON.stringify(out.parity)}`);
        assert.equal(out.parity.equal, undefined, `${c.name}：容错分支不应给出 equal 结论`);
        assert.equal(out.parity.source, 'legacy', `${c.name}：必须标记兜底来源，供线上排障`);
        assert.equal(out.result.triggered, true, `${c.name}：结算照常触发`);
        assert.deepEqual(settlementSnapshot(out.result), baseline,
            `${c.name}：回退现行算法后 targets / finalDamage / hit_count 与基线完全一致`);
    }
});

// ───────────────── 测试 6：39 条无形状词条不产格 + 主目标保底 ─────────────────
test('T6 27 条无形状词条不产生形状格（current=0/shadow=0/equal=true），主目标保底仍在', () => {
    assert.equal(UNSHAPED_KEYS.length, 27);
    for (const key of UNSHAPED_KEYS) {
        const sc = makeScenario(key, 1);
        assert.equal(sc.expected.length, 0, `${key} 现行 shapeCells 必须为空`);
        installKernel(() => []);
        const { result, parity } = runArea(sc);
        assert.equal(parity.current, 0, `${key} __hitParity.current = 0`);
        assert.equal(parity.shadow, 0, `${key} __hitParity.shadow = 0`);
        assert.equal(parity.equal, true, `${key} 空 ≡ 空`);
        assert.equal(parity.source, 'kernel', `${key} 无形状词条同样由内核正式判定（空集）`);
        assert.deepEqual(parity.onlyCurrent, []);
        assert.deepEqual(parity.onlyShadow, []);
        // L1189-1190 保底：形状未命中任何单位时至少结算主目标
        assert.ok(result.targets.some(t => t.unitId === sc.target.id),
            `${key} 形状未命中时仍须结算主目标（保底未改）`);
        assert.ok(result.hit_count >= 1);
    }
});

// ───────────────── 测试 7：【反转】零行为变化守卫 + 接管点静态守卫 ─────────────────
test('T7 内核正式接管：hitSet 必须消费内核结果、方向不 -1、cfg/uf/context 其他字段不变', () => {
    const src = fs.readFileSync(EXECUTOR_PATH, 'utf8');
    const start = src.indexOf('内核接管正式判定');
    const end = src.indexOf('const hitSet = new Set(settlementCells', start);
    assert.ok(start > 0 && end > start, '接管块必须位于 shapeCells 之后、hitSet 之前');
    const block = src.slice(start, end);
    // 静态守卫只针对非注释代码行：注释里列出「不碰 hitUnits/targets/finalDamage」属说明文字，不算触碰
    const codeOnly = block.split('\n')
        .filter(l => {
            const s = l.trim();
            return !(s.startsWith('//') || s.startsWith('*') || s.startsWith('/*'));
        })
        .join('\n');
    assert.match(block, /require\('@mecha\/shared-kernel\/combatQuery'\)/, '必须动态 require 内核');
    assert.match(block, /__hitParity/, '必须写 __hitParity');
    assert.match(block, /try \{[\s\S]*\} catch \(e\) \{/, '必须整体 try/catch 容错');
    assert.match(codeOnly, /let settlementCells = shapeCells/, '现行算法必须保留为兜底初值');
    assert.match(codeOnly, /settlementCells = kernelCells/, '内核成功必须把正式命中格换成内核结果');
    assert.match(codeOnly, /source: 'kernel'/, '正常路径须标记 kernel');
    assert.match(codeOnly, /source: 'legacy'/, '异常兜底须标记 legacy');
    assert.doesNotMatch(codeOnly, /shapeCells\s*=[^=]/, '接管块不得改写现行 shapeCells 本身（它是对照基准）');
    assert.doesNotMatch(codeOnly, /hitUnits|hitSet|targets|finalDamage/, '接管块不得直接触碰任何结算结果');
    assert.doesNotMatch(codeOnly, /fireDir\s*-\s*1|aoe_dir\s*-\s*1|direction\s*-\s*1/, '接管块不得对方向 -1');
    // ★ 反转核心：hitSet 的数据源必须是 settlementCells，不得退回 shapeCells
    assert.match(src, /const hitSet = new Set\(settlementCells\.map/, 'hitSet 必须消费内核接管后的 settlementCells');
    assert.doesNotMatch(src, /const hitSet = new Set\(shapeCells\.map/, 'hitSet 不得再直接消费现行 shapeCells');
    // 旧非固定范围路径保底仍在；固定范围空格不得制造假命中（火力覆盖 B 新语义）。
    assert.match(src, /if \(!fixedDamage && hitUnits\.length === 0 && target\) hitUnits\.push\(target\);/, '主目标保底仅限旧非固定范围路径');

    // 动态：接管块不修改 cfg / uf，且 context 除 __hitParity 外无任何变化
    const sc = makeScenario('throw', 5);
    const cfgBefore = JSON.stringify(sc.cfg);
    const ufBefore = JSON.stringify(sc.uf);
    const contextKeysBefore = Object.keys(sc.context).sort();
    const allUnitsBefore = JSON.stringify(sc.context.allUnits);
    installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
    const { parity, result } = runArea(sc);
    assert.equal(parity.equal, true);
    assert.equal(parity.source, 'kernel');
    assert.deepEqual(result.targets.map(t => t.unitId), sc.expectedHitIds,
        '内核 ≡ 现行 → 结算行为零变化');
    assert.equal(JSON.stringify(sc.cfg), cfgBefore, 'cfg 本身不得被改动');
    assert.equal(JSON.stringify(sc.uf), ufBefore, 'uf 不得被接管块改动');
    assert.deepEqual(Object.keys(sc.context).sort(), [...contextKeysBefore, '__hitParity'].sort(),
        'context 只允许新增 __hitParity 一个字段');
    assert.equal(JSON.stringify(sc.context.allUnits), allUnitsBefore, 'allUnits 不得被改动');
});

// ───────────────── 测试 8：【条件】真实内核 ≡ 现行，3 条 × 6 方向逐格相等 ─────────────────
test('T8 【条件·依赖 dist】真实内核 enumerateSkillHitCells ≡ 现行 shapeCells（3×6 逐格相等）', (t) => {
    useRealKernel();
    let kq = null;
    try { kq = require(KQ); } catch (e) { kq = null; }
    if (!kq || typeof kq.enumerateSkillHitCells !== 'function') {
        const msg = '真内核逐格相等：dist/combatQuery.cjs 尚无 enumerateSkillHitCells，'
            + '待 A 组源码 + 主代理 npm run build:kernel 重编译后自动生效；T1-T7 不依赖 dist 已全绿';
        if (typeof t.skip === 'function') t.skip(msg);
        else console.log('[SKIP] ' + msg);
        return;
    }

    for (const key of SHAPED_KEYS) {
        for (const dir of DIRS) {
            const sc = makeScenario(key, dir);
            const shadow = kq.enumerateSkillHitCells(sc.originUnit, sc.cfg, dir, 0, { width: 20, height: 20 });
            const curKeys = sc.expectKeys;                    // 独立复刻的现行结算基准
            const shKeys = keySet(shadow.cells);              // 真实内核
            assert.equal(shKeys.size, curKeys.size, `${key} dir=${dir} 数量守恒`);
            assert.deepEqual([...shKeys].filter(k => !curKeys.has(k)), [], `${key} dir=${dir} 无多格`);
            assert.deepEqual([...curKeys].filter(k => !shKeys.has(k)), [], `${key} dir=${dir} 无漏格`);

            const { result, parity } = runArea(sc);
            assert.equal(parity.equal, true, `${key} dir=${dir} 真实 __hitParity.equal === true`);
            assert.equal(parity.source, 'kernel', `${key} dir=${dir} 真内核路径标记 kernel`);
            assert.deepEqual(parity.onlyCurrent, []);
            assert.deepEqual(parity.onlyShadow, []);
            assert.deepEqual(result.targets.map(x => x.unitId), sc.expectedHitIds);
        }
    }
});

// ───────────────── 测试 9：贴边原点（mapBounds 只裁 radius / rect，扇形与手绘一律不裁） ─────────────────
// ★ M58：样本从 handDrawn（map_cannon right 三格）换成 sector 扇形（沿轴 2 → 8 格）。
//   判据不变，仍是「贴边原点时内核不裁剪边界，且内核 ≡ 现行」；只是格数从 3 变 8、
//   越界格从 2 个变 1 个。任何「顺手给 sector 加 mapBounds 过滤」的改动都会让本测变红。
test('T9 贴边原点 (18,17)：扇形不裁剪，内核 8 格 ≡ 现行 8 格，hitUnits 由内核产生', (t) => {
    const map = { width: 20, height: 20 };
    const coords = { unit: { q: 18, r: 17 } };   // sweep 为 self 基准 → originUnit = unit
    const sc = makeScenario('sweep', 1, map, coords);

    // 贴边原点 + 沿轴 2 的扇形：8 格，其中 (20,17) 已越出 20×20 地图
    assert.equal(sc.expected.length, 8, '扇形 L=2 应为 8 格（环 3 + 环 5）');
    assert.equal(sc.expectKeys.size, 8);
    assert.equal(sc.originUnit.q, 18);
    assert.equal(sc.originUnit.r, 17);
    const outOfBounds = sc.expected.filter(c => c.q < 0 || c.r < 0 || c.q >= 20 || c.r >= 20);
    assert.ok(outOfBounds.length >= 1, `贴边扇形必须含越界格（否则本测证明不了「不裁剪」）：${JSON.stringify(sc.expected)}`);

    // 影子口径：扇形与手绘同档，一律不裁剪
    installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
    const { result, parity, calls } = runArea(sc);
    assert.equal(parity.equal, true, '贴边场景内核与现行须逐格相等');
    assert.equal(parity.source, 'kernel', '本次结算走内核');
    assert.equal(parity.current, 8, '现行 shapeCells 8 格（对照基准，含越界格）');
    assert.equal(parity.shadow, 8, '内核 8 格（扇形不受 mapBounds 裁剪）');
    assert.deepEqual(parity.onlyCurrent, [], '无漏格');
    assert.deepEqual(parity.onlyShadow, [], '无多格');
    assert.equal(parity.direction, 1);
    assert.equal(calls[0][0].q, 18, 'originCoord 仍为贴边 originUnit');
    assert.equal(calls[0][0].r, 17);
    assert.deepEqual(calls[0][4], map, '内核通道仍固定传 mapBounds = context.map');

    // hitUnits 由内核格产生，且与现行基准逐项一致
    assert.deepEqual(result.targets.map(x => x.unitId), sc.expectedHitIds);
    const baseline = settlementSnapshot(result);

    // ★ 反转：内核若被裁成 1 格 → 结算必须跟着变（第一类里「不变」，第二类里「变」）
    const scBad = makeScenario('sweep', 1, map, coords);
    // 反转样本必须落在「真有单位」的格上，否则 hitUnits 会走主目标保底，
    // 断言变成在测保底而不是在测「内核裁剪 → 结算跟着变」。
    const in0 = scBad.context.allUnits.find(u => u.id === 'in0');
    installKernel(() => [{ q: in0.q, r: in0.r }]);
    const bad = runArea(scBad);
    assert.equal(bad.parity.equal, false, '被裁剪的内核应被检出不等');
    assert.equal(bad.parity.shadow, 1);
    assert.equal(bad.parity.onlyCurrent.length, 7, '裁剪后现行 8 格里有 7 格成了「漏格」');
    assert.equal(bad.parity.source, 'kernel', '裁剪后仍走内核');
    assert.notDeepEqual(settlementSnapshot(bad.result), baseline,
        '内核裁剪后 hitUnits / targets / finalDamage / hit_count 必须跟着变（否则切换是假绿）');
    assert.deepEqual(bad.result.targets.map(x => x.unitId), ['in0'],
        '内核只剩 1 格 → 只结算该格上的单位');

    // 真内核守卫：扇形落地后此段应为强断言（真内核同样不裁剪，给出 8 格）
    useRealKernel();
    let kq = null;
    try { kq = require(KQ); } catch (e) { kq = null; }
    if (kq && typeof kq.enumerateSkillHitCells === 'function') {
        const realCells = kq.enumerateSkillHitCells(sc.originUnit, sc.cfg, 1, 0, map).cells;
        assert.equal(realCells.length, 8, '真内核对贴边扇形应给出 8 格（不裁剪）');
        const scReal = makeScenario('sweep', 1, map, coords);
        const rr = runArea(scReal);
        assert.equal(rr.parity.equal, true, '真内核贴边也应逐格相等');
        assert.equal(rr.parity.shadow, 8);
        assert.equal(rr.parity.source, 'kernel', '真内核路径同样标记 kernel');
        assert.deepEqual(rr.parity.onlyCurrent, []);
        assert.deepEqual(rr.parity.onlyShadow, []);
        assert.deepEqual(rr.result.targets.map(x => x.unitId), scReal.expectedHitIds);
    }
});

// ───────────────── 测试 10：切换点双重自证（静态 + 动态三组） ─────────────────
test('T10 切换点自证：接管语句在 try 内；相等 / 空集 / 异常回退三条路径全部可区分', () => {
    const src = fs.readFileSync(EXECUTOR_PATH, 'utf8');
    const tryStart = src.indexOf('let settlementCells = shapeCells');
    const assignAt = src.indexOf('settlementCells = kernelCells', tryStart);
    const tryOpen = src.indexOf('try {', tryStart);
    const catchAt = src.indexOf('} catch (e) {', tryOpen);
    const hitSetAt = src.indexOf('const hitSet = new Set(settlementCells', catchAt);
    assert.ok(tryStart > 0 && tryOpen > tryStart && assignAt > tryOpen && assignAt < catchAt,
        '「换成内核结果」必须写在 try 内，异常才不会把半截结果带进结算');
    assert.ok(catchAt > assignAt && hitSetAt > catchAt,
        'catch 兜底与 hitSet 消费必须依次位于接管之后');

    const key = 'sweep';
    const dir = 1;

    // ① 内核 ≡ 现行：走内核，结算行为零变化
    const sc1 = makeScenario(key, dir);
    installKernel(() => sc1.expected.map(c => ({ q: c.q, r: c.r })));
    const r1 = runArea(sc1);
    assert.equal(r1.parity.source, 'kernel');
    assert.equal(r1.parity.equal, true);
    assert.deepEqual(r1.result.targets.map(t => t.unitId), sc1.expectedHitIds);

    // ② 内核空集：仍走内核（不是回退），只剩主目标保底
    const sc2 = makeScenario(key, dir);
    installKernel(() => []);
    const r2 = runArea(sc2);
    assert.equal(r2.parity.source, 'kernel', '空集是内核的合法结果，不是异常');
    assert.equal(r2.parity.equal, false);
    assert.deepEqual(r2.result.targets.map(t => t.unitId), [sc2.target.id]);

    // ③ 内核 require 抛错：回退现行算法，结算不中断且与基线一致
    const sc3 = makeScenario(key, dir);
    setRequireThrows(new Error('kernel-offline'));
    const r3 = runArea(sc3);
    assert.equal(r3.parity.source, 'legacy');
    assert.match(r3.parity.error, /kernel-offline/);
    assert.equal(r3.result.triggered, true);
    assert.deepEqual(r3.result.targets.map(t => t.unitId), sc3.expectedHitIds,
        '兜底路径必须与内核 ≡ 现行时行为一致');
    assert.deepEqual(settlementSnapshot(r3.result), settlementSnapshot(r1.result),
        '兜底与正常路径的结算快照逐项一致');
});
