// ============================================================
// config.ts —— inbound 通道配置面（§8）
//
// 行 config = 通道定义与默认值；全局开关 settings.inbound.enabled；
// 凭据一律走凭据服务（credentialsRef），不落明文（相对桥接读 push.json
// 的实质改进——P2 先支持 env: 形态，凭据服务接入待 P3）。
// 非法项 fail-soft 跳过（单通道坏不拖全行）——与 fs-source 同口径。
// ============================================================

/** 路由模板（运营者预定义的会话配置组合——dispatch new 形态参数） */
export interface RouteTemplate {
  model?: string;
  approval?: string;
  tools?: string[];
  levels?: Record<string, string | boolean>;
}

export interface InboundChannelConfig {
  id: string;
  /** 适配器 id（'qqbot' 内置；未知 id fail-loud 于启动） */
  adapter: string;
  enabled: boolean;
  /** 判定 Agent id（可热切换） */
  receptionAgentId: string;
  /** 白名单（fail-closed：空 = 全拒） */
  allowFrom: string[];
  /** 判定 run 超时（缺省 120s） */
  receptionTimeoutMs: number;
  /** 分派任务过期（缺省 30min） */
  pendingTimeoutMs: number;
  /** 单条出向消息上限（缺省 1400——QQ 实测） */
  maxReplyChars: number;
  /** 单 pending 内 reply 工具次数上限（缺省 5） */
  maxRepliesPerPending: number;
  /** 多用户隔离（§11 #3）：true = 每 openid 一条判定会话（共享前台各自独立上下文） */
  userIsolation?: boolean;
  /** 判定会话工具面（cr-1437 前台能力面固化）：缺省前台四工具。经首投
   *  信封 meta.tools 固化会话快照——判定会话的工具面恒为此清单，与入住
   *  Agent 行集无关（effectiveConfigOf 合成覆写）。低权判据：配置在场
   *  且清单不含工作类工具 → 判定 Agent 行集低权要求豁免（§5.1 扩展）。 */
  receptionTools?: string[];
  /** 凭据引用（'env:QQBOT' → QQBOT_APP_ID / QQBOT_CLIENT_SECRET） */
  credentialsRef?: string;
  /** 内联凭据（测试/开发用；生产走 credentialsRef） */
  credentials?: { appId: string; clientSecret: string };
  /** 工作区挂靠可选面（cr-1448）：dispatch new 可带 workspace 参数——运营者
   *  在此列出可用工作区 id（判定提示会展示给判定者；未配置 = 不提供选择）。
   *  与 WebUI 发起会话时选工作区同一条链（session.json workspaceId）。 */
  workspaceMenu?: string[];
  /**
   * 时区（cr-1454 时序标注）：判定读面时间戳的格式化时区。缺省沿用
   * settings〔timers〕.timezone（与 ac-datetime / timer 同词源，cr-1053），
   * 再缺省 Asia/Shanghai。不用进程本地 TZ——宿主与壳环境可能不同。
   */
  timezone?: string;
  /**
   * 合并投递窗口（cr-1455，毫秒；缺省 1200，0 = 关闭合并）。同用户窗口内
   * 到达的多条消息合并为一次判定投递——减少判定 run 次数与上下文增长。
   */
  mergeWindowMs?: number;
  /** 单次合并上限（条；缺省 5）——合并不得自己制造超长正文 */
  mergeMax?: number;
  /**
   * 终稿回用户模式（cr-1491）：'always'（缺省）= pending 收束恒投判定会话结束
   * 通知，判定者 read_conversation 自读 worker 会话后按终稿长短分流（短直发/
   * 长摘要）reply 回用户；'explicit' = 仅 dispatch{digest:true} 触发（cr-1450
   * 旧语义，判定者按任务自选）；'off' = 终稿直发（最原始行为，无摘要层）。
   */
  digestMode?: 'off' | 'explicit' | 'always';
  /**
   * 判定会话挂靠工作区（cr-1451）：判定会话（reception）本身挂靠的工作区 id。
   * 手册 skill 放该工作区约定目录（skills/ 或 .claude/skills/）——skill 跟
   * 工作区走（conversationWorkspaceRoot → discoverWorkspaceSkills），与入住
   * Agent 无关：换判定 Agent 不丢手册；同时该工作区也约束判定会话的沙箱
   * 允许根（judge 端读写受限于工作区目录）。
   */
  receptionWorkspace?: string;
  route: {
    /** 缺省路由（判定可推翻——缺省非规则） */
    defaultTarget?: { pair?: string; new?: string; template?: string };
    /** 目标白名单：'*' = 全量 */
    allowedTargets: '*' | string[];
    /** 档位上限（缺省 allow-sandbox——§6.2 IM 源） */
    maxApprovalTier: string;
    templates: Record<string, RouteTemplate>;
  };
}

export interface InboundConfig {
  channels: InboundChannelConfig[];
}

const DEFAULTS = {
  receptionTimeoutMs: 120_000,
  pendingTimeoutMs: 1_800_000,
  maxReplyChars: 1400,
  maxRepliesPerPending: 5,
  maxApprovalTier: 'allow-sandbox',
};

const num = (v: unknown, dflt: number): number => (typeof v === 'number' && v > 0 ? v : dflt);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** 解析 config 原值 → 规范配置（非法通道跳过） */
export function parseInboundConfig(raw: unknown): InboundConfig {
  const root = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(root.channels) ? root.channels : [];
  const channels: InboundChannelConfig[] = [];
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const id = str(c.id);
    const adapter = str(c.adapter);
    const receptionAgentId = str(c.receptionAgentId);
    if (id === undefined || adapter === undefined || receptionAgentId === undefined) continue;
    const allowFrom = Array.isArray(c.allowFrom)
      ? c.allowFrom.filter((x): x is string => typeof x === 'string' && x !== '')
      : [];
    const receptionTools = Array.isArray(c.receptionTools)
      ? c.receptionTools.filter((x): x is string => typeof x === 'string' && x !== '')
      : undefined;
    const workspaceMenu = Array.isArray(c.workspaceMenu)
      ? c.workspaceMenu.filter((x): x is string => typeof x === 'string' && x !== '')
      : undefined;
    const receptionWorkspace = typeof c.receptionWorkspace === 'string' && c.receptionWorkspace !== ''
      ? c.receptionWorkspace : undefined;
    const timezone = typeof c.timezone === 'string' && c.timezone !== '' ? c.timezone : undefined;
    const mergeWindowMs = typeof c.mergeWindowMs === 'number' && Number.isFinite(c.mergeWindowMs) && c.mergeWindowMs >= 0
      ? c.mergeWindowMs : undefined;
    const mergeMax = typeof c.mergeMax === 'number' && Number.isFinite(c.mergeMax) && c.mergeMax >= 1
      ? Math.min(20, Math.floor(c.mergeMax)) : undefined;
    const digestMode = c.digestMode === 'off' || c.digestMode === 'explicit' || c.digestMode === 'always'
      ? c.digestMode : undefined;
    const r = c.route !== null && typeof c.route === 'object' ? (c.route as Record<string, unknown>) : {};
    const allowedTargets = r.allowedTargets === '*' ? '*' as const
      : Array.isArray(r.allowedTargets) ? r.allowedTargets.filter((x): x is string => typeof x === 'string') : [];
    const templates: Record<string, RouteTemplate> = {};
    if (r.templates !== null && typeof r.templates === 'object') {
      for (const [k, v] of Object.entries(r.templates as Record<string, unknown>)) {
        if (v === null || typeof v !== 'object') continue;
        const t = v as Record<string, unknown>;
        const levels = t.levels !== null && typeof t.levels === 'object' && !Array.isArray(t.levels)
          ? (t.levels as Record<string, string | boolean>) : undefined;
        templates[k] = {
          ...(str(t.model) !== undefined ? { model: str(t.model)! } : {}),
          ...(str(t.approval) !== undefined ? { approval: str(t.approval)! } : {}),
          ...(Array.isArray(t.tools) ? { tools: t.tools.filter((x): x is string => typeof x === 'string') } : {}),
          ...(levels !== undefined ? { levels } : {}),
        };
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
      receptionAgentId,
      allowFrom,
      receptionTimeoutMs: num(c.receptionTimeoutMs, DEFAULTS.receptionTimeoutMs),
      ...(receptionTools !== undefined && receptionTools.length > 0 ? { receptionTools } : {}),
      ...(workspaceMenu !== undefined && workspaceMenu.length > 0 ? { workspaceMenu } : {}),
      ...(receptionWorkspace !== undefined ? { receptionWorkspace } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(mergeWindowMs !== undefined ? { mergeWindowMs } : {}),
      ...(mergeMax !== undefined ? { mergeMax } : {}),
      ...(digestMode !== undefined ? { digestMode } : {}),
      pendingTimeoutMs: num(c.pendingTimeoutMs, DEFAULTS.pendingTimeoutMs),
      maxReplyChars: num(c.maxReplyChars, DEFAULTS.maxReplyChars),
      maxRepliesPerPending: num(c.maxRepliesPerPending, DEFAULTS.maxRepliesPerPending),
      ...(c.userIsolation === true ? { userIsolation: true } : {}),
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
        maxApprovalTier: str(r.maxApprovalTier) ?? DEFAULTS.maxApprovalTier,
        templates,
      },
    });
  }
  return { channels };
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
