<template>
  <!--
    S1 第一波 / D9：规则数值配置层的「只读」界面入口。
    本波只做两件事：① 一个不显眼的入口按钮；② 中文分组展示任务书 §二 的 13 类数值。
    ★ 只读骨架：不发起任何请求、不调用任何后端接口、不提供写入/编辑控件、不 emit 变更。
      TODO（第二波）：接入后端「规则数值配置层」接口（读取默认值 + 运行时覆盖），
      再把这里的静态展示换成可编辑表单并实现保存；届时由主代理统一接线。
    ★ 决策 D3：界面优先显示中文，配置键名（英文键）一律不露出，只显示中文标签与可读值。
    ★ 红线：本文件不含可执行的射程基准常量表，数值仅以「展示字符串」呈现，
      DEFAULT_RANGE_BY_CATEGORY 仍是唯一真相源（shared-kernel/src/hexMath.ts）。
  -->
  <button
    class="rcp-entry"
    :class="{ 'is-open': open }"
    type="button"
    :title="'规则数值（只读预览）'"
    @click="open = !open"
  >
    <span class="rcp-entry-icon">⚙</span>{{ open ? '收起数值' : '规则数值' }}
  </button>

  <!-- 浮层 Teleport 到 body，避免被父级 overflow:hidden 裁剪；仅用户主动点开时出现 -->
  <Teleport to="body">
    <div v-if="open" class="rcp-mask" @click.self="open = false">
      <section class="rcp-panel" role="dialog" aria-label="规则数值配置（只读）">
        <header class="rcp-head">
          <div>
            <h2 class="rcp-title">规则数值配置</h2>
            <p class="rcp-sub">共 {{ RULES_SNAPSHOT.length }} 类 · 默认值 = 现行行为值（D14：接入后行为零变化）</p>
          </div>
          <button class="rcp-close" type="button" title="关闭" @click="open = false">✕</button>
        </header>

        <div class="rcp-notice">
          <b>只读预览</b>：本波仅展示数值，暂不支持调整。编辑与写入将在第二波接入后端配置接口后开放。
        </div>

        <div class="rcp-body">
          <div v-for="(g, i) in RULES_SNAPSHOT" :key="g.group" class="rcp-group">
            <div class="rcp-group-head">
              <span class="rcp-group-no">{{ String(i + 1).padStart(2, '0') }}</span>
              <span class="rcp-group-name">{{ g.group }}</span>
              <span v-if="g.hint" class="rcp-group-hint">{{ g.hint }}</span>
            </div>
            <div class="rcp-rows">
              <div v-for="row in g.rows" :key="row.label" class="rcp-row">
                <span class="rcp-label">{{ row.label }}</span>
                <span class="rcp-value">{{ row.value }}</span>
              </div>
            </div>
          </div>
        </div>

        <footer class="rcp-foot">
          <span>数值唯一真相源：内核数值配置层（第二波接线） · 当前为本地冻结展示对象</span>
          <button class="rcp-close-btn" type="button" @click="open = false">关闭</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<script setup>
import { ref } from 'vue'

const open = ref(false)

// TODO（第二波）：删除本冻结展示对象，改为从后端「规则数值配置层」接口读取
// （GET 默认值 + 运行时覆盖），并在此组件内实现编辑与保存。当前纯只读、无写入、无请求。
//
// 说明：这里所有 value 都是「已格式化的展示字符串」，故意不写成可执行的射程常量对象，
// 既避免新增第二份射程基准表（任务书 §四.3），也避免把英文键露到界面。
const RULES_SNAPSHOT = Object.freeze([
  {
    group: '射程基准',
    hint: '按攻击类别',
    rows: [
      { label: '近战 / 远程 / 自动', value: '1 / 3 / 0 格' },
      { label: '真相源', value: '内核射程基准表（唯一，不另建副本）' },
    ],
  },
  {
    group: '机动差封顶',
    rows: [{ label: '封顶值', value: '5' }],
  },
  {
    group: '暴击',
    hint: 'D15：默认关闭',
    rows: [
      { label: '开关', value: '关' },
      { label: '触发概率', value: '1/3' },
      { label: '倍率下限 / 上限', value: '0.8 / 1.5' },
    ],
  },
  {
    group: '投骰倍率',
    hint: 'D15：默认开启',
    rows: [
      { label: '开关', value: '开' },
      { label: '六档倍率', value: '0.6 / 0.7 / 0.8 / 0.9 / 1.0 / 1.1' },
    ],
  },
  {
    group: '保底伤害',
    rows: [{ label: '最小值', value: '1' }],
  },
  {
    group: '护甲映射',
    hint: '按攻击类别，可扩展',
    rows: [
      { label: '映射类别', value: '实体 / 光束（禁止布尔值）' },
    ],
  },
  {
    group: '武器克制',
    hint: '按类别固定减数',
    rows: [
      { label: '抗性', value: '−2' },
      { label: '全覆式装甲', value: '−3' },
      { label: '抗性涂层', value: '−3' },
    ],
  },
  {
    group: '防具抵消',
    rows: [{ label: '每次抵消伤害', value: '3' }],
  },
  {
    group: '耐久系数',
    hint: '结构值换算',
    rows: [
      { label: '武器 / 载具（耐久）', value: '×1' },
      { label: '防具 / 背包（耐久固定值）', value: '5' },
      { label: '防具 / 背包（HP）', value: '×2' },
      { label: '机体 HP 公式', value: '结构 ×5 + 20（D10 裁定）' },
      { label: 'Royroy HP 系数', value: '×3' },
    ],
  },
  {
    group: '耐久每回合扣减',
    hint: '载具 / 背包',
    rows: [{ label: '每过自己回合扣减', value: '1' }],
  },
  {
    group: '载具加成',
    rows: [{ label: '被攻击时机动判定加成', value: '+4' }],
  },
  {
    group: '火力覆盖',
    rows: [
      { label: '形状尺寸', value: '5 × 5' },
      { label: '排除清单', value: '守护 / 全覆式装甲 / 抗性涂层' },
    ],
  },
  {
    group: 'AI 难度',
    hint: '三档倍率',
    rows: [
      { label: '倍率维度', value: '思考延迟 / 随机性 / 准确率 / 伤害 / 承伤' },
      { label: '取值', value: '取自 AI 难度配置文件' },
    ],
  },
])
</script>

<style scoped>
.rcp-entry {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  font-size: 11px;
  line-height: 1.4;
  font-family: inherit;
  color: rgba(180, 215, 255, 0.6);
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(90, 160, 230, 0.22);
  border-radius: 4px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
  white-space: nowrap;
}
.rcp-entry:hover,
.rcp-entry.is-open {
  color: #ffb000;
  border-color: rgba(255, 176, 0, 0.45);
  background: rgba(255, 176, 0, 0.08);
}
.rcp-entry-icon { font-size: 12px; }

.rcp-mask {
  position: fixed;
  inset: 0;
  z-index: 9050;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 16px;
  background: rgba(2, 8, 18, 0.45);
}
.rcp-panel {
  display: flex;
  flex-direction: column;
  width: min(430px, 92vw);
  max-height: min(86vh, 760px);
  border: 1px solid rgba(90, 160, 230, 0.4);
  border-radius: 8px;
  background: linear-gradient(180deg, rgba(14, 34, 64, 0.98), rgba(8, 20, 40, 0.98));
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.55);
  overflow: hidden;
}
.rcp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 12px 14px 8px;
  border-bottom: 1px solid rgba(90, 160, 230, 0.22);
}
.rcp-title { margin: 0; font-size: 15px; font-weight: 700; color: #ffb000; }
.rcp-sub { margin: 4px 0 0; font-size: 10px; color: rgba(180, 215, 255, 0.6); }
.rcp-close,
.rcp-close-btn {
  font: inherit;
  color: rgba(214, 232, 255, 0.8);
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(90, 160, 230, 0.3);
  border-radius: 4px;
  cursor: pointer;
}
.rcp-close { padding: 2px 8px; }
.rcp-close:hover, .rcp-close-btn:hover { color: #fff; border-color: rgba(255, 176, 0, 0.5); }
.rcp-notice {
  margin: 10px 14px 4px;
  padding: 7px 9px;
  font-size: 11px;
  line-height: 1.6;
  color: #ffd98a;
  background: rgba(255, 176, 0, 0.07);
  border-left: 2px solid rgba(255, 176, 0, 0.65);
  border-radius: 3px;
}
.rcp-notice b { color: #ffb000; }
.rcp-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 6px 14px 12px; }
.rcp-group { margin-top: 10px; }
.rcp-group-head { display: flex; align-items: baseline; gap: 7px; margin-bottom: 4px; }
.rcp-group-no { font: 10px 'Fira Code', monospace; color: rgba(54, 197, 240, 0.7); }
.rcp-group-name { font-size: 12px; font-weight: 700; color: #9ee9ff; }
.rcp-group-hint { font-size: 10px; color: rgba(180, 215, 255, 0.45); }
.rcp-rows {
  border: 1px solid rgba(90, 160, 230, 0.18);
  border-radius: 5px;
  background: rgba(10, 28, 54, 0.5);
  overflow: hidden;
}
.rcp-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 9px;
  font-size: 11px;
  border-bottom: 1px solid rgba(90, 160, 230, 0.1);
}
.rcp-row:last-child { border-bottom: none; }
.rcp-label { color: rgba(180, 215, 255, 0.75); flex: 0 1 auto; }
.rcp-value {
  font-family: 'Fira Code', monospace;
  color: #e6f0ff;
  text-align: right;
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-all;
}
.rcp-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  border-top: 1px solid rgba(90, 160, 230, 0.22);
  font-size: 9.5px;
  color: rgba(180, 215, 255, 0.5);
}
.rcp-close-btn { padding: 3px 12px; font-size: 11px; flex: 0 0 auto; }
</style>
