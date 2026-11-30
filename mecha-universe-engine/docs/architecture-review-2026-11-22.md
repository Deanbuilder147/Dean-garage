# 【2611最新版】机甲战棋引擎 · 架构审视报告

日期：2026-11-22 ｜ 视角：架构工程师 ｜ 范围：全仓（代码 / 数据 / 部署 / 测试 / 可观测性）
方法：4 轮只读探索 + 4 处高危点源码交叉验证；所有结论均附绝对路径与行号。

---

## 目录
- [第一部分：项目整理与版本结论](#第一部分项目整理与版本结论)
- [第二部分：架构问题回答（词条系统拆分）](#第二部分架构问题回答词条系统拆分)
- [第三部分：全项目架构审视](#第三部分全项目架构审视)
- [第四部分：整改优先级路线图](#第四部分整改优先级路线图)

---

# 第一部分：项目整理与版本结论

## 1.1 版本状态：本地就是最新真相源
- 本地分支 `refactor/bigbang-bus`，HEAD `58198bc`（2026-09-24 词条/扫射链最后修复）；领先 `origin/main` 15+ 提交，且已包含 `main` 的 2 个文档提交。`origin` 只有 `main`，`git fetch` 后无更新可拉。
- 服务器 `106.54.197.69:/root/mecha-universe-engine` 非 git 仓库，源码时间停在 2026-08-15/19/23（maps.ts / configLoader.cjs / glossary-skill-config.json），容器 Up 2 months。**服务器部署版比本地旧约 1 个月，不能反向同步覆盖本地。**
- 结论："确保本地最新"= 确认本地为真相源 + 重启本地服务 + 记录耦合点，不做任何拉取/覆盖。

## 1.2 本地运行环境（node 裸跑，非 docker）
- 网关 `npm run dev --workspace backend-gateway`（:3006，health ok）：`DB_PATH=<快照库>`、`DATA_DIR=/tmp/mecha-data`。
- 前端 `frontend/npm run dev`（:8081，HTTP 200），proxy `/api` → `localhost:3006`。
- 本地兼容改动（未提交，docker 行为不变）：`terrain.ts` / `assetGen.ts` / `units.ts` 中 `/data/images` → `DATA_DIR || '/data'`；`backend-gateway/services -> ../services` 软链（解析 combat-service 内部 .cjs）。这些是本地裸跑 workaround，不是架构缺陷，但暴露了"网关深度耦合 combat-service 内部路径"的真实问题（见 3.1）。
- 数据：`mecha-server-data-20260922/.../mecha-universe.db` 含 6 张地图，靶场 `map-range-target` 100×100 / 909 格 / 9 靶子完好。

## 1.3 整理记录
详见 `docs/project-tidy-2026-11-22.md`（版本状态、服务状态、词条系统现状基线）。

---

# 第二部分：架构问题回答（词条系统拆分）

## Q1：编辑与游戏拆成两系统 + 新词条"硬代码植入"游戏，能否降低制作难度？

**结论：方向正确，但"硬代码"没抓住真正难点。降低的是"运维/一致性"难度，没降低"创作/契约"难度，还会牺牲热迭代。**

它确实解决的（当前真实痛点）：
- **双库脑裂**：编辑器写 `backend-gateway/data/glossary-skill-config.json`（存储 B），战斗引擎读 `services/combat-service/src/config/glossary-skill-config.json`（存储 A）。归档设计文档 `_archive-2026-09-22/词条编辑器-中枢改造设计文档-v1.0.md:49,77-80` 已明确记载两者互不同步 → 编辑器词条引擎看不到。构建期植入可根除。
- **静默跳过**：`configTagBridge.cjs:75-120` 对未知相位/迁移占位树/无 WHEN 基础词条静默跳过（启动日志"跳过 43 个"）；`configLoader.cjs:22-41,88-99` 的 `validateGlossaryConfig` 仅 warning。构建期生成可改为编译期失败。
- **版本可追溯**：产物明确绑定词条版本。

它解决不了的（关键）：
- 真正的难度在**编辑器产物与引擎契约对齐**：编辑器必须产出引擎 handler 真名、`atom_key`、HookChain 已知相位（`glossary.ts:300-333` 用 `lintSkillReal` 硬阻断 ROLL 取代正是为此）。硬代码仍要用同样这些名字和相位——耦合从运行时搬到构建时，没有消失，除非两边**共享同一份契约定义**。
- **失去热迭代**：`combat.ts:151` 的 10 秒节流热装载让词条改动即时可试（最近扫射链反复调高度依赖此能力）。硬代码植入后每次改动需重建+部署，对内容创作是净损失。
- **动态内容无法接纳**：地图已有 `is_public/review_status` 审核流，词条若也支持用户投稿，硬代码无法运行时接纳。

**准确表述**：解耦值得做，但降难度的关键是 ①单一写入口（消灭双库）+ ②共享契约包；"硬代码植入"只是实现 ① 的最贵手段（牺牲热更新）。若走植入路线，应定义为"编辑器导出**带版本号的词条 bundle** → 构建期 codegen 进游戏"，bundle schema 由共享包定义。

## Q2：词条系统内独立核心系统，确保新词条展示正确，可行吗？

**结论：可行且是 Q1 的必需品，但存在会让问题恶化的设计陷阱。**

现状缺口：
- 已有 `/tag-config/simulate`、`/test-skill`、`/hub-config/simulate-skill`（`glossary.ts:776-802,807+,978+`）调用**真实 `SkillExecutor`**，但都在**游戏侧网关**，不在编辑器。
- 编辑器预览页 `frontend/public/glossary-branch-three-col.html`、`glossary2/index.html` 用 MOCK/SVG 静态数据，非真实引擎。
- **无"编辑器产物 → 引擎 → 展示层"自动化闭环**：phase3~6 测试只覆盖"配置→引擎"，`GlossaryView/CarouselView` 展示不参与断言。

**陷阱**：若在词条系统里**另写一套引擎**（编辑器自己实现相位解析/效果执行），就是把 Q1 想解决的脑裂在引擎层复制一遍，必然"编辑器预览正确、游戏里不对"。

**正确做法**——把核心抽成共享包，编辑器只做薄壳校验台：
1. 抽 `shared-kernel/glossary-core`：相位表、atom/handler 注册表、`tagCompiler`、`SkillExecutor` dry-run 入口，作为唯一真相源。
2. 编辑器"核心系统"= 薄壳调用同一核心做四件事：
   - 编译可达性（模拟 `configTagBridge`+`tagCompiler`，被跳过即报错）；
   - 契约完整性（`effectType`/`atom_key` 解析到真实 handler、ROLL 分段合法）；
   - 干跑执行（真实 `SkillExecutor` 合成战斗确认效果触发）；
   - 展示回路（用与 `hub-config` 相同读取路径确认能出现在展示列表，补上缺失闭环）。
3. 保存时跑一次（前端即时反馈），植入/构建前再跑一次（golden test 卡口）。

这样 **预览正确 == 植入后正确** 才成立。

---

# 第三部分：全项目架构审视

风险分级：🔴 高 ／ 🟠 中高 ／ 🟡 中 ／ 🟢 低

## 3.1 依赖方向与模块边界 🔴 高
- **网关深度越层调用战斗服务内部实现**：`backend-gateway/src/routes/combat.ts:51-110` 十余处 `nodeRequire('../../services/combat-service/src/services/combatCore/*.cjs')`（hookChain / reactionHooks / buffManager / atomRegistry / victoryChecker / configLoader…）；`rooms.ts:25-28`、`terrainCosts.ts:14-20`、`app.ts:36-37`、`combatBridge.ts:17-31` 同类。`combatBridge.ts:9` 注释明言"随 services/combat-service 整体 COPY 进网关镜像"（`Dockerfile:71`）。
  - 风险：路径/构建/部署三方绑定；本地裸跑必须建 `backend-gateway/services` 软链才能起（本次亲历），正是此耦合的直接症状。
- **service → 前端反向依赖**：`services/combat-service/src/services/combatCore/tests/glossary-branch-integration.mjs:20` 直接 `import '../../../../../../frontend/src/contracts/skillContract.js'`。
- **前端不在 workspace**：`package.json:6-10` workspaces 只有 shared-kernel / backend-gateway / services/*；`frontend/src/contracts/enums.mirror.js:7` 自述"前端未纳入 monorepo"。
- **comm-service 内联重复实现**：`services/comm-service/src/services/socketService.js:27-70` 未依赖 shared-kernel，自行实现 hexLineDraw/hexDistanceGH/cubeRound，注释要求"逐字节一致"。

## 3.2 假共享：多份真相源 🔴 高
- **枚举/相位表**：`shared-kernel/src/enums.ts` ↔ `frontend/src/contracts/enums.mirror.js:12-100` ↔ `hookChain.cjs:57,70` handler key，三头重复。
- **技能契约三份**：`shared-kernel/src/contracts/skill.contract.ts`（Zod）↔ `frontend/src/contracts/skillContract.js`（23KB）+ `.d.ts` ↔ `services/combat-service/src/services/combatCore/skillContract.cjs`（16KB）。
- **六边形数学**：`shared-kernel/src/lib/hexMath.ts` ↔ `frontend/src/utils/hexUtils.js:9-10`（HEX_WIDTH=64/HEX_HEIGHT=72，前端唯一真相）↔ comm-service 内联。
- **体型配置**：`shared-kernel/src/.../unitSize.ts` ↔ `frontend/src/utils/unitSize.js` 镜像。
- 防漂移靠 `frontend/scripts/check-mirror.mjs:4-7,113-148` 脚本（自述"曾多次出现改后端忘前端的静默漂移"）+ CI `deploy.yml:34-43` 调用——而不是编译期单一真相源。这属于"用纪律对抗架构缺陷"，长期必然漂移。

## 3.3 网关上帝对象 🟠 中高
- `backend-gateway/src/routes/` 13 个文件塞进单一 Express app；`app.ts:104-131` 连续 mount，`:134-192` 内联 campaign/comm/debug 端点。
- 巨型文件：`routes/combat.ts` **214KB**（337 处 `as any/: any`）、`glossary.ts` 54KB、`rooms.ts` 44KB。
- 白名单双写：`frontend/src/api/client.js:48-60 PUBLIC_PATH_PREFIXES` ↔ `middleware/auth.ts:29-50 PUBLIC_PATHS/PUBLIC_GET_PREFIXES`。
- 错误码混用：`rooms.ts:268,412,437` 内联字符串 `'ONLY_GM_CAN_CREATE'/'ROSTER_LOCKED'/'WRONG_PASSWORD'` 与同文件 `ErrorCode.ROOM_FULL` 并存。

## 3.4 数据层：全库非原子覆写 🔴 高
**已交叉验证**（`db/sqlite.ts:53-61`）：
- `saveToDisk()` = `db.export()` → `Buffer.from()` → `writeFileSync(config.dbPath, buffer)`，**覆盖式全量重写，无临时文件 + rename、无 WAL、无文件锁**。崩溃时可写出半截 DB 导致整库损坏。
- 调用点仅两处：`initDatabase()` 末尾（:86）与 `persistChanges()`（:443-445）；`run()/get()/all()` 不自动落盘。`persistChanges()` 41 处显式调用（rooms 12 / admin 8 / units 9 / maps 5 / auth 4 / bugReport 2 / assetGen 1）。
- **战局快照落盘缺口**（已交叉验证 `combatSnap.ts:20` 只 import `get, run`）：`saveBattleSnapshot()` 的 `UPDATE battles SET state_snapshot...`（:194,208,230）不调 `persistChanges`，快照只留内存，直到别的路由碰巧触发保存；冲突时日志"丢弃落库，内存态保留"（`combat.ts:808-811`）。重启后战局状态分叉。
- 写放大：完整战局 JSON 存在同一库 `battles.state_snapshot`，一次小字段更新重写全库（含用户/房间/所有战局）。
- 多进程风险：单进程内同步写不被事件循环打断，但 CAS 乐观锁（`combatSnap.ts:203-209`）只防逻辑版本冲突，不防多网关副本/迁移脚本共写 `/data/mecha-universe.db` 互相覆盖。

## 3.5 数据真相源分裂 🟠 中高（部分 🔴）
| # | 数据 | 源 A | 源 B | 证据 |
|---|---|---|---|---|
| 1 | 词条配置 | 存储 A（引擎读）`combat-service/.../glossary-skill-config.json` | 存储 B（编辑器写）`backend-gateway/data/...` | `glossary.ts:67` vs `configLoader.cjs:16`；Dockerfile:73-86 用 symlink 缓解，本地仍分裂 |
| 2 | 引擎看到的词条 | configLoader 合并临时导入 JSON（:77-83） | `GET /config` 的 readConfig 不合并（`glossary.ts:116-130`） | 同文件内读写视图不一致 |
| 3 | 账号/积分/资产 | SQLite users | PostgreSQL users（只读对账/资产平移） | `auth.ts:96-135` |
| 4 | 战斗态 | 内存 `PushBattleStore`（Map） | `battles.state_snapshot` | `combat.ts:795-818`、`combatSnap.ts:4-6,186-195` |
| 5 | 身份/权限/积分 | DB `users.role/permission/credits` | JWT payload 快照（7 天） | `auth.ts:164-168`、`admin.ts:305-353` |
| 6 | 单位图片 | 文件 `/data/images/views/*` | `units.view_urls`/`logo_url` 字段 | `units.ts:668-669,698,742`、`assetGen.ts:152-153` |

## 3.6 鉴权与授权 🔴 高（已交叉验证关键项）
- `authenticate`（`middleware/auth.ts:67-104`）：Bearer token；`jwt.verify` **未指定 algorithms**（:89）；角色判定三套并存（`requireRole` 比 `req.auth.role` :124-145；`requireAdmin` 比 `permission < 3` :150-159；`requireFeature` 对 dominator 硬编码放行且 referee/admin 全 bypass :167-182）。
- **任意删除地图**（已验证 `maps.ts:383-392`）：`DELETE /api/map/battlefields/:id` 仅 `authenticate + requireAuth`，无归属/角色校验，任何登录用户可删任意地图。更新路由注释称"仅创建者可修改"（:255）但代码无 `original_author_id` 判断（:257-303）。
- **词条配置越权**（`glossary.ts:281-361`）：`POST /combat-glossary/config` 仅 `authenticate`，role 检查只作用于 `skills`（:283-348），`terrains` 与 `version` 任意登录用户可合并写入整份 JSON。
- **无鉴权调试端点**（已验证 `app.ts:166`）：`POST /api/debug/skill-test` 完全无鉴权，注释称"生产环境应禁用"但无环境开关。
- 素材上传仅 authenticate：`terrain.ts:35`、`assetGen.ts:157`（单位生成有积分锁 `units.ts:309-310`，此处不一致）。
- 权限快照：token 内嵌 role/credits，后台改角色后老 token 最长 7 天仍持旧权限。

## 3.7 输入校验 🟠 中高
- 全局 `express.json({ limit: '10mb' })`（`app.ts:77-78`），无深度限制、无全局 schema。
- `validateBody`（Zod safeParse，`middleware/validateBody.ts:23-45`）仅用 3 处：`rooms.ts:264`、`combat.ts:1130,1446`。10 个路由共 **111 处 `req.body` 引用**绝大多数裸解构。
- 地图 cells：`maps.ts:217-240` 只校验 `name`，cells 长度/元素结构/坐标范围均无校验，脏 cells 直接落库。
- 词条深合并：`glossary.ts:288,352-361` 任意对象合并 + `configLoader.cjs:49-70` deepMerge 无深度防护 → 10MB 深嵌套 JSON 可致 CPU/内存压力。
- multer 全 `memoryStorage`：Excel 5MB、单位图 20MB、AI 参考图 8MB；MIME 白名单宽松（`application/octet-stream` 放行，`units.ts:40`、`glossary.ts:52`）。

## 3.8 凭证与密钥 🔴 高
- `config.ts:17`：`JWT_SECRET || randomBytes(64).toString('hex')` —— 未设 env 时每次重启换密钥，全部 token 失效、多副本互不兼容。`docker-compose.yml:51` 默认 `mecha-universe-jwt-secret-change-in-production`（可预测，字面提示生产未改）。
- `config.ts:57` PG 口令硬编码 fallback `'mecha_user_password'`，compose.yml:23,67 同样默认。
- 归档仍有明文密钥 `services/_archive/map-service/src/config/index.js:7` `'mecha-battle-secret-key-2026'`、`services/combat-service/start.sh:28`。
- bcrypt rounds 默认 10（`config.ts:22`）、密码最短 6 位（`auth.ts:30-31`），对 2026 年偏低。
- 正面：注册固定写 `role: USER / permission: 1`（`auth.ts:24,48-49`），无 body 自提管理员。

## 3.9 测试体系 🔴 高
- 活跃测试约 30 个，26 个在 combat-service（`services/combat-service/test/` 17 个 + `src/services/combatCore/*.test.cjs` 9 个）；**前端 view/component、backend-gateway 路由无单元测试**。
- 根 / gateway / frontend 三个 `package.json` 均无 `test` script；CI `.github/workflows/deploy.yml:34-43` 只跑 `npm run lint` 与 `node scripts/check-mirror.mjs`，**无 test job**。
- `tests/` 仅 2 个文件；`tests/test_phase29_review_endpoints.sh:5` `BASE="http://106.54.197.69"` —— 所谓端点测试是打生产环境的 curl 脚本。
- 编辑器产物闭环无 E2E（详见 1.2 / Q2）。

## 3.10 构建与部署 🟡 中（产物不可复现 🔴 高）
- `docker-compose.yml:16-150`：4 服务（pg / gateway / comm / frontend）、2 卷（`pg_data`、`gateway_data`）、bridge 网络；健康检查齐全。
- `backend-gateway/Dockerfile:16-22,60-61`：`dist` 由宿主机 rsync 提供，builder 阶段不 tsc → clean build 缺 dist 会失败，**构建不可独立复现**；`:71` 整个 combat-service COPY 进镜像（含 test/vendor）。`:68-69` 注释承认"此前 .cjs 后端改造从未在生产生效"。
- **词条配置在镜像内**（`/app/data/...`，`Dockerfile:73-86`）不在 `gateway_data` 卷 → 回滚/重建丢失运行时改动。
- 回滚 `deploy.yml:50-75`：latest/prev 两代 + 5 秒探活；但 **DB 卷不随镜像回滚**（代码回退、数据不回退），**mecha-comm 不参与回滚**。
- 疑似路由缺陷：`/api/comm/health`（`frontend/src/config/ports.js:28-34`）会命中 nginx `/api/` 泛匹配转发到网关（`frontend/nginx.conf:64-78`），而网关白名单不含该路径 → 可能 401。

## 3.11 可观测性 🔴 高
- 有 pino 结构化日志 + 脱敏（`utils/logger.ts:9-17`），但 `app.ts:80-85` 的 requestId 只写 req header，**无 `logger.child`、无响应头、无下游透传** → 无法串联日志。
- 无 metrics（依赖表无 prom-client）、无错误上报（无 Sentry/全局 errorHandler）；前端 `NewBattleView.vue:3874-3889` 的 `window.onerror` 只写 console。
- `/health`（`app.ts:90-97`）只返回静态 ok，**不查 SQLite/PG/下游**；PG 连通性只在启动时探测且失败仅 warn（`index.ts:21-33`）。comm 健康同理（`comm-service/src/index.js:74-81`）。
- 无外部告警；发现崩溃靠容器重启 + 部署探活。

## 3.12 前端与仓库卫生 🟡 中
- 25 个活跃 view；巨组件：`NewBattleView.vue` 219.7KB、`GlossaryView.vue` 98.6KB、`NewUnitEditorView.vue` 86.5KB、`NewBattlefieldView.vue` 54.3KB 均 >1000 行；`GlossaryForgeCrystalView.vue` 888 行。
- 路由守卫 `frontend/src/main.js:88-117` 用 localStorage.token + Pinia role；注释 `:139-140` 承认"前端门禁只是 UX，真实权限由后端强制"。
- API 错误处理：`client.js:65-100` 统一 429 退避/401 跳转，但 4xx/5xx 仅 `Promise.reject`；`:83` 的 `friendlyMessage` 全项目无消费方；各页自行 `console.error`，无 toast/error boundary。
- 归档与临时产物 ~700KB：`_archive-2026-09-22/` 13 文件（含两份近乎重复的 40KB 报告）、`frontend/src/views/_archive/` 2 个 .vue（270KB）、`components/_archive/` 135KB、`scripts/` 17 个一次性脚本（104KB）。`docs/README.md:5-33` 索引 11 个库内 + 15 个上级文档。无 CONTRIBUTING、无统一测试入口。

---

# 第四部分：整改优先级路线图

原则：先堵"会丢数据/会被越权"的洞，再做"结构解耦"，最后做"工程效率"。

## P0 — 立即（安全与数据完整性）
1. **DB 原子写**：`saveToDisk` 改为写临时文件 + `fsync` + `rename`，引入单写者锁；`combatSnap.saveBattleSnapshot` 补 `persistChanges`；评估 WAL 或迁移到 sqlite3 原生驱动。（3.4）
2. **修越权**：地图删除/更新加 `original_author_id` 或角色校验；`POST /combat-glossary/config` 的 role 检查覆盖全 payload；`/api/debug/skill-test` 加鉴权 + 环境开关。（3.6）
3. **凭证**：移除 `config.ts:17` 随机 JWT 回退（改为启动失败）、compose 默认密钥改强制注入、PG 口令去默认值、`jwt.verify` 锁定 algorithms。（3.8）
4. **Debug 端点与归档明文密钥**：清理 `app.ts:166` 与 `_archive` 中的硬编码密钥。（3.6/3.8）

## P1 — 本迭代（契约与真相源）
5. **词条单一写入口 + 共享契约包**：落地 Q1/Q2 的 `shared-kernel/glossary-core`，消灭双库（存储 A/B 合并）；编辑器薄壳校验台 + 保存期/构建期 golden test。（1.3 / 3.5）
6. **前端纳入 workspace**：把 `frontend` 加入 workspaces，让 `shared-kernel` 的契约/枚举/hex 数学成为前端可安装依赖，逐步删掉 `*.mirror.js` 与 `check-mirror.mjs`。（3.1/3.2）
7. **路径常量共享**：API 路径从 `frontend/src/api/client.js` 的字面量抽到共享包，前后端同一来源。（3.3）

## P2 — 下一迭代（结构与可运维）
8. **拆 combat.ts**：214KB 按领域（移动/攻击/技能/词条/胜负）拆模块；`as any` 逐步替换为 Zod 契约。（3.3）
9. **网关对 combat-service 的依赖收敛**：从 `nodeRequire` 内部 .cjs 改为显式公开 API/包导出，解除路径与镜像 COPY 绑定。（3.1）
10. **可观测性**：requestId 贯穿 `logger.child` + 响应头；`/health` 分级（live 静态 / ready 查 DB+下游）；加 metrics 端点与错误上报。（3.11）
11. **CI 加 test job**：根/gateway/frontend 补 `test` script，把 30 个引擎测试 + 编辑器闭环 E2E 纳入流水线，去掉打生产环境的端点脚本。（3.9）
12. **构建可复现**：Dockerfile builder 阶段真正 tsc，不依赖宿主机 rsync dist；词条配置移入 `gateway_data` 卷；comm 纳入回滚。（3.10）

## P3 — 技术债
13. 巨组件拆分（`NewBattleView.vue` 等）；统一 API 错误 toast/error boundary。（3.12）
14. 归档产物清理（~700KB），CONTRIBUTING + 统一测试入口。（3.12）

---

## 附：本次审视的边界
- 结论基于 2026-11-22 本地 `refactor/bigbang-bus` HEAD `58198bc`；服务器 8 月旧部署不在审视范围（仅用于版本比对）。
- 4 个高危点（地图删除鉴权、debug 端点、combatSnap 落盘、DB 覆写）已用 `read_file` 逐行复核；其余为静态分析，建议整改前以对应行号二次确认。
- 本地为 node 裸跑环境，与 docker 生产有路径差异（`/data` vs `DATA_DIR`）；差异本身已记录在 `docs/project-tidy-2026-11-22.md`。
