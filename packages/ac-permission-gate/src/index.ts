// ============================================================
// ac-permission-gate/src/index.ts —— 权限门行（cr-1066 批1）
//
// 模型（permission-gate-plan §一/§二——工具作者只做风险分析，环境做
// 风险处理）：
//   def.risk?(args) → 建议 allow/ask/deny（throw 按 ask——fail-closed）；
//   无 risk 声明 + needPermission:true ≡ risk:() => 'ask'（存量等价映射）；
//   两者皆无 = 门视野外（零开销放行）。
// 决策序（门行为规格；cr-1079 语义修订）：
//   0 无 needPermission 且无 risk          → 放行
//   1 不可信（origin 简化版：注册方非 packages/ 官方行）→ 建议 := 'ask'（覆盖）
//   2 建议 := def.risk?.(args) ?? (needPermission ? 'ask' : 'allow')
//   3 建议 deny → 拒绝（工具自愿收紧，不可被设置放宽）
//   4 建议 allow → 直通（可信工具已自审——信任的收益）
//   5 建议 ask：s := 设置链（会话键 approval〔仅有人会话，cr-1261 四档：
//     allow-sandbox / allow-full〕> Agent settings ['permission-gate'].onAsk
//     > 全局 config settings['permission-gate'].onAsk > 缺省 'ask'〔cr-1256
//     翻转 cr-1218——有人会话四层全空也弹卡问人；fail-closed 语义由无人桶
//     D7 格承担〕）；s=allow 放行：会话键 allow-full 注 full-access（cr-1261
//     ——用户显式选的全权，越沙箱生效），其余 allow 注 sandbox-access（cr-1248
//     「知情通过即 full」——持久预授权免弹卡但保留沙箱检查；含无人桶：运营者
//     预授权，问不出的问题不问）/ s=deny 拒绝 /
//     s=ask → 无人桶（humanPresentOf === false：self/agent~agent/g~member
//     ——问人不可达）→ 拒（D7 fail-closed：仅压「要弹卡」这一格，预授权
//     层照常生效）；有人桶 → durableInteraction approval 审批卡 → 批准
//     （call/run）→ 变异 call.access='full-access' 放行（弹卡 payload 含
//     完整命令 = 知情授权，弹卡 full 注入点）/ 拒绝·超时 → 拒。
// run 级批准缓存：Map<runId>，loop/before-run 清（批准一次本轮 ask 全免）。
// 门缺席 = dontAsk 化（D9：沙箱边界轴照拦——workdir/命令级扫描在工具内）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { LoopRunCall, LoopRunResult } from 'ac-agent-loop';
import type { ToolCall, ToolExecution, ToolResult } from 'ac-tools';
import { respondersOf } from 'ac-agents';
import { NO_REPLY_TIMEOUT_MS } from 'ac-durable-interaction';
import type { JsonValue, DurableInteraction } from 'ac-durable-interaction';
import { approvalNeedText } from './notice.ts';

export const name = 'ac-permission-gate';

export interface PermissionGateRowOptions {
  /**
   * 插件 risk 授予查询（cr-1074 批3 D11 精确信任面）：fiber 名 → 该插件
   * 的 permissions 授予快照是否含 'risk'。缺席 = 查无（fail-closed——
   * 所有非官方 fiber 恒不可信）。boot 装配时注入（读 plugins/registry.json
   * ——宿主安装器代写的授予快照单源）。
   */
  riskGranted?: (owner: string) => boolean;
}

export const inject = ['tools', 'durableInteraction'];

/** 设置链合成值（cr-1261：会话层四档——allow 拆 allow-sandbox/allow-full；
 *  第二/三层维持三值，allow = sandbox 档强度——cr-1248 持久预授权语义不变） */
type OnAsk = 'allow' | 'ask' | 'deny';

/** allow 的强度档（cr-1261）：sandbox = 免卡注 sandbox-access（cr-1248）；
 *  full = 免卡注 full-access——仅会话键 allow-full 合法（用户此刻显式选择
 *  的知情面强于持久预授权；Agent/全局层 onAsk 无此档）。 */
type AllowStrength = 'sandbox' | 'full';

/** approval answer 形状（前端 ApprovalBar respondApproval 同源：approved=true 携 scope） */
interface ApprovalAnswer { approved?: boolean; scope?: unknown }

export function apply(ctx: Context, options: PermissionGateRowOptions = {}) {
  // run 级批准缓存：runId → true（scope=run 的批准面；before-run 清）
  const runApproved = new Set<string>();

  /**
   * 信任面（cr-1074 批3 精确版）：官方行（ac- 前缀 fiber 名 / 官方特例
   * 行）随宿主分发恒可信；动态插件查 D11 risk 授予（permissions 第 6 词
   * 人审快照）。装载边界硬闸（plugin-guard）已保证动态插件 fiber 名钉死
   * manifest.name 且不落官方命名空间——前缀臂不会再被冒名顶替（cr-1073
   * 伪造向量闭合）。
   */
  function trusted(owner: string): boolean {
    if (owner.startsWith('ac-') || owner === 'shell-tools-gate') return true;
    return options.riskGranted?.(owner) === true;
  }

  /**
   * 设置链合成（cr-1079 四层）：会话键 approval（convSettings——第一层）>
   * Agent settings ['permission-gate'].onAsk（settingsOf——第二层）>
   * 全局 config settings['permission-gate'].onAsk（第三层）> 缺省 'ask'
   * （第四层，cr-1256——有人会话四层全空弹卡问人；fail-closed 由无人桶
   * D7 格承担）。非法值回落下一层（回落方向——非 'allow'）。
   * cr-1217 面3：返回裁决层标签——veto 文案归因（Agent 被 deny 时知道
   * 是谁拒的、去哪解锁，不再盲试——ISSUE-20 实证 20+ 次盲试的根因）。
   */
  function onAskOf(call: ToolCall): { value: OnAsk; layer: string; strength?: AllowStrength } {
    // 第〇层（cr-1393）：同壳子任务的审批**对齐发起会话**——spawn 时把发起
    // 会话的 approval 固化进会话快照（sessions/<uuid>/session.json），此处
    // 读快照作会话层。此前 effective(uuid) 恒 {}（无人桶），直落 Agent 层
    // 预授权——运营者给 Agent 配 allow 本意是「有人会话免弹卡」，却让无人
    // 子任务也放行（tester 二测 F1 真因）。软取 conversation 行的快照读面
    // （行缺席 = 无此层，走原链）。快照**无 approval** 时也走原链——发起会话
    // 没设过的，子任务按 Agent 层裁决（与 spawn 前的直觉一致）。
    if (call.origin === 'subagent' && call.conversationId !== undefined) {
      const conv = ctx.get('conversation', false) as
        | { readSessionSnapshot?(uuid: string): { approval?: string } | undefined }
        | undefined;
      const snap = conv?.readSessionSnapshot?.(call.conversationId);
      const v = snap?.approval;
      if (v === 'allow-full') {
        return { value: 'allow', layer: '发起会话 approval（快照）= allow-full', strength: 'full' };
      }
      if (v === 'allow' || v === 'allow-sandbox') {
        return { value: 'allow', layer: '发起会话 approval（快照）' };
      }
      if (v === 'deny') {
        return { value: 'deny', layer: '发起会话 approval（快照）' };
      }
      // 未设 / ask（cr-1394 收紧）：**视为 ask**，不再落回 Agent 层——子任务只做
      // 发起会话明确授权过的事。Agent 层 onAsk:allow 是运营者给「有人会话免
      // 弹卡」的配置，不构成对无人委派的授权；未设即未授权，由无人桶 D7 格
      // fail-closed（respondersOf 判无人 → veto）。
      return { value: 'ask', layer: '发起会话 approval（快照）' + (v === 'ask' ? '' : '未设——') };
    }
    // cr-1495 任务会话快照臂（inbound 物化消费端）：入向 dispatch 的模板
    // approval 经信封 meta 首见固化进会话快照（cr-1403 载体链既有），此处
    // 消费。快照带值 → 按值裁决；未带 → 走原链（模板未声明不改既有行为——
    // 区别于 subagent 臂的 cr-1394 收紧语义：模板是运营者通道配置，不是
    // 发起会话的临时授权面）。
    if (call.origin === 'inbound' && call.conversationId !== undefined) {
      const conv = ctx.get('conversation', false) as
        | { readSessionSnapshot?(uuid: string): { approval?: string } | undefined }
        | undefined;
      const v = conv?.readSessionSnapshot?.(call.conversationId)?.approval;
      if (v === 'allow-full') {
        return { value: 'allow', layer: '任务会话 approval（快照·模板物化）= allow-full', strength: 'full' };
      }
      if (v === 'allow' || v === 'allow-sandbox') {
        return { value: 'allow', layer: '任务会话 approval（快照·模板物化）' };
      }
      if (v === 'deny') {
        return { value: 'deny', layer: '任务会话 approval（快照·模板物化）' };
      }
      if (v === 'ask') {
        return { value: 'ask', layer: '任务会话 approval（快照·模板物化）= ask' };
      }
    }
    // 第一层：会话键（壳 = ConvSettingsShim / 宿主 = 服务，读面统一
    // effective——cr-1083 conv-scope 批1：无人桶恒 {}，与 cr-1079 续记的
    // 内联门同语义，上收到读取面单源）。cr-1261 会话层四档：allow-full →
    // full 强度；存量/旧前端 'allow' 读侧映射 allow-sandbox（保守——已有
    // 会话行为不变，写恒新词，零迁移同 cr-947 access/elevation 先例）。
    if (call.conversationId !== undefined) {
      const convSettings = ctx.get('convSettings', false) as
        | { effective(id: string): Record<string, string> }
        | undefined;
      const v = convSettings?.effective(String(call.conversationId)).approval;
      if (v === 'allow-full') {
        return { value: 'allow', layer: '会话键 approval（' + call.conversationId + '）= allow-full', strength: 'full' };
      }
      if (v === 'allow' || v === 'allow-sandbox' || v === 'ask' || v === 'deny') {
        return { value: v === 'allow-sandbox' ? 'allow' : v, layer: '会话键 approval（' + call.conversationId + '）' };
      }
    }
    // 第二层：Agent settings（settingsOf 两层合成——同 shell-tools limitsOf 形态）
    const agents = ctx.get('agents', false) as
      | { settingsOf?(id: string | undefined, name?: string): unknown }
      | undefined;
    const s = agents?.settingsOf?.(call.agentId, 'permission-gate') as
      | { onAsk?: unknown }
      | undefined;
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      const v = s.onAsk;
      if (v === 'allow' || v === 'ask' || v === 'deny') {
        return { value: v, layer: 'Agent 设置（agents/' + (call.agentId ?? '?') + '/permission-gate.json）' };
      }
    }
    // 第三层：全局层（config.json settings['permission-gate'].onAsk——与
    // Agent 侧 agents/<id>/permission-gate.json 同键命名空间）。此处直读
    // 而非依赖 settingsOf：壳侧 AgentsShim.settingsOf 只取 Agent 差异层
    // （全局层传 undefined），全局设置必须门行自读才在两侧同效。
    const config = ctx.get('config', false) as
      | { get<T>(key: string, fallback?: T): T | undefined }
      | undefined;
    const g = config?.get<unknown>('settings.permission-gate.onAsk');
    if (g === 'allow' || g === 'ask' || g === 'deny') {
      return { value: g, layer: '全局 config（config.json settings.permission-gate.onAsk）' };
    }
    return { value: 'ask', layer: '缺省（四层均未配置）' }; // 第四层：缺省问人（cr-1256——fail-closed 语义在无人桶 D7 格）
  }

  /**
   * 有人桶审批：open approval 卡（payload {tool,args,need} 对齐前端
   * pickApproval）→ 事件 + 轮询双保险等待 → 批准（scope run 记缓存）/
   * 拒绝 / 超时 / closed。close 兜底：等待面退出即终态（answered 未消费
   * 不会复活——防壳重启后悬置审批卡）。
   *
   * cr-1366 超时兜底：**只对「未确证有人」的 run 挂 deadline**——origin 缺席
   *（存量 uuid 会话，键形降级判有人但可能是任务会话）或 origin ≠ viewer（未来
   * 若放开无人路径）。open 带 noReplyDeadlineMs，轮询超龄即 close('timeout')，
   * closed 事件回流 observe → 拒（fail-closed：无人 = 不执行），不再永久挂死 run。
   * origin === 'viewer' = 确证用户直答，维持现状（无 deadline，等用户）。
   */
  async function askApproval(call: ToolCall): Promise<{ approved: boolean; scopeRun: boolean }> {
    const key = call.conversationId ?? call.agentId ?? 'gate';
    const degraded = call.origin !== 'viewer';
    const deadlineMs = Date.now() + NO_REPLY_TIMEOUT_MS;
    const record = ctx.durableInteraction.open({
      key,
      kind: 'approval',
      payload: {
        tool: call.name,
        args: call.args ?? {},
        need: approvalNeedText(call.name, call.args ?? {}),
        ...(degraded ? { noReply: true, noReplyDeadlineMs: deadlineMs } : {}),
      } as unknown as JsonValue,
      ...(call.toolCallId !== undefined ? { correlationId: call.toolCallId } : {}),
      ...(call.agentId !== undefined ? { owner: call.agentId } : {}),
    });
    return await new Promise((resolve) => {
      let done = false;
      const finish = (v: { approved: boolean; scopeRun: boolean }) => {
        if (done) return;
        done = true;
        clearInterval(poller);
        dispose();
        resolve(v);
      };
      const observe = (r: DurableInteraction) => {
        if (r.id !== record.id) return;
        if (r.state === 'answered') {
          const a = r.answer as ApprovalAnswer | null;
          finish({ approved: a?.approved === true, scopeRun: a?.scope === 'run' });
        } else if (r.state === 'closed') {
          finish({ approved: false, scopeRun: false });
        }
      };
      const dispose = () => {
        disposeReplied();
        disposeClosed();
      };
      const disposeReplied = ctx.on('durable-interaction/replied', observe);
      const disposeClosed = ctx.on('durable-interaction/closed', observe);
      const poller = setInterval(() => {
        const cur = ctx.durableInteraction.get(record.id);
        if (cur && cur.state !== 'pending') { observe(cur); return; }
        // 超时兜底（cr-1366）：未确证有人的 run——超龄 close('timeout')，
        // closed 事件回流 observe → 拒（fail-closed）。对 answered 幂等空操作。
        if (degraded && Date.now() > deadlineMs) {
          try { ctx.durableInteraction.close(record.id, 'timeout'); } catch { /* observe 半边兜底 */ }
        }
      }, 150);
    });
  }

  // veto（不调 next——工具不执行）。cr-1498：veto 路径同发 tool/after-execute
  // ——模型侧调用对（step/tool-call 行）已由 loop journalStep 落账，缺终值
  // 行则账本只见调用不见结果（本轮实证：两轮 4 次 pwsh 拒绝全无 result 行，
  // 复盘无证据）。cr-1315 同构断链的 gate 侧补齐（loop 硬闸侧已接）。不传
  // durationMs（未执行无耗时事实）；started 不发（无「开始」事实）。
  function veto(execution: ToolExecution, reason: string): ToolResult {
    const out: ToolResult = {
      ok: false,
      error: reason,
      output: { tool: execution.call.name, vetoedBy: 'permission-gate' },
    };
    ctx.emit('tool/after-execute', execution.call, out, undefined);
    return out;
  }

  // run 级批准缓存清理：run 边界（gate 同款形态——loop/before-run）
  ctx.on('loop/before-run', (_call: LoopRunCall, next: () => Promise<LoopRunResult>) => {
    runApproved.clear();
    return next();
  }, { description: '权限门：run 边界批准缓存失效' });

  // ---- 主门（tool/before-execute——决策序 0-5） ----
  ctx.on('tool/before-execute', async (execution: ToolExecution, next: () => Promise<ToolResult>) => {
    const def = ctx.tools.getWithOwner(execution.call.name);
    // 决策序 0：门视野外（无声明面）——零开销放行
    if (def === undefined || (def.risk === undefined && def.needPermission !== true)) {
      return next();
    }
    const call = execution.call;
    // 决策序 1：信任面——不可信建议恒 'ask'（覆盖，risk 恒 allow 不直通）
    const advice: 'allow' | 'ask' | 'deny' = trusted(def.owner)
      ? rawAdvice(def, call.args ?? {}, call)
      : 'ask';
    // 决策序 3/4：deny 直效（不可放宽）；allow 直通
    if (advice === 'deny') {
      return veto(execution, `工具 ${call.name} 自评风险 deny（自愿收紧）——权限门拒绝（设置不可放宽）。`);
    }
    if (advice === 'allow') return next();
    // 决策序 5：ask → 设置链先行（预授权在无人桶同样生效——问不出的
    // 问题不问，cr-1079 D7 修订：无人桶只压「要弹卡」这一格）
    const s = onAskOf(call);
    // 设置链 allow = 预授权通过（免弹卡）。注入 sandbox-access 而非
    // full-access（cr-1248 修订 cr-1082「通过即 full」为「知情通过即 full」：
    // 预授权放行的是「类别的执行」，运营者没看过具体命令——命令扫描/写
    // 白名单/readDeny 照拦。倒挂现场：含 $ 变量拼接的命令（risk 恒 ask）
    // 在 approval=allow 会话反而拿 full 免检，坦白的字面量命令却撞扫描）。
    if (s.value === 'allow') {
      // cr-1261 强度分流：会话键 allow-full → full-access（越沙箱自动生效
      // ——含 write 白名单/命令级扫描/readDeny 默认表；恒拦闸〔防自杀/授权
      // 工件写/accessDeny 控制面与凭据库〕不随 full 跳过）；其余 allow
      //（会话 allow-sandbox / Agent settings / 全局 config）维持 cr-1248
      // sandbox-access——持久预授权未看过具体命令，知情面不足 full。
      execution.call = { ...call, access: s.strength === 'full' ? 'full-access' : 'sandbox-access' };
      return next();
    }
    if (s.value === 'deny') {
      // cr-1217 面3：归因到裁决层 + 解锁指引——ISSUE-20 实证：不说明
      // 判定层的 deny 诱发 20+ 次盲试与自签旁路。
      return veto(execution, `工具 ${call.name} 的审批请求被设置拒绝——裁决层：${s.layer}。该调用被 risk 自评为 ask（不在工具的低风险自评面内），解锁需运营者把该层改为 allow/ask；Agent 不应自行改写 agents/<id>/permission-gate.json（授权工件，工具面恒禁写）。`);
    }
    // s = ask 且无应答者（respondersOf：self/agent~agent/g~member + uuid 任务
    // 会话（origin≠viewer）——问人不可达）→ fail-closed 拒（判定在设置链后
    // ——预授权层 allow 已放行）。cr-1366：读 origin，uuid 任务会话不再误判有人。
    if (!respondersOf(call.conversationId, call.origin)) {
      return veto(execution, `工具 ${call.name} 需要审批，但本会话无人类参与（机制/Agent 间/群会话）——问人不可达且未预授权（裁决层：${s.layer}=ask；会话键/Agent 设置/全局 config 任一层设 allow 可解锁——由运营者配置，Agent 不应自写授权文件），fail-closed 拒绝。`);
    }
    // s = ask：run 级缓存 → 审批卡
    // 缓存命中 = 本 run 已获人批准——与首批准同权注入 full-access（否则
    // base 档免问调用仍撞工具内沙箱墙，比首调用更严，违背「本轮全免」）
    if (call.runId !== undefined && runApproved.has(call.runId)) {
      // run 缓存命中 → sandbox-access（cr-1248：缓存兑现的是「本轮免再问」，
      // 后续命令与首条不同、人未逐条看过——边界检查照跑，与预授权同拍）
      execution.call = { ...call, access: 'sandbox-access' };
      return next();
    }
    const decision = await askApproval(call);
    if (!decision.approved) {
      return veto(execution, `工具 ${call.name} 的审批请求未获批准（拒绝/超时）——操作已取消。`);
    }
    if (decision.scopeRun && call.runId !== undefined) runApproved.add(call.runId);
    // 人审批 = 单次按 full 执行（ToolCall.access 合法来源第 3 处——契约
    // 承诺的审批注入位；否则 base 档审批通过后仍撞工具内沙箱墙）
    execution.call = { ...call, access: 'full-access' };
    return next();
  }, { description: '权限门：needPermission/risk 决策序（ask 上抛设置链+审批卡）' });

  /** 建议求值：risk 函数 throw 按 ask（fail-closed）；缺函数按等价映射。
   *  第二参透传执行身份（cr-1217 面1——per-Agent 白名单等自评输入）。 */
  function rawAdvice(def: { risk?: (args: Record<string, unknown>, call?: { agentId?: string }) => 'allow' | 'ask' | 'deny'; needPermission?: boolean }, args: Record<string, unknown>, call?: { agentId?: string }): 'allow' | 'ask' | 'deny' {
    if (def.risk === undefined) return def.needPermission === true ? 'ask' : 'allow';
    try {
      return def.risk(args, call);
    } catch {
      return 'ask'; // risk throw → ask（fail-closed 方向）
    }
  }
}


