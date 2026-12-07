<template>
  <div class="gt-root" :class="{ simopen: !!simKey }">
    <header class="gt-head">
      <div>
        <div class="gt-title">词条总览 · 混合编辑台</div>
        <div class="gt-sub">表格骨架 · 管线验算 · 卡面预览 —— 挂点徽章由引擎契约清单驱动 <span class="gt-ctr" :title="contractTip">{{ contractBadge }}</span></div>
      </div>
      <span class="gt-sub gt-head-ops">
        <button class="gt-btn" @click="goCrystal">⬡ 晶体编辑器（结构编辑）</button>
        <button class="gt-btn gt-btn-save" :disabled="!dirtyCount" @click="saveAll">保存{{ dirtyCount ? '（' + dirtyCount + ' 项改动）' : '' }}</button>
        <span class="gt-msg" :class="{show: msg}">{{ msg }}</span>
      </span>
    </header>

    <div class="gt-toolbar">
      <input class="gt-in gt-search" type="text" v-model="q" placeholder="搜索名称 / 描述 / 键…" />
      <select class="gt-in" v-model="catF">
        <option value="">全部类别</option>
        <option v-for="c in cats" :key="c" :value="c">{{ catCN(c) }}</option>
      </select>
      <select class="gt-in" v-model="linkF">
        <option value="">全部挂点状态</option>
        <option value="linked">连通（接入管线）</option>
        <option value="broken">断链（路由待接线）</option>
        <option value="legacy">旧路径（target_stat）</option>
        <option value="builtin">引擎内置（硬编码消费）</option>
        <option value="stub">占位草稿（待迁移）</option>
        <option value="empty">空效果</option>
      </select>
      <span class="gt-sep"></span>
      <label class="gt-chk"><input type="checkbox" :checked="allSel" @change="toggleAll" /> 全选本页</label>
      <label class="gt-chk" title="同名双表示：英文键为运行时权威定义，中文键为词条卡设计稿"><input type="checkbox" v-model="showSpecCopies" /> 显示设计稿副本（{{ dupPairs.length }} 对）</label>
      <span class="gt-batch">
        批量改AP
        <input class="gt-in gt-num" type="number" min="0" max="9" v-model.number="batchAp" />
        <button class="gt-btn" :disabled="!selKeys.length && !allSel" @click="applyBatch">应用（{{ selCount }} 条）</button>
      </span>
      <span class="gt-stats">
        共 <b>{{ baseRows.length }}</b> 条<span v-if="dupPairs.length && !showSpecCopies" class="dim">（折叠 {{ dupPairs.length }} 份设计稿）</span> · 连通 <b class="ok">{{ statCount('linked') }}</b> · 断链 <b class="bad">{{ statCount('broken') }}</b> · 旧路径 <b class="warn">{{ statCount('legacy') }}</b> · 内置 <b class="dim">{{ statCount('builtin') }}</b> · 草稿 <b class="warn">{{ statCount('stub') }}</b> · 空 <b class="dim">{{ statCount('empty') }}</b>
      </span>
    </div>

    <div v-if="dupPairs.length" class="gt-dup-tip">
      同名双表示 <b>{{ dupPairs.length }}</b> 对：英文键为<b>运行时权威定义</b>，中文键为词条卡<b>设计稿</b>（含待接线清单）。默认已折叠设计稿副本，勾选「显示设计稿副本」可查看全量 {{ rows.length }} 条。运行时、验算与保存始终按原始键处理，不受折叠影响。
    </div>

    <div v-if="report && ((report.errors || report.failures || []).length || (report.notices || []).length || (report.effectContract && report.effectContract.violations || []).length || (report.effectContract && report.effectContract.unavailable))" class="gt-report">
      <span class="gt-report-hd" @click="reportOpen = !reportOpen">
        加载报告：收录 {{ report.total ?? '—' }} / 编译 {{ report.compiled ?? '—' }} · 告警 {{ (report.notices || []).length }} 项 · 失败 {{ (report.errors || report.failures || []).length }} 项<span v-if="(report.effectContract && report.effectContract.violations || []).length" class="bad"> · 契约拒绝 {{ report.effectContract.violations.length }} 项</span><span v-if="report.effectContract && report.effectContract.unavailable" class="warn"> · 校验器降级（仅告警）</span>
        <em>{{ reportOpen ? '▾ 收起' : '▸ 展开明细' }}</em>
      </span>
      <ul v-if="reportOpen" class="gt-report-list">
        <li v-for="(v, i) in (report.effectContract && report.effectContract.violations) || []" :key="'v' + i" class="bad">[契约拒绝] {{ v.key }}/{{ v.where }}：{{ v.reason }}</li>
        <li v-if="report.effectContract && report.effectContract.unavailable" class="warn">契约校验器不可用：{{ report.effectContract.unavailable }}（仅告警，未拒绝任何词条）</li>
        <li v-for="(f, i) in report.errors || report.failures || []" :key="'f' + i" class="bad">{{ textOf(f) }}</li>
        <li v-for="(n, i) in report.notices || []" :key="'n' + i" class="warn">{{ textOf(n) }}</li>
      </ul>
    </div>

    <div class="gt-table-wrap">
      <table class="gt-table">
        <thead>
          <tr>
            <th class="w-ck"></th>
            <th class="w-name">名称</th>
            <th class="w-cat">类别</th>
            <th class="w-trg">触发</th>
            <th class="w-ap">AP</th>
            <th class="w-rng">射程</th>
            <th class="w-dice">骰子</th>
            <th>效果摘要</th>
            <th class="w-badge">公式挂点</th>
            <th class="w-ops">操作</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="row in paged" :key="row.key">
            <tr class="gt-row" :class="{ open: row.key === expandKey, mod: editOf(row.key).dirty }">
              <td class="w-ck"><input type="checkbox" :checked="selKeys.includes(row.key)" @change="toggleSel(row.key)" /></td>
              <td class="w-name">
                <span class="gt-name" @mouseenter="hover = row.key" @mouseleave="hover = ''">{{ row.raw.name || row.key }}</span>
                <span v-if="isCore(row.key)" class="gt-tag core">核心</span>
                <span v-if="isSpecKey(row.key)" class="gt-tag spec" title="词条卡设计稿副本（含待接线清单），非运行时权威定义">设计稿</span>
                <span v-else-if="!showSpecCopies && specOf[row.key]" class="gt-tag spec-link"
                  :title="'另有设计稿副本 ' + specOf[row.key] + '，点击切到全量视图并展开其六段结构'"
                  @click="openSpecCopy(specOf[row.key])">+设计稿</span>
                <div v-if="hover === row.key" class="gt-card">
                  <div class="gt-card-hd">
                    <b>{{ row.raw.name || row.key }}</b>
                    <span>{{ catCN(rowCat(row)) }}</span>
                  </div>
                  <div class="gt-card-meta">
                    费用 {{ apOf(row.raw) }}AP · {{ rangeOf(row.raw) }} · 触发：{{ triggerCN(trgOf(row.raw)) }}
                  </div>
                  <div v-if="diceOf(row.raw)" class="gt-card-bar">
                    <div v-for="(s, i) in segListOf(row.raw)" :key="i" class="gt-bar-seg" :style="{ flex: Math.max(1, segWidth(s, row.raw)) }"
                      :title="'骰 ' + segLabel(s)">{{ segLabel(s) }}</div>
                  </div>
                  <div class="gt-card-desc">{{ row.raw.description || '（无描述）' }}</div>
                </div>
              </td>
              <td class="w-cat">{{ catCN(rowCat(row)) }}</td>
              <td class="w-trg">{{ triggerCN(trgOf(row.raw)) }}</td>
              <td class="w-ap"><input class="gt-in gt-num" type="number" min="0" max="9"
                  :value="apOf(row.raw)" @change="setAp(row, $event)" /></td>
              <td class="w-rng">{{ rangeOf(row.raw) }}</td>
              <td class="w-dice">{{ diceOf(row.raw) || '—' }}</td>
              <td class="gt-sum">{{ summaryOf(row.raw) }}</td>
              <td class="w-badge"><span class="gt-badge" :class="linkOf(row.raw, row.key).level" :title="linkOf(row.raw, row.key).detail">{{ linkOf(row.raw, row.key).label }}</span></td>
              <td class="w-ops">
                <button class="gt-mini" @click="toggleExpand(row.key)">{{ expandKey === row.key ? '收起' : '六段' }}</button>
                <button class="gt-mini" @click="openSim(row)">验算</button>
              </td>
            </tr>
            <tr v-if="expandKey === row.key" class="gt-detail">
              <td :colspan="10">
                <div class="gt-six">
                  <div class="gt-six-cell">
                    <div class="gt-six-hd">WHEN · 何时</div>
                    <div class="gt-six-bd">{{ triggerCN(trgOf(row.raw)) }}<template v-if="trgOf(row.raw) !== (row.raw.timing || {}).trigger && row.raw.trigger">（{{ row.raw.trigger }}）</template></div>
                  </div>
                  <div class="gt-six-cell">
                    <div class="gt-six-hd">IF · 条件</div>
                    <div class="gt-six-bd">{{ condOf(row.raw) }}</div>
                  </div>
                  <div class="gt-six-cell">
                    <div class="gt-six-hd">ROLL · 骰</div>
                    <div class="gt-six-bd">
                      <template v-if="segListOf(row.raw).length">
                        <div v-for="(s, i) in segListOf(row.raw)" :key="i" class="gt-seg-line">
                          <span class="gt-seg-pt">{{ segLabel(s) }}</span>
                          <span class="gt-seg-lb">{{ s.label || ('分支' + (i + 1)) }}</span>
                          <template v-for="(e, j) in s.effects || []" :key="j">
                            <input v-if="e.value !== undefined" class="gt-in gt-num gt-seg-val" type="number"
                              :value="e.value" @change="setSegVal(row, i, j, $event)" />
                            <span class="gt-seg-eff">{{ effCN(e) }}</span>
                          </template>
                        </div>
                      </template>
                      <span v-else class="dim">无骰分支</span>
                    </div>
                  </div>
                  <div class="gt-six-cell">
                    <div class="gt-six-hd">DO · 效果</div>
                    <div class="gt-six-bd">
                      <div v-for="(e, i) in topEffects(row.raw)" :key="i">{{ effCN(e) }}</div>
                      <span v-if="!topEffects(row.raw).length" class="dim">无直接效果（见挂点徽章）</span>
                    </div>
                  </div>
                  <div class="gt-six-cell">
                    <div class="gt-six-hd">AFTER · 后效</div>
                    <div class="gt-six-bd">
                      <div v-for="(d, i) in durationsOf(row.raw)" :key="i">{{ d }}</div>
                      <span v-if="!durationsOf(row.raw).length" class="dim">即时结算</span>
                    </div>
                  </div>
                  <div class="gt-six-cell">
                    <div class="gt-six-hd">COST · 费用</div>
                    <div class="gt-six-bd">{{ apOf(row.raw) }}AP<template v-if="(row.raw.cost || {}).limit_scope && row.raw.cost.limit_scope !== 'MATCH'"> · {{ row.raw.cost.limit_scope === 'TURN' ? '每回合限一次' : row.raw.cost.limit_scope }}</template></div>
                  </div>
                </div>
                <div class="gt-edit">
                  <label class="gt-edit-row">
                    <span>描述</span>
                    <textarea class="gt-in" rows="2" :value="row.raw.description || ''" @change="setField(row, 'description', $event)"></textarea>
                  </label>
                  <label class="gt-edit-row gt-edit-nr">
                    <span>射程</span>
                    <input class="gt-in gt-num" type="number" min="0" max="9" :value="row.raw.min_range ?? getSkillRangeFields(row.raw).minRange" @change="setField(row, 'min_range', $event)" /> ~
                    <input class="gt-in gt-num" type="number" min="0" max="12" :value="rangeMaxOf(row.raw)" @change="setBonusRange(row, $event)" /> 格
                    <span class="dim" style="margin-left:8px">基准 {{ rangeBaseOf(row.raw) }}（{{ resolveSkillCategory(row.raw) }}）</span>
                    <span class="dim" style="margin-left:8px">原文：{{ row.raw.range_text || '—' }}</span>
                  </label>
                  <div class="gt-edit-row gt-edit-nr" style="flex-wrap:wrap">
                    <span>范围形状</span>
                    <select class="gt-in" :value="row.raw.aoe_mode || ''" @change="setCoverageMode(row, $event)">
                      <option value="">沿用圆形 / 旧配置</option><option value="rect">矩形范围</option><option value="sector">扇形范围</option>
                    </select>
                    <template v-if="row.raw.aoe_mode === 'sector'">
                      <span>沿轴</span><input class="gt-in gt-num" type="number" min="1" step="1" :value="row.raw.aoe_sector?.length ?? 2" @change="setCoverageSector(row, $event)" />
                      <span class="dim">格（±60°，{{ sectorCellCount(row.raw.aoe_sector?.length ?? 2) }} 格；沿轴 2 → 8 格 / 3 → 15 格）</span>
                    </template>
                    <template v-if="row.raw.aoe_mode === 'rect'">
                      <span>宽</span><input class="gt-in gt-num" type="number" min="1" step="1" :value="row.raw.aoe_rect?.width ?? 1" @change="setCoverageRect(row, 'width', $event)" />
                      <span>高</span><input class="gt-in gt-num" type="number" min="1" step="1" :value="row.raw.aoe_rect?.height ?? 1" @change="setCoverageRect(row, 'height', $event)" />
                      <span class="dim">格（以落点为中心，偶数向负方向多一格）</span>
                    </template>
                    <span>固定伤害</span><input class="gt-in gt-num" type="number" min="0" step="1" :value="row.raw.base_damage ?? 0" @change="setBaseDamage(row, $event)" />
                    <label class="gt-chk"><input type="checkbox" :checked="!!row.raw.engine_meta?.fixed_damage" @change="setCoverageMeta(row, 'fixed_damage', $event)" /> 按固定值结算</label>
                    <span>落点范围</span>
                    <select class="gt-in" :value="row.raw.engine_meta?.targeting_range || ''" @change="setCoverageTargeting(row, $event)">
                      <option value="">沿用射程</option><option value="map">全场</option>
                    </select>
                    <span>目标过滤</span>
                    <select class="gt-in" :value="row.raw.aoe_target_filter || 'all'" @change="setCoverageFilter(row, $event)">
                      <option value="all">敌我全部</option><option value="enemy">仅敌方</option><option value="ally">仅友方</option>
                    </select>
                    <label class="gt-chk"><input type="checkbox" :checked="!!row.raw.engine_meta?.include_caster" @change="setCoverageMeta(row, 'include_caster', $event)" /> 包含施法者</label>
                    <label class="gt-chk"><input type="checkbox" :checked="!!row.raw.engine_meta?.once_per_match" @change="setCoverageMeta(row, 'once_per_match', $event)" /> 整场一次</label>
                    <span>免伤技能清单</span>
                    <details class="gt-excl">
                      <summary>
                        <span class="gt-excl-sum" :class="{ warn: rowUnknownExclusions(row).length }">{{ exclusionSummaryOf(row) || '未配置' }}</span>
                        <span class="dim">点击勾选 · 引擎按中文名逐字匹配</span>
                      </summary>
                      <div class="gt-excl-list">
                        <label v-for="c in exclusionCandidates" :key="c.name" class="gt-excl-item" :class="{ on: isRowExclusionChecked(row, c.name) }"
                               :title="c.engineConsumed ? '引擎已消费：可挡下火力覆盖并失效' : '引擎当前不识别该词条为免伤防御'">
                          <input type="checkbox" :checked="isRowExclusionChecked(row, c.name)" @change="toggleRowExclusion(row, c.name)" />
                          <span class="gt-excl-name">{{ c.name }}</span>
                          <em v-if="c.engineConsumed" class="gt-excl-tag">生效</em>
                        </label>
                        <p v-if="!exclusionCandidates.length" class="dim">词条库未载入，暂无候选</p>
                      </div>
                      <div v-if="rowUnknownExclusions(row).length" class="gt-excl-unk">
                        <b>无法识别的条目（{{ rowUnknownExclusions(row).length }}）</b>
                        <div class="dim">词条库里没有同名技能，保存时原样保留；引擎逐字匹配中文名，写错一个字即静默失效。</div>
                        <div v-for="u in rowUnknownExclusions(row)" :key="'unk-' + row.key + '-' + u.index" class="gt-excl-unkrow">
                          <code>{{ u.value }}</code>
                          <button v-if="u.suggestion" type="button" class="gt-excl-fix" @click="adoptRowUnknown(row, u.index)">改为「{{ u.suggestion }}」</button>
                          <button type="button" class="gt-excl-del" @click="dropRowUnknown(row, u.index)">移除</button>
                        </div>
                      </div>
                    </details>
                  </div>
                  <div v-if="row.raw.mechanic_notes" class="gt-notes">机理备注：{{ row.raw.mechanic_notes }}</div>
                  <div v-if="(row.raw.needs_engine_feature || []).length" class="gt-notes warn">待引擎支持：{{ (row.raw.needs_engine_feature || []).join(' · ') }}</div>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <div class="gt-pager" v-if="pages > 1">
        <button class="gt-mini" :disabled="page <= 1" @click="page--">上一页</button>
        <span>{{ page }} / {{ pages }}（{{ rows.length }} 条 · 每页 {{ PAGE }} 条）</span>
        <button class="gt-mini" :disabled="page >= pages" @click="page++">下一页</button>
      </div>
    </div>

    <!-- ★ 管线验算抽屉（方案A） -->
    <div v-if="simKey" class="gt-sim">
      <div class="gt-sim-hd">
        <b>管线验算 · {{ simName }}</b>
        <span class="dim">{{ linkOf(simRow.raw, simRow.key).label }} · {{ linkOf(simRow.raw, simRow.key).detail }}</span>
        <button class="gt-sim-x" @click="simKey = ''">✕</button>
      </div>
      <div class="gt-sim-pipe">
        <span v-for="(st, i) in pipeStages" :key="i" class="gt-stage"
          :class="{ hit: stageHit(st.k), zero: stageVal(st.k) === 0 }"
          :title="st.title">{{ st.label }}<em v-if="stageVal(st.k)">{{ fmt(stageVal(st.k)) }}</em></span>
      </div>
      <div v-if="simSegs.length" class="gt-sim-branch">
        <label>模拟骰分支：
          <select class="gt-in" v-model="simBranch">
            <option value="-1">不掷骰（主干）</option>
            <option v-for="(s, i) in simSegs" :key="i" :value="i">骰 {{ segLabel(s) }} · {{ s.label }}</option>
          </select>
        </label>
      </div>
      <div class="gt-sim-ctl">
        <label v-for="c in simCtrls" :key="c.k" class="gt-sim-row">
          <span>{{ c.label }}</span>
          <input type="range" :min="c.min" :max="c.max" v-model.number="simIn[c.k]" />
          <b>{{ simIn[c.k] }}</b>
        </label>
      </div>
      <div class="gt-sim-stages">
        <div v-for="r in simOut" :key="r.label" class="gt-sim-line" :class="{ last: r.last }">
          <span :class="{ dim: !r.last }">{{ r.label }}</span>
          <b>{{ r.text }}</b>
        </div>
      </div>
      <div class="gt-sim-final">
        <span>保底终伤（未含命中/暴击判定）</span>
        <b>{{ fmt(simFinal) }}</b>
      </div>
      <p class="gt-sim-note">口径：与 damagePipe 主管线一致 —— 机动差 = min(5, 攻机动 − 守有效机动)；地形与克制修正按实战另计，此处按 0 演示。</p>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { glossaryAPI } from '../api/client.js'
// ★ 2026-12-03（N05/N06）：射程一律走唯一真相源（分类基准 + bonus_range），
//   本视图此前读写已废止的 max_range，导致"界面可调但运行时无效"。
import { getSkillRangeFields, resolveSkillCategory, DEFAULT_RANGE_BY_CATEGORY } from '../utils/hexUtils.js'
// ★ 火力覆盖「免伤技能清单」：与晶体编辑台共用同一解析器
//   （候选来自真实词条库，存进 excluded_skills 的必须是中文 name —— 引擎逐字匹配 name）
import { buildExclusionCandidates, exclusionsFromRaw, serializeExclusions, suggestionForUnknown, describeExclusions } from '../battle/glossary/coverageExclusions.js'

const router = useRouter()
const PAGE = 15

const rows = ref([])
const report = ref(null)
const reportOpen = ref(false)
const q = ref('')
const catF = ref('')
const linkF = ref('')
const showSpecCopies = ref(false) // T-44：默认折叠设计稿副本，只显示运行时权威定义
const page = ref(1)
const hover = ref('')
const expandKey = ref('')
const selKeys = ref([])
const batchAp = ref(1)
const msg = ref('')
const simKey = ref('')
const simBranch = ref(-1)
const simIn = reactive({ atk: 14, amob: 6, dmob: 4, def: 3, block: 2, assist: 0, height: 0 })
const edits = reactive({}) // key -> {dirty, fields:{}}

const CORE_KEYS = ['melee_strike', 'ranged_shot', 'shield_wall', 'repair', 'overdrive', 'beam_cannon']

function notify(t) { msg.value = t; clearTimeout(notify._t); notify._t = setTimeout(() => (msg.value = ''), 2600) }
function isCore(k) { return CORE_KEYS.includes(k) }
function editOf(k) { return edits[k] || (edits[k] = { dirty: false }) }
function textOf(x) { return typeof x === 'string' ? x : (x?.message || x?.key || JSON.stringify(x)) }

const contract = ref(null)
const contractDegraded = ref(false)
const contractTip = computed(() => contract.value
  ? '来源：' + contract.value.source + '；锚点从 damagePipe / skillExecutor / buffManager 源码反向提取，与接线探针同源'
    + (contractDegraded.value ? '；当前读盘异常，正在使用上次成功的缓存契约（清单仍与引擎一致）' : '')
  : '未能连接引擎契约接口，当前使用离线兜底清单，徽章仅供参考')
const contractBadge = computed(() => contract.value
  ? '契约 ' + contract.value.fingerprint + ' · ' + contract.value.anchors.length + ' 锚点 / ' + contract.value.handlers.length + ' 处理器 / ' + contract.value.knownPhases.length + ' 相位' + (contractDegraded.value ? ' · 缓存' : '')
  : '契约离线兜底')

onMounted(async () => {
  // 契约与配置并行加载；契约失败不阻断词条展示，降级为离线兜底并显式标注
  glossaryAPI.getContract().then(({ data }) => {
    if (data?.success && data?.contract) {
      contract.value = data.contract
      contractDegraded.value = !!data.degraded
    }
  }).catch(() => {})
  try {
    const { data } = await glossaryAPI.getConfig()
    const raw = data?.glossary?.skills || {}
    report.value = data?.loadReport || null
    rows.value = Object.entries(raw).map(([key, v]) => ({ key, raw: v }))
    notify('已载入 ' + rows.value.length + ' 个词条')
  } catch (e) {
    notify('词条库载入失败：' + (e?.message || e))
  }
})

const cats = computed(() => [...new Set(rows.value.map(rowCat))].sort())
function rowCat(row) { return row.raw.category || row.raw.type || 'other' }
function catCN(c) {
  return ({ melee: '近战', ranged: '远程', passive: '被动', auto: '自动', synergy: '协同', chassis: '底盘', attack: '攻击', active: '主动', faction_attack: '阵营·攻', faction_defense: '阵营·防', faction_ambush: '阵营·袭', other: '其他' })[c] || c
}
function trgOf(raw) {
  const t = (raw.timing || {}).trigger || raw.trigger
  if (t && typeof t === 'string') return t
  return 'manual'
}
function triggerCN(t) {
  return ({ manual: '手动', on_attacked: '受击时', on_damage_dealt: '造成伤害后', post_melee_damage: '近战后', on_kill: '击杀后', on_airdrop_received: '空投后', when_both_in_range: '双方射程内', passive: '常驻' })[t] || t
}
function apOf(raw) { return raw.ap_cost ?? (raw.cost || {}).ap ?? 1 }
function rangeOf(raw) {
  if (raw.engine_meta?.targeting_range === 'map') return '全场'
  if (raw.range_text) return raw.range_text
  const f = getSkillRangeFields(raw)
  return f.maxRange === f.minRange ? f.maxRange + '格' : f.minRange + '~' + f.maxRange + '格'
}
function diceOf(raw) {
  const r = raw.roll || {}
  if (r.dice_type) return r.dice_type
  if ((r.segments || []).length) return 'd6'
  return ''
}
function segListOf(raw) { return ((raw.roll || {}).segments || []) }
function segLabel(s) {
  if (s.lower != null && s.upper != null) return s.lower === s.upper ? String(s.lower) : s.lower + '–' + s.upper
  if (Array.isArray(s.points)) return s.points.join('/')
  return '?'
}
function segWidth(s, raw) {
  const m = /(\d+)d(\d+)/.exec(diceOf(raw) || '')
  const sides = m ? +m[2] : 6
  if (s.lower != null && s.upper != null) return Math.max(1, s.upper - s.lower + 1)
  return Math.max(1, (s.points || [1]).length)
}
function topEffects(raw) { return raw.effects || [] }
function effCN(e) {
  if (!e || typeof e !== 'object') return String(e)
  if (e.type === 'trigger_entry') return '→ 转发子词条「' + (e.entry_key || '?') + '」'
  if (e.type === 'status' || e.type === 'apply_status') {
    if (e.applies_on) return '状态：' + appliesCN(e.applies_on) + ' ' + (e.value > 0 ? '+' : '') + e.value + (e.duration ? ' · ' + e.duration + '回合' : '')
    if (e.target_stat) return '状态（旧路径）：' + e.target_stat + ' ' + (e.value > 0 ? '+' : '') + (e.value ?? 0)
    return '状态原子'
  }
  if (e.type === 'damage' || e.type === 'direct_damage' || e.type === 'direct_damage_split') return '直伤 ' + (e.flat_value ?? e.value ?? '?')
  if (e.type === 'heal') return '治疗 ' + (e.value ?? '?')
  if (e.type === 'damage_reduction') return '减伤 ' + (e.value ?? '?')
  return e.type
}
function appliesCN(a) {
  // 中文文案以后端引擎契约为准；离线兜底仅覆盖最基本的显示
  const fromEngine = (contractOf().anchorLabels || {})[a]
  return fromEngine || ({ damage_taken: '受伤侧', damage_dealt: '输出侧', mobility: '机动', attack: '攻击', defense: '防御' })[a] || a
}
function durationsOf(raw) {
  const out = []
  ;(topEffects(raw) || []).forEach(e => { if (e?.duration) out.push((e.label || e.applies_on || e.type) + ' 持续' + e.duration + '回合') })
  segListOf(raw).forEach(s => (s.effects || []).forEach(e => { if (e?.duration) out.push((s.label || '分支') + '·' + (e.applies_on || e.type) + ' 持续' + e.duration + '回合') }))
  return out
}
function summaryOf(raw) {
  const segs = segListOf(raw)
  if (segs.length) return segs.map(s => segLabel(s) + ' ' + (s.label || '')).join(' / ')
  const t = topEffects(raw)
  if (t.length) return t.map(effCN).join('；')
  const meta = raw.engine_meta || {}
  if (meta.base_damage) return '内置直伤 ' + meta.base_damage
  if (meta.reduction || raw.reduction) return '内置减伤 ' + (meta.reduction ?? raw.reduction)
  if (raw.mechanic_notes) return raw.mechanic_notes.slice(0, 40)
  return '（无效果声明）'
}
function condOf(raw) {
  const bits = []
  const rf = getSkillRangeFields(raw)
  if (raw.engine_meta?.targeting_range === 'map') bits.push('落点全场')
  else if (raw.range_text) bits.push(raw.range_text)
  else bits.push('射程' + rf.minRange + '~' + rf.maxRange)
  if (raw.aoe && (raw.aoe.spread > 0 || raw.aoe.radius > 0)) bits.push('范围半径' + (raw.aoe.spread || raw.aoe.radius))
  if (raw.map_cannon && Object.keys(raw.map_cannon.directions || {}).length) bits.push('定向扇射')
  const meta = raw.engine_meta || {}
  if (meta.requires_stealth) bits.push('需隐匿')
  if (meta.requires_unmoved) bits.push('需未移动')
  if (meta.requires_skip_move) bits.push('需舍弃移动')
  return bits.join(' · ')
}

// ---- 公式挂点徽章：以引擎契约清单（engineContract.cjs）为唯一真相源 ----
// 旧实现硬编码「骰分支内 applies_on 状态 = 断链」，引擎侧 status 路由修复后仍在误报；
// 现在改为「声明了锚点但消费端清单未收录 = 断链」，锚点/处理器/相位全部来自后端契约。
// 离线兜底：契约接口不可用时仍能展示，但头部会明确标注，避免误以为已接线。
const FALLBACK_CONTRACT = {
  anchors: ['attack', 'attack_debuff_target', 'damage_dealt', 'damage_taken', 'defense', 'mobility'],
  anchorLabels: { attack: '攻击', attack_debuff_target: '攻击削弱', damage_dealt: '输出侧增伤', damage_taken: '受伤侧易伤', defense: '防御', mobility: '机动' },
  handlers: [], execPhases: ['DO', 'AFTER', 'COST'], placeholderTrees: [],
}
function contractOf() { return contract.value || FALLBACK_CONTRACT }

function linkOf(raw, key) {
  const C = contractOf()
  const anchorSet = new Set(C.anchors || [])
  const handlerSet = new Set(C.handlers || [])
  const labels = C.anchorLabels || {}
  const execPhases = C.execPhases || ['DO', 'AFTER', 'COST']
  const anchors = []
  const broken = []
  let legacy = false, hasHandlerEffect = false
  const meta = raw.engine_meta || {}
  const walk = (effs) => (effs || []).forEach(e => {
    if (!e || typeof e !== 'object') return
    const t = e.type
    if ((t === 'status' || t === 'apply_status') && e.applies_on) {
      if (anchorSet.has(e.applies_on)) anchors.push(labels[e.applies_on] || e.applies_on)
      else broken.push(e.applies_on)
    } else if ((t === 'status' || t === 'apply_status') && (e.target_stat || e.stat_type || e.stat)) {
      legacy = true
    } else if (t === 'damage' || t === 'direct_damage' || t === 'direct_damage_split') {
      anchors.push('直伤')
    } else if (t === 'damage_reduction') {
      anchors.push('减免')
    } else if (typeof t === 'string' && (handlerSet.has(t) || t === 'trigger_entry')) {
      hasHandlerEffect = true
    }
  })
  walk(topEffects(raw))
  // 只扫描 DO/AFTER/COST 段：WHEN/IF/ROLL 是声明原子，引擎明确不做副作用
  ;(raw.tree || []).forEach(n => {
    if (!n || typeof n !== 'object') return
    if (execPhases.includes(n.phase)) walk(n.atoms)
    walk(n.effects)
  })
  segListOf(raw).forEach(s => walk(s.effects))
  if (meta.base_damage || raw.base_damage) anchors.push('基础攻击覆盖')
  if (meta.reduction || raw.reduction) anchors.push('减免')
  if (meta.sniper_mobility_reduction) anchors.push('机动差')
  if (meta.trigger === 'skip_mobility' || meta.requires_skip_move) anchors.push('机动差')
  const uniq = [...new Set(anchors)]
  const isStub = (C.placeholderTrees || []).includes(key)
  // 真实断链：声明了锚点但引擎消费端不存在（不再按「是否在骰分支里」硬编码猜测）
  if (broken.length) return {
    level: 'broken', label: '断链·待接线',
    detail: '以下锚点不在引擎消费端清单：' + [...new Set(broken)].join('、') + '（请检查 damagePipe / skillExecutor 是否接线）',
  }
  if (uniq.length) return {
    level: 'linked', label: '连通',
    detail: '接入伤害管线：' + uniq.join('、') + (isStub ? '；另含迁移占位树（引擎明确跳过）' : ''),
  }
  // 占位树在 bridge 里整棵跳过，优先于「旧路径」标注，避免把不生效的草稿当成有效路径
  if (isStub) return {
    level: 'stub', label: '占位草稿',
    detail: '2026-09-21 迁移占位树：DO 段全为 value=0 占位原子，configTagBridge 明确跳过，非缺陷',
  }
  if (legacy) return {
    level: 'legacy', label: '旧路径',
    detail: '仅 target_stat 旧状态路径（有效属性计算消费），未挂主管线',
  }
  if ((raw.tree || []).length || meta.type || hasHandlerEffect) return {
    level: 'builtin', label: '引擎内置',
    detail: '由核心内置逻辑或已注册 Handler 消费，不走通用状态锚点',
  }
  return { level: 'empty', label: '空效果', detail: '未声明任何效果，仅有描述文本' }
}

// ---- T-44 展示层去重 ----
// R1 硬约束：rows.value 永远保持全量 49 条 {key, raw}，绝不裁剪/合并。
// saveAll / simRow / hover / linkOf / applyBatch 一律按原始 row.key 取数，
// 去重只作用于下面这个展示层 computed，因此保存与验算不受任何影响。
const dupPairs = computed(() => (contract.value && contract.value.duplicatePairs) || [])
const specKeySet = computed(() => new Set(dupPairs.value.flatMap(p => p.specKeys || [])))
const specOf = computed(() => {
  const m = {}
  dupPairs.value.forEach(p => (p.specKeys || []).forEach(k => { m[p.authoritativeKey] = k }))
  return m
})
function isSpecKey(k) { return specKeySet.value.has(k) }
const baseRows = computed(() => {
  // 契约离线兜底（contract=null）时不做任何折叠，安全降级为全量 49 条
  if (showSpecCopies.value || !dupPairs.value.length) return rows.value
  const s = q.value.trim().toLowerCase()
  return rows.value.filter(r => {
    if (!specKeySet.value.has(r.key)) return true
    // 设计稿副本默认折叠；主动搜索到其键名/名称时临时露出，保证两套定义都可被搜到
    return !!s && (r.key.toLowerCase().includes(s) || (r.raw.name || '').toLowerCase().includes(s))
  })
})
// 折叠视图下点「+设计稿」：切到全量视图、清筛选、定位到该行所在页并展开六段。
// 直接 toggleExpand(specKey) 无效——该行不在折叠后的 paged 里，六段行不会渲染。
function openSpecCopy(specKey) {
  showSpecCopies.value = true
  q.value = ''; catF.value = ''; linkF.value = ''
  expandKey.value = specKey
  const idx = rows.value.findIndex(r => r.key === specKey)
  page.value = Math.max(1, Math.floor(idx / PAGE) + 1)
}

// ---- 过滤 / 分页 / 勾选 ----
const filtered = computed(() => baseRows.value.filter(r => {
  if (catF.value && rowCat(r) !== catF.value) return false
  if (linkF.value && linkOf(r.raw, r.key).level !== linkF.value) return false
  const s = q.value.trim()
  if (s) {
    const hay = (r.key + ' ' + (r.raw.name || '') + ' ' + (r.raw.description || '')).toLowerCase()
    if (!hay.includes(s.toLowerCase())) return false
  }
  return true
}))
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE)))
// 折叠/展开设计稿、搜索或筛选后把越界页码收敛到有效范围，避免 paged 为空表
watch(pages, (n) => { if (page.value > n) page.value = n })
const paged = computed(() => filtered.value.slice((page.value - 1) * PAGE, page.value * PAGE))
const allSel = computed(() => paged.value.length > 0 && paged.value.every(r => selKeys.value.includes(r.key)))
const selCount = computed(() => selKeys.value.length || (allSel.value ? paged.value.length : 0))
const dirtyCount = computed(() => Object.values(edits).filter(e => e.dirty).length)
function toggleSel(k) { const i = selKeys.value.indexOf(k); i >= 0 ? selKeys.value.splice(i, 1) : selKeys.value.push(k) }
function toggleAll() { allSel.value ? paged.value.forEach(r => { const i = selKeys.value.indexOf(r.key); if (i >= 0) selKeys.value.splice(i, 1) }) : paged.value.forEach(r => { if (!selKeys.value.includes(r.key)) selKeys.value.push(r.key) }) }
function statCount(level) { return baseRows.value.filter(r => linkOf(r.raw, r.key).level === level).length }
function toggleExpand(k) { expandKey.value = expandKey.value === k ? '' : k }

// ---- 编辑（轻量面：描述/AP/射程/分支数值；结构性编辑走晶体编辑器） ----
function markDirty(row, field, val) {
  row.raw[field] = val
  const e = editOf(row.key)
  e.dirty = true
}
function setAp(row, ev) {
  const v = Math.max(0, Math.min(9, Number(ev.target.value) || 0))
  ev.target.value = v
  row.raw.ap_cost = v
  if (row.raw.cost) row.raw.cost.ap = v
  editOf(row.key).dirty = true
}
function setField(row, field, ev) { markDirty(row, field, ev.target.value) }
// ★ 2026-12-03（N06）：射程最大值的唯一可编辑落点是 bonus_range（加法模型），绝不写 max_range。
//   加法模型：maxRange = 分类基准(melee=1 / ranged=3 / auto=0) + bonus_range。
//   历史缺陷：本列写 max_range，而引擎运行时只读"基准+bonus_range"，完全不读 max_range
//   → 表现为"界面改了射程、实战不生效"。写入时顺带清掉废止的绝对字段，避免二者并存再漂移。
const ABOLISHED_RANGE_FIELDS = ['max_range', 'range_max', 'cast_range', 'range']
function rangeBaseOf(raw) {
  const cat = resolveSkillCategory(raw)
  return Number(DEFAULT_RANGE_BY_CATEGORY[cat] ?? 1)
}
function rangeMaxOf(raw) {
  return getSkillRangeFields(raw).maxRange
}
function setBonusRange(row, ev) {
  const base = rangeBaseOf(row.raw)
  const want = Math.max(0, Math.min(12, Number(ev.target.value) || 0))
  row.raw.bonus_range = want - base
  for (const f of ABOLISHED_RANGE_FIELDS) { if (f in row.raw) delete row.raw[f] }
  ev.target.value = want
  editOf(row.key).dirty = true
}
function setSegVal(row, si, ei, ev) {
  const seg = segListOf(row.raw)[si], e = (seg.effects || [])[ei]
  if (!e) return
  e.value = Number(ev.target.value) || 0
  editOf(row.key).dirty = true
}
function applyBatch() {
  const keys = selKeys.value.length ? selKeys.value : paged.value.map(r => r.key)
  let n = 0
  keys.forEach(k => {
    const row = rows.value.find(r => r.key === k)
    if (!row || isCore(k)) return
    row.raw.ap_cost = batchAp.value
    if (row.raw.cost) row.raw.cost.ap = batchAp.value
    editOf(k).dirty = true
    n++
  })
  notify('已对 ' + n + ' 条设置AP=' + batchAp.value + '（保存后生效）')
}
function positiveInt(v, label) {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1) throw new Error(label + '必须为正整数')
  return n
}
function setCoverageMode(row, ev) {
  row.raw.aoe_mode = ev.target.value || undefined
  if (row.raw.aoe_mode === 'rect') {
    row.raw.aoe_rect = { width: positiveInt(row.raw.aoe_rect?.width ?? 1, '矩形宽'), height: positiveInt(row.raw.aoe_rect?.height ?? 1, '矩形高') }
  }
  // ★ M58：扇形（《扇式候选对比-2026-12-05》A 案）——沿轴长度是必填项，
  //   缺省给 2（与《词条设计》4.1「扇形 2 格」一致）
  if (row.raw.aoe_mode === 'sector') {
    row.raw.aoe_sector = { length: positiveInt(row.raw.aoe_sector?.length ?? 2, '扇形沿轴长度') }
  }
  editOf(row.key).dirty = true
}
/** 扇形格数 = (L+1)² − 1，与内核 enumerateSectorCells 同口径（仅用于界面提示） */
function sectorCellCount(length) {
  const L = Number(length)
  if (!Number.isInteger(L) || L < 1) return '?'
  return (L + 1) * (L + 1) - 1
}
function setCoverageSector(row, ev) {
  try {
    const value = positiveInt(ev.target.value, '扇形沿轴长度')
    row.raw.aoe_sector = { ...(row.raw.aoe_sector || {}), length: value }
    editOf(row.key).dirty = true
  } catch (e) { ev.target.value = row.raw.aoe_sector?.length ?? 2; notify(e.message) }
}
function setCoverageRect(row, field, ev) {
  try {
    const value = positiveInt(ev.target.value, field === 'width' ? '矩形宽' : '矩形高')
    row.raw.aoe_rect = { ...(row.raw.aoe_rect || {}), width: row.raw.aoe_rect?.width ?? 1, height: row.raw.aoe_rect?.height ?? 1, [field]: value }
    editOf(row.key).dirty = true
  } catch (e) { ev.target.value = row.raw.aoe_rect?.[field] ?? 1; notify(e.message) }
}
function setBaseDamage(row, ev) {
  const value = Number(ev.target.value)
  if (!Number.isFinite(value) || value < 0) { ev.target.value = row.raw.base_damage ?? 0; notify('固定伤害必须为不小于零的数值'); return }
  row.raw.base_damage = value; editOf(row.key).dirty = true
}
function setCoverageFilter(row, ev) {
  if (!['all', 'enemy', 'ally'].includes(ev.target.value)) { notify('请选择有效的目标过滤方式'); return }
  row.raw.aoe_target_filter = ev.target.value; editOf(row.key).dirty = true
}
function setCoverageMeta(row, field, ev) {
  row.raw.engine_meta = { ...(row.raw.engine_meta || {}), [field]: !!ev.target.checked }
  editOf(row.key).dirty = true
}
function setCoverageTargeting(row, ev) {
  const meta = { ...(row.raw.engine_meta || {}) }
  if (ev.target.value === 'map') meta.targeting_range = 'map'
  else delete meta.targeting_range
  row.raw.engine_meta = meta
  editOf(row.key).dirty = true
}
// ---- 免伤技能：勾选态由 row.raw.engine_meta.excluded_skills 反算（不另存状态，避免双源漂移）----
// 候选 = 当前词条库（按 name 去重，与晶体编辑台同一函数）
const exclusionCandidates = computed(() => buildExclusionCandidates(Object.fromEntries(rows.value.map(r => [r.key, r.raw]))))
function rowExclusions(row) { return exclusionsFromRaw(row.raw.engine_meta?.excluded_skills, exclusionCandidates.value) }
function isRowExclusionChecked(row, name) { return rowExclusions(row).some(e => e.known && e.value === name) }
/** 摘要与勾选同源：都走 exclusionsFromRaw（name 解析结果），不会再出现「一边 name 一边 key」 */
function exclusionSummaryOf(row) { return describeExclusions(rowExclusions(row)) }
function rowUnknownExclusions(row) {
  return rowExclusions(row).map((e, index) => ({ ...e, index })).filter(e => !e.known)
    .map(e => ({ ...e, suggestion: suggestionForUnknown(e.value, exclusionCandidates.value) }))
}
function writeRowExclusions(row, entries) {
  row.raw.engine_meta = { ...(row.raw.engine_meta || {}), excluded_skills: serializeExclusions(entries) }
  editOf(row.key).dirty = true
}
function knownRowEntry(name) {
  const c = exclusionCandidates.value.find(x => x.name === name)
  return { value: name, known: true, key: c?.key || '', name, engineConsumed: !!c?.engineConsumed }
}
function toggleRowExclusion(row, name) {
  const entries = rowExclusions(row)
  const idx = entries.findIndex(e => e.known && e.value === name)
  if (idx >= 0) entries.splice(idx, 1)
  else entries.push(knownRowEntry(name))
  writeRowExclusions(row, entries)
}
/** 脏数据（存的是词条 key）→ 一键改为引擎认的中文名；只改这一条 */
function adoptRowUnknown(row, index) {
  const entries = rowExclusions(row)
  const e = entries[index]
  if (!e || e.known) return
  const name = suggestionForUnknown(e.value, exclusionCandidates.value)
  if (!name) return
  entries.splice(index, 1, knownRowEntry(name))
  writeRowExclusions(row, entries)
}
function dropRowUnknown(row, index) {
  const entries = rowExclusions(row)
  const e = entries[index]
  if (!e || e.known) return
  entries.splice(index, 1)
  writeRowExclusions(row, entries)
}
function validateCoverageConfigs() {
  const dirtyKeys = new Set(Object.entries(edits).filter(([, e]) => e.dirty).map(([k]) => k))
  rows.value.forEach(r => {
    if (!dirtyKeys.has(r.key)) return
    if (r.raw.aoe_mode === 'rect') {
      positiveInt(r.raw.aoe_rect?.width, '矩形宽'); positiveInt(r.raw.aoe_rect?.height, '矩形高')
    }
    // ★ M58：扇形长度不合法时内核会显式抛 RangeError，保存前先拦，免得存进一份跑不起来的配置
    if (r.raw.aoe_mode === 'sector') {
      positiveInt(r.raw.aoe_sector?.length, '扇形沿轴长度')
    }
    const dmg = Number(r.raw.base_damage ?? 0)
    if (!Number.isFinite(dmg) || dmg < 0) throw new Error('固定伤害必须为不小于零的数值')
    if (!['all', 'enemy', 'ally'].includes(r.raw.aoe_target_filter || 'all')) throw new Error('目标过滤方式无效')
  })
}
async function saveAll() {
  try {
    validateCoverageConfigs()
    const skills = {}
    rows.value.forEach(r => { skills[r.key] = r.raw })
    const { data } = await glossaryAPI.saveConfig({ skills })
    if (data && data.success === false) throw new Error(data.error || '保存失败')
    Object.values(edits).forEach(e => (e.dirty = false))
    notify('已保存 ' + Object.keys(skills).length + ' 条到数据库')
  } catch (e) { notify('保存失败：' + (e?.message || e)) }
}

// ---- 管线验算（方案A：13 阶段主管线实算） ----
const simRow = computed(() => rows.value.find(r => r.key === simKey.value) || { raw: {} })
const simName = computed(() => simRow.value.raw.name || simKey.value)
const simSegs = computed(() => segListOf(simRow.value.raw))
const stageNames = ['base_attack', 'mobility_diff', 'temp_attack', 'extras', 'attack_total', 'height', 'terrain', 'defense', 'penalty', 'reduction', 'status_delta', 'final_damage', 'crit']
const pipeStages = [
  { k: 'base_attack', label: '基础攻击', title: '近战取格斗 / 远程取射击；固定伤害词条直接覆盖' },
  { k: 'mobility_diff', label: '机动差', title: 'min(5, 攻有效机动 − 守有效机动)，下限不封' },
  { k: 'temp_attack', label: '临时攻击', title: '基础攻击 + 机动差' },
  { k: 'extras', label: '额外值', title: '助攻等增伤状态的累加器' },
  { k: 'attack_total', label: '攻击合计', title: '临时攻击 + 额外值' },
  { k: 'height', label: '高地', title: '每差 1 高度给予 height_bonus_per_diff 加成' },
  { k: 'terrain', label: '地形', title: '地形×伤害种类修正（按实战另计）' },
  { k: 'defense', label: '防御', title: '守方防御减免' },
  { k: 'penalty', label: '克制', title: '武器种类克制惩罚' },
  { k: 'reduction', label: '减免', title: '装备/技能伤害减免（如格挡）' },
  { k: 'status_delta', label: '状态增减', title: '受伤侧易伤等骰分支状态注入' },
  { k: 'final_damage', label: '终伤', title: '以上各阶段合计' },
  { k: 'crit', label: '暴击', title: '由命中/暴击管线另行判定，此处为保底值' },
]
const simCtrls = [
  { k: 'atk', label: '攻方攻击', min: 1, max: 30 },
  { k: 'amob', label: '攻方机动', min: 0, max: 15 },
  { k: 'dmob', label: '守方机动', min: 0, max: 15 },
  { k: 'def', label: '守方防御', min: 0, max: 10 },
  { k: 'block', label: '守方格挡', min: 0, max: 8 },
  { k: 'assist', label: '攻方助攻', min: 0, max: 8 },
  { k: 'height', label: '高度差', min: -3, max: 3 },
]
function branchEffects() {
  if (simBranch.value < 0) return []
  const seg = simSegs.value[simBranch.value]
  if (!seg) return []
  const out = [...(seg.effects || [])]
  ;(seg.subLanes || []).forEach(sl => (sl.atoms || []).forEach(a => out.push(a)))
  return out
}
function simStages() {
  const raw = simRow.value.raw
  const meta = raw.engine_meta || {}
  const effs = branchEffects()
  let vuln = 0, mobDebuff = 0, flatOverride = null
  effs.forEach(e => {
    if (!e || typeof e !== 'object') return
    if ((e.type === 'status' || e.type === 'apply_status') && e.applies_on === 'damage_taken') vuln += Number(e.value) || 0
    if ((e.type === 'status' || e.type === 'apply_status') && e.applies_on === 'mobility') mobDebuff += Number(e.value) || 0
    if (['damage', 'direct_damage', 'direct_damage_split'].includes(e.type)) flatOverride = Number(e.flat_value ?? e.value) || 0
  })
  const sniper = Number(meta.sniper_mobility_reduction) || 0
  const dmobEff = Math.max(0, simIn.dmob + mobDebuff - sniper)
  const base = flatOverride != null ? flatOverride : (Number(meta.base_damage) || simIn.atk)
  const mobDiff = Math.min(5, simIn.amob - dmobEff)
  const temp = base + mobDiff
  const extras = simIn.assist
  const total = temp + extras
  const height = simIn.height * (Number(meta.height_bonus_per_diff) || 1)
  const defense = -simIn.def
  const penalty = 0
  const reduction = -(Number(meta.reduction ?? raw.reduction) || 0) - simIn.block
  const statusDelta = vuln
  const final = Math.max(0, total + height + defense + penalty + reduction + statusDelta)
  return {
    base_attack: base, mobility_diff: mobDiff, temp_attack: temp, extras,
    attack_total: total, height, terrain: 0, defense, penalty, reduction,
    status_delta: statusDelta, final_damage: final, crit: 0,
    _meta: { vuln, mobDebuff, sniper, flatOverride }
  }
}
function stageVal(k) { return simStages()[k] }
function stageHit(k) {
  const raw = simRow.value.raw, meta = raw.engine_meta || {}
  const effs = branchEffects()
  if (k === 'base_attack') return !!(meta.base_damage || raw.base_damage || effs.some(e => e && ['damage', 'direct_damage', 'direct_damage_split'].includes(e.type)))
  if (k === 'mobility_diff') return !!(meta.sniper_mobility_reduction || meta.requires_skip_move || effs.some(e => e && e.applies_on === 'mobility'))
  if (k === 'extras') return effs.some(e => e && e.applies_on === 'attack')
  if (k === 'reduction') return !!(meta.reduction || raw.reduction)
  if (k === 'status_delta') return effs.some(e => e && e.applies_on === 'damage_taken')
  return false
}
const simOut = computed(() => {
  const s = simStages()
  return [
    { label: '基础攻击', text: fmt(s.base_attack) },
    { label: '机动差（封顶+5）', text: (s.mobility_diff >= 0 ? '+' : '') + fmt(s.mobility_diff) },
    { label: '临时攻击', text: fmt(s.temp_attack) },
    { label: '额外值（助攻）', text: (s.extras >= 0 ? '+' : '') + fmt(s.extras) },
    { label: '高地加成', text: (s.height >= 0 ? '+' : '') + fmt(s.height) },
    { label: '防御减免', text: fmt(s.defense) },
    { label: '装备/技能减免', text: fmt(s.reduction) },
    { label: '状态增减（易伤等）', text: (s.status_delta >= 0 ? '+' : '') + fmt(s.status_delta) },
    { label: '最终伤害', text: fmt(s.final_damage), last: true },
  ]
})
const simFinal = computed(() => simStages().final_damage)
function fmt(n) { return Math.round(Number(n) * 10) / 10 }
function openSim(row) { simKey.value = row.key; simBranch.value = simSegs.value.length ? 0 : -1 }
function goCrystal() { router.push('/glossary-forge-crystal') }
</script>

<style>
.gt-root { --gold: #ffb000; --gold-2: #ffd597; --bg: #0a1628; --panel: rgba(14, 22, 40, .72); --line: rgba(255, 176, 0, .2); --ok: #37e0a0; --bad: #ff6b4a; --warn: #ffc555; }
.gt-root * { box-sizing: border-box; }
.gt-root { min-height: 100vh; background: radial-gradient(1200px 700px at 50% -10%, #16233c 0%, #0a1628 60%), #0a1628; color: #cfe6ff; font-family: -apple-system, "PingFang SC", system-ui, sans-serif; padding-bottom: 60px; }
.gt-head, .gt-toolbar, .gt-report, .gt-table-wrap { margin-left: 172px; margin-right: 14px; }
.gt-root.simopen .gt-table-wrap { margin-right: 404px; transition: margin-right .2s; }
.gt-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 18px; border-radius: 14px; margin-top: 14px; margin-bottom: 14px; background: linear-gradient(180deg, rgba(255, 176, 0, .10), rgba(10, 22, 40, .6)); border: 1px solid rgba(255, 176, 0, .32); }
.gt-title { font-size: 18px; color: #fff; letter-spacing: 1px; }
.gt-sub { font-size: 11.5px; color: var(--gold-2); opacity: .85; }
.gt-ctr { display: inline-block; margin-left: 8px; padding: 1px 8px; border: 1px solid rgba(255, 176, 0, .3); border-radius: 10px; font-size: 10.5px; opacity: .95; cursor: help; }
.gt-head-ops { display: flex; align-items: center; gap: 8px; }
.gt-btn { background: #0e1824; color: var(--gold-2); border: 1px solid rgba(255, 176, 0, .32); border-radius: 8px; padding: 6px 12px; cursor: pointer; font-size: 12px; }
.gt-btn:hover { border-color: var(--gold); background: rgba(255, 176, 0, .15); }
.gt-btn:disabled { opacity: .4; cursor: default; }
.gt-btn-save { border-color: var(--gold); }
.gt-msg { opacity: 0; transition: opacity .3s; min-width: 10px; }
.gt-msg.show { opacity: 1; }
.gt-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 0; margin-bottom: 10px; padding: 10px 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; font-size: 12px; }
.gt-in { background: #0e1824; color: #cfe6ff; border: 1px solid rgba(255, 176, 0, .25); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
.gt-search { width: 180px; }
.gt-num { width: 52px; }
.gt-sep { flex: 0 0 1px; height: 18px; background: var(--line); }
.gt-chk { display: flex; align-items: center; gap: 4px; color: var(--gold-2); }
.gt-batch { display: flex; align-items: center; gap: 6px; color: var(--gold-2); }
.gt-stats { margin-left: auto; color: #9fb0c4; }
.gt-stats b { color: #fff; }
.gt-stats .ok { color: var(--ok); } .gt-stats .bad { color: var(--bad); } .gt-stats .warn { color: var(--warn); } .gt-stats .dim { color: #7fa8c8; }
.dim { opacity: .55; }
.gt-report { margin-top: 0; margin-bottom: 10px; padding: 8px 12px; background: rgba(255, 197, 85, .06); border: 1px solid rgba(255, 197, 85, .25); border-radius: 10px; font-size: 12px; }
.gt-report-hd { cursor: pointer; color: var(--warn); }
.gt-report-list { margin: 6px 0 2px; padding-left: 18px; line-height: 1.7; font-size: 11.5px; color: #9fb0c4; }
.gt-report-list .bad { color: var(--bad); } .gt-report-list .warn { color: var(--warn); }
.gt-table-wrap { margin-top: 0; margin-bottom: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 13px; overflow-x: auto; }
.gt-table { width: 100%; min-width: 900px; border-collapse: collapse; font-size: 12px; table-layout: fixed; }
.gt-table th { text-align: left; font-weight: 500; color: var(--gold); padding: 9px 8px; border-bottom: 1px solid rgba(255, 176, 0, .22); font-size: 11.5px; }
.gt-table td { padding: 7px 8px; border-bottom: 0.5px solid rgba(255, 176, 0, .1); vertical-align: top; }
.gt-row:hover { background: rgba(255, 176, 0, .05); }
.gt-row.open { background: rgba(255, 176, 0, .1); }
.gt-row.mod td:first-child { box-shadow: inset 2px 0 0 var(--warn); }
.w-ck { width: 30px; } .w-name { width: 120px; } .w-cat { width: 58px; } .w-trg { width: 74px; } .w-ap { width: 58px; } .w-rng { width: 76px; } .w-dice { width: 46px; } .w-badge { width: 96px; } .w-ops { width: 108px; }
.gt-name { cursor: default; position: relative; font-weight: 500; color: #fff; }
.gt-tag.core { margin-left: 5px; font-size: 10px; color: #0a1628; background: var(--gold); border-radius: 6px; padding: 1px 5px; vertical-align: 1px; }
.gt-tag.spec { margin-left: 5px; font-size: 10px; color: #0a1628; background: #7fa8c8; border-radius: 6px; padding: 1px 5px; vertical-align: 1px; }
.gt-tag.spec-link { margin-left: 5px; font-size: 10px; color: var(--warn); border: 1px solid var(--warn); border-radius: 6px; padding: 0 5px; vertical-align: 1px; cursor: pointer; }
.gt-tag.spec-link:hover { background: rgba(255, 190, 90, .14); }
.gt-dup-tip { margin: 0 0 10px 172px; padding: 8px 12px; font-size: 12px; line-height: 1.7; color: #b9cde0; background: rgba(127, 168, 200, .08); border-left: 3px solid #7fa8c8; border-radius: 4px; }
.gt-dup-tip b { color: #fff; }
.gt-card { position: absolute; left: 100%; top: -8px; z-index: 40; width: 260px; background: #10203a; border: 1px solid rgba(255, 176, 0, .4); border-radius: 12px; padding: 10px 12px; box-shadow: 0 6px 24px rgba(0, 0, 0, .5); }
.gt-card-hd { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 3px; }
.gt-card-hd b { color: var(--gold); font-size: 14px; }
.gt-card-hd span { font-size: 11px; color: var(--gold-2); opacity: .8; }
.gt-card-meta { font-size: 11px; color: #9fb0c4; margin-bottom: 6px; }
.gt-card-bar { display: flex; height: 20px; border-radius: 6px; overflow: hidden; border: 1px solid rgba(255, 176, 0, .3); margin-bottom: 6px; }
.gt-bar-seg { display: flex; align-items: center; justify-content: center; font-size: 10px; color: #06121f; white-space: nowrap; overflow: hidden; }
.gt-bar-seg:nth-child(odd) { background: #ffb000; }
.gt-bar-seg:nth-child(even) { background: #a06bff; }
.gt-card-desc { font-size: 11px; color: #cfe6ff; line-height: 1.6; max-height: 88px; overflow: hidden; }
.gt-sum { color: #9fb0c4; }
.gt-badge { display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 10px; white-space: nowrap; }
.gt-badge.linked { background: rgba(55, 224, 160, .12); color: var(--ok); border: 1px solid rgba(55, 224, 160, .4); }
.gt-badge.broken { background: rgba(255, 107, 74, .12); color: var(--bad); border: 1px solid rgba(255, 107, 74, .45); }
.gt-badge.legacy { background: rgba(255, 197, 85, .1); color: var(--warn); border: 1px solid rgba(255, 197, 85, .4); }
.gt-badge.builtin { background: rgba(160, 107, 255, .1); color: #c9b1ff; border: 1px solid rgba(160, 107, 255, .4); }
.gt-badge.stub { background: rgba(127, 168, 200, .08); color: #9fb8cc; border: 1px dashed rgba(127, 168, 200, .45); }
.gt-badge.empty { background: rgba(127, 168, 200, .1); color: #7fa8c8; border: 1px solid rgba(127, 168, 200, .35); }
.gt-mini { background: #0e1824; color: var(--gold-2); border: 1px solid rgba(255, 176, 0, .3); border-radius: 6px; padding: 3px 8px; cursor: pointer; font-size: 11px; margin-right: 4px; }
.gt-mini:hover { border-color: var(--gold); }
.gt-detail td { background: rgba(8, 16, 30, .6); padding: 10px 14px 14px; }
.gt-six { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin-bottom: 10px; }
.gt-six-cell { background: rgba(14, 22, 40, .85); border: 1px solid var(--line); border-radius: 10px; padding: 8px; }
.gt-six-hd { font-size: 11px; color: var(--gold); border-bottom: 1px solid rgba(255, 176, 0, .2); padding-bottom: 5px; margin-bottom: 6px; }
.gt-six-bd { font-size: 11.5px; line-height: 1.7; color: #cfe6ff; min-height: 42px; }
.gt-seg-line { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.gt-seg-pt { font-family: ui-monospace, monospace; color: var(--gold-2); }
.gt-seg-lb { color: #fff; }
.gt-seg-val { width: 46px; }
.gt-seg-eff { color: #9fb0c4; }
.gt-edit { display: grid; gap: 8px; }
.gt-edit-row { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--gold-2); }
.gt-edit-row span { flex: none; }
.gt-edit-row .gt-in { flex: 1; }
.gt-edit-nr .gt-in { flex: none; width: 54px; }
.gt-notes { font-size: 11.5px; color: #9fb0c4; line-height: 1.6; }
.gt-notes.warn { color: var(--warn); }
/* ---- 免伤技能多选（候选来自词条库，值存中文 name；与晶体编辑台同一解析器）---- */
.gt-excl { flex: 1 1 260px; min-width: 220px; }
.gt-excl > summary { list-style: none; cursor: pointer; display: flex; align-items: baseline; gap: 6px; padding: 3px 8px; border: 1px solid rgba(255, 176, 0, .25); border-radius: 6px; background: #0e1824; font-size: 12px; }
.gt-excl > summary::-webkit-details-marker { display: none; }
.gt-excl > summary:before { content: '▸'; color: var(--gold-2); font-size: 10px; }
.gt-excl[open] > summary:before { content: '▾'; }
.gt-excl[open] > summary { border-color: var(--gold); }
.gt-excl-sum { color: #fff; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gt-excl-sum.warn { color: var(--warn); }
.gt-excl > summary .dim { font-size: 10px; }
.gt-excl-list { max-height: 168px; overflow-y: auto; margin-top: 5px; padding: 5px 6px; border: 1px solid rgba(255, 176, 0, .2); border-radius: 7px; background: rgba(10, 18, 32, .85); display: flex; flex-direction: column; gap: 2px; }
.gt-excl-list::-webkit-scrollbar { width: 7px; }
.gt-excl-list::-webkit-scrollbar-thumb { background: rgba(255, 176, 0, .32); border-radius: 4px; }
.gt-excl-item { display: flex; align-items: center; gap: 6px; padding: 2px 5px; border-radius: 6px; font-size: 11.5px; color: #9fb0c4; cursor: pointer; border: 1px solid transparent; }
.gt-excl-item:hover { background: rgba(255, 255, 255, .04); }
.gt-excl-item.on { background: rgba(255, 176, 0, .14); border-color: rgba(255, 176, 0, .45); color: #fff; }
.gt-excl-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gt-excl-tag { font-style: normal; font-size: 9px; padding: 0 4px; border-radius: 4px; background: rgba(55, 224, 160, .16); border: 1px solid rgba(55, 224, 160, .45); color: #8ff0c4; }
.gt-excl-unk { margin-top: 6px; padding: 6px; border: 1px dashed rgba(255, 107, 74, .45); border-radius: 7px; font-size: 11px; color: #ffb0b0; background: rgba(255, 107, 74, .06); }
.gt-excl-unk b { font-size: 11px; }
.gt-excl-unk .dim { font-size: 10px; line-height: 1.5; }
.gt-excl-unkrow { display: flex; align-items: center; gap: 5px; margin-top: 4px; }
.gt-excl-unkrow code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: #0a1322; border: 1px solid #5a2233; border-radius: 5px; padding: 1px 5px; color: #ffd0c8; }
.gt-excl-unkrow button { flex: none; font-size: 10px; padding: 1px 6px; border-radius: 5px; cursor: pointer; line-height: 1.5; }
.gt-excl-fix { background: rgba(255, 176, 0, .14); border: 1px solid rgba(255, 176, 0, .45); color: var(--gold-2); }
.gt-excl-fix:hover { background: rgba(255, 176, 0, .26); }
.gt-excl-del { background: #2a1320; border: 1px solid #5a2233; color: #ffb0b0; }
.gt-excl-del:hover { border-color: var(--bad); }
.gt-pager { display: flex; align-items: center; justify-content: center; gap: 12px; padding: 10px; font-size: 12px; color: #9fb0c4; }
.gt-sim { position: fixed; right: 0; top: 0; bottom: 0; width: 380px; z-index: 90; background: #0c1a30; border-left: 1px solid rgba(255, 176, 0, .4); padding: 14px 16px; overflow-y: auto; box-shadow: -8px 0 32px rgba(0, 0, 0, .45); }
.gt-sim-hd { display: flex; align-items: baseline; gap: 10px; margin-bottom: 10px; }
.gt-sim-hd b { color: var(--gold); font-size: 15px; }
.gt-sim-hd .dim { font-size: 11px; }
.gt-sim-x { margin-left: auto; background: none; border: none; color: var(--gold-2); cursor: pointer; font-size: 14px; }
.gt-sim-pipe { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin-bottom: 12px; }
.gt-stage { font-size: 11px; padding: 3px 7px; border-radius: 7px; background: rgba(255, 255, 255, .04); border: 1px solid rgba(127, 168, 200, .25); color: #7fa8c8; }
.gt-stage em { font-style: normal; color: #fff; margin-left: 4px; font-family: ui-monospace, monospace; }
.gt-stage.hit { border-color: var(--gold); color: var(--gold-2); background: rgba(255, 176, 0, .1); }
.gt-stage.zero { opacity: .5; }
.gt-sim-branch { margin-bottom: 10px; font-size: 12px; color: var(--gold-2); }
.gt-sim-ctl { display: grid; gap: 6px; margin-bottom: 12px; }
.gt-sim-row { display: grid; grid-template-columns: 64px 1fr 28px; align-items: center; gap: 8px; font-size: 11.5px; color: #9fb0c4; }
.gt-sim-row b { color: #fff; text-align: right; font-family: ui-monospace, monospace; }
.gt-sim-stages { background: rgba(14, 22, 40, .8); border-radius: 10px; padding: 8px 12px; margin-bottom: 10px; }
.gt-sim-line { display: flex; justify-content: space-between; font-size: 12px; line-height: 2; color: #fff; }
.gt-sim-line .dim { color: #9fb0c4; opacity: 1; }
.gt-sim-line b { font-family: ui-monospace, monospace; }
.gt-sim-line.last { border-top: 0.5px solid rgba(255, 176, 0, .3); font-weight: 500; color: var(--gold); }
.gt-sim-final { display: flex; align-items: baseline; justify-content: space-between; background: rgba(255, 176, 0, .1); border: 1px solid rgba(255, 176, 0, .4); border-radius: 10px; padding: 10px 14px; margin-bottom: 8px; }
.gt-sim-final span { font-size: 11.5px; color: var(--gold-2); }
.gt-sim-final b { font-size: 26px; color: var(--gold); font-family: ui-monospace, monospace; }
.gt-sim-note { font-size: 11px; color: #7fa8c8; line-height: 1.6; }
</style>
