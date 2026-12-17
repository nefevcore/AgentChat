// ============================================================
// workspace-row.ts —— 宿主 workspace 薄面行（cr-1803）
//
// 服务键 'workspace' 与壳侧 WorkspaceShim 同名同形——设置读取器
// （ac-agents-core settings-layers）经 ctx.workspace 软取工作区层：会话挂载
// 工作区 → 登记条目 settings。<unit>。壳侧此前已有该面；宿主侧缺席时
// 宿主消费点（face-ops archiveBudgetOf 等）看不到工作区层 = 归因错层
//（cr-1586 同款坑：读取器消费面假定某进程没有的服务方法）。
//
// 本行只提供设置层读口（conversationSettings / conversationUnit / unit）；
// 沙箱轴（根路径）与 REST 登记面仍走 ac-core-utils 纯函数——宿主没有壳侧
// 那套 fs 工具消费面，不需要 sandboxWorkdir / resolveFile。
// ============================================================
import type { Plugin, Context } from '@agentchat/cordis';
import { Service } from '@agentchat/cordis';
import { conversationWorkspaceOf } from 'ac-ledger';
import { workspaceUnitOf } from 'ac-core-utils';

export interface WorkspaceHostRowOptions {
  dataRoot: string;
}

/** 宿主 workspace 服务（与壳 WorkspaceShim 同形交集：conversationSettings） */
export class WorkspaceHostService extends Service {
  private readonly dataRoot: string;

  constructor(ctx: Context, options: WorkspaceHostRowOptions) {
    super(ctx, 'workspace');
    this.dataRoot = options.dataRoot;
  }

  /** 会话挂载工作区的设置层整表（未挂载 / 未登记 / 无设置 = undefined） */
  conversationSettings(conversationId: string): Record<string, unknown> | undefined {
    return conversationWorkspaceOf(this.dataRoot, conversationId)?.settings;
  }

  /** 会话挂载工作区的设置层单元原值（未挂载 / 未登记 / 无单元 = undefined） */
  conversationUnit(conversationId: string, unit: string): unknown {
    const ws = conversationWorkspaceOf(this.dataRoot, conversationId);
    return ws === undefined ? undefined : workspaceUnitOf(this.dataRoot, ws.id, unit);
  }

  /** 已登记工作区的设置层单元原值（按 id——REST 编辑面回读用） */
  unit(wsId: string, unit: string): unknown {
    return workspaceUnitOf(this.dataRoot, wsId, unit);
  }
}

export function makeWorkspaceHostRow(options: WorkspaceHostRowOptions): Plugin {
  return {
    name: 'host-workspace-row',
    inject: [],
    apply(ctx: Context) {
      ctx.plugin(class extends WorkspaceHostService {
        constructor(c: Context) { super(c, options); }
      });
    },
  };
}
