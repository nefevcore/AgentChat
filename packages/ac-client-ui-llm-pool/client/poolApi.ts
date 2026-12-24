// ============================================================
// ac-client-ui-llm-pool/client/poolApi.ts —— Provider 池数据面
//（M29 P1-3d 自 settings/api.ts 归域迁入——T3「数据面跟域走」：
// 视图已随行（PoolManager/Host），数据面随视图归位。2026-09-11 行拆分：
// 原 savePoolDomain 联合域收窄为 llmProviders——searchProviders 写面
// 拆往 ac-client-ui-search-pool/searchPoolApi。2026-09-11 语义归位：
// 模型发现/池模型归一化面自 ui-agents/rosterApi 迁入——原 M29 P1-3b
// 按「名义消费者」误归 agent 面，实为池域词汇〔llm/models RPC +
// llmProviders 发现缓存〕；消费方换源后依赖方向正置为
// agents/conversation → llm-pool。）
//
// 形态：rpc 必传（消费组件经 rpc 契约面 + seam 取用）。池【读取】
// （getPools = config/get 白名单域合成）与 schema 引擎留守 settings
//（全局配置域 + 通用 kit）；此处收【写/探测/发现】面。
// ============================================================

import { callGuarded } from 'ac-client-ui-settings/client/api';

type Rpc = { call<T>(method: string, params?: Record<string, unknown>): Promise<T> };

/** 模型池定向保存（PoolManager 即时落盘——不再等底部「保存配置」全量保存；
 *  api_key 侧信道语义在服务端 config/set：掩码=不动 / ''=删〔locked 守卫
 *  保留〕/ 新值=存；warnings 经 callGuarded toast） */
export async function saveLlmPoolDomain(
  pools: Record<string, any>,
  rpc: Rpc,
): Promise<void> {
  await callGuarded('config/set', { key: 'llmProviders', value: pools }, rpc);
}

/** 删除 Provider 连接凭据（pool:<name>）——删除连接条目时必须同步调用，
 *  否则内置种子名的 /models 发现回写会凭残留凭据"复活"已删条目；目标
 *  locked（在盘不可解密）时服务端保留不删（cr-310）并 warnings 提示 */
export async function deleteLlmPoolCredential(name: string, rpc: Rpc): Promise<void> {
  await callGuarded('llm/pool-credential', { name, value: '' }, rpc);
}

/** 连接引用扫描（cr-99 引用完整性）：引用该连接的 Agent 清单（删除/改名
 *  前消费——静默断路变可见决策）。后端 llm/pool-references（agents 名册扫描）。 */
export async function fetchPoolReferences(
  name: string,
  rpc: Rpc,
): Promise<{ agents: Array<{ id: string; name?: string }> }> {
  const r = await rpc.call<{ agents?: Array<{ id: string; name?: string }> }>('llm/pool-references', { name });
  return { agents: r.agents ?? [] };
}

/** 发现面回包（llm/probe-models | llm/models）：models = 裸名清单（既有消费方
 *  口径）；modelMeta = 端点暴露的上下文窗口（cr-1881——端点未暴露的协议为空） */
export interface PoolDiscovery {
  models: string[];
  /** 索引取值显式含 undefined（按名查端点未暴露的模型 = undefined） */
  modelMeta: Record<string, { contextWindow?: number } | undefined>;
}

/** 免注册连接探测（新建弹窗"填 Key 即读清单"）：连接参数直调协议清单端点
 *  （后端本地代理，不经注册面——保存前可用；不写缓存）。protocol 缺省
 *  openai-compat（cr-39 协议多态）；authHeader / headers 随草稿透传
 *  （Azure api-key 形态 / 网关自定义头，cr-1881）。 */
export async function probeLlmModels(
  conn: { baseUrl: string; apiKey: string; protocol?: string; authHeader?: string; headers?: Record<string, string> },
  rpc: Rpc,
): Promise<PoolDiscovery> {
  const r = await rpc.call<Partial<PoolDiscovery>>('llm/probe-models', {
    base_url: conn.baseUrl,
    api_key: conn.apiKey,
    ...(conn.protocol && conn.protocol !== 'openai-compat' ? { protocol: conn.protocol } : {}),
    ...(conn.authHeader ? { auth_header: conn.authHeader } : {}),
    ...(conn.headers && Object.keys(conn.headers).length > 0 ? { headers: conn.headers } : {}),
  });
  return { models: r.models ?? [], modelMeta: r.modelMeta ?? {} };
}

/**
 * 视觉能力探测（模型能力元数据）：逐模型 1×1 图最小请求三态判定
 * （true/false/null=未知）。免注册路径（base_url+api_key，保存前可用）
 * 与注册路径（provider 名——后端附加 pool:<名> 凭据）双形态。
 */
export async function probeLlmVision(
  input: { baseUrl?: string; apiKey?: string; provider?: string; models: string[] },
  rpc: Rpc,
): Promise<{ results: Record<string, boolean | null> }> {
  const r = await rpc.call<{ results?: Record<string, boolean | null> }>('llm/probe-vision', {
    models: input.models,
    ...(input.baseUrl ? { base_url: input.baseUrl, ...(input.apiKey ? { api_key: input.apiKey } : {}) } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
  });
  return { results: r.results ?? {} };
}

// ── 池模型元数据与发现面（2026-09-11 自 ui-agents/rosterApi 迁入——语义
//    归位：模型发现/池条目 models 归一化是池域词汇，Agent 面与池管理面
//    共消费；原 fetchAgentModels 更名 fetchPoolModels） ──

/** 模型能力元数据条目（与后端 PoolModelEntry 同形）；manual = 手工新增
 *  （端点不暴露 /models 清单时手工加的模型 id——发现刷新不冲掉）；
 *  contextWindow = 上下文窗口 token 数（cr-1876 归档预算钳位的事实来源——读取
 *  清单时端点暴露则自动回填〔cr-1881〕，未暴露可手填；正整数才收） */
export interface PoolModelMeta {
  model: string;
  vision?: true;
  hidden?: true;
  manual?: true;
  contextWindow?: number;
}

/** 池条目 models 宽容归一（读侧唯一解析点）：裸名 string / 对象
 *  {model, vision?, hidden?, manual?, contextWindow?} 双形态 → 统一对象形态。 */
export function poolModelEntries(raw: unknown): PoolModelMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: PoolModelMeta[] = [];
  const seen = new Set<string>();
  for (const m of raw) {
    let e: PoolModelMeta | undefined;
    if (typeof m === 'string' && m) e = { model: m };
    else if (m !== null && typeof m === 'object' && typeof (m as { model?: unknown }).model === 'string' && (m as { model: string }).model) {
      const o = m as { model: string; vision?: unknown; hidden?: unknown; manual?: unknown; contextWindow?: unknown };
      const contextWindow = typeof o.contextWindow === 'number' && Number.isInteger(o.contextWindow) && o.contextWindow > 0 ? o.contextWindow : undefined;
      e = {
        model: o.model,
        ...(o.vision === true ? { vision: true } : {}),
        ...(o.hidden === true ? { hidden: true } : {}),
        ...(o.manual === true ? { manual: true } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
      };
    }
    if (!e || seen.has(e.model)) continue;
    seen.add(e.model);
    out.push(e);
  }
  return out;
}

/** 条目是否携带元数据（任一标志 / 容量声明）——保存时裸名与对象形态的分界：
 *  无元数据落裸名（与后端 normalizePoolModels 同判） */
export function poolModelHasMeta(e: PoolModelMeta): boolean {
  return e.vision === true || e.hidden === true || e.manual === true || e.contextWindow !== undefined;
}

/**
 * 发现结果并入既有清单（「读取模型」的归一点；cr-1580 合并语义 + cr-1881 窗口
 * 回填）：既有项元数据原样保留，未声明窗口而端点暴露 → 补入（手配不被端点值
 * 覆盖）；端点新名字带窗口落对象形态、不带落裸名。keepExisting = 既有清单整表
 * 保留（注册路径的缓存回写：手工条目 / 已下架模型不丢）；false = 以端点清单为
 * 准（表单草稿：下架即移出，手工条目仍保留）。
 */
export function mergeDiscoveredModels(existing: unknown, found: PoolDiscovery, keepExisting: boolean): Array<string | PoolModelMeta> {
  const prev = poolModelEntries(existing);
  const byModel = new Map(prev.map((e) => [e.model, e] as const));
  const ofModel = (model: string): string | PoolModelMeta => {
    const e = byModel.get(model);
    const w = found.modelMeta[model]?.contextWindow;
    if (e === undefined) return w === undefined ? model : { model, contextWindow: w };
    const merged = e.contextWindow === undefined && w !== undefined ? { ...e, contextWindow: w } : e;
    return poolModelHasMeta(merged) ? merged : model;
  };
  const seen = new Set<string>();
  const out: Array<string | PoolModelMeta> = [];
  for (const e of prev) {
    if (!keepExisting && e.manual !== true) continue;
    seen.add(e.model);
    out.push(ofModel(e.model));
  }
  for (const m of found.models) {
    if (seen.has(m)) continue;
    seen.add(m);
    out.push(ofModel(m));
  }
  return out;
}

/** 上下文窗口的徽章文案：≥1M 取 M、≥1K 取 K（值 ≥10 取整，否则一位小数），其余原数 */
export function formatContextWindow(n: number): string {
  const unit = n >= 1_000_000 ? 1_000_000 : n >= 1_000 ? 1_000 : 1;
  const v = n / unit;
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10}${unit === 1_000_000 ? 'M' : unit === 1_000 ? 'K' : ''}`;
}

/** 连接默认模型解析（与后端 defaultPoolConnection 单口径）：defaultModel
 *  优先 → 旧别名形态 entry.model → models 可见清单降序首项（≈命名最新，
 *  hidden 跳过）；无可解析模型 → undefined。Agent 面切换 Provider 的落点
 *  与「当前生效」摘要共用（cr-312：切 Provider 摘要不更新的根因修复） */
export function poolDefaultModel(entry: unknown): string | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const e = entry as { defaultModel?: unknown; model?: unknown; models?: unknown };
  for (const k of ['defaultModel', 'model'] as const) {
    if (typeof e[k] === 'string' && e[k]) return e[k];
  }
  const visible = poolModelEntries(e.models).filter((m) => m.hidden !== true).map((m) => m.model);
  return [...visible].sort((a, b) => b.localeCompare(a))[0];
}


/** 模型发现（llm/models 真 /models 代理：后端附加 pool:<name> 凭据；
 *  refresh = 强制拉取并回写发现缓存——下拉随刷新联动。消费者：
 *  PoolManager〔本行〕+ AgentPane〔ui-agents〕/ ChatInput〔conversation〕） */
export async function fetchPoolModels(
  name: string,
  refresh: boolean,
  rpc: Rpc,
): Promise<PoolDiscovery> {
  const r = await rpc.call<Partial<PoolDiscovery>>('llm/models', { name, ...(refresh ? { refresh: true } : {}) });
  return { models: r.models ?? [], modelMeta: r.modelMeta ?? {} };
}

/** 模型菜单分组（连接 × 发现清单——ChatInput 模型菜单、设置「默认会话设置」节与
 *  Agent 设置模型行共用的选项形态；icon = provider 品牌 logo，cr-203） */
export interface PoolModelGroup {
  name: string;
  icon?: string;
  iconColor?: string;
  models: Array<{ model: string; isDefault: boolean; vision: boolean }>;
}

/** 池连接 → 模型菜单分组：只列有可见发现清单的连接（$ 前缀内部键与 hidden
 *  模型不进选项——未配置/调不通的连接选了也没意义，P5 口径）。 */
export function poolModelGroups(pools: unknown): PoolModelGroup[] {
  if (pools === null || typeof pools !== 'object') return [];
  const out: PoolModelGroup[] = [];
  for (const [name, raw] of Object.entries(pools as Record<string, unknown>)) {
    if (name.startsWith('$')) continue;
    const entry = (raw ?? {}) as { models?: unknown; defaultModel?: unknown; base_url?: unknown };
    const models = poolModelEntries(entry.models).filter((m) => m.hidden !== true);
    if (models.length === 0) continue;
    const defaultModel = typeof entry.defaultModel === 'string' ? entry.defaultModel : '';
    const icon = providerIconOf(entry.base_url);
    out.push({
      name,
      ...(icon ? { icon, iconColor: providerIconColor(icon) ?? '' } : {}),
      models: models.map((m) => ({ model: m.model, isDefault: m.model === defaultModel, vision: m.vision === true })),
    });
  }
  return out;
}

/** 表单单下拉的平铺选项（cr-1722：连接 × 模型双下拉合并为按连接分组的单下拉——
 *  kit Select 选项形态；分组随行：group 只在组首项带，Select 在组名变化处画组标题，
 *  调用方在组首项之前插入的同类项带上同一 group 名即并入同组） */
export interface PoolModelSelectOption {
  /** name@model 单值引用（与输入栏模型菜单同引用形态） */
  value: string;
  /** 显示文案 = `name@model` 全形（cr-1987 用户裁决：同一模型登记在多个连接时，光看模型名
   *  无法一眼区分——组标题只在组首画，平铺后更不可辨；所有模型选择控件统一此形）。
   *  cr-1999 起全形只作触发器文案 / title / aria，弹层选项行按 prefix 分段渲染 */
  label: string;
  /** label 的前导弱化段（= `name@`，cr-1999）：弹层行画成 text-3 可缩省略段，其后 label
   *  剩余部分（模型名）不缩——窄弹层下省略只吃连接段，模型名始终完整（连接已由组标题 +
   *  品牌图标标出，模型名才是行内唯一区分信息） */
  prefix?: string;
  group?: string;
  icon?: string;
  iconColor?: string;
  disabled?: boolean;
}

/** 模型分组 → kit Select 平铺选项（Agent 设置模型行与设置「默认会话设置」节共用） */
export function poolModelSelectOptions(groups: PoolModelGroup[]): PoolModelSelectOption[] {
  return groups.flatMap((g) => g.models.map((m, i) => ({
    value: `${g.name}@${m.model}`,
    label: `${g.name}@${m.model}`,
    prefix: `${g.name}@`,
    ...(i === 0 ? { group: g.name } : {}),
    ...(g.icon ? { icon: g.icon, iconColor: g.iconColor } : {}),
  })));
}

/** 模型引用的读出文案（cr-1987 统一 name@model 形）：'p@m' 原样；'p@' → 'p@连接默认'；裸名原样 */
export function poolModelRefLabel(ref: string): string {
  const at = ref.indexOf('@');
  if (at < 0) return ref;
  const pool = ref.slice(0, at);
  const model = ref.slice(at + 1);
  return model ? ref : `${pool}@连接默认`;
}

/** 「模型」单下拉的完整选项表（cr-1723：Agent 设置模型行与新建 Agent 弹窗共用）：
 *  默认项 + 按连接分组（组首「p@模型（连接默认）」= 跟随该连接默认模型——provider
 *  显式 + model 空的引用形态 'p@'；其后逐个模型 'p@m'，文案皆 name@model 全形）+ 无可选
 *  模型时的禁选说明项。defaultLabel = 默认项文案（各消费方按语境措辞） */
export function poolModelPickerOptions(pools: unknown, defaultLabel: string): PoolModelSelectOption[] {
  const opts: PoolModelSelectOption[] = [{ value: '', label: defaultLabel }];
  const entries = (pools ?? {}) as Record<string, unknown>;
  for (const g of poolModelGroups(pools)) {
    const brand = g.icon ? { icon: g.icon, iconColor: g.iconColor } : {};
    const dm = poolDefaultModel(entries[g.name]); // 组内可见清单非空 ⇒ 必可解析
    opts.push({ value: `${g.name}@`, label: dm ? `${g.name}@${dm}（连接默认）` : `${g.name}@（连接默认）`, prefix: `${g.name}@`, group: g.name, ...brand });
    opts.push(...poolModelSelectOptions([g]));
  }
  if (opts.length === 1) {
    opts.push({ value: '__none__', label: '暂无可选模型（连接未配置或未发现清单——到「模型管理」读取）', disabled: true });
  }
  return opts;
}

/** 发现清单缺失的连接补拉（llm/models——不带 refresh：命中缓存即回，未缓存
 *  才真拉取并回写 config）。attempted = 调用方持有的「已尝试连接」集（每连接
 *  每页一次；可达性判定「在池无缓存：探测结算即不可达」同读此集）；逐连接
 *  回调 onDiscovered（渐进上屏，不等最慢的连接）。失败静默：该连接保持无
 *  清单，不出现在选项里。 */
export function discoverPoolModels(
  pools: unknown,
  attempted: Set<string>,
  call: (name: string) => Promise<{ models?: string[] }>,
  onDiscovered: (name: string, models: string[]) => void,
): void {
  if (pools === null || typeof pools !== 'object') return;
  for (const [name, entry] of Object.entries(pools as Record<string, { models?: unknown } | null>)) {
    if (name.startsWith('$') || attempted.has(name)) continue;
    const cached = entry?.models;
    if (Array.isArray(cached) && cached.length > 0) continue;
    attempted.add(name);
    void call(name)
      .then((r) => {
        if (Array.isArray(r.models) && r.models.length > 0) onDiscovered(name, r.models);
      })
      .catch(() => undefined);
  }
}

/** 模型引用可达性（保守：拿不准 = 可达——失效回落只作用于确证失效的引用）：
 *  `name@model` 的连接不在池、或连接有发现清单而清单不含该模型 = 不可达；
 *  裸名 = 全部连接都有发现清单而无一含它才不可达。池为空（未装载/未配置）
 *  与连接在池但无清单（未探测）都不作失效证据。 */
export function poolModelReachable(pools: unknown, ref: string): boolean {
  const entries = Object.entries((pools ?? {}) as Record<string, unknown>).filter(([k]) => !k.startsWith('$'));
  if (entries.length === 0) return true;
  const lists = entries.map(([, e]) => poolModelEntries((e as { models?: unknown } | null)?.models).map((m) => m.model));
  const at = ref.indexOf('@');
  if (at > 0) {
    const idx = entries.findIndex(([k]) => k === ref.slice(0, at));
    if (idx === -1) return false; // 连接不在池
    const list = lists[idx]!;
    return list.length === 0 || list.includes(ref.slice(at + 1));
  }
  return !(lists.every((l) => l.length > 0) && !lists.some((l) => l.includes(ref)));
}

/** provider 品牌图标（cr-203 模型菜单）：按 base_url 域名匹配 simple-icons
 *  logo（si- 名住 webui-kit icons.ts）；未命中 undefined——消费方回退 cpu。
 *  映射面与 LLM_PROVIDER_TEMPLATES 同源维护（settings/api.ts）。 */
const PROVIDER_ICON_BY_HOST: Record<string, string> = {
  'api.openai.com': 'si-openai',
  'api.anthropic.com': 'si-anthropic',
  'api.individual.githubcopilot.com': 'si-github-copilot',
  'bedrock-runtime.us-east-1.amazonaws.com': 'si-aws',
  'api.deepseek.com': 'si-deepseek',
  'generativelanguage.googleapis.com': 'si-gemini',
  'router.huggingface.co': 'si-huggingface',
  'api.minimaxi.com': 'si-minimax',
  'api.minimax.cn': 'si-minimax',
  'api.mistral.ai': 'si-mistral',
  'api.moonshot.cn': 'si-moonshot',
  'api.moonshot.ai': 'si-moonshot',
  'api.kimi.com': 'si-kimi',
  'integrate.api.nvidia.com': 'si-nvidia',
  'opencode.ai': 'si-opencode',
  'openrouter.ai': 'si-openrouter',
  'dashscope.aliyuncs.com': 'si-qwen',
  'maas.aliyuncs.com': 'si-qwen',
  'ai-gateway.vercel.sh': 'si-vercel',
  'api.x.ai': 'si-x',
  'api.xiaomimimo.com': 'si-xiaomi',
  'token-plan-cn.xiaomimimo.com': 'si-xiaomi',
  'open.bigmodel.cn': 'si-zai',
  'api.z.ai': 'si-zai',
};

/** 后缀域键（azure 占位符 <资源名>.openai.azure.com 等子域形态） */
const PROVIDER_ICON_SUFFIX: Array<[string, string]> = [
  ['.openai.azure.com', 'si-azure'],
  ['.amazonaws.com', 'si-aws'],
];

/** 品牌官方色（cr-206，simple-icons 档案 hex）：彩色系双主题同值；
 *  黑白系（openai/github-copilot/opencode/vercel/x）不进表——跟随
 *  currentColor（主题墨色），避免暗色下纯黑不可见。 */
const PROVIDER_ICON_COLOR: Record<string, string> = {
  'si-anthropic': '#D97757',
  'si-aws': '#FF9900',
  'si-azure': '#0078D4',
  'si-deepseek': '#4D6BFE',
  'si-gemini': '#4796E3',
  'si-huggingface': '#FFD21E',
  'si-minimax': '#FF3CEF',
  'si-mistral': '#FA520F',
  'si-moonshot': '#16B2F0',
  'si-kimi': '#16B2F0',
  'si-nvidia': '#76B900',
  'si-openrouter': '#656FF5',
  'si-qwen': '#615CED',
  'si-xiaomi': '#FF6900',
  'si-zai': '#134cff',
};

/** 品牌色（未收录品牌 undefined → 继承 currentColor） */
export function providerIconColor(iconName: string | undefined): string | undefined {
  return iconName ? PROVIDER_ICON_COLOR[iconName] : undefined;
}

export function providerIconOf(baseUrl: unknown): string | undefined {
  if (typeof baseUrl !== 'string' || !baseUrl) return undefined;
  // 模板占位符 URL（如 https://<资源名>.openai.azure.com/...）含非法字符，
  // URL 构造器会抛——退化手动取 host 段（// 后到首 / 前，再去端口）
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    const m = baseUrl.match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#]+)/i);
    if (!m) return undefined;
    host = m[1].split(':')[0];
  }
  if (PROVIDER_ICON_BY_HOST[host]) return PROVIDER_ICON_BY_HOST[host];
  return PROVIDER_ICON_SUFFIX.find(([suffix]) => host.endsWith(suffix))?.[1];
} 
