// ============================================================
// ac-remote-link/src/notify.ts —— 远程原生通知载荷构造（cr-2148）
//
// 核心端把「值得唤回手机用户」的关键帧折成轻量 remote/notify 载荷
// （{title, body, tag, conversationId?, kind}），由 RemoteSession 在原生侧
// 直出系统通知——不依赖 WebView 是否存活（后台被系统冻结也能弹）。
//
// 覆盖三个触发点（与原前端 notifyBridge 触发语义对齐，但由核心端统一下发）：
//   · Agent 私信到达（router/message-received）
//   · 独立会话 / 直答 run 收束（run/settled, finish=completed）
//   · 交互卡开启（durable-interaction/opened）
//
// 不通知的：群消息（g-）、自会话（a~a）、Agent⇄Agent 对桶（不含 user）——
// 避免后台噪音。tag 与前端 dialogId 同构（pair:… / single:…），原生
// NotificationPresenter 同 tag 10min 去重即可挡住壳桥 + 核心端双路径重复。
// ============================================================

export interface RemoteNotify {
  title: string;
  body: string;
  tag: string;
  conversationId?: string;
  kind: 'message' | 'run-settled' | 'interaction';
}

export interface ProjectedNotifyFrame {
  type?: unknown;
  data?: { args?: unknown } | null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** 会话键是否面向用户（单桶 uuid / 含 user 的对桶；排除群与自会话/Agent 对桶） */
export function isUserFacingConversation(conversationId: string | undefined): boolean {
  const conv = conversationId ?? '';
  if (conv === '') return false;
  if (conv.startsWith('g-')) return false;
  if (conv.includes('~')) {
    const parts = conv.split('~');
    if (parts.length === 2) {
      if (parts[0] === parts[1]) return false; // 自会话
      return parts[0] === 'user' || parts[1] === 'user';
    }
    return false;
  }
  return true; // uuid single 桶
}

/** 与前端 dialogId 同构的 tag（通知去重键） */
export function notifyTagOf(agent: string, conversationId: string): string {
  if (conversationId.includes('~')) {
    const partner = conversationId.split('~').find((p) => p !== 'user') ?? agent;
    return `pair:${['user', partner].sort().join('|')}`;
  }
  if (conversationId.startsWith('g-')) return `group:${conversationId}`;
  return `single:${conversationId}`;
}

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * 旁带帧投影（post-office/frame-projected 的 frame）→ 通知载荷。
 * 仅处理私信与 run 收束；不匹配 / 不该打扰返回 null。
 */
export function buildRemoteNotify(frame: ProjectedNotifyFrame | undefined | null): RemoteNotify | null {
  if (!frame || typeof frame.type !== 'string') return null;
  const args = Array.isArray(frame.data?.args) ? frame.data!.args as unknown[] : [];

  if (frame.type === 'router/message-received') {
    const agent = str(args[0]);
    const msg = (args[1] !== null && typeof args[1] === 'object') ? args[1] as Record<string, unknown> : {};
    const conversationId = str(args[2]);
    const content = str(msg.content);
    if (!agent || !content || !isUserFacingConversation(conversationId)) return null;
    return {
      title: agent,
      body: clip(content, 80),
      tag: notifyTagOf(agent, conversationId),
      conversationId,
      kind: 'message',
    };
  }

  if (frame.type === 'run/settled') {
    const p = (args[0] !== null && typeof args[0] === 'object') ? args[0] as Record<string, unknown> : {};
    const agent = str(p.agent);
    const conversationId = str(p.conversationId);
    const finish = str(p.finish);
    if (finish !== 'completed' || !agent || !isUserFacingConversation(conversationId)) return null;
    const text = str(p.text);
    return {
      title: `${agent} · 已完成`,
      body: clip(text || '（无输出）', 80),
      tag: notifyTagOf(agent, conversationId),
      conversationId,
      kind: 'run-settled',
    };
  }

  return null;
}

/** 交互卡开启（durable-interaction/opened 记录）→ 通知载荷 */
export function buildInteractionNotify(record: unknown): RemoteNotify | null {
  if (record === null || typeof record !== 'object') return null;
  const r = record as Record<string, unknown>;
  const id = str(r.id);
  const conv = str(r.conversationId) || str(r.key);
  if (!id) return null;
  let body = '有一个待处理的交互';
  const questions = Array.isArray(r.questions)
    ? r.questions
    : (r.payload !== null && typeof r.payload === 'object'
      ? ((r.payload as { questions?: unknown }).questions)
      : undefined);
  if (Array.isArray(questions) && questions.length > 0) {
    const q0 = questions[0];
    if (q0 !== null && typeof q0 === 'object') {
      const q = str((q0 as { question?: unknown }).question);
      if (q) body = clip(q, 80);
    }
  }
  return {
    title: '需要你的确认',
    body,
    tag: `interaction:${id}`,
    ...(conv ? { conversationId: conv } : {}),
    kind: 'interaction',
  };
}
