/**
 * useBattleFeedback.js — 战斗表现层动效反馈（M15）
 * ============================================================================
 * 职责边界（硬约束）：
 *   ✅ 只做「表现」：队列排队、节奏、画质分级、减少动效适配、命中反馈事件分发。
 *   ❌ 绝不 import 任何结算 / 公式 / combat 模块（不 import combatAPI、damage、dice、
 *      resolvers 等）。本文件对外只有「事件与时长」，不含任何数值裁决逻辑。
 *      命令自证：本文件无任何 import 语句（零依赖，纯表现层）。
 *
 * 三块能力：
 *   1) AnimationQueue —— 串行播放、可中断、可回放（回放节奏 = 实时节奏）；
 *   2) 命中反馈事件订阅 —— on('hit' | 'muzzle' | 'burst' | '*') / off()；
 *   3) 画质分级（五档） + prefers-reduced-motion 适配。
 *
 * 用法（宿主视图）：
 *   const fx = useBattleFeedback({ quality: 'high' });
 *   fx.play({ type: 'hit', duration: 520, meta: { q, r }, onStart, onEnd });
 *   const off = fx.onHit((hit) => { ... });   // 订阅命中反馈
 *   fx.interrupt();                            // 打断整段演出（如模态弹出）
 *   fx.replay();                               // 按原节奏重放上一轮
 *   fx.dispose();
 * ============================================================================
 */

/** 五档画质（数值越大表现越丰富） */
export const FX_QUALITY_ORDER = ['off', 'minimal', 'standard', 'high', 'ultra'];

/**
 * 五档画质定义。durationScale: 演出时长缩放（0 = 瞬间完成，仅回调）；
 * 其余字段供宿主绘制层按档位裁剪特效元素数量与种类。
 */
export const FX_QUALITY_TIERS = Object.freeze({
  off: Object.freeze({
    level: 0, label: '关闭',
    durationScale: 0, ring: false, flash: false, shake: false, particles: 0, trail: false,
  }),
  minimal: Object.freeze({
    level: 1, label: '极简',
    durationScale: 0.5, ring: true, flash: false, shake: false, particles: 0, trail: false,
  }),
  standard: Object.freeze({
    level: 2, label: '标准',
    durationScale: 0.8, ring: true, flash: true, shake: false, particles: 4, trail: false,
  }),
  high: Object.freeze({
    level: 3, label: '高',
    durationScale: 1, ring: true, flash: true, shake: true, particles: 8, trail: true,
  }),
  ultra: Object.freeze({
    level: 4, label: '极致',
    durationScale: 1.15, ring: true, flash: true, shake: true, particles: 14, trail: true,
  }),
});

/** 事件类型白名单（表现层事件，与结算无关） */
export const FX_EVENTS = ['hit', 'muzzle', 'burst', 'deploy', 'replay', '*'];

const nowFn = () =>
  (typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now());

/* ==========================================================================
 * AnimationQueue —— 串行播放 / 可中断 / 可回放
 * ========================================================================== */
export class AnimationQueue {
  /**
   * @param {object} [opts]
   * @param {Function} [opts.now]    时钟注入（测试用）
   * @param {Function} [opts.onIdle] 队列清空回调
   * @param {Function} [opts.onPlay] 每项开始播放回调 (item)
   * @param {number}   [opts.historyLimit] 回放历史上限，默认 64
   */
  constructor(opts = {}) {
    this._now = opts.now || nowFn;
    this._onIdle = opts.onIdle || null;
    this._onPlayCb = opts.onPlay || null;
    this._historyLimit = opts.historyLimit || 64;

    this._queue = [];        // 待播队列
    this._current = null;    // 当前项
    this._timer = null;      // 当前项结束定时器
    this._history = [];      // 本轮已播序列（用于 replay，节奏一致）
    this._recording = [];    // 本轮累积记录（push 即记录，含被打断项）
    this._seq = 0;
    this._replaying = false;
  }

  get playing() { return !!this._current; }
  get size() { return this._queue.length + (this._current ? 1 : 0); }
  get history() { return this._history.slice(); }

  /** 入队一项：{ type, duration, onStart, onEnd, onCancel, meta } */
  push(item) {
    if (!item || typeof item !== 'object') return null;
    const rec = {
      id: ++this._seq,
      type: item.type || 'fx',
      duration: Math.max(0, Number(item.duration) || 0),
      onStart: item.onStart || null,
      onEnd: item.onEnd || null,
      onCancel: item.onCancel || null,
      meta: item.meta || null,
      queuedAt: this._now(),
    };
    this._queue.push(rec);
    this._recording.push(rec);
    if (this._recording.length > this._historyLimit) this._recording.shift();
    if (!this._current) this._next();
    return rec.id;
  }

  /** 一次入队多项（保持给定顺序串行播放） */
  pushAll(items) {
    return (items || []).map((it) => this.push(it));
  }

  /** 当前项剩余时长（ms），供宿主决定是否顺延状态提交 */
  remainingMs() {
    if (!this._current) return 0;
    const elapsed = this._now() - this._currentStartedAt;
    const rest = this._current.duration - elapsed;
    const queued = this._queue.reduce((sum, it) => sum + it.duration, 0);
    return Math.max(0, rest) + queued;
  }

  _next() {
    this._clearTimer();
    const item = this._queue.shift();
    if (!item) {
      this._current = null;
      if (typeof this._onIdle === 'function') {
        try { this._onIdle(this.history); } catch (_) { /* 表现层异常不外溢 */ }
      }
      return;
    }
    this._current = item;
    this._currentStartedAt = this._now();
    if (!this._replaying) this._history.push(item);
    if (typeof this._onPlayCb === 'function') {
      try { this._onPlayCb(item); } catch (_) { /* ignore */ }
    }
    try { if (item.onStart) item.onStart(item); } catch (_) { /* ignore */ }

    // duration = 0（关闭画质 / 减少动效）→ 同帧连续播放，不占用时间轴
    if (item.duration <= 0) {
      this._finish(item);
      return;
    }
    this._timer = setTimeout(() => this._finish(item), item.duration);
  }

  _finish(item) {
    if (this._current !== item) return; // 已被中断
    this._clearTimer();
    try { if (item.onEnd) item.onEnd(item); } catch (_) { /* ignore */ }
    this._current = null;
    this._next();
  }

  /**
   * 中断：立即结束当前项（触发 onCancel），清空待播队列。
   * 已播历史保留，便于事后 replay。
   */
  interrupt(reason = 'interrupt') {
    this._clearTimer();
    const cur = this._current;
    this._current = null;
    if (cur) {
      try { if (cur.onCancel) cur.onCancel(cur, reason); } catch (_) { /* ignore */ }
      try { if (cur.onEnd) cur.onEnd(cur, { cancelled: true, reason }); } catch (_) { /* ignore */ }
    }
    this._queue.length = 0;
    return cur ? cur.id : null;
  }

  /** 清空（含历史，不触发任何回调） */
  clear() {
    this._clearTimer();
    this._current = null;
    this._queue.length = 0;
    this._history.length = 0;
    this._recording.length = 0;
  }

  /**
   * 回放：按「实时播放时的原时长序列」重新串行播一次，节奏与实时一致。
   * @param {object} [opts] { times: 次数 }
   */
  replay(opts = {}) {
    const times = Math.max(1, Number(opts.times) || 1);
    const shot = this._history.slice();
    if (!shot.length) return 0;
    this.interrupt('replay');
    this._replaying = true;
    for (let t = 0; t < times; t++) {
      shot.forEach((rec) => {
        this.push({
          type: rec.type,
          duration: rec.duration,
          onStart: rec.onStart,
          onEnd: rec.onEnd,
          onCancel: rec.onCancel,
          meta: rec.meta,
        });
      });
    }
    this._replaying = false;
    return shot.length * times;
  }

  _clearTimer() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  dispose() {
    this.clear();
    this._onIdle = null;
    this._onPlayCb = null;
  }
}

/* ==========================================================================
 * 命中反馈事件订阅（极简发布订阅；不涉任何结算）
 * ========================================================================== */
export class FeedbackBus {
  constructor() { this._handlers = new Map(); }

  on(type, handler) {
    if (typeof handler !== 'function') return () => {};
    const key = FX_EVENTS.includes(type) ? type : 'custom';
    if (!this._handlers.has(key)) this._handlers.set(key, new Set());
    this._handlers.get(key).add(handler);
    return () => this.off(key, handler);
  }

  off(type, handler) {
    const set = this._handlers.get(type);
    if (set) set.delete(handler);
  }

  emit(type, payload) {
    const fire = (key) => {
      const set = this._handlers.get(key);
      if (!set) return;
      set.forEach((fn) => {
        try { fn(payload); } catch (e) { console.warn('[BattleFeedback] 订阅者异常:', e?.message || e); }
      });
    };
    fire(type);
    fire('*');
  }

  clear() { this._handlers.clear(); }
}

/* ==========================================================================
 * useBattleFeedback —— 宿主组合入口
 * ========================================================================== */
export function useBattleFeedback(options = {}) {
  const queue = new AnimationQueue({
    onIdle: options.onIdle || null,
    onPlay: options.onPlay || null,
    historyLimit: options.historyLimit || 64,
  });
  const bus = new FeedbackBus();

  // ---- 画质档位 ----
  let quality = FX_QUALITY_TIERS[options.quality] ? options.quality : 'high';
  const qualityRef = { value: quality };
  const qualityListeners = new Set();

  const getTier = () => FX_QUALITY_TIERS[qualityRef.value] || FX_QUALITY_TIERS.high;

  function setQuality(next) {
    if (!FX_QUALITY_TIERS[next] || next === qualityRef.value) return qualityRef.value;
    qualityRef.value = next;
    qualityListeners.forEach((fn) => {
      try { fn(next, getTier()); } catch (_) { /* ignore */ }
    });
    return next;
  }

  function onQualityChange(fn) {
    if (typeof fn !== 'function') return () => {};
    qualityListeners.add(fn);
    return () => qualityListeners.delete(fn);
  }

  // ---- prefers-reduced-motion ----
  let reducesMotion = false;
  let mql = null;
  const motionListeners = new Set();
  const supportsMql = typeof window !== 'undefined' && typeof window.matchMedia === 'function';

  function _applyMotionFlag(next) {
    if (next === reducesMotion) return;
    reducesMotion = next;
    motionListeners.forEach((fn) => {
      try { fn(next); } catch (_) { /* ignore */ }
    });
  }
  if (supportsMql) {
    try {
      mql = window.matchMedia('(prefers-reduced-motion: reduce)');
      reducesMotion = !!mql.matches;
      const onChange = (e) => _applyMotionFlag(!!e.matches);
      if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onChange);
      else if (typeof mql.addListener === 'function') mql.addListener(onChange);
    } catch (_) { mql = null; }
  }

  function onReducedMotionChange(fn) {
    if (typeof fn !== 'function') return () => {};
    motionListeners.add(fn);
    return () => motionListeners.delete(fn);
  }

  /**
   * 计算实际时长：画质缩放 → 减少动效（归零）。
   * 归零只影响「时长」，onStart/onEnd 依旧会各执行一次，因此状态不会丢。
   */
  function effectiveDuration(baseMs) {
    const tier = getTier();
    if (tier.level === 0) return 0;
    const d = Math.max(0, Number(baseMs) || 0) * tier.durationScale;
    return reducesMotion ? 0 : Math.round(d);
  }

  /**
   * 播放一个表现层片段。
   * @param {object} spec { type, duration, meta, onStart, onEnd, onCancel }
   */
  function play(spec = {}) {
    const type = spec.type || 'fx';
    const tier = getTier();
    const item = {
      type,
      duration: effectiveDuration(spec.duration ?? 520),
      meta: spec.meta || null,
      onStart: spec.onStart || null,
      onEnd: spec.onEnd || null,
      onCancel: spec.onCancel || null,
    };
    // 事件先发出（订阅者与队列解耦，订阅者可自行裁剪）
    bus.emit(type, { type, meta: item.meta, tier, reducedMotion: reducesMotion });
    if (tier.level === 0 && !spec.force) {
      // 关闭画质：不发队列，仅同步回调一次，保证宿主状态机不被卡住
      try { if (item.onStart) item.onStart(item); } catch (_) { /* ignore */ }
      try { if (item.onEnd) item.onEnd(item); } catch (_) { /* ignore */ }
      return null;
    }
    return queue.push(item);
  }

  /** 订阅：命中 / 开火 / 爆闪 / 任意 */
  function on(type, handler) { return bus.on(type, handler); }
  function onHit(handler) { return bus.on('hit', handler); }

  function interrupt(reason) { return queue.interrupt(reason); }
  function replay(opts) {
    bus.emit('replay', { tier: getTier() });
    return queue.replay(opts);
  }

  function dispose() {
    qualityListeners.clear();
    motionListeners.clear();
    bus.clear();
    queue.dispose();
    mql = null;
  }

  return {
    queue,
    bus,
    get quality() { return qualityRef.value; },
    get tier() { return getTier(); },
    get reducedMotion() { return reducesMotion; },
    setQuality,
    onQualityChange,
    onReducedMotionChange,
    effectiveDuration,
    play,
    on,
    onHit,
    interrupt,
    replay,
    remainingMs: () => queue.remainingMs(),
    dispose,
    // 只读常量导出，方便宿主做 UI 档位选择器
    TIERS: FX_QUALITY_ORDER,
  };
}

export default useBattleFeedback;
