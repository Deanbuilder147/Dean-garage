# 【2611最新版】项目整理记录 — 2026-11-22

## 版本状态（"最新版本"确认）
- 本地分支：`refactor/bigbang-bus`，HEAD `58198bc`，2026-09-24 的最后一批词条/扫射链修复。
- 远端：`origin/main` 只有 `main`；本地 `refactor/bigbang-bus` 领先 `origin/main` 15+ 提交，且已包含 `main` 的 2 个文档提交 → **本地就是全网最新，无更新可拉取**。
- 服务器 `106.54.197.69:/root/mecha-universe-engine`：非 git 仓库，源码时间停在 2026-08-15/19/23，运行容器已 Up 2 months → 部署版比本地旧，不能反向同步覆盖本地。
- 结论：整理 = 确认本地为真相源 + 重启本地服务 + 记录耦合点；不做任何"拉取/覆盖本地"操作。

## 本地运行环境（node 裸跑，非 docker）
- 网关：`npm run dev --workspace backend-gateway`，`DB_PATH=<快照库>`，`DATA_DIR=/tmp/mecha-data`，:3006，health ok。
- 前端：`frontend/npm run dev`，:8081，proxy `/api` → localhost:3006。
- 本地兼容改动（未提交，docker 行为不变）：`terrain.ts`/`assetGen.ts`/`units.ts` 的 `/data/images` 改为 `DATA_DIR || '/data'`；`backend-gateway/services -> ../services` 软链（解析 combat-service 的 .cjs）。
- 数据：`mecha-server-data-20260922/.../mecha-universe.db` 含 6 张地图，靶场 `map-range-target` 100x100/909 格/9 靶子完好。

## 词条系统现状（为架构问题提供事实基础）
### 编辑端
- 主编辑器 `frontend/src/views/GlossaryForgeCrystalView.vue` + `frontend/src/battle/glossary/useGlossaryForge.js`：六段树 `WHEN/IF/ROLL/DO/AFTER/COST`，产物 `{schema_version:2, tree, effects, roll.segments}`，原子 `{type, atom_key, effectType, params}`。
- 保存 API：`glossaryAPI.saveConfig` → `POST /combat-glossary/config`，提交 `{skills: ...}`。
- Excel 导入两步法 `/import-excel` 预览 + `/import-apply` 落盘。

### 双存储脑裂（核心痛点）
- 存储 A（战斗真相源）：`services/combat-service/src/config/glossary-skill-config.json`，由 `configLoader.cjs` 每次调用同步 `readFileSync` 加载，无缓存。
- 存储 B（编辑器写）：`backend-gateway/data/glossary-skill-config.json`（仓库中不存在，首次 POST 创建），`backend-gateway/src/routes/glossary.ts` 独立读写并合并硬编码 `CORE_SKILLS`。
- 归档设计文档已记录"两者互不同步 → 编辑器词条战斗引擎看不到"，当前代码仍双写，未修。

### 配置 → 生效链路
- 战斗侧：`getSkillConfig()` → `skillExecutor._walkPhaseTree` → `effectExecutor`（~70 handler 硬代码表）。
- 词条(tag)侧：网关 `combat.ts` 10 秒节流热装载 → `configTagBridge`（跳过迁移占位/无 WHEN/未知相位）→ `tagCompiler` 翻译六段 → `tagRegistry.loadFromConfig`（配置优先覆盖内置）→ `hookChain` 按相位派发 → `tagProcessor`/`tagEffectApplier`。
- 硬代码：`CORE_SKILLS`、10 内置 tag、HookChain 相位表、effect handler 表、8 个 reactionHooks raw handler、`tagProcessor.checkMap`。
- 耦合点：编辑器必须产出引擎 handler 真名与已知相位，否则被 bridge 跳过或 compiler 告警；网关 `nodeRequire` 共享 combatCore 单例。

### 校验与"展示正确"
- 保存期 `lintSkillReal` 对改动词条做 ROLL 取代硬阻断（`force:true` 绕过）；`validateGlossaryConfig` 仅 warning。
- 模拟端点：`/tag-config/simulate`、`/test-skill`、`/hub-config/simulate-skill` 调用真实 SkillExecutor。
- 测试：`scripts/test-glossary-entry.cjs`、`verify-roll-branch-tree.cjs`、phase3~6 测试覆盖"配置→引擎"，但**无"编辑器产物→引擎→展示层"自动化闭环**（GlossaryView/CarouselView 展示不参与断言）。

### 分离痕迹
- 已有：`/combat-glossary` 独立 URL 前缀、workspace 拆分、Excel 导入导出、一次性脚本 `gen-glossary-import.py`。
- 缺失：编辑器无独立 package/服务，无独立配置仓库，"植入"仍是运行时读 JSON 而非生成硬代码。
