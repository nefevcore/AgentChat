// ============================================================
// workdir-section.ts —— ENV_WORKDIR 段：[工作目录] / [Agent 私有工作区] /
// [路径穿透白名单]
//
// 本壳的工作区事实源 = ctx.workspace（WorkspaceShim，ac-shell-rows）：展示与
// 执行同源——基准 / 允许根全走 sandboxWorkdir / agentWorkdir /
// sandboxAllowedPaths，不另算路径。注册方 = conversation 行：会话挂载工作区按
// conversationId 解析，与指纹 workspace 键、快照对账同住一处（挂载变化 → 段
// 正文变 → ③ 重算，见 service.ts syncPrefixSnapshot）。workspace 服务缺席
//（CLI 直连等）= 零贡献。
// ============================================================
import * as path from 'node:path';
import type { Context } from '@agentchat/cordis';

/** ctx.workspace 的最小结构面（WorkspaceShim 子集——与沙箱消费面同形词汇；结构化注入保持纯函数零 cordis 依赖） */
export interface WorkdirSource {
  root: string;
  /** 相对路径 / 命令 cwd 的解析基准（挂载工作区 > 显式 workdir > files/<id>） */
  sandboxWorkdir(agentId?: string, conversationId?: string): string | undefined;
  /** Agent 专用空间（记忆 / 技能 / 上传锚点） */
  agentWorkdir?(agentId?: string): string | undefined;
  /** 允许根并出面（settings allowedPaths ∪ 挂载根 ∪ 共享授予） */
  sandboxAllowedPaths?(agentId: string | undefined, conversationId?: string): string[];
  /** 会话挂载工作区根（未挂载 = null） */
  conversationWorkspaceRoot?(conversationId: string | undefined): string | null;
}

/** 命令子进程环境变量名（ac-shell-tools 注入，cr-2197）——数据根位置的事实源 */
const DATA_ROOT_VAR = 'AGENTCHAT_DATA_ROOT';

/** 数据根内 → 数据根相对形（正斜杠，与 files/… 引用惯例同形）；根外 / 即根 = null */
function relInRoot(root: string, abs: string): string | null {
  const rel = path.relative(root, abs);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/**
 * 路径展示（cr-2198 运营者裁决：system prompt 不带本机路径 / 数据根位置）：
 * 数据根内（私有空间 files/<id>、白名单内的数据根项）写数据根相对形 +
 * 命令里可照抄的变量表达式；数据根外（挂载的共享工作区、显式 workdir、
 * 用户配置的白名单外项）是运营者 / 用户选的动态路径，模型必须知道才能用，
 * 保留全路径。
 */
function describePath(root: string, abs: string, opts: { inRootNote?: string } = {}): string {
  const rel = relInRoot(root, abs);
  if (rel === null) return abs;
  return '数据根下 ' + rel + '（' + (opts.inRootNote ?? '命令里 $env:' + DATA_ROOT_VAR + '/' + rel) + '）';
}

/**
 * 段正文（纯函数——测试面）。行序固定：工作目录基准 → Agent 私有工作区 →
 * 穿透白名单（仅在场时）。基准与私有空间重合（未挂载：files/<id> 或显式
 * workdir）时后者写「即工作目录」，不重复路径。
 */
export function buildWorkdirLines(ws: WorkdirSource, agentId: string | undefined, conversationId: string | undefined): string {
  const base = path.resolve(ws.sandboxWorkdir(agentId, conversationId) ?? ws.root);
  const own = path.resolve(ws.agentWorkdir?.(agentId) ?? base);
  const mounted = ws.conversationWorkspaceRoot?.(conversationId) ?? null;
  // 挂载根 = 共享工作区（动态、用户选）→ 全路径；未挂载基准（私有空间 / 显式 workdir）按数据根内外分流
  const lines = [mounted === null
    ? `[工作目录] ${describePath(ws.root, base)}（相对路径与命令 cwd 的解析基准）`
    : `[工作目录] ${base}（本会话挂载的共享工作区——相对路径与命令 cwd 的解析基准）`];
  lines.push(own === base
    ? '[Agent 私有工作区] 即工作目录（本会话未挂载共享工作区）'
    : `[Agent 私有工作区] ${describePath(ws.root, own)}（记忆 / 技能 / 上传等专属数据所在，仍在可读写范围内）`);
  const extras = [...new Set((ws.sandboxAllowedPaths?.(agentId, conversationId) ?? [])
    .map((a) => (path.isAbsolute(a) ? path.resolve(a) : path.resolve(ws.root, a))))]
    .filter((a) => a !== base && a !== own);
  if (extras.length > 0) {
    const shown = extras.map((a) => describePath(ws.root, a, { inRootNote: '数据根相对' }));
    lines.push(`[路径穿透白名单] ${shown.join('；')} — 工作目录之外允许读写的额外路径`);
  }
  return lines.join('\n');
}

/** ENV_WORKDIR 段注册（makeConversationRow.apply 调用——随行 fiber 归属回收） */
export function registerWorkdirSection(ctx: Context): void {
  ctx.agentLoop.registerPromptSection({
    name: 'ENV_WORKDIR',
    text: (request) => {
      // use-time 软取：段 provider 在 run / 快照求值时执行，workspace 垫片 boot
      // 后恒在场；缺席（无数据根形态）零贡献
      const ws = ctx.get('workspace', false) as WorkdirSource | undefined;
      if (ws === undefined || typeof ws.sandboxWorkdir !== 'function') return '';
      return buildWorkdirLines(ws, request.agent, request.conversationId);
    },
  }, 'ac-shell-conversation');
}
