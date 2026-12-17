// ============================================================
// defaults.ts —— browser 行缺省常量（纯数据 + 类型守卫；cr-1798 2026-12-17）
// 入口（browser.ts）与声明模块（global-config.ts）同引——声明模块被构建期
// gen 链 import，不得引入口模块（global-config-declaration §3.2）。
// ============================================================

/** per-Agent 设置单元名（settings.browser.*——Agent 设置「行配置」与全局默认层同一键） */
export const BROWSER_SETTINGS_UNIT = 'browser';

/** 连接模式：launch 标准（持久登录 profile，缺省 headless）/ endpoint 外接。
 *  profile（cr-1798）已退役为 launch 的别名——「持久」不再是选项而是缺省（cr-1816），
 *  存量设置值读到即视为 launch（warn 一次）。 */
export type BrowserConnectionMode = 'launch' | 'profile' | 'endpoint';
export const CONNECTION_MODES: readonly BrowserConnectionMode[] = ['launch', 'endpoint'];
export const DEFAULT_CONNECTION_MODE: BrowserConnectionMode = 'launch';

export function isConnectionMode(v: unknown): v is BrowserConnectionMode {
  return typeof v === 'string' && (v === 'profile' || (CONNECTION_MODES as readonly string[]).includes(v));
}

/**
 * 缺省无界面（cr-1816）：登录态是磁盘上的 profile，人要登录时经 `login` 动作显式开窗
 * （有界面重拉 → 用户登录 → `background` 回后台）。设置 browser.headless 仍可显式覆盖
 * （false = 调试时看着跑；对 login 动作无约束——login 恒有界面）。
 */
export function defaultHeadful(_mode: BrowserConnectionMode): boolean {
  return void _mode, false;
}