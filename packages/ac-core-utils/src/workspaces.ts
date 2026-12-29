// ============================================================
// workspaces.ts —— 工作区登记表读写面
//
// 收录判据（index 头同款）：workspaces.json 登记表词汇现由两处消费——
// 宿主 web-api/face-ops（经 ac-host-rows 直读直写）与主线 WorkspaceService
// 四方法（ctx.workspace——ac-skill 工作区挂载解析等读方）。两处各写一份
// 「读旧写新」兼容窗必走散（web-api 写 meta/、服务读根级旧位 → 新登记
// 在服务面失踪），故下沉纯库单源（readGroupConfig 先例）。
//
// 落点：meta/workspaces.json（数据分层第二层——docs/design/assembly/data-root-layers.md
// §二）；读侧兼容窗回落旧位置根级 workspaces.json（寄居期文件不迁移）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithRetry } from 'ac-plugin-core';

export interface WorkspaceRegistration {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  updatedAt: string;
  /** 工作区设置层：单元键 → 单元对象（与 AgentConfig.settings 同形）——
   *  设置取值链会话 → 工作区 → Agent → 全局 → 缺省的 W 层载体 */
  settings?: Record<string, unknown>;
}

/** 登记表落点（数据分层第二层）：meta/workspaces.json——写侧恒新位置 */
function fileOf(dataRoot: string): string {
  return path.join(dataRoot, 'meta', 'workspaces.json');
}

/** 兼容窗旧位置（根级 workspaces.json——只读不写，不物理迁移） */
function legacyFileOf(dataRoot: string): string {
  return path.join(dataRoot, 'workspaces.json');
}

/** 损坏留档（防后续写口以空表覆写唯一副本——凭据域同款防线） */
function archiveCorrupt(file: string): void {
  try { fs.renameSync(file, file + '.corrupt'); } catch { /* 留档失败不阻塞 */ }
}

/** 读位置：新位置缺席 → 兼容窗回落旧位置（读旧写新，不迁移）——两读口共用 */
function readFileOf(dataRoot: string): string {
  return fs.existsSync(fileOf(dataRoot)) ? fileOf(dataRoot) : legacyFileOf(dataRoot);
}

function read(dataRoot: string): WorkspaceRegistration[] {
  const file = readFileOf(dataRoot);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    // 缺席 = 首启合法空态；损坏 = 留档后空登记（会话全部落「未分组」）
    if (!(err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT')) archiveCorrupt(file);
    return [];
  }
  if (!Array.isArray(raw)) {
    archiveCorrupt(file);
    return [];
  }
  return raw.filter((e): e is WorkspaceRegistration =>
    e !== null && typeof e === 'object'
    && typeof (e as WorkspaceRegistration).id === 'string'
    && typeof (e as WorkspaceRegistration).name === 'string'
    && typeof (e as WorkspaceRegistration).path === 'string');
}

function write(dataRoot: string, docs: WorkspaceRegistration[]): void {
  const file = fileOf(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true }); // meta/ 首写物化
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(docs, null, 2) + '\n', 'utf-8');
  // Windows 瞬时占用（杀软/并发读）会让 rename 抛 EPERM：退避重试走
  // ac-plugin-core/fsx（全仓 rename 的单一收敛点）
  renameWithRetry(tmp, file);
}

export function listWorkspaces(dataRoot: string): WorkspaceRegistration[] {
  return read(dataRoot);
}

/**
 * 宽松读口：登记表条目原样带出——不校验 id / name / path 字段、损坏不留档。
 * 判定者读面（ac-inbound-row history：name 缺省 = id、path 可缺席）与壳侧垫片
 * （ac-shell-rows shims：只取 path 根）都比正典 read 宽（正典过滤无 id / name /
 * path 的条目并留档损坏文件）；字段取舍归调用方，这里只单源「读哪个文件、
 * 坏文件 = 空」。位置兼容窗与正典同（meta/ 缺席回落根级旧位）。
 */
export function readWorkspaceDocs(dataRoot: string): WorkspaceRegistration[] {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(readFileOf(dataRoot), 'utf-8'));
  } catch {
    return []; // 缺席 / 损坏 = 空登记（不留档——留档是写口防线的职责，见 read）
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is WorkspaceRegistration => e !== null && typeof e === 'object' && !Array.isArray(e));
}

export function registerWorkspace(dataRoot: string, wsPath: string, name?: string): WorkspaceRegistration {
  const docs = read(dataRoot);
  const id = 'ws-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const item: WorkspaceRegistration = {
    id,
    name: name?.trim() || path.basename(wsPath) || wsPath,
    path: wsPath,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  docs.push(item);
  write(dataRoot, docs);
  return item;
}

/**
 * 系统工作区登记保障（固定 id，cr-2169）：在场即返回现条目——不覆写运营者改过的
 * name / path；缺席则按给定 id / name / path 登记（目录物化归调用方）。与
 * registerWorkspace（随机 id、用户建区）区分：系统职位的工作区要跨实例可寻址。
 * 写回走宽松读（readWorkspaceDocs）：保障是系统自动触发的，历史条目缺 path / name
 * 也原样保留——不得借正典 read 的过滤丢运营者条目；损坏 / 非数组留档防线与正典同。
 */
export function ensureWorkspace(dataRoot: string, spec: { id: string; name: string; path: string }): WorkspaceRegistration {
  const docs = readWorkspaceDocs(dataRoot);
  const existing = docs.find((w) => w.id === spec.id);
  if (existing !== undefined) return existing;
  const file = readFileOf(dataRoot);
  try {
    if (!Array.isArray(JSON.parse(fs.readFileSync(file, 'utf-8')))) archiveCorrupt(file);
  } catch (err) {
    if (err instanceof SyntaxError) archiveCorrupt(file); // 在场但不可解析；缺席（ENOENT）= 合法空态
  }
  const now = new Date().toISOString();
  const item: WorkspaceRegistration = { ...spec, createdAt: now, updatedAt: now };
  docs.push(item);
  write(dataRoot, docs);
  return item;
}

/** 单元对象守卫（非对象 → 忽略） */
function unitRecordOf(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * 工作区设置层写入：patch.settings[unit] 为对象 = 替换该单元
 *（与 Agent 单元文件同款「单元整体写」语义）；为 null = 删单元。其余键不动。
 */
export function updateWorkspace(
  dataRoot: string,
  id: string,
  patch: { name?: string; path?: string; settings?: Record<string, unknown | null> },
): WorkspaceRegistration | undefined {
  const docs = read(dataRoot);
  const item = docs.find((w) => w.id === id);
  if (item === undefined) return undefined;
  if (patch.name !== undefined) item.name = patch.name;
  if (patch.path !== undefined) item.path = patch.path;
  if (patch.settings !== undefined) {
    const next: Record<string, unknown> = { ...(unitRecordOf(item.settings) ?? {}) };
    for (const [unit, v] of Object.entries(patch.settings)) {
      const obj = unitRecordOf(v);
      if (obj !== undefined) next[unit] = obj;
      else delete next[unit]; // null / 非对象 = 删单元
    }
    if (Object.keys(next).length === 0) delete item.settings; // 全空 = 不留空壳
    else item.settings = next;
  }
  item.updatedAt = new Date().toISOString();
  write(dataRoot, docs);
  return item;
}

export function removeWorkspace(dataRoot: string, id: string): boolean {
  const docs = read(dataRoot);
  const next = docs.filter((w) => w.id !== id);
  if (next.length === docs.length) return false;
  write(dataRoot, next);
  return true;
}

/** 会话挂载工作区 → 登记路径（树基准解析面——未登记 = null） */
export function workspacePathOf(dataRoot: string, wsId: string): string | null {
  return listWorkspaces(dataRoot).find((w) => w.id === wsId)?.path ?? null;
}

/** 工作区登记条目（未登记 = undefined） */
export function workspaceOf(dataRoot: string, wsId: string): WorkspaceRegistration | undefined {
  return listWorkspaces(dataRoot).find((w) => w.id === wsId);
}

/** 会话挂载工作区 → 设置层原值（条目 settings[unit]；未登记 / 无单元 = undefined） */
export function workspaceUnitOf(dataRoot: string, wsId: string, unit: string): unknown {
  return workspaceOf(dataRoot, wsId)?.settings?.[unit];
}

/** 会话挂载工作区 → 设置层整表（条目 settings 本体；未登记 / 无 = undefined） */
export function workspaceSettingsOf(dataRoot: string, wsId: string): Record<string, unknown> | undefined {
  return unitRecordOf(workspaceOf(dataRoot, wsId)?.settings);
}
