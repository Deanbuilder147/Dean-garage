#!/usr/bin/env node
/**
 * S1 火力覆盖 B 通用化 · D 组独立验收网
 * 只读生产配置；预览直接调用 shared-kernel enumerateSkillHitCells，
 * 结算直接调用真实 SkillExecutor，不复制前端形状算法、不 stub 被测形状/固定伤害。
 * 依赖主代理先执行 build:kernel；缺依赖按失败处理，绝不以 SKIP 冒充通过。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 配置装载器会重复输出已知防御校验告警；本网只静音该前缀，其它告警仍原样透出。
const originalWarn = console.warn
console.warn = (...args) => {
  if (typeof args[0] === 'string' && args[0].includes('[ConfigLoader]')) return
  originalWarn(...args)
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG_PATH = resolve(ROOT, 'services/combat-service/src/config/glossary-skill-config.json')
const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
const coverage = config.skills?.['火力覆盖'] ?? config['火力覆盖']
const require = createRequire(import.meta.url)
const SkillExecutor = require(resolve(ROOT, 'services/combat-service/src/services/combatCore/skillExecutor.cjs'))
const kernel = await import('file://' + resolve(ROOT, 'shared-kernel/dist/combatQuery.js'))
const { enumerateSkillHitCells } = kernel
assert.equal(typeof enumerateSkillHitCells, 'function', 'dist 缺少 enumerateSkillHitCells，请先 build:kernel')

const BOUNDS = { width: 20, height: 20 }
const ORIGINS = [
  { q: 9, r: 9 }, { q: 5, r: 5 }, { q: 10, r: 10 },
  { q: 0, r: 0 }, { q: 19, r: 19 }, { q: 0, r: 19 }, { q: 19, r: 0 },
  { q: 9, r: 8 }, { q: 8, r: 9 }, { q: 2, r: 17 }, { q: 17, r: 2 },
]
const keyOf = (c) => `${c.q},${c.r}`
const keys = (cells) => (cells || []).map(keyOf).sort()
const sorted = (values) => [...values].sort()
const clone = (value) => JSON.parse(JSON.stringify(value))
const cellsOf = (origin, skill, bounds = BOUNDS) =>
  enumerateSkillHitCells(origin, skill, null, 0, bounds).cells

// 独立数学期望：矩形偏移只由宽高决定，用于检验内核位置，不复刻任何前端代码。
function expectedRect(origin, width, height, bounds = BOUNDS) {
  const minQ = -Math.floor(width / 2)
  const minR = -Math.floor(height / 2)
  const out = []
  for (let q = 0; q < bounds.width; q++) {
    for (let r = 0; r < bounds.height; r++) {
      if (q - origin.q >= minQ && q - origin.q < minQ + width &&
          r - origin.r >= minR && r - origin.r < minR + height) out.push({ q, r })
    }
  }
  return out
}

function assertPositionInvariants(actual, expected, label) {
  const a = keys(actual), e = keys(expected)
  const as = new Set(a), es = new Set(e)
  assert.equal(a.length, as.size, `${label}: 实际输出不得重复`)
  assert.equal(e.length, es.size, `${label}: 期望不得重复`)
  assert.equal(a.length, e.length, `${label}: 数量守恒`)
  assert.deepEqual(a.filter((k) => !es.has(k)), [], `${label}: 防误入`)
  assert.deepEqual(e.filter((k) => !as.has(k)), [], `${label}: 防漏格`)
  assert.deepEqual(a, e, `${label}: 排序后逐格相等`)
}

function makeUnit(id, coord, faction = 'B', extra = {}) {
  return {
    id, q: coord.q, r: coord.r, faction, hp: 40, max_hp: 40, maxHp: 40,
    melee: 3, ranged: 3, mobility: 0, armor: 0, size: 'm', ...extra,
  }
}

function execute({ origin, units = [], caster, battleState = {}, skillDef = null, target = null,
  context: extraContext = {} } = {}) {
  const exec = new SkillExecutor()
  const context = {
    allUnits: units,
    map: BOUNDS,
    battleState,
    targetCoord: { q: origin.q, r: origin.r },
    inheritedRoll: 1,
    ...extraContext,
  }
  return exec.executeUniversalSkill('火力覆盖', caster, target, context, skillDef)
}

function targetMap(result) {
  assert.ok(result && Array.isArray(result.targets), `结算须返回 targets 数组: ${JSON.stringify(result)}`)
  return new Map(result.targets.map((t) => [String(t.unitId), t]))
}

function allStrings(value, out = new Set()) {
  if (typeof value === 'string') out.add(value)
  else if (Array.isArray(value)) value.forEach((v) => allStrings(v, out))
  else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => {
    out.add(k); allStrings(v, out)
  })
  return out
}

let passed = 0, failed = 0, groups = 0
const failures = []
function test(name, fn) {
  groups++
  try { fn(); passed++; console.log(`ok ${groups} - ${name}`) }
  catch (error) { failed++; failures.push({ name, error }); console.error(`not ok ${groups} - ${name}\n  ${error.stack}`) }
}

console.log('── 火力覆盖通用化独立验收（真实生产配置 + 真实内核 + 真实执行器）──')

test('生产配置已切到 rect 5×5，并保留固定 5 伤/含自身/排除三防御/整场一次', () => {
  assert.ok(coverage, '生产配置必须存在“火力覆盖”')
  assert.equal(coverage.aoe_mode, 'rect')
  assert.deepEqual(coverage.aoe_rect, { width: 5, height: 5 })
  assert.equal(coverage.base_damage, 5)
  assert.equal(coverage.engine_meta.fixed_damage, true)
  assert.equal(coverage.engine_meta.include_caster, true)
  assert.equal(coverage.engine_meta.once_per_match, true)
  assert.equal(coverage.engine_meta.targeting_range, 'map')
  assert.deepEqual([...coverage.engine_meta.excluded_skills].sort(), ['全覆式装甲', '抗性涂层', '守护'].sort())
  assert.equal(coverage.aoe_target_filter, 'all')
  assert.equal(coverage.aoe_origin, 'target')
})

for (const origin of ORIGINS) {
  test(`生产 rect 5×5 原点 (${origin.q},${origin.r})：25 格或边界裁剪，位置级三不变量`, () => {
    const actual = cellsOf(origin, coverage)
    const expected = expectedRect(origin, 5, 5)
    assertPositionInvariants(actual, expected, `rect@${origin.q},${origin.r}`)
    if (origin.q >= 2 && origin.q <= 17 && origin.r >= 2 && origin.r <= 17) assert.equal(actual.length, 25)
    else assert.ok(actual.length > 0 && actual.length < 25, '边界组必须发生真实裁剪')
  })
}

for (const [width, height] of [[4, 6], [6, 4], [1, 1], [2, 2]]) {
  for (const origin of [{ q: 10, r: 10 }, { q: 0, r: 0 }, { q: 19, r: 19 }]) {
    test(`奇偶矩形 ${width}×${height} @(${origin.q},${origin.r})：偶数向负方向多一格`, () => {
      const skill = { ...clone(coverage), aoe_rect: { width, height } }
      assertPositionInvariants(cellsOf(origin, skill), expectedRect(origin, width, height), `${width}x${height}@${origin.q},${origin.r}`)
      if (width === 4 && height === 6 && origin.q === 10 && origin.r === 10) {
        const set = new Set(keys(cellsOf(origin, skill)))
        assert.ok(set.has('8,7') && set.has('11,12'), '4×6 期望 q∈[-2,1], r∈[-3,2]')
        assert.ok(!set.has('12,10') && !set.has('10,13'), '偶数宽高不得向正方向多一格')
      }
    })
  }
}

test('宽/高敏感度负例：改 5→7 或 5→3 必须改变真实内核命中集合', () => {
  const origin = { q: 9, r: 9 }
  const base = new Set(keys(cellsOf(origin, coverage)))
  for (const rect of [{ width: 7, height: 5 }, { width: 5, height: 7 }, { width: 3, height: 3 }]) {
    const changed = new Set(keys(cellsOf(origin, { ...clone(coverage), aoe_rect: rect })))
    assert.notDeepEqual([...changed].sort(), [...base].sort(), `${JSON.stringify(rect)} 不得与 5×5 恒等`)
  }
})

test('非法矩形宽高被真实内核拒绝（0/负数/非整数）', () => {
  for (const rect of [{ width: 0, height: 5 }, { width: -1, height: 5 }, { width: 5, height: 1.5 }]) {
    assert.throws(() => cellsOf({ q: 9, r: 9 }, { ...clone(coverage), aoe_rect: rect }), undefined, JSON.stringify(rect))
  }
})

test('预览枚举 ≡ 后端执行命中集合：中心落点逐格相等，且施法者/友军/敌军都结算', () => {
  const origin = { q: 9, r: 9 }
  const preview = cellsOf(origin, coverage)
  assert.equal(preview.length, 25)
  const caster = makeUnit('caster', origin, 'A', { mobility: 99, armor: 99 })
  const units = [caster]
  preview.forEach((c, i) => units.push(makeUnit(`hit-${i}`, c, i % 2 ? 'A' : 'B')))
  const outside = makeUnit('outside', { q: 19, r: 19 }, 'B')
  units.push(outside)
  const result = execute({ origin, units, caster })
  assert.notEqual(result.triggered, false, JSON.stringify(result))
  const targets = targetMap(result)
  const expectedIds = ['caster', ...preview.map((_, i) => `hit-${i}`)].sort()
  assert.deepEqual([...targets.keys()].sort(), expectedIds, '命中单位集合必须与预览格逐格对应')
  for (const id of expectedIds) assert.equal(targets.get(id).finalDamage, 5, `${id} 固定 5 伤`)
  assert.equal(targets.has('outside'), false, '形状外单位不得命中')
})

test('远距离全场落点不受旧 bonus_range/max_range 拦截，预览 ≡ 结算', () => {
  const origin = { q: 18, r: 18 }
  const caster = makeUnit('caster', { q: 1, r: 1 }, 'A')
  const preview = cellsOf(origin, coverage)
  assert.equal(preview.length, 16, '右上边界 5×5 裁剪为 4×4')
  const units = [caster, ...preview.map((c, i) => makeUnit(`far-hit-${i}`, c, 'B'))]
  const result = execute({ origin, units, caster })
  assert.notEqual(result.triggered, false, `远距离落点被旧射程错误拦截: ${JSON.stringify(result)}`)
  assert.equal(result.out_of_range, undefined)
  assert.deepEqual([...targetMap(result).keys()].sort(), preview.map((_, i) => `far-hit-${i}`).sort())
})

test('兼容：未声明 targeting_range=map 的普通格子落点仍受原射程约束', () => {
  const ordinary = clone(coverage)
  delete ordinary.engine_meta.targeting_range
  ordinary.engine_meta.once_per_match = false
  ordinary.engine_meta.include_caster = false
  ordinary.engine_meta.fixed_damage = false
  ordinary.aoe_rect = { width: 1, height: 1 }
  ordinary.max_range = 1
  ordinary.cast_range = 1
  const caster = makeUnit('caster', { q: 1, r: 1 }, 'A')
  const far = execute({ origin: { q: 18, r: 18 }, units: [caster], caster, skillDef: ordinary })
  assert.ok(far.triggered === false || far.out_of_range === true || far.error,
    `普通格子落点不得绕过射程: ${JSON.stringify(far)}`)
  assert.equal(far.out_of_range, true)
  const nearUnit = makeUnit('near', { q: 2, r: 1 }, 'B')
  const near = execute({ origin: { q: 2, r: 1 }, units: [caster, nearUnit], caster, skillDef: ordinary })
  assert.notEqual(near.triggered, false, `射程内普通落点应正常结算: ${JSON.stringify(near)}`)
  assert.ok(targetMap(near).has('near'))
})

test('边界落点预览 ≡ 后端执行：裁剪后的每一格都有且仅有对应命中单位', () => {
  const origin = { q: 19, r: 19 }
  const preview = cellsOf(origin, coverage)
  assert.equal(preview.length, 9, '右下角 5×5 裁剪为 3×3')
  const caster = makeUnit('caster', { q: 1, r: 1 }, 'A')
  const units = [caster, ...preview.map((c, i) => makeUnit(`edge-${i}`, c, 'B')), makeUnit('far', { q: 0, r: 0 }, 'B')]
  const result = execute({ origin, units, caster })
  assert.notEqual(result.triggered, false, JSON.stringify(result))
  assert.deepEqual([...targetMap(result).keys()].sort(), preview.map((_, i) => `edge-${i}`).sort())
})

test('自由落点无需单位目标；无单位正常返回空目标且不写 HP', () => {
  const caster = makeUnit('caster', { q: 1, r: 1 }, 'A')
  const result = execute({ origin: { q: 18, r: 2 }, units: [caster], caster })
  assert.notEqual(result.triggered, false, JSON.stringify(result))
  assert.deepEqual(result.targets, [])
  assert.equal(caster.hp, 40, '执行器不得直接改单位 HP（写回由路由负责）')
})

test('无效自由落点拒绝：越界/非整数坐标', () => {
  const caster = makeUnit('caster', { q: 1, r: 1 }, 'A')
  for (const origin of [{ q: -1, r: 2 }, { q: 20, r: 2 }, { q: 2, r: 20 }, { q: 1.5, r: 2 }, { q: 2, r: NaN }]) {
    const result = execute({ origin, units: [caster], caster })
    assert.ok(result.triggered === false || result.error || result.success === false, `${JSON.stringify(origin)} 必须拒绝`)
    assert.deepEqual(result.targets ?? [], [])
  }
})

test('固定 5 伤敏感度负例：仅把 base_damage 改成 7，真实执行结果必须变成 7', () => {
  const origin = { q: 9, r: 9 }
  const caster = makeUnit('caster', { q: 0, r: 0 }, 'A')
  const unit = makeUnit('victim', origin, 'B', { mobility: 50, armor: 50, size: 'xl' })
  const baseline = execute({ origin, units: [caster, unit], caster, context: {
    terrainMap: { '9,9': 'forest' }, isWeaponAttack: true, weaponMobility: 20,
  } })
  assert.equal(targetMap(baseline).get('victim').finalDamage, 5)
  const changedDef = { ...clone(coverage), base_damage: 7 }
  const changed = execute({ origin, units: [caster, unit], caster, skillDef: changedDef })
  assert.equal(targetMap(changed).get('victim').finalDamage, 7, '固定伤害必须消费配置而非恒写 5')
})

test('整场一次：同 battleState 第二次拒绝；预览不得消耗次数', () => {
  const origin = { q: 9, r: 9 }
  const battleState = {}
  const beforePreview = JSON.stringify(battleState)
  cellsOf(origin, coverage)
  assert.equal(JSON.stringify(battleState), beforePreview)
  const caster = makeUnit('caster', { q: 0, r: 0 }, 'A')
  const unit = makeUnit('victim', origin, 'B')
  const first = execute({ origin, units: [caster, unit], caster, battleState })
  assert.notEqual(first.triggered, false, JSON.stringify(first))
  const strings = allStrings(battleState)
  assert.ok([...strings].some((s) => s.includes('火力覆盖')), 'battleState 必须记录已用技能')
  const hp = unit.hp
  const second = execute({ origin, units: [caster, unit], caster, battleState })
  assert.ok(second.triggered === false || second.error || second.success === false, JSON.stringify(second))
  assert.deepEqual(second.targets ?? [], [])
  assert.equal(unit.hp, hp)
})

for (const defense of ['守护', '全覆式装甲', '抗性涂层']) {
  test(`排除防御“${defense}”：本发免伤、blockedBy 记录且本场作废`, () => {
    const origin = { q: 9, r: 9 }
    const caster = makeUnit('caster', { q: 0, r: 0 }, 'A')
    const status = {
      id: defense, source: defense, label: defense, action_type: 'buff', applies_on: 'damage_taken',
      modifier: 'damage_reduction', value: 99,
      consumption: { remaining: 3, max: 3 }, remainingTurns: 3,
    }
    const equipment = defense === '全覆式装甲' ? { full_armor: true }
      : defense === '抗性涂层' ? { coating: true } : {}
    const victim = makeUnit(`victim-${defense}`, origin, 'B', {
      statusEffects: defense === '守护' ? [status] : [], equipment,
    })
    const battleState = {}
    const result = execute({ origin, units: [caster, victim], caster, battleState })
    assert.notEqual(result.triggered, false, JSON.stringify(result))
    const hit = targetMap(result).get(victim.id)
    assert.ok(hit, '被挡单位仍应出现在 targets 中以记录 blockedBy')
    assert.equal(hit.finalDamage, 0)
    assert.ok(allStrings(hit).has(defense), `blockedBy 应记录 ${defense}: ${JSON.stringify(hit)}`)
    const consumed = victim?._meta?.coverage_consumed_skills
    assert.ok(Array.isArray(consumed) && consumed.includes(defense),
      `victim._meta.coverage_consumed_skills 应记录已作废 ${defense}: ${JSON.stringify(consumed)}`)
    if (defense === '守护') {
      assert.ok(!victim.statusEffects.some((s) => s.id === defense), '守护剩余多层也必须完全移除')
      const reuse = new SkillExecutor().executeUniversalSkill('守护', victim, victim, {
        allUnits: [victim], map: BOUNDS, battleState,
      })
      assert.ok(reuse.triggered === false || reuse.error || reuse.success === false,
        `已作废守护不得再次使用: ${JSON.stringify(reuse)}`)
    } else {
      const equipmentKey = defense === '全覆式装甲' ? 'full_armor' : 'coating'
      assert.equal(victim.equipment[equipmentKey], false, `${defense} 装备必须作废`)
    }
  })
}

console.log(`\n组数 ${groups}：通过 ${passed}，失败 ${failed}，SKIP 0`)
if (failed) {
  for (const { name, error } of failures) console.error(`\n[FAIL] ${name}\n${error.message}`)
  process.exit(1)
}
console.log('全绿：生产 rect 配置、位置级三不变量、预览≡结算、固定伤害与防御/次数语义均通过')
