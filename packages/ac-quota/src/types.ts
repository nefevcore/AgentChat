// ============================================================
// ac-quota/src/types.ts —— 额度 / 余额归一化模型 + 适配器契约（纯类型，零运行时）
//
// 设计输入：admin 笔记 quota-provider-apis.md §13（usage-v1 归一化建议）。两类账户
// 形态：预充值余额（DeepSeek，kind=balance）与订阅窗口额度（MiniMax / 智谱，
// kind=quota，按窗口报已用百分比）。
//
// status 三态是契约红线：live = 取到读数；unavailable = 账号没有这类额度（如智谱
// 账号无 Coding Plan 返回空 limits）；error = 查询失败（HTTP / 鉴权 / 形状不符）。
// 失败不得呈现为「剩余 0%」——消费方先看 status 再看数值。
// ============================================================

/** 已接入的提供商（= 适配器 id；新增提供商 = 加适配器 + 进注册表 ADAPTERS）。纯库：消费方 = 宿主 quota/check RPC（ac-host-webui face-ops）与壳侧 list_models 工具（ac-messaging-tools） */
export type QuotaProviderId = 'deepseek' | 'minimax' | 'zhipu';

/** 余额条目（按币种一条；金额由适配器从提供商的字符串字段 parseFloat 而来） */
export interface QuotaBalance {
  currency: string;
  /** 总余额 = 赠金 + 充值 */
  amount: number;
  /** 赠金部分；缺席 = 提供商未区分 */
  granted?: number;
  /** 充值本金部分；缺席 = 提供商未区分 */
  toppedUp?: number;
}

/** 订阅窗口（滚动 5 小时 / 周 / 月工具额度……） */
export interface QuotaWindow {
  /** 归一词：five_hour | weekly | monthly_tools */
  name: string;
  /** 窗口长度（秒）；null = 提供商未声明（如自然月） */
  seconds: number | null;
  /** 已用百分比 0–100 */
  usedPct: number;
  /** 剩余百分比 0–100 */
  remainingPct: number;
  /** 重置时刻（ISO 8601 UTC）；null = 未知 */
  resetsAt: string | null;
  /** 重置说明（无确切时刻时的文案，如 MiniMax 未用 5h 窗口「首次使用起算」）；缺席 = 按 resetsAt 展示 */
  resetsHint?: string;
  /** 提供商明确报告已用尽（MiniMax status=2 / 智谱 remaining=0）——不是「剩余 0%」的同义词 */
  exhausted: boolean;
}

export type QuotaDocStatus = 'live' | 'unavailable' | 'error';

/** 单连接的额度快照 */
export interface QuotaDoc {
  provider: QuotaProviderId;
  /** 模型池连接名（凭据 pool:<名> 与路由的身份键） */
  account: string;
  /** 套餐档位（智谱 lite/pro/max、MiniMax general）；null = 未声明 */
  plan: string | null;
  kind: 'balance' | 'quota';
  status: QuotaDocStatus;
  /** status ≠ live 时的可读原因；live 时 null */
  error: string | null;
  /** 查询时刻（ISO 8601 UTC） */
  retrievedAt: string;
  balances: QuotaBalance[];
  windows: QuotaWindow[];
  /** 提供商原始响应的精简留档（判据 / 排障用，不进摘要） */
  details: Record<string, unknown>;
}

/** 适配器输入（工具行按连接装配；fetchImpl 供测试注入） */
export interface QuotaFetchInput {
  /** 模型池连接名 */
  account: string;
  /** 模型池连接 base_url（额度端点 = 其 origin + 各家固定路径） */
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/** 提供商适配器：fetch → 归一化。失败抛 QuotaFetchError（工具行按连接收敛为 status=error） */
export interface QuotaAdapter {
  readonly id: QuotaProviderId;
  readonly kind: QuotaDoc['kind'];
  /** 官方连接 host（小写）；模型池 base_url 的 host 精确命中才归属本提供商 */
  readonly hosts: readonly string[];
  fetch(input: QuotaFetchInput): Promise<QuotaDoc>;
}
