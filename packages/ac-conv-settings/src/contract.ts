// ============================================================
// ac-conv-settings/src/contract.ts —— 会话设置域类型
//
// 会话键全生命周期契约（注册/UI/写/读/消费/草稿/作用域七面）见
// docs/design/session/conv-settings-conventions.md——新键落笔前先读。
//
// 会话设置 = 按 conversationId 寻址的会话级覆盖（服务端会话元数据域）：
//   · model：模型覆盖（name@model 引用或裸模型名——deliver 边界由
//     router 拆分）；形态上与 singles 的 session.json.model 同源，
//     但**归属面不同**：
//     - 独立会话（sid）的模型覆盖恒走 ac-singles（session.json 自包含
//       语义），本域不收 sid 键（防双源）；
//     - 对桶 `a~b`（user⇄agent 直答）/ 群 gid 的覆盖归本域。
//   · 单次审批（ac-security approval）不写会话键——它是"本次调用"授权，非
//     会话级武装。
// 持久化：<root>/meta/conv-settings/<conversationId>.json（规约 2：文件名即
// conversationId；`~` 已被 assertAgentId 挡在路径危险字符外）。
// ============================================================

/**
 * 会话设置（wire 形 = 持久形态；逐键可选 = 覆盖语义）
 *
 * 键级覆盖语义统一：字符串值经 set 原样落盘（不校验值域——落盘即真相，
 * 垃圾值由消费方天然回落兜底）；null / undefined = 删键。
 */
/**
 * 键域：内置键（下方接口）+ 生态扩展键（ctx.convSettings.registerKey——
 * 插件贡献会话覆盖键的正路：键目录动态扩展，RPC 边界泛透传零改动穿通）。
 * 扩展键值不在本接口（编译期类型面）——经 get() 的 Record 尾巴透出。
 */
export interface ConvSettings {
  /** 会话级模型覆盖：`name@model` 引用或裸模型名（清除 = 删键） */
  model?: string;
  // 会话级「免卡」语义由 approval 承载，无独立 access 键
  /**
   * 工具调用模式覆盖：值域核心两档 'tc-base' / 'tc-none' + 扩展档开放词
   * （tc- 前缀，由模式行注册，先例 tc-programmatic 住 ac-run-code）；
   * 无键 = 跟随 Agent（toolModeOf 单源判定，缺省 tc-base）。router
   * execute 按「本键 ?? toolModeOf(agent)」收窄 LLM 工具面：
   * tc-programmatic ⇒ ['run_code']、tc-none ⇒ 空面纯聊天、tc-base ⇒
   * 不收窄。tc-programmatic 覆盖但 Agent 无该标签（run_code 不可见）时
   * 惰性 warn 并忽略（回落 tags 档）。全形态会话（含 singles sid——只有
   * model 分流 singles）。
   */
  toolMode?: string;
  /**
   * 浏览器能力会话级覆盖（输入框「实验性 → 浏览器」档位钮）：值域
   * 'observe' | 'manipulate' | 'inject' | 'disabled'。
   * 无键 = 跟随 Agent tags（browser-tier 抉择组）；有值则覆盖层级判定
   * （observe ⊂ manipulate ⊂ inject 单源序不变，disabled = 本会话 browser
   * 工具整体不可用）。消费方 = ac-web-tools 的 tool/before-execute 分层
   * 门禁（能力集合成后覆盖——比 tags 优先，同会话即刻生效）。键面同
   * toolMode 口径：全形态会话（含 singles sid——独立会话接入的通路）。
   */
  browserTier?: 'observe' | 'manipulate' | 'inject' | 'disabled';
  /**
   * 权限门审批归宿：ask 建议在设置链第一层的归宿——allow-sandbox 免卡注
   * sandbox-access（沙箱照拦）/ allow-full 免卡注 full-access（越沙箱生效；
   * 全权档合法层 = 会话键与持久两层〔全局 / Agent 层〕——用户 / 运营者显式
   * 选择）/ ask 弹审批卡（无人桶 fail-closed 拒）/ deny 拒绝。存量 'allow'
   * 读侧映射 allow-sandbox。下层链：Agent settings > 全局 config
   * ['permission-gate'].onAsk（两层同值域四档，allow = sandbox 档）> 缺省
   * ask。
   */
  approval?: 'allow-sandbox' | 'allow-full' | 'ask' | 'deny' | 'allow';
  /** 生态扩展键（registerKey 注册的键以 string 值透出——索引签名尾巴） */
  [extensionKey: string]: string | undefined;
}
