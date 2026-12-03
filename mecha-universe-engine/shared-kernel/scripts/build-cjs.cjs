'use strict';
/**
 * shared-kernel CJS 产物后处理（S1 第二波接线，主代理独占）
 *
 * 背景：本包是 "type": "module"，dist/*.js 是 ESM。tsc --module commonjs
 * 先产出到 dist/cjs/，再由本脚本复制成 dist/*.cjs 供 CJS 消费者 require。
 *
 * 关键陷阱（第一波已登记）：CJS 产物里源码写的 import './hexMath.js'
 * 会被 tsc 原样编译为 require('./hexMath.js')。在 type:module 包里这会
 * 解析到 ESM 的 dist/hexMath.js，触发 ERR_REQUIRE_ESM。必须改指
 * dist/hexMath.cjs（由本脚本从 dist/cjs/hexMath.js 复制而来）。
 *
 * 本次补录 combatQuery / rulesConfig 两个模块，使 combat-service 可以按
 * require('@mecha/shared-kernel/combatQuery') 消费同一套命中格算法。
 */
const fs = require('fs');
const path = require('path');

const TARGETS = ['hexMath', 'contracts/index', 'combatQuery', 'rulesConfig'];
const cjsDir = path.resolve(__dirname, '..', 'dist', 'cjs');
const distDir = path.resolve(__dirname, '..', 'dist');

for (const name of TARGETS) {
  const src = path.join(cjsDir, name + '.js');
  if (!fs.existsSync(src)) {
    console.error('[build:cjs] 缺少 tsc 产物: ' + src);
    process.exitCode = 1;
    continue;
  }
  let code = fs.readFileSync(src, 'utf8');
  // './hexMath.js' / '../hexMath.js' → '.cjs'，避免 require ESM
  code = code.replace(/(['"])((?:\.\.?\/)+[^'"]*hexMath)\.js\1/g, '$1$2.cjs$1');
  const out = path.join(distDir, name + '.cjs');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, code);
  console.log('[build:cjs] ' + name + '.cjs');
}

fs.rmSync(cjsDir, { recursive: true, force: true });
