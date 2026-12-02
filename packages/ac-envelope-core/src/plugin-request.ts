// ============================================================
// plugin-request.ts —— 插件装卸请求信 payload schema（cr-553；creator
// 模板工具面的信封面——8.9 前置余件②）
//
// 形态依据（gr-540 遗留② + cr-543 插件治理面）：新架构装载 = 授权动作
//（A7/A10）——安装态唯一写者 = 宿主 plugin-registry 行，壳侧工具经
// plugin.request 服务帧请求（cr-1175 批 2 起迁；工具 execute 内即时投递）。
// install（定型驻留）与 uninstall（永久卸载）走服务帧；register（会话级
// 试跑）零宿主参与——壳进程内 ctx.plugin，重启即失天然成立。
//
// 回执语义（cr-1520 批 E 起）：受理结果以服务帧 response 的 receipt 字段
// 结构化回到工具卡（名称/版本/生效轴/warnings——此前 kind=receipt 信封只在
// 会话账本留一条来自 host 的空发言，信息量更低）；续跑由受理行投 EventEnvelope
//（origin:'plugin'）驱动下一轮。
// ============================================================

/** 装卸动作（install = 定型驻留〔安装态 + 免审自动批准〕；uninstall = 永久
 * 卸载〔移出安装态 + 旧版本进 .backup〕） */
export type PluginRequestAction = 'install' | 'uninstall';

/** 插件装卸请求信 payload（免审面 = creator/admin 边界——主线 install_plugin 同语义） */
export interface PluginRequestPayload {
  /** 动作 */
  action: PluginRequestAction;
  /** install：插件源目录（相对调用方沙箱 files/<agentId>/ 或绝对路径） */
  dir?: string;
  /** uninstall：插件名（manifest.name） */
  name?: string;
  /** 发起会话键（回执 + 续跑投回原会话） */
  conversationId: string;
}

/** 受理回执 payload（plugin.request 服务帧 response 的 receipt 字段） */
export interface PluginReceiptPayload {
  subject: 'plugin-installed' | 'plugin-uninstalled' | 'plugin-rejected';
  /** 发起 agent（= 请求信 sender） */
  agent: string;
  ok: boolean;
  /** install 成功线：name@version + 安装目录 */
  name?: string;
  version?: string;
  installedDir?: string;
  /** 幂等返回标记（同 name+version 且内容一致 → 不重装载） */
  idempotent?: boolean;
  /** 生效轴（cr-903 两轴回执：live / restart-required / overridden /
   * blocked-by-live-process——装了但没生效不可能静默） */
  effective?: 'live' | 'restart-required' | 'overridden' | 'blocked-by-live-process';
  /** uninstall 成功线：备份目录 */
  backupDir?: string;
  /** 拒收/失败线：原因 */
  reason?: string;
  /** 宿主侧行集刷新警告（插件行声明非法条目等） */
  warnings?: string[];
}

// makePluginRequestEnvelope 已随 cr-1175 批 3b 退役（装卸请求走 plugin.request 服务帧）；
// makePluginReceiptEnvelope 随 cr-1520 批 E 退役（回执归服务帧 response.receipt）。

/** 请求 payload 结构校验（纯函数 fail-closed） */
export function validatePluginRequestPayload(payload: unknown): string[] {
  const issues: string[] = [];
  const p = payload as Partial<PluginRequestPayload> | null;
  if (p === null || typeof p !== 'object') return ['payload 非对象'];
  if (p.action !== 'install' && p.action !== 'uninstall') {
    issues.push('action 非法（仅 install / uninstall）');
    return issues;
  }
  if (p.action === 'install') {
    if (typeof p.dir !== 'string' || p.dir.length === 0) issues.push('install 缺 dir（插件源目录）');
    if (typeof p.name === 'string' && p.name.length === 0) issues.push('name 非非空字符串');
  } else {
    if (typeof p.name !== 'string' || p.name.length === 0) issues.push('uninstall 缺 name（插件名）');
    if (typeof p.dir === 'string' && p.dir.length > 0 && !p.dir.includes('/') && !p.dir.includes('\\')) {
      issues.push('uninstall 不接受 dir（永久卸载按 name 寻址）');
    }
  }
  if (typeof p.conversationId !== 'string' || p.conversationId.length === 0) issues.push('conversationId 缺席');
  return issues;
}
