#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gen-glossary-import.py
把《词条卡.xlsx》全部词条转成 glossary-entries-import.json，临时编入战斗核心。
- 键用拼音 slug（避免与主配置迁移桩冲突，合并时按 key 覆盖）。
- 能映射到现有引擎原语的尽量接（attack/heal/buff/debuff/passive/骰子分支/AOE）。
- 依赖尚未实现引擎机制的，打 needs_engine_feature 标记，供「试玩→编辑器设计」反查缺口。

⚠️ 历史一次性工具，**默认不要重跑**（2026-12-07 起冻结）
------------------------------------------------------------------
它读的是旧版《词条卡.xlsx》，映射的是「掷骰分支」时代的结构。直接重跑会把已经退场的
派生子词条（sweep_precise / sweep_area 等）与已取消的 roll 段重新写回导入桥。
导入桥是**第二真相源**：主配置缺哪个键，它就会把哪个键补回来 —— 一旦回写，退场条目会
在运行时复活。确需重跑时，先按《词条设计-2026-12-07》逐条对齐映射，再重跑并跑全量门禁。
"""
import json, re, sys
import pandas as pd

XL = '/Users/dingxuyang/Desktop/机甲战棋/词条卡.xlsx'
OUT = '/Users/dingxuyang/CodeBuddy/20260604120036/mecha-universe-engine/services/combat-service/src/config/glossary-entries-import.json'

CAT = {
    '近战': 'melee', '远程': 'ranged', '自动化': 'auto', '特殊加成': 'chassis',
    '攻击': 'attack', '协同': 'synergy', '攻击阵营': 'faction_attack',
    '防守阵营': 'faction_defense', '偷袭阵营': 'faction_ambush',
}

def slug(name):
    # 简单去非字母数字，保留可读 slug
    s = re.sub(r'[^\w]', '_', name)
    return s.strip('_') or 'entry'

# —— 逐词条规约：键=Excel 词条名称；值=覆盖字段 + mechanic_notes + needs_engine_feature ——
# action_type: attack/heal/buff/debuff/passive（尽量贴合引擎谓语路由）
SPECS = {
    '反击': dict(action_type='passive', trigger='on_attacked',
        engine_meta=dict(condition='mutual_in_range', counter_damage=2),
        mechanic_notes='受攻击且对方在攻击范围内 → 对其发动反击并 +2 伤害。引擎缺「被动反制(被攻击时主动打回去)」调度。',
        needs_engine_feature=['reactive_counter: 被攻击事件的技能链回调与反击伤害结算']),
    '格挡': dict(action_type='passive', trigger='on_attacked',
        roll=dict(segments=[
            dict(lower=1, upper=3, label='格挡失败', effects=[]),
            dict(lower=4, upper=6, label='伤害-2', effects=[
                dict(type='damage_reduction', value=2, target='self', duration=1)]),
        ]),
        mechanic_notes='受攻击掷骰，4-6 本次受伤-2（持续1次）。分支已落到 roll.segments，但 damage_reduction 效果类型需 effectExecutor 支持。',
        needs_engine_feature=['effect:damage_reduction 原子', '被动触发结算链路 on_attacked→effect']),
    '长柄': dict(action_type='passive',
        engine_meta=dict(range_bonus=1, directions='cross'),
        mechanic_notes='攻击范围朝纵横四方向延伸1格。引擎缺「攻击射程定向延伸」修饰。',
        needs_engine_feature=['attack_range_extension: 按方向改写攻击可达格']),
    '补给（双槽）': dict(action_type='heal', attack_stat='melee', target_filter='ally', dual_slot=True,
        ap_cost=0, requires_skip_move=True,
        mechanic_notes='跳过移动，对范围1内友军回「格斗值×1」HP。heal 谓语已支持，base_damage 取 unit.melee。',
        needs_engine_feature=['requires_skip_move 语义接线', '双槽(cost.slots=2)消耗']),
    '扫射': dict(action_type='passive',
        roll=dict(segments=[
            dict(lower=1, upper=3, label='精准单体', effects=[dict(type='trigger_entry', entry_key='sweep_precise')]),
            dict(lower=4, upper=6, label='范围均摊', effects=[dict(type='trigger_entry', entry_key='sweep_area')]),
        ]),
        mechanic_notes='骰子分支调度已验证可用（sweep_precise/sweep_area 在主配置）。此处 import 仅作占位覆盖，子词条仍引用主配置。',
        needs_engine_feature=[]),
    '投掷': dict(action_type='debuff',
        roll=dict(segments=[
            dict(lower=1, upper=3, label='易伤+5', effects=[
                dict(type='status', applies_on='damage_taken', modifier='vulnerability', value=5, duration=1, target='area_2')]),
            dict(lower=4, upper=6, label='机动-5', effects=[
                dict(type='status', applies_on='mobility', modifier='mobility_debuff', value=-5, duration=1, target='target')]),
        ]),
        mechanic_notes='骰子分支两段：目标2格内易伤+5 / 目标移动-5。status 原子需引擎支持对应 applies_on/modifier。',
        needs_engine_feature=['status.applies_on=damage_taken/vulnerability', 'status.applies_on=mobility 持续结算']),
    '稳定': dict(action_type='passive',
        engine_meta=dict(once_per_match=True, enable_skill='专注射击', after_move=True),
        mechanic_notes='每局一次，移动后可用「专注射击」。引擎缺「技能解锁/联动」与「每局一次」寿命。',
        needs_engine_feature=['skill_enable_linking', 'once_per_match 寿命管制']),
    '狙击': dict(action_type='debuff', mobility_effect=-2,
        engine_meta=dict(requires_skip_move=True),
        mechanic_notes='舍弃移动后使用，机动值差计算中目标机动-2。需接入命中/机动差公式。',
        needs_engine_feature=['mobility_modifier_in_accuracy: 攻击判定的机动差减算']),
    '助攻': dict(action_type='buff', applies_on='damage_dealt', modifier='damage_bonus', value=3, charges=5,
        engine_meta=dict(trigger='on_deal_damage', stacks=5, applies_to_counter=True),
        mechanic_notes='后续5次造成伤害+3（含反击）。buff 谓语支持 applies_on，但「按次数(非回合)消耗」需 charges 语义。',
        needs_engine_feature=['per_hit_charges: 状态按触发次数而非回合消耗']),
    '守护': dict(action_type='buff', applies_on='damage_taken', modifier='damage_reduction', value=5, charges=3,
        engine_meta=dict(trigger='on_take_damage', stacks=3, no_stack_percent=True),
        mechanic_notes='后续3次受伤-5，不与其他百分比减伤叠加。减伤状态需接入 DamagePipe。',
        needs_engine_feature=['damage_reduction 接入伤害管线', 'per_hit_charges']),
    '阻碍': dict(action_type='debuff', applies_on='mobility', modifier='mobility_debuff', value=-5, charges=3,
        engine_meta=dict(trigger='on_damage_calc', stacks=3, target='enemy'),
        mechanic_notes='后续3次伤害计算对方机动-5。引擎缺「伤害计算时读取对方机动减益」。',
        needs_engine_feature=['mobility_modifier_in_damage_calc']),
    '侦察': dict(action_type='passive', dual_slot=True,
        engine_meta=dict(requires_skip_move=True, reveal_radius=3, reveal_shape='3x3'),
        mechanic_notes='双槽跳过移动，侦察射击值×1范围，暴露3×3敌方。引擎缺迷雾/暴露系统。',
        needs_engine_feature=['fog_of_war / reveal 系统']),
    '全覆式装甲': dict(action_type='passive', chassis_property=True,
        engine_meta=dict(removable_armor=True, coverage='>=80%'),
        mechanic_notes='机体改装属性（非技能）：全身80%可脱装甲。属单位属性层，非战斗词条。',
        needs_engine_feature=['chassis_property 层：可脱装甲数值接入减伤']),
    '抗性涂层': dict(action_type='passive', chassis_property=True,
        engine_meta=dict(coating=True, vs_damage_kind=['kinetic', 'beam']),
        mechanic_notes='机体改装属性：对实体/光束额外防御。属单位属性层。',
        needs_engine_feature=['chassis_property 层：涂装按 damage_kind 减伤']),
    '变形': dict(action_type='passive', chassis_property=True,
        engine_meta=dict(transform_structure=True),
        mechanic_notes='机体改装属性：有变形结构。属单位属性层。',
        needs_engine_feature=['chassis_property 层：变形形态切换']),
    '斩杀': dict(action_type='attack',
        engine_meta=dict(post_damage=True, condition='target_hp<5', kill_on_roll_ge_remaining=True),
        mechanic_notes='近战结算伤害后，目标HP<5掷骰>=剩余血量则斩杀。引擎缺「结算后条件斩杀」。',
        needs_engine_feature=['post_damage_conditional_kill']),
    '决斗': dict(action_type='passive',
        engine_meta=dict(condition='mutual_in_range_and_hp_below', both_roll=True, tie='mutual_kill'),
        mechanic_notes='双方互射程内且HP<对方格斗/射击最高值→掷骰，大者胜，平则同归。引擎缺双向决斗调度。',
        needs_engine_feature=['duel_resolution: 双向掷骰与同归结算']),
    '抢夺': dict(action_type='attack',
        engine_meta=dict(condition='damage>target_weapon_atk', roll_steal=True, reduce_on_success=10),
        mechanic_notes='伤害>对方武器攻击值时掷骰，<4失败，>3减十并夺取武器。引擎缺武器夺取。',
        needs_engine_feature=['weapon_steal', 'weapon_atk 读取']),
    '专注射击': dict(action_type='attack', min_range=4, max_range=6,
        roll=dict(segments=[
            dict(lower=1, upper=4, label='伤害+3', effects=[dict(type='status', applies_on='damage_dealt', modifier='damage_bonus', value=3, duration=1, target='self')]),
            dict(lower=5, upper=6, label='伤害+5', effects=[dict(type='status', applies_on='damage_dealt', modifier='damage_bonus', value=5, duration=1, target='self')]),
        ]),
        engine_meta=dict(requires_skip_move=True),
        mechanic_notes='放弃移动后远程攻击掷骰，1-4 +3 / 5-6 +5 伤害。伤加以 self-buff 形态挂 status，需攻击结算读取。',
        needs_engine_feature=['status.damage_bonus 被攻击结算读取', 'requires_skip_move 接线']),
    '幸运': dict(action_type='passive',
        engine_meta=dict(linked_to='空投', on_airdrop_roll=dict(_1_2='skip_attack', _3_4='can_attack', _5_6='move_and_attack')),
        mechanic_notes='获得空投掷骰决定本回合行动。引擎缺空投联动与「行动模式切换」。',
        needs_engine_feature=['airdrop_event_link', 'action_mode_switch']),
    '再动': dict(action_type='passive', trigger='on_kill',
        engine_meta=dict(extra_turn=True, no_consecutive=True),
        mechanic_notes='击杀敌军→额外一回合（不连续触发）。引擎缺「额外回合」调度。',
        needs_engine_feature=['extra_turn_scheduling']),
    '援助': dict(action_type='passive',
        engine_meta=dict(trigger='ally_attacked', sacrifice_next_action=True, option1='move_between_and_share_5', option2='deal_5_counter'),
        mechanic_notes='友军受攻击时牺牲下回合一行动：分担5伤或造成5反击。引擎缺友军干预。',
        needs_engine_feature=['ally_intervention', 'damage_redirection_to_self']),
    '空投': dict(action_type='passive',
        engine_meta=dict(from_round=2, per_round_dm_roll=True, spawn_weapon_armor=True, coord_random=True),
        mechanic_notes='第二轮起每轮DM掷骰生成武器/防具坐标。引擎缺空投生成与坐标放置。',
        needs_engine_feature=['airdrop_spawn_system']),
    '联防': dict(action_type='passive',
        engine_meta=dict(condition='three_same_faction_line', blocks_crossing=True),
        mechanic_notes='三同阵营并列，敌方不可穿越需绕行。引擎缺移动阻挡规则。',
        needs_engine_feature=['movement_blocking_rule']),
    '抗性': dict(action_type='buff', applies_on='damage_taken', modifier='damage_reduction', value=2,
        engine_meta=dict(per_damage_kind=True, same_kind_only=True),
        mechanic_notes='防具申明对实体/光束额外防御，同属性受伤-2。需按 damage_kind 定向减伤。',
        needs_engine_feature=['damage_reduction_by_damage_kind']),
    '火力覆盖': dict(action_type='attack', base_damage=5, aoe_radius=2, aoe_target_filter='all', aoe_origin='target', min_range=1, max_range=6,
        engine_meta=dict(once_per_match=True, area='5x5_centered', friendly_fire=True, excluded_skills=['守护', '全覆式装甲', '抗性涂层']),
        mechanic_notes='整场一次，选格及周围5×5所有单位各5伤（含友军），特定技能可挡。AOE 用 aoe_radius≈2 近似5×5；友军排除需逻辑。',
        needs_engine_feature=['aoe_friendly_fire_exclusion: 按 excluded_skills 跳过特定单位', '5x5 精确形状(非圆形半径)']),
    '迷雾系统': dict(action_type='passive',
        engine_meta=dict(turn_start_roll=True, _2='reveal_all_hidden', _4='call_ally_synergy'),
        mechanic_notes='回合开始掷点：2暴露所有隐藏单位；4呼叫视距友军协同一次。引擎缺迷雾/暴露与友军协同调用。',
        needs_engine_feature=['fog_of_war / reveal', 'ally_synergy_call']),
    '增援': dict(action_type='passive',
        engine_meta=dict(trigger='on_attacked', adjacent_ally_takes=0.8, max_one_ally=True),
        mechanic_notes='受攻击时四周1格友军可增援承受80%伤害，每次最多1友军。引擎缺伤害改道。',
        needs_engine_feature=['damage_redirection_to_ally']),
    '补给': dict(action_type='heal',
        engine_meta=dict(faction='拜隆', terrain='moon', turn_start_heal=4),
        mechanic_notes='拜隆军月面buff：月面地形回合开始回4HP。引擎缺地形+阵营+回合开始治疗。',
        needs_engine_feature=['terrain_faction_turn_start_heal']),
    '奇袭': dict(action_type='passive',
        engine_meta=dict(trigger='enemy_attack', sacrifice_next_turn=True, option1='replace_attack', option2='preempt_and_bonus_half_dice'),
        mechanic_notes='敌方攻击时跳过下回合，可顶替攻击或先攻+骰点一半伤害/红骰减移动。引擎缺反应式先制。',
        needs_engine_feature=['reactive_preempt', 'red_dice_mobility_penalty']),
    '隐匿': dict(action_type='passive',
        engine_meta=dict(unattackable_unless_in_scan=True),
        mechanic_notes='未攻击过的单位不可被选中，除非玩家在敌方扫描范围。引擎缺可选性/扫描规则。',
        needs_engine_feature=['targetability_rule', 'scan_range']),
}

def _str(x):
    if x is None: return ''
    try:
        if isinstance(x, float) and pd.isna(x): return ''
    except Exception:
        pass
    s = str(x).strip()
    return '' if s.lower() == 'nan' else s

def parse_range(s):
    """把 Excel「释放范围」文本解析成 (min,max) 格。无法识别返回 None（用引擎分类默认）。"""
    s = _str(s)
    if not s or s == '/':
        return None
    m = re.search(r'(\d+)\s*~\s*(\d+)', s)
    if m:
        return (int(m.group(1)), int(m.group(2)))
    if '两圈' in s:
        return (1, 2)
    if '一圈' in s:
        return (1, 1)
    m2 = re.search(r'(\d+)\s*格', s)
    if m2:
        v = int(m2.group(1))
        return (1, v)
    return None

def build(name, cat, rng, eff):
    spec = SPECS.get(name, {})
    action = spec.get('action_type', 'passive')
    eff = _str(eff)
    entry = {
        'key': slug(name),
        'name': name,
        'label': name,
        'entryType': 'skill',
        'description': eff,
        'category': CAT.get(cat, 'melee'),
        'type': CAT.get(cat, 'melee'),
        'action_type': action,
        'ap_cost': spec.get('ap_cost', 1),
        'range_text': '' if rng is None else str(rng),
        'schema_version': 2,
        'tree': [],
        'effects': [],
        'aoe': {'center': None, 'spread': 0, 'radius': 0},
        'map_cannon': {'directions': {}},
        'timing': {'trigger': spec.get('trigger', 'manual')},
        'cost': {'ap': spec.get('ap_cost', 1), 'charges': spec.get('charges'), 'limit_scope': 'MATCH'},
        'engine_meta': spec.get('engine_meta', {}),
        'mechanic_notes': spec.get('mechanic_notes', '暂未规约，待试玩确认。'),
        'needs_engine_feature': spec.get('needs_engine_feature', ['未评估']),
    }
    # 释放范围 → bonus_range / min_range。
    # ★ 引擎裁定 6.1：getSkillRangeFields 彻底忽略 cast_range/max_range 等绝对射程字段，
    #   只用相对字段 bonus_range(叠加在分类基准上: 近战1/远程3/自动化0) + min_range。
    BASE = {'ranged': 3, 'melee': 1, 'auto': 0}
    rp = parse_range(rng)
    mn = rp[0] if rp else spec.get('min_range')
    mx = rp[1] if rp else spec.get('max_range')
    cat_key = CAT.get(cat, 'melee')
    base = BASE.get(cat_key, 1)
    if mx is not None:
        entry['bonus_range'] = max(0, int(mx) - base)
        entry['max_range'] = int(mx)  # 镜像，引擎忽略但不报错
    if mn is not None:
        entry['min_range'] = int(mn)
    # 可选覆盖字段
    for k in ('base_damage', 'attack_stat', 'damage_kind', 'aoe_radius', 'aoe_target_filter', 'dual_slot', 'target_filter', 'requires_skip_move', 'mobility_effect'):
        if k in spec: entry[k] = spec[k]
    if 'roll' in spec: entry['roll'] = spec['roll']
    # AOE：aoe_radius 必须落到 aoe.radius>0 引擎才激活 AOE 模式（顶层 aoe_radius 仅镜像）
    if 'aoe_radius' in spec:
        entry['aoe'] = {'center': None, 'spread': spec['aoe_radius'], 'radius': spec['aoe_radius']}
        if 'aoe_origin' in spec: entry['aoe_origin'] = spec['aoe_origin']
        if 'aoe_target_filter' in spec: entry['aoe_target_filter'] = spec['aoe_target_filter']
    if 'applies_on' in spec:
        entry['applies_on'] = spec['applies_on']
        entry['modifier'] = spec['modifier']
        entry['value'] = spec['value']
    return entry

def main():
    df = pd.read_excel(XL, sheet_name='sheet1', header=None)
    skills = {}
    cur = None
    SKIP_NAMES = {'词条名称', '技能类型', '加成名称'}  # 列头/子标题，非真实词条
    for i in range(len(df)):
        t = df.iloc[i, 0]
        name = df.iloc[i, 1]
        rng = df.iloc[i, 2]
        eff = df.iloc[i, 3]
        if isinstance(t, str) and t.strip() and t.strip() != '技能类型':
            cur = t.strip()
        if not (isinstance(name, str) and name.strip()) or name.strip() in SKIP_NAMES:
            continue
        name = name.strip()
        if name in ('变形',) and str(rng) == 'nan' and (eff is None or (isinstance(eff, float))):
            continue  # 跳过空行占位（行17 空变形）
        e = build(name, cur, rng, eff)
        skills[e['key']] = e
    out = {
        '_meta': {
            'version': 'import-1.0',
            'description': '词条卡.xlsx 全量导入（临时编入核心，供试玩验证；后续整批迁出到编辑器）',
            'generated_from': 'Desktop/机甲战棋/词条卡.xlsx',
            'date': __import__('datetime').datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        },
        'skills': skills,
    }
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(f'OK: 生成 {len(skills)} 个词条 -> {OUT}')

if __name__ == '__main__':
    main()
