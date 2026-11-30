# 项目长期记忆（精简版）

## 部署与运维（强约束）
- 服务器 `106.54.197.69`/`root`/密钥 `~/Desktop/watson.pem`；项目 `/root/mecha-universe-engine/`（非 git，rsync exclude node_modules/.git/dist/*.db/data/*.log）。
- 容器：`mecha-gateway`(3006)/`mecha-frontend`(8081→80)/`mecha-comm`(3005)/`mecha-battle-db`(5432)。无独立 combat 容器（战斗逻辑打进 gateway）。**绝不动 battle-db**。
- **单一入口 8081**：所有前端改构建进 mecha-frontend，严禁新建子端口验证。验收=资产哈希匹配+新增文案在线。
- gateway 运行时 rsync 同步宿主机 `backend-gateway/dist`；改 `src/*.ts` 须先服务器 `npm run build`（tsc，禁隐式 any），否则不生效。shared-kernel 改动同理须先 `npm run build`。
- 重建：`docker compose build --no-cache mecha-gateway mecha-frontend [mecha-comm] && up -d --no-deps <svc>`。**勿用 `docker compose up -d`**（orphan conflict）；Exited(137) 直接 `docker start`。改 comm 后必 `up -d --no-deps mecha-comm`（硬依赖 JWT_SECRET）。
- 前端构建：rsync→服务器 `cd frontend && npm run build`→`compose build --no-cache mecha-frontend`。（注：`dist-dev/` 污染为**误报**——2026-09-06 核查全仓 grep `dist-dev` 0 命中，构建脚本实为 `node scripts/check-mirror.mjs && vite build`，无 dist-dev 引用，无需 `rm -rf`。）
- 部署通道=腾讯云 Lighthouse 集成（id `lighthouse`，实例 `lhins-2fs1rzs8`/`ap-shanghai`，**2026-09-06 重新授权后 Token 恢复可用**）。`deploy_project_preparation` 上传超时不可用；改用 `execute_command` 的 python3 heredoc 直接改服务器文件 + `npx vite build` + compose build。
- 磁盘满：`docker builder prune -f`；报 ENOSPC/缺模块先 `df -h /`。
- 测试号 `deantest/7654321`(referee)。前端 `user.id` 才是主键，凡取 `userId` 是潜在 bug。

## 战棋宪法 v2.0（红线）
- Canvas 单向数据管道终点，禁读 Vue ref/reactive/Store；尺寸由逻辑层控制，禁 CSS 拉伸。
- `hexUtils.js` 唯一数学真理（HEX_WIDTH=64/HEX_HEIGHT=72）；像素↔hex 标准倍率纯净，缩放/平移/等距在核心外做矩阵逆运算。
- 禁无上下文幽灵函数，依赖显式传入。

## 六段式与原子（真相源）
- 正确六段 = **WHEN→IF→ROLL→DO→AFTER→COST**（WHO 已并入 DO 段首原子）；`HEXSIX_LEGEND` 同此。
- **ROLL 取代式（引擎硬规则，2026-09-07 核对 skillExecutor.cjs:1584-1593）**：ROLL 一旦命中分支（`rollBranchHit`），主干 DO/AFTER/COST 整段被**跳过**（"已由 ROLL 分段取代，跳过主链"），效果以「分支内部各自的 DO/AFTER/COST」为准；全未命中才兜底跑主干。推论：**ROLL 非空 ⇒ 主干 DO/AFTER/COST 必须为空**（否则主干内容被静默丢弃，非双重结算）。ROLL 分支数应 ≥2 且覆盖整个骰面区间（否则 :1563 记"未落入任何分支区间"→该段无效果）。
- **IF 不能嵌套 ROLL（扁平六段模型）**：扁平路径下 IF 仅读为条件原子（与门），ROLL 是独立顶层相位；IF 内塞 roll 会被静默忽略。引擎递归段树 v2（schema_version=2，tree 带 branches/children，深度≤3）支持 IF 分支 children 内再含 ROLL，但属进阶冷门结构，**原型/标准编辑器不应实现**。条件分叉一律用 ROLL 自身的分支（不同骰面区间→不同效果）表达。
- **atomGroups 单一真相源**：`frontend/src/battle/glossary/atomGroups.js`。`GlossaryStudio.vue`/`GlossaryHubNew.vue` 已于 2026-09-06 改为 `import` 该源、删除内嵌副本（原"三副本同步地狱"已收口）；`GlossaryForge*` 亦 import 同一源。改原子只需改 `atomGroups.js` 一处。
- 新增原子必做 3 事：①三副本同步 ②登记 `ENGINE_HANDLERS` 白名单（否则 `unknownAtomTypes` 报错）③effectType 写后端 handlerKey，`semantic` 由 `/combat-glossary/atom-meta` 回填（冲突原子显式写 `semantic`）。
- **文档查找红线**：权威设计文档在工作区根 `docs/`，非仓库内 `mecha-universe-engine/docs/`；搜文档须两处都搜。
- 抽离/新建常量须从现有代码提取并注出处，严禁凭空编写。
- 路径 B 已全落地（真实实现非空壳）；原子数 97 → 113（2026-09-17 A 组时机 13→34）。
- **A 组（WHEN 时机）原子 st 语义约定**：`ok`=后端已真实点火 / `alias`=命名漂移 / `new`=后端无点火点（选了不触发）。新增时机原子必须标对 st，否则会造"看得见选得到却不触发"的幽灵时机。
- **判定"时机是否真的触发"的唯一可靠方法**：grep 网关 `combat.ts` 的真实 `fireReaction('xxx')` 调用（现共 16 个点火点），**不能**只看 reactionHandlers 的 `register`，也**不能**信旧文档/旧报告——曾据此把 on_attacked/on_attack_start/on_target_selected/on_move_path/on_round_start 误判为死埋点（实际都已点火）。
- **combatIntegrator 在 backend-gateway/src 零引用 = 死代码**：网关从不调用它；而 `shared-kernel/src/enums.ts:16-20` 却宣称"以 combatIntegrator 运行时点火名为唯一真相源"，属文档与运行时的重大漂移。真正的运行时真相源 = `combat.ts` 的 `fireReaction` 点火点 + `tagProcessor.processPhase`。
- **「联防」不走 `movement_check` 相位**：已在寻路层直接调纯函数 `isCollinearBlockade`（combat.ts:1024）生效；**绝不可再补 movement_check 点火**，否则双重阻塞（双发）。同理**空投已通电**（on_round_start 点火 + airdrop_drop register）。判断机制是否实现时，除查事件点火外，必须 grep 是否已被直接函数调用实现。
- **「点火 ≠ 生效」**：16 个 fireReaction 中，7 个无任何 register（纯空转：on_attacked/pre_damage_apply/on_attack_start/on_item_pickup/on_action_order_changed/on_turn_end/on_battle_start），`on_move_path` 虽有 zoc_block register 但 call site 丢弃返回值→同样空转。
- **M2 迁移标准模式（已跑通斩杀）**：combat.ts 加 `TAG_MIGRATION_<TAG>` 开关 + `MIGRATED_TAG_IDS` 白名单；置 1 时走标准 tag 相位并**停掉**对应旧 fireReaction（二选一）。**必须按 tagId 过滤**：同一相位常挂多个 tag（post_damage 有 execute+plunder），不过滤会让未迁移词条被评估而与旧链路双发。回滚=环境变量改回 0（旧 register 全程保留作兜底）。
- **归属门控是 opt-in**：`processPhase` 仅当 tag 声明 `params.requires_ownership===true` 才校验归属。**新增需门控的 tag 必须显式声明** `requires_ownership:true` + `owner:'caster'|'target'`，否则该词条对**所有单位**生效（全员斩杀级事故）。现存 duel/focused_shot 仍未声明 → 属 M1 遗留的过度触发。
- **迁移必须桥接数据源**：旧链路用 `unitHasSkill(unit,'execute')` 读 `unit.skills`；新门控用 `resolveOwnedTags` 读 `equipped_tags`/`part.tags`。两者不同源，迁移时给 tag 加 `legacy_skill_key` 取并集，否则旧数据静默失效。
- **tagProcessor 只"决策"**：`executeEffects` 产生的 effect 带 `success` 标志（如掷骰类），**应用层必须检查** `e.success===false`。曾出现 applier 的 `instant_kill` 无条件 kill → 掷骰失败也斩杀。
- 掷骰判据**以实装为准**：`executeEffects` 支持 `context.dice` 注入（确定性回归）。斩杀实装为 `roll > hp`（严格大于），卡面曾写 `>=`（赔率 66.7% vs 50%），已按实装订正。
- **legacy_skill_key 桥接原则**：只有当旧实现在本次迁移中被**停用/替换**时才可桥接；若旧实现仍在别处生效，桥接=双重结算。实例：斩杀（旧 lethal.cjs 被停掉）→ 桥接安全；专注射击（旧 `applyFocusedFire` 仍在 `skillExecutor._executeAttackSkill` 实时生效）→ **禁止桥接**，只能按词条归属触发。残留风险：单位若同时有 `focused_fire` 技能与 `focused_shot` 词条会双重加成，迁移专注射击须先停用 `applyFocusedFire`。
- **项目并存两条链路（重要架构事实）**：A **数据驱动**= 编辑器 → `glossary-skill-config.json`（存储A）→ `skillExecutor.executeUniversalSkill` + `effectExecutor`(64 handler)，配完即跑、**免后端改码**，还有靶场端点 `POST /test-skill`、`/hub-config/simulate-skill`；B **硬编码**= `tags/*.cjs` + `tagProcessor` + `tagEffectApplier`。`skillToTagConverter`+`tagCompatibilityAdapter`（技能→词条）已存在但**只被测试引用、从未接线**。做"策划自助"需求时优先走 A 或把 B 配置化，别再逐条手写 .cjs。
- **B 链路已配置化（2026-09-21）**：①`tagRegistry.loadFromConfig(map)` 装载配置词条并自动重建索引（内置 10 个 .cjs 保留兜底，配置可覆盖同名，多相位用 `params.extra_phases`）；②`tagProcessor.setDeclaredChecks({名:{path:'target.x.y'}})` 新增 check 免写解析器；③`tagEffectApplier` 支持 effect 声明 `op`(= wrapMutators 的状态变更口名，如 addDamage/setDamage/kill/heal/consumeAction/transferWeapon/grantExtraTurn…)+`value`/`args`，**无需新增 case**；④未实现仍显式报 `NO_APPLIER` 不静默。热装载 10s 节流（`ensureTagConfigFresh`）。
- **坑：`tagProcessor.executeEffects` 的 default 分支曾只保留 `{type}` 丢掉 `op`/`value`** → 配置化效果永远 NO_APPLIER（"配了不生效"）。已改为 `{...result, ...effect}`。凡给 tag 加自定义 effect 字段，务必确认 executeEffects 会透传。
- **编辑器是"六段编排画布"，不是表单**：`LANE_SKELETON` = WHEN/IF/ROLL/DO/AFTER/COST，原子按 grp 归段（A→WHEN、B→IF、C/D→ROLL/DO、D→DO、F→DO、G→AFTER、E→COST）；`HexCanvasEditor` 画布 + 拖入泳道 + `atom-card` 参数表单；v2 契约 `tree:[{phase,atoms[],branches[],children[]}]`（`PhaseAtom={type=effectExecutor真名, atom_key, ...}`），保存时 v2/v1 双写。**新增任何编辑能力都应复用这套泳道，不要另做表单 UI。**
- **词条可直接用六段画布编排 + 编译**（2026-09-21 方案修订）：A 组 WHEN 原子的 `key` 就是真实点火相位名（已扩到 34 个）→ `tag.trigger.phase`；B 组条件原子 → `conditions.required[]`（如 `hp_compare`{subject,op,value} → `{check:'target_hp'|'self_hp', operator, value}`，我们的 checkMap 已有 target_hp/self_hp）；D 组 `direct_damage`{damage_mode:flat|override, flat_value} → `{op:'addDamage'/'setDamage', value}`。编译规则应做成**可配置映射表**，而非硬编码。
- **「六段 + 原子」是零代码词条的逻辑模型（非 UI 概念）**：六段 = 把逻辑拆成策划能自然提问的 6 个问题（WHEN 何时触发 / IF 什么条件 / ROLL 要不要看运气 / DO 做什么 / AFTER 后续影响 / COST 什么代价）；原子 = 每段封闭的"底层动作积木"词汇表。现有原子库：A时机34、B条件10、C掷骰8、D伤害9、E资源6、F状态7、G行动12、H空间…。
- **现有 10 个词条都能翻译成六段+原子**（证明模型完备）：斩杀=WHEN近战伤害后+IF目标HP<5+ROLL骰>HP+DO即死；抗性=WHEN受到伤害+IF伤害种类匹配+DO按kind减免；决斗=WHEN攻击前+IF互在射程且HP互低+ROLL对抗+DO同归于尽/归零；再动=WHEN击杀+DO额外回合+AFTER防连锁；援助=WHEN友军受击+IF射程内同阵营+DO伤害分担+COST剥夺行动；联防=WHEN移动判定+IF三单位共线+DO阻止移动。
- **原子库其实很全（别重复造积木）**：转移武器=J1 `plunder`、待决弹窗=K3 `player_optional`/K4 `interrupt_window`、生成单位=H6 `spawn_unit`（`spawn_items` 是空壳已被替换）。新增积木前**先查 atomGroups.js 现有 113+ 原子**。真正新增过的只有 D10 `damage_refund`（伤害按比例回补）。
- **原子 → op 映射表 `ATOM_OP_MAP`（tagEffectApplier，可 setAtomOpMap 覆盖）**：effect 未声明 op 时按 effectType 自动翻译（direct_damage→addDamage、damage_reduction→addDamage(取负)、refund_damage→refundDamage、instant_kill→kill、resource_recovery→heal、plunder→transferWeapon、grant_extra_turn→grantExtraTurn、block_movement→blockMovement、forfeit_move→consumeAction MOVE…）。支持 `negate`、`ratioOf`（比例×上下文字段）、`capKey`。新增原子映射只改表，不改执行逻辑。
- **PENDING（待决交互）两段式**：第一段挂起（`pendInteraction` → `battle.pendingTagReaction` + 广播 `tag_pending`，10s `expireAt` 权威超时）→ 第二段 `resolvePending` 结算。已有参照实现：援助 `cover.cjs` + `POST /combat/:id/resolve-cover`。**通用 tag 版 resolve 端点尚未建**（目前 pendInteraction 已接线，但第二段仍缺）。
- **六段作为"编程语言"的已知缺口（2026-09-21 分析）**：①**条件只有 AND 没有 OR/NOT**——`tagProcessor.evaluateConditions` 只做 `conditions.required.every(...)`，tag 定义里也只有 `required` 数组；②**跨段数据流缺失**——ROLL 的骰值无法命名存槽给多个 DO 复用（只能靠 `roll > target_hp` 这类内建比较）；③**目标选择是静态枚举**（W 组 target_selection），无法"选血量最低的敌人"。**刻意不做且正确**：无循环、递归深度≤3（保可终止性与可静态分析）。
- **若重造的推荐方向**：保留六段作为**呈现心智模型**（何时/是否/运气/做啥/后续/代价），底层换成：条件用**表达式树**（AND/OR/NOT 嵌套）+ ROLL 结果**命名槽**（$roll 供 DO 引用）+ **WHO 目标解析独立成段**（DO 内多原子共享同一目标作用域）。**不要**改成图灵完备脚本（会失去可校验性）。
- **词条系统重做方向（项目记忆）**：见 `project_glossary_rebuild.md`——用户 2026-09-22 倾向完整重做词条系统；已核实三代共存架构 + A 缺反应触发层，重做须先定「主动/被动是否统一进同一模型」+ 新建相位事件总线（效果层 ~58 handler 可复用，别推倒）。具体制作规范另行编制。
- **没接线的 mutator 会显式报 NO_APPLIER**（transferWeapon / spawnItems 当前故意不接线），符合"绝不静默"纪律。
- **⚠ 本地项目存在（2026-09-22 梳理已更正）**：`/Users/dingxuyang/CodeBuddy/20260604120036/mecha-universe-engine` 是**活跃工作副本**，此前"已删除、服务器是唯一真相源"为错误记忆（已下线）。部署照常走「本地改 → rsync → 服务器构建」：服务器 build → compose build --no-cache → up -d --no-deps → 进容器 grep 确认。
- **★ 项目总览（2026-09-22 确立）**：结构/部件状态/部署事实的参考文档 = 工作区根 `docs/项目总览.md`（**仅为总览，非制作规范**，规范将另行编制）。重大架构/部件状态变更建议同步更新该文档；本 MEMORY 与该文档冲突时以当前代码为准。过时文件已归档至 `mecha-universe-engine/_archive-2026-09-22/` 与 `frontend/src/components/_archive/`。
- **git 历史在上级工作区**：`.git` 位于 `/Users/dingxuyang/CodeBuddy/20260604120036/.git`（不在项目目录内），所以删项目目录不丢历史；**服务器无 `.git`**（rsync 一直排除），服务器无法本地回滚，只能靠 GitHub 远程 `git@github.com:Deanbuilder147/Dean-garage.git`。
- **⚠ 磁盘满会杀掉全部容器（2026-09-22 事故）**：40G 盘写满 → mecha-frontend/gateway/comm/battle-db **全部 Exited**（comm 退出码 137）。恢复顺序：①`docker image prune -a` + `docker builder prune`（本次回收 25.5GB，**严禁 `--volumes`**）②删无用 staging ③**用 `docker start mecha-battle-db mecha-comm mecha-gateway mecha-frontend` 启回原容器**——不要用 `docker compose up -d`，会因 mecha-battle-db 被判定 orphan 而报 "container name already in use" 冲突。启动后务必确认 5 个数据卷仍在。
- **待决交互已闭环**：第一段 `pendInteraction`（挂 `battle.pendingTagReaction` + 广播 `tag_pending`，存 `rawDamage`）；第二段 `POST /api/combat/:battleId/resolve-tag-pending`（超时以 `expireAt` 权威，按放弃继续），已接线 `refundDamage`/`transferWeapon`。`spawnItems` 仍故意留空（NO_APPLIER）。
- **词条配置化端点已上线**：`GET/PUT /combat-glossary/tag-config`（tags/checks 读写 + 返回 builtinIds/phases/ops）、`POST /tag-config/simulate`（试跑 processPhase+applyTagEffects）。PUT 权限同 glossary.edit；注意 `saveGlossaryConfig` 是 deepMerge，**删不掉已存在的键**。
- **⚠ 磁盘：反复 `--no-cache` 重建会产生大量悬空镜像（`<none>` 397MB×N / 65MB×N），服务器 40G 盘会被撑满（2026-09-22 曾 100% 满、仅剩 315M）。** 清理用 `docker image prune -a` + `docker builder prune`，**严禁 `docker system prune --volumes`**（会删掉 gateway_data / pg 数据卷 = 用户与战局数据）。另 /root 下堆积了多份历史项目副本（original-project、*_2026xxxx 等），可酌情清理。
- **★ 词条装配的真实来源（已核查，靶场/测试必须按此传参）**：`resolveOwnedTags(unit)` = `unit.equipped_tags`（机体天生）**∪ 未破损部件 `part.tags`** ∪（部件 `resistance` 字段 → 自动映射为 `resistance` 词条）；**技能走另一条路** `unitHasSkill` 读 `unit.skills`（迁移期用 `legacy_skill_key` 桥接）。
  deploy-unit 的 `unit_data` 字段映射（**易踩坑**）：`stats`→currentStats（**HP/近战/射击写这里，不是 currentStats！**）、`attributes.parts`→引擎用 `buildEquipmentFromParts` 重建 `equipState`（**传 `equipState` 会被丢弃**）、`equipped_tags` 顶层透传、`skills` 顶层透传、行动点原硬编码后已支持 `actionPoints` 覆盖。
- **词条配置编辑器已上线（2026-09-22）**：`frontend/src/components/glossary-forge/TagConfigPanel.vue`，以全屏抽屉挂在**正确入口** `GlossaryForgeCrystalView.vue`（头部「🧩 词条配置」按钮，`tagCfgOpen` 控制）。三栏：列表（内置只读/配置可编辑）/ 编辑（相位·归属门控·条件行·效果 op 行）/ JSON+校验+试跑。对接 `GET/PUT /combat-glossary/tag-config` 与 `POST /tag-config/simulate`。组件内用 `apiClient` 默认导出，子目录导入路径 `../../api/client.js`。
- **样板技能 = 扫射 sweep**（用户指定，用于端到端验证编辑器→配置→编译→运行时）。其配置：`__segment_model__=true`、`base_damage=0`（主干=清空，ROLL 取代式）、ROLL 1d6 两段（1-3 精准单体 -2 SINGLE_ENEMY override；4-6 范围均摊 -6 AREA_ENEMY override split=equal）、ap_cost 1。
- **★ 地址契约（用户 2026-09-22 立：不得随意改动）**：对外——前端 `http://106.54.197.69:8081`、网关 `http://106.54.197.69:3006/api/...`、comm `:3005`、PG `:5432`、SSH `root@106.54.197.69`（密钥 `~/Desktop/watson.pem`）；容器间——`mecha-gateway:3006` / `mecha-comm:3005` / `mecha-battle-db:5432`；nginx 反代——`/api/`→gateway（**故意不带尾斜杠以保留 /api/ 前缀**）、`/socket.io/`与`/ws-native`→comm；CORS 只放行 `106.54.197.69:8081`、`localhost:8081`、`localhost:5173`。前端 `api/client.js` **不设 baseURL**（同源后由 nginx 反代）——勿擅自添加。**改端口/路由前必须经用户确认，并同步 compose 端口、nginx.conf、CORS_ORIGINS 与 `docs/项目地址清单.md`**。完整清单见 `mecha-universe-engine/docs/项目地址清单.md`。
- **★ git 使用约定（用户 2026-09-22 明确）**：git 在本项目**仅作阶段性临时备份**——①**不需要 push 到远程**，本地 commit 即可；②不必频繁提交，**等一个阶段性目标整体完成后再一起提交**（当前约定：等"编辑器 tags/checks 可视化"与"$roll/WHO"两项做完后一并提交）。未经用户明确要求不要 push。
- **★ 标准工作流（用户 2026-09-22 确立，每次改动照此走）**：①本地项目修改 → ②本地检查（冒烟/类型/逻辑）→ ③上传服务器构建部署 → ④**进容器校验落地**（不能只看 build/up 返回码）→ ⑤定期 git。同步用 `rsync -az --exclude node_modules --exclude dist`，**不带 `--delete`**（保护服务器 `.env` 与数据卷）。
- **⚠ `docker compose build --no-cache` 有风险**：会重拉基础镜像。2026-09-22 因此拉到新版 `nginx:alpine`，其 `10-listen-on-ipv6-by-default.sh` 执行 `apk manifest nginx` 在本机挂死 → nginx 永不监听 80 → 前端全站拒连。已在 `frontend/Dockerfile` 移除该脚本修复。**日常用增量构建**，确需 `--no-cache` 后必须立即验证可达；排查用 `docker logs` + `ps aux` 看卡点。
- **★ 词条库正确入口 = `GlossaryForgeCrystalView.vue`**（用户 2026-09-22 确认）：`/glossary-studio` 与 `/glossary-forge-crystal` 均指向它，主页导航指向 `/glossary-studio`。旧版 `GlossaryStudio.vue`(2583行) 与 `GlossaryHubNew.vue`(2585行) 是近乎逐字重复的废弃布局，已归档到 `frontend/src/views/_archive/`；`/glossary-studio-v2` 改为 **redirect → `/glossary-studio`**（防旧书签 404）。`/glossary`(GlossaryView) 是应急回退页。**今后改词条库界面只动 ForgeCrystal**，别再改那两个归档文件。
- **归档区**：`services/combat-service/src/services/combatCore/_archive/` 与 `frontend/src/views/_archive/`（已停用的 `tagCompatibilityAdapter.cjs`、`skillToTagConverter.cjs`，被 `tagCompiler.cjs` 取代）。`scripts/verify-*.cjs` 用 `__dirname` 相对路径，**不要移动目录**（已加 scripts/README.md 说明）。
- **`/attack` 无「普通攻击」**：`attack_type: melee|ranged` 会被网关直接拒（`SKILL_REQUIRED`），攻击必须携带技能（`attack_type:'skill'` + `skill_id|skill_key|skill_name`）。返回体把结算放在 **`combat_result`**（不是 `result`）。每回合行动点为 `{MOVE:1,ATTACK:1}` → 连测须穿插 `end-turn`，否则 `NO_ATTACK_AP`。
- **`executeUniversalSkill` 的 inlineDef 会整体覆盖 glossary**（`if (inlineSkillDef) cfg = inlineSkillDef;`）。网关为「归属技能」生成的是**通用标量 def**，不含 `roll.segments`/`tree`/`__segment_model__` → 纯 Segment 技能（扫射）会退回通用伤害管线。修复为「仅 `__segment_model__` 词条做合并」（全库只扫射 1 个，影响面可控）。
- **纯 Segment 技能的伤害落地依赖 `final_damage`**：其谓语是 `action_type:'passive'`（仅作承载），`_executePassiveSkill` 返回对象**没有 `final_damage` 字段**，而汇流处 `if (result.final_damage !== undefined)` 会跳过赋值 → 段伤害（segmentDamage）永不落地（表现为「技能触发了但目标不掉血」）。命中 `damage_mode:'override'` 段时须显式补齐。
- **v2 `tree` 不等于带门控**：编辑器双写的 `tree` 可能只是扁平 DO 节点（无 ROLL 分叉），而「有 tree 就优先 tree」会让掷点数失去分流；存在 `roll.segments` 且 tree 无分叉时应让位给带区间门控的 Segment 路径。定位方法：**用真引擎实测对比两个骰点的结果**（相同即门控失效）。
- **靶场调参入口**：`frontend/public/tag-range-test.html`（独立页，非 Vue），逐个体靶子配置（坐标/HP/AP/可移动/抗性/地形/词条），词条一律显示中文名（`/combat-glossary/tag-config` 的 `labels`）；攻击必须选技能（含扫射）。
- **抗性只有一条活路径（已审计，不会 -4）**：标准 tag 读 `equipState[].resistance`；旧 `damageModifiers.applyResistance` 读 `unit.resistance`/`unit.equipment.resistance`，但 `resistance` 是**装备部件字段**（`battleStateFactory.ts:282`；`types.ts:266` 属部件接口），单位顶层不存在 → 旧路径对真实单位恒 reduction=0。`skillExecutor:744` 的 `defenderResistance` 仅用于战报文案，不改伤害。
- **部署后必须进容器校验**：`docker compose build` 失败会打印 `exit status 17`，但随后 `up -d` 仍可能显示 `Running`（未 Recreated）→ 容器跑旧镜像，出现「改了没生效」假象。务必 `docker exec <容器> grep` 目标文件确认落地，且 `up -d` 输出应为 `Recreated`（注意 tail 会截断该行）。
- **装备真实模型 = `unit.equipState: BattleEquipment[]`**（types.ts:248：name/type/slot/hp/maxHp/durability/maxDurability/destroyed/isShield），**没有 defense / resistance_type**；`unit.contract.ts:57` 注明 `equipment` 已停用（契约故意不定义）。**2026-09-18 已按「扩契约」修复上线**：①`BattleEquipment` 新增 `defense?` + `resistance?`（取值口径 = `skillContract.DAMAGE_KINDS`：kinetic/beam/explosive/corrosive/thermal）；②`buildEquipmentFromParts` 透传两者（此前构建期被丢弃，尽管 `equipmentDurability.cjs:87/90` 一直在读 `e.defense`/`e.resistance`）；③`tagProcessor` 新增 `getArmorItem()` 改读 `equipState`（`type==='防具'`+未破损+有耐久/HP/defense），equipState 优先、旧 `equipment.*` 兜底，**未声明抗性返回 null**（原默认 'kinetic' 会让任意带甲单位对实体伤害无差别 -2）；④单位编辑器三槽位在「防具」时新增抗性下拉。**坑：字段名是 `resistance` 不是 `resistance_type`；防具 type 值是中文 `'防具'`**。改任何装备判定前先确认读 `equipState` 而非已停用的 `equipment`。
- **在容器内跑数据脚本的两个坑**：①必须在 `mecha-gateway` 容器内运行（DB=`/data/mecha-universe.db`），在宿主机跑会新建空库、查到 units=0 而误判；②容器镜像**没有 `/app/src`**（只有 `dist`），脚本要 `docker cp` 进容器且 import 写 `../dist/xxx.js`。已备脚本：`scripts/backfillArmorResistance.ts`（防具抗性回填，`--default=<kind>`/`--apply`/`--default=null` 回滚）与 `scripts/simulateTagTrigger.cjs`（战场词条触发模拟）。
- **存量单位无抗性依据**：防具部件只有 `type/slot/结构/hp/durability/isShield`，`attributes` 里连 `equipment` 都没有 → 无法推断抗性类型，批量回填只能靠显式 `--default` 兜底（会影响平衡，谨慎）。
- **`tagProcessor.getMaxAttack` 字段命名**：战场单位攻击字段是 `melee/ranged`（或 `currentStats.melee`），不是 `melee_attack/ranged_attack`（已修为兼容两种，否则「决斗」永不触发）。同类坑与防具 `equipment.left_arm` 一致：**tag 条件里读的字段名常与真实单位模型对不上**。
- **战场单位构建有两条路径，装备态是否完整不同**：`deploy-unit`（combat.ts:3321）会传 `parts` → equipState 完整（抗性/耐久可用）；`initialize`（combat.ts:1483-1510）**不传 parts** → equipState 为空，快照/重载恢复的战斗里抗性、防具耐久、武器耐久、独立HP 全部失效。改装备相关逻辑时两条路径都要验。
- **抗性无「词条归属」门控**：只要单位装备了带 `resistance` 的防具就减伤，不校验该单位是否装备了「抗性」词条（对比 reactionHandlers 的斩杀/抢夺都有 `unitHasSkill` 归属校验）。→ 抗性实际是"全民被动"，若要按词条装配生效需另加 ownership 检查。
- **重建 mecha-comm 前必须确认服务器 `.env` 存在**：`docker-compose.yml` 给 comm 的 `JWT_SECRET=${JWT_SECRET}` 无 `:-` 兜底（gateway 有），缺 .env 时 comm 启动即崩进入重启循环。服务器 `/root/mecha-universe-engine/.env` 已建（值为 gateway 兜底值 `mecha-universe-jwt-secret-change-in-production`）。`frontend/src/contracts/enums.mirror.js` 自动生成禁手编（真相源 `shared-kernel/src/enums.ts`，跑 `scripts/sync-enums.mjs`）。

## 词条编辑器
- **新编辑器 `GlossaryForgeCrystalView.vue`（`/glossary-forge-crystal`「词条锻造·晶体工坊」，2026-09-07 已部署 8081；2026-09-10 起可从 FAB 浮动菜单「晶体工坊」与首页卡片进入（prism/blueprint 仍仅 URL 可达）**：popover 驱动方向，套既有 `useGlossaryForge` 内核、不重写后端。六边形 PhaseHexagon 导航 + 六段卡片（每段「＋」弹 dropdown 列该段官方 phaseOfEffect 合法原子；点原子卡「⚙」内联展开参数 popover）+ 右侧 SkillReadout 实时说明书 + 射程/命中范围（复用 `HexHitGrid`）。归段严格用 `laneSkeleton.phaseOfEffect`（WHEN13/IF10/ROLL9/DO42/AFTER13/COST10 共97）。
- 旧编辑器 `GlossaryForgePrismView.vue`（`/glossary-forge-prism`「词条锻造·棱柱工坊」）保留作对照。四栏：词条列表｜六段泳道｜语义原子面板（搜索 `atomKw`）｜射程+命中（`HexHitGrid`）。
- 数据链：各视图→`useGlossaryForge.js`→{`laneSkeleton.js`,`atomGroups.js`,`hitAreaModel.js`}。`GlossaryForgeBlueprintView.vue`（`/glossary-forge-blueprint`）共用内核的另一套皮肤。
- `atomGroups`/`LANE_SKELETON` 被 rollup 打进共享 chunk `HexHitGrid-*.js`，验证时 grep 共享 chunk 而非 Prism 自身 chunk。
- 旧单体页 `GlossaryStudio.vue`/`GlossaryHubNew.vue` 现通过 `import { atomGroups } from '../battle/glossary/atomGroups.js'` 复用单一源（2026-09-06 收口），不再内嵌副本。
- 词条库重设计以用户分镜 `~/Desktop/词条库分镜.svg` 为权威输入：SVG 内 `<g id>`（镜头1/2/3 及 when/if/roll/do/effect/cost、词条选择、射程地图、棱镜、宝石嵌入、词条明细、提示栏、详细排列等）**直接作为界面组件名映射**，实现时尽量不自行发明组件/命名。
- **关键概念：「镜头」≠「画面」**。整张 SVG = 一整张「词条库大页面」；镜头1/2/3 是三台**相机取景框**，分别对准大页面的 词条类型区/词条选择区/词条编辑区（横向平铺相邻）。**切换镜头=平移相机看同页不同部位，不是换独立页面**。红绿蓝框仅镜头标注、界面不显示。镜头1 选中方式=**拖拽吸附**（把类型六边形拖入红框目标位释放即选中，点击播放飞入吸附），非简单点击。原型 `prototype/glossary-prototype.html` 已落地（fetch 同目录 svg + viewBox 取景 + foreignObject 叠加交互）。

## 词条库分镜原型（glossary-prototype，交互验证用）
- 目的：落地真实 Vue 组件前，用纯前端原型确认三镜头 UX（用户偏好：先原型确认再替换组件）。
- 源文件：`prototype/glossary-prototype.html` + `prototype/词条库分镜.svg`（相对路径 fetch，HTTP 下正常）。
- **部署（与 mecha Docker 栈同机但独立，暂为独立静态站，最终应统一进 mecha-frontend 词条库页面）**：服务器 `106.54.197.69`（SSH 别名 `myserver`，密钥 `~/Desktop/watson.pem`）；以 `/var/www` 为根，`systemd` 服务 `glossary`（`python3 -m http.server 80 --directory /var/www`）对外；原型在 `/var/www/glossary2/`（`index.html`→`glossary-prototype.html` 软链），URL **http://106.54.197.69/glossary2/**（端口80，根路径 `/` 保留给 mecha-frontend；防火墙已放行，当前在线200）。
- 注：Lighthouse API 集成令牌**曾失效**（报 Token verification failed），**2026-09-06 用户重新授权后已恢复**，集成 API 现可正常调用（analyze/describe 实测通过）；此前部署改用 SSH/SCP+systemd，现已可选回 Lighthouse 通道。与 MEMORY 顶部「部署与运维」里的 mecha 引擎栈是不同服务、互不干扰。
- **已上线（2026-09-06）**：原型源迁入 `frontend/public/glossary2/`（`index.html` 由 `glossary-prototype.html` 拷贝 + 同目录 `词条库分镜.svg`），由 8081 同源 `/glossary2/` 提供；`TheSidebar.vue`「词条展示」外链改为 `/glossary2/`。已同批前端构建部署，8081 `/glossary2/` 与 svg 均返回 200、容器 healthy；80 端口 systemd `glossary` 服务已 `stop`+`disable`（端口 80 释放）。原 `scp` 到 `/var/www/glossary2/` 方式废弃。
- 镜头交互现状：①镜头1 四类型六边形=环形轮播+拖动旋转+点击选中→平移到镜头2；原始尺寸已归一化(`ns=TARGET/bw`)，景深按角度 `t=(sin φ+1)/2` 缩放 0.68~1.34 + 透明 0.5~1（底部6点最大）。②镜头2 白色六边形网格=该类型下词条列表（直接复用 SVG 组件，可点→镜头3）。③镜头3 暂为兜底说明，待改（关系到词条顺利制作）。

## 样式与视觉偏好（用户）
- 样式真相源 `frontend/src/styles/glossary-theme.css`(琥珀)+`variables.css`；`.tactical-*` **不是死代码**——是活跃的 UI 组件库样式（ui/Button·Card·Tag 的 `.tactical-btn/.tactical-card/.tactical-label` + 视图 `.tactical-header`/`.ap-tactical`），删除会破坏样式。TD-16 已复核为误报并关闭。
- 用户高度重视**六边形母题**（机甲/战术核心语言），拒矩形框；首页大六边形蜂巢错位+金色中文+光晕。倾向先原型确认再替换组件。
- 动效：以 `anime-demo/` 动效名（tilt-card/elastic-pop/stagger-fade 等）命名界面动作，从现有类取，缺失再补 demo。
- SVG 素材路线1：原样替换不改造，阴影程序二次加（`filter:drop-shadow`）；禁全内联 `v-html`。
- **「词条编辑」=六边形切面 3D 轴翻转 UI**（资源12.svg，6 片对应六段），原型 `mecha-universe-engine/glossary-edit-prototype.html` 已验收。分片组件通用陷阱：分片须 `inset:0` + `pointer-events:none`，由父容器 `atan2` 角度判定命中；背面绕高线轴预转 180°、内容 `rotate(180deg) scale(1/s)` 补偿。
- **ShapedCanvas**：`clip-path` 裁切+SVG overlay 描边+drop-shadow；`fill=true` 终态 `height:750px`（2026-09-01）。坑：`.shaped-canvas` 须 `width:auto` 覆盖、引擎父须 `flex column` 撑高、验收须硬刷新。

## 战斗架构
- `skillExecutor.cjs` v5.0 五谓语；HP 写回 `applyHpDelta(bu,delta)` 同步顶层+`currentStats`，公式 `next=before+delta`（负值扣血）；前端 `normalizeBattleState` 仅 `hp===undefined` 时回灌。
- `faction`(展示)/`role`(逻辑唯一) 双语义，比 `unit.role` 用 `unitRoleOf(u)=u.role||u.faction` 兜底，禁直接比 `faction`。
- 普通攻击已删除，攻击全由机体携带技能承载（`cast_range` 决定射程，远程真相值=3，源 `shared-kernel/src/hexMath.ts`，前端 `hexUtils.js` 逐字镜像）。
- 移动端 `MobileBattleView.vue` 真战斗界面；`BattleEntryView.vue` 手动选 PC/手机。

## 本机网络与协作
- `github.com` 443 超时；`raw/api.github.com` 可；`npm install` 正常，优先 npm 取库。
- 用户以 anime-demo 动效名命名界面动作，由我按同名实现接入 Vue。

## 词条数值语义（默认叠加属性）
- **核心约定（2026-09-22 用户确立）**：每个词条的数值，**除非显式标「固定值」，默认都要叠加机体的某项属性值**。
- 实装：纯 Segment 词条（`__segment_model__:true`）经 `effectExecutor.handleDirectDamage` 走 `useMainPipe` → `damagePipe.calculate`，`config.baseDamage=flat_value` 作基础攻击，再叠加机动差/高地/地形/增益（即"管线 B"）。故配置 `flat_value:-2/-6` 实落大于绝对值（扫射骰3≈5、骰5/6≈15）是**预期**，非 bug。
- **固定值标记位（2026-09-22 新增于 handleDirectDamage）**：效果声明 `is_fixed:true` 或 `damage_mode:'fixed'` → flat_value 作死数字，**绕过 DamagePipe、不叠加属性、不随机动/高地/地形浮动**；范围(AREA_ENEMY)固定值每个目标吃满 flat_value（不按目标数均摊）。未来需真死数字的词条用此标记，否则默认走管线。
- **范围均摊现状（2026-09-22 复核）**：扫射 4-6 分支 `AREA_ENEMY+split_mode:'equal'` 当前已正确遍历 allUnits 均摊到全部敌方（实测三敌各掉 2），此前"只打 T1"结论已过期（阶段二C 重构后修复）。验证 `scripts/verify-sweep-segment.cjs`（7/7 通过）。
- 验证脚本：新增 `scripts/verify-fixed-value.cjs`（需本地 `mecha-universe-engine/node_modules/@mecha/shared-kernel` 软链才能跑，因 monorepo 未 npm install）。
