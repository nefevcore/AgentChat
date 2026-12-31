// ============================================================
// ac-todo —— 待办清单（ctx.todos）：跨 run 工作清单 + todo 工具
//
// 定位：多步工作的「当下计划面」——整表全量重写（DSH todo_write 同款
// 语义：每次发送完整清单替换旧表，无逐条增删接口），Agent 随做随更
// （开工标 in_progress、完成即标 completed，不批量补记）。
//
// 状态到达模型的通道 = **消息面**（todo 工具调用与结果的历史行），
// **不改写 system**——清单逐轮变化，system 注入会使 [system+tool
// schema] 前缀每轮失效（KV cache 全 miss）；消息面追加只扩展前缀
// 尾部（system 恒定）。需要状态对齐时模型经
// todo(action="read") 主动读（跨 run 推进同口径——工具描述与 goal
// 轮消息均引导 read，不注入清单快照）。
//
// 状态归属（与 ac-goal 同规约，对齐 ac-memory 键口径）：
//   · 桶键 = conversationId ?? agentId——清单随会话桶走：1v1 对话、
//     群、独立会话（sid）、Agent 自会话（a~a）各一份，互不串扰；
//   · 持久化归 ac-agent-store（ADR-5：entry key 'todo'，单 entry 存
//     该 Agent 全部桶；桶数上限 32 按 updatedAt 淘汰）；
//   · 每表上限 50 条；条目 = { content, status }，status 缺省 pending；条目
//     键名/状态别名在 write 入口归一并以 adjusted 回报（cr-2230，normalizeItem）。
//
// 工具面（repo 惯例：单工具 + action 枚举）：
//   todo(action=write/read) —— write 携带整表（todos 数组，空表 = 清单
//   清空），read 查看当前清单。action 缺省按携带面推定：带 todos =
//   write（程序化直传漏 action 是高频失误——execute 层兜底，
//   schema required 拦不住不走 schema 门的调用）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import type { ToolResult } from 'ac-tools';

/** 待办状态：pending 未开始 / in_progress 进行中 / completed 已完成 / cancelled 已取消（不再相关——区别 completed=做完与删除=无痕消失） */
export type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';

/** 待办条目（顺序即清单序，由模型维护） */
export interface TodoItem {
  content: string;
  status: TodoStatus;
}

/** 会话桶内的待办清单 */
export interface TodoBucket {
  items: TodoItem[];
  updatedAt: string;
}

/** agentStore entry 'todo' 的持久形态（单 entry 存该 Agent 全部桶） */
export interface TodoStore {
  version: 1;
  buckets: Partial<Record<string, TodoBucket>>;
}

/** agentStore entry key（param-case；机制数据归 agent-store 唯一写口） */
const TODO_ENTRY_KEY = 'todo';
/** 桶数上限（按 updatedAt 淘汰最旧） */
const MAX_BUCKETS = 32;
/** 每表条目上限 */
const MAX_ITEMS = 50;
/** content 长度上限 */
const MAX_CONTENT = 1000;

function isTodoStatus(v: unknown): v is TodoStatus {
  return v === 'pending' || v === 'in_progress' || v === 'completed' || v === 'cancelled';
}

// ── 条目别名归一（cr-2230）：业界 todo 工具的条目正文键并不统一——
//    Claude Code / OpenCode / Cursor / Qwen Code 用 content，Gemini CLI 用
//    description，Codex update_plan 用 step，Claude Task 用 subject，通用
//    任务管理器多用 title；状态亦有变体（Copilot SQL 表 done、Claude Task
//    deleted、美式拼写 canceled、连字符/驼峰）。模型按先验写错键名是高频
//    失误，严格拒绝 = 白费一轮往返 + 重推理。先例：Claude Code 执行前修复
//    相近键名（id/task_id→taskId、active_form→activeForm）。这里归一后以
//    adjusted 回报，让模型下一轮自纠；持久形态恒为规范 { content, status }。
/** 正文键别名（规范键优先；首见非空字符串者胜） */
const CONTENT_ALIASES = ['content', 'title', 'description', 'step', 'text', 'subject', 'task'];
/** 状态别名 → 规范值（deleted 在整表替换语义下 ≈ cancelled：留「不再相关」痕迹而非无痕消失） */
const STATUS_ALIASES = new Map<string, TodoStatus>([
  ['done', 'completed'],
  ['deleted', 'cancelled'],
  ['canceled', 'cancelled'],
  ['in-progress', 'in_progress'],
  ['inProgress', 'in_progress'],
]);

/** 单条目归一（字符串条目 = Goose 式纯文本 → content）；别名命中记入 adjusted（`todos[i].title→content`） */
function normalizeItem(raw: unknown, i: number, adjusted: string[]): TodoItem {
  const at = `todos[${i}]`;
  let item: Record<string, unknown>;
  if (typeof raw === 'string') {
    adjusted.push(`${at}: string→content`);
    item = { content: raw };
  } else if (raw === null || typeof raw !== 'object') {
    throw new Error(`${at} 须为 { content, status? } 对象`);
  } else {
    item = raw as Record<string, unknown>;
  }
  let content = '';
  let hit = 'content';
  for (const k of CONTENT_ALIASES) {
    const v = item[k];
    if (typeof v === 'string' && v.trim()) { content = v.trim(); hit = k; break; }
  }
  if (!content) throw new Error(`${at}.content 不能为空`);
  if (hit !== 'content') adjusted.push(`${at}.${hit}→content`);
  if (content.length > MAX_CONTENT) throw new Error(`${at}.content 过长（上限 ${MAX_CONTENT} 字符）`);
  let status: TodoStatus = 'pending';
  if (item.status !== undefined) {
    if (isTodoStatus(item.status)) {
      status = item.status;
    } else {
      const mapped = typeof item.status === 'string' ? STATUS_ALIASES.get(item.status) : undefined;
      if (mapped === undefined) throw new Error(`${at}.status "${String(item.status)}" 非法（pending/in_progress/completed/cancelled 之一）`);
      adjusted.push(`${at}.status ${String(item.status)}→${mapped}`);
      status = mapped;
    }
  }
  return { content, status };
}

/**
 * 盘读投影：entries/todo.json 原始形态 → 会话桶清单。
 * 宿主读面（face-shell todo/get 盘直读）与壳内服务共用同一投影——单源禁漂移。
 * store 缺席/损坏（readEntry 语义）= 空表。
 */
export function todoListOf(store: unknown, conversationId: string): TodoItem[] {
  const buckets = typeof store === 'object' && store !== null
    ? (store as TodoStore).buckets
    : undefined;
  const bucket = typeof buckets === 'object' ? buckets[conversationId] : undefined;
  if (bucket === undefined || typeof bucket !== 'object' || !Array.isArray(bucket.items)) return [];
  return bucket.items.map((t) => ({ ...t }));
}

export class TodosService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'todos');
  }

  // ============================================================
  // 桶读写（agentStore entry 'todo'；读改写全量落盘，原子性由 store 保证）
  // ============================================================

  private loadStore(agentId: string): TodoStore {
    const stored: unknown = this.ctx.agentStore.readEntry<TodoStore>(agentId, TODO_ENTRY_KEY);
    if (typeof stored !== 'object' || stored === null || !('buckets' in stored)
      || typeof (stored as TodoStore).buckets !== 'object') {
      return { version: 1, buckets: {} };
    }
    return stored as TodoStore;
  }

  private saveStore(agentId: string, store: TodoStore): void {
    // 桶淘汰：超上限按 updatedAt 淘汰最旧（防无界增长）
    const keys = Object.keys(store.buckets);
    if (keys.length > MAX_BUCKETS) {
      const sorted = keys.sort((a, b) =>
        (store.buckets[a]?.updatedAt ?? '') < (store.buckets[b]?.updatedAt ?? '') ? -1 : 1);
      for (const k of sorted.slice(0, keys.length - MAX_BUCKETS)) delete store.buckets[k];
    }
    this.ctx.agentStore.saveEntry(agentId, TODO_ENTRY_KEY, store);
  }

  /** 桶键校验（空键拒绝；键为 JSON 字段非文件名，无路径词法约束） */
  private assertKey(agentId: string, key: string): void {
    if (!agentId) throw new Error('缺少 agentId（todo 状态按 Agent × 会话桶归属）');
    if (!key) throw new Error('缺少会话桶键（conversationId ?? agentId）');
  }

  // ============================================================
  // 查询 / 写 API（域规则违反抛错——工具面由 ac-tools 收敛）
  // ============================================================

  /** 当前清单（只读副本；无清单 = 空表）——投影单源 todoListOf */
  list(agentId: string, key: string): TodoItem[] {
    this.assertKey(agentId, key);
    return todoListOf(this.loadStore(agentId), key);
  }

  /**
   * 整表全量重写（DSH todo_write 语义：每次发送完整清单替换旧表）。
   * 校验：数组 ≤ 50 条；content 非空（trim）≤ 1000 字符；status 枚举
   * （缺省 pending）。空数组 = 清单清空。条目键名/状态别名经 normalizeItem
   * 归一，归一动作以 adjusted 回报（canonical 输入 = 空数组）。
   */
  write(agentId: string, key: string, items: unknown): { items: TodoItem[]; adjusted: string[] } {
    this.assertKey(agentId, key);
    if (!Array.isArray(items)) throw new Error('todos 须为数组（整表全量重写；空数组 = 清空清单）');
    if (items.length > MAX_ITEMS) throw new Error(`todos 过长（上限 ${MAX_ITEMS} 条——拆分工作或收口已完成项）`);
    const adjusted: string[] = [];
    const normalized = items.map((raw, i) => normalizeItem(raw, i, adjusted));
    const store = this.loadStore(agentId);
    store.buckets[key] = { items: normalized, updatedAt: new Date().toISOString() };
    this.saveStore(agentId, store);
    return { items: normalized.map((t) => ({ ...t })), adjusted };
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 待办清单服务（ac-todo 提供）：会话桶工作清单 + todo 工具（write 全量重写/read） */
    todos: TodosService;
  }
}

function err(message: string): ToolResult {
  return { ok: false, error: message };
}

export const name = 'ac-todo';

import { widenToolsForGating } from 'ac-agents';

export const inject = ['tools', 'agentStore', 'agentLoop'];

// ── 扩展自述（A1 注册制目录）：ac-web-api 扫 cordis registry 读取本声明——
//    行卸载 = 条目自动消失；运行时零依赖（type-only import）。契约：ac-extension-core。
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'todo',
  label: '待办清单',
  description: '跨 run 工作清单（todo 工具 write 整表全量重写/read 查看；桶键 = conversationId ?? agentId，持久化 agent-store entry；状态经消息面到达模型，不改写 system——KV cache 友好）',
  automatic: true,
};

export function apply(ctx: Context) {
  // 服务直接挂本行 fiber（durable-interaction 形态）：service + 工具注册
  // 同 fiber 归属，摘行整体回收。前端半边 = ac-client-ui-todo 独立 UI 行
  //（前端插件一律 ac-client-ui-* 包——本行纯后端）
  const service = new TodosService(ctx);

  // ---- GUIDELINES_TODO 段（goal/todo 各教各的）；
  //      门控 = todo 在场 ----
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_TODO',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools, request.deferred));
      if (!names.has('todo')) return '';
      return '待办清单：多步工作先写 todo(action="write") 清单，随做随更新状态（开工标 in_progress、完成即标，不批量补记）；跨 run 推进时先 read 对齐当前清单再改；单步/琐碎任务不写 todo，直接做。';
    },
  }, 'ac-todo');

  // infra 标签：任务追踪属会话基础设施
  ctx.tools.register({
    name: 'todo',
    summary: '管理工作清单：write 整表全量重写（替换旧表；空数组 = 清空）、read 查看；条目状态随做随更',
    description:
      '管理工作清单：write 整表全量重写（todos 数组，每次发送完整清单替换旧表；空数组 = 清空；返回计数摘要——查看完整清单用 read）、read 查看。action 缺省按携带面推定：带 todos = write、其余 = read。条目 = { content, status: pending|in_progress|completed|cancelled（缺省 pending；不再相关标 cancelled）}。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['write', 'read'], description: '操作（缺省按携带面推定：带 todos = write、其余 = read）' },
        todos: {
          type: 'array',
          description: '[write] 整表（全量替换；上限 50 条）',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string', description: '待办内容（祈使句，一条一个动作）' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'cancelled'], description: '状态（缺省 pending）' },
            },
            required: ['content'],
          },
        },
      },
      required: [],
    },
    execute(args, call): ToolResult {
      const agentId = call.agentId;
      if (agentId === undefined) return err('缺少执行身份（agentId）——todo 需在 Agent run 内调用');
      const key = call.conversationId ?? agentId;
      // action 缺省推定：带 todos 即 write（语义无歧义），否则 read
      const action = args.action === undefined && args.todos !== undefined ? 'write' : String(args.action ?? 'read');

      // ---- read ----
      if (action === 'read') {
        const items = service.list(agentId, key);
        return { ok: true, output: { count: items.length, todos: items } };
      }

      // ---- write ----（域规则违反由服务抛错，ac-tools 收敛）
      if (action === 'write') {
        if (args.todos === undefined) return err('write 需要 todos 参数（整表数组；空数组 = 清空清单）');
        // write 回显整表 = 纯冗余（模型刚在参数里发来全量）；read 才是读通道。
        // 摘要形（OpenCode 式克制）：计数 + 状态分布，需确认全量时显式 read。
        const { items, adjusted } = service.write(agentId, key, args.todos);
        const done = items.filter((t) => t.status === 'completed').length;
        const doing = items.filter((t) => t.status === 'in_progress').length;
        const cancelled = items.filter((t) => t.status === 'cancelled').length;
        const parts = [`${done}/${items.length} 已完成`];
        if (doing > 0) parts.push(`${doing} 进行中`);
        if (cancelled > 0) parts.push(`${cancelled} 已取消`);
        const output: Record<string, unknown> = {
          count: items.length,
          summary: items.length === 0 ? '清单已清空' : parts.join('，'),
        };
        // 键名修复回显：canonical 调用不带 adjusted 键（输出字节不变）
        if (adjusted.length > 0) output.adjusted = adjusted;
        return { ok: true, output };
      }

      return err(`未知 action "${action}"（write/read 之一）`);
    },
  });
}
