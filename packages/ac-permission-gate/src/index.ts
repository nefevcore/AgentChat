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
//     > 全局 config settings['permission-gate'].onAsk〔持久两层同值域四档：
//     allow / allow-full / ask / deny——全局 cr-1688、Agent 层 cr-1759 并入〕
//     > 缺省 'ask'〔cr-1256 翻转 cr-1218——有人会话四层全空也弹卡问人；
//     fail-closed 语义由无人桶 D7 格承担〕）；s=allow 放行：allow-full 档
//     （会话键 cr-1261 / 持久两层 cr-1688 · cr-1759——用户显式选的全权，
//     越沙箱生效）注 full-access，其余
//     allow 注 sandbox-access（cr-1248
//     「知情通过即 full」——持久预授权免弹卡但保留沙箱检查；含无人桶：运营者
//     预授权，问不出的问题不问）/ s=deny 拒绝 /
//     s=ask → 不可达（humanReachOf === 'none'：self/agent~agent/群成员流/
//     任务·判定会话的 agent·event 轮——问人不可达，cr-1889）→ 拒（D7 fail-closed：
//     仅压「要弹卡」这一格，预授权层照常生效）；可达 → durableInteraction
//     approval 审批卡（未确证档挂 noReply 超时）→ 批准
//     （call/run）→ 变异 call.access='full-access' 放行（弹卡 payload 含
//     完整命令 = 知情授权，弹卡 full 注入点）/ 拒绝·超时 → 拒 / run 中止
//     （等待面与 call.signal 竞速，cr-1643）→ 卡片留存（可恢复检查点）+ 拒。
// run 级批准缓存：Map<runId>，loop/before-run 清（批准一次本轮 ask 全免）。
// 门缺席 = dontAsk 化（D9：沙箱边界轴照拦——workdir/命令级扫描在工具内）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { LoopRunCall, LoopRunResult } from 'ac-agent-loop';
import type { ToolCall, ToolExecution, ToolResult } from 'ac-tools';
import { humanReachOf, sessionOriginOf, widenToolsForGating, type HumanReach } from 'ac-agents'; // 人可达谓词（cr-1889：键形 + 会话身份 + 说话人三事实派生）+ 会话身份归一 + 门控用工具名合成（段门控）
import { pickLayered, settingLayers, type SettingHit } from 'ac-agents-core'; // 设置分层解析单源（cr-1561）
import { NO_REPLY_TIMEOUT_MS } from 'ac-durable-interaction';
import type { JsonValue, DurableInteraction } from 'ac-durable-interaction';
import { approvalNeedText } from './notice.ts';
import { DEFAULT_ON_ASK, ON_ASK_FULL_VALUE, PERMISSION_GATE_UNIT } from './global-config.ts';
import { approvalTierOf, buildApprovalSection, type ApprovalReach } from './approval-section.ts'; // ENV_APPROVAL 段正文纯函数（cr-2039）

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

export const inject = ['tools', 'durableInteraction', 'agentLoop']; // agentLoop：ENV_APPROVAL 段注册（cr-2039）

/** 门的三值裁决（allow 的强度档另计——AllowStrength） */
type OnAsk = 'allow' | 'ask' | 'deny';

/** allow 的强度档（cr-1261）：sandbox = 免卡注 sandbox-access（cr-1248）；
 *  full = 免卡注 full-access——三层的 allow-full 合法（用户显式选择的全权：
 *  会话键是此刻的知情面，Agent / 全局层是运营者的持久裁决）。 */
type AllowStrength = 'sandbox' | 'full';

/** 设置链合成值（cr-1561：三值 + 可选强度档——候选归一与 pickLayered 的交换形状） */
type ResolvedOnAsk = { value: OnAsk; strength?: AllowStrength };

/**
 * 值域史（cr-1261 会话层四档——allow 拆 allow-sandbox/allow-full；持久两层〔Agent /
 * 全局〕四档同值域——全局 cr-1688、Agent 层 cr-1759 并入，推翻 cr-1261「持久层
 * 无 full 档」；allow = sandbox 档强度——cr-1248 持久预授权语义不变）。
 * 持久层词（cr-1759 并源，此前 Agent / 全局各一份归一函数）：三值 + allow-full
 *（显式选的全权预授权）；不认的词 = undefined（跳层继续向下）。
 */
const unitOnAsk = (v: unknown): ResolvedOnAsk | undefined =>
  v === ON_ASK_FULL_VALUE ? { value: 'allow', strength: 'full' }
    : v === 'allow' || v === 'ask' || v === 'deny' ? { value: v } : undefined;

/** 会话层词：持久域 + 存量 allow-sandbox 别名（读侧映射 allow-sandbox → 沙箱档，cr-1261）——
 *  会话值域 ⊇ 持久值域由复用保证，不靠人肉同步 */
const sessionOnAsk = (v: unknown): ResolvedOnAsk | undefined =>
  v === 'allow-sandbox' ? { value: 'allow' } : unitOnAsk(v);

/** 受沙箱约束的文件 / 命令工具（路径轴事实只在它们在场时给——白名单单源 ENV_WORKDIR 段，引段名不复述） */
const SANDBOX_GATED_TOOLS: ReadonlySet<string> = new Set(['read', 'write', 'edit', 'glob', 'grep', 'pwsh', 'bash']);

/** 裁决链的身份输入（ToolCall 子集）：门按 call 读、ENV_APPROVAL 段按 request 读——同一条链（cr-2039） */
type GateIdentity = Pick<ToolCall, 'agentId' | 'conversationId' | 'sessionOrigin' | 'origin'>;



/** approval answer 形状（前端 ApprovalBar respondApproval 同源：approved=true 携 scope） */
interface ApprovalAnswer { approved?: boolean; scope?: unknown }

export function apply(ctx: Context, options: PermissionGateRowOptions = {}) {
  // run 级批准缓存：runId → true（scope=run 的批准面；before-run 清）
  const runApproved = new Set<string>();

  // ---- ENV_APPROVAL 段（cr-2039；cr-2038 原名 GUIDELINES_SANDBOX）：[审批档位] 是环境事实
  //（与 [平台环境] / [模型能力] 同类）——按会话现算生效档位 + 裁决层（门的同一裁决链
  // onAskOf：会话键 > Agent > 全局 > 缺省，子任务 / 入向臂读会话快照）+ 人可达（会话级）。
  // 门控 = 面内有受门管辖的工具（risk / needPermission 声明——决策序 0 的同一判据；程序化
  // 面经 widenToolsForGating 展开）；路径轴事实只在受沙箱约束的文件 / 命令工具在场时给。
  // 档位变 → 正文变 → sectionTexts 漂移 → ③ 重算（ac-shell-conversation），无需单独指纹键。
  ctx.agentLoop.registerPromptSection({
    name: 'ENV_APPROVAL',
    text: (request) => {
      const names = widenToolsForGating(ctx, request.agent, request.conversationId, request.tools);
      const gated = names.some((n) => {
        const def = ctx.tools.getWithOwner(n);
        return def !== undefined && (def.risk !== undefined || def.needPermission === true);
      });
      if (!gated) return '';
      const s = onAskOf({ agentId: request.agent, conversationId: request.conversationId, sessionOrigin: request.sessionOrigin });
      return buildApprovalSection({
        tier: approvalTierOf(s),
        layer: s.layer,
        reach: reachOfSession(request),
        sandboxTools: names.some((n) => SANDBOX_GATED_TOOLS.has(n)),
      });
    },
  }, 'ac-permission-gate');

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
   * 裁决臂键（cr-1889）：'subagent' = 同壳子任务臂（cr-1394 只认发起会话快照）/
   * 'inbound' = 任务会话快照臂（cr-1495 模板物化）；undefined = 标准链。键 = 会话身份
   * call.sessionOrigin——事件轮（timer / job）落进 subagent 会话时 origin 是事件词，
   * 按 origin 判臂会漏到标准链吃 Agent 层 allow（压顶撤销后暴露）。换代窗口在途
   * run 无 sessionOrigin → 退回 call.origin ∈ {subagent, inbound}（压顶时代等价旧判定）。
   */
  function armOf(call: GateIdentity): 'subagent' | 'inbound' | undefined {
    if (call.sessionOrigin === 'subagent' || call.sessionOrigin === 'inbound') return call.sessionOrigin;
    if (call.sessionOrigin !== undefined) return undefined;
    return call.origin === 'subagent' || call.origin === 'inbound' ? call.origin : undefined;
  }

  /**
   * 设置链合成（cr-1079 四层，cr-1561 收口到设置分层解析单源）：会话键
   * approval（convSettings——第一层）> Agent settings ['permission-gate'].onAsk
   *（settingsOf——第二层）> 全局 config settings['permission-gate'].onAsk
   *（第三层）> 缺省 'ask'（第四层，cr-1256——有人会话四层全空弹卡问人；
   * fail-closed 由无人桶 D7 格承担）。非法值回落下一层（回落方向——非
   * 'allow'）。会话层多一个存量 allow-sandbox 读侧映射、持久两层同值域
   * （cr-1759）——归一放候选构造处。
   * cr-1217 面3：返回裁决层标签——veto 文案归因（Agent 被 deny 时知道
   * 是谁拒的、去哪解锁，不再盲试——ISSUE-20 实证 20+ 次盲试的根因）。
   */
  function onAskOf(call: GateIdentity): { value: OnAsk; layer: string; strength?: AllowStrength } {
    const cid = call.conversationId;
    const arm = armOf(call);
    const snapshotApprovalOf = (uuid: string): string | undefined => {
      const conv = ctx.get('conversation', false) as
        | { readSessionSnapshot?(uuid: string): { approval?: string } | undefined }
        | undefined;
      return conv?.readSessionSnapshot?.(uuid)?.approval;
    };
    // 第〇层（cr-1393）：同壳子任务的审批**对齐发起会话**——spawn 时把发起
    // 会话的 approval 固化进会话快照（sessions/<uuid>/session.json），此处
    // 读快照作会话层（行缺席 = 无此层，走原链）。快照**无 approval** 时也走
    // 原链——发起会话没设过的，子任务按 Agent 层裁决（与 spawn 前的直觉一致）。
    // 未设 / ask（cr-1394 收紧）：**视为 ask**，不再落回 Agent 层——子任务只做
    // 发起会话明确授权过的事。Agent 层 onAsk:allow 是运营者给「有人会话免
    // 弹卡」的配置，不构成对无人委派的授权；未设即未授权，由不可达 D7 格
    // fail-closed（humanReachOf 判不可达 → veto）。
    // 臂键（cr-1889）：call.sessionOrigin——会话身份；换代窗口在途 run 缺席 → 退回
    // call.origin ∈ {subagent, inbound}（压顶时代 origin 即身份，等价旧判定）
    if (arm === 'subagent' && cid !== undefined) {
      const v = snapshotApprovalOf(cid);
      const r = sessionOnAsk(v);
      if (r !== undefined) return { ...r, layer: '发起会话 approval（快照）' + (v === 'allow-full' ? ' = allow-full' : '') };
      return { value: 'ask', layer: '发起会话 approval（快照）' + (v === 'ask' ? '' : '未设——') };
    }
    // cr-1495 任务会话快照臂（inbound 物化消费端）：入向 dispatch 的模板
    // approval 经信封 meta 首见固化进会话快照（cr-1403 载体链既有），此处
    // 消费。快照带值 → 按值裁决；未带 → 走原链（模板未声明不改既有行为——
    // 区别于 subagent 臂的 cr-1394 收紧语义：模板是运营者通道配置，不是
    // 发起会话的临时授权面）。
    if (arm === 'inbound' && cid !== undefined) {
      const v = snapshotApprovalOf(cid);
      const r = sessionOnAsk(v);
      if (r !== undefined) {
        return { ...r, layer: '任务会话 approval（快照·模板物化）' + (v === 'allow-full' || v === 'ask' ? ' = ' + v : '') };
      }
    }
    // 第一~四层：标准链。归一在候选构造处（cr-1561）：会话键四档（allow-full
    // → full 强度；存量 / 旧前端 'allow' 读侧映射 allow-sandbox——保守，已有
    // 会话行为不变，写恒新词，零迁移同 cr-947 先例；读面 effective——cr-1083
    // 无人桶恒 {}）> Agent 层 > 全局层（持久两层同值域四档，allow-full =
    // 全权预授权——全局 cr-1688 / Agent 层 cr-1759，同一归一函数）。会话键
    // 候选自构（层名附 full 档标注）；分 Agent / 全局两候选——归因到具体层
    // 是 cr-1217 面3 的解锁指引依据。
    const layers = settingLayers(ctx, { agentId: call.agentId, conversationId: cid });
    const sess = cid !== undefined ? layers.session().approval : undefined;
    const hit: SettingHit<ResolvedOnAsk> = pickLayered<ResolvedOnAsk>([
      { layer: '会话键 approval（' + cid + '）' + (sess === ON_ASK_FULL_VALUE ? ' = allow-full' : ''), value: sessionOnAsk(sess) },
      ...layers.chain(PERMISSION_GATE_UNIT, 'onAsk', { normalize: unitOnAsk }),
    ], undefined, { value: DEFAULT_ON_ASK }, '缺省（四层均未配置）'); // 第四层：缺省问人（cr-1256）
    return { ...hit.value, layer: hit.layer };
  }

  /**
   * 可达桶审批：open approval 卡（payload {tool,args,need} 对齐前端
   * pickApproval）→ 事件 + 轮询双保险等待 → 批准（scope run 记缓存）/
   * 拒绝 / 超时 / closed。close 兜底：等待面退出即终态（answered 未消费
   * 不会复活——防壳重启后悬置审批卡）。
   *
   * cr-1366 超时兜底 → cr-1889 三档：**只对「未确证可达」档挂 deadline**（uuid ∧
   * 会话身份快照缺席 ∧ source=user——有人在说、身份未确证，裁决 #6）。open 带
   * noReplyDeadlineMs，轮询超龄即 close('timeout')，closed 事件回流 observe → 拒
   *（fail-closed），不再永久挂死 run。确证可达（pair 含 user / sessionOrigin=direct /
   * 任务·判定会话里 source=user）= 无 deadline 等用户；不可达档到不了这里（主门 veto）。
   *
   * cr-1643 甲：等待面与 call.signal 竞速——run 的中止（用户 stop）到达即
   * 以 aborted 退出并 close('aborted')。此前等待面不看 signal：loop 停在
   * mapLimit 的 Promise.all 上，走不到步边界的中止检查——等审批处 stop 无效
   *（run 不收束、串行化门不释放、后续消息全排队）。进入前 signal 已中止 →
   * 不开卡直接返回。批准先于中止到达（finish 已落定）→ 中止不关卡（在途
   * 批准语义不变）。**甲（对齐 CLI）已翻回乙 A′（cr-1643 I2）**：中止不关
   * 卡片——stop = 在审批点暂停，卡片是可恢复检查点，批准到达后由续跑 run
   * 以回放步兑现。
   */
  async function askApproval(call: ToolCall): Promise<{ approved: boolean; scopeRun: boolean; aborted?: boolean }> {
    const key = call.conversationId ?? call.agentId ?? 'gate';
    const decision = await askApprovalOf(key, call);
    // cr-1679：正常路径批准即兑现——close('consumed')。此前只有回放步的兑现
    // 分支关卡，等待方直接放行的批准让卡永远停在 answered：壳重启后
    // replayAnsweredApprovals 把它当「停机期间答复、无人兑现」重放续跑事件
    //（用户活体：正常审批通过的会话完成后、过一段时间有重启就再触发一次，
    // 工具二次执行）。I4「一次批准恰被一次执行兑现」在等待方路径同样成立。
    // 不在 finish 里关：finish 对 aborted / closed / 拒绝同样调用——拒绝由分流
    // 器关卡，中止不关卡（检查点留存，I2）。附着的多个等待方在同一 replied 扇出
    // 里各自 finish；随后的 closed 事件到达时 done 已落定，不改变其结论。
    if (decision.approved === true && decision.aborted !== true) {
      try { ctx.durableInteraction.close(decision.recordId, 'consumed'); } catch { /* 尽力对账 */ }
    }
    return { approved: decision.approved, scopeRun: decision.scopeRun, ...(decision.aborted !== undefined ? { aborted: decision.aborted } : {}) };
  }

  async function askApprovalOf(key: string, call: ToolCall): Promise<{ approved: boolean; scopeRun: boolean; aborted?: boolean; recordId: string }> {
    if (call.signal?.aborted === true) return { approved: false, scopeRun: false, aborted: true, recordId: '' };
    // §3.2 按身份附着（I3）：同身份（会话键 + 工具名 + 参数深等）的未关闭卡
    // 在场 → 复用该记录（等待方挂到它的 replied / closed 上），不开新卡。覆盖
    // 两种重发：同 run 内模型重复发问、中断后的新 run 重发（卡片是会话事实）。
    const identity = JSON.stringify(call.args ?? {});
    const existing = ctx.durableInteraction.listOpen({ kind: 'approval', key }).find((r) => {
      const p = r.payload as { tool?: string; args?: unknown } | null | undefined;
      const pArgs: unknown = p?.args;
      return p?.tool === call.name && JSON.stringify(pArgs ?? {}) === identity;
    });
    if (existing !== undefined) return { recordId: existing.id, ...(await waitForDecision(existing, call)) };
    const record = ctx.durableInteraction.open({
      key,
      kind: 'approval',
      payload: {
        tool: call.name,
        args: call.args ?? {},
        need: approvalNeedText(call.name, call.args ?? {}),
        // cr-1889：仅未确证可达档挂 noReply deadline（确证可达无期限等用户；裁决 #6）
        ...(reachOf(call) === 'unconfirmed' ? { noReply: true, noReplyDeadlineMs: Date.now() + NO_REPLY_TIMEOUT_MS } : {}),
        // cr-1643 乙：检查点标记（I2 / I6）——同一步的多个审批调用同组（step
        // = 归组键），stop 后卡片留作可恢复检查点；升级前遗留 answered 记录
        // 无此键，永不兑现（D6——防历史批准被当授权重放）
        ...(call.runId !== undefined && call.toolCallId !== undefined
          ? { checkpoint: { run: call.runId, step: call.step ?? -1, toolCallId: call.toolCallId } }
          : {}),
      } as unknown as JsonValue,
      ...(call.toolCallId !== undefined ? { correlationId: call.toolCallId } : {}),
      ...(call.agentId !== undefined ? { owner: call.agentId } : {}),
    });
    return { recordId: record.id, ...(await waitForDecision(record, call)) };
  }

  /**
   * 等待面（cr-1643 乙：开卡与附着共用）：事件 + 轮询双保险等待 → 批准（scope
   * run 记缓存）/ 拒绝 / 超时 / closed / run 中止（aborted——乙不关卡，卡片留作
   * 可恢复检查点）。
   */
  async function waitForDecision(record: DurableInteraction, call: ToolCall): Promise<{ approved: boolean; scopeRun: boolean; aborted?: boolean }> {
    awaiting.add(record.id);
    // 超时兜底只对开卡时未确证有人的记录生效（cr-1366——payload 带 noReply
    // 即当时是 degraded；附着到别人的卡不重置 deadline）
    const degraded = (record.payload as { noReply?: unknown } | null)?.noReply === true;
    const deadlineMs = (record.payload as { noReplyDeadlineMs?: unknown } | null)?.noReplyDeadlineMs as number | undefined ?? 0;
    return await new Promise((resolve) => {
      let done = false;
      const finish = (v: { approved: boolean; scopeRun: boolean; aborted?: boolean }) => {
        if (done) return;
        done = true;
        awaiting.delete(record.id);
        clearInterval(poller);
        call.signal?.removeEventListener('abort', onAbort);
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
      // 行卸载 / 壳收束（ctx 失活）时的等待方清理：此前仅靠 finish 清 poller——
      // 无人 abort 的 dispose（壳被 idle 收割、测试 teardown）会让轮询回调访问
      // 已失活的 ctx 服务而抛未捕获异常，Promise 永久悬挂。effect 随 fiber 回收。
      ctx.fiber.effect(() => () => { finish({ approved: false, scopeRun: false, aborted: true }); }, 'gate.approval-wait');
      // cr-1643：中止竞速——run 的 abort 到达即退出等待（等待方让位）。乙 A′
      //（I2）：**不关卡片**——stop = 在审批点暂停，卡片留作可恢复检查点，
      // 批准到达由 §3.4 分流唤起续跑。done 已落定（批准/拒绝先到）则不动。
      const onAbort = () => {
        if (done) return;
        finish({ approved: false, scopeRun: false, aborted: true });
      };
      call.signal?.addEventListener('abort', onAbort, { once: true });
      const poller = setInterval(() => {
        const cur = ctx.durableInteraction.get(record.id);
        if (cur && cur.state !== 'pending') { observe(cur); return; }
        // 超时兜底（cr-1366）：未确证有人的 run——超龄 close('timeout')，
        // closed 事件回流 observe → 拒（fail-closed）。对 answered 幂等空操作。
        if (degraded && Date.now() > deadlineMs) { // deadlineMs 取自记录（附着形态沿用原卡时刻）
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

  // ---- 批准到达的分流（cr-1643 乙 §3.4）----
  // 有附着等待方 → 等待方处理（replied 事件同步扇出，等待方先注册——此处只
  // 处理「无等待方」：原 run 已在审批点被中断、卡片留作检查点）。步级齐备
  // 判定（I6 / D7）：同 checkpoint.{run, step} 的全部审批卡 state ≠ pending
  // ∧ 至少一张 answered-批准 → 恰一个续跑事件，批准的调用在同一条 assistant
  // 消息里整体回放。拒绝也推进齐备（其余卡都已答复时由拒绝触发唤起——已批准
  // 的调用照常兑现，被拒的不在 items 里）。
  const awaiting = new Set<string>(); // 有在途等待方的交互 id
  ctx.on('durable-interaction/replied', (record: DurableInteraction) => {
    if (record.kind !== 'approval' || awaiting.has(record.id)) return;
    try {
      const item = redeemableOf(record);
      const itemOk = item !== null && record.state === 'answered' && (record.answer as ApprovalAnswer | null)?.approved === true;
      const siblings = siblingCardsOf(record);
      const allAnswered = siblings.every((r) => r.state !== 'pending');
      const anyApproved = siblings.some((r) => r.state === 'answered' && (r.answer as ApprovalAnswer | null)?.approved === true && redeemableOf(r) !== null);
      if (itemOk && allAnswered && anyApproved) {
        const conversation = ctx.get('conversation', false) as
          | { deliver(agentId: string, text: string, options: Record<string, unknown>): Promise<unknown> }
          | undefined;
        if (conversation !== undefined) {
          const cp = (record.payload as { checkpoint?: { run?: string; step?: number } } | null)?.checkpoint;
          const items = siblings.filter((r) => r.state === 'answered' && (r.answer as ApprovalAnswer | null)?.approved === true && redeemableOf(r) !== null)
            .map((r) => ({ id: r.id, tool: String((r.payload as { tool?: unknown }).tool), args: (r.payload as { args?: unknown }).args, toolCallId: String(redeemableOf(r)?.toolCallId), scope: (r.answer as ApprovalAnswer).scope }));
          void conversation.deliver(
            record.owner ?? record.key,
            approvalNotice(items),
            { origin: 'interaction', conversationId: record.key, delivery: 'queue', requestId: 'approval-' + cp?.run + '-' + cp?.step + '-' + Math.random().toString(36).slice(2, 8), meta: { approval: { run: cp?.run, step: cp?.step, items } } },
          ).catch(() => undefined);
        }
      }
      // 无等待方的拒绝 → 关卡（乙：拒绝即终止，不唤起）
      if (record.state === 'answered' && (record.answer as ApprovalAnswer | null)?.approved !== true) {
        try { ctx.durableInteraction.close(record.id, 'rejected'); } catch { /* 尽力 */ }
      }
    } catch { /* 分流面尽力而为——记录状态兜底 */ }
    }, { description: '审批答复分流：步级齐备 → 续跑事件；拒绝 → 关卡' });

  /** 续跑通知正文（落 context 行、进模型回放）——已批准的工具名清单 + 被拒的 */
  function approvalNotice(items: Array<{ tool: string }>): string {
    return `[系统通知] 用户已批准此前被中断的工具调用 ${items.map((i) => i.tool).join('、')}，已按批准执行，结果见随后的工具结果；请继续之前的任务。`;
  }

  /** 交互记录 → 可兑现项（null = 无检查点 / 非本面卡） */
  function redeemableOf(record: DurableInteraction): { toolCallId: string } | null {
    const cp = (record.payload as { checkpoint?: unknown } | null)?.checkpoint;
    if (cp === null || cp === undefined || typeof cp !== 'object') return null;
    const c = cp as { run?: unknown; toolCallId?: unknown };
    return typeof c.toolCallId === 'string' ? { toolCallId: c.toolCallId } : null;
  }

  /** 记录的 checkpoint（null = 无 / 形状不合法——升级前记录、宿主直调） */
  function checkpointOf(record: DurableInteraction): { run: string; step: number; toolCallId: string } | null {
    const payload = record.payload as { checkpoint?: unknown } | null | undefined;
    const cp = payload?.checkpoint;
    if (cp === null || typeof cp !== 'object') return null;
    const c = cp as { run?: unknown; step?: unknown; toolCallId?: unknown };
    return typeof c.run === 'string' && typeof c.toolCallId === 'string'
      ? { run: c.run, step: typeof c.step === 'number' ? c.step : -1, toolCallId: c.toolCallId }
      : null;
  }

  /** 同 checkpoint 组的全部审批卡（含自身；无 checkpoint 的卡自成一组） */
  function siblingCardsOf(record: DurableInteraction): DurableInteraction[] {
    const cp = checkpointOf(record);
    if (cp === null) return [record];
    return ctx.durableInteraction.list({ kind: 'approval', key: record.key }).filter((r) => {
      const c = checkpointOf(r);
      return c !== null && c.run === cp.run && c.step === cp.step;
    });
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
    // cr-1643 乙 §3.3 兑现分支：回放步的调用带 meta.approvalOf——按交互 id
    // 兑现此前被中断、已获批准的调用。校验（任一不满足 → veto「批准已失效」）：
    // 记录 answered ∧ 批准 ∧ 未关闭 ∧ 带 checkpoint ∧ 身份一致（工具名 / 参数 /
    // owner / key）。兑现即 close('consumed')（I4：一次批准恰被一次执行兑现——
    // 与后续决策序是否放行无关：工具此时自评 deny 则拒绝生效、批准作废）。
    const approvalOf = typeof call.meta?.approvalOf === 'string' ? call.meta.approvalOf : undefined;
    let redeemed = false;
    if (approvalOf !== undefined) {
      const rec = ctx.durableInteraction.get(approvalOf);
      const payload = rec?.payload as { tool?: string; args?: unknown; checkpoint?: unknown } | null | undefined;
      const cp = payload?.checkpoint as { run?: unknown; step?: unknown; toolCallId?: unknown } | null | undefined;
      const cpOk = cp !== null && cp !== undefined && typeof cp === 'object'
        && typeof cp.run === 'string' && typeof cp.toolCallId === 'string';
      const a = rec?.answer as ApprovalAnswer | null | undefined;
      const recArgs: unknown = payload?.args;
      const sameIdentity = rec !== undefined
        && payload?.tool === call.name
        && JSON.stringify(recArgs ?? {}) === JSON.stringify(call.args ?? {})
        && rec.owner === call.agentId
        && rec.key === (call.conversationId ?? call.agentId ?? 'gate');
      if (rec === undefined || rec.state !== 'answered' || a?.approved !== true || cpOk === false
        || sameIdentity === false) {
        return veto(execution, `工具 ${call.name} 的批准已失效或已被兑现（interaction ${approvalOf} 不在场 / 非 answered-批准 / 无检查点标记 / 身份不一致）——操作已取消。`);
      }
      try { ctx.durableInteraction.close(approvalOf, 'consumed'); } catch { /* 尽力对账 */ }
      redeemed = true;
    }
    // 决策序 1：信任面——不可信建议恒 'ask'（覆盖，risk 恒 allow 不直通）
    const advice: 'allow' | 'ask' | 'deny' = trusted(def.owner)
      ? rawAdvice(def, call.args ?? {}, call)
      : 'ask';
    // 决策序 3/4：deny 直效（不可放宽）；allow 直通
    if (advice === 'deny') {
      return veto(execution, `工具 ${call.name} 自评风险 deny（自愿收紧）——权限门拒绝（设置不可放宽）。`);
    }
    if (advice === 'allow') return next();
    // cr-1643 乙：兑现分支已关卡（redeemed）——决策序照走（工具自评 deny 则
    // 拒绝生效、批准作废；卸载 → unknown tool），放行时注入 full-access
    if (redeemed) {
      execution.call = { ...call, access: 'full-access' };
      return next();
    }
    // 决策序 5：ask → 设置链先行（预授权在无人桶同样生效——问不出的
    // 问题不问，cr-1079 D7 修订：无人桶只压「要弹卡」这一格）
    const s = onAskOf(call);
    // 设置链 allow = 预授权通过（免弹卡）。注入 sandbox-access 而非
    // full-access（cr-1248 修订 cr-1082「通过即 full」为「知情通过即 full」：
    // 预授权放行的是「类别的执行」，运营者没看过具体命令——命令扫描/写
    // 白名单/readDeny 照拦。倒挂现场：含 $ 变量拼接的命令（risk 恒 ask）
    // 在 approval=allow 会话反而拿 full 免检，坦白的字面量命令却撞扫描）。
    if (s.value === 'allow') {
      // 强度分流：allow-full 档（会话键 cr-1261 / Agent 层与全局 config
      // cr-1688 · cr-1759）→ full-access（越沙箱自动生效——含 write 白名单/
      // 命令级扫描/readDeny 默认表；恒拦闸〔防自杀/授权工件写/accessDeny
      // 控制面与凭据库〕不随 full 跳过）；其余 allow（会话 allow-sandbox /
      // 持久两层的 allow）维持 cr-1248 sandbox-access——沙箱档预授权未看过
      // 具体命令，知情面不足 full。
      execution.call = { ...call, access: s.strength === 'full' ? 'full-access' : 'sandbox-access' };
      return next();
    }
    if (s.value === 'deny') {
      // cr-1217 面3：归因到裁决层 + 解锁指引——ISSUE-20 实证：不说明
      // 判定层的 deny 诱发 20+ 次盲试与自签旁路。
      return veto(execution, `工具 ${call.name} 的审批请求被设置拒绝——裁决层：${s.layer}。该调用被 risk 自评为 ask（不在工具的低风险自评面内），解锁需运营者把该层改为 allow/ask；Agent 不应自行改写 agents/<id>/permission-gate.json（授权工件，工具面恒禁写）。`);
    }
    // s = ask 且人不可达（humanReachOf：self / agent~agent / 群成员流〔裁决 #4：群恒不
    // 开卡〕/ 任务·判定会话的 agent·event 轮——问人不可达，cr-1889 三事实派生）→
    // fail-closed 拒（判定在设置链后——预授权层 allow 已放行）。任务 / 判定会话里
    // 运营者刚说话（source=user）不再误判无人（修 H1 / H2）。
    if (reachOf(call) === 'none') {
      // cr-1765：解锁指引按裁决臂分叉——同壳子任务臂（cr-1394）只认 spawn 时
      // 固化的发起会话 approval 快照，不读 Agent / 全局层（「任一层设 allow
      // 可解锁」对它是假话：运营者改了也无效，Agent 据此盲等）；标准链臂
      // 才是三层任一。臂键 = armOf（sessionOrigin，换代窗口退 origin）。
      const unlock = armOf(call) === 'subagent'
        ? '本臂只认 spawn 时固化的发起会话 approval 快照（同壳子任务对齐发起会话授权，cr-1394）——Agent / 全局层不参与；解锁 = 发起会话「工具审批」设 allow 后重新 spawn'
        : '会话键/Agent 设置/全局 config 任一层设 allow 可解锁';
      return veto(execution, `工具 ${call.name} 需要审批，但本会话无人类参与（机制/Agent 间/群会话）——问人不可达且未预授权（裁决层：${s.layer}=ask；${unlock}——由运营者配置，Agent 不应自写授权文件），fail-closed 拒绝。`);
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
    if (decision.aborted === true) {
      // cr-1643：等审批处 run 被中断——工具确定未执行（门在工具体之前），
      // 卡片仍待处理（I2：stop 不关卡——审批点暂停，批准后自动续跑）。veto
      // 路径补发 after-execute（cr-1498）→ 账本落显式「未执行」结果行，读侧
      // 不再合成「结果未知」。
      return veto(execution, `工具 ${call.name} 的审批等待期间 run 被中断（stop/中止）——工具未执行；审批卡仍待处理，批准后自动续跑。`);
    }
    if (!decision.approved) {
      return veto(execution, `工具 ${call.name} 的审批请求未获批准（拒绝/超时）——操作已取消。`);
    }
    if (decision.scopeRun && call.runId !== undefined) runApproved.add(call.runId);
    // 人审批 = 单次按 full 执行（ToolCall.access 合法来源第 3 处——契约
    // 承诺的审批注入位；否则 base 档审批通过后仍撞工具内沙箱墙）
    execution.call = { ...call, access: 'full-access' };
    return next();
  }, { description: '权限门：needPermission/risk 决策序（ask 上抛设置链+审批卡）' });

  /** 群名册面软取（可达判定两处共用——reachOf 按 call、reachOfSession 按会话） */
  function groupFaceOf(): { get(id: string): { members?: readonly string[] } | undefined } | undefined {
    return ctx.get('group', false) as
      | { get(id: string): { members?: readonly string[] } | undefined }
      | undefined;
  }

  /** 会话级可达（ENV_APPROVAL 段用，cr-2039）：按会话身份 + 键形判「运营者在本会话发言时
   *  问得到人吗」——不带本轮说话人（段正文须 per-run 稳定；per-run 分档见 reachOf）。
   *  humanReachOf 判不可达（群成员流 / 无会话键）= none；可达且会话身份为任务 / 子任务 /
   *  入向 = delegated（机制轮问不到人）；其余 = human。 */
  function reachOfSession(request: { conversationId?: string; sessionOrigin?: string }): ApprovalReach {
    const group = groupFaceOf();
    const reachable = humanReachOf(request.conversationId, {
      ...(request.sessionOrigin !== undefined ? { sessionOrigin: request.sessionOrigin } : {}),
      source: 'user',
      ...(group !== undefined ? { group } : {}),
    }) !== 'none';
    if (!reachable) return 'none';
    const origin = sessionOriginOf(request.sessionOrigin);
    return origin !== undefined && origin !== 'direct' ? 'delegated' : 'human';
  }

  /** 可达档（cr-1889）：键形 + 会话身份（call.sessionOrigin）+ 本轮说话人（call.source）
   *  经 ac-agents humanReachOf 派生；群成员流键面与普通 pair 同形——名册语义问 ctx.group
   *（壳 GroupShim 软取 use-time：行缺席退词法，成员流不含 user 段同判不可达）。 */
  function reachOf(call: ToolCall): HumanReach {
    // 换代窗口（cr-1889 §3.2）：旧壳在途 run 的 ToolCall 两新位皆缺 → 退回压顶时代
    //「origin 即身份」：viewer/direct 视作用户直答（有人）；task / subagent / inbound 无人；
    // 机制词 / 缺席 = 快照缺席档、说话人未知按 fail-closed 判无人（未知 ≠ 确认有人，H5）。
    // 新壳恒带两位（loop 装配 request.sessionOrigin / source），不走此支。
    const legacy = call.sessionOrigin === undefined && call.source === undefined;
    const sessionOrigin = legacy ? sessionOriginOf(call.origin) : call.sessionOrigin;
    const source = legacy ? (sessionOrigin === 'direct' ? 'user' : 'agent') : call.source;
    return humanReachOf(call.conversationId, {
      ...(sessionOrigin !== undefined ? { sessionOrigin } : {}),
      ...(source !== undefined ? { source } : {}),
      ...(groupFaceOf() !== undefined ? { group: groupFaceOf()! } : {}),
    });
  }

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


