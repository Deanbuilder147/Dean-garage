/**
 * equipmentDurability.cjs - 装备耐久度管理模块
 * 
 * 管理战斗中装备耐久度的消耗、归零和加成移除。
 * 
 * 耐久度规则（按 Excel 设定器 + 战斗规则表 + 2026-12-03 用户裁定）：
 *   武器：        结构 × 1，每次攻击消耗 1
 *   防具（装甲/盾牌）：固定 5，每次抵消伤害消耗 1
 *   载具（推进器）：结构 × 1；★ 2026-12-03 裁定：每过自己一个回合 −1，与是否被攻击无关
 *                  （设定器「耐久度 = 可被攻击次数」口径作废，见总计划 §9.7.3）
 *   背包（辅助）：  固定 5；★ 同上裁定：每过自己一个回合 −1（原有「回出击点恢复」规则仍有效）
 *   全覆式装甲：  固定 5，对实体武器 -3 减免，消耗后失效
 *   抗性涂层：    固定 5，对光束武器 -3 减免，消耗后失效
 *
 * 防具抵消规则：
 *   每次承受攻击时，若防具耐久 > 0：
 *     防具抵消 3 点伤害 → 耐久度 -1
 *     溢出伤害由单位 HP 承伤
 *   若装备了全覆式装甲 + 抗性涂层：
 *     对 kinetic(实体) 武器额外 -3，全覆式装甲耐久 -1
 *     对 beam(光束，含 energy/laser/em 别名) 武器额外 -3，抗性涂层耐久 -1
 *
 * ★ S1 第一波（D9/D14）：可直接替换的数值字面量一律走 rulesAdapter.cjs 适配层，
 *   默认值 = 现行行为值（行为零变化）；不改公式语义、不改既有读取点。
 * ★ S1 第一波（D13）：新增「装备数值参与结算即扣耐久」的登记/提交接口，
 *   Set 去重、同一 settlementId 不重复扣、预览不扣；只提供接口，接线由第二波主代理完成。
 */

const { normalizeDamageKind } = require('./skillContract.cjs');
const rulesAdapter = require('./rulesAdapter.cjs');

class EquipmentDurability {
    constructor() {
        // 存储各单位装备耐久度快照 { unit_id: { equipment_slots } }
        this._state = {};
        // K1：本局锁定的装备槽 { unit_id: { slot: true } }（锁定后钳 0 且不可恢复）
        this._locks = {};
        // K1：恢复上限快照 { unit_id: { slot: max } }
        this._maxDurability = {};
        // D13：本次结算链登记到的装备槽 { unit_id: Set<slot> }（Set 天然去重）
        this._pendingUsage = {};
        // D13：已提交过的结算 id { unit_id: Set<settlementId> }（同一结算不重复扣）
        this._committedSettlements = {};
    }

    /**
     * 2.0B 鲁棒性守卫：若单位尚未注册（战斗初始化漏调 register），按 equipState 即时装载，
     * 避免耐久逻辑因 _state 缺失而空转。
     */
    _ensureRegistered(unit) {
        if (!unit) return;
        const uid = unit.id || unit.unit_id;
        if (uid && !this._state[uid]) this.register(unit);
    }

    /**
     * 注册单位的装备耐久度
     * @param {Object} unit - 战斗单位
     */
    register(unit) {
        if (!unit || !(unit.id || unit.unit_id)) return;
        const uid = unit.id || unit.unit_id;
        // 2.0B：战斗初始化重载——清除上局残留的 K1 锁定与本局最大耐久快照，
        // 保证每局从干净状态装载（避免跨局锁定残留导致装备永久不可用）。
        if (this._locks[uid]) delete this._locks[uid];
        if (this._maxDurability && this._maxDurability[uid]) delete this._maxDurability[uid];
        // D13：新一局清空本单位的结算登记与已提交集合，避免跨局残留导致「结算不扣」
        if (this._pendingUsage) delete this._pendingUsage[uid];
        if (this._committedSettlements) delete this._committedSettlements[uid];

        const slots = ['left_hand', 'right_hand', 'extra'];
        const fixedDurability = rulesAdapter.getRule('fixed_durability');
        const state = {
            left_hand: { type: null, durability: 0, melee: 0, ranged: 0, defense: 0, resistance: null, hp: 0, maxHp: 0, broken: false },
            right_hand: { type: null, durability: 0, melee: 0, ranged: 0, defense: 0, resistance: null, hp: 0, maxHp: 0, broken: false },
            extra: { type: null, durability: 0, melee: 0, ranged: 0, defense: 0, resistance: null, hp: 0, maxHp: 0, broken: false },
            // 特殊装备耐久度（固定值走适配层，默认值 5 = 现行行为）
            special_full_armor: (unit.equipment && unit.equipment.full_armor) ? fixedDurability : 0,
            special_coating: (unit.equipment && unit.equipment.coating) ? fixedDurability : 0,
            special_shield_gen: (unit.equipment && unit.equipment.shield_gen) ? fixedDurability : 0,
            special_reactive_armor: (unit.equipment && unit.equipment.reactive_armor) ? fixedDurability : 0
        };

        // 阶段二：优先从新模型 unit.equipState（数组）构建装备槽
        const eq = (unit.equipState && Array.isArray(unit.equipState)) ? unit.equipState : null;
        if (eq) {
            const TYPE_MAP = { '武器': 'weapon', '防具': 'armor', '载具': 'thruster', '背包': 'support' };
            eq.forEach((e, i) => {
                // 优先用装备自身声明的 slot（来自 buildEquipmentFromParts），
                // 仅在缺失时退回数组下标，避免 equipState 顺序与 slots 错位导致错配。
                const slot = e.slot || e.name || slots[i % slots.length];
                const t = TYPE_MAP[e.type] || 'weapon';
                // 记录恢复上限快照（供 E 组恢复计算真实上限，而非无限回满）
                this._maxDurability[uid] = this._maxDurability[uid] || {};
                this._maxDurability[uid][slot] = e.maxDurability ?? e.durability ?? 0;
                state[slot] = {
                    type: t,
                    durability: e.durability ?? 0,
                    maxDurability: e.maxDurability ?? e.durability ?? 0,
                    melee: e.melee || 0,
                    ranged: e.ranged || 0,
                    defense: e.defense || 0,
                    attack: e.attack || 0,
                    mobility: e.mobility || 0,
                    resistance: e.resistance || null,
                    hp: e.hp ?? 0,
                    maxHp: e.maxHp ?? e.hp ?? 0,
                    broken: !!e.destroyed,
                    _idx: i,
                };
            });
        } else {
            // 兼容旧字段（left_hand_* 等）
            ['left_hand', 'right_hand', 'extra'].forEach((slot) => {
                const type = unit[`${slot}_type`];
                if (!type) return;
                state[slot] = {
                    type,
                    durability: unit[`${slot}_durability`] ?? 0,
                    melee: unit[`${slot}_melee`] ?? 0,
                    ranged: unit[`${slot}_ranged`] ?? 0,
                    defense: unit[`${slot}_defense`] ?? 0,
                    resistance: unit[`${slot}_resistance`] ?? null,
                    hp: unit[`${slot}_hp`] ?? 0,
                    maxHp: unit[`${slot}_hp`] ?? 0,
                    broken: false,
                    _idx: -1,
                };
            });
        }

        this._state[uid] = state;
        // K1：记录各槽恢复上限（用于 restoreDurability 钳制）
        this._maxDurability[uid] = {};
        Object.keys(state).forEach((slot) => {
            const v = state[slot];
            this._maxDurability[uid][slot] = (v && typeof v === 'object')
                ? (v.maxDurability ?? v.durability ?? 0)
                : (typeof v === 'number' ? v : 0);
        });
    }

    /**
     * 应用伤害到防具/特殊装备（在 DamagePipe 计算完成后调用）
     * 防具每次抵消 3 点伤害，消耗 1 耐久
     * 全覆式装甲对 kinetic(实体) 额外 -3，抗性涂层对 beam(光束) 额外 -3
     *
     * @param {Object} unit - 防御方单位
     * @param {number} incomingDamage - 原始伤害
     * @param {string} weaponType - 攻击方伤害种类（经别名归一：energy/laser/em→beam）
     * @returns {Object} { remaining_damage, absorbed, changes[] }
     */
    applyDamage(unit, incomingDamage, weaponType = 'kinetic') {
        if (!unit || incomingDamage <= 0) {
            return { remaining_damage: incomingDamage || 0, absorbed: 0, changes: [] };
        }
        this._ensureRegistered(unit); // 2.0B 鲁棒性守卫

        // P0-2: 武器类型归一为权威伤害种类（energy/laser/em 等别名统一映射为 beam）
        const dk = normalizeDamageKind(weaponType);

        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) {
            return { remaining_damage: incomingDamage, absorbed: 0, changes: [] };
        }

        const state = this._state[uid];
        let remaining = incomingDamage;
        let absorbed = 0;
        const changes = [];
        // D9/D14：每次抵消上限走适配层（默认 3 = 现行行为值，公式语义不变）
        const armorAbsorbPerHit = rulesAdapter.getRule('armor_absorb_per_hit');
        const specialArmorReduction = rulesAdapter.getRule('special_armor_reduction');

        // 阶段二：防具/背包作为独立伤害吸收槽，每次分担 3 点（扣减独立 HP 与耐久）
        const armorSlots = ['left_hand', 'right_hand', 'extra'].filter(
            slot => state[slot] && state[slot].type === 'armor' && !state[slot].broken
        );

        for (const slot of armorSlots) {
            if (remaining <= 0) break;
            const armor = state[slot];
            const absorbAmount = Math.min(remaining, armorAbsorbPerHit); // 每个吸收槽每次最多分担 3 点伤害
            remaining -= absorbAmount;
            absorbed += absorbAmount;
            armor.durability -= 1;
            armor.hp -= absorbAmount; // 扣减独立 HP（规则3）
            // 2.0B.3：同步回写 equipState（使前端与属性拦截读到渐变耐久，而非仅在破损时回写）
            if (armor._idx != null && unit.equipState && unit.equipState[armor._idx]) {
                unit.equipState[armor._idx].durability = Math.max(0, armor.durability);
                unit.equipState[armor._idx].hp = Math.max(0, armor.hp);
            }

            changes.push({
                type: 'armor_absorb',
                slot,
                absorbed: absorbAmount,
                durability_after: Math.max(0, armor.durability),
                hp_after: Math.max(0, armor.hp),
                broken: armor.durability <= 0 || armor.hp <= 0
            });

            // HP 或耐久任一归零 → 标记损坏/丢弃
            if (armor.durability <= 0 || armor.hp <= 0) {
                this._onEquipmentBroken(unit, slot, armor);
            }
        }

        // 2. 全覆式装甲抵消（kinetic 实体武器）
        if (remaining > 0 && state.special_full_armor > 0 && dk === 'kinetic') {
            const absorbAmount = Math.min(remaining, specialArmorReduction);
            remaining -= absorbAmount;
            absorbed += absorbAmount;
            state.special_full_armor -= 1;

            changes.push({
                type: 'full_armor_absorb',
                absorbed: absorbAmount,
                durability_after: state.special_full_armor,
                broken: state.special_full_armor <= 0
            });

            if (state.special_full_armor <= 0 && unit.equipment) {
                unit.equipment.full_armor = false;
            }
        }

        // 3. 抗性涂层抵消（beam 光束武器，含 energy/laser/em 别名）
        if (remaining > 0 && state.special_coating > 0 && dk === 'beam') {
            const absorbAmount = Math.min(remaining, specialArmorReduction);
            remaining -= absorbAmount;
            absorbed += absorbAmount;
            state.special_coating -= 1;

            changes.push({
                type: 'coating_absorb',
                absorbed: absorbAmount,
                durability_after: state.special_coating,
                broken: state.special_coating <= 0
            });

            if (state.special_coating <= 0 && unit.equipment) {
                unit.equipment.coating = false;
            }
        }

        return {
            remaining_damage: remaining,
            absorbed,
            changes,
            message: `耐久度结算：吸收 ${absorbed} 点伤害，${remaining} 点由 HP 承受`
        };
    }

    /**
     * 按槽位消耗指定量耐久度（通用入口，供阻断/火力覆盖等场景调用）
     * 支持常规槽位（left_hand/right_hand/extra）与特殊槽位（special_full_armor 等）。
     * 消耗至 0 时同步关闭对应 equipment 开关。
     *
     * @param {Object} unit - 单位
     * @param {string} slot - 槽位名（如 'special_full_armor'）
     * @param {number} [amount=1] - 消耗数量
     * @returns {{ consumed: number, broken: boolean }}
     */
    consumeDurability(unit, slot, amount = 1) {
        if (!unit) return { consumed: 0, broken: false };
        this._ensureRegistered(unit); // 2.0B 鲁棒性守卫
        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) return { consumed: 0, broken: false };
        // K1：锁定槽不可被消耗（钳死为 0，任何路径不得解锁）
        if (this.isLocked(unit, slot)) return { consumed: 0, broken: true };
        const eq = this._state[uid][slot];
        if (!eq || typeof eq !== 'object') return { consumed: 0, broken: false };

        const before = eq.durability ?? 0;
        const after = Math.max(0, before - amount);
        eq.durability = after;

        // 耐久归零 → 标记损坏并移除加成（回写 equipState）
        if (after <= 0) {
            eq.broken = true;
            this._onEquipmentBroken(unit, slot, eq);
        }
        return { consumed: before - after, broken: after <= 0 };
    }

    /**
     * 消耗武器耐久度（攻击方每次攻击 -1）
     */
    consumeWeaponDurability(unit) {
        if (!unit) return;
        this._ensureRegistered(unit); // 2.0B 鲁棒性守卫
        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) return;

        const weaponSlots = ['left_hand', 'right_hand', 'extra'].filter(
            slot => this._state[uid][slot].type === 'weapon' && this._state[uid][slot].durability > 0
        );

        for (const slot of weaponSlots) {
            const weapon = this._state[uid][slot];
            weapon.durability -= 1;
            // 2.0B.3：同步回写 equipState（武器渐变磨损即时反映到前端/属性拦截）
            if (weapon._idx != null && unit.equipState && unit.equipState[weapon._idx]) {
                unit.equipState[weapon._idx].durability = Math.max(0, weapon.durability);
                unit.equipState[weapon._idx].destroyed = weapon.durability <= 0;
            }

            if (weapon.durability <= 0) {
                this._onEquipmentBroken(unit, slot, weapon);
            }
            break; // 每次攻击最多消耗一个武器槽
        }
    }

    /**
     * 把 _state 槽位的耐久/HP/损坏状态同步回 unit.equipState（供前端耐久条与属性拦截读取）。
     * 只在新接口（按回合 / 按结算链）里调用，不改任何既有读取点。
     * @private
     */
    _syncEquipState(unit, equipData) {
        if (!unit || !equipData || equipData._idx == null || equipData._idx < 0) return;
        if (!Array.isArray(unit.equipState) || !unit.equipState[equipData._idx]) return;
        const target = unit.equipState[equipData._idx];
        const dur = Math.max(0, equipData.durability ?? 0);
        target.durability = dur;
        target.destroyed = !!equipData.broken || dur <= 0;
        if (equipData.hp != null) target.hp = Math.max(0, equipData.hp);
    }

    /** 载具/背包类型槽（round / usage 接口共用），跳过 special_* 数值槽与默认空槽 */
    _isRoundConsumable(equipData) {
        return !!equipData && typeof equipData === 'object'
            && (equipData.type === 'thruster' || equipData.type === 'support')
            && !equipData.broken && (equipData.durability ?? 0) > 0;
    }

    /** 按槽位扣一次耐久并回写 equipState，返回扣减明细（便于写战报） */
    _consumeSlot(unit, slot, cost) {
        const eq = this._state[unit.id || unit.unit_id][slot];
        const before = eq.durability ?? 0;
        const res = this.consumeDurability(unit, slot, cost);
        const after = eq.durability ?? 0;
        this._syncEquipState(unit, eq);
        return {
            slot,
            type: eq.type,
            before,
            after,
            consumed: res.consumed,
            broken: res.broken || after <= 0,
        };
    }

    /**
     * ★ 2026-12-03 用户裁定（总计划 §9.7.3 / 任务书 D8）：
     *   载具（thruster）与背包（support）每过「自己一个回合」扣 1 点耐久，
     *   与该回合是否被攻击无关；设定器「耐久度 = 可被攻击次数」口径作废。
     *   武器 / 防具 / Royroy 不受此方法影响（按 type 精确过滤）。
     *
     * 边界：本方法只负责「扣 1 次」，「谁的回合结束」由调用方决定；
     *       接线（backend-gateway 回合结束调用点）由第二波主代理完成，本波不触碰。
     *
     * @param {Object} unit - 单位
     * @returns {{ round_cost:number, changes:Array<Object>, total_consumed:number, message:string }}
     */
    consumeRoundDurability(unit) {
        const empty = { round_cost: 0, changes: [], total_consumed: 0, message: '' };
        if (!unit) return empty;
        this._ensureRegistered(unit);
        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) return empty;

        const cost = rulesAdapter.getRule('round_durability_cost');
        const changes = [];
        for (const slot of Object.keys(this._state[uid])) {
            if (this.isLocked(unit, slot)) continue;
            const eq = this._state[uid][slot];
            if (!this._isRoundConsumable(eq)) continue;
            changes.push(this._consumeSlot(unit, slot, cost));
        }
        const total = changes.reduce((s, c) => s + c.consumed, 0);
        return {
            round_cost: cost,
            changes,
            total_consumed: total,
            message: `回合耐久结算：载具/背包 ${changes.length} 个槽位各扣 ${cost}，共 ${total} 点`,
        };
    }

    /**
     * ★ D13：登记「本次结算链中数值被读到的装备槽位」。
     *   只登记、绝不扣减；真正的扣减发生在结算成功后调用 commitUsage()。
     *   Set 去重：同一结算链里同一槽位被读到多次也只扣 1。
     *   预览/预演同样可以调用本方法登记（登记无副作用），但必须走
     *   commitUsage(unit, settlementId, { preview: true }) 才会「不扣」。
     *   既有「装备数值参与结算」的读取点（getActiveEquipment 等）本波不改行为。
     *
     * @param {Object} unit - 单位
     * @param {string} slot - 被读到的装备槽位名
     * @returns {{ registered:boolean, slot:string, pending:string[], reason?:string }}
     */
    registerUsage(unit, slot) {
        const noop = (reason) => ({ registered: false, slot: slot || null, pending: [], reason });
        if (!unit || !slot) return noop('missing_unit_or_slot');
        this._ensureRegistered(unit);
        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) return noop('unregistered_unit');
        if (!this._pendingUsage[uid]) this._pendingUsage[uid] = new Set();
        const pending = this._pendingUsage[uid];

        const eq = this._state[uid][slot];
        if (!eq || typeof eq !== 'object') return { registered: false, slot, pending: [...pending], reason: 'unknown_slot' };
        if (this.isLocked(unit, slot) || eq.broken || (eq.durability ?? 0) <= 0) {
            return { registered: false, slot, pending: [...pending], reason: 'unavailable_slot' };
        }
        const before = pending.size;
        pending.add(slot); // Set 去重
        return {
            registered: pending.size > before,
            slot,
            pending: [...pending],
            ...(pending.size === before ? { reason: 'already_registered' } : {}),
        };
    }

    /**
     * ★ D13：结算成功后提交本次结算链的装备使用登记，每槽扣 1、同一 settlementId 不重复扣。
     *   - 预览/预演：传 options.preview=true（或 dryRun=true / commit=false）→ 只返回计划扣减
     *     明细，绝不写状态、不标记 settlementId，后续真实结算仍可正常扣。
     *   - 同一 settlementId 重复调用 → 直接返回 committed:false，不再扣第二次。
     *   - 结算失败根本不要调用本方法（登记留在 pending，可用 discardUsage 丢弃）。
     *   返回扣减明细（changes）便于写战报。
     *
     * @param {Object} unit - 单位
     * @param {string|number} settlementId - 本次结算链唯一 id
     * @param {Object} [options] - { preview?:boolean, dryRun?:boolean, commit?:boolean }
     * @returns {{ committed:boolean, preview:boolean, settlementId:string|null,
     *            changes:Array<Object>, planned?:Array<Object>, total_consumed:number,
     *            reason:string|null, message:string }}
     */
    commitUsage(unit, settlementId, options = {}) {
        const preview = !!(options && (options.preview || options.dryRun || options.commit === false));
        const detail = {
            committed: false,
            preview,
            settlementId: settlementId == null ? null : String(settlementId),
            changes: [],
            total_consumed: 0,
            reason: null,
            message: '',
        };
        if (!unit) { detail.reason = 'missing_unit'; return detail; }
        if (settlementId == null || settlementId === '') { detail.reason = 'missing_settlement_id'; return detail; }
        this._ensureRegistered(unit);
        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) { detail.reason = 'unregistered_unit'; return detail; }
        const sid = String(settlementId);
        if (!this._committedSettlements[uid]) this._committedSettlements[uid] = new Set();

        const pending = this._pendingUsage[uid] ? [...this._pendingUsage[uid]] : [];
        // 同一 settlementId 不重复扣：幂等返回，并清掉本链登记，防止泄漏到下一次结算
        if (this._committedSettlements[uid].has(sid)) {
            delete this._pendingUsage[uid];
            detail.reason = 'duplicate_settlement';
            detail.message = `结算 ${sid} 已提交过，本次不重复扣减`;
            return detail;
        }

        const cost = rulesAdapter.getRule('usage_durability_cost');
        if (preview) {
            // 预览/预演：只给计划明细，不扣、不标记、不清 pending（真实结算随后照常提交）
            detail.planned = pending.map((slot) => {
                const eq = this._state[uid][slot];
                return {
                    slot,
                    type: eq && typeof eq === 'object' ? eq.type : null,
                    before: eq && typeof eq === 'object' ? (eq.durability ?? 0) : 0,
                    would_consume: cost,
                };
            });
            detail.reason = 'preview_no_commit';
            detail.message = `预览结算 ${sid}：计划扣减 ${detail.planned.length} 个槽位（未实际扣减）`;
            return detail;
        }

        for (const slot of pending) {
            if (this.isLocked(unit, slot)) continue;
            const eq = this._state[uid][slot];
            if (!eq || typeof eq !== 'object' || eq.broken || (eq.durability ?? 0) <= 0) continue;
            detail.changes.push(this._consumeSlot(unit, slot, cost));
        }
        detail.total_consumed = detail.changes.reduce((s, c) => s + c.consumed, 0);
        this._committedSettlements[uid].add(sid);
        delete this._pendingUsage[uid];
        detail.committed = true;
        detail.message = `结算 ${sid} 装备使用登记：${detail.changes.length} 个槽位各扣 ${cost}，共 ${detail.total_consumed} 点`;
        return detail;
    }

    /**
     * 丢弃未提交的登记（预览结束 / 结算链失败时清理，避免残留槽位泄漏到下一次结算）。
     * 绝不扣减任何耐久。
     */
    discardUsage(unit) {
        if (!unit) return { discarded: 0 };
        const uid = unit.id || unit.unit_id;
        const n = this._pendingUsage[uid] ? this._pendingUsage[uid].size : 0;
        delete this._pendingUsage[uid];
        return { discarded: n };
    }

    /**
     * 装备耐久度归零 → 移除加成
     * @private
     */
    _onEquipmentBroken(unit, slot, equipData) {
        equipData.broken = true;
        // ★ 同步 _state 对象自身的耐久/HP 为 0（_state[slot] 与 unit.equipState[idx] 是两份独立对象，
        //    仅写回 equipState 会导致 _state 耐久停留在破损瞬间旧值，getDurability 误报非 0）
        equipData.durability = 0;
        equipData.hp = 0;

        // 2.0B：同步移除聚合属性加成（unit.attack/defense/mobility），
        // 与网关 computeWeaponMobilityBonus / getEquipmentAttackStat 的 equipState 守卫双保险。
        if (equipData.attack) unit.attack = Math.max(0, (unit.attack || 0) - (equipData.attack || 0));
        if (equipData.defense) unit.defense = Math.max(0, (unit.defense || 0) - (equipData.defense || 0));
        if (equipData.mobility) unit.mobility = Math.max(0, (unit.mobility || 0) - (equipData.mobility || 0));

        // 阶段二：同步回写新模型 unit.equipState（供序列化/HUD 展示损坏状态）
        if (equipData._idx != null && equipData._idx >= 0 && unit.equipState && unit.equipState[equipData._idx]) {
            unit.equipState[equipData._idx].destroyed = true;
            unit.equipState[equipData._idx].hp = 0;
            unit.equipState[equipData._idx].durability = 0;
        }

        switch (equipData.type) {
            case 'weapon':
                // 武器损坏：移除攻击加成
                unit[`${slot}_hand_melee`] = 0;
                unit[`${slot}_hand_ranged`] = 0;
                break;
            case 'armor':
                // 防具损坏：移除防御加成和护盾
                unit[`${slot}_hand_defense`] = 0;
                unit.shield = Math.max(0, (unit.shield || 0) - equipData.defense);
                break;
            case 'thruster':
                // 载具损坏：移除机动加成（折算系数走适配层，默认值 0.5 = 现行行为，语义不变）
                unit.mobility = Math.max(0, (unit.mobility || 0) - Math.floor((equipData.durability || 0) * rulesAdapter.getRule('thruster_broken_mobility_factor')));
                break;
            case 'support':
                // 背包损坏：移除辅助加成
                unit[`${slot}_hand_defense`] = 0;
                break;
        }
    }

    /**
     * 获取装备耐久度
     */
    getDurability(unit, slot) {
        if (!unit) return 0;
        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) return 0;
        // K1：锁定槽恒返回 0
        if (this.isLocked(unit, slot)) return 0;
        if (slot.startsWith('special_')) {
            return this._state[uid][slot] || 0;
        }
        return this._state[uid][slot] ? this._state[uid][slot].durability : 0;
    }

    // K1：判断某装备槽是否被本局锁定
    isLocked(unit, slot) {
        if (!unit) return false;
        const uid = unit.id || unit.unit_id;
        return !!(uid && this._locks[uid] && this._locks[uid][slot]);
    }

    // K1：锁定某装备槽（钳 0 + 关闭开关 + 移除加成），本局不可恢复
    lockDurability(unit, slot) {
        if (!unit) return { locked: false };
        this._ensureRegistered(unit); // 2.0B 鲁棒性守卫
        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) return { locked: false };
        if (!this._locks[uid]) this._locks[uid] = {};

        const flag = slot.startsWith('special_') ? slot.slice('special_'.length) : slot;
        // 钳为 0
        if (typeof this._state[uid][slot] === 'number') {
            this._state[uid][slot] = 0;
        }
        // 关闭装备开关
        if (unit.equipment && Object.prototype.hasOwnProperty.call(unit.equipment, flag)) {
            unit.equipment[flag] = false;
        }
        // 若是 equipState 对象槽，标记 destroyed 并移除加成
        const eq = this._state[uid][slot];
        if (eq && typeof eq === 'object') {
            eq.durability = 0; eq.hp = 0; eq.broken = true;
            if (eq._idx != null && eq._idx >= 0 && Array.isArray(unit.equipState) && unit.equipState[eq._idx]) {
                unit.equipState[eq._idx].destroyed = true;
                unit.equipState[eq._idx].hp = 0;
                unit.equipState[eq._idx].durability = 0;
            }
            this._onEquipmentBroken(unit, slot, eq);
        }
        this._locks[uid][slot] = true;
        return { locked: true, slot };
    }

    // K1：耐久恢复（供 E 组原子）；命中锁定则跳过，不允许恢复锁定的装备
    restoreDurability(unit, slot, amount = 1) {
        if (!unit) return { restored: 0 };
        this._ensureRegistered(unit); // 2.0B 鲁棒性守卫
        const uid = unit.id || unit.unit_id;
        if (!this._state[uid]) return { restored: 0 };
        if (this.isLocked(unit, slot)) return { restored: 0, locked: true };
        const eq = this._state[uid][slot];
        if (!eq || typeof eq !== 'object') return { restored: 0 };
        const cur = eq.durability ?? 0;
        const max = this._maxDurability && this._maxDurability[uid] && typeof this._maxDurability[uid][slot] === 'number'
            ? this._maxDurability[uid][slot] : cur;
        const after = Math.min(max, cur + amount);
        eq.durability = after;
        if (after > 0) {
            eq.broken = false;
            if (eq._idx != null && eq._idx >= 0 && Array.isArray(unit.equipState) && unit.equipState[eq._idx]) {
                unit.equipState[eq._idx].durability = after;
                unit.equipState[eq._idx].destroyed = false;
                unit.equipState[eq._idx].hp = eq.hp ?? after;
            }
        }
        return { restored: after - cur };
    }

    /**
     * 重置所有状态
     */
    reset() {
        this._state = {};
        this._locks = {};
        // D13：结算登记 / 已提交集合一并清空，避免跨局残留
        this._pendingUsage = {};
        this._committedSettlements = {};
    }
}

// ★ 2.0B：改为单例导出。gateway（combatBridge 经 createRequire）与 combat-service
// （effectExecutor 经 require）命中同一模块缓存，共享 _state / _locks 字典，
// 保证「战斗初始化 register」与「结算/锁定接线」读写同一份耐久状态。
module.exports = new EquipmentDurability();
