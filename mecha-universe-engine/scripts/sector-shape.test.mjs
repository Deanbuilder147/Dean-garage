#!/usr/bin/env node
/**
 * sector-shape.test.mjs — 扇式（sector）形状门禁（M58）
 * ==================================================================
 * 由来
 * ----
 * 《词条设计-2026-12-07》4.1 给扫射定的是「扇形 2 格」。此前落库的是 map_cannon 的
 * `right` 单组偏移 [[1,0],[2,0],[3,0]]：只有正右有范围（dir 2–6 全空集），而且
 * **offset 空间的偏移相加只对偶数行正确**——偶行向 NE 是 (+1,−1)，奇行是 (0,−1)，
 * 同一份偏移列表在奇行上指向别的方向。六向补不齐不是「没配」，是「配了也错」。
 *
 * 本批把形状换到内核 `sector`：以两条侧邻射线为基、在**轴向**空间展开，
 * 判定全程整数、与扇心所在行奇偶无关。定案见《扇式候选对比-2026-12-05》A 案
 * （开口 ±60°、边界压在格方向上、每圈 2k+1）。
 *
 * 断言（任一条都不可删）
 * --------------------
 *   [1] 格数与环分布：L=1/2/3 → 3/8/15 格，每圈 2k+1，与 A 案样张逐项对齐
 *   [2] 六向自洽：环 1 恰是「方向 d 及其两侧邻」三格（方向真的进了形状）
 *   [3] 奇偶/位置无关：扇心换行换列，轴向位移集合逐字相同
 *   [4] 位置级三不变量：扇内格全部 ≤L 距离、扇外邻格一个不漏、无一格重复
 *   [5] 方向口径 parity：前端 hexUtils.computeDirection ≡ 内核 directionBetween
 *   [6] 非法入参显式抛错（不静默回退成圆形 / 空集）
 *   [7] 敏感度：L+1 严格变大、换方向必换一套格（证明断言非恒真）
 *
 * 运行：node --test scripts/sector-shape.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

// 内核 CJS（引擎侧同款真相源）+ 前端镜像（ESM）
const K = require(resolve(ROOT, 'shared-kernel/dist/hexMath.cjs'))
const MIRROR_URL = 'file://' + resolve(ROOT, 'frontend/src/utils/hexUtils.js')
const M = await import(MIRROR_URL)

const key = (c) => `${c.q},${c.r}`
const sorted = (cells) => cells.map(key).sort()

/** offset → axial（与内核私有实现同式；本文件只用于「位移集合」比对） */
function offToAx(q, r) {
  return { q: q - (r + (r & 1)) / 2, r }
}

/** 扇心为 (cq,cr) 时，某格相对扇心的轴向位移字符串 */
function axialDisp(cq, cr, c) {
  const a = offToAx(cq, cr)
  const b = offToAx(c.q, c.r)
  return `${b.q - a.q},${b.r - a.r}`
}

// ---------------------------------------------------------------
// [1] 格数与环分布
// ---------------------------------------------------------------
test('[1] 格数与环分布：L=1/2/3 → 3/8/15，每圈 2k+1（对齐扇式候选 A 案）', () => {
  const expected = { 1: [3], 2: [3, 5], 3: [3, 5, 7] }
  for (const [L, rings] of Object.entries(expected)) {
    const cells = K.enumerateSectorCells(0, 0, Number(L), 1)
    const total = rings.reduce((a, b) => a + b, 0)
    assert.equal(cells.length, total, `L=${L} 应为 ${total} 格（每圈 ${rings.join('+')}）`)
    assert.equal(cells.length, (Number(L) + 1) ** 2 - 1, `L=${L} 应等于 (L+1)²−1`)

    const dist = new Map()
    for (const c of cells) {
      const d = K.hexDistance(0, 0, c.q, c.r)
      dist.set(d, (dist.get(d) || 0) + 1)
    }
    for (let d = 1; d <= Number(L); d++) {
      assert.equal(dist.get(d), 2 * d + 1, `L=${L} 第 ${d} 圈应为 2k+1=${2 * d + 1} 格`)
    }
    assert.equal(dist.size, Number(L), `L=${L} 不应出现第 L 圈以外的格`)
  }
})

// ---------------------------------------------------------------
// [2] 六向自洽
// ---------------------------------------------------------------
test('[2] 六向自洽：环 1 恰是「方向 d 及其两侧邻」三格', () => {
  for (let d = 1; d <= 6; d++) {
    const cells = K.enumerateSectorCells(4, 4, 2, d)
    const ring1 = cells.filter((c) => K.hexDistance(4, 4, c.q, c.r) === 1)
    assert.equal(ring1.length, 3, `dir=${d} 环 1 必须是 3 格`)

    const dirs = ring1.map((c) => K.directionBetween(4, 4, c.q, c.r)).sort((a, b) => a - b)
    const want = [((d - 2 + 6) % 6) + 1, d, (d % 6) + 1].sort((a, b) => a - b)
    assert.deepEqual(dirs, want, `dir=${d} 环 1 的方向集合应为 ${want}，实际 ${dirs}`)

    // 六个方向都不能是空集（旧 map_cannon 只有 dir=1 有范围，正是本测要拦的形态）
    assert.ok(cells.length === 8, `dir=${d} 应为 8 格，实际 ${cells.length}`)
  }
})

// ---------------------------------------------------------------
// [3] 奇偶 / 位置无关
// ---------------------------------------------------------------
test('[3] 奇偶与位置无关：扇心换行换列后轴向位移集合逐字相同', () => {
  // 用「轴向位移集合」做判据：这是坐标不变量，换行换列（奇偶变化）都必须一模一样
  for (let d = 1; d <= 6; d++) {
    const dispSets = []
    for (const r of [-4, -3, -2, -1, 0, 1, 2, 3, 4, 5]) {
      for (const q of [0, 1, 7, 13]) {
        const cells = K.enumerateSectorCells(q, r, 2, d)
        dispSets.push({ at: `(${q},${r})`, set: cells.map((c) => axialDisp(q, r, c)).sort().join('|') })
      }
    }
    const uniq = new Set(dispSets.map((x) => x.set))
    assert.equal(uniq.size, 1, `dir=${d} 扇心换位置后位移集合必须完全一致，实际出现 ${uniq.size} 种：`
      + dispSets.filter((x, i, a) => a.findIndex((y) => y.set === x.set) === i).map((x) => `${x.at}:${x.set}`).join(' / '))
  }

  // 反向自证：把扇形换成 offset 偏移相加（旧 map_cannon 的做法），奇偶必然分叉。
  // 这条证明 [3] 不是恒真——它真能抓到「用 offset 相加冒充方向」的实现。
  //
  // 必须用斜向（东北）做反证：正右 (1,0) 是 offset 与 axial 位移恰好一致的唯一方向，
  // 拿它反证会「恒不分叉」，测不出问题。东北在偶行是 (+1,-1)、奇行是 (0,-1)。
  const naive = (q, r) => {
    const base3 = [[1, -1], [2, -2], [3, -3]]
    return base3.map(([dq, dr]) => ({ q: q + dq, r: r + dr }))
  }
  const naiveEven = naive(0, 0).map((c) => axialDisp(0, 0, c)).sort().join('|')
  const naiveOdd = naive(0, 1).map((c) => axialDisp(0, 1, c)).sort().join('|')
  assert.notEqual(naiveEven, naiveOdd, 'offset 相加在奇偶行必须分叉（否则本测测不出问题）')
})

// ---------------------------------------------------------------
// [4] 位置级三不变量
// ---------------------------------------------------------------
test('[4] 位置级三不变量：扇内全 ≤L、扇外邻格零漏、无一格重复', () => {
  const L = 2
  for (let d = 1; d <= 6; d++) {
    for (const o of [{ q: 10, r: 10 }, { q: 3, r: 6 }, { q: 18, r: 19 }]) {
      const cells = K.enumerateSectorCells(o.q, o.r, L, d)
      const set = new Set(cells.map(key))
      const tag = `dir=${d} @(${o.q},${o.r})`

      // ① 无一格重复
      assert.equal(set.size, cells.length, `${tag} 不得有重复格`)
      // ② 全部落在 L 格内
      const far = cells.filter((c) => K.hexDistance(o.q, o.r, c.q, c.r) > L)
      assert.equal(far.length, 0, `${tag} 不应超出 ${L} 格：${far.map(key)}`)
      // ③ 扇心自身不算命中格
      assert.ok(!set.has(key(o)), `${tag} 扇心自身不得进命中集合`)
      // ④ 结构一致性：把每格反解成 (a,b)，必须全部落在 [0,L]² 内且不全为 0。
      //    这是「独立尺子」——内核用正向基向量展开，这里用反解，两条路互证。
      //    反解还顺带证明「扇内格 ↔ [0,L]² 系数」是一一对应的，不存在多算/少算。
      const [ , u, v ] = resolveBasis(d)
      for (const c of cells) {
        const { a, b } = solve(o, c, u, v)
        assert.ok(a >= 0 && a <= L && b >= 0 && b <= L,
          `${tag} 格 ${key(c)} 反解出 a=${a} b=${b}，应落在 [0,${L}]²`)
      }
    }
  }
})

/** 六向两条侧邻射线基（与内核 SECTOR_SIDE_* 同表；本文件独立写出以做交叉验证） */
function resolveBasis(d) {
  const U = [[1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1]]
  const V = [[0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1], [1, 0]]
  return [null, U[d - 1], V[d - 1]]
}

/** 反解：disp = a·U + b·V（行列式恒 ±1） */
function solve(origin, cell, u, v) {
  const a0 = offToAx(origin.q, origin.r)
  const b0 = offToAx(cell.q, cell.r)
  const dq = b0.q - a0.q
  const dr = b0.r - a0.r
  const det = u[0] * v[1] - u[1] * v[0]
  return {
    a: Math.round((dq * v[1] - dr * v[0]) / det),
    b: Math.round((u[0] * dr - u[1] * dq) / det),
  }
}

// ---------------------------------------------------------------
// [5] 方向口径 parity：前端镜像 ≡ 内核真相源
// ---------------------------------------------------------------
test('[5] 方向口径：前端 computeDirection ≡ 内核 directionBetween（含奇偶行）', () => {
  let n = 0
  for (let fr = 0; fr <= 4; fr++) {
    for (let fq = 0; fq <= 4; fq++) {
      for (let tr = -1; tr <= 5; tr++) {
        for (let tq = -1; tq <= 5; tq++) {
          const a = K.directionBetween(fq, fr, tq, tr)
          const b = M.computeDirection(fq, fr, tq, tr)
          assert.equal(b, a, `前端与内核方向不一致：(${fq},${fr})→(${tq},${tr}) 内核 ${a} / 前端 ${b}`)
          n++
        }
      }
    }
  }
  assert.ok(n > 1000, `覆盖样本应足够多，实际 ${n}`)
})

// ---------------------------------------------------------------
// [6] 非法入参显式抛错
// ---------------------------------------------------------------
test('[6] 非法入参显式抛错（绝不静默回退成圆形 / 空集）', () => {
  for (const bad of [0, -1, 1.5, null, undefined, NaN, '2', {}]) {
    assert.throws(() => K.enumerateSectorCells(0, 0, bad, 1), RangeError,
      `length=${String(bad)} 必须抛 RangeError（不静默通过）`)
  }
  for (const bad of [0, 7, -1, 1.5, null, undefined, 'x', {}]) {
    assert.throws(() => K.enumerateSectorCells(0, 0, 2, bad), RangeError,
      `direction=${String(bad)} 必须抛 RangeError（不静默通过）`)
  }
  // 合法但来自载荷的「数字字符串」方向必须接受（前端 aoe_dir 可能以字符串到达）
  assert.equal(K.enumerateSectorCells(0, 0, 2, '3').length, 8, '方向 "3" 应被接受')
})

// ---------------------------------------------------------------
// [7] 敏感度：断言必须能变红
// ---------------------------------------------------------------
test('[7] 敏感度：L+1 严格变大、换方向必换一套格', () => {
  for (let d = 1; d <= 6; d++) {
    const l1 = K.enumerateSectorCells(0, 0, 1, d).map(key)
    const l2 = K.enumerateSectorCells(0, 0, 2, d).map(key)
    assert.ok(l1.every((k) => l2.includes(k)), `dir=${d} L=1 必须是 L=2 的子集`)
    assert.ok(l2.length > l1.length, `dir=${d} L+1 必须严格变大`)
  }
  // 相邻方向只差一格（120° 扇之间共享一条边界射线），但集合绝不能相同
  for (let d = 1; d <= 6; d++) {
    const a = new Set(K.enumerateSectorCells(0, 0, 2, d).map(key))
    const b = new Set(K.enumerateSectorCells(0, 0, 2, (d % 6) + 1).map(key))
    const inter = [...a].filter((k) => b.has(k))
    assert.ok(inter.length < a.size, `dir=${d} 与 dir=${(d % 6) + 1} 的格集合不得相同`)
    assert.ok(inter.length > 0, `dir=${d} 与 dir=${(d % 6) + 1} 应共享边界射线（至少 1 格）`)
  }
})
