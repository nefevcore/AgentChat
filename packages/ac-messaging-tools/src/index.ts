// ============================================================
// ac-messaging-tools —— Agent 协作工具行
//
// src 轨道映射（agent-tools 七件，地图 §3.2）：
//   send_agent      → ctx.conversation.deliver(sender:'agent')——
//                     串行化门/steer 注入/queue 链跑全由会话状态机
//                     承担；wait=true = 等独立 run 拿回复
//   send_group      → ctx.group.send（可选能力：群行未装时报错）
//   list_agents     → ctx.agents.list（Agent 是数据）
//   list_groups     → ctx.group.listForAgent（执行身份定"自己"）
//   read_agent_info → ctx.agents.get（model/provider/settings 仅自查——
//                     查他人不暴露模型配置，src 脱敏语义；自查 model 为生效模型
//                     〔conversation.modelRefFor〕）
//   list_models     → ctx.llm.stats 软取（连接池可用模型 name@model 全形 + 不健康连接——
//                     独立工具名自解释，spawn_subagent / define_executor 的 model 取值不必靠引导语指路；
//                     附各连接说明 connections——运营者写的来源 / 定位 / 禁忌，选模型据此取舍；
//                     附提供商额度 quota——ac-quota 纯库按连接查余额 / 订阅窗口，凭据走 ctx.credentials
//                     垫片 getGlobal(pool:<名>)，与宿主 quota/check RPC 同源（cr-2112））
//   update_agent_profile → ctx.agentStore 落盘（可选能力）+ ctx.agents
//                     覆盖注册；persona 写 Agent 目录 AGENTS.md（文档
//                     唯一写口）并挂载人设装载；改他人需 admin 能力
//
// 关键不变量：
//   · 执行身份读 call.agentId（无身份工厂烘焙）；来源标签由信封 sender + name 标注。
//     read_agent_info 不带"我对其印象"（preview 记忆键 = conversationId 会话桶，无 per-target 印象桶）。
//   · send_agent 可投虚拟 Agent（viewer）：放行投递并明确引导"无自动回复，不要等待"——
//     拒绝会制造幽灵等待（wait=true 等一个永不存在的回复），放行更贴合"掷骰随机选目标"等前端交互。
//   · 会话键统一对桶 pairKey(from, to)——目标是虚拟端点时天然落 viewer 对桶（与用户直答同桶，
//     用户在与发送方的对话里看到），虚拟端点分支只剩"无回复"提示语；ac-session 按说话人 name 标注入账。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ToolResult } from 'ac-tools';
import { checkQuota } from 'ac-quota'; // 提供商额度查询纯库（与宿主 quota/check RPC 同一份编排）
import type { QuotaCredentialsFace } from 'ac-quota';
import type { AgentConfig } from 'ac-agents';
import { displayNameOf, widenToolsForGating } from 'ac-agents';
import { GROUP_CONTRACT_TEXT } from 'ac-core-utils'; // 群聊行为契约正典
import { pairKey, parseKey, pairIncludes } from 'ac-conv-keys'; // 键词法单源
import { isPresetId } from 'ac-agents-core'; // 预设词形判定单源

/** 本壳子 Agent 注册面（ac-shell-subagent 最小消费面——「是不是子」的权威判定） */
interface OwnedChildFace {
  get(id: string): { parentId: string } | undefined;
  send(id: string, opts: { parentId: string; text: string; conversationId?: string }): Promise<{ delivered: string }>;
}

function err(message: string): ToolResult {
  return { ok: false, error: message };
}

export const name = 'ac-messaging-tools';

export const inject = ['tools', 'agents', 'conversation', 'agentLoop'];

/** @ 名称引用约定（@ 路径约定归 ac-fs-tools；此处为 Agent 对象语义）：
 *  list_agents/send_agent 的 owner 行教语法——条件安装（生效工具集同时含
 *  解析与投递两工具才注入）；只依赖工具集 → KV 前缀稳定。 */
/** 术语约定段门控：协作工具清单 */
const COLLAB_TOOLS = [
  'send_agent',
  'list_agents',
  'send_group',
  'list_groups',
  'read_agent_info',
  'update_agent_profile',
];

/** 独立会话判定（singles 注册表命中 = 用户与单 Agent 专注对话——多 Agent
 *  会话知识不注入；工具面不裁剪，仅不教） */
function isSingleConversation(ctx: Pick<Context, 'get'>, conversationId: string | undefined): boolean {
  if (conversationId === undefined) return false;
  const singles = ctx.get('singles', false) as { get(id: string): unknown } | undefined;
  return !!(singles && singles.get(conversationId));
}

const AGENT_MENTION_GUIDE = "[引用约定] 用户消息中的 @<名称>（非路径形态）是用户提到的其他 Agent：用 list_agents 按名称解析 id 后经 send_agent 联系；解析不到如实说明，不要虚构。";

/** wait=true 限时等待缺省（语法糖口径：常规对端 run 分钟级内；宿主墙钟兜底失控） */
const WAIT_TIMEOUT_MS = 60_000;

/** list_models 额度查询的时间预算：适配器自带 20s 是面板口径，工具调用要更快收束——超时按连接收敛为 status=error */
const QUOTA_TIMEOUT_MS = 8_000;

/**
 * 迟到回复薄通知：
 * wait 超时后对端 run 跑完时，经 deliver（sender=owner、source=event
 * ——会话水位提权继承/MAX_AUTO_WAKES 防自激全走既有机制）唤醒发起方。
 * 回投目标 = 调用会话（call.conversationId——工具在哪个会话里执行，通知
 * 就回到哪个会话：用户在 user⇄a 会话里让 a 发起的等待，通知回到 user⇄a
 * 而非 a⇄b 委托桶，否则通知混进双方对话流、用户侧发起会话永远收不到
 * 唤醒）；无会话键（宿主直调 / 子 Agent run——其 run 不带 conversationId）
 * 回退 owner 自会话桶。对桶里已有回复正文（session 落账）——通知只指路
 * 不搬运，防双记录（jobs wakeup followup notice 同款形态）。
 */
function notifyLateReply(
  ctx: Context,
  owner: string,
  convKey: string | undefined,
  to: string,
  failed?: string,
): Promise<unknown> {
  const notice = failed !== undefined
    ? '[系统通知] 你此前 send_agent(wait) 等待超时后，对方 "' + to + '" 执行失败（' + failed
      + '）——委托未达成，可另寻方案或稍后重试，不要原地空等。'
    : '[系统通知] 你此前 send_agent(wait) 等待超时后，对方已完成处理：回复已在与 "'
      + to + '" 的会话记录中，需要时查看该会话继续你的任务，不要重发消息。';
  const conversation = ctx.get('conversation', false) as
    | { deliver(agentId: string, message: string, options?: Record<string, unknown>): Promise<unknown> }
    | undefined;
  if (conversation === undefined) return Promise.resolve();
  // 迟到通知 = 事件（origin:'mechanism'——没有发送方）
  return conversation.deliver(owner, notice, {
    origin: 'mechanism',
    ...(convKey !== undefined ? { conversationId: convKey } : {}),
  }).catch((err: unknown) => {
    ctx.logger.warn(`[messaging-tools] 迟到回复通知 ${owner}（${convKey ?? owner + ' 自会话桶'}）失败: ${String(err)}`);
  });
}

export function apply(ctx: Context) {
  // ---- REFERENCE_AGENT 段：@ 名称引用（list_agents/send_agent 的 owner 行条件注入）----
  ctx.agentLoop.registerPromptSection({
    name: 'REFERENCE_AGENT',
    text: (request) => {
      // PTC 门控面（widenToolsForGating 单源）：程序化 run 的 request.tools
      // 已收窄成 ['run_code']——按能力面展开判协作工具在场
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools, request.deferred));
      return names.has('list_agents') && names.has('send_agent') ? AGENT_MENTION_GUIDE : '';
    },
  }, 'ac-messaging-tools');

  // ---- GROUP_CONTRACT 段：群聊行为契约 ----
  // 群会话 run（成员流键 gid~member / 本体键 gid）+ send_group 在场时
  // 注入决策点：成员被群消息唤起后，回复走 send_group 主动发言——直接
  // 输出文本不送达群聊；回声由契约调控（沉默/不刷屏——broadcast 标记
  // 只切断终稿自动回投，不禁成员主动发言）。
  ctx.agentLoop.registerPromptSection({
    name: 'GROUP_CONTRACT',
    text: (request) => {
      const cid = request.conversationId;
      const agent = request.agent;
      const cidShape = cid !== undefined ? parseKey(cid) : undefined;
      if (agent === undefined || cidShape === undefined || cidShape.shape !== 'pair') return '';
      const gid = cidShape.left;
      const group = ctx.get('group', false) as
        | { get(id: string): { id: string; name: string } | undefined }
        | undefined;
      // 判定键 = 群成员流键（gid~自己）或群本体键（gid）；群行未装 = 恒非群会话
      if (group === undefined || (cid !== gid && cid !== gid + '~' + agent)
        || group.get(gid) === undefined) {
        return '';
      }
      const names = new Set(widenToolsForGating(ctx, agent, cid, request.tools, request.deferred));
      if (!names.has('send_group')) return '';
      // 段文不含群名头（`[群聊 gid「名」]`）：动态内容坐静态区致群改名后
      // 失效 355 的整个缓存，且群身份与 CONVERSATION(900) `[当前群聊]` 双写。
      // 契约是纯行为规则；群身份单源住 CONVERSATION。
      // per-Agent 覆盖（A/B 文案实验——与主线 contractFor 同语义）：
      // settings['group'].contractText 非空覆盖正典，空/缺省回落
      //（settingsOf 合成缺席 = undefined——各层均无 'group' 键即此形；判空对齐
      // timers-row layerOf 同款防御，缺层回落正典。工作区层随会话键）
      const s = ctx.agents.settingsOf(agent, 'group', cid) as { contractText?: unknown } | undefined;
      const override = typeof s?.contractText === 'string' && s.contractText.trim() !== ''
        ? s.contractText
        : GROUP_CONTRACT_TEXT;
      return override;
    },
  }, 'ac-messaging-tools');

  // ---- DIRECT_IM_CONTRACT 段：user 面前会话的 IM 增量能力教育——
  //      send_agent(user) 主动通报（mid-run 说进度/多段短消息）。普通回复仍走
  //      终稿直出（run 收束自动回投，双轨并存）；无协作工具不注入。
  //      a~b 委托桶同注（委托会话里私信 user 与自会话同语义——终稿回发起方、
  //      私信回用户）。
  ctx.agentLoop.registerPromptSection({
    name: 'DIRECT_IM_CONTRACT',
    text: (request) => {
      const cid = request.conversationId;
      const agent = request.agent;
      if (agent === undefined || cid === undefined) return '';
      const s = parseKey(cid);
      if (s.shape !== 'pair' && s.shape !== 'uuid') return '';
      // 群语境不注（群内对用户说 = send_group，GROUP_CONTRACT 管）：群本体键
      // 或群成员流键（gid~self，群登记在册——键面不可辨公理，靠群登记表消歧）
      const group = ctx.get('group', false) as
        | { get(id: string): { id: string } | undefined }
        | undefined;
      if (s.shape === 'pair' && group?.get(s.left) !== undefined) return '';
      // 1v1 viewer 对桶 + single 独立会话（uuid 键）= 用户面前的会话；
      // a~b 委托桶 / 本壳自会话同注——send_agent(user) 在委托会话里
      // = 主动私信用户（落 user 对桶，与自会话同语义）；终稿回发起方不变。
      const names = new Set(widenToolsForGating(ctx, agent, cid, request.tools, request.deferred));
      if (!names.has('send_agent')) return '';
      const isDelegation = s.shape === 'pair' && !pairIncludes(cid, 'user') && cid !== pairKey(agent, agent);
      const lands = s.shape === 'uuid'
        ? '把消息即时送达当前会话'
        : '把消息即时送达用户与你的 1v1 对话（' + (isDelegation ? '本会话的终稿仍回发起方' : '不在本会话里') + '）';
      return '[直答消息] 普通回复直接输出即可（收束后自动送达' + (isDelegation ? '发起方' : '用户') + '）。需要中途向用户通报进度或发多条短消息时，可调用工具 send_agent（to 填 "user"）——' + lands + '，不必等整轮完成；终稿与消息不冲突：终稿是本轮总结，消息是你选择说的话。';
    },
  }, 'ac-messaging-tools');

  // ---- TERMINOLOGY 段：术语约定（协作工具在场 + 非独立会话才注入——多
  //      Agent 会话知识对专注对话是噪音；协作工具面不裁剪，仅不教）----
  ctx.agentLoop.registerPromptSection({
    name: 'TERMINOLOGY',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools, request.deferred));
      const hasCollab = COLLAB_TOOLS.some((n) => names.has(n));
      if (!hasCollab) return '';
      if (isSingleConversation(ctx, request.conversationId)) return '';
      return '术语约定：Agent — 本系统中所有对话参与者的统称，包括普通 Agent（AI 实体）和虚拟 Agent（用户）。send_agent、list_agents、read_agent_info 均可操作任意 Agent；update_agent_profile 默认更新自己，具备 admin 能力可更新其他 Agent。';
    },
  }, 'ac-messaging-tools');

  // ---- GUIDELINES_COLLAB 段：多Agent协作 + 群聊协作指引（同门控）----
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_COLLAB',
    text: (request) => {
      if (isSingleConversation(ctx, request.conversationId)) return '';
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools, request.deferred));
      const parts: string[] = [];
      if (names.has('list_agents') && names.has('send_agent')) {
        parts.push('多Agent协作：先 list_agents 找对象，再 send_agent 发消息。对端空闲时回复文本随结果直返（reply 字段）；对端正忙时消息注入或排队，回复会作为新消息到达。wait=true 用于明确要求对方忙时也排队独立 run 等回复。');
      }
      if (names.has('list_groups') && names.has('send_group')) {
        parts.push('群聊协作：先 list_groups 查看所在群组，再 send_group 发消息。');
      }
      return parts.join('\n');
    },
  }, 'ac-messaging-tools');

  // ---- send_agent：投递消息给另一 Agent（经会话状态机） ----
  // collab 标签：多 Agent 协作族门禁
  ctx.tools.register({
    name: 'send_agent',
    description:
      '给另一个 Agent（或自己）发消息。默认异步发出即返回（对方回复会作为新消息送达）；wait=true 是异步发送的语法糖——发起后最多等 timeout_ms 拿回复，超时不影响对方的处理（对方继续跑完，回复迟到时以系统通知注入会话）。虚拟 Agent（如 user）也可投递：消息直达用户本人（落在用户与你的 1v1 对话里——无论你当前在哪个会话：自会话 / 委托会话 / single 会话），无自动回复；群会话内不可用（对群里的用户说话请用 send_group）。已 spawn 的子 Agent id（sub_ 前缀）也可作为目标：消息作为任务消息进入该子 Agent 的会话（限其父投递）。要给既有 Agent 派一项独立任务（它以自己的身份与人设服务）就用本工具——任务自包含写进 message，wait=true 等回执，续问再发；需要按自己的人设 / 工具面塑形一个临时执行者才用 spawn_subagent（只派同壳子 Agent）。',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: '目标 Agent ID（含虚拟端点如 user）' },
        message: { type: 'string', description: '消息内容' },
        wait: { type: 'boolean', description: '是否等待回复（默认 false）。语法糖：发起后限时等待（timeout_ms，缺省 60s），超时即返回超时说明——不中断对方的处理，回复迟到会以系统通知送达（含对方执行失败的情形）。对端空闲直跑时随结果带回回复文本（reply 字段）；对端正忙时受理即返（steered/queued），不进入限时等待。' },
        timeout_ms: { type: 'number', description: '[wait=true] 等待上限毫秒（缺省 60000；超时返回引导说明，不中断对方——其回复迟到时以系统通知送达）。仅对端空闲直跑时生效；对端忙（受理即返）不适用', minimum: 0 },
      },
      required: ['to', 'message'],
    },
    async execute(args, call): Promise<ToolResult> {
      try {
        const to = String(args.to ?? '').trim();
        const message = String(args.message ?? '');
        const from = call.agentId;
        if (from === undefined) return err('缺少执行身份（agentId）——send_agent 需在 Agent run 内调用');
        if (!to) return err('缺少 to 参数');
        if (!message.trim()) return err('缺少 message 参数');
        if (!ctx.agents.has(to)) return err(`Agent "${to}" 未注册`);

        // ---- 子 Agent 发信身份归一 ----
        // 执行身份 = 本壳子 Agent（注册面 subagents.get 判定，不看 id 前缀：
        // 铸造词 sub- 与旧判词 sub_ 不统一）时：对桶
        // pairKey(sub, to) 会造出"子 ⇄ 对端"幽灵会话——用户视角该对话
        // 不可见（UI 会话列表按父口径），回复也进不了子的任务收件箱
        // （子的上下文源 = subagents/<subId>/messages.jsonl + inbox，非 session 桶）。
        // 归一：会话归属落到**父的口径**——普通 Agent 对桶 = pairKey(parent,
        // to)（用户在父⇄to 的既有会话里直接看到子的发言，行的 agent_id
        // 仍是 sub——中性入账认得出说话人）；虚拟端点（user 等）= 父的
        // 直答对桶（与用户本人的对话）。from（信封 sender）不变——事实
        // 说话人仍是 sub。
        const subagents = ctx.get('subagents', false) as OwnedChildFace | undefined;
        const fromSub = subagents?.get(from);
        const fromForPair = fromSub !== undefined ? fromSub.parentId : from;

        // ---- 子 Agent 直投分支 ----
        // to = 已 spawn 的子 Agent id（注册面判定，同上；本分支只承担投递、
        // 不承担 [peer-ask] 标记回投）：不经会话状态机，转投其任务
        // 收件箱（ctx.subagents.send——忙时排队/空闲开跑，回执经 jobs wakeup
        // 回到发起会话）。父自投走原路径以外的一切 Agent 照旧 deliver。
        // 发信方也是子 Agent（sub → sub）时投递权限按其父判定（归一后
        // fromForPair = 发信子的父）。
        const toInfo = subagents?.get(to);
        if (subagents !== undefined && toInfo !== undefined) {
          if (toInfo.parentId !== fromForPair) {
            return err(`"${to}" 是 Agent "${toInfo.parentId}" 的子 Agent，只接收其父（或经父的 send_subagent 工具）的任务消息`);
          }
          try {
            const r = await subagents.send(to, {
              parentId: fromForPair,
              text: message,
              // 回执直达发起会话（无会话键则回 owner 自会话桶——jobs wakeup 缺省）
              ...(call.conversationId ? { conversationId: call.conversationId } : {}),
            });
            const hints: Record<string, string> = {
              started: '已作为新任务消息投递并启动 run——完成回执会回到本会话；正文与结果用 subagents({subagent_id, timeout_s}) 查看',
              steered: '该子 Agent 正在执行——消息已注入其当前 run 的下一步',
              queued: '该子 Agent 正在执行——消息已排队（当前 run 收束后自动消费）',
            };
            return {
              ok: true,
              output: {
                to,
                subagent: true,
                delivered: r.delivered,
                message: hints[r.delivered] ?? '已投递给该子 Agent（忙时由其会话机注入或排队），完成回执会回到本会话。',
              },
            };
          } catch (e: unknown) {
            return err(e instanceof Error ? e.message : String(e));
          }
        }
        // 非本壳子（subagents 行未装/注册面无此条目）：落入下方常规注册校验。
        // agents 表有该 id（subagent 派生条目）→ 走预设拒绝文案；无条目
        // → "未注册"（报错口径随事实源，不在此双份维护）

        const target = ctx.agents.get(to);
        // 虚拟端点（viewer 等会话端点）：允许投递——随机选目标掷到 viewer 不应整单失败。
        // to=user 的落桶按 call.conversationId 键形归一（「当前会话即用户面前的桶」）：
        //   · viewer 对桶 / 无会话键（直连 run）→ pairKey(fromForPair, user)
        //     对桶（1v1 与用户直答同桶）；
        //   · single 桶（uuid 键）→ 直投当前 single 桶——IM 视图即时可见
        //     （落 1v1 对桶会致 mid-run 通报静默丢失，错桶）；
        //   · 群成员流（gid~self，GROUP_CONTRACT 同款群登记判定）/ 群本体
        //     键 → fail-loud 引导 send_group（群内对用户说 = 群发言，用户
        //     是隐式成员；落群外桶 = 群聊冒话）；
        //   · agent~agent 委托桶 / 本壳自会话 / 无会话键 → user 对桶
        //     pairKey(from, user)（委托会话里 send_agent(user) = 主动私信用户——
        //     与 self~self 自会话同语义；用户在与该 Agent 的 1v1 对话里看到，
        //     不在委托桶里）。
        // 虚拟端点无 LLM——不回复是正常态。
        if (target?.virtual) {
          const cidShape = call.conversationId !== undefined ? parseKey(call.conversationId) : undefined;
          // 群语境判定：群本体键（g- 形）或群成员流键（gid~self 形——键面
          // 不可辨公理：靠群登记表消歧，GROUP_CONTRACT 同款判据）
          const group = ctx.get('group', false) as
            | { get(id: string): { id: string; name: string } | undefined }
            | undefined;
          let convKey: string | undefined;
          let reject: string | undefined;
          // 群语境引导文案（群本体键 / 成员流键共用——cid 填群 id）
          const groupGuide = (gid: string): string => {
            const name = group?.get(gid)?.name;
            return `群会话内对用户说话 = 群发言：请改用 send_group（group_id 填 "${gid}"${name !== undefined ? '（' + name + '）' : ''}）——send_agent(user) 不投群桶，消息会脱离群聊上下文`;
          };
          // 群本体键（g- 形）：群 id = 全键（parseKey 剥前缀仅为判形）
          if (cidShape !== undefined && cidShape.shape === 'group' && group?.get(call.conversationId!) !== undefined) {
            reject = groupGuide(call.conversationId!);
          } else if (
            cidShape !== undefined && cidShape.shape === 'pair'
            && cidShape.right === fromForPair && group?.get(cidShape.left) !== undefined
          ) {
            reject = groupGuide(cidShape.left);
          } else if (cidShape !== undefined && cidShape.shape === 'uuid') {
            convKey = call.conversationId!; // single 桶直投（当前会话即用户面前的桶）
          } else {
            // viewer 对桶 / 无会话键 / 本壳自会话 / agent~agent 委托桶 / plain 形兜底
            // → user 对桶（1v1 与用户直答同桶；委托桶同路）
            convKey = pairKey(fromForPair, to);
          }
          if (reject !== undefined || convKey === undefined) return err(reject ?? '投递目标会话键缺失——send_agent(user) 无法归一落桶');
          await ctx.conversation.deliver(to, message, {
            sender: from,
            conversationId: convKey,
            // run 成因显式 'direct'：send_agent 是 Agent 端点直接发言——
            // **不走 options.origin**（那是事件分流位，误投 = 用户侧发言静默成事件）
            meta: { origin: 'direct' },
          });
          return {
            ok: true,
            output: {
              to,
              virtual: true,
              message:
                `已投递给 "${to}"（虚拟端点 = 用户本人）：消息会出现在` +
                (cidShape?.shape === 'uuid'
                  ? '当前会话'
                  : `用户与${fromSub !== undefined ? `"${fromSub.parentId}"（你代表的团队/发起方）` : '你'}的对话中`) +
                '，用户会看到但不会有自动回复——不要等待或重试，可在后续回复中继续说明。',
            },
          };
        }
        // 预设 Agent（__standard__ 等）是独立会话的路由目标，不是协作对象
        // （防幽灵会话——send_agent 委托会制造无主 pair 会话）。
        // 词形判定（isPresetId）：实例上不带 preset 字段，类属只能由 id 词形承载
        if (isPresetId(to)) return err(`Agent "${to}" 是预设 Agent（独立会话路由目标，不接收协作消息）`);

        // 委托对会话键（agent⇄agent 共享桶，双方视角同键）：pairKey 排序
        // 双向一致——发送方/接收方在会话流与用量弦图里对得上。
        // 发信方是子 Agent 时对桶归一到父（见上方归一注释）。
        const convKey = pairKey(fromForPair, to);
        // 历史播种：委托会话的既有消息（ac-session 回放；无 session 行 = 空）。
        // viewer=目标 Agent：回放按读者投影——自己的话 assistant、对端的话 user
        //（否则 a⇄b 桶视角颠倒）
        const session = ctx.get('session');
        const history = session ? await session.history(convKey, { viewer: to }) : undefined;
        // 投递语义（delivery 单轴）：wait=false = delivery steer（忙时注入活跃
        // run，受理即返回——事件缺省是 queue，须显式声明保现状）；wait=true =
        // delivery queue（等对端独立 run）+ 限时语法糖——超时即返回引导说明，
        // **不中断对方**（不透传 signal：对端 run 由对端域的钟管辖，发起方不跨域代管）。
        const waitMs = args.wait === true ? Math.max(0, Number(args.timeout_ms) > 0 ? Number(args.timeout_ms) : WAIT_TIMEOUT_MS) : 0;
        // 回执类型：主线 ConversationOutcome 五词 ∪ 壳方言叶两词
        //（sent = 跨壳已发 / ledgered = 不唤起的落账——ac-shell-conversation
        // DeliverOutcome）；按主线窄类型注解会让这两词在类型上不可达。
        type DeliverOutcomeLike =
          | { kind: 'run'; result: { text: string; finish: string; error?: string; steps: unknown[] } }
          | { kind: 'steered' | 'queued' | 'ledgered' | 'timeout' | 'deduped' | 'sent'; handle: string };
        const outcomeP = ctx.conversation.deliver(to, message, {
          sender: from,
          conversationId: convKey,
          delivery: args.wait === true ? 'queue' : 'steer',
          // run 成因显式 'direct'：委托轮 = 发起 Agent 端点直接发言——
          // 缺省会被盖 viewer：终稿打 delivered:'final'（H3）、人机不可辨
          meta: { origin: 'direct' },
          ...(history && history.length > 0 ? { history } : {}),
          // 完成回执的发起会话键：跨壳投递时随信封携带——对端
          // 终稿回信据此转投发起会话，不唤醒对桶互答。
          // 壳内自投（to=self）不携带：发起会话 = 对桶本身。
          ...(to !== fromForPair && call.conversationId ? { replyConversation: call.conversationId } : {}),
        }) as Promise<DeliverOutcomeLike>;

        if (args.wait === true) {
          // 异步语法糖：限时等待对端 run 收束。超时不取消投递（deliver promise
          // 继续在后台完成）——回复迟到时以薄通知注入发起方会话（下方 then 分支）。
          const outcome = await Promise.race([
            outcomeP,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs)),
          ]);
          if (outcome === null) {
            // 超时：对方继续跑完（不中断）；回复迟到 → 薄通知唤醒（对桶已有
            // 回复正文，通知只指路不搬运——防双记录）。回投 = 调用会话
            // （call.conversationId；无会话键回退 owner 自会话桶）——不是
            // 委托桶 convKey：发起方的唤醒要落在发起地，否则通知混进
            // a⇄b 双方对话流、用户侧发起会话收不到。
            const wakeKey = call.conversationId ?? pairKey(from, from);
            void outcomeP.then((late) => {
              if (late.kind !== 'run') return;
              // 正常收束 → 指路通知；error 收束 → 失败通知（发起方不空等，
              // 委托未达成的事实要送达——error 文本随通知，对桶另有完整记录）
              if (late.result.finish === 'error') {
                void notifyLateReply(ctx, from, wakeKey, to, late.result.error ?? '未知错误');
              } else {
                void notifyLateReply(ctx, from, wakeKey, to);
              }
            }).catch(() => { /* 投递失败静默——超时路径已收束 */ });
            return {
              ok: true,
              output: {
                to,
                wait: true,
                timed_out: true,
                message: `已投递并等待 ${waitMs}ms 未见回复（对方仍在处理，未受影响）。不要重发或重复等待：对方的回复会出现在会话中（迟到时以系统通知唤醒你），你现在可以继续其他工作或先给出阶段性结论。`,
              },
            };
          }
          if (outcome.kind === 'run') {
            const run = outcome.result;
            if (run.finish === 'error') return err(`对方执行失败: ${run.error ?? '未知错误'}`);
            return {
              ok: true,
              output: {
                to,
                wait: true,
                reply: run.text,
                finish: run.finish,
                steps: run.steps.length,
              },
            };
          }
          // 忙态/排队等 outcome（steered/queued/timeout）——落入下方通用返回
        }
        const outcome = await outcomeP;
        // wait=false 空闲直达：deliver 在对端空闲时本就 await 其完整 run 并随
        // outcome 携带回复——丢弃它就会对调用方撒谎"回复会作为新消息送达"。
        // 子 Agent（sub_*）场景这是唯一回收通道（其上下文源是任务收件箱，非
        // session 对桶——对桶里 b 的回复永远不会以"新消息"形态回到子）；
        // 普通 Agent 场景回复文本直返也更诚实。忙态（steered/queued/timeout）语义不变。
        if (args.wait !== true && outcome.kind === 'run') {
          const run = outcome.result;
          if (run.finish === 'error') {
            return err(`对方执行失败: ${run.error ?? '未知错误'}`);
          }
          return {
            ok: true,
            output: {
              to,
              wait: false,
              reply: run.text,
              finish: run.finish,
              steps: run.steps.length,
              message: run.text
                ? '已投递并收到对方回复（见 reply 字段）。'
                : '已投递，对方未产生文本回复（可能仅执行了工具动作）。',
            },
          };
        }
        // 受理即返的事实回执：忙态 steered / queued +
        // wait=true——对端在忙无法承诺回复时机，返回受理事实（回复照常作为新
        // 消息送达，别重发）；ledgered = 不唤起的落账（send_agent 现行参数
        // 不产出它——delivery 恒 steer/queue；留作 delivery 扩面时的如实分支）。
        const waited = args.wait === true;
        if (outcome.kind === 'deduped' || outcome.kind === 'sent') {
          // 同 requestId 已受理过（幂等短路）/ 跨壳已发——本回执无 run 结果可报
          return {
            ok: true,
            output: {
              to,
              wait: waited,
              outcome: outcome.kind,
              message: outcome.kind === 'deduped'
                ? '该消息此前已投递过（同 requestId 幂等命中），本次未重复投递——不要重发。'
                : '已投递到对方（跨壳异步）：对方会自行处理，回复会作为新消息送达，不要重发或轮询等待。',
            },
          };
        }
        return {
          ok: true,
          output: {
            to,
            wait: waited,
            outcome: outcome.kind,
            message:
              outcome.kind === 'ledgered'
                ? '已落账，不唤起对方（静默投递）：不会有 run 处理这条消息，也不要期待回复。'
                : outcome.kind === 'steered'
                ? '对方正忙，消息已注入其当前 run 的下一步。'
                  + (waited ? '（忙态不进入限时等待：对方回复会作为新消息送达，不要重发或轮询等待）' : '')
                : outcome.kind === 'queued'
                  ? '对方正忙，消息已入队（当前 run 结束后处理）。'
                    + (waited ? '（忙态不进入限时等待：对方回复会作为新消息送达，不要重发或轮询等待）' : '')
                  : outcome.kind === 'timeout'
                    ? '对方持续繁忙，等待空闲超时——消息未投递。'
                    : '已受理。',
          },
        };
      } catch (e: unknown) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  });

  // ---- send_group：群内发言（可选 ctx.group） ----
  ctx.tools.register({
    name: 'send_group',
    description: '在群组里发消息，群内其他成员会自主决定是否回应。group_id 可省略——群会话内缺省发到当前群。silent=true 表示本轮决定保持沉默：不发送任何消息、不触发其他成员，仅作标记（message 仍需提供占位）。',
    parameters: {
      type: 'object',
      properties: {
        group_id: { type: 'string', description: '群组 ID（可省略——省略时发到当前群会话所在群）' },
        message: { type: 'string', description: '消息内容（silent=true 时忽略，可填占位）' },
        silent: { type: 'boolean', description: 'true = 本轮保持沉默（不发送、不触发成员；显式沉默标记）' },
      },
      required: ['message'],
    },
    async execute(args, call): Promise<ToolResult> {
      try {
        const group = ctx.get('group');
        if (!group) return err('群服务（ac-group 行）未装载——send_group 不可用');
        const from = call.agentId;
        if (from === undefined) return err('缺少执行身份（agentId）——send_group 需在 Agent run 内调用');
        // 显式沉默标记：silent=true = 本轮决定不说话。不扇出、不落任何
        // 账本行（沉默不是投递事实）、不触发成员；回执确认即可。群 id 仍解析
        //（校验语境合法——非群语境的沉默标记同样引导 send_group 用法）。
        if (args.silent === true) {
          const cidShape0 = call.conversationId !== undefined ? parseKey(call.conversationId) : undefined;
          const gid0 = String(args.group_id ?? '').trim()
            || (cidShape0?.shape === 'group' && group.get(call.conversationId!) !== undefined ? call.conversationId!
              : cidShape0?.shape === 'pair' && cidShape0.right === from && group.get(cidShape0.left) !== undefined ? cidShape0.left : '');
          if (!gid0 || group.get(gid0) === undefined) {
            return err('silent 标记需在群会话内使用（或带 group_id）——非群语境无沉默语义');
          }
          if (!group.isMember(gid0, from)) return err(`你不是群 "${gid0}" 的成员`);
          const g0 = group.get(gid0);
          return {
            ok: true,
            output: { group_id: gid0, group_name: g0?.name ?? gid0, silent: true, triggered: [], message: `已标记本轮在群「${g0?.name ?? gid0}」保持沉默：未发送任何消息、未触发成员。本轮可直接结束，不要再输出文本。` },
          };
        }
        // group_id 缺省化：群语境（本体键 g- / 成员流键 gid~self——
        // 键面不可辨，靠群登记消歧，同 DIRECT_IM_CONTRACT 语境判定）缺省取
        // 当前群；非群语境缺省 = 报错引导（先 list_groups 找群，多群语境不猜）
        let gid = String(args.group_id ?? '').trim();
        if (!gid) {
          const cidShape = call.conversationId !== undefined ? parseKey(call.conversationId) : undefined;
          // 群本体键（g- 形）群 id = 全键（parseKey 剥前缀仅为判形，查册用原键）
          const current =
            cidShape?.shape === 'group' && group.get(call.conversationId!) !== undefined ? call.conversationId!
              : cidShape?.shape === 'pair' && cidShape.right === from && group.get(cidShape.left) !== undefined
                ? cidShape.left
                : undefined;
          if (current === undefined) {
            return err('缺少 group_id 参数（当前不在群会话内——先用 list_groups 查看所在群组，再带 group_id 发言）');
          }
          gid = current;
        }
        const message = String(args.message ?? '');
        if (!message.trim()) return err('缺少 message 参数');
        // 「群不存在」与「非成员」分流：get 缺席时 isMember 恒 false，会把
        //「群名当 id 传入」误诊成「你不是该群的成员」，把人引去查成员资格
        //（实为参数类型错）。群名精确命中 → 直接点名正确 id。
        if (group.get(gid) === undefined) {
          const byName = group.list().find((g) => g.name === gid);
          if (byName !== undefined) {
            return err(`群 "${gid}" 不存在——但它是群名而非群 id：请改用 group_id "${byName.id}"`);
          }
          return err(`群 "${gid}" 不存在——请用 list_groups 查看可用群组及其 id（group_id 填 g- 开头的群 id，不是群名）`);
        }
        if (!group.isMember(gid, from)) return err(`你不是群 "${gid}" 的成员（先确认 group_id；用 list_groups 只列出你所在的群）`);
        const result = await group.send(gid, from, message);
        // 群聊冷却中（storm 档）——本帖只入群账本、不唤醒其他成员。回执
        // 如实：triggered 为空（没有参与者会被本帖唤起），不写「触发 N 个参与者」
        if (result.cooled === true) {
          const gCool = group.get(gid);
          return {
            ok: true,
            output: {
              group_id: gid,
              group_name: gCool?.name ?? gid,
              triggered: [],
              cooled: true,
              message: `已投递到群「${gCool?.name ?? gid}」：群聊冷却中（近 1 小时群内计费 token 消耗超失控线），本条已入群账本、不唤醒其他成员；消耗回落到线内后恢复，期间成员的发言会在下次被唤醒时读到。`,
            },
          };
        }
        // 回执带群名与触发者显示名：模型下一轮引用成员时手边就有
        // id↔name 对照（不用回翻上下文找 <msg> 包装）
        const g = group.get(gid);
        const who = result.triggered.map((m) => {
          const label = displayNameOf(ctx.agents.get(m));
          return label !== undefined && label !== m ? `${label} (${m})` : m;
        });
        return {
          ok: true,
          output: {
            group_id: gid,
            group_name: g?.name ?? gid,
            triggered: result.triggered,
            message: `已投递到群「${g?.name ?? gid}」，触发 ${result.triggered.length} 个参与者：${who.join('、')}。`,
          },
        };
      } catch (e: unknown) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  });

  // ---- list_agents：Agent 清单 ----
  ctx.tools.register({
    name: 'list_agents',
    description: '列出所有 Agent（含虚拟 Agent 标注）。',
    parameters: { type: 'object', properties: {} },
    async execute(): Promise<ToolResult> {
      // 预设 Agent 不进协作清单（单会话路由目标，不是协作对象；词形判定单源 isPresetId）
      const list = ctx.agents.list().filter((a) => !isPresetId(a.id));
      return {
        ok: true,
        output: {
          count: list.length,
          agents: list.map((a) => ({
            id: a.id,
            ...(a.name ? { name: a.name } : {}),
            ...(a.description ? { description: a.description } : {}),
            ...(a.virtual ? { virtual: true } : {}),
          })),
        },
      };
    },
  });

  // ---- list_groups：自己所在的群 ----
  ctx.tools.register({
    name: 'list_groups',
    description: '列出自己所在的群组。',
    parameters: { type: 'object', properties: {} },
    async execute(args, call): Promise<ToolResult> {
      try {
        const group = ctx.get('group');
        if (!group) return err('群服务（ac-group 行）未装载——list_groups 不可用');
        const self = call.agentId;
        if (self === undefined) return err('缺少执行身份（agentId）');
        const groups = group.listForAgent(self);
        return {
          ok: true,
          output: {
            count: groups.length,
            groups: groups.map((g) => ({
              id: g.id,
              name: g.name,
              // 完整参与面（含隐式成员 user）+ 显示名对照——提及成员
              // 用显示名，勿用 id 指代（用户视角自然称呼）
              members: group.membersWithUser(g.id).map((m) => {
                const label = displayNameOf(ctx.agents.get(m));
                return label !== undefined && label !== m ? { id: m, name: label } : { id: m };
              }),
              ...(g.description ? { description: g.description } : {}),
            })),
          },
        };
      } catch (e: unknown) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  });

  // ---- read_agent_info：读取 Agent 资料（不传 agent_id 看自己） ----
  ctx.tools.register({
    name: 'read_agent_info',
    description: '查看一个 Agent 的资料（不传 agent_id 看自己；模型配置仅自查可见——model 为本会话生效模型）。可用模型清单用 list_models。',
    parameters: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: '目标 Agent ID（可选，默认自己）' },
      },
    },
    async execute(args, call): Promise<ToolResult> {
      const selfId = call.agentId;
      const targetId = typeof args.agent_id === 'string' && args.agent_id.trim() ? args.agent_id.trim() : selfId;
      if (!targetId) return err('缺少 agent_id 参数且无执行身份');
      const info = ctx.agents.get(targetId);
      if (!info) return err(`Agent "${targetId}" 未找到`);

      const isSelf = targetId === selfId;
      const output: Record<string, unknown> = {
        agent_id: info.id,
        type: info.virtual ? '虚拟 Agent' : 'Agent',
        ...(info.name ? { name: info.name } : {}),
        ...(info.description ? { description: info.description } : {}),
      };
      // 模型/工具/settings 配置仅自查返回（查他人不暴露——src 脱敏语义）
      if (isSelf) {
        // 生效模型 = 会话模型覆盖 > Agent 档 > 池默认连接回落（conversation.modelRefFor 读面）；
        // 读面缺席 / 无会话键回落 Agent 档原文——只报 Agent 档会让走池缺省的会话恒显「(未配置)」，模型名无从得知
        let effective: { provider?: string; model: string } | undefined;
        if (call.conversationId !== undefined) {
          try { effective = (ctx.conversation as { modelRefFor?(cid: string): { provider?: string; model: string } } | undefined)?.modelRefFor?.(call.conversationId); } catch { /* 读面缺席 */ }
        }
        output.model = effective !== undefined
          ? (effective.provider !== undefined ? effective.provider + '@' + effective.model : effective.model)
          : (info.model ?? '(未配置)');
        if (effective?.provider) output.provider = effective.provider;
        else if (info.provider) output.provider = info.provider;
        if (info.rows) output.rows = info.rows;
        if (info.maxSteps != null) output.max_steps = info.maxSteps;
        if (info.settings) output.settings_keys = Object.keys(info.settings);
      }
      return { ok: true, output };
    },
  });

  // ---- list_models：连接池可用模型清单——spawn_subagent / define_executor 的 model、会话模型覆盖的取值面 ----
  ctx.tools.register({
    name: 'list_models',
    description: '列出连接池当前可用的模型（name@model 全形，可直接填 spawn_subagent / define_executor 的 model 或会话模型覆盖），并标注不健康连接（最近一次失败为凭据失效 AUTH / 配额耗尽 QUOTA——不会自愈，派活前先避开）、各连接的并发额度（concurrency_limits：max = 该连接同时在途的请求数上限、inflight = 正在占用、queued = 排队等名额——并行派活的并行数按它拿捏，超额的调用排队等名额而不是失败）与各连接的说明（connections：运营者写的来源 / 定位 / 适用场景与禁忌——选模型时按它取舍，标明仅限辅助任务的连接不要用于关键任务）与各连接的提供商额度（quota：results 按连接给预充值余额 balances / 订阅窗口 windows〔剩余百分比 + 重置时刻〕，status 三态——live 有读数 / unavailable 该账户无此类额度 / error 查询失败〔不等于余额为零〕；skipped = 无额度适配器的连接）。无参数。',
    parameters: { type: 'object', properties: {} },
    async execute(): Promise<ToolResult> {
      const llm = ctx.get('llm', false) as
        | { stats(): Array<{ name: string; models: string[]; baseUrl?: string; description?: string; modelMeta?: Record<string, { hidden?: boolean }>; lastError?: { kind: string; at: number; message: string }; concurrency?: { max: number; inflight: number; queued: number } }> }
        | undefined;
      if (llm === undefined) return err('llm 行未装——无连接池可列');
      const stats = llm.stats();
      // 隐藏模型不列（modelMeta.hidden——前端下拉同口径）；name@model 全形可直接填
      const models = stats.flatMap((s) => s.models.filter((m) => s.modelMeta?.[m]?.hidden !== true).map((m) => s.name + '@' + m));
      const unhealthy = stats
        .filter((s) => s.lastError !== undefined && (s.lastError.kind === 'AUTH' || s.lastError.kind === 'QUOTA'))
        .map((s) => ({ connection: s.name, kind: s.lastError!.kind, at: new Date(s.lastError!.at).toISOString(), message: s.lastError!.message }));
      // 并发额度：只列声明了额度的连接——并行派活的并行数依据
      const limits = stats.flatMap((s) => s.concurrency ? [{ connection: s.name, max: s.concurrency.max, inflight: s.concurrency.inflight, queued: s.concurrency.queued }] : []);
      // 连接说明：运营者写的来源 / 定位 / 禁忌（未写 = 协议 + 地址的机械描述）——
      // Agent 自主编排选模型的取舍依据；辅助专用连接在此标明不用于关键任务
      const connections = stats.flatMap((s) => s.description ? [{ name: s.name, description: s.description }] : []);
      // 提供商额度（cr-2112）：ac-quota 纯库按连接 base_url 的 host 认适配器并行查（宿主 quota/check RPC
      // 同源）；连接取 stats 的 name + baseUrl，凭据走 credentials 垫片 getGlobal(pool:<名>)——与 llm-pool
      // 凭据注入链同一读面（能调用的连接就能查额度）。垫片缺席 / 池空 = 不出 quota 块；details（提供商
      // 原始响应留档，面板排障用）不透出——Agent 只读归一化读数。
      const credentials = ctx.get('credentials', false) as QuotaCredentialsFace | undefined;
      const quota = credentials !== undefined && stats.length > 0
        ? await checkQuota({ pool: stats.map((s) => ({ name: s.name, baseUrl: s.baseUrl })), credentials, signal: AbortSignal.timeout(QUOTA_TIMEOUT_MS) })
        : undefined;
      return {
        ok: true,
        output: {
          models,
          ...(unhealthy.length > 0 ? { unhealthy_connections: unhealthy } : {}),
          ...(limits.length > 0 ? { concurrency_limits: limits } : {}),
          ...(connections.length > 0 ? { connections } : {}),
          ...(quota ? { quota: { checkedAt: quota.checkedAt, results: quota.results.map(({ details: _, ...doc }) => doc), skipped: quota.skipped } } : {}),
          ...(models.length === 0 ? { note: '连接池为空——运营者在设置「模型池」页添加连接' } : {}),
        },
      };
    },
  });

  // update_agent_profile 由宿主能力面注册（注册表写口收敛——agents-core 纯库
  // 读改写盘，与宿主编辑面同源；壳侧同名代理工具由 host-face-client 行注册，
  // 双闸：壳 requiredTags 门禁 + 宿主 admin 复查。）
}
