// ============================================================
// ac-computer-use/src/host-process.ts —— 子进程宿主客户端基类（请求配对 / 生命周期）
//
// robotjs（fork IPC）与 UIA（PowerShell 行协议）两个宿主共用同一套生命周期
// ——惰性启动、hello 握手（后端不可用 fail-loud）、请求按子进程归属配对
// （旧进程迟到的 exit 不拒新进程的在途请求）、崩溃自愈、dispose 回收。
// 传输差异收敛在 HostTransport：怎么起进程、怎么发一条、收到的每条消息
// 怎么交给基类。
// 协议（与传输无关）：子 → { type:'hello', ok, ... } | { id, ok, result | error, reason? }
// ============================================================
import type { ChildProcess } from 'node:child_process';

/** 传输抽象：起进程 + 发请求；每条入站消息经 onMessage 交基类配对 */
export interface HostTransport {
  /** 起一个宿主进程（已接好 stderr 日志与 exit 事件转发） */
  spawn(onMessage: (msg: HostMessage) => void, onExit: (code: number | null, signal: string | null) => void): ChildProcess;
  /** 发一条请求（失败经回调上报） */
  send(child: ChildProcess, msg: unknown): Promise<void>;
  /** 请求缺省超时（毫秒）——传输自知其宿主耗时量级 */
  defaultTimeoutMs(): number;
  /** 启动握手超时（毫秒） */
  bootTimeoutMs(): number;
}

export interface HostMessage {
  type?: 'hello';
  id?: number;
  ok?: boolean;
  result?: Record<string, unknown>;
  error?: string;
  /** 宿主报错的分类码（执行器让路：corner / input / displaced / …，见 takeover.ts） */
  reason?: string;
  [key: string]: unknown;
}

/** 宿主回的报错：reason 原样透出（index.ts 据此分流——让路要重截图，锁冲突不用） */
export class HostError extends Error {
  reason: string | undefined;
  constructor(message: string, reason?: string) {
    super(message);
    this.reason = reason;
  }
}

interface Pending {
  child: ChildProcess;
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** 握手结果（hello 的非 ok 分支已转 reject；成功时透传 hello 其余字段） */
export interface HostBootInfo {
  [key: string]: unknown;
}

export abstract class HostProcess {
  private child: ChildProcess | null = null;
  private booting: Promise<HostBootInfo> | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private bootInfo: HostBootInfo | null = null;
  protected readonly what: string;
  private readonly transport: HostTransport;

  constructor(what: string, transport: HostTransport) {
    this.what = what;
    this.transport = transport;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  /** 最近一次握手信息（未启动 = null） */
  get info(): HostBootInfo | null {
    return this.bootInfo;
  }

  /** 进程是否活着且已握手 */
  get running(): boolean {
    return this.child !== null && this.bootInfo !== null;
  }

  private rejectPendingOf(child: ChildProcess, err: Error): void {
    for (const [id, p] of this.pending) {
      if (p.child !== child) continue;
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(err);
    }
  }

  /** 发一次请求（自动拉起）；退出 / 超时 / 宿主报错 → reject（message 面向模型可读） */
  async call(params: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> {
    await this.boot();
    const child = this.child;
    if (child === null) throw new Error(this.what + '不可用');
    const limit = timeoutMs ?? this.transport.defaultTimeoutMs();
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(this.what + '调用超时（' + limit + 'ms）：' + String(params.action)));
      }, limit);
      this.pending.set(id, { child, resolve, reject, timer });
      void this.transport.send(child, { id, params }).catch((err: unknown) => {
        const p = this.pending.get(id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new Error(this.what + '发送失败：' + (err instanceof Error ? err.message : String(err))));
      });
    });
  }

  private boot(): Promise<HostBootInfo> {
    if (this.child !== null && this.child.exitCode === null && this.bootInfo !== null) return Promise.resolve(this.bootInfo);
    if (this.booting) return this.booting;
    const promise = new Promise<HostBootInfo>((resolve, reject) => {
      const child = this.transport.spawn((msg) => {
        if (msg.type === 'hello') {
          clearTimeout(bootTimer);
          if (msg.ok) {
            const { type: _t, ok: _o, ...rest } = msg;
            this.bootInfo = rest;
            resolve(rest);
            return;
          }
          // 后端不可用：立即作废该进程（不等 exit——期间到达的调用不能挂到垂死进程上）
          if (this.child === child) this.child = null;
          child.kill();
          reject(new Error(msg.error ?? this.what + '初始化失败'));
          return;
        }
        const p = msg.id === undefined ? undefined : this.pending.get(msg.id);
        if (p === undefined || p.child !== child) return;
        this.pending.delete(msg.id!);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.result ?? {});
        else p.reject(new HostError(msg.error ?? this.what + '报错', msg.reason));
      }, (code, signal) => {
        clearTimeout(bootTimer);
        if (this.child === child) this.child = null;
        this.bootInfo = null;
        const err = new Error(this.what + '进程已退出（code=' + code + (signal ? ' signal=' + signal : '') + '）');
        this.rejectPendingOf(child, err);
        reject(err);
      });
      this.child = child;
      const bootTimer = setTimeout(() => {
        reject(new Error(this.what + '启动超时（' + this.transport.bootTimeoutMs() + 'ms）'));
        void this.dispose();
      }, this.transport.bootTimeoutMs());
    });
    this.booting = promise.finally(() => {
      this.booting = null;
    });
    return this.booting;
  }

  /** 回收子进程（行卸载 / 启动超时）；幂等 */
  async dispose(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.bootInfo = null;
    if (child === null || child.exitCode !== null) return;
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    child.kill();
    await exited;
  }
}
