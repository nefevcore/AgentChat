/// <reference types="unplugin-icons/types/vue" />
/// <reference types="vite/client" />

// 类型程序垫片：.vue 链进类型程序后 import.meta.env / ~icons/* / *.vue
// 需声明面（与 vitest 配置的 virtual 模块同款）
declare module 'virtual:row-clients' {
  export const rowClientLoaders: Record<string, () => Promise<unknown>>;
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}
