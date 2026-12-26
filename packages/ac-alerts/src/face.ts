// ============================================================
// face.ts —— 宿主能力面贡献行：resolve_alert（cr-1984；cr-2015 门控 = 入向判定者、alert_id 显式）
//
// 判定者的处置登记工具（修复边界 v1：只读诊断 + 通知 + 登记处置）。在宿主执行；门控 =
// 入向判定 Agent（gate.agents = inbound.reception.agentId——告警经入向通道进判定会话，由它
// 分派 / 处置；判定者热切换改 gate 即重拉契约，与 inbound-face 同形）；壳侧经能力行
// host-face-tools 注册代理。alert_id 显式必给（告警信正文末尾带 alert_id=…）：判定信由
// inbound 行铸造、run meta 不带告警锚——不给即拒绝（fail-closed：工具只对告警处置有意义）。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import type { HostFaceContribution } from 'ac-host-face';
import type { AlertsService } from './service.ts';

/** 工具名（宿主能力面内唯一——与 dispatch_task / notify 同级词形） */
export const ALERT_RESOLVE_TOOL = 'resolve_alert';

export function makeAlertsFaceRow(): Plugin {
  return {
    name: 'ac-alerts/alerts-face',
    inject: ['hostFaceRegistry', 'alerts'],
    apply(ctx: Context) {
      const registry = ctx.get('hostFaceRegistry') as {
        contribute(c: Context, key: string, x: HostFaceContribution): void;
        resync?(): void;
      };
      const svc = ctx.get('alerts') as AlertsService;
      // 门控清源 = 入向判定者（inbound.reception.agentId 解析单源在枢轴）；无判定者 = 空集（工具不注册给任何人）
      const judgeAgents = (): string[] => {
        const id = svc.receptionAgentId();
        return id === undefined ? [] : [id];
      };
      const gate: { agents: string[] } = { agents: judgeAgents() };
      ctx.on('config/changed', () => {
        const next = judgeAgents();
        if (next.length === gate.agents.length && next.every((a) => gate.agents.includes(a))) return;
        gate.agents = next;
        registry.resync?.();
      });
      registry.contribute(ctx, 'alerts-resolve', {
        tools: [{
          name: ALERT_RESOLVE_TOOL,
          gate,
          description: '把一条开卷的内部告警登记为已处置（闭卷，之后同键再出 = 新告警）：alert_id = 告警 id（告警信正文末尾 alert_id=…）；note = 处置说明。回执带 resolved 行与当前全部开卷告警 open[]。',
          parameters: {
            type: 'object',
            properties: {
              alert_id: { type: 'string', description: '告警 id（开卷告警的 alertId——告警信正文末尾 alert_id=…）' },
              note: { type: 'string', description: '处置说明（入账行 detail 后缀，便于审计）' },
            },
            required: ['alert_id'],
          },
        }],
        sections: [],
        executor: (_c, args) => executeResolve(svc, args),
      });
    },
  };
}

async function executeResolve(
  svc: AlertsService,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const id = typeof args.alert_id === 'string' && args.alert_id !== '' ? args.alert_id : undefined;
  if (id === undefined) return { ok: false, error: 'resolve_alert 需要 alert_id（告警信正文末尾 alert_id=…）' };
  const resolved = svc.resolve(id, 'judge');
  if (resolved === null) return { ok: false, error: '告警不在卷（已闭卷或不存在）：' + id };
  return { ok: true, result: { resolved, open: svc.open() } };
}