<template>
  <div class="sr">
    <div v-for="p in lanes" :key="p.key" class="sr-seg">
      <b class="sr-kw">{{ kwOf(p.key) }}</b>
      <span v-if="!p.atoms.length" class="sr-none">（{{ cnOf(p.key) }} · 空）</span>
      <template v-else>
        <span v-for="a in p.atoms" :key="a._uid" class="sr-atom">
          <span class="sr-grp">[{{ a.grp }}]</span> {{ a.label }}<span class="sr-params">{{ summary(a) }}</span>
        </span>
      </template>
      <div v-if="p.key === 'ROLL' && rollSegments.length" class="sr-branches">
        <span v-for="(b, i) in rollSegments" :key="i" class="sr-branch">
          <i class="sr-fork">⑂</i> {{ branchText(b) }}
        </span>
      </div>
    </div>
  </div>
</template>

<script setup>
const props = defineProps({
  lanes: { type: Array, required: true },
  rollSegments: { type: Array, default: () => [] }
})
const DIE = { 1: '⚀', 2: '⚁', 3: '⚂', 4: '⚃', 5: '⚄', 6: '⚅' }
function atomText(a) {
  const v = a.values || {}
  const p = f => v[f]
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
const KW = { WHEN: '当', IF: '若', ROLL: '掷', DO: '对', AFTER: '之后', COST: '消耗' }
const CN = { WHEN: '触发时机', IF: '条件门槛', ROLL: '掷骰判定', DO: '效果执行', AFTER: '后效', COST: '代价' }
const kwOf = k => KW[k] || ''
const cnOf = k => CN[k] || ''
function formatVal(x) {
  if (typeof x === 'boolean') return x ? '开' : '关'
  if (x === undefined || x === null || x === '') return '—'
  return x
}
function summary(a) {
  const v = a.values || {}
  const parts = (a.fields || []).filter(f => !f.fixed).slice(0, 3).map(f => `${f.label}=${formatVal(v[f.key])}`)
  return parts.length ? `（${parts.join('，')}）` : ''
}
</script>

<style scoped>
.sr { font-size: 11.5px; line-height: 1.85; background: rgba(255, 176, 0, .05);
  border: 1px solid rgba(255, 176, 0, .18); border-radius: 8px; padding: 9px 11px; }
.sr-seg { display: block; margin-bottom: 3px; }
.sr-kw { color: var(--gold, #ffb000); margin-right: 4px; }
.sr-none { color: #6b7a8f; font-style: italic; font-size: 10.5px; }
.sr-atom { display: inline; color: #cfe6ff; }
.sr-grp { color: #7fa8c8; font-size: 9.5px; margin: 0 2px 0 6px; }
.sr-params { color: #9fb0c4; font-size: 10px; }
.sr-branches { display: block; margin: 4px 0 2px; padding-left: 4px; border-left: 2px solid rgba(160, 107, 255, .5); }
.sr-branch { display: block; font-size: 10.5px; color: #9fb0c4; line-height: 1.7; }
.sr-fork { color: #a06bff; font-style: normal; margin-right: 3px; }
</style>
