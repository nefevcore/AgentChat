/// <reference lib="dom" />
// ============================================================
// ac-client-ui-theme/client/index.ts —— theme 基础件 client 半边
//
// ctx.theme（服务名与服务端占名不碰撞）：
//   · 视图状态（明暗主题）归本件私有——不跨插件暴露
//     store 本体；他件影响主题走服务方法（toggle/set/followSystem）；
//   · 持久化 localStorage('agentchat.theme') + html class 应用 +
//     highlight.js 主题切换事件（theme-changed）；
//   · 偏好三档 system|light|dark：缺省 system 实时跟随
//     prefers-color-scheme（含运行时 change 监听——安卓下拉切深色即跟），
//     toggle/set 从 system 切出时落定生效值为固定档；
//   · 双模门面（同目录 themeStore.ts）：runtime 在场 → 绑
//     ctx.theme.core（单一事实源）；无 runtime（单测）→ 独立 Core。
// 行 client 不 import webui 内部模块（依赖一律 inject 声明）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { ref, watch, type Ref } from 'vue';

export type ThemeMode = 'light' | 'dark';
/** 主题偏好档位：system = 跟随系统（缺省），light/dark = 固定档 */
export type ThemePreference = 'system' | ThemeMode;

const STORAGE_KEY = 'agentchat.theme';
/** 色板主题 id 持久化键（data-theme 选择轴，与明暗偏好正交） */
const THEME_ID_KEY = 'agentchat.theme.id';

function readStoredPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'system' || stored === 'dark' || stored === 'light') return stored;
  } catch { /* ignore */ }
  return 'system';
}

function readStoredThemeId(): string {
  try {
    const stored = localStorage.getItem(THEME_ID_KEY);
    if (stored && /^[a-z0-9-]+$/.test(stored)) return stored;
  } catch { /* ignore */ }
  return 'classic';
}

function systemTheme(): ThemeMode {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/**
 * 已登记色板主题 id 集（data-theme 选择轴词汇）。'classic' = 内置缺省
 * （tokens.css 的 nebula/aurora——不写 data-theme 即命中）。通道主题包
 * （theme:{tokensOnly}）装载后登记；登记面开放 = 第三方
 * 主题可见性的单源，主题选择 UI 消费面（◐）从这取清单。
 */
const registeredThemeIds = new Set<string>(['classic']);

/** 主题核心（纯 reactive；门面独立模式复用） */
export class ThemeCore {
  /** 生效主题（system 档 = 系统当前值） */
  readonly theme: Ref<ThemeMode>;
  /** 用户偏好档位（持久化对象） */
  readonly preference: Ref<ThemePreference>;
  /** 生效色板主题 id（'classic' = 内置；持久化 + data-theme 通道） */
  readonly themeId: Ref<string>;

  /** 系统主题变化 → system 档实时跟随（固定档不受扰） */
  private readonly onMediaChange = (e: MediaQueryListEvent) => {
    if (this.preference.value === 'system') this.theme.value = e.matches ? 'dark' : 'light';
  };

  private readonly media: MediaQueryList | null;

  constructor() {
    this.preference = ref(readStoredPreference());
    this.themeId = ref(readStoredThemeId());
    this.theme = ref(this.preference.value === 'system' ? systemTheme() : this.preference.value);
    this.media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (this.media) {
      if (typeof this.media.addEventListener === 'function') this.media.addEventListener('change', this.onMediaChange);
      else if (typeof this.media.addListener === 'function') this.media.addListener(this.onMediaChange); // 旧 WebView 兜底
    }
    // 持久化（偏好档位）+ 应用（immediate：构造即应用当前主题；sync：切换后
    // html class 同步生效——直读 DOM class 的消费面确定性）
    watch(this.theme, (val) => {
      this.applyThemeClass();
      // 触发 highlight.js 主题切换事件
      window.dispatchEvent(new CustomEvent('theme-changed', { detail: { theme: val } }));
    }, { immediate: true, flush: 'sync' });
    watch(this.preference, (val) => {
      try { localStorage.setItem(STORAGE_KEY, val); } catch { /* ignore */ }
    }, { immediate: true, flush: 'sync' });
    // 色板主题 id 同理：持久化 + data-theme 通道同步（immediate+sync——装载序
    // 早期的通道主题包注入选择器即可命中）
    watch(this.themeId, (val) => {
      try { localStorage.setItem(THEME_ID_KEY, val); } catch { /* ignore */ }
      this.applyThemeClass();
      // 色板主题变更事件（cr-2160 / R9：壳桥监听后镜像到原生按宿主状态）
      try { window.dispatchEvent(new CustomEvent('theme-id-changed', { detail: { themeId: val } })); } catch { /* ignore */ }
    }, { immediate: true, flush: 'sync' });
  }

  toggleTheme(): void {
    this.setTheme(this.theme.value === 'dark' ? 'light' : 'dark');
  }

  setTheme(mode: ThemeMode): void {
    this.preference.value = mode;
    this.theme.value = mode;
  }

  /** 回到跟随系统档（立即对齐当前系统主题） */
  followSystem(): void {
    this.preference.value = 'system';
    this.theme.value = systemTheme();
  }

  /** 切换色板主题（未登记 id 静默忽略——主题包缺席不半途换肤） */
  setThemeId(id: string): void {
    if (id === 'classic' || registeredThemeIds.has(id)) this.themeId.value = id;
  }

  /** 已登记色板主题 id 清单（'classic' 恒在） */
  listThemeIds(): string[] {
    return [...registeredThemeIds];
  }

  applyThemeClass(): void {
    const el = document.documentElement;
    if (this.theme.value === 'dark') {
      el.classList.add('dark');
      el.classList.remove('light');
    } else {
      el.classList.add('light');
      el.classList.remove('dark');
    }
    // data-theme 选择轴：'classic' 撤属性（命中 :root / html.dark
    // 内置缺省），其余写属性命中主题包选择器
    if (this.themeId.value === 'classic') el.removeAttribute('data-theme');
    else el.setAttribute('data-theme', this.themeId.value);
  }
}

/** 登记色板主题 id（通道主题包装载成功时调用——装载器消费面） */
export function registerThemeId(id: string): void {
  if (/^[a-z0-9-]+$/.test(id)) registeredThemeIds.add(id);
}

export interface ThemeClientOptions {
  /** 预留（对齐 cordis Service 构造签名形态） */
}

export class ThemeService extends Service {
  readonly core = new ThemeCore();

  constructor(ctx: Context, options: ThemeClientOptions = {}) {
    super(ctx, 'theme');
    void options;
  }

  get theme(): Ref<ThemeMode> { return this.core.theme; }
  get preference(): Ref<ThemePreference> { return this.core.preference; }
  /** 生效色板主题 id（'classic' = 内置） */
  get themeId(): Ref<string> { return this.core.themeId; }
  toggleTheme(): void { this.core.toggleTheme(); }
  setTheme(mode: ThemeMode): void { this.core.setTheme(mode); }
  followSystem(): void { this.core.followSystem(); }
  setThemeId(id: string): void { this.core.setThemeId(id); }
  listThemeIds(): string[] { return this.core.listThemeIds(); }
}

declare module 'ac-client-runtime' {
  interface ClientContext {
    /** theme 基础件（视图状态私有 + 方法面）：theme/preference/toggleTheme/setTheme/followSystem */
    theme: ThemeService;
  }
}

/** theme 基础件 client 半边插件（boot graph base 阶段装载；宿主半边见 src/index.ts） */
export const themeClientPlugin = clientPlugin({
  name: 'ac-client-ui-theme.client',
  async apply(ctx: ClientContext) {
    await ctx.plugin(ThemeService);
  },
});

export default themeClientPlugin;
