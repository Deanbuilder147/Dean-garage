# 机甲战棋 (Mecha Battle)

> **单体架构（Monorepo）**：本目录是项目唯一构建与部署入口。生产由 `docker compose up -d` 拉起 **4 个容器**：`mecha-gateway`(3006) / `mecha-comm`(3005) / `mecha-frontend`(8081) / `mecha-battle-db`(5432)。战斗逻辑以 `.cjs` 引擎形式编译进 `mecha-gateway` 镜像（经 `backend-gateway/src/combatBridge.ts` 桥接 `services/combat-service/src/services/combatCore/`），**没有独立的 combat 容器**。

机甲题材的回合制六角格战棋。词条（技能/被动/反应）用「六段 + 语义原子」模型在编辑器里零代码编排，配完即跑。

## 技术栈

- 前端：Vue 3 + Vite + Pinia + Vue Router + PixiJS
- 后端：Node.js + Express（单体网关，ES Modules）
- 数据库：SQLite（默认）/ PostgreSQL（Docker 可选）
- 实时通信：Socket.IO
- 认证：JWT
- 部署：Docker Compose

## 快速开始

```bash
cp .env.example .env          # 编辑 .env 填入实际值
docker compose up -d          # 启动全部 4 个容器
docker compose ps             # 查看状态
```

前端访问 `http://106.54.197.69:8081`。

## ⚠ 项目总览

**本仓库的结构、部件状态、部署事实，以工作区根
`docs/项目总览.md` 为准**（该文档为「项目总览」，**非制作规范**）。本 README 仅作入口概览，
详细内容（端口/路由/地址契约、六段模型、战斗管线）请查阅该总览文档。
具体制作规范将另行编制，届时以规范为准。

> 旧的微服务拆分架构（Auth3001/Hangar3002/Map3003/Combat3004/Online3006）**已于单体化改造中废弃**：
> - `auth/map/hangar/online-battle-service` 独立外壳已归档至 `services/_archive/`；
> - `combat-service` 的独立外壳已废弃，但其 `combatCore/` 是活跃战斗引擎（被 gateway 桥接），保留未动；
> - 历史审计报告与旧设计稿已归档至 `_archive-2026-09-22/`。
> 请勿再参考这些旧架构。
