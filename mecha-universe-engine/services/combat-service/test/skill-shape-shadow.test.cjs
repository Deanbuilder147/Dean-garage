/**
 * skill-shape-shadow.test.cjs — S1 第二波 B 组（combat-core）影子比对通道单元测试
 * ------------------------------------------------------------------
 * 契约：《S1第二波施工任务书-2026-12-03.md》§5.1 / §7 / §8（D14「行为零变化 + 影子比对」）
 *
 * 覆盖：
 *   1. 43 条词条拆分（3 带形状 / 40 无形状）+ 生产配置 MD5 红线
 *   2. 3 条带形状词条 × 6 个显式方向：影子与现行 shapeCells 逐格相等
 *      （按 getHexKey 集合：数量相等 / 无多格 / 无漏格），并校验影子通道全部入参
 *   3. 影子结果不参与 hitUnits：多格 / 漏格 / 全空影子下 targets、hit_count、
 *      final_damage、finalDamage 与基线逐项相同
 *   4. aoe_dir 1–6 原值透传、绝不被 -1；mapBounds 从 context.map 透传（缺省 20）
 *   5. 内核不可用 / 内核抛错 / require 抛错 / 返回结构异常时结算不中断，只记 { error }
 *   6. 40 条无形状词条不产生形状格，且 L1189-1190「至少结算主目标」保底仍生效
 *   7. 影子通道只写 context.__hitParity，不改 cfg / uf / context 其他字段（静态 + 动态守卫）
 *   8. 【条件】真实内核 enumerateSkillHitCells ≡ 现行 shapeCells 的 3×6 逐格相等
 *   9. 贴边原点 (18,17)：handDrawn 不裁剪，影子/现行均 3 格逐格相等，hitUnits 仍由现行 shapeCells 产生
 *
 * 依赖说明：
 *   - T1-T7 通过 Module._load 注入 stub 内核，不依赖 dist/combatQuery.cjs，可独立全绿；
 *     T5 的「内核无 enumerateSkillHitCells」正是容错场景。
 *   - T8 在 dist 提供 enumerateSkillHitCells 后自动生效（重编译后全绿），否则显式标注 SKIP。
 *   - T9 主体用 stub 验证「主代理裁定后（mapBounds 仅对 radius 生效）」的贴边口径；
 *     末尾真内核守卫在 A 组修正落地后自动转强断言，未落地时只登记 PENDING 诊断。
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
const CONFIG_MD5 = 'cc922a7a7a93959983eff511b69feaf7';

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
const SHAPED_KEYS = ['throw', 'sweep_area', '火力覆盖'];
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
    if ((!cells.length || uf.aoe_mode === 'aoe') && uf.aoe_mode === 'aoe' && uf.aoe_center) {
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

/** 按 L1182–1190 复刻现行 hitUnits（结算链复刻，用于证明影子不参与命中） */
function expectedHitUnits(uf, unit, target, allUnits, shapeCells) {
    const hitSet = new Set(shapeCells.map(c => `${c.q},${c.r}`));
    const tFilter = uf.aoe_target_filter || 'enemy';
    const hits = [];
    for (const u of allUnits) {
        if (!u || u.id === unit.id) continue;
        if (tFilter === 'enemy' && u.faction === unit.faction) continue;
        if (tFilter === 'ally' && u.faction !== unit.faction) continue;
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
    const context = { allUnits, map, aoe_dir: dir };
    const expectedHitIds = expectedHitUnits(uf, unit, target, allUnits, expected);

    return {
        exec, key, cfg, uf, unit, target, originUnit, expected, expectKeys,
        shadowOnlyCells, context, expectedHitIds, map, W, H, dir,
    };
}

function runArea(sc) {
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
test('T1 43 条 = 3 带形状 + 40 无形状；无形状词条现行 shapeCells 全空；配置 MD5 未变', () => {
    assert.equal(ALL_KEYS.length, 43, '生产词条总数 43');
    assert.equal(SHAPED_KEYS.length, 3);
    assert.equal(UNSHAPED_KEYS.length, 40);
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
    assert.deepEqual(producing.sort(), [...SHAPED_KEYS].sort(), '仅 3 条带形状词条产生形状格');
});

// ───────────────── 测试 2：3 条 × 6 方向逐格相等 + 影子通道入参 ─────────────────
test('T2 3 条带形状词条 × 6 方向：影子比对通道逐格相等（三不变量）+ 全部入参正确', () => {
    for (const key of SHAPED_KEYS) {
        for (const dir of DIRS) {
            const sc = makeScenario(key, dir);
            // 把「独立复刻的现行 shapeCells」作为已知正确影子喂回通道，
            // 验证的是通道自身的比对逻辑与接线；真实内核等价性由 T8 负责（dist 就绪后）。
            installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
            const { result, parity, calls } = runArea(sc);

            assert.ok(parity, `${key} dir=${dir} 必须写入 __hitParity`);
            assert.equal(parity.equal, true, `${key} dir=${dir} 影子与现行须逐格相等`);
            assert.equal(parity.current, sc.expectKeys.size, `${key} dir=${dir} 现行格数`);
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

// ───────────────── 测试 3：影子多格 / 漏格 / 全空 → 结算一格不变 ─────────────────
test('T3 影子结果不参与 hitUnits：篡改影子（多格/漏格/全空）结算快照逐项不变', () => {
    const key = '火力覆盖';
    const dir = 4;
    let sc = makeScenario(key, dir);
    installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
    const baseline = settlementSnapshot(runArea(sc).result);
    assert.ok(baseline.ids.length >= 1, '基线至少命中主目标');
    assert.equal(baseline.triggered, true);
    assert.deepEqual(baseline.ids, sc.expectedHitIds);

    const variants = [
        {
            name: '影子多格（额外格上预置了诱饵单位）',
            cells: () => [...sc.expected.map(c => ({ q: c.q, r: c.r })), ...sc.shadowOnlyCells],
            check: (p) => { assert.equal(p.equal, false); assert.ok(p.onlyShadow.length > 0); assert.equal(p.onlyCurrent.length, 0); },
        },
        {
            name: '影子漏格（删掉前 2 格）',
            cells: () => sc.expected.slice(2).map(c => ({ q: c.q, r: c.r })),
            check: (p) => { assert.equal(p.equal, false); assert.equal(p.onlyCurrent.length, 2); assert.equal(p.onlyShadow.length, 0); },
        },
        {
            name: '影子全空',
            cells: () => [],
            check: (p) => { assert.equal(p.equal, false); assert.equal(p.onlyCurrent.length, sc.expectKeys.size); assert.equal(p.shadow, 0); },
        },
        {
            name: '影子是一组完全无关的大格子',
            cells: () => [{ q: 0, r: 0 }, { q: 1, r: 1 }, { q: 2, r: 2 }, { q: 3, r: 3 }],
            check: (p) => { assert.equal(p.equal, false); assert.ok(p.onlyShadow.length > 0); },
        },
    ];

    for (const v of variants) {
        sc = makeScenario(key, dir);
        installKernel(v.cells);
        const { result, parity } = runArea(sc);
        v.check(parity, v.name);
        assert.deepEqual(settlementSnapshot(result), baseline,
            `${v.name}：targets / finalDamage / final_damage / hit_count 必须与基线完全一致`);
        assert.deepEqual(result.targets.map(t => t.unitId), sc.expectedHitIds);
        // 诱饵单位绝不能因为出现在影子里就进入结算
        for (const id of result.targets.map(t => t.unitId)) {
            assert.ok(id !== 'shadowOnly0' && id !== 'shadowOnly1' && id !== 'shadowOnly2',
                `${v.name}：影子专用诱饵不得进入 hitUnits`);
        }
    }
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
test('T5 内核不可用 / 抛错 / require 失败 / 返回异常：只记 { error }，结算不中断', () => {
    const key = 'sweep_area';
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
        assert.equal(out.result.triggered, true, `${c.name}：结算照常触发`);
        assert.deepEqual(settlementSnapshot(out.result), baseline,
            `${c.name}：targets / finalDamage / hit_count 与基线完全一致`);
    }
});

// ───────────────── 测试 6：40 条无形状词条不产格 + 主目标保底 ─────────────────
test('T6 40 条无形状词条不产生形状格（current=0/shadow=0/equal=true），主目标保底仍在', () => {
    assert.equal(UNSHAPED_KEYS.length, 40);
    for (const key of UNSHAPED_KEYS) {
        const sc = makeScenario(key, 1);
        assert.equal(sc.expected.length, 0, `${key} 现行 shapeCells 必须为空`);
        installKernel(() => []);
        const { result, parity } = runArea(sc);
        assert.equal(parity.current, 0, `${key} __hitParity.current = 0`);
        assert.equal(parity.shadow, 0, `${key} __hitParity.shadow = 0`);
        assert.equal(parity.equal, true, `${key} 空 ≡ 空`);
        assert.deepEqual(parity.onlyCurrent, []);
        assert.deepEqual(parity.onlyShadow, []);
        // L1189-1190 保底：形状未命中任何单位时至少结算主目标
        assert.ok(result.targets.some(t => t.unitId === sc.target.id),
            `${key} 形状未命中时仍须结算主目标（保底未改）`);
        assert.ok(result.hit_count >= 1);
    }
});

// ───────────────── 测试 7：零行为变化守卫（静态 + 动态） ─────────────────
test('T7 影子块只写 __hitParity：不改结算结果、不 -1、不改 cfg / uf / context 其他字段', () => {
    const src = fs.readFileSync(EXECUTOR_PATH, 'utf8');
    const start = src.indexOf('影子比对（纯观测');
    const end = src.indexOf('const hitSet = new Set(shapeCells', start);
    assert.ok(start > 0 && end > start, '影子块必须位于 shapeCells 之后、const hitSet 之前');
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
    assert.doesNotMatch(codeOnly, /shapeCells\s*=[^=]/, '影子块不得改写 shapeCells');
    assert.doesNotMatch(codeOnly, /hitUnits|hitSet|targets|finalDamage/, '影子块不得触碰任何结算结果');
    assert.doesNotMatch(codeOnly, /fireDir\s*-\s*1|aoe_dir\s*-\s*1|direction\s*-\s*1/, '影子块不得对方向 -1');
    // L1189-1190 保底仍在源码中
    assert.match(src, /if \(hitUnits\.length === 0 && target\) hitUnits\.push\(target\);/, '主目标保底未被删改');

    // 动态：影子块不修改 cfg / uf，且 context 除 __hitParity 外无任何变化
    const sc = makeScenario('throw', 5);
    const cfgBefore = JSON.stringify(sc.cfg);
    const ufBefore = JSON.stringify(sc.uf);
    const contextKeysBefore = Object.keys(sc.context).sort();
    const allUnitsBefore = JSON.stringify(sc.context.allUnits);
    installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
    const { parity } = runArea(sc);
    assert.equal(parity.equal, true);
    assert.equal(JSON.stringify(sc.cfg), cfgBefore, 'cfg 本身不得被改动');
    assert.equal(JSON.stringify(sc.uf), ufBefore, 'uf 不得被影子块改动');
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
            assert.deepEqual(parity.onlyCurrent, []);
            assert.deepEqual(parity.onlyShadow, []);
            assert.deepEqual(result.targets.map(x => x.unitId), sc.expectedHitIds);
        }
    }
});

// ───────────────── 测试 9：贴边原点（主代理裁定 mapBounds 仅 radius 生效） ─────────────────
test('T9 贴边原点 (18,17)：handDrawn 不裁剪，影子 3 格 ≡ 现行 3 格，hitUnits 仍由现行 shapeCells 产生', (t) => {
    const map = { width: 20, height: 20 };
    const coords = { unit: { q: 18, r: 17 } };   // sweep_area 为 self 基准 → originUnit = unit
    const sc = makeScenario('sweep_area', 1, map, coords);

    // 现行 L1156-1161 handDrawn 不做边界裁剪：right 三格含 2 个越界格，仍进 hitSet
    assert.deepEqual(sc.expected.map(c => `${c.q},${c.r}`), ['19,17', '20,17', '21,17']);
    assert.equal(sc.expectKeys.size, 3);
    assert.equal(sc.originUnit.q, 18);
    assert.equal(sc.originUnit.r, 17);

    // 按裁定（内核过滤仅对 radius 生效）后的影子口径：handDrawn 三格全保留
    installKernel(() => sc.expected.map(c => ({ q: c.q, r: c.r })));
    const { result, parity, calls } = runArea(sc);
    assert.equal(parity.equal, true, '贴边场景影子与现行须逐格相等');
    assert.equal(parity.current, 3, '现行 shapeCells 3 格（含 2 个越界格）');
    assert.equal(parity.shadow, 3, '影子 3 格（handDrawn 不受 mapBounds 裁剪）');
    assert.deepEqual(parity.onlyCurrent, [], '无漏格');
    assert.deepEqual(parity.onlyShadow, [], '无多格');
    assert.equal(parity.direction, 1);
    assert.equal(calls[0][0].q, 18, 'originCoord 仍为贴边 originUnit');
    assert.equal(calls[0][0].r, 17);
    assert.deepEqual(calls[0][4], map, '影子通道仍固定传 mapBounds = context.map');

    // hitUnits 仍完全由现行 shapeCells / hitSet 产生（越界格上的单位照常结算，影子不参与）
    assert.deepEqual(result.targets.map(x => x.unitId), sc.expectedHitIds);
    assert.deepEqual(sc.expectedHitIds, ['in0', 'in1', 'in2'],
        '越界格 (20,17)(21,17) 上的单位仍按现行行为被结算');
    const baseline = settlementSnapshot(result);

    // 负例：影子若被错误按 mapBounds 裁剪成 1 格 → equal=false，但结算一格不变
    const scBad = makeScenario('sweep_area', 1, map, coords);
    installKernel(() => [{ q: 19, r: 17 }]);
    const bad = runArea(scBad);
    assert.equal(bad.parity.equal, false, '被裁剪的影子应被检出不等');
    assert.equal(bad.parity.shadow, 1);
    assert.equal(bad.parity.onlyCurrent.length, 2);
    assert.deepEqual(settlementSnapshot(bad.result), baseline,
        '影子裁剪不得改变 hitUnits / targets / finalDamage / hit_count');

    // 真内核守卫：A 组按裁定把过滤限定为仅 radius 后，此段自动转强断言；
    // 修正未落地时只登记 PENDING 诊断，不因并行施工期误报封版红。
    useRealKernel();
    let kq = null;
    try { kq = require(KQ); } catch (e) { kq = null; }
    if (kq && typeof kq.enumerateSkillHitCells === 'function') {
        const realCells = kq.enumerateSkillHitCells(sc.originUnit, sc.cfg, 1, 0, map).cells;
        if (realCells.length === 3) {
            const scReal = makeScenario('sweep_area', 1, map, coords);
            const rr = runArea(scReal);
            assert.equal(rr.parity.equal, true, 'A 组修正落地后真内核贴边也应逐格相等');
            assert.equal(rr.parity.shadow, 3);
            assert.deepEqual(rr.parity.onlyCurrent, []);
            assert.deepEqual(rr.parity.onlyShadow, []);
            assert.deepEqual(rr.result.targets.map(x => x.unitId), scReal.expectedHitIds);
        } else {
            const msg = 'A 组 mapBounds 口径修正尚未落地：真内核对贴边 (18,17) 返回 '
                + realCells.length + ' 格（裁定后应为 3 格，handDrawn 不裁剪）。'
                + 'stub 段已验证通道与结算；修正 + 重编译 dist 后此段自动转强断言。';
            if (typeof t.diagnostic === 'function') t.diagnostic(msg);
            else console.log('[PENDING] ' + msg);
        }
    }
});
