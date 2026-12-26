// ============================================================
// plugin-guard.ts —— 薄转发：装载边界守卫的实现住 ac-plugin-core（宿主 / 壳两进程
// 共用，归属插件域纯库）；本文件保 ../src/plugin-guard.ts 直引与 ac-shell-rows 出口。
// 类型桥：纯库返回结构子集，壳侧按 cordis Plugin 消费——守卫产物恒含 apply
//（函数形态已包装）
// ============================================================
import type { Plugin } from '@agentchat/cordis';
import { guardPluginModule as guardCore, isOfficialFiberName } from 'ac-plugin-core';

export { isOfficialFiberName };

export function guardPluginModule(mod: Plugin, manifestName: string): Plugin {
  return guardCore(mod, manifestName) as unknown as Plugin;
}
