// ============================================================
// workdir-section.ts —— ENV_WORKDIR 段：[工作目录] / [Agent 私有工作区] /
// [路径穿透白名单]（cr-1865 复活）
//
// 沿革：cr-881 自 ac-system-prompt buildEnvBlock 迁入 ac-workspace 行；
// cr-955 死代码审计随该行整体删除后无注册方——SECTION_ORDER 200 位空悬、
// 沙箱注释仍引「提示词 [工作目录]」。本壳的工作区事实源 = ctx.workspace
//（WorkspaceShim，ac-shell-rows）：展示与执行同源——基准 / 允许根全走
// sandboxWorkdir / agentWorkdir / sandboxAllowedPaths，不另算路径。
// 注册方 = conversation 行：会话挂载工作区按 conversationId 解析，与指纹
// workspace 键、快照对账同住一处（挂载变化 → 段正文变 → ③ 重算，见
// service.ts syncPrefixSnapshot）。workspace 服务缺席（CLI 直连等）= 零贡献。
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

/**
 * 段正文（纯函数——测试面）。行序固定：工作目录基准 → Agent 私有工作区 →
 * 穿透白名单（仅在场时）。基准与私有空间重合（未挂载：files/<id> 或显式
 * workdir）时后者写「即工作目录」，不重复路径。
 */
export function buildWorkdirLines(ws: WorkdirSource, agentId: string | undefined, conversationId: string | undefined): string {
  const base = path.resolve(ws.sandboxWorkdir(agentId, conversationId) ?? ws.root);
  const own = path.resolve(ws.agentWorkdir?.(agentId) ?? base);
  const mounted = ws.conversationWorkspaceRoot?.(conversationId) ?? null;
  const lines = [mounted === null
    ? `[工作目录] ${base}（相对路径与命令 cwd 的解析基准）`
    : `[工作目录] ${base}（本会话挂载的共享工作区——相对路径与命令 cwd 的解析基准）`];
  lines.push(own === base
    ? '[Agent 私有工作区] 即工作目录（本会话未挂载共享工作区）'
    : `[Agent 私有工作区] ${own}（记忆 / 技能 / 上传等专属数据所在，仍在可读写范围内）`);
  const extras = [...new Set((ws.sandboxAllowedPaths?.(agentId, conversationId) ?? [])
    .map((a) => (path.isAbsolute(a) ? path.resolve(a) : path.resolve(ws.root, a))))]
    .filter((a) => a !== base && a !== own);
  if (extras.length > 0) {
    lines.push(`[路径穿透白名单] ${extras.join('；')} — 工作目录之外允许读写的额外路径`);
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
