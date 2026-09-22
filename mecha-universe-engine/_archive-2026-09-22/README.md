# 归档区（2026-09-22 梳理）

本目录存放 2026-09-22 项目全盘梳理时识别出的**过时/遗留文件**，已从原位置移入此处，**未删除**，可随时回溯。

## 归档内容

- `_v3.cjs` / `_v4.cjs`：重复的一次性 HTTP 探针，不在任何构建/运行链路。
- `glossary-edit-prototype.html` / `canvas-layers-explainer.html`：独立遗留原型，无任何代码 import。
- `code-index.md`：2026-06-25 部署架构文档，描述的是已废弃的旧 monolith 状态。
- `knip.json`：死代码检测工具配置，非运行时构件。
- 词条编辑器系列审计报告（2026-08-04 四篇，含 `_副本`）：历史复核报告。
- `六角格测距-坐标转换真理.md` / `词条库中枢改造设计文档-v1.0.md`：旧版设计稿，已被《项目总览与制作规范（权威基线）》与原子/六段规范取代。

## 说明

- 前端死组件 `components/glossary-editor/` 与 `components/glossary-hub/` 已移至 `frontend/src/components/_archive/`（仅被 `views/_archive/` 的旧编辑器引用）。
- legacy 微服务 `services/auth|map|hangar|online-battle-service/` 已移至 `services/_archive/`。经核查地形链路不依赖 `map-service`（`terrainMovement.cjs` 的 `loadTerrainTypes` 在战斗流程中未被调用，且失败回退内置 `FALLBACK_TERRAINS`），移动安全。
- `services/combat-service` 的独立微服务外壳已废弃，但其 `combatCore/` 是活跃引擎（被 gateway 桥接），**保留未动**。

项目总览见工作区根 `docs/项目总览.md`（该文档为项目总览，制作规范将另行编制）。
