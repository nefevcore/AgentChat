// ============================================================
// ac-conversation/src/conversation-block.ts —— CONVERSATION 段（cr-881，
// 自 ac-system-prompt 尾档对话信息块整体迁移；群成员表（user 隐式成员首位
// 并入）、自会话对角线标注、群场景不渲染 1v1 对话对象行（M26）。
// 尾档 prepend 收敛式随段注册制退役，次序由 CONVERSATION 具名位（900）
// 承载——先于 DATETIME（910）恒定。
//
// cr-1520 A6（用户裁决）：会话对象只从**会话键**推导，不读 request.sender /
// request.source——「和谁说话」是会话键的事实，「谁触发本轮」是另一维；
// 此前按 sender 渲染让机制信的凑合 sender 污染对话对象行（正是信封分形
// 要分离的两维）。pair 形取 ≠agent 一侧；a~a 对角线标注自会话；uuid /
// group / 裸 id 形走 [当前会话]。
// ============================================================
import type { Context } from '@agentchat/cordis';
import { displayNameOf } from 'ac-agents';
import { parseKey } from 'ac-conv-keys';

/** 群信息简化形状（ctx.group 可选能力解析） */
export interface ConversationGroupInput {
  name: string;
  members: string[];
  description?: string;
}

/** 对话信息块装配输入 */
interface ConversationBlockInput {
  /** 本 Agent id（pair 键形反演对端的锚；缺席 = 无法反演，走 [当前会话]） */
  agentId?: string;
  conversationId?: string;
  labelOf: (id: string) => string;
  group?: ConversationGroupInput | null;
}

function buildConversationBlock(input: ConversationBlockInput): string {
  const lines: string[] = [];
  const key = input.conversationId;
  const shape = key !== undefined && key !== '' ? parseKey(key) : undefined;
  // 对话对象（方向句：`[当前对话对象] 你正在与 <显示名>（<id>）对话`——
  // cr-808 方向句锚定「你」= 本 Agent，对端只剩一个实体）
  if (input.group) {
    // 群场景不渲染 1v1 对象行（M26）：群内逐消息发言人 ≠ 对话对象；
    // 发言人由 <msg> 包装承载，群块给全貌
  } else if (shape?.shape === 'pair' && input.agentId !== undefined
    && (shape.left === input.agentId || shape.right === input.agentId)) {
    const peer = shape.left === input.agentId ? shape.right : shape.left;
    if (peer === input.agentId) {
      // 自会话对角线 a~a：无对端——输入来自机制触发与系统注入
      lines.push(`[当前对话对象] 自会话（${input.agentId}）——没有对端，本会话输入来自机制触发与系统注入`);
    } else {
      lines.push(`[当前对话对象] 你正在与 ${input.labelOf(peer)}（${peer}）对话`);
    }
  } else if (key !== undefined && key !== '') {
    lines.push(`[当前会话] ${key}`);
  }

  const group = input.group;
  if (group) {
    lines.push(`[当前群聊] ${group.name}（${input.conversationId ?? ''}）`);
    // user 是隐式成员（永不入册）：成员表首位并入，展示面与发言面一致
    const members = group.members.includes('user') ? group.members : ['user', ...group.members];
    lines.push(`[群聊成员] ${members.map((m) => {
      const label = input.labelOf(m);
      return label !== m ? `${label} (${m})` : m;
    }).join('、')}`);
    if (group.description) lines.push(`[群聊简介] ${group.description}`);
    // 称呼引导：明示用名字称呼可抵消模型默认拿 id 指代成员的习惯
    lines.push('[群聊称呼] 与成员交流或提及成员时使用其显示名（成员表中的名字），不要用成员 id 指代。');
  }

  return lines.join('\n');
}

/** CONVERSATION 段注册（信封全空 = 子 Agent / loop 直连：无信息可报，不贡献） */
export function registerConversationSection(ctx: Context): void {
  ctx.agentLoop.registerPromptSection({
    name: 'CONVERSATION',
    text: (request) => {
      const convId = request.conversationId;
      // 可选能力：群信息（conversationId 命中群 → 群成员表）
      const groupSvc = ctx.get('group', false) as
        | { get(id: string): ConversationGroupInput | undefined }
        | undefined;
      const groupInfo = groupSvc && convId ? groupSvc.get(convId) : undefined;
      if (convId === undefined && !groupInfo) return '';
      // 显示名单源 = 注册表（name ?? description——ac-agents 导出；回退端点 id）
      const agents = ctx.get('agents');
      const labelOf = agents
        ? (id: string) => displayNameOf(agents.get(id)) ?? id
        : (id: string) => id;
      return buildConversationBlock({
        agentId: request.agent,
        conversationId: convId,
        labelOf,
        group: groupInfo ?? null,
      });
    },
  }, 'ac-conversation');
}