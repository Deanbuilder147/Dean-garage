<template>
  <div class="rbe" :class="{ fork: hasRoll }">
    <!-- 分叉节点头 -->
    <div class="rbe-head">
      <span class="rbe-fork" title="此段会分叉：一次掷骰 → 多种不同结果">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M5 12 H12 M12 12 L19 5 M12 12 L19 12 M12 12 L19 19" />
        </svg>
        分叉节点
      </span>
      <span class="rbe-badge">分叉 ×{{ segments.length }}</span>
      <label class="rbe-aon" title="掷骰未落入任何分支则整词条 0 效果">
        <input type="checkbox" :checked="allOrNothing"
          @change="$emit('set-flag', { key: 'all_or_nothing', val: $event.target.checked })" />
        全失效
      </label>
      <button class="rbe-add" @click="$emit('add-branch')" title="新增一个分支">＋ 分支</button>
    </div>

    <p v-if="!hasRoll" class="rbe-hint">先添加 ROLL 原子（如 C2 单数值二分）定义骰面，再编辑各结果分支的原子与数值。</p>

    <!-- 叉枝树 -->
    <div class="rbe-tree">
      <div
        v-for="(b, i) in segments" :key="i"
        class="prong" :class="{ miss: b.miss, hit: isHit(i) }"
        :style="{ '--pc': b.color || BRANCH_PALETTE[i % BRANCH_PALETTE.length] }"
      >
        <span class="node"></span>

        <div class="prong-top">
          <div class="pts">
            <button
              v-for="f in faces" :key="f" class="die" :class="{ on: b.points.includes(f) }"
              @click="$emit('update-branch', { index: i, patch: { points: togglePoint(b.points, f) } })"
            >{{ DIE[f] }}</button>
            <span class="pts-tip">点选骰面（可多选区间）</span>
          </div>
          <label class="miss-chk" title="此分支 = 未命中 → 整词条 0 效果">
            <input type="checkbox" :checked="b.miss"
              @change="$emit('update-branch', { index: i, patch: { miss: $event.target.checked } })" />
            未命中·全失效
          </label>
          <button class="prong-del" @click="$emit('remove-branch', i)" title="删除分支">✕</button>
        </div>

        <!-- 分支内原子（完整原子 + 数值） -->
        <div class="br-atoms" v-if="!b.miss">
          <div v-for="(a, ai) in (b.atoms || [])" :key="a._uid" class="br-atom">
            <div class="ba-head">
              <span class="ba-label" @click="toggleExp(i, ai)">[{{ a.grp }}] {{ a.label }}</span>
              <button class="ba-gear" @click="toggleExp(i, ai)">{{ expKey(i, ai) ? '▾' : '⚙' }}</button>
              <button class="ba-del" @click="$emit('remove-atom', { bi: i, ai })" title="删除原子">✕</button>
            </div>
            <div v-if="expKey(i, ai)" class="ba-pop">
              <div v-if="!a.fields.length" class="ba-nofield">（无参数）</div>
              <div v-for="f in a.fields" :key="f.key" class="ba-field">
                <label :title="f.key">{{ f.fixed ? '🔒' : '' }}{{ f.label }}</label>
                <select v-if="f.type === 'select'" :value="a.values[f.key]" :disabled="f.fixed"
                  @change="$emit('update-atom-value', { bi: i, ai, key: f.key, val: $event.target.value })">
                  <option v-for="o in f.options" :key="optVal(o)" :value="optVal(o)">{{ optLabel(o) }}</option>
                </select>
                <input v-else-if="f.type === 'bool'" type="checkbox" :checked="!!a.values[f.key]" :disabled="f.fixed"
                  @change="$emit('update-atom-value', { bi: i, ai, key: f.key, val: $event.target.checked })" />
                <input v-else-if="f.type === 'number'" type="number" :value="a.values[f.key]" :disabled="f.fixed"
                  :class="{ bad: isBad(a, f) }"
                  @input="$emit('update-atom-value', { bi: i, ai, key: f.key, val: Number($event.target.value) })" />
                <input v-else type="text" :value="a.values[f.key]" :disabled="f.fixed"
                  @input="$emit('update-atom-value', { bi: i, ai, key: f.key, val: $event.target.value })" />
              </div>
            </div>
          </div>
          <p v-if="!(b.atoms || []).length" class="br-empty">分支内无原子 · 点「＋ 原子」</p>

          <!-- 添加原子浮层 -->
          <div class="br-addwrap">
            <button class="eff-add" @click="openAdd(i)">＋ 原子</button>
            <div v-if="openAddIdx === i" class="br-pop">
              <input class="br-popsearch" v-model="addKw" placeholder="搜索原子…" />
              <div class="br-poptitle">→ 分支效果原子（{{ filteredAtoms.length }}）</div>
              <div class="br-poplist">
                <button v-for="d in filteredAtoms" :key="d.key" class="br-popchip" @click="pick(d, i)">
                  <span class="br-lane" :style="{ background: laneColorOf(d) }"></span>[{{ d.grp }}] {{ d.label }}
                </button>
                <p v-if="!filteredAtoms.length" class="br-empty">无匹配</p>
              </div>
            </div>
          </div>
        </div>

        <div class="prong-preview">{{ branchText(b) }}</div>
      </div>
      <p v-if="!segments.length" class="rbe-empty">尚无分支 · 点「＋ 分支」</p>
    </div>

    <!-- 掷骰模拟 -->
    <div class="rbe-sim">
      <button @click="simulate">⚄ 掷骰模拟（d{{ sides }}）</button>
      <span v-if="simOut" class="rbe-simout">{{ simOut }}</span>
    </div>

    <div v-if="openAddIdx >= 0" class="rbe-overlay" @click="openAddIdx = -1"></div>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue'
import { ALL_ATOMS } from '../../battle/glossary/atomGroups.js'
import { phaseOfEffect } from '../../battle/glossary/laneSkeleton.js'

const props = defineProps({
  segments: { type: Array, default: () => [] },
  sides: { type: Number, default: 6 },
  allOrNothing: { type: Boolean, default: false },
  hasRoll: { type: Boolean, default: false }
})
const emit = defineEmits([
  'add-branch', 'remove-branch', 'update-branch', 'set-flag',
  'add-atom', 'remove-atom', 'update-atom-value'
])

const BRANCH_PALETTE = ['#ff5d73', '#ffb000', '#37e0a0', '#36c5f0', '#c792ff', '#ff8a3d']
const PHASE_COLORS = { WHEN: '#ffb000', IF: '#36c5f0', ROLL: '#a06bff', DO: '#37e0a0', AFTER: '#ff7eb0', COST: '#ff6b4a' }
const DIE = { 1: '⚀', 2: '⚁', 3: '⚂', 4: '⚃', 5: '⚄', 6: '⚅' }
const faces = Array.from({ length: Math.max(2, props.sides || 6) }, (_, i) => i + 1)

// 分支效果原子：排除 WHEN/IF（那是 gates，不是效果）
const effectAtoms = ALL_ATOMS.filter(a => {
  const p = phaseOfEffect(a.effectType, a.grp)
  return p !== 'WHEN' && p !== 'IF'
})
const addKw = ref('')
const openAddIdx = ref(-1)
const expanded = ref('')
const simRoll = ref(-1)

function laneColorOf(d) { return PHASE_COLORS[phaseOfEffect(d.effectType, d.grp)] || '#888' }
const filteredAtoms = computed(() => {
  const k = addKw.value.trim().toLowerCase()
  if (!k) return effectAtoms
  return effectAtoms.filter(a => a.label.toLowerCase().includes(k) || a.key.toLowerCase().includes(k) || a.effectType.toLowerCase().includes(k))
})
function optVal(o) { return typeof o === 'object' && o ? o.value : o }
function optLabel(o) { return typeof o === 'object' && o ? o.label : o }
function isBad(a, f) {
  if (f.type !== 'number') return false
  const v = Number(a.values[f.key])
  return !isNaN(v) && v < 0
}
function expKey(i, ai) { return expanded.value === `${i}:${ai}` }
function toggleExp(i, ai) { expanded.value = expKey(i, ai) ? '' : `${i}:${ai}` }
function openAdd(i) { openAddIdx.value = (openAddIdx.value === i) ? -1 : i; addKw.value = '' }
function pick(def, i) { openAddIdx.value = -1; expanded.value = ''; addKw.value = ''; emit('add-atom', { bi: i, def }) }

function isHit(i) {
  const b = props.segments[i]
  if (!b || simRoll.value < 1) return false
  if (b.miss) return props.allOrNothing && noHitRoll()
  return b.points.includes(simRoll.value)
}
function noHitRoll() {
  return !props.segments.some(b => !b.miss && b.points.includes(simRoll.value))
}
function simulate() { simRoll.value = 1 + Math.floor(Math.random() * (props.sides || 6)) }

function togglePoint(points, f) {
  const arr = points.slice()
  const i = arr.indexOf(f)
  if (i >= 0) arr.splice(i, 1)
  else arr.push(f)
  return arr.sort((a, b) => a - b)
}
function atomText(a) {
  const v = a.values || {}
  const p = (f) => v[f]
  if (!a.effectType) return ''
  switch (a.effectType) {
    case 'direct_damage': case 'damage': return `造成 ${p('flat_value') ?? p('value')} 伤害`
    case 'damage_bonus_dice': return `数值参与运算（${p('bind_to') || '伤害'}）`
    case 'repair': return `治疗 ${p('amount') ?? p('value')}`
    case 'apply_status': return `施加状态 ${p('status') || p('status_id') || '?'}`
    case 'mobility_mod': return `机动 ${p('value') >= 0 ? '+' : ''}${p('value')}`
    case 'accuracy_mod': return `命中 ${p('value') >= 0 ? '+' : ''}${p('value')}`
    case 'shield': return `护盾 ${p('value')}`
    case 'displace': return `位移 ${p('mode')} ${p('distance')} 格`
    default: {
      const parts = (a.fields || []).filter(f => !f.fixed).slice(0, 2).map(f => `${f.label}=${v[f.key]}`)
      return parts.length ? `${a.label}（${parts.join('，')}）` : a.label
    }
  }
}
function condText(b) {
  if (b.miss) return '未命中·全失效'
  if (!b.points || !b.points.length) return '（未选骰面）'
  return b.points.map(p => DIE[p]).join('')
}
function branchText(b) {
  if (b.miss) return '⚀ 未命中 → 整词条 0 效果'
  const atoms = b.atoms || []
  if (!atoms.length) return `${condText(b)} →（无效果原子）`
  return `${condText(b)} → ${atoms.map(atomText).filter(Boolean).join('；')}`
}
</script>

<style scoped>
.rbe { margin-top: 8px; border-radius: 11px; padding: 9px 10px 11px; }
.rbe.fork {
  border: 1px solid #a06bff;
  background:
    linear-gradient(180deg, rgba(160, 107, 255, .10) 0%, rgba(160, 107, 255, .02) 42%, rgba(160, 107, 255, 0) 72%),
    rgba(255, 255, 255, .02);
  box-shadow: 0 0 0 1px rgba(160, 107, 255, .20), inset 0 -20px 22px -22px rgba(160, 107, 255, .55);
}
.rbe-head { display: flex; align-items: center; gap: 8px; }
.rbe-fork { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 800; color: #d9c2ff; }
.rbe-fork svg { width: 13px; height: 13px; }
.rbe-badge { font-size: 10px; color: #d9c2ff; background: rgba(160, 107, 255, .18);
  border: 1px solid rgba(160, 107, 255, .5); border-radius: 9px; padding: 1px 8px; font-weight: 700; }
.rbe-aon { font-size: 10px; color: #9fb0c4; display: inline-flex; align-items: center; gap: 4px; margin-left: auto; }
.rbe-aon input { accent-color: #a06bff; }
.rbe-add { background: rgba(160, 107, 255, .16); border: 1px solid rgba(160, 107, 255, .5);
  color: #e7dbff; border-radius: 7px; width: 26px; height: 24px; font-size: 15px; cursor: pointer; line-height: 1; flex: none; }
.rbe-add:hover { background: rgba(160, 107, 255, .3); }
.rbe-hint { font-size: 10px; color: #7fa8c8; margin: 7px 2px 0; }

.rbe-tree { position: relative; margin: 9px 0 2px 14px; padding-left: 14px; border-left: 2px solid rgba(160, 107, 255, .45); }
.prong { position: relative; margin: 9px 0; border-radius: 9px; padding: 7px 9px;
  background: rgba(10, 18, 28, .55); border: 1px solid rgba(255, 255, 255, .08); transition: .18s; }
.prong::before { content: ''; position: absolute; left: -14px; top: 18px; width: 14px; height: 2px; background: rgba(160, 107, 255, .45); }
.prong .node { position: absolute; left: -20px; top: 13px; width: 11px; height: 11px; border-radius: 50%; background: var(--pc); box-shadow: 0 0 8px var(--pc); }
.prong.hit { border-color: var(--pc); box-shadow: 0 0 0 1px var(--pc), 0 0 18px -4px var(--pc); }
.prong.miss { opacity: .72; filter: grayscale(.4); }
.prong.miss .prong-preview { text-decoration: line-through; }

.prong-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pts { display: flex; align-items: center; gap: 3px; }
.die { width: 24px; height: 24px; font-size: 15px; border-radius: 6px; cursor: pointer; line-height: 1;
  background: rgba(255, 255, 255, .05); border: 1px solid #2b3a4a; color: #9fb0c4; transition: .12s; }
.die.on { background: color-mix(in srgb, var(--pc) 22%, transparent); border-color: var(--pc); color: #fff; }
.pts-tip { font-size: 9px; color: #7fa8c8; margin-left: 3px; }
.miss-chk { font-size: 9.5px; color: #9fb0c4; display: inline-flex; align-items: center; gap: 3px; }
.miss-chk input { accent-color: #6b7a8f; }
.prong-del { margin-left: auto; background: none; border: none; color: #ff8a80; cursor: pointer; font-size: 12px; }

.br-atoms { margin-top: 7px; display: flex; flex-direction: column; gap: 5px; }
.br-atom { background: #0e1824; border: 1px solid #2b3a4a; border-left: 3px solid var(--pc); border-radius: 7px; padding: 5px 8px; }
.ba-head { display: flex; align-items: center; gap: 6px; }
.ba-label { color: var(--gold-2, #ffd597); font-weight: 700; font-size: 10.5px; cursor: pointer; flex: 1; }
.ba-gear { background: none; border: none; color: #9fb0c4; cursor: pointer; font-size: 12px; }
.ba-del { background: none; border: none; color: #ff8a80; cursor: pointer; font-size: 11px; }
.ba-pop { margin-top: 6px; background: rgba(255, 176, 0, .05); border: 1px solid rgba(255, 176, 0, .28); border-radius: 8px; padding: 7px 8px; }
.ba-nofield { font-size: 10px; color: #6b7a8f; }
.ba-field { display: flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 10.5px; }
.ba-field label { color: #9fb0c4; flex: 1; }
.ba-field select, .ba-field input[type=text], .ba-field input[type=number] {
  background: #0f131c; color: #c1e8ff; border: 1px solid rgba(255, 176, 0, .25); border-radius: 4px;
  padding: 2px 4px; font-size: 10px; max-width: 150px; }
.ba-field input[type=checkbox] { accent-color: #a06bff; }
.ba-field input.bad { border-color: #ff3b7c; }
.br-empty { font-size: 9.5px; color: #6b7a8f; font-style: italic; margin: 2px 2px 0; }

.br-addwrap { position: relative; margin-top: 6px; }
.eff-add { background: rgba(255, 255, 255, .05); border: 1px dashed #2b3a4a; color: #cfe6ff;
  border-radius: 6px; padding: 2px 9px; font-size: 10px; cursor: pointer; }
.eff-add:hover { border-color: var(--pc); }
.br-pop { position: absolute; top: 30px; left: 0; z-index: 60; width: 240px; max-height: 300px; overflow: auto;
  background: #0e1824; border: 1px solid rgba(160, 107, 255, .5); border-radius: 10px; padding: 8px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, .5); }
.br-popsearch { width: 100%; background: #0f131c; border: 1px solid rgba(160, 107, 255, .3); color: #cfe6ff;
  border-radius: 6px; padding: 4px 7px; font-size: 11px; margin-bottom: 6px; }
.br-poptitle { font-size: 10px; color: #d9c2ff; margin-bottom: 5px; }
.br-poplist { display: flex; flex-direction: column; gap: 4px; }
.br-popchip { display: block; width: 100%; text-align: left; font-size: 10.5px; padding: 4px 7px; border-radius: 6px;
  cursor: pointer; border: 1px solid #2b3a4a; background: #0e1824; color: #cfe6ff; }
.br-popchip:hover { border-color: #a06bff; background: rgba(160, 107, 255, .16); }
.br-lane { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 5px; vertical-align: middle; }

.prong-preview { font-size: 10px; color: #9fb0c4; margin-top: 6px; line-height: 1.5; }
.rbe-empty { font-size: 9.5px; color: #6b7a8f; font-style: italic; margin: 4px 2px 0; }

.rbe-sim { margin-top: 8px; display: flex; align-items: center; gap: 8px; }
.rbe-sim button { background: rgba(160, 107, 255, .14); border: 1px solid rgba(160, 107, 255, .5);
  color: #e7dbff; border-radius: 8px; padding: 5px 12px; font-size: 11px; cursor: pointer; }
.rbe-sim button:hover { background: rgba(160, 107, 255, .28); }
.rbe-simout { font-size: 10.5px; color: #5ad0ff; }
.rbe-overlay { position: fixed; inset: 0; z-index: 50; }
</style>
