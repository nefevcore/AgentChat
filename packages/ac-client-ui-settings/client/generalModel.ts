// ============================================================
// generalModel.ts —— 声明驱动设置节的纯函数（通用节 cr-1684；面板路由
// cr-1690——默认会话设置节同源消费）
//
// 输入 = 声明目录条目（config/schema——各 owning 包 ac.globalConfig 的构建期
// 聚合）与 config/get 现值；本模块只做映射与类型闸，零 RPC、零 Vue——
// node 环境可测。控件复用 SettingField（schema 驱动表单原子）。
// ============================================================
import type { GlobalConfigEntry, GlobalConfigField } from 'ac-extension-core';
import type { FieldMeta } from './types.ts';

/** 生效时机文案（保存反馈 + 行内提示；缺省 immediate） */
export function effectTextOf(field: GlobalConfigField): string {
  switch (field.effect) {
    case 'new-shell': return '对新启动的 Agent 壳生效（已运行的壳需重启后端）';
    case 'restart': return '重启后端后生效';
    default: return '即时生效';
  }
}

/** 是否即时提交型控件（布尔开关 / 枚举下拉——选择即写；其余失焦提交） */
export function isInstant(field: GlobalConfigField): boolean {
  return field.type === 'boolean' || (field.type === 'string' && field.enum !== undefined);
}

/** 缺省值占位提示（空输入框里提示声明缺省——未设置即生效的那个值） */
function defaultPlaceholder(field: GlobalConfigField): string | undefined {
  if (field.default === undefined || field.default === '') return undefined;
  const text = typeof field.default === 'object' ? JSON.stringify(field.default) : String(field.default);
  return '缺省 ' + text;
}

/**
 * 声明字段 → SettingField 控件元数据。boolean 不走 SettingField（开关行
 * 自绘）；file = 路径字符串走文本输入（浏览器无原生文件对话框——browseFile
 * 恒失败，不画无效的选择钮）；list / json / text → 多行文本。
 */
export function fieldMetaOf(field: GlobalConfigField): FieldMeta {
  const base = { key: field.key, label: field.label, description: field.description ?? '' };
  switch (field.type) {
    case 'number':
      return { ...base, type: 'number', min: field.min, max: field.max, step: field.step, placeholder: defaultPlaceholder(field) };
    case 'string':
      return field.enum !== undefined
        ? { ...base, type: 'select', options: field.enum.map((v) => ({ label: field.enumLabels?.[v] ?? v, value: v })), default: field.default }
        : { ...base, type: 'text', placeholder: defaultPlaceholder(field) };
    case 'list':
      return { ...base, type: 'textarea', placeholder: '每行一项', rows: 4 };
    case 'json':
      return { ...base, type: 'textarea', placeholder: 'JSON', rows: 5 };
    case 'text':
      return { ...base, type: 'textarea', rows: 4 };
    default:
      return { ...base, type: 'text' }; // file
  }
}

/** 点路径取值（中途非对象 → undefined；与 ConfigService.get 点路径同语义） */
export function valueAt(config: unknown, key: string): unknown {
  let cur: unknown = config;
  for (const part of key.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** 是否显式设置（键在场——「恢复缺省」入口的判据） */
export function isSet(config: unknown, field: GlobalConfigField): boolean {
  return valueAt(config, field.key) !== undefined;
}

/** 是否偏离声明缺省（FieldRow nonDefault 左条——显式设置且与缺省不同） */
export function isNonDefault(config: unknown, field: GlobalConfigField): boolean {
  const v = valueAt(config, field.key);
  return v !== undefined && JSON.stringify(v) !== JSON.stringify(field.default);
}

/** 布尔现值（非法/未设置 → 声明缺省 → false；非法值回落与行实现 fail-soft 同向） */
export function boolOf(config: unknown, field: GlobalConfigField): boolean {
  const v = valueAt(config, field.key);
  return typeof v === 'boolean' ? v : field.default === true;
}

/** 编辑框显示文本（未设置 = 空；json 美化缩进 / list 逐行） */
export function editTextOf(field: GlobalConfigField, value: unknown): string {
  if (value === undefined) return '';
  switch (field.type) {
    case 'json': return JSON.stringify(value, null, 2);
    case 'list': return Array.isArray(value) ? value.join('\n') : String(value);
    default: return String(value);
  }
}

/**
 * 控件绑定值（v-model 侧单源，cr-1686）。即时型（下拉）绑**现值**——未设置
 * = undefined，由 SettingField 回落声明缺省。此前即时型恒绑 undefined：已落盘
 * 的值在下拉上永不显现（写成功而显示不动 = 「切不动」，且显示与实际生效值
 * 相反）。文本型绑草稿，无草稿回落现值的编辑文本。
 */
export function controlValueOf(
  field: GlobalConfigField, config: unknown, drafts: Record<string, string | undefined>,
): unknown {
  const current = valueAt(config, field.key);
  return isInstant(field) ? current : (drafts[field.key] ?? editTextOf(field, current));
}

export type CommitParse =
  /** 写入值 */
  | { kind: 'value'; value: unknown }
  /** 清空 = 删键回落缺省（数值型：空输入框不是 0） */
  | { kind: 'clear' }
  /** 格式闸不过 */
  | { kind: 'invalid'; error: string };

/**
 * 输入文本 → 写入值（类型闸）。string / file 的空串 = 声明所述的清除语义
 *（原样写入——如 relayUrl '' = 不连接）；pattern 只拦非空值。
 */
export function parseCommit(field: GlobalConfigField, text: string): CommitParse {
  switch (field.type) {
    case 'number': {
      const t = text.trim();
      if (t === '') return { kind: 'clear' };
      const n = Number(t);
      if (!Number.isFinite(n)) return { kind: 'invalid', error: '须为数字' };
      if ((field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max)) {
        return { kind: 'invalid', error: '须在 ' + field.min + ' ~ ' + (field.max ?? '无上限') + ' 之间' };
      }
      return { kind: 'value', value: n };
    }
    case 'list':
      return { kind: 'value', value: text.split('\n').map((s) => s.trim()).filter((s) => s !== '') };
    case 'json': {
      try {
        return { kind: 'value', value: JSON.parse(text) };
      } catch {
        return { kind: 'invalid', error: '须为合法 JSON' };
      }
    }
    default: {
      const v = field.type === 'text' ? text : text.trim();
      if (v !== '' && field.pattern !== undefined && !new RegExp(field.pattern).test(v)) {
        return { kind: 'invalid', error: '格式不正确' };
      }
      return { kind: 'value', value: v };
    }
  }
}

// ── 面板路由（cr-1690）：声明字段的落点 = section（缺省通用节）；目标节缺席
//    （行卸载 / 路由写错）时回落通用节——设置项不随行装卸静默消失 ──

/** 通用节的选举键（settings 基础件贡献 meta.section = 'general'） */
export const GENERAL_SECTION = 'general';

/** 字段的面板落点（声明 section；缺省 = 通用节） */
export function sectionOf(field: GlobalConfigField): string {
  return field.section ?? GENERAL_SECTION;
}

/**
 * 声明目录 → 指定落点的组：字段按 section 分流，分流后空组剔除（组内字段数
 * 即「单字段组」判定依据，须按分流后的组算）。present = 当前在场的节键集
 * （settings:section 贡献的 meta.section）——通用节调用时传入：路由目标不在场
 * 的字段回落通用节；其余节不传（目标不符即不落）。
 */
export function groupsForSection(
  groups: readonly GlobalConfigEntry[],
  section: string,
  present?: ReadonlySet<string>,
): GlobalConfigEntry[] {
  const out: GlobalConfigEntry[] = [];
  for (const g of groups) {
    const fields = g.fields.filter((f) => {
      const target = sectionOf(f);
      return target === section || (section === GENERAL_SECTION && present !== undefined && !present.has(target));
    });
    if (fields.length > 0) out.push({ ...g, fields });
  }
  return out;
}

/** 行标签：字段名；单字段组且组名不同 → 组名作前缀（「定时任务 · 时区」） */
export function rowLabelOf(
  group: Pick<GlobalConfigEntry, 'label'> & { fields: readonly unknown[] },
  field: Pick<GlobalConfigField, 'label'>,
): string {
  return group.fields.length === 1 && group.label !== field.label ? group.label + ' · ' + field.label : field.label;
}