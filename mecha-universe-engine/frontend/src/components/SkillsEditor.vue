<template>
  <div class="skills-editor">
    <div class="skills-header">
      <span class="label">{{ title }}（剩余 {{ remainingSlots }} 槽 / 上限 {{ maxSlots }}）</span>
    </div>

    <!-- ★ P1-2：超限必须明确提示，不静默截断、也不静默放行 -->
    <div v-if="slotsOverflow" class="slot-overflow">
      ⚠ 技能槽超限：已用 {{ usedSlots }} 槽，超出上限 {{ maxSlots }} 槽。请移除技能，或把双槽词条改挂到别的部件。
    </div>
    
    <template v-for="(skill, index) in modelValue" :key="index">
    <div class="skill-item">
      <div class="skill-row">
        <label :for="`skill-${index}-name`" class="sr-only">技能名</label>
        <input :id="`skill-${index}-name`" type="text" v-model="skill.name" class="skill-name-input" placeholder="技能名" name="skill-name">
        <select :id="`skill-${index}-bind`" class="skill-bind-select" :value="skill.skill_key || ''" @change="onGlossaryBind(skill, $event.target.value)">
          <option value="">绑定全局词条</option>
          <option v-for="g in glossarySkills" :key="g.key" :value="g.key">{{ g.key }} · {{ g.name }}</option>
        </select>
        <select :id="`skill-${index}-type`" v-model="skill.type" class="skill-type-select" @change="onTypeChange(skill)">
          <option value="">类型</option>
          <option value="近战">近战</option>
          <option value="远程">远程</option>
          <option value="自动化">自动化</option>
        </select>
        <select :id="`skill-${index}-attr`" v-model="skill.attribute" class="skill-attr-select">
          <option value="">属性</option>
          <option value="实体">实体</option>
          <option value="光束">光束</option>
        </select>
        <select :id="`skill-${index}-effect`" v-model="skill.effect" class="skill-effect-select" @change="onEffectChange(skill)">
          <option value="">效果</option>
          <template v-if="skill.type === '近战'">
            <option v-for="e in meleeEffects" :key="e" :value="e">{{ e }}</option>
          </template>
          <template v-else-if="skill.type === '远程'">
            <option v-for="e in rangedEffects" :key="e" :value="e">{{ e }}</option>
          </template>
          <template v-else-if="skill.type === '自动化'">
            <option v-for="e in autoEffects" :key="e" :value="e">{{ e }}</option>
          </template>
        </select>
        <button type="button" class="delete-btn" @click="removeSkill(index)">×</button>
      </div>
      <div class="skill-extra-row">
        <span v-if="skill.skill_key" class="skill-key-badge" :title="'已强引用全局词条：' + skill.skill_key">🔗 {{ skill.skill_key }}</span>
        <span class="skill-range-readonly" :title="'射程由类型基准 + 词条射程加成自动计算，无需手填'">
          射程：{{ skillRangeLabel(skill) }}
        </span>
        <span v-if="prereqLabel(skill)" class="skill-prereq-readonly" :title="'该词条可作为此前置类型的技能前置'">
          前置：{{ prereqLabel(skill) }}
        </span>
        <label :for="`skill-${index}-bonus`" class="bonus-label">词条射程加成</label>
        <el-input-number
          :id="`skill-${index}-bonus`"
          v-model.number="skill.bonus_range"
          :min="0"
          :max="10"
          :step="1"
          size="small"
          controls-position="right"
          class="skill-bonus-input"
          placeholder="0"
        />
        <label :for="`skill-${index}-special`" class="sr-only">特效说明</label>
        <input :id="`skill-${index}-special`" type="text" v-model="skill.special" class="skill-special-input" placeholder="特效说明" name="skill-special">
      </div>
      <div v-if="skill.effect" class="skill-desc">
        <strong>{{ skill.effect }}：</strong>{{ getEffectDescription(skill) }}
        <span v-if="skillSlots(skill) > 1" class="double-slot">（占用 {{ skillSlots(skill) }} 个技能槽）</span>
      </div>
    </div>

    <!-- ★ M41（用户裁决 2026-12-07）：双槽词条占两个技能槽 → 紧跟其后的那个槽**显示「禁止填写」且不可输入**。
         此前只是把槽数算成 2、但界面看不出"第二槽被谁吃了"，用户会以为还能再加一个技能。
         注意：双槽只影响「占几个槽」，不影响结算次数（引擎执行恒 1 次）。 -->
    <div v-if="skillSlots(skill) > 1" class="slot-locked" :data-owner="skill.name || skill.skill_key || ''">
      <span class="slot-locked-icon">🔒</span>
      <span class="slot-locked-text">
        本槽已被上一行「{{ skill.name || skill.skill_key || '双槽技能' }}」占用两个槽 —— <strong>禁止填写</strong>
      </span>
    </div>
    </template>

    <button type="button" class="add-skill-btn" @click="addSkill" :disabled="remainingSlots <= 0">
      + 添加技能
    </button>
    <div v-if="addBlockedHint" class="slot-overflow">{{ addBlockedHint }}</div>
  </div>
</template>

<script setup>
import { computed, ref, onMounted } from 'vue'
import { getSkillRangeFields } from '../utils/hexUtils.js'
import { glossaryAPI } from '../api/client.js'

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  maxSlots: { type: Number, default: 3 },
  title: { type: String, default: '技能' }
})

// ★ 射程只读派生：类型基准(近战1/远程3/自动化0) + 词条显式数值额外定义(可为0)。
// 用户明确：射程是算法算出的展示值，不应手填；单位编辑器不再暴露射程录入框。
const skillRangeLabel = (skill) => {
  const { minRange, maxRange } = getSkillRangeFields(skill)
  if (minRange >= maxRange) return `${maxRange} 格`
  return `${minRange}~${maxRange} 格`
}

// 词条前置（来自关联 skill 词条的 prerequisite 字段，单位编辑器按只读展示）
const PRE_LABELS = { melee: '近战', ranged: '远程', auto: '自动化', other: '其它' }
const prereqLabel = (skill) => {
  const p = skill && skill.prerequisite
  if (!p) return ''
  const st = (p.skill_type || '').trim()
  const note = (p.note || '').trim()
  if (!st && !note) return ''
  return (st ? PRE_LABELS[st] || st : '') + (note ? (st ? '（' + note + '）' : note) : '')
}

const emit = defineEmits(['update:modelValue'])

// ── Phase 30-Perm / T5：强引用下拉（按全局词条 skill_key 绑定）──
// 全局词条类别(melee/ranged/auto) → 单位技能中文 type（近战/远程/自动化）
const CATEGORY_TO_CN = { melee: '近战', ranged: '远程', auto: '自动化' }
const glossarySkills = ref([])        // [{key, name, category}]
const glossaryMap = ref({})           // key -> entry 便于回查

// 词条配置 → 装配槽位数（与 skillSlots 同一判定顺序：cost.slots → dual_slot → tags 标记 → 1）
// ★ M49-C：tag 只作标记与历史数据兜底，槽位数值仍以 cost.slots 为准。
const glossarySlotsOf = (s) => {
  const n = Number(s && s.cost && s.cost.slots)
  if (Number.isFinite(n) && n > 0) return Math.floor(n)
  if (s && s.dual_slot === true) return 2
  if (s && Array.isArray(s.tags) && s.tags.includes('dual_slot')) return 2
  return 1
}

const loadGlossary = async () => {
  try {
    const res = await glossaryAPI.getConfig()
    const cfg = res && res.data ? res.data : res
    const list = (cfg && Array.isArray(cfg.skills) ? cfg.skills : [])
    glossarySkills.value = list.map((s) => ({
      key: s.key || '',
      name: s.name || '',
      category: s.category || 'melee',
      slots: glossarySlotsOf(s),
    }))
    glossaryMap.value = Object.fromEntries(glossarySkills.value.map((s) => [s.key, s]))
  } catch (e) {
    glossarySkills.value = []
    glossaryMap.value = {}
  }
}

// 选中全局词条 → 灌入 name / skill_key / 中文 type（选中即灌入，契合 C 文档决策）
// ★ 同时把词条的装配槽位写进 skill.cost.slots（结构化字段，非名称字符串）
const onGlossaryBind = (skill, key) => {
  if (!key) { skill.skill_key = ''; return }
  const entry = glossaryMap.value[key]
  if (!entry) return
  skill.name = entry.name
  skill.skill_key = entry.key
  skill.type = CATEGORY_TO_CN[entry.category] || skill.type || ''
  skill.cost = { ...(skill.cost || {}), slots: entry.slots }
  emit('update:modelValue', [...props.modelValue])
}

// 旧单位技能（仅 name 无 skill_key）→ 按 name 精确匹配全局词条补全 skill_key（匹配不上留空降级）
// ★ 顺带补 cost.slots：否则旧存档里的双槽词条重开编辑器会退回 1 槽
const backfillSkillKeys = () => {
  if (!glossarySkills.value.length) return
  const byName = Object.fromEntries(glossarySkills.value.map((s) => [s.name, s]))
  let changed = false
  props.modelValue.forEach((sk) => {
    const hit = sk.name ? byName[sk.name] : null
    if (!sk.skill_key && hit) {
      sk.skill_key = hit.key
      changed = true
    }
    const curSlots = Number(sk.cost && sk.cost.slots)
    if (hit && !(Number.isFinite(curSlots) && curSlots > 0)) {
      sk.cost = { ...(sk.cost || {}), slots: hit.slots }
      changed = true
    }
  })
  if (changed) emit('update:modelValue', [...props.modelValue])
}

// ★ 方案C·前端源头修复：切换中文 effect 下拉时，自动补全对应的英文 skill_key 并落库。
//   反查来源：动态加载的词条库（name → key 索引，可覆盖词条库新增条目），
//   仅当词条库未命中时回退到静态映射（覆盖「effect 与词条 name 不完全对齐」的 3 个历史重叠项）。
const EFFECT_TO_KEY_FALLBACK = {
  '格挡': 'block',
  '扫射': 'sweep',
  '投掷': 'throw',
}
const onEffectChange = (skill) => {
  const effect = skill.effect || ''
  if (!effect) return
  // 优先在动态词条库中按 name 反查 key，未命中再走静态兜底
  const byName = Object.fromEntries(glossarySkills.value.map((s) => [s.name, s.key]))
  // 词条名去掉「（双槽）」后缀后再查一次：兼容名称改写前后的历史技能名
  // （槽位不靠后缀判定，后缀只在这里用于名称反查兼容）
  const stripped = effect.replace(/（双槽）$/, '')
  const resolvedKey = byName[effect] || byName[stripped] || EFFECT_TO_KEY_FALLBACK[effect] || ''
  // ★ 只在反查命中时才写入：effect 12 项中仅 3 项有对应词条，
  //   未命中时必须保留已由词条下拉绑定的 skill_key，否则会把有效外键擦成空串。
  if (resolvedKey) {
    skill.skill_key = resolvedKey
    emit('update:modelValue', [...props.modelValue])
  }
}

onMounted(async () => {
  await loadGlossary()
  backfillSkillKeys()
})

const meleeEffects = ['反击', '格挡', '长柄', '补给（双槽）']
const rangedEffects = ['扫射', '投掷', '稳定', '狙击']
const autoEffects = ['助攻', '守护', '阻碍', '侦察（双槽）']

const effectDescriptions = {
  '反击': '被动：受到敌人攻击且对方处于该技能攻击辐射范围内时触发，对其发动一次反击，并且伤害+2',
  '格挡': '被动：被攻击时伤害-3',
  '长柄': '攻击辐射范围扩大至周围两圈',
  '补给（双槽）': '只能对友军单位使用，跳过移动环节，对辐射范围1内的友军回复格斗值*1的HP',
  '扫射': '扇形射程2格攻击，不进行机动值判定。精准命中单体造成伤害-2，射程内所有目标伤害由所有目标均摊',
  '投掷': '射程1~3格攻击',
  '稳定': '射程1~4格攻击，伤害稳定',
  '狙击': '射程4~6格攻击，拥有该特性的技能需要舍弃本回合的移动后才能使用，机动值差计算中目标的机动值-2',
  '助攻': '友军攻击时触发，使其伤害+2',
  '守护': '被动：受到攻击时代替友军承受伤害',
  '阻碍': '敌军攻击时触发，降低其伤害-2',
  '侦察（双槽）': '跳过移动环节，对射击值*1射程内的区域进行侦察，暴露敌方单位3*3的辐射范围'
}

const getEffectDescription = (skill) => effectDescriptions[skill.effect] || ''

// ★ P1-2 双槽收口：槽位只读结构化字段，**绝不按名称字符串**（如「（双槽）」）判断。
//   判定顺序：① cost.slots 优先 → ② dual_slot === true → ③ tags 含 'dual_slot' → ④ 否则 1。
//   双槽是装配规则，不是执行次数（引擎执行恒 1 次）。
// ★ M49-C（用户裁决 2026-12-07）：词条库那边**不给双槽任何逻辑**，只挂一个 `tags: ['dual_slot']` 标记；
//   「占几个槽、放不放得下」由装配界面（本组件）判定。③ 这一层就是读那个标记，
//   用途仅限于**历史存档兜底**（老数据只有 tag、没有 cost.slots / dual_slot 时仍能判成 2 槽）。
//   注意：tag 只是标记，数值仍以 cost.slots 为准；不要在词条库里长槽位逻辑。
const skillSlots = (skill) => {
  if (!skill) return 1
  const n = Number(skill.cost && skill.cost.slots)
  // cost.slots 为 0 / 缺省 / 非法 时视为「未声明」，走结构化布尔回退
  if (Number.isFinite(n) && n > 0) return Math.floor(n)
  if (skill.dual_slot === true) return 2
  if (Array.isArray(skill.tags) && skill.tags.includes('dual_slot')) return 2
  return 1
}

const usedSlots = computed(() => props.modelValue.reduce((sum, skill) => sum + skillSlots(skill), 0))
const remainingSlots = computed(() => props.maxSlots - usedSlots.value)
// 超限状态（明确提示用）：已用 > 上限
const slotsOverflow = computed(() => usedSlots.value > props.maxSlots)
const addBlockedHint = ref('')

const addSkill = () => {
  if (remainingSlots.value <= 0) {
    // ★ 不静默：槽满时给出可读原因，而不是无声无息不响应
    addBlockedHint.value = `技能槽已满（已用 ${usedSlots.value} / 上限 ${props.maxSlots} 槽），请先移除技能再添加`
    return
  }
  addBlockedHint.value = ''
  emit('update:modelValue', [...props.modelValue, { name: '', type: '', attribute: '', effect: '', special: '', skill_key: '' }])
}

const removeSkill = (index) => {
  addBlockedHint.value = ''
  emit('update:modelValue', props.modelValue.filter((_, i) => i !== index))
}

const onTypeChange = (skill) => {
  skill.effect = ''
  emit('update:modelValue', [...props.modelValue])
}
</script>

<style scoped>
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
.skills-editor { margin-top: 12px; }
.skills-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.label { font-size: 12px; color: rgba(193,232,255,0.45); font-family: 'Fira Code', monospace; }

.skill-item { background: #083344; border: 1px solid rgba(255,176,0,0.08); padding: 10px; margin-bottom: 8px; }

.skill-row { display: flex; gap: 7px; align-items: center; }
.skill-type-select, .skill-attr-select, .skill-effect-select {
  padding: 6px 8px; border: 1px solid rgba(159,142,120,0.25); font-size: 12px;
  background: #001e2b; color: #c1e8ff; font-family: 'Fira Code', monospace;
}
.skill-type-select { width: 90px; }
.skill-attr-select { width: 70px; }
.skill-effect-select { flex: 1; }

.skill-name-input, .skill-range-input, .skill-special-input {
  padding: 6px 8px; border: 1px solid rgba(159,142,120,0.25); font-size: 12px;
  background: #001e2b; color: #c1e8ff; font-family: 'Fira Code', monospace;
}
.skill-name-input::placeholder, .skill-range-input::placeholder, .skill-special-input::placeholder { color: rgba(193,232,255,0.2); }
.skill-name-input { width: 130px; }
.skill-bind-select {
  padding: 6px 8px; border: 1px solid rgba(159,142,120,0.25); font-size: 12px;
  background: #001e2b; color: #c1e8ff; font-family: 'Fira Code', monospace; width: 150px;
}
.skill-key-badge {
  font-size: 11px; color: #ffb000; background: rgba(255,176,0,0.1);
  border: 1px solid rgba(255,176,0,0.3); padding: 2px 6px; border-radius: 3px;
  font-family: 'Fira Code', monospace; white-space: nowrap;
}
.skill-extra-row { display: flex; gap: 7px; margin-top: 7px; }
.skill-range-input { width: 70px; }
.skill-special-input { flex: 1; min-width: 180px; }

.delete-btn {
  width: 26px; height: 26px; border: none;
  background: #b92902; color: #ffd2c8; font-size: 16px; font-weight: 700;
  cursor: pointer; transition: all .15s;
}
.delete-btn:hover { background: #ff7351; }

.skill-desc {
  margin-top: 7px; font-size: 11px; color: rgba(193,232,255,0.5);
  background: #001e2b; padding: 7px; line-height: 1.5; font-family: 'Fira Code', monospace;
}
.double-slot { color: #ffb000; font-weight: 700; }

/* ★ P1-2：槽位超限的显式提示条 */
.slot-overflow {
  margin: 0 0 8px; padding: 6px 8px; font-size: 11px; line-height: 1.5;
  color: #ffd2c8; background: rgba(185,41,2,0.25); border: 1px solid #b92902;
  font-family: 'Fira Code', monospace;
}

/* ★ M41：双槽占用的「禁止填写」占位槽 —— 视觉上必须像"被占住"，不能像"还能填" */
.slot-locked {
  display: flex; align-items: center; gap: 6px;
  margin: -2px 0 8px; padding: 7px 9px; font-size: 11px; line-height: 1.5;
  color: rgba(193,232,255,0.45); background: rgba(255,176,0,0.06);
  border: 1px dashed rgba(255,176,0,0.35); border-left: 3px solid rgba(255,176,0,0.55);
  font-family: 'Fira Code', monospace;
  cursor: not-allowed; user-select: none;
}
.slot-locked strong { color: #ffb000; }
.slot-locked-icon { opacity: 0.75; }

.add-skill-btn {
  width: 100%; padding: 8px; border: 2px dashed rgba(159,142,120,0.25);
  background: transparent; color: rgba(193,232,255,0.35);
  font-family: 'Fira Code', monospace; font-size: 12px; cursor: pointer;
  text-transform: uppercase; letter-spacing: 0.05em; transition: all .15s;
}
.add-skill-btn:hover:not(:disabled) { border-color: #ffb000; color: #ffb000; }
.add-skill-btn:disabled { opacity: 0.4; cursor: not-allowed; }
</style>
