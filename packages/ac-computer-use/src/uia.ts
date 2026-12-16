// ============================================================
// ac-computer-use/src/uia.ts —— Windows UIA 宿主客户端（PowerShell 行协议传输）
//
// cr-1797 2026-12-17：System.Windows.Automation 住 uia-host.ps1（常驻 PowerShell
// 子进程；Add-Type 一次、后续请求毫秒级）。宿主与 robotjs 子进程分属两个进程
// ——托管 UIA 与原生输入互不拖累。仅 win32 可用：非 win32 首次调用即 reject
// （可读文案），不拉进程。
// 行协议：父 → stdin 每行 { id, action, …params }（扁平）；子 → stdout 每行
// hello | { id, ok, … }
// ============================================================
import { spawn, type ChildProcess } from 'node:child_process';
import * as readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { HostProcess, type HostMessage, type HostTransport } from './host-process.ts';

export interface UiaLogger {
  warn(msg: string): void;
}

export interface UiaClientOptions {
  /** 宿主脚本路径（测试注入假宿主 .mjs）；缺省同目录 uia-host.ps1 */
  hostScript?: string;
  /** 单次调用超时毫秒（缺省 30000；read 大窗口可达数秒） */
  callTimeoutMs?: number;
  /** 启动握手超时毫秒（缺省 20000——pwsh 冷启 + Add-Type 约 1s） */
  bootTimeoutMs?: number;
  /** 平台覆盖（测试注入；缺省 process.platform） */
  platform?: string;
  /** 解释器覆盖（缺省 .ps1 → pwsh，其余 → process.execPath） */
  shell?: string;
  logger?: UiaLogger;
}

export const UIA_UNSUPPORTED = 'Windows 无障碍接口（UIA）仅 win32 可用——当前平台请用 screenshot / 鼠标键盘动作';

class LineTransport implements HostTransport {
  private readonly options: UiaClientOptions;
  private readonly logger: UiaLogger | undefined;

  constructor(options: UiaClientOptions) {
    this.options = options;
    this.logger = options.logger;
  }

  spawn(onMessage: (msg: HostMessage) => void, onExit: (code: number | null, signal: string | null) => void): ChildProcess {
    const script = this.options.hostScript ?? fileURLToPath(new URL('./uia-host.ps1', import.meta.url));
    // 按扩展名选解释器：.ps1 → pwsh；其余（测试注入的 .mjs 假宿主）→ node
    const isPs1 = /\.ps1$/i.test(script);
    const [bin, args] = isPs1
      ? [this.options.shell ?? 'pwsh', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]]
      : [this.options.shell ?? process.execPath, [script]];
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1' },
    });
    readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      const s = line.trim();
      if (!s.startsWith('{')) return; // 杂音行（profile 回显等）忽略
      try {
        onMessage(JSON.parse(s) as HostMessage);
      } catch {
        this.logger?.warn('[computer uia] 非 JSON 行：' + s.slice(0, 200));
      }
    });
    let stderrBuf = '';
    child.stderr.on('data', (d: Buffer) => {
      stderrBuf += String(d);
      // 攒到换行再记（PowerShell 错误多行）
      const idx = stderrBuf.lastIndexOf('\n');
      if (idx >= 0) {
        this.logger?.warn('[computer uia] ' + stderrBuf.slice(0, idx).trim().slice(0, 500));
        stderrBuf = stderrBuf.slice(idx + 1);
      }
    });
    child.on('exit', onExit);
    return child;
  }

  /** 行协议是扁平的：{ id, params: { action, … } } → { id, action, … }（uia-host.ps1 直读顶层字段） */
  send(child: ChildProcess, msg: unknown): Promise<void> {
    const { id, params } = msg as { id: number; params?: Record<string, unknown> };
    const flat: Record<string, unknown> = { id };
    for (const [k, v] of Object.entries(params ?? {})) if (k !== 'id') flat[k] = v; // params 不得覆盖请求 id
    return new Promise<void>((resolve, reject) => {
      child.stdin!.write(JSON.stringify(flat) + '\n', (err) => (err ? reject(err) : resolve()));
    });
  }

  defaultTimeoutMs(): number {
    return this.options.callTimeoutMs ?? 30_000;
  }

  bootTimeoutMs(): number {
    return this.options.bootTimeoutMs ?? 20_000;
  }
}

export class UiaClient extends HostProcess {
  private readonly platform: string;

  constructor(options: UiaClientOptions = {}) {
    super('无障碍宿主', new LineTransport(options));
    this.platform = options.platform ?? process.platform;
  }

  /** 平台门控：非 win32 任何调用直接可读失败，不拉进程 */
  get supported(): boolean {
    return this.platform === 'win32';
  }

  override async call(params: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> {
    if (!this.supported) throw new Error(UIA_UNSUPPORTED);
    return super.call(params, timeoutMs);
  }
}
