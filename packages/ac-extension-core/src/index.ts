// ============================================================
// ac-extension-core —— 扩展自述契约（A1 注册制目录；纯库零 cordis 依赖）
//
// 行包在**入口模块**导出 `export const extension: ExtensionMeta` 自述
// per-Agent 配置面与事件监听声明；ac-web-api 扫描 cordis registry
// （runtime.callback.extension）聚合为 plugin/extension-catalog /
// events/descriptions——行装载即条目在、卸载即条目失，消灭手维护的
// 静态表（EXTENSION_CATALOG 退役；M25 ctx.on description 监听器自述的
// 同款"声明即注册"模式，2026-08-30 落地）。
//
// 约定：
// - `name` = AgentConfig.settings[具名] 键锚点——稳定公开承诺，改名 = 破
//   用户配置（历史键不带 ac- 前缀，如 persona / timers）；
// - `fields` = 该行实际消费的 settings[name].* 形状（裸 string 为字段名，
//   对象带字段级描述 + 可选 type/enum 形状提示——UI 渲染控件依据）；
//   `enabled` 是约定键（行为门控，插件自查）；
// - `listeners` = 监听器级声明（M25 P2 形状原样迁入）；事件落点 targets
//   由消费方从 listeners[].event 推导，不再手写；
// - 行包 `import type`（devDependencies）即可，运行时零依赖。
// ============================================================

/** 监听器级声明（M25 P2 形状原样迁入） */
export interface ExtensionListenerMeta {
  /** 事件名（preview 目录词汇） */
  event: string;
  /** 该监听器在此事件上做什么（角色注释——执行链渲染） */
  role?: string;
  /** 事件描述（目录·事件视图；未声明的事件不进描述清单） */
  description?: string;
  /** 行为切面（settings[名][facet].enabled ?? enabled） */
  facet?: string;
  /** 该行是否自查 enabled（缺省 false——UI 注明"停用未必生效"） */
  respectsEnabled?: boolean;
}

/**
 * 字段级声明（settings[name].* 的形状提示——配置弹窗按此渲染控件）。
 * 类型提示是**渲染依据**而非运行时约束：行实现仍按自家缺省解析；
 * 与已存值冲突时前端以现值为准兜底（声明只管"未配置时给什么控件"）。
 */
export interface ExtensionFieldMeta {
  name: string;
  description?: string;
  /** 值类型（缺省 string；text = 多行文本；file = 文件路径——弹窗可选） */
  type?: 'string' | 'text' | 'number' | 'boolean' | 'list' | 'json' | 'file';
  /** 枚举候选（string 类型字段可配——渲染下拉而非自由输入） */
  enum?: string[];
  /** 数字字段下界（type: 'number' 时渲染进 input min） */
  min?: number;
  /** 数字字段上界（type: 'number' 时渲染进 input max） */
  max?: number;
  /** 数字字段步进（type: 'number' 时渲染进 input step；占比类常用 0.05） */
  step?: number;
  /**
   * 缺省值（键缺失时行实现的兜底值——UI 常显"缺省 X"并供"恢复缺省"参照）。
   * 渲染提示而非运行时约束：行实现应与同模块常量单源（声明直接引用实现
   * 兜底常量，防两处漂移）。
   */
  default?: unknown;
}

/** 行包扩展自述（入口模块 `export const extension`） */
export interface ExtensionMeta {
  /** AgentConfig.settings 键锚点（稳定承诺；历史键不带 ac- 前缀） */
  name: string;
  /** 人类可读名（卡片主名） */
  label: string;
  /** 一句话说明 */
  description: string;
  /** 基础设施行：装载即生效，per-Agent 不可关 */
  automatic?: boolean;
  /** per-Agent 参数面字段（settings[name].*；形状由本行实现声明） */
  fields?: Array<string | ExtensionFieldMeta>;
  /** 监听器级声明 */
  listeners?: ExtensionListenerMeta[];
}

// ── 全局配置声明契约（cr-1684 2026-12-10）──
// 与 ExtensionMeta 的分界：ExtensionMeta 自述 per-Agent 配置面
// （settings[name].*——Agent 差异层 / 全局默认层）；本面自述**实例级**
// 全局配置键（config.json 点路径——不随 Agent / 行实例变化）。
// 声明面：owning 包 package.json `ac.globalConfig: { module }` 指向包内
// 声明模块（约定 src/global-config.ts，导出 globalConfig:
// GlobalConfigGroup[]）——「读面在哪，声明就归谁」；缺省值直接引用实现
// 兜底常量（防两处漂移）。构建期 ac-rowset-core aggregateGlobalConfig
// 聚合进 row-catalog.json 顶层 globalConfig，运行时零扫描；设置面板按
// 目录泛化渲染（组缺省落「通用」节，组级 section 路由到域节——cr-1757；目标
// 节由同模块可选导出 globalConfigSections 声明），不在任何一处写死键清单。

/** 全局配置字段控件类型（词汇与 ExtensionFieldMeta.type 同轴；无 password
 *  ——config.json 不落机密，凭据走凭据库侧信道） */
export type GlobalConfigFieldType = 'string' | 'text' | 'number' | 'boolean' | 'list' | 'json' | 'file';

/** 生效时机（保存后的生效语义提示——行实现自持，声明只陈述） */
export type GlobalConfigEffect = 'immediate' | 'new-shell' | 'restart';

/** 全局配置字段声明（config.json 单键） */
export interface GlobalConfigField {
  /** config.json 点路径键（如 'settings.fileSnapshots.maxBytes'；首段 = 可写域） */
  key: string;
  /** 人类可读名 */
  label: string;
  /** 说明（含缺省行为与生效语义——面板直出） */
  description?: string;
  /** 控件类型（list = 字符串数组〔每行一项〕；file = 文件路径；json = 结构化值） */
  type: GlobalConfigFieldType;
  /** 枚举候选（type 'string' 可配——渲染下拉而非自由输入） */
  enum?: string[];
  /**
   * 枚举候选的显示文案（值 → 文案；未覆盖的候选回落裸值）——下拉选项 label
   * 的单源，面板不写死映射（cr-1686：值词须与实现 / 盘上词汇一致，裸词对
   * 使用者不可读）。
   */
  enumLabels?: Record<string, string>;
  /** 数字字段下界 */
  min?: number;
  /** 数字字段上界 */
  max?: number;
  /** 数字字段步进 */
  step?: number;
  /**
   * 缺省值（键缺失时行实现的兜底值——声明直接引用实现侧同一常量，防两处
   * 漂移；面板据此显示「非默认」态与「恢复缺省」参照）。渲染提示而非运行时
   * 约束。
   */
  default?: unknown;
  /** 生效时机（缺省 immediate——config/changed 热更链路即时生效） */
  effect?: GlobalConfigEffect;
  /** 值格式校验（正则源串——非空值须匹配；空串语义由 description 陈述） */
  pattern?: string;
}

/** 全局配置声明组（一行 / 一单元一组——组内字段同归属） */
export interface GlobalConfigGroup {
  /** 组 id（跨包唯一；惯例 = 设置单元名，如 'fileSnapshots'） */
  id: string;
  /** 人类可读名（面板组标题） */
  label: string;
  /** 一句话说明（可省——组内字段描述已足够时不重复） */
  description?: string;
  /** 面板排序轴（升序稳定；缺省 100） */
  order?: number;
  /**
   * 渲染落点节 id（缺省 = 「通用」节）。组级路由（cr-1757 2026-12-15）：实例级
   * 配置按域归节（文件 / 记忆归档 / …），通用只留真正跨域的项。引用的节须有
   * 节声明（同包或他包导出 globalConfigSections——gen 闸），字段级 section 随
   * cr-1698 退役不复活。
   */
  section?: string;
  /** 字段清单（非空） */
  fields: GlobalConfigField[];
}

/** 目录投影条目（聚合产物：声明组 + owner = 声明包目录名——溯源锚；宿主 config/schema 载荷） */
export interface GlobalConfigEntry extends GlobalConfigGroup {
  owner: string;
}

/**
 * 设置节声明（cr-1757 2026-12-15）：组级 section 路由的目标节——设置面板左树
 * 叶的词条 / 节头说明 / 叶序。声明模块可选导出 globalConfigSections:
 * GlobalConfigSection[]；多包共享一节须声明同一份（聚合闸深相等）。既有域节
 * （前端行贡献的 settings:section 叶）沿用同一 id：叶由域行优先派生，节声明是
 * 摘掉域行后的兜底叶来源（声明组仍可达——面板用同一泛化渲染器画）。
 */
export interface GlobalConfigSection {
  /** 节 id（= 组 section 引用键；单段词） */
  id: string;
  /** 左树叶词条 */
  label: string;
  /** 节头一句说明（可省——未声明不画节头） */
  description?: string;
  /** 叶序轴（与域行叶同轴合并排序；升序稳定；缺省 100） */
  order?: number;
}

/** 节目录投影条目（聚合产物：节声明 + owners = 声明包目录名并集；宿主 config/schema 载荷） */
export interface GlobalConfigSectionEntry extends GlobalConfigSection {
  owners: string[];
}
