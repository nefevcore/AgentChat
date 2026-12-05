// ============================================================
// types.ts —— 事件源适配器契约（cr-1607 2026-12-05 任务账 B7）
//
// 设计：docs/design/platform/superagent-tickets-plan.md §四 B7 / §六 B7；
//       inbound-channel-plan.md §3（适配器是数据不是行）/ §4.1（ChannelAdapter 契约）；
//       dispatch-session-contract.md §四（无用户身份的事件源 channel 只给 channelId，如 git）。
//
// 事件源与 IM 的形态差异只有一处：**拉取式**。IM 适配器由平台推送消息（WS /
// webhook），事件源适配器按周期向 provider 要一批事件，provider 同时交出
// 「下一批从哪开始」的不透明游标。游标由适配器落盘（cursor.ts），重启后从
// 断点续拉——已投递事件不重拉（adapter.ts 的「先投递后推进」与行侧 msgId
// 幂等一起把崩溃窗口收敛成「至多重投、不丢」）。
// ============================================================
import type { InboundAttachment } from 'ac-inbound-core';

/**
 * 事件作者类型（与 ac-inbound-core `InboundAuthor` 同词形）。
 * 事件源**恒为无人触发**（架构档 §三）：平台能明确指认人为作者时（code hosting
 * 的 push / PR / issue 事件）才映射 'human'，其余（CI 系统事件 / bot 触发）映射
 * 'bot'——行侧强度 Gate 对 bot 只登记 observed 票、不起判定 run（cr-1601）。
 */
export type EventAuthorType = 'human' | 'bot';

/** 事件作者（平台能指认时给；缺省 = 机器作者） */
export interface EventActor {
  /** 平台侧作者 id（如 GitHub login） */
  id: string;
  name?: string;
  type: EventAuthorType;
}

/**
 * 一条源事件（provider 的输出面 / 适配器的输入面）。
 * 语义留给 provider 与判定者：适配器只做机械映射（mapping.ts），不解 kind / thread。
 */
export interface SourceEvent {
  /**
   * 平台事件唯一 id。落 `InboundMessage.msgId` → 行侧 requestId 与幂等键
   * （`<channel>b-<msgId>`）：同 id 重投不重复判定；也是「游标回退后的重拉」
   * 被吸收的地方。**必须稳定**（同一事件状态恒得同 id）。
   */
  id: string;
  /** 事件时刻（epoch ms） */
  at: number;
  /** 事件类别（'ci.run.failure' / 'push' / 'pr.opened' …——适配器不解析） */
  kind: string;
  /** 正文首行（可选；与 text / url 一起组成入站正文） */
  title?: string;
  /** 正文余下部分（可选） */
  text?: string;
  /** 作者；缺省 = 机器作者（'bot'） */
  actor?: EventActor;
  /**
   * 结构化关联键（PR / issue / 会话 id）→ `InboundMessage.thread`：
   * 同键的后续事件命中已有票即直通续投、不再起判定 run（架构档 G3 / cr-1602）。
   */
  thread?: string;
  /** 事件详情页（URL——正文末尾附一行，判定者 / 回程可引用） */
  url?: string;
  /** 附件（事件源一般不给；形态与 IM 同源，留给未来如构建产物） */
  attachments?: InboundAttachment[];
  /** 原始载荷（审计面；落 `InboundMessage.raw`） */
  raw?: unknown;
}

/** 一次拉取的产物 */
export interface EventBatch {
  /**
   * 本批事件，**按发生序升序**（适配器原样投递，不排序不裁剪——顺序语义归 provider）。
   * 空数组 = 本批无新事件。
   */
  events: SourceEvent[];
  /**
   * 本批之后的游标（不透明字符串）。适配器只在整批投递完成后才推进并落盘；
   * 下一次 poll 原样回传。空串 = 无进展（适配器不推进）。
   */
  cursor: string;
  /** 还有更多（适配器立即续拉，不等下个周期） */
  hasMore?: boolean;
}

/**
 * 事件源 provider（平台协议实现面）：只负责「按游标拉一批」。
 * 机制状态（周期、退避、游标落盘、事件 → 入站映射）在适配器——新平台 = 新 provider，
 * 适配器与 inbound 行零改动（与 ac-im-qqbot 的「适配器是数据不是行」同一原则）。
 */
export interface EventSourceProvider {
  /** provider 身份（游标键：同一游标文件可托多个源；恒定的平台 + 目标标识） */
  readonly id: string;
  /**
   * 拉一批。cursor = null = 该源从未拉过（首启）。
   * 抛错 = 本轮拉取失败（适配器按退避重试，不推进游标）；不抛错即视为成功。
   */
  poll(cursor: string | null): Promise<EventBatch>;
}

/**
 * 游标存储面（落盘形态见 cursor.ts）。
 * 键 = provider id；值 = 上一批的游标字符串。
 */
export interface CursorStore {
  get(key: string): string | undefined;
  set(key: string, cursor: string): void;
  /** 收束面（写穿存储为空实现；嵌入方可借此落盘） */
  flush?(): void;
}
