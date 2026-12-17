// ============================================================
// defaults.ts —— browser 行缺省常量（纯数据 + 类型守卫；cr-1798 2026-12-17）
// 入口（browser.ts）与声明模块（global-config.ts）同引——声明模块被构建期
// gen 链 import，不得引入口模块（global-config-declaration §3.2）。
// ============================================================

/** per-Agent 设置单元名（settings.browser.*——Agent 设置「行配置」与全局默认层同一键） */
export const BROWSER_SETTINGS_UNIT = 'browser';

/** 连接模式：launch 一次性 / profile 持久登录 / endpoint 外接 */
export type BrowserConnectionMode = 'launch' | 'profile' | 'endpoint';
export const CONNECTION_MODES: readonly BrowserConnectionMode[] = ['launch', 'profile', 'endpoint'];
export const DEFAULT_CONNECTION_MODE: BrowserConnectionMode = 'launch';

export function isConnectionMode(v: unknown): v is BrowserConnectionMode {
  return typeof v === 'string' && (CONNECTION_MODES as readonly string[]).includes(v);
}

/**
 * 缺省有无界面（cr-1814）：按模式——profile 有界面（人要能在窗口里登录），
 * launch 无界面（一次性，没有要登录的东西）。设置 browser.headless 是对它的
 * 显式覆盖（true = 登录后后台运行 / false = 调试时看着跑）。
 */
export function defaultHeadful(mode: BrowserConnectionMode): boolean {
  return mode === 'profile';
}
