// ============================================================
// ac-retired-types —— 被删包的共享类型墓碑
//
// A 类行包（ac-singles/ac-group/ac-session 等 24 包）已删除，但 B 类保留包
// （goal/todo/workspace/messaging-tools 等）源码仍以可选能力形态消费这些
// 服务的类型面（运行时由 preview 壳 shims 提供同名实现，主线侧行已不存在）。
// 本文件把被删包的 Context/Events 类型增强声明集中承载——方法面按 B 类源码
// 实际消费面收敛（签名抽取自被删包；完整接口见 git 历史）。
// 纯类型、零运行时：不进 cordis.yml/TREE/workspace 依赖，仅由根 tsconfig
// include 面闭合。
// ============================================================
import type { AgentConfig } from 'ac-agents';
import type { LlmMessage } from 'ac-llm';

// ---- 服务占位（方法面 = B 类消费面） ----

/** Agent 档案目录（ac-agent-store 类型面） */
interface AgentStoreService {
  getAgent(id: string): AgentConfig | undefined;
  saveAgent(config: AgentConfig): void;
  readEntry<T>(agentId: string, key: string): T | undefined;
  saveEntry(agentId: string, key: string, value: unknown): void;
  readDoc(agentId: string, name: string): string | undefined;
  saveDoc(agentId: string, name: string, content: string): void;
}

/** 群服务（ac-group 类型面——GroupConfig 简化形状） */
interface GroupConfig {
  id: string;
  name: string;
  description?: string;
  members: string[];
}

interface GroupService {
  get(groupId: string): GroupConfig | undefined;
  isMember(groupId: string, agentId: string): boolean;
  list(): GroupConfig[];
  listForAgent(agentId: string): GroupConfig[];
  membersWithUser(groupId: string): string[];
  send(groupId: string, from: string, content: string, options?: unknown): Promise<{ triggered: string[]; cooled?: true }>; // storm 档 cooled——收方会话机对本帖只落账不唤醒
}

/** 独立会话管理（ac-singles 类型面） */
interface SinglesService {
  list(): Array<{ id: string; [k: string]: unknown }>;
}

/** 会话历史（ac-session 类型面） */
interface SessionService {
  history(conversationId: string, options?: { viewer?: string }): Promise<LlmMessage[]>;
  append(conversationId: string, agentId: string, message: LlmMessage): Promise<string>;
  recordContext(conversationId: string, agentId: string, meta: Record<string, unknown>): void;
}

/** 子 Agent 多轮会话（ac-subagent 类型面——SubagentInfo 简化形状） */
interface SubagentInfo {
  id: string;
  parentId: string;
  name: string;
  status: string;
  displayStatus: string;
}

interface SubagentsService {
  get(id: string): SubagentInfo | undefined;
  send(id: string, opts: { parentId: string; text: string; mode?: string; conversationId?: string; access?: string }): { delivered: string; info: SubagentInfo; settled?: Promise<unknown> };
}

/** 插件注册中心（ac-plugin-registry 类型面） */
interface PluginRegistryService {
  stage(name: string, owner: string, source: unknown): Promise<unknown>;
}

/** 消息路由（ac-router 类型面——conversation 消费面：send） */
interface RouterService {
  send(agentId: string, inbound: string | LlmMessage, options?: Record<string, unknown>): Promise<import('ac-agent-loop').LoopRunResult>;
}

declare module '@agentchat/cordis' {
  interface Context {
    /** Agent 数据目录服务（ac-agent-store 类型面） */
    agentStore: AgentStoreService;
    /** 群服务（ac-group 类型面） */
    group: GroupService;
    /** 独立会话管理（ac-singles 类型面） */
    singles: SinglesService;
    /** 会话历史服务（ac-session 类型面） */
    session: SessionService;
    /** 子 Agent 服务（ac-subagent 类型面） */
    subagents: SubagentsService;
    /** 插件注册中心（ac-plugin-registry 类型面） */
    pluginRegistry: PluginRegistryService;
    /** 消息路由（ac-router 类型面） */
    router: RouterService;
  }

  interface Events {
    /** 独立会话元数据变更（ac-singles emit）@mode emit @scope host */
    'singles/updated'(record: { id: string; updatedAt?: string; [k: string]: unknown }, action: string): void;
    /** 群删除（ac-group emit——级联清理消费）@mode emit @scope host */
    'group/deleted'(groupId: string, group: { id: string; members: string[] }): void;
    /** 群消息（ac-group emit——usage 弦图消费）@mode emit @scope host */
    'group/message-posted'(payload: { groupId: string; [k: string]: unknown }): void;
    /** 路由入站（ac-router emit）@mode emit @scope run */
    'router/message-received'(agentId: string, message: string): void;
    /** 路由回信（ac-router emit）@mode emit @scope run */
    'router/reply-completed'(agentId: string, message: string): void;
    /** context 注入行落账（ac-session emit）@mode emit @scope run */
    'session/context-injected'(conversationId: string, agentId: string, meta: { source: string; injectionId?: string; label?: string }): void;
  }
}
