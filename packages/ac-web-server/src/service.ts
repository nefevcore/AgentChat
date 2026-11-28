// ============================================================
// ac-web-server/src/service.ts —— Web 传输服务（ctx.webServer）
//
// src WebUIServer + HttpRouteRegistry + WSHandler 传输半边的 preview
// 形态（地图 §3.3 / ADR-6：宿主中间层删除——本服务不 import 任何业务
// 服务，业务面由各域行注册）：
//   · HTTP：路由注册中心（method+pattern 注册、`:param`/尾 `*` 捕获、
//     注册即归属 fiber.effect、同 method+pattern 重注册抛错）
//   · 静态：staticDir 可选（安全路径解析 + SPA fallback）
//   · 信任边界（A1 加固）：缺省只绑 127.0.0.1；HTTP 与 WS upgrade 双面
//     校验 Origin（浏览器跨站/DNS rebinding——WS 不受 CORS 约束）+ Host
//     （回环绑定态）；非回环一律 403，allowedOrigins/allowedHosts 显式放行
//   · WS：广播/定向帧、30s 心跳（2 拍无 pong terminate）、
//     rpc/call 显式分发表、requestId 幂等去重（deduped ack——src
//     #53/#91 重连 flush 重复持久化事故的教训原样继承，窗口 30s）
//   · ack：deduped（传输层内置判定）+ busy/parked（投递方经 ack() 上报）
// ============================================================
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, resolve, extname } from 'node:path';
import { gzip, brotliCompress, constants as zlibConstants } from 'node:zlib';
import { promisify } from 'node:util';
import { WebSocketServer, type WebSocket } from 'ws';
import { Service, type Context } from '@agentchat/cordis';
import {
  buildFrame,
  parseFrame,
  parseRpcCall,
  RPC_CALL,
  RPC_RESULT,
  WS_ACK,
  WS_READY,
  type WsAckKind,
  type WsAckPayload,
} from 'ac-ws-protocol';
import type {
  ConnectionInfo,
  HttpMethod,
  RouteCall,
  RouteHandler,
  RpcHandler,
} from './contract.ts';

export interface WebServerRowOptions {
  /** 监听端口（缺省 3830；0 = 随机，测试用） */
  port?: number;
  /**
   * 监听地址（缺省 '127.0.0.1'——只回环，LAN 不可达；A1 加固：
   * '::' 双栈全网卡曾是缺省，LAN 内任意主机直连即全权）。
   * 显式绑非回环地址 = 管理员主动暴露到网络。
   */
  host?: string;
  /**
   * 额外放行的 Origin 清单（精确串，含协议与端口，如
   * 'https://chat.example.com'）。缺省策略：无 Origin 头（非浏览器
   * 客户端）放行；回环 Origin（localhost/127.x/[::1]，任意端口）放行；
   * 其余一律 403（浏览器跨站页面对本机的 WS/HTTP 探测，含 DNS
   * rebinding——WS 不受 CORS 约束，必须传输层自查）。
   */
  allowedOrigins?: string[];
  /**
   * 额外放行的 Host 主机名清单（如 'agentchat.lan'）。绑定回环地址时
   * Host 主机名必须为回环名或在本清单内（DNS rebinding 的纵深防御：
   * 恶意域解析到 127.0.0.1 时 Host 会是恶意域名）。显式绑定非回环
   * 地址时 Host 校验关闭（管理员已主动暴露）。
   */
  allowedHosts?: string[];
  /** 静态文件目录（前端构建产物；存在即托管 + SPA fallback，缺省不托管） */
  staticDir?: string;
  /** requestId 幂等去重窗口 ms（缺省 30000；0 = 关闭） */
  dedupMs?: number;
  /** WS 心跳间隔 ms（缺省 30000；0 = 关闭） */
  heartbeatMs?: number;
  /** JSON 请求体上限字节（缺省 10 MiB） */
  maxBodyBytes?: number;
  /** 宿主代数（cr-948）：WS_READY epoch 字段源——恒定标识宿主进程代。
   *  宿主 boot 注入 host-facts bootAt 单源；缺省 = 服务构造时刻。 */
  epoch?: string;
  /**
   * 监听失败 fail-fast 档（cr-619，缺省 false = 主线既有降级继续）。宿主 boot
   * 形态传 true：端口 = 产品身份，EADDRINUSE 即reject——降级继续会产生无头
   * 第二宿主与真宿主共存（不同数据根时管道防线不撞，端口是唯一冲突点）。
   */
  strict?: boolean;
}

interface CompiledRoute {
  method: HttpMethod;
  pattern: string;
  /** 静态段（'/' 分割；':x' 为参数段；尾部 '*' 捕获剩余路径） */
  segments: string[];
  handler: RouteHandler;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

// ── 静态资源压缩（br/gzip 协商 + 结果缓存）──
// 背景（前端性能分析 2026-01-00）：serveStatic 此前 readFile → end 裸传原始
// 字节，1.57MB 的 markdown chunk（gzip 519KB）全量过线。Node http 不会
// 自动压缩，传输层必须自己做——这是首屏最大的单项浪费。
const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

/** 可压缩扩展名（文本类；字体/图片已高熵，压缩无益反耗 CPU） */
const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.map', '.txt', '.md']);
/** 低于此体积不压缩（头开销 + CPU 不值） */
const MIN_COMPRESS_BYTES = 1024;
/**
 * 压缩结果缓存条目上限。稳态工作集 = dist 静态面 + /ui-plugin/ 通道面
 * （cr-843 实测 131 + 135 文件，可压缩大件 ~100）——上限须覆盖，否则逐次
 * 整体清空 → 下一阵请求全量重压缩（texmath 649KB 单件 br q5 ~250ms，
 * 秒级抖动的结构性来源）。超限逐最旧（Map 插入序 = LRU）。
 */
const COMPRESS_CACHE_MAX = 256;
/** brotli 质量：assets 为一次性压缩（结果缓存复用），5 是速度/比率折中 */
const BROTLI_QUALITY = 5;

interface CompressedEntry {
  mtimeMs: number;
  size: number;
  gzip?: Buffer;
  br?: Buffer;
}

const compressCache = new Map<string, CompressedEntry>();

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function isLoopbackHostname(hostname: string): boolean {
  if (LOOPBACK_HOSTNAMES.has(hostname)) return true;
  // 127.0.0.0/8 整段都是回环（127.1、127.0.0.2 等浏览器可造的变体）
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
}

/** 'http://localhost:5173' → 'localhost'（非 URL 形态原样返回） */
function originHostname(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return origin;
  }
}

export class WebServerService extends Service {
  private readonly options: Required<Pick<WebServerRowOptions, 'port' | 'host' | 'dedupMs' | 'heartbeatMs' | 'maxBodyBytes'>> & Pick<WebServerRowOptions, 'strict'>;
  private readonly staticDir: string | undefined;
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly allowedHosts: ReadonlySet<string>;
  /** Host 校验开关：绑定回环地址时开启（DNS rebinding 纵深防御） */
  private readonly strictHost: boolean;
  private readonly server: Server;
  private readonly wss: WebSocketServer;
  private readonly routes: CompiledRoute[] = [];
  private readonly rpcTable = new Map<string, RpcHandler>();
  private readonly connections = new Map<string, { ws: WebSocket; info: ConnectionInfo; alive: boolean }>();
  /** requestId 幂等缓存：`${method}|${requestId}` → 最近处理时刻 */
  private readonly recentCalls = new Map<string, number>();
  private connSeq = 0;
  /** 宿主代数（cr-948）：WS_READY epoch——进程生命周期内恒定 */
  private readonly epoch: string;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly listening: Promise<number>;
  private stopped = false;

  constructor(ctx: Context, options: WebServerRowOptions = {}) {
    super(ctx, 'webServer');
    this.options = {
      port: options.port ?? 3830,
      host: options.host ?? '127.0.0.1',
      dedupMs: options.dedupMs ?? 30_000,
      heartbeatMs: options.heartbeatMs ?? 30_000,
      maxBodyBytes: options.maxBodyBytes ?? 10 * 1024 * 1024,
      ...(options.strict === true ? { strict: true } : {}),
    };
    this.staticDir = options.staticDir;
    this.epoch = options.epoch ?? new Date().toISOString();
    this.allowedOrigins = new Set(options.allowedOrigins ?? []);
    this.allowedHosts = new Set(options.allowedHosts ?? []);
    this.strictHost = isLoopbackHostname(this.options.host) || this.options.host === '::';

    this.server = createServer((req, res) => void this.handleHttp(req, res));
    // noServer 形态：upgrade 请求先过 Origin/Host 校验再手动 handleUpgrade
    // ——拒绝发生在握手完成之前（A1：恶意网页 ws://127.0.0.1:3830 连入）
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      const denied = this.checkRequestOrigin(req);
      if (denied) {
        this.ctx.logger.warn(`[webServer] 拒绝 WS 升级（${denied}）: ${req.headers.origin ?? '(无 Origin)'} ${req.url ?? ''}`);
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
    });
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));
    // ws 库把 http server 的 'error' 转发给 wss.emit('error')——EventEmitter
    // 无 listener 的 'error' 会直接 throw（uncaught）。常驻 sink 接住：
    // 监听失败（EADDRINUSE 等）在这里降级为日志，不炸进程
    this.wss.on('error', (err) => {
      this.ctx.logger.warn(`[webServer] 传输层错误（降级继续）: ${err.message}`);
    });

    // 传输基座探活（cr-948）：前端断连后重连快路探测点——服务构造期
    // 即在路由表（宿主 web-api 行的 /api/healthz 带数据根计数，装配后段
    // 才注册；boot 窗口只有本端点在听）。
    this.route('GET', '/healthz', async (call) => {
      call.res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      call.res.end(JSON.stringify({ ok: true, epoch: this.epoch }));
    });
    this.listening = new Promise<number>((resolve, reject) => {
      const onListenError = (err: Error) => {
        if (this.options.strict === true) {
          this.server.off('error', onListenError);
          reject(err); // fail-fast 档（cr-619）：端口 = 宿主身份，被占即拒启
          return;
        }
        this.ctx.logger.warn(
          `[webServer] 监听失败（${err.message}）——传输面降级：路由/RPC 注册继续可用，但无外部访问口`,
        );
        // cr-1383 修：配置端口 0（系统分配）时降级**不可能**有可用口——resolve 0
        // 会让调用方拿着 0 去 fetch（TypeError: bad port）。显式 -1 表达「无口」，
        // 消费方据此跳过外部访问（测试侧用 > 0 判定）。
        resolve(this.options.port > 0 ? this.options.port : -1);
      };
      const onListening = () => {
        this.server.off('error', onListenError);
        const addr = this.server.address();
        const port = typeof addr === 'object' && addr ? addr.port : this.options.port;
        // M18 调试可见性：启动即打印实际监听口（port=0 随机口时尤其重要）
        this.ctx.logger.info(
          `[webServer] 已监听 http://%C:%C（WS/HTTP/RPC 同口；静态目录 %C）`,
          this.options.host,
          String(port),
          this.staticDir ?? '(无)',
        );
        resolve(port);
      };
      this.server.once('error', onListenError);
      this.server.listen(this.options.port, this.options.host, onListening);
    });

    this.startHeartbeat();

    // 注册即归属：行摘除/进程收尾 → 停 server 断连接（dispose 兜底，可显式 stop）；
    // 清理返回 Promise——fiber dispose 等待端口真正释放（连续 boot 不撞口）
    this.ctx.fiber.effect(
      () => () => this.stop(),
      'webServer.stop',
    );
  }

  /** 实际监听端口（port 0 时测试需要）。
   *  监听失败且配置端口 > 0 → 返回配置端口（降级语义：路由/RPC 仍可用，
   *  只是外部不可达）；配置端口为 0（系统分配）时**返回 -1**——无口不可能
   *  有值，调用方据此跳过网络访问（cr-1383：此前 resolve 0 会让 fetch 报
   *  TypeError: bad port）。 */
  async ready(): Promise<number> {
    return this.listening;
  }

  // ============================================================
  // HTTP 路由注册中心
  // ============================================================

  /**
   * 注册 HTTP 路由。pattern 支持 `:name` 参数段与尾 `*` 通配
   * （如 `/ui-plugin/*`）；同 method+pattern 重复注册抛错。
   * @returns disposer（随注册方 fiber 卸载自动执行）
   */
  route(method: HttpMethod, pattern: string, handler: RouteHandler) {
    if (!pattern.startsWith('/')) throw new Error(`路由 pattern 须以 / 开头: ${pattern}`);
    if (this.routes.some((r) => r.method === method && r.pattern === pattern)) {
      throw new Error(`路由 "${method} ${pattern}" 已注册`);
    }
    const segments = pattern.slice(1).split('/');
    return this.ctx.fiber.effect(() => {
      this.routes.push({ method, pattern, segments, handler });
      return () => {
        const idx = this.routes.findIndex((r) => r.method === method && r.pattern === pattern);
        if (idx >= 0) this.routes.splice(idx, 1);
      };
    }, `webServer.route(${method} ${pattern})`);
  }

  private matchRoute(method: string, path: string): { route: CompiledRoute; params: Record<string, string> } | undefined {
    const parts = path.slice(1).split('/');
    let fallback: { route: CompiledRoute; params: Record<string, string> } | undefined;
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const params: Record<string, string> = {};
      let ok = true;
      const dynamic = route.segments[route.segments.length - 1] === '*';
      if (!dynamic && route.segments.length !== parts.length) continue;
      if (dynamic && parts.length < route.segments.length - 1) continue;
      for (let i = 0; i < route.segments.length; i++) {
        const seg = route.segments[i];
        if (seg === '*') {
          params['*'] = parts.slice(i).join('/');
          break;
        }
        if (seg.startsWith(':')) {
          params[seg.slice(1)] = decodeURIComponent(parts[i]);
          continue;
        }
        if (seg !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const hit = { route, params };
      if (!dynamic) return hit; // 精确匹配优先于通配
      fallback ??= hit;
    }
    return fallback;
  }

  // ============================================================
  // 信任边界校验（A1）：Origin（浏览器跨站）+ Host（DNS rebinding）
  // ============================================================

  /**
   * 请求信任边界校验。通过返回 undefined；拒绝返回原因文本。
   * 缺省策略 fail-closed：非回环 Origin / 非回环 Host（绑定回环时）
   * 一律拒绝，除非显式出现在 allowedOrigins / allowedHosts。
   */
  private checkRequestOrigin(req: IncomingMessage): string | undefined {
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (typeof origin !== 'string') return 'Origin 头格式非法';
      if (!this.allowedOrigins.has(origin) && !isLoopbackHostname(originHostname(origin))) {
        return `Origin 不在白名单（${origin}；如需放行在行配置 allowedOrigins 添加）`;
      }
    }
    if (this.strictHost) {
      const host = req.headers.host;
      if (typeof host !== 'string' || !host) return '缺少 Host 头';
      const hostname = host.replace(/:\d+$/, '').toLowerCase();
      if (!this.allowedHosts.has(hostname) && !isLoopbackHostname(hostname)) {
        return `Host 不在白名单（${host}；如需放行在行配置 allowedHosts 添加）`;
      }
    }
    return undefined;
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const denied = this.checkRequestOrigin(req);
      if (denied) {
        this.ctx.logger.warn(`[webServer] 拒绝请求（${denied}）: ${req.method} ${req.url ?? ''}`);
        this.replyJson(res, 403, { error: denied });
        return;
      }
      // 跨源放行回显（webui-standalone-protocol §3.3，cr-917）：白名单命中的
      // 跨源请求（独立部署 webui 的 fetch 面）补 CORS 应答头；预检直答 204。
      // 回环 Origin（同源/本机联调）无需 CORS——现状零变化。
      const origin = req.headers.origin;
      if (typeof origin === 'string' && !isLoopbackHostname(originHostname(origin))) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
        if (req.method === 'OPTIONS' && req.headers['access-control-request-method'] !== undefined) {
          res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE');
          res.setHeader('Vary', 'Origin');
          res.writeHead(204);
          res.end();
          return;
        }
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      const hit = this.matchRoute(req.method ?? 'GET', path);
      if (hit) {
        const body = await this.readBody(req, res);
        if (res.writableEnded) return; // 读体失败已应答
        const call: RouteCall = {
          method: (req.method ?? 'GET') as HttpMethod,
          path,
          query: url.searchParams,
          params: hit.params,
          body,
          req,
          res,
        };
        await hit.route.handler(call);
        return;
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && this.staticDir) {
        await this.serveStatic(path, res, req.method === 'HEAD', req.headers['accept-encoding'] ?? '');
        return;
      }
      this.replyJson(res, 404, { error: `no route: ${req.method} ${path}` });
    } catch (err) {
      this.ctx.logger.warn(`[webServer] 请求处理异常 ${req.method} ${req.url}: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.writableEnded) this.replyJson(res, 500, { error: 'internal error' });
    }
  }

  private async readBody(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    if (req.method === 'GET' || req.method === 'HEAD') return undefined;
    const type = req.headers['content-type'] ?? '';
    if (type.includes('multipart/form-data')) {
      return this.readMultipart(req, res, type);
    }
    if (!type.includes('application/json')) return undefined;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > this.options.maxBodyBytes) {
        this.replyJson(res, 413, { error: 'body too large' });
        return undefined;
      }
      chunks.push(chunk as Buffer);
    }
    if (chunks.length === 0) return undefined;
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    } catch {
      this.replyJson(res, 400, { error: 'invalid JSON body' });
      return undefined;
    }
  }

  /**
   * multipart/form-data 解析（M17-E 上传面；最小实现：boundary 分割 +
   * Content-Disposition name/filename）。字段 → fields，文件 → files
   * （Buffer 二进制安全）。解析失败返回 undefined（413/400 已应答）。
   */
  private async readMultipart(
    req: IncomingMessage,
    res: ServerResponse,
    contentType: string,
  ): Promise<unknown> {
    const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
    const boundary = match?.[1] ?? match?.[2];
    if (!boundary) {
      this.replyJson(res, 400, { error: 'multipart boundary 缺失' });
      return undefined;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > this.options.maxBodyBytes) {
        this.replyJson(res, 413, { error: 'body too large' });
        return undefined;
      }
      chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks);
    const parts = this.splitMultipart(raw, `--${boundary}`);
    const fields: Record<string, string> = {};
    const files: Record<string, { filename: string; contentType: string; data: Buffer }> = {};
    for (const part of parts) {
      const sep = part.indexOf('\r\n\r\n');
      const headerText = sep >= 0 ? part.subarray(0, sep).toString('utf-8') : '';
      let body = sep >= 0 ? part.subarray(sep + 4) : Buffer.alloc(0);
      // 去尾部 \r\n（boundary 后内容以 CRLF 收尾）
      if (body.length >= 2 && body[body.length - 2] === 0x0d && body[body.length - 1] === 0x0a) {
        body = body.subarray(0, body.length - 2);
      }
      const nameMatch = /name="([^"]*)"/.exec(headerText);
      const name = nameMatch?.[1];
      if (!name) continue;
      const fileMatch = /filename="([^"]*)"/.exec(headerText);
      if (fileMatch) {
        const ctMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);
        files[name] = {
          filename: fileMatch[1],
          contentType: ctMatch?.[1]?.trim() ?? 'application/octet-stream',
          data: body,
        };
      } else {
        fields[name] = body.toString('utf-8');
      }
    }
    return { fields, files };
  }

  /** 按 boundary 分割（首尾哨兵段丢弃；边界前后各带 CRLF） */
  private splitMultipart(raw: Buffer, boundary: string): Buffer[] {
    const parts: Buffer[] = [];
    let cursor = 0;
    for (;;) {
      const idx = raw.indexOf(boundary, cursor);
      if (idx < 0) break;
      if (idx > cursor) parts.push(raw.subarray(cursor, idx));
      // 越过 boundary 行（boundary + CRLF；"--" 结尾 = 终止）
      let end = idx + boundary.length;
      if (raw[end] === 0x2d && raw[end + 1] === 0x2d) return parts; // '--'
      if (raw[end] === 0x0d && raw[end + 1] === 0x0a) end += 2;
      cursor = end;
    }
    return parts;
  }

  /**
   * Accept-Encoding 协商 + 压缩（结果按 mtime/size 缓存复用）。
   * 返回原始字节（类型不可压缩 / 客户端不支持 / 压缩失败）或压缩后字节。
   * 异步 zlib：压缩不阻塞事件循环（首个请求付一次代价，其后命中缓存）。
   */
  private async negotiateEncoding(
    full: string,
    data: Buffer,
    mtimeMs: number,
    acceptEncoding: string,
  ): Promise<{ body: Buffer; encoding: string | null }> {
    if (!COMPRESSIBLE_EXTS.has(extname(full)) || data.length < MIN_COMPRESS_BYTES) {
      return { body: data, encoding: null };
    }
    const ae = acceptEncoding.toLowerCase();
    const wantBr = /\bbr\b/.test(ae);
    const wantGzip = /\bgzip\b/.test(ae);
    if (!wantBr && !wantGzip) return { body: data, encoding: null };

    let entry = compressCache.get(full);
    if (!entry || entry.mtimeMs !== mtimeMs || entry.size !== data.length) {
      // 文件变更（dev 重建 / dist 覆盖）→ 旧压缩结果失效
      if (compressCache.size >= COMPRESS_CACHE_MAX) {
        const oldest = compressCache.keys().next().value;
        if (oldest !== undefined) compressCache.delete(oldest);
      }
      entry = { mtimeMs, size: data.length };
      compressCache.set(full, entry);
    } else {
      // 命中即新鲜：重排到 LRU 尾（Map 插入序）
      compressCache.delete(full);
      compressCache.set(full, entry);
    }
    try {
      if (wantBr) {
        if (!entry.br) {
          entry.br = await brotliAsync(data, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
          });
        }
        return { body: entry.br, encoding: 'br' };
      }
      if (!entry.gzip) entry.gzip = await gzipAsync(data, { level: 6 });
      return { body: entry.gzip, encoding: 'gzip' };
    } catch {
      return { body: data, encoding: null }; // 压缩失败不阻断请求：按原始字节下行
    }
  }

  private async serveStatic(path: string, res: ServerResponse, head = false, acceptEncoding = ''): Promise<void> {
    const root = resolve(this.staticDir!);
    const rel = decodeURIComponent(path).replace(/^\/+/, '');
    let full = normalize(join(root, rel));
    if (!full.startsWith(root)) {
      this.replyJson(res, 403, { error: 'forbidden' });
      return;
    }
    // 缓存策略（2026-08-30 事故：无任何缓存头 → 浏览器启发式缓存旧
    // index.html → dist 重建后浏览器永远跑旧 bundle，前端修复"不生效"）：
    //   · assets/* = 构建产物内容哈希文件名（vite）→ immutable 长缓存
    //   · 其余（index.html / SPA fallback / 杂项静态）= no-cache 每次协商
    const cacheControl = rel.startsWith('assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    // 目录索引展开（/ → /index.html）；缺席返回 false 走降级分支
    let s = await stat(full).catch(() => undefined);
    if (s?.isDirectory()) full = join(full, 'index.html');
    if (await this.serveFileRoute(res, full, { acceptEncoding, cacheControl, head })) return;
    // API 路径不落 SPA fallback（2026-08-30：级联降级期 /api/* 路由不在，
    // 回退 index.html → 客户端 JSON 解析报 "Unexpected token '<'"——
    // API 调用方应得 JSON 404）
    if (rel === 'api' || rel.startsWith('api/')) {
      this.replyJson(res, 404, { error: `no api route: ${path}` });
      return;
    }
    // assets/* 同理不落 fallback（cr-189：dist 重建后旧页面懒加载旧 hash
    // chunk，fallback 回 200 text/html 会被当 JS 解析失败——懒组件静默
    // 不挂，预览等面板点击无反应；直回 404 让浏览器报真实加载错误）
    if (rel === 'assets' || rel.startsWith('assets/')) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    // SPA fallback：非文件路径回 index.html（前端路由）
    if (!(await this.serveFileRoute(res, join(root, 'index.html'), { acceptEncoding, head }))) {
      this.replyJson(res, 404, { error: 'not found' });
    }
  }

  replyJson(res: ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  }

  /**
   * 文件应答公共原语（cr-843）：stat + readFile + ETag 协商 + br/gzip 压缩
   * + content-length。dist 静态面（serveStatic）与 /ui-plugin/ 通道资产面
   * （webui 行路由）共用同一应答路径——此前通道面裸传原始字节且无任何
   * 缓存头，浏览器每次刷新全量回源（108 JS 3.4MB + 27 CSS 1.7MB）。
   * ETag = mtime-size（弱验证子）：If-None-Match 命中 → 304 零字节应答；
   * 非哈希文件名通道产物经 304 协商免整文件重传。
   * 文件缺席（stat 失败/非文件）不写任何应答、返回 false——降级策略归
   * 调用方（dist 面 SPA fallback；通道面 404）。
   * @param opts.cacheControl 缺省 'no-cache'（每次协商、字节命中免传）；
   * 内容哈希文件名调用方传 immutable 长缓存。
   */
  async serveFileRoute(
    res: ServerResponse,
    full: string,
    opts: { acceptEncoding: string; cacheControl?: string; head?: boolean },
  ): Promise<boolean> {
    const s = await stat(full).catch(() => undefined);
    if (!s?.isFile()) return false;
    const etag = `W/"${Math.round(s.mtimeMs)}-${s.size}"`;
    const cacheControl = opts.cacheControl ?? 'no-cache';
    const headers: Record<string, string | number> = {
      etag,
      'cache-control': cacheControl,
    };
    const inm = res.req.headers['if-none-match'];
    if (inm === etag) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
    const data = await readFile(full);
    const { body, encoding } = await this.negotiateEncoding(full, data, s.mtimeMs, opts.acceptEncoding);
    const ext = extname(full);
    headers['content-type'] = CONTENT_TYPES[ext] ?? 'application/octet-stream';
    headers['content-length'] = body.length;
    if (COMPRESSIBLE_EXTS.has(ext)) {
      // 既有 Vary（跨源 CORS 面 cr-917 setHeader 的 Origin）合并——writeHead 值
      // 覆盖 setHeader，维度丢失会让中间缓存按 Origin 混发错版
      const prev = res.getHeader('vary');
      headers['vary'] = prev !== undefined ? 'accept-encoding, ' + String(prev) : 'accept-encoding';
    }
    if (encoding) headers['content-encoding'] = encoding;
    res.writeHead(200, headers);
    res.end(opts.head ? undefined : body);
    return true;
  }

  // ============================================================
  // WS 连接管理与 RPC 分发
  // ============================================================

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const connId = `c${++this.connSeq}`;
    this.connections.set(connId, { ws, info: { connId, connectedAt: Date.now(), remoteAddress: req.socket.remoteAddress }, alive: true });
    ws.on('pong', () => {
      const entry = this.connections.get(connId);
      if (entry) entry.alive = true;
    });
    ws.on('message', (data) => this.handleMessage(connId, data.toString()));
    ws.on('close', (code, reason) => {
      this.connections.delete(connId);
      this.ctx.emit('ws/connection-closed', connId, code, reason.toString());
    });
    ws.send(buildFrame(WS_READY, { protocol: 1, connId, epoch: this.epoch }));
    this.ctx.emit('ws/connection-opened', connId);
  }

  private handleMessage(connId: string, raw: string): void {
    const frame = parseFrame(raw);
    if (!frame) return; // 非 JSON / 缺 type：静默丢弃
    const entry = this.connections.get(connId);
    if (!entry) return;

    if (frame.type === RPC_CALL) {
      void this.handleRpc(connId, entry.ws, frame);
    }
    // 其余入站类型忽略（业务帧是出站语义；入站统一走 rpc/call 显式注册）
  }

  private async handleRpc(connId: string, ws: WebSocket, frame: { type: string; data?: unknown }): Promise<void> {
    const call = parseRpcCall(frame as { type: string; data?: unknown });
    if (!call) {
      ws.send(buildFrame(RPC_RESULT, { ok: false, error: 'malformed rpc/call frame' }));
      return;
    }
    // 幂等去重：同 method+requestId 短窗重发 → deduped ack，不重复执行
    const key = `${call.method}|${call.requestId}`;
    if (this.options.dedupMs > 0) {
      const now = Date.now();
      const seen = this.recentCalls.get(key);
      if (seen !== undefined && now - seen < this.options.dedupMs) {
        this.dispatchAck(ws, { requestId: call.requestId, kind: 'deduped' });
        return;
      }
      this.recentCalls.set(key, now);
      if (this.recentCalls.size > 1000) this.evictStaleCalls(now);
    }
    const handler = this.rpcTable.get(call.method);
    if (!handler) {
      ws.send(buildFrame(RPC_RESULT, { requestId: call.requestId, ok: false, error: `unknown method: ${call.method}` }));
      return;
    }
    const caller = {
      requestId: call.requestId,
      connId,
      ack: (kind: WsAckKind, info?: Record<string, unknown>) => this.ack(call.requestId, kind, info, connId),
    };
    try {
      const result = await handler(call.params, caller);
      ws.send(buildFrame(RPC_RESULT, { requestId: call.requestId, ok: true, result }));
    } catch (err) {
      ws.send(buildFrame(RPC_RESULT, {
        requestId: call.requestId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  private evictStaleCalls(now: number): void {
    for (const [k, t] of this.recentCalls) {
      if (now - t >= this.options.dedupMs) this.recentCalls.delete(k);
    }
  }

  /** 显式注册 RPC 方法（WS 入站 rpc/call 的分发目标；重名抛错） */
  registerRpc(method: string, handler: RpcHandler) {
    if (this.rpcTable.has(method)) throw new Error(`rpc "${method}" 已注册`);
    return this.ctx.fiber.effect(() => {
      this.rpcTable.set(method, handler);
      return () => {
        this.rpcTable.delete(method);
      };
    }, `webServer.rpc(${method})`);
  }

  /** 已注册 RPC 方法清单（诊断/自描述） */
  rpcMethods(): string[] {
    return [...this.rpcTable.keys()];
  }

  /**
   * 进程内 RPC 调用（M1 remote-link 用：远程设备的 rpc/call 经 scopes 闸门
   * 后由此进入本地注册面——与 WS 帧到达同一条 handleRpc 处理链，无第
   * 二实现）。未注册 method 抛 unknown-method（与 WS 同口径）。
   */
  async callRpc(method: string, params?: unknown): Promise<unknown> {
    const handler = this.rpcTable.get(method);
    if (!handler) throw new Error(`unknown method: ${method}`);
    return handler(params, { requestId: '', connId: '', ack: () => {} });
  }

  /**
   * 投递回执：向来源连接（缺省广播）发 ws/ack 帧 + emit ws/ack 事件。
   * deduped 由传输层内置判定；busy/parked 由投递方按 conversation
   * outcome（steered/queued/timeout）上报。
   */
  ack(requestId: string, kind: WsAckKind, info?: Record<string, unknown>, connId?: string): void {
    const payload: WsAckPayload = { requestId, kind, ...(info ? { info } : {}) };
    if (connId) {
      const entry = this.connections.get(connId);
      if (entry) entry.ws.send(buildFrame(WS_ACK, payload));
    } else {
      this.broadcast(WS_ACK, payload);
    }
    this.ctx.emit('ws/ack', payload);
  }

  private dispatchAck(ws: WebSocket, payload: WsAckPayload): void {
    ws.send(buildFrame(WS_ACK, payload));
    this.ctx.emit('ws/ack', payload);
  }

  /** 广播业务帧（type = 事件名直转；无连接时静默） */
  broadcast(type: string, data?: unknown): void {
    const raw = buildFrame(type, data);
    for (const { ws } of this.connections.values()) {
      if (ws.readyState === ws.OPEN) ws.send(raw);
    }
  }

  /** 定向帧（返回是否送达） */
  send(connId: string, type: string, data?: unknown): boolean {
    const entry = this.connections.get(connId);
    if (!entry || entry.ws.readyState !== entry.ws.OPEN) return false;
    entry.ws.send(buildFrame(type, data));
    return true;
  }

  /** 当前连接清单（诊断） */
  listConnections(): ConnectionInfo[] {
    return [...this.connections.values()].map((e) => ({ ...e.info }));
  }

  /** 心跳：周期 ping；连续 2 拍无 pong → terminate（清半死连接） */
  private startHeartbeat(): void {
    if (this.options.heartbeatMs <= 0 || this.heartbeatTimer) return;
    let misses = new Map<string, number>();
    this.heartbeatTimer = setInterval(() => {
      for (const [connId, entry] of this.connections) {
        if (entry.alive) {
          entry.alive = false;
          misses.delete(connId);
          entry.ws.ping();
        } else {
          const count = (misses.get(connId) ?? 0) + 1;
          if (count >= 2) {
            misses.delete(connId);
            entry.ws.terminate();
          } else {
            misses.set(connId, count);
          }
        }
      }
    }, this.options.heartbeatMs);
    this.heartbeatTimer.unref();
  }

  /** 停服：断开 WS + 关 HTTP（2s 超时兜底——活跃连接会挂起 close 回调） */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    for (const { ws } of this.connections.values()) {
      try {
        ws.close(1001, 'server shutting down');
      } catch { /* ignore */ }
    }
    this.connections.clear();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => resolve(), 2000);
      timer.unref();
      this.wss.close(() => {
        this.server.close(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    });
  }
}

// 注：心跳在构造尾启动（interval unref——不阻 preview:boot 自退）

declare module '@agentchat/cordis' {
  interface Context {
    /** Web 传输服务（ac-web-server 提供）：HTTP 路由注册中心 + WS 广播/RPC/ack */
    webServer: WebServerService;
  }
}
