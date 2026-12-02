#!/usr/bin/env node
/**
 * 前端镜像防漂移校验（Phase 7.⑤ 收尾项）
 * ------------------------------------------------------------------
 * 前端有两个"真相源镜像"文件，历史上靠注释 + 口头约束保持与后端一致，
 * 曾多次出现"改了后端忘了前端 / 反之"的静默漂移。本脚本在 build 与 CI
 * 阶段强制比对，任一边改了另一边没改 → 非零退出，阻断部署。
 *
 * 校验的三组镜像：
 *  1. 体型配置：backend-gateway/src/unitSize.ts  ←→  frontend/src/utils/unitSize.js
 *     （SIZE_ORDER / *_FACTOR / SIZE_SEVEN_BOX / SIZE_LABELS 常量块）
 *  2. 射程基准：shared-kernel/src/hexMath.ts     ←→  frontend/src/utils/hexUtils.js
 *     （DEFAULT_RANGE_BY_CATEGORY / DEFAULT_MIN_RANGE_BY_CATEGORY）
 *  3. 等距基准：shared-kernel 无副本，但 hexUtils.ISO_DEFAULTS 属前端唯一真相，
 *     这里仅做结构性 sanity（字段齐全，不跨端比对）。
 *  4. ★ 2026-12-03 新增「散落射程表数值正确性」扫描：
 *     历史上射程基准表在 8 处出现（1 权威 + 1 镜像 + 6 处组件/路由内的硬编码副本），
 *     而本脚本原先只校验前 2 处，导致 NewBattleView / NewTestRangeView 里的
 *     `ranged: 6` 长期无人发现（缺陷 B9：远程权威值一直是 3）。
 *     该段不要求消灭副本，只强制**任何本地射程表不得与权威值冲突**，
 *     并拒绝非法分类键（support / special 不是合法类型）。
 *     ★ S1 / C 代理已把 gateway 的本地表改为 import DEFAULT_RANGE_BY_CATEGORY：
 *       import 形态不是「具名本地射程表」，不会被下面的 NEEDLE 匹配，故第 4 段
 *       不会因清理而误报（已实跑确认）。「值冲突阻断构建」与「告警不改成通过」
 *       两条规则均保持不变。
 *
 * 解析策略：用轻量正则从 TS/JS 源里抽取具名 const 对象，做 JSON 深比较。
 * 不依赖任何第三方包，纯 Node 内置。
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..', '..') // mecha-universe-engine/

let failures = 0
const log = (m) => process.stdout.write(m + '\n')

/**
 * 从源码抽取具名导出的常量值（支持对象 {…} 或数组 […] 字面量）。
 * 兼容 `export const X = {…}` / `const X = {…}` / 带 TS 类型注解
 * `export const X: Record<…> = {…}` / `const X = [...] as const`。
 */
function extractConst(src, name) {
  // 1. 定位 `const NAME [可选类型注解] =` 的结尾位置
  const head = new RegExp(
    `(?:export\\s+const|const)\\s+${name}\\s*(?::\\s*[^=]+?)?=\\s*`,
    'm',
  )
  const hm = head.exec(src)
  if (!hm) return undefined
  let i = hm.index + hm[0].length
  // 跳过值前的空白
  while (i < src.length && /\s/.test(src[i])) i++
  const open = src[i]
  if (open !== '{' && open !== '[') return undefined
  const close = open === '{' ? '}' : ']'
  // 2. 从 open 起做括号平衡扫描，截取到匹配的右括号（支持嵌套）
  let depth = 0
  let j = i
  for (; j < src.length; j++) {
    const c = src[j]
    if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) {
        j++ // 包含右括号
        break
      }
    }
  }
  const literal = src.slice(i, j)
  try {
    // eslint-disable-next-line no-new-func
    return Function(`"use strict"; return (${literal})`)()
  } catch (e) {
    throw new Error(`无法解析常量 ${name}: ${e.message}`)
  }
}

// 别名，保持调用点语义清晰
const extractObject = extractConst

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function read(p) {
  const abs = resolve(ROOT, p)
  if (!existsSync(abs)) {
    throw new Error(`文件不存在: ${abs}`)
  }
  return readFileSync(abs, 'utf8')
}

function checkPair(label, srcA, nameA, srcB, nameB) {
  const a = extractObject(srcA, nameA)
  const b = extractObject(srcB, nameB)
  if (a === undefined) {
    log(`  ✗ [${label}] 真相源缺失导出 ${nameA}`)
    failures++
    return
  }
  if (b === undefined) {
    log(`  ✗ [${label}] 前端镜像缺失导出 ${nameB}`)
    failures++
    return
  }
  if (deepEqual(a, b)) {
    log(`  ✓ [${label}] ${nameA} ≡ ${nameB}`)
  } else {
    log(`  ✗ [${label}] 漂移! ${nameA} != ${nameB}`)
    log(`     真相源: ${JSON.stringify(a)}`)
    log(`     前端镜像: ${JSON.stringify(b)}`)
    failures++
  }
}

log('── 前端镜像防漂移校验 (Phase 7.⑤) ──')

// 1. 体型配置：gateway 源 ↔ 前端镜像
try {
  const gwSrc = read('backend-gateway/src/unitSize.ts')
  const feSrc = read('frontend/src/utils/unitSize.js')
  const order = extractObject(gwSrc, 'SIZE_ORDER')
  const feOrder = extractObject(feSrc, 'SIZE_ORDER')
  // SIZE_ORDER 在 TS 里是数组（带 as const），JS 里是数组，直接比
  const orderOk = JSON.stringify(order) === JSON.stringify(feOrder)
  log(`  ${orderOk ? '✓' : '✗'} [体型] SIZE_ORDER ≡ (${JSON.stringify(order)})`)
  if (!orderOk) failures++

  for (const name of [
    'SIZE_RENDER_SCALE',
    'SIZE_HP_FACTOR',
    'SIZE_MOB_FACTOR',
    'SIZE_HIT_FACTOR',
    'SIZE_SEVEN_BOX',
    'SIZE_LABELS',
  ]) {
    checkPair(`体型.${name}`, gwSrc, name, feSrc, name)
  }
} catch (e) {
  log(`  ✗ [体型] 校验异常: ${e.message}`)
  failures++
}

// 2. 射程基准：shared-kernel ↔ 前端镜像
try {
  const skSrc = read('shared-kernel/src/hexMath.ts')
  const feSrc = read('frontend/src/utils/hexUtils.js')
  checkPair('射程.DEFAULT_RANGE_BY_CATEGORY', skSrc, 'DEFAULT_RANGE_BY_CATEGORY', feSrc, 'DEFAULT_RANGE_BY_CATEGORY')
  checkPair('射程.DEFAULT_MIN_RANGE_BY_CATEGORY', skSrc, 'DEFAULT_MIN_RANGE_BY_CATEGORY', feSrc, 'DEFAULT_MIN_RANGE_BY_CATEGORY')
} catch (e) {
  log(`  ✗ [射程] 校验异常: ${e.message}`)
  failures++
}

// 3. 等距基准：结构性 sanity（前端唯一真相，字段齐全即可）
try {
  const feSrc = read('frontend/src/utils/hexUtils.js')
  const iso = extractObject(feSrc, 'ISO_DEFAULTS')
  const need = ['shearX', 'shearY', 'scaleX', 'scaleY', 'rotation']
  const missing = need.filter((k) => !(k in iso))
  if (missing.length === 0) {
    log(`  ✓ [等距] ISO_DEFAULTS 字段齐全 (${need.join('/')})`)
  } else {
    log(`  ✗ [等距] ISO_DEFAULTS 缺失字段: ${missing.join(', ')}`)
    failures++
  }
} catch (e) {
  log(`  ✗ [等距] 校验异常: ${e.message}`)
  failures++
}

// 4. ★ 散落射程表：数值必须与权威一致（防 B9 复发）
try {
  const skSrc = read('shared-kernel/src/hexMath.ts')
  const AUTHORITY = extractObject(skSrc, 'DEFAULT_RANGE_BY_CATEGORY') || { melee: 1, ranged: 3, auto: 0 }
  const LEGAL_KEYS = new Set(['melee', 'ranged', 'auto', 'automation'])
  // 权威与已受 §2 约束的镜像无需重复扫描
  const SKIP = new Set([
    'shared-kernel/src/hexMath.ts',
    'frontend/src/utils/hexUtils.js',
  ])
  const SCAN_DIRS = ['frontend/src', 'backend-gateway/src', 'services']
  const SCAN_EXT = /\.(js|mjs|cjs|ts|vue)$/
  // 只认「具名变量声明」形态的射程表：`const NAME[: Type] = { melee: N, ranged: N, ... }`。
  // 内联对象字面量（如测试里的 `{ attacker: { melee: 8, ranged: 5 } }` 单位属性）不算射程表，
  // 否则会把「单位攻击力属性」误判为射程基准（已实测出现的误报）。
  const NEEDLE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+?)?=\s*\{\s*melee\s*:\s*(-?\d+)\s*,\s*ranged\s*:\s*(-?\d+)([^}]*)\}/g

  const walk = (relDir, out) => {
    const abs = resolve(ROOT, relDir)
    if (!existsSync(abs)) return
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name.startsWith('.')) continue
      const rel = relDir + '/' + ent.name
      if (ent.isDirectory()) walk(rel, out)
      else if (SCAN_EXT.test(ent.name)) out.push(rel)
    }
  }
  const files = []
  for (const d of SCAN_DIRS) walk(d, files)

  let scanned = 0
  let importRefs = 0 // 只读统计：已改为 import 真相源的文件数（确证清理后不误报）
  const drift = []
  const warns = []
  for (const rel of files) {
    if (SKIP.has(rel)) continue
    const src = read(rel)
    // import 形态不是「具名本地射程表」，不参与数值扫描，也不产生告警/阻断
    if (/import\s*\{[^}]*DEFAULT_RANGE_BY_CATEGORY[^}]*\}/s.test(src)) importRefs++
    NEEDLE.lastIndex = 0
    let m
    while ((m = NEEDLE.exec(src))) {
      scanned++
      const name = m[1]
      const melee = Number(m[2])
      const ranged = Number(m[3])
      const tail = m[4] || ''
      const line = src.slice(0, m.index).split('\n').length
      if (melee !== AUTHORITY.melee || ranged !== AUTHORITY.ranged) {
        drift.push(
          `  ✗ [射程散落表] ${rel}:${line} ${name} 与权威冲突 ` +
          `melee=${melee}/ranged=${ranged}，权威 melee=${AUTHORITY.melee}/ranged=${AUTHORITY.ranged}`,
        )
        continue
      }
      // 非法分类键：support / special 不是合法射程类型（见 hexMath.ts 注释）。
      // 历史背景：曾存在于 backend-gateway 的旧 cast_range 兼容表（带 `?? 3` 兜底），S1 第一波
      // gateway 侧已收敛为独立 LEGACY_CATEGORY_RANGE = { support:3, special:1 }（不含
      // melee/ranged/auto，故不再被本段 NEEDLE 命中，非法键告警归零）。
      // 此处保留为防复发网：一旦有人重新引入带非法键的具名射程表，即刻告警但不阻断，
      // 避免误伤仍需平移的历史迁移数值。
      const extra = [...tail.matchAll(/\b([a-z_]+)\s*:/g)]
        .map((x) => x[1])
        .filter((k) => !LEGAL_KEYS.has(k))
      if (extra.length) {
        warns.push(
          `  ⚠ [射程散落表] ${rel}:${line} ${name} 含非法分类键 ${[...new Set(extra)].join('/')}` +
          `（合法仅 melee / ranged / auto；兼容兜底中，待数据层清理）`,
        )
      }
    }
  }
  // 只读确证：C 代理清理后这些文件改为 import 真相源，不会被 NEEDLE 误判为
  // 本地射程表。此行不改变 failures，也不把任何告警改成通过。
  if (importRefs) {
    log(`  ✓ [射程散落表] ${importRefs} 处已改为 import DEFAULT_RANGE_BY_CATEGORY（唯一真相源；import 形态不参与本地表数值扫描，不误报）`)
  }
  if (drift.length) {
    drift.forEach(log)
    warns.forEach(log)
    log(`     共扫描 ${scanned} 处本地射程表，${drift.length} 处数值与权威冲突，${warns.length} 处告警`)
    failures += drift.length
  } else {
    warns.forEach(log)
    log(
      `  ✓ [射程散落表] ${scanned} 处本地射程表数值均与权威一致` +
      `（melee=${AUTHORITY.melee}/ranged=${AUTHORITY.ranged}）` +
      (warns.length ? `，${warns.length} 处非阻断告警` : ''),
    )
  }
} catch (e) {
  log(`  ✗ [射程散落表] 校验异常: ${e.message}`)
  failures++
}

log('────────────────────────────────────')
if (failures > 0) {
  log(`校验失败：${failures} 处漂移/异常。请同步后端真相源与前端镜像后再构建。`)
  process.exit(1)
} else {
  log('全部镜像一致，校验通过 ✅')
  process.exit(0)
}
