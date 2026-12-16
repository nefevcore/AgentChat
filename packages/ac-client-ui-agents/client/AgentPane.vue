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
// 人格 / 默认会话设置 / 沙箱 / 定时任务 / 能力配置（已装备行的声明单元，cr-1760 立名「行配置」、
// cr-1787 改名）+ 插件分区（settings-tab:agent 槽，order 由扩展侧管）。顺序规则（cr-1777）：
// 人格置顶（先定「是谁」再定「怎么跑」）；静态分区在前、随装备 / 安装变化的动态分区殿后——
// 能力配置是宿主自有分区里唯一随装备出现的，排宿主分区末位；第三方分区恒在最后。
// 分区形态（cr-1779）：人格 = 开关 + 入口行 → 弹窗编辑长文本（草稿仍是编排层那一份，
// 弹窗只是编辑面）；行配置 = 平铺段 + 锚点索引（分区级一个字段组承框、一段一单元、
// 字段直接展开；chip 索引点击滚到段——是导航不是页签，全部字段恒在页上）。
// 删除入口在清单行（宿主出确认，cr-1720）——表单不设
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
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { FieldMeta } from 'ac-client-ui-settings/client/api';
import type { TimerEntry } from 'ac-timer-core';
import type { AgentBrief } from './useAgentSettings.ts';
import { defaultRpc, filterFields, resolveTabProps, SettingField, sortedAgentSettingsTabs, toFields } from 'ac-client-ui-settings/client/api';
import { Avatar, BusyRing, Button, Checkbox, Chip, FieldGroup, FieldRow, Icon, IconAction, Input, Modal, Segmented, Select, Textarea, toastError } from '@agentchat/webui-kit';
import { TimerPane } from 'ac-client-ui-timer/client/api';
// 模型发现 / 池模型归一化经 ui-llm-pool（池域词汇，domain→domain 契约边）
import { discoverPoolModels, fetchPoolModels, poolDefaultModel, poolModelPickerOptions, poolModelReachable, poolModelRefLabel, type PoolModelSelectOption } from 'ac-client-ui-llm-pool/client/api';
import { avatarUrl, uploadAvatar } from './rosterApi.ts';
import { DEFAULT_TOOL_MODE, securityAllowedPathsOf, browserLevelEditable, browserLevelItems, browserLevelOf, browserLevelVocabOf, toolModeItems, toolModeVocabOf } from './agentVocab.ts';
import AgentUnitFields from './AgentUnitFields.vue';
import type { AgentConfigEntry } from 'ac-client-ui-settings/client/api';
import { globalDefaultModelOf, type ModelPools } from './modelSummary.ts';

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
  trackActiveUnit(); // 回顶后索引同步（scrollTop 赋值不触发 scroll 事件——jsdom 亦然）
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
// ── 锚点索引（cr-1779 行配置单元级；cr-1785 抽成工厂、加分区级）：一排 chip 点击滚到目标、
//    当前目标（视口内最靠近顶缘的那个）随滚动高亮。索引是导航不是页签：全部内容恒在页上
//    （可 Ctrl+F、非默认左条不会被藏起来）。当前目标在表单体的 scroll 事件里读位置判定
//    （滚动容器是表单体而非视口——IntersectionObserver 以视口为根，不对口）。
//    offset = 吸顶层的高度（分区级索引吸在表单体顶部，跳转落点与「当前」判定都要扣掉它）──
function useAnchorIndex(offset: () => number) {
  const refs = new Map<string, HTMLElement>();
  function setRef(key: string, el: unknown): void {
    if (el instanceof HTMLElement) refs.set(key, el);
    else refs.delete(key);
  }
  const active = ref('');
  /** 点击索引：目标顶滚到表单体顶缘下方（扣吸顶层 + 4px 余量，段头不贴边） */
  function jump(key: string): void {
    const el = refs.get(key);
    const body = bodyRef.value;
    if (!el || !body) return;
    body.scrollTo({ top: el.offsetTop - body.offsetTop - offset() - 4, behavior: 'smooth' });
  }
  /** 滚动跟随：按 order（索引清单序——「当前」= 清单里最后一个已滚过判定线的目标）遍历 refs；
   *  判定线 = 表单体顶缘 + 吸顶层 + 24px。不按 refs 的插入序（函数 ref 在 v-for 里每次渲染
   *  先删后插，顺序随渲染时机漂）。无几何（jsdom：位置全 0）返回空——调用方兜底首项 */
  function track(order: string[]): string {
    const body = bodyRef.value;
    if (!body) return '';
    const top = body.getBoundingClientRect().top + offset();
    if (top === 0 && body.getBoundingClientRect().height === 0) return '';
    // 滚到底 = 在看末目标（末段常比视口剩余高度短，滚到底也顶不到判定线——不加这条它会永远
    // 高亮不了；点末项跳转后也靠这条落位）
    if (order.length > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 1) return order[order.length - 1]!;
    let current = '';
    for (const key of order) {
      const el = refs.get(key);
      if (el !== undefined && el.getBoundingClientRect().top - top <= 24) current = key;
    }
    return current;
  }
  return { setRef, active, jump, track };
}

// 顶部锚点索引（cr-1785 分区级；cr-1786 扁平化；cr-1787 拆平）：表单体通栏、吸顶——扁平清单 =
// 手写分区 + 已装备行的各声明单元（平级，与沙箱 / 定时任务同等——对使用者它们都是「一项设置」，
// 声明驱动是实现方式不是用户心智）+ 插件分区。首个声明单元前一道竖向细分隔线（equipped = 以下
// 来自装备行），不放组名文字。内容层仍是一个分区（同一套取值序 / 继承语义，一条尾注说清）。
// 分区项与模板 <section> 一一对应；单元项与分区项同在一张 refs 表：一次 track 判定所有目标
const sectionIndexBar = ref<HTMLElement | null>(null);
const index = useAnchorIndex(() => sectionIndexBar.value?.offsetHeight ?? 0);
const setIndexRef = index.setRef;
const activeKey = index.active;
const jumpTo = index.jump;
type IndexEntry = { key: string; label: string; equipped?: boolean; overridden?: number };
const indexEntries = computed<IndexEntry[]>(() => [
  { key: 'persona', label: '人格' },
  { key: 'session', label: '默认会话设置' },
  { key: 'sandbox', label: '沙箱' },
  { key: 'timers', label: '定时任务' },
  ...rowConfigUnits.value.map((u) => ({ key: 'unit:' + u.unit, label: u.label, equipped: true, overridden: overrideCountOf(u.unit) })),
  ...pluginTabs.value.map((t) => ({ key: 'plugin:' + t.id, label: t.label })),
]);

/** 表单体 scroll：跟随（滚到顶之前无目标进入判定区 → 首项） */
function trackActiveUnit(): void {
  activeKey.value = index.track(indexEntries.value.map((e) => e.key)) || (indexEntries.value[0]?.key ?? '');
}
// 挂载与分区清单变化（装载到位 / 第三方分区注册）时主动跟随一次——scroll 只在用户滚动时来，
// 初态不能等它
onMounted(trackActiveUnit);
watch(indexEntries, () => nextTick(trackActiveUnit));
// 横滚容器与箭头（cr-1789）：索引条外壳内——项在容器里横向滚，箭头在外壳两端。鼠标用户没有横滚
// 手势，箭头是显式入口；到头置灰（scroll 事件 + 尺寸变化时更新）
const indexScrollRef = ref<HTMLElement | null>(null);
const indexCanLeft = ref(false);
const indexCanRight = ref(false);
function updateIndexArrows(): void {
  const el = indexScrollRef.value;
  if (!el) return;
  const max = el.scrollWidth - el.clientWidth;
  indexCanLeft.value = el.scrollLeft > 1;
  indexCanRight.value = el.scrollLeft < max - 1;
}
/** 箭头：滚 70% 视口宽（留 30% 重叠——用户不丢失方位） */
function scrollIndexBy(ratio: number): void {
  const el = indexScrollRef.value;
  if (el) el.scrollBy({ left: el.clientWidth * ratio, behavior: 'smooth' });
}
// 当前项滚入横滚容器视口（cr-1788）：容器自身 scrollLeft 定位——不用 scrollIntoView（它会连带
// 纵向滚动表单体，把用户正在看的内容拉走）；两侧各留一项的余量，不让当前项贴边
watch(activeKey, async (key) => {
  await nextTick();
  const el = indexScrollRef.value;
  const tab = el?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  if (!el || !tab) return;
  // 容器 position: relative = tab 的 offsetParent → offsetLeft 已相对容器
  const left = tab.offsetLeft;
  const pad = tab.offsetWidth;
  if (left < el.scrollLeft + pad) el.scrollTo({ left: Math.max(0, left - pad), behavior: 'smooth' });
  else if (left + tab.offsetWidth > el.scrollLeft + el.clientWidth - pad) {
    el.scrollTo({ left: left + tab.offsetWidth - el.clientWidth + pad, behavior: 'smooth' });
  }
});
onMounted(() => nextTick(updateIndexArrows));
watch(indexEntries, () => nextTick(updateIndexArrows));

function unitDraft(unit: string): Record<string, unknown> | undefined {
  const u = props.raw.units as Record<string, Record<string, unknown>> | undefined;
  return u?.[unit];
}
/** 单元覆盖键数（段头徽章「覆盖 N」；0 = 继承态） */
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

// ── 人格文档弹窗（cr-1779）：AGENTS.md / SYSTEM.md 是长文本——嵌在设置页里编辑区窄、
//    与页面滚动打架；改「开关 + 入口行 → 弹窗编辑」。弹窗只是编辑面的容器：编辑的就是
//    编排层草稿（agentContent / sysContent 经 emit 写回），关闭 = 草稿保留，随「保存
//    配置」落盘、「撤销更改」还原——不引入第二份状态。未启用的文档不出入口
//    （未启用 = 不使用自定义内容，与空文档同义，cr-1687 语义不变）──
type DocKind = 'agents' | 'system';
const docEditing = ref<DocKind | null>(null);
function openDoc(kind: DocKind): void {
  if (kind === 'agents' ? props.agentEnabled : props.sysEnabled) docEditing.value = kind;
}
function setDoc(kind: DocKind, v: string): void {
  if (kind === 'agents') emit('update:agentContent', v);
  else emit('update:sysContent', v);
}
function setDocEnabled(kind: DocKind, v: boolean): void {
  if (kind === 'agents') emit('update:agentEnabled', v);
  else emit('update:sysEnabled', v);
}
/** 入口条预览：首个非空行（去 Markdown 标题井号）；空文档 = 占位提示 */
function docPreview(content: string): string {
  const first = content.split('\n').map((l) => l.trim()).find((l) => l !== '');
  if (first === undefined) return '（空文档）';
  return first.replace(/^#+\s*/, '');
}
function lineCountOf(content: string): number {
  return content === '' ? 0 : content.split('\n').length;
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
    <div ref="bodyRef" class="as-form-body as-scroll" @scroll.passive="trackActiveUnit">
      <!-- 顶部锚点索引（cr-1785；cr-1786 扁平化；cr-1787 拆平；cr-1789 按参考稿调样式）：通栏吸顶——
           长滚动页的快速导航。外壳 = 左右箭头 + 横滚容器（项在内）：药丸项，当前项主色实底白字；
           hover 主色淡底。扁平清单 = 手写分区 + 已装备行的声明单元（平级）+ 插件分区；首个声明
           单元前一道竖线（以下来自装备行）。点击滚到目标、随滚动高亮当前、当前项自动滚入视口；
           箭头到头置灰（鼠标用户没有横滚手势，箭头是显式入口）。是索引不是页签（全部内容恒在页上）。
           多于一项才出 -->
      <nav v-if="indexEntries.length > 1" ref="sectionIndexBar" class="ap-sec-index" aria-label="设置项索引">
        <IconAction icon="chevron-left" label="向左滚动索引" :disabled="!indexCanLeft" @click="scrollIndexBy(-0.7)" />
        <div ref="indexScrollRef" class="ap-sec-scroll sb-hide" @scroll.passive="updateIndexArrows">
          <template v-for="(s, i) in indexEntries" :key="s.key">
            <span v-if="s.equipped && !indexEntries[i - 1]?.equipped" class="ap-sec-index-sep" aria-hidden="true" />
            <button
              type="button"
              class="ap-sec-tab"
              :class="{ 'is-active': activeKey === s.key }"
              :data-key="s.key"
              :aria-current="activeKey === s.key ? 'true' : undefined"
              @click="jumpTo(s.key)"
            >{{ s.label }}<span v-if="(s.overridden ?? 0) > 0" class="ap-sec-tab-n">{{ s.overridden }}</span></button>
          </template>
        </div>
        <IconAction icon="chevron-right" label="向右滚动索引" :disabled="!indexCanRight" @click="scrollIndexBy(0.7)" />
      </nav>

      <!-- ====== 人格（cr-1777 置顶：先定「是谁」，再定「怎么跑」）====== -->
      <section :ref="(el) => setIndexRef('persona', el)" class="as-sec">
        <h4 class="as-sec-title">人格</h4>
        <div class="as-banner">
          <Icon name="book-open" :size="14" />
          <div><b>AGENTS.md</b> 是人格文档（persona 行装载进提示词）；<b>SYSTEM.md</b> 覆盖平台装配的系统提示词（进阶）。未启用 = 不使用自定义内容。</div>
        </div>
        <!-- 两文档各一行：开关在上，启用后入口条紧随其下（同在行内——行附属物留在行内，cr-1699；
             cr-1783 收回：此前入口条在组外，AGENTS.md 的入口被 SYSTEM.md 行隔开，从属关系读不出）
             → 弹窗编辑（cr-1779） -->
        <FieldGroup>
          <FieldRow label="AGENTS.md" description="定义 Agent 的角色、行为和能力边界">
            <div class="ap-doc">
              <Checkbox :model-value="agentEnabled" @update:model-value="setDocEnabled('agents', $event)">启用自定义内容</Checkbox>
              <button
                v-if="agentEnabled"
                type="button"
                class="ap-doc-entry"
                title="在弹窗中编辑 AGENTS.md"
                @click="openDoc('agents')"
              >
                <Icon name="file-text" :size="14" />
                <span class="ap-doc-entry-preview">{{ docPreview(agentContent) }}</span>
                <span class="ap-doc-entry-meta">{{ lineCountOf(agentContent) }} 行</span>
                <Icon name="pencil" :size="12" class="ap-doc-entry-edit" />
              </button>
            </div>
          </FieldRow>
          <FieldRow label="SYSTEM.md" description="覆盖平台装配的系统提示词——进阶，留空即用平台默认">
            <div class="ap-doc">
              <Checkbox :model-value="sysEnabled" @update:model-value="setDocEnabled('system', $event)">启用自定义内容</Checkbox>
              <button
                v-if="sysEnabled"
                type="button"
                class="ap-doc-entry"
                title="在弹窗中编辑 SYSTEM.md"
                @click="openDoc('system')"
              >
                <Icon name="scroll-text" :size="14" />
                <span class="ap-doc-entry-preview">{{ docPreview(sysContent) }}</span>
                <span class="ap-doc-entry-meta">{{ lineCountOf(sysContent) }} 行</span>
                <Icon name="pencil" :size="12" class="ap-doc-entry-edit" />
              </button>
            </div>
          </FieldRow>
        </FieldGroup>

      </section>


      <!-- ====== 默认会话设置（cr-1730：原「基本信息」+「模型」合并——本 Agent 会话
           的缺省值，行序同全局设置的同名节）====== -->
      <section :ref="(el) => setIndexRef('session', el)" class="as-sec">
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
        <div class="as-anno">以上是本 Agent 会话的缺省值，会话内可临时覆盖；新会话的初值在全局设置的「默认会话设置」另设。行的装备不在此处——在「插件与装配 → Agent 壳」下本 Agent 的基座视图；已装备行的参数配置见下方「能力配置」。</div>
      </section>


      <!-- ====== 沙箱（cr-1732：沙箱轴——与「工具审批」的审批轴正交；对本 Agent 全部
           会话生效，会话内不可覆盖）====== -->
      <section :ref="(el) => setIndexRef('sandbox', el)" class="as-sec">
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

      <!-- ====== 定时任务（并入统一保存——本区不出保存钮）。条目清单 = kit .ui-row
           扁平行（同「模型管理」连接清单的行语言；行结构 = ui-timer 的 TimerRow，
           as-timers 声明本面的行内边距语境）——条目行不是字段行，不装
           FieldGroup（框里套行读作盒中盒，cr-1734） ====== -->
      <section :ref="(el) => setIndexRef('timers', el)" class="as-sec">
        <div class="as-sec-head">
          <h4 class="as-sec-title">定时任务</h4>
          <Button variant="ghost" size="sm" icon="plus" @click="timerRef?.addTimer()">添加</Button>
        </div>
        <TimerPane ref="timerRef" class="as-timers" hide-header :entries="timers" @update:entries="emit('update:timers', $event)" />
        <div class="as-anno">到点只是「时间到」——值不值得做、做什么由 Agent 判定；停用 = 保留条目但不再触发。增删改随「保存配置」落盘。</div>
      </section>


      <!-- ====== 能力配置（cr-1760 立「行配置」，cr-1787 改名——对使用者是「已装备能力的参数」，
           声明驱动是实现方式不是用户心智）：已装备行的声明单元字段——同一份声明两个 scope
           （全局设置按 scope=global 渲染全局默认层，此处 scope=agent 写 Agent 差异层
           agents/<id>/<unit>.json）。平铺段（cr-1779）：分区级一个字段组承框，一段 = 一个单元——
           段头 = 行名 + 弱化单元 id + 状态徽章，字段直接展开（不折叠、不套框、不缩进）；
           段间线由 kit FieldGroup 画（直系子元素即行）。导航在顶部索引（各单元平级列出，
           cr-1787）。未装备的行不列（行不跑，配置无意义）。位置：宿主自有分区的末位
           （cr-1777）——内容随装备变化，静态分区在前、动态殿后 ====== -->
      <section v-if="rowConfigUnits.length > 0" class="as-sec">
        <h4 class="as-sec-title">能力配置</h4>
        <FieldGroup compact class="ap-units">
          <div
            v-for="u in rowConfigUnits"
            :key="u.unit"
            :ref="(el) => setIndexRef('unit:' + u.unit, el)"
            class="ap-unit"
            :class="{ 'is-active': activeKey === 'unit:' + u.unit }"
          >
            <div class="ap-unit-head">
              <span class="ap-unit-name">{{ u.label }}</span>
              <span class="ap-unit-id as-mono" :title="'单元 ' + u.unit">{{ u.unit }}</span>
              <span v-if="overrideCountOf(u.unit) > 0" class="ui-badge ok" title="本 Agent 覆盖了 N 个字段">覆盖 {{ overrideCountOf(u.unit) }}</span>
              <span v-else class="ap-unit-inherit">继承全局</span>
            </div>
            <AgentUnitFields
              flat
              :unit="u"
              :draft="unitDraft(u.unit)"
              :inherited="(globalSettings[u.unit] as Record<string, unknown> | undefined)"
              @set="(name, v) => setUnitKey(u.unit, name, v)"
            />
          </div>
        </FieldGroup>
        <div class="as-anno">取值序：本 Agent 覆盖 > 全局设置的同名项 > 行缺省；恢复继承 = 删除本 Agent 的覆盖。装配（装什么行）在「插件与装配 → Agent 壳」。</div>
      </section>

      <!-- ====== 插件分区（settings-tab:agent slot） ====== -->
      <section v-for="t in pluginTabs" :key="t.id" :ref="(el) => setIndexRef('plugin:' + t.id, el)" class="as-sec">
        <h4 class="as-sec-title">{{ t.label }}</h4>
        <component :is="t.component" v-bind="pluginTabProps(t)" />
      </section>
    </div>

    <!-- 人格文档弹窗（cr-1779）：宽编辑区——设置面板 z-index 1000，弹窗须在其上。
         关闭 = 草稿保留（随「保存配置」落盘），不是取消；未保存态由表单头承担 -->
    <Modal
      :visible="docEditing !== null"
      :title="docEditing === 'system' ? '编辑 SYSTEM.md' : '编辑 AGENTS.md'"
      :width="720"
      :z-index="1200"
      @close="docEditing = null"
    >
      <div v-if="docEditing" class="ap-doc-modal">
        <div class="ap-doc-modal-hint">
          <template v-if="docEditing === 'agents'">定义 Agent 的角色、行为和能力边界（persona 行装载进提示词）。</template>
          <template v-else>覆盖平台装配的系统提示词——进阶，留空即用平台默认。</template>
          改动随「保存配置」落盘。
        </div>
        <Textarea
          class="ap-doc-modal-area"
          code
          :rows="24"
          :model-value="docEditing === 'agents' ? agentContent : sysContent"
          :placeholder="docEditing === 'agents' ? '输入 AGENTS.md 内容…' : '输入 SYSTEM.md 内容…'"
          :aria-label="docEditing === 'agents' ? 'AGENTS.md 内容' : 'SYSTEM.md 内容'"
          @update:model-value="setDoc(docEditing, $event)"
        />
      </div>
      <template #footer>
        <Button variant="primary" size="sm" @click="docEditing = null">完成</Button>
      </template>
    </Modal>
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

/* 人格文档行内块（cr-1783）：开关在上、入口条紧随其下——纵排容器撑满行的控件区。
   入口条是行附属物，留在行内（cr-1699：夹在行间会被当作行画线）；此前放在组外，
   AGENTS.md 的入口被 SYSTEM.md 行隔开 */
.ap-doc { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: stretch; gap: var(--space-2); }
.ap-doc > .ui-check { align-self: flex-start; }
/* 入口条（cr-1779；cr-1784 去灰底）：图标 + 首行预览 + 行数 + 编辑钮（文档名 = 行标，不重复）。
   常态透明无边——kit .ui-row 扁平行同语言：可点性由悬停亮底 + 主色编辑钮表达，不靠常驻底色。
   （cr-1779 的 inset 灰底是入口条独立在组外时的「读作入口」手段；收回行内后位置已表达从属，
   常驻底色反而在行里造了一块框中框） */
.ap-doc-entry {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 4px 8px; margin-left: -8px; border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--text-2);
  font: inherit; text-align: left; cursor: pointer;
  transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast);
}
.ap-doc-entry:hover { background: var(--bg-hover); color: var(--text-1); }
.ap-doc-entry:focus-visible { outline: var(--focus-ring-width) solid var(--focus-ring); outline-offset: 2px; }
.ap-doc-entry > svg { flex: none; color: var(--text-3); }
.ap-doc-entry:hover > svg, .ap-doc-entry:focus-visible > svg { color: var(--primary); }
.ap-doc-entry-preview { flex: 1; min-width: 0; font-size: var(--fs-sm); color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ap-doc-entry-meta { flex: none; font-size: var(--fs-xs); color: var(--text-3); }
.ap-doc-entry-edit { flex: none; color: var(--primary); opacity: 0; transition: opacity var(--dur-fast); }
.ap-doc-entry:hover .ap-doc-entry-edit, .ap-doc-entry:focus-visible .ap-doc-entry-edit { opacity: 1; }


/* 人格文档弹窗：宽编辑区（720px 面板）——提示一行 + 代码域占满；域随内容增高（弹窗 max-height 86vh 内滚动） */
.ap-doc-modal { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3) var(--space-4) var(--space-4); }
.ap-doc-modal-hint { font-size: var(--fs-sm); color: var(--text-3); line-height: var(--lh-loose); }
.ap-doc-modal-area :deep(textarea) { font-family: var(--font-mono); font-size: var(--fs-sm); line-height: 1.6; min-height: 320px; }
.ap-llm-extra { flex: 1; min-width: 140px; max-width: 320px; }
/* 顶部锚点索引（cr-1785；cr-1789 按参考稿调样式）：通栏吸顶于表单体（滚动容器即表单体）。
   外壳 = 左右箭头（kit IconAction）+ 横滚容器（项在内）；与表单头同一分隔语言——下缘 1px 细线、
   无面板底色；吸顶时底色取面板底遮内容。项 = 药丸（cr-1786 的下划线式退役：指示线贴底边与
   分隔线叠、横向滚时不如自成整体的药丸好定位）：选中态 = 设置左树叶同款淡主色底（cr-1790——
   主色实底在面板里过重），hover 更淡一档。单行不折（cr-1788）——溢出横滚，滚动条隐藏走 kit .sb-hide */
.ap-sec-index {
  position: sticky; top: 0; z-index: 2;
  display: flex; align-items: center; gap: 2px;
  margin: 0 0 var(--space-2);
  padding: var(--space-1) 0;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--line);
  flex: none; /* 表单体是 flex 列：成滚动容器后 min-height:auto 不再按内容撑——会被压成细缝 */
}
/* 横滚容器：position:relative 让项的 offsetLeft 相对它算（当前项自动滚入用） */
.ap-sec-scroll {
  position: relative; flex: 1 1 auto; min-width: 0;
  display: flex; align-items: center; gap: 2px;
  overflow-x: auto; overflow-y: hidden;
}
/* 项与分隔线不收缩（溢出交给横向滚动，不挤扁文字） */
.ap-sec-scroll > * { flex: none; }
.ap-sec-index-sep { width: 1px; height: 12px; margin: 0 var(--space-1); background: var(--line-strong); }
.ap-sec-tab {
  display: inline-flex; align-items: center; gap: 3px;
  padding: 5px 10px; border: 0; border-radius: var(--r-full);
  background: transparent; color: var(--text-2);
  font: inherit; font-size: var(--fs-sm); line-height: 1.3; white-space: nowrap; cursor: pointer;
  transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast), box-shadow var(--dur-fast);
}
/* hover = 主色淡底（--primary-tint，比选中底淡一档）；选中 = 设置左树叶同款（--role-selected-bg +
   text-1 + 500 字重）——cr-1789 首版用主色实底 + 白字，在「中性底 + 主色只做点缀」的面板里
   比保存钮还抢眼（cr-1790 改）。 */
.ap-sec-tab:hover { background: var(--primary-tint); color: var(--primary-strong); }
.ap-sec-tab:focus-visible { outline: var(--focus-ring-width) solid var(--focus-ring); outline-offset: 2px; }
.ap-sec-tab.is-active { background: var(--role-selected-bg); color: var(--text-1); font-weight: 500; }
/* 覆盖计数（声明单元有本 Agent 覆盖时）：主色小字上标——墨色档（文字） */
.ap-sec-tab-n { font-size: var(--fs-2xs); font-weight: 600; color: var(--primary-strong); line-height: 1; }
.ap-sec-tab.is-active .ap-sec-tab-n { color: var(--primary); }

/* 行配置平铺段：分区级 kit FieldGroup 承框，一段 = 直系子元素 = 一「行」——段间线由组画。
   段内 = 段头（行名 + 弱化 id + 状态）+ 字段平铺（AgentUnitFields flat：内边距归本面） */
.ap-units > .ap-unit { padding: var(--space-3) var(--space-4); }
.ap-unit-head { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.ap-unit-name { font-size: var(--fs-md); font-weight: 600; color: var(--text-1); }
/* 单元 id 弱化：对使用者是内部名——小字 text-3，不再是主视觉位的徽章 */
.ap-unit-id { font-size: var(--fs-2xs); color: var(--text-3); }
.ap-unit-inherit { margin-left: auto; font-size: var(--fs-sm); color: var(--text-3); }
.ap-unit-head > .ui-badge { margin-left: auto; }
/* 段内字段区：行内边距归本面——kit flat 组已把 --field-pad 归零；布尔开关行自带框（auf-row 读
   --field-* 变量）在段内仍成框会读作盒中盒 → 段内下发布平：无框无影 */
.ap-unit { --field-border: 0; --field-radius: 0px; --field-radius-bar: 0px; --field-shadow: none; }
/* 当前段（索引高亮同步）：段头行名主色 + 行名前 6px 主色圆点。指示不画在组内缘——kit 组
   overflow:hidden 的裁切盒自描边内缘起算，贴边竖线会被裁没（首段圆角处只漏一点，读作
   「边框局部变色」）；也不借 non-default 的 4px 左条语义（那是「本 Agent 覆盖」） */
.ap-unit.is-active .ap-unit-name { color: var(--primary); }
.ap-unit.is-active .ap-unit-head::before {
  content: ''; flex: none; width: 6px; height: 6px; border-radius: var(--r-full); background: var(--primary);
}
/* 沙箱允许路径：路径胶囊清单（换行排布，长路径省略）+ 添加行 */
.ap-paths { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.ap-path-list { display: flex; flex-wrap: wrap; gap: 6px; }
.ap-path-list :deep(.ui-chip) { max-width: 100%; }
.ap-path-list :deep(.ui-chip-label) { min-width: 0; }
.ap-path-add { display: flex; align-items: center; gap: 8px; }
.ap-path-add .ui-input { flex: 1; min-width: 0; }
.ap-paths-note { font-size: var(--fs-sm); color: var(--text-3); }

</style>
