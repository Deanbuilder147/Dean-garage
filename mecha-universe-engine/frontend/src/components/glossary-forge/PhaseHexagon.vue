<template>
  <div class="phx" ref="el" @click="onClick">
    <div class="phx-outer"></div>
    <div class="phx-inner"></div>
    <div
      v-for="(s, i) in sectors" :key="s"
      class="phx-sector" :data-i="i" :class="{ open: activePhase === s }"
    >
      <div class="phx-front"><span class="phx-label">{{ s }}</span></div>
      <div class="phx-back"></div>
    </div>
    <div class="phx-center" title="六片全开" @click.stop="$emit('openAll')">⊕</div>
  </div>
</template>

<script setup>
import { ref } from 'vue'
const props = defineProps({ activePhase: { type: String, default: '' } })
const emit = defineEmits(['select', 'openAll'])
const sectors = ['WHEN', 'IF', 'ROLL', 'DO', 'AFTER', 'COST']
const el = ref(null)

function indexAt(cx, cy) {
  const r = el.value.getBoundingClientRect()
  const dx = (cx - r.left) - r.width / 2
  const dy = (cy - r.top) - r.height / 2
  const R = r.height / 2
  const a = R * Math.sqrt(3) / 2
  const inHex = Math.abs(dx) <= a + 1 && Math.abs(dx * 0.5 + dy * -0.866) <= a + 1 && Math.abs(dx * 0.5 + dy * 0.866) <= a + 1
  if (!inHex) return -1
  let ang = Math.atan2(dy, dx) * 180 / Math.PI
  if (ang < 0) ang += 360
  for (let i = 0; i < 6; i++) {
    const st = (270 + i * 60) % 360
    if ((ang - st + 360) % 360 < 60) return i
  }
  return -1
}
function onClick(e) {
  if (e.target.closest('.phx-center')) return
  const i = indexAt(e.clientX, e.clientY)
  if (i < 0) return
  emit('select', sectors[i])
}
</script>

<style scoped>
.phx { position: relative; width: 200px; height: 230px; margin: 0 auto; user-select: none; }
.phx-outer { position: absolute; inset: -5px; background: var(--gold, #ffb000);
  clip-path: polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%); }
.phx-inner { position: absolute; inset: 0; background: #0a1628;
  clip-path: polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%); }
.phx-sector { position: absolute; inset: 0; pointer-events: none; }
.phx-front { position: absolute; inset: 0; opacity: .92; transition: filter .2s; clip-path: inherit; background: var(--c); }
.phx-sector.open .phx-front { filter: brightness(1.35); }
.phx-back { position: absolute; inset: 0; background: rgba(180, 195, 210, .32); clip-path: inherit; }
.phx-label { position: absolute; transform: translate(-50%, -50%); font-size: 10px; font-weight: 800;
  color: #14243c; pointer-events: none; white-space: nowrap; }
.phx-sector[data-i="0"] { --c: #ffb000; }
.phx-sector[data-i="1"] { --c: #36c5f0; }
.phx-sector[data-i="2"] { --c: #a06bff; }
.phx-sector[data-i="3"] { --c: #37e0a0; }
.phx-sector[data-i="4"] { --c: #ff7eb0; }
.phx-sector[data-i="5"] { --c: #ff6b4a; }
.phx-sector[data-i="0"] .phx-front, .phx-sector[data-i="0"] .phx-back { clip-path: polygon(50% 50%, 50% 0%, 100% 25%); }
.phx-sector[data-i="1"] .phx-front, .phx-sector[data-i="1"] .phx-back { clip-path: polygon(50% 50%, 100% 25%, 100% 75%); }
.phx-sector[data-i="2"] .phx-front, .phx-sector[data-i="2"] .phx-back { clip-path: polygon(50% 50%, 100% 75%, 50% 100%); }
.phx-sector[data-i="3"] .phx-front, .phx-sector[data-i="3"] .phx-back { clip-path: polygon(50% 50%, 50% 100%, 0% 75%); }
.phx-sector[data-i="4"] .phx-front, .phx-sector[data-i="4"] .phx-back { clip-path: polygon(50% 50%, 0% 75%, 0% 25%); }
.phx-sector[data-i="5"] .phx-front, .phx-sector[data-i="5"] .phx-back { clip-path: polygon(50% 50%, 0% 25%, 50% 0%); }
.phx-sector[data-i="0"] .phx-label { left: 66.67%; top: 25%; }
.phx-sector[data-i="1"] .phx-label { left: 83.33%; top: 50%; }
.phx-sector[data-i="2"] .phx-label { left: 66.67%; top: 75%; }
.phx-sector[data-i="3"] .phx-label { left: 33.33%; top: 75%; }
.phx-sector[data-i="4"] .phx-label { left: 16.67%; top: 50%; }
.phx-sector[data-i="5"] .phx-label { left: 33.33%; top: 25%; }
.phx-center { position: absolute; left: 50%; top: 50%; width: 46px; height: 46px; transform: translate(-50%, -50%);
  cursor: pointer; z-index: 30; border-radius: 50%; display: flex; align-items: center; justify-content: center;
  color: var(--gold, #ffb000); font-size: 18px; background: radial-gradient(circle, rgba(255, 176, 0, .2), transparent 70%); }
.phx-center:hover { background: radial-gradient(circle, rgba(255, 176, 0, .42), transparent 70%); }
</style>
