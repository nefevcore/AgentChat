// ============================================================
// modelRefOptions.ts —— 声明字段 model 型的选项源插槽（cr-1987 2026-12-24）
//
// 声明字段 type 'model'（辅助模型：自动标题等）的控件是按连接分组的池模型下拉，选项
// 来自模型池——池知识住 llm-pool 域前端行，而依赖方向是 llm-pool → settings（poolApi
// 引本包 callGuarded），本包不能反向 import 选项构造器。故本包只持插槽：池域行启动时
// registerModelRefSource 注册选项源，声明渲染件（DeclaredConfigField / DeclaredUnitFields）
// 读 modelRefOptions 画下拉。池域行缺席 = 无源 → 渲染件退化为文本输入（声明仍可达，
// 「摘掉一行、依赖方良定义降级」同款）。
// 源形：ensure() 触发池数据装载（渲染件挂载时经 ensureModelRefSource 调一次，同源去重）；
// options(defaultLabel) 返回 kit Select 平铺选项（首项 = 未设置项，value ''）。源内部持
// 响应式池数据——渲染期读到 ref 即被追踪，清单到达后控件自动重画。本模块零 RPC、零池知识。
// ============================================================
import { shallowRef } from 'vue';

/** kit Select 选项形（value = `name@model` 引用；首项 value '' = 未设置） */
export interface ModelRefOption {
  value: string;
  label: string;
  group?: string;
  icon?: string;
  iconColor?: string;
  disabled?: boolean;
}

export interface ModelRefSource {
  /** 装载池数据（幂等由源自保——渲染件可能多次挂载） */
  ensure(): void;
  /** 选项表：首项 = 未设置项（value ''，文案 = 声明 placeholder）；其后按连接分组 */
  options(defaultLabel: string): ModelRefOption[];
}

const source = shallowRef<ModelRefSource | undefined>(undefined);
let ensured: ModelRefSource | undefined;

export function registerModelRefSource(s: ModelRefSource): void {
  source.value = s;
}

export function hasModelRefSource(): boolean {
  return source.value !== undefined;
}

export function modelRefOptions(defaultLabel: string): ModelRefOption[] {
  return source.value?.options(defaultLabel) ?? [];
}

/** 渲染件挂载时调：同一源只 ensure 一次（重注册的新源重新 ensure） */
export function ensureModelRefSource(): void {
  const s = source.value;
  if (s === undefined || ensured === s) return;
  ensured = s;
  s.ensure();
}

/** 现值不在清单（连接已删 / 模型下架 / 清单未出的连接）→ 保留原值可见可改（标签 = 引用原串） */
export function withCurrentOption(opts: ModelRefOption[], current: unknown): ModelRefOption[] {
  const cur = typeof current === 'string' ? current : '';
  if (cur === '' || opts.some((o) => o.value === cur)) return opts;
  return [...opts, { value: cur, label: cur }];
}

