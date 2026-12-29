// ============================================================
// ac-computer-use/src/desktop-lock.ts —— 桌面租约锁（纯 Node：独占建文件 + pid 活性 + 租约）
//
// cr-2187：多个 Agent 各有执行器，SendInput 共享同一条系统输入队列——同时注入会
// 串字 / 互抢光标。Claude Code 用会话级互斥（「releases it when the session exits」）；
// 我方壳长命，改为租约：输入动作取锁、每次输入动作续租，LEASE_MS 无动作即视为放弃
// （残留文件由 pid 活性 + 租约龄双重判旧）。锁文件住 os.tmpdir()（按用户会话隔离——
// 桌面也是按会话隔离的）。只拦并发注入，不拦读类动作。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

export const LOCK_LEASE_MS = 60_000;

export interface LockRecord {
  pid: number;
  holder: string;
  at: number;
}

export type LockStatus = { ok: true } | { ok: false; record: Partial<LockRecord>; ageMs: number };

export interface DesktopLockOptions {
  leaseMs?: number;
  now?: () => number;
  pidAlive?: (pid: number) => boolean;
}

/** pid 活性探测：kill(pid, 0) 不杀进程只探存在；EPERM = 存在但无权限（仍算活） */
export function defaultPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class DesktopLock {
  private readonly file: string;
  private readonly leaseMs: number;
  private readonly now: () => number;
  private readonly pidAlive: (pid: number) => boolean;
  private mine = false;

  constructor(file: string, options: DesktopLockOptions = {}) {
    this.file = file;
    this.leaseMs = options.leaseMs ?? LOCK_LEASE_MS;
    this.now = options.now ?? Date.now;
    this.pidAlive = options.pidAlive ?? defaultPidAlive;
  }

  /** 取锁（已持有即续租）；被占 → ok:false 带持有者记录与活跃龄 */
  acquire(holder: string): LockStatus {
    if (this.mine) {
      this.touch();
      return { ok: true };
    }
    const now = this.now();
    if (this.stale(now)) {
      try {
        fs.rmSync(this.file, { force: true });
      } catch {
        // 删不掉（被占 / 权限）：按被占处理
      }
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const fd = fs.openSync(this.file, 'wx');
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, holder, at: now } satisfies LockRecord));
      } finally {
        fs.closeSync(fd);
      }
      this.mine = true;
      return { ok: true };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const { record, ageMs } = this.describe(now);
      return { ok: false, record, ageMs };
    }
  }

  /** 续租（仅持有者）；文件已被他人接管 → false（调用方下次 acquire） */
  touch(): boolean {
    if (!this.mine) return false;
    const record = this.read();
    if (record.pid !== process.pid) {
      this.mine = false;
      return false;
    }
    // 临时文件 + rename 原子替换：读方不会读到半截 JSON
    const tmp = this.file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, holder: record.holder ?? '', at: this.now() } satisfies LockRecord));
      fs.renameSync(tmp, this.file);
      return true;
    } catch {
      return false;
    }
  }

  release(): void {
    if (!this.mine) return;
    this.mine = false;
    try {
      if (this.read().pid === process.pid) fs.rmSync(this.file, { force: true });
    } catch {
      // 残留由租约 / pid 活性判旧
    }
  }

  private read(): Partial<LockRecord> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<LockRecord>;
    } catch {
      return {};
    }
  }

  private describe(now: number): { record: Partial<LockRecord>; ageMs: number } {
    const record = this.read();
    let ageMs = now - (record.at ?? NaN);
    if (!Number.isFinite(ageMs) || ageMs < 0) {
      try {
        ageMs = now - fs.statSync(this.file).mtimeMs;
      } catch {
        ageMs = 0;
      }
    }
    return { record, ageMs: Math.max(0, Math.round(ageMs)) };
  }

  /** 判旧：持有者进程已死，或租约逾龄（记录缺失 / 损坏按 mtime 龄算） */
  private stale(now: number): boolean {
    if (!fs.existsSync(this.file)) return false;
    const { record, ageMs } = this.describe(now);
    if (record.pid !== undefined && !this.pidAlive(record.pid)) return true;
    return ageMs > this.leaseMs;
  }
}
