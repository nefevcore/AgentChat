// ============================================================
// client/viewportController.ts —— 会话流视口控制器
//
// 「用户正在看哪里」是视口的主状态，scrollTop 是它 × 布局的派生量。本模块是
// scrollTop 的唯一写者；其它 actor 只表达意图。两态（isUserScrolledUp =
// reading）：
//   · reading：锚 = (条目元素, 内容坐标)，常驻。进入 reading 即捕获首个可见
//     条目并盯住条目容器：锚点上方任何净高度变化（前插落地、content-visibility
//     占位翻转、图片加载）都按锚点内容坐标之差在 RO 回调里校正（布局后、绘制
//     前，校正不可见）。外部滚动时先按旧锚结算、再把锚贴回滚后的首个可见条目
//     （同级遍历，步数 = 本次跨过的条目数）：结算在前，重捕才不会把滚动触发的
//     占位翻转吞掉；贴回视口顶，视口内的增长（用户展开工具卡）Δ=0 不校正——
//     首个可见条目不动、下方下移，与原生滚动锚定同语义。换锚另有三处：
//     holdAcross（每批重持）/ reveal（显式定位）/ 锚离场（重挂换身）。
//   · following：锚 = 底部哨兵。内容增长 → scrollTop ← 最大值；缓动（glide）/
//     瞬达（snap）只是向派生目标的过渡，由帧调度器 scroll 阶段逐拍驱动。
// 几何判据，不按 scroll 事件来源分类：
//   · reading 的校正口径 = 锚点**内容坐标**（anchorTop + scrollTop）之差：用户
//     滚动只动视口、不动内容坐标，天然排除；只有锚点上方的内容变化才改变内容
//     坐标。按视口偏移 + 滚动增量平移目标要在滚动事件里区分「用户增量 / 程序
//     回声」，同帧内用户滚动与程序写合并成一个 scroll 事件时按值对账会把用户
//     增量当回声吞掉，下一次校正就把用户刚滚的那段吃回去（逐帧停顿）。
//   · following 只记一个值：最近一次写入的 scrollTop（lastWritten）。scroll
//     事件值 ≈ lastWritten = 自身回声；否则是外部滚动——落在底部 ε 内（含内容
//     收缩后的浏览器钳制：钳制恰落新最大值）= 跟随；低于 lastWritten 且不在
//     底部 = 用户上翻 → reading。不需要跟踪 scrollHeight 做「塌缩豁免」。
// 观察窗只盯条目容器本身：任何净高度变化都经容器尺寸可见（真机：自由上滚时
// 离视口顶 1.2k～1.5k px 的占位项翻成真实高度，容器 overflow-anchor: none
// 且无锚校正 ⇒ 每格滚轮跳 109 px；常驻锚后逐帧零跳变）。锚前的同级条目
// 不逐个观察（每批重观察全部兄弟是 O(n²) observe）；代价是同帧等量一涨一
// 缩的净零变化不可见，概率可忽略。不设静默收窗：reading 期间保护持续。
// 锚缺席（空列表 / 容器隐藏——无可见条目）回落 scrollHeight 差值：此刻没有更好
// 的口径，差值是唯一可得的位置信息；单次校正，不开窗。
// 不用浏览器原生滚动锚定（overflow-anchor）：对 content-visibility 状态变化滞后
// 一帧；与跟随引擎打架；scrollTop=0 时被抑制（续拉落地恰在顶）。
// ============================================================

import { nextTick, onScopeDispose, ref, watch, type Ref } from 'vue';
import { retainLoop, scheduleFrame } from './frameScheduler.ts';

/** 距底阈值（px）：少于该值视为「在底部」，自动跟随驻留/恢复。
 *  240 而非直觉小值：流式期底部内容持续生长，用户贴底附近停留时距底被增量
 *  不断推远——阈值过小则用户「滚回底部附近」永远追不上生长速度，自动跟随恢复
 *  不了；3× 放宽让常规增量下滚回即恢复。 */
const BOTTOM_EPS = 240;
/** 顶部阈值（px）：外部滚动使 scrollTop 不超过它即回调 onTopThreshold。
 *  视图侧的首屏收口补判（useConversationHistory）用同一阈值——两条触发路径
 *  对「视口停在顶部」须同口径。 */
export const TOP_THRESHOLD = 50;
/** 缓动时间常数（ms）：指数追赶的速度衰减；~3τ（240ms）追平 95% */
const GLIDE_TAU = 80;
/** 缓动兜底超时（ms）：目标持续增长等极端情况下强制收尾贴底 */
const GLIDE_TIMEOUT = 800;
/** 发送瞬达窗口（ms）：scrollToBottom('snap') 后这段时间内的内容增长（本地
 *  气泡 flush 上屏 / 群回显往返）一律直接贴底、不切缓动——「发送」是「我要看
 *  最新」的显式意图（上翻阅读态亦立即回底），与阅读流式回复时整卡缓动揭示
 *  （防丢失阅读位置）是两种语境；窗口后回到常规分流。取值覆盖一次群回显
 *  往返（与 GLIDE_TIMEOUT 同量级）。 */
const SNAP_WINDOW = 800;
/** 跟随引擎静默退出（ms）：流式停歇且已贴底后，空转片刻即停机（省电） */
const FOLLOW_IDLE_MS = 1200;
/** 外部滚动的容差（px）：忽略 1px 级触控板/亚像素噪声 */
const USER_DELTA_EPS = 2;
/** 贴底直接吸收的单帧增量上限（px）：低于此值按流式增量直接同步（每帧
 *  几像素～两行内，视口读作连续流）；超过则视为整卡上屏（新消息/工具卡
 *  的最小高度也远超两行文本），转 rAF 缓动揭示——贴底态瞬跳整卡高度是
 *  与发送/回到底部不一致的可见跳变。 */
const SNAP_ABSORB_MAX = 48;
/** 跟随活动窗（ms）：距最近一次 signal 变化不超过此值 = 引擎处于「连续
 *  跟随流」中（流式输出/步进上屏），此间的增长一律直接贴底、不切缓动——
 *  卡片级增量的缓动揭示只给冷启动段（引擎静默停机后新 signal 拉起：
 *  切会话后首卡/停歇后再来一卡），那里的瞬跳才是可见跳变；活动流内的
 *  整卡上屏本就是「内容在连续生长」的一部分（矮卡连续上屏被
 *  缓动反复吞掉、视口迟迟不贴底的根因）。 */
const FOLLOW_ACTIVE_WINDOW = 400;

/** 远距直达阈值：距底超过 max(1200px, 4×视口高)（如切换会话/首载历史）
 *  时直接贴底不缓动——超远距离的"扫屏式滑过"不可读且易晕，瞬达才是
 *  上下文切换的预期语义；常规距离（发送/回到底部/流式追赶）仍平滑缓动 */
function snapDistance(el: HTMLElement): number {
  return Math.max(1200, el.clientHeight * 4);
}

/** scrollToBottom 模式：auto = 切会话/首载（远距瞬达、常规缓动）；
 *  glide = 回到底部按钮（强制缓动——滑过去有方位感）；snap = 用户发送
 *  （立即贴底 + SNAP_WINDOW 内增长持续瞬达） */
export type ScrollMode = 'auto' | 'glide' | 'snap';

export interface ViewportControllerOptions {
  /** 消息滚动容器 ref */
  container: Ref<HTMLElement | undefined>;
  /** 外部滚动到顶部阈值时回调（调用方按 direct/group 触发历史加载） */
  onTopThreshold: () => void;
  /** 数据变化信号：[渲染条目数, 流式尾部长度]，变化时若非用户上翻则自动滚底。
   *  首项 = TranscriptList items 数（turn/event/inject 条目粒度），而非原始
   *  消息数：工具卡/思考栏等 step 行是挂进既有轮次渲染的——消息数不变、
   *  流式尾长也不变（非流式行无正文），原始消息数对「新增矮卡」零响应
   *  （折叠思考栏上屏不滚底的根因之一）。 */
  signal: () => unknown;
}

export interface ViewportController {
  /** reading 态（用户上翻阅读中）：悬浮「回到底部」按钮、暂停自动跟随 */
  isUserScrolledUp: Readonly<Ref<boolean>>;
  /** 转到 following：恢复自动跟随。auto：距底超远时直接贴底（超远距离的
   *  「扫屏式滑过」不可读，瞬达才是上下文切换的预期语义），常规距离平滑
   *  缓动；glide：强制缓动（用户点了按钮，快速滑过去比瞬移更有方位感）；
   *  snap：不论距离立即贴底 + 开启瞬达窗口。 */
  scrollToBottom(mode?: ScrollMode): void;
  /** 会话切换时重置闭包状态：跨会话残留的写入基线会把新会话首帧误判，
   *  残留的 reading 态会让不足一屏（scroll 事件不派发）的新会话卡在「上翻」
   *  态——流式不自动滚底 + 悬浮「回到底部」按钮。 */
  reset(): void;
  /** 容器 scroll 事件：外部滚动的方向 / 回底判定 + 顶部阈值回调 */
  onScroll(): void;
  /** 跨一次 DOM 变更保持视口位。reading：调用即重捕首个可见条目为锚，change
   *  落地并等 DOM 更新（nextTick）后按锚点校正，之后作为常驻锚继续保护；change
   *  返回 false = 无内容落地，只换回常驻锚；持锚期间转 following / reveal / reset
   *  → 不校正；change 抛错 → 换回常驻锚后原样抛。following：落地后贴底（视口
   *  静止）。 */
  holdAcross(change: () => Promise<boolean | void> | boolean | void): Promise<void>;
  /** 放弃在持锚与观察窗（幂等）：reading 态下不再校正，直到下一次持锚 / 转 reading */
  release(): void;
  /** 显式定位：以 key 条目为锚转到 reading。viewportOffset 给定 = 条目顶边应
   *  停在的视口偏移（泊位复位：scrollTop ← 条目内容坐标 − 偏移，内容上方的
   *  变化不影响落点）；缺省 = 条目居中入屏。条目缺席返回 false。 */
  reveal(key: string, viewportOffset?: number): boolean;
}

/** 一次持锚的全部状态；pin 对象身份 = 持锚凭证（释放 / 被新持锚取代即失效） */
interface Pin {
  /** null = 锚缺席，回落 scrollHeight 差值 */
  anchor: { el: HTMLElement; contentOffset: number } | null;
  /** 回落口径的基线：持锚时刻的位置与高度 */
  fallbackTop: number;
  fallbackHeight: number;
  /** 上次持锚 / 校正后的 scrollTop：视口离开它 = 用户在滚动 → 未到达的钳制目标作废 */
  scrollAtPin: number;
  /** 观察窗（盯条目容器；null = 无 ResizeObserver / 锚无容器） */
  ro: ResizeObserver | null;
  /** 显式定位（泊位复位）的锚：用户一旦外部滚动即换成常驻锚（按滚后的首个
   *  可见条目重捕）——复位落点只保护到用户接管为止，之后的保护以用户的位置
   *  为准（前插锚不设此项：每批重持） */
  releaseOnScroll: boolean;
  /** 未能到达的目标 scrollTop：校正写入被最大滚动值钳制（复位 / 前插落地时
   *  锚点下方条目仍是 content-visibility 占位，可滚距离暂短），容器再长高时补写 */
  pending?: number;
}

export function useViewportController(opts: ViewportControllerOptions): ViewportController {
  const isUserScrolledUp = ref(false);

  // ── scrollTop 唯一写者 ──
  /** 视口最近一次已知位置（回读实际值——浏览器可能按最大滚动值钳制）：每次
   *  写入与每次外部滚动后更新；NaN = 无基线（会话切换后首帧）。following 态
   *  据此区分自身回声与外部滚动，并作为下一次外部滚动的方向基线。 */
  let lastWritten = NaN;
  function write(y: number): number {
    const el = opts.container.value;
    if (!el) return NaN;
    el.scrollTop = y;
    lastWritten = el.scrollTop;
    return lastWritten;
  }

  /** 转 reading：挂起常驻锚（已有持锚——前插 / 复位进行中——不取代） */
  function toReading(): void {
    isUserScrolledUp.value = true;
    if (pin === null) startReadingPin();
  }
  /** 进入 following 的位置就是写入基线——否则引擎首拍会把它当成用户上翻 */
  function toFollowing(): void {
    releasePin();
    isUserScrolledUp.value = false;
    const el = opts.container.value;
    lastWritten = el ? el.scrollTop : NaN;
  }

  // ── reading：锚 ──
  let pin: Pin | null = null;

  function contentOffset(el: HTMLElement, box: HTMLElement): number {
    return el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  }

  function releasePin(): void {
    const p = pin;
    pin = null;
    if (!p) return;
    p.ro?.disconnect();
  }

  /** 放弃在持锚后 reading 态下换回常驻锚（续拉落空 / 抛错 / 复位锚被用户接管 /
   *  锚离场）：保护不因一次持锚结束而中断 */
  function releaseToReading(): void {
    releasePin();
    if (isUserScrolledUp.value) startReadingPin();
  }

  /** 以 el 为锚持锚（取代在持锚；el 缺席 = 锚缺席，回落高度差） */
  function pinTo(el: HTMLElement | null, box: HTMLElement, releaseOnScroll = false): Pin {
    releasePin();
    const p: Pin = { anchor: null, fallbackTop: box.scrollTop, fallbackHeight: box.scrollHeight, scrollAtPin: box.scrollTop, ro: null, releaseOnScroll };
    if (el !== null) p.anchor = { el, contentOffset: contentOffset(el, box) };
    pin = p;
    return p;
  }

  /** 捕获首个可见条目为锚；容器缺席 → null（无事可校正） */
  function startPin(): Pin | null {
    const box = opts.container.value;
    return box ? pinTo(firstVisibleItem(box), box) : null;
  }

  /** 锚点位移校正（内容坐标之差；< 1px 视为静止）。返回 false = 锚离场
   *  （已换成新的常驻锚，本次不校正）。 */
  function settle(): boolean {
    const p = pin;
    const box = opts.container.value;
    if (!p || !box) return false;
    if (p.anchor === null) {
      const d = box.scrollHeight - p.fallbackHeight;
      if (Math.abs(d) >= 1) {
        write(p.fallbackTop + d);
        p.fallbackTop += d;
        p.fallbackHeight = box.scrollHeight;
      }
      return true;
    }
    const { el } = p.anchor;
    if (!el.isConnected) { releaseToReading(); return false; } // 重挂换身：换锚继续
    // 视口离开了持锚 / 校正位（用户滚动——内容坐标口径下用户滚动不改锚的
    // 内容坐标，这里才看得见）：未到达的钳制目标作废，绝不把视口拉回
    if (p.pending !== undefined && Math.abs(box.scrollTop - p.scrollAtPin) >= 1) p.pending = undefined;
    const now = contentOffset(el, box);
    const d = now - p.anchor.contentOffset;
    if (Math.abs(d) < 1 && p.pending === undefined) return true;
    if (Math.abs(d) >= 1) p.anchor.contentOffset = now;
    const want = (p.pending ?? box.scrollTop) + d;
    // 目标仍超出可滚距离且已停在最大值：无可写（等容器再长高）
    if (want > box.scrollHeight - box.clientHeight && box.scrollTop >= box.scrollHeight - box.clientHeight - 1) return true;
    const actual = write(want);
    p.scrollAtPin = actual;
    p.pending = Math.abs(actual - want) >= 1 ? want : undefined;
    return true;
  }

  /** 外部滚动后把锚贴回视口顶：先按旧锚结算（此刻的强制布局若落下了上一帧预
   *  绘制标记的占位翻转，旧锚的内容坐标差就是它），再以滚后的首个可见条目为新
   *  锚——结算在前，重捕不吞翻转。复位锚（releaseOnScroll）到此即换成常驻锚 */
  function reanchor(): void {
    const p = pin;
    const box = opts.container.value;
    if (p === null || !box) return;
    if (p.anchor === null || p.releaseOnScroll) { releaseToReading(); return; }
    if (!settle()) return; // 锚离场：已换锚
    const el = firstVisibleFrom(p.anchor.el, box);
    if (el === null) { releasePin(); return; }
    if (el !== p.anchor.el) {
      p.anchor = { el, contentOffset: contentOffset(el, box) };
      p.scrollAtPin = box.scrollTop;
      p.pending = undefined;
    }
  }

  /** reading 常驻锚：首个可见条目 + 观察窗；无可见条目（空列表 / 容器隐藏）
   *  无事可保护 */
  function startReadingPin(): void {
    const p = startPin();
    if (p === null || p.anchor === null) { releasePin(); return; }
    openWindow(p);
  }

  /** 观察窗：盯条目容器本身（锚前同级不逐个观察——见文件头），尺寸变化即按
   *  锚点内容坐标再校正；无 ResizeObserver（jsdom）即只校正一次 */
  function openWindow(p: Pin): void {
    if (pin !== p || p.anchor === null || typeof ResizeObserver === 'undefined') return;
    const content = p.anchor.el.parentElement;
    if (content === null) return;
    const observer = new ResizeObserver(() => { if (pin === p) settle(); });
    p.ro = observer;
    observer.observe(content);
  }

  function settleAndWindow(p: Pin): void {
    if (!settle()) return;
    if (p.anchor === null) { releasePin(); return; } // 回落口径：单次校正即完
    openWindow(p);
  }

  async function holdAcross(change: () => Promise<boolean | void> | boolean | void): Promise<void> {
    const following = !isUserScrolledUp.value;
    const p = following ? null : startPin();
    try {
      const landed = await change();
      if (!following && landed === false) { if (pin === p) releaseToReading(); return; }
      await nextTick();
      if (following) {
        if (isUserScrolledUp.value) return; // 期间转为阅读：不贴底
        const el = opts.container.value;
        if (el) write(el.scrollHeight - el.clientHeight);
        return;
      }
      if (p === null || pin !== p) return;
      settleAndWindow(p);
    } catch (err) {
      if (p !== null && pin === p) releaseToReading();
      throw err;
    }
  }

  function reveal(key: string, viewportOffset?: number): boolean {
    const el = opts.container.value;
    if (!el) return false;
    const target = el.querySelector<HTMLElement>(`[data-item-key="${CSS.escape(key)}"]`);
    if (!target) return false;
    releasePin();
    isUserScrolledUp.value = true; // 常驻锚在定位之后再挂（锚 = 定位后的首个可见）
    if (viewportOffset === undefined) {
      target.scrollIntoView({ block: 'center' });
      lastWritten = el.scrollTop;
      startReadingPin();
      return true;
    }
    const p = pinTo(target, el, true);
    const want = contentOffset(target, el) - viewportOffset;
    const actual = write(want);
    p.scrollAtPin = actual;
    if (Math.abs(actual - want) >= 1) p.pending = want; // 锚点下方仍是占位：可滚距离暂短
    // 复位后开观察窗：切回复位的全量挂载 / 重挂让锚点上方的占位项逐个
    // 展开 / 收缩（状态变化比布局晚一帧），须持续吸收到沉降
    settleAndWindow(p);
    return true;
  }

  // ── following：帧引擎（由调度器 scroll 阶段驱动——全前端单 rAF 链；
  //    gliding = 指数缓动追赶，false = 贴底吸附）──
  /** 本引擎在调度器 scroll 阶段是否已登记下一拍 */
  let followQueued = false;
  /** 持帧释放函数（非 null = 引擎活跃） */
  let releaseLoop: (() => void) | null = null;
  let gliding = false;
  let glideT0 = 0;
  let glideY = 0;
  let glideT = 0;
  let lastActivity = 0;
  /** 最近一次 signal 变化时刻（跟随活动窗判据——见 FOLLOW_ACTIVE_WINDOW） */
  let lastSignalAt = 0;
  /** 发送瞬达窗口截止（performance.now()；0 = 无窗口）——见 SNAP_WINDOW */
  let snapUntil = 0;
  let scrollScheduled = false;

  /** 引擎停机：撤下一拍登记 + 释放持帧（退出调度循环） */
  function stopFollow() {
    followQueued = false;
    if (releaseLoop) {
      releaseLoop();
      releaseLoop = null;
    }
    gliding = false;
  }

  /** 登记下一拍到调度器 scroll 阶段（同帧合并：已登记则不重复） */
  function queueFollowTick() {
    if (followQueued) return;
    followQueued = true;
    scheduleFrame('scroll', tick);
  }

  /** 引擎心跳（每帧一次）：
   *  ① 用户上滚察觉：scrollTop 低于最近写入值且未贴着最大滚动值 → 用户在向上
   *     滚 → 立即转 reading 并停机让位（帧粒度秒退，不等 scroll 事件回主线程，
   *     绝不与用户争抢滚动条；「恰在最大值」排除内容收缩导致的浏览器钳制）；
   *  ② 缓动段：向实时底部指数逼近（目标随流式增长持续更新，速度随距离衰减
   *     → 末端平滑收敛，全程无跳变）；用户向下滚时从用户位置续接；
   *  ③ 贴底段：跟随活动窗内或发送瞬达窗口内增长一律直接贴底，不切缓动；冷
   *     启动段按增量分流——流式小增量直接吸收（视口读作连续流），卡片级增量
   *     切入缓动段平滑揭示；
   *  ④ 静默退出：流式停歇且已贴底 → 空转 FOLLOW_IDLE_MS 后停机。 */
  function tick() {
    followQueued = false; // 本拍已消费
    const el = opts.container.value;
    if (!el) { stopFollow(); return; }

    // 容器隐藏（display:none：scrollHeight/clientHeight 归零）：不写
    // scrollTop（避免位置被清零），停机等重新可见
    if (!el.clientHeight && !el.scrollHeight) { stopFollow(); return; }

    const now = performance.now();
    const cur = el.scrollTop;
    const target = el.scrollHeight - el.clientHeight;

    // 用户上滚察觉（低于最近写入值超容差，且并非贴最大值的收缩钳制）
    if (cur < lastWritten - USER_DELTA_EPS && cur < target - USER_DELTA_EPS) {
      toReading();
      snapUntil = 0; // 用户上滚即撤销发送瞬达（让位优先）
      stopFollow();
      return;
    }
    if (isUserScrolledUp.value) { stopFollow(); return; }

    if (now < snapUntil) {
      // 发送瞬达窗口：增长直接贴底；gliding 复位——窗口过期后不得从
      // 陈旧 glideY 续接缓动
      gliding = false;
      write(target);
    } else if (gliding) {
      // 用户向下助力（滚到了缓动起点之下）→ 从用户当前位置续接缓动
      if (cur > glideY + 0.5) glideY = cur;
      const dt = Math.max(1, now - glideT);
      let y = glideY + (target - glideY) * (1 - Math.exp(-dt / GLIDE_TAU));
      if (y > target) y = target;
      glideY = write(y);
      glideT = now;
      if (target - glideY <= 1 || now - glideT0 > GLIDE_TIMEOUT) {
        gliding = false;
        write(target); // 收尾精确贴底
      }
    } else if (cur !== target) {
      // 跟随活动窗内（连续生长流中）一律直接贴底；冷启动段才按增量分流
      if (now - lastSignalAt > FOLLOW_ACTIVE_WINDOW && target - cur > SNAP_ABSORB_MAX) {
        // 整卡上屏：切入缓动段平滑揭示（本帧只切入，缓动写入自下帧起）
        gliding = true;
        glideT0 = now;
        glideY = cur;
        glideT = now;
      } else {
        // 流式增量（折叠线以下生长）：直接同步吸收，视口读作连续流
        write(target);
      }
    }

    // 距底容差 1px：scrollHeight / clientHeight 取整而真实最大滚动值按设备像素
    // 网格钳制（非整数 DPR 下差 0.5～1px 不可达），按 0.5 判永不满足 → 每帧空写
    if (!gliding && target - el.scrollTop <= 1 && now - lastActivity > FOLLOW_IDLE_MS) {
      stopFollow(); // 贴底且静默 → 停机（下次 signal 变化会重新拉起）
      return;
    }
    queueFollowTick();
  }

  /** 确保跟随循环在跑：不在跑则按当前距底距离选模式拉起（距底远 → 缓动
   *  追赶；已贴底 → 直接吸附吸收增量） */
  function ensureFollow() {
    if (releaseLoop) return; // 引擎已在跑
    const el = opts.container.value;
    if (!el) return;
    const now = performance.now();
    const dist = el.scrollHeight - el.clientHeight - el.scrollTop;
    gliding = dist > SNAP_ABSORB_MAX; // 与贴底段同一分流阈值：小增量直接吸收，整卡缓动
    glideT0 = now;
    glideY = el.scrollTop;
    glideT = now;
    lastWritten = el.scrollTop; // 起点即基线（停机期间可能发生过钳制）
    // 持帧（引擎活跃期间调度循环不停）+ 登记首拍
    releaseLoop = retainLoop();
    queueFollowTick();
  }

  /** 滚动到底部：转到 following（ScrollMode 三模式，见类型注释）。 */
  function scrollToBottom(mode: ScrollMode = 'auto') {
    toFollowing();
    stopFollow();
    const el = opts.container.value;
    if (!el) return;
    const now = performance.now();
    const dist = el.scrollHeight - el.clientHeight - el.scrollTop;
    snapUntil = mode === 'snap' ? now + SNAP_WINDOW : 0;
    if (mode === 'snap' || (mode === 'auto' && dist > snapDistance(el))) {
      gliding = false;
      write(el.scrollHeight - el.clientHeight); // 瞬达贴底
    } else {
      gliding = true;
      glideT0 = now;
      glideY = el.scrollTop;
      glideT = now;
    }
    lastActivity = now;
    if (releaseLoop === null) releaseLoop = retainLoop(); // 已被 ensureFollow 持帧则复用
    queueFollowTick();
  }

  function reset() {
    toFollowing();
    stopFollow();
    snapUntil = 0;
    lastWritten = NaN;
  }

  /** 外部滚动：scroll 事件值 ≈ 最近写入值 = 自身回声，不参与判定（布尔标记
   *  不可靠：事件到达时同步标记早已复位，按值才可靠）。回底只认两处——
   *  scrollToBottom 显式转 following、外部滚动落到底部阈值内；reading 态下
   *  原位校正的回声恰可落在底部阈值内（用户上翻不足 240px 时），据回声恢复
   *  驻留会让下一批补挂贴底把用户刚滚开的距离吞回底部（逐帧「滚开→弹回」）。 */
  function onScroll() {
    const el = opts.container.value;
    if (!el) return;
    if (Math.abs(el.scrollTop - lastWritten) < 0.5) return; // NaN 基线（切换后首帧）不等于回声
    if (pin !== null) reanchor(); // reading：先按旧锚结算，再把锚贴回滚后的首个可见条目
    const cur = el.scrollTop; // reanchor 可能写过校正
    const dist = el.scrollHeight - cur - el.clientHeight;
    // 低于写入基线且不在底部 = 用户上翻 → reading；落到底部阈值内（含内容
    // 收缩后的浏览器钳制——钳制恰落新最大值）= following
    if (cur < lastWritten - USER_DELTA_EPS && dist > USER_DELTA_EPS) {
      toReading();
      snapUntil = 0;
    } else if (dist < BOTTOM_EPS) {
      toFollowing();
    }
    lastWritten = cur; // 外部滚动也记账：连续外部滚动之间才有方向基线
    if (cur <= TOP_THRESHOLD) {
      opts.onTopThreshold();
    }
  }

  /** 自动跟随：按帧合并（同一帧多次流式更新只触发一次），尊重用户上翻 */
  function scheduleAutoScroll() {
    if (scrollScheduled) return;
    scrollScheduled = true;
    scheduleFrame('scroll', () => {
      scrollScheduled = false;
      lastActivity = performance.now();
      lastSignalAt = lastActivity;
      if (!isUserScrolledUp.value) ensureFollow();
    });
  }

  watch(() => opts.signal(), () => scheduleAutoScroll());
  // 作用域销毁（组件卸载）：停掉跟随循环（rAF 不触达已卸载容器）+ 收锚
  onScopeDispose(() => { stopFollow(); releasePin(); });

  return {
    isUserScrolledUp,
    scrollToBottom,
    reset,
    onScroll,
    holdAcross,
    release: releasePin,
    reveal,
  };
}

/** 条目 = 带 data-item-key 的元素；分隔线等无键兄弟在同级遍历中跳过 */
function isItem(el: Element | null): el is HTMLElement {
  return el !== null && el.hasAttribute('data-item-key');
}
function nextItem(el: HTMLElement): HTMLElement | null {
  for (let s = el.nextElementSibling; s !== null; s = s.nextElementSibling) if (isItem(s)) return s;
  return null;
}
function prevItem(el: HTMLElement): HTMLElement | null {
  for (let s = el.previousElementSibling; s !== null; s = s.previousElementSibling) if (isItem(s)) return s;
  return null;
}
/** 首个可见条目（底边越过视口顶；窗口化渲染下可见者必在已挂窗口内） */
function firstVisibleItem(container: HTMLElement): HTMLElement | null {
  const top = container.getBoundingClientRect().top + 1;
  for (const el of Array.from(container.querySelectorAll<HTMLElement>('[data-item-key]'))) {
    if (el.getBoundingClientRect().bottom > top) return el;
  }
  return null;
}
/** 从 hint 出发找首个可见条目（滚动后重捕）：hint 已整体越过视口顶（用户下滚）
 *  向后走，hint 的前一条目仍可见（用户上滚）向前走——步数 = 本次跨过的条目数 */
function firstVisibleFrom(hint: HTMLElement, container: HTMLElement): HTMLElement | null {
  if (!hint.isConnected) return firstVisibleItem(container);
  const top = container.getBoundingClientRect().top + 1;
  let el: HTMLElement | null = hint;
  while (el !== null && el.getBoundingClientRect().bottom <= top) el = nextItem(el);
  if (el === null) return null;
  for (let prev = prevItem(el); prev !== null && prev.getBoundingClientRect().bottom > top; prev = prevItem(el)) el = prev;
  return el;
}
