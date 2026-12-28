// ============================================================
// host-web.ts —— 宿主 web 面接线（单树装配拆分）
//
// 两段装配原语（宿主 boot 单树形态与独立 web 面形态共用同一份实现）：
//   assembleWebServer(ctx, options)  —— 传输基座行（web-server 主线行零改动
//     导入）。宿主单树里它必须先行：宿主行 inject 面里 ws-bridge / remote-link /
//     webui / web-api / agent-admin 恒依赖 webServer 服务，双 ctx 形态下这些行
//     永 PENDING（await 不报错的静默半激活面）。
//   attachWebSurface(ctx, options)   —— web 表面：user 桩 + webui 行
//     （/api/ui/* + /ui-plugin/ 静态面 + boot graph）+ web-api 薄行。
//
// bootHostWeb = 独立 web 面形态（dev 联调 / webui 产品环测试）：自建 ctx +
// 邮局 + 两段原语 + close 收割。宿主全树 boot 走 apps/host/boot.ts 单树形态
//（同一 ctx 装全部 cordis 行）。
// ============================================================
import { Context, type Fiber, type Plugin } from '@agentchat/cordis';
import * as configRow from 'ac-config';
import * as convSettingsRow from 'ac-conv-settings';
import { makeSinglesHostRow, makeGroupsHostRow } from 'ac-host-rows';
import type { ShellAdminPort } from './face-shell.ts';
import type { FaceOpsDeps } from './face-ops.ts';
import { WebServerService, type WebServerRowOptions } from 'ac-web-server';
import { PostOffice } from 'ac-post-office';
import { createUserStub, type UserStub } from 'ac-host-app/user-stub';
import { makeWebApiRow } from './web-api.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeWebuiRowV3 } from 'ac-ui-app/v3';
import { tapShellStream, ShellStreamBridge, type StreamTapHandle } from 'ac-post-office';
import { bumpUnread } from 'ac-core-utils';
import { isUuidKey, parseKey } from 'ac-conv-keys'; // 会话键词法单源
// 未读轴键判据单源（ac-wire-format 纯库——webui 前端同源消费）
import { unreadAxisKeyOf, userPairAxisKey } from 'ac-wire-format';
import { isArchiveReviewResidue, isCompactionRun, sessionHasUser } from 'ac-ledger'; // 整理轮 / 压缩合成 run 判别（机制维护面收束不计未读）

/** 宿主 web 面装配结果（独立形态） */
export interface HostWebResult {
  ctx: Context;
  po: PostOffice;
  user: UserStub;
  /** 实际监听端口（port 0 随机口——e2e 用） */
  port: number;
  /**
   * 接壳旁带流：adopt 后接 tap（连接断裂即丢不重连，
   * 新壳 boot.ready 后重新 tap）。桥接件做 StreamFrame → 前端流式帧映射
   *（llm/delta-batch 微批 + llm/delta-end），经 webServer.broadcast 下发。
   */
  tapAgent(agentId: string, transportHint: string): Promise<void>;
  /** 断开某壳的旁带订阅（壳退场时收束——清在途批不丢帧） */
  untapAgent(agentId: string): void;
  close(): Promise<void>;
}

export interface HostWebOptions {
  dataRoot: string;
  /** 缺省 0 = 随机口（测试）；产品面经 config */
  port?: number;
  host?: string;
  /** 静态目录（SPA fallback——dist 未建时省略） */
  staticDir?: string;
  /** UI 插件目录（boot graph manifest 扫描 + /ui-plugin/ 静态面同源根；缺省 <dataRoot>/plugins） */
  pluginsDir?: string;
  /** 外部邮局（宿主 boot 先建单例注入——usage 行等收信面共享；缺省自建） */
  postOffice?: PostOffice;
  /** 行集目录（plugin/catalog 的 builtin 组数据源——宿主 boot 传入实际目录） */
  catalogFile?: string;
  /** 编排面惰性端口（conversation/stats 真源 / history 活投影数据面；
   * 缺省 = 无活壳面〔stats 恒闲、无活投影〕） */
  shellPort?: () => ShellAdminPort | null;
  /** 宿主壳状态镜像（poller.snapshot 惰性端口；缺席 = 现探） */
  pollerSnapshot?: FaceOpsDeps['pollerSnapshot'];
  /** 宿主重启入口（monitor/restart 的 host 目标） */
  requestHostRestart?: FaceOpsDeps['requestHostRestart'];
}

/** web 环装配入参（两段原语共用；邮局恒由调用方持有——收信面单例） */
export interface WebRingOptions {
  dataRoot: string;
  /** 缺省 0 = 随机口 */
  port?: number;
  host?: string;
  staticDir?: string;
  /** 行集目录（plugin/catalog builtin 组；缺省 = apps/catalog） */
  catalogFile?: string;
  /** 编排面惰性端口（壳内服务面——boot 创建 orchestrator 后回填） */
  shellPort?: () => ShellAdminPort | null;
  /** 宿主壳状态镜像（poller.snapshot 惰性端口；缺席 = 现探） */
  pollerSnapshot?: FaceOpsDeps['pollerSnapshot'];
  /** 宿主重启入口（monitor/restart 的 host 目标） */
  requestHostRestart?: FaceOpsDeps['requestHostRestart'];
  /** 宿主代数：boot 入口取值（= host-facts bootAt 同一常量）——
   *  WS_READY epoch / healthz epoch 与落盘事实源同一代。缺席 = 读盘回落
   * （独立形态 / 测试）或服务构造时刻 */
  bootAt?: string;
  postOffice: PostOffice;
  /** user 桩：宿主 boot 先建后传——group 行（HOST_ROW_FACTORIES
   *  自动装配，早于 web 表面）的群账本写面经它落 user 域；缺席 = 本函数
   *  自建（独立形态 / 测试） */
  user?: UserStub;
}

/** web 表面（user 桩 + webui + web-api）装配产物 */
export interface WebRing {
  user: UserStub;
  port: number;
  /** 本表面装配的 fiber（单树形态随宿主 boot 统一收割；独立形态由 close 收割） */
  fibers: Fiber[];
  tapAgent(agentId: string, transportHint: string): Promise<void>;
  untapAgent(agentId: string): void;
  /** 收束全部旁带订阅（连接 + 在途批）——fiber 收割归调用方 */
  closeTaps(): void;
}

/**
 * 传输基座（web-server 行）：装配进给定 ctx 并等就绪。
 * 单树宿主 boot 先行调用——其余行的 inject ['webServer'] 由此满足。
 */
export async function assembleWebServer(ctx: Context, options: WebRingOptions): Promise<Fiber> {
  // 宿主代数：WS_READY epoch 与 restart_host 回执的 oldPid 探测
  // 锚同源，前端由此识别换代重启。boot 入口取值经 options.bootAt 显式注入；
  // 缺席（独立形态/测试）读盘回落，再缺席 = 服务构造时刻——同代恒定语义不变。
  // 不从 host-facts.json 自读：该文件在 boot 尾才落盘，web-server 行先于它装配
  // → 读到的会是**上一代**的 bootAt（换代检测仍成立，但 epoch 语义漂移一代）。
  let epoch = options.bootAt;
  if (epoch === undefined) {
    try {
      const facts = JSON.parse(readFileSync(
        join(options.dataRoot, '.runtime', 'host-facts.json'), 'utf-8',
      )) as { bootAt?: unknown };
      if (typeof facts.bootAt === 'string' && facts.bootAt) epoch = facts.bootAt;
    } catch { /* 缺席/坏文件 = 服务内缺省（构造时刻） */ }
  }
  const serverOptions: WebServerRowOptions = {
    port: options.port ?? 0,
    host: options.host ?? '127.0.0.1',
    strict: true, // 宿主形态端口 = 身份：被占 fail-fast，杜绝无头第二宿主
    ...(epoch !== undefined ? { epoch } : {}),
    ...(options.staticDir !== undefined ? { staticDir: options.staticDir } : {}),
  };
  const fiber = ctx.plugin(WebServerService, serverOptions);
  await fiber;
  return fiber;
}

/**
 * web 表面：user 桩起桩（user 端点注册进邮局 local 通道）+ webui 行
 * （boot graph manifest 单源）+ web-api 薄行（RPC 方法面对齐主线）。
 * 前置：ctx 内 webServer 服务已在位（assembleWebServer）。
 */
export async function attachWebSurface(ctx: Context, options: WebRingOptions): Promise<WebRing> {
  // 帧驱动定向入账：消息/run 落盘时刻同步推进该会话的 records
  // + roster 行（增量对账 stat+尾片，微秒级）。conv 归一同 unread 轴键
  // 判据（ac-wire-format 单源）——但**不筛 viewer 参与**：名册要的是全部
  // 会话的新鲜度（agent⇄agent / 自会话同样入账；群 gid 无账本目录跳过
  // ——成员流经各自 run 收束入账）。setImmediate 出帧路径（不挡
  // broadcast）；同拍多帧微批合并；索引行缺席时跳过（冷填充归 face-ops
  // warm-up 面——高频帧不隐式建索引）。
  const settledConvOf = (agent: string | undefined, conversationId: string | undefined): string | undefined => {
    if (conversationId === undefined || conversationId === '') return undefined;
    // 键形三态（parseKey 单源；pair 含 gid~member 成员流）
    const s = parseKey(conversationId);
    if (s.shape === 'pair' || s.shape === 'uuid') return conversationId;
    if (agent !== undefined && agent !== '' && conversationId === agent) return userPairAxisKey(agent);
    return undefined;
  };
  // 未读轴键（词法归一 + 用户会话门控）：uuid 轴只记用户
  // 会话——子 Agent / Agent 间任务会话同住 uuid 键，它们的收束与投递不是
  // 用户未读（前端按 uuid 形亮会话徽章且无处可消）。判据 = 账本头名册含
  // user（sessionHasUser 单源，与 singles/list 分向同问）；无账本放行（meta
  // 先行的空会话按来由即用户会话）。fallback = 词法判据面缺席时的轴
  //（私信路径 userPairAxisKey）。
  const unreadAxisOf = (agent: string | undefined, conversationId: string | undefined, fallback?: string): string | undefined => {
    const key = unreadAxisKeyOf(agent, conversationId) ?? fallback;
    if (key === undefined) return undefined;
    if (isUuidKey(key) && sessionHasUser(options.dataRoot, key) === false) return undefined;
    return key;
  };
  const pendingIndexRefresh = new Set<string>();
  const scheduleIndexRefresh = (conv: string | undefined): void => {
    if (conv === undefined || conv === '') return;
    const index = ctx.get('sessionIndex', false) as { refresh(id: string): unknown } | undefined;
    if (index === undefined) return;
    pendingIndexRefresh.add(conv);
    if (pendingIndexRefresh.size > 1) return; // 已排程——并入本批
    setImmediate(() => {
      const batch = [...pendingIndexRefresh];
      pendingIndexRefresh.clear();
      for (const cid of batch) {
        try { index.refresh(cid); } catch { /* 增量失败静默——warm/兜底接管 */ }
      }
    });
  };

  // viewer 账本追加通知 → 事件（singles 行订阅做注册表条目失效）。
  // 独立私信直播：send_agent(to:'user') 非回信信封 →
  // router/message-received 前端帧（前端 feed 既有 case 直消费：直播行
  // + 未读 + roster bump；message_id = requestId 幂等锚）。
  // user 桩：宿主 boot 先建（group 行写面要用，装配序在 web
  // 表面之前）→ 此处复用并接上 web 面回调；独立形态自建
  const user = options.user ?? createUserStub(options.postOffice, options.dataRoot);
  user.bindWebFaces((uuid) => {
    ctx.emit('ledger/viewer-appended', uuid);
  }, (agentId, text, requestId, uuid) => {
    // 投递直播帧透传 delivered（入站直播行判据——与重拉读面同词；
    // 重拉读面同词的落盘行 = user 桩的 user 域入站行，非出站行）
    const liveArgs = [agentId, { role: 'user', content: text, message_id: requestId, delivered: true }, uuid, agentId, 'agent'];
    ctx.webServer.broadcast('router/message-received', { args: liveArgs });
    // 旁带帧观察面（cr-2148）：与 run/settled 同口——ac-remote-link 据此给
    // 在线手机发轻量 remote/notify（原生通知直通，不依赖 WebView 存活）
    try {
      ctx.emit('post-office/frame-projected', {
        agentId,
        frame: { type: 'router/message-received', data: { args: liveArgs } },
      });
    } catch { /* 观察者异常不炸广播 */ }
    // 独立私信未读计数：幂等键 = requestId（邮局重投不双计）。
    // 语境路由后 uuid = 投递目标会话键（single 桶原键或 viewer 对桶）：
    // 轴键 = uuid 键直用（single 会话轴，unreadAxisKeyOf 同词法）/ pair 键
    // 直用（对桶轴）——硬归对桶轴会让 single 桶投递记错轴，徽章亮在别处。
    const axis = unreadAxisOf(agentId, uuid, userPairAxisKey(agentId));
    if (axis !== undefined) bumpUnread(options.dataRoot, axis, requestId);
    // 独立私信入站行落账即入账（uuid = 独立会话键）
    scheduleIndexRefresh(uuid);
  }, (groupId, post) => {
    // 群广播入站帧：成员发言经群扇出落 user 桩群账本
    //（agents/user/sessions/<gid>/——群 IM 视图读源）→ group/message-posted
    //（与群行 group/send from=user 的帧同形——前端群分区唯一内容源）+
    // 群未读（幂等键 = 扇出 requestId；user 自己的发言不经此面、不计数）
    ctx.webServer.broadcast('group/message-posted', {
      args: [groupId, { id: post.requestId, groupId, from: post.from, content: post.content, at: Date.now() }],
    });
    bumpUnread(options.dataRoot, groupId, post.requestId);
  });
  user.start();

  // 群成员流的新鲜度不经此面：'group/message-posted' 只是 WS 帧
  //（groups-row emit = webServer.broadcast，非 cordis 事件），且 gid 本身
  // 无账本目录——成员流的新行随「成员 run 收束」settled 路径入账
  //（conversationId 即成员流键），外部写由 60s reconcile warmRoster 兜底。
  // gid 另在 user 域群账本（IM 读源）有账——帧到达即上屏，索引面不涉。

  const fibers: Fiber[] = [];
  // webui v3 行：装配态锚——分层文档（<dataRoot>/profile
  // 物化副本）→ loader fiber 域 → wire；baseUrl = catalog 锚定的仓库根
  //（link:packages/... 解析基）。
  // baseUrl = 含 packages/ 的锚目录（link:packages/... 解析基）：repo 形态
  // = catalog 上三级；bundle 形态 = catalog 同级（dist/packages 随产物发布）
  const baseUrl = (() => {
    const candidates = options.catalogFile !== undefined
      ? [resolve(options.catalogFile, '..', '..', '..'), resolve(options.catalogFile, '..')]
      : [process.cwd()];
    const hit = candidates.find((dir) => existsSync(join(dir, 'packages', 'ac-client-ui-todo')));
    return pathToFileURL(hit ?? candidates[0]!).href + '/';
  })();
  fibers.push(ctx.plugin(makeWebuiRowV3({ baseUrl, profileDir: join(options.dataRoot, 'profile') })));
  fibers.push(ctx.plugin(makeWebApiRow({
    user,
    dataRoot: options.dataRoot,
    ...(options.catalogFile !== undefined ? { catalogFile: options.catalogFile } : {}),
    ...(options.shellPort !== undefined ? { shellPort: options.shellPort } : {}),
    ...(options.pollerSnapshot !== undefined ? { pollerSnapshot: options.pollerSnapshot } : {}),
    ...(options.requestHostRestart !== undefined ? { requestHostRestart: options.requestHostRestart } : {}),
  })));
  for (const fiber of fibers) await fiber;
  const port = await ctx.webServer.ready();

  // ---- 旁带流转发：per-agent tap + 桥接件 ----
  const taps = new Map<string, { tap: StreamTapHandle; bridge: ShellStreamBridge }>();
  const closeTaps = (): void => {
    for (const entry of taps.values()) {
      entry.tap.close();
      entry.bridge.close();
    }
    taps.clear();
  };

  return {
    user,
    port,
    fibers,
    async tapAgent(agentId, transportHint) {
      // 重复 tap 幂等（先收旧连接与在途批）
      const existing = taps.get(agentId);
      if (existing !== undefined) {
        existing.tap.close();
        existing.bridge.close();
        taps.delete(agentId);
      }
      const bridge = new ShellStreamBridge({
        send: (frame) => {
          ctx.webServer.broadcast(frame.type, frame.data);
          // 投影后通知（宿主行可 ctx.on 订阅——inbound 通道行
          // 的终稿捕获观察面 §7.2；fire-and-forget，观察者异常不炸广播——
          // bridge.notify 已隔离，此处双保险同语义）
          try {
            ctx.emit('post-office/frame-projected', { agentId, frame });
          } catch { /* 观察者异常不炸广播 */ }
          // run 收束未读计数：一轮回复 = 1（幂等键 = runId）。只计
          // viewer 参与会话：含 ~ 对桶须一端为 user——自会话
          // a~a 机制 run（news~news 定时推送等）与 agent⇄agent 对不计
          //（其动静走 roster 活动面，计入即在徽章聚合里与 user 对桶合流
          // = 双倍/串台）；g- 群轴不计（群消息由 group/message-posted 单源
          // 计，settled 落群 run 再计即双计）；uuid single 直用；其余
          //（agent 名直答形态）= pairKey(agent,'user')。
          // 归档整理轮（run-archive-run-*，isArchiveReviewResidue
          // 词汇单源）不计——它是机制维护面，不是给用户的回复；账本侧本就按
          // residue 出清，未读是同一语义的前端面。
          // 压缩合成 run（<ts>-compaction-<uuid>，isCompactionRun）同不计
          // ——归档落边界时同刻收束的占位 run，其 run-end 经 poller 对账成
          // run/settled 照计 = 每次归档给用户会话 +1。
          if (frame.type === 'run/settled' && typeof frame.data === 'object') {
            const p = frame.data as { args?: unknown };
            const a = Array.isArray(p.args) ? p.args[0] : undefined;
            if (a !== null && typeof a === 'object') {
              const s = a as { agent?: unknown; conversationId?: unknown; run?: unknown };
              const agent = typeof s.agent === 'string' && s.agent !== '' ? s.agent : undefined;
              const conv = typeof s.conversationId === 'string' && s.conversationId !== '' ? s.conversationId : undefined;
              const run = typeof s.run === 'string' && s.run !== '' ? s.run : undefined;
              // 轴键归一判据单源（ac-wire-format unreadAxisKeyOf——前端同款消费）
              // + uuid 轴用户会话门控（同上 unreadAxisOf）
              const key = unreadAxisOf(agent, conv);
              if (key !== undefined && !isArchiveReviewResidue({ run }) && !isCompactionRun(run)) bumpUnread(options.dataRoot, key, run);
              // run 收束落盘即定向入账（全量会话——非仅 viewer 参与）
              scheduleIndexRefresh(settledConvOf(agent, conv));
            }
          }
        },
      });
      const tap = await tapShellStream(transportHint, (frame) => bridge.ingest(frame));
      taps.set(agentId, { tap, bridge });
    },
    untapAgent(agentId) {
      const entry = taps.get(agentId);
      if (entry === undefined) return;
      entry.tap.close();
      entry.bridge.close();
      taps.delete(agentId);
    },
    closeTaps,
  };
}

/**
 * 独立 web 面装配（可测半边）：自建 ctx + 邮局（未注入时）+ 两段原语 +
 * 逆序收割。宿主全树形态见 apps/host/boot.ts。
 */
export async function bootHostWeb(options: HostWebOptions): Promise<HostWebResult> {
  // 邮局单例：宿主 boot 先建注入复用；独立调用缺省自建。
  // close 责任随所有权——注入的邮局不在此收（boot 统一收）。
  const external = options.postOffice;
  const po = external ?? new PostOffice({
    dataRoot: options.dataRoot,
  });
  if (external === undefined) await po.listen();

  const ctx = new Context();
  const fiber = await assembleWebServer(ctx, { ...options, postOffice: po });
  // 配置域 / 会话覆盖域服务：config 写面与 conv-settings 写面的落盘 owning
  // service——独立 web 环同样是「设置页真能用」的形态，缺它对应 RPC 只能
  // fail-loud
  const configFiber = ctx.plugin(configRow as unknown as Plugin, { root: options.dataRoot });
  const convSettingsFiber = ctx.plugin(convSettingsRow as unknown as Plugin, { root: options.dataRoot });
  // 独立会话元数据行：singles/* RPC 的 owning 行（inject webServer）
  const singlesFiber = ctx.plugin(makeSinglesHostRow({ dataRoot: options.dataRoot }) as unknown as Plugin);
  await configFiber;
  await convSettingsFiber;
  await singlesFiber;
  // 群存储行：group/* RPC 的 owning 行（成员表 + 信封扇出 + 群
  // IM 读面）。群账本写面经 user 桩（user 域唯一写者——user 群发
  // 出站行 / 成员路扇出补投 user 端点）→ 桩先建、群行次之、web 表面复用桩
  const user = createUserStub(po, options.dataRoot);
  const groupsFiber = ctx.plugin(makeGroupsHostRow({ dataRoot: options.dataRoot, postOffice: po, user }) as unknown as Plugin);
  await groupsFiber;
  const ring = await attachWebSurface(ctx, { ...options, postOffice: po, user });

  return {
    ctx,
    po,
    user: ring.user,
    port: ring.port,
    tapAgent: ring.tapAgent,
    untapAgent: ring.untapAgent,
    async close() {
      ring.closeTaps();
      // 逆序 dispose（后装先收——web-api 先于 webui 先于 group 先于 singles 先于 config 先于 webServer 断开）
      for (const f of [...ring.fibers, groupsFiber, singlesFiber, convSettingsFiber, configFiber, fiber].reverse()) {
        if (f.uid !== null) await f.dispose();
      }
      if (external === undefined) await po.close(); // 注入邮局归 boot 收
    },
  };
}
