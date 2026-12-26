// ============================================================
// ac-client-ui-agents/client/rosterApi.ts —— 名册/池/Token/Agent 配置
// 直连数据面（agent 数据面唯一宿主：createAgent/getAgentConfig/
// saveAgentConfig 住此；模型发现/池模型归一化是池域词汇，住
// ui-llm-pool/client/poolApi〔fetchPoolModels/poolModelEntries/
// visibleModelNames〕，不在此处）
//
// ConversationView 族（TokenGauge 仪表 + AgentHeaderActions 删除 Agent，
//  均经 conversation:header-widget 席位贡献）与 ChatInput（模型菜单）经
// 跨包 import 消费；rpc 必传（RpcClientFace 契约面）。
// ============================================================
import type { RpcClientFace } from 'ac-client-runtime';
import { VIEWER_ID } from 'ac-client-runtime';
import { securityAllowedPathsOf } from './agentVocab.ts';
import type { AgentConfigViews } from 'ac-client-ui-settings/client/api';

type Rpc = Pick<RpcClientFace, 'call'>;

// ── Agent 配置面（rpc 必传同宿形态） ──

/** llmParams 透传键全集（与 ac-agents LLM_SAMPLING_KEYS 白名单逐键一致——
 *  纯手工镜像，交叉锁定测试 tests/sampling-keys-parity.test.ts 单源对齐） */
export const LLM_SAMPLING_KEYS = [
  'temperature', 'max_tokens', 'top_p', 'response_format', 'stop',
  'reasoning_effort', 'thinking', 'logprobs', 'top_logprobs', 'tool_choice',
] as const;

/** 模型池反查（池条目名 = provider 名——双字段引用无别名形态，
 *  ref 回显只按 provider 名匹配；无匹配 → undefined） */
function llmPoolRefOf(pools: Record<string, any>, provider: unknown): string | undefined {
  if (typeof provider !== 'string' || !provider) return undefined;
  const entry = pools[provider];
  return entry && typeof entry === 'object' ? provider : undefined;
}

/** Agent 配置双视图 + 菜单行清单（rows = 骨架 ∪ 装备行 id——v3 读面投影恒为
 *  include 形态，数组形态容忍存量；档位可编辑性等 UI 判定消费） */
export interface AgentConfigView extends AgentConfigViews {
  rows: string[];
  /** 声明单元原始快照（保存 diff 基线） */
  unitsSaved?: Record<string, Record<string, unknown>>;
}





/** Agent 配置双视图（get-config + SYSTEM/AGENTS.md 双 read-doc 并取 + 池名回显）。
 *  persona 文档双名同义（对齐生态事实标准 AGENTS.md）：读序
 *  AGENTS.md 优先、AGENT.md（存量名）回退；保存归一写 AGENTS.md。 */
export async function getAgentConfig(agentId: string, rpc: Rpc, declaredUnits: readonly string[] = []): Promise<AgentConfigView> {
  const agentDoc = await rpc
    .call<{ content?: string }>('agents/read-doc', { agentId, name: 'AGENTS.md' })
    .catch(() => ({ content: undefined }));
  const [cfgR, sysR, agentLegacyR, poolsR] = await Promise.all([
    rpc.call<{ config?: Record<string, any> }>('agents/get-config', { agentId }),
    rpc.call<{ content?: string }>('agents/read-doc', { agentId, name: 'SYSTEM.md' }).catch(() => ({ content: undefined })),
    // AGENT.md 存量回退：仅当 AGENTS.md 未命中时才取（旧名文档不删，读序兼容）
    agentDoc.content === undefined
      ? rpc.call<{ content?: string }>('agents/read-doc', { agentId, name: 'AGENT.md' }).catch(() => ({ content: undefined }))
      : Promise.resolve({ content: undefined }),
    // 池反查（快照语义）：后端 AgentConfig 不存池引用——保存时引用被拆为
    // provider/model 双字段，读回按 provider 名（= 连接条目名）回显 $ref
    // （仅展示定位；池内容后续变更不追踪）。config/get 失败容忍 → 不设 $ref。
    fetchPools(rpc).catch(() => ({ llmProviders: {} as Record<string, any>, searchProviders: {} as Record<string, any> })),
  ]);
  const c = cfgR.config ?? {};
  const ref = llmPoolRefOf(poolsR.llmProviders, c.provider);
  const settings = (c.settings ?? {}) as Record<string, unknown>;
  // 声明单元：按调用方给的单元名清单（config/schema 的 agentConfig——
  // owning 包自述 per-Agent 参数面）原样物化为 raw.units[unit]；缺席单元不落键（= 继承态），
  // 单元值须为非空对象（旧 string 形状 / 空对象视同未设置——不在声明面的形状不编辑）。
  // 原始快照随行（保存时 diff——只写草稿动过的单元）
  const units: Record<string, Record<string, unknown>> = {};
  for (const unit of declaredUnits) {
    const u = settings[unit];
    if (u !== null && typeof u === 'object' && !Array.isArray(u) && Object.keys(u).length > 0) units[unit] = { ...u };
  }
  // 沙箱：Agent 层安全单元 settings.security 原样物化为 raw.security（非空
  // 对象才落键——缺席 / 空对象 = 未设置）。单元内其余键（workdir / 追加黑名单等）随行：
  // 表单只编辑 allowedPaths，保存时不触碰它们。security 不进声明单元面（专属行）——
  // 与 raw.units 互斥（调用方的单元清单由 schema 派生，不含 security）
  const securityUnit = settings['security'];
  const view = {
    agent_id: String(c.id ?? agentId),
    name: c.name ?? c.description ?? c.id ?? agentId,
    virtual: c.virtual,
    ...(c.access !== undefined ? { access: c.access } : {}),
    ...(c.toolMode !== undefined ? { toolMode: c.toolMode } : {}),
    ...(c.levels !== undefined ? { levels: c.levels } : {}),
    llm: {
      provider: c.provider ?? '',
      ...(c.model ? { model: c.model } : {}),
      ...(typeof c.llmParams === 'object' && c.llmParams ? c.llmParams : {}),
      ...(ref ? { $ref: ref } : {}),
    },
    ...(c.maxSteps !== undefined ? { max_steps: c.maxSteps } : {}),
    ...(Object.keys(units).length > 0 ? { units } : {}),
    ...(securityUnit && typeof securityUnit === 'object' && !Array.isArray(securityUnit)
      && Object.keys(securityUnit).length > 0 ? { security: { ...securityUnit } } : {}),
  };
  return {
    agent_id: view.agent_id,
    raw: view,
    effective: view,
    /** 声明单元原始快照（保存 diff 的基线；不进 raw——不参与草稿脏检测的序列化；与 raw.units
     *  不共享引用——草稿侧任何原地写都不得污染基线） */
    unitsSaved: structuredClone(units),
    sysContent: sysR.content ?? '',
    agentContent: agentDoc.content ?? agentLegacyR.content ?? '',
    rows: (Array.isArray(c.rows) ? c.rows : Array.isArray(c.rows?.include) ? c.rows.include : [])
      .filter((r: unknown): r is string => typeof r === 'string'),
  };
}

/** 保存 Agent 配置（patch 映射 + 文档双写）。
 *  llm.api_key 不上送——apiKey 归 Provider 连接定义（设置 → 模型管理），
 *  Agent 面不可覆盖。 */
export async function saveAgentConfig(
  agentId: string,
  payload: {
    config: Record<string, any>;
    sysContent?: string;
    agentContent?: string;
    /** 声明单元原始快照（getAgentConfig 回包——保存 diff 基线；缺省 = 无 diff 面） */
    unitsSaved?: Record<string, Record<string, unknown>>;
  },
  rpc: Rpc,
): Promise<{ success?: boolean; error?: string; unitsAfter?: Record<string, Record<string, unknown>> }> {
  const bodyCfg = payload.config;
  const llm = (bodyCfg.llm ?? {}) as Record<string, any>;
  const patch: Record<string, unknown> = {};
  if (bodyCfg.name !== undefined) patch.name = bodyCfg.name;
  // provider '' = 「默认」（跟随模型池默认连接）——显式 null 清除覆盖
  //（与 model 同款语义：deepMerge 缺键删不掉，null 落存 + 投递侧回落）
  if (llm.provider !== undefined) patch.provider = llm.provider || null;
  // model ''/null = 显式清除（「默认」= 按全局设置的默认模型处理）——
  // 服务端 deepMerge 以 null 覆盖落存，投递侧回落默认池连接
  if (llm.model !== undefined) patch.model = llm.model || null;
  const lp: Record<string, unknown> = {};
  for (const k of LLM_SAMPLING_KEYS) {
    if (llm[k] !== undefined) lp[k] = llm[k];
  }
  if (Object.keys(lp).length) patch.llmParams = lp;
  if (bodyCfg.max_steps !== undefined) patch.maxSteps = bodyCfg.max_steps;
  // 档位/模式/行内档位走 access/toolMode/levels（AgentPane 抉择组直写）；
  // tags 不透传。
  if (bodyCfg.access !== undefined) patch.access = bodyCfg.access || null;
  if (bodyCfg.toolMode !== undefined) patch.toolMode = bodyCfg.toolMode || null;
  if (bodyCfg.levels !== undefined) patch.levels = bodyCfg.levels;
  // 设置单元补丁（按单元名聚拢；服务端深合并、null 删键——单元级 null 删单元文件）。
  // 只写表单编辑的单元：其余设置单元归装配通道（raw.settings）与
  // Agent 基座视图，不经此映射。
  const units: Record<string, unknown> = {};
  // 声明单元：草稿 units vs 原始快照逐单元 diff——有差异的单元写字段级补丁
  //（草稿缺的键 = null 删键 → 回落全局层 / 行缺省；草稿整单元清空 = 单元级 null 删单元）。
  // 审批行走本通道：单元 'permission-gate'
  const draftUnits: Partial<Record<string, Record<string, unknown>>> = (bodyCfg.units ?? {}) as Record<string, Record<string, unknown>>;
  for (const [unit, saved] of Object.entries(payload.unitsSaved ?? {})) {
    const draft = draftUnits[unit];
    // 草稿整单元缺席 / 空 = 恢复继承（单元级 null——服务端删单元文件）
    if (draft === undefined || Object.keys(draft).length === 0) { units[unit] = null; continue; }
    const keys = new Set([...Object.keys(saved), ...Object.keys(draft)]);
    const diff: Record<string, unknown> = {};
    let changed = false;
    for (const k of keys) {
      if (JSON.stringify(draft[k]) === JSON.stringify(saved[k])) continue;
      changed = true;
      if (k in draft) diff[k] = draft[k];
      else diff[k] = null;
    }
    if (!changed) continue;
    units[unit] = diff;
  }
  // 草稿里有、快照里无的单元（原继承态 → 首次覆盖）：整单元写入
  const savedUnits = payload.unitsSaved ?? {};
  for (const [unit, draft] of Object.entries(draftUnits)) {
    if (draft === undefined || unit in savedUnits || Object.keys(draft).length === 0) continue;
    units[unit] = { ...draft };
  }
  // 沙箱允许路径：只写 allowedPaths 一个键（单元内其余键不动）。清空 =
  // 恢复默认：单元内无其余键 → 单元级 null（回到未设置）；有 → 键级 null
  const security = bodyCfg.security;
  if (security !== undefined) {
    const paths = securityAllowedPathsOf(bodyCfg);
    const others = Object.keys(security && typeof security === 'object' ? security : {}).filter((k) => k !== 'allowedPaths');
    units.security = paths.length > 0 ? { allowedPaths: paths } : others.length > 0 ? { allowedPaths: null } : null;
  }
  if (Object.keys(units).length > 0) patch.settings = units;
  await rpc.call('agents/update-config', { agentId, patch });
  // 回传确认后的单元快照：按服务端 patch 语义（applyConfigPatch：字段 null 删键、单元 null 删单元）
  // 把已发补丁应用到旧快照。调用方据此刷新 diff 基线——否则「删键保存 →
  // 加回原值再保存」会被陈旧基线判为未改动而静默丢失
  const unitsAfter: Record<string, Record<string, unknown>> = {};
  for (const [unit, saved] of Object.entries(payload.unitsSaved ?? {})) unitsAfter[unit] = { ...saved };
  for (const [unit, p] of Object.entries(units)) {
    if (p === null) { delete unitsAfter[unit]; continue; }
    const patch = p as Record<string, unknown>;
    const cur = { ...(unitsAfter[unit] ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete cur[k];
      else cur[k] = v;
    }
    if (Object.keys(cur).length > 0) unitsAfter[unit] = cur;
    else delete unitsAfter[unit];
  }
  // 文档双写：空串=删（sysEnabled off 语义）
  if (typeof payload.sysContent === 'string') {
    await rpc.call('agents/save-doc', { agentId, name: 'SYSTEM.md', content: payload.sysContent }).catch(() => undefined);
  }
  if (typeof payload.agentContent === 'string') {
    await rpc.call('agents/save-doc', { agentId, name: 'AGENTS.md', content: payload.agentContent }).catch(() => undefined);
  }
  return { success: true, unitsAfter };
}

/** 会话 Token 用量返回形（session/tokens 热面——只保留仪表消费面：
 *  比例 / 档位前端按含固定开销的分子本地算） */
export interface SessionTokens {
  tokenCount?: number;
  /** 发言行数（索引口径跨域镜像近似——前端只作非空判定） */
  messageCount?: number;
  maxContextTokens?: number;
  /** P+delta 外推面：P = 末 run 真实 prompt；estSince = 锚后新行
   *  est 合计（后端跨代守卫已滤——出场即有效）。缺席 = 降级净估算。 */
  pdelta?: { prompt: number; estSince: number };
  /** 压缩史（弹层「压缩历史」区数据源；detail 拉取才附） */
  compactions?: Array<{
    domain: string;
    generation: number;
    endTs: number;
    summaryLen: number | null;
    summaryTokens?: number | null;
    stats: { shadowedRows?: number; estimatedTokens?: number } | null;
  }>;
}

/** 会话 Token 用量（session/tokens 热面透传；会话键 = single sid / 直答
 *  viewer 对桶键）。agentId 恒传——否则后端要靠 owningAgentOf 扫全部
 *  agent 目录推导承载 Agent；前端本就持有该值。
 *  detail = 附压缩史（弹层打开时拉；步 / 收束 / 轮询的热面不要）。 */
export async function fetchSessionTokens(
  agentId: string,
  rpc: Rpc,
  opts?: { conversationId?: string; detail?: boolean },
): Promise<SessionTokens> {
  const r = await rpc.call<{
    messageCount?: number;
    contextTokens?: number;
    maxContextTokens?: number;
    pdelta?: { prompt: number; estSince: number };
    compactions?: SessionTokens['compactions'];
  }>('session/tokens', {
    conversationId: opts?.conversationId ?? [VIEWER_ID.value, agentId].sort().join('~'),
    agentId,
    ...(opts?.detail ? { detail: true } : {}),
  });
  return {
    tokenCount: r.contextTokens ?? 0,
    messageCount: r.messageCount ?? 0,
    maxContextTokens: r.maxContextTokens ?? 1_000_000,
    ...(r.pdelta ? { pdelta: r.pdelta } : {}),
    ...(r.compactions ? { compactions: r.compactions } : {}),
  };
}

/** 删除 Agent（agents/delete） */
export async function deleteAgent(agentId: string, rpc: Rpc): Promise<{ success?: boolean; error?: string }> {
  await rpc.call('agents/delete', { agentId });
  return { success: true };
}

/** Provider 池（config/get 白名单域合成；ChatInput 模型菜单数据源） */
export async function fetchPools(
  rpc: Rpc,
): Promise<{ llmProviders: Record<string, Record<string, unknown>>; searchProviders: Record<string, Record<string, unknown>> }> {
  const r = await rpc.call<{ config?: Record<string, unknown> }>('config/get');
  const cfg = r.config ?? {};
  return {
    llmProviders: (cfg.llmProviders ?? cfg.llm ?? {}) as Record<string, Record<string, unknown>>,
    searchProviders: (cfg.searchProviders ?? {}) as Record<string, Record<string, unknown>>,
  };
}

// ---- 头像（preview 真实 HTTP multipart 面，浏览器直连） ----

export function uploadAvatar(agentId: string, file: File): Promise<{ success?: boolean; version?: string; error?: string }> {
  const form = new FormData();
  form.append('file', file);
  return fetch(`/api/agents/${encodeURIComponent(agentId)}/avatar`, { method: 'POST', body: form }).then(async (resp) => {
    if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error ?? `HTTP ${resp.status}`);
    return resp.json() as Promise<{ success?: boolean; version?: string; error?: string }>;
  });
}

export async function deleteAvatar(agentId: string): Promise<{ success?: boolean; deleted?: boolean; error?: string }> {
  const resp = await fetch(`/api/agents/${encodeURIComponent(agentId)}/avatar`, { method: 'DELETE' });
  if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error ?? `HTTP ${resp.status}`);
  return resp.json() as Promise<{ success?: boolean; deleted?: boolean; error?: string }>;
}


/** Agent 头像 URL（版本化：v=avatarVersion〔size:mtimeMs〕恒 immutable
 *  长缓存；无版本〔旧后端/初始装载〕退时间戳防缓存粘连）。名册合成与上传
 *  成功后的即时同步共用单源（回退参数形态〔t= vs ?t=〕只写一处） */
export function avatarUrl(agentId: string, version?: string): string {
  const q = version ? `v=${encodeURIComponent(version)}` : `t=${Date.now()}`;
  return `/api/agents/${encodeURIComponent(agentId)}/avatar?${q}`;
}

// ---- 名册写面 ----

/** 创建 Agent（src 形状 → preview AgentConfig 白名单）。tags 不透传——
 *  授权 = 行装载；system 可选透传（首启向导的人格字段） */
export async function createAgent(
  payload: { id?: string; name?: string; provider?: string; llm?: Record<string, unknown>; tools?: unknown; system?: string },
  rpc: Pick<RpcClientFace, 'call'>,
): Promise<{ success?: boolean; agentId?: string; error?: string }> {
  const config: Record<string, unknown> = {};
  if (payload.id) config.id = payload.id;
  if (payload.name) config.name = payload.name;
  if (payload.provider) config.provider = payload.provider;
  const model = (payload.llm as Record<string, unknown> | undefined)?.model;
  if (typeof model === 'string' && model) config.model = model;
  if (payload.tools !== undefined) config.tools = payload.tools;
  if (payload.system && payload.system.trim()) config.system = payload.system;
  const r = await rpc.call<{ config?: { id?: string } }>('agents/create', { config });
  return { success: true, agentId: r.config?.id ?? payload.id };
}
