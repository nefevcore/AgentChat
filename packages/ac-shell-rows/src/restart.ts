// ============================================================
// restart.ts —— 安全重启行（cr-629）：restart_shell / restart_host 两工具
//
// 背景：Agent 自杀（杀宿主/杀壳）后即使被 supervisor/壳侧复活拉起，
// 会话也不续跑——在途信封已被 run 消费（不在 inbox）、机器队列在内存，
// 重启即蒸发。安全重启 = 把「自杀」变成可续跑的原语：
//   · restart_shell（cr-658 自然收束语义）：只挂起标记、不中断 run——
//     本轮自然 settle（终稿/回信恰好一次）后以重启码 42 优雅退出 →
//     宿主 respawn（warden 42 = 有意重启，不计崩溃熔断）→ 新壳 boot
//     按 marker 会话键注入「已重启」通知（桶对端 sender，timer/goal 同款）
//     开续跑轮——续跑上下文 = 账本轨迹读面（historyMessagesFor）。
//   · restart_host：服务帧 host.restart 请求宿主 graceful 重启（exit 42，拉起恒归活壳
//     —— D5 边 2 裁决，supervisor 仅快路兜底）——本壳与在途
//     run 不受影响（LLM 直连 provider），终稿回信经 postReply 断链重试
//     在宿主复活后送达；停机戳恒不写（cr-630 裁决：戳只辖用户停机/换代，
//     活壳探测复活不经戳），双宿主竞态由数据根单写者 IPC 管道裁决。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context, Plugin } from '@agentchat/cordis';
import type { ToolResult, ToolCall } from 'ac-tools';
import { widenToolsForGating } from 'ac-agents';

/** cr-806：宿主事实源（boot 落盘 .runtime/host-facts.json）——restart_host
 * 回执的 oldPid/webuiPort 来源；缺席（旧宿主代/写失败）= 探测降级读日志。 */
function readHostFacts(dataRoot: string): { pid: number; port: number; bootAt: string } | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(
      path.join(path.resolve(dataRoot), '.runtime', 'host-facts.json'), 'utf-8',
    )) as { pid?: unknown; port?: unknown; bootAt?: unknown };
    if (typeof raw.pid === 'number' && typeof raw.port === 'number') {
      return { pid: raw.pid, port: raw.port, bootAt: typeof raw.bootAt === 'string' ? raw.bootAt : '' };
    }
  } catch { /* 缺席/坏文件 = 降级 */ }
  return undefined;
}

/** 行配置（boot 装配参数） */
export interface RestartRowOptions {
  dataRoot: string;
  agentId: string;
  /** 邮局 ipc 地址（restart_host 的信封面；缺席 = CLI 直连形态 fail-loud） */
  postOfficeAddress?: string;
}

/** conversation 服务的安全重启面（preview ConversationService 结构子集） */
interface RestartFace {
  requestRestart(conversationId?: string): boolean;
}

export function makeRestartRow(options: RestartRowOptions): Plugin {
  return {
    name: 'shell-restart-row',
    // agentLoop：GUIDELINES_RESTART 段注册（cr-1992——判据与时序自工具描述迁出成段，预览面可审）
    inject: ['tools', 'agentLoop'],
    apply(ctx: Context) {
      const conv = (): RestartFace | undefined =>
        ctx.get('conversation', false) as unknown as RestartFace | undefined;


      // cr-664 D4：同轮重复调用硬防——行内旗标，二次起直接返回已排程态
      //（不再触服务面；requestRestart 虽幂等，工具回执须让模型明确「无需再刷」）。
      // cr-1159：旗标改 per-conversation——多会话并发各调 restart_shell 时
      // 各自登记发起方键（此前壳级单槽：第二发起方被吞，通知链丢一半）。
      // ---- GUIDELINES_RESTART 段（cr-1992 引导归位）：重启判据与时序是行为纪律，此前写在两工具
      //      description 里（各 450-630 字符——模型面只见摘要、纪律只在 help 全文面出现，且与
      //      plugin-dev 人格「重启判据」三写）；迁出成段后预览面可按段审阅。门控 = 任一重启工具在场
      //      （程序化形态经 widenToolsForGating 展开）----
      ctx.agentLoop.registerPromptSection({
        name: 'GUIDELINES_RESTART',
        text: (request) => {
          const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
          if (!names.has('restart_shell') && !names.has('restart_host')) return '';
          return '安全重启：装载代码不热更新——测试全绿 ≠ 运行时已生效，只改码不跑即无需重启；判据满足即自主发起，不必等用户指示，也禁以杀进程替代（丢在途消息 + 崩溃熔断）。restart_shell：改了壳侧装载行（shell.yml / 你的行集点名的包）源码、install_plugin 定型插件后（新插件行需新壳装配进直调面）、壳内状态坏自愈——调用即排程但壳仍在运行，本轮剩余步骤内行集 / 内存状态不会更新：立即停止不必要的工具调用、收尾并给出终稿（写明当前进度与重启后的下一步——终稿是重启后的接力上下文），同一轮只调一次；重启完成收到「已重启」通知后按终稿继续，勿重做已完成步骤；在途后台任务跨壳存活，不必等它们跑完再重启。restart_host：改了宿主侧装载行（host.yml 点名的包 / apps/host / 宿主侧基座文档）源码、宿主侧状态坏或行集目录 / 插件库变更需重载——本壳与当前 run 不受影响，调用后继续当前任务即可（终稿在宿主恢复后送达）；回执只是送达确认，crashed / 超时类结果不等于失败，「宿主已重启完成」通知到达即知换代完成，无需自行探测宿主状态；idle 宿主只在 run 收束时写盘，「需要停机窗口」的担忧通常不存在。';
        },
      }, 'shell-restart-row');

      const shellRestartScheduled = new Set<string>();
      const restartShellTool = {
        name: 'restart_shell',
        // cr-1819 authored 摘要：与 restart_host 的派生首句近重复（cr-1284 §2.7.1 唯一近重复对）
        summary: '重启本壳（当前 Agent 进程，退出码 42 优雅重启由宿主重拉）——改了壳侧装载行（shell.yml / 你的行集点名的包）且需运行时生效时才调；调用后立即收尾给终稿',
        description:
        '重启本壳（当前 Agent 进程）：以重启码 42 优雅退出、由宿主重拉——不丢消息、不计崩溃熔断，在途后台任务跨壳存活（cr-1977）。调用即排程但壳仍在运行：行集 / 内存状态本轮内不会更新。改的是宿主侧代码（host.yml 点名的包 / apps/host）→ 用 restart_host。判据与时序见系统提示「安全重启」段。',
        parameters: { type: 'object', properties: {}, required: [] },
        execute: async (_args: Record<string, unknown>, call: ToolCall): Promise<ToolResult> => {
          // cr-664 D5：CLI 直连形态（无邮局）无宿主重拉面——退 42 无人拉回，
          // fail-loud 拒绝（与 restart_host 同款守卫）。
          if (options.postOfficeAddress === undefined) {
            return { ok: false, error: 'CLI 直连形态无宿主重拉面——restart_shell 不可用（退出后无人拉回）。请继续当前任务；如需重载行集请手动重启 CLI。' };
          }
          const face = conv();
          if (face === undefined || typeof face.requestRestart !== 'function') {
            return { ok: false, error: 'conversation 服务缺席或不支持安全重启——行集不含 conversation 行' };
          }
          const conversationId = call.conversationId;
          if (conversationId !== undefined && shellRestartScheduled.has(conversationId)) {
            return {
              ok: true,
              output: { restarting: true, alreadyScheduled: true, note: '重启已排程（本会话本轮早前已调用）——无需重复调用。请收尾并给出终稿。' },
            };
          }
          if (conversationId !== undefined) shellRestartScheduled.add(conversationId);
          const inFlight = face.requestRestart(conversationId);
          return {
            ok: true,
            output: {
              restarting: true,
              inFlight,
              note: inFlight
                ? '重启已排程：将在本轮 run 自然结束后执行。当前壳仍在运行——行集/内存状态在本轮剩余步骤内不会更新，请尽快收尾并给出完整终稿（含进度与重启后的下一步）；重启后会收到「已重启」通知，届时直接继续，勿重做已完成步骤、勿再次 restart_shell。'
                : '已请求重启：壳即将优雅退出，由宿主重拉。',
            },
          };
        },
      };

      const restartHostTool = {
        name: 'restart_host',
        // cr-1819 authored 摘要：与 restart_shell 显式区分（宿主 vs 壳 / 调用后继续 vs 收尾）
        summary: '重启宿主进程（apps/host，退出码 42 优雅重载，本壳与当前 run 不受影响）——改了宿主侧装载行（host.yml 点名的包 / apps/host）且需运行时生效时才调；调用后继续当前任务',
        description:
        '重启宿主进程（apps/host）：「退出即复活」的无损重载原语（退出码 42 优雅重启，非停机窗口、非崩溃）——拉起恒归活壳探测，supervisor 在场时为其快路；webui 短暂断连后恢复。保壳保 run：模型调用不经过宿主，本壳与当前 run 不受影响。回执为壳侧送达确认（宿主退出后无法自回响应——crashed / 超时类结果不等于失败）；重启完成后新宿主自动向本会话投「宿主已重启完成」机制通知。改的只是壳侧装载面（shell.yml 或你的行集点名的包）→ 用 restart_shell。判据见系统提示「安全重启」段。',
        parameters: { type: 'object', properties: {}, required: [] },
        execute: async (_args: Record<string, unknown>, call: ToolCall): Promise<ToolResult> => {
          if (options.postOfficeAddress === undefined) {
            return { ok: false, error: 'CLI 直连形态无邮局——restart_host 不可用（宿主形态壳才可）' };
          }
          // cr-1175：宿主服务通道 host.restart（request 档）——控制指令不再穿
          // 会话信封（to:'host' 类别错误是本次事故根因）。每次调用独立连接、
          // 发毕即关（cr-656：缓存连接随宿主换代失效）。
          const { IpcClient } = await import('ac-envelope-core');
          const client = new IpcClient();
          try {
            await client.connect(options.postOfficeAddress);
            await client.serviceCall('host.restart', {
              agentId: options.agentId,
              conversationId: call.conversationId ?? null,
            });
          } catch (err) {
            return { ok: false, error: '重启请求送达失败（宿主可能正在换代，稍后重试）：' + String(err) };
          } finally {
            client.close();
          }
          // cr-1097 配套：回执 = 壳侧送达确认 + 完成通知承诺（新宿主 boot 后自动
          // 投「宿主已重启」机制信到本会话——cr-658 restart_shell 通知同款模式），
          // Agent 无需自查 healthz/host-facts。oldPid/webuiPort 仍随附（排查用）。
          const facts = readHostFacts(options.dataRoot);
          return {
            ok: true,
            output: {
              restarting: true,
              ackBy: 'shell',
              ...(facts !== undefined ? { oldPid: facts.pid, webuiPort: facts.port } : {}),
              note: '重启请求已送达宿主（本回执为壳侧送达确认——宿主退出后无法自回响应，后续收到 crashed/超时类结果不等于失败）。宿主将优雅退出重启，由活壳/supervisor 拉回，通常 ~10s 内恢复；本 run 不受影响，继续当前任务即可。重启完成后会收到「宿主已重启完成」通知消息——届时直接按上一步终稿继续，无需自行探测宿主状态。',
            },
          };
        },
      };

      ctx.tools.register(restartShellTool as Parameters<typeof ctx.tools.register>[0]);
      ctx.tools.register(restartHostTool as Parameters<typeof ctx.tools.register>[0]);
    },
  };
}
