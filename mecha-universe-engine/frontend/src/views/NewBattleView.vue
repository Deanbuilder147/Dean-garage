<template>
<div class="dm-battle-layout flex flex-col w-full h-full absolute inset-0">
    <!-- 战场部署过场控制条（动画画在引擎 Canvas 上） -->
    <div v-if="deployAnimOn" style="position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:var(--z-hotbar);display:flex;gap:12px;">
      <button @click="replayDeployAnim(hexGrid)" style="font:14px/1 system-ui;color:#cfeaff;background:rgba(16,32,52,.85);border:1px solid rgba(54,197,240,.4);border-radius:8px;padding:10px 16px;cursor:pointer;">↺ 重新部署</button>
      <button @click="deployGhostOn = !deployGhostOn" :style="deployGhostOn ? 'font:14px/1 system-ui;color:#fff;background:rgba(16,32,52,.85);border:1px solid #36c5f0;border-radius:8px;padding:10px 16px;cursor:pointer;' : 'font:14px/1 system-ui;color:#cfeaff;background:rgba(16,32,52,.85);border:1px solid rgba(54,197,240,.4);border-radius:8px;padding:10px 16px;cursor:pointer;'">透视检查</button>
      <button @click="finishDeployAnim(hexGrid)" style="font:14px/1 system-ui;font-weight:600;color:#fff;background:linear-gradient(135deg,#1b6fb0,#36c5f0);border:none;border-radius:8px;padding:10px 16px;cursor:pointer;">开始战斗（揭开战场）</button>
    </div>
    <!-- 部署过场标题提示：canvas 小图下动画偏弱，DOM 提示保证一眼可见 -->
    <div v-if="deployAnimOn" style="position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:var(--z-hotbar);pointer-events:none;display:flex;flex-direction:column;align-items:center;gap:6px;">
      <div style="font:600 15px/1.4 'Space Grotesk',system-ui;color:#cfeaff;letter-spacing:2px;text-shadow:0 0 12px rgba(54,197,240,.6);">⚙ 战场部署中 · 单位就位</div>
      <div style="width:180px;height:3px;border-radius:2px;background:rgba(54,197,240,.18);overflow:hidden;">
        <div style="height:100%;background:linear-gradient(90deg,#1b6fb0,#36c5f0);border-radius:2px;animation:deployProgressBar 2.1s linear forwards;"></div>
      </div>
    </div>
    <!-- ===== ROW: 主区(画布+右侧栏) 占满上方，底部操作栏单独一行横跨 ===== -->
    <div class="dm-row flex-1 flex flex-row min-h-0">
    <!-- ===== CENTER: Battlefield ===== -->
    <div class="dm-main flex-1 flex flex-col h-full overflow-hidden" ref="dmMainRef">
      <!-- Header -->
      <div class="battle-header">
        <h1>{{ battleMapName || '战场' }}</h1>
        <div class="header-meta">
          <span class="meta-item"><span class="dot-live danger"></span> {{ phaseText }}</span>
          <span class="sep">|</span>
          <span class="meta-item">{{ battlefieldSize }}</span>
          <span class="sep">|</span>
          <span class="meta-item">{{ currentFactionLabel }} | 第 {{ battleState?.round || 1 }} 轮</span>
        </div>
        <span class="header-id">#{{ route.params.id?.slice(0,8) }}</span>
      </div>

      <!-- Toolbar -->
      <div class="battle-toolbar">
        <button class="toolbar-btn" @click="hexGrid?.zoomIn()">放大 +</button>
        <button class="toolbar-btn" @click="hexGrid?.zoomOut()">缩小 -</button>
        <button class="toolbar-btn" @click="hexGrid?.zoomReset()">1:1</button>
        <span class="toolbar-info">缩放: {{ Math.round((hexGrid?.scale || 1) * 100) }}% | 悬停: {{ hoverCoord || '-' }}</span>
        <!-- M16：运行中页面的「帮助 / 关于（字体说明）」入口（新标签页打开，不打断战斗） -->
        <router-link class="toolbar-btn toolbar-link" to="/help" target="_blank" rel="noopener" title="帮助 / 关于 · 字体使用说明">帮助 / 字体说明</router-link>

        <!-- Deploy mode controls -->
        <template v-if="isDeployPhase">
          <span class="dm-badge">部署模式</span>
          <span class="toolbar-info" style="margin-left:6px;">{{ selectedDeployUnit ? '已选: ' + (selectedDeployUnit.name || 'Unit-'+selectedDeployUnit.id) + ' → 点击地图放置' : '从下方阵营框点击棋子 → 点击地图放置' }}</span>
          <button class="toolbar-btn deploy-finish" @click="finishDeployment">结束部署</button>
        </template>

        <!-- Selection mode indicator -->
        <template v-if="selectedUnit && !isDeployPhase">
          <span class="dm-badge selected">已选中: {{ selectedUnit.name }}</span>
          <span v-if="selectedUnitConcealed" class="conceal-chip" :title="CONCEAL_HINT">👻 隐匿中 · 敌方不可见</span>
          <button class="toolbar-btn" @click="clearSelection">取消选择</button>
        </template>

        <template v-if="coverageActive">
          <span class="dm-badge selected">火力覆盖：悬停预览，点击落点，再次点击确认</span>
          <button class="toolbar-btn" :disabled="!coverageTarget || coverageSubmitting" @click="confirmCoverageTarget">确认落点</button>
          <button class="toolbar-btn" :disabled="coverageSubmitting" @click="cancelCoverage">取消（Esc）</button>
        </template>

        <!-- S1 第一波 / D9：规则数值配置「只读」入口（不显眼，第二波接后端写入） -->
        <RulesConfigPanel />
        <button class="toolbar-btn" @click="endTurn" :disabled="isDeployPhase" style="margin-left:auto;">结束回合</button>
      </div>

      <!-- ===== CANVAS AREA (flex-1, 地图占满剩余空间) ===== -->
      <div class="canvas-area" ref="canvasArea" @mousemove="onCanvasMouseMove" @mouseleave="onCanvasMouseLeave">
      <!-- Canvas Area: HexGridCanvasEngine 无状态大一统画布内核 -->
      <!-- Phase 29-DOM_Purge: 违章建筑 .game-canvas-sandbox 已物理拆除，DOM 结构与编辑器对齐 -->
      <!-- ShapedCanvas: 异形战斗画布框（clip-path 裁切 + 描边 + 程序化阴影，交互严格限制异形内） -->
      <ShapedCanvas
        :raw-points="framePoints"
        :view-box-w="frameViewBox.w"
        :view-box-h="frameViewBox.h"
        stroke-color="rgba(255,176,0,0.9)"
        :stroke-width="2"
        glow
        glow-color="rgba(255,176,0,0.4)"
        :fill="true"
      >
        <HexGridCanvasEngine
          ref="hexGrid"
          :grid-data="gridData"
          :bg-color="bg.color"
          :bg-image="bg.image"
          :draw-fn="safeDrawBattleScene"
          :show-coords="isDominator ? mapViewSettings.showCoords : showCoords"
          :show-hover="true"
          :use-terrain-cache="false"
          :fit-all-on-mount="true"
          :iso-config="isoConfig"
          :extrude="extrudeEnabled"
          :terrain-materials="terrainMaterials"
          :terrain-opacity="isDominator ? mapViewSettings.terrainOpacity : 1"
          :terrain-override-color="isDominator ? mapViewSettings.terrainOverrideColor : ''"
          :grid-line-opacity="isDominator ? mapViewSettings.gridLineOpacity : 0.08"
          :unit-opacity="isDominator ? mapViewSettings.unitOpacity : 1"
          :spacing-h-scale="isDominator ? mapViewSettings.spacingHScale : 1"
          :spacing-v-scale="isDominator ? mapViewSettings.spacingVScale : 1"
          @cell-clicked="onHexClick"
        />
      </ShapedCanvas>

      <!-- dominator 专用：地图视图设置面板 -->
      <MapViewSettingsPanel
        v-if="isDominator"
        :settings="mapViewSettings"
        :bg="bg"
        @update="updateMapViewSetting"
        @reset="resetMapViewSettings"
        @bg-reset="resetBg"
      />

      <!-- Step 3: 点击棋子行动菜单（跟随点击点，占位骨架） -->
      <template v-if="unitActionMenu.visible">
        <div class="uam-mask" @click="closeUnitActionMenu"></div>
        <div
          class="unit-action-menu"
          ref="unitActionMenuEl"
          :data-flip="menuPlacement.flipLabel"
          :style="{ left: menuPlacement.x + 'px', top: menuPlacement.y + 'px' }"
        >
          <!-- 主菜单 -->
          <template v-if="unitActionMenu.mode === 'main'">
            <div class="uam-title">{{ unitActionMenu.unit?.name || 'Unit' }} · 行动</div>
            <button
              v-for="item in unitActionMenuItems"
              :key="item.key"
              class="uam-item"
              @click="onUnitActionMenuClick(item)"
            >{{ item.label }}</button>
          </template>

          <!-- Step 4: 战术行动 → 可用技能竖列表 -->
          <template v-else-if="unitActionMenu.mode === 'skills'">
            <div class="uam-title">
              <button class="uam-back" @click="unitActionMenu.mode = 'main'">‹ 返回</button>
              战术行动 · 技能
            </div>
            <div class="uam-skill-list">
              <button
                v-for="skill in unitActionMenuSkills"
                :key="skill.skill_key || skill.id || skill.name"
                class="uam-skill"
                @click="onUnitActionMenuSkillClick(skill)"
              >
                <span class="uam-skill-name">{{ skill.name }}</span>
                <span class="uam-skill-meta">
                  射程{{ getSkillRange(skill) }}<template v-if="skill.ap !== undefined"> · AP{{ skill.ap }}</template>
                </span>
              </button>
              <div v-if="unitActionMenuSkills.length === 0" class="uam-skill-empty">无可用技能</div>
            </div>
          </template>
        </div>
      </template>

      <!-- M14 S4-2：结算预览卡（锚定在悬停目标旁，边缘自动翻转/夹紧）
           数据全部来自权威预览（shared-kernel 命中集合）；伤害值无权威来源 → 明确写「预览不可用」 -->
      <div
        v-if="previewCard.visible"
        class="settle-preview-card"
        ref="previewCardEl"
        :style="{ left: previewCard.x + 'px', top: previewCard.y + 'px' }"
      >
        <div class="spc-head">
          <span class="spc-title">{{ previewCard.title }}</span>
          <span class="spc-badge">预览</span>
        </div>
        <div class="spc-row">
          <span class="spc-key">覆盖格</span>
          <b class="spc-val">{{ previewCard.cells }}</b>
        </div>
        <div class="spc-row">
          <span class="spc-key">命中单位</span>
          <b class="spc-val">{{ previewCard.units }}</b>
        </div>
        <div class="spc-names" v-if="previewCard.unitNames">{{ previewCard.unitNames }}</div>
        <div class="spc-row spc-dmg-row">
          <span class="spc-key">预计伤害</span>
          <b class="spc-val spc-dmg-na" :title="previewCard.damageReason">{{ previewCard.damageText }}</b>
        </div>
        <div class="spc-note">{{ previewCard.note }}</div>
        <!-- M14 S4-2c：伤害构成（团队放行的唯一结构增量）——只展示服务端 formula，不在此重算 -->
        <div v-if="previewCard.formulaRows.length" class="spc-formula">
          <button type="button" class="spc-formula-toggle" @click.stop="togglePreviewFormula">
            <span class="spc-caret">{{ previewCard.formulaOpen ? '▾' : '▸' }}</span>伤害构成（{{ previewCard.formulaRows.length }} 项）
          </button>
          <div v-if="previewCard.formulaOpen" class="spc-formula-grid">
            <template v-for="(row, ri) in previewCard.formulaRows" :key="row.label + '#' + ri">
              <span class="spc-f-k" :class="'spc-f-' + (row.kind || 'normal')">{{ row.label }}</span>
              <span class="spc-f-v" :class="'spc-f-' + (row.kind || 'normal')">{{ row.value }}</span>
              <span v-if="row.desc" class="spc-f-d">{{ row.desc }}</span>
            </template>
          </div>
        </div>
        <div class="spc-src">{{ previewCard.source }}</div>
      </div>

      <!-- M14 S4-4：移动环双色图例 / 移动点耗尽提示（只在移动模式出现，不打扰常态） -->
      <div v-if="actionMode === 'move'" class="move-ring-legend" :class="{ exhausted: unitMoveApLeft <= 0 }">
        <template v-if="unitMoveApLeft > 0">
          <span class="mrl-item"><i class="mrl-dot mrl-can"></i>可移动</span>
          <span class="mrl-item"><i class="mrl-dot mrl-exhaust"></i>到此耗尽</span>
        </template>
        <template v-else>
          <span class="mrl-item"><i class="mrl-dot mrl-blocked"></i>移动行动点已耗尽 · 该单位本回合无法再移动</span>
        </template>
      </div>

      <!-- M14 S4-3 威胁范围图例：口径必须写在 UI 上，不能被误读成「AI 下回合计划」 -->
      <div v-if="threatLegendVisible" class="threat-ring-legend" :title="THREAT_LAYER_NOTE">
        <span class="trl-item"><i class="trl-swatch trl-one"></i>可被 1 个敌单位覆盖</span>
        <span class="trl-item"><i class="trl-swatch trl-many"></i>被 {{ THREAT_BADGE_MIN }}+ 个覆盖（×N 计数）</span>
        <span class="trl-note">⛨ 威胁范围 · {{ THREAT_LAYER_NOTE }}</span>
        <span v-if="actionMode === 'move'" class="trl-dim">移动模式：威胁层压暗显示，移动环为主</span>
        <span v-if="threatHoverText" class="trl-hover">{{ threatHoverText }}</span>
      </div>

      <!-- Legend (浮动壳, 锚定于 .dm-main position:relative) -->
      <div class="map-legend" style="position:absolute; bottom:12px; left:12px; z-index:var(--z-legend); pointer-events:none;">

        <span v-for="(info, key) in usedTerrains" :key="key" class="legend-item">
          <i class="legend-swatch" :style="{ background: info.color }"></i>{{ info.name }}
        </span>
      </div>

      <!-- Phase8: Manual Dice Roll Overlay -->
      <div v-if="diceRollState.active" class="dice-overlay" @click.self="cancelDiceRoll">
        <div class="dice-panel">
          <div class="dice-title">{{ diceRollState.skillName }}</div>
          <div class="dice-info">{{ diceRollState.diceType }} | Success: {{ diceRollState.successLine }}+</div>
          <div class="dice-result-area">
            <div v-if="diceRollState.animationPhase === 'idle'" class="dice-prompt">
              Click dice or press <kbd>Space</kbd> to roll
            </div>
            <div v-else-if="diceRollState.animationPhase === 'rolling'" class="dice-rolling">
              <span class="dice-number">{{ diceRollState.rollResult }}</span>
            </div>
            <div v-else class="dice-result">
              <div class="dice-number final">{{ diceRollState.rollResult }}</div>
              <div :class="diceRollState.isSuccess ? 'result-success' : 'result-fail'">
                {{ diceRollState.isSuccess ? 'SUCCESS' : 'FAIL' }}
              </div>
              <div v-if="diceRollState.isSuccess" class="bonus-info">
                +{{ diceRollState.bonusDamage }} Bonus Damage
              </div>
            </div>
          </div>
          <div class="dice-actions">
            <button v-if="diceRollState.animationPhase === 'idle'" class="dice-btn roll" @click="startDiceRoll">Roll Dice</button>
            <button v-if="diceRollState.animationPhase === 'result'" class="dice-btn confirm" @click="resolveDiceRoll">Confirm Attack</button>
            <button class="dice-btn cancel" @click="cancelDiceRoll">Cancel</button>
          </div>
        </div>
      </div>


      </div><!-- end canvas-area -->
    </div><!-- end dm-main -->

    <!-- ===== RIGHT SIDEBAR (固定宽度=行动面板 220px，Step 2 占位骨架) ===== -->
    <!-- 与右侧浮动「行动面板」保持同宽；阵营列表 / 敌单位详情 二选一替换出现 -->
    <div class="right-sidebar" :class="{ collapsed: rightSidebarCollapsed }">
      <!-- 敌方检索：仅一个输入框 -->
      <div class="rs-search">
        <input
          class="rs-search-input"
          v-model="rsEnemySearch"
          type="text"
          placeholder="敌方检索…（占位 · Step 2）"
        />
      </div>

      <!-- 阵营列表 / 敌单位详情：替换出现 -->
      <div class="rs-block rs-faction-detail">
        <!-- 无选中：显示阵营列表（按战术角色分组，受检索框过滤） -->
        <template v-if="!rsSelectedUnit">
          <div class="rs-block-title">
            <button class="rs-collapse-btn" :title="rsListCollapsed ? '展开阵营列表' : '收起阵营列表'" @click="toggleRsList">{{ rsListCollapsed ? '▸' : '▾' }}</button>
            阵营列表<small v-if="rsEnemySearch"> · 检索中</small>
          </div>
          <div v-show="!rsListCollapsed" class="rs-block-body rs-list">
            <template v-for="g in rsListGroups" :key="g.key">
              <div class="rs-group-head">
                <span class="rs-dot" :style="{ background: g.color }"></span>
                {{ g.label }}（{{ g.units.length }}）
              </div>
              <button
                v-for="u in g.units"
                :key="u.id"
                class="rs-unit"
                :class="{ 'rs-unit-deploying': isDeployPhase && selectedDeployUnit && selectedDeployUnit.id === u.id }"
                @click="isDeployPhase ? startDeployUnit(u) : (rsSelectedUnit = u)"
              >
                <span class="rs-unit-name">{{ u.name }}</span>
                <span v-if="myConcealedIds.has(String(u.id))" class="rs-stealth-chip" :title="CONCEAL_HINT">👻隐匿</span>
                <span class="rs-unit-hpbar"><i :style="{ width: rsHpPercent(u) + '%' }"></i></span>
                <span class="rs-unit-hp">{{ u.hp }}/{{ u.maxHp || u.hp }}</span>
              </button>
            </template>
            <div v-if="rsListGroups.length === 0" class="rs-empty">无匹配单位</div>
          </div>
        </template>
        <!-- 已选中：显示该单位详情 + 返回 -->
        <template v-else>
          <div class="rs-block-title">
            <button class="rs-back-btn" @click="rsSelectedUnit = null">‹ 返回</button>
            敌单位详情
          </div>
          <div class="rs-block-body rs-detail">
            <div class="rs-d-title">{{ rsSelectedUnit.name }}</div>
            <div class="rs-d-row"><span>阵营</span><b>{{ getFactionLabel(rsSelectedUnit.faction) }}</b></div>
            <div class="rs-d-row"><span>角色</span><b>{{ getRoleLabel(rsSelectedUnit.role || rsSelectedUnit.faction) }}</b></div>
            <div class="rs-d-row"><span>位置</span><b>({{ rsSelectedUnit.q }}, {{ rsSelectedUnit.r }})</b></div>
            <div class="rs-d-row rs-d-hp">
              <span>HP</span>
              <b>{{ rsSelectedUnit.hp }}/{{ rsSelectedUnit.maxHp || rsSelectedUnit.hp }}</b>
              <span class="rs-hpbar"><i :style="{ width: rsHpPercent(rsSelectedUnit) + '%' }"></i></span>
            </div>
            <div class="rs-d-row" v-if="rsSelectedUnit.shield"><span>护盾</span><b>{{ rsSelectedUnit.shield }}</b></div>
            <div class="rs-d-sub">技能（{{ (rsSelectedUnit.skills || []).length }}）</div>
            <div class="rs-d-skill" v-for="s in (rsSelectedUnit.skills || [])" :key="s.skill_key || s.id || s.name">
              <span>{{ s.name }}</span><span class="rs-d-skill-meta">射程{{ getSkillRange(s) }}</span>
            </div>
          </div>
        </template>
      </div>
    </div><!-- end right-sidebar -->

    </div><!-- end dm-row -->

    <!-- ===== LOWER ZONE (下半区，固定 230px，40% 透明) ===== -->
    <div class="lower-zone" :class="{ collapsed: lowerZoneCollapsed }">
      <!-- ① 单位卡片（名 + 机体左下视图 + 属性值） -->
      <div class="lz-block lz-unit">
        <template v-if="selectedUnit">
          <div class="uc-sprite">
            <img v-if="unitLeftBottomView" :src="unitLeftBottomView" alt="机体左下视图" @error="onUnitSpriteError" />
            <div v-else class="uc-sprite-ph">无视图</div>
            <div class="uc-name-overlay">{{ selectedUnit.name || ('Unit-' + selectedUnit.id) }}</div>
            <!-- P1-7：我方单位隐匿中的明确状态标识（文字 + 图标，悬停给解除条件） -->
            <div v-if="selectedUnitConcealed" class="conceal-badge" :title="CONCEAL_HINT">
              <span class="cb-icon" aria-hidden="true">👻</span>
              <span class="cb-text">隐匿中</span>
            </div>
            <div class="attr-overlay">
              <div class="attr-row"><span>HP</span><b>{{ selectedUnit.hp ?? '?' }}/{{ selectedUnit.maxHp || selectedUnit.hp || 100 }}</b></div>
              <div class="attr-row"><span>射击</span><b>{{ selectedUnit.main_射击 ?? '—' }}</b></div>
              <div class="attr-row"><span>格斗</span><b>{{ selectedUnit.main_格斗 ?? '—' }}</b></div>
              <div class="attr-row"><span>机动</span><b>{{ mobilityBreakdown.total || selectedUnit.main_机动 || selectedUnit.mobility || '—' }}</b></div>
            </div>
          </div>
        </template>
        <div v-else class="lz-empty">未选中单位</div>
      </div>

      <!-- ② 属性 & 装备（行动按钮 + 技能栏[滚动]） -->
      <div class="lz-block lz-attr">
        <div class="lz-title">属性 & 装备</div>
        <template v-if="selectedUnit">
          <!-- M14 S4-6：动作经济三色标记（形状 + 汉字 + 色相三重区分，色盲可辨） -->
          <div class="ap-chips" role="group" aria-label="行动点">
            <span
              v-for="chip in actionPointChips"
              :key="chip.key"
              class="ap-chip"
              :class="['ap-' + chip.key.toLowerCase(), { empty: chip.empty }]"
              :title="chip.title"
            >
              <i class="ap-glyph" aria-hidden="true">{{ chip.glyph }}</i>
              <span class="ap-short">{{ chip.short }}</span>
              <b class="ap-num">{{ chip.value }}</b>
            </span>
            <span class="ap-legend">行动点</span>
          </div>
          <!-- S1 第一波 / D8：装备耐久只读显示，紧邻装备栏（数据唯一来源 unit.equipState） -->
          <EquipDurabilityList :equip-state="selectedUnit.equipState" />
          <div class="attr-skills">
            <div
              v-for="skill in activeSkillList"
              :key="skill.id"
              class="skill-detail-card"
              :class="{active: selectedAttackSkill?.id === skill.id}"
              @click="onTacticalSkillClick(skill)"
            >
              <div class="sdc-line">
                <span class="sdc-name">{{ skill.name }}</span>
                <span class="sdc-type" :title="'类型'">{{ skillTypeLabel(skill) }}</span>
                <span class="sdc-sep">·</span>
                <span class="sdc-key">属性</span>
                <span class="sdc-val">{{ skillAttrLabel(skill) }}</span>
                <span class="sdc-sep">·</span>
                <span class="sdc-key">词条</span>
                <span class="sdc-val sdc-entry">{{ skill.description || skillEntryText(skill) || '—' }}</span>
              </div>
            </div>
            <!-- ★ 地图炮方向选择罗盘：六向箭头环绕布局，选中含 map_cannon.directions 的技能时显示，用户选 1 个方向（不选=按主目标自动量化） -->
            <div v-if="isMapCannon" class="aoe-dir-panel">
              <div class="aoe-dir-title">地图炮方向（点击箭头选择，◎=按目标自动朝向）</div>
              <div class="aoe-dir-compass">
                <button class="aoe-dir-btn dir-6" :class="{active: selectedAoeDir===6}" @click="selectedAoeDir=6" title="右上">↗</button>
                <button class="aoe-dir-btn dir-1" :class="{active: selectedAoeDir===1}" @click="selectedAoeDir=1" title="右">→</button>
                <button class="aoe-dir-btn dir-2" :class="{active: selectedAoeDir===2}" @click="selectedAoeDir=2" title="右下">↘</button>
                <button class="aoe-dir-btn dir-3" :class="{active: selectedAoeDir===3}" @click="selectedAoeDir=3" title="左下">↙</button>
                <button class="aoe-dir-btn dir-4" :class="{active: selectedAoeDir===4}" @click="selectedAoeDir=4" title="左">←</button>
                <button class="aoe-dir-btn dir-5" :class="{active: selectedAoeDir===5}" @click="selectedAoeDir=5" title="左上">↖</button>
                <button class="aoe-dir-btn aoe-dir-auto" :class="{active: selectedAoeDir===null}" @click="selectedAoeDir=null" title="自动">◎</button>
              </div>
            </div>
          </div>
        </template>
        <div v-else class="lz-empty">点击棋子查看属性</div>
      </div>

      <!-- ② 地图卡片（无外框） -->
      <div class="lz-map">
        <BattleMinimap
          :grid-data="gridData"
          :cells="cells"
          :units="allUnits"
          :engine="hexGrid"
          :size="200"
        />
        <button class="map-deploy-btn" v-if="isDeployPhase && deployPool.length" @click="openDeployPool">🚀 擢银行动 ({{ deployPool.length }})</button>
      </div>

      <!-- ③ 行动记录（与右侧阵营列表等宽 = 220px） -->
      <div class="lz-block lz-log">
        <div class="lz-title">行动记录</div>
        <div class="lz-log-body">
          <!-- M14 S4-5：每条可展开看详情（含破隐行的坐标/原因/事件时间） -->
          <div
            v-for="(entry, i) in sidebarActionLog"
            :key="entry._id ?? i"
            :class="['log-entry', logEntryClass(entry), { 'is-open': isLogExpanded(entry), 'is-expandable': true }]"
            @click="toggleLogExpanded(entry)"
            :title="isLogExpanded(entry) ? '点击收起' : '点击展开详情'"
          >
            <span class="log-time">{{ entry.time }}</span>
            <span class="log-caret" aria-hidden="true">{{ isLogExpanded(entry) ? '▾' : '▸' }}</span>
            <span class="log-main">
              <span class="log-msg">{{ entry.message }}</span>
              <span v-if="isLogExpanded(entry)" class="log-detail" @click.stop>
                <span class="log-detail-row" v-for="(row, ri) in logDetailRows(entry)" :key="ri">
                  <i class="log-detail-key">{{ row.k }}</i>
                  <b class="log-detail-val">{{ row.v }}</b>
                </span>
              </span>
            </span>
          </div>
          <div v-if="!sidebarActionLog.length" class="lz-empty">等待行动...</div>
        </div>
      </div>
    </div>

  </div>

  <!-- 右侧栏折叠把手：钉在视口右边缘，始终可见（侧栏 overflow:hidden 不会裁到它） -->
  <button class="rs-toggle" :class="{ collapsed: rightSidebarCollapsed }" :title="rightSidebarCollapsed ? '展开阵营列表' : '收起阵营列表'" @click="toggleRightSidebar">{{ rightSidebarCollapsed ? '◂' : '▸' }}</button>

  <!-- 底部操作栏折叠把手：钉在视口底部边缘，始终可见 -->
  <button class="lz-toggle" :class="{ collapsed: lowerZoneCollapsed }" :title="lowerZoneCollapsed ? '展开操作栏' : '收起操作栏'" @click="toggleLowerZone">{{ lowerZoneCollapsed ? '▴' : '▾' }}</button>

  <!-- 实时胜利结算遮罩（后端 evaluateVictory 触发） -->
  <div v-if="battleResult && battleResult.victory" class="victory-overlay" @click.self="closeBattleResult">
    <div class="victory-card">
      <div class="victory-title">🏆 战斗结束</div>
      <div class="victory-winner">获胜阵营：{{ battleResult.winner }}</div>
      <div class="victory-cond">胜利方式：{{ victoryCondLabel(battleResult.condition) }}</div>
      <div class="victory-msg" v-if="battleResult.message">{{ battleResult.message }}</div>
      <button class="victory-close" @click="closeBattleResult">关闭</button>
    </div>
  </div>

  <!-- Phase 31: 战斗结算弹窗 -->
  <AttackReportModal v-if="showAttackReport" :report="attackReport" @close="closeAttackReport" />

  <!-- Batch D-4.3: 反应奇袭 QTE 面板 + 暗绿 Screen Tone 滤镜 -->
  <div v-if="screenToneOn" class="surprise-screen-tone"></div>
  <div v-if="surpriseUI" class="surprise-qte-overlay">
    <div class="surprise-qte-card">
      <div class="surprise-qte-title">⚡ 反应奇袭！</div>
      <div class="surprise-qte-sub">你的单位处于伏击之中，是否发动反应奇袭？</div>
      <div class="surprise-qte-timer">剩余 {{ surpriseSeconds }} 秒（超时自动放弃）</div>
      <div class="surprise-qte-actions">
        <!-- P1-6：三选一支点 = 顶替 / 先攻 / 放弃（choice id 不变，仍为 replace / counter / giveup） -->
        <button
          class="surprise-btn replace"
          :disabled="surpriseUI.available_choices && !surpriseUI.available_choices.includes('replace')"
          title="剥夺原出手方，由你代打原目标"
          @click="submitSurprise('replace')"
        >
          <span class="sb-label">顶替</span>
          <span class="sb-desc">剥夺原出手方，由你代打原目标</span>
        </button>
        <button
          class="surprise-btn counter"
          :disabled="surpriseUI.available_choices && !surpriseUI.available_choices.includes('counter')"
          title="抢在敌方出手前打原出手方，对方仍可出手（除非被打死）"
          @click="submitSurprise('counter')"
        >
          <span class="sb-label">先攻</span>
          <span class="sb-desc">抢在敌方出手前打原出手方，对方仍可出手（除非被打死）</span>
        </button>
        <button
          class="surprise-btn giveup"
          title="保持隐匿，本次不介入"
          @click="submitSurprise('giveup')"
        >
          <span class="sb-label">放弃</span>
          <span class="sb-desc">保持隐匿，本次不介入</span>
        </button>
      </div>
    </div>
  </div>

  <!-- Batch D-4.2: 移动伏击红屏警报 -->
  <div v-if="ambushAlert" class="ambush-alert-overlay">
    <div class="ambush-alert-text">⚠ 你已陷入伏击！</div>
  </div>

  <!-- 奇袭挂起提示（视角裁切兼容）：他人/观众视角拿到的是空壳 surprise（reactors: []），
       不能弹 QTE，但也不能毫无提示——这里给一条只读的「等待结算」条。 -->
  <div v-if="surpriseWaitingNotice" class="surprise-wait-chip">⚡ 奇袭中断 · 等待结算</div>
</template>

<script setup>
// ================================================================
//  Phase 16 审计: 战场端鼠标拾取管线完整对账
//  ================================================================
//  点击管道: 鼠标 → HexGridCanvas.getHexAtEvent() → canvasPosToHex()
//            → ① r = round(flatY/(1.5*HEX_RADIUS*spacingV))  [Even-R刚性]
//            → ② flatX = (worldX - shearX*flatY)/scaleX         [消去shearX]
//            → ③ q = round((flatX/spacingH - evenOffset)/sqrt3*HEX_RADIUS)
//            → emit('hex-click', {q,r}) → NewBattleView.onHexClick()
//  渲染管道: NewBattleView.hexToPixel(q,r) → pointyTopCenter(q,r) → flatX,flatY
//            → HexGridCanvas CTM: translate→scale→transform(scaleX,0,shearX,scaleY,0,0)
//  验证: spacingH/spacingV 显式传递 (line ~47-48)，与 hexUtils DEFAULT 同位
//  状态: onMounted中 sanitizeUnitEquipment(L2436) + safeDrawBattleScene(L598-618) + sanitizeBattlefieldTerrain(L2494)
//  ✅ 所有入口已对账: 逆变换原子化、防爆清洗器激活、Canvas崩溃边界捕获
// ================================================================
import { ref, inject, reactive, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { drawHexPath, drawGroundItemToken } from '../utils/hexDraw.js'
import { useBattleDeploy } from '@/battle/useBattleDeploy.js'
import { HEX_WIDTH, HEX_HEIGHT, HEX_APOTHEM, HEX_RADIUS, DEFAULT_SPACING_H, DEFAULT_SPACING_V, DEFAULT_OFFSET_FACTOR, getHexNeighbors, hexDistance, getHexesInRange, TERRAIN_COLORS, UNIVERSAL_TERRAIN_MAP, convertMapFormat, ISO_DEFAULTS, pointyTopCenter, pointyTopToHex, computeDirection, syncTerrainFromGlossary, DEFAULT_RANGE_BY_CATEGORY, getSkillRangeFields } from '../utils/hexUtils.js'
// ★ S1 第二波（第一类）：形状命中格唯一算法入口，与后端结算共用内核实现；子路径 ./combatQuery 由主代理接线。
import { enumerateSkillHitCells } from '@mecha/shared-kernel/combatQuery'
import HexGridCanvasEngine from '../components/HexGridCanvasEngine.vue'
import ShapedCanvas from '../components/ShapedCanvas.vue'
import { HEX_FRAME_VIEWBOX, buildFramePoints, DEFAULT_FRAME_LENGTHS } from '../utils/shapeFrames.js'
import { useBattleCanvasBg } from '../composables/useBattleCanvasBg.js'
// M15: 表现层动效反馈（串行队列 / 可中断 / 可回放 / 五档画质 / 减少动效）。
// 只订阅与播放，不含任何结算逻辑。
import { useBattleFeedback } from '../composables/useBattleFeedback.js'

const { bg, resetBg } = useBattleCanvasBg()
import { applySizeMobility, sizeRenderScale, normSize, SIZE_LABELS, sizeSevenBox } from '../utils/unitSize.js'
import BattleMinimap from '../components/BattleMinimap.vue'
import { unitSpriteResolver } from '../resolvers/unitSpriteResolver.js'
import { useUserStore } from '../stores/user'
import { connectBattleSocket, disconnectBattleSocket } from '../utils/battleSocket.js'
import { useApStore } from '../stores/apStore.js'
import { useMoveStore } from '../stores/moveStore.js'
import MapViewSettingsPanel from '../components/MapViewSettingsPanel.vue'
// S1 第一波 / D8：装备耐久只读显示（数据来自 unit.equipState）；D9：规则数值配置只读面板入口
import EquipDurabilityList from '../components/EquipDurabilityList.vue'
import RulesConfigPanel from '../components/RulesConfigPanel.vue'
import { useLogStore } from '../stores/logStore.js'
import { enqueueState, freezeQueue, unfreezeQueue } from '../utils/animationQueue.js'
import { useRoute, useRouter } from 'vue-router'
// ===== 特殊触发词条反应弹窗（斩杀/决斗/抢夺/幸运/援助/再动/空投）=====
import ExecuteDialog from '../components/reactions/ExecuteDialog.vue'
import DuelDialog from '../components/reactions/DuelDialog.vue'
import SnatchDialog from '../components/reactions/SnatchDialog.vue'
import LuckyRoll from '../components/reactions/LuckyRoll.vue'
import CoverWindow from '../components/reactions/CoverWindow.vue'
import ReactivateBanner from '../components/reactions/ReactivateBanner.vue'
import AirdropInfo from '../components/reactions/AirdropInfo.vue'
import AttackReportModal from '../components/AttackReportModal.vue'
import { combatAPI, hangarAPI, glossaryAPI, mapAPI, adminAPI } from '@/api/client'
import { rollDice as rollDiceUtil, parseDiceType as parseDiceTypeUtil } from '../utils/diceUtil.js'

// ================================================================
//  Phase 13: 地形数据向后兼容转换层 (Sanitizer)
//  自动将旧版纯文本字符串包装为 Phase 9.5 标准结构化对象
// ================================================================

/**
 * 旧版地形到 Phase 9.5 标准的结构化映射表
 * 格式: terrain_id → { terrain_hp, is_destructible, max_hp, destroyed_transform_to }
 * 数据源: UNIVERSAL_TERRAIN_MAP + Phase 9.5 战场地形设计文档
 */
const TERRAIN_SANITIZER_MAP = {
  forest:          { terrain_hp: 3, is_destructible: true,  max_hp: 3, destroyed_transform_to: 'plain' },
  mountain:        { terrain_hp: 5, is_destructible: true,  max_hp: 5, destroyed_transform_to: 'plain' },
  water:           { terrain_hp: 0, is_destructible: false, max_hp: 0, destroyed_transform_to: 'water' },
  fortress:        { terrain_hp: 10, is_destructible: true, max_hp: 10, destroyed_transform_to: 'plain' },
  wall:            { terrain_hp: 20, is_destructible: true, max_hp: 20, destroyed_transform_to: 'plain' },
  base:            { terrain_hp: 5,  is_destructible: true, max_hp: 5,  destroyed_transform_to: 'plain' },
  mothership:      { terrain_hp: 15, is_destructible: true, max_hp: 15, destroyed_transform_to: 'plain' },
  desert:          { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'desert' },
  lunar:           { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'lunar' },
  plain:           { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'plain' },
  moon:            { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'moon' },
  empty:           { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'empty' },
  space:           { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'space' },
  repair_station:  { terrain_hp: 3,  is_destructible: true, max_hp: 3,  destroyed_transform_to: 'plain' },
  spawn_earth:     { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'spawn_earth' },
  spawn_maxion:    { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'spawn_maxion' },
  spawn:           { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'spawn' },
  lava:            { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'lava' },
  ruin:            { terrain_hp: 2,  is_destructible: true, max_hp: 2,  destroyed_transform_to: 'plain' },
  crater:          { terrain_hp: 0,  is_destructible: false, max_hp: 0, destroyed_transform_to: 'crater' },
}

/**
 * 地形数据兼容转换: 将旧版纯文本字符串 → Phase 9.5 结构化对象
 * 
 * 输入: 可能是 'forest' 字符串, 或已经是 { terrain_id: 'forest', ... } 对象
 * 输出: 标准化对象 { terrain_id: '...', terrain_hp: N, is_destructible: bool, max_hp: N, destroyed_transform_to: '...' }
 * 
 * @param {string|object} cellValue - 单个格子的地形数据
 * @returns {object} 标准化的地形对象
 */
function sanitizeTerrainCell(cellValue) {
  // 已经是完整的结构化对象 (含 terrain_id 或 terrain_hp 字段)
  if (cellValue && typeof cellValue === 'object' && !Array.isArray(cellValue)) {
    if (cellValue.terrain_id || cellValue.terrain_hp !== undefined || cellValue.is_destructible !== undefined) {
      const tid = cellValue.terrain_id || cellValue.type || cellValue.terrain || 'void'
      const mapping = TERRAIN_SANITIZER_MAP[tid] || {}
      return {
        terrain_id: tid,
        terrain_hp: cellValue.terrain_hp ?? mapping.terrain_hp ?? 0,
        is_destructible: cellValue.is_destructible ?? mapping.is_destructible ?? false,
        max_hp: cellValue.max_hp ?? cellValue.terrain_hp ?? mapping.max_hp ?? 0,
        destroyed_transform_to: cellValue.destroyed_transform_to ?? mapping.destroyed_transform_to ?? 'plain',
      }
    }
  }

  // 旧版纯文本字符串格式 (如 "forest", "mountain")
  if (typeof cellValue === 'string') {
    const tid = cellValue
    const mapping = TERRAIN_SANITIZER_MAP[tid]
    if (mapping) {
      return {
        terrain_id: tid,
        terrain_hp: mapping.terrain_hp,
        is_destructible: mapping.is_destructible,
        max_hp: mapping.max_hp,
        destroyed_transform_to: mapping.destroyed_transform_to,
      }
    }
    // 未知地形类型, 返回默认值
    return {
      terrain_id: tid,
      terrain_hp: 0,
      is_destructible: false,
      max_hp: 0,
      destroyed_transform_to: 'plain',
    }
  }

  // 无效或 null/undefined, 返回默认 moon
  return {
    terrain_id: 'moon',
    terrain_hp: 0,
    is_destructible: false,
    max_hp: 0,
    destroyed_transform_to: 'moon',
  }
}

/**
 * 批量清洗 terrainMap: 遍历所有格子，逐个转换
 * 
 * @param {object} terrainMap - { "q,r": terrainIdString 或 terrainObject }
 * @returns {object} 清洗后的 terrainMap
 */
function sanitizeTerrainMap(terrainMap) {
  if (!terrainMap || typeof terrainMap !== 'object') return {}
  const sanitized = {}
  let convertedCount = 0
  Object.entries(terrainMap).forEach(([key, val]) => {
    const originalType = typeof val
    sanitized[key] = sanitizeTerrainCell(val)
    if (originalType === 'string' && val) convertedCount++
  })
  if (convertedCount > 0) {
    console.log(`[TerrainSanitizer] 已转换 ${convertedCount} 个旧版地形字符串 → Phase 9.5 结构化对象`)
  }
  return sanitized
}



// ================================================================
//  Phase 14: 装备 DKM 防爆器 — 出击数据双重防护
//  确保所有 unit 拥有完整的 equipment 三槽位 + damage_kind_modifiers
// ================================================================

/**
 * 防御性清洗单个单位的装备对象
 * 确保 left_hand / right_hand / other 三槽位俱全，
 * 每个槽位包含标准 damage_kind_modifiers 节点
 */
function sanitizeUnitEquipment(unit) {
  if (!unit || typeof unit !== 'object') return unit
  unit.equipment = unit.equipment || {}
  const slots = ['left_hand', 'right_hand', 'other']
  let fixed = 0
  slots.forEach(slot => {
    if (!unit.equipment[slot] || typeof unit.equipment[slot] !== 'object') {
      unit.equipment[slot] = {
        damage_kind_modifiers: { kinetic: 0, beam: 0, explosive: 0, corrosive: 0 }
      }
      fixed++
    } else {
      const dkm = unit.equipment[slot].damage_kind_modifiers
      if (!dkm || typeof dkm !== 'object') {
        unit.equipment[slot].damage_kind_modifiers = { kinetic: 0, beam: 0, explosive: 0, corrosive: 0 }
        fixed++
      } else {
        // 补全缺失的伤害类型键
        const kinds = ['kinetic', 'beam', 'explosive', 'corrosive']
        let patched = false
        kinds.forEach(k => {
          if (!(k in dkm)) { dkm[k] = 0; patched = true }
        })
        if (patched) fixed++
      }
    }
  })
  if (fixed > 0) {
    console.log(`[EquipmentSanitizer] 单位 "${unit.name || unit.id}": 修复 ${fixed} 个装备槽位`)
  }
  return unit
}

/**
 * 批量清洗战场中所有单位的装备
 * 覆盖 battleState.units + deployPool
 */
function sanitizeAllUnitsEquipment() {
  const state = battleState.value
  let count = 0

  // 清洗 battlefieldState 中的 units
  if (state && state.units && Array.isArray(state.units)) {
    state.units.forEach(u => {
      const before = JSON.stringify(u.equipment || {})
      sanitizeUnitEquipment(u)
      if (JSON.stringify(u.equipment || {}) !== before) count++
    })
  }

  // 清洗 deployPool 中的单位
  if (deployPool.value && Array.isArray(deployPool.value)) {
    deployPool.value.forEach(u => sanitizeUnitEquipment(u))
  }

  if (count > 0) {
    console.log(`[EquipmentSanitizer] 已清洗 ${count} 个单位的装备 DKM 槽位 (总计 ${state?.units?.length || 0} 个战场单位)`)
    try { addLog('system', `[防爆] 已自动修复 ${count} 个单位的装备数据`) } catch(_) {}
  }
  return count
}

/**
 * 全局错误边界 — Canvas 渲染异常捕获
 * 防止 drawBattleScene 静默黑屏
 */
function safeDrawBattleScene(ctx, opts) {
  // 部署过场：在引擎 Canvas 上绘制组装中的 iso 六边形，覆盖单位层
  if (deployAnimOn.value) {
    drawDeployAnim(ctx)
    return
  }
  ctx.save()
  // dominator 视图设置：单位层透明度（地形透明度由引擎 props 控制）
  ctx.globalAlpha = (opts && typeof opts.unitOpacity === 'number') ? opts.unitOpacity : 1
  try {
    drawBattleScene(ctx, opts)
  } catch (e) {
    console.error('[CanvasCRASH] drawBattleScene 运行时报错:', e.message || e)
    console.error('[CanvasCRASH] 错误堆栈:', e.stack || '(无堆栈)')
    // 尝试在 Canvas 上绘制错误信息
    try {
      ctx.save()
      ctx.fillStyle = '#ff4444'
      ctx.font = 'bold 20px monospace'
      ctx.textAlign = 'center'
      ctx.fillText('⚠ 渲染异常，请刷新页面', ctx.canvas.width / 2, 40)
      ctx.font = '14px monospace'
      ctx.fillStyle = '#ff8888'
      ctx.fillText(e.message || 'Unknown Error', ctx.canvas.width / 2, 65)
      ctx.restore()
    } catch(_) {}
    throw e  // 重新抛出以保持错误传播
  } finally {
    ctx.restore()
  }
}
const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
const user = computed(() => userStore.user)
// dominator 专用：地图视图设置面板可见性
const isDominator = computed(() => userStore.user?.role === 'dominator')
// dominator 地图视图设置：固定 key 持久化（不区分账号/战场，作为全局默认）
const MAP_VIEW_STORAGE_KEY = 'mecha.mapViewSettings.default'
const DEFAULT_MAP_VIEW = {
  terrainOpacity: 0.3,       // 地形格子透明度（默认 30% 露出背景）
  terrainOverrideColor: '',  // 地形颜色覆盖（空 = 原色）
  gridLineOpacity: 0.08,     // 网格线透明度
  unitOpacity: 1,            // 单位层透明度
  showCoords: true,          // 坐标标签
  spacingHScale: 1,          // 横向格子间距倍率
  spacingVScale: 1,          // 纵向格子间距倍率
  // 地形外框 4 条轴边长度（dominator 实时调，单位=viewBox 像素；取默认=原美术形状跨度）
  frameTopLen: DEFAULT_FRAME_LENGTHS.top,        // 顶边水平长度
  frameBottomLen: DEFAULT_FRAME_LENGTHS.bottom,  // 底边水平长度
  frameLeftLen: DEFAULT_FRAME_LENGTHS.left,      // 左边垂直长度
  frameRightLen: DEFAULT_FRAME_LENGTHS.right,    // 右边垂直长度
  // 自定义外框 SVG（上传后覆盖上面 4 条边，直接作为 canvas 外框）
  frameSvgPoints: '',  // "x y x y ..." 轮廓点（空格分隔坐标对）
  frameSvgW: 0,        // 该 SVG 的 viewBox 宽
  frameSvgH: 0,        // 该 SVG 的 viewBox 高
}
function loadMapViewSettings() {
  try {
    const raw = localStorage.getItem(MAP_VIEW_STORAGE_KEY)
    if (raw) return { ...DEFAULT_MAP_VIEW, ...JSON.parse(raw) }
  } catch (_) { /* ignore */ }
  return { ...DEFAULT_MAP_VIEW }
}
const mapViewSettings = reactive(loadMapViewSettings())
// 进入时从服务端拉取全局默认（跨设备共享），成功则覆盖本地兜底值
async function syncMapViewSettingsFromServer() {
  if (!isDominator.value) return
  try {
    const res = await adminAPI.getMapViewSettings()
    if (res && res.settings) {
      Object.assign(mapViewSettings, DEFAULT_MAP_VIEW, res.settings)
      localStorage.setItem(MAP_VIEW_STORAGE_KEY, JSON.stringify(mapViewSettings))
    }
  } catch (_) { /* 离线或接口异常时沿用本地兜底 */ }
}
// 保存：写本地兜底 +（dominator）PUT 服务端
async function saveMapViewSettings() {
  try { localStorage.setItem(MAP_VIEW_STORAGE_KEY, JSON.stringify(mapViewSettings)) } catch (_) { /* ignore */ }
  if (!isDominator.value) return
  try { await adminAPI.updateMapViewSettings({ ...mapViewSettings }) } catch (_) { /* ignore */ }
}
function updateMapViewSetting({ key, value }) {
  mapViewSettings[key] = value
  saveMapViewSettings()
}
function resetMapViewSettings() {
  Object.assign(mapViewSettings, DEFAULT_MAP_VIEW)
  saveMapViewSettings()
}

// ===== Batch C/D: 实时推送消费（socket 叠加在 refreshState 之上）=====
const surpriseUI = ref(null)      // 反应奇袭 QTE 数据
// 模块3：全端暗绿滤镜（Spectator Tone）改为 computed——只要存在活跃的 pendingSurprise
// （无论触发方 C、非操作方 A/B 或观战者 Visitor），全员叠加滤镜掩盖 10 秒挂起等待。
const screenToneOn = computed(() => {
  const s = battleState.value?.surprise || battleState.value?.pendingSurprise
  return !!(s && !s.settled && s.phase !== 'done' && s.phase !== 'settled')
})
const ambushAlert = ref(false)    // 移动伏击红屏警报
const surpriseSeconds = ref(10)   // QTE 倒计时
let surpriseTimer = null
// 视角裁切兼容：挂起着奇袭、但当前视角拿不到 reactors（我不是反应者）→ 只提示等待，不弹 QTE
const surpriseWaitingNotice = computed(() => {
  const s = battleState.value?.surprise || battleState.value?.pendingSurprise
  if (!s || s.settled || s.phase === 'done' || s.phase === 'settled') return false
  return !surpriseUI.value
})

// Batch C-2: Pinia stores（行动点 / 移动 / 战报）
const apStore = useApStore()
const moveStore = useMoveStore()
const logStore = useLogStore()

// Batch C-4: 我的阵营推导（方案A：factionRoles 已是 faction→role，绝不能用 userId 当 key 查）
// 优先级：① userStore.user.faction ② 部署池/已部署单位中 ownerId===当前用户 的 faction
// 注意：必须查「初始数据源」(deployPool/units)，不能只查场上 units，否则开局部署期玩家会被误判 Visitor 死锁部署 UI
const myFaction = computed(() => {
  const f = userStore.user?.faction || user.value?.faction
  if (f) return f
  const myId = userStore.user?.id || user.value?.id
  if (!myId) return null
  // 优先部署池（含未部署单位），其次已部署 units；按 ownerId 匹配当前玩家
  const poolMine = (deployPool.value || []).filter(u => String(u.ownerId) === String(myId))
  const deployedMine = (allUnits.value || []).filter(u => String(u.ownerId) === String(myId))
  const mine = poolMine.length ? poolMine : deployedMine
  if (mine.length) return mine[0].faction || null
  return null
})

// 访客视图——GM 或 myFaction 属于当前战局合法参战阵营(在 factionRoles 的 keys 中)则非访客
const isVisitor = computed(() => {
  const myId = userStore.user?.id || user.value?.id
  if (!myId) return true
  const role = userStore.user?.role
  if (role === 'REFEREE' || role === 'DOMINATOR') return false
  const faction = myFaction.value
  if (!faction) return true
  // 方案A：factionRoles 的 key 即所有合法参战 faction
  return !(factionRoles.value && Object.prototype.hasOwnProperty.call(factionRoles.value, faction))
})

// === Phase 6: 词条库配置动态同步（前端UI全量动态绑定）===
const glossaryConfig = ref(null)

// 需求④ 从词条库地形定义提取素材 url → terrainId→url 映射，传入引擎做 CanvasPattern 平铺
const terrainMaterials = computed(() => {
  const gc = glossaryConfig.value
  const terrains = gc?.glossary?.terrains || gc?.terrains || {}
  const map = {}
  for (const [k, v] of Object.entries(terrains)) {
    if (v && v.material_url) map[k] = v.material_url
  }
  return map
})

async function loadGlossaryConfig() {
  try {
    const res = await glossaryAPI.getConfig()
    glossaryConfig.value = res.data
    // 方案A：把词条库地形同步进前端唯一地形表(UNIVERSAL_TERRAIN_MAP)，
    // 使战场配色/移动预览(cost)以 glossary.move_cost 为准，与后端真实移动路径同源。
    const gc = res.data?.glossary || res.data
    syncTerrainFromGlossary(gc?.terrains || {})
    // Phase 29-H: 合并 glossarySkills 填充，消除 onMounted 重复请求
    if (res.data?.skills) glossarySkills.value = res.data.skills
  } catch (e) {
    console.warn('[GlossarySync] 加载词条配置失败:', e.message || e)
  }
}

/** 根据词条库动态生成被动技能描述文本（8大核心词条） */
function getPassiveSkillDesc(skill) {
  const gc = glossaryConfig.value
  if (!gc || !gc.skills) return skill.description || ''

  const gs = gc.skills[skill.type]
  if (!gs) return skill.description || ''

  // Phase 11: 构建万能语法信息行
  const phase10Info = getPhase10SkillInfo(gs)
  let baseDesc = ''
  switch (skill.type) {
    case 'block':
      baseDesc = `被动：受到敌人攻击时伤害-${gs.reduction}`
      break
    case 'execute':
      baseDesc = `近战伤害结算后，目标HP<${gs.hp_threshold_percent}%最大HP时直接斩杀`
      break
    case 'focused_fire':
      baseDesc = `放弃移动，获得固定伤害加成+${gs.bonus}`
      break
    case 'throw':
      baseDesc = `主动：射程1~${getSkillRangeFields(gs).maxRange}格，目标周围辐射范围${gs.aoe_range}格所有目标下次伤害+${gs.value}`
      break
    case 'sweep':
      baseDesc = `主动：扇形射程${getSkillRangeFields(gs).maxRange}格攻击，不进行机动值判定。精准命中单体造成伤害${gs.damage_modifier_precise}，射程内所有目标伤害由所有目标均摊`
      break
    case 'duel':
      baseDesc = `双方在攻击范围内且HP<对方${gs.stat_comparison}时触发，攻击力高者胜`
      break
    case 'snatch':
      baseDesc = `伤害值>被攻击者武器攻击值时触发，伤害减为×${gs.damage_multiplier}并获得武器`
      break
    case 'lucky':
      baseDesc = `获得空投时可再次移动并攻击`
      break
    case 'reactivate':
      baseDesc = `击杀敌军时触发，额外一回合（不连续触发）`
      break
    default:
      baseDesc = skill.description || ''
      break
  }
  if (phase10Info) baseDesc += ' | ' + phase10Info
  return baseDesc
}

/**
 * Phase 11: 从词条库提取万能语法信息预览
 * 返回格式化字符串显示 Phase 10 关键字段
 */
function getPhase10SkillInfo(gs) {
  if (!gs) return ''
  const parts = []
  if (gs.action_type) parts.push(mapActionType(gs.action_type))
  if (gs.damage_kind && gs.damage_kind !== 'kinetic') parts.push(mapDamageKind(gs.damage_kind))
  if (gs.min_cast_range) parts.push(`最小${gs.min_cast_range}格`)
  if (gs.accuracy_mod) parts.push(`命中${gs.accuracy_mod > 0 ? '+' : ''}${gs.accuracy_mod}`)
  if (gs.evasion_mod) parts.push(`回避${gs.evasion_mod > 0 ? '+' : ''}${gs.evasion_mod}`)
  if (gs.height_bonus_per_diff) parts.push(`高地×${gs.height_bonus_per_diff}`)
  if (gs.is_manual_roll) parts.push('掷骰判定')
  if (gs.requires_unmoved) parts.push('需未移动')
  if (gs.requires_stealth) parts.push('需潜行')
  return parts.join(' · ')
}

function mapActionType(type) {
  const map = { attack: '攻击', heal: '治疗', buff: '增益', debuff: '减益', passive: '被动' }
  return map[type] || type
}

function mapDamageKind(kind) {
  const map = { kinetic: '动能', beam: '光束', explosive: '爆炸', corrosive: '腐蚀', thermal: '热熔' }
  return map[kind] || kind
}

/**
 * Phase 11: 生成技能卡片的万能语法标签
 */
function getSkillPhase10Tags(skill) {
  const gc = glossaryConfig.value
  if (!gc || !gc.skills) return []
  const gs = gc.skills[skill.type]
  if (!gs) return []
  const tags = []
  if (gs.damage_kind && gs.damage_kind !== 'kinetic') {
    tags.push({ key: 'dk', label: mapDamageKind(gs.damage_kind), cssClass: 'tag-dkind' })
  }
  if (gs.action_type) {
    tags.push({ key: 'at', label: mapActionType(gs.action_type), cssClass: 'tag-atype' })
  }
  if (gs.is_manual_roll) {
    tags.push({ key: 'mr', label: '掷骰', cssClass: 'tag-dice' })
  }
  if (gs.height_bonus_per_diff) {
    tags.push({ key: 'hb', label: `高地×${gs.height_bonus_per_diff}`, cssClass: 'tag-height' })
  }
  if (gs.min_cast_range) {
    tags.push({ key: 'mcr', label: `≥${gs.min_cast_range}格`, cssClass: 'tag-range' })
  }
  if (gs.accuracy_mod) {
    tags.push({ key: 'am', label: `命中${gs.accuracy_mod > 0 ? '+' : ''}${gs.accuracy_mod}`, cssClass: 'tag-acc' })
  }
  return tags
}

/** 给主动技能按钮动态生成 tooltip */
function getActiveSkillTooltip(skill) {
  const gc = glossaryConfig.value
  if (!gc || !gc.skills) return skill.description || ''

  const gs = gc.skills[skill.type]
  if (!gs) return skill.description || ''

  const phase10Info = getPhase10SkillInfo(gs)
  let base = ''
  switch (skill.type) {
    case 'focused_fire':
      base = `${skill.name}: 放弃移动，固定伤害加成 +${gs.bonus}`
      break
    case 'sweep':
      base = `${skill.name}: 扇形${getSkillRangeFields(gs).maxRange}格范围，精准伤害${gs.damage_modifier_precise}`
      break
    case 'throw':
      base = `${skill.name}: 1~${getSkillRangeFields(gs).maxRange}格，AOE伤害+${gs.value}`
      break
    // Phase 30: directional_beam 地图炮
    case 'directional_beam':
      base = `${skill.name}: 前方${getSkillRangeFields(gs).maxRange}格直线范围(宽${gs.beam_width || 1}格)`
      break
    default:
      base = skill.description || skill.name || ''
      break
  }
  if (phase10Info) base += '\n' + phase10Info
  return base
}


const battleState = ref({})
const hexGrid = ref(null)
// 需求③ 战场挤出开关（默认开启，营造 2.5D 立体感）
const extrudeEnabled = ref(true)
const showCoords = ref(true)
const terminalLogs = ref([])
const phaseText = ref('加载中...')
const unitImageCache = {} // 缓存单位图片

// === Phase 2: 单位视觉状态（朝向 + 动画状态机）===
// 客户端侧维护，不依赖后端数据，跨 refreshState() 持久化
const unitSpriteState = reactive(new Map())

/** 获取单位的视觉状态 */
function getUnitVisual(unit) {
  const state = unitSpriteState.get(unit.unitId || unit.id)
  return {
    direction: state?.direction ?? 0,
    actionState: state?.actionState ?? 'idle',
  }
}

// === Phase 30-Cover: 七视图图片缓存与解析（按方向移动方向选帧，不全则回退正视图） ===
const _sevenViewCache = new Map()
/**
 * 计算 PNG 底部不透明像素行（脚底）的源坐标 y。
 * 从底向上扫描，返回最靠下且有 alpha 的行；失败（如跨域污染）返回 -1。
 * 结果挂到 img._footY / img._ih，供绘制时按真实脚底重新锚定（消除伪浮空）。
 */
/**
 * 计算 PNG 底部不透明像素行（脚底）的源坐标 y。
 * 从底向上扫描，返回最靠下且有 alpha 的行；失败（如跨域污染）返回 -1。
 * 结果挂到 img._footY / img._ih，供绘制时按真实脚底重新锚定（消除伪浮空）。
 */
function computeSevenFootRow(img) {
  try {
    const w = img.naturalWidth, h = img.naturalHeight
    if (!w || !h) return -1
    const c = document.createElement('canvas')
    c.width = w; c.height = h
    const cx = c.getContext('2d')
    cx.drawImage(img, 0, 0)
    const data = cx.getImageData(0, 0, w, h).data
    for (let y = h - 1; y >= 0; y--) {
      const rowOff = y * w * 4
      for (let x = 0; x < w; x++) {
        if (data[rowOff + x * 4 + 3] > 16) return y
      }
    }
    return h - 1
  } catch (e) {
    return -1 // 异常（跨域污染等）→ 回退到不重锚定
  }
}
function resolveSevenView(viewUrls, direction = 0) {
  if (!viewUrls) return null
  let map = viewUrls
  if (typeof map === 'string') { try { map = JSON.parse(map) } catch { return null } }
  if (!map || typeof map !== 'object') return null
  const url = map[String(direction)] || map[direction] || map['0'] || map[0]
  if (!url) return null
  let img = _sevenViewCache.get(url)
  if (!img) {
    img = new Image()
    img.onload = () => {
      // 加载完成后算一次脚底行，缓存到元素上（只算一次）
      img._footY = computeSevenFootRow(img)
      img._ih = img.naturalHeight
      if (hexGrid.value) hexGrid.value.redraw()
    }
    // 加固：单张七视图 404 时也要触发重绘，让棋盘落到圆标+字母降级，避免画面卡在空帧
    img.onerror = () => {
      console.warn(`[resolveSevenView] 加载失败，降级回退: ${url}`)
      if (hexGrid.value) hexGrid.value.redraw()
    }
    img.src = url
    _sevenViewCache.set(url, img)
  }
  return (img.complete && img.naturalWidth > 0) ? img : null
}

/** 设置单位的视觉状态 */
function setUnitVisual(unitId, direction, actionState) {
  const existing = unitSpriteState.get(unitId) || {}
  unitSpriteState.set(unitId, {
    direction: direction ?? existing.direction ?? 0,
    actionState: actionState ?? existing.actionState ?? 'idle',
  })
}

// === 战场状态规范化 / 机动解析 / 阵亡判定 已抽至 src/battle/normalizeBattle.js（PC 与移动端共享） ===
import { normalizeBattleState, resolveUnitMobility, isUnitDead, safeParseJson } from '../battle/normalizeBattle.js'

// === P0-4.3 破隐事件（state.stealthReveals）与战报类型归一：纯函数模块，可脱离 Vue 单测 ===
import { ingestReveals, revealAlpha, revealReasonText, paintRevealMarker } from '../battle/stealthReveals.js'
import { formatCombatLogEntry, combatLogKey, logEntryClass, normalizeLogType, isRevealLog } from '../battle/combatLogFormat.js'
// === M14 S4：浮层锚定夹紧 / 权威结算预览 / 动作经济三色 ===
import { clampAnchoredLayer, boundsOfViewport } from '../utils/anchorClamp.js'
import {
  buildSettlementPreview, buildSingleTargetPreview, previewSummary,
  DAMAGE_PREVIEW_UNAVAILABLE_TEXT, DAMAGE_PREVIEW_UNAVAILABLE_REASON, HIT_PREVIEW_SOURCE,
  DAMAGE_PREVIEW_PENDING_TEXT, buildPreviewRequest, formatServerPreview, previewErrorText,
  serverHitSummary, PREVIEW_TARGET_INVISIBLE_TEXT, normalizeFormulaRows, crossCheckHitCells,
  coverageNoteSuffix, PREVIEW_SHAPE_ANOMALY_TEXT,
} from '../battle/settlementPreview.js'
import { apChips } from '../battle/actionEconomy.js'
// === 技能分类唯一入口：被动/主动判定（替代各视图自写的英文键白名单）===
import { isPassiveSkill, splitSkillsByPassive, isSkillDispatchSkill, skillDispatchNeedsTarget } from '../battle/skillTaxonomy.js'
// === 奇袭结算专属战报（consumes combat_result / ambushRoll）===
import { buildSurpriseOutcome, SURPRISE_TARGET_ROLE } from '../battle/surpriseOutcome.js'
// === M14 S4-3：敌方威胁范围层（按敌方当前射程与站位推算，明确不是 AI 计划）===
import { buildThreatMap, paintThreatCell, paintThreatBadge, coverageText, THREAT_LAYER_NOTE, THREAT_BADGE_MIN } from '../battle/threatRange.js'

// === 机动拆解（行动面板专用，响应式）：主机体移动力 + 额外移动力（载具/背包）===
// 来源：unit.parts / unit.attributes.parts（分部位中文「机动」）/ 兜底 unit.equipState。
// 背包与载具互斥，故额外移动力只取一种；若部件被舍弃，依赖 selectedUnit 响应式重算。
// 数值一律按规则换算（与后端 computeMobility 同源）：机体 2:1(最低5)、装备 3:1。
function calcMobilityBreakdown(unit) {
  const empty = { mainBody: 0, extra: 0, extraType: '', total: 0 }
  if (!unit || typeof unit !== 'object') return empty
  const parts = unit.parts || (unit.attributes && unit.attributes.parts) || null
  let mainBody = 0
  let extra = 0
  let extraType = ''
  const normType = (t) => String(t || '').trim()
  const addPart = (p, key) => {
    if (!p || typeof p !== 'object') return
    const type = normType(p.normalizedType || p.type)
    const m = typeof p['机动'] === 'number' ? p['机动'] : (typeof p.mobility === 'number' ? p.mobility : 0)
    if (type === '机体' || key === '主机体') mainBody += Math.max(5, Math.ceil(m / 2))
    else if (type === '载具' || type === '背包') { if (!extraType) extraType = type; extra += Math.ceil(m / 3) }
  }
  if (parts && typeof parts === 'object') {
    for (const [k, p] of Object.entries(parts)) addPart(p, k)
  }
  // 装备状态兜底（武器/防具/载具/背包，不含主机体）
  if (unit.equipState && Array.isArray(unit.equipState)) {
    for (const e of unit.equipState) {
      const type = normType(e.type)
      const m = typeof e.mobility === 'number' ? e.mobility : 0
      if (type === '机体') mainBody += Math.max(5, Math.ceil(m / 2))
      else if (type === '载具' || type === '背包') { if (!extraType) extraType = type; extra += Math.ceil(m / 3) }
    }
  }
  // 体型机动修正（与 resolveUnitMobility / 后端 computeMobility 同源）
  const size = unit.size || 'm'
  return { mainBody: applySizeMobility(mainBody, size), extra: applySizeMobility(extra, size), extraType, total: applySizeMobility(mainBody, size) + applySizeMobility(extra, size) }
}
function mobTypeLabel(t) {
  if (t === '载具') return '载具'
  if (t === '背包') return '背包'
  return t || ''
}
// 状态效果条件标签：将 trigger 配置翻译为人类可读文案（仅 近战/远程 · 仅 x伤害）
function conditionLabel(t) {
  if (!t || t.type !== 'conditional') return ''
  const at = (t.attack_type && t.attack_type.length)
    ? t.attack_type.map(a => (a === 'melee' ? '近战' : a === 'ranged' ? '远程' : a)).join('/')
    : '任意攻击'
  const dk = (t.damage_kind && t.damage_kind.length) ? t.damage_kind.join('/') : '任意伤害'
  return '仅 ' + at + ' · ' + dk
}
// normalizeBattleState 已抽至 src/battle/normalizeBattle.js（见文件中部 import）

// === Phase 3: 平滑位移插值引擎 (Lerp) ===
// unitLerpState: Map<unitId, { fromX, fromY, toX, toY, startTime, duration, onComplete }>
const unitLerpState = reactive(new Map())
let _lerpAnimId = null

/** 启动单位平滑位移动画 (flatX/flatY 空间线性插值) */
function startLerpAnimation(unitId, fromFlat, toFlat, duration = 300, onComplete = null) {
  unitLerpState.set(unitId, {
    fromX: fromFlat.flatX,
    fromY: fromFlat.flatY,
    toX:   toFlat.flatX,
    toY:   toFlat.flatY,
    startTime: performance.now(),
    duration,
    onComplete,
  })
  if (!_lerpAnimId) _tickLerp()
}

/** 强制停止某单位的位移动画 */
function stopLerpAnimation(unitId) {
  unitLerpState.delete(unitId)
}

/** 清除所有位移动画 */
function clearAllLerp() {
  unitLerpState.clear()
  if (_lerpAnimId) { cancelAnimationFrame(_lerpAnimId); _lerpAnimId = null }
}

/** 每帧 tick：更新插值位置 + 触发重绘 */
function _tickLerp() {
  const now = performance.now()
  let hasActive = false

  unitLerpState.forEach((entry, id) => {
    const elapsed = now - entry.startTime
    const rawT = Math.min(elapsed / entry.duration, 1.0)
    // easeInOutCubic: 开始慢 → 中间快 → 结束慢，更自然的机甲移动感
    const t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2
    entry.currentX = entry.fromX + (entry.toX - entry.fromX) * t
    entry.currentY = entry.fromY + (entry.toY - entry.fromY) * t

    if (rawT >= 1.0) {
      entry.currentX = entry.toX
      entry.currentY = entry.toY
      const cb = entry.onComplete
      unitLerpState.delete(id)
      if (cb) cb()
    } else {
      hasActive = true
    }
  })

  hexGrid.value?.redraw()

  if (hasActive) {
    _lerpAnimId = requestAnimationFrame(_tickLerp)
  } else {
    _lerpAnimId = null
  }
}

/** 获取单位当前在屏幕上的绘制坐标 (考虑 lerp 插值) */
function getUnitDrawFlat(unit) {
  const lerpEntry = unitLerpState.get(unit.id)
  if (lerpEntry && lerpEntry.currentX !== undefined && lerpEntry.currentY !== undefined) {
    return { flatX: lerpEntry.currentX, flatY: lerpEntry.currentY }
  }
  // fallback: 静态六角中心坐标（spacingH/spacingV 是 ref，必须解包 .value）
  const { flatX, flatY } = pointyTopCenter(unit.q, unit.r, HEX_RADIUS, spacingH.value, spacingV.value)
  return { flatX, flatY }
}

// ===== 模块4 / M15：动画队列基建（视觉特效队列 + 提交门控）=====
// 收到新状态变更时禁止粗暴覆写：先把机甲开火/受击/奇袭爆闪特效推入队列播放，
// 播放完毕后再同步硬数值（HP/AP）到 battleState。
// M15：原先「入队即同时播」的零散命中动效已收编进 useBattleFeedback 的 AnimationQueue：
//   · 串行（多段命中依次播放，节奏稳定）· 可中断（模态/QTE 弹出时 interrupt）
//   · 可回放（与实时节奏一致）· 五档画质 + prefers-reduced-motion 统一降级。
// 该队列纯表现层：只决定「何时画、画多久」，不参与任何命中/伤害判定。
const battleFx = useBattleFeedback({ quality: 'high' })
const visualEffects = reactive([])     // [{ id, type, flatX, flatY, faction, bornAt, ttl }]
let _effId = 0
let _effTickId = null
const GATE_MS = 520                    // 特效播放窗口：硬数值延迟同步时长
const stateFrozen = ref(false)         // 伏击红警期间：刷新状态直接提交，不门控
let _commitTimer = null
let _pendingRaw = null

function enqueueEffect(type, q, r, faction) {
  if (q === undefined || r === undefined) return
  const { flatX, flatY } = pointyTopCenter(q, r, HEX_RADIUS, spacingH.value, spacingV.value)
  const ttl = type === 'burst' ? 720 : 520
  // 表现层：由队列串行驱动这一段特效的生命周期（不再各自同时起播）
  battleFx.play({
    type,
    duration: ttl,
    meta: { q, r, faction },
    onStart: () => {
      visualEffects.push({ id: ++_effId, type, flatX, flatY, faction, bornAt: performance.now(), ttl })
      if (!_effTickId) _effTickId = requestAnimationFrame(_tickEffects)
    },
  })
}
function _tickEffects() {
  const now = performance.now()
  let alive = false
  for (let i = visualEffects.length - 1; i >= 0; i--) {
    if (now - visualEffects[i].bornAt > visualEffects[i].ttl) visualEffects.splice(i, 1)
    else alive = true
  }
  hexGrid.value?.redraw()
  _effTickId = alive ? requestAnimationFrame(_tickEffects) : null
}
// 比对前后战局：抽取 HP 下降的单位 -> 受击(hit)特效
function diffBattleEffects(prev, next) {
  const out = []
  if (!prev || !prev.units || !next || !next.units) return out
  const prevArr = Array.isArray(prev.units) ? prev.units : Object.values(prev.units)
  const nextArr = Array.isArray(next.units) ? next.units : Object.values(next.units)
  const prevMap = {}
  prevArr.forEach(u => { if (u && u.id != null) prevMap[u.id] = u })
  nextArr.forEach(u => {
    if (!u || u.q === undefined) return
    const before = prevMap[u.id]
    if (before && (before.hp ?? 0) - (u.hp ?? 0) > 0) out.push({ type: 'hit', q: u.q, r: u.r, faction: u.faction })
  })
  return out
}
function flushCommit() {
  _commitTimer = null
  const next = _pendingRaw
  _pendingRaw = null
  if (next) commitState(next)
}

const hoverCoord = ref('')
// Deploy phase
const isDeployPhase = ref(false)
const deployPool = ref([])
const deployedCount = computed(() => {
  // 已部署 = 已落入战局状态且拥有坐标 q 的单位（allUnits 仅含 battleState.units，即已部署单位）
  return allUnits.value.filter(u => u.q !== undefined).length
})
const selectedDeployUnit = ref(null)
const deploying = ref(false)

// Unit selection & action system
const selectedUnit = ref(null)
const actionMode = ref(null)  // 'move' | 'tactical' | 'defend' | 'wait'
const selectedAttackSkill = ref(null)

// 行动面板机动拆解（响应式：依赖 selectedUnit/selectedDeployUnit 的 parts，装备舍弃即重算）
const mobilityBreakdown = computed(() => calcMobilityBreakdown(selectedUnit.value))
const deployMobilityBreakdown = computed(() => calcMobilityBreakdown(selectedDeployUnit.value))
// ===== 特殊触发词条反应 UI 状态机（消费后端回传的 reaction_* 字段）=====
const reactionUI = reactive({
  execute: null,    // { targetId, roll, hp, targetName }
  reactivate: null, // { unitId, name }
  lucky: null,      // { effect, roll }
  snatch: null,     // { attackerId, targetId, damage, bestWeaponAttack, targetWeapon, attackerName, targetName }
  cover: null,      // { attackerId, victimId, helperId, expireAt, options, attackerName, victimName, helperName }
  duel: null,       // { attackerId, defenderId, attackerName, defenderName }
  airdropInfo: null // { q, r, kind, label }
})

// Phase8: 手动掷骰拦截状态机
const diceRollState = reactive({
  active: false,
  skillName: '',
  skillConfig: null,
  unitId: null,
  targetId: null,
  diceType: '1d6',
  successLine: 4,
  bonusDamage: 0,
  animationPhase: 'idle',
  rollResult: 0,
  rollAnimTimer: null,
  isSuccess: false,
  pendingAttackPayload: null,
})

const glossarySkills = ref({})  // Phase8: 词条库技能配置缓存  // skill selected for tactical action (null = normal attack)
// 火力覆盖：真实技能配置 + 落点状态机（不复制范围数值）。
const coverageActive = ref(false)
const coverageSubmitting = ref(false)
const coverageTarget = ref(null)
const coverageHover = ref(null)
const coverageSkill = ref(null)
const royroyDeployMode = ref(false)  // RoyRoy hex-click deployment mode
const sidebarActionLog = inject('sidebarActionLog')

// Step 2 右侧边栏状态：敌方检索关键字 / 当前选中的敌单位（选中则详情替换列表）
const rsEnemySearch = ref('')
const rsSelectedUnit = ref(null)
// 阵营列表内容折叠（保留标题栏与检索框，仅收起下方列表）
const rsListCollapsed = ref(false)
function toggleRsList() {
  rsListCollapsed.value = !rsListCollapsed.value
}

// Step 5：阵营列表（按战术角色分组）+ 敌方检索过滤（按单位名包含）
const rsListGroups = computed(() => {
  const kw = (rsEnemySearch.value || '').trim().toLowerCase()
  return factionGroups.value
    .map(g => ({
      ...g,
      units: kw ? g.units.filter(u => (u.name || '').toLowerCase().includes(kw)) : g.units,
    }))
    .filter(g => g.units.length > 0)
})
// 详情区展示字段：HP 百分比
function rsHpPercent(u) {
  const max = u.maxHp || u.hp || 1
  return Math.max(0, Math.min(100, Math.round((u.hp || 0) / max * 100)))
}

// Step 3：点击棋子弹出的行动菜单（跟随点击点），先占位骨架
// mode: 'main' 主菜单 / 'skills' 战术行动技能竖列表
const unitActionMenu = reactive({ visible: false, x: 0, y: 0, unit: null, mode: 'main' })
// 点棋子弹出的行动菜单：移动 / 战术行动 / 防御 / 待机
const unitActionMenuItems = [
  { key: 'move', label: '移动' },
  { key: 'tactical', label: '战术行动' },
  { key: 'defend', label: '防御' },
  { key: 'wait', label: '待机' },
]
function closeUnitActionMenu() { unitActionMenu.visible = false }
function openUnitActionMenu(unit, x, y) {
  unitActionMenu.visible = true
  unitActionMenu.x = x
  unitActionMenu.y = y
  unitActionMenu.unit = unit
  unitActionMenu.mode = 'main'
}
// Step 4：战术行动 → 展开该单位主动技能竖列表
const unitActionMenuSkills = computed(() => {
  const u = unitActionMenu.unit
  if (!u) return []
  // 被动判定唯一入口（action_type 优先，缺失回退中文主键）——口径见 battle/skillTaxonomy.js
  return (u.skills || []).filter(s => !isPassiveSkill(s))
})
function onUnitActionMenuClick(item) {
  if (item.key === 'move') {
    closeUnitActionMenu()
    startAction('move')   // 进入移动模式（点击地图落点完成移动）
    return
  }
  if (item.key === 'tactical') {
    closeUnitActionMenu()
    startAction('tactical')   // 进入战术模式（选技能后点目标施放）
    return
  }
  if (item.key === 'defend') {
    closeUnitActionMenu()
    startAction('defend')   // 防御姿态（后端写减伤 statusEffect）
    return
  }
  if (item.key === 'wait') {
    closeUnitActionMenu()
    startAction('wait')   // 原地待机
    return
  }
  // 兜底占位
  addLog('select', `[占位] 对 ${unitActionMenu.unit?.name || 'Unit'} 执行：${item.label}`)
  closeUnitActionMenu()
}
function onUnitActionMenuSkillClick(skill) {
  // 占位：打印技能信息，后续 Step 接入真实施放流程
  addLog('select', `[占位] 选择技能：${skill.name}（射程 ${getSkillRange(skill)}）`)
  closeUnitActionMenu()
}

// 阵营能力冷却 & ACE 信息
const factionCooldowns = ref({})
const aceUnits = ref({})
const victoryInfo = ref(null)
// 实时胜利结算结果（来自 /attack 与 /end-turn 响应的 victory 字段）
const battleResult = ref(null)
function closeBattleResult() { battleResult.value = null }
function victoryCondLabel(c) {
  const m = { annihilate: '歼灭', assassinate: '斩首', hold_position: '据守', capture: '占领', destroy_facility: '摧毁设施' }
  return m[c] || c || '未知'
}

// Phase 31: 战斗结算弹窗（攻击发起时展示双方机体视图 / HP / 伤害公式）
const attackReport = ref(null)
const showAttackReport = ref(false)
function closeAttackReport() { showAttackReport.value = false }
// 从行动面板/地图单位快照出弹窗所需的最小字段
function unitSnapshot(u) {
  if (!u) return {}
  return {
    id: u.id || u.unitId,
    name: u.name || u.codename || ('Unit-' + (u.id || u.unitId)),
    faction: u.faction,
    hp: safeHp(u),
    maxHp: safeHp(u),
    viewUrls: u.viewUrls || u.view_urls || {},
    size: u.size || 'm',
  }
}
// 拦截弹窗：攻击方阵营与当前行动阵营不符（回合制门控）
function showBlockedAttackReport(attacker, target) {
  attackReport.value = {
    blocked: true,
    reason:
      `当前是「${getRoleLabel(battleState.value?.activeFaction)}」阵营的回合，\n` +
      `你选择的攻击单位「${attacker?.name || '?'}(${getFactionLabel(attacker?.faction)})」不属于该阵营，无法在其回合之外发起攻击。\n\n` +
      `请先结束当前回合，待该单位所属阵营成为行动阵营后，再选中它发起攻击；\n` +
      `或当前就选中「${getRoleLabel(battleState.value?.activeFaction)}」阵营的单位去攻击对方。`,
    attacker: unitSnapshot(attacker),
    target: unitSnapshot(target),
    formula: null,
    finalDamage: 0,
    dodged: false,
  }
  showAttackReport.value = true
}

// 坐标跳转（每个阵营独立）
const jumpVisible = reactive({})
const jumpStates = reactive({})
function toggleJumpInput(factionKey) {
  if (!jumpStates[factionKey]) {
    jumpStates[factionKey] = { q: '', r: '' }
  }
  jumpVisible[factionKey] = !jumpVisible[factionKey]
}
function clearJump(factionKey) {
  if (jumpStates[factionKey]) {
    jumpStates[factionKey].q = ''
    jumpStates[factionKey].r = ''
  }
}
// 阵营能力面板
const showFactionAbilities = ref(false)

// ===== Hex Config（已迁移至 ../utils/hexUtils.js）=====
// Phase 29-Fix: 统一为 ref 响应式，与 NewBattlefieldView 保持一致
const spacingH = ref(DEFAULT_SPACING_H)      // 1.00 (响应式)
const spacingV = ref(DEFAULT_SPACING_V)      // 1.00 (响应式)
// ISO 等距参数 — 从后端视角配置动态加载，fallback 到 ISO_DEFAULTS 全量
const ISO = reactive({ ...ISO_DEFAULTS })
// ================================================================
//  Phase 13: 地形数据容器 (Phase 16 补全声明)
//  存储 "q,r" → { terrain_id, terrain_hp, is_destructible, max_hp, destroyed_transform_to }
// ================================================================
const terrainMap = reactive({})

// ================================================================
//  Phase 13: 悬浮可拖拽折叠卡片状态管理 (Phase 16 补全声明)
// ================================================================

// 行动面板状态
const actionPanelRef = ref(null)
const actionPanelCollapsed = ref(false)
const actionPanelPos = reactive({ left: 0, top: 60 })

// 阵营面板状态
const factionPanelRef = ref(null)
const factionPanelCollapsed = ref(false)
const factionPanelPos = reactive({ left: 0, top: 0 })

// 右侧边栏（阵营列表）整体折叠：收起以露出更多地图横向空间
const rightSidebarCollapsed = ref(true)
function toggleRightSidebar() {
  rightSidebarCollapsed.value = !rightSidebarCollapsed.value
}

// 底部操作栏（lower-zone）折叠：收起以露出更多地图纵向空间
const lowerZoneCollapsed = ref(true)
function toggleLowerZone() {
  lowerZoneCollapsed.value = !lowerZoneCollapsed.value
}

// 行动记录面板状态（战报栏浮动窗：锚定战场左侧边缘）
const actionLogRef = ref(null)
const dmMainRef = ref(null)
const actionLogCollapsed = ref(false)
const actionLogPos = reactive({ left: 2, top: 120 })
const actionLogHeight = ref(480)
const logContainer = ref(null)

// 拖拽状态 (共享)
const dragState = reactive({
  active: false,
  target: '',       // 'actionPanel' | 'factionPanel'
  startMouseX: 0,
  startMouseY: 0,
  startLeft: 0,
  startTop: 0,
})

// 拖拽初始化函数
function initFloatingCardPositions() {
  const vw = window.innerWidth
  const vh = window.innerHeight
  
  // 行动面板: 右上区域
  actionPanelPos.left = vw - 250
  actionPanelPos.top = 60
  
  // 阵营面板: 底部区域
  factionPanelPos.left = Math.max(0, (vw - 600) / 2)
  factionPanelPos.top = vh - 240

  // 行动记录面板: 锚定战场左侧边缘
  // 垂直滚动条贴地图左缘（卡片左缘 = 地图左缘），水平滚动条贴地图下缘（卡片底 = 地图底 - 12）
  const dm = dmMainRef.value
  if (dm) {
    const rect = dm.getBoundingClientRect()
    actionLogPos.left = Math.round(rect.left + 2)
    const h = Math.min(Math.max(rect.height - 140, 200), 560)
    actionLogHeight.value = Math.round(h)
    actionLogPos.top = Math.round(rect.bottom - h - 12)
  } else {
    actionLogPos.left = 2
    actionLogPos.top = 120
    actionLogHeight.value = 480
  }
}

// 开始拖拽
function startDrag(event, panelId) {
  dragState.active = true
  dragState.target = panelId
  dragState.startMouseX = event.clientX
  dragState.startMouseY = event.clientY
  
  const pos = panelId === 'actionPanel' ? actionPanelPos
            : panelId === 'factionPanel' ? factionPanelPos
            : actionLogPos
  dragState.startLeft = pos.left
  dragState.startTop = pos.top
  
  document.addEventListener('mousemove', onDragMove)
  document.addEventListener('mouseup', onDragEnd)
  event.preventDefault()
}

// 拖拽移动
function onDragMove(event) {
  if (!dragState.active) return
  const dx = event.clientX - dragState.startMouseX
  const dy = event.clientY - dragState.startMouseY
  
  const pos = dragState.target === 'actionPanel' ? actionPanelPos
            : dragState.target === 'factionPanel' ? factionPanelPos
            : actionLogPos
  const cardW = dragState.target === 'actionLog' ? 270 : 220
  pos.left = Math.max(0, Math.min(window.innerWidth - cardW, dragState.startLeft + dx))
  pos.top = Math.max(0, Math.min(window.innerHeight - 40, dragState.startTop + dy))
}

// 拖拽结束
function onDragEnd() {
  dragState.active = false
  dragState.target = ''
  document.removeEventListener('mousemove', onDragMove)
  document.removeEventListener('mouseup', onDragEnd)
}

// 切换行动面板折叠状态
function toggleActionPanel() {
  actionPanelCollapsed.value = !actionPanelCollapsed.value
}

// 切换阵营面板折叠状态
function toggleFactionPanel() {
  factionPanelCollapsed.value = !factionPanelCollapsed.value
}

// 切换行动记录面板折叠状态
function toggleActionLog() {
  actionLogCollapsed.value = !actionLogCollapsed.value
}



async function loadViewConfig() {
  try {
    const res = await glossaryAPI.getConfig()
    const vc = res.data?._view
    if (vc && typeof vc === 'object') {
      // 只覆盖存在的字段，其余保持 ISO_DEFAULTS
      if (typeof vc.shearX === 'number') ISO.shearX = vc.shearX
      if (typeof vc.shearY === 'number') ISO.shearY = vc.shearY
      if (typeof vc.scaleX === 'number') ISO.scaleX = vc.scaleX
      if (typeof vc.scaleY === 'number') ISO.scaleY = vc.scaleY
      if (typeof vc.rotation === 'number') ISO.rotation = vc.rotation
      if (typeof vc.topFlat === 'number') ISO.topFlat = vc.topFlat
      if (typeof vc.bottomFlat === 'number') ISO.bottomFlat = vc.bottomFlat
      console.log('[ViewConfig] 已加载视角配置:', JSON.stringify(vc))
    } else {
      // 后端无 _view 字段，使用完整的 ISO_DEFAULTS（与地图编辑器一致）
      console.log('[ViewConfig] 后端无视角配置，使用 ISO_DEFAULTS 基准值')
    }
  } catch (e) {
    console.warn('[ViewConfig] 加载视角配置失败，使用默认值:', e.message || e)
  }
}
const offsetFactor = DEFAULT_OFFSET_FACTOR

// ===== Terrain Types（配色来自 ../utils/hexUtils.js，成本保持本地定义）=====
// TERRAIN_MAP — 已迁移至 hexUtils.js 的 UNIVERSAL_TERRAIN_MAP
// 直接使用 UNIVERSAL_TERRAIN_MAP 作为全项目唯一地形真理

const FACTION_CONFIG = {
  earth:  { label: '地球联合', color: '#13ff43', order: 1 },
  maxion: { label: '马克西翁', color: '#ff4d4d', order: 2 },
  neutral:{ label: '中立',     color: '#ffb000', order: 3 },
  balon:  { label: '拜隆',     color: '#9c27b0', order: 4 },
  bailong:{ label: '拜隆军',   color: '#9c27b0', order: 4 },
  unknown:{ label: '未知阵营', color: '#888888', order: 99 },
}

// Phase 28: 阵营 Logo 缓存 { factionCode: HTMLImageElement }
const factionLogos = ref({})
const factionLogoLoaded = ref(false)

/**
 * Phase 28: 获取阵营 Logo 图像（已加载完成才返回）
 */
function getFactionLogoImage(factionCode) {
  if (!factionCode) return null
  const img = factionLogos.value[factionCode]
  if (img && img.complete && img.naturalWidth > 0) return img
  return null
}

/**
 * Phase 28: 异步加载阵营 Logo 列表
 */
async function loadFactionLogos() {
  try {
    const { data } = await hangarAPI.getFactions()
    const logos = {}
    let loadCount = 0
    const allFactions = data.factions || []
    allFactions.forEach(f => {
      const logoUrl = f.logoUrl || f.logo
      if (logoUrl) {
        const img = new Image()
        img.src = logoUrl
        logos[f.code] = img
        loadCount++
        img.onload = () => {
          factionLogos.value = { ...factionLogos.value, [f.code]: img }
          // Logo 加载完成后触发 Canvas 重绘
          if (hexGrid.value) hexGrid.value.redraw()
        }
        img.onerror = () => {
          // Logo 加载失败，不阻塞（Layer 3 兜底）
          console.warn(`[factionLogo] 加载失败: ${f.code}`)
        }
        // 立即缓存（可能未加载完，但后续 getFactionLogoImage 会检查 complete）
        factionLogos.value = { ...factionLogos.value, [f.code]: img }
      }
    })
    factionLogoLoaded.value = true
    console.log(`[factionLogo] 阵营 Logo 加载中: ${loadCount} 个`)
  } catch (e) {
    console.warn('[factionLogo] 加载阵营列表失败，回退纯矢量:', e.message)
    factionLogoLoaded.value = true
  }
}

// ===== 阵营角色与技能配置 =====
const factionRoles = ref({})  // 从 localStorage 加载的角色设定

// 按角色定义的阵营技能
const ROLE_SKILLS = {
  attack: [
    { key: 'fire_cover', icon: '🔥', label: '火力覆盖', desc: '全场选择落点，按技能配置范围结算，每场1次' },
    { key: 'fog_system', icon: '🌫', label: '迷雾系统', desc: '发动迷雾降低敌方命中率（盲目-50%/部分-25%），每3轮1次' },
  ],
  defense: [
    { key: 'reinforcement', icon: '🛡', label: '增援', desc: '被动：被攻击时1格内友军可代受80%伤害，每次最多1名' },
    { key: 'supply', icon: '💚', label: '补给', desc: '被动：每个己方回合自动恢复4HP' },
  ],
  ambush: [
    { key: 'surprise', icon: '🗡', label: '奇袭', desc: '敌方攻击时触发先制进攻：跳过敌方回合并以70%攻击力反击，全员可用' },
    { key: 'conceal', icon: '👻', label: '隐匿', desc: '单位进入隐匿状态，持续3轮，全员可用' },
  ],
}

// 默认角色分配（准备室未设置时使用）
const DEFAULT_ROLES = {
  earth: 'attack',
  maxion: 'ambush',
  balon: 'defense',
  neutral: 'attack',
}

// 加载阵营角色设定
function loadFactionRoles() {
  try {
    const saved = localStorage.getItem('factionRoles')
    if (saved) {
      factionRoles.value = JSON.parse(saved)
    }
  } catch (e) {}
}
function getFactionRole(key) {
  // 方案A：角色名或单位对象(带 role)直接采用 role，无需再经 faction→role 映射
  if (key && typeof key === 'object') {
    return key.role || DEFAULT_ROLES[key.faction] || key.faction || 'attack'
  }
  if (key === 'attack' || key === 'defense' || key === 'ambush') return key
  return factionRoles.value[key] || DEFAULT_ROLES[key] || 'attack'
}
function getFactionSkills(factionKey) {
  const role = getFactionRole(factionKey)
  return ROLE_SKILLS[role] || ROLE_SKILLS['attack']
}

// ===== 技能禁用检查 & 提示 =====
function isCoverageMatchSkillUsed() {
  const used = battleState.value?.usedMatchSkills
  if (Array.isArray(used)) return used.includes('火力覆盖') || used.includes('fire_cover')
  if (used instanceof Set) return used.has('火力覆盖') || used.has('fire_cover')
  if (used && typeof used === 'object') return !!used['火力覆盖'] || !!used['fire_cover']
  return false
}
function isSkillDisabled(factionKey, skillKey) {
  const cd = factionCooldowns.value
  if (!cd) return true
  const role = getFactionRole(factionKey)
  // 偷袭阵营技能全员可用（无视ACE）
  if (role === 'ambush' && (skillKey === 'surprise' || skillKey === 'conceal')) return false
  // 防守阵营被动技能全员可用（无视ACE，无冷却）
  if (role === 'defense' && (skillKey === 'reinforcement' || skillKey === 'supply')) return false
  // 火力覆盖检查
  if (skillKey === 'fire_cover') return !!cd.fireCoverageUsed || isCoverageMatchSkillUsed()
  // 迷雾系统检查（攻击阵营）
  if (skillKey === 'fog_system') {
    if (cd.fogCooldownRemaining > 0) return true
    return !!cd.fogSystemUsed
  }
  // ACE检查：攻击阵营技能有ACE时只有ACE能用
  const ace = cd.ace_units ? cd.ace_units[factionKey] : null
  if (ace && selectedUnit.value && String(selectedUnit.value.id) !== String(ace)) {
    return true
  }
  return false
}

function skillTooltip(factionKey, skillKey) {
  const role = getFactionRole(factionKey)
  const skills = ROLE_SKILLS[role] || []
  const skill = skills.find(s => s.key === skillKey)
  const base = skill ? skill.desc : skillKey
  const cd = factionCooldowns.value
  if (!cd) return base
  if (role === 'ambush' && (skillKey === 'surprise' || skillKey === 'conceal')) return base + ' (全员可用·无视ACE)'
  if (role === 'defense' && (skillKey === 'reinforcement' || skillKey === 'supply')) return base + ' (被动·全员可用)'
  if (skillKey === 'fire_cover' && isSkillDisabled(factionKey, skillKey)) return base + ' [本场已使用]'
  if (skillKey === 'fog_system') {
    if (cd.fogCooldownRemaining > 0) return base + ` [冷却${cd.fogCooldownRemaining}轮]`
    if (cd.fogSystemUsed) return base + ' [已使用]'
  }
  const ace = cd.ace_units ? cd.ace_units[factionKey] : null
  if (ace && selectedUnit.value && String(selectedUnit.value.id) !== String(ace)) {
    return base + ' (需要ACE单位)'
  }
  return base + ' [可用]'
}

// ===== 火力覆盖落点状态机（真实配置 → 内核预览 → /skill 格子结算）=====
function resolveCoverageSkill() {
  return Object.values(glossarySkills.value || {}).find(s =>
    s && (s.key === '火力覆盖' || s.skill_key === '火力覆盖' || s.name === '火力覆盖')) || null
}
async function startCoverageTargeting() {
  if (!selectedUnit.value || coverageSubmitting.value) return
  if (isSkillDisabled(selectedUnit.value.faction, 'fire_cover')) {
    addLog('warn', '火力覆盖本场已使用')
    return
  }
  cancelAction()
  if (!coverageSkill.value) coverageSkill.value = resolveCoverageSkill()
  if (!coverageSkill.value) await loadGlossaryConfig()
  coverageSkill.value = resolveCoverageSkill()
  if (!coverageSkill.value) {
    addLog('error', '火力覆盖配置尚未载入，请稍后重试')
    return
  }
  coverageActive.value = true
  coverageTarget.value = null
  coverageHover.value = null
  addLog('info', '火力覆盖：请选择全场落点；再次点击已选落点或点「确认落点」发动，Esc 取消')
  hexGrid.value?.redraw()
}
function cancelCoverage() {
  if (coverageSubmitting.value) return
  coverageActive.value = false
  coverageTarget.value = null
  coverageHover.value = null
  hexGrid.value?.redraw()
}
function handleCoverageHexClick(q, r) {
  if (!coverageActive.value || coverageSubmitting.value) return false
  if (!coverageTarget.value || coverageTarget.value.q !== q || coverageTarget.value.r !== r) {
    coverageTarget.value = { q, r }
    coverageHover.value = { q, r }
    addLog('info', `火力覆盖落点：${formatCoord(q, r)}；再次点击确认`)
  } else {
    confirmCoverageTarget()
  }
  hexGrid.value?.redraw()
  return true
}
async function confirmCoverageTarget() {
  const target = coverageTarget.value
  const unit = selectedUnit.value
  if (!coverageActive.value || !target || !unit || coverageSubmitting.value) return
  coverageSubmitting.value = true
  try {
    const { data } = await combatAPI.skill(route.params.id, {
      skillType: '火力覆盖',
      casterUnitId: String(unit.id),
      targetCoord: { q: target.q, r: target.r }
    })
    const result = data?.result || data || {}
    if (data?.success === false || result.success === false || result.triggered === false) {
      throw new Error(result.error || result.message || '')
    }
    const targets = result.targets || result.coverage?.targets || []
    const targetText = Array.isArray(targets) && targets.length
      ? targets.map(t => {
          const id = t.unitId ?? t.unit_id ?? t.id
          const hit = allUnits.value.find(u => String(u.id) === String(id))
          return hit?.name || t.name || String(id ?? '未知单位')
        }).join('、')
      : '无单位命中'
    factionCooldowns.value = { ...factionCooldowns.value, fireCoverageUsed: true }
    coverageActive.value = false
    coverageTarget.value = null
    coverageHover.value = null
    addLog('action', `火力覆盖发动！落点：${formatCoord(target.q, target.r)}；命中：${targetText}`)
    await refreshState()
  } catch (e) {
    if (e.response?.data?.error === 'ALREADY_USED_MATCH_SKILL') {
      factionCooldowns.value = { ...factionCooldowns.value, fireCoverageUsed: true }
      loadFactionCooldowns().catch(() => {})
      refreshState().catch(() => {})
    }
    addLog('error', `火力覆盖提交失败：${coverageErrorMessage(e)}`)
  } finally {
    coverageSubmitting.value = false
    hexGrid.value?.redraw()
  }
}
function coverageErrorMessage(e) {
  const code = e.response?.data?.error
  if (code === 'ALREADY_USED_MATCH_SKILL') return '火力覆盖本场已使用'
  if (code === 'COVERAGE_CONSUMED_SKILL') return '相关防御技能本场已被火力覆盖失效'
  if (code === 'INVALID_COORD' || code === 'OUT_OF_BOUNDS') return '落点无效，请重新选择地图内的格子'
  return e.response?.data?.message || e.message || '网络异常，请重试'
}
function onCoverageKeydown(e) {
  if (e.key === 'Escape' && coverageActive.value) {
    e.preventDefault()
    cancelCoverage()
  }
}
onMounted(() => document.addEventListener('keydown', onCoverageKeydown))
onUnmounted(() => document.removeEventListener('keydown', onCoverageKeydown))

// ===== 统一的阵营技能使用 =====
async function useFactionSkill(factionKey, skillKey) {
  if (!selectedUnit.value) {
    addLog('error', '请先选择一个单位')
    return
  }
  try {
    const role = getFactionRole(factionKey)
    const skills = ROLE_SKILLS[role] || []
    const skill = skills.find(s => s.key === skillKey)
    if (!skill) { addLog('error', '未知技能'); return }

    if (skillKey === 'fire_cover') {
      await startCoverageTargeting()
      return
    } else if (skillKey === 'fog_system') {
      if (!confirm('使用迷雾系统？每3轮只能使用一次。')) return
      await combatAPI.fogSystem(route.params.id, {
        unitId: String(selectedUnit.value.id)
      })
      addLog('action', '🌫 迷雾系统发动！')
    } else if (skillKey === 'surprise') {
      if (!confirm('使用奇袭？将跳过你的下个回合，选择奇袭方式（顶替/先攻/放弃）。')) return
      // 设置奇袭待命状态，在下一次攻击时触发
      surprisePending.value = true
      addLog('action', '🗡 奇袭待命！下一次敌方攻击时将提示选择奇袭方式')
    } else if (skillKey === 'conceal') {
      if (!confirm('使用隐匿？该单位将进入隐匿状态（持续3轮）。')) return
      await combatAPI.action(route.params.id, {
        actionType: 'conceal',
        unitId: String(selectedUnit.value.id)
      })
      addLog('action', `👻 ${selectedUnit.value.name} 进入隐匿状态`)
    } else if (skillKey === 'reinforcement') {
      addLog('info', '🛡 增援是【被动技能】：友军被攻击时，1格内可代受80%伤害（每攻最多1次）')
    } else if (skillKey === 'supply') {
      addLog('info', '💚 补给是【被动技能】：每个己方回合自动恢复4HP')
    }
    await loadFactionCooldowns()
    await refreshState()
  } catch (e) {
    addLog('error', `技能使用失败: ${e.response?.data?.error || e.message}`)
  }
}

function getTerrainDef(id) {
  // 从全项目唯一地形真理查询（宪法 v2.0：显式依赖）
  return UNIVERSAL_TERRAIN_MAP[id] || { name: id || '未知', color: '#333', cost: 1 }
}

function getFactionConfig(faction) {
  return FACTION_CONFIG[faction] || FACTION_CONFIG.unknown
}

function getFactionColor(faction) {
  return getFactionConfig(faction).color
}

function getFactionLabel(faction) {
  return getFactionConfig(faction).label
}

/** 角色键 → 中文名（activeFaction 现已是角色键 attack/defense/ambush） */
function getRoleLabel(role) {
  const idx = ['attack', 'defense', 'ambush'].indexOf(role)
  return ['攻击', '防守', '偷袭'][idx] || role || ''
}

/** 角色键 → 主色（战术化阵营配色，替代固有阵营 Logo 以避免 404） */
function getRoleColor(role) {
  const map = { attack: '#13ff43', defense: '#4da6ff', ambush: '#ff4d4d' }
  return map[role] || '#ffb000'
}

// ===== Data =====
// Phase 30-Fix: 后端返回的战场地图在 battleState.map 字段（非 battlefield_state）
// 兼容两种路径：map 优先，回退到 battlefield_state，最后回退到 battleState 自身
const battleMapName = computed(() => {
  return battleState.value?.map?.name || battleState.value?.map_name || '战场'
})
const battlefieldState = computed(() => {
  return battleState.value?.map || battleState.value?.battlefield_state || {}
})
const cells = computed(() => {
  // map.cells 可能是数组或 JSON 字符串
  const raw = battlefieldState.value?.cells
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') { try { return JSON.parse(raw) } catch(e) {} }
  return []
})
const allUnits = computed(() => battleState.value?.units
  ? (Array.isArray(battleState.value.units)
    ? battleState.value.units
    : Object.values(battleState.value.units))
  : []
)
const gridWidth = computed(() => {
  // Phase 30-Fix: 同时检查 map.width 和 map 数组范围
  const w = battlefieldState.value?.width
  if (w && w > 0) return w
  // 自动从 cells 数组推算宽度
  const cs = cells.value
  if (cs.length > 0) {
    const maxQ = Math.max(...cs.map(c => c.q ?? 0))
    return maxQ + 1
  }
  console.warn('[NewBattleView] 后端未提供有效战场宽度，等待数据加载...')
  return 0
})
const gridHeight = computed(() => {
  const h = battlefieldState.value?.height
  if (h && h > 0) return h
  const cs = cells.value
  if (cs.length > 0) {
    const maxR = Math.max(...cs.map(c => c.r ?? 0))
    return maxR + 1
  }
  console.warn('[NewBattleView] 后端未提供有效战场高度，等待数据加载...')
  return 0
})
const battlefieldSize = computed(() => {
  if (!gridWidth.value || !gridHeight.value) return '加载中...'
  return `${gridWidth.value}×${gridHeight.value}`
})

// Phase 30-Fix: gridData 从真实战场 map 数据注水，移除死数据降级
const gridData = computed(() => {
  const raw = cells.value
  if (!gridWidth.value || !gridHeight.value) {
    // 仍未获取到有效战场数据，尝试从已部署单位坐标推算最小尺寸，
    // 避免单位被画在 1×1 视口外导致"完全看不见"。
    const unitQs = allUnits.value.filter(u => u.q !== undefined).map(u => u.q)
    const unitRs = allUnits.value.filter(u => u.r !== undefined).map(u => u.r)
    const minW = unitQs.length > 0 ? Math.max(...unitQs) + 1 : 1
    const minH = unitRs.length > 0 ? Math.max(...unitRs) + 1 : 1
    return {
      width: minW,
      height: minH,
      cells: [],
      topologyParam: { spacingH: 1.0, spacingV: 1.0, offsetFactor: 0.0 }
    }
  }
  if (!raw || raw.length === 0) {
    console.warn('[NewBattleView] gridData 未获取到有效 cells，等待后端 push')
  }
  return {
    width: gridWidth.value,
    height: gridHeight.value,
    cells: raw.map(c => ({
      q: c.q,
      r: c.r,
      terrain: typeof c.terrain === 'object' ? c.terrain.terrain_id : c.terrain
    })),
    topologyParam: { spacingH: 1.0, spacingV: 1.0, offsetFactor: 0.0 }
  }
})

// 战场部署过场（画在引擎 Canvas 上，与 iso 地形像素级重合）
const {
  deploying: deployAnimOn,
  deployGhost: deployGhostOn,
  drawDeploy: drawDeployAnim,
  startDeploy: startDeployAnim,
  finishDeploy: finishDeployAnim,
  replayDeploy: replayDeployAnim,
  bindAutoStart: bindDeployAutoStart,
} = useBattleDeploy(gridData)
bindDeployAutoStart(hexGrid)

// Phase 29-ParitySync: isoConfig — 与编辑器严格对齐（网格形状不再经侧边滑块调整，回退 ISO_DEFAULTS）
const isoConfig = computed(() => ({ ...ISO_DEFAULTS }))

// 地形外框：有自定义 SVG 时直接用其轮廓；否则 dominator 实时调 4 条轴边长度（非 dominator 用默认形状）
const framePoints = computed(() => {
  if (mapViewSettings.frameSvgPoints) return mapViewSettings.frameSvgPoints
  return buildFramePoints({
    top: mapViewSettings.frameTopLen,
    bottom: mapViewSettings.frameBottomLen,
    left: mapViewSettings.frameLeftLen,
    right: mapViewSettings.frameRightLen,
  })
})
// 外框 viewBox：自定义 SVG 用其自身 viewBox，否则用默认 HEX_FRAME_VIEWBOX
const frameViewBox = computed(() =>
  mapViewSettings.frameSvgPoints && mapViewSettings.frameSvgW
    ? { w: mapViewSettings.frameSvgW, h: mapViewSettings.frameSvgH }
    : HEX_FRAME_VIEWBOX
)

// 稳健 HP 兜底：对 0 / undefined / null / NaN 都回退（后端部署池单位历史上无 hp 字段，曾被误判阵亡标灰）
function safeHp(u) {
  const h = Number(u?.hp)
  if (h > 0) return h
  const ch = Number(u?.currentStats?.hp)
  if (ch > 0) return ch
  return 100
}
async function loadDeployPool() {
  try {
      // 优先尝试后端部署池 API
  try {
    const poolRes = await combatAPI.getDeployPool(route.params.id)
    if (poolRes.data.units && poolRes.data.units.length > 0) {
      deployPool.value = poolRes.data.units.map(u => ({ ...u, mobility: u.mobility ?? resolveUnitMobility(u), hp: safeHp(u), maxHp: safeHp(u) }))
      console.log('[loadDeployPool] 后端部署池返回棋子数:', deployPool.value.length)
      return
    }
  } catch (e) {
    console.warn('[loadDeployPool] 部署池API不可用，回退到 hangar API:', e.message || e)
  }

  // Fallback:
  const res = await hangarAPI.getUnits()
    const allUnits = res.data?.units || res.data || []
    // Filter by units selected in preparation room
    try {
      const selectedIds = JSON.parse(localStorage.getItem('selectedUnitIds') || '[]')
      if (selectedIds.length > 0) {
        deployPool.value = allUnits.filter(u => selectedIds.includes(u.id)).map(u => ({ ...u, mobility: u.mobility ?? resolveUnitMobility(u), hp: safeHp(u), maxHp: safeHp(u) }))
      } else {
        deployPool.value = allUnits.map(u => ({ ...u, mobility: u.mobility ?? resolveUnitMobility(u), hp: safeHp(u), maxHp: safeHp(u) }))
      }
    } catch {
      deployPool.value = allUnits
    }
  } catch (e) {
    console.error('[loadDeployPool] API失败，使用默认数据:', e.message || e)
    deployPool.value = [
      { id: 1, name: '先驱者-7', type: '突击型', attack: 85, defense: 70, mobility: 60, hp: 100, shield: 50, range: 1, faction: 'earth', skills: [{name:'冲锋'}, {name:'重击'}] },
      { id: 2, name: '壁垒-3', type: '防御型', attack: 45, defense: 95, mobility: 30, hp: 100, shield: 80, range: 1, faction: 'earth' },
      { id: 3, name: '幽灵-9', type: '侦察型', attack: 55, defense: 40, mobility: 95, hp: 100, shield: 30, range: 2, faction: 'earth', skills: [{name:'隐匿'}] },
      { id: 4, name: '毁灭者-X', type: '重装型', attack: 80, defense: 60, mobility: 40, hp: 100, shield: 70, range: 2, faction: 'maxion', skills: [{name:'火力覆盖'}] },
      { id: 5, name: '猎手-2', type: '突击型', attack: 75, defense: 50, mobility: 70, hp: 100, shield: 40, range: 1, faction: 'maxion' },
      { id: 6, name: '哨兵-A', type: '侦察型', attack: 40, defense: 55, mobility: 80, hp: 100, shield: 35, range: 2, faction: 'neutral' },
    ]
  }
}

const factionGroups = computed(() => {
  // 方案A 战术化：按「战术角色 role」(attack/defense/ambush) 分组，不再按固有阵营 faction 分组。
  // 这样来自其他界面部署、但同属一个战术角色的友军单位会归到同一组，避免「看不到友军」。
  const ROLE_KEYS = ['attack', 'defense', 'ambush']
  const groups = {}
  ROLE_KEYS.forEach(r => { groups[r] = [] })
  // 已部署单位
  allUnits.value.forEach(u => {
    const r = u.role || getFactionRole(u.faction) || 'unknown'
    if (!groups[r]) groups[r] = []
    groups[r].push(u)
  })
  // 部署期：把部署池中尚未下场的单位也并入对应战术组，保证列表完整
  if (isDeployPhase.value) {
    deployPool.value.forEach(u => {
      const r = u.role || getFactionRole(u.faction) || 'unknown'
      if (!groups[r]) groups[r] = []
      const exists = groups[r].some(existing => existing.id === u.id)
      if (!exists) groups[r].push(u)
    })
  }
  return Object.entries(groups)
    .filter(([key]) => ROLE_KEYS.includes(key)) // 仅展示合法战术角色组
    .map(([key, units]) => ({
      key,
      role: key,
      label: getRoleLabel(key),                  // 攻击方 / 防守方 / 奇袭方（文字，避免固有阵营 Logo 404）
      color: getRoleColor(key),
      units,
      order: ['attack', 'defense', 'ambush'].indexOf(key),
    }))
    .sort((a, b) => a.order - b.order)
})

const usedTerrains = computed(() => {
  const found = {}
  cells.value.forEach(c => {
    const t = c.terrain || 'void'
    if (!found[t]) found[t] = getTerrainDef(t)
  })
  return found
})

// ===== Hex Math（包装函数，自动注入当前间距参数）=====
function hexToPixel(q, r) {
  // 尖顶 Pointy-Top Even-R Offset 中心公式（含间距缩放），映射为 { x, y }
  const { flatX, flatY } = pointyTopCenter(q, r, HEX_RADIUS, spacingH, spacingV)
  return { x: flatX, y: flatY }
}

function pixelToHex(px, py) {
  return pointyTopToHex(px, py, HEX_RADIUS, spacingH, spacingV)
}

// getHexNeighbors 仍从 hexUtils 导入；drawHexPath 已从 hexUtils 迁至 hexDraw.js（阶段 1 · §3.1g / §3.4e）

function hexToRGBA(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

function colToLetter(q) {
  let result = '', n = q
  while (n >= 0) { result = String.fromCharCode(65 + (n % 26)) + result; n = Math.floor(n / 26) - 1 }
  return result
}

function formatCoord(q, r) { return `${colToLetter(q)}${r + 1}` }

// ===== Action Log =====
/** 日志条目自增 id（展开态用它做键，避免新日志插入时展开到别的行）。
 *  必须声明在 addLog 之前：addLog 是函数声明（会提升），若 _logSeq 仍在 TDZ 就会被踩。 */
let _logSeq = 0
function addLog(type, message, detail) {
  const now = new Date()
  const time = now.toTimeString().slice(0, 8)
  // M14 S4-5：每条带稳定 _id（展开态按 id 记，不会因新日志插入而错位）+ 可选详情
  const entry = { _id: ++_logSeq, type, message, time }
  if (detail && typeof detail === 'object') entry.detail = detail
  sidebarActionLog.value.unshift(entry)
  if (sidebarActionLog.value.length > 200) sidebarActionLog.value.pop()
  // 自动滚到顶部（最新记录在上）：由下方 watch 监听 sidebarActionLog 处理
}

// 行动记录自动滚动到顶部（最新在上）
watch(sidebarActionLog, () => {
  nextTick(() => {
    if (logContainer.value) logContainer.value.scrollTop = 0
  })
}, { deep: true })

// Phase 29-P0: ctx 已由 HexGridCanvasEngine 应用完整 CTM (translate→scale→ISO shear)
// 引擎已负责：地形填充、坐标标签、悬停高亮 → drawFn 只绘制战斗专用叠加层
function drawBattleScene(ctx, opts) {
  const isInViewport = opts?.isInViewport
  // Cell lookup
  const cellMap = {}
  cells.value.forEach(c => { cellMap[`${c.q},${c.r}`] = c })

  // Unit lookup
  const unitMap = {}
  allUnits.value.forEach(u => {
    if (u.q !== undefined) unitMap[`${u.q},${u.r}`] = u
  })

  // Movement range preview -- BFS with terrain cost on offset hex grid
  // M14 S4-4 双色移动环：
  //   青蓝 = 可移动（走到这里还有余力继续走）
  //   琥珀虚线 = 已耗尽（走到这里正好用完整轮移动点，无法再前进 —— 与残留格区分开）
  //   若该单位 MOVE 行动点已用完 → 不再画范围环（下方 drawMoveRange 直接跳过），
  //   避免"环还在但点了必失败"的误导。
  const moveRangeHexes = new Set()
  const moveExhaustHexes = new Set()
  if (actionMode.value === 'move' && selectedUnit.value && unitMoveApLeft.value > 0) {
    const su = selectedUnit.value
    // 移动力即移动值预算（移动点）：普通地形 1 点/格，特殊地形更多（与后端 tsFindPath 对齐）。
    // 优先取 moveRange（机体+载具+背包合计），回退 mobility（仅机体），最后兜底 3。不再 /10。
    const rawMob = su.moveRange || su.mobility || su['机动'] || 3
    // 体型机动补偿 Buff：被更大机体攻击后下回合移动 +N（与后端 /move 对齐）
    const buffMob = (su.mobility_buff && su.mobility_buff_turns > 0) ? (su.mobility_buff || 0) : 0
    const movePoints = Math.max(1, Math.round(Number(rawMob) + Number(buffMob)))
    const startKey = `${su.q},${su.r}`
    const visited = new Set([startKey])
    const queue = [{ q: su.q, r: su.r, cost: 0 }]
    while (queue.length > 0) {
      const cur = queue.shift()
      for (const n of getHexNeighbors(cur.q, cur.r)) {
        const nKey = `${n.q},${n.r}`
        if (visited.has(nKey)) continue
        if (n.q < 0 || n.q >= gridWidth.value || n.r < 0 || n.r >= gridHeight.value) continue
        const cell = cellMap[nKey]
        const terrain = getTerrainDef(cell?.terrain || 'void')
        const stepCost = terrain.cost || 1
        const newCost = cur.cost + stepCost
        if (newCost <= movePoints) {
          visited.add(nKey)
          queue.push({ q: n.q, r: n.r, cost: newCost })
          if (!unitMap[nKey]) {
            moveRangeHexes.add(nKey)
            if (newCost >= movePoints) moveExhaustHexes.add(nKey)
          }
        }
      }
    }
  }

  // RoyRoy deployable hexes
  const royroyHexes = new Set()
  if (royroyDeployMode.value && selectedUnit.value) {
    const su = selectedUnit.value
    const neighbors = getHexNeighbors(su.q, su.r)
    neighbors.forEach(n => {
      const nKey = `${n.q},${n.r}`
      if (n.q >= 0 && n.q < gridWidth.value && n.r >= 0 && n.r < gridHeight.value) {
        const cell = cellMap[nKey]
        const terrain = getTerrainDef(cell?.terrain || 'void')
        if (terrain.cost < 99 && !unitMap[nKey]) {
          royroyHexes.add(nKey)
        }
      }
    })
  }

  // 火力覆盖：悬停即预览，未悬停时保留已选落点预览；同一真实配置对象提交内核。
  if (coverageActive.value) {
    const hover = opts?.hoverHex
    const nextHover = hover && hover.q >= 0 && hover.q < gridWidth.value && hover.r >= 0 && hover.r < gridHeight.value
      ? { q: hover.q, r: hover.r } : null
    if ((coverageHover.value?.q !== nextHover?.q) || (coverageHover.value?.r !== nextHover?.r)) {
      coverageHover.value = nextHover
    }
  }

  // Skill/Tactical range preview
  const skillRangeHexes = new Set()
  const validTargets = new Set()
  // ★ S1 第二波（第一类）：预计命中范围（形状命中格）高亮集合，由内核 enumerateSkillHitCells 逐格填充
  const aoeRangeHexes = new Set()
  const coverageOrigin = coverageHover.value || coverageTarget.value
  if (coverageActive.value && coverageOrigin && coverageSkill.value) {
    try {
      const hit = enumerateSkillHitCells(coverageOrigin, coverageSkill.value, null, 0,
        { width: gridWidth.value, height: gridHeight.value })
      ;(hit?.cells || []).forEach(c => aoeRangeHexes.add(`${c.q},${c.r}`))
    } catch (_) { /* 预览失败不阻断战场绘制 */ }
  }
  if (actionMode.value === 'tactical' && selectedUnit.value && !royroyDeployMode.value) {
    const su = selectedUnit.value
    const range = getSkillRange(selectedAttackSkill.value)
    // 审计报告 #4 修复：范围预览需排除最小施放距离(min_range)内的格
    const rangeMin = getSkillRangeMin(selectedAttackSkill.value)
    // ★ Phase 30-HexTruth：射程范围枚举直接复用 getHexesInRange（与 hexDistance 同源），
    // 不再手写 BFS 步进（避免邻居顺序偏离立方体距离）。再过滤 rangeMin 与地图边界。
    const within = getHexesInRange(su.q, su.r, range).filter(h => {
      if (h.q < 0 || h.q >= gridWidth.value || h.r < 0 || h.r >= gridHeight.value) return false
      const d = hexDistance(su.q, su.r, h.q, h.r)
      return d <= range && d >= rangeMin
    })
    within.forEach(h => skillRangeHexes.add(`${h.q},${h.r}`))
    // ★ 第二波（第一类）：预计命中范围（形状命中格）预览 —— 与后端结算共用内核同一套算法，
    // 前端不重写六角数学、不复制形状偏移表（形状转换统一由内核完成）。
    // 准入三分：
    //   ① 以主目标为原点的范围技能，本波不预览（待已选目标点变量接入）；
    //      绝不用施法者坐标冒充主目标，避免预览与结算错位。
    //   ② 以施法者为原点的圆形范围：与方向无关，未选方向也预览（方向按空值传给内核）。
    //   ③ 方向型：仅已选显式方向（1-6）时调用内核；该方向无落库形状时返回空格集 → 不画，
    //      不报错、不兜底补位，也不提前跳过调用，保证前端调用路径与验证网一致。
    // 内核不可用时格集保持为空，绝不白屏、绝不中断渲染。
    const shapeSkill = selectedAttackSkill.value
    // ① 以主目标为原点：本波选技能阶段无「已选目标点」坐标，一律不画
    const needsTargetOrigin = !!(shapeSkill && (shapeSkill.aoe_origin === 'target' || shapeSkill.aoe?.origin === 'target'))
    // ② 圆形范围：半径 / 扩散大于 0，或以靶心模式声明，且无六向形状数据
    const isRadiusShape = !!(shapeSkill && (
      shapeSkill.aoe_mode === 'aoe' ||
      Number(shapeSkill.aoe?.radius) > 0 ||
      Number(shapeSkill.aoe?.spread) > 0 ||
      Number(shapeSkill.aoe_radius) > 0 ||
      Number(shapeSkill.aoe_spread) > 0
    ) && !(shapeSkill.map_cannon?.directions && Object.keys(shapeSkill.map_cannon.directions).length)
      && !(shapeSkill.range?.mcShapes && Object.keys(shapeSkill.range.mcShapes).length))
    // ③ 方向值一律 1-6 原值或空值，绝不 -1、绝不 0-5
    const dirForKernel = Number.isInteger(selectedAoeDir.value) && selectedAoeDir.value >= 1 && selectedAoeDir.value <= 6 ? selectedAoeDir.value : null
    if (shapeSkill && !needsTargetOrigin && (
      isRadiusShape ||
      (Number.isInteger(selectedAoeDir.value) && selectedAoeDir.value >= 1 && selectedAoeDir.value <= 6)
    )) {
      try {
        if (typeof enumerateSkillHitCells !== 'function') throw new Error('内核形状查询不可用')
        // 原点一律取施法者（本波不预览以主目标为原点的技能，故不会错位）
        const hit = enumerateSkillHitCells(
          { q: su.q, r: su.r },
          shapeSkill,
          dirForKernel,
          0,
          { width: gridWidth.value, height: gridHeight.value },
        )
        const hitCells = (hit && hit.cells) || []
        hitCells.forEach(c => aoeRangeHexes.add(`${c.q},${c.r}`))
      } catch (e) {
        // 内核不可用 / 形状解析异常：格集保持为空，绝不白屏、绝不中断渲染
      }
    }
    // Highlight valid targets (enemy units in range)
    validTargets.clear()
    allUnits.value.forEach(u => {
      if (u.q === undefined || u.id === su.id) return
      // Check if target is in range
      const tKey = `${u.q},${u.r}`
      if (skillRangeHexes.has(tKey)) {
        // For normal attack or non-ally targeting skills
        const skill = selectedAttackSkill.value
        if (!skill || skill.targetType === 'enemy' || !skill.targetType) {
          // Check same faction (don't attack allies with normal attack)
          if (!skill && u.faction === su.faction) return
          if (skill && skill.targetType === 'ally' && u.faction !== su.faction) return
          if (skill && skill.targetType === 'enemy' && u.faction === su.faction) return
          validTargets.add(tKey)
        }
      }
    })
  }

  // Phase 29-P0: 战斗专用叠加层 — 引擎已负责地形/坐标/悬停，drawFn只绘制高亮&单位
  for (let r = 0; r < gridHeight.value; r++) {
    for (let q = 0; q < gridWidth.value; q++) {
      // 视口裁剪：跳过不可见的格子
      if (isInViewport && !isInViewport(q, r)) continue

      const { flatX, flatY } = pointyTopCenter(q, r, HEX_RADIUS, spacingH.value, spacingV.value)
      const cx = flatX
      const cy = flatY
      const hexKey = `${q},${r}`

      // Move range highlight（M14 S4-4：双色 —— 可移动 vs 移动力耗尽）
      if (moveRangeHexes.has(hexKey)) {
        const exhausted = moveExhaustHexes.has(hexKey)
        // 青蓝 = 可继续移动；琥珀 = 走到这里正好耗尽本轮移动点
        ctx.fillStyle = exhausted ? 'rgba(255,176,0,0.18)' : 'rgba(0,180,220,0.16)'
        drawHexPath(ctx, cx, cy)
        ctx.fill()
        ctx.strokeStyle = exhausted ? 'rgba(255,176,0,0.75)' : 'rgba(0,180,220,0.45)'
        ctx.lineWidth = exhausted ? 2.5 : 2
        if (exhausted) ctx.setLineDash([5, 3])
        drawHexPath(ctx, cx, cy)
        ctx.stroke()
        if (exhausted) ctx.setLineDash([])
      }

      // M14 S4-3：敌方威胁范围（绛红 + 斜线/点线 —— 与移动环的青蓝/琥珀在形状上也不同）
      // 移动模式下按 threatLayerAlpha 压到 0.45，让移动环当主角；但绝不隐藏。
      const threatEntry = threatMap.value?.cells?.get(hexKey)
      if (threatEntry && threatEntry.count > 0) {
        paintThreatCell(ctx, { cx, cy, count: threatEntry.count, radius: HEX_RADIUS, alpha: threatLayerAlpha.value })
      }

      // 技能射程 / 预览高亮（M10 对比度提升）
      // 旧值：与黄色地形外框(stroke rgba(255,176,0,0.9))同色的 rgba(255,176,0,0.08) 填充 /
      //       rgba(255,176,0,0.3) 描边、线宽 1.5 —— 太淡且同色，无法逐格清点。
      // 新值：改用冷蓝色系与黄色外框区分；填充 0.24；深色衬底描边 0.9/4px +
      //       亮色主描边 0.95/2px，保证任意地形底色上边缘均可逐格清点。
      // 仅调整绘制参数：不改范围数学、不改 getSkillRange / getSkillRangeMin 委托逻辑；
      // 半透明填充且绘制在单位之前，不遮挡 HP 数字与阶段轨道。
      if (skillRangeHexes && skillRangeHexes.has(hexKey)) {
        const isTarget = validTargets && validTargets.has(hexKey)
        if (isTarget) {
          // 有效目标格 → 红色高亮 + 十字准星（描边 0.6→0.92、填充 0.2→0.28）
          ctx.fillStyle = 'rgba(255,77,77,0.28)'
          drawHexPath(ctx, cx, cy)
          ctx.fill()
          ctx.strokeStyle = 'rgba(255,100,100,0.92)'
          ctx.lineWidth = 2.5
          drawHexPath(ctx, cx, cy)
          ctx.stroke()
          ctx.fillStyle = 'rgba(255,220,220,0.95)'
          ctx.font = '14px sans-serif'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText('⊕', cx, cy)
        } else {
          // 射程格（非目标）→ 冷蓝填充 + 双层描边，与黄色地形外框明显区分
          ctx.fillStyle = 'rgba(56,132,255,0.24)'
          drawHexPath(ctx, cx, cy)
          ctx.fill()
          // 深色衬底：浅色/高亮地形上仍能看清边界
          ctx.strokeStyle = 'rgba(3,10,26,0.9)'
          ctx.lineWidth = 4
          drawHexPath(ctx, cx, cy)
          ctx.stroke()
          // 亮色主线：与黄色外框 / 青色移动范围 / 红色目标格均可区分
          ctx.strokeStyle = 'rgba(130,200,255,0.95)'
          ctx.lineWidth = 2
          drawHexPath(ctx, cx, cy)
          ctx.stroke()
        }
      }

      // ★ S1 第二波（第一类）：预计命中范围（形状命中格）叠加层，画在射程圈高亮之后、单位之前。
      // 亮紫系与冷蓝射程圈 / 红色目标格 / 青色移动范围 / 暗紫 RoyRoy 部署格明显区分；
      // 半透明填充 + 深色衬底描边 + 亮色主线双层描边（参考 M10 对比度写法），
      // 保证任意地形底色上可逐格清点，且不遮挡 HP 数字与阶段轨道。
      // 火力覆盖落点预览复用同一 aoeRangeHexes 绘制层（不写范围数字）。
      // 仅 aoeRangeHexes.size > 0 时生效（由内核 enumerateSkillHitCells 逐格填充）。
      if (aoeRangeHexes.size > 0 && aoeRangeHexes.has(hexKey)) {
        ctx.fillStyle = 'rgba(186,85,255,0.30)'
        drawHexPath(ctx, cx, cy)
        ctx.fill()
        // 深色衬底：浅色/高亮地形上仍能看清边界
        ctx.strokeStyle = 'rgba(3,10,26,0.9)'
        ctx.lineWidth = 4
        drawHexPath(ctx, cx, cy)
        ctx.stroke()
        // 亮色主线：亮紫，与冷蓝 / 红 / 青 / 暗紫均可区分
        ctx.strokeStyle = 'rgba(226,170,255,0.95)'
        ctx.lineWidth = 2.5
        drawHexPath(ctx, cx, cy)
        ctx.stroke()
      }

      // RoyRoy deploy highlight
      if (royroyHexes && royroyHexes.has(hexKey)) {
        ctx.fillStyle = 'rgba(156,39,176,0.2)'
        drawHexPath(ctx, cx, cy)
        ctx.fill()
        ctx.strokeStyle = 'rgba(156,39,176,0.6)'
        ctx.lineWidth = 2.5
        ctx.setLineDash([4, 3])
        drawHexPath(ctx, cx, cy)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = 'rgba(206,147,216,0.9)'
        ctx.font = '14px sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText('◇', cx, cy)
      }
    }
  }

  // ================================================================
  //  Draw units — Billboard 2D 垂直站立渲染 (Phase 2)
  //  按 screenY Z-order 排序，逃逸 ISO 矩阵以保持 1:1 正常比例
  // ================================================================

  // 从 HexGridCanvas 暴露的 API 获取变换参数
  const iso = hexGrid.value?.ISO || ISO_DEFAULTS
  const s = hexGrid.value?.scale || 1
  const ox = hexGrid.value?.offsetX || 0
  const oy = hexGrid.value?.offsetY || 0

  // 预计算各 unit 的屏幕 Y，用于 Z-order 排序
  // Phase 3: 使用 getUnitDrawFlat 获取考虑 lerp 插值的实时坐标
  const unitsWithScreenY = allUnits.value
    .filter(u => u.q !== undefined)
    .map(u => {
      const { flatX, flatY } = getUnitDrawFlat(u)
      const screenY = oy + s * (iso.scaleY * flatX + iso.shearY * flatY)
      return { unit: u, flatX, flatY, screenY }
    })
    .sort((a, b) => a.screenY - b.screenY)  // Y小(靠后)先绘 → Y大(靠前)覆盖

  if (unitsWithScreenY.length > 0) {
    const first = unitsWithScreenY[0]
    const fx = ox + s * (iso.scaleX * first.flatX + iso.shearX * first.flatY)
    const fy = oy + s * (iso.shearY * first.flatX + iso.scaleY * first.flatY)
    console.log('[drawBattleScene] units=', unitsWithScreenY.length, 'first unit q/r=', first.unit.q, first.unit.r, 'screenXY=', Math.round(fx), Math.round(fy))
  }

  unitsWithScreenY.forEach(({ unit, flatX, flatY }) => {
    if (unit.q === undefined) return
    // 幽灵清理：血条归零或显式 dead 的单位直接从战场消失，不绘制机体与血条
    if (isUnitDead(unit)) return

    // ===== 模块1：物理迷雾（Fog of War Masking）=====
    // 敌方隐匿单位：绝不在 Canvas 上绘制其机体模型与血条，确保绝对隐形。
    // （后端暴露字段为 unit.stealth；ownerId/faction 判定的「我方单位」仍可见自己的隐匿单位）
    const isStealth = unit.stealth === true
    const myId = userStore.user?.id || user.value?.id
    const myFactionResolved = myFaction.value
    // 方案A：友军判定基于「战术角色 role」而非固有 faction。
    // myRole = 当前玩家固有 faction 经 factionRoles 翻译出的战术角色；与 unit.role 比对，
    // 这样其他界面部署但同角色的友军（即使 faction 不同）也能正确解盲、不被迷雾截断。
    const myRole = getFactionRole(myFactionResolved)
    const unitRole = unit.role || getFactionRole(unit.faction)
    const isMyUnit = unit.ownerId === myId || (myRole && unitRole === myRole)
    // 上帝视角豁免（2026-07-30）：房主(isHost)或 DOMINATOR/REFEREE 管理员可见全部 stealth 单位
    const isGod = !!(
      (battleState.value?.hostId && myId && String(battleState.value.hostId) === String(myId)) ||
      ['dominator', 'referee'].includes((user.value?.role || '').toString().toLowerCase())
    )
    if (isStealth && !isMyUnit && !isGod) return
    const isConcealed = isStealth && !isGod

    // 阵营主色与选中态（供下方矢量降级圆标 / 选中环使用）
    const fc = getFactionColor(unit.faction)
    const isSelected = selectedUnit.value?.id === unit.id || selectedDeployUnit.value?.id === unit.id

    // === Step A: 计算屏幕空间锚点 (unit 脚底中心) ===
    const screenX = ox + s * (iso.scaleX * flatX + iso.shearX * flatY)
    const screenY = oy + s * (iso.shearY * flatX + iso.scaleY * flatY)

    // === Step B: 逃逸 ISO 矩阵 ===
    ctx.save()

    // === Step C: 重置为单位矩阵，定位到屏幕像素 ===
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.translate(screenX, screenY)
    ctx.scale(s, s)  // 只缩放，不倾斜
    // 像素风锐化：禁用平滑插值，确保 S/M/L/XL 放大单位保持硬朗边缘（含浏览器前缀兜底）
    ctx.imageSmoothingEnabled = false
    ctx.webkitImageSmoothingEnabled = false
    ctx.mozImageSmoothingEnabled = false

    // === Step C2: 脚底投影（与战场格同形的尖顶六边形，经同一 ISO/CTM 后为倾斜式样；沿中心向外径向虚化） ===
    const _tid = (cellMap[`${unit.q},${unit.r}`]?.terrain) || 'void'
    const _colH = (UNIVERSAL_TERRAIN_MAP[_tid]?.height) || 0
    const _projA = (extrudeEnabled.value && _colH > 0) ? 0.34 : 0.16
    // 与底层战场格同形（尖顶正六边形，半径 HEX_RADIUS，受同一 ISO/CTM 变换而呈倾斜六边形）
    ctx.beginPath()
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 2
      const px = HEX_RADIUS * Math.cos(a), py = HEX_RADIUS * Math.sin(a)
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py)
    }
    ctx.closePath()
    // 径向渐变：中心最深，沿中心向外至六边形边缘渐隐为透明
    const _grad = ctx.createRadialGradient(0, 0, 0, 0, 0, HEX_RADIUS)
    _grad.addColorStop(0, `rgba(0,0,0,${_projA})`)
    _grad.addColorStop(0.6, `rgba(0,0,0,${_projA * 0.5})`)
    _grad.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = _grad
    ctx.fill()

    // === Step D: 查询切图纹理 ===
    const visual = getUnitVisual(unit)
    // unitCode 净化：只允许英文/数字/下划线/连字符，避免中文 type（如"突击型"）泄漏进 /assets/sprites/units/ 路径
    const rawCode = unit.unitCode || unit.sprite_key || unit.type || String(unit.id)
    const unitCode = /^[a-zA-Z0-9_-]+$/.test(rawCode) ? rawCode : 'DEFAULT'
    const fallbackCode = 'DEFAULT'

    // === Phase 30-Cover: 七视图棋子优先渲染（不全则回退圆标+字母） ===
    const sizeScale = sizeRenderScale(unit.size)
    const _sevenImg = resolveSevenView(unit.viewUrls || unit.view_urls, visual.direction)
    const _hasSeven = !!(_sevenImg && _sevenImg.complete && _sevenImg.naturalWidth > 0 && !isConcealed)
    if (_hasSeven) {
      const iw = _sevenImg.naturalWidth, ih = _sevenImg.naturalHeight
      // 体型工坊：每档尺寸锁定固定基础盒子（×1.6 放大），消除原图比例窜改体型层级
      const box = sizeSevenBox(unit.size)
      const maxW = box.w, maxH = box.h
      const aspect = iw / ih
      let dw, dh
      if (aspect > maxW / maxH) { dw = maxW; dh = dw / aspect } else { dh = maxH; dw = dh * aspect }
      // 盒子整体放大 60%（图片等比放大，保持原有盒子↔图片缩放比例）
      const BOX_ENLARGE = 1.6
      dw *= BOX_ENLARGE; dh *= BOX_ENLARGE
      // 锚定：默认把真实脚底(底部不透明行)钉在地面(FOOT_GAP=0)，作为非飞行单位标准。
      // 飞行单位保留原高度（盒子底边钉在地面，脚底随透明留白自然悬浮）。
      const FOOT_GAP = 0
      let topY = -dh
      const footY = _sevenImg._footY
      const isFlying = unit.flying === true || unit.flying === 'true' || unit.type === 'air'
      if (!isFlying && typeof footY === 'number' && footY >= 0 && footY < ih) {
        const pad = ih - footY // 脚底到画布底的透明留白（源像素）
        const bottomY = -FOOT_GAP + (pad / ih) * dh
        topY = bottomY - dh
      }
      ctx.drawImage(_sevenImg, -dw / 2, topY, dw, dh)
    }

    const sprite = !isConcealed
      ? unitSpriteResolver.getTexture(unitCode, visual.direction, visual.actionState, fallbackCode)
      : null

    const hasSprite = sprite && sprite.image.complete && sprite.image.naturalWidth > 0

    if (!_hasSeven && hasSprite && !isConcealed) {
      // ---- 2D 棋子以 1:1 正常比例绘制 (不受 ISO 压扁) ----
      ctx.drawImage(
        sprite.image,
        sprite.sx, sprite.sy, sprite.sw, sprite.sh,
        -sprite.anchorX * sizeScale, -sprite.anchorY * sizeScale,
        sprite.renderW * sizeScale, sprite.renderH * sizeScale
      )
    } else if (!_hasSeven && !isConcealed) {
      // ================================================================
      //  Phase 28-D: 三层视觉降级金字塔 — Layer 1 / 2 / 3
      // ================================================================
      // 获取朝向: 优先使用后端 unit.direction，其次用前端视觉状态
      const facingDir = (unit.direction !== undefined) ? unit.direction : visual.direction
      const rotAngle = (facingDir >= 1 && facingDir <= 6)
        ? (facingDir - 1) * 60 * Math.PI / 180  // 60° 倍数旋转
        : 0

      // Layer 2: 阵营 Logo 旋转底座 + 半透明首字母
      const factionLogo = getFactionLogoImage(unit.faction)
      if (factionLogo) {
        const logoSize = HEX_RADIUS * 0.85
        const halfLogo = logoSize / 2
        // ⚠️ 旋转 scope: 保存在独立 save/restore 内，确保 UI 元素不跟着旋转
        ctx.save()
        ctx.rotate(rotAngle)
        // 阵营 Logo 底图（置于六角格中心，随方向旋转）
        ctx.drawImage(factionLogo, -halfLogo, -halfLogo, logoSize, logoSize)
        // 半透明叠加首字母（旋转后仍居 Logo 中心）
        const letter = (unit.name || 'U')[0]
        ctx.fillStyle = hexToRGBA('#ffffff', 0.9)
        ctx.font = 'bold 13px monospace'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(letter, 0, -1)
        // 阴影描边提升可读性
        ctx.strokeStyle = hexToRGBA('#000000', 0.6)
        ctx.lineWidth = 2.5
        ctx.strokeText(letter, 0, -1)
        ctx.restore()  // ← 恢复旋转，后续 HP/选中环绝对正立
      } else {
        // Layer 3: 绝对死锁防御 — 纯矢量圆形 + 首字母（不旋转）
        const r = HEX_RADIUS * 0.4 * sizeScale
        ctx.beginPath()
        ctx.arc(0, 0, r, 0, Math.PI * 2)
        ctx.fillStyle = hexToRGBA(fc, 0.45)
        ctx.fill()
        ctx.strokeStyle = isSelected ? '#ffffff' : fc
        ctx.lineWidth = isSelected ? 3.5 : 2.5
        ctx.stroke()

        const letter = (unit.name || 'U')[0]
        ctx.fillStyle = fc
        ctx.font = 'bold 16px monospace'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(letter, 0, 0)
      }
    } else if (!_hasSeven) {
      // ---- 隐蔽状态: 低透明度圆形 + 首字母 ----
      const r = HEX_RADIUS * 0.4
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, Math.PI * 2)
      ctx.fillStyle = hexToRGBA(fc, 0.15)
      ctx.fill()
      ctx.strokeStyle = isSelected ? hexToRGBA('#ffffff', 0.5) : hexToRGBA(fc, 0.3)
      ctx.lineWidth = isSelected ? 3.5 : 2.5
      if (!isSelected) ctx.setLineDash([3, 4])
      ctx.stroke()
      ctx.setLineDash([])

      const letter = (unit.name || 'U')[0]
      ctx.fillStyle = hexToRGBA(fc, 0.6)
      ctx.font = 'bold 16px monospace'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(letter, 0, 0)
    }

    // ⚠️ 以下 UI 元素在 ctx.restore() 旋转恢复后绘制，绝对正立 (0°)
    // Selection ring
    if (isSelected) {
      ctx.beginPath()
      ctx.arc(0, 0, HEX_RADIUS * 0.5, 0, Math.PI * 2)
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.setLineDash([4, 3])
      ctx.stroke()
      ctx.setLineDash([])
    }

    // Concealment indicator
    if (isConcealed) {
      ctx.beginPath()
      ctx.arc(0, -HEX_RADIUS * 0.33, 2.5, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(0,180,220,0.7)'
      ctx.fill()
    }

    // HP bar (在 billboard 空间内绘制，保证不变形、不旋转)
    const _maxHp = unit.maxHp || unit.hp || 100
    const hpPct = Math.max(0, Math.min(1, (unit.hp || 0) / _maxHp))
    const barW = HEX_RADIUS * 0.6
    const barH = 3
    const barY = HEX_RADIUS * 0.32
    ctx.fillStyle = 'rgba(0,0,0,0.6)'
    ctx.fillRect(-barW / 2, barY, barW, barH)
    ctx.fillStyle = hpPct > 0.5 ? '#13ff43' : hpPct > 0.25 ? '#ffb000' : '#ff4d4d'
    ctx.fillRect(-barW / 2, barY, barW * hpPct, barH)

    // === Step E: 恢复 CTM ===
    ctx.restore()
  })

  // Draw deployed RoyRoy markers (sorted by flatY for correct iso layering)  // Draw deployed RoyRoy markers (sorted by flatY for correct iso layering)
  const sortedRoyUnits = [...allUnits.value]
    .filter(u => u.royroy_deployed && u.royroy_q !== undefined && u.royroy_r !== undefined)
    .sort((a, b) => {
      const { flatY: ay } = pointyTopCenter(a.royroy_q, a.royroy_r, HEX_RADIUS, spacingH, spacingV)
      const { flatY: by } = pointyTopCenter(b.royroy_q, b.royroy_r, HEX_RADIUS, spacingH, spacingV)
      return ay - by
    })
  sortedRoyUnits.forEach(unit => {
    if (!unit.royroy_deployed || unit.royroy_q === undefined || unit.royroy_r === undefined) return
    const { flatX: rfx, flatY: rfy } = pointyTopCenter(unit.royroy_q, unit.royroy_r, HEX_RADIUS, spacingH, spacingV)
    const rcx = rfx
    const rcy = rfy

    // Yellow circle background
    ctx.beginPath()
    ctx.arc(rcx, rcy, HEX_RADIUS * 0.28, 0, Math.PI * 2)
    ctx.fillStyle = "rgba(255, 180, 0, 0.35)"
    ctx.fill()
    ctx.strokeStyle = "rgba(255, 180, 0, 0.8)"
    ctx.lineWidth = 2
    ctx.stroke()

    // Yellow "R" letter
    ctx.fillStyle = "#ffb000"
    ctx.font = "bold 14px monospace"
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText("R", rcx, rcy)
  })

  // === Step F: 空投补给 token（卡8）===
  const groundItems = battleState.value?.groundItems || []
  for (const item of groundItems) {
    const { flatX: gX, flatY: gY } = pointyTopCenter(item.q, item.r, HEX_RADIUS, spacingH, spacingV)
    drawGroundItemToken(ctx, gX, gY, null, { kind: item.kind, label: item.label })
  }

  // 模块4：绘制视觉特效叠层（开火/受击/奇袭爆闪），特效在屏幕像素空间绘制
  drawVisualEffects(ctx)
  // P0-4.3：破隐位置标记（画在单位之后，保证「刚在这里被发现」不被机甲挡住）
  drawStealthRevealMarks(ctx)
  // M14 S4-3：威胁覆盖计数徽标（屏幕像素空间，与破隐标记同层）
  drawThreatCounts(ctx)
}

// ===== M14 S4-3：威胁覆盖计数徽标 =====
// 只有 ≥THREAT_BADGE_MIN 个敌单位同时覆盖该格才标数字，避免满图「×1」噪声；
// 数字来源是 threatRange.buildThreatMap 的 count（敌单位个数，非概率、非技能次数）。
function drawThreatCounts(ctx) {
  if (!threatLayerActive.value) return
  const cells = threatMap.value?.cells
  if (!cells || cells.size === 0) return
  const iso = hexGrid.value?.ISO || ISO_DEFAULTS
  const s = hexGrid.value?.scale || 1
  const ox = hexGrid.value?.offsetX || 0
  const oy = hexGrid.value?.offsetY || 0
  for (const [key, entry] of cells) {
    if (!entry || entry.count < THREAT_BADGE_MIN) continue
    const [qs, rs] = key.split(',')
    const q = Number(qs)
    const r = Number(rs)
    if (!Number.isFinite(q) || !Number.isFinite(r)) continue
    const { flatX, flatY } = pointyTopCenter(q, r, HEX_RADIUS, spacingH.value, spacingV.value)
    paintThreatBadge(ctx, { flatX, flatY, count: entry.count, iso, s, ox, oy, radius: HEX_RADIUS, alpha: threatLayerAlpha.value })
  }
}

// 模块4：视觉特效渲染（逃逸 ISO 矩阵，屏幕像素空间绘制）
function drawVisualEffects(ctx) {
  const now = performance.now()
  const iso = hexGrid.value?.ISO || ISO_DEFAULTS
  const s = hexGrid.value?.scale || 1
  const ox = hexGrid.value?.offsetX || 0
  const oy = hexGrid.value?.offsetY || 0
  for (const e of visualEffects) {
    const age = (now - e.bornAt) / e.ttl
    if (age > 1) continue
    const screenX = ox + s * (iso.scaleX * e.flatX + iso.shearX * e.flatY)
    const screenY = oy + s * (iso.shearY * e.flatX + iso.scaleY * e.flatY)
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.translate(screenX, screenY)
    ctx.scale(s, s)
    const alpha = 1 - age
    if (e.type === 'hit') {
      const radius = HEX_RADIUS * (0.3 + age * 0.9)
      ctx.strokeStyle = `rgba(255,70,70,${alpha})`
      ctx.lineWidth = 3 * alpha
      ctx.beginPath(); ctx.arc(0, 0, radius, 0, Math.PI * 2); ctx.stroke()
    } else if (e.type === 'muzzle') {
      ctx.fillStyle = `rgba(255,220,90,${alpha})`
      ctx.beginPath(); ctx.arc(0, -HEX_RADIUS * 0.35, HEX_RADIUS * 0.45 * alpha, 0, Math.PI * 2); ctx.fill()
    } else if (e.type === 'burst') {
      const radius = HEX_RADIUS * (0.3 + age * 1.4)
      ctx.strokeStyle = `rgba(105,240,174,${alpha})`
      ctx.lineWidth = 4 * alpha
      ctx.beginPath(); ctx.arc(0, 0, radius, 0, Math.PI * 2); ctx.stroke()
    }
    ctx.restore()
  }
}

// ===== P0-4.3：破隐位置标记渲染 =====
// 全部在「屏幕像素空间」绘制（setTransform 单位矩阵），因此：
//   ① 文字不随 ISO 剪切变形，小字号也可读；
//   ② 线宽/虚线段按视口 scale 等比缩放，缩放地图时标记不会糊成一条线。
// 寿命：battle/stealthReveals.js 的 REVEAL_TTL_MS(20s) + 末 6s 线性淡出；
// 淡出靠引擎自身的 10fps 动画时钟（HexGridCanvasEngine startClock → draw）持续重绘，
// 不额外起定时器，也不需要在过期瞬间做一次「删除标记」的重绘。
function drawStealthRevealMarks(ctx) {
  const marks = stealthRevealMarks.value
  if (!marks || !marks.length) return
  const now = Date.now()
  const iso = hexGrid.value?.ISO || ISO_DEFAULTS
  const s = hexGrid.value?.scale || 1
  const ox = hexGrid.value?.offsetX || 0
  const oy = hexGrid.value?.offsetY || 0

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  // 标签占位表：多个破隐同时上屏时互相错开，避免文字叠字糊成一片
  const occupied = []
  for (const m of marks) {
    if (!Number.isFinite(Number(m.q)) || !Number.isFinite(Number(m.r))) continue
    if (revealAlpha(m.at, now) <= 0.01) continue // 过期 → 不画（数组由 ingestReveals 届时剔除）
    const { flatX, flatY } = pointyTopCenter(m.q, m.r, HEX_RADIUS, spacingH.value, spacingV.value)
    // 绘制实现放在纯模块里（单一实现，可脱离 Vue 单测/目视自证）
    paintRevealMarker(ctx, {
      flatX, flatY, radius: HEX_RADIUS,
      at: m.at, reason: m.reason, unitName: m.unitName, now, iso, s, ox, oy, occupied,
    })
  }
  ctx.restore()
}


// ===== HexGridCanvas 事件处理器 (替代原 setupEvents + 原始 Canvas 事件) =====

function findUnitAt(q, r) {
  return allUnits.value.find(u => u.q === q && u.r === r)
}

function onHexClick({ q, r, screen }) {
  if (q < 0 || q >= gridWidth.value || r < 0 || r >= gridHeight.value) return
  // Step 3：任何点击先关闭行动菜单（命中棋子时再按需打开）
  unitActionMenu.visible = false

  // 火力覆盖优先消费地图点击，避免落入移动/攻击/技能点击分发。
  if (coverageActive.value && handleCoverageHexClick(q, r)) return

  // Deploy mode
  if (isDeployPhase.value && selectedDeployUnit.value) { deployToHex(q, r); return }

  // RoyRoy deploy mode
  if (royroyDeployMode.value && selectedUnit.value) {
    const nKey = `${q},${r}`
    const neighbors = getHexNeighbors(selectedUnit.value.q, selectedUnit.value.r)
    const isAdjacent = neighbors.some(n => n.q === q && n.r === r)
    const isOccupied = allUnits.value.some(u => u.q === q && u.r === r)
    const cell = cells.value.find(c => c.q === q && c.r === r)
    const terrain = getTerrainDef(cell?.terrain || 'void')
    if (isAdjacent && !isOccupied && terrain.cost < 99) {
      deployRoyroyAt(q, r)
    } else {
      addLog('error', isOccupied ? '该格已有单位' : '只能部署在相邻空格')
    }
    return
  }

  // 空投补给 info（卡8）：点击地面补给箱优先弹出信息
  const gItem = (battleState.value?.groundItems || []).find(it => it.q === q && it.r === r)
  if (gItem) {
    reactionUI.airdropInfo = gItem
    return
  }

  // Action mode: move（阵营轮转门控）
  if (actionMode.value === 'move' && selectedUnit.value) {
    if (!isMyTurn(selectedUnit.value)) { addLog('warn', `当前行动阵营为 ${battleState.value?.activeFaction}，无法操作该单位`); return }
    executeMove(q, r); return
  }

  // Check if clicked on a unit
  const clickedUnit = findUnitAt(q, r)
  if (clickedUnit) {
    // 选中己方单位后点击「敌方单位」(不同阵营)：仅当处于战术模式(actionMode==='tactical')
    // 或已选中攻击技能(selectedAttackSkill)时才发起攻击；否则默认按选择处理(查看信息)
    if (selectedUnit.value && clickedUnit.id !== selectedUnit.value.id && clickedUnit.faction !== selectedUnit.value.faction) {
      if (actionMode.value === 'tactical' || selectedAttackSkill.value) {
        if (selectedAttackSkill.value) { executeSkillAttack(clickedUnit, selectedAttackSkill.value) }
        else { executeAttack(clickedUnit) }
        return
      }
    }
    // 否则（默认点击敌方=查看信息 / 点己方另一单位 / 未选单位时点敌人）按选择处理
    selectUnit(clickedUnit)
    // Step 3：命中棋子 → 在点击点弹出行动菜单（screen 为相对画布像素坐标）
    if (screen) {
      openUnitActionMenu(clickedUnit, screen.x, screen.y)
    }
    return
  }

  // Clicked empty hex - show info
  if (!actionMode.value) {
    const cell = cells.value.find(c => c.q === q && c.r === r)
    const t = cell?.terrain || 'void'
    const def = getTerrainDef(t)
    terminalLogs.value.unshift(`// HEX ${formatCoord(q, r)} [${def.name}]`)
    if (terminalLogs.value.length > 5) terminalLogs.value.pop()
  }
}

function onHexHover({ q, r }) {
  if (q >= 0 && q < gridWidth.value && r >= 0 && r < gridHeight.value) {
    hoverCoord.value = formatCoord(q, r)
  } else {
    hoverCoord.value = ''
  }
}

function onHexContextMenu({ q, r }) {
  // 保留接口
}
// ===== Unit Selection =====
function selectUnit(unit) {
  cancelCoverage()
  selectedUnit.value = unit
  actionMode.value = null
  addLog('select', `选中 ${unit.name || 'Unit-'+unit.id} (${getFactionLabel(unit.faction)})`)
  hexGrid.value?.redraw()
}

function selectUnitById(unit) {
  if (unit.q !== undefined) {
    selectUnit(unit)
    // 居中到选中单位：战场为 iso 模式，必须走引擎自带的 centerOn（内部用 worldOf 等距变换），
    // 严禁用 hexToPixel 的平面坐标直接算 offset——否则相机跳到空白区，地形被推出屏幕、只剩棋子。
    hexGrid.value?.centerOn(unit.q, unit.r)
  }
  hexGrid.value?.redraw()
}

function clearSelection() {
  selectedUnit.value = null
  actionMode.value = null
  hexGrid.value?.redraw()
}

// ===== LOWER ZONE 辅助函数 =====
// 单位卡片「坐标跳转」：选中并居中到该单位（复用 selectUnitById 的 centerOn 等距变换）
function focusUnit(unit) {
  if (!unit) return
  selectUnitById(unit)
}

// 部署期「擢银行动」：弹出部署池抽屉（复用开战流程的 showDeployDock）
function openDeployPool() {
  showDeployDock.value = true
  pickDeployUnit()
}

// 部署池抽屉显隐 + 选中待部署单位
const showDeployDock = ref(false)
function pickDeployUnit() {
  if (deployPool.value.length) {
    selectedDeployUnit.value = deployPool.value[0]
  }
}

// 主视图切换（部署期/战斗期）由 isDeployPhase 控制，这里仅占位以兼容设计稿 unitMainView 语义
const unitMainView = computed(() => isDeployPhase.value ? 'deploy' : 'battle')

// 机体左下视图（方向 3 = 左下方视图），单位卡片展示用
// 单位库补全缓存：战斗单位若缺失 viewUrls，按 id 从 /api/units/:id 拉取真实七视图
const unitViewUrlsCache = ref({})
function pickAnyView(viewUrls) {
  if (!viewUrls || typeof viewUrls !== 'object') return ''
  // 优先方向 3（左下），其次方向 0（正），再遍历其余方向
  let v = resolveSevenView(viewUrls, 3)
  if (v) return v
  for (const k of ['0','1','2','4','5','6']) {
    if (viewUrls[k]) return viewUrls[k]
  }
  return ''
}
watch(selectedUnit, async (u) => {
  if (!u) return
  const id = u.id || u.unitId
  const cur = u.viewUrls || u.view_urls
  if (id && (!cur || (typeof cur === 'object' && !Object.keys(cur).length)) && !unitViewUrlsCache.value[id]) {
    try {
      const res = await hangarAPI.getUnit(id)
      const data = res?.data?.unit || res?.data
      const vu = data?.view_urls || data?.viewUrls
      if (vu && typeof vu === 'object' && Object.keys(vu).length) {
        unitViewUrlsCache.value[id] = typeof vu === 'string' ? safeParseJson(vu) : vu
      }
    } catch (_) { /* 无视图时静默 */ }
  }
})
const unitLeftBottomView = computed(() => {
  const u = selectedUnit.value
  if (!u) return ''
  const id = u.id || u.unitId
  const v = u.viewUrls || u.view_urls || (id ? unitViewUrlsCache.value[id] : null) || {}
  return pickAnyView(v)
})
// 图片加载失败时兜底（避免裂图）
function onUnitSpriteError(e) {
  const img = e?.target
  if (img) img.style.visibility = 'hidden'
}

// ===== Actions =====
function startAction(mode) {
  if (!selectedUnit.value) return
  cancelCoverage()
  actionMode.value = mode
  selectedAttackSkill.value = null
  royroyDeployMode.value = false
  addLog('info', `${selectedUnit.value.name} 选择行动: ${mode}`)
  if (mode === 'defend' || mode === 'wait') {
    executeAction(mode)
  }
  if (mode === 'skip_tactical') {
    executeSkipTactical()
  }
  if (mode === 'skip_move') {
    executeSkipMove()
  }
  hexGrid.value?.redraw()
}

function cancelAction() {
  actionMode.value = null
  selectedAttackSkill.value = null
  royroyDeployMode.value = false
  hexGrid.value?.redraw()
}

async function executeAction(type, params = {}) {
  if (!selectedUnit.value) return
  const unit = selectedUnit.value
  try {
    if (type === 'defend') {
      addLog('action', `${unit.name} 进入防御姿态（受击 -3，直到下个自己回合）`)
      // Phase 2: 防御姿态视觉
      setUnitVisual(unit.unitId || unit.id, null, 'defend')
      // 真实后端调用：清零行动点 + 写入持续减伤 statusEffect（后端无 defend 分支时抛错由外层捕获）
      await combatAPI.action(route.params.id, { actionType: 'defend', params: { unitId: String(unit.id) } })
    } else if (type === 'wait') {
      addLog('action', `${unit.name} 原地待机`)
      // Phase 2: 待命视觉
      setUnitVisual(unit.unitId || unit.id, null, 'wait')
      try {
        await combatAPI.action(route.params.id, { actionType: 'wait', params: { unitId: String(unit.id) } })
      } catch (e) { /* offline fallback */ }
    } else if (type === 'skill') {
      addLog('action', `${unit.name} 使用技能: ${params.skill_id}`)
      try {
        await combatAPI.action(route.params.id, { actionType: 'skill', params: { unitId: String(unit.id), skill_id: String(params.skill_id) } })
      } catch (e) { /* offline fallback */ }
    }
    actionMode.value = null
    await refreshState()
  } catch (e) {
    addLog('error', `操作失败: ${e.response?.data?.error || e.message}`)
  }
}

// ===== Skill Groups (按来源分组技能) =====
const skillGroups = computed(() => {
  const unit = selectedUnit.value
  const skills = unit?.skills || []

  // 动态生成装备技能（如果技能数据中缺少来自武器的技能）
  const allSkills = [...skills]
  if (unit && skills.length === 0) {
    // 从装备数据生成技能标签
    const genSkill = (slot, label, equipType, melee, ranged, defense, durability, name) => {
      if (!melee && !ranged && !defense) return
      const s = {
        id: `gen_${slot}_skill_0`,
        name: name || label,
        type: equipType || 'melee',
        attribute: equipType === 'beam' ? 'beam' : 'kinetic',
        slot: slot,
        active: true,
        disabled: durability !== undefined && durability <= 0,
        category: (ranged && ranged > melee) ? 'ranged' : 'melee',
        slots: 1,
        targetType: 'enemy',
        needTarget: true,
        initCounter: 0,
        description: `${label} 攻击`,
        range: (ranged && ranged > 1) ? ranged : (melee || 1),
        range_min: (ranged && ranged > 1) ? ranged : (melee || 1),
        range_max: (ranged && ranged > 1) ? ranged : (melee || 1),
        original: { name: name || label }
      }
      if (melee && ranged && ranged > melee) s.range = ranged
      return s
    }

    if (unit.left_hand_melee || unit.left_hand_ranged) {
      const s = genSkill('left', unit.left_hand_name || '左手武器', unit.left_hand_type,
        unit.left_hand_melee, unit.left_hand_ranged, unit.left_hand_defense,
        unit.left_hand_durability, unit.left_hand_name || '左手武器')
      if (s) allSkills.push(s)
    }
    if (unit.right_hand_melee || unit.right_hand_ranged) {
      const s = genSkill('right', unit.right_hand_name || '右手武器', unit.right_hand_type,
        unit.right_hand_melee, unit.right_hand_ranged, unit.right_hand_defense,
        unit.right_hand_durability, unit.right_hand_name || '右手武器')
      if (s) allSkills.push(s)
    }
    if (unit.extra_melee || unit.extra_ranged || unit.extra_defense) {
      const s = genSkill('extra', unit.extra_name || '额外装备', unit.extra_type,
        unit.extra_melee, unit.extra_ranged, unit.extra_defense,
        unit.extra_durability, unit.extra_name || '额外装备')
      if (s) allSkills.push(s)
    }
  }

  if (!allSkills.length) return []

  // 过滤掉被动/防御技能（这些不会显示在战术行动列表中）——判定口径见 battle/skillTaxonomy.js

  const groups = {}
  const slotLabels = {
    main: '机体技能',
    left: unit.left_hand_name ? `${unit.left_hand_name}` : '左手武器',
    right: unit.right_hand_name ? `${unit.right_hand_name}` : '右手武器',
    extra: unit.extra_name ? `${unit.extra_name}` : '额外装备',
    royroy: 'RoyRoy 技能',
  }

  const slotDurability = {
    left: unit.left_hand_durability,
    right: unit.right_hand_durability,
    extra: unit.extra_durability,
  }

  for (const skill of allSkills) {
    // 跳过被动技能
    if (isPassiveSkill(skill)) continue
    const slot = skill.slot || 'main'
    if (!groups[slot]) {
      groups[slot] = {
        slot,
        label: slotLabels[slot] || `${slot}技能`,
        durability: slotDurability[slot],
        skills: []
      }
    }
    groups[slot].skills.push(skill)
  }

  // 按 slot 顺序排列: main, left, right, extra, royroy
  const order = ['main', 'left', 'right', 'extra', 'royroy']
  return order.filter(s => groups[s]).map(s => groups[s])
})

// LOWER ZONE 属性卡片用的扁平主动技能列表（展开 skillGroups 的全部技能）
// 按 skill_key（优先）或 name|category 去重，防止后端多来源（主机体/子部件/装备）合并后出现重复技能卡片
const activeSkillList = computed(() => {
  const seen = new Map()
  const list = []
  for (const g of skillGroups.value) {
    for (const s of (g.skills || [])) {
      const key = s.skill_key || s.skillKey || `n:${s.name}|${s.category || s.type}`
      if (seen.has(key)) continue
      seen.set(key, true)
      list.push(s)
    }
  }
  return list
})

// 技能类型中文标签（属性&装备栏详情用）
// ★ 已清理：原先这张表以**英文技能键**为键（counter/block/…/lucky），而 `skills[].type`
//   落库是中文主键 → 查不到只能回落裸值。现在只保留两类真实英文主键：
//   ① 装备/攻击属性（melee/ranged/auto/beam/kinetic/…，`damage_kinds` 与装备类型）；
//   ② 动作类型（attack/heal/buff/debuff/passive，`action_types`）。
//   技能条目自身的名字一律从 `skills[]` 的 name/key 或词条库取，不再维护「英文类型→中文」旧映射。
const SKILL_TYPE_LABELS = {
  melee: '近战', ranged: '远程', auto: '自动', automation: '自动化',
  beam: '光束', kinetic: '动能', explosive: '爆炸', corrosive: '腐蚀', thermal: '热熔',
  heal: '治疗', buff: '增益', debuff: '减益', passive: '被动', attack: '攻击',
}
function skillTypeLabel(skill) {
  if (!skill) return '—'
  if (skill.category && SKILL_TYPE_LABELS[skill.category]) return SKILL_TYPE_LABELS[skill.category]
  const t = skill.type === null || skill.type === undefined ? '' : String(skill.type)
  // 中文主键直接显示，不查表（查不到反而会回落成空）
  if (/[\u4e00-\u9fa5]/.test(t)) return t
  if (SKILL_TYPE_LABELS[t]) return SKILL_TYPE_LABELS[t]
  // 旧英文键（block/execute/…）：先查词条库主键，再退 name，最后才是裸 type
  const gc = glossaryConfig?.value
  const entry = gc && gc.skills ? (gc.skills[t] || gc.skills[skill.key]) : null
  if (entry && entry.name) return entry.name
  return skill.name || t || '—'
}

// 技能属性（伤害属性）中文标签
const SKILL_ATTR_LABELS = {
  kinetic: '动能', beam: '光束', explosive: '爆炸', corrosive: '腐蚀', thermal: '热熔', special: '特殊',
}
function skillAttrLabel(skill) {
  if (!skill) return '—'
  const a = skill.attribute || skill.damage_kind || skill.weaponType
  if (!a) return '—'
  return SKILL_ATTR_LABELS[a] || SKILL_ATTR_LABELS[String(a).toLowerCase()] || a
}

// 词条文本兜底：优先 description，其次取词条库 skills[type].description
function skillEntryText(skill) {
  if (!skill) return ''
  const gc = glossaryConfig.value
  if (gc && gc.skills && skill.type && gc.skills[skill.type] && gc.skills[skill.type].description) {
    return gc.skills[skill.type].description
  }
  return ''
}

// 被动/防御技能列表（显示在单位信息中，不参与战术选择）
const passiveSkills = computed(() => {
  const unit = selectedUnit.value
  const skills = unit?.skills || []
  if (!skills.length) return []
  return splitSkillsByPassive(skills).passive
})

// 主动技能数量（用于按钮计数）
const activeSkillCount = computed(() => {
  const unit = selectedUnit.value
  const skills = unit?.skills || []
  if (!skills.length) {
    // 从装备推算
    let count = 0
    if (unit) {
      if (unit.left_hand_melee || unit.left_hand_ranged) count++
      if (unit.right_hand_melee || unit.right_hand_ranged) count++
      if (unit.extra_melee || unit.extra_ranged) count++
    }
    return count
  }
  return splitSkillsByPassive(skills).active.length
})

// 武器属性中文映射（用于普通攻击显示）
const weaponAttrLabel = computed(() => {
  const map = { 'kinetic': '实体', 'beam': '光束', 'explosive': '爆炸', 'special': '特殊' }
  return map[(selectedUnit.value?.weaponType || '').toLowerCase()] || '实体'
})

// 基础攻击射程：以基础攻击技能自身属性(cast_range)为准，不再使用单位"范围" stat。
// 范围(range)仅保留作近战/远程分类信号（range>1 视为远程单位）。
// 数值唯一真相源 = hexUtils.DEFAULT_RANGE_BY_CATEGORY（镜像自 shared-kernel/src/hexMath.ts：
// melee=1 / ranged=3 / auto=0）。★ 2026-12-03 修正：本处曾硬编码 ranged=6 并注释自称
// "与后端对齐"，实际后端权威值一直是 3，属长期错误口径（B9）。禁止在此再写数字字面量。
const BASIC_MELEE_RANGE = DEFAULT_RANGE_BY_CATEGORY.melee
const BASIC_RANGED_RANGE = DEFAULT_RANGE_BY_CATEGORY.ranged
function isBasicRanged(unit) {
  return (unit?.range || 1) > 1
}
function basicAttackRange(unit) {
  return isBasicRanged(unit) ? BASIC_RANGED_RANGE : BASIC_MELEE_RANGE
}

// 选择战术行动的技能（null 表示未选技能；普通攻击已在 Phase 32 彻底移除，不存在 basic_attack 入口）
const selectedAoeDir = ref(null) // 地图炮方向选择（1-6），null=按主目标方向自动量化
// 地图炮方向罗盘是否显示：技能含 map_cannon.directions 配置即视为地图炮
const isMapCannon = computed(() => {
  const d = selectedAttackSkill.value?.map_cannon?.directions
  return !!(d && Object.keys(d).length)
})
function selectTacticalSkill(skill) {
  royroyDeployMode.value = false
  selectedAttackSkill.value = skill
  selectedAoeDir.value = null // 重置方向选择
  addLog('info', `选择: ${skill ? skill.name : '普通攻击'}`)
  hexGrid.value?.redraw()
}

// 自动化技能（助攻 buff / 守护 buff / 阻碍 debuff）：自身增益减益，统一走 /skill 路由直接施放。
// ★ 集合与判定统一在 battle/skillTaxonomy.js（原处是本视图自写的英文键字面量，中文主键恒不命中）。
//   侦察(passive) 故意不在其中：/skill 的 passive 分支只回「XX 触发」，是假成功。
// ★ 2026-12-07：「施放路由」唯一判定入口 = isSkillDispatchSkill（debuff 范围词条如「投掷」
//   也走 /skill，否则会被 /attack 的 buildSkillDef 重建成通用攻击 def，范围与减益双双丢失）。
//   本处只决定「立刻施放」还是「先进选目标流程」：
//     · 不需要目标的（助攻/守护/阻碍）→ 立即 castAutomationSkill(skill, null)
//     · 需要选落点的（投掷）→ selectTacticalSkill 进入选目标，命中后由 executeSkillAttack 改走 /skill

// 战术技能点击分发：需要 /skill 且无目标 → 直接施放；其余走原有选目标/攻击流程
function onTacticalSkillClick(skill) {
  if (isSkillDispatchSkill(skill) && !skillDispatchNeedsTarget(skill)) {
    castAutomationSkill(skill, null)
    return
  }
  selectTacticalSkill(skill)
}

// 施放自动化技能（POST /combat/:id/skill）
async function castAutomationSkill(skill, target) {
  if (!selectedUnit.value) return
  const unit = selectedUnit.value
  const payload = { skillType: skill.key || skill.id, casterUnitId: String(unit.id) }
  if (target) payload.targetUnitId = String(target.id)
  try {
    const res = await combatAPI.skill(route.params.id, payload)
    const r = res.data || {}
    addLog('action', `${unit.name} 发动 [${skill.name}]${target ? ` → ${target.name}` : ''}`)
    actionMode.value = null
    selectedAttackSkill.value = null
    await refreshState()
  } catch (e) {
    addLog('error', `技能发动失败: ${e.response?.data?.error || e.message}`)
  }
}

// 施放「需要选落点、但应走 /skill」的技能（投掷等范围减益 / 非自身 buff·heal）。
// 契约取自 /api/combat/:id/skill：skillType + casterUnitId + targetUnitId（与 targetCoord 互斥，
// 这里用单位目标，落点即该单位所在格，减益执行器按 aoe_origin='target' 取该格展开形状）。
async function castTargetedSkill(skill, target) {
  if (!selectedUnit.value || !target) return
  const unit = selectedUnit.value
  const payload = {
    skillType: skill.key || skill.skill_key || skill.id || skill.name,
    casterUnitId: String(unit.id),
    targetUnitId: String(target.id),
  }
  try {
    const res = await combatAPI.skill(route.params.id, payload)
    const r = res.data?.result || {}
    // 命中单位与状态如实回显（不造数字：非攻击类无 final_damage）
    const hits = Array.isArray(r.targets) ? r.targets : []
    const hitText = hits.map((t) => {
      const name = unitNameById(t.unitId) || `单位(${t.q},${t.r})`
      const st = Array.isArray(t.statusEffects) && t.statusEffects.length
        ? '（' + t.statusEffects.map((s) => `${s.status}${s.value != null ? (s.value > 0 ? '+' : '') + s.value : ''}`).join('、') + '）'
        : ''
      return `${name}${st}`
    }).join('、')
    addLog('action', `${unit.name} 发动 [${skill.name}] → ${target.name}${hitText ? `｜命中：${hitText}` : ''}`)
    actionMode.value = null
    selectedAttackSkill.value = null
    selectedAoeDir.value = null
    await refreshState()
  } catch (e) {
    addLog('error', `技能发动失败: ${e.response?.data?.error || e.message}`)
    cancelAction()
  }
}

// 获取技能的施放范围（hex距离）
function getSkillRange(skill) {
  if (!skill) {
    // 普通攻击：射程以基础攻击技能属性(cast_range)为准，不再使用单位"范围" stat
    return basicAttackRange(selectedUnit.value)
  }
  // ★ 2026-12-03 射程口径统一（N05/N06 + 裁定 6.1）：
  //   唯一真相源 = hexUtils.getSkillRangeFields（镜像 shared-kernel）。
  //   加法模型 maxRange = 分类基准(melee=1 / ranged=3 / auto=0) + bonus_range。
  //   ★ 严禁再读 cast_range / max_range / range_max / range —— 这些绝对字段已被裁定制废止，
  //   引擎侧完全不读；本处若继续读，就会出现"界面调了射程、实战不生效"的假预览。
  return getSkillRangeFields(skill).maxRange
}

// 获取技能的最小施放距离（hex距离）— 审计报告 #4 修复：范围预览需排除 min_range 内格
function getSkillRangeMin(skill) {
  if (!skill) return 0 // 普通攻击无最小距离
  // ★ 2026-12-03 同源化：minRange = 配置 min_range 优先，否则分类基准（近战/远程=1, auto=0）。
  //   与后端 getSkillRangeFields 完全一致，不再读 range_min / min_cast_range / range 等旧字段。
  return getSkillRangeFields(skill).minRange
}

// 进入 RoyRoy 部署模式（点击六角格选择位置）
function startRoyroyDeploy() {
  if (!selectedUnit.value?.royroy) return
  royroyDeployMode.value = true
  selectedAttackSkill.value = null
  addLog('info', '选择 RoyRoy 部署位置（点击相邻空格）')
  hexGrid.value?.redraw()
}

// 执行 RoyRoy 部署到指定六角格
function deployRoyroyAt(q, r) {
  if (!selectedUnit.value?.royroy) return
  const unit = selectedUnit.value
  combatAPI.action(route.params.id, {
    actionType: 'deploy_royroy',
    params: { unitId: String(unit.id), q, r, unit_data: unit }
  }).then(() => {
    addLog('deploy', `${unit.name} 部署 RoyRoy → ${formatCoord(q, r)}`)
    cancelAction()
    refreshState()
  }).catch(e => {
    addLog('error', `RoyRoy 部署失败: ${e.response?.data?.error || e.message}`)
  })
}

// 回收 RoyRoy（规则5：不消耗行动点，回血至满，冷却 round+2）
async function retrieveRoyroy() {
  if (!selectedUnit.value?.royroy) return
  const unit = selectedUnit.value
  try {
    const resp = await combatAPI.action(route.params.id, {
      actionType: 'retrieve_royroy',
      params: { unitId: String(unit.id) }
    })
    const cd = resp?.data?.cooldownRound ?? resp?.cooldownRound ?? (unit.royroy.cooldownRound || 0)
    addLog('deploy', `${unit.name} 回收 RoyRoy（回血至满，第 ${cd} 轮前不可再部署）`)
    cancelAction()
    await refreshState()
  } catch (e) {
    addLog('error', `RoyRoy 回收失败: ${e.response?.data?.error || e.message}`)
  }
}

// 当前阵营行动标签（攻击/防守/偷袭）
const currentFactionLabel = computed(() => {
  const af = battleState.value?.activeFaction
  if (!af) return '准备中'
  return getRoleLabel(af)
})

// ===== P1-7：我方单位「隐匿中」状态标识 =====
// 背景：隐匿只靠地图滤镜表现，玩家看不出「我自己正在隐匿」。
// 这里只读 unit.stealth（后端字段）+ 归属判定，不做任何状态写入。
const CONCEAL_HINT = '敌方不可见；攻击 / 敌方进入距离 1 / 被侦查命中即解除'
function isOwnUnit(u) {
  if (!u) return false
  const myId = userStore.user?.id || user.value?.id
  if (myId && u.ownerId != null && String(u.ownerId) === String(myId)) return true
  // 与 Canvas 迷雾同一套归属口径：按「战术角色」比对
  const myRole = getFactionRole(myFaction.value)
  const unitRole = u.role || getFactionRole(u.faction)
  return !!(myRole && unitRole === myRole)
}
/** 当前选中单位是否「我方 + 处于隐匿」 */
const selectedUnitConcealed = computed(() => {
  const u = selectedUnit.value
  return !!(u && u.stealth === true && isOwnUnit(u))
})
/** 我方处于隐匿的单位 id 集合（供列表批量打标） */
const myConcealedIds = computed(() => {
  const set = new Set()
  ;(allUnits.value || []).forEach((u) => {
    if (u && u.stealth === true && isOwnUnit(u) && u.id != null) set.add(String(u.id))
  })
  return set
})

// ===== P0-4.3：破隐位置标记（服务端已广播、前端此前零消费的补口）=====
// 字段真实路径（勿猜）：GET /api/combat/:id/state → data.battle.stealthReveals[]
//   backend-gateway/src/utils/combatStateView.ts:216  stealthReveals: reveals
//   元素 { unitId, q, r, reason:'attack'|'proximity'|'scout', at }
// 该数组是环形缓冲（后端保留最近 40 条随 state 下发、战局内上限 100），
// 因此「同一事件会随每次刷新重复抵达」——去重/不续期逻辑全在 battle/stealthReveals.js。
const stealthRevealMarks = ref([])
/** 破隐战报已写过的坐标（`q,r` → 本地毫秒时间戳）：标记链路与 combatLog 链路二选一，不双写 */
const _revealLoggedByCoord = new Map()
const REVEAL_LOG_DEDUP_MS = 5000

/** 按坐标去重写入破隐战报；5s 内同坐标只留一行（两条链路来自同一次破隐，必然紧邻抵达） */
function logRevealOnce(q, r, message, detail) {
  const nq = Number(q)
  const nr = Number(r)
  if (!Number.isFinite(nq) || !Number.isFinite(nr)) return false
  const key = `${nq},${nr}`
  const now = Date.now()
  const last = _revealLoggedByCoord.get(key)
  if (typeof last === 'number' && Math.abs(now - last) < REVEAL_LOG_DEDUP_MS) return false
  _revealLoggedByCoord.set(key, now)
  if (_revealLoggedByCoord.size > 200) {
    // 防无界增长：按插入顺序丢掉最早的一半
    const keys = [..._revealLoggedByCoord.keys()].slice(0, 100)
    keys.forEach((k) => _revealLoggedByCoord.delete(k))
  }
  addLog('stealth', message, detail)
  return true
}

function applyStealthReveals(list) {
  const { marks, added } = ingestReveals(stealthRevealMarks.value, list)
  stealthRevealMarks.value = marks.map((m) => ({
    ...m,
    reasonText: revealReasonText(m.reason),
    unitName: unitNameById(m.unitId) || '',
  }))
  if (added > 0) hexGrid.value?.redraw()
  // 标记 → 战报：同一事件随每次刷新重复抵达时按坐标+时间窗去重，不会刷屏
  stealthRevealMarks.value.forEach((m) => {
    logRevealOnce(
      m.q, m.r,
      `👻 ${m.unitName ? m.unitName + ' ' : ''}破隐 (${m.q},${m.r}) · ${m.reasonText}`,
      // 展开详情：坐标 / 原因 / 事件时刻 / 单位（破隐行必须可展开）
      { q: m.q, r: m.r, reason: m.reason, unitId: m.unitId || '', unitName: m.unitName || '', at: m.at },
    )
  })
}
watch(() => battleState.value?.stealthReveals, (list) => applyStealthReveals(list), { immediate: true })

// ===== 战报可读：combatLog[] → 行动记录面板（P8 缓冲此前只进 logStore，无人渲染）=====
// 服务端条目并不都带 message（如 { type:'combat', caster, target, dmg, … }），
// 直接显示会成 undefined / 未知类型被吞。统一走 battle/combatLogFormat.js 的类型分支。
const _seenCombatLogKeys = new Set()
let _combatLogSeeded = false
function syncCombatLogToPanel(list) {
  const entries = Array.isArray(list) ? list : []
  if (!entries.length) return
  // 首次拿到历史缓冲只建立基线，不回灌 200 条旧战报把面板刷满
  if (!_combatLogSeeded) {
    entries.forEach((e) => { const k = combatLogKey(e); if (k) _seenCombatLogKeys.add(k) })
    _combatLogSeeded = true
    return
  }
  const fresh = []
  for (const e of entries) {
    const k = combatLogKey(e)
    if (!k || _seenCombatLogKeys.has(k)) continue
    _seenCombatLogKeys.add(k)
    fresh.push(e)
  }
  if (_seenCombatLogKeys.size > 600) {
    _seenCombatLogKeys.clear()
    entries.forEach((e) => { const k = combatLogKey(e); if (k) _seenCombatLogKeys.add(k) })
  }
  fresh.forEach((e) => {
    const enriched = {
      ...e,
      // unit_name 是网关 stealth_break 条目实际字段名（snake_case）
      unitName: e?.unitName || e?.unit_name || unitNameById(e?.unitId),
      name: e?.name || unitNameById(e?.targetId ?? e?.unitId),
    }
    const msg = formatCombatLogEntry(enriched)
    if (!msg) return // 空串 = 前端本地已记录同内容（如 combat 攻击行），不重复入面板
    // 破隐记录可能与标记链路写的是同一件事 → 按坐标+时间窗二选一
    if (isRevealLog(enriched)) {
      logRevealOnce(e?.q, e?.r, msg, {
        q: e?.q, r: e?.r, reason: e?.reason, unitId: e?.unitId ?? '', unitName: enriched.unitName || '',
        at: e?.at ?? e?.t, type: e?.type,
      })
      return
    }
    // 其它条目：把服务端原始字段作为可展开详情（M14 S4-5）
    addLog(normalizeLogType(e?.type), msg, { ...e, type: e?.type })
  })
}
watch(() => battleState.value?.combatLog, (list) => syncCombatLogToPanel(list), { immediate: true })

// ================================================================
// M14 S4：浮层与预览（纯表现层，不碰结算）
// ================================================================

// ---------- S4-1 浮层锚定：边缘自动翻转 + 视口夹紧 ----------
// 坐标系：.canvas-area 是 position:relative，浮层用 absolute + 画布局部坐标（引擎 cell-clicked 给的 screen 就是这套）。
// 因此 bounds 取 .canvas-area 的 clientWidth/Height（0 起点），换算逻辑全在 utils/anchorClamp.js（纯函数可单测）。
const canvasArea = ref(null)
const unitActionMenuEl = ref(null)
const previewCardEl = ref(null)
/** 行动菜单的最终落位（含翻转标记，供 data-flip 调试/样式钩子） */
const menuPlacement = ref({ x: 0, y: 0, flipLabel: '' })

function layerBounds() {
  const el = canvasArea.value
  if (el && el.clientWidth > 0) {
    return { left: 0, top: 0, right: el.clientWidth, bottom: el.clientHeight }
  }
  return boundsOfViewport()
}

function recalcMenuPlacement() {
  const el = unitActionMenuEl.value
  if (!el) return
  const res = clampAnchoredLayer({
    anchorX: unitActionMenu.x,
    anchorY: unitActionMenu.y,
    width: el.offsetWidth,
    height: el.offsetHeight,
    bounds: layerBounds(),
    offset: 6,
    pad: 8,
  })
  menuPlacement.value = {
    x: res.x,
    y: res.y,
    flipLabel: `${res.flippedX ? 'x' : ''}${res.flippedY ? 'y' : ''}${res.clampedX || res.clampedY ? 'c' : ''}`,
  }
}
// 菜单内容会变（main ↔ skills，高度不同）→ 每次打开/切页都重新量一次
watch(() => [unitActionMenu.visible, unitActionMenu.mode, unitActionMenu.x, unitActionMenu.y], () => {
  if (!unitActionMenu.visible) return
  nextTick(recalcMenuPlacement)
}, { immediate: true })
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => { recalcMenuPlacement(); recalcPreviewCard() })
}

// ---------- S4-2 结算预览卡（权威命中集合 + 诚实的「伤害预览不可用」）----------
// 权威数据源：shared-kernel.enumerateSkillHitCells（见 battle/settlementPreview.js 顶部注释）。
// 绝不在本组件内写任何伤害公式。
const hoveredHex = ref(null)          // { q, r } | null
const hoveredUnit = computed(() => {
  const h = hoveredHex.value
  if (!h) return null
  return (allUnits.value || []).find((u) => Number(u.q) === h.q && Number(u.r) === h.r) || null
})
/** 当前该不该给「这个目标」出预览卡：必须有选中单位 + 已进入战术/攻击意图 + 目标不是自己 */
const previewTargetUnit = computed(() => {
  const hu = hoveredUnit.value
  const su = selectedUnit.value
  if (!hu || !su) return null
  if (String(hu.id ?? hu.unitId) === String(su.id ?? su.unitId)) return null
  if (!(actionMode.value === 'tactical' || selectedAttackSkill.value)) return null
  // 行动菜单打开时不显示（遮罩层仍会把 mousemove 冒泡到 .canvas-area，避免两张浮层叠在同一角）
  if (unitActionMenu.visible) return null
  return hu
})
/** 命中集合预览（命中格/命中单位来自内核；伤害值改由 /preview-attack 权威估算，见下） */
const settlementPreview = computed(() => {
  const target = previewTargetUnit.value
  const su = selectedUnit.value
  if (!target || !su) return null
  const skill = selectedAttackSkill.value || null
  if (!skill) {
    return buildSingleTargetPreview({ target, units: allUnits.value })
  }
  return buildSettlementPreview({
    skill,
    caster: { q: su.q, r: su.r },
    target: { q: target.q, r: target.r },
    direction: Number.isInteger(selectedAoeDir.value) ? selectedAoeDir.value : null,
    board: { width: gridWidth.value, height: gridHeight.value },
    units: allUnits.value,
  })
})
const previewCard = ref({
  visible: false, x: 0, y: 0, title: '', cells: '—', units: '—', unitNames: '',
  damageText: DAMAGE_PREVIEW_UNAVAILABLE_TEXT,
  damageReason: DAMAGE_PREVIEW_UNAVAILABLE_REASON,
  note: '', source: HIT_PREVIEW_SOURCE,
  // M14 S4-2c：伤害构成（团队放行的唯一结构增量，可收起）
  formulaRows: [], formulaOpen: false,
})

// ---------- S4-2b 权威伤害估算：POST /preview-attack（只读干跑）----------
// 契约见 battle/settlementPreview.js 顶部注释。本组件只做两件事：
//   ① 悬停目标 / 技能 / 方向变化 → 防抖 200ms 发一次只读请求；
//   ② 把响应塞进卡片**既有**的三个槽（damageText / damageReason / note），不改卡片结构。
// 硬纪律：**这里没有任何伤害公式**。取不到权威值（未选技能 / 请求中 / 被拒 / 失败）
// 就显示「预览不可用：<原因>」—— 宁可没有数字，也不给假数字。
const PREVIEW_DEBOUNCE_MS = 200
const serverPreview = ref({
  key: '', status: 'idle',
  damageText: DAMAGE_PREVIEW_UNAVAILABLE_TEXT,
  damageReason: DAMAGE_PREVIEW_UNAVAILABLE_REASON,
  note: '', source: '',
})
let _previewSeq = 0
let _previewTimer = 0
let _previewParityWarnedKey = '' // 同一请求只警告一次，避免悬停刷屏

/** 请求键：同一「攻方|目标|技能|方向」只发一次；变化即重发 */
const previewRequestKey = computed(() => {
  const su = selectedUnit.value
  const t = previewTargetUnit.value
  const sk = selectedAttackSkill.value
  if (!su || !t || !sk) return '' // 未选技能 → 端点会 400 SKILL_REQUIRED，不发请求
  return [
    String(su.id ?? su.unitId ?? ''),
    String(t.id ?? t.unitId ?? ''),
    String(sk.skill_key ?? sk.key ?? sk.id ?? sk.name ?? ''),
    Number.isInteger(selectedAoeDir.value) ? selectedAoeDir.value : '',
  ].join('|')
})

function clearServerPreview() {
  serverPreview.value = {
    key: '', status: 'idle',
    damageText: DAMAGE_PREVIEW_UNAVAILABLE_TEXT,
    damageReason: DAMAGE_PREVIEW_UNAVAILABLE_REASON,
    note: '', source: '',
  }
}

async function fetchServerPreview() {
  const key = previewRequestKey.value
  const su = selectedUnit.value
  const t = previewTargetUnit.value
  if (!key || !su || !t) return
  const body = buildPreviewRequest({
    attackerId: su.id ?? su.unitId,
    targetId: t.id ?? t.unitId,
    skill: selectedAttackSkill.value,
    aoeDir: selectedAoeDir.value,
  })
  if (!body) return
  const seq = ++_previewSeq
  serverPreview.value = {
    key, status: 'loading',
    damageText: DAMAGE_PREVIEW_PENDING_TEXT,
    damageReason: '正在向服务端请求权威估算（只读干跑，不扣 AP/HP）',
    note: '', source: '',
  }
  if (previewCard.value.visible) nextTick(recalcPreviewCard)
  try {
    const resp = await combatAPI.previewAttack(route.params.id, body)
    if (seq !== _previewSeq) return // 已切目标/取消 → 丢弃过期响应，不覆盖新卡
    const f = formatServerPreview(resp?.data)
    serverPreview.value = f.ok
      ? { key, status: 'ok', ...f }
      : { key, status: 'err', damageText: DAMAGE_PREVIEW_UNAVAILABLE_TEXT, damageReason: f.reason || '预览响应不可用', note: '', source: '' }
  } catch (e) {
    if (seq !== _previewSeq) return
    serverPreview.value = {
      key, status: 'err',
      damageText: DAMAGE_PREVIEW_UNAVAILABLE_TEXT,
      damageReason: previewErrorText(e),
      note: '', source: '',
    }
  }
  if (previewCard.value.visible) nextTick(recalcPreviewCard)
}

watch(previewRequestKey, (k) => {
  if (_previewTimer) { clearTimeout(_previewTimer); _previewTimer = 0 }
  if (!k) {
    _previewSeq++ // 作废在途请求
    clearServerPreview()
    if (previewCard.value.visible) nextTick(recalcPreviewCard)
    return
  }
  _previewTimer = setTimeout(() => { _previewTimer = 0; fetchServerPreview() }, PREVIEW_DEBOUNCE_MS)
})

/** 画布局部坐标：与单位/特效同一条 ISO+相机公式 */
function unitCanvasPos(u) {
  const iso = hexGrid.value?.ISO || ISO_DEFAULTS
  const s = hexGrid.value?.scale || 1
  const ox = hexGrid.value?.offsetX || 0
  const oy = hexGrid.value?.offsetY || 0
  const { flatX, flatY } = pointyTopCenter(u.q, u.r, HEX_RADIUS, spacingH.value, spacingV.value)
  return {
    x: ox + s * (iso.scaleX * flatX + iso.shearX * flatY),
    y: oy + s * (iso.shearY * flatX + iso.scaleY * flatY),
  }
}

function recalcPreviewCard() {
  const target = previewTargetUnit.value
  const pv = settlementPreview.value
  if (!target || !pv) {
    if (previewCard.value.visible) previewCard.value = { ...previewCard.value, visible: false }
    return
  }
  const summary = previewSummary(pv)
  const skill = selectedAttackSkill.value
  // 伤害槽：只有「服务端权威估算」能填数字；其余一律退回「预览不可用」，绝不前端重算。
  const sp = serverPreview.value
  const spFresh = !!sp && sp.key !== '' && sp.key === previewRequestKey.value
  let damageText = pv.damageText
  let damageReason = pv.damageReason
  let note = pv.ok
    ? (skill ? '命中格由规则内核枚举，与实际结算同一函数' : '普通攻击为单目标，命中格 = 目标所在格')
    : `预览不可用：${pv.reason || '缺少必要参数'}`
  let damageSource = pv.source
  // 命中格/命中单位（团队定稿口径）：**覆盖形状只看 shape_cells**，hit_cells 只用来确证「谁挨打」。
  // 两者不再是同一个概念：AOE 覆盖 7 格、只有 1 格有单位是正常的，必须写成信息而不是警告。
  let cellsText = summary.cells
  let unitsText = summary.units
  let unitNamesText = summary.unitNames
  if (!skill) {
    damageReason = '普通攻击没有独立的伤害估算（服务端预览需要技能）；本卡不重算伤害'
  } else if (spFresh && sp.status === 'ok') {
    damageText = sp.damageText
    damageReason = sp.damageReason
    const kernelCellCount = Array.isArray(pv.cells) ? pv.cells.length : 0
    const hs = serverHitSummary({
      hitCells: sp.hitCells,
      shapeCells: sp.shapeCells,
      targets: sp.targets,
      units: allUnits.value,
      kernelCellCount,
    })
    if (hs.cells) cellsText = hs.cells
    if (hs.units) unitsText = hs.units
    if (hs.unitNames) unitNamesText = hs.unitNames
    // 判据 4：hit_cells 比 shape_cells 还多 = 网关语义被改坏；显式报异常，两个字段都不采用
    if (hs.anomaly) {
      cellsText = PREVIEW_SHAPE_ANOMALY_TEXT
      unitsText = ''
      unitNamesText = ''
    }
    // 真保护：shape_cells 应等于内核枚举格数；hit_cells 必须是 shape 的子集。不等才 warn，且每次请求只叫一次。
    const needsWarn = hs.mismatch || hs.anomaly
      || (sp.hitCells.length > 0 && sp.shapeCells.length > 0
        && !crossCheckHitCells({ hitCells: sp.hitCells, shapeCells: sp.shapeCells }).ok)
    if (needsWarn && _previewParityWarnedKey !== sp.key) {
      _previewParityWarnedKey = sp.key
      const cc = crossCheckHitCells({ hitCells: sp.hitCells, shapeCells: sp.shapeCells })
      console.warn('[preview-parity] 预览覆盖率异常：', {
        anomaly: hs.anomaly,
        shape_cells: sp.shapeCells.length, 内核覆盖: kernelCellCount,
        hit_cells: sp.hitCells.length, 脱离覆盖的受击格: cc.stray, key: sp.key,
      })
    }
    // 信息行（不是警告）：覆盖 M 格，其中 N 格有单位
    const baseNote = sp.note || note
    note = hs.anomaly
      ? `${PREVIEW_SHAPE_ANOMALY_TEXT}：hit_cells 格数多于 shape_cells，本卡不采用任一字段；以实际结算为准`
      : `${baseNote}${coverageNoteSuffix(hs)}`
    damageSource = sp.source
  } else if (spFresh && sp.status === 'loading') {
    damageText = DAMAGE_PREVIEW_PENDING_TEXT
    damageReason = sp.damageReason
    note = '等待服务端只读干跑（不扣 AP/HP、不写战报、不吃骰子序列）'
  } else if (spFresh && sp.status === 'err') {
    // 404 是「正确的拒绝」（目标隐匿/不可见），不能做成故障语气
    damageText = sp.damageReason === PREVIEW_TARGET_INVISIBLE_TEXT ? sp.damageReason : DAMAGE_PREVIEW_UNAVAILABLE_TEXT
    damageReason = sp.damageReason
    note = sp.damageReason === PREVIEW_TARGET_INVISIBLE_TEXT
      ? '目标当前不可见 → 不给估算（这是正确拒绝，不是故障）'
      : `预览不可用 → ${sp.damageReason}；以实际结算为准`
  }
  // 卡片锚点 = 目标单位脚底（画布局部坐标），实测尺寸后再翻转/夹紧
  const anchor = unitCanvasPos(target)
  const el = previewCardEl.value
  const width = el?.offsetWidth || 208
  const height = el?.offsetHeight || 148
  const res = clampAnchoredLayer({
    anchorX: anchor.x,
    anchorY: anchor.y,
    width,
    height,
    bounds: layerBounds(),
    offset: 18,
    pad: 10,
  })
  // 伤害构成：只在拿到服务端权威 formula 时出现；同一请求 key 内保留展开状态，换目标自动收起
  const nextRows = (spFresh && sp.status === 'ok' && Array.isArray(sp.formulaRows)) ? sp.formulaRows : []
  const nextFormulaKey = spFresh && sp.status === 'ok' ? sp.key : ''
  const formulaOpen = !!nextFormulaKey && nextFormulaKey === previewCard.value.formulaKey
    ? previewCard.value.formulaOpen
    : false
  previewCard.value = {
    visible: true,
    x: res.x,
    y: res.y,
    title: `${skill ? (skill.name || '技能') : '普通攻击'} → ${target.name || '目标'}`,
    cells: cellsText,
    units: unitsText,
    unitNames: unitNamesText,
    damageText,
    damageReason,
    note,
    source: damageSource,
    formulaRows: nextRows,
    formulaOpen,
    formulaKey: nextFormulaKey,
  }
}

/** 「伤害构成」展开/收起：卡片是 pointer-events:none，只有这个按钮单独放开点击 */
function togglePreviewFormula() {
  previewCard.value = { ...previewCard.value, formulaOpen: !previewCard.value.formulaOpen }
  nextTick(recalcPreviewCard) // 高度变了要重新夹紧，否则展开后会溢出画布
}
// 目标 / 技能 / 方向 / 相机变化都重算（尺寸变化要等 DOM 渲染完再量 → nextTick）
watch(
  () => [previewTargetUnit.value?.q, previewTargetUnit.value?.r, selectedAttackSkill.value?.id, selectedAoeDir.value, actionMode.value],
  () => { if (!previewTargetUnit.value) { previewCard.value = { ...previewCard.value, visible: false }; return } nextTick(recalcPreviewCard) },
)
watch(
  () => [hexGrid.value?.scale, hexGrid.value?.offsetX, hexGrid.value?.offsetY],
  () => { if (previewCard.value.visible) nextTick(recalcPreviewCard) },
)

/** 悬停：本地记录 (q,r)，用于预览卡；引擎本身不发 hover 事件，故在此用它的拾取器换算 */
let _hoverRaf = 0
function onCanvasMouseMove(e) {
  // 指针落在预览卡上（例如去点「伤害构成」）→ 冻结悬停换算：
  // 否则卡片一出现就跟着指针换目标，展开的区块根本点不到。
  const et = e?.target
  if (previewCardEl.value && et && typeof previewCardEl.value.contains === 'function' && previewCardEl.value.contains(et)) return
  if (_hoverRaf) return // 每帧最多换算一次（mousemove 频率远高于 60fps）
  const cx = e?.clientX
  const cy = e?.clientY
  if (cx === undefined || cy === undefined) return
  _hoverRaf = requestAnimationFrame(() => {
    _hoverRaf = 0
    try {
      const hex = hexGrid.value?.getHexAtEvent?.({ clientX: cx, clientY: cy })
      hoveredHex.value = (hex && Number.isFinite(hex.q) && Number.isFinite(hex.r)) ? { q: hex.q, r: hex.r } : null
    } catch (_) { hoveredHex.value = null }
  })
}
function onCanvasMouseLeave() {
  hoveredHex.value = null
  if (previewCard.value.visible) previewCard.value = { ...previewCard.value, visible: false }
}

// ---------- S4-4 双色移动环：MOVE 行动点是否还剩 ----------
// 行动点耗尽 → 不再画范围环（旧行为是照画，点下去必被后端拒）
const unitMoveApLeft = computed(() => {
  const ap = selectedUnit.value?.action_points
  if (!ap || typeof ap !== 'object') return 1
  const v = Number(ap.MOVE)
  return Number.isFinite(v) ? v : 1
})

// ---------- S4-3 敌方威胁范围层（几何事实，不是 AI 计划）----------
// 证据链：battle.aiActions 只在网关内部写（backend-gateway/src/routes/combat.ts:497/537/569/592），
// serializeStateForViewer 白名单从不下发 → 前端没有「AI 下回合计划」的权威数据。
// 故本层只画「敌方以当前站位与当前射程直接覆盖到的格」（数据层见 battle/threatRange.js）。
// 不推算移动后攻击、不估算冷却/资源、未命中格一律不画。
// 视觉权重（团队裁定）：移动模式下降透明度到 0.45（移动环是主信息），**不隐藏** ——
// 移动时恰恰最需要知道「走到这格会被几个敌人覆盖」；战术模式无移动环抢视觉，保持全亮。
const THREAT_ALPHA_MOVE_MODE = 0.45
const threatLayerAlpha = computed(() => (actionMode.value === 'move' ? THREAT_ALPHA_MOVE_MODE : 1))
const isGodView = computed(() => {
  const myId = userStore.user?.id || user.value?.id
  const hostId = battleState.value?.hostId
  const role = (user.value?.role || '').toString().toLowerCase()
  return !!((hostId && myId && String(hostId) === String(myId)) || ['dominator', 'referee'].includes(role))
})
function isOwnSideUnit(u) {
  if (!u) return false
  const myId = userStore.user?.id || user.value?.id
  if (u.ownerId && myId && String(u.ownerId) === String(myId)) return true
  const myRole = getFactionRole(myFaction.value)
  const unitRole = u.role || getFactionRole(u.faction)
  return !!(myRole && unitRole && unitRole === myRole)
}
/** 只在「我方单位被选中」时出现（团队裁定：地图不常年挂花） */
const threatLayerActive = computed(() => {
  const su = selectedUnit.value
  if (!su) return false
  if (isDeployPhase.value) return false
  return isOwnSideUnit(su)
})
/** 威胁来源：非我方、未阵亡、非隐匿未破者（隐匿中的敌人不可见，纳入即等于泄漏其站位） */
const threatEnemies = computed(() => {
  if (!threatLayerActive.value) return []
  const su = selectedUnit.value
  return (allUnits.value || []).filter((u) => {
    if (!u || u.q === undefined || u.r === undefined) return false
    if (isUnitDead(u)) return false
    if (su && String(u.id ?? u.unitId) === String(su.id ?? su.unitId)) return false
    if (isOwnSideUnit(u)) return false
    if (u.stealth === true && !isGodView.value) return false
    return true
  })
})
const threatMap = computed(() => buildThreatMap({
  enemies: threatEnemies.value,
  width: gridWidth.value,
  height: gridHeight.value,
}))
const threatLegendVisible = computed(() => threatLayerActive.value && threatMap.value.cellCount > 0)
/** 悬停格被几个敌单位覆盖：直接列出单位名，不做任何「可能被覆盖」的推断 */
const threatHoverText = computed(() => {
  if (!threatLayerActive.value) return ''
  const h = hoveredHex.value
  if (!h) return ''
  const entry = threatMap.value?.cells?.get(`${h.q},${h.r}`)
  return entry ? coverageText(entry) : ''
})

// ---------- S4-6 动作经济三色标记 ----------
const actionPointChips = computed(() => apChips(selectedUnit.value))

// ---------- S4-5 日志展开 ----------
const expandedLogIds = ref(new Set())
function isLogExpanded(entry) {
  return !!entry && expandedLogIds.value.has(entry._id)
}
function toggleLogExpanded(entry) {
  if (!entry || entry._id === undefined) return
  const next = new Set(expandedLogIds.value)
  if (next.has(entry._id)) next.delete(entry._id)
  else next.add(entry._id)
  expandedLogIds.value = next
}
/** 详情行：把 entry.detail 里的扁平字段翻译成中文行；破隐行额外给坐标/原因/事件时刻 */
function logDetailRows(entry) {
  const rows = []
  const d = entry?.detail && typeof entry.detail === 'object' ? entry.detail : null
  if (entry?.type) rows.push({ k: '类型', v: entry.type })
  if (entry?.time) rows.push({ k: '时间', v: entry.time })
  if (d) {
    const labelMap = { q: '坐标 Q', r: '坐标 R', reason: '原因', unitId: '单位', unitName: '单位名', at: '事件时刻', skill: '技能', dmg: '伤害', type: '服务端类型' }
    for (const [k, v] of Object.entries(d)) {
      if (v === null || v === undefined || v === '') continue
      if (typeof v === 'object') continue
      let val = String(v)
      if (k === 'at' && Number.isFinite(Number(v))) val = new Date(Number(v)).toLocaleTimeString()
      if (k === 'reason') val = `${v}（${revealReasonText(v)}）`
      rows.push({ k: labelMap[k] || k, v: val })
    }
  }
  if (!d || Object.keys(d).length === 0) rows.push({ k: '详情', v: '本条无附加字段' })
  return rows
}


// 阵营轮转门控：unit 是否为当前行动角色（不再以势力键比较）
function isMyTurn(unit) {
  const af = battleState.value?.activeFaction
  if (!af) return true
  // 单人托管（所有单位同属一个 owner）→ 沙盒模式，放开阵营轮转门控，允许任意一方随时行动
  const us = battleState.value?.units
  if (us) {
    const list = Array.isArray(us) ? us : Object.values(us)
    const owners = new Set(list.map(u => u.ownerId).filter(Boolean))
    if (owners.size <= 1) return true
  }
  return getFactionRole(unit?.faction) === af
}

async function executeMove(tq, tr) {
  if (!selectedUnit.value) return
  const unit = selectedUnit.value
  const fromQ = unit.q, fromR = unit.r

  // Phase 3: 平滑位移 — 先发起 API，成功后沿 path 逐段行走 + 动态朝向
  try {
    const resp = await combatAPI.move(route.params.id, { unitId: String(unit.id), target_q: tq, target_r: tr })
    if (resp?.success === false || resp?.error) {
      throw new Error(resp.error || '移动失败')
    }
    if (resp?.ambushed) {
      ambushAlert.value = true
      freezeQueue() // 伏击红警期间冻结状态消费，防止推送撕裂动画
      stateFrozen.value = true // 模块4：冻结期间刷新状态直接提交，避免门控延迟 QTE/红警
      setTimeout(() => { ambushAlert.value = false; unfreezeQueue(); stateFrozen.value = false }, 2500)
    }
    const fromCoord = formatCoord(fromQ, fromR)
    const toCoord = formatCoord(tq, tr)
    addLog('move', `${unit.name} 从 ${fromCoord} 移动到 ${toCoord}`)
    actionMode.value = null

    // 阶段一：沿后端返回的路径逐段行走 + 切换七视图
    let lastDir = null
    const path = (resp?.path && resp.path.length >= 2) ? resp.path : [{ q: fromQ, r: fromR }, { q: tq, r: tr }]
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1]
      const segDir = computeDirection(a.q, a.r, b.q, b.r)
      if (segDir !== null) {
        setUnitVisual(unit.unitId || unit.id, segDir, 'move')
        lastDir = segDir
      }
      const { flatX: ax, flatY: ay } = pointyTopCenter(a.q, a.r, HEX_RADIUS, spacingH, spacingV)
      const { flatX: bx, flatY: by } = pointyTopCenter(b.q, b.r, HEX_RADIUS, spacingH, spacingV)
      await lerpSegment(unit.id, { flatX: ax, flatY: ay }, { flatX: bx, flatY: by }, 220)
    }
    stopLerpAnimation(unit.id)
    await refreshState()
    // 规则3：保留最后一步朝向，不重置回正面 0
    setUnitVisual(unit.unitId || unit.id, lastDir ?? 0, 'idle')
  } catch (e) {
    addLog('error', `移动失败: ${e.response?.data?.error || e.message}`)
    stopLerpAnimation(unit.id)
    setUnitVisual(unit.unitId || unit.id, 0, 'idle')
    cancelAction()
  }
}

// 单段 lerp 的 Promise 封装（供逐段行走）
function lerpSegment(unitId, from, to, duration) {
  return new Promise((resolve) => {
    startLerpAnimation(unitId, from, to, duration, () => resolve())
  })
}

// ===== 跳过战术环节 =====
async function executeSkipTactical() {
  if (!selectedUnit.value) return
  try {
    await combatAPI.action(route.params.id, {
      actionType: 'skip_tactical',
      params: { unitId: String(selectedUnit.value.id) }
    })
    addLog('action', `${selectedUnit.value.name} 跳过战术环节${selectedUnit.value.faction === 'maxion' ? '（移动后可恢复隐匿）' : ''}`)
    actionMode.value = null
    await refreshState()
  } catch (e) {
    addLog('error', `跳过失败: ${e.response?.data?.error || e.message}`)
    cancelAction()
  }
}

// ===== 跳过移动 =====
async function executeSkipMove() {
  if (!selectedUnit.value) return
  try {
    await combatAPI.action(route.params.id, {
      actionType: 'skip_move',
      params: { unitId: String(selectedUnit.value.id) }
    })
    addLog('action', `${selectedUnit.value.name} 跳过移动${selectedUnit.value.concealRestorePending ? '，恢复隐匿' : ''}`)
    actionMode.value = null
    await refreshState()
  } catch (e) {
    addLog('error', `跳过失败: ${e.response?.data?.error || e.message}`)
    cancelAction()
  }
}

// ===== 坐标跳转 =====
function letterToCol(letter) {
  const l = String(letter).toUpperCase().trim()
  if (l.length === 0 || l.charCodeAt(0) < 65 || l.charCodeAt(0) > 90) return -1
  if (l.length === 1) return l.charCodeAt(0) - 65
  if (l.length === 2) {
    return (l.charCodeAt(0) - 65 + 1) * 26 + (l.charCodeAt(1) - 65)
  }
  return -1
}
async function doJump(factionKey) {
  if (!selectedUnit.value) return
  const state = jumpStates[factionKey]
  if (!state) return
  const tq = letterToCol(state.q)
  const tr = parseInt(state.r)
  if (tq < 0 || isNaN(tr)) {
    addLog('error', '请输入有效的坐标（Q=字母如A/B/C，R=数字如0/1/2）')
    return
  }
  try {
    await combatAPI.jumpTo(route.params.id, {
      unitId: String(selectedUnit.value.id),
      target_q: tq,
      target_r: tr
    })
    addLog('move', `${selectedUnit.value.name} 跳转到 ${state.q.toUpperCase()}${tr}`)
    jumpVisible[factionKey] = false
    clearJump(factionKey)
    await refreshState()
  } catch (e) {
    addLog('error', `跳转失败: ${e.response?.data?.error || e.message}`)
  }
}

// 胜利条件标签
function victoryLabel(info) {
  if (!info) return '全歼'
  const labels = {
    annihilate: '全歼敌方',
    assassinate: '刺杀ACE',
    destroy_facility: '摧毁设施',
    hold_position: '坚守阵地',
    capture: '占领据点'
  }
  return (info.victory_conditions || ['annihilate']).map(c => labels[c] || c).join(' / ')
}

async function executeAttack(target) {
  if (!selectedUnit.value) return
  const attacker = selectedUnit.value
  if (!isMyTurn(attacker)) {
    addLog('warn', `当前行动阵营为 ${battleState.value?.activeFaction}，无法攻击`)
    showBlockedAttackReport(attacker, target)
    return
  }
  // H1 决斗预检：前端驱动（后端 /attack 不做预检），可决斗则弹窗让用户抉择
  try {
    const duelRes = await combatAPI.duelCheck(route.params.id, {
      casterUnitId: String(attacker.id),
      targetUnitId: String(target.id),
    })
    if (duelRes.data?.canDuel) {
      reactionUI.duel = {
        attackerId: String(attacker.id),
        defenderId: String(target.id),
        attackerName: attacker.name,
        defenderName: target.name,
      }
      return
    }
  } catch (e) {
    // 预检失败降级为普通攻击
  }
  await performPlainAttack(attacker, target)
}

// 普通攻击结算（决斗取消时复用）
async function performPlainAttack(attacker, target) {
  try {
    const attackType = isBasicRanged(attacker) ? 'ranged' : 'melee'
    const result = await combatAPI.attack(route.params.id, {
      attacker_id: String(attacker.id),
      target_id: String(target.id),
      attack_type: attackType,
    })

    // Phase 28-D: 攻击后更新攻击者朝向（后端计算并返回）
    if (result.data?.attacker_direction) {
      setUnitVisual(attacker.unitId || attacker.id, result.data.attacker_direction, 'attack')
    } else {
      // 兜底：前端计算朝向
      const dir = computeDirection(attacker.q, attacker.r, target.q, target.r)
      if (dir !== null) setUnitVisual(attacker.unitId || attacker.id, dir, 'attack')
    }

    if (result.data?.surprise_triggered) {
      addLog('action', `⚡ 奇袭触发！${attacker.name} vs ${target.name}`)
      enqueueEffect('burst', target.q, target.r, target.faction)   // 模块4：奇袭爆闪
    } else {
      addLog('attack', `${attacker.name} 攻击 ${target.name} → 伤害 ${result.data?.combat_result?.final_damage ?? result.data?.combat_result?.damage ?? '?'}`)
    }
    enqueueEffect('muzzle', attacker.q, attacker.r, attacker.faction) // 模块4：开火闪光
    actionMode.value = null
    await handleAttackResponse(result, attacker, target)
  } catch (e) {
    addLog('error', `攻击失败: ${e.response?.data?.error || e.message}`)
    cancelAction()
  }
}

// 消费 /attack 回传的反应事件，填充弹窗 UI
async function handleAttackResponse(result, attacker, target) {
  await refreshState()
  const data = result.data || {}
  const events = data.reaction_events || []
  for (const ev of events) {
    if (ev.evt === 'execute_lethal') {
      const tName = unitNameById(ev.payload?.targetId) || target?.name || '目标'
      reactionUI.execute = { ...ev.payload, targetName: tName }
      addLog('action', `☠️ 斩杀！${tName} 被处决`)
    } else if (ev.evt === 'reactivate') {
      const uName = unitNameById(ev.payload?.unitId) || attacker?.name || '单位'
      reactionUI.reactivate = { ...ev.payload, name: uName }
      addLog('action', `🔄 再动！${uName} 行动点已重置`)
    }
  }
  // ★ 时机通电显示：消费后端 reaction_log（[pre_attack] 决斗/专注射射留痕、[on_damage_taken] 抗性减伤等）入战报
  if (Array.isArray(data.reaction_log) && data.reaction_log.length) {
    data.reaction_log.forEach((m) => addLog('action', m))
  }
  if (data.lucky_effect) reactionUI.lucky = data.lucky_effect
  if (data.pending_snatch) {
    const ps = data.pending_snatch
    reactionUI.snatch = { ...ps, attackerName: unitNameById(ps.attackerId), targetName: unitNameById(ps.targetId) }
  }
  if (data.pending_reaction) {
    const pr = data.pending_reaction
    reactionUI.cover = {
      ...pr,
      attackerName: unitNameById(pr.attackerId),
      victimName: unitNameById(pr.victimId),
      helperName: unitNameById(pr.helperId),
    }
  }
  // 实时胜利结算：后端 evaluateVictory 命中 → 弹出胜利遮罩
  if (data.victory && data.victory.victory) {
    battleResult.value = data.victory
    addLog('action', `🏆 战斗结束：${data.victory.winner} 获胜（${data.victory.condition}）`)
  }
  // Phase 31: 战斗结算弹窗（双方机体视图 + HP + 伤害公式）
  // 系统级兜底：优先用显式传入的单位，其次用后端回显的 id 从刷新后的战局解析，
  // 避免任何调用路径漏传参数导致弹窗单位错乱（攻击方/阵营/图片全部回退）。
  const aId = String(attacker?.id || attacker?.unitId || data.attacker_id || '')
  const dId = String(target?.id || target?.unitId || data.target_id || '')
  const aUnit = allUnits.value.find(u => String(u.id) === aId) || attacker || {}
  const dUnit = allUnits.value.find(u => String(u.id) === dId) || target || {}
  attackReport.value = {
    blocked: false,
    attacker: unitSnapshot(aUnit),
    target: unitSnapshot(dUnit),
    formula: data.combat_result?.formula || null,
    finalDamage: data.combat_result?.final_damage ?? 0,
    dodged: data.combat_result?.dodged ?? false,
    sizeBanner: data.combat_result?.sizeBanner || null,
    sizeTactic: data.combat_result?.sizeTactic || null,
    // ★ Phase 32-AOE：多目标结算（地图炮/AOE 命中全体）
    //   后端 targets[] 含 {unitId,q,r,finalDamage,statusEffects}，转 AttackReportModal 期望的 aoeTargets[{name,damage,status}]
    aoeTargets: (Array.isArray(data.combat_result?.targets) ? data.combat_result.targets : []).map((t) => ({
      name: unitNameById(t.unitId) || `单位(${t.q},${t.r})`,
      damage: Number(t.finalDamage) || 0,
      status: (Array.isArray(t.statusEffects) && t.statusEffects.length)
        ? t.statusEffects.map((s) => `${s.status}${s.stacks && s.stacks > 1 ? '×' + s.stacks : ''}`).join('、')
        : '',
    })),
    targets: Array.isArray(data.combat_result?.targets) ? data.combat_result.targets : null,
    hitCount: data.combat_result?.hit_count ?? 0,
    aoeMode: data.combat_result?.aoe_mode || null,
  }
  showAttackReport.value = true
}

function unitNameById(id) {
  if (id === undefined || id === null) return ''
  const u = allUnits.value.find(x => String(x.id) === String(id))
  return u?.name || ''
}

// ===== 弹窗决策回调 =====
async function confirmDuel() {
  const d = reactionUI.duel
  reactionUI.duel = null
  try {
    const res = await combatAPI.resolveDuel(route.params.id, {
      casterUnitId: d.attackerId,
      targetUnitId: d.defenderId,
    })
    addLog('action', `⚔️ 决斗！${d.attackerName} vs ${d.defenderName} → ${res.data?.outcome || res.data?.duelLog || '结算完成'}`)
  } catch (e) {
    addLog('error', `决斗失败: ${e.response?.data?.error || e.message}`)
  }
  await refreshState()
}
async function cancelDuel() {
  const d = reactionUI.duel
  reactionUI.duel = null
  const attacker = allUnits.value.find(u => String(u.id) === d.attackerId)
  const target = allUnits.value.find(u => String(u.id) === d.defenderId)
  if (attacker && target) await performPlainAttack(attacker, target)
}
async function resolveSnatch(accept) {
  const s = reactionUI.snatch
  reactionUI.snatch = null
  try {
    await combatAPI.resolveSnatch(route.params.id, {
      casterUnitId: s.attackerId,
      targetUnitId: s.targetId,
      accept,
    })
  } catch (e) {
    addLog('error', `抢夺结算失败: ${e.response?.data?.error || e.message}`)
  }
  await refreshState()
}
async function resolveCover(choice) {
  const c = reactionUI.cover
  reactionUI.cover = null
  try {
    await combatAPI.resolveCover(route.params.id, { choice })
  } catch (e) {
    addLog('error', `援助结算失败: ${e.response?.data?.error || e.message}`)
  }
  await refreshState()
}
function closeExecute() { reactionUI.execute = null }
function closeReactivate() { reactionUI.reactivate = null }
function closeLucky() { reactionUI.lucky = null }


// ===== Phase8: 手动掷骰系统（掷骰逻辑统一走 diceUtil，与后端 diceService 语义一致）=====
function parseDiceType(diceStr) { return parseDiceTypeUtil(diceStr) }
function rollDice(diceStr) { return rollDiceUtil(diceStr) }

function maybeInterceptManualRoll(target, skill) {
  const cfg = glossarySkills.value || {}
  let skillCfg = null
  for (const [k, v] of Object.entries(cfg)) {
    if (v.label === skill.name || v.label === skill.label) { skillCfg = v; break }
  }
  if (!skillCfg || !skillCfg.is_manual_roll) return false
  
  diceRollState.active = true
  diceRollState.skillName = skillCfg.label || skill.name
  diceRollState.skillConfig = skillCfg
  diceRollState.unitId = selectedUnit.value?.id
  diceRollState.targetId = target.id
  diceRollState.diceType = skillCfg.dice_type || '1d6'
  diceRollState.successLine = skillCfg.success_line ?? 4
  diceRollState.bonusDamage = skillCfg.success_bonus_damage ?? 0
  diceRollState.animationPhase = 'idle'
  diceRollState.rollResult = 0
  diceRollState.isSuccess = false
  diceRollState.pendingAttackPayload = { target, skill }
  addLog('dice', `[掷骰拦截] ${skillCfg.label || skill.name} 需要手动摇骰！点击骰子或按空格`)
  hexGrid.value?.redraw()
  return true
}

function startDiceRoll() {
  if (diceRollState.animationPhase !== 'idle') return
  diceRollState.animationPhase = 'rolling'
  let tick = 0
  diceRollState.rollAnimTimer = setInterval(() => {
    diceRollState.rollResult = rollDice(diceRollState.diceType)
    tick++
    if (tick >= 10) {
      clearInterval(diceRollState.rollAnimTimer)
      diceRollState.rollResult = rollDice(diceRollState.diceType)
      diceRollState.isSuccess = diceRollState.rollResult >= diceRollState.successLine
      diceRollState.animationPhase = 'result'
      addLog('dice', `结果: ${diceRollState.rollResult} [${diceRollState.isSuccess ? 'SUCCESS' : 'FAIL'}] 成功线${diceRollState.successLine}`)
    }
  }, 50)
}

async function resolveDiceRoll() {
  if (diceRollState.animationPhase === 'idle') { startDiceRoll(); return }
  if (diceRollState.animationPhase === 'rolling') {
    clearInterval(diceRollState.rollAnimTimer)
    diceRollState.rollResult = rollDice(diceRollState.diceType)
    diceRollState.isSuccess = diceRollState.rollResult >= diceRollState.successLine
    diceRollState.animationPhase = 'result'
    return
  }
  const { pendingAttackPayload, isSuccess, bonusDamage } = diceRollState
  if (!pendingAttackPayload) return
  const payload = {
    attacker_id: String(selectedUnit.value?.id),
    target_id: String(pendingAttackPayload.target.id),
    attack_type: 'skill',
    _dice_result: {
      roll: diceRollState.rollResult,
      dice_type: diceRollState.diceType,
      success_line: diceRollState.successLine,
      is_success: isSuccess,
      bonus_damage: isSuccess ? bonusDamage : 0,
    }
  }
  // 系统级：始终下发全部身份标识（id/key/name），交由后端按任意一种解析，不再因非 UUID 而丢弃 skill_id
  payload.skill_id = pendingAttackPayload.skill.id ?? null
  payload.skill_key = pendingAttackPayload.skill.key ?? pendingAttackPayload.skill.skill_key ?? null
  payload.skill_name = pendingAttackPayload.skill.name ?? null
  try {
    const result = await combatAPI.attack(route.params.id, payload)
    handleAttackResponse(result, selectedUnit.value, pendingAttackPayload.target) // 掷骰技能攻击也弹结算画面（含未命中/伤害0），便于核对数值
    const dmg = result.data?.combat_result?.final_damage ?? result.data?.combat_result?.damage ?? result.data?.damage ?? '?'
    if (isSuccess) {
      addLog('attack', `${selectedUnit.value?.name} [${diceRollState.skillName}] SUCCESS! 掷${diceRollState.rollResult}>=${diceRollState.successLine}, +${bonusDamage}加成 -> 伤害${dmg}`)
    } else {
      addLog('attack', `${selectedUnit.value?.name} [${diceRollState.skillName}] 掷${diceRollState.rollResult}<${diceRollState.successLine} -> 伤害${dmg}`)
    }
  } catch (e) {
    addLog('error', `技能攻击失败: ${e.response?.data?.error || e.message}`)
  }
  diceRollState.active = false
  diceRollState.animationPhase = 'idle'
  diceRollState.pendingAttackPayload = null
  actionMode.value = null
  selectedAttackSkill.value = null
  await refreshState()
}

function cancelDiceRoll() {
  if (diceRollState.rollAnimTimer) clearInterval(diceRollState.rollAnimTimer)
  diceRollState.active = false
  diceRollState.animationPhase = 'idle'
  diceRollState.pendingAttackPayload = null
  hexGrid.value?.redraw()
}

async function loadGlossaryConfigForDice() {
  try {
    const res = await glossaryAPI.getConfig()
    if (res.data?.skills) glossarySkills.value = res.data.skills
  } catch (e) { /* silent */ }
}

async function executeSkillAttack(target, skill) {
  if (!selectedUnit.value) return
  const attacker = selectedUnit.value
  // ★ 2026-12-07 施放路由分流（唯一判定入口 battle/skillTaxonomy.isSkillDispatchSkill）：
  //   需要 /skill 的词条（投掷等范围减益、非自身 buff/heal）必须**先于**掷骰拦截处理，
  //   否则会落到下面的 /attack —— 后者用 buildSkillDef 重建通用攻击 def，丢掉
  //   aoe / aoe_origin / target_filter / roll，打出假伤害且一个状态都挂不上。
  if (isSkillDispatchSkill(skill)) {
    await castTargetedSkill(skill, target)
    return
  }
  // Phase8: 手动掷骰拦截
  if (maybeInterceptManualRoll(target, skill)) return
  try {
    const attackPayload = {
      attacker_id: String(attacker.id),
      target_id: String(target.id),
      attack_type: 'skill',
    }
    // 系统级：始终下发全部身份标识（id/key/name），交由后端按任意一种解析，不再因非 UUID 而丢弃 skill_id
    attackPayload.skill_id = skill.id ?? null
    attackPayload.skill_key = skill.key ?? skill.skill_key ?? null
    attackPayload.skill_name = skill.name ?? null
    // ★ 地图炮方向选择：显式方向（1-6）随攻击下发；不选则后端按主目标方向自动量化
    if (isMapCannon.value && selectedAoeDir.value != null) attackPayload.aoe_dir = selectedAoeDir.value
    const result = await combatAPI.attack(route.params.id, attackPayload)
    handleAttackResponse(result, attacker, target) // 技能攻击也弹结算画面（含未命中/伤害0），便于核对数值
    const dmg = result.data?.combat_result?.final_damage ?? result.data?.combat_result?.damage ?? result.data?.damage ?? '?'
    addLog('attack', `${attacker.name} 使用 [${skill.name}] 攻击 ${target.name} → 伤害 ${dmg}`)
    actionMode.value = null
    selectedAttackSkill.value = null
    selectedAoeDir.value = null
    await refreshState()
  } catch (e) {
    addLog('error', `技能攻击失败: ${e.response?.data?.error || e.message}`)
    cancelAction()
  }
}

async function endTurn() {
  try {
    const res = await combatAPI.endTurn(route.params.id)
    if (res && res.data && res.data.victory && res.data.victory.victory) {
      battleResult.value = res.data.victory
      addLog('action', `🏆 战斗结束：${res.data.victory.winner} 获胜（${res.data.victory.condition}）`)
    }
    addLog('turn', '===== 回合结束 =====')
    await refreshState()
  } catch (e) {
    addLog('error', `结束回合失败: ${e.response?.data?.error || e.message}`)
  }
}

async function refreshState() {
  const { data } = await combatAPI.getBattleState(route.params.id)
  const rawState = data.battle || data
  const newState = normalizeBattleState(rawState)
  // 模块4：比对旧/新战局，受击推送特效；特效播放期间延迟提交硬数值(HP/AP)。
  const effects = diffBattleEffects(battleState.value, newState)
  if (effects.length && !stateFrozen.value) {
    effects.forEach(e => enqueueEffect(e.type, e.q, e.r, e.faction))
    // 仅保留最新一次拉取，避免快速连续刷新时旧快照后提交
    _pendingRaw = rawState
    if (!_commitTimer) _commitTimer = setTimeout(flushCommit, GATE_MS)
  } else {
    commitState(rawState)
  }
}
// 模块4：真正把战局落盘到 battleState（含派生状态同步、精灵/lerp 清理、配置加载）
function commitState(rawState) {
  const rawMap = rawState?.map
  console.log('[refreshState] map keys:', rawMap ? Object.keys(rawMap) : 'undefined', '| units count:', Object.keys(rawState?.units || {}).length)
  battleState.value = normalizeBattleState(rawState)
  // 同步后端角色映射（faction→role），保证前端门控与后端一致（含 unknow 等异常势力默认 attack）
  if (rawState?.factionRoles) factionRoles.value = rawState.factionRoles
  // Preserve selection if unit still exists
  if (selectedUnit.value) {
    const found = allUnits.value.find(u => u.id === selectedUnit.value.id)
    if (found) selectedUnit.value = found
    else selectedUnit.value = null
  }
  // Phase 28-D: 从后端数据同步 direction，全局刷新后恢复 idle
  // 优先使用后端 unit.direction，其次保留前端视觉状态
  const allUnitIds = allUnits.value.map(u => u.id)
  allUnits.value.forEach(u => {
    if (u.id !== undefined) {
      const existing = unitSpriteState.get(u.id) || {}
      const dir = (u.direction !== undefined) ? u.direction : existing.direction ?? 0
      unitSpriteState.set(u.id, { direction: dir, actionState: 'idle' })
    }
  })
  // 清除已不在场上单位的 lerp 状态
  unitLerpState.forEach((_, id) => {
    if (!allUnitIds.includes(id)) unitLerpState.delete(id)
  })
  // 刷新词条库配置（确保战场显示最新数值）
  loadGlossaryConfig().catch(() => {})
  loadViewConfig().catch(() => {})
  // 加载阵营冷却和胜利条件
  loadFactionRoles(); loadFactionCooldowns().catch(() => {})
  loadVictoryInfo().catch(() => {})
  hexGrid.value?.redraw()
  // Batch C-2: 同步派生状态到 Pinia stores（行动点 / 战报 / 移动交互模式）
  apStore.syncFromUnit(selectedUnit.value)
  if (battleState.value?.combatLog) logStore.setLogs(battleState.value.combatLog)
  moveStore.setMode(null)
}

// ===== Batch D-4.3: 反应奇袭 QTE 控制 =====
// ★ 视角裁切兼容（网关 2026-12 起）：/state、/attack 的 interrupted 响应都走
//   serializeStateForViewer —— 观众 / 敌方视角拿到的 surprise 是「空壳」
//   （reactors: []、lockedReactorId: null、available_choices: []），只有反应者本人
//   （阵营视角，看得见自家隐匿单位）与 GM 才拿得到完整 reactors。故此处：
//     · reactors 为空 → 绝不弹 QTE（弹了就是三个全 disable 的死按钮）；
//     · 「我是不是反应者」不靠 /attack 响应，而靠 state 里 reactor 单位的 ownerId 判定。
function surpriseReactors(s) {
  if (!s) return []
  return Array.isArray(s.reactors) ? s.reactors : []
}
function openSurprise(s) {
  if (!s || !surpriseReactors(s).length) return // 空壳响应：不弹死按钮
  if (surpriseUI.value && surpriseUI.value.lockedReactorId === s.lockedReactorId && !surpriseUI.value.settled) return
  surpriseUI.value = s
  // M15：模态弹出时先打断仍在排队的表现层演出，保证 QTE 立即上屏（可中断）
  battleFx.interrupt('surprise-qte')
  // 模块4：奇袭爆闪特效（QTE 开启时推入队列）
  const reactorUnit = allUnits.value.find(u => String(u.id) === String(s.lockedReactorId))
  if (reactorUnit) enqueueEffect('burst', reactorUnit.q, reactorUnit.r, reactorUnit.faction)
  const ms = s.deadline ? (s.deadline - Date.now()) : 10000
  surpriseSeconds.value = Math.max(1, Math.ceil(ms / 1000))
  if (surpriseTimer) clearInterval(surpriseTimer)
  surpriseTimer = setInterval(() => {
    surpriseSeconds.value -= 1
    if (surpriseSeconds.value <= 0) {
      clearInterval(surpriseTimer); surpriseTimer = null
      submitSurprise('giveup') // 超时自动放弃（服务端亦会强平）
    }
  }, 1000)
}
function closeSurprise() {
  if (surpriseTimer) { clearInterval(surpriseTimer); surpriseTimer = null }
  surpriseUI.value = null
  // screenToneOn 为 computed（pendingSurprise 清除后自动熄灭），无需手动复位
}
async function submitSurprise(choice, skillId) {
  const s = surpriseUI.value
  if (!s) return
  closeSurprise()
  try {
    const resp = await combatAPI.surpriseChoice(route.params.id, { unitId: s.lockedReactorId, choice, skill_id: skillId || null })
    logSurpriseOutcome(choice, resp?.data, s)
  } catch (e) {
    console.warn('[surprise] 提交失败', e?.message || e)
  }
  refreshState()
}

/**
 * 奇袭结算 → 专属战报（M14 顺手补，team-lead 批准）。
 *
 * 口径（来自 gateway-fix2 实测响应，见 battle/surpriseOutcome.js 顶部）：
 *   · 伤害只认 combat_result.final_damage（落血值，含黑骰加成）；
 *     引擎 message 里的数字是未加成 base，绝不拿来展示；
 *   · 骰面只认 ambushRoll，缺省就只报伤害；
 *   · reactorStealthBroke **不在这里写破隐行** —— 后端已写 combatLog `stealth_break`，
 *     走 combatLog 通道（坐标+5s 时间窗去重）即可，避免同一破隐撞成两行。
 */
function logSurpriseOutcome(choice, data, surpriseSnapshot) {
  if (!data) return
  const cr = data.combat_result
  if (!cr) return // giveup / 无结算：不编造战报
  const kind = String(cr.kind || choice || '').toLowerCase()
  // 目标解析：counter 打「原攻击方」(attackerId)，replace 代打「原目标」(defenderId)
  // 视角裁切下这两个 id 可能为 null（隐匿方被剔除）→ 显示（未知单位）而不是瞎猜
  const targetField = SURPRISE_TARGET_ROLE[kind]?.field || 'attackerId'
  const targetId = surpriseSnapshot?.[targetField] ?? null
  const targetUnit = targetId != null ? allUnits.value.find((u) => String(u.id ?? u.unitId) === String(targetId)) : null
  const outcome = buildSurpriseOutcome({
    choice,
    combatResult: cr,
    ambushRoll: data.ambushRoll,
    target: targetUnit ? { name: targetUnit.name, id: targetUnit.id ?? targetUnit.unitId } : { id: targetId },
    targetRoleLabel: SURPRISE_TARGET_ROLE[kind]?.label,
  })
  if (!outcome.ok) return
  addLog(outcome.type, outcome.message, outcome.detail)
}
// 监听推送刷新后的 surprise 字段，自动弹出/关闭 QTE（仅当当前用户为锁定反应者）
watch(() => battleState.value?.surprise || battleState.value?.pendingSurprise, (s) => {
  if (s && !s.settled && s.phase !== 'done' && s.phase !== 'settled') {
    const myId = userStore.user?.id || user.value?.id
    const reactorUnit = battleState.value?.units?.find((u) => u.unitId === s.lockedReactorId)
    if (reactorUnit && reactorUnit.ownerId === myId) {
      openSurprise(s); return
    }
  }
  closeSurprise()
}, { deep: true })

async function loadFactionCooldowns() {
  try {
    const { data } = await combatAPI.get(route.params.id + '/faction-cooldowns')
    factionCooldowns.value = data || {}
  } catch (e) { /* offline */ }
}

async function loadVictoryInfo() {
  try {
    const { data } = await combatAPI.get(route.params.id + '/victory-conditions')
    victoryInfo.value = data || null
  } catch (e) { /* offline */ }
}

// ===== Deploy (Phase 30: FSM 状态机增强) =====
// FSM 状态: IDLE → UNIT_SELECTED → DEPLOYING → IDLE
const DEPLOY_FSM = { IDLE: 'idle', UNIT_SELECTED: 'unit_selected', DEPLOYING: 'deploying' }
const deployFsmState = ref(DEPLOY_FSM.IDLE)

function startDeployUnit(unit) {
  if (!isDeployPhase.value) return
  if (deployFsmState.value === DEPLOY_FSM.DEPLOYING) return
  // 已在战场上的单位（已部署）不可重复部署
  if (unit.q !== undefined || unit.position) {
    addLog('warn', `${unit.name || 'Unit-' + unit.id} 已在战场上，无需重复部署`)
    return
  }
  selectedDeployUnit.value = unit
  deployFsmState.value = DEPLOY_FSM.UNIT_SELECTED
  addLog('info', `选择部署: ${unit.name || 'Unit-' + unit.id}`)
}

function cancelDeploySelection() {
  selectedDeployUnit.value = null
  deployFsmState.value = DEPLOY_FSM.IDLE
}

async function deployToHex(q, r) {
  if (deployFsmState.value !== DEPLOY_FSM.UNIT_SELECTED || deploying.value) return
  deployFsmState.value = DEPLOY_FSM.DEPLOYING
  deploying.value = true
  const unit = selectedDeployUnit.value
  try {
    // Phase 14: 部署前清洗装备数据
    sanitizeUnitEquipment(unit)
    await combatAPI.deployUnit(route.params.id, { unitId: String(unit.id), q, r, unit_data: unit })
    addLog('deploy', `${unit.name} 部署到 ${formatCoord(q, r)}`)
    selectedDeployUnit.value = null
    deployFsmState.value = DEPLOY_FSM.IDLE
    await refreshState()
    hexGrid.value?.redraw() // 部署后状态已更新，必须重绘棋盘才能显示新棋子
    // Remove from pool
    const idx = deployPool.value.findIndex(u => u.id === unit.id)
    if (idx >= 0) deployPool.value.splice(idx, 1)
  } catch (e) {
    addLog('error', `部署失败: ${e.response?.data?.error || e.message}`)
    deployFsmState.value = DEPLOY_FSM.IDLE
  } finally {
    deploying.value = false
  }
}

async function finishDeployment() {
  try {
    await combatAPI.endDeployment(route.params.id)
    isDeployPhase.value = false
    addLog('turn', '===== 部署完成，战斗开始 =====')
    await refreshState()
    hexGrid.value?.redraw() // 部署完成后重绘，确保终局状态即时呈现
  } catch (e) {
    addLog('error', `开始战斗失败: ${e.response?.data?.error || e.message}`)
  }
}

// ===== Init =====

// Phase 13: 清洗战场端加载的地形数据
function sanitizeBattlefieldTerrain() {
  const state = battleState.value
  if (!state) return

  // 1. 清洗 cells 数组（如果存在）
  if (state.cells && Array.isArray(state.cells)) {
    let converted = 0
    state.cells = state.cells.map(cell => {
      if (!cell) return cell
      const origTerrain = cell.terrain
      if (typeof origTerrain === 'string') {
        const sanitized = sanitizeTerrainCell(origTerrain)
        converted++
        return { ...cell, terrain: sanitized }
      }
      // 如果已经是对象但没有 terrain_id, 补充
      if (typeof origTerrain === 'object' && origTerrain && !origTerrain.terrain_id && origTerrain.terrain_hp === undefined) {
        // 可能是其他结构, 不做修改
      }
      return cell
    })
    if (converted > 0) {
      addLog('system', `[兼容] 已清洗 ${converted} 个旧版地形格子数据`)
      console.log(`[TerrainSanitizer] 已清洗 battlefield cells: ${converted} 个`)
    }
  }

  // 2. 清洗 terrain 对象（如果存在）
  if (state.terrain && typeof state.terrain === 'object') {
    let rawTerrain = typeof state.terrain === 'string' ? JSON.parse(state.terrain) : state.terrain
    // 检查是否有旧版字符串值
    const hasOldFormat = Object.values(rawTerrain).some(v => typeof v === 'string')
    if (hasOldFormat) {
      let converted = 0
      Object.entries(rawTerrain).forEach(([key, val]) => {
        if (typeof val === 'string') {
          rawTerrain[key] = sanitizeTerrainCell(val)
          converted++
        }
      })
      state.terrain = rawTerrain
      addLog('system', `[兼容] 已清洗地形 map: ${converted} 个`)
      console.log(`[TerrainSanitizer] 已清洗 battlefield terrain: ${converted} 个`)
    }
  }

  // 3. 同步清洗后的数据到本地 terrainMap (供 drawBattleScene 使用)
  if (state.terrain && typeof state.terrain === 'object') {
    const t = typeof state.terrain === 'string' ? JSON.parse(state.terrain) : state.terrain
    Object.keys(terrainMap).forEach(k => delete terrainMap[k])
    Object.entries(t).forEach(([key, val]) => {
      terrainMap[key] = val
    })
  }
}

// Phase 26: 贴图异步加载完成回调 — 模块级定义，供 onMounted 注册 / onUnmounted 清理
function handleSpriteLoaded() {
  if (hexGrid.value) {
    hexGrid.value.redraw()
  }
}

// M13: 调试角标降级为 dev-only。
// import.meta.env.DEV 在 vite 生产构建中被静态替换为 false，整段分支会被摇树剔除，
// 因此生产环境下该层既不入 DOM，也不占用任何层级；层级统一走 --z-debug 令牌。
const DEBUG_UI = import.meta.env.DEV
function debugBanner(tag, text) {
  if (!DEBUG_UI) return
  try {
    let dbg = document.getElementById('__nbv_debug__')
    if (!dbg) {
      dbg = document.createElement('div')
      dbg.id = '__nbv_debug__'
      dbg.className = 'debug-layer' // --z-debug 在此声明（见 acid-theme.css）
      dbg.style.cssText = 'position:fixed;top:0;left:0;background:red;color:white;padding:8px;font-size:12px;max-width:90vw;word-break:break-all'
      document.body.appendChild(dbg)
    }
    dbg.textContent += text
  } catch (_) { /* 调试层失败绝不影响业务 */ }
}

onMounted(async () => {
  // Phase 14: 全局 Canvas 渲染错误边界 - 防止静默黑屏
  window.addEventListener('error', (event) => {
    if (event.filename && (event.filename.includes('NewBattleView') || event.filename.includes('HexGridCanvas'))) {
      console.error('[BattlefieldCRASH] 未捕获错误:', event.message)
      console.error('[BattlefieldCRASH] 文件:', event.filename, '行:', event.lineno, '列:', event.colno)
      console.error('[BattlefieldCRASH] 错误对象:', event.error)
      // 写入 DOM 供调试读取（dev-only）
      let text = '\n[E] ' + event.message + ' @ ' + event.filename + ':' + event.lineno + ':' + event.colno
      if (event.error && event.error.stack) text += '\nSTACK: ' + event.error.stack.substring(0, 500)
      debugBanner('E', text)
      event.preventDefault()
    }
  })
  // 捕获 Promise rejection
  window.addEventListener('unhandledrejection', (event) => {
    console.error('[BattlefieldCRASH] 未处理的 Promise 拒绝:', event.reason)
    debugBanner('REJ', '\n[REJ] ' + String(event.reason).substring(0, 300))
    event.preventDefault()
  })

  // 跨设备同步：dominator 进入时从服务端拉取全局地图视图设置
  syncMapViewSettingsFromServer()

    document.addEventListener('keydown', onDiceKeyDown)
    // Phase 26: 贴图异步加载完成后自动重绘 Canvas
    window.addEventListener('unit-sprite-loaded', handleSpriteLoaded)
    // Phase 28: 加载阵营 Logo（用于战场三层金字塔渲染）
    loadFactionLogos().catch(() => {})
    // 加载 3D 视角配置 (静默拉取，战场端不提供 UI 调节)
    loadViewConfig().catch(() => {})
  // Batch C/D: 连接 comm 实时推送（叠加在 refreshState 之上，失败自动回退轮询）
  try {
    const myFactionValue = myFaction.value || 'earth'
    connectBattleSocket({
      battleId: route.params.id,
      token: userStore.token,
      faction: myFactionValue,
      role: userStore.user?.role || 'Player',
      onState: () => enqueueState('battle', refreshState),
      onConnect: () => refreshState(), // 断线重连后强制拉取最新态（隐患三收尾）
    })
  } catch (e) {
    console.warn('[socket] 连接失败，回退轮询', e?.message || e)
    console.warn('[socket] 完整堆栈:', e?.stack || 'N/A')
  }
  // Phase 29-H: 合并到下方 loadGlossaryConfig() 统一拉取，消除重复请求
  try {
    // 韧性重试：初次进入战场时偶发模块初始化时序问题（如 TDZ）会导致请求失败，
    // 重试一次即可恢复，避免误走「兜底新建战局」导致画布空白。
    let res
    let lastErr
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await combatAPI.getBattleState(route.params.id)
        lastErr = null
        break
      } catch (e2) {
        lastErr = e2
        if (attempt === 0) {
          console.warn('[BattleInit] getBattleState 首次失败，重试中…', e2?.message || e2)
          await new Promise(r => setTimeout(r, 400))
        }
      }
    }
    if (lastErr) throw lastErr
    const { data } = res
    const rawState = data.battle || data
    battleState.value = normalizeBattleState(rawState)
    if (rawState?.factionRoles) factionRoles.value = rawState.factionRoles
        // Phase 14: 出击装备 DKM 防爆清洗
        sanitizeAllUnitsEquipment()

    const phase = battleState.value?.phase || '准备中'
    if (phase === 'deployment') {
      isDeployPhase.value = true
      phaseText.value = '部署阶段'
    } else if (phase === 'combat') {
      isDeployPhase.value = false
      phaseText.value = '战斗阶段'
    } else {
      // Check if we need to deploy
      const hasUnits = allUnits.value.length > 0
      if (!hasUnits) {
        isDeployPhase.value = true
        phaseText.value = '部署阶段'
      } else {
        isDeployPhase.value = false
        phaseText.value = phase === 'combat' ? '战斗阶段' : (phase || '准备中')
      }
    }

    // ===== Shared: Load deployPool whenever entering deploy phase =====
    if (isDeployPhase.value) {
      await loadDeployPool()
      // Phase 14: 清洗部署池装备
      if (deployPool.value && deployPool.value.length > 0) {
        deployPool.value.forEach(u => sanitizeUnitEquipment(u))
        console.log('[EquipmentSanitizer] 部署池已清洗 ' + deployPool.value.length + ' 个单位')
      }
    }

    addLog('system', `进入战场: ${battleMapName.value || '未知'} | ${battlefieldSize.value}`)
    // 加载词条库配置（动态技能参数同步）
    loadGlossaryConfig().catch(() => {})
    // 加载阵营冷却 & 胜利条件
    loadFactionRoles(); loadFactionCooldowns().catch(() => {})
    loadVictoryInfo().catch(() => {})
  } catch (e) {
    console.error('[BattleInit] getBattleState 失败:', e.message || e)
    // 自动创建战斗会话
    try {
      // 兜底：动态获取一个真实存在的地图 UUID（maps 表为 UUID，禁止硬编码 1）
      let fallbackMapId = null
      try {
        const { data: maps } = await mapAPI.getMapList()
        const list = Array.isArray(maps) ? maps : (maps?.maps || maps?.data || [])
        if (list.length > 0) fallbackMapId = list[0].id || list[0].mapId || list[0].battlefield_id
      } catch (_) { /* 地图列表拉取失败则降级 */ }
      if (!fallbackMapId) {
        console.warn('[BattleInit] 无可用地图，跳过自动创建战局')
      } else {
        console.warn('[BattleInit] getBattleState 失败，兜底 createBattle 使用动态地图 ' + fallbackMapId)
        const res = await combatAPI.createBattle({ battlefield_id: fallbackMapId })
        const newId = res.data?.id || res.data?.battle?.id || res.data?.battle_id || route.params.id
        if (newId !== route.params.id) {
          router.replace('/battle/' + newId)
          return
        }
        const { data: bd } = await combatAPI.getBattleState(newId)
        const rawState = bd.battle || bd
        battleState.value = normalizeBattleState(rawState)
        if (rawState?.factionRoles) factionRoles.value = rawState.factionRoles
      }
    } catch (createErr) {
      console.warn('[BattleInit] auto-create failed:', createErr.message || createErr)
    }
    phaseText.value = '部署阶段'
    isDeployPhase.value = true
    await loadDeployPool()
    addLog('system', battleState.value ? ('进入战场: ' + (battleMapName.value || '已创建')) : '进入离线部署模式')
  }

    // Phase 13: 旧地图地形向后兼容清洗
    // Phase 14: 地形双重清洗强化 - 确保 Canvas 渲染前 terrainMap 已标准化
    sanitizeBattlefieldTerrain()
    // 强制对 terrainMap 进行二次清洗（覆盖 battleState.terrain 未覆盖的局部变更）
    if (terrainMap && typeof terrainMap === "object") {
      let cleaned = 0
      Object.entries(terrainMap).forEach(function(kv) {
        const key = kv[0], val = kv[1]
        if (typeof val === "string") {
          terrainMap[key] = sanitizeTerrainCell(val)
          cleaned++
        } else if (val && typeof val === "object" && !val.terrain_id) {
          terrainMap[key] = sanitizeTerrainCell(val)
          cleaned++
        }
      })
      if (cleaned > 0) console.log("[TerrainSanitizer] terrainMap 二次清洗: " + cleaned + " 个")
    }
  initFloatingCardPositions()
  // Phase 29-CanvasTrueCenter: resize 防护 - 缩放浏览器时强制重算居中，防止左上角变平
  // 处理函数定义在顶层作用域（见文件下方 _resizeHandler），此处仅注册
  window.addEventListener('resize', _resizeHandler)

  // Phase 29-P0: 悬停坐标跟踪 — 监听引擎 Canvas 的 mousemove
  // 引擎不再 emit hex-hover，需要在父层手动接入
  await nextTick()
  const engineEl = hexGrid.value?.engineContainer || hexGrid.value?.engineWrapper
  if (engineEl) {
    const canvas = engineEl.querySelector('canvas')
    if (canvas) {
      canvas.addEventListener('mousemove', handleEngineHover)
    }
  }

  // ============================================================
  // Phase 29-CanvasTrueCenter: 双 Tick 绝杀 UI 塌陷时间差
  // 等待侧边指挥面板、部署池弹窗彻底在 DOM 树中稳定渲染、撑开物理尺寸
  // 然后强制重新居中相机 + 刷新地形缓存 + 全量重绘
  // ============================================================
  await nextTick()
  await nextTick()
  if (hexGrid.value) {
    console.log('[CanvasTrueCenter] 双Tick校准触发 - UI已稳定，重新计算居中')
    hexGrid.value.centerGrid()
    hexGrid.value.invalidateTerrain()
    hexGrid.value.redraw()
  }
})

// Phase 29-CanvasTrueCenter: resize 防护处理函数（顶层作用域定义，确保 onMounted 注册与 onUnmounted 注销引用同一函数，避免 _resizeHandler is not defined）
const _resizeHandler = () => {
  initFloatingCardPositions()
  // 延迟一帧等待 DOM 尺寸稳定后重新居中
  setTimeout(() => {
    if (hexGrid.value) {
      hexGrid.value.centerGrid()
      hexGrid.value.redraw()
    }
  }, 100)
}

// Phase 29-P0: 悬停处理器 — 通过引擎暴露的 getHexAtEvent 获取格子坐标
function handleEngineHover(event) {
  if (!hexGrid.value?.getHexAtEvent) return
  const hex = hexGrid.value.getHexAtEvent(event)
  if (hex) {
    hoverCoord.value = formatCoord(hex.q, hex.r)
  } else {
    hoverCoord.value = ''
  }
}

// Update faction turn display（阶段二：阵营轮转）
watch(() => battleState.value?.activeFaction, (val) => {
  if (val) phaseText.value = `行动中: ${currentFactionLabel.value}`
})

// 战局单位集合变化（部署/移动/攻击/结算等）时强制重绘棋盘，确保棋子即时显示。
// 此前部署后仅更新了 battleState.units，但缺少对单位列表的响应式重绘监听，导致棋子"已部署却不显示"。
watch(() => battleState.value?.units, () => {
  hexGrid.value?.redraw()
}, { deep: true })

onUnmounted(() => {
  disconnectBattleSocket()
  // M15：卸载时释放表现层队列与事件订阅，避免定时器/回调泄漏
  battleFx.dispose()
  if (surpriseTimer) { clearInterval(surpriseTimer); surpriseTimer = null }
  document.removeEventListener('keydown', onDiceKeyDown)
  document.removeEventListener('mousemove', onDragMove)
  document.removeEventListener('mouseup', onDragEnd)
  window.removeEventListener('resize', _resizeHandler)
  // Phase 26: 清理贴图加载事件监听
  window.removeEventListener('unit-sprite-loaded', handleSpriteLoaded)
  // Phase 29-P0: 清理悬停监听
  const engineEl = hexGrid.value?.engineContainer || hexGrid.value?.engineWrapper
  if (engineEl) {
    const canvas = engineEl.querySelector('canvas')
    if (canvas) {
      canvas.removeEventListener('mousemove', handleEngineHover)
    }
  }
})

// Phase8: 空格掷骰 / ESC取消
function onDiceKeyDown(e) {
  if (!diceRollState.active) return
  if (e.code === 'Space') {
    e.preventDefault()
    if (diceRollState.animationPhase === 'idle') startDiceRoll()
    else if (diceRollState.animationPhase === 'result') resolveDiceRoll()
  }
  if (e.code === 'Escape') cancelDiceRoll()
}
</script>

<style scoped>
@keyframes deployProgressBar { from { width: 0; } to { width: 100%; } }
/* ===== DM Layout (Phase 25: 使用 absolute inset-0 占据父级 100%，不再硬编码 100vh) ===== */
.dm-battle-layout {
  display: flex;
  flex-direction: column;
  background: #0a1628;
  color: #f1f3fc;
  font-family: 'Space Grotesk', 'Fira Code', sans-serif;
  overflow: hidden;
}
/* 主区行：画布 + 右侧栏 占满上方，底部操作栏单独一行横跨 */
.dm-row {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: row;
}

/* ===== LEFT SIDEBAR ===== */

.log-entry.log-move 
.log-entry.log-attack 
.log-entry.log-action 
.log-entry.log-deploy 
.log-entry.log-turn 
.log-entry.log-error 

.log-entry.log-select 

/* ===== Action Log Panel ===== */

.log-entry.log-move 
.log-entry.log-attack 
.log-entry.log-action 
.log-entry.log-deploy 
.log-entry.log-turn 
.log-entry.log-error 

.log-entry.log-select 

/* ===== MAIN CONTENT ===== */
.dm-main { flex: 1; min-width: 0; min-height: 0; overflow: hidden; position: relative; display: flex; flex-direction: column; }

/* ===== Step1 骨架：地图区占满 + 底部操作栏固定 ===== */
.canvas-area {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
/* ===== LOWER ZONE: 四栏式下半区（固定 230px，40% 透明） ===== */
.lower-zone {
  flex: 0 0 230px;
  height: 230px;
  display: flex;
  flex-direction: row;
  gap: 10px;
  padding: 10px 12px;
  box-sizing: border-box;
  overflow: hidden;
  background: rgba(8, 22, 44, 0.4);
  border-top: 1px solid rgba(90, 160, 230, 0.35);
  backdrop-filter: blur(2px);
  transition: margin-bottom 0.28s ease;
}
/* 折叠：整条下栏向下塌缩，腾出地图纵向空间 */
.lower-zone.collapsed {
  margin-bottom: -230px;
}
.lz-block {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: rgba(13, 34, 64, 0.55);
  border: 1px solid rgba(90, 160, 230, 0.25);
  border-radius: 6px;
  padding: 8px 10px;
  overflow: hidden;
}
/* ① 单位卡片：固定 180px（与地图略缩图同宽） */
.lz-unit {
  flex: 0 0 180px;
  width: 180px;
}
.uc-sprite {
  position: relative;
  width: 100%;
  height: 200px;
  overflow: hidden;
}
.uc-sprite img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.uc-sprite-ph {
  font-size: 11px;
  color: rgba(180, 205, 235, 0.5);
}
/* 名字浮于视图顶部 */
.uc-name-overlay {
  position: absolute;
  top: 4px;
  left: 6px;
  right: 6px;
  font-size: 15px;
  font-weight: 700;
  color: #e6f0ff;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  pointer-events: none;
  z-index: var(--z-content);
  /* P1-7：右上角「隐匿中」徽标占位，避免长名字与徽标重叠 */
  padding-right: 66px;
}
/* 属性值浮于视图底部 */
.attr-overlay {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px 10px;
  padding: 5px 8px;
  font-size: 11.5px;
  background: linear-gradient(to top, rgba(4, 12, 26, 0.82), rgba(4, 12, 26, 0));
  z-index: var(--z-content);
}
.attr-overlay .attr-row { display: flex; justify-content: space-between; color: rgba(180, 215, 255, 0.78); }
.attr-overlay .attr-row b { color: #e6f0ff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8); }
/* ② 属性 & 装备：放宽以填充地图缩小的空间 */
.lz-attr {
  flex: 2.5 1 0;
  min-width: 0;
}

/* ③ 地图略缩：固定宽度，靠右紧邻行动记录 */
.lz-map {
  flex: 0 0 210px;
  width: 210px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
/* 行动记录：与右侧阵营列表等宽 = 220px */
.lz-log {
  flex: 0 0 220px;
  width: 220px;
}
.lz-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 1px;
  color: #ffb000;
  margin-bottom: 6px;
  flex: 0 0 auto;
}
.lz-empty {
  font-size: 12px;
  color: rgba(180, 215, 255, 0.45);
  margin: auto;
}
/* ① 单位卡片 */
/* ② 属性卡片 */
.attr-row { display: flex; justify-content: space-between; color: rgba(180, 215, 255, 0.7); }
.attr-row b { color: #e6f0ff; }
/* 技能栏：占满属性卡片剩余空间，超出滚动 */
.attr-skills {
  display: flex;
  flex-direction: column;
  align-content: flex-start;
  gap: 6px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.attr-skills .ap-skill-btn {
  padding: 4px 8px;
  font-size: 11px;
  flex: 0 0 auto;
}
/* 技能详情卡片：名称 + 类型 + 属性 + 词条 */
.skill-detail-card {
  border: 1px solid rgba(90, 160, 230, 0.28);
  border-radius: 5px;
  background: rgba(20, 44, 78, 0.5);
  padding: 5px 8px;
  cursor: pointer;
  transition: border-color .12s, background .12s;
}
.skill-detail-card:hover {
  border-color: rgba(120, 190, 255, 0.6);
  background: rgba(30, 60, 100, 0.6);
}
.skill-detail-card.active {
  border-color: #ffb000;
  background: rgba(255, 176, 0, 0.12);
}

/* ★ 地图炮方向罗盘：六向箭头环绕布局 */
.aoe-dir-panel {
  margin-top: 8px;
  padding: 8px 6px;
  border: 1px solid rgba(255, 176, 0, 0.35);
  border-radius: 6px;
  background: rgba(40, 30, 10, 0.35);
}
.aoe-dir-title {
  font-size: 11px;
  color: #ffcf6b;
  margin-bottom: 8px;
  text-align: center;
}
.aoe-dir-compass {
  position: relative;
  width: 132px;
  height: 120px;
  margin: 0 auto;
}
.aoe-dir-btn {
  position: absolute;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 1px solid rgba(120, 190, 255, 0.5);
  background: rgba(20, 44, 78, 0.6);
  color: #cfe6ff;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background .12s, border-color .12s, transform .12s;
}
.aoe-dir-btn:hover {
  border-color: #ffb000;
  background: rgba(60, 80, 120, 0.7);
}
.aoe-dir-btn.active {
  background: #ffb000;
  border-color: #fff;
  color: #1a1a1a;
  transform: scale(1.12);
}
/* 六角环绕定位（right=1@右中, rightdown=2@右下, leftdown=3@左下, left=4@左中, leftup=5@左上, rightup=6@右上） */
.aoe-dir-btn.dir-1 { left: 102px; top: 45px; }
.aoe-dir-btn.dir-4 { left: 0;    top: 45px; }
.aoe-dir-btn.dir-2 { left: 84px; top: 90px; }
.aoe-dir-btn.dir-3 { left: 18px; top: 90px; }
.aoe-dir-btn.dir-6 { left: 84px; top: 0;   }
.aoe-dir-btn.dir-5 { left: 18px; top: 0;   }
.aoe-dir-btn.aoe-dir-auto {
  left: 51px;
  top: 45px;
  width: 30px;
  height: 30px;
  font-size: 14px;
  border-color: rgba(255, 176, 0, 0.5);
  color: #ffcf6b;
}
.sdc-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 5px;
  font-size: 10.5px;
  line-height: 1.45;
}
.sdc-name {
  font-size: 12px;
  font-weight: 600;
  color: #e8f3ff;
  white-space: nowrap;
}
.sdc-type {
  flex: 0 0 auto;
  font-size: 10px;
  color: #9fd0ff;
  background: rgba(90, 160, 230, 0.18);
  border: 1px solid rgba(90, 160, 230, 0.35);
  border-radius: 3px;
  padding: 1px 5px;
}
.sdc-sep {
  color: #5a7da0;
  flex: 0 0 auto;
}
.sdc-key {
  flex: 0 0 auto;
  color: #8fb6dc;
}
.sdc-val {
  color: #d8e8f8;
  flex: 0 1 auto;
}
.sdc-entry {
  color: #b9d6ee;
  flex: 1 1 auto;
  line-height: 1.35;
}
.map-deploy-btn {
  margin-top: 6px;
  font-size: 11px;
  color: #ffb000;
  background: rgba(255, 176, 0, 0.12);
  border: 1px solid rgba(255, 176, 0, 0.35);
  border-radius: 5px;
  padding: 4px 8px;
  cursor: pointer;
  white-space: nowrap;
}
.map-deploy-btn:hover { background: rgba(255, 176, 0, 0.22); }
/* ④ 行动记录 */
.lz-log-body {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 180px;
  overflow-y: auto;
  font-size: 11px;
  line-height: 1.5;
}
.lz-log-body .log-entry { display: flex; gap: 6px; margin-bottom: 2px; }
.lz-log-body .log-time { color: rgba(180, 215, 255, 0.4); flex: 0 0 auto; }
.lz-log-body .log-msg { color: rgba(200, 225, 255, 0.8); }

/* P0-4.3：破隐战报专用样式（log-stealth）
   与 move/attack/action 等既有类型同属 `log-<type>` 命名契约，
   配色取破隐标记的琥珀主色（--acid-stealth-* 缺省时回退字面量），
   左侧竖条 + 微光底，让「谁在哪破隐」在滚动战报里一眼可辨。 */
.lz-log-body .log-entry.log-stealth {
  border-left: 2px solid rgba(255, 197, 61, 0.85);
  padding-left: 5px;
  margin-left: -2px;
  background: linear-gradient(90deg, rgba(255, 197, 61, 0.12), rgba(255, 197, 61, 0) 70%);
}
.lz-log-body .log-entry.log-stealth .log-msg {
  color: #ffd98a;
  font-weight: 600;
}
/* 兜底类型样式：白名单外的战报落 log-info，避免出现无样式的 log-undefined 行 */
.lz-log-body .log-entry.log-info .log-msg { color: rgba(200, 225, 255, 0.8); }
.lz-log-body .log-entry.log-warn .log-msg { color: #ffb066; }
.lz-log-body .log-entry.log-error .log-msg { color: #ff6b6b; }

/* 奇袭结算战报（log-ambush）：与破隐（琥珀）同级的独立色相 —— 品红，避免两类事件混淆 */
.lz-log-body .log-entry.log-ambush {
  border-left: 2px solid rgba(255, 110, 168, 0.9);
  padding-left: 5px;
  margin-left: -2px;
  background: linear-gradient(90deg, rgba(255, 110, 168, 0.14), rgba(255, 110, 168, 0) 70%);
}
.lz-log-body .log-entry.log-ambush .log-msg { color: #ff9ecb; font-weight: 700; }

/* ===== M14 S4-5：日志可展开 ===== */
.lz-log-body .log-entry.is-expandable { cursor: pointer; align-items: flex-start; }
.lz-log-body .log-entry.is-expandable:hover { background: rgba(120, 170, 225, 0.08); }
.lz-log-body .log-caret {
  flex: 0 0 auto; width: 8px; color: rgba(180, 215, 255, 0.45);
  font-size: 9px; line-height: 1.6; user-select: none;
}
.lz-log-body .log-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.lz-log-body .log-detail {
  display: grid; grid-template-columns: auto 1fr; gap: 1px 8px;
  margin: 2px 0 4px; padding: 4px 6px; border-radius: 3px;
  background: rgba(8, 16, 30, 0.72); border: 1px solid rgba(120, 170, 225, 0.18);
  cursor: default;
}
.lz-log-body .log-detail-row { display: contents; }
.lz-log-body .log-detail-key { color: rgba(150, 190, 235, 0.62); font-style: normal; font-size: 10px; }
.lz-log-body .log-detail-val { color: rgba(225, 238, 255, 0.92); font-weight: 600; font-size: 10px; word-break: break-all; }

/* ===== M14 S4-6：动作经济三色（形状 + 汉字 + 色相三重区分） ===== */
.ap-chips { display: flex; gap: 6px; padding: 4px 2px 0; align-items: center; flex-wrap: wrap; }
.ap-legend { font-size: 10px; color: rgba(150, 190, 235, 0.55); margin-left: 2px; }
.ap-chip {
  display: inline-flex; align-items: center; gap: 3px;
  padding: 2px 7px; border-radius: 999px;
  font-size: 11px; line-height: 1.5; border: 1px solid currentColor;
  background: rgba(255, 255, 255, 0.04);
}
.ap-chip .ap-glyph { font-style: normal; font-size: 10px; }
.ap-chip .ap-short { font-weight: 600; }
.ap-chip .ap-num { font-weight: 800; }
/* 色相三色（青蓝 / 琥珀 / 紫）+ 形状（● / ▲ / ■）+ 汉字（移 / 攻 / 防） */
.ap-chip.ap-move { color: #3fc8ff; }
.ap-chip.ap-attack { color: #ffb84d; }
.ap-chip.ap-defend { color: #b98bff; }
.ap-chip.empty { opacity: 0.42; text-decoration: line-through; }
.ap-chip.empty .ap-num { color: #8fa3b8; }

/* ===== M14 S4-4：移动环双色图例 ===== */
.move-ring-legend {
  position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%);
  z-index: var(--z-legend, 5); pointer-events: none;
  display: flex; gap: 12px; align-items: center;
  padding: 4px 10px; border-radius: 999px;
  background: rgba(6, 12, 22, 0.82); border: 1px solid rgba(120, 170, 225, 0.22);
  font-size: 11px; color: rgba(210, 230, 255, 0.9);
}
.move-ring-legend.exhausted { border-color: rgba(255, 122, 69, 0.6); color: #ffc2a8; }
.mrl-item { display: inline-flex; align-items: center; gap: 5px; }
.mrl-dot { width: 9px; height: 9px; border-radius: 2px; display: inline-block; }
.mrl-can { background: rgba(0, 180, 220, 0.55); border: 1px solid rgba(0, 180, 220, 0.95); }
.mrl-exhaust {
  background: rgba(255, 176, 0, 0.35); border: 1px dashed rgba(255, 176, 0, 0.95);
}
.mrl-blocked { background: rgba(255, 90, 70, 0.35); border: 1px solid rgba(255, 90, 70, 0.95); }

/* ===== M14 S4-3：威胁范围图例（绛红 + 斜线，与移动环青蓝/琥珀在形状上也不同） ===== */
.threat-ring-legend {
  position: absolute; left: 12px; top: 10px;
  z-index: var(--z-legend, 5); pointer-events: none;
  display: flex; flex-direction: column; gap: 3px;
  padding: 6px 10px; border-radius: 8px;
  background: rgba(14, 6, 10, 0.84); border: 1px solid rgba(255, 110, 128, 0.42);
  font-size: 11px; color: rgba(255, 208, 216, 0.92);
  max-width: 300px;
}
.trl-item { display: inline-flex; align-items: center; gap: 5px; }
.trl-swatch { width: 11px; height: 11px; border-radius: 2px; display: inline-block; }
.trl-one {
  background: rgba(226, 45, 70, 0.10); border: 1px dotted rgba(255, 110, 128, 0.75);
}
.trl-many {
  background: repeating-linear-gradient(45deg, rgba(226, 45, 70, 0.32) 0 2px, rgba(226, 45, 70, 0.10) 2px 4px);
  border: 1px dotted rgba(255, 110, 128, 0.95);
}
.trl-note { color: rgba(255, 170, 182, 0.95); font-weight: 600; }
.trl-hover { color: rgba(255, 232, 236, 0.95); }
.trl-dim { color: rgba(200, 160, 168, 0.9); font-style: italic; }

/* ===== M14 S4-2：结算预览卡 ===== */
.settle-preview-card {
  position: absolute; z-index: var(--z-panel, 60);
  min-width: 168px; max-width: 240px;
  padding: 8px 10px; border-radius: 6px;
  background: rgba(6, 12, 22, 0.94);
  border: 1px solid rgba(120, 200, 255, 0.42);
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.55);
  font-size: 11px; color: rgba(214, 232, 255, 0.92);
  pointer-events: none; /* 卡片绝不抢鼠标，否则悬停会抖 */
}
.spc-head { display: flex; align-items: center; gap: 6px; margin-bottom: 5px; }
.spc-title { font-weight: 700; color: #bfe3ff; flex: 1 1 auto; }
.spc-badge {
  flex: 0 0 auto; font-size: 9px; padding: 0 5px; border-radius: 3px;
  color: #8fe3ff; border: 1px solid rgba(120, 220, 255, 0.5);
}
.spc-row { display: flex; justify-content: space-between; gap: 10px; padding: 1px 0; }
.spc-key { color: rgba(150, 190, 235, 0.7); }
.spc-val { color: #eaf4ff; font-weight: 700; }
.spc-names { color: rgba(190, 220, 255, 0.8); font-size: 10px; margin: 1px 0 3px; }
.spc-dmg-row { border-top: 1px dashed rgba(120, 170, 225, 0.22); margin-top: 3px; padding-top: 4px; }
.spc-dmg-na {
  color: #ffb066; font-size: 10.5px;
  /* 估算口径必须和数字同框（「14（按骰面 4 估算，不含暴击）」），
     一行放不下时允许换行并右对齐 —— 不加这行会撑出 max-width:240px 溢出。 */
  white-space: normal; word-break: break-word; text-align: right; max-width: 168px;
}
.spc-note { margin-top: 4px; color: rgba(150, 190, 235, 0.66); font-size: 9.5px; line-height: 1.4; }

/* M14 S4-2c：伤害构成（可收起）。卡片整体 pointer-events:none，只有这个按钮单独放开。
   网格复用⑤日志展开的 key/value 观感：左标签右数值，desc 独占一行灰色小字。 */
.spc-formula { margin-top: 4px; border-top: 1px dashed rgba(120, 170, 225, 0.18); padding-top: 3px; }
.spc-formula-toggle {
  all: unset; pointer-events: auto; cursor: pointer;
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 9.5px; color: rgba(143, 227, 255, 0.9);
  border: 1px solid rgba(120, 220, 255, 0.28); border-radius: 4px; padding: 0 4px;
}
.spc-formula-toggle:hover { border-color: rgba(120, 220, 255, 0.6); color: #bfe3ff; }
.spc-caret { font-size: 9px; color: rgba(143, 227, 255, 0.75); }
.spc-formula-grid {
  margin-top: 3px; display: grid; grid-template-columns: minmax(0, 1fr) auto;
  column-gap: 8px; row-gap: 1px; font-size: 9px; line-height: 1.35;
}
.spc-f-k { color: rgba(150, 190, 235, 0.68); }
.spc-f-v { color: #eaf4ff; font-weight: 700; text-align: right; }
.spc-f-d { grid-column: 1 / -1; color: rgba(130, 170, 205, 0.55); word-break: break-word; }
.spc-f-final .spc-f-k, .spc-f-final .spc-f-v { color: #ffb066; }
.spc-f-subtotal .spc-f-v { color: #bfe3ff; }
.spc-f-counter .spc-f-v { color: #ff9ecb; }
.spc-f-size .spc-f-v { color: #b6a4ff; }
.spc-src { margin-top: 1px; color: rgba(120, 160, 200, 0.5); font-size: 9px; }

/* Header */
.battle-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
  flex-wrap: wrap;
  pointer-events: auto;
}

.battle-header h1 {
  font-size: 20px;
  font-weight: 800;
  color: #f1f3fc;
  letter-spacing: 2px;
  margin: 0;
  border-left: 4px solid #ffb000;
  padding-left: 14px;
}

.header-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: 'Fira Code', monospace;
  font-size: 11px;
  color: #9f8e78;
}

.meta-item { display: flex; align-items: center; gap: 5px; }
.sep { color: rgba(255,176,0,0.3); }

.dot-live {
  width: 8px; height: 8px;
  border-radius: 50%;
  display: inline-block;
  animation: pulse 2s infinite;
}

.dot-live.danger {
  background: #ffb000;
  box-shadow: 0 0 8px rgba(255,176,0,0.4);
}

@keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.4} }

.header-id {
  margin-left: auto;
  font-family: 'Fira Code', monospace;
  font-size: 10px;
  color: rgba(241,243,252,0.15);
}

/* Toolbar */
.battle-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  padding: 6px 12px;
  background: rgba(8,51,68,0.8);
  border: 1px solid rgba(255,176,0,0.1);
  flex-shrink: 0;
  pointer-events: auto;
}

.toolbar-btn {
  padding: 4px 12px;
  font-size: 11px;
  font-family: 'Space Grotesk', sans-serif;
  background: rgba(255,255,255,0.05);
  border: 1px solid rgba(255,255,255,0.12);
  color: #9f8e78;
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
}
/* M16：工具栏里的「帮助 / 关于」链接——复用按钮外观，去掉下划线 */
.toolbar-btn.toolbar-link {
  display: inline-flex;
  align-items: center;
  text-decoration: none;
  line-height: 1.4;
}

.toolbar-btn:hover {
  background: rgba(255,176,0,0.08);
  border-color: rgba(255,176,0,0.25);
  color: #ffb000;
}

.toolbar-btn.primary {
  background: #ffb000;
  color: #0a1628;
  font-weight: 700;
  border-color: #ffb000;
}

.toolbar-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.toolbar-info {
  font-size: 10px;
  color: #9f8e78;
  font-family: 'Fira Code', monospace;
  margin-left: auto;
}

.dm-badge {
  font-size: 10px;
  padding: 2px 8px;
  border-radius: 3px;
  font-family: 'Fira Code', monospace;
  font-weight: 700;
  background: rgba(255,176,0,0.15);
  color: #ffb000;
}

.dm-badge.selected {
  background: rgba(0,180,220,0.15);
  color: #00b4dc;
}

.dm-select {
  background: #083344;
  color: #ffb000;
  border: 1px solid rgba(255,176,0,0.3);
  padding: 3px 8px;
  font-size: 11px;
  font-family: 'Fira Code', monospace;
}

/* Phase 29-DOM_Purge: .game-canvas-sandbox 与 .canvas-container 已拆除，Canvas 由 HexGridCanvasEngine 自身 .hex-engine-sandbox 管理 */

.map-legend {
  position: absolute;
  bottom: 6px;
  left: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  background: rgba(0,0,0,0.78);
  padding: 5px 10px;
  font-size: 9px;
  color: rgba(255,255,255,0.5);
  font-family: 'Fira Code', monospace;
  z-index: var(--z-legend);
  max-width: calc(100% - 12px);
  pointer-events: none;
  user-select: none;
}

.legend-item { display: flex; align-items: center; gap: 3px; white-space: nowrap; }
.legend-swatch { display: inline-block; width: 10px; height: 10px; flex-shrink: 0; border: 1px solid rgba(255,255,255,0.2); }

/* ===== Faction Boxes (bottom) ===== */
.faction-boxes {
  display: flex;
  gap: 12px;
  padding: 6px 0;
  flex-shrink: 0;
  overflow-x: auto;
  min-height: 100px;
}

.faction-boxes::-webkit-scrollbar {
  height: 4px;
}

.faction-boxes::-webkit-scrollbar-thumb {
  background: rgba(255,255,255,0.1);
  border-radius: 2px;
}

.faction-box {
  background: rgba(5,20,30,0.95);
  border: 1px solid rgba(255,255,255,0.15);
  flex: 1;
  min-width: 200px;
  max-width: 400px;
  display: flex;
  flex-direction: column;
  border-radius: 4px;
}

.faction-box.faction-earth {
  border-top: 2px solid #13ff43;
}

.faction-box.faction-maxion {
  border-top: 2px solid #ff4d4d;
}

.faction-box.faction-neutral {
  border-top: 2px solid #ffb000;
}

.faction-box.faction-balon {
  border-top: 2px solid #9c27b0;
}

/* 方案A 战术化：按角色分组后的上边框配色 */
.faction-box.faction-attack {
  border-top: 2px solid #13ff43;
}

.faction-box.faction-defense {
  border-top: 2px solid #4da6ff;
}

.faction-box.faction-ambush {
  border-top: 2px solid #ff4d4d;
}

.faction-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid rgba(255,255,255,0.05);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 1px;
}

.faction-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.faction-name {
  flex: 1;
}

.faction-count {
  color: rgba(241,243,252,0.3);
  font-family: 'Fira Code', monospace;
  font-size: 9px;
}

.faction-units {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-content: flex-start;
  min-height: 50px;
}

.faction-units:empty::after {
  content: '-- 无单位 --';
  color: rgba(241,243,252,0.15);
  font-size: 10px;
  margin: auto;
}

.faction-units::-webkit-scrollbar {
  width: 3px;
}

.faction-units::-webkit-scrollbar-thumb {
  background: rgba(255,255,255,0.08);
  border-radius: 2px;
}

.faction-unit-card {
  background: rgba(8,51,68,0.6);
  padding: 5px 8px;
  cursor: pointer;
  transition: all 0.15s;
  border: 1px solid transparent;
  min-width: 80px;
  font-size: 10px;
}

.faction-unit-card:hover {
  border-color: rgba(255,255,255,0.2);
  background: rgba(8,60,80,0.7);
}

.faction-unit-card.selected {
  border-color: #ffffff;
  background: rgba(8,80,100,0.7);
  box-shadow: 0 0 12px rgba(0,180,220,0.3);
}

.fu-name {
  font-weight: 700;
  font-size: 11px;
  margin-bottom: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fu-bars {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-bottom: 3px;
}

.fu-bar {
  height: 3px;
  background: rgba(0,0,0,0.4);
}

.fu-fill {
  height: 100%;
  display: block;
}

.fu-fill.hp { background: #13ff43; transition: width 0.3s ease; }
.fu-fill.shield { background: #00b4dc; transition: width 0.3s ease; }

/* 死亡单位：灰度化 + 半透明 + 彻底禁用点击 */
.faction-unit-card.dead {
  filter: grayscale(1);
  opacity: 0.45;
  pointer-events: none;
  cursor: default;
}
.faction-unit-card.dead .fu-name {
  text-decoration: line-through;
}

.fu-pos {
  font-size: 8px;
  color: rgba(241,243,252,0.3);
  font-family: 'Fira Code', monospace;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.fu-moved {
  color: #ffb000;
  font-style: italic;
}

.fu-deploy-btn {
  background: rgba(255,176,0,0.12);
  color: #ffb000;
  border: 1px solid rgba(255,176,0,0.3);
  padding: 2px 6px;
  font-size: 8px;
  cursor: pointer;
  font-family: inherit;
  border-radius: 3px;
}

.fu-deploy-btn:hover {
  background: rgba(255,176,0,0.2);
}

.fu-empty {
  color: rgba(241,243,252,0.08);
  font-size: 10px;
  text-align: center;
  padding: 12px;
  width: 100%;
}

/* ===== Phase 13: FLOATING CARD OVERRIDE (replaces old dm-action-panel) ===== */
/* 老版 dm-action-panel 被悬浮卡片替代，保留样式仅作回退引用 */
.dm-action-panel {
  display: none !important; /* 已被 floating-card 替代 */
}

/* ===== Phase 13: Floating Card System ===== */
.floating-card {
  position: fixed;
  z-index: var(--z-hud);
  background: rgba(8,51,68,0.96);
  border: 1px solid rgba(255,176,0,0.25);
  border-radius: 6px;
  box-shadow: 0 4px 24px rgba(0,0,0,0.5), 0 0 60px rgba(255,176,0,0.05);
  transition: height 0.3s ease, border-color 0.2s;
  min-width: 200px;
  max-width: 420px;
  user-select: none;
  overflow: hidden;
}

.floating-card:hover {
  border-color: rgba(255,176,0,0.4);
}

.floating-card.collapsed {
  min-width: auto;
  width: auto !important;
}

.floating-card-dragbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  background: rgba(0,0,0,0.3);
  border-bottom: 1px solid rgba(255,176,0,0.12);
  cursor: grab;
  font-size: 10px;
  font-family: 'Fira Code', monospace;
  letter-spacing: 1px;
}

.floating-card-dragbar:active {
  cursor: grabbing;
}

.floating-card-title {
  color: #ffb000;
  font-weight: 700;
  text-transform: uppercase;
  font-size: 10px;
}

.floating-card-collapse-btn {
  width: 24px;
  height: 24px;
  padding: 0;
  background: rgba(255,255,255,0.05);
  border: 1px solid rgba(255,255,255,0.12);
  color: #9f8e78;
  font-size: 12px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 3px;
  transition: all 0.15s;
}

.floating-card-collapse-btn:hover {
  background: rgba(255,176,0,0.15);
  color: #ffb000;
  border-color: rgba(255,176,0,0.3);
}

.floating-card-body {
  overflow-y: auto;
  max-height: 70vh;
  transition: max-height 0.3s ease, opacity 0.2s;
  padding: 0;
}

/* 行动面板特定样式 */
.floating-action-panel {
  width: 220px;
}

/* ===== Step 2: 右侧固定边栏（宽度与行动面板一致 = 220px） ===== */
.right-sidebar {
  position: relative;
  flex: 0 0 220px;          /* 与 .floating-action-panel 同宽 */
  width: 220px;
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 8px;
  box-sizing: border-box;
  background: #0d2240;       /* 与底部栏一致的深蓝底色，便于辨认边界 */
  border-left: 1px solid rgba(90,160,230,0.35);
  overflow: hidden;
  transition: margin-right 0.28s ease;
}
/* 折叠：整条边栏向右滑出视口，腾出地图横向空间 */
.right-sidebar.collapsed {
  margin-right: -220px;
}
/* 折叠把手：fixed 钉在视口右边缘，始终可见（不受侧栏 overflow:hidden 影响） */
.rs-toggle {
  position: fixed;
  right: 220px;
  top: 50%;
  transform: translateY(-50%);
  width: 20px;
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: #ffb000;
  background: rgba(13, 34, 64, 0.92);
  border: 1px solid rgba(90, 160, 230, 0.4);
  border-right: none;
  border-radius: 6px 0 0 6px;
  cursor: pointer;
  z-index: var(--z-panel);
  transition: right 0.28s ease;
}
/* 侧栏收起后，把手移到视口最右边缘 */
.rs-toggle.collapsed {
  right: 0;
}
.rs-toggle:hover {
  background: rgba(255, 176, 0, 0.18);
}
/* 底部操作栏折叠把手：fixed 钉在视口底边缘，始终可见 */
.lz-toggle {
  position: fixed;
  bottom: 230px;
  left: 50%;
  transform: translateX(-50%);
  width: 48px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: #ffb000;
  background: rgba(13, 34, 64, 0.92);
  border: 1px solid rgba(90, 160, 230, 0.4);
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  cursor: pointer;
  z-index: var(--z-panel);
  transition: bottom 0.28s ease;
}
/* 下栏收起后，把手移到视口最底边缘 */
.lz-toggle.collapsed {
  bottom: 0;
}
.lz-toggle:hover {
  background: rgba(255, 176, 0, 0.18);
}
/* 敌方检索：仅一个输入框 */
.rs-search {
  flex: 0 0 auto;
}
.rs-search-input {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 9px;
  font-size: 13px;
  color: #e6f0ff;
  background: rgba(8,51,68,0.7);
  border: 1px solid rgba(255,176,0,0.3);
  border-radius: 5px;
  outline: none;
}
.rs-search-input::placeholder {
  color: rgba(180,215,255,0.45);
}
.rs-search-input:focus {
  border-color: #ffb000;
}
/* 阵营列表 / 敌单位详情 区块（替换出现，占满剩余空间） */
.rs-faction-detail {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;           /* 占满检索框下方的全部空间 */
  min-height: 0;
  background: rgba(8,51,68,0.6);
  border: 1px solid rgba(255,176,0,0.25);
  border-radius: 6px;
  overflow: hidden;
}
.rs-block-title {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  padding: 6px 8px;
  font-size: 13px;
  font-weight: 700;
  color: #ffb000;
  border-bottom: 1px solid rgba(255,176,0,0.2);
  background: rgba(255,176,0,0.06);
}
.rs-back-btn {
  flex: 0 0 auto;
  margin-right: 8px;
  padding: 2px 8px;
  font-size: 12px;
  color: #ffb000;
  background: transparent;
  border: 1px solid rgba(255,176,0,0.4);
  border-radius: 4px;
  cursor: pointer;
}
.rs-back-btn:hover {
  background: rgba(255,176,0,0.12);
}
.rs-collapse-btn {
  flex: 0 0 auto;
  margin-right: 6px;
  width: 20px;
  height: 20px;
  line-height: 1;
  font-size: 12px;
  color: #ffb000;
  background: transparent;
  border: 1px solid rgba(255,176,0,0.4);
  border-radius: 4px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.rs-collapse-btn:hover {
  background: rgba(255,176,0,0.12);
}
.rs-block-title small {
  font-weight: 400;
  font-size: 10px;
  color: rgba(180,215,255,0.55);
  margin-left: 6px;
}
.rs-block-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}
.rs-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: rgba(180,215,255,0.45);
  font-size: 12px;
  letter-spacing: 1px;
}

/* ===== Step 5: 阵营列表 / 敌单位详情 真实内容 ===== */
.rs-list { padding: 4px; display: flex; flex-direction: column; gap: 2px; }
.rs-group-head {
  font-size: 11px;
  font-weight: 700;
  color: rgba(180,215,255,0.75);
  padding: 6px 4px 3px;
  display: flex;
  align-items: center;
  gap: 5px;
}
.rs-dot { width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; }
.rs-unit {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  text-align: left;
  padding: 5px 6px;
  font-size: 12px;
  color: #e6f0ff;
  background: rgba(8,51,68,0.45);
  border: 1px solid rgba(90,160,230,0.18);
  border-radius: 4px;
  cursor: pointer;
}
.rs-unit:hover { background: rgba(255,176,0,0.14); border-color: rgba(255,176,0,0.45); }
.rs-unit-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rs-unit-hpbar {
  flex: 0 0 42px; height: 6px; border-radius: 3px;
  background: rgba(255,255,255,0.12); overflow: hidden;
}
.rs-unit-hpbar i { display: block; height: 100%; background: #2ec27e; }
.rs-unit-hp { flex: 0 0 auto; font-size: 10px; color: rgba(180,215,255,0.6); }
.rs-empty, .rs-d-empty { padding: 16px; text-align: center; font-size: 12px; color: rgba(180,215,255,0.45); }
/* 详情 */
.rs-detail { padding: 8px; display: flex; flex-direction: column; gap: 7px; }
.rs-d-title { font-size: 15px; font-weight: 700; color: #ffb000; }
.rs-d-row { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.rs-d-row > span { flex: 0 0 42px; color: rgba(180,215,255,0.6); }
.rs-d-row > b { color: #e6f0ff; font-weight: 600; }
.rs-hpbar { flex: 1 1 auto; height: 8px; border-radius: 4px; background: rgba(255,255,255,0.12); overflow: hidden; }
.rs-hpbar i { display: block; height: 100%; background: #2ec27e; }
.rs-d-sub { margin-top: 4px; font-size: 11px; font-weight: 700; color: rgba(180,215,255,0.7); border-top: 1px solid rgba(255,176,0,0.18); padding-top: 6px; }
.rs-d-skill { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; padding: 4px 6px; background: rgba(8,51,68,0.45); border-radius: 4px; }
.rs-d-skill-meta { font-size: 10px; color: rgba(180,215,255,0.6); white-space: nowrap; }

/* ===== Step 3: 点击棋子行动菜单（跟随点击点，占位骨架） ===== */
.uam-mask {
  position: absolute;
  inset: 0;
  z-index: var(--z-menu-mask);
  background: transparent;
}
.unit-action-menu {
  position: absolute;
  z-index: var(--z-menu);
  min-width: 140px;
  padding: 6px;
  background: rgba(13,34,64,0.97);
  border: 1px solid rgba(90,160,230,0.5);
  border-radius: 8px;
  box-shadow: 0 6px 22px rgba(0,0,0,0.45);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.uam-title {
  flex: 0 0 auto;
  padding: 2px 4px 6px;
  font-size: 12px;
  font-weight: 700;
  color: #ffb000;
  border-bottom: 1px solid rgba(255,176,0,0.2);
  margin-bottom: 2px;
}
.uam-item {
  flex: 0 0 auto;
  text-align: left;
  padding: 7px 10px;
  font-size: 13px;
  color: #e6f0ff;
  background: rgba(8,51,68,0.6);
  border: 1px solid rgba(90,160,230,0.25);
  border-radius: 5px;
  cursor: pointer;
}
.uam-item:hover {
  background: rgba(255,176,0,0.16);
  border-color: rgba(255,176,0,0.5);
}
/* Step 4: 战术行动技能竖列表 */
.uam-back {
  flex: 0 0 auto;
  margin-right: 8px;
  padding: 2px 8px;
  font-size: 12px;
  color: #ffb000;
  background: transparent;
  border: 1px solid rgba(255,176,0,0.4);
  border-radius: 4px;
  cursor: pointer;
}
.uam-back:hover { background: rgba(255,176,0,0.12); }
.uam-skill-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 260px;
  overflow-y: auto;
}
.uam-skill {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  text-align: left;
  padding: 8px 10px;
  background: rgba(8,51,68,0.6);
  border: 1px solid rgba(90,160,230,0.25);
  border-radius: 5px;
  cursor: pointer;
}
.uam-skill:hover {
  background: rgba(255,176,0,0.16);
  border-color: rgba(255,176,0,0.5);
}
.uam-skill-name {
  font-size: 13px;
  color: #e6f0ff;
  font-weight: 600;
}
.uam-skill-meta {
  flex: 0 0 auto;
  font-size: 11px;
  color: rgba(180,215,255,0.6);
  white-space: nowrap;
}
.uam-skill-empty {
  padding: 10px;
  text-align: center;
  font-size: 12px;
  color: rgba(180,215,255,0.45);
}

.floating-action-panel .floating-card-body {
  padding: 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  /* 纵向侧滑轮：内容溢出时可滚动 */
  max-height: calc(100vh - 70px);
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(255,176,0,0.5) rgba(255,255,255,0.06);
}
.floating-action-panel .floating-card-body::-webkit-scrollbar {
  width: 8px;
}
.floating-action-panel .floating-card-body::-webkit-scrollbar-track {
  background: rgba(255,255,255,0.06);
  border-radius: 4px;
}
.floating-action-panel .floating-card-body::-webkit-scrollbar-thumb {
  background: rgba(255,176,0,0.5);
  border-radius: 4px;
}
.floating-action-panel .floating-card-body::-webkit-scrollbar-thumb:hover {
  background: rgba(255,176,0,0.75);
}

/* 机动拆解区块 */
.ap-mobility-block {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 0;
  border-top: 1px dashed rgba(255,255,255,0.1);
  border-bottom: 1px dashed rgba(255,255,255,0.1);
}
.ap-stat-sub {
  display: flex;
  justify-content: space-between;
  font-size: 9px;
  color: #9f8e78;
  padding-left: 8px;
}
.ap-stat-sub span:last-child {
  color: #ffd479;
  font-weight: 600;
}
/* 体型机动补偿 Buff 角标 */
.mob-buff-chip {
  display: inline-flex; align-items: center; justify-content: center;
  margin-left: 6px; padding: 0 6px; min-width: 18px; height: 16px;
  border-radius: 3px; font-size: 11px; font-weight: 700;
  background: rgba(79, 209, 255, 0.18); color: #9fe3ff;
  border: 1px solid rgba(79, 209, 255, 0.5);
}

/* 阵营面板特定样式 */
.floating-faction-panel {
  width: auto;
  max-width: 95vw;
}

.floating-faction-panel .floating-card-body {
  padding: 8px;
  max-height: 50vh;
}

/* ===== 行动记录浮动窗（战报栏）===== */
.floating-action-log {
  width: 252px;
}

.floating-action-log .log-count {
  background: rgba(255,176,0,0.12);
  color: #ffb000;
  padding: 1px 6px;
  border-radius: 8px;
  font-size: 9px;
  margin-left: 6px;
}

/* 滚动容器：direction:rtl 把垂直滚动条推到左侧；overflow:auto 让水平滚动条落在底部，
   形如普通网页框。entry 再设 ltr 保证文字从左到右。 */
.floating-action-log .floating-card-body {
  direction: rtl;
  padding: 6px;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(255,176,0,0.5) rgba(255,255,255,0.06);
}

.floating-action-log .floating-card-body::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.floating-action-log .floating-card-body::-webkit-scrollbar-track {
  background: rgba(255,255,255,0.06);
  border-radius: 4px;
}

.floating-action-log .floating-card-body::-webkit-scrollbar-thumb {
  background: rgba(255,176,0,0.5);
  border-radius: 4px;
}

.floating-action-log .floating-card-body::-webkit-scrollbar-thumb:hover {
  background: rgba(255,176,0,0.75);
}

.floating-action-log .floating-card-body .log-entry,
.floating-action-log .floating-card-body .log-empty {
  direction: ltr;
  text-align: left;
}

.log-entry {
  font-size: 9px;
  padding: 3px 6px;
  border-radius: 3px;
  font-family: 'Fira Code', monospace;
  line-height: 1.4;
  display: flex;
  gap: 6px;
}

.log-time { color: rgba(255,255,255,0.2); flex-shrink: 0; }
.log-msg { color: rgba(241,243,252,0.5); }

.log-entry.log-system { background: rgba(255,255,255,0.02); }
.log-entry.log-move .log-msg { color: #00b4dc; }
.log-entry.log-attack .log-msg { color: #ff4d4d; }
.log-entry.log-action .log-msg { color: #ffb000; }
.log-entry.log-deploy .log-msg { color: #ffb000; }
.log-entry.log-turn .log-msg { color: rgba(255,176,0,0.7); font-weight: 700; }
.log-entry.log-error .log-msg { color: #ff4d4d; background: rgba(255,77,77,0.1); }
.log-entry.log-info { font-style: italic; }
.log-entry.log-select .log-msg { color: #c1e8ff; }
.log-entry.log-warn .log-msg { color: #ffd479; }

.log-empty {
  color: rgba(241,243,252,0.1);
  font-size: 10px;
  text-align: center;
  padding: 20px 0;
}

.ap-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  gap: 10px;
}

.ap-empty-icon {
  font-size: 32px;
  color: rgba(255,176,0,0.1);
}

.ap-empty-text {
  font-size: 10px;
  color: rgba(241,243,252,0.15);
  text-align: center;
  line-height: 1.6;
}

.ap-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgba(255,255,255,0.06);
}

.ap-unit-icon {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 2px solid #888;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 16px;
  background: rgba(0,0,0,0.3);
}

.ap-unit-info { flex: 1; min-width: 0; }

.ap-name {
  font-weight: 700;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ap-faction {
  font-size: 9px;
  color: rgba(241,243,252,0.3);
}

/* Stats */
.ap-stats {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgba(255,255,255,0.06);
}

/* 状态效果（自动化技能 statusEffects） */
.ap-status-effects {
  padding: 8px 0 10px;
  border-bottom: 1px solid rgba(255,255,255,0.06);
}
.se-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 5px;
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 10px;
  font-family: 'Fira Code', monospace;
  background: rgba(255,255,255,0.04);
  border-left: 3px solid rgba(120,180,255,0.6);
}
.se-chip.se-defense { border-left-color: rgba(255,160,120,0.7); }
.se-chip.se-attack { border-left-color: rgba(120,220,140,0.7); }
.se-chip.se-attack_debuff_target { border-left-color: rgba(255,210,90,0.7); }
.se-label { color: rgba(241,243,252,0.85); font-weight: 600; }
.se-val { color: rgba(241,243,252,0.55); }
.se-count { color: rgba(150,200,255,0.85); }
.se-cond { color: rgba(255,210,90,0.9); background: rgba(255,210,90,0.12); padding: 1px 5px; border-radius: 4px; }

.ap-stat-row {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  font-family: 'Fira Code', monospace;
  color: rgba(241,243,252,0.35);
}

.ap-stat-val {
  color: #9f8e78;
}

/* Actions */
.ap-actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ap-section-title {
  font-size: 9px;
  font-weight: 700;
  color: rgba(255,176,0,0.4);
  letter-spacing: 1px;
  text-transform: uppercase;
  margin-bottom: 2px;
}

.ap-action-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  background: rgba(255,255,255,0.03);
  border: 1px solid rgba(255,255,255,0.08);
  color: #9aa0a6;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s;
  font-family: inherit;
  text-align: left;
}

.ap-action-btn:hover:not(:disabled) {
  background: rgba(255,176,0,0.08);
  border-color: rgba(255,176,0,0.25);
  color: #ffb000;
}

.ap-action-btn.active {
  background: rgba(0,180,220,0.1);
  border-color: #00b4dc;
  color: #00b4dc;
}

.ap-action-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
  text-decoration: line-through;
}

.ap-standby-badge {
  margin-top: 4px;
  padding: 4px 6px;
  font-size: 10px;
  font-weight: 700;
  text-align: center;
  color: #ffd24a;
  background: rgba(255,176,0,0.1);
  border: 1px solid rgba(255,176,0,0.3);
  border-radius: 4px;
}

.ap-action-icon {
  font-size: 12px;
  width: 18px;
  text-align: center;
}

.ap-action-label {
  flex: 1;
}

.ap-action-hint {
  font-size: 8px;
  color: rgba(241,243,252,0.2);
  font-family: 'Fira Code', monospace;
}

/* ===== Tactical Action Panel ===== */
.ap-tactical {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 380px;
  overflow-y: auto;
  padding-right: 2px;
}

.ap-tactical::-webkit-scrollbar {
  width: 3px;
}

.ap-tactical::-webkit-scrollbar-thumb {
  background: rgba(255,176,0,0.15);
  border-radius: 2px;
}

.ap-skill-group-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 6px;
  margin-top: 6px;
  font-size: 9px;
  font-weight: 700;
  color: rgba(255,255,255,0.5);
  letter-spacing: 0.5px;
  border-bottom: 1px solid rgba(255,255,255,0.06);
}

.ap-skill-group-label:first-of-type {
  margin-top: 2px;
}

.sk-durability {
  font-size: 8px;
  color: rgba(255,176,0,0.6);
  font-family: 'Fira Code', monospace;
}

.sk-durability b {
  color: #ffb000;
}

/* Skill buttons */
.ap-skill-btn {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  background: rgba(255,176,0,0.06);
  border: 1px solid rgba(255,176,0,0.15);
  color: #ffb000;
  font-size: 10px;
  cursor: pointer;
  font-family: inherit;
  text-align: left;
  transition: all 0.15s;
  width: 100%;
}

.ap-skill-btn:hover:not(:disabled) {
  background: rgba(255,176,0,0.12);
  border-color: rgba(255,176,0,0.35);
}

.ap-skill-btn.active {
  background: rgba(0,180,220,0.12);
  border-color: #00b4dc;
  color: #00b4dc;
}

.ap-skill-btn:disabled,
.ap-skill-btn.skill-disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.ap-skill-btn.ap-basic-attack {
  background: rgba(19,255,67,0.08);
  border-color: rgba(19,255,67,0.2);
  color: #13ff43;
}

.ap-skill-btn.ap-basic-attack:hover {
  background: rgba(19,255,67,0.15);
}

.ap-skill-btn.ap-basic-attack.active {
  background: rgba(19,255,67,0.18);
  border-color: #13ff43;
}

.ap-skill-btn.ap-royroy-deploy {
  background: rgba(156,39,176,0.08);
  border-color: rgba(156,39,176,0.25);
  color: #ce93d8;
}

.ap-skill-btn.ap-royroy-deploy:hover {
  background: rgba(156,39,176,0.15);
}

/* Skill card internals */
.sk-top {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sk-name {
  font-weight: 700;
  font-size: 10px;
  flex: 1;
}

.sk-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 8px;
  color: rgba(255,255,255,0.4);
  font-family: 'Fira Code', monospace;
}

.sk-range {
  color: rgba(0,180,220,0.7);
}

.sk-attr {
  color: rgba(255,176,0,0.5);
  text-transform: uppercase;
}

.sk-desc {
  font-size: 8px;
  color: rgba(255,255,255,0.28);
  line-height: 1.4;
}

.sk-tags {
  display: flex;
  gap: 3px;
  flex-wrap: wrap;
}

.sk-tag {
  font-size: 7px;
  padding: 1px 4px;
  border-radius: 2px;
  font-weight: 700;
  letter-spacing: 0.3px;
}

.tag-hit { background: rgba(255,77,77,0.2); color: #ff4d4d; }
.tag-crit { background: rgba(255,176,0,0.2); color: #ffb000; }
.tag-pierce { background: rgba(156,39,176,0.2); color: #ce93d8; }
.tag-leech { background: rgba(0,200,83,0.2); color: #00c853; }

/* Skill type badges */
.skill-type-badge {
  font-size: 7px;
  padding: 1px 5px;
  border-radius: 3px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  white-space: nowrap;
  flex-shrink: 0;
}

.badge-basic { background: rgba(19,255,67,0.2); color: #13ff43; }
.badge-deploy { background: rgba(156,39,176,0.2); color: #ce93d8; }
.badge-melee { background: rgba(255,77,77,0.2); color: #ff6b6b; }
.badge-ranged { background: rgba(0,180,220,0.2); color: #4dd0e1; }
.badge-auto { background: rgba(255,176,0,0.2); color: #ffb000; }
.badge-special { background: rgba(156,39,176,0.2); color: #ce93d8; }

.skill-hint-name {
  color: #ffb000;
  font-weight: 700;
}

/* Passive Skills Panel */
.ap-passive {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 6px 8px;
  background: rgba(255,255,255,0.02);
  border: 1px solid rgba(255,255,255,0.04);
  border-radius: 4px;
  margin-bottom: 4px;
}

.ap-passive-item {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 2px 0;
  font-size: 9px;
}

.ps-name {
  color: rgba(100,180,255,0.8);
  font-weight: 700;
  flex-shrink: 0;
  min-width: 48px;
  font-size: 8px;
  letter-spacing: 0.3px;
}

.ps-desc {
  color: rgba(255,255,255,0.3);
  font-style: italic;
  font-size: 8px;
  line-height: 1.3;
}

/* Skill durability & info labels */
.sk-info {
  color: rgba(0,180,220,0.7);
  font-size: 8px;
}

.sk-attrinfo {
  color: rgba(255,255,255,0.7);
  font-size: 9px;
  font-weight: 600;
  flex: 1;
}

.sk-durability-label {
  color: rgba(255,176,0,0.7);
  font-size: 8px;
  margin-left: auto;
}

.sk-durability-label b {
  color: #ffb000;
}

/* Mode hint */
.ap-mode-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  background: rgba(255,176,0,0.08);
  border: 1px solid rgba(255,176,0,0.25);
  font-size: 10px;
  color: #ffb000;
  margin-top: auto;
}

.ap-cancel-btn {
  background: rgba(255,77,77,0.06);
  border: 1px solid rgba(255,77,77,0.3);
  color: #ff4d4d;
  cursor: pointer;
  padding: 3px 8px;
  font-size: 10px;
  border-radius: 3px;
  font-family: inherit;
  transition: all 0.15s;
}
.ap-cancel-btn:hover {
  background: rgba(255,77,77,0.15);
  border-color: #ff4d4d;
}

.jump-input {
  width: 50px;
  padding: 2px 4px;
  background: #083344;
  border: 1px solid rgba(255,176,0,0.3);
  color: #ffb000;
  font-size: 9px;
  font-family: 'Fira Code', monospace;
  text-align: center;
}
.jump-input:focus { outline: none; border-color: #ffb000; }
.jump-go-btn {
  padding: 2px 8px;
  background: rgba(255,176,0,0.1);
  border: 1px solid rgba(255,176,0,0.3);
  color: #ffb000;
  font-size: 9px;
  cursor: pointer;
  font-family: inherit;
}
.jump-go-btn:hover { background: rgba(255,176,0,0.2); }
.jump-cancel-btn {
  padding: 2px 4px;
  background: transparent;
  border: none;
  color: rgba(255,255,255,0.3);
  font-size: 10px;
  cursor: pointer;
}
.jump-cancel-btn:hover { color: #ff4d4d; }

.faction-jump-btn {
  margin-left: auto;
  padding: 1px 6px;
  background: transparent;
  border: 1px solid rgba(255,255,255,0.15);
  color: rgba(255,255,255,0.4);
  font-size: 12px;
  cursor: pointer;
  border-radius: 3px;
  transition: all 0.15s;
  font-family: inherit;
}
.faction-jump-btn:hover { color: #ffb000; border-color: rgba(255,176,0,0.4); background: rgba(255,176,0,0.08); }

/* 阵营技能按钮行 */
.faction-skills-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 8px;
  border-top: 1px solid rgba(255,255,255,0.06);
  border-bottom: 1px solid rgba(255,255,255,0.06);
}
.faction-skill-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  background: rgba(255,255,255,0.03);
  border: 1px solid rgba(255,255,255,0.1);
  color: rgba(193,232,255,0.7);
  font-size: 10px;
  cursor: pointer;
  transition: all 0.15s;
}
.faction-skill-btn:hover {
  background: rgba(255,176,0,0.08);
  border-color: rgba(255,176,0,0.3);
  color: #ffb000;
}
.faction-skill-btn.disabled {
  opacity: 0.35;
  cursor: not-allowed;
  color: rgba(193,232,255,0.25);
}
.faction-skill-btn.disabled:hover {
  background: rgba(255,255,255,0.03);
  border-color: rgba(255,255,255,0.1);
  color: rgba(193,232,255,0.25);
}
.skill-icon { font-size: 12px; }
.skill-label { font-weight: 500; }

.faction-ability-btn {
  padding: 0 4px;
  background: transparent;
  border: 1px solid rgba(255,176,0,0.2);
  color: #ffb000;
  font-size: 10px;
  cursor: pointer;
  border-radius: 2px;
  transition: all 0.15s;
}
.faction-ability-btn:hover:not(.disabled) { background: rgba(255,176,0,0.15); border-color: #ffb000; }
.faction-ability-btn.disabled { opacity: 0.3; cursor: not-allowed; }

.ap-skip-btn {
  background: rgba(180,180,180,0.03) !important;
  border-color: rgba(180,180,180,0.12) !important;
  color: rgba(241,243,252,0.5) !important;
}
.ap-skip-btn:hover:not(:disabled) {
  background: rgba(180,180,180,0.08) !important;
  border-color: rgba(0,180,220,0.3) !important;
  color: #00b4dc !important;
}

.ap-victory-info {
  padding: 8px 10px;
  background: rgba(0,180,220,0.05);
  border: 1px solid rgba(0,180,220,0.15);
  border-radius: 4px;
  margin-bottom: 6px;
  font-size: 9px;
  color: rgba(241,243,252,0.5);
}
.victory-type { font-weight: 700; color: #00b4dc; font-size: 10px; margin-top: 2px; }
.victory-detail { color: rgba(241,243,252,0.3); margin-top: 1px; }
.victory-cooldown { margin-top: 4px; padding-top: 4px; border-top: 1px solid rgba(255,255,255,0.05); }
.victory-cooldown div { color: rgba(241,243,252,0.4); line-height: 1.6; }

/* 实时胜利结算遮罩 */
.victory-overlay {
  position: fixed; inset: 0; z-index: var(--z-modal-top);
  display: flex; align-items: center; justify-content: center;
  background: rgba(6, 10, 20, 0.72);
  backdrop-filter: blur(3px);
}
.victory-card {
  min-width: 280px; padding: 28px 32px; text-align: center;
  background: linear-gradient(160deg, #14203a, #0c1426);
  border: 1px solid rgba(0, 180, 220, 0.5);
  border-radius: 14px;
  box-shadow: 0 12px 48px rgba(0, 180, 220, 0.25);
}
.victory-title { font-size: 22px; font-weight: 800; color: #ffd24a; letter-spacing: 2px; }
.victory-winner { margin-top: 14px; font-size: 16px; color: #f1f3fc; font-weight: 600; }
.victory-cond { margin-top: 6px; font-size: 13px; color: #00b4dc; }
.victory-msg { margin-top: 8px; font-size: 12px; color: rgba(241,243,252,0.55); }
.victory-close {
  margin-top: 20px; padding: 8px 26px; cursor: pointer;
  background: rgba(0,180,220,0.15); border: 1px solid #00b4dc;
  border-radius: 8px; color: #00b4dc; font-size: 13px;
}
.victory-close:hover { background: rgba(0,180,220,0.28); }

/* ===== Concealment Indicator on Canvas ===== */
.conceal-indicator {
  font-size: 9px;
  color: rgba(0,180,220,0.6);
}

/* ===== P1-7：我方「隐匿中」状态标识（面板 / 工具栏 / 阵营列表）=====
   目标：不依赖地图滤镜，玩家也能一眼看到「我自己正在隐匿」；
   悬停（title）给出解除条件：攻击 / 敌方进入距离 1 / 被侦查命中即解除。 */
.conceal-badge {
  position: absolute;
  top: 4px; right: 6px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--acid-stealth-dim, rgba(126, 87, 194, 0.22));
  border: 1px solid rgba(179, 157, 219, 0.55);
  color: #d1c4e9;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.5px;
  line-height: 1.2;
  white-space: nowrap;
  pointer-events: auto;         /* 保证 title 悬停说明可触发 */
  cursor: help;
  z-index: var(--z-content);
  box-shadow: 0 0 10px rgba(126, 87, 194, 0.35);
  animation: concealPulse 1.8s ease-in-out infinite;
}
.conceal-badge .cb-icon { font-size: 12px; }
.conceal-badge .cb-tip {
  font-weight: 400;
  font-size: 10px;
  opacity: 0.78;
  letter-spacing: 0;
}
.conceal-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  margin-left: 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  color: #d1c4e9;
  background: var(--acid-stealth-dim, rgba(126, 87, 194, 0.22));
  border: 1px solid rgba(179, 157, 219, 0.5);
  cursor: help;
  white-space: nowrap;
}
.rs-stealth-chip {
  flex: 0 0 auto;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9.5px;
  font-weight: 700;
  color: #d1c4e9;
  background: var(--acid-stealth-dim, rgba(126, 87, 194, 0.22));
  border: 1px solid rgba(179, 157, 219, 0.45);
  cursor: help;
  white-space: nowrap;
}
@keyframes concealPulse {
  0%, 100% { box-shadow: 0 0 6px rgba(126, 87, 194, 0.30); }
  50%      { box-shadow: 0 0 14px rgba(179, 157, 219, 0.60); }
}
@media (prefers-reduced-motion: reduce) {
  .conceal-badge { animation: none; }
}

/* Phase8: Dice Roll Overlay */
.dice-overlay {
  position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
  background: rgba(0,0,0,0.75); z-index: var(--z-modal-top);
  display: flex; align-items: center; justify-content: center;
  backdrop-filter: blur(4px);
}
.dice-panel {
  background: linear-gradient(135deg, #0a1628, #001620);
  border: 2px solid #ffb000; border-radius: 8px;
  padding: 32px 40px; min-width: 340px; text-align: center;
  box-shadow: 0 0 40px rgba(255,176,0,0.15);
}
.dice-title { font-size: 18px; font-weight: 700; color: #ffb000; letter-spacing: 2px; margin-bottom: 8px; }
.dice-info { font-size: 11px; color: rgba(193,232,255,0.5); margin-bottom: 24px; }
.dice-result-area { min-height: 80px; margin-bottom: 20px; }
.dice-prompt { font-size: 13px; color: rgba(193,232,255,0.4); }
.dice-prompt kbd { background: rgba(255,176,0,0.15); border: 1px solid rgba(255,176,0,0.3); padding: 2px 8px; border-radius: 3px; color: #ffb000; font-family: inherit; }
.dice-number { font-size: 48px; font-weight: 700; color: #ffd597; }
.dice-number.final { animation: dicePop 0.3s ease-out; }
@keyframes dicePop { 0% { transform: scale(1.5); opacity: 0.3; } 100% { transform: scale(1); opacity: 1; } }
.dice-rolling .dice-number { animation: diceShake 0.05s infinite; }
@keyframes diceShake { 0% { transform: translateX(-3px); } 50% { transform: translateX(3px); } 100% { transform: translateX(-3px); } }
.result-success { font-size: 24px; font-weight: 900; color: #13ff43; letter-spacing: 4px; animation: dicePop 0.3s ease-out; text-shadow: 0 0 10px rgba(19,255,67,0.5); }
.result-fail { font-size: 20px; font-weight: 700; color: #ff5252; }
.bonus-info { font-size: 12px; color: #ffb000; margin-top: 4px; }
.dice-actions { display: flex; gap: 10px; justify-content: center; }
.dice-btn {
  padding: 10px 24px; font-size: 12px; font-weight: 700; letter-spacing: 1px;
  border: 1px solid rgba(159,142,120,0.3); cursor: pointer; font-family: inherit;
  transition: all 0.2s;
}
.dice-btn.roll { background: rgba(255,176,0,0.15); border-color: #ffb000; color: #ffb000; }
.dice-btn.roll:hover { background: rgba(255,176,0,0.25); box-shadow: 0 0 10px rgba(255,176,0,0.3); }
.dice-btn.confirm { background: rgba(19,255,67,0.1); border-color: #13ff43; color: #13ff43; }
.dice-btn.confirm:hover { background: rgba(19,255,67,0.2); box-shadow: 0 0 10px rgba(19,255,67,0.3); }
.dice-btn.cancel { background: rgba(0,0,0,0.2); border-color: rgba(159,142,120,0.15); color: rgba(193,232,255,0.4); }
.dice-btn.cancel:hover { border-color: rgba(255,82,82,0.3); color: #ff5252; }


/* Phase 11: 万能语法标签 */
.sk-tags-group { display: inline-flex; gap: 2px; flex-wrap: wrap; }
.sk-tag.tag-dkind { background: rgba(255,176,0,0.15); color: #ffb000; }
.sk-tag.tag-atype { background: rgba(0,180,220,0.15); color: #00b4dc; }
.sk-tag.tag-dice { background: rgba(156,39,176,0.15); color: #ce93d8; }
.sk-tag.tag-height { background: rgba(76,175,80,0.15); color: #81c784; }
.sk-tag.tag-range { background: rgba(255,152,0,0.15); color: #ffb74d; }
.sk-tag.tag-acc { background: rgba(63,81,181,0.15); color: #7986cb; }

/* ===== Batch D-4.3 反应奇袭 QTE + Screen Tone ===== */
/* 模块3：全端暗绿赛博朋克滤镜 + 高对比度荧光线条网格闪烁，掩盖 10 秒挂起等待 */
.surprise-screen-tone {
  position: fixed; inset: 0; pointer-events: none; z-index: var(--z-perform);
  background:
    repeating-linear-gradient(0deg, rgba(105,240,174,0.10) 0 1px, transparent 1px 38px),
    repeating-linear-gradient(90deg, rgba(105,240,174,0.10) 0 1px, transparent 1px 38px),
    rgba(0,70,28,0.30);
  animation: surpriseTone 1.1s ease-in-out infinite alternate, surpriseGridFlicker 2.2s steps(2,end) infinite;
}
@keyframes surpriseTone { from { background-color: rgba(0,60,20,0.16);} to { background-color: rgba(0,110,36,0.40);} }
@keyframes surpriseGridFlicker { 0% { opacity: 0.78; } 50% { opacity: 1; } 100% { opacity: 0.86; } }
.surprise-qte-overlay { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; z-index: var(--z-modal); }
/* 奇袭挂起提示条：不是反应者时只读展示，绝不遮挡操作（pointer-events:none） */
.surprise-wait-chip {
  position: fixed; left: 50%; top: 12px; transform: translateX(-50%);
  z-index: var(--z-panel, 60); pointer-events: none;
  padding: 6px 14px; border-radius: 999px;
  font-size: 13px; font-weight: 700; letter-spacing: 1px;
  color: #69f0ae; background: rgba(6, 24, 14, 0.88);
  border: 1px solid rgba(105, 240, 174, 0.55);
  box-shadow: 0 2px 14px rgba(0, 0, 0, 0.5);
  animation: surpriseWaitPulse 1.2s ease-in-out infinite alternate;
}
@keyframes surpriseWaitPulse { from { opacity: 0.72; } to { opacity: 1; } }
.surprise-qte-card { background: rgba(10,20,15,0.96); border: 1px solid #2e7d32; border-radius: 12px; padding: 24px 28px; width: min(520px, 94vw); text-align: center; box-shadow: 0 8px 40px rgba(0,0,0,0.6); }
.surprise-qte-title { font-size: 20px; font-weight: 700; color: #69f0ae; margin-bottom: 8px; }
.surprise-qte-sub { color: #cfd8dc; font-size: 14px; margin-bottom: 12px; }
.surprise-qte-timer { color: #ffb74d; font-size: 16px; margin-bottom: 16px; font-weight: 600; }
.surprise-qte-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
.surprise-btn {
  padding: 10px 14px; border-radius: 8px; border: none; font-size: 14px; font-weight: 600; cursor: pointer;
  /* P1-6：按钮内两行——主选项名 + 一句后果说明 */
  display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center;
  min-width: 108px; max-width: 148px;
}
.surprise-btn .sb-label { font-size: 15px; font-weight: 700; letter-spacing: 2px; }
.surprise-btn .sb-desc { font-size: 10.5px; font-weight: 400; line-height: 1.45; opacity: 0.86; }
.surprise-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.surprise-btn.replace { background: #2e7d32; color: #fff; }
.surprise-btn.counter { background: #1565c0; color: #fff; }
.surprise-btn.giveup { background: #455a64; color: #fff; }

/* ===== Batch D-4.2 移动伏击红屏警报 ===== */
.ambush-alert-overlay { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; z-index: var(--z-alert); pointer-events: none; background: rgba(180,0,0,0.22); animation: ambushFlash 0.6s ease-in-out infinite alternate; }
@keyframes ambushFlash { from { background: rgba(180,0,0,0.12);} to { background: rgba(220,0,0,0.34);} }
.ambush-alert-text { font-size: 28px; font-weight: 800; color: #fff; text-shadow: 0 2px 12px rgba(0,0,0,0.8); letter-spacing: 2px; }
</style>