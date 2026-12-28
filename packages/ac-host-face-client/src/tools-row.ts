// ============================================================
// tools-row.ts —— 宿主能力面工具行（能力行；设计 run-level-slots §七-8）
//
// 骨架 = RPC 管道（host-face-client 行：契约缓存 / 对账 / Shim），能力 = 经管道的工具。
// 宿主契约声明的代理工具（timer / update_agent_profile / 入向通道判定者工具）在此注册：
// 注册归属本行 fiber，Agent 不装本行 = 工具面无它们——「这个 Agent 有没有这个能力」是
// 菜单决策。宿主侧的按 Agent 收窄经契约 gate.agents（判定者热切换改 gate 即重拉契约）——
// 与菜单两轴并存。
// 对账：管道工具集变化（boot 缓存 → 首 run discover / invalidate 重拉）经 ctx.hostFace.onRebuild
// 通知，本行 dispose 在册代理、按新契约重注册（注册即归属，随行卸载回收）。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import type { HostFacePipe } from './index.ts'; // 同包（宿主能力面管道服务契约——type-only）

export function makeHostFaceToolsRow(): Plugin {
  return {
    name: 'shell-host-face-tools-row',
    inject: ['tools', 'hostFace'],
    apply(ctx: Context) {
      const pipe = ctx.hostFace as HostFacePipe;
      let disposers: Array<() => void> = [];
      const rebuild = (): void => {
        for (const d of disposers.splice(0)) d();
        const tools = pipe.currentTools();
        if (tools.length === 0) return; // 冷启动盲窗：首 run 对账后再注册
        const bridge = pipe.bridge();
        for (const spec of tools) {
          if (!pipe.gateAllows(spec)) continue;
          // 可序列化 risk 声明 → 壳侧函数（契约不过函数）：allowWhen 命中 = allow，
          // 其余 / 缺参 = ask（fail-closed）；未声明 = 不挂 risk，走 needPermission 等价映射
          const free = spec.needPermission === true ? spec.allowWhen : undefined;
          disposers.push(ctx.tools.register({
            name: spec.name,
            description: spec.description,
            parameters: spec.parameters,
            ...(spec.requiredTags !== undefined ? { requiredTags: spec.requiredTags } : {}),
            ...(spec.needPermission === true ? { needPermission: true } : {}),
            ...(free !== undefined ? { risk: (args: Record<string, unknown>) => (free.values.includes(String(args[free.arg])) ? 'allow' : 'ask') } : {}),
            async execute(args, call) {
              return bridge.execute(spec, args as Record<string, unknown>, call);
            },
          }));
        }
      };
      rebuild();
      const off = pipe.onRebuild(rebuild);
      ctx.fiber.effect(() => () => { off(); for (const d of disposers.splice(0)) d(); }, 'host-face-tools.lifecycle');
    },
  };
}
