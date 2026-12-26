// ============================================================
// workspaces.ts —— 工作区登记表——读面单源转发
//
// 数据 = <dataRoot>/meta/workspaces.json（数据分层第二层）；实现在
// ac-core-utils/workspaces。主线 WorkspaceService（ac-workspace ctx.workspace
// 四方法）读写根级旧位置——两处各写一份「读旧写新」必走散，故词汇单源化：
// 本文件仅转发，公共导出面不变（web-api / face-ops 既有 import 零改动）。
// 设置层读口三词（workspaceOf / workspaceUnitOf / workspaceSettingsOf）亦由
// 本站转发——公共面加宽时本转发站必须同步：index.ts 转发本站不存在的名字
// = ESM 链接期 SyntaxError，宿主起不来。
// ============================================================
export {
  listWorkspaces,
  registerWorkspace,
  updateWorkspace,
  removeWorkspace,
  workspacePathOf,
  workspaceOf,
  workspaceUnitOf,
  workspaceSettingsOf,
} from 'ac-core-utils';
export type { WorkspaceRegistration } from 'ac-core-utils';
