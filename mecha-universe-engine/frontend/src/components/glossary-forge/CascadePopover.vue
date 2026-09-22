<template>
  <div class="casc-root" ref="root">
    <div v-for="(lv, i) in stack" :key="i"
         class="casc-pop"
         :class="{ purple: lv.color === '#a06bff', cyan: lv.color === '#CDF9F8' }"
         :style="popStyle(i)">
      <h4>
        <span class="dot" :style="{ background: lv.color }"></span>
        {{ lv.title }}
        <button class="x" @click.stop="close">✕</button>
      </h4>

      <!-- L1/L2 列表（分组 / 原子） -->
      <div v-if="lv.type === 'list'" class="casc-list">
        <div v-for="it in lv.items" :key="it.key"
             class="casc-item"
             :class="{ range: it.hint }"
             @click.stop="choose(i, it)"
             @mouseenter="hover = it.hint ? it : null"
             @mouseleave="hover = null">
          <span class="casc-label">{{ it.label }}</span>
          <span v-if="it.hint" class="casc-brush">🖌</span>
          <div v-if="it.hint && hover === it" class="casc-tip">{{ it.hint }}</div>
        </div>
        <p v-if="!lv.items.length" class="casc-mini">（该分组暂无可用原子）</p>
      </div>

      <!-- L3 字段表单 -->
      <div v-else class="casc-fields">
        <div v-for="f in lv.fields" :key="f.key" class="casc-field">
          <label>
            {{ f.label }}
            <span v-if="f.rangeField" class="casc-brush" title="射程/范围字段，可用画布编辑">🖌</span>
            <span v-if="f.fixed" class="casc-fixed">锁定</span>
          </label>

          <RangeCanvas v-if="f.rangeField" mode="radius" :max="9"
                       :model-value="formValues[f.key]"
                       @update:model-value="v => formValues[f.key] = v" />

          <select v-else-if="f.type === 'select'" v-model="formValues[f.key]" :disabled="!!f.fixed">
            <option v-for="o in normOptions(f)" :key="String(o.value)" :value="o.value">{{ o.label }}</option>
          </select>
          <select v-else-if="f.type === 'bool'" v-model="formValues[f.key]">
            <option :value="true">是</option>
            <option :value="false">否</option>
          </select>
          <textarea v-else-if="f.type === 'json'" v-model="formValues[f.key]" rows="2"></textarea>
          <input v-else-if="f.type === 'number'" type="number" v-model.number="formValues[f.key]" />
          <input v-else type="text" v-model="formValues[f.key]" />

          <span v-if="f.rangeField" class="casc-tip">点网格设 {{ f.label }}（射程/范围画布编辑）</span>
        </div>
        <div class="casc-actions">
          <button @click.stop="save">保存</button>
          <button v-if="mode === 'edit'" class="del" @click.stop="del">删除</button>
          <button v-if="stack.length > 1" @click.stop="back">返回</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import RangeCanvas from './RangeCanvas.vue'

const props = defineProps({ config: { type: Object, required: true } })
const emit = defineEmits(['save', 'close'])

const root = ref(null)
const hover = ref(null)
const stack = ref([])
const formValues = ref({})

const mode = computed(() => props.config.mode)
const phase = computed(() => props.config.phase)
const color = computed(() => props.config.color || '#ffb000')
const base = ref({ left: 40, top: 40 })

function normOptions(f) {
  return (f.options || []).map(o =>
    (o && typeof o === 'object') ? { value: o.value, label: o.label } : { value: o, label: o })
}
function fieldLevel(def) {
  return { type: 'fields', title: `${def.label} · 参数`, color: color.value, fields: def.fields, atomDef: def }
}
function atomList(title, items) {
  return { type: 'list', kind: 'atom', title, color: color.value, items }
}

function buildStack() {
  const c = props.config
  const s = []
  if (c.groups && c.groups.length) {
    s.push({ type: 'list', kind: 'group', title: `${phase.value} · 选择分组`, color: color.value,
             items: c.groups.map(g => ({ key: g.key, label: g.label })) })
  }
  if (mode.value === 'edit' && c.current) {
    const def = c.current.atomDef
    const init = {}
    def.fields.forEach(f => { init[f.key] = (c.current.values && c.current.values[f.key] !== undefined) ? c.current.values[f.key] : f.default })
    formValues.value = init
    s.push(atomList(`${phase.value} · 切换原子`, c.atoms || []))
    s.push(fieldLevel(def))
  } else if (!c.groups) {
    s.push(atomList(`${phase.value} · 选择原子`, c.atoms || []))
  }
  stack.value = s
}

function openFields(atomDef) {
  const init = {}
  atomDef.fields.forEach(f => { init[f.key] = f.default })
  formValues.value = init
  stack.value.push(fieldLevel(atomDef))
}

function choose(i, it) {
  const lv = stack.value[i]
  if (!lv || lv.type !== 'list') return
  if (lv.kind === 'group') {
    const items = props.config.atomsByGroup?.[it.key] || []
    stack.value.push(atomList(`${it.label} · 原子`, items))
  } else {
    openFields(it)
  }
}

function back() { if (stack.value.length > 1) stack.value.pop() }

function save() {
  const lv = stack.value[stack.value.length - 1]
  if (!lv || lv.type !== 'fields') return
  emit('save', {
    mode: mode.value, phase: phase.value, index: props.config.index,
    atomDef: lv.atomDef, values: { ...formValues.value }
  })
}
function del() {
  emit('save', { mode: 'edit', phase: phase.value, index: props.config.index, delete: true })
}
function close() { emit('close') }

function computeBase() {
  const wrap = root.value?.closest('.hb-board-wrap') || root.value?.parentElement
  const el = document.querySelector(`[data-id="${CSS.escape(props.config.anchorId)}"]`)
  if (!el || !wrap) return
  const a = el.getBoundingClientRect(), w = wrap.getBoundingClientRect()
  base.value = { left: a.left - w.left, top: a.top - w.top + 20 }
}
function popStyle(i) {
  const wrap = root.value?.closest('.hb-board-wrap')
  const maxLeft = (wrap ? wrap.clientWidth : 800) - 252
  const left = Math.max(8, Math.min(base.value.left + i * 250, maxLeft))
  return { left: left + 'px', top: base.value.top + 'px' }
}

function onKey(e) { if (e.key === 'Escape') close() }
function onDocClick(e) { if (root.value && !root.value.contains(e.target)) close() }

onMounted(() => {
  buildStack()
  computeBase()
  document.addEventListener('keydown', onKey)
  // 延迟绑定，避免本次点击立即触发 outside-click 关闭
  setTimeout(() => document.addEventListener('click', onDocClick), 0)
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('click', onDocClick)
})
</script>

<style scoped>
.casc-root { position:absolute; inset:0; pointer-events:none; z-index:80; }
.casc-pop { position:absolute; width:240px; background:#0e1824; border:1px solid rgba(255,176,0,.55);
  border-radius:12px; padding:10px; box-shadow:0 14px 36px rgba(0,0,0,.55); pointer-events:auto; }
.casc-pop.purple { border-color:rgba(160,107,255,.6); }
.casc-pop.cyan { border-color:rgba(205,249,248,.6); }
.casc-pop h4 { margin:0 0 8px; font-size:13px; color:#fff; display:flex; align-items:center; gap:8px; }
.casc-pop .dot { width:11px; height:11px; border-radius:3px; }
.casc-pop .x { margin-left:auto; background:none; border:none; color:#9fb0c4; cursor:pointer; font-size:13px; }
.casc-list { display:flex; flex-direction:column; gap:3px; max-height:240px; overflow-y:auto; }
.casc-item { position:relative; display:flex; align-items:center; gap:6px; font-size:11px; color:#dfeaf5;
  background:rgba(255,255,255,.03); border:1px solid rgba(255,255,255,.08); border-radius:7px; padding:5px 7px; cursor:pointer; }
.casc-item:hover { border-color:var(--gold,#ffb000); background:rgba(255,176,0,.12); }
.casc-item.range { border-color:rgba(205,249,248,.35); }
.casc-label { flex:1; }
.casc-brush { font-size:11px; opacity:.85; }
.casc-tip { position:absolute; left:0; right:0; top:100%; margin-top:4px; z-index:5; font-size:10px;
  color:#cfe6ff; background:#13243b; border:1px solid rgba(205,249,248,.4); border-radius:7px; padding:5px 7px; line-height:1.4; }
.casc-mini { font-size:10.5px; color:#8aa0b4; margin:4px 0; }
.casc-fields { display:grid; grid-template-columns:74px 1fr; gap:6px 7px; align-items:center; }
.casc-fields label { font-size:11px; color:#9fb0c4; display:flex; align-items:center; gap:4px; }
.casc-fixed { font-size:9px; color:#ff9a6b; }
.casc-fields select, .casc-fields input, .casc-fields textarea {
  width:100%; background:#0a1322; border:1px solid #2b3a4a; border-radius:6px; color:#dfeaf5; font-size:12px; padding:4px 6px; }
.casc-fields textarea { resize:vertical; }
.casc-actions { grid-column:1 / -1; display:flex; gap:6px; margin-top:9px; flex-wrap:wrap; }
.casc-actions button { flex:1; min-width:60px; font-size:11.5px; padding:6px 8px; border-radius:8px; cursor:pointer;
  border:1px solid #2b3a4a; background:#13243b; color:#e7f0f7; }
.casc-actions button:hover { border-color:var(--gold,#ffb000); background:rgba(255,176,0,.12); }
.casc-actions .del { background:#2a1320; border-color:#5a2233; color:#ffb0b0; }
.casc-actions .del:hover { border-color:#ff6b4a; }
</style>
