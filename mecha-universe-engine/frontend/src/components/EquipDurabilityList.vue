<template>
  <!--
    S1 第一波 / D8：装备耐久「只读」显示。
    唯一取数来源 = unit.equipState（数组），由父视图以 equip-state 原样传入，不做二次加工，
    与后端 combatBridge.getEquipmentDurability 同源。元素字段：
      name / type / slot / hp / maxHp / durability / maxDurability / destroyed
    规则：
      · 仅显示「有耐久字段」的装备（durability 或 maxDurability 为有效数字），无耐久字段不显示；
      · 显示「当前值 / 上限」+ 细进度条；上限缺失时以当前值兜底；
      · 归零（cur<=0）或 destroyed 明确显示失效/损毁态；
      · 只读，不接写入、不发起请求、不 emit 任何变更；
      · 决策 D3：界面优先显示中文，英文槽位键不得露出。
  -->
  <div class="edl-root">
    <div class="edl-title">装备耐久</div>
    <div v-if="items.length" class="edl-list">
      <div
        v-for="it in items"
        :key="it.key"
        class="edl-item"
        :class="{ 'is-broken': it.broken }"
        :title="it.title"
      >
        <span class="edl-name">{{ it.name }}</span>
        <span v-if="it.typeLabel && it.typeLabel !== it.name" class="edl-type">{{ it.typeLabel }}</span>
        <span class="edl-bar"><i :style="{ width: it.pct + '%' }"></i></span>
        <span class="edl-num">{{ it.cur }}/{{ it.max }}</span>
        <span v-if="it.broken" class="edl-badge">{{ it.destroyed ? '已损毁' : '已失效' }}</span>
      </div>
    </div>
    <div v-else class="edl-empty">暂无装备耐久数据</div>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  // 直接来自 unit.equipState；父视图不做任何加工，保证与后端同源、随 /state 刷新响应式更新
  equipState: { type: Array, default: () => [] },
})

// 中文标签（决策 D3：界面优先显示中文，英文键不得露出）
const TYPE_LABELS = Object.freeze({
  武器: '武器', 防具: '防具', 载具: '载具', 背包: '背包', 机体: '机体', 跟随: '辅机',
  weapon: '武器', armor: '防具', vehicle: '载具', backpack: '背包',
})
const SLOT_LABELS = Object.freeze({
  left_hand: '左手武器', right_hand: '右手武器', other: '其他装备', extra: '额外装备',
  left: '左手武器', right: '右手武器', main: '主机体', head: '头部', body: '机身',
  left_arm: '左臂', right_arm: '右臂', weapon: '武器', armor: '防具',
})

// 空值 / 缺失兜底：null、undefined、空串一律视为「无此字段」
function toNum(v) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
function hasDurability(e) {
  return toNum(e?.durability) !== null || toNum(e?.maxDurability) !== null
}
// 把可能的英文键翻译成中文名；兜底为「装备」，绝不把英文键渲染到界面
function displayName(e) {
  const raw = String(e?.name ?? '').trim()
  const type = String(e?.type ?? '').trim()
  const slot = String(e?.slot ?? '').trim()
  if (/[\u4e00-\u9fa5]/.test(raw)) return raw
  if (TYPE_LABELS[type]) return TYPE_LABELS[type]
  if (SLOT_LABELS[slot.toLowerCase()]) return SLOT_LABELS[slot.toLowerCase()]
  if (SLOT_LABELS[raw.toLowerCase()]) return SLOT_LABELS[raw.toLowerCase()]
  if (/[\u4e00-\u9fa5]/.test(type)) return type
  if (/[\u4e00-\u9fa5]/.test(slot)) return slot
  return '装备'
}

const items = computed(() => {
  const list = Array.isArray(props.equipState) ? props.equipState : []
  const out = []
  list.forEach((e, idx) => {
    if (!e || typeof e !== 'object') return
    // 没有耐久字段的装备不显示
    if (!hasDurability(e)) return
    const cur = toNum(e.durability) ?? 0
    // 上限缺失时以当前值兜底（与后端 getEquipmentDurability 的 ?? 链一致）
    const max = toNum(e.maxDurability) ?? cur
    const destroyed = e.destroyed === true
    const broken = destroyed || cur <= 0
    const pct = max > 0 ? Math.min(100, Math.max(0, (cur / max) * 100)) : 0
    const name = displayName(e)
    const typeLabel = TYPE_LABELS[String(e.type ?? '').trim()] || ''
    out.push({
      key: `${e.slot || e.name || 'eq'}-${idx}`,
      name,
      typeLabel,
      cur,
      max,
      destroyed,
      broken,
      pct: broken ? 0 : pct,
      title: `${name} · 耐久 ${cur}/${max}${broken ? '（失效）' : ''}`,
    })
  })
  return out
})
</script>

<style scoped>
.edl-root {
  flex: 0 0 auto;
  margin-bottom: 6px;
  padding: 5px 7px;
  border: 1px solid rgba(90, 160, 230, 0.28);
  border-radius: 5px;
  background: rgba(10, 28, 54, 0.55);
}
.edl-title {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 1px;
  color: rgba(180, 215, 255, 0.75);
  margin-bottom: 4px;
}
.edl-list {
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: 3px 8px;
  max-height: 62px;
  overflow-y: auto;
}
.edl-item {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-size: 10px;
  line-height: 1.5;
  color: rgba(214, 232, 255, 0.9);
}
.edl-name {
  max-width: 84px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.edl-type {
  font-size: 9px;
  color: rgba(140, 190, 245, 0.7);
}
.edl-bar {
  display: inline-block;
  width: 34px;
  height: 4px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;
  flex: 0 0 auto;
}
.edl-bar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #36c5f0, #13ff43);
  transition: width 0.2s ease;
}
.edl-num {
  font-family: 'Fira Code', monospace;
  font-size: 10px;
  color: #9ee9ff;
  flex: 0 0 auto;
}
.edl-badge {
  flex: 0 0 auto;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9px;
  color: #fff;
  background: rgba(255, 77, 77, 0.75);
}
.edl-item.is-broken .edl-name,
.edl-item.is-broken .edl-num {
  color: rgba(255, 150, 150, 0.85);
  text-decoration: line-through;
}
.edl-item.is-broken .edl-bar i {
  background: #ff4d4d;
}
.edl-empty {
  font-size: 10px;
  color: rgba(180, 215, 255, 0.45);
}
</style>
