// ============================================================
// ac-ask-questions/src/index.ts —— ask_questions 工具行（发起体 + 唤醒分流）
//
// execute 是发起体（校验归一 → open 落盘 → context 行 → 即时返回）：run 不为
// 等人吊着——「等人」是会话的待办事实（交互存储里的 pending 记录），不是 run
// 的状态（cr-1610，run-state-conversation-buckets 设计；2026-02-00 挂起重构的
// run 挂起态随之退役）。模型提问后照常收束，答案按 run 状态两态分流：
//   · run 仍活着 → replied 监听器 steer 步边界即时注入（对齐用户插话语义，
//     2026-09-22：不等自然停点——立案现场 run 连续 39 分钟不停步）；
//   · run 已收束 → deliver 唤醒新 run（late-reply），答案纯 context 行
//     （不走 backfillToolResult）。
// 两路产出相同的会话转录形状（ask 步 + context 答案行）。提问不设期限——无人
// 会话的 10 分钟无回音期限（cr-1148）随挂起态退役：run 不吊着，无需兜底。
//
// 历史（2026-09-17 自 ac-durable-interaction 拆出的核/行分离不变）：
// 核（open/reply/close 状态机 + 三事件）被 ac-security（approval）、
// ac-web-api（interaction/list|reply RPC）等多方共用。
//   · write-ahead：durableInteraction.open 先落盘（jsonl 后端）再通知
//   · correlationId = toolCallId（执行身份——恢复对账用）
//   · 会话键 = call.conversationId（执行身份；缺省 agentId 1v1）
//   · 交互面（2026-02-00 起，2026-09-21 契约化）：requiresInteraction:true——
//     自会话桶（机制 run，无人值守）自动排除。用户应答通道在 1v1/群/
//     独立会话，机制 run 里提问无人能答。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ToolResult } from 'ac-tools';
import type { DurableInteraction } from 'ac-durable-interaction';
import { runAddress } from 'ac-core-utils'; // run 寻址——cr-318 下沉纯库

export const name = 'ac-ask-questions';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明——插件清单 label 数据源）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'ask-questions',
  label: '用户提问工具',
  description: 'ask_questions 工具（发起体 + 唤醒分流：run 在跑步边界注入 / 已收束唤起新 run；基于 durable-interaction 核，kind=ask_questions）',
};

export const inject = ['tools', 'durableInteraction', 'agentLoop'];

/** conversation 可选能力面（行未装 = 无唤醒，作答只落记录不回投——组合可选惯例） */
interface ConversationLike {
  deliver(agentId: string, message: string | Record<string, unknown>, options?: {
    sender?: string; source?: string; origin?: string; conversationId?: string;
    /** 事件投递的展示数据面（cr-1737：卡片 kind / 文案 / 结构化载荷——随行落盘） */
    display?: { injectSource: string; label?: string; payload?: Record<string, unknown> };
  }): Promise<unknown>;
}

/**
 * session 可选能力面（软依赖；窄类型避免行耦合）——recordContext 落提问
 * context 行（execute 发起时）。答案行不经本面：steer 注入由 loop 消费点经
 * inject-consumed 落账，late-reply 由 conversation.deliver 入账。
 */
interface SessionLike {
  recordContext(conversationId: string, agentId: string, content: string, extra: { source: string; label?: string; payload?: { questions?: Array<{ question: string; options?: string[]; multi?: boolean }>; answers?: Array<string | string[] | null>; outcome?: 'answered' | 'timeout'; interactionId?: string } }): string;
}

/**
 * agentLoop 可选能力面（窄类型，软依赖）：steer 步边界注入——run 活着时
 * 作答的即时通道（2026-09-22 steer 对齐）。返回 false = 该地址无活跃 run /
 * 已封口（replied 监听器据此回落 late-reply deliver）；行未装同此。
 */
interface AgentLoopLike {
  steer(handle: string, message: { role: 'user'; content: string }, meta?: { sender?: string; source?: string }, injectMeta?: { injectSource: string; label?: string; payload?: unknown }): boolean;
}

/** 单项答案格式化：多选数组 → 「A、B」；null → (跳过) */
function formatAnswer(v: string | string[] | null | undefined): string {
  if (Array.isArray(v)) return v.length ? `「${v.join('、')}」` : '(跳过)';
  return v ?? '(跳过)';
}

/** 应答通知正文：answers 与工具结果同形（Agent 醒来即可继续决策）。
 * export（cr-636）：正文单源——preview 壳 boot 恢复面（跨壳重放 answered
 * 交互）复用同款正文做转录精确比对与重投，防第二份格式逻辑漂移。 */
/** 应答行（question → answer）：answerNotice 正文的行半边——cr-1547 export
 *  给宿主 face-shell 落 user 域出站行（IM 视图 = user 账本，作答是用户的
 *  发言）复用同一行格式，防第二份格式逻辑漂移。 */
export function answerLines(record: DurableInteraction): string[] {
  const payload = record.payload as { questions?: Array<{ question?: string }> } | null;
  const qs = Array.isArray(payload?.questions) ? payload!.questions! : [];
  const answer = record.answer as { answers?: Array<string | string[] | null> } | null;
  const answers = Array.isArray(answer?.answers) ? answer!.answers! : [];
  return qs.map((q, i) => {
    const label = q.question ? `「${q.question}」` : `第 ${i + 1} 题`;
    return `- ${label}: ${formatAnswer(answers[i])}`;
  });
}

export function answerNotice(record: DurableInteraction): string {
  return `[系统通知] 你此前发起的提问（interaction ${record.id}）已收到用户回答：\n${answerLines(record).join('\n')}\n请基于以上回答继续之前的任务。`;
}

/** 作答载荷（cr-1737：作答注入行 / late-reply 事件行 / user 域出站行三处同形。
 *  export 给宿主 face-shell 落作答用户行复用，防第二份格式逻辑漂移） */
// type 别名而非 interface：落账面 payload 是 Record<string, unknown>（公共数据面），
// 对象字面量类型别名带隐式索引签名、可直接赋值
export type AnswerPayload = {
  /** 提问 ↔ 作答关联键（前端据此把作答并回原提问卡，就地翻「用户已回答」） */
  interactionId: string;
  questions: Array<{ question: string; options?: string[]; multi?: boolean }>;
  answers?: Array<string | string[] | null>;
  outcome: 'answered';
};

/** 交互记录 → 作答结构化载荷（Q + A + 关联键；outcome 恒 answered——提问无超时路径。
 *  正文仍单源 answerNotice） */
export function answerPayload(record: DurableInteraction): AnswerPayload {
  const payload = record.payload as { questions?: Array<{ question: string; options?: string[]; multi?: boolean }> } | null;
  const answer = record.answer as { answers?: Array<string | string[] | null> } | null;
  return {
    interactionId: record.id,
    questions: Array.isArray(payload?.questions) ? payload!.questions! : [],
    ...(Array.isArray(answer?.answers) ? { answers: answer!.answers } : {}),
    outcome: 'answered',
  };
}

/** 发起时给会话流看的展示文本（context 行正文——UI 按 source 呈现，LLM 回放 user 语义位） */
function askNotice(qs: Array<{ question: string; options: string[]; multi?: true }>, interactionId: string): string {
  const lines = qs.map((q, i) => {
    const opts = q.options.map((o, j) => `${String.fromCharCode(65 + j)}. ${o}`).join('　');
    return `- ${q.question}${q.multi ? '（多选）' : ''}: ${opts}`;
  });
  return `[用户提问] 已发起提问（interaction ${interactionId}），等待用户回答：\n${lines.join('\n')}`;
}

import { widenToolsForGating } from 'ac-agents';

export function apply(ctx: Context) {
  const service = ctx.durableInteraction;

  // ---- GUIDELINES_ASK 段（cr-881，自 ac-system-prompt 指引迁）：不可逆
  //      操作前询问 + 主动但不越权；门控 = ask_questions 在场 ----
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_ASK',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      if (!names.has('ask_questions')) return '';
      return '不可逆操作前询问：删除、覆盖、花钱、对外发言等不可逆或涉及授权的操作（含 git push --force / reset --hard / checkout -- 等破坏性命令与递归删除），先 ask_questions 征求确认，不要擅自替用户决定。主动但不越权：允许在任务范围内主动推进（含合理的后续动作），但超出用户要求范围的动作（新建文件外的产出、对外发布、扩大改动面）先问再动。工作中收到用户新消息，默认理解为补充/纠正当前任务（继续推进），除非明确取消或要求换目标。无人值守会话（任务会话/Agent 间对话）里提问会转达发起方 Agent 代答——能自主决断的事不必问。';
    },
  }, 'ac-ask-questions');

  // 消费对账（cr-747）：答案一旦注入任何路径（steer/late-reply）即
  // close('consumed')——answered 悬置会让 boot 重放面（cr-636）每次重启
  // 重投同一条 notice（二次唤醒现场 dur-mvrrebv9：row7 inject 消费 +
  // row10 重放双投）。close 幂等（applyClose 对 closed 返回 undefined）。
  const consume = (id: string) => {
    try { service.close(id, 'consumed'); } catch { /* 尽力对账——重放面比对兜底 */ }
  };

  // ---- 作答分流（replied 事件单点；cr-1610 两态）：run 活着 → steer 步边界即时注入；
  // run 已收束 → late-reply deliver 唤醒新 run ----
  // 活性判定 = agentLoop.steer 的返回值（该地址无活跃 run / 已封口 = false）——
  // 不设「本 run 未消费交互」登记表：挂起等待退役后它只剩分流一个用途，而
  // steer 落空本身就是「run 已死」的权威信号；且等人归属会话而非发起它的
  // 那个 run（裁决 #1）——同会话若有新 run 在跑，迟到的回答照样步边界注入。
  ctx.on('durable-interaction/replied', async (record) => {
    if (record.kind !== 'ask_questions') return; // approval 等其他交互各有等待方
    const owner = record.owner;
    const convKey = record.key;
    if (!owner || !convKey) return; // 旧记录缺执行身份——无处回投
    const handle = runAddress(owner, convKey);
    const agentLoop = ctx.get('agentLoop', false) as AgentLoopLike | undefined;
    // 作答行展示数据面（cr-1737）——steer 与 late-reply 两路同一份：卡片 kind +
    // 文案 + 结构化载荷。cr-1610 两态分流后 late-reply 曾只带正文 → 前端无数据面，
    // 把给模型看的全文当机制事件行直出（内部 id / 「请基于以上回答继续」）。
    const answered = { injectSource: 'durable-interaction', label: '已收到用户回答', payload: answerPayload(record) };
    const steered =
      handle !== undefined &&
      agentLoop !== undefined &&
      agentLoop.steer(
        handle,
        { role: 'user', content: answerNotice(record) },
        { sender: owner, source: 'event' },
        // cr-1251：meta 随队列 item 走——步边界消费点统一落账（账本文件序 =
        // 模型消息序），答案行跨 run 存活
        answered,
      );
    if (steered) {
      consume(record.id);
      return;
    }
    // steer 落空（run 已收束 / 收束竞态封口后 / 注入通道缺席）→ late-reply
    // 回投：D3 语义——消息入账一次不丢不重，deliver 的 next-run 等待与入账
    // 由 ac-conversation 承担，本行只负责发起回投。会话行未装（组合可选）
    // → 作答只落记录。
    const conversation = ctx.get('conversation', false) as ConversationLike | undefined;
    if (!conversation) return;
    // cr-1520 C11：late-reply 回投 = 事件（origin:'interaction'——run 已死、
    // 作答迟到，机器重开 run 闭环；此前凑 sender=owner + source:'event'）
    void conversation
      .deliver(owner, answerNotice(record), {
        origin: 'interaction',
        conversationId: convKey,
        display: answered,
      })
      .then(() => consume(record.id))
      .catch((err: unknown) => {
        ctx.logger.warn(`[ask-questions] late-reply 唤醒 ${owner}（${convKey}）失败: ${String(err)}`);
      });
  }, { description: '作答分流：run 活着 steer 步边界注入（消费点落账）/ run 已收束 late-reply 回投唤起新 run' });

  // ---- ask_questions：向用户批量提问（发起体——即时返回；答案经 replied 分流到达） ----

  /**
   * 选项/问题文本归一（2026-09-15 反馈修复：模型发 {label, description}
   * 对象形态的选项——schema 声明 string[] 但模型不守约是常态，此前
   * String() 直转成 "[object Object]" 且污染选项照常放行）。归一规则：
   * 字符串原样；{label, description} → "label —— description"；其余形态
   * （数字/布尔可显示，null/undefined/空串丢弃）。
   */
  function optionText(v: unknown): string {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      const label = typeof o.label === 'string' ? o.label.trim() : typeof o.text === 'string' ? o.text.trim() : '';
      const desc = typeof o.description === 'string' ? o.description.trim() : typeof o.desc === 'string' ? o.desc.trim() : '';
      if (label && desc) return `${label} —— ${desc}`;
      return label || desc;
    }
    return '';
  }

  /**
   * 单题归一（2026-09-17 事故新增：两种新的模型不守 schema 变体）：
   * · 变体 A「嵌套题形」：options 里嵌的是 {question, options}——模型把
   *   整个题结构塞进了 options 数组（事故现场 5cb5b75c）。上提子题为
   *   独立题（子题的 question/options 再走常规归一）。
   * · 变体 B「映射形选项」：options: [{"选项全文": "value"}]——单键对象，
   *   键是给用户看的选项文本（事故现场 35c642be，且 JSON 键内带 \t 转义）。
   *   取键为选项文本（值是模型内部代称，不展示）。
   * 两者都不可救时返回 null（该题丢弃）。
   */
  function normalizeQuestionItem(q: Record<string, unknown> | null | undefined): Array<{ question: string; options: string[]; multi?: true }> | null {
    if (!q || typeof q !== 'object') return null;
    const question = optionText(q.question);
    const rawOptions = q.options;

    // 变体 A：嵌套题形——上提子题
    if (Array.isArray(rawOptions) && rawOptions.length > 0 && rawOptions.every((o) => o && typeof o === 'object' && !Array.isArray(o) && 'question' in (o as Record<string, unknown>) && Array.isArray((o as Record<string, unknown>).options))) {
      const lifted: Array<{ question: string; options: string[]; multi?: true }> = [];
      for (const sub of rawOptions as Array<Record<string, unknown>>) {
        const subQ = normalizeQuestionItem(sub);
        if (subQ) lifted.push(...subQ);
      }
      if (lifted.length > 0) return lifted;
      return null;
    }

    // 常规/变体 B：optionText 已认 {label,text,description,desc} 对象；这里
    // 额外认「单键对象、键即选项文本」形（映射形）——optionText 对未知键
    // 对象返回 ''，映射形选项在 map 后全空被丢弃，所以在 map 前逐项分流。
    const options: string[] = [];
    if (Array.isArray(rawOptions)) {
      for (const item of rawOptions) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const o = item as Record<string, unknown>;
          // 显式 label/text 形优先（optionText 已处理），否则单键映射形取键
          const direct = optionText(item);
          if (direct) { options.push(direct); continue; }
          const keys = Object.keys(o);
          if (keys.length >= 1) {
            const keyText = optionText(keys[0]);
            if (keyText) { options.push(keyText); continue; }
          }
        }
        options.push(optionText(item));
      }
    }
    // 去重 + 上限 6
    const deduped: string[] = [];
    for (const s of options) {
      if (s && !deduped.includes(s)) deduped.push(s);
      if (deduped.length >= 6) break;
    }
    if (!question || deduped.length === 0) return null;
    return [{ question, options: deduped, ...(q.multi === true ? { multi: true } : {}) }];
  }

  /** 校验失败时回显收到的结构摘要（帮模型一轮自愈：看懂错在哪而不是猜） */
  function describeQuestionsArg(raw: unknown): string {
    try {
      const s = typeof raw === 'string' ? raw : JSON.stringify(raw);
      return s ? (s.length > 200 ? `${s.slice(0, 200)}…` : s) : '(空)';
    } catch {
      return '(不可序列化)';
    }
  }

  // 回放声明（cr-1104 注册制）：durable-interaction 词的回放档由本行
  // owning 声明（wrapper——问答/作答/超时通知注入体）。账本行未装 =
  // 降级缺省 wrapper（同语义）。
  (ctx.get('ledger', false) as { registerReplayPolicy?: (d: { source: string; replay: 'original' | 'wrapper' | 'none' }) => unknown } | undefined)
    ?.registerReplayPolicy?.({ source: 'durable-interaction', replay: 'wrapper' });

  ctx.tools.register({
    name: 'ask_questions',
    requiresInteraction: true, // 交互轴：self 会话（机制 run）自动排除（formDeniedBy 单源）
    description: '向用户提问并等待回答。提问即时生效：本 run 照常收束，回答到达时自动唤起新 run 继续（run 仍在跑则在下一步注入答案）。用于需要用户决策或确认的场景。无人值守会话（agent 端点的任务会话、agent~agent 对话等）：能自主决断就别问——确需决策时提问会转达发起方 Agent 代答（发起方壳体收到提问通知并回投作答）；提问不设期限，回答到达前依赖它的工作不会推进。',
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: '问题' },
              options: { type: 'array', items: { type: 'string' }, description: '选项（纯字符串数组，如 ["选项一","选项二"]，至多 6 个、超出截断；不要发对象）' },
              multi: { type: 'boolean', description: '多选（用户可勾选多项，答案为数组）' },
            },
            required: ['question', 'options'],
          },
          description: '选择题列表（最多 5 题；每题可 multi: true 开多选）',
        },
      },
      required: ['questions'],
    },
    async execute(args, call): Promise<ToolResult> {
      // 校验问题列表（每题 question + 至少一个 option；上限 5 题 6 选项）。
      // normalizeQuestionItem 认三种形态：常规 / 嵌套题形（上提）/ 映射形
      // 选项（取键）——模型不守 schema 的已知变体全部就地归一。
      const rawQuestions = Array.isArray(args.questions) ? args.questions : [];
      if (rawQuestions.length === 0) {
        return { ok: false, error: '缺少 questions 参数（需要 [{question, options:[字符串]}]）' };
      }
      const qs: Array<{ question: string; options: string[]; multi?: true }> = [];
      for (const raw of rawQuestions.slice(0, 5)) {
        const item = normalizeQuestionItem(raw);
        if (item) qs.push(...item);
        // 单题归一失败不整体报废——其余有效题照常放行；全失败才报错
      }
      if (qs.length === 0) {
        return {
          ok: false,
          error: `questions 无效：每题需 {question: 字符串, options: [字符串,...]}（收到：${describeQuestionsArg(args.questions)}）`,
        };
      }

      const conversationId = call.conversationId ?? call.agentId;
      if (!conversationId) {
        return { ok: false, error: '缺少会话上下文（ask_questions 需要会话归属键）' };
      }
      const agentId = call.agentId !== undefined ? String(call.agentId) : undefined;

      // write-ahead：open 先落盘再通知（opened 事件随 open 发出；无人桶的 peer
      // 提问路由由 ac-shell-conversation 订阅 opened 驱动——cr-1148 / cr-1366）
      const record = service.open({
        key: String(conversationId),
        kind: 'ask_questions',
        payload: {
          questions: qs,
          // 原 run 档位留痕（2026-09-12 反馈：重启后 late-reply 唤醒的
          // 新 run 丢权限 → 逐工具审批疲劳）。cr-947 起回投不再透传——
          // 继承走 conv-settings access 会话键（deliver 边界合成）；
          // 留痕仅作诊断。放 payload（types 契约的展示/处理数据区）。
          ...(call.access ? { access: call.access } : {}),
        },
        ...(call.toolCallId !== undefined ? { correlationId: call.toolCallId } : {}),
        ...(agentId !== undefined ? { owner: agentId } : {}),
      });

      // context 行（会话流留痕——LLM 回放 user 语义位、UI 按 source 呈现）。
      // session 软依赖（可选能力面）：缺席时降级——返回结果仍可用（提问卡照常
      // 由 interactions.jsonl 驱动），但无 context 行（转录缺提问留痕）。
      const session = ctx.get('session', false) as SessionLike | undefined;
      if (session) {
        try {
          session.recordContext(String(conversationId), agentId ?? String(conversationId), askNotice(qs, record.id), {
            source: 'durable-interaction',
            // label = UI 文案（流式事件与刷新历史两路径同源直出——正文整段
            // 对事件分隔行过长）。
            label: '已发起提问，等待用户回答',
            payload: { questions: qs, interactionId: record.id },
          });
        } catch (err) {
          ctx.logger.warn(`[ask-questions] context 行落账失败（${record.id}）: ${String(err)}`);
        }
      }


      // 即时返回：发起体契约——run 照常收束；回答到达时 run 在跑则步边界注入，
      // 已收束则唤起新 run（replied 分流）
      return {
        ok: true,
        output: {
          status: 'awaiting_user',
          interaction_id: record.id,
          questions: qs,
          notice: '已向用户发起提问。本 run 收束后，回答到达会自动唤起继续——你现在可以给出收尾说明（或继续做不依赖答案的工作），不要重复发起同一提问。',
        },
      };
    },
  });
}
