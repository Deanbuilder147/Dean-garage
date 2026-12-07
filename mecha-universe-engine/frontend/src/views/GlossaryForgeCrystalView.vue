<template>
  <div class="hb-root">
    <header class="hb-head">
      <div>
        <div class="hb-title">词条锻造 · 六边形编排</div>
        <div class="hb-sub">六相流场 · 中心蜂巢 · ROLL 分叉</div>
      </div>
        <span class="hb-sub">
          <button id="dbSave" class="hb-btn">⚙ 保存到数据库</button>
          <button class="hb-btn" @click="router.push('/glossary-forge-table')" title="表格总览 + 管线验算 + 卡面预览（混合编辑台）">☰ 总览表格</button>
          <button class="hb-btn" @click="tagCfgOpen = true" title="配置化词条 / 声明式字段（零代码接线运行时）">🧩 词条配置</button>
          <span id="dbMsg" class="hb-dbmsg"></span>
          · 完整度 <b id="scoreTop" style="color:var(--gold)">0</b>/100
        </span>
      </header>

    <!-- ★ 词条配置抽屉（tags / checks）：零代码把词条接进运行时 -->
    <div v-if="tagCfgOpen" class="hb-tagdrawer" style="position:fixed;inset:0;z-index:80;background:rgba(6,12,24,.96);display:flex;flex-direction:column">
      <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid rgba(255,176,0,.25)">
        <b style="color:var(--gold)">词条配置 · tags / checks</b>
        <span style="opacity:.6;font-size:11px">编辑器直连运行时 · 保存后 10s 内热装载</span>
        <button class="hb-btn" style="margin-left:auto" @click="tagCfgOpen = false">✕ 收起</button>
      </div>
      <TagConfigPanel style="flex:1;min-height:0" />
    </div>

    <div class="hb-body">
      <aside class="hb-col">
        <h3>词条库</h3>
        <!-- ★ T-04a 加载报告：词条现状分类（设计如此 / 待迁移 / 占位保护），可展开明细 -->
        <div id="loadReport" class="hb-loadreport"></div>
        <div class="hb-entries" id="entries"></div>
        <div class="hb-entry-actions">
          <button class="hb-entry hb-new" id="newEntry">＋ 新建词条</button>
          <button class="hb-entry hb-del" id="delEntry">🗑 删除当前</button>
        </div>
      </aside>
      <section class="hb-col hb-board-wrap">
        <h3>六段编排 <em style="font-style:normal;font-size:10px;opacity:.7">流变场 · 蜂巢</em></h3>
        <div class="hb-zoom">
          <button id="zin" title="放大">＋</button>
          <span id="zpct">100%</span>
          <button id="zout" title="缩小">－</button>
          <button id="zreset" title="重置">⤢</button>
        </div>
        <svg class="hb-board" id="board" xmlns="http://www.w3.org/2000/svg"></svg>
        <p class="hb-hint">外圈=六段流向（WHEN→IF→ROLL→DO→AFTER→COST）· 中心=蜂巢 · 紫色主干=ROLL 分支横排，每个分支斜向伸出 #CDF9F8 子段链（链尾「＋」加子段）· 点子段在浮层里增改原子 · 两指拖拽=平移、捏合=缩放</p>
        <div id="skillWarn" class="hb-warn"></div>
        <div id="popAnchor"></div>
        <CascadePopover v-if="pop" :config="pop" @save="onCascadeSave" @close="onCascadeClose" />
      </section>
      <aside class="hb-col hb-col-right">
        <h3>技能说明书 <em style="font-style:normal;font-size:10px;opacity:.7">实时</em></h3>
        <div class="hb-readout" id="readout"></div>

        <div class="hb-range">
          <div class="hb-range-hd">通用范围结算</div>
          <div class="hb-range-ctl">
            <div class="hb-row"><label>范围形状</label>
              <select v-model="coverageDraft.mode" @change="syncCoverageDraft"><option value="">沿用圆形 / 旧配置</option><option value="rect">矩形范围</option></select>
            </div>
            <template v-if="coverageDraft.mode === 'rect'">
              <div class="hb-row"><label>矩形宽</label><input type="number" min="1" step="1" v-model.number="coverageDraft.width" @change="syncCoverageDraft" /></div>
              <div class="hb-row"><label>矩形高</label><input type="number" min="1" step="1" v-model.number="coverageDraft.height" @change="syncCoverageDraft" /></div>
              <p class="hb-tip">以落点为中心，偶数宽高向负方向多一格。</p>
            </template>
            <div class="hb-row"><label>伤害数值</label><input type="number" min="0" step="1" v-model.number="coverageDraft.baseDamage" @change="syncCoverageDraft" /></div>
            <label class="hb-chk"><input type="checkbox" v-model="coverageDraft.fixedDamage" @change="syncCoverageDraft" /> 固定伤害（按数值结算）</label>
            <div class="hb-row"><label>落点范围</label><select v-model="coverageDraft.targetingRange" @change="syncCoverageDraft"><option value="">沿用射程</option><option value="map">全场</option></select></div>
            <div class="hb-row"><label>目标过滤</label><select v-model="coverageDraft.targetFilter" @change="syncCoverageDraft"><option value="all">敌我全部</option><option value="enemy">仅敌方</option><option value="ally">仅友方</option></select></div>
            <label class="hb-chk"><input type="checkbox" v-model="coverageDraft.includeCaster" @change="syncCoverageDraft" /> 包含施法者</label>
            <label class="hb-chk"><input type="checkbox" v-model="coverageDraft.oncePerMatch" @change="syncCoverageDraft" /> 整场一次</label>
            <div class="hb-excl">
              <div class="hb-excl-hd">
                <label>免伤技能</label>
                <span class="hb-tip">持有这些词条的友军不吃范围伤害 · 引擎按<b>中文名</b>逐字匹配</span>
              </div>
              <div class="hb-excl-list">
                <label v-for="c in exclusionCandidates" :key="c.name"
                       :class="['hb-excl-item', { on: isExclusionChecked(c.name) }]"
                       :title="c.engineConsumed ? '引擎已消费：该防御可挡下火力覆盖并发失效' : '引擎当前不识别该词条为免伤防御，勾选后结算不会生效'">
                  <input type="checkbox" :checked="isExclusionChecked(c.name)" @change="toggleExclusion(c.name)" />
                  <span class="hb-excl-name">{{ c.name }}</span>
                  <em v-if="c.engineConsumed" class="hb-excl-tag">生效</em>
                </label>
                <p v-if="!exclusionCandidates.length" class="hb-tip">词条库未载入，暂无候选（先刷新词条库）</p>
              </div>
              <p v-if="exclusionIneffectiveCount" class="hb-excl-warn">
                已勾选 {{ exclusionEffectiveCount + exclusionIneffectiveCount }} 项，其中 {{ exclusionIneffectiveCount }} 项引擎不识别为免伤防御，结算时不会生效。
              </p>
              <div v-if="exclusionUnknown.length" class="hb-excl-unk">
                <b>无法识别的条目（{{ exclusionUnknown.length }}）</b>
                <p class="hb-tip">词条库中找不到同名技能。为免保存时吃掉原配置，下面原样保留；引擎逐字匹配中文名，写错一个字即静默失效。</p>
                <div v-for="u in exclusionUnknown" :key="'unk-' + u.index" class="hb-excl-unkrow">
                  <code>{{ u.value }}</code>
                  <button v-if="u.suggestion" type="button" class="hb-excl-fix" @click="adoptUnknown(u.index)">改为「{{ u.suggestion }}」</button>
                  <button type="button" class="hb-excl-del" @click="dropUnknown(u.index)">移除</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 射程 / 攻击范围绘制层（右栏，避免遮挡棋盘） -->
        <div class="hb-range" v-show="rangeOpen">
          <div class="hb-range-hd">
            射程 / 命中范围 <em>Range / Hit Area</em>
            <button class="hb-range-x" @click="rangeOpen=false" title="收起">▾</button>
          </div>
          <div class="hb-range-ctl">
            <div class="hb-row">
              <label>射程上限</label><b>{{ coverageDraft.targetingRange === 'map' ? '全场' : rangeMax }}</b>
              <input v-if="coverageDraft.targetingRange !== 'map'" type="range" min="1" max="9" v-model.number="rangeMax" />
              <span v-else class="hb-tip">落点全场，不受射程限制</span>
            </div>
            <div class="hb-modes">
              <button v-for="m in HIT_AREA_MODES" :key="m.value"
                      :class="{on:hitMode===m.value}" @click="hitMode=m.value">{{ m.label }}</button>
            </div>
            <template v-if="hitMode==='aoe'">
              <div class="hb-row"><label>覆盖半径</label>
                <input type="number" min="0" v-model.number="aoeSpread" /></div>
              <div class="hb-row"><label>内圈盲区</label>
                <input type="number" min="0" v-model.number="aoeInner" /></div>
              <p class="hb-tip">在网格点选落点（青色=射程可达，金色=命中范围）</p>
            </template>
            <template v-else-if="hitMode==='map_cannon'">
              <div class="hb-dirs">
                <button v-for="d in MC_DIRS" :key="d.key"
                        :class="{on:activeDir===d.key}" @click="activeDir=d.key">{{ d.label }}</button>
              </div>
              <p class="hb-tip">点格增删（金色=已覆盖，高亮=当前方向）</p>
            </template>
            <template v-else><p class="hb-tip">单体命中，不产生范围。</p></template>
          </div>
          <div class="hb-range-grid">
            <HexHitGrid skin="prism" :mode="hitMode" :aoe-center="aoeCenter" :aoe-spread="aoeSpread"
              :aoe-inner="aoeInner" :mc-directions="mcDirections" :active-dir="activeDir"
              :range-max="rangeMax" :reachable="hitMode==='aoe'" @pick="onHitPick" />
          </div>
        </div>
        <button v-show="!rangeOpen" class="hb-range-open" @click="rangeOpen=true" title="射程 / 攻击范围">⊞ 范围</button>
      </aside>
    </div>
  </div>
</template>
<style>
.hb-root{ --gold:#ffb000; --gold-2:#ffd597; --bg:#0a1628; --panel:rgba(14,22,40,.72); --line:rgba(255,176,0,.20); }
.hb-root *{box-sizing:border-box}
.hb-root{margin:0;min-height:100vh;background:radial-gradient(1200px 700px at 50% -10%,#16233c 0%,#0a1628 60%),#0a1628;color:#cfe6ff;font-family:-apple-system,"PingFang SC",system-ui,sans-serif;}
.hb-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 18px;border-radius:14px;margin:14px;background:linear-gradient(180deg,rgba(255,176,0,.10),rgba(10,22,40,.6));border:1px solid rgba(255,176,0,.32);}
.hb-title{font-size:18px;color:#fff;letter-spacing:1px;}
.hb-title small{font-size:11px;color:var(--gold-2);opacity:.7;margin-left:6px;}
.hb-sub{font-size:11.5px;color:var(--gold-2);opacity:.85;}
.hb-body{display:grid;grid-template-columns:200px minmax(420px,1fr) 300px;gap:12px;align-items:start;padding:0 14px 40px;}
.hb-col{background:var(--panel);border:1px solid var(--line);border-radius:13px;padding:12px;}
.hb-col h3{font-size:12px;color:var(--gold);margin:0 0 9px;border-bottom:1px solid rgba(255,176,0,.22);padding-bottom:7px;}
.hb-hint{font-size:10.5px;color:#7fa8c8;line-height:1.6;margin:8px 0;text-align:center;}
.hb-zoom{position:absolute;top:34px;right:10px;display:flex;gap:4px;align-items:center;background:rgba(14,22,40,.82);border:1px solid rgba(255,176,0,.28);border-radius:10px;padding:5px 7px;z-index:6;}
.hb-zoom button{width:24px;height:24px;border-radius:6px;border:1px solid rgba(255,176,0,.32);background:#0e1824;color:#ffd597;cursor:pointer;font-size:13px;line-height:1;}
.hb-zoom button:hover{border-color:var(--gold);background:rgba(255,176,0,.15);}
.hb-zoom #zpct{font-size:10px;color:#9fb0c4;min-width:40px;text-align:center;}
.hb-entries{display:flex;flex-direction:column;gap:5px;}
.hb-entry{display:flex;align-items:center;gap:7px;padding:6px 8px;border-radius:8px;cursor:pointer;background:rgba(255,255,255,.03);border:1px solid transparent;text-align:left;}
.hb-entry.on{background:rgba(255,176,0,.18);border-color:var(--gold);}
.hb-gem{width:11px;height:13px;flex:none;background:linear-gradient(150deg,var(--gold),#8a5e00);clip-path:polygon(50% 0%,100% 25%,100% 75%,50% 100%,0% 75%,0% 25%);}
.hb-name{font-size:11.5px;flex:1;}
.hb-board-wrap{display:flex;flex-direction:column;align-items:center;position:relative;min-height:720px;}
.hb-board{width:100%;max-width:680px;height:600px;}
.hb-hex{cursor:pointer;transition:filter .18s;}
/* 关键修复：普通「+」增改节点是 fill="none" 虚线六边形，SVG 默认只响应已绘制区域，
   导致内部空白（即「+」符）点不动。pointer-events:all 让整个六边形（含未填充内部）都可点击。 */
.hb-hexfill{pointer-events:all;}
.hb-hex:hover .hb-hexfill{filter:brightness(1.18);}
.hb-hex.sel .hb-hexfill{stroke:#fff;stroke-width:3;}
.hb-hexlabel{font-size:11px;font-weight:800;text-anchor:middle;fill:#0a1628;pointer-events:none;}
.hb-hexcn{font-size:8px;text-anchor:middle;fill:#0a1620;opacity:.85;pointer-events:none;}
.hb-hexcount{font-size:7.5px;text-anchor:middle;fill:#0a1620;opacity:.75;pointer-events:none;}
.hb-hexrepl{font-size:7px;font-weight:700;text-anchor:middle;fill:#0a1620;opacity:.85;pointer-events:none;}
.hb-atomlabel{font-size:8px;font-weight:700;text-anchor:middle;fill:#0a1620;pointer-events:none;}
.hb-branchlabel{font-size:11px;font-weight:800;text-anchor:middle;fill:#0a1628;pointer-events:none;}
.hb-branchsub{font-size:7px;text-anchor:middle;fill:#0a1620;opacity:.8;pointer-events:none;}
.hb-center-name{font-size:13px;font-weight:800;text-anchor:middle;fill:#fff;pointer-events:none;}
.hb-center-score{font-size:9.5px;text-anchor:middle;fill:var(--gold-2);pointer-events:none;}
.hb-addhex{font-size:16px;font-weight:800;text-anchor:middle;fill:var(--gold-2);pointer-events:none;}
.hb-flowlabel{font-size:10px;font-weight:700;text-anchor:middle;fill:#cfe6ff;pointer-events:none;}
.hb-readout{font-size:10px;color:#9fb0c4;line-height:1.6;background:#0e1824;border:1px solid #2b3a4a;border-radius:8px;padding:9px;margin-top:8px;white-space:pre-wrap;flex:1 1 auto;min-height:0;max-height:300px;overflow-y:auto;}
.hb-col-right{position:sticky;top:14px;max-height:calc(100vh - 28px);overflow-y:auto;display:flex;flex-direction:column;}
.hb-col-right::-webkit-scrollbar,.hb-readout::-webkit-scrollbar{width:8px;}
.hb-col-right::-webkit-scrollbar-thumb,.hb-readout::-webkit-scrollbar-thumb{background:rgba(255,176,0,.35);border-radius:4px;}
.hb-col-right::-webkit-scrollbar-track,.hb-readout::-webkit-scrollbar-track{background:transparent;}
.hb-pop{position:absolute;z-index:80;width:240px;background:#0e1824;border:1px solid rgba(255,176,0,.55);border-radius:12px;padding:10px;box-shadow:0 14px 36px rgba(0,0,0,.55);}
.hb-pop.purple{border-color:rgba(160,107,255,.6);}
.hb-pop:after{content:'';position:absolute;width:12px;height:12px;background:#0e1824;border-left:1px solid rgba(255,176,0,.55);border-bottom:1px solid rgba(255,176,0,.55);transform:rotate(45deg);}
.hb-pop.purple:after{border-color:rgba(160,107,255,.6);}
.hb-pop.left:after{right:-7px;top:var(--arrow,20px);transform:rotate(-45deg);}
.hb-pop.right:after{left:-7px;top:var(--arrow,20px);transform:rotate(135deg);}
.hb-pop h4{margin:0 0 8px;font-size:13px;color:#fff;display:flex;align-items:center;gap:8px;}
.hb-pop .dot{width:11px;height:11px;border-radius:3px;}
.hb-pop .x{margin-left:auto;background:none;border:none;color:#9fb0c4;cursor:pointer;font-size:13px;}
.hb-fields{display:grid;grid-template-columns:62px 1fr;gap:6px 7px;align-items:center;}
.hb-fields label{font-size:11px;color:#9fb0c4;}
.hb-fields input,.hb-fields select,.hb-fields textarea{width:100%;background:#0a1322;border:1px solid #2b3a4a;border-radius:6px;color:#dfeaf5;font-size:12px;padding:4px 6px;}
.hb-fields textarea{resize:vertical;min-height:44px;}
.hb-actions{display:flex;gap:6px;margin-top:9px;flex-wrap:wrap;}
.hb-actions button{flex:1;min-width:64px;font-size:11.5px;padding:6px 8px;border-radius:8px;cursor:pointer;border:1px solid #2b3a4a;background:#13243b;color:#e7f0f7;}
.hb-actions button:hover{border-color:var(--gold);background:rgba(255,176,0,.12);}
.hb-actions .del{background:#2a1320;border-color:#5a2233;color:#ffb0b0;}
.hb-actions .del:hover{border-color:#ff6b4a;}
/* ---- 分支子段（#CDF9F8 斜链）---- */
.hb-sublabel{font-size:11px;font-weight:800;text-anchor:middle;fill:#3f2f86;pointer-events:none;}
.hb-subcount{font-size:7.5px;text-anchor:middle;fill:#3f2f86;opacity:.8;pointer-events:none;}
.hb-addhex-cy{font-size:16px;font-weight:800;text-anchor:middle;fill:#8fe7e2;pointer-events:none;}
.hb-pop.cyan{border-color:rgba(205,249,248,.6);}
.hb-pop.cyan:after{border-color:rgba(205,249,248,.6);}
.hb-sublist{max-height:150px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;margin:7px 0;}
.hb-sublist::-webkit-scrollbar{width:7px;}
.hb-sublist::-webkit-scrollbar-thumb{background:rgba(205,249,248,.35);border-radius:4px;}
.hb-subrow{display:flex;align-items:center;gap:6px;font-size:11px;background:rgba(205,249,248,.06);border:1px solid rgba(205,249,248,.18);border-radius:7px;padding:3px 6px;}
.hb-subrow .hb-subatom{flex:1;min-width:0;color:#dfeaf5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.hb-subrow .hb-subgrp{flex:none;color:#8aa0b4;font-size:10px;}
.hb-subrow button{background:#13243b;border:1px solid #2b3a4a;border-radius:5px;color:#cfe6ff;cursor:pointer;font-size:10px;line-height:1;padding:2px 6px;}
.hb-subrow button:hover{border-color:#8fe7e2;}
.hb-subrow button.del{background:#2a1320;border-color:#5a2233;color:#ffb0b0;}
.hb-mini{font-size:10.5px;color:#8aa0b4;margin:6px 0 2px;}
.hb-warn{display:none;margin-top:10px;padding:9px 11px;border-radius:10px;font-size:11px;line-height:1.6;background:rgba(255,138,0,.12);border:1px solid rgba(255,138,0,.5);color:#ffce8a;}
.hb-warn.show{display:block;}
.hb-warn b{color:#fff;}
.hb-warn button{margin-top:8px;font-size:10.5px;padding:4px 9px;border-radius:7px;cursor:pointer;border:1px solid rgba(255,138,0,.6);background:rgba(255,138,0,.18);color:#ffd9a8;}
.hb-warn button:hover{background:rgba(255,138,0,.3);}
/* ---- 右下角：射程 / 攻击范围绘制层 ---- */
.hb-range{margin-top:12px;background:rgba(10,18,32,.92);border:1px solid rgba(255,176,0,.4);border-radius:12px;padding:9px 10px;box-shadow:0 12px 30px rgba(0,0,0,.5);backdrop-filter:blur(3px);}
.hb-range-hd{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--gold);font-weight:700;margin-bottom:7px;}
.hb-range-hd em{font-style:normal;font-size:9px;color:var(--gold-2);opacity:.7;}
.hb-range-hd .hb-range-x{margin-left:auto;background:none;border:1px solid rgba(255,176,0,.4);color:#ffd597;border-radius:6px;width:20px;height:20px;cursor:pointer;font-size:10px;line-height:1;}
.hb-range-ctl{display:flex;flex-direction:column;gap:6px;margin-bottom:7px;}
.hb-row{display:flex;align-items:center;gap:7px;font-size:11px;color:#9fb0c4;}
.hb-row label{flex:none;}
.hb-row b{color:#fff;}
.hb-row input[type=range]{flex:1;min-width:0;}
.hb-row input[type=number]{width:52px;background:#0a1322;border:1px solid #2b3a4a;border-radius:5px;color:#dfeaf5;font-size:11px;padding:2px 4px;}
.hb-row select,.hb-row input[type=text],.hb-row input:not([type]){min-width:0;flex:1;background:#0a1322;border:1px solid #2b3a4a;border-radius:5px;color:#dfeaf5;font-size:11px;padding:3px 4px;}
.hb-chk{display:flex;align-items:center;gap:6px;font-size:11px;color:#9fb0c4;}
.hb-modes,.hb-dirs{display:flex;gap:4px;flex-wrap:wrap;}
.hb-modes button,.hb-dirs button{flex:1;min-width:40px;font-size:10.5px;padding:4px 5px;border-radius:7px;cursor:pointer;border:1px solid #2b3a4a;background:#13243b;color:#cfe6ff;}
.hb-modes button.on,.hb-dirs button.on{border-color:var(--gold);background:rgba(255,176,0,.18);color:#fff;}
.hb-range-grid{border:1px solid rgba(255,255,255,.1);border-radius:8px;overflow:hidden;background:#08111f;}
.hb-range-grid svg{width:100%;height:auto;display:block;}
.hb-tip{font-size:10px;color:#8aa0b4;line-height:1.5;margin:4px 0 0;}
/* ---- 火力覆盖 · 免伤技能多选（候选来自词条库，值存中文 name）---- */
.hb-excl{border:1px solid rgba(255,176,0,.22);border-radius:9px;padding:7px 8px;margin-top:2px;background:rgba(10,18,32,.55);}
.hb-excl-hd{display:flex;align-items:baseline;gap:6px;margin-bottom:6px;}
.hb-excl-hd label{font-size:11px;color:#ffd597;font-weight:700;flex:none;}
.hb-excl-hd .hb-tip{margin:0;font-size:9.5px;}
.hb-excl-hd .hb-tip b{color:#cfe6ff;}
.hb-excl-list{max-height:132px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;padding-right:2px;}
.hb-excl-list::-webkit-scrollbar{width:7px;}
.hb-excl-list::-webkit-scrollbar-thumb{background:rgba(255,176,0,.32);border-radius:4px;}
.hb-excl-item{display:flex;align-items:center;gap:6px;padding:2px 5px;border-radius:6px;font-size:11px;color:#9fb0c4;cursor:pointer;border:1px solid transparent;}
.hb-excl-item:hover{background:rgba(255,255,255,.04);}
.hb-excl-item.on{background:rgba(255,176,0,.14);border-color:rgba(255,176,0,.45);color:#fff;}
.hb-excl-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.hb-excl-tag{font-style:normal;font-size:9px;padding:0 4px;border-radius:4px;background:rgba(55,224,160,.16);border:1px solid rgba(55,224,160,.45);color:#8ff0c4;}
.hb-excl-warn{margin:6px 0 0;font-size:9.5px;line-height:1.5;color:#ffce8a;background:rgba(255,138,0,.1);border:1px solid rgba(255,138,0,.42);border-radius:7px;padding:4px 6px;}
.hb-excl-unk{margin-top:7px;padding-top:6px;border-top:1px dashed rgba(255,107,74,.35);}
.hb-excl-unk>b{font-size:10px;color:#ffb0b0;}
.hb-excl-unkrow{display:flex;align-items:center;gap:5px;margin-top:4px;font-size:10.5px;}
.hb-excl-unkrow code{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#0a1322;border:1px solid #5a2233;border-radius:5px;padding:1px 5px;color:#ffd0c8;}
.hb-excl-unkrow button{flex:none;font-size:9.5px;padding:1px 6px;border-radius:5px;cursor:pointer;line-height:1.5;}
.hb-excl-fix{background:rgba(255,176,0,.14);border:1px solid rgba(255,176,0,.45);color:#ffd597;}
.hb-excl-fix:hover{background:rgba(255,176,0,.26);}
.hb-excl-del{background:#2a1320;border:1px solid #5a2233;color:#ffb0b0;}
.hb-excl-del:hover{border-color:#ff6b4a;}
.hb-range-open{display:block;width:100%;margin-top:12px;font-size:11px;padding:6px 10px;border-radius:9px;cursor:pointer;border:1px solid rgba(255,176,0,.45);background:rgba(10,18,32,.9);color:#ffd597;}
.hb-range-open:hover{border-color:var(--gold);}
.hb-btn{font-size:11px;padding:3px 9px;border-radius:8px;cursor:pointer;border:1px solid rgba(255,176,0,.45);background:rgba(255,176,0,.14);color:#ffd597;}
.hb-btn:hover{border-color:var(--gold);background:rgba(255,176,0,.26);}
.hb-dbmsg{font-size:10.5px;color:#9fe6c0;opacity:0;transition:opacity .3s;margin-left:6px;white-space:nowrap;}
.hb-entry-actions{display:flex;gap:5px;margin-top:6px;}
.hb-entry.hb-new,.hb-entry.hb-del{justify-content:center;font-size:10.5px;}
.hb-entry.hb-new{color:#ffd597;border-color:rgba(255,176,0,.4);}
.hb-entry.hb-del{color:#ffb0b0;border-color:rgba(255,107,74,.4);}
</style>
<script setup>
import { onMounted, onUnmounted, ref, reactive, computed } from 'vue'
import { useRouter } from 'vue-router'
import HexHitGrid from '../components/glossary-forge/HexHitGrid.vue'
import CascadePopover from '../components/glossary-forge/CascadePopover.vue'
import TagConfigPanel from '../components/glossary-forge/TagConfigPanel.vue'
import { HIT_AREA_MODES } from '../battle/glossary/hitAreaModel.js'
import { glossaryAPI } from '../api/client.js'
import { ALL_ATOMS, atomGroups } from '../battle/glossary/atomGroups.js'
import { phaseOfEffect, PHASE_CN } from '../battle/glossary/laneSkeleton.js'
// ★ 火力覆盖「免伤技能」：候选来自真实词条库、存中文 name（引擎逐字匹配 name，见 coverageDefense.cjs）
import { buildExclusionCandidates, exclusionsFromRaw, annotateExclusions, serializeExclusions, suggestionForUnknown } from '../battle/glossary/coverageExclusions.js'
// ★ M6：ROLL 取代式保存期校验（与后端共用 shared-kernel 同一份规则，杜绝双端漂移）
import { lintSkillCrystal } from '@mecha/shared-kernel';
// ★ M48/E-01+E-02：射程口径一律走 hexUtils 的镜像函数（与 shared-kernel 逐字一致），
//   禁止再在算「射程上限 = min_range + bonus_range」这种自造公式。
//   历史 bug：界面把 min_range 当基准，狙击 4~6 显示成 7；保存时又写死 min_range=1，
//   存回去变成 1~9 —— 射程盲区被抹掉、上限 +3。
import { getSkillRangeFields, resolveSkillCategory, DEFAULT_RANGE_BY_CATEGORY, DEFAULT_MIN_RANGE_BY_CATEGORY } from '../utils/hexUtils.js';
const router = useRouter()
const root = ref(null)
// ★ 词条配置抽屉：tags / checks 零代码接线运行时
const tagCfgOpen = ref(false)
let cleanup = () => {}
// 多级弹层（CascadePopover）桥接：组件在模板渲染，事件经 bridge 委托给 onMounted 内的闭包
const pop = ref(null)
let cascadeBridge = null
function onCascadeSave(p){ if (cascadeBridge) cascadeBridge.save(p) }
function onCascadeClose(){ if (cascadeBridge) cascadeBridge.close() }

// ---- 右下角：射程 / 攻击范围绘制层（复用 HexHitGrid，尖顶朝向与六边形棋盘一致）----
const rangeMax = ref(5)
const hitMode = ref('aoe')            // none | aoe | map_cannon
const aoeCenter = ref({ q: 0, r: 0 })
const aoeSpread = ref(1)
const aoeInner = ref(0)
const mcDirections = ref({ right: [] })
const activeDir = ref('right')
const rangeOpen = ref(true)
const coverageDraft = reactive({ mode: '', width: 1, height: 1, sectorLength: 2, baseDamage: 0, fixedDamage: false, targetingRange: '', targetFilter: 'all', includeCaster: false, oncePerMatch: false, excludedSkills: [] })

// ---- 免伤技能多选：唯一真相源 = exclusionEntries（值仍是中文 name，形状不变）----
const exclusionCandidates = ref([])   // [{key,name,keys,engineConsumed}]，来自 glossaryAPI.getConfig().glossary.skills
const exclusionEntries = ref([])      // [{value,known,key,name,engineConsumed}]，known:false 即「无法识别」
const exclusionUnknown = computed(() => exclusionEntries.value
  .map((e, index) => ({ ...e, index }))
  .filter((e) => !e.known)
  .map((e) => ({ ...e, suggestion: suggestionForUnknown(e.value, exclusionCandidates.value) })))
const exclusionEffectiveCount = computed(() => exclusionEntries.value.filter((e) => e.known && e.engineConsumed).length)
const exclusionIneffectiveCount = computed(() => exclusionEntries.value.filter((e) => e.known && !e.engineConsumed).length)

function pushExclusionsToDraft() {
  coverageDraft.excludedSkills = serializeExclusions(exclusionEntries.value)
}
/** 词条库刷新时调用：候选换新，已存值只重算「能否反查到」，不丢、不改序 */
function setExclusionCandidates(skills) {
  exclusionCandidates.value = buildExclusionCandidates(skills)
  exclusionEntries.value = annotateExclusions(exclusionEntries.value, exclusionCandidates.value)
  pushExclusionsToDraft()
}
function loadExclusionsFromRaw(raw) {
  exclusionEntries.value = exclusionsFromRaw(raw, exclusionCandidates.value)
  pushExclusionsToDraft()
}
function isExclusionChecked(name) {
  return exclusionEntries.value.some((e) => e.known && e.value === name)
}
function exclusionEntryOf(name) {
  const c = exclusionCandidates.value.find((x) => x.name === name)
  return { value: name, known: true, key: c?.key || '', name, engineConsumed: !!c?.engineConsumed }
}
function toggleExclusion(name) {
  const idx = exclusionEntries.value.findIndex((e) => e.known && e.value === name)
  if (idx >= 0) exclusionEntries.value.splice(idx, 1)
  else exclusionEntries.value.push(exclusionEntryOf(name))
  pushExclusionsToDraft()
  syncCoverageDraft()
}
/** 脏数据（存的是词条 key）→ 一键改为引擎认的中文名；只改这一条，其余不动 */
function adoptUnknown(index) {
  const e = exclusionEntries.value[index]
  if (!e) return
  const name = suggestionForUnknown(e.value, exclusionCandidates.value)
  if (!name) return
  const next = exclusionEntries.value.slice()
  next.splice(index, 1, exclusionEntryOf(name))
  exclusionEntries.value = exclusionsFromRaw(serializeExclusions(next), exclusionCandidates.value)
  pushExclusionsToDraft()
  syncCoverageDraft()
}
function dropUnknown(index) {
  const e = exclusionEntries.value[index]
  if (!e || e.known) return
  exclusionEntries.value.splice(index, 1)
  pushExclusionsToDraft()
  syncCoverageDraft()
}
function coverageFromRaw(skill) {
  const s = skill || {}
  Object.assign(coverageDraft, {
    mode: s.aoe_mode || '', width: Number(s.aoe_rect?.width) || 1, height: Number(s.aoe_rect?.height) || 1,
    sectorLength: Number(s.aoe_sector?.length) || 2,
    baseDamage: Number(s.base_damage) || 0, fixedDamage: !!s.engine_meta?.fixed_damage,
    targetingRange: s.engine_meta?.targeting_range || '', targetFilter: s.aoe_target_filter || 'all',
    includeCaster: !!s.engine_meta?.include_caster, oncePerMatch: !!s.engine_meta?.once_per_match
  })
  // 存量值（string[]，历史手打串/脏数据同样能反查）→ 勾选态；反查不到的进「无法识别」原样保留
  loadExclusionsFromRaw(s.engine_meta?.excluded_skills)
}
// 当前词条句柄：SKILLS/curKey 都在 onMounted 闭包里，setup 作用域的草稿同步只能经此拿引用。
// （此前 syncCoverageDraft 直接调 getSkill()，跨作用域 ReferenceError —— 草稿改动没写进 sk.coverage）
const activeSkill = { value: null }
function syncCoverageDraft() {
  const sk = activeSkill.value
  if (!sk) return
  sk.coverageDirty = true
  sk.coverage = {
    mode: coverageDraft.mode, width: coverageDraft.width, height: coverageDraft.height,
    baseDamage: coverageDraft.baseDamage, fixedDamage: coverageDraft.fixedDamage,
    targetingRange: coverageDraft.targetingRange, targetFilter: coverageDraft.targetFilter,
    includeCaster: coverageDraft.includeCaster, oncePerMatch: coverageDraft.oncePerMatch,
    excludedSkills: serializeExclusions(exclusionEntries.value)
  }
}
const MC_DIRS = [
  { key: 'right', label: '正右' }, { key: 'rightdown', label: '右下' },
  { key: 'leftdown', label: '左下' }, { key: 'left', label: '正左' },
  { key: 'leftup', label: '左上' }, { key: 'rightup', label: '右上' }
]
function onHitPick(rel) {
  if (hitMode.value === 'aoe') {
    aoeCenter.value = { q: rel.q, r: rel.r }
  } else if (hitMode.value === 'map_cannon') {
    const list = mcDirections.value[activeDir.value] || []
    const key = rel.q + ',' + rel.r
    const idx = list.findIndex(c => c.q + ',' + c.r === key)
    if (idx >= 0) list.splice(idx, 1)
    else list.push({ q: rel.q, r: rel.r })
    mcDirections.value = { ...mcDirections.value, [activeDir.value]: [...list] }
  }
}
onMounted(() => {
const S = 38;
const ORDER = ['WHEN','IF','ROLL','DO','AFTER','COST'];
const PHASES = [
  {key:'IF', cn:PHASE_CN.IF, color:'#36c5f0', q:0, r:-1},
  {key:'WHEN', cn:PHASE_CN.WHEN, color:'#ffb000', q:-1, r:0},
  {key:'COST', cn:PHASE_CN.COST, color:'#ff6b4a', q:-1, r:1},
  {key:'AFTER', cn:PHASE_CN.AFTER, color:'#ff7eb0', q:0, r:1},
  {key:'DO', cn:PHASE_CN.DO, color:'#37e0a0', q:1, r:0},
  {key:'ROLL', cn:PHASE_CN.ROLL, color:'#a06bff', q:1, r:-1},
];
const PHASE_CN = Object.fromEntries(PHASES.map(p=>[p.key,p.cn]));
const PHASE_COLOR = Object.fromEntries(PHASES.map(p=>[p.key,p.color]));
const EFFECT_CATALOG = [
  {label:'造成 X 伤害',grp:'dmg'},{label:'伤害加成',grp:'dmg_bonus'},{label:'治疗 Y',grp:'heal'},
  {label:'附加灼烧',grp:'buff'},{label:'击退 1 格',grp:'ctrl'},{label:'命中修正',grp:'acc'},{label:'机动修正',grp:'mob'},
];
const ATOM_CATALOG = {
  WHEN:[{label:'战斗开始时',grp:'trig'},{label:'回合开始时',grp:'trig'},{label:'受到攻击时',grp:'trig'}],
  IF:[{label:'目标为敌方',grp:'cond'},{label:'自身血量>50%',grp:'cond'},{label:'冷却就绪',grp:'cond'}],
  DO:[{label:'造成 X 伤害',grp:'dmg'},{label:'附加灼烧',grp:'buff'},{label:'击退 1 格',grp:'ctrl'},{label:'治疗 Y',grp:'heal'}],
  AFTER:[{label:'回合结束结算',grp:'tick'},{label:'触发连锁',grp:'chain'}],
  COST:[{label:'消耗 2 能量',grp:'cost'},{label:'冷却 1 回合',grp:'cost'}],
};
function mkRoll(sides,aon,segs){ return {sides,aon,segments:segs}; }
let SKILLS = {}            // 由后端真实词条库填充（loadDB）
let LOAD_REPORT = null     // ★ T-04a 加载报告（notices/errors 分类，由 GET /config 下发）
let loadReportOpen = false // 加载报告明细展开态
let RAW = {}              // 后端原始 skill（保存时未改动项原样回写，避免误删 script 等遗留字段）
const CORE_KEYS = ['melee_strike','ranged_shot','shield_wall','repair','overdrive','beam_cannon']

// ---- 真实 skill → 晶体编辑器形状（六段 atoms + roll.segments + 射程/命中范围 meta）----
// 真实原子定义查找（按 atom_key / effectType）
function findDef(a){
  if(!a) return null
  return ALL_ATOMS.find(x=>x.key===(a.atom_key||a.key))
      || ALL_ATOMS.find(x=>x.effectType===a.type)
      || ALL_ATOMS.find(x=>x.key===a.type) || null
}
// 后端契约原子 {type,atom_key,...values} → 晶体编辑器实例（含真实 fields 与已填 values）
function crystalAtom(a){
  const def = findDef(a);
  const fields = def ? (def.fields||[]) : [];
  const values = {};
  fields.forEach(f=>{ values[f.key] = (a && a[f.key]!==undefined) ? a[f.key] : f.default; });
  // ★ T-15（2026-12-01）：兜底保留原始字段，防止「未定义字段被整体清空」。
  //   中文导入词条的 status 原子使用 applies_on/modifier/value（buffManager 契约），
  //   而 atomGroups 只有 target_stat 系定义、且没有 effectType:'status'，findDef 返回 null，
  //   于是 fields=[]、values={}，分支效果在编辑器里被清空、保存时也会丢字段。
  //   这里把未被定义覆盖的原始字段并入 values：def.fields 仍负责表单渲染，
  //   原始字段负责数据保真（atomToContractCrystal 展开 values 写回，不丢 applies_on/modifier）。
  if (a && typeof a === 'object') {
    for (const [k, v] of Object.entries(a)) {
      if (k === 'type' || k === 'atom_key' || k === 'key' || k === 'label') continue;
      if (values[k] === undefined) values[k] = v;
    }
  }
  // 伤害族回读：flat_value 反投影回 value（若该原子定义用的是 value）
  if(a && a.flat_value!==undefined && fields.some(f=>f.key==='value') && values.value===undefined) values.value=a.flat_value;
  return {
    key: def? def.key : (a.atom_key||a.key||a.type||'?'),
    label: def? def.label : (a.label||a.atom_key||a.type||'?'),
    effectType: def? def.effectType : (a.type||a.atom_key||'?'),
    grp: def? def.grp : (a.grp||'X'),
    fields, values
  }
}
// 真实原子（按 phaseOfEffect 归段）→ 供「+」下拉；分支原子取 DO/AFTER/COST 三段效果原子
function atomsForPhase(phase){
  const out=[];
  atomGroups.forEach(g=>g.atoms.forEach(a=>{ if(phaseOfEffect(a.effectType,a.grp)===phase) out.push(a); }));
  return out;
}
const EFFECT_PHASES=['DO','AFTER','COST'];
function effectAtoms(){ return EFFECT_PHASES.flatMap(p=>atomsForPhase(p)); }
// ---- 分支内「子段」：ROLL 每个分支携带自己的 DO/AFTER/COST 三栏，命中分支即取代主干同名段 ----
const SUB_PHASES=['DO','AFTER','COST'];
const SUB_CN={DO:'执行',AFTER:'后效',COST:'代价'};
const SUB_COLOR={DO:'#37e0a0',AFTER:'#ff7eb0',COST:'#ff6b4a'};
function defaultSubs(){ return SUB_PHASES.map(k=>({key:k,atoms:[]})); }
// 旧数据（分支直接挂原子、无 subLanes）→ 按 effectPhase 归入三栏
function groupAtomsToSubs(ats){
  const m={DO:[],AFTER:[],COST:[]};
  (ats||[]).forEach(a=>{ const ph=phaseOfEffect(a.effectType,a.grp); const k=EFFECT_PHASES.includes(ph)?ph:'DO'; m[k].push(a); });
  return SUB_PHASES.map(k=>({key:k,atoms:m[k]}));
}
function fieldCtrl(f, val){
  if(f.type==='select'){
    const opts=(f.options||[]).map(o=>{ const v=(o&&typeof o==='object')?o.value:o; const t=(o&&typeof o==='object')?o.label:o; return `<option value="${v}" ${String(v)===String(val)?'selected':''}>${t}</option>`; }).join('');
    return `<select data-k="${f.key}">${opts}</select>`;
  }
  if(f.type==='bool'){ return `<select data-k="${f.key}"><option value="true" ${val?'selected':''}>是</option><option value="false" ${!val?'selected':''}>否</option></select>`; }
  if(f.type==='number'){ return `<input type="number" data-k="${f.key}" value="${val??0}" />`; }
  if(f.type==='json'){ return `<textarea data-k="${f.key}">${val??''}</textarea>`; }
  return `<input data-k="${f.key}" value="${val??''}" />`;
}
function fieldRow(f, vals){
  const v=(vals&&vals[f.key]!==undefined)?vals[f.key]:f.default;
  return `<label>${f.label}</label>${fieldCtrl(f, v)}`;
}
function readField(pop, f){
  const el=pop.querySelector(`[data-k="${f.key}"]`); if(!el) return f.default;
  let v=el.value;
  if(f.type==='number') v=Number(v); else if(f.type==='bool') v=(v==='true');
  return v;
}
// 编辑器原子实例 → 后端契约原子（与 useGlossaryForge.atomToContract 口径一致：伤害族 value→flat_value）
function atomToContractCrystal(a){
  const p=Object.assign({}, a.values||{});
  const t=a.effectType||a.grp;
  if((t==='direct_damage'||t==='damage'||t==='direct_damage_split') && p.value!==undefined && p.flat_value===undefined){ p.flat_value=p.value; delete p.value; }
  return { type:t, atom_key:a.key||a.grp, label:a.label, ...p };
}
function realToCrystal(skill){
  const atoms={WHEN:[],IF:[],ROLL:[],DO:[],AFTER:[],COST:[]}
  ;(skill.tree||[]).forEach(n=>{ const ph=n.phase; if(ph in atoms) (n.atoms||[]).forEach(a=>atoms[ph].push(crystalAtom(a))) })
  const roll={ mode: skill.roll?.mode||'none', aon: skill.roll?.aon||'' }
  const dice=skill.roll?.dice_type||''; const m=/(\d+)d(\d+)/.exec(dice); roll.sides = m? +m[2] : (skill.roll?.sides||6)
  const segs=[]
  ;(skill.roll?.segments||[]).forEach((s,i)=>{
    let pts=[]; if(s.lower!=null&&s.upper!=null){ for(let p=+s.lower;p<=+s.upper;p++) pts.push(p) } else if(Array.isArray(s.points)) pts=s.points
    const ats=(s.effects||s.atoms||[]).map(crystalAtom)
    // 子段：优先读 subLanes / children；旧数据无子段 → 把分支原子按相位归入 DO/AFTER/COST 三栏
    let subs
    if(Array.isArray(s.subLanes)&&s.subLanes.length){
      subs=SUB_PHASES.map(k=>{ const sl=s.subLanes.find(x=>(x.key||x.phase)===k); return { key:k, atoms: sl?(sl.atoms||[]).map(crystalAtom):[] } })
    } else if(Array.isArray(s.children)&&s.children.length){
      subs=SUB_PHASES.map(k=>{ const sl=s.children.find(x=>(x.key||x.phase)===k); return { key:k, atoms: sl?(sl.atoms||[]).map(crystalAtom):[] } })
    } else { subs=groupAtomsToSubs(ats) }
    segs.push({ id:s.label||('b'+i), points:pts, color:'#a06bff', miss:!!s.miss, atoms:ats, subs })
  })
  roll.segments=segs
  // ★ M48/E-01：射程上限 = 类型基准(近战1/远程3/自动0) + bonus_range，走镜像函数，不自算。
  //   旧写法 (min_range + bonus_range) 把「盲区」当成了「基准」：狙击 min=4 bonus=3 被显示成 7（实际 6）。
  //   下限取 0 而非 1：自动类（auto）基准就是 0（自身格），抬到 1 会让它保存后变成「1 格自动技能」，
  //   而加载期硬闸（AUTO_WITH_TARGET_RANGE）会直接拒绝装载。
  const rf = getSkillRangeFields(skill)
  const meta={ rangeMax: Math.min(9, Math.max(0, Number(rf?.maxRange) || 0)), rangeMin: Math.max(0, Number(rf?.minRange) || 0), hitMode:'none', aoeSpread:0, aoeInner:0, aoeCenter:null, mcDirections:{} }
  if(skill.aoe&&(skill.aoe.spread>0||skill.aoe.radius>0||skill.aoe.center)){ meta.hitMode='aoe'; meta.aoeSpread=skill.aoe.spread||skill.aoe.radius||0; meta.aoeInner=skill.aoe.inner_radius||0; meta.aoeCenter=skill.aoe.center||null }
  else if(skill.map_cannon&&skill.map_cannon.directions&&Object.keys(skill.map_cannon.directions).length){ meta.hitMode='map_cannon'; meta.mcDirections=JSON.parse(JSON.stringify(skill.map_cannon.directions)) }
  return { name:skill.name||skill.key||'?', atoms, roll, meta, script:skill.script||'', description:skill.description||'' }
}
// ---- 晶体编辑器形状 → 真实 skill（保留原始遗留字段；树/效果/ROLL 分支按 v2 落库）----
function crystalToReal(key, sk, orig){
  const base = orig ? Object.assign({}, orig)
    : { entryType:'skill', category:'melee', type:'melee', action_type:['attack'], ap_cost:1, target:{type:'SINGLE_ENEMY',filter:{unit_types:[],status:'none'}}, timing:{trigger:'manual'}, cost:{ap:1} }
  base.key=key; base.name=sk.name||key; base.schema_version=2
  if(sk.description) base.description=sk.description
  if(sk.script) base.script=sk.script
  const ORDER6=['WHEN','IF','ROLL','DO','AFTER','COST']
  const tree=ORDER6.map(ph=>({ phase:ph, atoms:(sk.atoms[ph]||[]).map(a=>atomToContractCrystal(a)) }))
  const segDefs=[]
  ;(sk.roll.segments||[]).forEach(seg=>{
    const ps=seg.points||[]; if(!ps.length) return
    const sorted=[...ps].sort((a,b)=>a-b); let s=sorted[0],e=sorted[0]; const runs=[]
    for(let i=1;i<sorted.length;i++){ if(sorted[i]===e+1) e=sorted[i]; else { runs.push([s,e]); s=e=sorted[i] } }
    runs.push([s,e])
    // 子段 → subLanes（分支内三栏）；effects 取三栏并集，保持旧引擎路径也拿到分支效果
    const subLanes=(seg.subs||[]).map(sb=>({ key:sb.key, atoms:(sb.atoms||[]).map(a=>atomToContractCrystal(a)).filter(c=>c.type&&c.type!=='unknown') }))
    const effSrc=(seg.subs&&seg.subs.length)? seg.subs.flatMap(sb=>(sb.atoms||[])) : (seg.atoms||[])
    const effects=effSrc.map(a=>atomToContractCrystal(a)).filter(c=>c.type&&c.type!=='unknown')
    runs.forEach(([lo,hi])=> segDefs.push({ label:seg.label||(lo===hi?('⚄'+lo):('⚄'+lo+'-'+hi)), lower:lo, upper:hi, miss:!!seg.miss, effects, subLanes }))
  })
  base.tree=tree
  base.effects=tree.flatMap(n=>n.atoms)
  base.roll={ mode: segDefs.length?'dice':'none', dice_type:'1d'+(sk.roll.sides||6), segments: segDefs }
  // ★ M48/E-02（保存地雷修复）：只写「加成」，绝不写死 min_range，也绝不写绝对射程。
  //   旧写法 `base.min_range=1; base.bonus_range = rm-1` 把界面上的射程上限直接折成加成，
  //   等于把类型基准当成 0：远程词条 rm=6 会存成 bonus=5（引擎算 3+5=8），
  //   再叠加读侧漏基准（显示 7）就变成 1~9，狙击的 4 格盲区被抹掉且上限 +3。
  //   正确口径：bonus_range = 界面射程上限 − 类型基准；min_range 保留原值（盲区是数据，不是界面的默认值）。
  {
    const cat = resolveSkillCategory(base)
    const baseRange = Number(DEFAULT_RANGE_BY_CATEGORY[cat] ?? 1)
    if (cat === 'auto') {
      // 自动类没有「目标射程」概念（自身格，基准 0）。写任何 bonus 都会被
      // configLoader 的 AUTO_WITH_TARGET_RANGE 硬闸拒绝装载，这里直接归零。
      base.bonus_range = 0
      base.min_range = 0
    } else {
      const rm = Number(sk.meta && sk.meta.rangeMax)
      const targetMax = Number.isFinite(rm) && rm >= 0 ? Math.min(9, rm) : baseRange
      // ★ 允许负加成：配置里确实存在「比同类型基准还短」的词条（如专注射击 bonus_range=-2，
      //   远程基准 3 → 实际 1 格）。若把负值裁成 0，这类词条一保存就会从 1 格涨到 3 格。
      base.bonus_range = targetMax - baseRange
      const curMin = Number(base.min_range)
      if (!Number.isFinite(curMin)) {
        base.min_range = Number(DEFAULT_MIN_RANGE_BY_CATEGORY[cat] ?? 1)
      }
      // 盲区不得越过上限：min_range 只能小于等于派生后的射程上限
      if (base.min_range > targetMax) base.min_range = targetMax
    }
  }
  const meta=sk.meta||{hitMode:'none'}
  base.aoe = (meta.hitMode==='aoe') ? { center: meta.aoeCenter||null, spread: meta.aoeSpread||0, radius: meta.aoeSpread||0, inner_radius: meta.aoeInner||0 } : { center:null, spread:0, radius:0 }
  base.map_cannon = (meta.hitMode==='map_cannon') ? { directions: meta.mcDirections||{} } : { directions:{} }
  // 通用范围结算字段原样回写到真实配置位置；保存不得丢失。
  const coverage = sk.coverageDirty ? (sk.coverage || null) : null
  if (coverage) {
    const width = Number(coverage.width), height = Number(coverage.height), damage = Number(coverage.baseDamage)
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) throw new Error('矩形宽高必须为正整数')
    if (!Number.isFinite(damage) || damage < 0) throw new Error('固定伤害必须为不小于零的数值')
    if (!['all','enemy','ally'].includes(coverage.targetFilter || 'all')) throw new Error('请选择有效的目标过滤方式')
    // ★ M58：扇形沿轴长度——非法值内核会显式抛 RangeError，保存前先拦
    const sectorLength = Number(coverage.sectorLength)
    if (coverage.mode === 'sector' && (!Number.isInteger(sectorLength) || sectorLength < 1)) {
      throw new Error('扇形沿轴长度必须为不小于 1 的整数')
    }
    base.aoe_mode = coverage.mode || undefined
    base.aoe_rect = { width, height }
    if (coverage.mode === 'sector') base.aoe_sector = { length: sectorLength }
    base.base_damage = damage
    base.aoe_target_filter = coverage.targetFilter || 'all'
    base.engine_meta = {
      ...(base.engine_meta || {}), include_caster: !!coverage.includeCaster,
      excluded_skills: serializeExclusions(coverage.excludedSkills),
      once_per_match: !!coverage.oncePerMatch,
      fixed_damage: !!coverage.fixedDamage
    }
    if (coverage.targetingRange === 'map') base.engine_meta.targeting_range = 'map'
    else delete base.engine_meta.targeting_range
  }
  return base
}
function notifyLite(t){ const el=document.getElementById('dbMsg'); if(el){ el.textContent=t; el.style.opacity='1'; clearTimeout(el._t); el._t=setTimeout(()=>el.style.opacity='0',2400) } }
function sampleSkills(){ const s={}; const mk=(n)=>({name:n,atoms:{WHEN:[],IF:[],ROLL:[],DO:[],AFTER:[],COST:[]},roll:mkRoll(6,false,[]),meta:{rangeMax:5,hitMode:'none',aoeSpread:0,aoeInner:0,aoeCenter:null,mcDirections:{}},script:'',description:''}); ['粒子炮','盾击','扫射'].forEach(n=>s[n]=mk(n)); return s }
async function loadDB(){
  try{
    const { data } = await glossaryAPI.getConfig()
    const raw = data?.glossary?.skills || {}
    RAW = raw
    // 免伤技能候选 = 本次从数据库取回的真实词条（按 name 去重），不另立清单
    setExclusionCandidates(RAW)
    LOAD_REPORT = data?.loadReport || null
    SKILLS = {}
    Object.entries(raw).forEach(([k,v])=>{ SKILLS[k]=realToCrystal(v) })
    if(!Object.keys(SKILLS).length){ SKILLS=sampleSkills(); notifyLite('词条库为空，已载入本地样例') }
    else notifyLite('已从数据库载入 '+Object.keys(SKILLS).length+' 个词条')
  }catch(e){ SKILLS=sampleSkills(); LOAD_REPORT=null; notifyLite('词条库载入失败，使用本地样例') }
  renderLoadReport()
}
async function saveDB(){
  try{
    // ★ M6：保存前先跑 ROLL 取代式防呆（与后端共用 shared-kernel 的同一份规则）
    //   仅对「本次改动过」的词条硬阻断；存量历史违规只告警，避免连带卡死整库保存。
    const merged=Object.assign({}, RAW)
    const changedKeys=[]
    Object.keys(SKILLS).forEach(k=>{
      if(CORE_KEYS.includes(k)) return
      const real=crystalToReal(k, SKILLS[k], RAW[k])
      merged[k]=real
      if(JSON.stringify(real)!==JSON.stringify(RAW[k])) changedKeys.push(k)
    })
    const issues=[]; const legacy=[]
    Object.keys(SKILLS).forEach(k=>{
      if(CORE_KEYS.includes(k)) return
      const r=lintSkillCrystal(SKILLS[k], k)
      if(!r.ok) (changedKeys.includes(k)?issues:legacy).push(...r.errors)
    })
    if(legacy.length) console.warn('[skillLint] 存量词条存在 ROLL 取代式历史违规（未阻断，建议单独修复）', legacy)
    if(issues.length){
      const first=issues[0]
      notifyLite('已阻止保存：ROLL 取代式校验未通过（'+issues.length+' 项）—— '+first.message)
      console.warn('[skillLint] 阻断保存', issues)
      return
    }
    const { data } = await glossaryAPI.saveConfig({ skills: merged })
    if(data&&data.success===false) throw new Error(data.error||'保存失败')
    RAW=merged
    // 保存后以落库结果为候选基准，避免勾选态与库里词条名脱节
    setExclusionCandidates(RAW)
    notifyLite('已保存到数据库（共 '+Object.keys(merged).length+' 个词条）')
  }catch(e){ notifyLite('保存失败：'+(e&&e.message||e)) }
}
function applySkillState(){
  const m=(SKILLS[curKey]&&SKILLS[curKey].meta)||{rangeMax:5,hitMode:'none',aoeSpread:0,aoeInner:0,aoeCenter:null,mcDirections:{}}
  rangeMax.value=m.rangeMax||5; hitMode.value=m.hitMode||'none'; aoeSpread.value=m.aoeSpread||0; aoeInner.value=m.aoeInner||0; aoeCenter.value=m.aoeCenter||null
  mcDirections.value=JSON.parse(JSON.stringify(m.mcDirections||{})); activeDir.value=Object.keys(mcDirections.value)[0]||'right'
  coverageFromRaw(RAW[curKey] || SKILLS[curKey])
  const sk = SKILLS[curKey]
  activeSkill.value = sk || null
  if (sk) sk.coverage = { ...coverageDraft, excludedSkills: serializeExclusions(coverageDraft.excludedSkills) }
}
function createSkill(){
  let key='new_entry', n=1; while(SKILLS[key]) key='new_entry_'+(n++);
  SKILLS[key]={ name:key, atoms:{WHEN:[],IF:[],ROLL:[],DO:[],AFTER:[],COST:[]}, roll:mkRoll(6,false,[]), meta:{rangeMax:5,hitMode:'none',aoeSpread:0,aoeInner:0,aoeCenter:null,mcDirections:{}}, script:'', description:'' };
  RAW[key]=Object.assign({}, SKILLS[key]); setExclusionCandidates(RAW); curKey=key; applySkillState(); closePopover(); renderEntries(); renderBoard(); renderReadout();
}
function deleteSkill(){
  if(CORE_KEYS.includes(curKey)){ notifyLite('核心技能禁止删除：'+curKey); return }
  const rest={}; Object.keys(SKILLS).forEach(k=>{ if(k!==curKey) rest[k]=SKILLS[k] }); SKILLS=rest
  const r2={}; Object.keys(RAW).forEach(k=>{ if(k!==curKey) r2[k]=RAW[k] }); RAW=r2; setExclusionCandidates(RAW)
  curKey=Object.keys(SKILLS)[0]||''; applySkillState(); closePopover(); renderEntries(); renderBoard(); renderReadout(); notifyLite('已删除（保存后生效）：'+curKey)
}
let curKey='particle_cannon';
let selPhase=null;
const board=document.getElementById('board');
const wrap=document.querySelector('.hb-board-wrap');
const anchor=document.getElementById('popAnchor');
let baseVB={x:0,y:0,w:360,h:400};
let curVB={x:0,y:0,w:360,h:400};
const view={z:1, cx:0, cy:0};
// 尖顶(pointy-top)轴向→像素，与地图编辑器 hexUtils.pointyTopCenter / drawHexPath 同一套朝向约定
function cellXY(q,r){ return { x:Math.sqrt(3)*S*(q + r/2), y:1.5*S*r }; }
function hexPoints(cx,cy,s){ const p=[]; for(let i=0;i<6;i++){ const a=Math.PI/180*(60*i-90); p.push((cx+s*Math.cos(a)).toFixed(1)+','+(cy+s*Math.sin(a)).toFixed(1)); } return p.join(' '); }
function short(s,n=4){ s=String(s); return s.length>n? s.slice(0,n-1)+'…': s; }
function getSkill(){ return SKILLS[curKey]; }
function collectNodes(){
  const sk=getSkill();
  const nodes=[];
  const occ=new Map();
  const K=(q,r)=>q+','+r;
  nodes.push({type:'center',x:0,y:0});
  PHASES.forEach(p=>{ const c=cellXY(p.q,p.r); occ.set(K(p.q,p.r),true); nodes.push({type:'phase',phase:p,q:p.q,r:p.r,x:c.x,y:c.y,replaced:false}); });
  const rollReplace = !!(sk.roll && sk.roll.segments.length);
  PHASES.forEach(p=>{
    if(p.key==='ROLL'){
      const roll=sk.roll;
      // 排版：ROLL 分支紫色六边形横排成一条主干；每个分支向上/向下（交替）伸出一条
      // #CDF9F8 子段链，**落在分支正下方的窄带内**（对齐分支），链尾一个「＋」可再加子段。
      // 子段的原子不铺盘面，点该子段在浮层里增改。
      let cursor=p.q+1;
      roll.segments.forEach((s,i)=>{
        const bq=cursor, br=p.r;
        occ.set(K(bq,br),true);
        const bc=cellXY(bq,br);
        nodes.push({type:'bnode',phase:p,q:bq,r:br,x:bc.x,y:bc.y,seg:s,idx:i});
        const subs=(Array.isArray(s.subs)&&s.subs.length)? s.subs : defaultSubs();
        if(!s.subs||!s.subs.length) s.subs=subs;
        const dir=(i%2===0)? -1 : 1;   // 偶数分支的子链向上(r 递减)，奇数向下(r 递增)
        // 尖顶六角格没有「同列直落」的邻居：向下只有 SW(Δq=0,Δr=+1) 或 SE(Δq=+1,Δr=+1)，
        // 一直走 SW 会每格右移半格，一直走 SE 会每格右移一格半。故隔一步改用 (q-1) 列，
        // 使子链始终落在分支正下方 ±半格的窄带里（视觉上与分支对齐，不会串到隔壁分支）。
        // 通式：第 k 个位置 q = bq - dir*floor(k/2)，r = br + k*dir（k = sj+1）。
        const slot=(k)=>[ bq - dir*Math.floor(k/2), br + k*dir ];
        let placed=0;
        subs.forEach((sb,sj)=>{
          const [q,r]=slot(sj+1);
          if(occ.has(K(q,r))) return;
          occ.set(K(q,r),true);
          const hc=cellXY(q,r);
          nodes.push({type:'bsub',phase:p,q,r,x:hc.x,y:hc.y,seg:s,idx:i,sub:sb,sj,dir});
          placed++;
        });
        { const [aq,ar]=slot(placed+1);
          if(!occ.has(K(aq,ar))){ occ.set(K(aq,ar),true); const ac=cellXY(aq,ar); nodes.push({type:'bsubadd',phase:p,q:aq,r:ar,x:ac.x,y:ac.y,seg:s,idx:i,dir}); } }
        cursor = bq+1;   // 分支紧邻成横排主干
      });
      const tr=p.r;
      if(!occ.has(K(cursor,tr))){ const pt=cellXY(cursor,tr); nodes.push({type:'bnew',phase:p,q:cursor,r:tr,x:pt.x,y:pt.y}); }
    } else {
      const replaced = rollReplace && (p.key==='DO'||p.key==='AFTER'||p.key==='COST');
      const atoms = replaced? [] : (sk.atoms[p.key]||[]);
      let n=0;
      atoms.forEach(a=>{ const q=p.q*(n+2), r=p.r*(n+2); const pt=cellXY(q,r); occ.set(K(q,r),true); nodes.push({type:'atom',phase:p,q,r,x:pt.x,y:pt.y,idx:n,atom:a}); n++; });
      let aq=p.q*(atoms.length+2), ar=p.r*(atoms.length+2); while(occ.has(K(aq,ar))){ aq+=p.q; ar+=p.r; }
      if(!replaced && !occ.has(K(aq,ar))){ const pt=cellXY(aq,ar); nodes.push({type:'add',phase:p,q:aq,r:ar,x:pt.x,y:pt.y}); }
    }
  });
  return nodes;
}
function renderBoard(){
  const nodes=collectNodes();
  const sk=getSkill();
  let minX=1e9,maxX=-1e9,minY=1e9,maxY=-1e9;
  nodes.forEach(c=>{ minX=Math.min(minX,c.x);maxX=Math.max(maxX,c.x);minY=Math.min(minY,c.y);maxY=Math.max(maxY,c.y); });
  const padX=S*1.4, padY=S*1.2;
  const maxDist=Math.max(Math.hypot(maxX,maxY),Math.hypot(minX,minY),Math.hypot(maxX,minY),Math.hypot(minX,maxY));
  const ringR=maxDist+34, hexR=ringR+18, vbPad=ringR+64;
  baseVB={x:-(vbPad),y:-(vbPad),w:vbPad*2,h:vbPad*2};
  const z=view.z;
  curVB={ x: view.cx - baseVB.w/(2*z), y: view.cy - baseVB.h/(2*z), w: baseVB.w/z, h: baseVB.h/z };
  board.setAttribute('viewBox',`${curVB.x} ${curVB.y} ${curVB.w} ${curVB.h}`);
  document.getElementById('zpct').textContent=Math.round(z*100)+'%';
  let defs='<defs>';
  PHASES.forEach(p=>{ defs+=`<radialGradient id="glow_${p.key}" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="${p.color}" stop-opacity="0.55"/><stop offset="100%" stop-color="${p.color}" stop-opacity="0"/></radialGradient>`; });
  defs+='<marker id="arrow" markerWidth="10" markerHeight="10" refX="7" refY="3" orient="auto"><path d="M0,0 L7,3 L0,6 Z" fill="#ffd597"/></marker>';
  defs+='</defs>';
  let field='';
  PHASES.forEach(p=>{ const c=cellXY(p.q,p.r); const ang=Math.atan2(c.y,c.x); const gx=Math.cos(ang)*ringR*0.72, gy=Math.sin(ang)*ringR*0.72;
    field+=`<circle cx="${gx.toFixed(1)}" cy="${gy.toFixed(1)}" r="${(ringR*0.5).toFixed(1)}" fill="url(#glow_${p.key})"><animate attributeName="r" values="${(ringR*0.42).toFixed(1)};${(ringR*0.56).toFixed(1)};${(ringR*0.42).toFixed(1)}" dur="4s" repeatCount="indefinite"/></circle>`; });
  field+=`<polygon points="${hexPoints(0,0,hexR)}" fill="none" stroke="rgba(255,176,0,.28)" stroke-width="2"/>`;
  field+=`<circle cx="0" cy="0" r="${ringR.toFixed(1)}" fill="none" stroke="rgba(255,213,151,.5)" stroke-width="2.5" stroke-dasharray="10 14"><animateTransform attributeName="transform" type="rotate" from="0 0 0" to="360 0 0" dur="26s" repeatCount="indefinite"/></circle>`;
  const angOf={}; PHASES.forEach(p=>{ const c=cellXY(p.q,p.r); angOf[p.key]=Math.atan2(c.y,c.x); });
  for(let i=0;i<ORDER.length;i++){ const a0=angOf[ORDER[i]], a1=angOf[ORDER[(i+1)%ORDER.length]];
    const x0=Math.cos(a0)*ringR, y0=Math.sin(a0)*ringR, x1=Math.cos(a1)*ringR, y1=Math.sin(a1)*ringR;
    field+=`<path d="M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${ringR.toFixed(1)} ${ringR.toFixed(1)} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" fill="none" stroke="rgba(255,213,151,.35)" stroke-width="1.5" marker-end="url(#arrow)"/>`;
  }
  let conn='';
  PHASES.forEach(p=>{
    const c=cellXY(p.q,p.r);
    if(p.key==='ROLL'){
      const roll=sk.roll; let prevNode={x:c.x,y:c.y};
      roll.segments.forEach((s,i)=>{ const b=nodes.find(n=>n.type==='bnode'&&n.seg===s); if(!b) return; conn+=line(prevNode,b,p.color); prevNode=b;
        let pv=b;
        nodes.filter(n=>n.type==='bsub'&&n.seg===s).sort((a,b2)=>a.sj-b2.sj).forEach(sb=>{ conn+=line(pv,sb,'#8fe7e2'); pv=sb; });
        const addN=nodes.find(n=>n.type==='bsubadd'&&n.seg===s); if(addN) conn+=line(pv,addN,'#8fe7e2');
      });
      const tail=nodes.find(n=>n.type==='bnew'); if(tail) conn+=line(prevNode,tail,p.color);
    } else { const atoms=sk.atoms[p.key]||[]; let prev={x:c.x,y:c.y};
      atoms.forEach((a,i)=>{ const pt=cellXY(p.q*(i+2),p.r*(i+2)); conn+=line(prev,{x:pt.x,y:pt.y},p.color); prev={x:pt.x,y:pt.y}; });
      const pt=cellXY(p.q*(atoms.length+2),p.r*(atoms.length+2)); conn+=line(prev,{x:pt.x,y:pt.y},p.color);
    }
  });
  let hex='';
  nodes.forEach(c=>{
    if(c.type==='center'){ const score=computeScore();
      hex+=`<g class="hb-hex"><polygon class="hb-hexfill" points="${hexPoints(0,0,S*0.9)}" fill="#0e1824" stroke="rgba(255,176,0,.6)" stroke-width="2"/>
        <text class="hb-center-name" x="0" y="-4">${sk.name}</text><text class="hb-center-score" x="0" y="13">完整度 ${score}/100</text></g>`;
    } else if(c.type==='phase'){ const n = sk.atoms[c.phase.key]||[];
      const sel=c.phase.key===selPhase?'sel':'';
      if(c.replaced){
        hex+=`<g class="hb-hex ${sel}" data-id="phase:${c.phase.key}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}" opacity="0.5">
          <polygon class="hb-hexfill" points="${hexPoints(c.x,c.y,S*0.94)}" fill="${c.phase.color}" fill-opacity="0.35" stroke="rgba(10,22,40,.6)" stroke-width="2" stroke-dasharray="4 3"/>
          <text class="hb-hexlabel" x="${c.x}" y="${c.y-5}">${c.phase.key}</text><text class="hb-hexcn" x="${c.x}" y="${c.y+8}">${c.phase.cn}</text>
          <text class="hb-hexrepl" x="${c.x}" y="${c.y+21}">ROLL取代</text></g>`;
      } else {
        hex+=`<g class="hb-hex ${sel}" data-id="phase:${c.phase.key}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}">
          <polygon class="hb-hexfill" points="${hexPoints(c.x,c.y,S*0.94)}" fill="${c.phase.color}" fill-opacity="0.85" stroke="rgba(10,22,40,.6)" stroke-width="2"/>
          <text class="hb-hexlabel" x="${c.x}" y="${c.y-5}">${c.phase.key}</text><text class="hb-hexcn" x="${c.x}" y="${c.y+8}">${c.phase.cn}</text>
          <text class="hb-hexcount" x="${c.x}" y="${c.y+21}">${n.length}</text></g>`;
      }
    } else if(c.type==='atom'){ const id=`atom:${c.phase.key}#${c.idx}`;
      hex+=`<g class="hb-hex" data-id="${id}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}"><polygon class="hb-hexfill" points="${hexPoints(c.x,c.y,S*0.88)}" fill="${c.phase.color}" fill-opacity="0.6" stroke="${c.phase.color}" stroke-width="1.5"/>
        <text class="hb-atomlabel" x="${c.x}" y="${c.y+3}">${short(c.atom.label,5)}</text></g>`;
    } else if(c.type==='add'){ const id=`add:${c.phase.key}`;
      hex+=`<g class="hb-hex" data-id="${id}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}"><polygon class="hb-hexfill" points="${hexPoints(c.x,c.y,S*0.8)}" fill="none" stroke="${c.phase.color}" stroke-opacity="0.7" stroke-width="2" stroke-dasharray="4 3"/>
        <text class="hb-addhex" x="${c.x}" y="${c.y+5}">＋</text></g>`;
    } else if(c.type==='bnode'){
      const label=c.seg.miss?'未命中':(Array.isArray(c.seg.points)?c.seg.points.join(','):c.seg.points);
      const isFirst=c.idx===0; const id=`bnode:${c.seg.id}`;
      hex+=`<g class="hb-hex" data-id="${id}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}">
        <polygon class="hb-hexfill" points="${hexPoints(c.x,c.y,S*1.0)}" fill="${c.phase.color}" fill-opacity="${c.seg.miss?0.45:0.85}" stroke="rgba(10,22,40,.6)" stroke-width="2"/>
        ${isFirst?`<text class="hb-hexcn" x="${c.x}" y="${c.y-12}" fill="#fff" opacity="0.9">ROLL</text>`:''}
        <text class="hb-branchlabel" x="${c.x}" y="${c.y-2}">${label}</text>
        <text class="hb-branchsub" x="${c.x}" y="${c.y+11}">${(c.seg.subs||[]).reduce((n,sb)=>n+(sb.atoms||[]).length,0)} 原子</text></g>`;
    } else if(c.type==='bsub'){ const id=`bsub:${c.seg.id}:${c.sj}`;
      hex+=`<g class="hb-hex" data-id="${id}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}">
        <polygon class="hb-hexfill" points="${hexPoints(c.x,c.y,S*0.92)}" fill="#CDF9F8" stroke="#5fd7d2" stroke-width="2"/>
        <text class="hb-sublabel" x="${c.x}" y="${c.y-3}">${c.sub.key}</text>
        <text class="hb-subcount" x="${c.x}" y="${c.y+8}">${(c.sub.atoms||[]).length}</text></g>`;
    } else if(c.type==='bsubadd'){ const id=`bsubadd:${c.seg.id}`;
      hex+=`<g class="hb-hex" data-id="${id}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}">
        <polygon class="hb-hexfill" points="${hexPoints(c.x,c.y,S*0.82)}" fill="rgba(205,249,248,.10)" stroke="#8fe7e2" stroke-opacity="0.9" stroke-width="2" stroke-dasharray="4 3"/>
        <text class="hb-addhex-cy" x="${c.x}" y="${c.y+5}">＋</text></g>`;
    } else if(c.type==='bnew'){ const id=`bnew:`;
      hex+=`<g class="hb-hex" data-id="${id}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}">
        <polygon class="hb-hexfill" points="${hexPoints(c.x,c.y,S*0.96)}" fill="none" stroke="#a06bff" stroke-opacity="0.85" stroke-width="2" stroke-dasharray="4 3"/>
        <text class="hb-addhex" x="${c.x}" y="${c.y+5}">＋</text></g>`;
    }
  });
  let labels=''; PHASES.forEach(p=>{ const c=cellXY(p.q,p.r); const ang=Math.atan2(c.y,c.x); const lx=Math.cos(ang)*(ringR+34), ly=Math.sin(ang)*(ringR+34);
    labels+=`<text class="hb-flowlabel" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" fill="${p.color}">${p.key}</text>`; });
  board.innerHTML = defs + `<g opacity="0.95">${field}</g>` + `<g>${conn}</g>` + `<g>${hex}</g>` + `<g>${labels}</g>`;
  board.querySelectorAll('.hb-hex').forEach(g=>g.addEventListener('click',ev=>{ ev.stopPropagation(); if(window.__panMoved){window.__panMoved=false;return;} onHexClick(g.dataset.id); }));
  document.getElementById('scoreTop').textContent=computeScore();
  renderWarn();
}
function line(a,b,color){ return `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${color}" stroke-opacity="0.4" stroke-width="2"/>`; }
function onHexClick(id){
  const _ci=id.indexOf(':'); const type=_ci<0?id:id.slice(0,_ci); const rest=_ci<0?'':id.slice(_ci+1);
  if(type==='phase'){
    if((rest==='DO'||rest==='AFTER'||rest==='COST') && !!(getSkill().roll?.segments?.length)) return;
    selPhase=rest; renderBoard();
    if(rest==='ROLL') focusRollView(); else resetView();
  }
  else if(type==='add'){ openAdd(rest); }
  else if(type==='atom'){ const [pk,idx]=rest.split('#'); openAtom(pk,+idx); }
  else if(type==='bnode'){ openBranch(rest); focusRollView(); }
  else if(type==='bsub'){ const [sid,si]=rest.split(':'); openSub(sid,+si); focusRollView(); }
  else if(type==='bsubadd'){ openSubNew(rest); focusRollView(); }
  else if(type==='bnew'){ addRollBranch(); focusRollView(); }
}
function viewBoxToScreen(vx,vy){ const sr=board.getBoundingClientRect(),wr=wrap.getBoundingClientRect(); const sx=sr.width/curVB.w,sy=sr.height/curVB.h; return {x:sr.left-wr.left+(vx-curVB.x)*sx,y:sr.top-wr.top+(vy-curVB.y)*sy}; }
function positionPop(pop,id){
  const el=document.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if(!el){ anchor.innerHTML=''; return; }
  const d=el.getBoundingClientRect(), wr=wrap.getBoundingClientRect();
  const vx=+el.dataset.x, vy=+el.dataset.y;
  const sc=viewBoxToScreen(vx,vy);
  const left=sc.x, top=sc.y;
  const pw=pop.offsetWidth||240, ph=pop.offsetHeight||140;
  pop.style.left=Math.max(8,Math.min(left, wr.width-pw-8))+'px';
  pop.style.top=Math.max(8, top+20)+'px';
  pop.style.setProperty('--arrow', Math.max(14, Math.min(top, ph-14))+'px');
}
function closePopover(){ anchor.innerHTML=''; pop.value=null; selPhase=null; resetView(); renderBoard(); }
const docClick=(e)=>{ if(anchor.firstElementChild && !anchor.contains(e.target) && !e.target.closest('.hb-hex')) closePopover(); };
document.addEventListener('click', docClick);
// ---- 多级弹层（CascadePopover）数据装配：段 → 组 → 原子 → 字段 ----
const RANGE_ATOM_KEYS = new Set(['in_range','mutual_in_range','not_in_scan','map_cannon','aoe','displace','scan_reveal_r'])
const RANGE_FIELD_KEYS = new Set(['min_range','max_range','cast_range','spread','inner_radius','length','width','distance','radius'])
const RANGE_HINT = '🖌 射程/范围支持画布编辑：点击该字段即可在小网格上拖拽设定 →'
const PHASE_GROUPS = {
  DO:   [ {key:'D',label:'伤害 D'}, {key:'F',label:'状态 F'}, {key:'H',label:'空间 H'}, {key:'I',label:'信息 I'}, {key:'J',label:'所有权 J'}, {key:'W',label:'目标 W'}, {key:'X',label:'引擎 X'} ],
  COST: [ {key:'E',label:'资源 E'}, {key:'K',label:'元能力 K'} ]
}
function annotateAtoms(list){
  return (list||[]).map(a=>({
    key:a.key, label:a.label, grp:a.grp, effectType:a.effectType,
    fields:(a.fields||[]).map(f=>({ ...f, rangeField: RANGE_FIELD_KEYS.has(f.key) })),
    hint: RANGE_ATOM_KEYS.has(a.key) ? RANGE_HINT : undefined
  }))
}
function groupAtoms(phase, list){
  const m={}; (PHASE_GROUPS[phase]||[]).forEach(g=> m[g.key]=annotateAtoms(list.filter(a=>a.grp===g.key))); return m
}
function openAdd(phase){
  const list=atomsForPhase(phase);
  if(!list.length) return;
  pop.value={
    mode:'add', phase, color:PHASE_COLOR[phase], anchorId:`add:${phase}`,
    groups: PHASE_GROUPS[phase]||null,
    atomsByGroup: PHASE_GROUPS[phase]? groupAtoms(phase,list):null,
    atoms: annotateAtoms(list)
  };
}
function openAtom(phase, idx){
  const a=getSkill().atoms[phase][idx];
  const list=atomsForPhase(phase);
  const def={ key:a.key, label:a.label, grp:a.grp, effectType:a.effectType,
    fields:(a.fields||[]).map(f=>({ ...f, rangeField: RANGE_FIELD_KEYS.has(f.key) })) };
  pop.value={
    mode:'edit', phase, color:PHASE_COLOR[phase], anchorId:`atom:${phase}#${idx}`, index:idx,
    groups: PHASE_GROUPS[phase]||null,
    atomsByGroup: PHASE_GROUPS[phase]? groupAtoms(phase,list):null,
    atoms: annotateAtoms(list),
    current: { atomDef: def, values: a.values||{} }
  };
}
function handleCascadeSave(p){
  const ph=p.phase, sk=getSkill();
  if(p.mode==='add'){
    const def=p.atomDef; const values={};
    def.fields.forEach(f=> values[f.key]=(p.values&&p.values[f.key]!==undefined)?p.values[f.key]:f.default);
    sk.atoms[ph].push({ key:def.key, label:def.label, effectType:def.effectType, grp:def.grp, fields:def.fields, values });
  } else if(p.mode==='edit'){
    const arr=sk.atoms[ph];
    if(p.delete){ arr.splice(p.index,1); }
    else { const def=p.atomDef; const values={};
      def.fields.forEach(f=> values[f.key]=(p.values&&p.values[f.key]!==undefined)?p.values[f.key]:f.default);
      Object.assign(arr[p.index], { key:def.key, label:def.label, effectType:def.effectType, grp:def.grp, fields:def.fields, values }); }
  }
  closePopover(); renderBoard(); renderReadout();
}
function handleCascadeClose(){ closePopover(); }
cascadeBridge = { save: handleCascadeSave, close: handleCascadeClose }
function openRollHub(){
  const r=getSkill().roll;
  anchor.innerHTML=`<div class="hb-pop purple" style="--arrow:20px"><h4><span class="dot" style="background:#a06bff"></span>ROLL · 掷骰判定<button class="x">✕</button></h4>
    <div class="hb-fields"><label>骰面数</label><input id="f_sides" type="number" min="2" max="100" value="${r.sides}"/>
      <label>判定点</label><input id="f_aon" value="${r.aon||''}" placeholder="如 6 或 4+"/></div>
    <p class="hb-mini">ROLL 取代式：命中分支后，主干 DO / AFTER / COST 被整段跳过。</p>
    <div class="hb-actions"><button id="f_save">保存</button></div></div>`;
  anchor.querySelector('.x').onclick=closePopover;
  anchor.querySelector('#f_save').onclick=()=>{ r.sides=+anchor.querySelector('#f_sides').value||6; r.aon=anchor.querySelector('#f_aon').value.trim(); closePopover(); renderBoard(); };
  positionPop(anchor.firstElementChild, `phase:ROLL`);
}
function openBranch(segId){
  const seg=getSkill().roll.segments.find(s=>s.id===segId);
  anchor.innerHTML=`<div class="hb-pop purple" style="--arrow:20px"><h4><span class="dot" style="background:#a06bff"></span>ROLL 分支<button class="x">✕</button></h4>
    <div class="hb-fields"><label>骰点</label><input id="f_points" value="${(seg.points||[]).join(',')}" placeholder="如 6 或 4,5,6"/>
      <label>未命中</label><select id="f_miss"><option value="0" ${!seg.miss?'selected':''}>否</option><option value="1" ${seg.miss?'selected':''}>是</option></select></div>
    <p class="hb-mini">该分支的 #CDF9F8 子段斜向挂在分支旁；点某个子段可增改其原子（按相位归段）。</p>
    <div class="hb-actions"><button id="f_save">保存</button><button class="del" id="f_del">删除分支</button></div></div>`;
  anchor.querySelector('.x').onclick=closePopover;
  anchor.querySelector('#f_save').onclick=()=>{ const p=anchor.querySelector('#f_points').value.split(',').map(s=>s.trim()).filter(Boolean); seg.points=p; seg.miss=anchor.querySelector('#f_miss').value==='1'; closePopover(); renderBoard(); renderReadout(); };
  anchor.querySelector('#f_del').onclick=()=>{ const arr=getSkill().roll.segments; arr.splice(arr.indexOf(seg),1); closePopover(); renderBoard(); renderReadout(); };
  positionPop(anchor.firstElementChild, `bnode:${segId}`);
}
// ---- 分支内「子段」（#CDF9F8 斜链）编辑：点六边形在浮层里增改其原子 ----
function openSub(segId,si){
  const seg=getSkill().roll.segments.find(s=>s.id===segId); if(!seg) return;
  const sb=(seg.subs||[])[si]; if(!sb) return;
  const list=atomsForPhase(sb.key);
  const rows=(sb.atoms||[]).map((a,i)=>`<div class="hb-subrow"><span class="hb-subatom">${a.label}</span><span class="hb-subgrp">${a.grp}</span><button data-i="${i}" title="编辑参数">⚙</button><button class="del" data-del="${i}" title="删除">✕</button></div>`).join('')||'<p class="hb-mini">（该子段暂无原子）</p>';
  anchor.innerHTML=`<div class="hb-pop cyan" style="--arrow:20px"><h4><span class="dot" style="background:#CDF9F8"></span>子段 · ${sb.key} ${SUB_CN[sb.key]||''}<button class="x">✕</button></h4>
    <div class="hb-fields"><label>相位</label><select id="f_phase">${SUB_PHASES.map(k=>`<option value="${k}" ${k===sb.key?'selected':''}>${k} · ${SUB_CN[k]}</option>`).join('')}</select></div>
    <div class="hb-sublist">${rows}</div>
    <div class="hb-fields"><label>加原子</label><select id="f_add">${list.map(a=>`<option value="${a.key}">${a.label}</option>`).join('')}</select></div>
    <p class="hb-mini">命中该分支后，子段效果取代主干同名段；原子按相位归段。</p>
    <div class="hb-actions"><button id="f_addb">添加原子</button><button class="del" id="f_del">删除子段</button></div></div>`;
  const pop=anchor.firstElementChild;
  pop.querySelector('.x').onclick=closePopover;
  pop.querySelector('#f_phase').onchange=e=>{ const nk=e.target.value; if(nk!==sb.key && !(seg.subs||[]).some(x=>x!==sb&&x.key===nk)){ sb.key=nk; renderBoard(); renderReadout(); openSub(segId, si); } };
  pop.querySelector('#f_addb').onclick=(ev)=>{ ev.stopPropagation(); const def=list.find(a=>a.key===pop.querySelector('#f_add').value); if(!def) return; const values={}; (def.fields||[]).forEach(f=>values[f.key]=f.default); sb.atoms=sb.atoms||[]; sb.atoms.push({key:def.key,label:def.label,effectType:def.effectType,grp:def.grp,fields:def.fields,values}); renderBoard(); renderReadout(); openSub(segId, si); };
  pop.querySelector('#f_del').onclick=(ev)=>{ ev.stopPropagation(); seg.subs=(seg.subs||[]).filter(x=>x!==sb); closePopover(); renderBoard(); renderReadout(); };
  pop.querySelectorAll('[data-del]').forEach(b=>b.onclick=(ev)=>{ ev.stopPropagation(); sb.atoms.splice(+b.dataset.del,1); renderBoard(); renderReadout(); openSub(segId, si); });
  pop.querySelectorAll('[data-i]').forEach(b=>b.onclick=(ev)=>{ ev.stopPropagation(); openSubAtom(segId, si, +b.dataset.i); });
  positionPop(pop, `bsub:${segId}:${si}`);
}
function openSubNew(segId){
  const seg=getSkill().roll.segments.find(s=>s.id===segId); if(!seg) return;
  anchor.innerHTML=`<div class="hb-pop cyan" style="--arrow:20px"><h4><span class="dot" style="background:#CDF9F8"></span>新增子段<button class="x">✕</button></h4>
    <div class="hb-fields"><label>相位</label><select id="f_phase">${SUB_PHASES.map(k=>`<option value="${k}">${k} · ${SUB_CN[k]}</option>`).join('')}</select></div>
    <p class="hb-mini">在该 ROLL 分支下加一个 #CDF9F8 子段（斜链）。命中分支时，子段效果取代主干同名段。</p>
    <div class="hb-actions"><button id="f_save">添加</button></div></div>`;
  const pop=anchor.firstElementChild;
  pop.querySelector('.x').onclick=closePopover;
  pop.querySelector('#f_save').onclick=(ev)=>{ ev.stopPropagation(); const nk=pop.querySelector('#f_phase').value; seg.subs=seg.subs||[]; seg.subs.push({key:nk,atoms:[]}); renderBoard(); renderReadout(); openSub(segId, seg.subs.length-1); };
  positionPop(pop, `bsubadd:${segId}`);
}
function openSubAtom(segId,si,idx){
  const seg=getSkill().roll.segments.find(s=>s.id===segId); if(!seg) return;
  const sb=(seg.subs||[])[si]; const a=sb&&sb.atoms&&sb.atoms[idx]; if(!a) return;
  const list=atomsForPhase(sb.key);
  const opts=list.map(d=>`<option value="${d.key}" ${d.key===a.key?'selected':''}>${d.label}</option>`).join('');
  anchor.innerHTML=`<div class="hb-pop cyan" style="--arrow:20px"><h4><span class="dot" style="background:#CDF9F8"></span>${sb.key} · 原子参数<button class="x">✕</button></h4>
    <div class="hb-fields"><label>原子</label><select id="f_atom">${opts}</select></div>
    <div id="f_fields"></div>
    <div class="hb-actions"><button id="f_save">保存</button><button id="f_back">返回</button><button class="del" id="f_del">删除</button></div></div>`;
  const pop=anchor.firstElementChild;
  const renderF=(key)=>{ const def=list.find(d=>d.key===key)||a; const box=pop.querySelector('#f_fields'); const flds=def.fields||[]; box.innerHTML = flds.length? '<div class="hb-fields">'+flds.map(f=>fieldRow(f,a.values)).join('')+'</div>' : '<p class="hb-mini">该原子无参数</p>'; };
  pop.querySelector('.x').onclick=closePopover;
  pop.querySelector('#f_atom').onchange=e=>{ const def=list.find(d=>d.key===e.target.value); if(def){ const nv={}; (def.fields||[]).forEach(f=>nv[f.key]=f.default); Object.assign(a,{key:def.key,label:def.label,effectType:def.effectType,grp:def.grp,fields:def.fields,values:Object.assign({},a.values,nv)}); renderF(def.key); } };
  renderF(a.key);
  pop.querySelector('#f_save').onclick=(ev)=>{ ev.stopPropagation(); const key=pop.querySelector('#f_atom').value; const def=list.find(d=>d.key===key); if(!def) return; const values={}; def.fields.forEach(f=>values[f.key]=readField(pop,f)); Object.assign(a,{key:def.key,label:def.label,effectType:def.effectType,grp:def.grp,fields:def.fields,values}); renderBoard(); renderReadout(); openSub(segId, si); };
  pop.querySelector('#f_back').onclick=(ev)=>{ ev.stopPropagation(); openSub(segId, si); };
  pop.querySelector('#f_del').onclick=(ev)=>{ ev.stopPropagation(); sb.atoms.splice(idx,1); renderBoard(); renderReadout(); openSub(segId, si); };
  positionPop(pop, `bsub:${segId}:${si}`);
}
function addRollBranch(){
  const r=getSkill().roll; const id='b'+(Date.now()%100000);
  r.segments.push({id,points:[r.segments.length+1],color:'#a06bff',miss:false,atoms:[],subs:defaultSubs()});
  renderBoard();
}
function computeScore(){
  const sk=getSkill(); let s=0;
  ['WHEN','IF','DO','AFTER','COST'].forEach(k=>{ s+=Math.min(20,(sk.atoms[k]||[]).length*4); });
  s+=Math.min(20, (sk.roll?.segments||[]).length*9);
  return Math.min(100,Math.round(s));
}
// ★ T-04a：加载报告渲染（词条现状分类，可展开明细）
function renderLoadReport(){
  const el=document.getElementById('loadReport');
  if(!el) return;
  el.style.margin='4px 0 8px';
  if(!LOAD_REPORT){ el.innerHTML=''; return; }
  const r=LOAD_REPORT;
  const notices=r.notices||[], errors=r.errors||[];
  const placeholder=errors.filter(e=>String(e.reason).includes('占位'));
  const noTree=errors.length-placeholder.length;
  const chip=(txt,color)=>'<span style="font-size:11px;padding:1px 6px;border:1px solid '+color+';border-radius:4px;opacity:.92">'+txt+'</span>';
  let html='<div id="lrToggle" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;cursor:pointer;user-select:none">'
    + chip('词条库 '+r.total+' 条','rgba(255,176,0,.45)')
    + chip('ⓘ 设计如此 '+notices.length,'rgba(120,200,255,.45)')
    + chip('⚠ 待迁移 '+errors.length,'rgba(255,120,120,.45)')
    + '<span style="font-size:11px;opacity:.6;margin-left:auto">'+(loadReportOpen?'▾ 收起':'▸ 详情')+'</span></div>';
  if(loadReportOpen){
    html+='<div style="margin-top:6px;padding:6px 8px;border:1px solid rgba(255,255,255,.12);border-radius:5px;font-size:11px;line-height:1.7;max-height:260px;overflow:auto">'
      +'<div style="opacity:.85"><b>ⓘ 设计如此（不注册为相位词条）</b></div>'
      + notices.map(n=>'<div style="opacity:.7">· '+n.key+'：'+n.reason+'</div>').join('')
      +'<div style="opacity:.85;margin-top:6px"><b>⚠ 待迁移 / 真问题</b></div>'
      +'<div style="opacity:.7">· 迁移占位树 '+placeholder.length+' 条（隔离保护，防止空操作覆盖内置词条）</div>'
      +'<div style="opacity:.7">· 无有效六段树 '+noTree+' 条（待数据迁移，见 T-04）</div>'
      +'<div style="opacity:.55;margin-top:6px">说明：相位词条编译 '+((r.compiled||[]).length)+' 条；跳过 '+r.skippedCount+' 条（含上述两类）。</div>'
      +'</div>';
  }
  el.innerHTML=html;
  const t=document.getElementById('lrToggle');
  if(t) t.onclick=()=>{ loadReportOpen=!loadReportOpen; renderLoadReport(); };
}
function renderEntries(){
  const wrap=document.getElementById('entries');
  wrap.innerHTML=Object.entries(SKILLS).map(([k,v])=>`<button class="hb-entry ${k===curKey?'on':''}" data-k="${k}"><span class="hb-gem"></span><span class="hb-name">${v.name}</span></button>`).join('');
  wrap.querySelectorAll('.hb-entry').forEach(b=>b.onclick=()=>{ curKey=b.dataset.k; applySkillState(); closePopover(); renderEntries(); renderBoard(); renderReadout(); });
}
function renderReadout(){
  const sk=getSkill(); let out='【'+sk.name+'】\n';
  const order=ORDER;
  order.forEach(k=>{ const p=PHASES.find(x=>x.key===k); out+=`\n◆ ${k} · ${p.cn}\n`;
    if(k==='ROLL'){ (sk.roll?.segments||[]).forEach(s=>{ const pts=Array.isArray(s.points)?s.points.join('/'):s.points; out+=`   · ⚄${pts}${s.miss?'（未命中）':''}\n`; (s.subs||[]).forEach(sb=>{ const at=(sb.atoms||[]).map(a=>`${a.label}[${a.grp}]`).join('、')||'（空）'; out+=`       - ${sb.key}：${at}\n`; }); }); }
    else { const a=sk.atoms[k]||[]; out+= a.length? a.map(x=>`   · ${x.label}[${x.grp}]`).join('\n')+'\n' : '   · （空）\n'; }
  });
  out+=`\n完整度：${computeScore()}/100`;
  document.getElementById('readout').textContent=out;
}
function validateSkill(sk){
  const warns=[];
  const rollActive=!!(sk.roll&&sk.roll.segments&&sk.roll.segments.length);
  if(rollActive){
    ['DO','AFTER','COST'].forEach(k=>{ if((sk.atoms[k]||[]).length) warns.push(k); });
    if(sk.roll.segments.length<2) warns.push('BRANCHES');
  }
  return warns;
}
function renderWarn(){
  const sk=getSkill(); const w=validateSkill(sk);
  const el=document.getElementById('skillWarn');
  if(!w.length){ el.className='hb-warn'; el.innerHTML=''; return; }
  const stray=w.filter(x=>x!=='BRANCHES');
  let msg='';
  if(stray.length) msg+=`⚠ ROLL 取代式冲突：ROLL 已配置分支，但主干 ${stray.join(' / ')} 仍含原子。引擎命中分支时会静默丢弃主干效果，应清空。`;
  if(w.includes('BRANCHES')) msg+=`⚠ ROLL 非空时走向应至少 2 种（当前仅 ${sk.roll.segments.length} 个分支）。`;
  el.innerHTML=`<div>${msg}</div>`+(stray.length?`<button id="fixWarn">一键清空主干 ${stray.join('/')}</button>`:'');
  el.className='hb-warn show';
  const fb=el.querySelector('#fixWarn');
  if(fb) fb.onclick=()=>{ stray.forEach(k=>{ getSkill().atoms[k]=[]; }); closePopover(); renderBoard(); renderReadout(); };
}
// ---- 初始化：从真实数据库载入（GET /api/combat-glossary/config）----
loadDB().then(()=>{ if(!SKILLS[curKey]) curKey=Object.keys(SKILLS)[0]||''; applySkillState(); renderEntries(); renderBoard(); renderReadout(); })
  .catch(()=>{ applySkillState(); renderEntries(); renderBoard(); renderReadout(); });
const dbSave=document.getElementById('dbSave'); if(dbSave) dbSave.onclick=saveDB;
const newEntry=document.getElementById('newEntry'); if(newEntry) newEntry.onclick=createSkill;
const delEntry=document.getElementById('delEntry'); if(delEntry) delEntry.onclick=deleteSkill;
let animating=false;
function animateView(targetZ,targetCX,targetCY,duration=420){
  if(animating){ animating=false; }
  const startZ=view.z,startCX=view.cx,startCY=view.cy;
  const t0=performance.now(); animating=true;
  function step(t){ if(!animating) return; const p=Math.min(1,(t-t0)/duration); const e=p*(2-p);
    view.z=startZ+(targetZ-startZ)*e; view.cx=startCX+(targetCX-startCX)*e; view.cy=startCY+(targetCY-startCY)*e;
    renderBoard(); if(p<1) requestAnimationFrame(step); else animating=false; }
  requestAnimationFrame(step);
}
function focusRollView(){ const z=2.44; const padX=0.20, padY=0.20; const vw=baseVB.w/z, vh=baseVB.h/z; const vx=-padX*vw; const vy=-(1-padY)*vh; animateView(z, vx+vw/2, vy+vh/2); }
function resetView(){ animateView(1,0,0); }
function clamp(v,a,b){ return Math.max(a,Math.min(b,v)); }
function applyZoom(factor, clientX, clientY){
  const rect=board.getBoundingClientRect();
  const mx=clientX-rect.left, my=clientY-rect.top;
  const vxBefore=curVB.x+(mx/rect.width)*curVB.w;
  const vyBefore=curVB.y+(my/rect.height)*curVB.h;
  view.z=clamp(view.z*factor,0.6,4);
  const vw=baseVB.w/view.z, vh=baseVB.h/view.z;
  view.cx=vxBefore-(mx/rect.width)*vw+vw/2;
  view.cy=vyBefore-(my/rect.height)*vh+vh/2;
  renderBoard();
}
document.getElementById('zin').onclick=()=>{ view.z=clamp(view.z*1.2,0.6,4); renderBoard(); };
document.getElementById('zout').onclick=()=>{ view.z=clamp(view.z/1.2,0.6,4); renderBoard(); };
document.getElementById('zreset').onclick=()=>{ resetView(); };
board.addEventListener('wheel',e=>{ e.preventDefault(); animating=false;
  const rect=board.getBoundingClientRect();
  if(e.ctrlKey){ applyZoom(e.deltaY<0?1.15:1/1.15, e.clientX, e.clientY); }
  else { view.cx -= e.deltaX/rect.width*curVB.w; view.cy -= e.deltaY/rect.height*curVB.h; renderBoard(); }
},{passive:false});
let dragging=false;
board.addEventListener('mousedown',e=>{ dragging=true; animating=false; window.__panMoved=false; board._lp={x:e.clientX,y:e.clientY}; });
const winMove=(e)=>{ if(!dragging) return; const dx=e.clientX-board._lp.x, dy=e.clientY-board._lp.y; board._lp={x:e.clientX,y:e.clientY}; if(Math.abs(dx)+Math.abs(dy)>4) window.__panMoved=true; const rect=board.getBoundingClientRect(); view.cx-=dx/rect.width*curVB.w; view.cy-=dy/rect.height*curVB.h; renderBoard(); };
const winUp=()=>{ dragging=false; board._lp=null; };
window.addEventListener('mousemove', winMove);
window.addEventListener('mouseup', winUp);

cleanup=()=>{ document.removeEventListener('click',docClick); window.removeEventListener('mousemove',winMove); window.removeEventListener('mouseup',winUp); };
});
onUnmounted(()=>cleanup());
</script>