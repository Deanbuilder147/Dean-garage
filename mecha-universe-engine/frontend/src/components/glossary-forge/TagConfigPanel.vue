<template>
  <div class="tcp-root">
    <header class="tcp-head">
      <span class="tcp-title">词条配置 · tags / checks</span>
      <span class="tcp-sub">编辑器直连运行时（保存后 10s 内热装载生效）</span>
      <div class="tcp-tabs">
        <button :class="['tcp-tab', { on: tab === 'tags' }]" @click="tab = 'tags'">词条 tags</button>
        <button :class="['tcp-tab', { on: tab === 'checks' }]" @click="tab = 'checks'">字段 checks</button>
      </div>
    </header>

    <div class="tcp-body">
      <!-- 左：列表 -->
      <div class="tcp-col tcp-list">
        <div class="tcp-colhead">
          {{ tab === 'tags' ? '词条列表' : '声明式字段' }}
          <button class="tcp-mini" @click="newItem">＋ 新建</button>
        </div>
        <div class="tcp-scroll">
          <template v-if="tab === 'tags'">
            <div v-for="id in builtinIds" :key="'b-' + id" class="tcp-item ro">
              <span>{{ id }}</span>
              <em class="tcp-badge gray">{{ tags[id] ? '已覆盖' : '内置·只读' }}</em>
            </div>
            <div
              v-for="id in configTagIds"
              :key="'c-' + id"
              :class="['tcp-item', { sel: curId === id }]"
              @click="select(id)"
            >
              <span>{{ tags[id]?.name || id }}</span>
              <em class="tcp-badge gold">配置</em>
            </div>
          </template>
          <template v-else>
            <div
              v-for="k in Object.keys(checks)"
              :key="'k-' + k"
              :class="['tcp-item', { sel: curId === k }]"
              @click="select(k)"
            >
              <span>{{ k }}</span>
              <em class="tcp-badge gold">路径</em>
            </div>
          </template>
          <div v-if="!listCount" class="tcp-empty">暂无，点「＋ 新建」</div>
        </div>
      </div>

      <!-- 中：编辑 -->
      <div class="tcp-col tcp-edit">
        <div class="tcp-colhead">{{ editTitle }}</div>
        <div class="tcp-scroll">
          <!-- tags 编辑 -->
          <template v-if="tab === 'tags' && cur">
            <div class="tcp-grid">
              <label>词条 ID<input v-model="cur.id" :disabled="isBuiltin" /></label>
              <label>名称<input v-model="cur.name" :disabled="isBuiltin" /></label>
            </div>
            <label class="tcp-lb">触发相位 trigger.phase
              <select v-model="cur.trigger.phase" :disabled="isBuiltin">
                <option v-for="p in phases" :key="p" :value="p">{{ p }}</option>
              </select>
            </label>
            <div class="tcp-card">
              <div class="tcp-cardhd">归属与优先级 params</div>
              <div class="tcp-grid">
                <label>requires_ownership
                  <select v-model="cur.params.requires_ownership" :disabled="isBuiltin">
                    <option :value="true">true（推荐：防全员触发）</option>
                    <option :value="false">false</option>
                  </select>
                </label>
                <label>owner
                  <select v-model="cur.params.owner" :disabled="isBuiltin">
                    <option value="caster">caster 攻击方</option>
                    <option value="target">target 目标方</option>
                  </select>
                </label>
                <label>priority<input v-model.number="cur.params.priority" type="number" :disabled="isBuiltin" /></label>
              </div>
              <label class="tcp-lb">legacy_skill_key（旧实现仍在生效时留空）
                <input v-model="cur.params.legacy_skill_key" :disabled="isBuiltin" placeholder="如 execute / duel，留空=不桥接" />
              </label>
            </div>

            <div class="tcp-card">
              <div class="tcp-cardhd">条件 conditions.required（AND）
                <button class="tcp-mini" @click="addCond">＋ 条件</button>
              </div>
              <div v-for="(c, i) in cur.conditions.required" :key="'cd' + i" class="tcp-row">
                <input v-model="c.check" placeholder="check 名" />
                <select v-model="c.operator">
                  <option value="">(缺省=相等)</option>
                  <option>==</option><option>!=</option>
                  <option>&gt;</option><option>&lt;</option>
                  <option>&gt;=</option><option>&lt;=</option>
                </select>
                <input v-model="c.value" placeholder="value" />
                <button class="tcp-x" @click="delCond(i)">×</button>
              </div>
              <div v-if="!cur.conditions.required.length" class="tcp-hint">无条件 = 相位内必然触发</div>
            </div>

            <div class="tcp-card">
              <div class="tcp-cardhd">效果 effects
                <button class="tcp-mini" @click="addEff">＋ 效果</button>
              </div>
              <div v-for="(e, i) in cur.effects" :key="'ef' + i" class="tcp-row">
                <input v-model="e.type" placeholder="type（原子名/标识）" />
                <select v-model="e.op">
                  <option value="">(无 op → 走内置)</option>
                  <option v-for="o in ops" :key="o" :value="o">{{ o }}</option>
                </select>
                <input v-model="e.value" placeholder="value" />
                <button class="tcp-x" @click="delEff(i)">×</button>
              </div>
              <div class="tcp-hint">type 仅作标识，真正执行看 op（未实现的 op 运行时显式报 NO_APPLIER）</div>
            </div>
          </template>

          <!-- checks 编辑 -->
          <template v-else-if="tab === 'checks' && curCheck">
            <label class="tcp-lb">check 名称（条件里引用）<input v-model="curCheckName" /></label>
            <label class="tcp-lb">字段路径 path<input v-model="curCheck.path" placeholder="target.currentStats.hp" /></label>
            <label class="tcp-lb">说明 label<input v-model="curCheck.label" /></label>
            <div class="tcp-hint">取值示例：attacker / target / battle / moveContext…，如 target.frostArmor</div>
          </template>

          <div v-else class="tcp-empty">← 左侧选择一项，或点「＋ 新建」</div>
        </div>
      </div>

      <!-- 右：JSON + 校验 + 操作 -->
      <div class="tcp-col tcp-json">
        <div class="tcp-colhead">产出 JSON</div>
        <pre class="tcp-pre">{{ jsonText }}</pre>
        <div class="tcp-valid">
          <div v-for="(m, i) in validMsgs" :key="'v' + i" :class="['tcp-msg', m.kind]">{{ m.text }}</div>
        </div>
        <label class="tcp-lb">试跑上下文（JSON）
          <textarea v-model="simCtxText" rows="4" />
        </label>
        <div class="tcp-actions">
          <button class="tcp-btn" @click="runSimulate">试跑</button>
          <button class="tcp-btn primary" @click="save">保存</button>
        </div>
        <div v-if="simOut" class="tcp-pre tcp-sim">触发: {{ JSON.stringify(simOut.triggered?.map((t: any) => t.tagId)) }}
应用: {{ JSON.stringify(simOut.applied?.map((a: any) => (a.applied ? a.op : 'NO:' + a.reason))) }}
日志: {{ JSON.stringify(simOut.logs) }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import apiClient from '../../api/client.js'

const tab = ref<'tags' | 'checks'>('tags')
const tags = ref<Record<string, any>>({})
const checks = ref<Record<string, any>>({})
const builtinIds = ref<string[]>([])
const phases = ref<string[]>([])
const ops = ref<string[]>([])
const curId = ref<string>('')
const simCtxText = ref<string>('{\n  "target": { "hp": 12, "currentStats": { "hp": 12 } },\n  "attacker": { "hp": 40, "equipped_tags": [] },\n  "attackType": "melee",\n  "damageDealt": 6\n}')
const simOut = ref<any>(null)

const listCount = computed(() =>
  tab.value === 'tags' ? builtinIds.value.length + Object.keys(tags.value).length : Object.keys(checks.value).length
)
const configTagIds = computed(() => Object.keys(tags.value).filter((id) => !builtinIds.value.includes(id)))
const cur = computed<any>(() => (tab.value === 'tags' && curId.value ? tags.value[curId.value] : null))
const curCheck = computed<any>(() => (tab.value === 'checks' && curId.value ? checks.value[curId.value] : null))
const isBuiltin = computed(() => builtinIds.value.includes(curId.value))
const editTitle = computed(() => {
  if (tab.value === 'checks') return '声明式字段 check'
  if (!cur.value) return '编辑'
  return (isBuiltin.value ? '查看（只读） · ' : '编辑 · ') + (cur.value.name || curId.value)
})
const curCheckName = computed({
  get: () => curId.value,
  set: (v: string) => renameCheck(v),
})
const jsonText = computed(() => {
  if (tab.value === 'checks') {
    return JSON.stringify(curCheck.value ? { [curId.value]: curCheck.value } : checks.value, null, 2)
  }
  return JSON.stringify(cur.value ? { [curId.value]: cur.value } : tags.value, null, 2)
})

const validMsgs = computed<Array<{ kind: string; text: string }>>(() => {
  const out: Array<{ kind: string; text: string }> = []
  if (tab.value === 'checks') {
    const c = curCheck.value
    if (!c) return out
    if (!c.path) out.push({ kind: 'err', text: '缺少 path' })
    else out.push({ kind: 'ok', text: `路径：${c.path}` })
    return out
  }
  const t = cur.value
  if (!t) return out
  if (!t.id) out.push({ kind: 'err', text: '缺少 id' })
  if (!t.trigger?.phase) out.push({ kind: 'err', text: '缺少 trigger.phase' })
  if (!t.effects?.length) out.push({ kind: 'err', text: 'effects 为空 → 后端将拒绝注册' })
  const bad = (t.effects || []).filter((e: any) => e.op && !ops.value.includes(e.op))
  if (bad.length) out.push({ kind: 'err', text: 'op 不在白名单：' + bad.map((e: any) => e.op).join(',') })
  const noOp = (t.effects || []).filter((e: any) => !e.op)
  if (noOp.length) out.push({ kind: 'warn', text: `${noOp.length} 个效果未声明 op → 只能匹配内置 type，否则不生效` })
  if (t.params?.requires_ownership !== true) out.push({ kind: 'warn', text: '未开启 requires_ownership → 所有单位都会触发' })
  if (!out.length) out.push({ kind: 'ok', text: '校验通过，可保存' })
  return out
})

async function load() {
  try {
    const { data } = await apiClient.get('/combat-glossary/tag-config')
    tags.value = data?.tags || {}
    checks.value = data?.checks || {}
    builtinIds.value = data?.builtinIds || []
    phases.value = data?.phases || []
    ops.value = data?.ops || []
  } catch (e: any) {
    alert('读取 tag-config 失败：' + (e?.message || e))
  }
}

function select(id: string) { curId.value = id; simOut.value = null }

function newItem() {
  if (tab.value === 'checks') {
    const k = 'new_check_' + Date.now().toString().slice(-4)
    checks.value[k] = { path: 'target.hp', label: '' }
    curId.value = k
  } else {
    const id = 'new_tag_' + Date.now().toString().slice(-4)
    tags.value[id] = {
      id, name: '新词条', trigger: { phase: phases.value[0] || 'on_damage_taken' },
      conditions: { required: [] }, effects: [{ type: 'custom', op: 'addDamage', value: 0 }],
      params: { priority: 10, requires_ownership: true, owner: 'caster' },
    }
    curId.value = id
  }
}

function renameCheck(v: string) {
  const old = curId.value
  if (!v || v === old) return
  checks.value[v] = checks.value[old]
  delete checks.value[old]
  curId.value = v
}

function addCond() { cur.value?.conditions.required.push({ check: 'target_hp', operator: '<', value: 5 }) }
function delCond(i: number) { cur.value?.conditions.required.splice(i, 1) }
function addEff() { cur.value?.effects.push({ type: 'custom', op: 'addDamage', value: 0 }) }
function delEff(i: number) { cur.value?.effects.splice(i, 1) }

async function save() {
  if (validMsgs.value.some((m) => m.kind === 'err')) {
    alert('校验未通过，已阻止保存')
    return
  }
  try {
    const payload: any = {}
    if (tab.value === 'tags') payload.tags = cur.value ? { [curId.value]: cur.value } : tags.value
    else payload.checks = curCheck.value ? { [curId.value]: curCheck.value } : checks.value
    const { data } = await apiClient.put('/combat-glossary/tag-config', payload)
    if (data?.errors?.length) alert('已保存，但有非法定义被跳过：' + JSON.stringify(data.errors))
    else alert('已保存（10s 内热装载生效）')
    await load()
  } catch (e: any) {
    alert('保存失败：' + (e?.response?.data?.message || e?.message || e))
  }
}

async function runSimulate() {
  try {
    let ctx: any = {}
    try { ctx = JSON.parse(simCtxText.value || '{}') } catch { alert('试跑上下文不是合法 JSON'); return }
    const { data } = await apiClient.post('/combat-glossary/tag-config/simulate', {
      phase: cur.value?.trigger?.phase || phases.value[0],
      context: ctx,
      tags: cur.value ? { [curId.value]: cur.value } : undefined,
      checks: checks.value,
    })
    simOut.value = data
  } catch (e: any) {
    alert('试跑失败：' + (e?.response?.data?.message || e?.message || e))
  }
}

onMounted(load)
defineExpose({ load })
</script>

<style scoped>
.tcp-root { display: flex; flex-direction: column; height: 100%;
  color: #ffe9c2; font-size: 12px; background: rgba(10, 22, 40, .92); }
.tcp-head { display: flex; align-items: center; gap: 10px; padding: 10px 12px;
  border-bottom: 1px solid rgba(255, 176, 0, .2); }
.tcp-title { color: #ffb000; font-weight: 600; }
.tcp-sub { color: #8ba0c0; font-size: 11px; }
.tcp-tabs { margin-left: auto; display: flex; gap: 6px; }
.tcp-tab { background: transparent; border: 1px solid rgba(255, 176, 0, .25); color: #ffd597;
  border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 11px; }
.tcp-tab.on { background: rgba(255, 176, 0, .18); border-color: #ffb000; color: #fff; }
.tcp-body { flex: 1; display: grid; grid-template-columns: 210px 1fr 300px; gap: 8px; padding: 8px; min-height: 0; }
.tcp-col { background: rgba(14, 22, 40, .72); border: 1px solid rgba(255, 176, 0, .2);
  border-radius: 10px; display: flex; flex-direction: column; min-height: 0; }
.tcp-colhead { display: flex; align-items: center; padding: 7px 9px; color: #ffd597; font-size: 11px;
  border-bottom: 1px solid rgba(255, 176, 0, .15); }
.tcp-mini { margin-left: auto; background: rgba(255, 176, 0, .15); border: 1px solid rgba(255, 176, 0, .3);
  color: #ffd597; border-radius: 5px; padding: 2px 7px; cursor: pointer; font-size: 11px; }
.tcp-scroll { flex: 1; overflow: auto; padding: 8px; }
.tcp-item { display: flex; align-items: center; gap: 6px; padding: 6px 8px; margin-bottom: 5px;
  border: 1px solid rgba(255, 176, 0, .18); border-radius: 6px; cursor: pointer; }
.tcp-item:hover { border-color: rgba(255, 176, 0, .5); }
.tcp-item.sel { background: rgba(255, 176, 0, .14); border-color: #ffb000; }
.tcp-item.ro { cursor: default; opacity: .75; }
.tcp-badge { font-style: normal; font-size: 10px; padding: 1px 6px; border-radius: 8px; margin-left: auto; }
.tcp-badge.gray { color: #8ba0c0; border: 1px solid rgba(139, 160, 192, .4); }
.tcp-badge.gold { color: #ffb000; border: 1px solid rgba(255, 176, 0, .5); }
.tcp-empty, .tcp-hint { color: #8ba0c0; font-size: 11px; padding: 6px 2px; }
.tcp-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.tcp-lb { display: block; color: #8ba0c0; font-size: 11px; margin: 7px 0 3px; }
.tcp-card { border: 1px solid rgba(255, 176, 0, .18); border-radius: 8px; padding: 8px; margin-top: 8px; }
.tcp-cardhd { display: flex; color: #ffd597; font-size: 11px; margin-bottom: 6px; }
.tcp-row { display: flex; gap: 5px; align-items: center; margin-bottom: 5px; }
.tcp-x { background: transparent; border: 1px solid rgba(255, 92, 92, .4); color: #ff8f8f;
  border-radius: 4px; cursor: pointer; padding: 2px 6px; }
.tcp-pre { flex: 1; overflow: auto; margin: 0; padding: 8px; background: rgba(6, 12, 24, .8);
  border: 1px solid rgba(255, 176, 0, .15); border-radius: 6px; font-size: 11px; color: #b9cbe6; }
.tcp-sim { flex: none; max-height: 150px; margin-top: 6px; white-space: pre-wrap; }
.tcp-valid { max-height: 130px; overflow: auto; margin: 6px 0; }
.tcp-msg { padding: 5px 7px; border-radius: 5px; margin-bottom: 4px; font-size: 11px; }
.tcp-msg.err { background: rgba(60, 16, 20, .8); color: #ff9a9a; border: 1px solid rgba(255, 92, 92, .35); }
.tcp-msg.warn { background: rgba(60, 48, 16, .8); color: #ffd08a; border: 1px solid rgba(255, 176, 0, .35); }
.tcp-msg.ok { background: rgba(16, 48, 34, .8); color: #8fe3b6; border: 1px solid rgba(62, 207, 142, .35); }
.tcp-actions { display: flex; gap: 6px; margin-top: 6px; }
.tcp-btn { flex: 1; background: rgba(255, 176, 0, .12); border: 1px solid rgba(255, 176, 0, .35);
  color: #ffd597; border-radius: 6px; padding: 5px; cursor: pointer; }
.tcp-btn.primary { background: #ffb000; color: #0a1628; font-weight: 600; border-color: #ffb000; }
input, select, textarea { width: 100%; background: rgba(6, 12, 24, .85); color: #ffe9c2;
  border: 1px solid rgba(255, 176, 0, .22); border-radius: 5px; padding: 4px 6px; font-size: 11px; }
textarea { font-family: inherit; resize: vertical; }
</style>
