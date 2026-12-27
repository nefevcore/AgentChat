// ============================================================
// ac-panel/src/index.ts —— 交互式面板工具行（P1：show_form 表单面板；
// P3：show_panel 自定义组件面板）
//
// 面板 = durable interaction 的一个 kind（设计正本 docs/design/platform/
// interactive-panel.md）。execute 是发起体：归一 → open 落盘 → 即时返回——run
// 不为等人吊着；答案经 replied 事件到达，回投链（run 活着 steer / 已收束
// late-reply）由 ac-durable-interaction 的 relayReply 单点承担，本行只做
// kind 过滤 + 格式化。
//   · kind = 'form'；payload = FormSpec（工具结果同形——工具卡固化渲染的数据源
//     是账本里的作答 context 行，不落发起 context 行：工具结果已是账本行）
//   · kind = 'panel:<type>'（P3）；payload = { type, title, props, actions? }——
//     组件由前端行按 type 注册渲染，本行只开卡与回投；可见性读在场登记表
//     （./presence.ts：前端注册的 types 随 ws 订阅经宿主广播到壳）
//   · 答案三态：submitted（携 values）/ declined（拒绝填写）/ cancelled（关闭，
//     可携部分草稿）——对齐 MCP elicitation 的 accept / decline / cancel
//   · 交互面 requiresInteraction:true（self 桶自动排除）；discover 读
//     sessionOrigin——inbound 会话不可见（IM 渲染不了表单、作答回不来，模型回落
//     ask_questions）
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ToolResult } from 'ac-tools';
import { relayReply, type DurableInteraction, type DurableInteractionPatchOp, type DurableInteractionWrite, type JsonValue } from 'ac-durable-interaction';
import { widenToolsForGating } from 'ac-agents';
import { PanelPresenceService, normalizePanelType } from './presence.ts';

export const name = 'ac-panel';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明——插件清单 label 数据源）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'panel',
  label: '交互式面板',
  description: '交互式面板工具行（show_form 表单面板 kind=form 七字段 / 三态答案；show_panel 自定义组件面板 kind=panel:<type>，按会话在场发现）',
};

export const inject = ['tools', 'durableInteraction', 'agentLoop'];

/** 交互 kind（durable interaction 记录的 kind 词） */
export const FORM_KIND = 'form';
/** 自定义组件面板 kind 前缀：'panel:<type>'——前端行按 type 注册 panel:view 席位 */
export const PANEL_KIND_PREFIX = 'panel:';
export const isPanelKind = (kind: string): boolean => kind.startsWith(PANEL_KIND_PREFIX);

export const FORM_FIELD_TYPES = ['text', 'textarea', 'number', 'select', 'multiselect', 'checkbox', 'date'] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** 字段上限（超出截断——dock 卡一次看全的体量；与 ask 五题六选项同量级的护栏） */
export const FORM_MAX_FIELDS = 12;
export const FORM_MAX_OPTIONS = 12;
/** 用户动作钮上限（cr-2119 多轮：动作经 act 写口回投，表单仍开着） */
export const FORM_MAX_ACTIONS = 6;
export const FORM_WRITES = ['update', 'act'] as const;

// type 别名而非 interface：开卡 payload 是 JsonValue（公共数据面），对象字面量
// 类型别名带隐式索引签名、可直接赋值（ask 行 AnswerPayload 同例）
export type FormField = {
  /** 值键（answer.values[key]；模型缺省时按序补 field_N，重复键加序号后缀） */
  key: string;
  label: string;
  type: FormFieldType;
  /** select / multiselect 的选项（归一去重后至少一项，否则该字段降级 text） */
  options?: string[];
  placeholder?: string;
  default?: string | number | boolean | string[];
  required?: true;
  min?: number;
  max?: number;
  help?: string;
}

/** 用户动作钮（cr-2119）：点按 = act 写口 {key}，不改 state，经 relayReply（不消费）回投 */
export type FormAction = {
  key: string;
  label: string;
  help?: string;
};

/** 表单规格（开卡 payload = 工具结果 output.form 同形） */
export type FormSpec = {
  title: string;
  description?: string;
  submitLabel?: string;
  fields: FormField[];
  actions?: FormAction[];
}

export type FormValue = string | number | boolean | string[] | null;

/** 作答形状（interaction/reply 的 answer） */
export type FormAnswer =
  | { outcome: 'submitted'; values: Record<string, FormValue> }
  | { outcome: 'declined' }
  | { outcome: 'cancelled'; values?: Record<string, FormValue> };

// ---- 归一（模型不守 schema 是常态——变体就地归一，照 ask 的 normalizeQuestionItem） ----

function textOf(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

/** 选项归一：字符串原样；{label,text,value,description} 对象取展示名；单键映射形取键 */
function optionTextOf(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return textOf(v);
  const o = v as Record<string, unknown>;
  const label = textOf(o.label) || textOf(o.text) || textOf(o.value);
  if (label) return label;
  const keys = Object.keys(o);
  return keys.length > 0 ? keys[0]!.trim() : '';
}

function normalizeOptions(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const s = optionTextOf(item);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= FORM_MAX_OPTIONS) break;
  }
  return out;
}

/** 单字段归一：键 / 标签 / 类型纠偏（无选项的 select 降 text、有选项的缺省类型升 select）/ 默认值按型校验 */
function normalizeField(raw: unknown, index: number, usedKeys: Set<string>): FormField | null {
  let spec: Record<string, unknown>;
  let fallbackKey: string;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    spec = raw as Record<string, unknown>;
    fallbackKey = '';
  } else {
    const s = textOf(raw);
    if (!s) return null;
    // 字符串简写：只有标签，类型 text
    spec = { label: s };
    fallbackKey = '';
  }
  let key = textOf(spec.key) || textOf(spec.name) || textOf(spec.id) || `field_${index + 1}`;
  if (usedKeys.has(key)) {
    let n = 2;
    while (usedKeys.has(`${key}_${n}`)) n++;
    key = `${key}_${n}`;
  }
  const label = textOf(spec.label) || textOf(spec.title) || textOf(spec.question) || key;
  const options = normalizeOptions(spec.options ?? spec.choices);
  const rawType = textOf(spec.type).toLowerCase();
  let type: FormFieldType = (FORM_FIELD_TYPES as readonly string[]).includes(rawType) ? (rawType as FormFieldType) : (options.length > 0 ? 'select' : 'text');
  if ((type === 'select' || type === 'multiselect') && options.length === 0) type = 'text';
  const field: FormField = { key, label, type, ...(options.length > 0 ? { options } : {}) };
  const placeholder = textOf(spec.placeholder);
  if (placeholder) field.placeholder = placeholder;
  const help = textOf(spec.help) || textOf(spec.description);
  if (help) field.help = help;
  if (spec.required === true) field.required = true;
  if (type === 'number') {
    if (typeof spec.min === 'number') field.min = spec.min;
    if (typeof spec.max === 'number') field.max = spec.max;
  }
  const d = spec.default ?? spec.value;
  if (d !== undefined && d !== null) {
    if (type === 'checkbox') { if (typeof d === 'boolean') field.default = d; }
    else if (type === 'number') { if (typeof d === 'number') field.default = d; }
    else if (type === 'multiselect') { if (Array.isArray(d)) field.default = d.map(textOf).filter(Boolean); }
    else if (typeof d === 'string' || typeof d === 'number') field.default = String(d);
  }
  usedKeys.add(key);
  return field;
}

/** 动作钮归一：字符串简写 / {key,label,help}；键去重（缺省按序 act_N）；上限截断 */
export function normalizeActions(v: unknown): FormAction[] {
  if (!Array.isArray(v)) return [];
  const out: FormAction[] = [];
  const used = new Set<string>();
  for (const item of v) {
    let key = '';
    let label = '';
    let help = '';
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      key = textOf(o.key) || textOf(o.id) || textOf(o.value);
      label = textOf(o.label) || textOf(o.text) || key;
      help = textOf(o.help) || textOf(o.description);
    } else {
      label = textOf(item);
    }
    if (!label) continue;
    if (!key) key = label;
    if (used.has(key)) {
      let n = 2;
      while (used.has(`${key}_${n}`)) n++;
      key = `${key}_${n}`;
    }
    used.add(key);
    out.push({ key, label, ...(help ? { help } : {}) });
    if (out.length >= FORM_MAX_ACTIONS) break;
  }
  return out;
}

/** 写口声明归一：只认 'update' | 'act'；缺省 = 有动作钮则 ['act']，否则 []（P1 语义不变） */
export function normalizeWrites(v: unknown, actions: FormAction[]): DurableInteractionWrite[] {
  const allowed = new Set<string>(FORM_WRITES);
  const out = new Set<DurableInteractionWrite>();
  if (Array.isArray(v)) {
    for (const w of v) if (typeof w === 'string' && allowed.has(w)) out.add(w as DurableInteractionWrite);
  } else if (actions.length > 0) {
    out.add('act');
  }
  return [...out];
}

/**
 * 表单参数归一：fields 数组（对象 / 字符串简写）或对象映射形 {键: 规格}；
 * 上限截断；无有效字段 → 错误（回显收到的结构摘要帮模型一轮自愈）。
 */
export function normalizeForm(args: Record<string, unknown>): { ok: true; form: FormSpec } | { ok: false; error: string } {
  const title = textOf(args.title) || '请填写以下信息';
  const description = textOf(args.description);
  const submitLabel = textOf(args.submitLabel);
  const actions = normalizeActions(args.actions);
  const raw = args.fields ?? args.form;
  let list: unknown[];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object') {
    // 映射形 {键: 规格对象 | 标签字符串}：键即字段键
    list = Object.entries(raw as Record<string, unknown>).map(([k, v]) =>
      v && typeof v === 'object' && !Array.isArray(v) ? { key: k, ...(v as object) } : { key: k, label: textOf(v) });
  } else {
    list = [];
  }
  const usedKeys = new Set<string>();
  const fields: FormField[] = [];
  for (let i = 0; i < list.length && fields.length < FORM_MAX_FIELDS; i++) {
    const f = normalizeField(list[i], i, usedKeys);
    if (f) fields.push(f);
  }
  if (fields.length === 0) {
    let got = '(空)';
    try { const s = JSON.stringify(args.fields ?? args.form); got = s && s.length > 200 ? s.slice(0, 200) + '…' : s || '(空)'; } catch { got = '(不可序列化)'; }
    return { ok: false, error: `fields 无效：需要 [{key, label, type, options?}, ...]（type ∈ ${FORM_FIELD_TYPES.join(' | ')}；收到：${got}）` };
  }
  return { ok: true, form: { title, ...(description ? { description } : {}), ...(submitLabel ? { submitLabel } : {}), fields, ...(actions.length > 0 ? { actions } : {}) } };
}

// ---- 作答格式化（通知正文给模型；display 载荷给前端工具卡固化渲染） ----

function formOf(record: DurableInteraction): FormSpec | null {
  const p = record.payload;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const o = p as { form?: unknown; fields?: unknown; title?: unknown };
  const cand = o.form && typeof o.form === 'object' ? (o.form as Partial<FormSpec>) : (Array.isArray(o.fields) ? (o as unknown as Partial<FormSpec>) : null);
  if (!cand || !Array.isArray(cand.fields)) return null;
  return cand as FormSpec;
}

function answerOf(record: DurableInteraction): { outcome?: unknown; values?: unknown } {
  const a = record.answer;
  return a && typeof a === 'object' && !Array.isArray(a) ? (a as { outcome?: unknown; values?: unknown }) : {};
}

/** 三态判定（无 outcome 的作答按 submitted 处理——旧端 / 他端作答防御） */
export function formOutcomeOf(record: DurableInteraction): 'submitted' | 'declined' | 'cancelled' {
  const o = answerOf(record).outcome;
  return o === 'declined' || o === 'cancelled' ? o : 'submitted';
}

export function formatFormValue(v: FormValue | undefined): string {
  if (v === undefined || v === null || v === '') return '(未填)';
  if (Array.isArray(v)) return v.length ? `「${v.join('、')}」` : '(未选)';
  if (typeof v === 'boolean') return v ? '是' : '否';
  return String(v);
}

function valuesOf(record: DurableInteraction): Record<string, FormValue> {
  const v = answerOf(record).values;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, FormValue>) : {};
}

/** 作答行（label → value）：表单规格驱动（规格缺席 = 空行，正文仍可读） */
export function formAnswerLines(record: DurableInteraction): string[] {
  const form = formOf(record);
  if (!form) return [];
  const values = valuesOf(record);
  return form.fields.map((f) => `- ${f.label}: ${formatFormValue(values[f.key])}`);
}

/** 作答行展示文案（前端 context 行 label；三态各一词） */
export function formAnswerLabel(record: DurableInteraction): string {
  return { submitted: '用户已提交表单', declined: '用户拒绝填写表单', cancelled: '用户关闭了表单' }[formOutcomeOf(record)];
}

/** 应答通知正文（与工具结果同形——Agent 醒来即可继续决策） */
export function formNotice(record: DurableInteraction): string {
  const form = formOf(record);
  const title = form?.title ?? '表单';
  const outcome = formOutcomeOf(record);
  if (outcome === 'declined') {
    return `[系统通知] 你此前发起的表单「${title}」（interaction ${record.id}）被用户拒绝填写。\n请据此调整方案，不要原样重发同一表单。基于以上情况继续之前的任务。`;
  }
  if (outcome === 'cancelled') {
    return `[系统通知] 你此前发起的表单「${title}」（interaction ${record.id}）被用户关闭（未提交）。\n${formAnswerLines(record).join('\n')}\n请据此调整方案，不要原样重发同一表单。基于以上情况继续之前的任务。`;
  }
  return `[系统通知] 你此前发起的表单「${title}」（interaction ${record.id}）用户已提交：\n${formAnswerLines(record).join('\n')}\n请基于以上内容继续之前的任务。`;
}

// ---- P3 自定义组件面板（kind 'panel:<type>'）：payload / 归一 / 回投格式化 ----

/** 自定义面板 payload（组件 props 契约 { interaction, api } 的数据面；actions 同表单动作钮） */
export type PanelPayload = {
  type: string;
  title: string;
  props: Record<string, JsonValue>;
  actions?: FormAction[];
};

/** 记录 → 面板 payload（规格缺席 / 走形时回落 kind 段——通知正文仍可读） */
export function panelOf(record: DurableInteraction): PanelPayload {
  const fallback = isPanelKind(record.kind) ? record.kind.slice(PANEL_KIND_PREFIX.length) : record.kind;
  const p = record.payload;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { type: fallback, title: fallback, props: {} };
  const o = p as { type?: unknown; title?: unknown; props?: unknown; actions?: unknown };
  const type = textOf(o.type) || fallback;
  const props = o.props && typeof o.props === 'object' && !Array.isArray(o.props) ? (o.props as Record<string, JsonValue>) : {};
  const actions = Array.isArray(o.actions) ? normalizeActions(o.actions) : [];
  return { type, title: textOf(o.title) || type, props, ...(actions.length > 0 ? { actions } : {}) };
}

/** props 归一：缺省 {}；非对象 / 不可 JSON 无损序列化 → 错误（store 只收 JsonValue——JSON 往返即深拷贝 + 校验） */
export function normalizePanelProps(v: unknown): { ok: true; props: Record<string, JsonValue> } | { ok: false; error: string } {
  if (v === undefined || v === null) return { ok: true, props: {} };
  if (typeof v !== 'object' || Array.isArray(v)) {
    return { ok: false, error: `props 须为 JSON 对象（收到：${Array.isArray(v) ? '数组' : typeof v}）` };
  }
  try {
    return { ok: true, props: JSON.parse(JSON.stringify(v)) as Record<string, JsonValue> };
  } catch {
    return { ok: false, error: 'props 不可 JSON 序列化（含 BigInt / 循环引用）' };
  }
}

/** act 事件的动作键（字符串直给 / {key} 对象）——表单与面板的 acted 回投共用 */
function actKeyOf(record: DurableInteraction): { action: unknown; key: string } {
  const action = record.events?.findLast((e) => e.type === 'act')?.action;
  const key = action && typeof action === 'object' && !Array.isArray(action) ? textOf((action as Record<string, unknown>).key) : textOf(action);
  return { action, key };
}

/** 面板提交通知（组件任意 JSON 作答——原样回显，不做三态判读） */
export function panelNotice(record: DurableInteraction): string {
  let answer: string;
  try { answer = JSON.stringify(record.answer ?? null); } catch { answer = String(record.answer); }
  return `[系统通知] 你发起的面板「${panelOf(record).title}」（interaction ${record.id}）用户已提交：${answer}\n请基于以上内容继续`;
}

/** 作答展示载荷（context 行 payload：工具卡据 interactionId 关联、按 outcome / values 固化渲染） */
export function formAnswerPayload(record: DurableInteraction): Record<string, unknown> {
  const form = formOf(record);
  const values = valuesOf(record);
  const outcome = formOutcomeOf(record);
  return {
    interactionId: record.id,
    ...(form ? { form } : {}),
    outcome,
    ...(outcome === 'declined' ? {} : { values }),
  };
}

export function apply(ctx: Context) {
  const service = ctx.durableInteraction;

  // ---- 面板在场登记表（P3）：admin 帧 panel-presence 的落点、show_panel / panel-call 的读面 ----
  ctx.plugin(PanelPresenceService);
  /** use-time 软取（本行自注册的子插件，boot 后恒在场；缺席 = 无人在线 → 不可见） */
  const presence = () => ctx.get('panelPresence', false) as PanelPresenceService | undefined;

  // ---- GUIDELINES_PANEL 段：面板选型 + 作答语义；门控 = show_form / show_panel 在场 ----
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_PANEL',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      if (!names.has('show_form') && !names.has('show_panel')) return '';
      const names2 = names;
      const canUpdate = names2.has('update_form');
      const canPanel = names2.has('show_panel');
      return '面板选型：需要用户结构化输入（多字段、文本 / 数字 / 日期）用 show_form；只需选择或确认用 ask_questions；同一请求不要重复发起。表单被拒绝（declined）或关闭（cancelled）不是故障，是用户的决策输入——据此调整方案，不要原样重发。'
        + (canUpdate ? '多轮：开卡时可给 actions（用户中途动作钮，如「需要更多选项」）并在 writes 声明 update；用户点动作钮会唤醒你而表单仍开着——用 update_form 改字段 / 选项（JSON Patch，路径 /form/…），不要重开一张。' : '')
        + (canPanel ? '有域面板 type（前端已注册的图表 / 看板等）时可用 show_panel：只渲染——props 只负责展示，数据先用其他工具取好再传入，面板里不发请求、不等数据。面板组件可反向调工具（结果只回组件，不进你的上下文）；需要模型级动作（写文件 / 命令 / 派子 Agent / 提交）时由组件发 followUp 落 user 消息，你自己调工具走正常门。' : '');
    },
  }, 'ac-panel');

  // ---- 作答回投（replied 事件单点）：本行只认领 kind + 格式化 ----
  ctx.on('durable-interaction/replied', async (record) => {
    if (record.kind !== FORM_KIND) return;
    await relayReply(ctx, record, {
      content: formNotice(record),
      display: { injectSource: 'durable-interaction', label: formAnswerLabel(record), payload: formAnswerPayload(record) },
    });
  }, { description: '表单作答回投：三态通知经 relayReply（run 活着 steer 步边界注入 / 已收束 late-reply 唤醒）' });

  // ---- 用户动作回投（acted，cr-2119）：同链 relayReply 但不消费——表单仍开着 ----
  ctx.on('durable-interaction/acted', async (record) => {
    if (record.kind !== FORM_KIND) return;
    const { action, key } = actKeyOf(record);
    const label = formOf(record)?.actions?.find((a) => a.key === key)?.label ?? (key || '动作');
    await relayReply(ctx, record, {
      content: `[系统通知] 用户在你发起的表单「${formOf(record)?.title ?? '表单'}」（interaction ${record.id}）上点了动作钮「${label}」。表单仍开着（用户可继续填写，不算作答）。如需响应，用 update_form 改字段 / 选项（writes 须含 update），不要重开一张表单。`,
      display: { injectSource: 'durable-interaction', label: `用户动作：${label}`, payload: { interactionId: record.id, action, rev: record.rev } },
    }, { consume: false });
  }, { description: '表单用户动作回投：act 事件经 relayReply（不消费——表单仍开着）' });

  // ---- P3 面板提交回投（replied）：认领 kind 'panel:*'——组件任意 JSON 作答原样回显，消费 ----
  ctx.on('durable-interaction/replied', async (record) => {
    if (!isPanelKind(record.kind)) return;
    const panel = panelOf(record);
    await relayReply(ctx, record, {
      content: panelNotice(record),
      display: { injectSource: 'durable-interaction', label: '用户已提交面板', payload: { interactionId: record.id, panel: { type: panel.type }, answer: record.answer ?? null } },
    });
  }, { description: '面板提交回投：通知经 relayReply（run 活着 steer 步边界注入 / 已收束 late-reply 唤醒）' });

  // ---- P3 面板用户动作回投（acted）：同链 relayReply 不消费——面板仍开着 ----
  ctx.on('durable-interaction/acted', async (record) => {
    if (!isPanelKind(record.kind)) return;
    const panel = panelOf(record);
    const { action, key } = actKeyOf(record);
    const label = panel.actions?.find((a) => a.key === key)?.label ?? (key || '动作');
    await relayReply(ctx, record, {
      content: `[系统通知] 用户在你发起的面板「${panel.title}」（interaction ${record.id}）上点了动作钮「${label}」。面板仍开着（不算提交）。如需响应用户动作，继续当前工作即可；不要重开同一面板。`,
      display: { injectSource: 'durable-interaction', label: `用户动作：${label}`, payload: { interactionId: record.id, action, rev: record.rev } },
    }, { consume: false });
  }, { description: '面板用户动作回投：act 事件经 relayReply（不消费——面板仍开着）' });

  ctx.tools.register({
    name: 'show_form',
    requiresInteraction: true, // 交互轴：self 会话（机制 run）自动排除（formDeniedBy 单源）
    // inbound 会话（IM 通道）不可见：表单渲染不了、作答回不来——模型回落 ask_questions
    discover: (face) => face.sessionOrigin !== 'inbound',
    description: '向用户展示一张表单并等待提交（字段类型：text / textarea / number / select / multiselect / checkbox / date）。需要用户结构化输入时用它；只需选择或确认用 ask_questions。发起即时生效：本 run 照常收束，用户提交 / 拒绝 / 关闭时自动唤起新 run 继续（run 仍在跑则在下一步注入结果）。IM 通道会话不可用。答案三态：submitted 携带 values；declined = 用户拒绝填写；cancelled = 用户关闭。字段至多 12 个、选项至多 12 个，超出截断。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '表单标题' },
        description: { type: 'string', description: '说明（为什么需要这些信息）' },
        submitLabel: { type: 'string', description: '提交按钮文案（缺省「提交」）' },
        actions: {
          type: 'array',
          description: '用户中途动作钮（至多 6 个；多轮：点按唤醒你而表单仍开着——如「需要更多选项」）。声明即允许 act 写口',
          items: {
            type: 'object',
            properties: { key: { type: 'string', description: '动作键（回投时携带）' }, label: { type: 'string', description: '按钮文案' }, help: { type: 'string', description: '说明' } },
            required: ['label'],
          },
        },
        writes: {
          type: 'array',
          items: { type: 'string', enum: [...FORM_WRITES] },
          description: '声明的核写口：update = 允许之后用 update_form 改这张表单；act = 允许用户动作钮（有 actions 时自动含）',
        },
        fields: {
          type: 'array',
          description: '字段列表（至多 12 个）',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string', description: '值键（答案 values 的键；缺省按序补 field_N）' },
              label: { type: 'string', description: '字段标签（给用户看）' },
              type: { type: 'string', enum: [...FORM_FIELD_TYPES], description: '字段类型' },
              options: { type: 'array', items: { type: 'string' }, description: 'select / multiselect 的选项（纯字符串数组）' },
              placeholder: { type: 'string', description: '占位提示' },
              default: { description: '默认值（类型与字段一致）' },
              required: { type: 'boolean', description: '必填' },
              min: { type: 'number', description: 'number 类型下限' },
              max: { type: 'number', description: 'number 类型上限' },
              help: { type: 'string', description: '字段说明' },
            },
            required: ['label'],
          },
        },
      },
      required: ['fields'],
    },
    async execute(args, call): Promise<ToolResult> {
      const normalized = normalizeForm(args);
      if (!normalized.ok) return { ok: false, error: normalized.error };
      const conversationId = call.conversationId ?? call.agentId;
      if (!conversationId) {
        return { ok: false, error: '缺少会话上下文（show_form 需要会话归属键）' };
      }
      const agentId = call.agentId !== undefined ? String(call.agentId) : undefined;
      const writes = normalizeWrites(args.writes, normalized.form.actions ?? []);
      // write-ahead：open 先落盘再通知（opened 事件随 open 发出）
      const record = service.open({
        key: String(conversationId),
        kind: FORM_KIND,
        payload: { form: normalized.form },
        ...(call.toolCallId !== undefined ? { correlationId: call.toolCallId } : {}),
        ...(agentId !== undefined ? { owner: agentId } : {}),
        ...(writes.length > 0 ? { writes } : {}),
      });
      // 即时返回：发起体契约——run 照常收束；作答到达时 run 在跑则步边界注入，
      // 已收束则唤起新 run（relayReply）
      return {
        ok: true,
        output: {
          status: 'awaiting_user',
          interaction_id: record.id,
          form: normalized.form,
          notice: '已向用户展示表单。本 run 收束后，用户提交会自动唤起继续——你现在可以给出收尾说明（或继续做不依赖答案的工作），不要重复发起同一表单。',
          ...(writes.length > 0 ? { writes } : {}),
        },
      };
    },
  });

  // ---- show_panel：P3 自定义组件面板——只渲染（数据来自前序工具）；可见性 = 会话在场 ----
  ctx.tools.register({
    name: 'show_panel',
    requiresInteraction: true, // 交互轴：self 会话（机制 run）自动排除（formDeniedBy 单源）
    // inbound 会话不可见（同 show_form）；且该会话键须有在场观看端——前端行注册的
    // panel types 经宿主 admin 帧进登记表（./presence.ts）。discover 看不到参数，
    // 只判「有人在线且有面板能力」，具体 type 由 execute 核。在场只门控发现，
    // 不门控持久（I1）。
    discover: (face) => {
      if (face.sessionOrigin === 'inbound') return false;
      const key = face.conversationId ?? face.agentId;
      return key !== undefined && presence()?.present(String(key)) === true;
    },
    description: '向用户展示一张自定义组件面板（type 须是前端已注册的面板类型，如域行提供的图表 / 看板；props 只负责渲染，数据先用其他工具取好再传入）。只渲染、不等数据：面板组件可反向调工具（结果只回组件，不进你的上下文）；需要模型级动作（写文件 / 命令 / 派子 Agent）时由组件发 followUp，你自己调工具走正常门。用户提交时自动唤起新 run 继续（run 仍在跑则在下一步注入结果）。当前会话无观看端（无人在线 / 前端未注册该 type）时不可用——改用 show_form / ask_questions。IM 通道会话不可用。',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', description: '面板类型（前端注册名；小写 [a-z0-9_-]、≤32 字符）' },
        title: { type: 'string', description: '面板标题（缺省 = type）' },
        props: { type: 'object', description: '渲染数据（JSON 对象；缺省 {}）' },
        actions: {
          type: 'array',
          description: '用户中途动作钮（至多 6 个；点按唤醒你而面板仍开着）。声明即允许 act 写口',
          items: {
            type: 'object',
            properties: { key: { type: 'string', description: '动作键（回投时携带）' }, label: { type: 'string', description: '按钮文案' }, help: { type: 'string', description: '说明' } },
            required: ['label'],
          },
        },
        writes: {
          type: 'array',
          items: { type: 'string', enum: [...FORM_WRITES] },
          description: '声明的核写口：act = 允许用户动作钮（有 actions 时自动含）',
        },
      },
      required: ['type'],
    },
    async execute(args, call): Promise<ToolResult> {
      const type = normalizePanelType(args.type);
      if (type === null) {
        let got: string;
        try { got = String(JSON.stringify(args.type)); } catch { got = '(不可序列化)'; }
        return { ok: false, error: `type 无效：须为小写 [a-z0-9_-]+ 且 ≤32 字符（收到：${got}）` };
      }
      const conversationId = call.conversationId ?? call.agentId;
      if (!conversationId) {
        return { ok: false, error: '缺少会话上下文（show_panel 需要会话归属键）' };
      }
      const key = String(conversationId);
      // 在场核到具体 type：discover 看不到参数，这里是唯一能判「该 type 有人能渲染」的点——
      // 不在场不开卡（开了也没人渲染，等人永无应答）
      if (presence()?.lookup(key, type) === undefined) {
        return { ok: false, error: `面板类型 ${type} 在当前会话无观看端（前端未注册该 type 或无人在线）——改用 show_form / ask_questions` };
      }
      const props = normalizePanelProps(args.props);
      if (!props.ok) return { ok: false, error: props.error };
      const agentId = call.agentId !== undefined ? String(call.agentId) : undefined;
      const actions = normalizeActions(args.actions);
      const writes = normalizeWrites(args.writes, actions);
      const panel: PanelPayload = { type, title: textOf(args.title) || type, props: props.props, ...(actions.length > 0 ? { actions } : {}) };
      // write-ahead：open 先落盘再通知（opened 事件随 open 发出——前端据 kind 的 type 段选席位渲染）
      const record = service.open({
        key,
        kind: PANEL_KIND_PREFIX + type,
        payload: panel,
        ...(call.toolCallId !== undefined ? { correlationId: call.toolCallId } : {}),
        ...(agentId !== undefined ? { owner: agentId } : {}),
        ...(writes.length > 0 ? { writes } : {}),
      });
      // 即时返回：发起体契约（同 show_form）——run 照常收束；提交到达走回投链
      return {
        ok: true,
        output: {
          status: 'awaiting_user',
          interaction_id: record.id,
          panel: { type, title: panel.title },
          notice: '已向用户展示面板。本 run 收束后，用户提交会自动唤起继续——你现在可以给出收尾说明（或继续做不依赖答案的工作），不要重复发起同一面板。',
          ...(writes.length > 0 ? { writes } : {}),
        },
      };
    },
  });

  // ---- update_form：多轮——改自己仍开着的表单（JSON Patch，路径以 /form/… 为根） ----
  ctx.tools.register({
    name: 'update_form',
    requiresInteraction: true,
    discover: (face) => face.sessionOrigin !== 'inbound',
    description: '修改你此前用 show_form 发起、用户尚未提交的表单（interaction_id 取自 show_form 返回）。patch 为 JSON Patch（op: add | replace | remove；路径指向表单规格，如 /form/description 改说明、/form/fields/1/options/- 追加选项；省略 /form 前缀也认）。开卡时 writes 须含 update。用户正在填的内容尽量不动：改说明 / 选项安全，删字段会丢用户已填值。用户点了动作钮（act）会唤醒你——那是用它响应的时机。',
    parameters: {
      type: 'object',
      properties: {
        interaction_id: { type: 'string', description: 'show_form 返回的 interaction_id' },
        patch: {
          type: 'array',
          description: 'JSON Patch 操作列表',
          items: {
            type: 'object',
            properties: { op: { type: 'string', enum: ['add', 'replace', 'remove'] }, path: { type: 'string', description: 'JSON Pointer（/form/…）' }, value: { description: '新值' } },
            required: ['op', 'path'],
          },
        },
        expected_rev: { type: 'number', description: '你看到的 rev（可选；落后于当前 rev 即拒绝——防覆盖用户期间触发的变更）' },
      },
      required: ['interaction_id', 'patch'],
    },
    async execute(args, call): Promise<ToolResult> {
      const id = textOf(args.interaction_id ?? args.id);
      if (!id) return { ok: false, error: '缺少 interaction_id（取自 show_form 的返回）' };
      if (!Array.isArray(args.patch) || args.patch.length === 0) return { ok: false, error: 'patch 须为非空 JSON Patch 数组 [{op, path, value?}]' };
      const current = service.get(id);
      if (!current) return { ok: false, error: `表单 ${id} 不存在（已过期清理或 id 写错）` };
      if (current.kind !== FORM_KIND) return { ok: false, error: `interaction ${id} 不是表单（kind=${current.kind}）` };
      if (call.agentId !== undefined && current.owner !== undefined && current.owner !== String(call.agentId)) {
        return { ok: false, error: '只能修改自己发起的表单' };
      }
      // 路径宽容：payload 根是 {form}——模型写 /fields/… 时自动补 /form 前缀
      const patch = (args.patch as DurableInteractionPatchOp[]).map((op) => (typeof op.path === 'string' && !op.path.startsWith('/form') ? { ...op, path: `/form${op.path}` } : op));
      let outcome;
      try {
        outcome = service.update(id, patch, { expectedRev: typeof args.expected_rev === 'number' ? args.expected_rev : undefined });
      } catch (err) {
        return { ok: false, error: `补丁不可应用：${err instanceof Error ? err.message : String(err)}` };
      }
      if (outcome.status !== 'ok' || !outcome.interaction) {
        const hint = outcome.status === 'forbidden' ? '开卡时 writes 未含 update' : outcome.status === 'answered' ? '用户已提交' : outcome.status === 'closed' ? '表单已关闭' : outcome.status === 'stale' ? `rev 已到 ${outcome.rev}，先按最新表单重算` : outcome.status;
        return { ok: false, error: `更新被拒绝（${outcome.status}）：${hint}` };
      }
      return { ok: true, output: { status: 'ok', interaction_id: id, rev: outcome.rev, form: formOf(outcome.interaction) } };
    },
  });
}
