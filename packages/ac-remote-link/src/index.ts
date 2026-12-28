// ============================================================
// ac-remote-link/src/index.ts —— 远程链路薄行（apply + 管理面 RPC + 契约出口）
//
// inject ['webServer']：服务本体（ctx.remoteLink）+ 管理 RPC（注册即
// 归属——摘本行 = 设备管理面下线，remote-link 服务不受影响）。
//
// 方法面：
//   remote/status         服务状态（identity 公钥/relay/在线设备）
//   remote/devices        设备清单（注册表 + 在线状态合并）
//   remote/revoke         吊销设备（断连 + 删注册表）
//   remote/pair-start     开配对会话（返回 qrUri + roomId + 过期时间）
//   remote/pair-confirm   SAS 确认（true=接受 / false=拒绝）
//   remote/pair-cancel    取消配对会话
//   remote/connect        手动连 relay（重连模式）
//   remote/disconnect     断开全部连接
//   http/read|write       宿主 HTTP 面通用转发（httpParams 窄化器在此）
//   http/static           webui dist 静态面代理
// ============================================================
import type { Context } from '@agentchat/cordis';
import z from '@agentchat/schemastery';
import { RemoteLinkService } from './service.ts';
import { proxyToSelf, type HttpBridgeParams } from './http-bridge.ts';
import { HttpStreamService, createHttpStreamMuxHandler } from './stream-bridge.ts';
import { createBridgeCatalog } from 'ac-wire-format';
import { buildInteractionNotify, buildRemoteNotify, type ProjectedNotifyFrame } from './notify.ts';
import { isInactiveDevice } from './audit.ts';
import { isArchiveReviewRun } from 'ac-core-utils'; // 机制 run 标记
import { isGroupHint } from 'ac-core-utils';
import { isBackgroundSender } from 'ac-ws-protocol';

export const name = 'ac-remote-link';
export const inject = ['webServer'];

/** 行配置（cordis.yml 接 config 的行包形态；缺省全空 = 静默待机） */
export interface Config {
  /** 中继地址（ws:// 或 wss://；缺省空 = 不连接——settings.remoteLink.relayUrl 可热更覆盖） */
  relayUrl?: string;
  /** relay TLS 证书 sha256 pin（hex；缺省跳过——测试形态） */
  tlsPin?: string;
  /** 新配对设备缺省权限档 */
  defaultScopes?: string[];
  /** 自动重连（缺省开） */
  autoReconnect?: boolean;
  /** 数据根覆盖（测试用） */
  root?: string;
}

export const Config: z<Config> = z.object({
  relayUrl: z.string(),
  tlsPin: z.string(),
  defaultScopes: z.array(z.string()),
  autoReconnect: z.boolean(),
  root: z.string(),
}) as z<Config>;

import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'remote-link',
  label: '远程链路',
  description: '出站 relay 连接 + Noise E2E + 设备注册表 + 配对（RPC 面全放行，deliver 强制改写保留）',
  automatic: true,
};

// ---- 参数窄化（与 ac-web-api 同款薄行自持） ----

function obj(params: unknown): Record<string, unknown> {
  return typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {};
}

function reqStr(source: Record<string, unknown>, key: string): string {
  const v = source[key];
  if (typeof v !== 'string' || v === '') throw new Error(`参数 ${key} 缺失`);
  return v;
}

function optBool(source: Record<string, unknown>, key: string): boolean | undefined {
  const v = source[key];
  return typeof v === 'boolean' ? v : undefined;
}

/** HTTP 转发的参数窄化（缺省 GET；path 必填——其余由 http-bridge 校验）。
 *  协商位全字段透传：ifNoneMatch（缓存重协商）与 supportsGzip（桥侧压缩）
 *  缺一即整条优化静默失效——且桥测试直调 proxyToSelf 会绕过本层，漏透传
 *  不会变红（有窄化层透传测试锁）。 */
function httpParams(p: Record<string, unknown>): HttpBridgeParams {
  return {
    method: typeof p.method === 'string' ? p.method : undefined,
    path: reqStr(p, 'path'),
    contentType: typeof p.contentType === 'string' ? p.contentType : undefined,
    bodyB64: typeof p.bodyB64 === 'string' ? p.bodyB64 : undefined,
    ifNoneMatch: typeof p.ifNoneMatch === 'string' ? p.ifNoneMatch : undefined,
    supportsGzip: p.supportsGzip === true,
    range: typeof p.range === 'string' ? p.range : undefined,
  };
}

export function apply(ctx: Context, options: Record<string, unknown> = {}) {
  // 类插件实例化即注册 ctx.remoteLink（同步）——RPC 面直接持实例引用，
  // 不经 ctx.remoteLink（避免行 inject 声明 remoteLink 的自引用等待）
  const svc = new RemoteLinkService(ctx, options as never);
  const remote = () => svc;
  const web = ctx.webServer;

  web.registerRpc('remote/status', () => remote().status());

  web.registerRpc('remote/devices', () => {
    const st = remote().status();
    const session = new Map(st.devices.map((d) => [d.deviceId, d.session]));
    const now = Date.now();
    return {
      // session 会话态（两维度）：online=在线传输 / waiting=占座等对端 / 无=未连
      // inactive：30 天未活跃复审标记（cr-2156）
      devices: remote().listDevices().map((d: import('./device-registry.ts').RemoteDevice) => ({
        ...d,
        session: session.get(d.id) ?? null,
        inactive: isInactiveDevice(d, now),
      })),
      relayUrl: st.relayUrl,
      identityPubkey: st.identityPubkey,
      tlsPinConfigured: st.tlsPinConfigured,
    };
  });

  // 设备审计查询面（cr-2156）：最近 limit 条元数据（不记内容/密钥），供管理面/诊断消费
  web.registerRpc('remote/audit', (params) => {
    const p = obj(params);
    const limit = typeof p.limit === 'number' ? p.limit : 200;
    return { entries: remote().auditEntries(limit) };
  });

  web.registerRpc('remote/revoke', (params) => {
    const p = obj(params);
    const removed = remote().revokeDevice(reqStr(p, 'deviceId'));
    if (!removed) throw new Error(`设备不存在: ${String(p.deviceId)}`);
    return { revoked: removed.id };
  });

  web.registerRpc('remote/pair-start', () => remote().startPairing());

  web.registerRpc('remote/pair-confirm', (params) => {
    const p = obj(params);
    // sas：接受时必填——服务端与握手产物核对，堵盲确认
    return remote().confirmPairing(
      reqStr(p, 'sessionId'),
      optBool(p, 'accept') !== false,
      typeof p.sas === 'string' ? p.sas.trim() : undefined,
    );
  });

  web.registerRpc('remote/pair-cancel', (params) => {
    const p = obj(params);
    return remote().cancelPairing(reqStr(p, 'sessionId'));
  });

  web.registerRpc('remote/connect', (params) => {
    const p = obj(params);
    const deviceId = typeof p.deviceId === 'string' && p.deviceId ? p.deviceId : undefined;
    return remote().connect(deviceId ? { deviceId } : undefined);
  });

  // ---- 宿主 HTTP 面转发 ----
  // 远程 WebView 的 /api/* 请求经此投回核心端自身 web-server（通用转发，非逐端点
  // bridge——后者会持续追着 webui 新增端点跑）。read/static 桥自带 GET-only
  // 硬校验（方法闸在桥层，不依赖设备权限）。
  web.registerRpc('http/read', async (params) => {
    const p = httpParams(obj(params));
    if ((p.method ?? 'GET').toUpperCase() !== 'GET') {
      throw new Error('remote http: http/read 只接受 GET');
    }
    return proxyToSelf(await web.ready(), p);
  });

  // GET 静态面代理：webui dist 的在线取用——webui 更新后手机端免重装 APK，
  // WebView 加载核心端最新 dist（缓存协商由 cacheHeaders 白名单承载）。
  // 仅 GET（此处硬校验）；路径校验住 http-bridge safePath——/api/ = 动态面，
  // 其余 = 静态面全通，逃逸形态拒绝。与 http/read 分立两个
  // method：静态面只回 GET 且行为面独立（后续如需限流有独立落点）。
  web.registerRpc('http/static', async (params) => {
    const p = httpParams(obj(params));
    if ((p.method ?? 'GET').toUpperCase() !== 'GET') {
      throw new Error('remote http: http/static 只接受 GET');
    }
    return proxyToSelf(await web.ready(), p);
  });

  web.registerRpc('http/write', async (params) =>
    proxyToSelf(await web.ready(), httpParams(obj(params))));

  // ---- 大载荷分片 / Range / 流式 / 取消（cr-2153）----
  // 旧 http/read|write|static 保持 4MiB 单帧上限兼容；新客户端在大响应 413
  // 或大上传时切到下列分片方法（单帧 ≤256KiB base64url，不影响 relay 上限）。
  const streamSvc = new HttpStreamService(async (p, opts) => proxyToSelf(await web.ready(), p, opts));
  web.registerRpc('http/stream-open', async (params) => {
    const p = obj(params);
    const kindRaw = typeof p.kind === 'string' ? p.kind : undefined;
    const kind = kindRaw === 'read' || kindRaw === 'static' || kindRaw === 'write' ? kindRaw : undefined;
    return streamSvc.open({ ...httpParams(p), ...(kind ? { kind } : {}) });
  });
  web.registerRpc('http/stream-chunk', (params) => {
    const p = obj(params);
    const streamId = reqStr(p, 'streamId');
    const index = typeof p.index === 'number' && Number.isFinite(p.index) ? Math.floor(p.index) : -1;
    return streamSvc.chunk(streamId, index);
  });
  web.registerRpc('http/stream-cancel', (params) => streamSvc.cancel(reqStr(obj(params), 'streamId')));
  web.registerRpc('http/upload-open', (params) => {
    const p = obj(params);
    return streamSvc.uploadOpen({
      method: typeof p.method === 'string' ? p.method : 'POST',
      path: reqStr(p, 'path'),
      contentType: typeof p.contentType === 'string' ? p.contentType : undefined,
      size: typeof p.size === 'number' && Number.isFinite(p.size) ? Math.floor(p.size) : 0,
    });
  });
  web.registerRpc('http/upload-chunk', (params) => {
    const p = obj(params);
    return streamSvc.uploadChunk(
      reqStr(p, 'uploadId'),
      typeof p.index === 'number' ? Math.floor(p.index) : -1,
      typeof p.dataB64 === 'string' ? p.dataB64 : '',
    );
  });
  web.registerRpc('http/upload-finish', (params) => streamSvc.uploadFinish(reqStr(obj(params), 'uploadId')));
  web.registerRpc('http/upload-cancel', (params) => streamSvc.uploadCancel(reqStr(obj(params), 'uploadId')));
  // Mux 逻辑流直通 HTTP 端点（cr-2159 / R6）：一条 mux 流内按 256KiB 分片
  // 推送 HTTP 代理结果（首片带状态/缓存/Range 头），无需逐片 RPC 往返。
  svc.registerMuxEndpoint(
    'http/stream',
    createHttpStreamMuxHandler(async (p, opts) => proxyToSelf(await web.ready(), p, opts)),
  );

  // ---- 事件下行（会话流 → 远程设备）----
  // 订阅清单/过滤/整形与 ws-bridge 消费同一共享目录
  // （ac-wire-format createBridgeCatalog——域判定经注入，域词汇住各域）；
  // 手机端与桌面同面。delta 批器住 service（WAN 微批实例独立）。
  const catalog = createBridgeCatalog({
    isBackgroundSender,
    isArchiveReviewRun,
    isGroupHint,
  });
  for (const ev of catalog.events) {
    ctx.on(ev.name as never, ((...args: unknown[]) => {
      const wired = ev.wire ? ev.wire(args) : args;
      if (wired === undefined) return;
      remote().broadcastEvent(ev.name, wired);
    }) as never, { description: `远程下行：${ev.name} → 在线设备（Noise 加密帧）` });
  }

  // ---- 原生通知直通（cr-2148）----
  // 宿主观察面 post-office/frame-projected（run/settled + 私信直播帧）与
  // durable-interaction/opened → 轻量 remote/notify 帧直发在线设备的原生层
  // （不依赖 WebView 存活；与前端壳桥通知同 tag 原生 10min 去重防双弹）。
  ctx.on('post-office/frame-projected' as never, ((payload: { agentId?: string; frame?: ProjectedNotifyFrame }) => {
    const note = buildRemoteNotify(payload.frame);
    if (note) remote().sendNotify(note);
  }) as never, { description: '远程原生通知：旁带帧（私信/run 收束）→ remote/notify' });
  ctx.on('durable-interaction/opened' as never, ((record: unknown) => {
    const note = buildInteractionNotify(record);
    if (note) remote().sendNotify(note);
  }) as never, { description: '远程原生通知：交互卡开启 → remote/notify' });

  // ---- 设备审计（S1 / cr-2150）：生命周期事件入账 ----
  ctx.on('remote/device-paired', (device) => {
    remote().audit(device.id, 'paired', true, 'lifecycle');
    // 新设备配对安全提醒（cr-2156）：通知其他在线设备（如非本人操作可立即吊销）
    remote().sendNotifyExcept(device.id, {
      title: '新设备已配对',
      body: `设备「${device.name || device.id}」已接入核心端，如非本人操作请立即在设备页吊销`,
      tag: `security:paired:${device.id}`,
      kind: 'security',
    });
  });
  ctx.on('remote/device-revoked', (deviceId) => remote().audit(deviceId, 'revoked', true, 'lifecycle'));
  ctx.on('remote/device-online', (deviceId) => {
    remote().audit(deviceId, 'online', true, 'lifecycle');
    const dev = remote().listDevices().find((d) => d.id === deviceId);
    remote().sendNotifyExcept(deviceId, {
      title: '设备登录提醒',
      body: `设备「${dev?.name || deviceId}」已上线`,
      tag: `security:online:${deviceId}`,
      kind: 'security',
    });
  });
  ctx.on('remote/device-offline', (deviceId, reason) =>
    remote().audit(deviceId, 'offline', true, 'lifecycle', undefined, undefined, reason ? 'disconnected' : undefined));
}

// ---- 契约出口（消费方 import type {} 即得服务类型 + remote/* 事件增强）----
export type * from './contract.ts';
export type {} from './events.ts';

export { RemoteLinkService } from './service.ts';
export { DeviceRegistry } from './device-registry.ts';
export type { RemoteDevice, RemoteScope } from './device-registry.ts';