# 文档索引

> 2026-11-23 更新：2611 最新版报告置顶；旧报告已归档到 `_archive-2611/`（工作区上级 `docs/` 的旧报告归档到 `../docs/_archive-2611/`）。

## 零、2611 最新版（当前权威口径）
- `../docs/词条重制制作要点-创作-读写-战场反馈.md` — 创作/读写/反馈三环节制作要点与验收清单
- `../docs/架构提案-通用词条系统-事件图状态机沙箱.md` — 通用词条系统正式架构提案（事件总线+行为图+持续状态+沙箱+护栏）
- `../docs/战场显示与选择能力核查-2026-11-23.md` — 战场展示与目标选择能力核查与整改建议
- `docs/architecture-review-2026-11-22.md` — 全仓架构审视、版本结论、Q1/Q2、整改路线图
- `docs/project-tidy-2026-11-22.md` — 版本/服务状态与词条系统现状基线

## 一、项目内文档（mecha-universe-engine/docs/，当前有效）
- `docs/README.md`（本文件）
- 除本文件、「零、2611 最新版」列出的 2 份，以及下方「契约篇施工文档」外，项目内顶层历史报告均已移入 `docs/_archive-2611/`。

### 契约篇施工文档（2026-11-30 起新增，随代码受 git 管理，非归档搬移）
- `docs/契约篇阶段一执行细则-锚点版-2026-11-30.md` — ★ 上下文恢复主文件（COR 锚点 / S0–S6 动态台账 / 8 项红线）
- `docs/契约篇阶段一-迁出清单-2026-11-30.md` — 阶段二迁出台账 T-01~T-12
- `docs/契约篇阶段一-S5回归验收包-2026-11-30.md` — 阶段一总回归证明与收口
- `docs/契约篇阶段二-T07快照测试网交付说明-2026-12-01.md` — **阶段二第一前置项 T-07 交付物**（词条快照 + 同种子回放对账：三模式命令 / 反恒真自证 / T-11 新发现 / 独立验收结论 / 亲手验收 5 步）
- `docs/契约篇阶段二-T04迁移前勘查与方案-2026-12-01.md` — T-04 迁移前只读勘查与字段级根因修复方案
- `docs/契约篇阶段二-T44重复副本收口-迁移前勘查与方案-2026-12-01.md` — **T-44 重复副本收口**（9 对同名双表示勘查 / 四个迁移陷阱 / 阶段一零破坏收口 / 阶段二前置条件 / 独立验收意见与修订记录；动数据前必读）
- `docs/名实对齐映射表-2026-11-30.md` — S1 产出：73 语义名 ↔ 64 handler ↔ 119 原子
- 配套测试基建：`services/combat-service/test/glossary-snapshot.cjs` 与 `test/__snapshots__/glossary-snapshot.baseline.json`（T-07，43 条 × 9 字段）
- 改词条 / 改结算后执行 `node services/combat-service/test/glossary-snapshot.cjs --check` 做回归对账；阶段二 CI 门禁还应同时跑 `--verify-sensitivity`（登记 T-12）。

### 防复发接线网（2026-12-01 收口）
- `services/combat-service/src/services/combatCore/engineContract.cjs` — **引擎接线契约唯一真相源**：消费端锚点从 `damagePipe / skillExecutor / buffManager` 源码反向提取（不手写清单），处理器读 `effectExecutor.handlers`，相位读 `phaseRegistry.KNOWN_PHASES`，占位树按 `configTagBridge.isPlaceholderTree` 同口径枚举。探针、后端接口、编辑器徽章三方共用，杜绝「引擎已改、编辑器未改」的漂移。
- `services/combat-service/test/effect-wiring.test.cjs` — **全词条接线探针**：路由 / 锚点 / 执行 / 战报 / 结构五层断言 + 反恒真自证，17 项全通过（含与加载期校验器的一致性断言、五类坏数据双报警自证）；已并入根 `npm run test:glossary` 一键回归。
- `services/combat-service/src/services/combatCore/configLoader.cjs` — **T-43 加载期效果契约校验（防复发第四道闸门）**：`getGlossaryConfig()` 在合并视图装载后调用 `engineContract.validateSkillEffects()`，对「未知效果类型 / 无处理器路由 / 孤立锚点 / 声明段泄漏效果字段 / 未知相位」五类非法写法直接拒绝该词条进入运行时；`raw=true` 原始磁盘视图保持零剔除（供保存与比对），校验器环境性不可用时只告警不拒绝。违规清单随 `GET /config` 的 `loadReport.effectContract` 下发，编辑器加载报告条显示「[契约拒绝]」。独立测试 `test/effect-contract-loader.test.cjs`（6/6，用 `GLOSSARY_CONFIG_PATH` 临时副本，绝不写生产配置）已并入 `npm run test:glossary`。
- `GET /api/combat-glossary/contract` — 只读下发契约清单；`GlossaryForgeTableView.vue` 的挂点徽章改为契约驱动，移除「骰分支内状态必然断链」的硬编码误报，新增「占位草稿」分级。页面头部显示契约指纹与锚点 / 处理器 / 相位数量。接口带 60 秒缓存；读盘瞬时失败时降级返回上次成功清单并标记 `degraded`，页面提示「缓存」，避免徽章整体退回离线兜底。
- 口径要点：六段式 `tree` 的 `WHEN / IF / ROLL` 段是**声明性原子**（时机 / 条件 / 骰子），引擎明确不做副作用；只有 `DO / AFTER / COST` 段才经 `atomRegistry` 翻译后进入 `executeSync`；迁移占位树由装载桥整棵跳过。探针按此分为「执行链效果」与「结构声明原子」两条真相，避免把声明原子误判为无处理器的断链。
- T-07 基线已按本轮修复重建：投掷的状态写回与战报去模板化使 `st` / `msg` 字段从 `[]` /「增伤+0」变为真实锚点与语义话术，属预期变更，`43 条 × 9 字段` 对账通过。

### 已归档（点击查阅历史口径，不作为当前结论）
- `docs/_archive-2611/` — 2026-09 及更早的项目内报告（C-待核对-T5、phase-tree 六段式合并方案、skill-hierarchy、前后端连接核查、思想纪要、机甲战棋数据交换遗漏审计、游戏功能需求纪要、结算管线对齐表、语义原子核查、项目地址清单 等 11 份）

## 二、工作区级文档（上级 ../docs/）
当前顶层仅保留 2611 最新版 3 份（见零节）。
- 历史报告（20 份）已归档至 `../docs/_archive-2611/`，含：词条系统重做权威设计基线、词条系统完整改造方案、四链归一思考、数据模型草案、大爆炸改造清单、词条卡时间节点核对、六段式系列、原子记录/改造/补齐、skill-contract-schema、自动化技能方案、词条伤害管线收敛方案 等。
- 子目录 `../docs/战斗核心/`、`../docs/reports/`、`../docs/assets/` 未移动（非顶层报告）。

## 三、维护约定
- **版本命名**：新报告在文件 H1 标题加 `【2611最新版】` 前缀；同主题旧文档移入 `_archive-2611/`，不删除。
- 归档区的草案/核对稿长期保留，顶部追加「[YYYY-MM-DD 落地核销说明]」。
- 当前结论以「零、2611 最新版」为准；历史口径仅在追溯时查阅归档区。
- **地址/端口/路由契约**：见归档区 `项目地址清单.md`（改动需经用户确认）。
