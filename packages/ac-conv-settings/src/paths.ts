// ============================================================
// paths.ts —— 会话设置落点词汇（纯 fs，零 cordis 依赖）
//
// 规约 1：本包 owns <root>/meta/conv-settings/<conversationId>.json
//（数据分层第二层）；读侧兼容窗回落旧位置 <root>/conv-settings/<id>.json。
// 落点与「全键清除 = 两落点一并删」的语义单源于此：服务 set() 的全空分支与
// 宿主删除路径的会话级联（ac-host-rows conversation-cascade）同一实现——后者
// 拿不到服务句柄，经包入口导出 dropConvSettings（纯 fs，零 cordis 符号）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

/** 路径安全（删除级联的唯一硬约束：禁遍历——会话键来自盘面枚举 / 各域生成器） */
function assertSafeKey(conversationId: string): void {
  if (!conversationId || conversationId.includes('/') || conversationId.includes('\\') || conversationId.includes('..')) {
    throw new Error(`conversationId "${conversationId}" 非法（非空，禁路径分隔 / ..）`);
  }
}

/** conversationId 词法校验：路径安全 + 禁空白（对桶 `~` 合法）——服务读写面的入口校验 */
export function assertConversationId(conversationId: string): void {
  assertSafeKey(conversationId);
  if (/\s/.test(conversationId)) {
    throw new Error(`conversationId "${conversationId}" 非法（非空，禁路径分隔 / .. / 空白）`);
  }
}

/** 新落点目录（数据分层第二层） */
export function settingsDirOf(root: string): string {
  return path.join(root, 'meta', 'conv-settings');
}

/** 兼容窗旧目录（<root>/conv-settings——读侧回落，不物理迁移） */
export function legacyDirOf(root: string): string {
  return path.join(root, 'conv-settings');
}

/**
 * 全键清除 = 两落点一并删（幂等：缺席直通；只清新位会让旧位文件复活旧值）。
 * 调用方：服务 set() 的全空分支；会话删除级联（singles/delete、agent 删除
 * 级联、group/delete——cr-2231 实锤：此前删除路径只置空 model 或根本不碰，
 * approval / toolMode 等键与文件随会话永久残留）。
 */
export function dropConvSettings(root: string, conversationId: string): void {
  assertSafeKey(conversationId);
  for (const dir of [settingsDirOf(root), legacyDirOf(root)]) {
    fs.rmSync(path.join(dir, conversationId + '.json'), { force: true });
  }
}
