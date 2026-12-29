// ============================================================
// ac-computer-use/src/executor.ts —— robotjs 执行器（fork IPC 传输）
//
// @jitsi/robotjs 原生模块住 host.ts（子进程）——原生崩溃不伤壳、同步阻塞
// 不卡壳事件循环，单测与壳本体零原生加载。生命周期（惰性启动 / 握手 / 配对 /
// 自愈 / 回收）在 HostProcess 基类（host-process.ts，与 UIA 宿主共用），
// 本文件只剩 fork + IPC 传输。
// ============================================================
import { fork, type ChildProcess, type ForkOptions, type Serializable } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HostProcess, type HostMessage, type HostTransport } from './host-process.ts';

export interface ExecutorLogger {
  warn(msg: string): void;
}

export interface RobotExecutorOptions {
  /** 宿主脚本路径（测试注入假宿主）；缺省同目录 host.ts */
  hostScript?: string;
  /** 子进程 cwd（缺省 = 宿主脚本所在目录，@jitsi/robotjs 按包解析） */
  cwd?: string;
  /** 单次调用超时毫秒（缺省 30000；wait / hold_key 自带上限，远低于此） */
  callTimeoutMs?: number;
  /** 启动握手超时毫秒（缺省 15000） */
  bootTimeoutMs?: number;
  logger?: ExecutorLogger;
}

/** fork 选项面：@types/node 的 ForkOptions 漏了 windowsHide（fork 原样透传 spawn，运行时生效） */
type ForkSpawnOptions = ForkOptions & { windowsHide: boolean };

class ForkTransport implements HostTransport {
  private readonly options: RobotExecutorOptions;
  private readonly logger: ExecutorLogger | undefined;

  constructor(options: RobotExecutorOptions) {
    this.options = options;
    this.logger = options.logger;
  }

  spawn(onMessage: (msg: HostMessage) => void, onExit: (code: number | null, signal: string | null) => void): ChildProcess {
    const script = this.options.hostScript ?? fileURLToPath(new URL('./host.ts', import.meta.url));
    const opts: ForkSpawnOptions = {
      execArgv: ['--experimental-strip-types'],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      cwd: this.options.cwd ?? fileURLToPath(new URL('.', import.meta.url)),
      // cr-2185：壳由宿主 detached 拉起（DETACHED_PROCESS，无控制台），这个控制台
      // 子进程不给 CREATE_NO_WINDOW 就被 Windows 新建一个可见控制台窗口（每次拉起弹一次）
      windowsHide: true,
    };
    const child = fork(script, [], opts);
    child.stderr?.on('data', (d: Buffer) => this.logger?.warn('[computer executor] ' + String(d).trim()));
    child.on('message', (msg: HostMessage) => onMessage(msg));
    child.on('exit', onExit);
    return child;
  }

  send(child: ChildProcess, msg: unknown): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      child.send(msg as Serializable, (err) => (err ? reject(err) : resolve()));
    });
  }

  defaultTimeoutMs(): number {
    return this.options.callTimeoutMs ?? 30_000;
  }

  bootTimeoutMs(): number {
    return this.options.bootTimeoutMs ?? 15_000;
  }
}

export class RobotExecutor extends HostProcess {
  constructor(options: RobotExecutorOptions = {}) {
    super('执行器', new ForkTransport(options));
  }
}
