<template>
  <div class="rc" :title="tip">
    <div class="rc-bar">
      <span>🖌 {{ mode==='cells' ? '点格增删命中范围' : '点环带设射程/范围' }}</span>
      <b v-if="mode!=='cells'">{{ display }}</b>
      <b v-else>{{ display }} 格</b>
    </div>
    <div class="rc-grid" :style="gridStyle" @mousedown.prevent="onDown" @mousemove="onMove">
      <div v-for="(c,idx) in cells" :key="idx"
           class="rc-cell"
           :class="{ on:c.on, center:c.ring===0 }"
           :style="cellStyle(c)"
           :data-r="c.ring" :data-x="c.x" :data-y="c.y"></div>
    </div>
    <p class="rc-tip">射程/范围画布编辑：点击即可在小网格上拖拽设定，落值回填字段 →</p>
  </div>
</template>

<script setup>
import { computed, ref, onUnmounted } from 'vue'
const props = defineProps({
  mode:   { type: String, default: 'radius' }, // 'radius' = 数值环带 / 'cells' = 手绘格集
  max:    { type: Number, default: 4 },
  modelValue: { default: 0 },
  color:  { type: String, default: '#ffb000' }
})
const emit = defineEmits(['update:modelValue'])

const N = computed(() => Math.max(1, Math.min(9, props.max)))
const size = computed(() => 2 * N.value + 1)
const tip = computed(() => props.mode === 'cells'
  ? '画布编辑：点格增删命中范围'
  : '画布编辑：点击环带设定射程/范围数值')
const display = computed(() => props.mode === 'cells'
  ? (Array.isArray(props.modelValue) ? props.modelValue.length : 0)
  : props.modelValue)
const gridStyle = computed(() => ({ gridTemplateColumns: `repeat(${size.value}, 14px)` }))

const cells = computed(() => {
  const out = []
  const n = N.value
  const onSet = new Set()
  if (props.mode === 'cells' && Array.isArray(props.modelValue)) {
    props.modelValue.forEach(p => onSet.add(p.x + ',' + p.y))
  }
  for (let y = -n; y <= n; y++) {
    for (let x = -n; x <= n; x++) {
      const ring = Math.max(Math.abs(x), Math.abs(y))
      const on = props.mode === 'cells'
        ? onSet.has(x + ',' + y)
        : (ring === props.modelValue)
      out.push({ x, y, ring, on })
    }
  }
  return out
})

function cellStyle(c) {
  if (props.mode === 'cells') return c.on ? { background: props.color } : {}
  const t = c.ring / N.value
  return c.on
    ? { background: props.color }
    : { background: `rgba(255,255,255,${0.04 + t * 0.10})` }
}

let dragging = false
function onDown(e) { dragging = true; handle(e) }
function onMove(e) { if (dragging) handle(e) }
function onUp() { dragging = false }
function handle(e) {
  const t = e.target.closest('.rc-cell')
  if (!t) return
  const x = +t.dataset.x, y = +t.dataset.y, r = +t.dataset.r
  if (props.mode === 'cells') {
    const arr = Array.isArray(props.modelValue)
      ? props.modelValue.map(p => ({ x: p.x, y: p.y })) : []
    const i = arr.findIndex(p => p.x === x && p.y === y)
    if (i >= 0) arr.splice(i, 1); else arr.push({ x, y })
    emit('update:modelValue', arr)
  } else {
    emit('update:modelValue', r === props.modelValue ? 0 : r)
  }
}
window.addEventListener('mouseup', onUp)
onUnmounted(() => window.removeEventListener('mouseup', onUp))
</script>

<style scoped>
.rc { background:#0e1824;border:1px solid rgba(255,176,0,.4);border-radius:10px;padding:7px; }
.rc-bar { display:flex;align-items:center;gap:6px;font-size:10.5px;color:#cfe6ff;margin-bottom:5px; }
.rc-bar b { color:#ffd597;margin-left:auto; }
.rc-grid { display:grid;gap:1px;width:max-content; }
.rc-cell { width:14px;height:14px;border-radius:2px;cursor:pointer;background:rgba(255,255,255,.06);transition:filter .12s; }
.rc-cell:hover { filter:brightness(1.4); }
.rc-cell.center { box-shadow:inset 0 0 0 1px rgba(255,176,0,.7); }
.rc-tip { font-size:9.5px;color:#8aa0b4;margin:5px 0 0;line-height:1.4; }
</style>
