// ============================================================
// config.ts —— inbound 配置面：全局判定职位块 + 通道清单
//
// 行 config = 全局 reception 块（判定者 / 时区——一个职位一份；工具面与工作区由系统
// 指定，cr-2169）+ 通道定义（入口属性）与默认值；全局开关 settings.inbound.enabled；
// 凭据一律走凭据服务（credentialsRef），不落明文（目前只支持 env: 形态）。
// 非法通道 fail-soft 跳过（单通道坏不拖全行）——与 fs-source 同口径；全局块
// 缺席 / agentId 非法 → reception undefined（行侧全部通道拒启，fail-closed）。
// 不生效键（通道级判定者 / 工具面 / 工作区 / 时区 / userIsolation；全局块 tools / workspace）
// 解析期列诊断——调用方告警，不静默（防「配了以为生效」）。
// 本模块是纯数据 / 纯库：inbound/channels RPC 引 CHANNEL_DEFAULTS 作表单 placeholder 单源
// （cr-2168）；系统指定的职位常量 DEFAULT_RECEPTION_TOOLS / RECEPTION_WORKSPACE_ID 住此。
// ============================================================
import * as path from 'node:path';
import { normalizeCustody, type CustodyConfig } from './custody.ts';
import { SYSTEM_ADAPTER_ID, SYSTEM_SENDER_ID } from './system-adapter.ts';

/**
 * 路由模板（运营者预定义的会话配置组合——dispatch new/pair 形态的默认派活契约）。
 *
 * 生效字段（dispatch 消费，显式参数优先、模板补缺）：
 *   approval · workspace · agent · digest · outputLimit · model
 *   （model = 新会话的模型覆写：随派活信封 meta 跨壳落会话快照
 *   ——模板级模型选择；连接 / 清单校验在派发闸③，见 service.modelProblem）
 * 未实现字段（tools/levels——解析保留但 dispatch fail-loud 拒绝，防
 * 「配了以为生效」的静默陷阱）：
 *   tools · levels
 *
 * invalid/unsupported/unknown 是**解析期诊断**：字段在场但类型/词形不对、
 * 已知但未实现、或拼写错误未识别——dispatch 时一律 fail-loud 拒绝，不静默
 * 降级（本任务的根因：模板字段静默失效比报错危险）。
 */
export interface RouteTemplate {
  model?: string;
  approval?: string;
  tools?: string[];
  levels?: Record<string, string | boolean>;
  /** 默认挂靠工作区 id（须在通道可用工作区清单内） */
  workspace?: string;
  /** 默认目标 Agent（`target` 为同义别名；显式 new/pair 优先） */
  agent?: string;
  /** 默认摘要出口（显式 digest 优先——显式 false 可覆盖模板 true） */
  digest?: boolean;
  /** 默认终稿字数约束（文本级约束；显式 outputLimit 优先） */
  outputLimit?: number;
  /** 值在场但类型/词形非法（字段名） */
  invalid?: string[];
  /** 已识别但当前未实现的字段名 */
  unsupported?: string[];
  /** 未识别的字段名（拼写错误等） */
  unknown?: string[];
}

/** 模板已知键（含别名 target；未列出的键进 unknown——拼写错误不静默） */
const TEMPLATE_KEYS = new Set([
  'model', 'approval', 'tools', 'levels', 'workspace', 'agent', 'target', 'digest', 'outputLimit',
]);
/** 解析保留但 dispatch 拒绝的未实现键 */
const TEMPLATE_UNSUPPORTED = ['tools', 'levels'] as const;

function parseTemplate(t: Record<string, unknown>): RouteTemplate {
  const invalid: string[] = [];
  const unknown: string[] = [];
  for (const k of Object.keys(t)) {
    if (!TEMPLATE_KEYS.has(k)) unknown.push(k);
  }
  const unsupported = TEMPLATE_UNSUPPORTED.filter((k) => t[k] !== undefined);

  const model = str(t.model);
  if (t.model !== undefined && model === undefined) invalid.push('model');
  const approval = str(t.approval);
  if (t.approval !== undefined && approval === undefined) invalid.push('approval');
  let tools: string[] | undefined;
  if (t.tools !== undefined) {
    if (Array.isArray(t.tools)) {
      tools = t.tools.filter((x): x is string => typeof x === 'string');
      if (tools.length !== t.tools.length) invalid.push('tools');
    } else invalid.push('tools');
  }
  let levels: Record<string, string | boolean> | undefined;
  if (t.levels !== undefined) {
    if (t.levels !== null && typeof t.levels === 'object' && !Array.isArray(t.levels)) {
      levels = t.levels as Record<string, string | boolean>;
    } else invalid.push('levels');
  }

  const agentV = str(t.agent);
  const targetV = str(t.target);
  if (t.agent !== undefined && agentV === undefined) invalid.push('agent');
  if (t.target !== undefined && targetV === undefined) invalid.push('target');
  if (agentV !== undefined && targetV !== undefined && agentV !== targetV) invalid.push('agent/target');
  const agent = agentV ?? targetV;

  const workspace = str(t.workspace);
  if (t.workspace !== undefined && workspace === undefined) invalid.push('workspace');

  let digest: boolean | undefined;
  if (t.digest !== undefined) {
    if (typeof t.digest === 'boolean') digest = t.digest;
    else invalid.push('digest');
  }

  let outputLimit: number | undefined;
  if (t.outputLimit !== undefined) {
    if (typeof t.outputLimit === 'number' && Number.isInteger(t.outputLimit) && t.outputLimit > 0) {
      outputLimit = t.outputLimit;
    } else invalid.push('outputLimit');
  }

  return {
    ...(model !== undefined ? { model } : {}),
    ...(approval !== undefined ? { approval } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(levels !== undefined ? { levels } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
    ...(agent !== undefined ? { agent } : {}),
    ...(digest !== undefined ? { digest } : {}),
    ...(outputLimit !== undefined ? { outputLimit } : {}),
    ...(invalid.length > 0 ? { invalid } : {}),
    ...(unsupported.length > 0 ? { unsupported } : {}),
    ...(unknown.length > 0 ? { unknown } : {}),
  };
}

/**
 * 全局判定职位块（判定者是职位不是 Agent——一个职位一份；通道只带入口属性）。
 * 通道级同名字段（receptionAgentId / receptionTools / receptionWorkspace / timezone）
 * 与全局块 tools / workspace 一律解析期进诊断、值被忽略（工具面与工作区由系统指定，
 * cr-2169）。
 */
export interface ReceptionConfig {
  /** 判定 Agent id（可热切换——存在性校验通过即重登记） */
  agentId: string;
  /**
   * 时区：判定读面时间戳的格式化时区。缺省沿用
   * settings〔timers〕.timezone（与 ac-datetime / timer 同词源），
   * 再缺省 Asia/Shanghai。不用进程本地 TZ——宿主与壳环境可能不同。
   */
  timezone?: string;
}

export interface InboundChannelConfig {
  id: string;
  /**
   * 适配器 id——取值 = inbound 注册面已注册的 id（内置 qqbot / webui / system——system =
   * 系统内部源的虚拟通道：告警枢轴经 deliverSystem 入站，无连接无出向；第三方经插件
   * provides.inboundAdapters 声明 + 宿主面注册）。未知 id：boot 期 fail-loud，
   * 热更期 error + 通道跳过；文案指路「装提供该适配器的插件」。
   */
  adapter: string;
  enabled: boolean;
  /** 白名单（fail-closed：空 = 全拒） */
  allowFrom: string[];
  /** 判定 run 超时（缺省 120s） */
  receptionTimeoutMs: number;
  /** 分派任务过期（缺省 30min） */
  pendingTimeoutMs: number;
  /** 单条出向消息上限（缺省 1400——QQ 单条限制） */
  maxReplyChars: number;
  /** 单 pending 内 reply 工具次数上限（缺省 5） */
  maxRepliesPerPending: number;
  /**
   * 出口——与入口（adapter / allowFrom）对等的通道属性：
   *   · 缺省 = 按适配器能力：实现了 send → self（回本通道来源 openid）；未实现 → none
   *   · false = none：无出口——出向（终稿 / reply / 告知）只落通信卷，不发送、不积压、不补发
   *   · { channel, openid } = redirect：出向转送到另一通道的固定收件人（主动消息——来源通道的被动锚
   *     对目标通道无意义；收件人须在目标通道白名单，目标未运行 / 不在白名单 → undelivered 带原因）
   */
  egress?: false | { channel: string; openid: string };
  /** 凭据引用（'env:QQBOT' → QQBOT_APP_ID / QQBOT_CLIENT_SECRET） */
  credentialsRef?: string;
  /** 内联凭据（测试/开发用；生产走 credentialsRef） */
  credentials?: { appId: string; clientSecret: string };
  /** 工作区挂靠可选面：dispatch new 可带 workspace 参数——运营者
   *  在此列出可用工作区 id（判定提示会展示给判定者；未配置 = 不提供选择）。
   *  与 WebUI 发起会话时选工作区同一条链（session.json workspaceId）。 */
  workspaceMenu?: string[];
  /**
   * 合并投递窗口（毫秒；缺省 1200，0 = 关闭合并）。同通道窗口内
   * 到达的多条消息合并为一次判定投递——减少判定 run 次数与上下文增长。
   */
  mergeWindowMs?: number;
  /** 单次合并上限（条；缺省 5）——合并不得自己制造超长正文 */
  mergeMax?: number;
  /**
   * 终稿回用户模式：'always'（缺省）= pending 收束恒投判定会话结束
   * 通知，判定者 read_conversation 自读 worker 会话后按终稿长短分流（短直发/
   * 长摘要）reply 回用户；'explicit' = 仅 dispatch{digest:true} 触发（判定者
   * 按任务自选）；'off' = 终稿直发（无摘要层）。
   */
  digestMode?: 'off' | 'explicit' | 'always';
  /**
   * 任务账开关：缺省开。false = 不加载账、不写
   * meta/inbound-tickets.json、判定输入无任务段、inbound/tickets 返回
   * disabled——IM 链路不变（账是增强不是依赖）。未配置 = 开。
   */
  ticketLedger?: { enabled: boolean };
  /**
   * 任务看护：enabled 缺省开；loopRepeats（循环判据阈值，缺省 3）/
   * budgetTokens（票跨轮累计 token 观测阈值，**缺省 0 = 不限**——任务中断成本 > 超量
   * token 成本，缺省不判越线不介入；显式正值也只登记越线 + 日志，不投信不终止）/ thinkingMs
   * （模型调用相位超时，缺省 10 分钟）/ queuedMs（派活排队未起 run 的超时，缺省 10 分钟；
   * 相位判据见 custody.judgePhase）。数值 0 = 关闭该检测；未配置 = 全缺省。
   * 解析即归一（normalizeCustody）。
   */
  custody?: CustodyConfig;
  route: {
    /** 缺省路由（判定者可按需覆盖——缺省非规则） */
    defaultTarget?: { pair?: string; new?: string; template?: string };
    /** 目标白名单：'*' = 全量 */
    allowedTargets: '*' | string[];
    /** 档位上限（缺省 allow-sandbox——IM 源上限） */
    maxApprovalTier: string;
    templates: Record<string, RouteTemplate>;
  };
}

export interface InboundConfig {
  /** 全局判定职位；undefined = 块缺席 / agentId 非法（行侧全部通道拒启，fail-closed） */
  reception: ReceptionConfig | undefined;
  channels: InboundChannelConfig[];
  /** 解析期诊断（不生效键在场等——调用方告警，不静默） */
  diagnostics: string[];
}

/** 通道级不生效键（判定者属性在全局块）——在场即列诊断、值被忽略 */
const RETIRED_CHANNEL_KEYS = ['receptionAgentId', 'receptionTools', 'receptionWorkspace', 'timezone', 'userIsolation'] as const;
/** 全局块已知键（未列出的键进诊断——拼写错误不静默） */
const RECEPTION_KEYS = new Set(['agentId', 'timezone']);
/** 全局块退役键（cr-2169：工具面 / 工作区改系统指定）——在场即列诊断、值被忽略 */
const RETIRED_RECEPTION_HINT: Record<string, string> = {
  tools: '全局块 inbound.reception.tools 已退役——判定工具面由系统指定（DEFAULT_RECEPTION_TOOLS），值被忽略',
  workspace: '全局块 inbound.reception.workspace 已退役——判定工作区由系统指定（<数据根>/reception-workspace，手册放其 skills/），值被忽略',
};

/**
 * 判定会话工具面——系统指定（cr-2169 起不可配置，原全局块 inbound.reception.tools 退役）。
 * 能力面固化：判定会话的工具面由本清单决定，与入住者 Agent 行集无关（高权 Agent 入住
 * 即受限形态）。安全不变量：清单不含任何执行面工具（fs / shell / browser / 子代理等）——
 * IM 消息是外部输入，判定者一旦具备执行面，注入攻击的成功面就从「消息投错会话」升级为
 * 「代码执行」；需要执行的任务走 dispatch_task 交给 worker。
 * dispatch_task/list_conversations/send_reply——「按什么分派/在飞什么/给用户回什么」。
 * load_skill：判定会话挂靠工作区后，工作区约定目录（skills/）的手册以技能目录
 * 注入——技能正文要经 load_skill 拉取，缺它则看得到卡片却打不开。只读加载器。
 * session_digest：判定会话同样会触发归档整理轮，缺它时归档轮只能手工替代；守卫语义
 * 不变（仅整理轮 meta 放行，见 ac-shell-rows/src/archive.ts）。
 * resolve_alert：告警闭卷口（设计「告警必经判定」）——system 通道的信教判定者处置后登记
 * 闭卷，缺它 = 教了调不了。notify 不在清单（判定账本 52:1、用例不可达）。
 * 住本模块（纯数据）：service 首投 meta.tools 带它固化会话快照、faceHasTool 按它判「教了调得了」。
 */
export const DEFAULT_RECEPTION_TOOLS: readonly string[] = [
  // 路由/回执面（notify 不在缺省面——判定账本 52:1、用例不可达；实现保留给显式配置）
  'dispatch_task', 'list_conversations', 'send_reply',
  // 技能（工作区手册加载）
  'load_skill',
  // 读面：会话历史 / 跨会话检索 / 分派状态 / 工作区侦察
  'read_conversation', 'search_history', 'dispatch_status', 'probe_path',
  // 记忆：写口恒落判定者自己的记忆时间线（MemoryService 的 agentId 作用域），
  // 不碰文件/账本——路由角色需要的「记住用户偏好」
  'memory_write', 'memory_grep',
  // 判定会话归档整理轮的提交载体：菜单轴「有没有能力」——判定会话的 rows 由本清单
  // 固化（toolsOverride），少了它整理轮载体缺席；可见性另由 run meta.deliverable.via 门控
  'session_digest',
  // 告警闭卷口（设计「告警必经判定」）：system 通道的信教判定者处置后登记闭卷——
  // 缺省面少了它 = 教了调不了
  'resolve_alert',
];

/**
 * 判定工作区——系统指定（cr-2169 起不可配置，原全局块 inbound.reception.workspace 退役）。
 * 登记表 id 与落点都是常量：手册 skill 放 <数据根>/reception-workspace/skills/（skill 跟
 * 工作区走，与入住 Agent 无关——换判定 Agent 不丢手册），同时该工作区是判定会话的沙箱
 * 允许根。ensureReception 每次就绪时目录物化 + 登记表补条目（在场即沿用，不覆写）。
 */
export const RECEPTION_WORKSPACE_ID = 'ws-reception-workspace';
export const RECEPTION_WORKSPACE_NAME = 'reception-workspace';
export function receptionWorkspaceDir(dataRoot: string): string {
  return path.join(dataRoot, 'reception-workspace');
}

/** 通道级行为参数缺省（解析兜底 + inbound/channels RPC 的表单 placeholder 单源，cr-2168） */
export const CHANNEL_DEFAULTS = {
  receptionTimeoutMs: 120_000,
  pendingTimeoutMs: 1_800_000,
  maxReplyChars: 1400,
  maxRepliesPerPending: 5,
  maxApprovalTier: 'allow-sandbox',
};

const num = (v: unknown, dflt: number): number => (typeof v === 'number' && v > 0 ? v : dflt);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

const strList = (v: unknown): string[] | undefined => (Array.isArray(v)
  ? v.filter((x): x is string => typeof x === 'string' && x !== '')
  : undefined);

/** 全局判定职位块解析：缺席 / agentId 非法 → undefined + 诊断；未知键进诊断 */
function parseReception(raw: unknown, diagnostics: string[]): ReceptionConfig | undefined {
  if (raw === undefined) {
    diagnostics.push('全局块 inbound.reception 缺席——判定职位不可用，全部通道拒启（请配置 inbound.reception.agentId）');
    return undefined;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    diagnostics.push('全局块 inbound.reception 非对象——全部通道拒启');
    return undefined;
  }
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) {
    if (Object.hasOwn(RETIRED_RECEPTION_HINT, k)) diagnostics.push(RETIRED_RECEPTION_HINT[k]);
    else if (!RECEPTION_KEYS.has(k)) diagnostics.push('全局块 inbound.reception 含未知键 ' + k + '（已忽略）');
  }
  const agentId = str(r.agentId);
  if (agentId === undefined) {
    diagnostics.push('全局块 inbound.reception.agentId 缺席或非法——判定职位不可用，全部通道拒启');
    return undefined;
  }
  const timezone = str(r.timezone);
  return { agentId, ...(timezone !== undefined ? { timezone } : {}) };
}

/** 解析 config 原值 → 规范配置（非法通道跳过） */
export function parseInboundConfig(raw: unknown): InboundConfig {
  const root = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const diagnostics: string[] = [];
  const reception = parseReception(root.reception, diagnostics);
  const list = Array.isArray(root.channels) ? root.channels : [];
  const channels: InboundChannelConfig[] = [];
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const id = str(c.id);
    const adapter = str(c.adapter);
    if (id === undefined || adapter === undefined) continue;
    // 不生效键在场即告警并列键——值被忽略，判定者属性一律取全局块
    const retired = RETIRED_CHANNEL_KEYS.filter((k) => c[k] !== undefined);
    if (retired.length > 0) {
      diagnostics.push('通道 ' + id + ' 的退役键被忽略：' + retired.join(', ') + '（判定者 / 时区请配置在全局块 inbound.reception；工具面 / 工作区由系统指定；userIsolation 无替代配置，删掉即可）');
    }
    // 白名单 fail-closed（空 = 全拒）。system 通道入口封闭——只有宿主内部源会从它进来，
    // allowFrom 缺席即取 ['system']（运营者不必写咒语；显式配置则以配置为准）
    const allowFrom = strList(c.allowFrom) ?? (adapter === SYSTEM_ADAPTER_ID ? [SYSTEM_SENDER_ID] : []);
    const workspaceMenu = strList(c.workspaceMenu);
    const mergeWindowMs = typeof c.mergeWindowMs === 'number' && Number.isFinite(c.mergeWindowMs) && c.mergeWindowMs >= 0
      ? c.mergeWindowMs : undefined;
    const mergeMax = typeof c.mergeMax === 'number' && Number.isFinite(c.mergeMax) && c.mergeMax >= 1
      ? Math.min(20, Math.floor(c.mergeMax)) : undefined;
    const digestMode = c.digestMode === 'off' || c.digestMode === 'explicit' || c.digestMode === 'always'
      ? c.digestMode : undefined;
    // 出口：只认 false / { channel, openid }；非法或指向自身 → 诊断 + 跳过通道（fail-closed——
    // 「配了以为转送、实际回本通道」的静默陷阱比拒启危险；self 出口不需要配置）
    let egress: InboundChannelConfig['egress'];
    if (c.egress === false) {
      egress = false;
    } else if (c.egress !== undefined && c.egress !== null && typeof c.egress === 'object' && !Array.isArray(c.egress)) {
      const e = c.egress as Record<string, unknown>;
      const egressChannel = str(e.channel);
      const egressOpenid = str(e.openid);
      if (egressChannel === undefined || egressOpenid === undefined) {
        diagnostics.push('通道 ' + id + ' 的 egress 需 { channel, openid }——通道跳过');
        continue;
      }
      if (egressChannel === id) {
        diagnostics.push('通道 ' + id + ' 的 egress 指向自身通道——self 出口请删 egress、无出口配 false（通道跳过）');
        continue;
      }
      egress = { channel: egressChannel, openid: egressOpenid };
    } else if (c.egress !== undefined && c.egress !== null) {
      diagnostics.push('通道 ' + id + ' 的 egress 非法（只认 false 或 { channel, openid }）——通道跳过');
      continue;
    }
    // 任务账开关：配置了对象才落键；enabled 非布尔按缺省开（fail-soft）
    const tl = c.ticketLedger;
    const ticketLedger = tl !== null && typeof tl === 'object' && !Array.isArray(tl)
      ? { enabled: (tl as Record<string, unknown>).enabled !== false }
      : undefined;
    // 看护配置：配置了对象才落键（归一在 custody.ts）；缺省在 service 用点取
    const custody = c.custody !== null && typeof c.custody === 'object' && !Array.isArray(c.custody)
      ? normalizeCustody(c.custody) : undefined;
    const r = c.route !== null && typeof c.route === 'object' ? (c.route as Record<string, unknown>) : {};
    const allowedTargets = r.allowedTargets === '*' ? '*' as const
      : Array.isArray(r.allowedTargets) ? r.allowedTargets.filter((x): x is string => typeof x === 'string') : [];
    const templates: Record<string, RouteTemplate> = {};
    if (r.templates !== null && typeof r.templates === 'object' && !Array.isArray(r.templates)) {
      for (const [k, v] of Object.entries(r.templates as Record<string, unknown>)) {
        if (v === null || typeof v !== 'object' || Array.isArray(v)) continue;
        templates[k] = parseTemplate(v as Record<string, unknown>);
      }
    }
    const dt = r.defaultTarget !== null && typeof r.defaultTarget === 'object'
      ? (r.defaultTarget as Record<string, unknown>) : undefined;
    const creds = c.credentials !== null && typeof c.credentials === 'object'
      ? (c.credentials as Record<string, unknown>) : undefined;
    const appId = creds !== undefined ? str(creds.appId) : undefined;
    const secret = creds !== undefined ? str(creds.clientSecret) : undefined;
    channels.push({
      id,
      adapter,
      enabled: c.enabled !== false,
      allowFrom,
      receptionTimeoutMs: num(c.receptionTimeoutMs, CHANNEL_DEFAULTS.receptionTimeoutMs),
      ...(workspaceMenu !== undefined && workspaceMenu.length > 0 ? { workspaceMenu } : {}),
      ...(mergeWindowMs !== undefined ? { mergeWindowMs } : {}),
      ...(mergeMax !== undefined ? { mergeMax } : {}),
      ...(digestMode !== undefined ? { digestMode } : {}),
      ...(egress !== undefined ? { egress } : {}),
      ...(ticketLedger !== undefined ? { ticketLedger } : {}),
      ...(custody !== undefined ? { custody } : {}),
      pendingTimeoutMs: num(c.pendingTimeoutMs, CHANNEL_DEFAULTS.pendingTimeoutMs),
      maxReplyChars: num(c.maxReplyChars, CHANNEL_DEFAULTS.maxReplyChars),
      maxRepliesPerPending: num(c.maxRepliesPerPending, CHANNEL_DEFAULTS.maxRepliesPerPending),
      ...(str(c.credentialsRef) !== undefined ? { credentialsRef: str(c.credentialsRef)! } : {}),
      ...(appId !== undefined && secret !== undefined ? { credentials: { appId, clientSecret: secret } } : {}),
      route: {
        ...(dt !== undefined && (str(dt.pair) !== undefined || str(dt.new) !== undefined)
          ? {
              defaultTarget: {
                ...(str(dt.pair) !== undefined ? { pair: str(dt.pair)! } : {}),
                ...(str(dt.new) !== undefined ? { new: str(dt.new)! } : {}),
                ...(str(dt.template) !== undefined ? { template: str(dt.template)! } : {}),
              },
            }
          : {}),
        allowedTargets,
        maxApprovalTier: str(r.maxApprovalTier) ?? CHANNEL_DEFAULTS.maxApprovalTier,
        templates,
      },
    });
  }
  return { reception, channels, diagnostics };
}

/** 凭据解析：内联 > env:<PREFIX>（PREFIX_APP_ID / PREFIX_CLIENT_SECRET） */
export function credentialsOf(cfg: InboundChannelConfig): { appId: string; clientSecret: string } | null {
  if (cfg.credentials !== undefined) return cfg.credentials;
  if (cfg.credentialsRef !== undefined && cfg.credentialsRef.startsWith('env:')) {
    const prefix = cfg.credentialsRef.slice(4);
    const appId = process.env[prefix + '_APP_ID'];
    const clientSecret = process.env[prefix + '_CLIENT_SECRET'];
    if (typeof appId === 'string' && appId !== '' && typeof clientSecret === 'string' && clientSecret !== '') {
      return { appId, clientSecret };
    }
  }
  return null;
}
