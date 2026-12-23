// ============================================================
// face.ts —— 宿主能力面贡献行：alert_resolve（cr-1984）
//
// 判定会话的处置登记工具（修复边界 v1：只读诊断 + 通知 + 登记处置）。在宿主执行
//（HostToolIdentity.meta = run meta——枢轴投递信的 payload.meta.alertId 透传到此，
// 作为「本 run 由哪条告警点火」的锚）。门控 = 判定 Agent（gate.agents，与 inbound-face
// 同形：判定者热切换改 gate 即重拉契约）；壳侧经能力行 host-face-tools 注册代理。
// 回锚规则：alert_id 显式给 → 用它；缺省取锚；两者皆无 → 拒绝（fail-closed：
// 工具只对告警判定 run 有意义，别处不可用）。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import type { HostFaceContribution } from 'ac-host-face';
import type { HostToolIdentity } from 'ac-host-face-core';
import type { AlertsService } from './service.ts';

/** 工具名（宿主能力面内唯一——与 dispatch / notify 同级词形） */
export const ALERT_RESOLVE_TOOL = 'alert_resolve';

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
      // 门控清源 = 枢轴生效配置的判定者（settings.alerts.judgeAgentId ∨ inbound.reception，
      // 解析单源在枢轴）；无判定者 = 空集（工具不注册给任何人）
      const judgeAgents = (): string[] => {
        const id = svc.config().judgeAgentId;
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
          description: '把一条开卷的内部告警登记为已处置（闭卷，之后同键再出 = 新告警）：alert_id 缺省取本轮告警信的锚（[系统告警] 信自带）；note = 处置说明。只在告警判定会话的 run 内可用（无锚且未给 alert_id → 拒绝）。回执带 resolved 行与当前全部开卷告警 open[]。',
          parameters: {
            type: 'object',
            properties: {
              alert_id: { type: 'string', description: '告警 id（缺省 = 本轮告警信锚 meta.alertId）' },
              note: { type: 'string', description: '处置说明（入账行 detail 后缀，便于审计）' },
            },
          },
        }],
        sections: [],
        executor: (_c, args, identity: HostToolIdentity) => executeResolve(svc, args, identity),
      });
    },
  };
}

async function executeResolve(
  svc: AlertsService,
  args: Record<string, unknown>,
  identity: HostToolIdentity,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const anchored = typeof identity.meta?.alertId === 'string' ? identity.meta.alertId : undefined;
  const id = typeof args.alert_id === 'string' && args.alert_id !== '' ? args.alert_id : anchored;
  if (id === undefined) return { ok: false, error: 'alert_resolve 仅在告警判定 run 内可用：无 alert_id 参数也无本轮告警锚（meta.alertId）' };
  const resolved = svc.resolve(id, 'judge');
  if (resolved === null) return { ok: false, error: '告警不在卷（已闭卷或不存在）：' + id };
  return { ok: true, result: { resolved, open: svc.open() } };
}
