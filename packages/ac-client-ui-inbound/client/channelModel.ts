// ============================================================
// channelModel.ts —— 通道条目的表单模型（纯函数，零 Vue / 零 RPC——node 可测）
//
// inbound.channels 是领域对象清单（每项约二十个键，嵌套路由模板 / 看护）：表单只
// 管常用键，其余键经「高级」JSON 原样携带（split / merge 一对逆函数）——编辑不清空
// 手写配置与第三方适配器的自定义键。词汇（档位 / 终稿模式）与 ac-inbound-row
// config.ts / service.ts 同词—— inbound-row 测试锁两处不走散。
// ============================================================

/** 通道 id 词形（配对表 / 日志 / egress 引用的身份键） */
export const ID_PATTERN = /^[A-Za-z0-9_.-]+$/;
/** 档位上限候选（序 = 档位序 deny < ask < allow-sandbox < allow-full） */
export const APPROVAL_TIERS = ['deny', 'ask', 'allow-sandbox', 'allow-full'] as const;
/** 终稿回用户模式候选 */
export const DIGEST_MODES = ['always', 'explicit', 'off'] as const;

export type EgressMode = 'default' | 'none' | 'redirect';

/** 表单草稿：文本控件持字符串（placeholder 承载缺省），落盘时类型化 */
export interface ChannelDraft {
  id: string;
  adapter: string;
  enabled: boolean;
  /** 白名单（每行一项；空 = 全拒，system 适配器缺省 system） */
  allowFrom: string;
  /** 凭据引用（env:PREFIX → PREFIX_APP_ID / PREFIX_CLIENT_SECRET） */
  credentialsRef: string;
  /** 可选工作区 id（每行一项） */
  workspaceMenu: string;
  egressMode: EgressMode;
  egressChannel: string;
  egressOpenid: string;
  /** 允许目标：true = '*'；false = targets 清单（空 = 不可派活） */
  targetsAll: boolean;
  targets: string[];
  /** '' = 缺省（allow-sandbox） */
  maxApprovalTier: string;
  receptionTimeoutMs: string;
  pendingTimeoutMs: string;
  maxReplyChars: string;
  maxRepliesPerPending: string;
  mergeWindowMs: string;
  mergeMax: string;
  /** '' = 缺省（always） */
  digestMode: string;
  /** 任务账 / 任务看护：true = 开（缺省——不落键）；false = 显式关 */
  ticketLedger: boolean;
  custody: boolean;
  /** 高级：表单未覆盖的键（JSON 对象文本；空 = 无） */
  advanced: string;
}

export interface ChannelEntry {
  draft: ChannelDraft;
  /** 解析不出 id / adapter 的条目（后端解析期跳过）——只能删除，不开表单 */
  broken: boolean;
}

/** 表单管理的顶层键（其余键进 advanced 原样携带） */
const MANAGED_KEYS = new Set([
  'id', 'adapter', 'enabled', 'allowFrom', 'credentialsRef', 'workspaceMenu', 'egress',
  'mergeWindowMs', 'mergeMax', 'digestMode', 'ticketLedger', 'custody',
  'receptionTimeoutMs', 'pendingTimeoutMs', 'maxReplyChars', 'maxRepliesPerPending', 'route',
]);
/** route 下表单管理的子键（templates / defaultTarget 进 advanced） */
const MANAGED_ROUTE_KEYS = new Set(['allowedTargets', 'maxApprovalTier']);

const NUMERIC_KEYS = [
  'receptionTimeoutMs', 'pendingTimeoutMs', 'maxReplyChars', 'maxRepliesPerPending', 'mergeWindowMs', 'mergeMax',
] as const;
/** 数值键的表单标签与下界（1 = 正整数；0 = 允许关闭） */
const NUMERIC_RULES: Record<(typeof NUMERIC_KEYS)[number], { label: string; min: number }> = {
  receptionTimeoutMs: { label: '判定超时', min: 1 },
  pendingTimeoutMs: { label: '任务过期', min: 1 },
  maxReplyChars: { label: '单条出向上限', min: 1 },
  maxRepliesPerPending: { label: 'reply 次数上限', min: 1 },
  mergeWindowMs: { label: '合并窗口', min: 0 },
  mergeMax: { label: '合并上限', min: 1 },
};

const isEntry = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const numOf = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const lines = (v: unknown): string => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').join('\n') : '');
/** 多行文本 → 清单（去空白行、去首尾空白） */
export const splitLines = (text: string): string[] => text.split('\n').map((s) => s.trim()).filter((s) => s !== '');

export function emptyDraft(): ChannelDraft {
  return {
    id: '', adapter: '', enabled: true, allowFrom: '', credentialsRef: '', workspaceMenu: '',
    egressMode: 'default', egressChannel: '', egressOpenid: '',
    targetsAll: false, targets: [], maxApprovalTier: '',
    receptionTimeoutMs: '', pendingTimeoutMs: '', maxReplyChars: '', maxRepliesPerPending: '',
    mergeWindowMs: '', mergeMax: '', digestMode: '', ticketLedger: true, custody: true, advanced: '',
  };
}

/** 表单未覆盖的键（含 route.templates / route.defaultTarget 与 custody 的非 enabled 字段） */
function extraOf(raw: Record<string, unknown>): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!MANAGED_KEYS.has(k)) extra[k] = v;
  }
  if (isEntry(raw.route)) {
    const r: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw.route)) if (!MANAGED_ROUTE_KEYS.has(k)) r[k] = v;
    if (Object.keys(r).length > 0) extra.route = r;
  }
  if (isEntry(raw.custody)) {
    const c = { ...raw.custody };
    delete c.enabled;
    if (Object.keys(c).length > 0) extra.custody = c;
  }
  return extra;
}

/** 盘上原值 → 表单条目（缺 id / adapter 或非对象 = broken——后端解析期跳过的形态） */
export function entryOf(raw: unknown): ChannelEntry {
  if (!isEntry(raw)) return { draft: emptyDraft(), broken: true };
  const id = str(raw.id);
  const adapter = str(raw.adapter);
  if (id === '' || adapter === '') return { draft: { ...emptyDraft(), id, adapter }, broken: true };
  const route = isEntry(raw.route) ? raw.route : {};
  const allowed = route.allowedTargets;
  // 非法 egress（非 false 非对象）读作 default：后端已跳过该通道并列诊断，保存即修正
  const egressMode: EgressMode = raw.egress === false ? 'none' : isEntry(raw.egress) ? 'redirect' : 'default';
  const ticketLedger = isEntry(raw.ticketLedger) ? raw.ticketLedger.enabled !== false : true;
  const custody = isEntry(raw.custody) ? raw.custody.enabled !== false : true;
  const digest = str(raw.digestMode);
  const extra = extraOf(raw);
  return {
    broken: false,
    draft: {
      id,
      adapter,
      enabled: raw.enabled !== false,
      allowFrom: lines(raw.allowFrom),
      credentialsRef: str(raw.credentialsRef),
      workspaceMenu: lines(raw.workspaceMenu),
      egressMode,
      egressChannel: egressMode === 'redirect' ? str((raw.egress as Record<string, unknown>).channel) : '',
      egressOpenid: egressMode === 'redirect' ? str((raw.egress as Record<string, unknown>).openid) : '',
      targetsAll: allowed === '*',
      targets: Array.isArray(allowed) ? allowed.filter((x): x is string => typeof x === 'string') : [],
      maxApprovalTier: str(route.maxApprovalTier),
      receptionTimeoutMs: numOf(raw.receptionTimeoutMs),
      pendingTimeoutMs: numOf(raw.pendingTimeoutMs),
      maxReplyChars: numOf(raw.maxReplyChars),
      maxRepliesPerPending: numOf(raw.maxRepliesPerPending),
      mergeWindowMs: numOf(raw.mergeWindowMs),
      mergeMax: numOf(raw.mergeMax),
      digestMode: (DIGEST_MODES as readonly string[]).includes(digest) ? digest : '',
      ticketLedger,
      custody,
      advanced: Object.keys(extra).length > 0 ? JSON.stringify(extra, null, 2) : '',
    },
  };
}

/** 草稿校验：首条错误文案（null = 通过）。otherIds = 其余通道 id（撞名闸） */
export function validateDraft(d: ChannelDraft, otherIds: readonly string[]): string | null {
  const id = d.id.trim();
  if (id === '') return '通道 ID 不能为空';
  if (!ID_PATTERN.test(id)) return '通道 ID 只能含字母 / 数字 / _ / - / .';
  if (otherIds.includes(id)) return '通道 ID 已存在：' + id;
  if (d.adapter === '') return '请选择适配器';
  if (d.egressMode === 'redirect') {
    if (d.egressChannel === '') return '转送出口须选择目标通道';
    if (d.egressChannel === id) return '出口不能指向自身通道（回本通道用缺省；不要出口选「无出口」）';
    if (d.egressOpenid.trim() === '') return '转送出口须填收件人 openid';
  }
  for (const k of NUMERIC_KEYS) {
    const t = d[k].trim();
    if (t === '') continue;
    const n = Number(t);
    const rule = NUMERIC_RULES[k];
    if (!Number.isInteger(n) || n < rule.min) return rule.label + '须为 ≥ ' + rule.min + ' 的整数';
  }
  if (d.advanced.trim() !== '') {
    try {
      const v = JSON.parse(d.advanced) as unknown;
      if (!isEntry(v)) return '高级设置须为 JSON 对象';
    } catch {
      return '高级设置须为合法 JSON';
    }
  }
  return null;
}

/** 草稿 → 盘上原值（validateDraft 通过后调用）：只落显式有值的键，缺省不写 */
export function rawOf(d: ChannelDraft): Record<string, unknown> {
  let adv: Record<string, unknown> = {};
  if (d.advanced.trim() !== '') {
    try {
      const v = JSON.parse(d.advanced) as unknown;
      if (isEntry(v)) adv = v;
    } catch { /* validateDraft 已拦 */ }
  }
  const { route: advRoute, custody: advCustody, ...rest } = adv;
  const out: Record<string, unknown> = { ...rest, id: d.id.trim(), adapter: d.adapter };
  if (!d.enabled) out.enabled = false;
  const allowFrom = splitLines(d.allowFrom);
  if (allowFrom.length > 0) out.allowFrom = allowFrom;
  const workspaceMenu = splitLines(d.workspaceMenu);
  if (workspaceMenu.length > 0) out.workspaceMenu = workspaceMenu;
  if (d.credentialsRef.trim() !== '') out.credentialsRef = d.credentialsRef.trim();
  if (d.egressMode === 'none') out.egress = false;
  else if (d.egressMode === 'redirect') out.egress = { channel: d.egressChannel, openid: d.egressOpenid.trim() };
  for (const k of NUMERIC_KEYS) {
    const t = d[k].trim();
    const n = t === '' ? NaN : Number(t);
    if (Number.isFinite(n)) out[k] = n;
  }
  if (d.digestMode !== '') out.digestMode = d.digestMode;
  if (!d.ticketLedger) out.ticketLedger = { enabled: false };
  const route: Record<string, unknown> = { ...(isEntry(advRoute) ? advRoute : {}) };
  if (d.targetsAll) route.allowedTargets = '*';
  else if (d.targets.length > 0) route.allowedTargets = [...d.targets];
  if (d.maxApprovalTier !== '') route.maxApprovalTier = d.maxApprovalTier;
  if (Object.keys(route).length > 0) out.route = route;
  const custody: Record<string, unknown> = { ...(isEntry(advCustody) ? advCustody : {}) };
  if (!d.custody) custody.enabled = false;
  if (Object.keys(custody).length > 0) out.custody = custody;
  return out;
}

/** 运行态读面（inbound/channels RPC 的 channels[] 条目） */
export interface ChannelState {
  id: string;
  adapter: string;
  enabled: boolean;
  running: boolean;
  problem?: string;
  egress?: string;
  pending?: number;
}

/** 运行态 → 状态点 + 文案（状态表达文字 + 颜色双通道） */
export function statusOf(s: ChannelState): { dot: 'ok' | 'err' | 'idle'; text: string } {
  if (s.running) {
    return { dot: 'ok', text: '运行中 · 出口 ' + (s.egress ?? '?') + (s.pending ? ' · 在飞 ' + s.pending : '') };
  }
  if (!s.enabled) return { dot: 'idle', text: s.problem ?? '已停用' };
  return { dot: 'err', text: s.problem ?? '未运行' };
}
