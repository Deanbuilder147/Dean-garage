import { atomGroups } from '/Users/dingxuyang/CodeBuddy/20260604120036/mecha-universe-engine/frontend/src/battle/glossary/atomGroups.js'
import fs from 'fs'

// —— 官方映射（逐字取自 frontend/src/battle/glossary/laneSkeleton.js L26-40）——
const GRP_TO_PHASE = { A:'WHEN', B:'IF', C:'DO', D:'DO', E:'COST', F:'DO', G:'AFTER', H:'DO', I:'DO', J:'DO', K:'COST' }
function phaseOfEffect(et, grp) {
  if (et === 'trigger') return 'WHEN'
  if (et === 'condition') return 'IF'
  if (et === 'roll_segment') return 'ROLL'
  return (grp && GRP_TO_PHASE[grp]) || 'DO'
}

const PHASES = ['WHEN','IF','ROLL','DO','AFTER','COST']
const out = []
for (const g of atomGroups) {
  for (const a of g.atoms) {
    const phase = phaseOfEffect(a.effectType, a.grp)
    out.push({
      key: a.key, label: a.label, grp: a.grp, phase,
      fields: (a.fields || []).map(f => ({
        key: f.key, label: f.label, type: f.type,
        options: f.options, default: f.default, fixed: f.fixed || false
      }))
    })
  }
}

const counts = {}
PHASES.forEach(p => counts[p] = out.filter(x => x.phase === p).length)
console.log('=== 各段原子数（官方 phaseOfEffect）===')
PHASES.forEach(p => console.log(`${p}: ${counts[p]}`))
console.log('TOTAL:', out.length)

PHASES.forEach(p => {
  console.log(`\n== ${p} (${counts[p]}) ==`)
  out.filter(x => x.phase === p).forEach(x => console.log(`  [${x.grp}] ${x.key} · ${x.label}`))
})

// 生成原型数据文件
fs.writeFileSync(
  '/Users/dingxuyang/CodeBuddy/20260604120036/prototype/atoms.data.js',
  'window.ATOMS=' + JSON.stringify(out) + ';'
)
console.log('\nwrote prototype/atoms.data.js')
