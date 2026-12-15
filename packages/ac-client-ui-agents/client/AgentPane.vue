<script setup lang="ts">
// ============================================================
// AgentPane.vue —— Agent 设置 · 表单列（cr-1687 2026-12-10 重写；
// cr-1700 2026-12-12 改单屏双栏的右栏；cr-1720 2026-12-12 细节收口；cr-1721
// 2026-12-12「移除头像」钮退役；cr-1722 2026-12-12 模型行改单下拉；cr-1730
// 2026-12-12「基本信息」+「模型」合并为「默认会话设置」并补「工具审批」行；
// cr-1732 2026-12-12 增「沙箱」分区——允许路径的编辑面；cr-1734 2026-12-13
// 定时任务分区的条目清单改扁平行、不再装字段组）
//
// 头（常驻）：身份 + 撤销 / 保存——身份即编辑面：点头像换图（即时落盘），
// 名称是标题样式的输入框（草稿字段，随保存落盘）。体：分区单页纵排——
// 默认会话设置 / 沙箱 / 人格 / 定时任务 + 插件分区（settings-tab:agent 槽，
// order 由扩展侧管）。删除入口在清单行（宿主出确认，cr-1720）——表单不设
// 页脚。页签分布取消：tag 退役后配置面只剩几组，分区纵排一屏可读，不必逐
// 页签翻。定时任务并入统一保存（保存钮覆盖配置与定时任务，本区不出保存钮）——
// 其条目清单是 kit .ui-row 扁平行（条目行不是字段行，不装 FieldGroup）。
// 字段行 = kit FieldRow short-control 装紧凑组（FieldGroup compact）：说明在
// 左、控件贴右——与「通用」节同一并排形态，阈值随窄栏下调；多行文本（人格
// 文档）不并排。默认会话设置 = 本 Agent 会话的缺省值，行序同全局设置的同名节
//（模型 / 思考强度 / 工具调用模式 / 浏览器层级 / 工具审批）：模型行 = 单下拉按
// 连接分组（cr-1722），思考强度之外的 schema 字段只在存量覆盖时保显（可复位
// ——不制造看不见的覆盖）；工具审批 = Agent 层审批单元（settings['permission-
// gate'].onAsk 四档——cr-1759 与全局层同值域，审批链第二层：会话键 > Agent 层
// > 全局层；cr-1760 起按声明渲染——与全局设置「权限审批」节同一份字段声明，
// 专属词面退役），
// 「行配置」分区（cr-1760）：已装备行的声明单元字段——config/schema 的 agentConfig
// 按 scope=agent 草稿态渲染（raw.units[unit]，保存时 rosterApi diff 成 patch.settings）；
// 与全局设置 scope=global 同一份声明两处渲染，三套手工面（ExtensionMeta.fields /
// ac.rows[].configKeys 现值推断 / GlobalConfigField 手写组）收编为一个契约。
// 值经 raw.units['permission-gate'].onAsk 读写（cr-1760 声明通道；cr-1730 的 raw.approval
// 映射退役），未设置 = 跟随全局、恢复继承 = 删
// 单元。档位抉择 = kit Segmented + 选中档说明进说明位；带「未设置」态的行
//（模型 / 思考强度 / 工具审批）用 Select + 恢复钮，词面同源 agentVocab。编辑写
// 沙箱分区 = 沙箱轴的编辑面（settings.security.allowedPaths，与审批轴正交；对本
// Agent 全部会话生效，会话内不可覆盖）。编辑写 raw（差异），展示读 effective。
// 「插件配置」分区
// cr-1682 退役：行装备 / 行内 config 归「插件与装配 → Agent 基座」；本件不
// 触碰装配。
// ============================================================
import { computed, onUnmounted, ref, watch } from 'vue';
import type { FieldMeta } from 'ac-client-ui-settings/client/api';
import type { TimerEntry } from 'ac-timer-core';
import type { AgentBrief } from './useAgentSettings.ts';
import { defaultRpc, filterFields, resolveTabProps, SettingField, sortedAgentSettingsTabs, toFields } from 'ac-client-ui-settings/client/api';
import { Avatar, BusyRing, Button, Checkbox, Chip, FieldGroup, FieldRow, Icon, IconAction, Input, Segmented, Select, Textarea, toastError } from '@agentchat/webui-kit';
import { TimerPane } from 'ac-client-ui-timer/client/api';
// 模型发现 / 池模型归一化经 ui-llm-pool（池域词汇，domain→domain 契约边）
import { discoverPoolModels, fetchPoolModels, poolDefaultModel, poolModelPickerOptions, poolModelReachable, poolModelRefLabel, type PoolModelSelectOption } from 'ac-client-ui-llm-pool/client/api';
import { avatarUrl, uploadAvatar } from './rosterApi.ts';
import { DEFAULT_TOOL_MODE, securityAllowedPathsOf, browserLevelEditable, browserLevelItems, browserLevelOf, browserLevelVocabOf, toolModeItems, toolModeVocabOf } from './agentVocab.ts';
import AgentUnitFields from './AgentUnitFields.vue';
import type { AgentConfigEntry } from 'ac-client-ui-settings/client/api';
import { globalDefaultModelOf, type ModelPools } from './modelSummary.ts';
import { scrollReveal } from './scrollReveal.ts';

const props = defineProps<{
  agentId: string;
  agents: AgentBrief[];
  /** 菜单内行 id（骨架 ∪ 装备）——档位可编辑性判定 */
  rows: string[];
  raw: Record<string, any>;
  effective: Record<string, any>;
  sysContent: string; sysEnabled: boolean;
  agentContent: string; agentEnabled: boolean;
  timers: TimerEntry[];
  llmSchemas: Record<string, any[]>;
  pools: ModelPools;
  /** 声明单元组（cr-1760：config/schema 的 agentConfig——审批行 + 「行配置」分区的数据源） */
  schemaUnits: AgentConfigEntry[];
  /** 全局默认层 settings.<unit>（继承态说明读出） */
  globalSettings: Record<string, unknown>;
  saving?: boolean;
  /** 有未保存编辑（撤销 / 保存钮启闭） */
  dirty?: boolean;
  /** Agent 切换装载中（表单头忙指示——上一位的数据留到新数据到达） */
  switching?: boolean;
}>();
const emit = defineEmits<{
  (e: 'update:raw', v: Record<string, any>): void;
  (e: 'update:sysContent', v: string): void;
  (e: 'update:sysEnabled', v: boolean): void;
  (e: 'update:agentContent', v: string): void;
  (e: 'update:agentEnabled', v: boolean): void;
  (e: 'update:timers', v: TimerEntry[]): void;
  (e: 'revert'): void;
  (e: 'save'): void;
  (e: 'avatar-changed', agentId: string, present: boolean, version?: string): void;
}>();

// ── 插件分区（settings-tab:agent slot——排序已由扩展侧管） ──
const pluginTabs = sortedAgentSettingsTabs;
function pluginTabProps(t: (typeof pluginTabs.value)[number]): Record<string, unknown> {
  return resolveTabProps(t, {
    agentId: props.agentId,
    raw: props.raw,
    effective: props.effective,
    emit,
  });
}

// ── 表单体：换选即回顶——长单页表单沿用它人的滚动位会让人以为内容不对。
//    agentId 随装载内容同拍变化（编排层 applyAgentViews）；pre-flush 复位先于
//    DOM 更新落到同一个滚动容器上，新内容首帧即在顶部 ──
const bodyRef = ref<HTMLElement | null>(null);
watch(() => props.agentId, () => {
  if (bodyRef.value) bodyRef.value.scrollTop = 0;
});

// ── 表单头身份 ──
/** 显示名：raw.name 非空即它（清空输入时回落 id，不留空标题） */
const agentName = computed<string>(() => {
  const n = props.raw.name;
  return typeof n === 'string' && n.trim() ? n : props.agentId;
});

// ── 模型（effective 展示 / raw 编辑） ──
const llmEffective = computed<Record<string, any>>(() => {
  const raw = props.effective.llm;
  if (!raw) return {};
  if (typeof raw === 'string') return { $ref: raw };
  return raw;
});
const llmRaw = computed<Record<string, any>>(() => {
  const raw = props.raw.llm;
  if (!raw || typeof raw !== 'object') return {};
  return raw;
});
/** 当前连接：raw 显式（'' = 「默认」跟随池默认连接）> effective；均无 = ''。
 *  raw.llm 含 provider 键（含 ''）即视为显式选择。供字段表取 schema 与「跟随连接
 *  默认」的解析读出（cr-1722：不再兜底注册面首个连接——未选即默认，默认的解析
 *  是全局默认连接，未必是首个连接） */
const llmProvider = computed(() => {
  if ('provider' in llmRaw.value) return String(llmRaw.value.provider ?? '') || '';
  const p = llmEffective.value.provider;
  return p ? String(p) : '';
});
/** 字段表：任意 provider 共用一份（连接字段已收敛；按名取不到时回落首表） */
const llmFields = computed<FieldMeta[]>(() => {
  const schemas = props.llmSchemas;
  const first = Object.keys(schemas).at(0);
  return toFields(schemas[llmProvider.value] ?? (first !== undefined ? schemas[first] : []));
});
// 移除：logprobs / top_logprobs / tool_choice（工具默认 auto，无需配置）；
// thinking（「思考输出」勾选退役——由「思考强度=无」替代：'none' 在投递
// 边界翻译为 thinking disabled）
const HIDDEN_LLM_KEYS = new Set(['logprobs', 'top_logprobs', 'tool_choice']);
const llmVisible = computed(() => filterFields(llmFields.value, llmRaw.value, '').filter((f) => !HIDDEN_LLM_KEYS.has(f.key)));

/** 模型清单：池发现缓存分组（poolModelGroups——与输入栏模型菜单、「默认会话设置」
 *  节同源）∪ 本地补拉（无清单的连接各拉一次，渐进上屏；失败静默——该连接不出组）。
 *  池数据随宿主装载到位（props.pools 由空变有）——watch 触发而非挂载即拉 */
const llmDiscovered = ref<Record<string, string[]>>({});
const llmDiscoverTried = new Set<string>();
const llmPools = computed<Record<string, unknown>>(() => {
  const found = Object.keys(llmDiscovered.value);
  if (found.length === 0) return props.pools.llmProviders;
  const merged: Record<string, unknown> = { ...props.pools.llmProviders };
  for (const name of found) {
    merged[name] = { ...((merged[name] ?? {}) as Record<string, unknown>), models: llmDiscovered.value[name] };
  }
  return merged;
});

watch(() => props.pools.llmProviders, (pools) => {
  discoverPoolModels(
    pools,
    llmDiscoverTried,
    (name) => fetchPoolModels(name, false, defaultRpc),
    (name, models) => { llmDiscovered.value = { ...llmDiscovered.value, [name]: models }; },
  );
}, { immediate: true });

/** 单下拉选中值——与 raw.llm 写回形态一一对应：'' = 默认（连接与模型均未覆盖，
 *  跟随全局默认连接）；'p@' = 连接显式 + 模型空（引用该连接的默认模型——连接换
 *  默认即跟随，投递侧 poolFallbackRef 同语义）；'p@m' = 钉死；裸名 = 存量形态
 *  （模型显式、连接未指定——裸名路由），保显可改 */
const llmSelectValue = computed(() => {
  const m = llmRaw.value.model;
  if (typeof m === 'string' && m) return llmProvider.value ? `${llmProvider.value}@${m}` : m;
  if (isLlmOverridden('provider')) return `${llmProvider.value}@`;
  return '';
});
/** 单下拉选项：默认项 + 按连接分组（组首项「连接默认」= 跟随该连接默认模型，其后
 *  逐个模型——【只列真实存在的模型】，调不通的模型选了没意义）+ 现值保显。
 *  前三段并源池域 poolModelPickerOptions（cr-1723：与新建 Agent 弹窗同一张表） */
const llmSelectOptions = computed<PoolModelSelectOption[]>(() => {
  const opts = poolModelPickerOptions(llmPools.value, '默认（全局默认模型）');
  const cur = llmSelectValue.value;
  // 现值保显（不制造看不见的覆盖）：不在可选清单的引用（连接已删 / 模型下架 /
  // 清单未出的连接 / 存量裸名）——确证不可达才归「已不可用」组（判据同失效回落：
  // 拿不准 = 可达）
  if (cur && !opts.some((o) => o.value === cur)) {
    const gone = !poolModelReachable(llmPools.value, cur);
    opts.push(gone ? { value: cur, label: poolModelRefLabel(cur), group: '已不可用' } : { value: cur, label: poolModelRefLabel(cur) });
  }
  return opts;
});
/** 模型行说明：未覆盖模型时读出「默认」解析到哪个模型（连接感知——cr-313：
 *  连接显式 → 该连接默认模型；「默认」→ 全局默认连接） */
const llmModelDefaultHint = computed(() => {
  if (llmProvider.value) {
    const m = poolDefaultModel(llmPools.value[llmProvider.value]); // 含本地补拉的清单——与下拉同源
    // 文案从短：说明列在并排形态下只有百余像素（折行过多会把行撑高）
    return m ? `当前默认：${m} · ${llmProvider.value}` : `该连接未设默认模型：${llmProvider.value}`;
  }
  const g = globalDefaultModelOf({ llmProviders: llmPools.value });
  if (g === null) return '模型池没有可用连接——到「模型管理」添加连接';
  return g.model ? `当前默认：${g.model} · ${g.provider}` : `默认连接未设默认模型：${g.provider}`;
});

/** 选择模型：下拉值 → raw.llm 写回（形态见 llmSelectValue）。'' = 连接与模型双清
 *  （继承全局——池默认热更即跟随；保存时 model '' 转 null）；'p@' = 连接显式 +
 *  模型空；'p@m' = 双显式；裸名（存量保显项）= 只回写模型键 */
function pickLlmModel(value: string): void {
  const at = value.indexOf('@');
  const explicit = at > 0 || value === '';
  const llm = explicit
    ? { ...llmRaw.value, provider: at > 0 ? value.slice(0, at) : '', model: at > 0 ? value.slice(at + 1) : '' }
    : { ...llmRaw.value, model: value };
  emit('update:raw', { ...props.raw, llm });
}
function setLLM(key: string, v: unknown): void {
  // 思考强度选「默认」= 清除覆盖（不发送推理参数，跟随服务商缺省）
  if (key === 'reasoning_effort' && v === '') {
    revertLlmToInherit(key);
    return;
  }
  const next = { ...props.raw };
  const cur = (next.llm && typeof next.llm === 'object' ? next.llm : {});
  next.llm = { ...cur, [key]: v };
  emit('update:raw', next);
}
/** 读取字段展示值：优先本 Agent 实时覆盖（raw），否则回退 effective（全局/池合并） */
function getLLM(key: string): any {
  const v = llmRaw.value[key];
  if (key in llmRaw.value && v !== undefined && v !== null) return v; // null = 清除标记（未覆盖）
  return llmEffective.value[key];
}

// ── 字段来源：true=本 Agent 覆盖，false=继承（全局/池）──
// 空串/null 视为未覆盖：model '' =「默认」（按全局默认模型处理）、
// reasoning_effort 空值 = 继承（'none' 才是显式「无」）
function isLlmOverridden(key: string): boolean {
  const v = llmRaw.value[key];
  return key in llmRaw.value && v !== undefined && v !== null && v !== '';
}
/** 恢复字段为"继承"：显式写清除词形——model 置 ''（saveAgentConfig 转 null）、
 *  其余字段置 null（llmParams 原样透传）。服务端合成 = 深合并 + null 删键
 *  （ac-agents-core write.ts applyConfigPatch）：缺键只表示「未提及 = 不动」，
 *  把键 delete 掉的保存清不掉存量覆盖（cr-1720 实测：思考强度「恢复继承」
 *  保存后落盘仍是旧档）。null 标记留在草稿里无害——读取侧视同未覆盖 */
function revertLlmToInherit(key: string): void {
  const next = { ...props.raw };
  next.llm = { ...llmRaw.value, [key]: key === 'model' ? '' : null };
  emit('update:raw', next);
}

// ── 模型区 = 「模型」+「思考强度」两行（cr-1720：当前生效读出 / 来源徽章 /
//    字段平铺退役） ──
/** 思考强度行在场 = 字段表含该键（连接 schema 未声明的参数不出抉择） */
const llmHasEffort = computed(() => llmVisible.value.some((f) => f.key === 'reasoning_effort'));
/** 模型行非默认态：连接或模型任一本 Agent 覆盖（左条点亮 + 恢复默认钮） */
const llmOverridden = computed(() => isLlmOverridden('provider') || isLlmOverridden('model'));
/** 模型行说明：未覆盖模型时读出「默认」解析到哪个模型；已覆盖 = 下拉自述 */
const llmModelDesc = computed(() => (isLlmOverridden('model') ? '' : llmModelDefaultHint.value));
/** 存量覆盖的其余字段（temperature 等）：保显可复位——藏起来的覆盖改不了也
 *  删不掉；无覆盖不渲染 */
const llmExtras = computed(() => llmVisible.value.filter(
  (f) => f.key !== 'model' && f.key !== 'reasoning_effort' && isLlmOverridden(f.key),
));

// ── 思考强度（reasoning_effort；与会话输入框同词汇：默认/无/low/high/max）──

/** 选中值：'' = 默认（不覆盖——不发送推理参数，跟随服务商缺省）；
 *  'none' = 显式「无」（关闭思考输出）；继承态优先展示有效档位 */
const effortSelectValue = computed(() => {
  const v = getLLM('reasoning_effort');
  return typeof v === 'string' && v ? v : '';
});
/** 选项表：默认 + 固定档位 + 存量自定义档位保显（旧自由文本如 medium——不改不丢） */
const effortOptions = computed(() => {
  const opts = [
    { label: '默认（跟随服务商）', value: '' },
    { label: '无', value: 'none' },
    { label: 'low', value: 'low' },
    { label: 'high', value: 'high' },
    { label: 'max', value: 'max' },
  ];
  const cur = getLLM('reasoning_effort');
  if (typeof cur === 'string' && cur && cur !== 'none' && !opts.some((o) => o.value === cur)) {
    opts.push({ label: `${cur}（存量）`, value: cur });
  }
  return opts;
});
/** 还原按钮提示（连接感知）：model → 连接 / 全局默认；其余字段 → 继承全局 */
function revertLabelOf(key: string): string {
  return key === 'model'
    ? (llmProvider.value ? '恢复为默认（跟随该连接的默认模型）' : '恢复为默认（跟随全局默认模型）')
    : '恢复为继承（删除本 Agent 覆盖，回退全局默认）';
}

// ── 档位编辑（cr-953：AgentConfig.tags 退役——编辑面 = 结构化抉择；cr-1082：
//    访问档位随轴退役——权限语义迁 permission-gate，非本面板域）。词面与
//    抉择组同源 agentVocab；未收录的开放词原样显示为一段（保显）。 ──
/** 当前工具模式（raw.toolMode；缺席 / 空 = 缺省档） */
const modeValue = computed<string>(() => (typeof props.raw.toolMode === 'string' && props.raw.toolMode ? props.raw.toolMode : DEFAULT_TOOL_MODE));
const modeItems = computed(() => toolModeItems(modeValue.value));
const modeVocab = computed(() => toolModeVocabOf(modeValue.value));
function setToolMode(v: string): void {
  emit('update:raw', { ...props.raw, toolMode: v === DEFAULT_TOOL_MODE ? null : v });
}

const browserValue = computed(() => browserLevelOf(props.raw.levels));
/** browser 行在菜单才可设层级——行不在菜单则档位不落盘（见 agentVocab）；
 *  cr-1719：未装备时整行收成单行提示（行未装备 = 无 browser 工具），不出抉择组 */
const browserEquipped = computed(() => browserLevelEditable(props.rows));
const browserItems = computed(() => browserLevelItems(browserValue.value));
const browserVocab = computed(() => browserLevelVocabOf(browserValue.value));
function setBrowserLevel(v: string): void {
  const levels = { ...((props.raw.levels as Record<string, unknown> | undefined) ?? {}) };
  if (v === '') delete levels.browser;
  else levels.browser = v;
  emit('update:raw', { ...props.raw, levels: Object.keys(levels).length > 0 ? levels : null });
}

// ── 声明单元（cr-1760）：审批行 + 「行配置」分区共用草稿通道 raw.units[unit]──
/** 审批单元（Agent 设置「默认会话设置 → 工具审批」行——按声明渲染；cr-1730 的专属词面退役） */
const APPROVAL_UNIT = 'permission-gate';
const approvalEntry = computed(() => props.schemaUnits.find((u) => u.unit === APPROVAL_UNIT));
const approvalField = computed(() => approvalEntry.value?.fields.find((f) => f.name === 'onAsk'));
/** 「行配置」分区：除审批外的声明单元，且对应行在本 Agent 菜单内（未装备 = 该行不跑，配置无意义） */
const rowConfigUnits = computed(() => props.schemaUnits.filter((u) => u.unit !== APPROVAL_UNIT && props.rows.includes(u.unit)));
const openUnits = ref<Set<string>>(new Set());
function toggleUnit(unit: string): void {
  const next = new Set(openUnits.value);
  if (next.has(unit)) next.delete(unit);
  else next.add(unit);
  openUnits.value = next;
}
function unitDraft(unit: string): Record<string, unknown> | undefined {
  const u = props.raw.units as Record<string, Record<string, unknown>> | undefined;
  return u?.[unit];
}
/** 单元覆盖键数（折叠组头徽章「覆盖 N」；0 = 继承态） */
function overrideCountOf(unit: string): number {
  return Object.keys(unitDraft(unit) ?? {}).length;
}
/** 写草稿：value undefined = 从单元删键；单元删空 = 从 raw.units 删单元 */
function setUnitKey(unit: string, name: string, value: unknown): void {
  const units = { ...((props.raw.units as Record<string, Record<string, unknown>> | undefined) ?? {}) };
  const cur = { ...(units[unit] ?? {}) };
  if (value === undefined) delete cur[name];
  else cur[name] = value;
  if (Object.keys(cur).length > 0) units[unit] = cur;
  else delete units[unit];
  const next = { ...props.raw };
  if (Object.keys(units).length > 0) next.units = units;
  else delete next.units;
  emit('update:raw', next);
}
/** 审批行说明：覆盖态 = 声明 Agent 说明；继承态 = 读出全局层去向 */
const approvalDesc = computed(() => {
  const f = approvalField.value;
  if (f === undefined) return '';
  const base = f.agentDescription ?? f.description ?? '';
  const d = unitDraft(APPROVAL_UNIT);
  if (d !== undefined && 'onAsk' in d) return base;
  const g = (props.globalSettings[APPROVAL_UNIT] as Record<string, unknown> | undefined)?.onAsk;
  const label = g !== undefined && f.enum !== undefined
    ? (f.enumLabels?.[String(g)] ?? String(g))
    : (f.enumLabels?.[String(f.default)] ?? String(f.default));
  return '跟随全局设置——未设置时按「权限审批」节的全局缺省处置（当前：' + label + '）。' + (base ? ' ' + base : '');
});
/** 审批下拉：继承首项 + 四档（文案同声明——与全局设置「权限审批」节同词根） */
const approvalOptions = computed(() => {
  const f = approvalField.value;
  if (f === undefined || f.enum === undefined) return [];
  return [{ value: '', label: '跟随全局设置' }, ...f.enum.map((v) => ({ value: v, label: f.enumLabels?.[v] ?? v }))];
});
const approvalValue = computed(() => {
  const d = unitDraft(APPROVAL_UNIT);
  return d !== undefined && typeof d.onAsk === 'string' ? d.onAsk : '';
});
/** 审批行覆盖态（与 AgentUnitFields.isOverridden 同义——审批行单列在「默认会话设置」分区，不经渲染器） */
const approvalOverridden = computed(() => {
  const d = unitDraft(APPROVAL_UNIT);
  return d !== undefined && 'onAsk' in d;
});
// ── 沙箱允许路径（cr-1732）：Agent 层安全单元 settings.security 的 allowedPaths——
//    沙箱轴（与审批轴正交）：允许根 = 会话当前工作目录 ∪ 本清单 ∪ 会话挂载的工作区
//    根 / 共享授予 / Agent 专用空间，黑名单恒优先；相对路径按会话当前工作目录解析。
//    值读 raw.security（rosterApi 原样物化——单元内其余键随行，保存只写 allowedPaths）。
//    清单是草稿的一部分：添加 / 移除 / 清空随「保存配置」落盘 ──
const securityUnit = computed<Record<string, unknown>>(() => {
  const u = props.raw.security;
  return u !== null && typeof u === 'object' && !Array.isArray(u) ? (u as Record<string, unknown>) : {};
});
const allowedPaths = computed(() => securityAllowedPathsOf(props.raw));
/** 单元内此处不编辑的键（workdir / 追加黑名单等）——如实列出，不藏覆盖 */
const securityOtherKeys = computed(() => Object.keys(securityUnit.value).filter((k) => k !== 'allowedPaths'));
const pathInput = ref('');
/** 空串与重复条目不可添加（按钮禁用即反馈——表单内无效输入不出 toast） */
const canAddPath = computed(() => {
  const p = pathInput.value.trim();
  return p !== '' && !allowedPaths.value.includes(p);
});
function setAllowedPaths(paths: string[]): void {
  emit('update:raw', { ...props.raw, security: { ...securityUnit.value, allowedPaths: paths } });
}
function addAllowedPath(): void {
  if (!canAddPath.value) return;
  setAllowedPaths([...allowedPaths.value, pathInput.value.trim()]);
  pathInput.value = '';
}

// ── 定时任务：清单与编辑弹窗归 ui-timer 的 TimerPane；并入统一保存（不出
//    保存钮），「添加」入口在分区头经模板 ref 调用（hideHeader 复用态的入口） ──
const timerRef = ref<InstanceType<typeof TimerPane> | null>(null);

// ── 头像：名册条目（brief.avatar——版本化 URL，null = 无头像）为底，本地覆盖
//    承接选图预览与上载回执（kit Avatar 自带破图回退，不再自管失败态）。
//    头像是即时动作面（非草稿字段）：失败反馈归全局 toast（铁律「tone 反馈
//    同轴」），不占表单头的高度 ──
const brief = computed(() => props.agents.find((a) => a.id === props.agentId));
const avatarOverride = ref<string | null>(null);
const avatarSrc = computed(() => avatarOverride.value ?? brief.value?.avatar ?? null);
const avatarUploading = ref(false);
const avatarInput = ref<HTMLInputElement | null>(null);
let avatarBlob = '';

/** 切换预览源；blob 引用换出即 revoke（每次换图不再泄漏一个 blob 引用） */
function showAvatar(url: string | null, isBlob = false): void {
  if (avatarBlob) URL.revokeObjectURL(avatarBlob);
  avatarBlob = isBlob ? (url ?? '') : '';
  avatarOverride.value = url;
}
// 名册条目跟上（上传回执改写 brief.avatar / 切换 Agent）→ 清本地覆盖
watch(() => [props.agentId, brief.value?.avatar] as const, () => {
  showAvatar(null);
});
onUnmounted(() => showAvatar(null));

function pickAvatar(): void {
  avatarInput.value?.click();
}

async function onAvatarFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  // 复位文件输入：不重置时连续选择同一个文件第二次不触发 change
  input.value = '';
  if (file.size > 2 * 1024 * 1024) { toastError('头像大小不能超过 2MB'); return; }
  const targetId = props.agentId; // 上载期间切换 Agent 不串号
  showAvatar(URL.createObjectURL(file), true);
  avatarUploading.value = true;
  try {
    const r = await uploadAvatar(targetId, file);
    showAvatar(avatarUrl(targetId, r.version));
    emit('avatar-changed', targetId, true, r.version);
  } catch (err: any) {
    showAvatar(null);
    toastError(`头像上传失败: ${err.message}`);
  } finally {
    avatarUploading.value = false;
  }
}

</script>

<template>
  <div class="ap">
    <!-- 表单头（常驻）：身份（头像 / 名称即编辑面）+ 撤销 / 保存 -->
    <div class="as-form-head">
      <!-- 头像 = 换图入口（即时落盘，不随保存 / 撤销）：右上角编辑徽章引导 -->
      <button
        type="button"
        class="as-avatar"
        :disabled="avatarUploading"
        title="更换头像（PNG / JPEG / WebP / SVG，不超过 2MB）"
        aria-label="更换头像"
        @click="pickAvatar"
      >
        <Avatar :src="avatarSrc" :name="agentName" :size="40" />
        <span class="as-avatar-badge" aria-hidden="true">
          <BusyRing v-if="avatarUploading" :size="10" />
          <Icon v-else name="pencil" :size="9" />
        </span>
      </button>
      <input
        ref="avatarInput"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        hidden
        @change="onAvatarFile"
      >
      <div class="as-form-title">
        <!-- 名称：标题样式的输入框（草稿字段——随「保存配置」落盘；清空 = 回落显示 ID） -->
        <Input
          class="as-form-name"
          :model-value="raw.name ?? ''"
          :placeholder="agentId"
          aria-label="Agent 名称"
          title="点击编辑名称——随「保存配置」落盘"
          @update:model-value="emit('update:raw', { ...raw, name: $event })"
        />
        <div class="as-form-sub">
          <span class="as-mono">{{ agentId }}</span>
          <span v-if="raw.virtual" class="ui-badge dim" title="虚拟身份——不跑 LLM 循环，仅作会话路由端点">虚拟</span>
          <BusyRing v-if="switching" :size="12" label="加载 Agent 配置" />
        </div>
      </div>
      <div class="as-form-actions">
        <Button
          variant="ghost" size="sm" icon="rotate-ccw"
          :disabled="!dirty || saving || switching"
          :title="dirty ? '放弃全部未保存的更改，还原到上次保存' : '无未保存更改'"
          @click="emit('revert')"
        >撤销更改</Button>
        <Button
          variant="primary" size="sm" icon="check"
          :disabled="saving || !dirty || switching"
          :title="dirty ? '保存当前 Agent 的配置（含定时任务）' : '无未保存更改'"
          @click="emit('save')"
        >{{ saving ? '保存中…' : '保存配置' }}</Button>
      </div>
    </div>

    <!-- 表单体：分区单页纵排，仅此处滚动 -->
    <div ref="bodyRef" class="as-form-body as-scroll" v-on="scrollReveal">
      <!-- ====== 默认会话设置（cr-1730：原「基本信息」+「模型」合并——本 Agent 会话
           的缺省值，行序同全局设置的同名节）====== -->
      <section class="as-sec">
        <h4 class="as-sec-title">默认会话设置</h4>
        <!-- 选中档 / 继承态说明进说明位（并排形态下控件列放不下动态文案）：选择即变 -->
        <FieldGroup compact>
          <!-- 模型：单下拉按连接分组（cr-1722——同输入栏模型菜单 /「默认会话设置」
               的模型行）。连接定义归模型管理——此处只选用；「默认」= 跟随模型池
               的默认连接；组首项「连接默认」= 跟随该连接的默认模型（引用）。恢复
               默认钮 = 连接与模型双清（pickLlmModel('')） -->
          <FieldRow
            label="模型"
            :description="llmModelDesc"
            :non-default="llmOverridden"
            short-control
            style="--field-ctrl-w: 280px"
          >
            <Select :options="llmSelectOptions" :model-value="llmSelectValue" @update:model-value="pickLlmModel" />
            <IconAction v-if="llmOverridden" icon="rotate-ccw" :label="revertLabelOf('model')" @click="pickLlmModel('')" />
          </FieldRow>
          <!-- 思考强度：与会话输入框同词汇（无 / low / high / max；无 = 关闭思考输出） -->
          <FieldRow
            v-if="llmHasEffort"
            label="思考强度"
            description="本 Agent 的缺省档位；未设置时跟随服务商，会话输入框可临时覆盖"
            :non-default="isLlmOverridden('reasoning_effort')"
            short-control
          >
            <Select :options="effortOptions" :model-value="effortSelectValue" @update:model-value="setLLM('reasoning_effort', $event)" />
            <IconAction v-if="isLlmOverridden('reasoning_effort')" icon="rotate-ccw" :label="revertLabelOf('reasoning_effort')" @click="revertLlmToInherit('reasoning_effort')" />
          </FieldRow>
          <!-- 思考强度之外：存量覆盖的其余模型字段（默认视图不渲染未覆盖的字段） -->
          <FieldRow v-for="f in llmExtras" :key="f.key" :label="f.label" :description="f.description">
            <SettingField class="ap-llm-extra" :field="f" :model-value="getLLM(f.key)" @update:model-value="setLLM(f.key, $event)" />
            <IconAction icon="rotate-ccw" :label="revertLabelOf(f.key)" @click="revertLlmToInherit(f.key)" />
          </FieldRow>
          <FieldRow label="工具调用模式" :description="modeVocab.description" short-control>
            <Segmented :items="modeItems" :model-value="modeValue" @update:model-value="setToolMode" />
          </FieldRow>
          <!-- cr-1719：行未装备 = 无 browser 工具（cr-1717 行↔插件 1:1）——收成单行
               提示（说明位），不出置灰抉择组 -->
          <FieldRow
            v-if="!browserEquipped"
            label="浏览器层级"
            description="未装备 browser 行——本 Agent 没有 browser 工具。到「插件与装配 → Agent 壳」下本 Agent 的基座视图装备后可设层级。"
          />
          <FieldRow v-else label="浏览器层级" :description="browserVocab.description" short-control style="--field-ctrl-w: 220px">
            <Segmented :items="browserItems" :model-value="browserValue" @update:model-value="setBrowserLevel" />
          </FieldRow>
          <!-- 工具审批（cr-1730 立行；cr-1760 改声明渲染——审批单元 permission-gate 的 onAsk
               字段，与全局设置「权限审批」节同一份声明）：审批链第二层（会话键 > Agent 层
               > 全局层），四档同值域（cr-1759）；未设置 = 跟随全局，恢复继承 = 删单元
              （保存时）。会话的「工具审批」压过本行；委派子任务只认发起会话的审批 -->
          <template v-if="approvalField">
            <FieldRow
              :label="approvalField.label"
              :description="approvalDesc"
              :non-default="approvalOverridden"
              short-control
            >
              <Select :options="approvalOptions" :model-value="approvalValue" @update:model-value="setUnitKey(APPROVAL_UNIT, 'onAsk', $event || undefined)" />
              <IconAction v-if="approvalOverridden" icon="rotate-ccw" label="恢复继承（删除本 Agent 的审批设置，回落全局设置）" @click="setUnitKey(APPROVAL_UNIT, 'onAsk', undefined)" />
            </FieldRow>
          </template>
        </FieldGroup>
        <div class="as-anno">以上是本 Agent 会话的缺省值，会话内可临时覆盖；新会话的初值在全局设置的「默认会话设置」另设。行的装备不在此处——在「插件与装配 → Agent 壳」下本 Agent 的基座视图；已装备行的参数配置见下方「行配置」。</div>
      </section>

      <!-- ====== 行配置（cr-1760）：已装备行的声明单元字段——同一份声明两个 scope（全局
           设置按 scope=global 渲染全局默认层，此处 scope=agent 写 Agent 差异层 agents/<id>/
           <unit>.json）。折叠组：组头 = 行名 + 覆盖数；未装备的行不列（行不跑，配置无意义） ====== -->
      <section v-if="rowConfigUnits.length > 0" class="as-sec">
        <h4 class="as-sec-title">行配置</h4>
        <div v-for="u in rowConfigUnits" :key="u.unit" class="ap-unit">
          <button type="button" class="ap-unit-head" :aria-expanded="openUnits.has(u.unit)" @click="toggleUnit(u.unit)">
            <Icon name="chevron-right" :size="12" class="ap-unit-chev" :class="{ 'is-open': openUnits.has(u.unit) }" />
            <span class="ap-unit-name">{{ u.label }}</span>
            <span class="ui-badge dim ap-unit-id" :title="'单元 ' + u.unit">{{ u.unit }}</span>
            <span v-if="overrideCountOf(u.unit) > 0" class="ui-badge ok" title="本 Agent 覆盖了 N 个字段">覆盖 {{ overrideCountOf(u.unit) }}</span>
            <span v-else class="ap-unit-inherit">继承全局</span>
          </button>
          <AgentUnitFields v-if="openUnits.has(u.unit)" class="ap-unit-body" :unit="u" :draft="unitDraft(u.unit)" :inherited="(globalSettings[u.unit] as Record<string, unknown> | undefined)" @set="(name, v) => setUnitKey(u.unit, name, v)" />
        </div>
        <div class="as-anno">取值序：本 Agent 覆盖 > 全局设置的同名项 > 行缺省；恢复继承 = 删除本 Agent 的覆盖。装配（装什么行）在「插件与装配 → Agent 壳」。</div>
      </section>


      <!-- ====== 沙箱（cr-1732：沙箱轴——与「工具审批」的审批轴正交；对本 Agent 全部
           会话生效，会话内不可覆盖）====== -->
      <section class="as-sec">
        <h4 class="as-sec-title">沙箱</h4>
        <FieldGroup>
          <!-- 允许路径：多行控件（胶囊清单 + 添加行）——不并排 -->
          <FieldRow
            label="允许路径"
            description="本 Agent 的工具在当前工作目录之外可访问的路径。会话挂载的工作区、其他 Agent 共享的目录与 Agent 专用空间自动加入；机密文件与控制面黑名单始终优先。相对路径按会话当前工作目录解析。"
            :non-default="allowedPaths.length > 0"
          >
            <div class="ap-paths">
              <div v-if="allowedPaths.length > 0" class="ap-path-list">
                <Chip
                  v-for="(p, i) in allowedPaths"
                  :key="p + '#' + i"
                  :title="p"
                  removable
                  @remove="setAllowedPaths(allowedPaths.filter((_, j) => j !== i))"
                >{{ p }}</Chip>
              </div>
              <div v-else class="ap-paths-note">未配置——仅当前工作目录、会话挂载的工作区与 Agent 专用空间可达。</div>
              <div class="ap-path-add">
                <Input
                  v-model="pathInput"
                  aria-label="新增允许路径"
                  placeholder="输入路径，回车添加"
                  @keydown.enter.prevent="addAllowedPath"
                />
                <Button variant="ghost" size="sm" icon="plus" :disabled="!canAddPath" @click="addAllowedPath">添加路径</Button>
                <IconAction v-if="allowedPaths.length > 0" icon="rotate-ccw" label="恢复默认（清空允许路径）" @click="setAllowedPaths([])" />
              </div>
              <div v-if="securityOtherKeys.length > 0" class="ap-paths-note">本单元另有不在此编辑的键：{{ securityOtherKeys.join('、') }}（保存时原样保留）。</div>
            </div>
          </FieldRow>
        </FieldGroup>
        <div class="as-anno">沙箱边界对本 Agent 的全部会话生效，会话内不可覆盖；工具需不需要审批见上方「工具审批」——两条轴各自独立。</div>
      </section>

      <!-- ====== 人格 ====== -->
      <section class="as-sec">
        <h4 class="as-sec-title">人格</h4>
        <div class="as-banner">
          <Icon name="book-open" :size="14" />
          <div><b>AGENTS.md</b> 是人格文档（persona 行装载进提示词）；<b>SYSTEM.md</b> 覆盖平台装配的系统提示词（进阶）。未启用 = 不使用自定义内容。</div>
        </div>
        <FieldGroup>
          <FieldRow label="AGENTS.md" description="定义 Agent 的角色、行为和能力边界">
            <div class="ap-doc">
              <Checkbox :model-value="agentEnabled" @update:model-value="emit('update:agentEnabled', $event)">启用自定义内容</Checkbox>
              <Textarea
                v-if="agentEnabled"
                code
                :rows="14"
                :model-value="agentContent"
                placeholder="输入 AGENTS.md 内容…"
                @update:model-value="emit('update:agentContent', $event)"
              />
            </div>
          </FieldRow>
          <FieldRow label="SYSTEM.md" description="覆盖平台装配的系统提示词——进阶，留空即用平台默认">
            <div class="ap-doc">
              <Checkbox :model-value="sysEnabled" @update:model-value="emit('update:sysEnabled', $event)">启用自定义内容</Checkbox>
              <Textarea
                v-if="sysEnabled"
                code
                :rows="14"
                :model-value="sysContent"
                placeholder="输入 SYSTEM.md 内容…"
                @update:model-value="emit('update:sysContent', $event)"
              />
            </div>
          </FieldRow>
        </FieldGroup>
      </section>

      <!-- ====== 定时任务（并入统一保存——本区不出保存钮）。条目清单 = kit .ui-row
           扁平行（同「模型管理」连接清单的行语言；行结构 = ui-timer 的 TimerRow，
           as-timers 声明本面的行内边距语境）——条目行不是字段行，不装
           FieldGroup（框里套行读作盒中盒，cr-1734） ====== -->
      <section class="as-sec">
        <div class="as-sec-head">
          <h4 class="as-sec-title">定时任务</h4>
          <Button variant="ghost" size="sm" icon="plus" @click="timerRef?.addTimer()">添加</Button>
        </div>
        <TimerPane ref="timerRef" class="as-timers" hide-header :entries="timers" @update:entries="emit('update:timers', $event)" />
        <div class="as-anno">到点只是「时间到」——值不值得做、做什么由 Agent 判定；停用 = 保留条目但不再触发。增删改随「保存配置」落盘。</div>
      </section>


      <!-- ====== 插件分区（settings-tab:agent slot） ====== -->
      <section v-for="t in pluginTabs" :key="t.id" class="as-sec">
        <h4 class="as-sec-title">{{ t.label }}</h4>
        <component :is="t.component" v-bind="pluginTabProps(t)" />
      </section>
    </div>
  </div>
</template>

<style scoped>
/* 表单列：占满列高，头固定，仅表单体滚动 */
.ap { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--space-3); }

/* 头像入口：原生 button（键盘可达）+ 右上角编辑徽章（引导「可点」） */
.as-avatar {
  position: relative; flex: none; padding: 0; border: 0; background: none; cursor: pointer;
  border-radius: var(--r-full); line-height: 0;
}
.as-avatar:disabled { cursor: progress; opacity: 0.7; }
.as-avatar-badge {
  position: absolute; top: -5px; right: -5px;
  display: grid; place-items: center; width: 16px; height: 16px; box-sizing: border-box;
  border-radius: var(--r-full); background: var(--bg-raised); border: 1px solid var(--line);
  color: var(--text-2); pointer-events: none;
}
.as-avatar:hover .as-avatar-badge { color: var(--primary); border-color: var(--primary-border-soft); }

/* 名称：标题样式的输入框——常态透明边框读作标题，悬停 / 聚焦才显输入形态。
   宽度随内容（field-sizing；不支持的环境回落输入框缺省宽）。选择器带父级
   抬特异性——须压过 kit Input 的 .ui-input 同级规则，不依赖样式加载次序 */
.as-form-head .as-form-name {
  align-self: flex-start; width: auto; min-width: 96px; max-width: 100%; field-sizing: content;
  height: auto; padding: 0 6px; margin-left: -6px;
  border-color: transparent; background: transparent;
  font-size: var(--fs-lg); font-weight: 600; line-height: var(--lh-tight);
}
.as-form-head .as-form-name:hover { border-color: var(--line-strong); }
/* 聚焦态须在此重申：上方基础规则抬过特异性，kit Input 的 :focus 配方被压掉 */
.as-form-head .as-form-name:focus { border-color: var(--primary); box-shadow: 0 0 0 3px var(--primary-light); }

/* 人格文档块：启用开关 + 代码域 */
.ap-doc { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: stretch; gap: 8px; }
.ap-doc > .ui-check { align-self: flex-start; }

.ap-llm-extra { flex: 1; min-width: 140px; max-width: 320px; }
/* 行配置折叠组：组头 = 展开钮 + 行名 + 单元 id + 覆盖徽章（kit .ui-row 扁平行语言） */
.ap-unit { display: flex; flex-direction: column; }
.ap-unit + .ap-unit { margin-top: var(--space-1); }
.ap-unit-head {
  display: flex; align-items: center; gap: var(--space-2); width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text-1);
  font: inherit; text-align: left; cursor: pointer;
}
.ap-unit-head:hover { background: var(--bg-hover); }
.ap-unit-head:focus-visible { outline: var(--focus-ring, 2px solid var(--primary)); outline-offset: 2px; }
.ap-unit-chev { flex: none; color: var(--text-3); transition: transform var(--dur-fast, 120ms); }
.ap-unit-chev.is-open { transform: rotate(90deg); }
.ap-unit-name { font-size: var(--fs-md); font-weight: 500; }
.ap-unit-id { font-weight: 400; }
.ap-unit-inherit { margin-left: auto; font-size: var(--fs-sm); color: var(--text-3); }
.ap-unit-body { margin: var(--space-1) 0 var(--space-2) var(--space-5); }
/* 沙箱允许路径：路径胶囊清单（换行排布，长路径省略）+ 添加行 */
.ap-paths { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.ap-path-list { display: flex; flex-wrap: wrap; gap: 6px; }
.ap-path-list :deep(.ui-chip) { max-width: 100%; }
.ap-path-list :deep(.ui-chip-label) { min-width: 0; }
.ap-path-add { display: flex; align-items: center; gap: 8px; }
.ap-path-add .ui-input { flex: 1; min-width: 0; }
.ap-paths-note { font-size: var(--fs-sm); color: var(--text-3); }

</style>
