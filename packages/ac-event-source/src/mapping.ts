// ============================================================
// mapping.ts —— 事件 → InboundMessage（cr-1607 B7：作者类型映射到强度）
//
// 机械映射，零 IO / 零状态（单测面）。三条语义裁决：
//
// ① 无用户身份：事件源没有「谁发的」——`from.id` 恒为事件源身份（sourceId，
//    如 'git'）。这与 dispatch-session-contract §四 的 channel 词形一致：
//    `<channelId>@<openid>` 的 openid 段就是它，配成与通道 id 同词即得纯
//    `<channelId>`（如 `git`）。白名单 / scope / 判定读面全按这个身份走，
//    行侧零改动（onInbound 已有 isAllowedSender / scope.openid 两条现成通道）。
//
// ② 作者类型 → 强度：`InboundMessage.author`（cr-1601）是行侧强度 Gate 的输入。
//    provider 能指认人为作者时给 actor.type='human'（code hosting 的 push / PR），
//    照常判定；缺省 / 机器作者给 'bot' → 行侧只登记 observed 票、不起判定 run
//    （机器作者不得命令判定——架构档 §三 / I1）。
//
// ③ 未投递语义不新增：msgId = 事件 id（行侧幂等键），thread = 结构化关联键
//    （PR / issue——命中已有票即直通续投，cr-1602），text 由 title/text/url 拼装。
// ============================================================
import type { InboundAuthor, InboundMessage } from 'ac-inbound-core';
import type { SourceEvent } from './types.ts';

/** 映射入参 */
export interface EventMappingOptions {
  /**
   * `InboundMessage.channel` 占位。**行按 cfg.id 归一**（cr-1457）——适配器
   * 拿不到通道 id，缺省用 sourceId 占位，行侧入口会覆写成配置值。
   */
  channel?: string;
  /** 事件源身份 → `from.id`（无用户身份；白名单 / scope / 会话 channel 词均按它） */
  sourceId: string;
  /** `from.name`（判定读面展示用，如 'GitHub Actions（owner/repo）'） */
  sourceName?: string;
}

/**
 * 作者类型映射：缺省 = 机器作者（事件源恒为无人触发）；仅当 provider 明确
 * 指认人为作者时才是 'human'。
 */
export function authorOfEvent(event: SourceEvent): InboundAuthor {
  return event.actor?.type === 'human' ? 'human' : 'bot';
}

/**
 * 入站正文：title（首行）+ text（余下）+ url（一行），空则回落 `[kind]`。
 * 判定者读的是「这件事是什么」——事件载荷（JSON / 日志）不该整段进上下文，
 * provider 负责压成可读正文；这里只做去重与拼装。
 */
export function eventTextOf(event: SourceEvent): string {
  const lines: string[] = [];
  const title = (event.title ?? '').trim();
  const body = (event.text ?? '').trim();
  if (title !== '') lines.push(title);
  if (body !== '' && body !== title) lines.push(body);
  const url = (event.url ?? '').trim();
  if (url !== '' && !lines.some((line) => line.includes(url))) lines.push(url);
  if (lines.length === 0) lines.push('[' + (event.kind !== '' ? event.kind : '事件') + ']');
  return lines.join('\n');
}

/** 一条源事件 → 一条入站消息（行侧入站处理序的第一段） */
export function toInboundMessage(event: SourceEvent, opts: EventMappingOptions): InboundMessage {
  const sourceId = opts.sourceId;
  if (typeof sourceId !== 'string' || sourceId === '') {
    throw new Error('事件源身份（sourceId）必须非空');
  }
  const at = typeof event.at === 'number' && Number.isFinite(event.at) && event.at > 0 ? event.at : Date.now();
  const msgId = typeof event.id === 'string' ? event.id : '';
  if (msgId === '') throw new Error('事件缺少 id（无幂等键，丢弃）');
  return {
    channel: opts.channel ?? sourceId,
    from: { id: sourceId, ...(opts.sourceName !== undefined && opts.sourceName !== '' ? { name: opts.sourceName } : {}) },
    text: eventTextOf(event),
    ...(event.attachments !== undefined && event.attachments.length > 0 ? { attachments: event.attachments } : {}),
    msgId,
    at,
    // 恒显式给作者类型：契约的缺省是「按人」（存量 IM 适配器），事件源不能靠缺省
    author: authorOfEvent(event),
    ...(typeof event.thread === 'string' && event.thread !== '' ? { thread: event.thread } : {}),
    raw: event.raw ?? event,
  };
}
