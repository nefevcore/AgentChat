// ============================================================
// ac-remote-link/src/audit.ts —— 远程设备审计日志（S1 / cr-2150）
//
// 最小可观测面：设备生命周期（paired/revoked/online/offline）与每次远程
// RPC 的方法类别/结果/字节大小/耗时落盘到 meta/remote/audit.jsonl。
// 纪律：**只记元数据不记内容与密钥**——不写 params、不写返回值、不写错误
// 正文（只记 ok + error 标志），设备身份只落 deviceId/fingerprint 短形。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

export type RemoteAuditCategory = 'lifecycle' | 'rpc' | 'http';

export interface RemoteAuditEntry {
  /** epoch ms */
  ts: number;
  deviceId: string;
  category: RemoteAuditCategory;
  /** 动作（方法名 / paired / revoked / online / offline） */
  action: string;
  ok: boolean;
  /** 应答字节数（摘要量，不含内容） */
  bytes?: number;
  /** 耗时 ms（RPC） */
  ms?: number;
  /** 失败/离线原因类别（短词，不记正文） */
  reason?: string;
}

/** 30 天不活跃复审阈值（M4 提醒，cr-2156） */
export const INACTIVE_DEVICE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 设备是否超过 days 天未活跃（无 lastSeenAt 回落 pairedAt；都缺 = 视为不活跃） */
export function isInactiveDevice(
  device: { lastSeenAt?: number; pairedAt?: number },
  now: number = Date.now(),
  days: number = INACTIVE_DEVICE_DAYS,
): boolean {
  const last = device.lastSeenAt ?? device.pairedAt ?? 0;
  if (last <= 0) return true;
  return now - last > days * DAY_MS;
}

export function remoteAuditFile(root: string): string {
  return path.join(root, 'meta', 'remote', 'audit.jsonl');
}

/** RPC 方法 → 类别（http/* 走 HTTP 桥，其余为业务 RPC） */
export function auditCategoryOf(method: string): 'rpc' | 'http' {
  return method.startsWith('http/') ? 'http' : 'rpc';
}

/** 追加一行审计（失败静默——审计是增益面，不阻断转发主链路） */
export function appendAudit(root: string, entry: RemoteAuditEntry): void {
  try {
    const file = remoteAuditFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n');
  } catch { /* 审计写失败不炸请求 */ }
}

/** 读审计（诊断/测试用；畸形行跳过） */
export function readAudit(root: string, limit = 200): RemoteAuditEntry[] {
  const file = remoteAuditFile(root);
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '');
  const out: RemoteAuditEntry[] = [];
  for (const line of lines.slice(-limit)) {
    try {
      out.push(JSON.parse(line) as RemoteAuditEntry);
    } catch { /* 跳过坏行 */ }
  }
  return out;
}
