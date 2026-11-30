# 词条库编辑器需求 · 引擎缺口清单

> 来源：《机甲战棋/词条卡.xlsx》全部词条（31 个真实词条）转 JSON 临时编入战斗核心试玩后，暴露出的「引擎尚缺的机制」。
> 用途：作为**词条库编辑功能**的设计输入——编辑器需要支持这些字段/机制，才能让 Excel 里的词条真正可配、可跑。
> 临时文件：`services/combat-service/src/config/glossary-entries-import.json`（生成器 `scripts/gen-glossary-import.py`）。
> 相关记忆：`project_glossary_import.md`、`feedback_numbers_adjustable.md`。

---

## 一、当前已能跑（映射到现有引擎原语，已验证触发）

这些词条在“试玩助手”`scripts/test-glossary-entry.cjs` 下触发正常，可直接作为编辑器的“基础可配模板”：

| 词条 | 机制 | 落地的引擎原语 |
|---|---|---|
| 扫射 | 骰子分支 AOE | `roll.segments` → `trigger_entry` 调度子词条（sweep_precise / sweep_area） |
| 火力覆盖 | AOE 攻击 + 友军命中 | `base_damage` + `aoe.radius>0` + `aoe_origin:'target'` + `aoe_target_filter:'all'` |
| 补给（双槽） | 治疗 | `action_type:'heal'` + `attack_stat` + `target_filter:'ally'` |
| 助攻 / 守护 | 自身/受击 buff | `BuffManager.buildStatusInstance` + `applies_on`/`modifier`（status 真实写回单位） |
| 投掷 / 格挡 / 专注射击 | 骰子分支 / 被动触发 | `roll.segments`（分支效果）+ `timing.trigger:'on_attacked'` |
| 抗性 | 减伤 buff | `status` `modifier:'damage_reduction'`（尚缺按 damage_kind 定向） |

> 注意：控制台出现的 `limit_scope MATCH` / `manual trigger` 告警是引擎自带防御校验（主配置 block/sweep 同样会报），非致命。

---

## 二、缺失的引擎机制（编辑器必须补的能力）

> 每条 = 一个编辑器要支持的**机制/字段**，以及依赖它的词条。
> 引擎射程已按「裁定 6.1」只用相对字段 `bonus_range`（叠加分类基准 近战1/远程3/自动化0）+ `min_range`，**忽略 `cast_range/max_range`**。

### 1. 反应式事件回调
- **被动反制（被攻击时主动打回去）**：反击
- **受攻击回调结算链路**：格挡（`on_attacked → effect` 已能触发，但 `damage_reduction` 原子需 `effectExecutor` 支持）
- **友军干预 / 伤害改道**：援助（牺牲下回合一行动，分担伤害或反击）、增援（受攻击时四周友军承受 80% 伤害）
- **反应式先制**：奇袭（敌方攻击时跳过下回合，顶替攻击或先攻）
- **可选性 / 扫描规则**：隐匿（未攻击过单位不可被选中，除非在敌方扫描范围）

### 2. 状态 / 数值结算增强
- **按类型（damage_kind）定向减伤**：抗性（实体/光束额外防御）、全覆式装甲（属单位属性层）
- **状态按“触发次数”消耗（非回合）**：助攻（后续 5 次伤害 +3）、守护（后续 3 次受伤 -5）、阻碍（后续 3 次伤害计算对方机动 -5）
- **机动值差减算**：狙击、阻碍（攻击/伤害判定读取对方机动减益）
- **攻击射程按方向延伸**：长柄（纵横四方向 +1 格）
- **伤害结算后条件斩杀**：斩杀（对方 HP<5 且掷骰 ≥ 剩余血量）

### 3. 单位属性层（机体改装，非技能）
- **可脱装甲数值接入减伤**：全覆式装甲
- **涂装按 damage_kind 减伤**：抗性涂层
- **变形形态切换**：变形

### 4. 战略 / 阵营级机制
- **额外回合调度**：再动（击杀后额外一回合，不连续触发）
- **双向决斗 / 同归**：决斗（双方互射程内且 HP<对方格斗/射击值，掷骰大者胜、平则同归）
- **武器夺取**：抢夺（伤害 > 对方武器攻击值时掷骰夺取）
- **空投事件联动 + 行动模式切换**：幸运（获得空投掷骰决定本回合行动）
- **空投生成系统**：空投（第二轮起每轮 DM 掷骰生成武器/防具坐标）
- **移动阻挡规则**：联防（三同阵营并列，敌方不可穿越需绕行）
- **迷雾 / 暴露 + 友军协同调用**：迷雾系统（回合开始掷点暴露/呼叫协同）
- **地形 + 阵营 + 回合开始治疗**：补给（拜隆军月面 buff，回合开始回 4 HP）
- **技能解锁联动 + 每局一次寿命**：稳定（移动后解锁「专注射击」，每局一次）

### 5. 编辑器需要的新字段（归纳）
1. **触发相位 / 事件钩子**：on_attacked / on_kill / on_deal_damage / enemy_attack / turn_start / ally_attacked …
2. **反应式回调**：被动反制、伤害改道、反应式先制
3. **AOE 形状编辑器**：5×5 精确格 / 半径圆 / 方向扇形，并支持友军排除名单
4. **状态/减伤配置**：applies_on（damage_taken / damage_dealt / mobility）、modifier、按 damage_kind 定向、按次数消耗
5. **单位属性层**：可脱装甲 / 涂装 / 变形（独立于技能树）
6. **额外回合 / 决斗 / 夺取 / 空投 / 迷雾** 等战略机制的可视化配置
7. **射程**：仅暴露 `bonus_range` + `min_range`（绝对射程字段引擎忽略）

---

## 三、试玩清单（你来验证）

```bash
node scripts/test-glossary-entry.cjs 火力覆盖 1 3   # AOE，目标距离3
node scripts/test-glossary-entry.cjs 助攻           # 自身buff
node scripts/test-glossary-entry.cjs 格挡 5 1       # 被动，距离1
node scripts/test-glossary-entry.cjs sweep 5 2     # 骰子分支AOE
```

跑出来“引擎缺机制”的那批，就是上面第二节的内容。确认后据此设计词条库编辑器。
