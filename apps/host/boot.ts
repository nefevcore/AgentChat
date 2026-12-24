// ============================================================
// boot.ts —— 宿主 boot 入口（8.8 前置第一批 cr-537；cr-542 单树装配）
//
// 宿主行集派生全域单一（A9）：偏好文件 <dataRoot>/host-rows.json
//（{id, disabled} 只记差异）× 目录全集 → 装配清单。已就位行经
// ac-host-rows IMPORTED_ROWS / HOST_ROW_FACTORIES 装配；未就位行（后续批）
// warnings fail-loud——8.8 收口前宿主 app 恒全批装配面。
//
// **单树装配**（cr-542 根因修复）：web 环不再是独立 ctx。宿主行集里
// ws-bridge / remote-link / webui / web-api / agent-admin 的 cordis inject
// 恒含 webServer——双 ctx 形态下它们在宿主 ctx 内永 PENDING（cordis 语义：
// PENDING fiber 的 await 立即返回不报错 = 静默半激活面，探针实证于 cr-542），
// 即「行已装配」是假的。单树形态 + 装配终检（壳 boot 同款 ACTIVE 断言）
// 让行集完整性可验证；装配失败逆序收割（不留半态端口/监听）。
//
// 装配序：
//   预设模板升级对账（cr-812 copy-on-write：origin 指纹比对——未编辑跟随）
//   邮局先行（PostOffice——usage 行等宿主自有形态行的事件信收信面）
//   → web-server（传输基座；其余行的 inject 面靠它满足）
//   → 导入行 + 宿主自有形态行（usage / timers / agents 编辑面 / plugin-registry）
//   → web 表面（user 桩 + webui + web-api）→ agent-admin（写侧 RPC 编排）
//   → 装配终检（fiber 排空 + FiberStates.ACTIVE）
//
// 23 行口径（cr-701 B4：ui 组终态清空，46→21→23 增量后撤 25 ui 域行）：全 cordis
// 装配行。ui 域行已撤——通道产物装载面恒在 webui 行 boot graph（pluginsDir
// 扫描），与行集声明面解耦。
// ============================================================
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Context, FiberStates, type Fiber, type Plugin } from '@agentchat/cordis';
import { IMPORTED_ROWS, HOST_ROW_FACTORIES, rowOptionsFor, makeAgentAdminRow, makeAgentsHostRow, HostServiceDesk, type EntriesEditFace, readTemplate, materializeTemplateSkills, readAgentSkills, presetLiveConfigOf, recordOriginOf, readOrigin, writeOrigin, reconcilePresetOrigin, DOC_NAME } from 'ac-host-rows';
import { isPresetId, presetTemplateKeyOf, isReservedEndpointId, writeAgentConfig } from 'ac-agents-core';
import { readCatalog, deriveHostRowset, fitInstalledRows, materializeBaseDocs, profileDirOf, readAssemblyPatch, type HostRowPreference, type RowsetCatalog, type RowDescriptor } from 'ac-rowset-core';
import { guardPluginModule } from 'ac-plugin-core';
import { pathToFileURL } from 'node:url';
import { hostLog } from './host-log.ts';
import { PostOffice } from 'ac-post-office';
import { readActivationLock } from 'ac-envelope-core';
import { assembleWebServer, attachWebSurface, type WebRing } from 'ac-host-webui';
import { createUserStub } from 'ac-host-app/user-stub';
import { createOrchestrator, type OrchestratorHandle, type RunStateSnapshot } from './orchestrator.ts';
import { createShellStatePoller, type ShellStatePoller } from './shell-state-poller.ts';
import { createAdminPreview } from './admin-preview.ts';
import { resolveAnchors } from './anchors.ts';
import { reapOrphanProcesses } from './orphans.ts';
import { auditDataRootLayers, DEV_MODE_CONFIG_KEY } from 'ac-host-rows';
import { cleanupLegacyFactoryPlugins } from './legacy-plugins-cleanup.ts';
import { runTimerHealthCheck } from './timer-health-check.ts';

/** 本文件目录（编排面 bootFile 寻址基点） */
const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 运行时资产锚（cr-702：bundle〔AGENTCHAT_HOME〕/ 仓库双形态单源） */
const ANCHORS = resolveAnchors(HERE);

export interface HostBootOptions {
  dataRoot: string;
  catalogFile: string;
  /** 覆盖偏好文件（测试注入） */
  preferences?: HostRowPreference[];
  /** web 面端口（缺省 0 随机） */
  port?: number;
  /** UI 插件目录（缺省 <dataRoot>/plugins） */
  pluginsDir?: string;
  /** 静态目录（SPA fallback——dist 未建时省略） */
  staticDir?: string;
  /**
   * 编排面（cr-551）：壳句柄池 + 按需拉起 + re-tap。缺省开（boot 完成
   * 即监护就绪，来件自动拉壳）；false = 纯宿主服务面（测试/诊断形态）。
   */
  orchestrate?: boolean;
  /** 编排面 mock provider 档（dev/无凭据环境——壳 argv 注入；缺省 false 生产档） */
  mockProvider?: boolean;
  /**
   * 宿主重启请求钩子（cr-629 restart_host）：壳经邮局发 payload.restartHost
   * 信时回调（CLI 形态接 graceful exit 42；缺省 = 无消费者——信封落账即弃）。
   */
  onRestartRequest?: (sender: string) => void;
  /** 拉起链注入（测试替身——透传编排面 adopt；缺省 = adoptShell 真链） */
  adopt?: import('./supervise.ts').SuperviseAdopter;
}

export interface HostBootResult {
  ctx: Context;
  /** 装配行 id 清单（cordis 面） */
  rowIds: string[];
  /** web 表面（user 桩 + webui + web-api 的对外观测面） */
  web: Pick<WebRing, 'user' | 'port' | 'tapAgent' | 'untapAgent'>;
  /** 邮局（投递执行体） */
  po: PostOffice;
  /** 编排面（壳句柄池——按需拉起/监护/re-tap；orchestrate:false 时缺席） */
  supervisors: OrchestratorHandle | null;
  /** 壳状态轮询面（cr-748：活壳 run-state 对账——懒起，订阅驱动；orchestrate:false 时缺席） */
  poller: ShellStatePoller | null;
  /** 装配终检通过后的 fiber 清单（诊断/测试用） */
  fibers: Fiber[];
  /** 宿主进程收面；reapShells:false = 宿主换代路径——跳过壳收割（保壳保
   * run，cr-813），缺省收割（cr-705 测试 teardown 零残留语义）。 */
  close(opts?: { reapShells?: boolean }): Promise<void>;
}

/**
 * 宿主 boot：偏好派生 → 单树 cordis 装配 → web 表面 → 装配终检。
 * 未就位行 fail-loud（warnings 断言）——装配面完整性是 8.8 恒等门前置。
 */
export async function bootHost(options: HostBootOptions): Promise<HostBootResult> {
  const dataRoot = path.resolve(options.dataRoot);
  fs.mkdirSync(dataRoot, { recursive: true });


  // ---- 出厂件迁移清理（cr-933 落地 / cr-935 提纯函数化）：旧链
  // <dataRoot>/plugins 出厂播种痕迹一次性物理清除（名册内 = 纯出厂拷贝；
  // 名册外用户存量零触碰——v3 恒不读该目录）。
  const removedLegacy = cleanupLegacyFactoryPlugins(dataRoot);
  if (removedLegacy.length > 0) hostLog('I', 'host', '旧链出厂件清理：' + removedLegacy.join(', '));
  // ---- 基座部署链（cr-902 / cr-901 v2.1 批1）：repo 基座源文档 →
  // <dataRoot>/profile/{host,shell}.patch.yml 物化 + 版本戳对账（fail-loud
  // ——旧应用压新数据根 / 编辑未升戳 / 写后读回不符均拒启）。源目录锚
  // catalogFile 同目录 profile/（repo 形态 = apps/catalog/profile）。
  materializeBaseDocs(profileDirOf(options.catalogFile), dataRoot);

  // ---- 预设模板升级对账（cr-812 copy-on-write）----
  // 首启物化记 origin 指纹；boot 时模板指纹已变 → 未编辑项自动跟随新版，
  // 已编辑项保留 + 日志提示（用户数据优先）。
  reconcilePresets(dataRoot, ANCHORS.templatesDir);

  // ---- 行集派生（A9：偏好文件 × 目录全集）----
  const catalog: RowsetCatalog = readCatalog(options.catalogFile);
  const prefPath = path.join(dataRoot, 'host-rows.json');
  let preferences: HostRowPreference[] = options.preferences ?? [];
  if (options.preferences === undefined && fs.existsSync(prefPath)) {
    preferences = JSON.parse(fs.readFileSync(prefPath, 'utf-8')) as HostRowPreference[];
  }
  // host.patch.yml 用户差量层（cr-909 停用面 / cr-1004 改名——原 host-custom）
  // ∪ host-rows.json 镜像窗口（急救 RPC 写者不变）——两源并集后派生。
  // 用户域文件（数据根 profile/——repo 不部署，与基座源文档分域）
  const custom = readAssemblyPatch(path.join(dataRoot, 'profile'), 'host');
  const customDisabled = custom.entries.filter((e) => e.disabled === true).map((e) => e.id);
  const mergedPrefs = customDisabled.length > 0
    ? [...preferences, ...customDisabled.map((id) => ({ id, disabled: true }) as HostRowPreference)]
    : preferences;
  // 宿主面插件行（cr-1913：声明 host 权限且人审授予的插件行进宿主树）。
  // fit 单源 = installed-rows（声明 host ∧ registry 已授予；未授予 = 警告 + 不进）。
  const hostPlugins = fitInstalledRows(dataRoot, 'host', '');
  const hostPluginIds = new Set(hostPlugins.rows.map((r) => r.id));
  // 偏好派生只认出厂目录行（非目录行偏好 = warning → fail-loud）；插件行的停用
  // 在下方 hostPluginRows 段按同一偏好判——与出厂行同受 host-rows.json / host.patch.yml
  const derived = deriveHostRowset(mergedPrefs.filter((p) => !hostPluginIds.has(p.id)), catalog);
  if (derived.warnings.length > 0 || custom.warnings.length > 0) {
    throw new Error('host rowset warnings: ' + [...derived.warnings, ...custom.warnings].join('; '));
  }

  // 偏好停用同口径；requires 只做在场检查（宿主无菜单闭包引擎——依赖行被停用
  // 即跳过 + 警告，良定义降级，不阻断 boot）。
  const hostDisabled = new Set(mergedPrefs.filter((p) => p.disabled === true).map((p) => p.id));

  const hostPluginRows: RowDescriptor[] = [];
  for (const row of hostPlugins.rows) {
    if (hostDisabled.has(row.id)) continue;
    const missingReq = (row.requires ?? []).filter((r) => !derived.rowIds.includes(r) && !hostPlugins.rows.some((x) => x.id === r));
    if (missingReq.length > 0) {
      hostLog('W', 'host', '插件行 ' + row.id + ' 依赖行不在宿主行集（' + missingReq.join(', ') + '）——跳过装配');
      continue;
    }
    hostPluginRows.push(row);
  }
  for (const w of hostPlugins.warnings) hostLog('W', 'host', 'installed 登记对账：' + w);

  // ---- 装配面就位性（已实现行覆盖派生集）----
  // cr-701 撤 25 ui 域行后派生集即 cordis 全集；通道产物装载面在 webui 行
  //（pluginsDir 扫描 boot graph），与行集派生解耦。
  const missing = derived.rowIds.filter((id) => !(id in IMPORTED_ROWS) && !(id in HOST_ROW_FACTORIES) && !HOST_OWN_ROWS.has(id) && !WEB_RING_ROWS.has(id));
  if (missing.length > 0) {
    throw new Error('host rows not yet available: ' + missing.join(', '));
  }

  // ---- 邮局先行（usage 等宿主自有形态行的事件信收信面依赖它；web 表面共用）----
  const po = new PostOffice({ dataRoot, onLog: (level, message) => hostLog(level, 'post-office', message) });
  await po.listen();

  // ---- 启动期孤儿进程对账清扫（cr-382 建议 3；cr-800 自 ac-app 退役漏迁后回迁）----
  // 锁后即扫：上一世宿主死亡时未绑定的 shell 子进程（孤儿 pwsh）在此回收
  // ——指纹 + 双护栏（父已死 & 早于 boot），AGENTCHAT_ORPHAN_REAP=off 关闭
  //（vitest setup 默认关——测试进程不真杀机器上的进程）。留痕走宿主日志。
  try {
    const r = reapOrphanProcesses(Date.now());
    if (!r.skipped) {
      for (const o of r.reaped) {
        hostLog('W', 'host', '清扫上一世孤儿进程 pid=' + o.pid + ': ' + o.cmdline.slice(0, 200));
      }
      if (r.reaped.length === 0) hostLog('I', 'host', '孤儿进程对账：无命中');
    }
  } catch { /* 尽力面：清扫失败不阻塞 boot（漏网的下一世 boot 自愈再扫） */ }
  // ---- 宿主服务台（cr-1175 批 1/2）：svc 帧受理面——boot 自有动词在此
  // 注册，各行动词经 rowOptionsFor 注入 desk 装配期注册。
  const desk = new HostServiceDesk((level, message) => hostLog(level, 'service-desk', message));
  po.setServiceDesk(desk);
  // 编排面迟绑定引用（cr-648 restart_shell 重拉用——host.respawn-shell 帧 handler 消费）
  const orchestratorRef: { handle: OrchestratorHandle | null } = { handle: null };
  /**
   * restart_shell 退出后的重拉请求（cr-648）：宿主换代后活壳只在可达表、不在
   * 句柄池（撞活锁救援只回登记不接管）→ 壳 exit 42 无人 respawn，在途消息滞留。
   * 壳在退出前发 host.respawn-shell 帧：宿主轮询 activation.lock（最多 ~10s）等 holder
   * 退净后按需拉起；句柄池已有该 agent（warden 快路已接手）= 不动（幂等）。
   */
  const requestShellRespawn = (agentId: string): void => {
    let tries = 0;
    const tick = (): void => {
      const orch = orchestratorRef.handle;
      if (orch === null) return; // 无编排面——无可拉起
      // 句柄在池 ≠ 一定有人重拉（cr-994）：接管壳的锁观察器把 restart 退出
      // 映射 0 时 warden 判 done 不重拉——继续轮询等句柄消失（壳真退出后
      // 观察器收面），仍无句柄（warden 未接手）则主动拉起。轮询上限与锁
      // 等待共用预算（~20×500ms），超时交来件按需拉起。
      if (orch.handles().has(agentId)) {
        if (++tries < 30) setTimeout(tick, 500).unref();
        return;
      }
      const lock = readActivationLock(path.join(dataRoot, 'agents', agentId));
      if (lock !== null) {
        let alive = false;
        try { process.kill(lock.pid, 0); alive = true; } catch { /* holder 已死 */ }
        if (alive) {
          if (++tries < 30) setTimeout(tick, 500).unref();
          return; // 超时放弃——交给下次来件按需拉起
        }
      }
      hostLog('I', 'host', 'restart_shell 重拉执行（' + agentId + '，tries=' + tries + '）');
      void orch.ensureAgent(agentId).catch((err: unknown) => {
        hostLog('E', 'host', 'restart_shell 重拉失败（' + agentId + '）：' + String(err));
      });
    };
    setTimeout(tick, 1_500).unref();
  };
  // 安全重启服务面（cr-1175 批 2）：host.restart / host.respawn-shell 经
  // 服务帧通道（HostServiceDesk）——控制指令不再穿会话信封。旧信封形态
  // 与 HostInbox 转发 shim 已随批 3b 退役。
  // host.restart：落盘通知标记（cr-1097）+ onRestartRequest 钩子；回执 =
  // 送达确认 { accepted: true }（完成通知仍走机制信——§4.3 不迁）。
  // agentId（cr-1553）= 完成通知的收件 Agent：保留字端点（host / user / @群）
  // 无事件收信面——通知信必被永久拒收（cr-1520 类型分离后 user 桩恒抛），
  // 此前落盘后新宿主照投 → 死信每拍重投刷屏。入口即拒（throw → 服务台
  // 回 ok:false）、重启不触发，调用方当场看到而非换代后死信。
  desk.register('host.restart', (payload) => {
    const p = payload as { agentId?: unknown; conversationId?: unknown };
    const sender = typeof p.agentId === 'string' ? p.agentId : '';
    if (sender !== '' && isReservedEndpointId(sender)) {
      // throw 而非 return：服务台 request 档把 handler 返回值包进 ok:true.result
      // ——拒绝须走 catch 面（ok:false + error）调用方才看得见
      throw new Error('agentId 不得为保留字端点（' + sender + '）——完成通知的目标须是 Agent；不需要通知请省略 agentId');
    }
    try {
      fs.mkdirSync(path.join(dataRoot, '.runtime'), { recursive: true });
      fs.writeFileSync(
        path.join(dataRoot, '.runtime', 'restart-host-notify.json'),
        JSON.stringify({
          sender,
          conversationId: typeof p.conversationId === 'string' ? p.conversationId : null,
          requestedAt: new Date().toISOString(),
        }, null, 2),
        'utf-8',
      );
    } catch { /* 尽力面：写失败 = 新宿主无通知（重启本身不受影响） */ }
    options.onRestartRequest?.(sender);
    return { accepted: true };
  });
  // host.respawn-shell：report 档——marker 落盘已兜底（壳侧先写标记再发帧）
  desk.register('host.respawn-shell', (payload) => {
    const agentId = (payload as { agentId?: unknown }).agentId;
    if (typeof agentId === 'string') requestShellRespawn(agentId);
  });

  // ---- 单树 cordis 装配 ----
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const mounted = new Set<string>(derived.rowIds);
  // 壳内服务面端口持有器（web 面先装配、orchestrator 后创建——惰性回填，cr-569）
  const shellPort: { port: OrchestratorHandle | null } = { port: null };
  // cr-824 批二：poller 惰性容器（poller 创建晚于 web 表面装配——同 shellPort 回填模式）
  const pollerRef: { snap: (() => Map<string, RunStateSnapshot> | null) | null } = { snap: null };
  // 宿主代数（cr-1532）：boot 入口取值——WS_READY epoch（web-server 行）与
  // host-facts bootAt（boot 尾落盘）同一常量。此前 epoch 读盘取上一代的值
  //（文件晚于 web-server 装配才写），落盘面须与此处同一来源。
  const bootAt = new Date().toISOString();
  const ringOptions = {
    dataRoot,
    bootAt,
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(options.staticDir !== undefined ? { staticDir: options.staticDir } : {}),
    catalogFile: options.catalogFile,
    shellPort: () => shellPort.port,
    pollerSnapshot: () => pollerRef.snap?.() ?? null,
    postOffice: po,
  };
  let web: WebRing;
  // cr-748 状态对账：poller 惰性创建（orchestrator 就绪后）——订阅驱动起停，
  // boot 不持有定时器（空闲零定时器纪律）。
  let poller: ShellStatePoller | null = null;
  try {
    // ① 传输基座先行（无 webServer 时 inject 它的行永 PENDING——cr-542）
    if (mounted.has('web-server')) fibers.push(await assembleWebServer(ctx, ringOptions));

    // ② 导入行 + 宿主自有形态行
    // agents 编辑面先行装配并等激活（timers 行 entries 单写者注入需其实例
    // ——cr-551；实例引用经 capture 面传递，await 保证构造已跑）
    let agentsEdit: EntriesEditFace | undefined;
    if (mounted.has('agents')) {
      const f = ctx.plugin(makeAgentsHostRow(
        {
          dataRoot,
          ...(mounted.has('preset-builtin') ? { templatesDir: ANCHORS.templatesDir } : {}),
        },
        (svc) => { agentsEdit = svc; },
      ));
      await f; // 激活即 capture 已跑（构造器内回调）
      fibers.push(f);
    }
    // 模板目录只在 preset-builtin 行在集时注入（行缺席 = 模板面不可用，
    // agents 编辑面良定义降级——cr-540）
    // user 桩（cr-1547）：group 行（下方自动装配）群账本写面要用——先建后传，
    // web 表面装配时复用（attachWebSurface 接直播帧/未读回调）
    const user = createUserStub(po, dataRoot);
    const optionsMap = rowOptionsFor({
      dataRoot,
      postOffice: po,
      desk,
      catalogFile: options.catalogFile,
      agentsEdit,
      user,
      // cr-1600：inbound 取消协作的壳控制面（惰性回填——编排面晚于行装配创建）
      shellPort: () => shellPort.port,
      // cr-1613：inbound 看护读壳状态镜像（poller 惰性回填同款）
      pollerSnapshot: ringOptions.pollerSnapshot,
      ...(mounted.has('preset-builtin') ? { templatesDir: ANCHORS.templatesDir } : {}),
    });
    for (const id of derived.rowIds) {
      // web 面行（web-server/webui/web-api/agent-admin）由 boot 分区装配；
      // HOST_OWN_ROWS（guardian = per 壳 ShellWarden 编排件 / preset-builtin =
      // 静态数据面）非 cordis 行装配；agents 已先行装配（cr-551 capture 面）
      if (WEB_RING_ROWS.has(id) || HOST_OWN_ROWS.has(id) || id === 'agents') continue;
      const factory = HOST_ROW_FACTORIES[id];
      if (factory !== undefined) {
        fibers.push(ctx.plugin(factory(optionsMap[id] as never)));
        continue;
      }
      fibers.push(ctx.plugin(IMPORTED_ROWS[id], optionsMap[id]));
    }
    for (const fiber of fibers) await fiber;
    // 宿主面插件行（cr-1913）：出厂行全部 ACTIVE 后再装——适配器类插件行
    // apply 内即向已就位的服务面注册（ctx.inbound.registerAdapter），出厂行
    // 晚到 = 注册落空。装载失败 = 该行跳过 + warn（宿主不被单个插件拖死；
    // 熔断记账与壳侧同口径经 pluginRegistry.reportLoadFailure）。
    for (const row of hostPluginRows) {
      try {
        fibers.push(ctx.plugin(await assembleHostPluginRow(row)));

      } catch (err) {
        hostLog('W', 'host', '插件行 ' + row.id + ' 装载失败（跳过）：' + (err instanceof Error ? err.message : String(err)));
      }
    }
    for (const fiber of fibers) await fiber;
    // 适配器注册面收束（cr-1913）：inbound 行构造早于插件行，配置里指向未知适配器
    // 的通道此刻才判——仍是未知 = 配置错误 fail-loud（throw → 装配终检拦）。
    // inbound 行不在集（被停用）= 跳过。
    if (derived.rowIds.includes('inbound')) {
      (ctx.get('inbound', false) as { settleAdapters(): void } | undefined)?.settleAdapters();
    }



    // ③ web 表面（user 桩 + webui + web-api）——同一 ctx：与宿主服务行同树
    //（user 桩复用 ② 前建好的实例——群行已持其写面）
    web = await attachWebSurface(ctx, { ...ringOptions, user });
    fibers.push(...web.fibers);

    // ---- 装配终检（cr-542；壳 boot 同款语义）：PENDING fiber 的 await 立即
    // 返回不报错——统一排空后断言 ACTIVE，行集矛盾（依赖行被显式排除/目录
    // 漂移/装配序缺口）fail-loud，不留静默半激活面。
    for (const fiber of fibers) await fiber;
    for (const fiber of fibers) {
      if (fiber.state !== FiberStates.ACTIVE) {
        throw new Error(
          '宿主行 <' + fiber.name + '> 装配后未激活（PENDING——依赖行不在行集：行集闭包缺口或被显式排除）',
        );
      }
    }
  } catch (err) {
    // fail-loud 不留半态：已装 fiber 逆序收割 + 邮局关闭（端口/监听不泄漏——
    // 装配失败后重试不应撞占用）
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
    await po.close();
    throw err;
  }

  // ---- 数据根分层 doctor（契约 = docs/design/assembly/data-root-layers.md）：顶层
  // 未知项 warn——「清投影连源数据一起清」类事故的前置哨兵。只 warn 不拒启。
  for (const name of auditDataRootLayers(dataRoot)) {
    hostLog('W', 'host', '数据根顶层未知项「' + name + '」——不在分层契约内（docs/design/assembly/data-root-layers.md）');
  }

  // ---- 系统事件日志（cr-1182 批1）：装配终检通过 = 宿主本代就绪——
  // append-only 落 host-boot 事件（壳侧 ac-env-pulse 按水位读 delta 注入）。
  // 行集指纹与上一代比对：不同 → 先追加 rowset-changed（增删摘要）。fail-soft。
  {
    const { appendSystemEvent, rowsetFingerprintOf, lastHostBootRowsetFp } = await import('ac-system-events');
    const fp = rowsetFingerprintOf(derived.rowIds);
    const prevFp = lastHostBootRowsetFp(dataRoot);
    if (prevFp !== undefined && prevFp !== fp) {
      // 上一代行集已不可得（boot 派生即本代），diff 摘要退化为指纹标注——
      // 变化事实本身由指纹不等承载
      appendSystemEvent(dataRoot, 'rowset-changed', { rowsetFp: fp, summary: '宿主换代伴随行集变化（指纹 ' + prevFp + ' → ' + fp + '）' });
    }
    appendSystemEvent(dataRoot, 'host-boot', { pid: process.pid, rowsetFp: fp });
  }

  // ---- viewer 投影对账自愈（cr-973 退役）：终稿层 = agent 域账本读时
  // 投影（projectUserReplay），viewer 不再物化——「清 viewer 树自愈」成为
  // 读面固有属性，boot 无需补建。 ----

  // ---- 开发者模式开关（cr-1097）：config 全局设置键（键名与「通用」面板声明
  // 同源——ac-host-rows global-config，cr-1684），宿主拉壳时合成 AGENTCHAT_DEV_MODE
  // 注入壳 env（壳侧系统域双禁默认表不注入）。UI 经 config/set 写入 →
  // 宿主进程内 ctx.config 热更 → 每次 ensureAgent 现取——新拉壳即时生效，
  // 已活壳不受影响（重启壳切换）。 ----
  const devModeOf = (): boolean =>
    (ctx.get('config', false) as { get<T>(key: string, fallback?: T): T | undefined } | undefined)
      ?.get<boolean>(DEV_MODE_CONFIG_KEY, false) === true;

  // ---- 编排面（cr-551）：supervise 句柄池 + 按需拉起 + re-tap ----
  // boot 即接线邮局 ensure 钩子：不可达来信 → 落箱 → 拉壳 → adopted 转投。
  const orchestrate = options.orchestrate ?? true;
  let supervisionReadyAt: string | undefined;
  const supervisors = orchestrate
    ? createOrchestrator({
        dataRoot,
        catalogFile: options.catalogFile,
        bootFile: ANCHORS.shellBoot,
        postOffice: po,
        // D5 边 2 常态化（cr-612）：壳 argv 注入宿主入口/端口——邮局失联时壳侧复活
        hostBoot: path.resolve(HERE, 'boot.ts'),
        hostPort: web.port,
        tap: (agentId, hint) => web.tapAgent(agentId, hint),
        devModeOf,
        // cr-1984：监护事件进进程内事件面（ac-alerts 订阅——壳崩溃 / 判死告警源；
        // 事件目录 apps/host/events.ts）
        onSuperviseEvent: (event) => ctx.emit('host/supervise-event', event),
        ...(options.mockProvider === true ? { mockProvider: true } : {}),
        ...(options.adopt !== undefined ? { adopt: options.adopt } : {}),
      })
    : null;
  if (supervisors !== null) {
    po.setEnsureHook(supervisors.ensureHook);
    shellPort.port = supervisors; // 壳内服务面端口就绪（惰性 getter 已注入 web 面）
    orchestratorRef.handle = supervisors; // cr-648：restart_shell 重拉钩子迟绑定
    // cr-651：restart_host 换代窗口内发出的 restart_shell 重拉请求会随旧宿主
    // 丢失（壳侧已落复活标记）——boot 扫标记兜底重拉（cr-663 单一仲裁/TTL，
    // 语义见 sweepRestartShellMarkers）。
    sweepRestartShellMarkers({
      dataRoot,
      ensureAgent: (agentId) => supervisors.ensureAgent(agentId).then(() => undefined),
    });
    // cr-734/735：待答提问拉壳——提问通知链住父壳，壳不起则 pending ask
    // 死信。延迟 15s + 串行：boot 期接管探活与并发拉壳会撞出双 spawn
    // 竞态（cr-962 现场；延迟避开 boot 期并发互拖）。
    const askParents = pendingAskParentIds(dataRoot);
    if (askParents.length > 0) {
      const wake = setTimeout(() => {
        void (async () => {
          for (const agentId of askParents) {
            try {
              await supervisors.ensureAgent(agentId);
            } catch (e: unknown) {
              hostLog('E', 'host', '待答提问拉壳失败（' + agentId + '）：' + String(e));
            }
          }
        })();
      }, 15_000);
      if (typeof wake.unref === 'function') wake.unref();
    }
    // cr-967 换代壳完整接管（替代 cr-659 降级收复）：boot 扫 activation.lock
    // 探活——活壳建 socket-only 句柄入池，心跳判死/idle 收割/崩溃感知/按需
    // 重拉全链就位（可达登记 + re-tap + 滞留信冲刷走 adopted 同链；在途 run
    // 收束对账沿用 cr-748 poller）。
    const adoptedCount = await supervisors.adoptLiveShells();
    if (adoptedCount > 0) {
      hostLog('I', 'host', '换代壳接管 ' + adoptedCount + ' 个（socket-only 句柄入池——监护全链就位）');
    }
    // 接管扫描完成时戳（D2/cr-968）：host-facts adoptedAt = 壳侧让路判定
    // 证据——新宿主监护全链就位后，活壳的 host-revive 复活职责免除。
    supervisionReadyAt = new Date().toISOString();
    // cr-748 状态对账：poller 挂编排面（订阅驱动起停）。对账 run-settled →
    // run/settled 前端帧（cr-976 B 案帧形——与 ledger-event 投影同形：丢帧的
    // run 经对账面补投收束三件套：清 busy + 权威行重拉；text 缺席，终稿以
    // 重拉的权威行为准；seq 缺席——对账面无行级锚，前端按会话幂等收敛）；
    // 广播无连接时帧丢弃（B3 瞬态语义同款——对账面不承诺持久）。
    poller = createShellStatePoller(supervisors);
    pollerRef.snap = () => poller?.snapshot() ?? null; // cr-824 批二：镜像端口回填
    // cr-885 周期兜底：poller 惰性节拍顺带冲刷 outbox（非空即 flush——重投由
    // 壳侧 requestId 幂等去重 cr-250 承载，安全）。转投触发面此前只挂 adopted
    // 事件，peek 可达恢复（shell-emerged）与投递失败的恢复链都不冲刷——滞留
    // 信要等偶然事件救出（现场：creator 滞留 18 分钟靠 news 定时信顺带 flush）。
    // flushOutbox 自摘死端点可达项，空箱快路径 = list() 一次 readdir，开销可忽略。
    poller.onEvent(() => { void po.flushOutbox(); });
    poller.onEvent((event) => {
      if (event.type !== 'run-settled') return;
      hostLog('I', 'poller', 'run-settled 对账（' + event.agentId + '，' + event.runId + '，finish=' + event.finish + '）');
      ctx.webServer.broadcast('run/settled', {
        args: [{
          agent: event.agentId,
          conversationId: event.conversationId,
          run: event.runId,
          finish: event.finish,
          text: '',
        }],
      });
    }); // 退订面丢弃——订阅随宿主生命周期，dispose 统一收
  }

  // ④ agent-admin（写侧 RPC 编排——inject ['webServer','agents']：两服务同树才激活）。
  // 预览面注入（cr-552）：编排面在场时经控制帧往返壳内干跑（ensureAgent 按需
  // 拉起壳——预览请求即触发链）；orchestrate:false 时缺席 = system-prompt/
  // assembly 读面 fail-loud（六 CRUD 方法照常——良定义降级）。装配在编排面
  // 创建后（supervisors 引用就位），终检仍覆盖本行。
  if (mounted.has('agent-admin')) {
    const adminFiber = ctx.plugin(makeAgentAdminRow({
      adminPreview: supervisors !== null ? createAdminPreview({ orch: supervisors }) : undefined,
      dataRoot, // cr-1209：会话面级联锚点（删 agent 清树外会话面）
    }));
    fibers.push(adminFiber);
    await adminFiber;
    if (adminFiber.state !== FiberStates.ACTIVE) {
      throw new Error('宿主行 <agent-admin> 装配后未激活（PENDING——webServer/agents 依赖不在树）');
    }
  }

  // cr-806：宿主事实源落盘（pid/port/bootAt）——restart_host 回执的探测锚点。
  // 写在 return 前（装配终检通过 = web 端口已定）；换代后新 pid 覆写同文件，
  // Agent 读 pid 变化即知换代完成。尽力面：写失败不阻塞 boot。
  try {
    fs.mkdirSync(path.join(dataRoot, '.runtime'), { recursive: true });
    fs.writeFileSync(
      path.join(dataRoot, '.runtime', 'host-facts.json'),
      JSON.stringify({
        pid: process.pid, port: web.port, bootAt,
        // 接管完成时戳（D2）——orchestrate:false 诊断形态缺席（无监护面即无免除语义）
        ...(supervisionReadyAt !== undefined ? { adoptedAt: supervisionReadyAt } : {}),
      }, null, 2),
      'utf-8',
    );
  } catch { /* 尽力面：写失败不阻塞 boot */ }

  // ---- restart_host 完成通知（cr-1097 配套）：上一代宿主退出前落盘的
  // 标记 → 本代 boot 完成（监护面就绪 + web 起监听）即向请求方会话投
  // 「宿主已重启」机制信——restart_shell「已重启」通知（cr-658）同款模式，
  // Agent 无需再自查 healthz/host-facts。投递经 po.dispatch：壳按需拉起
  // 由 ensureHook 承载（活壳恒在场——restart_host 不杀壳，直投快路即可）。
  // 标记读后即删（换代一次一兑现，重启失败不重投——失败时宿主不 boot 到此）。 ----
  try {
    const notifyFile = path.join(dataRoot, '.runtime', 'restart-host-notify.json');
    const raw = JSON.parse(fs.readFileSync(notifyFile, 'utf-8')) as
      | { sender?: unknown; conversationId?: unknown }
      | null;
    fs.rmSync(notifyFile, { force: true });
    // 保留字端点闸（cr-1553）：旧标记可能携带 to=user/host（cr-1547 探针现场）
    // ——事件信封无 user 收信面，照投即死信每拍重投。无 Agent 可通知 = 跳过。
    if (raw !== null && typeof raw.sender === 'string' && raw.sender !== '' && !isReservedEndpointId(raw.sender)) {
      const { makeEventEnvelope, issueRequestId } = await import('ac-envelope-core');
      // uuid = 会话键原值（cr-1099 现场修正）：机制信复用原会话桶——uuid 前缀
      // 形态会被壳当新会话键开孤儿桶（通知进不了原上下文）。
      // cr-1520：「宿主已重启」是事件（origin:'mechanism'）——此前凑 sender = 桶对端
      // （cr-1099 / restartNoteSender 同款裁决）是为绕 participants 校验 + 保 KV
      // 前缀；事件信封无 sender 位、落账形态由类型保证，凑法随之退役。
      const conv = typeof raw.conversationId === 'string' && raw.conversationId !== ''
        ? raw.conversationId
        : undefined;
      const dispatched = await po.dispatch(makeEventEnvelope({
        uuid: conv ?? raw.sender,
        requestId: 'restart-host-notify-' + issueRequestId(),
        to: raw.sender,
        origin: 'mechanism',
        text: '宿主已重启完成（restart_host 已兑现）：宿主行集与运行时状态已重载（新代 pid ' + process.pid + '，web 端口 ' + web.port + '）。重启前发起的 run 已自然收束，其终稿与完整工具轨迹都在上下文中——直接按终稿中的下一步继续任务即可，勿重做已完成步骤。',
        // cr-1543：显式 steer——通知到达时原 run 多数仍 busy（Agent 会自己查换代
        // 结果），并入在途 run 省一次唤醒（cr-1099 的「被当素材消费」正是所要）；
        // idle 时 steer/queue 同为开新轮，无差别。
        delivery: 'steer',
      }));
      // 日志按真实通道（cr-1553）：outbox = 滞留待壳拉起，rejected = 永久拒收
      // ——此前一律记「已投递」失真。
      const channel = dispatched[0]?.channel;
      if (channel === 'rejected') {
        hostLog('W', 'host', 'restart_host 完成通知被拒收（to=' + raw.sender + '）：' + String(dispatched[0]?.reason));
      } else {
        hostLog('I', 'host', 'restart_host 完成通知已投递（sender=' + raw.sender
          + (channel === 'outbox' ? '，滞留待壳拉起' : '') + '）');
      }
    }
  } catch { /* 尽力面：标记缺席/投递失败不阻塞 boot */ }

  return {
    ctx,
    rowIds: derived.rowIds,
    web: { user: web.user, port: web.port, tapAgent: web.tapAgent, untapAgent: web.untapAgent },
    po,
    supervisors,
    poller,
    fibers,
    async close(opts: { reapShells?: boolean } = {}) {
      // 壳收割（cr-705）：supervisors.close() 只停监护循环不杀壳（detached
      // /host-revive 设计），但 close() 的调用语义是「宿主进程收面」——测试
      // teardown 直接 bootHost→close 后壳仍持有数据根句柄，成为 workspace/test
      // EPERM 残留源。close 时逐句柄优雅停 + 兜底强杀，宿主侧零残留。
      // reapShells:false（cr-813）：宿主换代路径（restart_host）专用——收割
      // 会打断在途 run（provider dispose 裸 abort → mid-run 被杀、终态误标
      // error「This operation was aborted」）+ 壳退码 0 使 warden 判 done
      // 不重拉，双重破坏 restart_host 的保壳保 run 语义。换代靠活壳
      // host-revive 探测复活 + 新宿主 adoptLiveShells 完整接管，壳不随宿主死。
      if (opts.reapShells === false) {
        poller?.dispose();
        supervisors?.close(); // 仅停监护循环——detached 壳交活壳复活链
        web.closeTaps();
        for (const fiber of [...fibers].reverse()) {
          if (fiber.uid !== null) await fiber.dispose();
        }
        await po.close();
        return;
      }
      poller?.dispose(); // cr-748：先停轮询（后续收割不再产生对账事件）
      // cr-1984 验收 中-2：告警行先于收割停源——收割打断在途 run 的 aborted 收束不得记成 run-error + 投判定信
      //（alerts 行 dispose 在收割之后、邮局之前，靠序不可靠；显式 stop 幂等，行缺席则跳过）
      (ctx as { alerts?: { stop(): void } }).alerts?.stop();
      if (supervisors !== null) {
        for (const handle of supervisors.handles().values()) {
          try { await handle.shutdown(); } catch { try { handle.kill(); } catch { /* 已退出 */ } }
        }
        supervisors.close();
      }
      web.closeTaps();
      for (const fiber of [...fibers].reverse()) {
        if (fiber.uid !== null) await fiber.dispose();
      }
      await po.close(); // 邮局归 boot 统一收（注入不双收）
    },
  };
}

/** web 面行（boot 承担装配——web-server 先行 + webui/web-api 随 web 表面 + 邮局编排件
 * + agent-admin 写侧 RPC 编排（依赖 webServer 与 agents 两服务）） */
const WEB_RING_ROWS = new Set(['web-server', 'webui', 'web-api', 'post-office', 'agent-admin']);

/**
 * 宿主面插件行装配（cr-1913）：安装目录 manifest.entry 动态 import → 装载
 * 边界守卫（官方命名空间冒充拒载 + fiber 名钉死 manifest.name——与壳侧
 * assemblePluginRow 同一道闸，实现同源 ac-plugin-core）→ cordis Plugin。
 * 宿主面门禁已在 fit 前置（声明 host ∧ registry 人审授予）——走到这里的行
 * 都是人签放行的可信代码。
 */
async function assembleHostPluginRow(row: RowDescriptor): Promise<Plugin> {
  if (row.path === undefined || Array.isArray(row.path)) {
    throw new Error('插件行 path 非法（须为单安装目录）：' + row.id);
  }
  const installDir = row.path;
  const manifest = JSON.parse(fs.readFileSync(path.join(installDir, 'manifest.json'), 'utf-8')) as { entry?: unknown; name?: unknown };
  const entry = typeof manifest.entry === 'string' && manifest.entry !== '' ? manifest.entry : 'index.ts';
  const mod = await import(pathToFileURL(path.join(installDir, entry)).href) as unknown as Plugin;
  const manifestName = typeof manifest.name === 'string' && manifest.name !== '' ? manifest.name : row.id;
  return guardPluginModule(mod, manifestName) as unknown as Plugin;
}
/** 宿主自有形态行（非 cordis 装配）：guardian = per 壳 ShellWarden 编排件；
 * preset-builtin = 静态数据行（模板配置集由 agents 编辑面直读——裁决簿〈注册表解体〉）。 */
const HOST_OWN_ROWS = new Set(['guardian', 'preset-builtin']);

// ---- CLI 直跑 ----
if (path.resolve(process.argv[1] ?? '') === path.resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const argOf = (name: string): string | undefined => {
    const i = args.indexOf('--' + name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const dataRoot = argOf('data-root') ?? (process.env.AGENTCHAT_DATA_ROOT !== undefined && process.env.AGENTCHAT_DATA_ROOT !== '' ? process.env.AGENTCHAT_DATA_ROOT : undefined);
  if (dataRoot === undefined) {
    console.error('用法：node --experimental-strip-types boot.ts --data-root <dir> [--catalog <file>] [--port <n>]（或 AGENTCHAT_DATA_ROOT env）');
    process.exit(2);
  }
  // cr-557：换轨后本入口即新宿主——旧布局数据根必须 fail-loud 拒启。
  // cr-556 事故现场：用户停旧宿主后顺手 `pnpm dev`，新宿主静默绑上未迁移的
  // workspace/home（旧 credentials.json 单文件布局），一边往旧根写状态、一边
  // 让封存 rename 撞 EBUSY。判据：旧布局标志 credentials.json 在、新布局
  // credentials/ 缺（新架构恒不写 credentials.json，迁移后自然两者不共存）。
  if (fs.existsSync(path.join(dataRoot, 'credentials.json')) && !fs.existsSync(path.join(dataRoot, 'credentials'))) {
    console.error('[host] 数据根仍是旧架构布局（有 credentials.json、无 credentials/）：' + path.resolve(dataRoot));
    console.error('[host] 8.9 切换未完成——旧宿主请用 pnpm dev:legacy；迁移完成后再走新入口。');
    process.exit(78); // 启动期失败：supervisor 协议里 78 = 不重拉
  }

  // D5 边 2（cr-612）：boot 清停机戳（重新武装壳侧复活职责——上一代优雅
  // 退出写的戳只辖那一次停机）；优雅退出（SIGINT/SIGTERM——用户有意停机 /
  // supervisor 换代）写戳让壳侧 stand down，硬崩溃无戳 → 活壳复活本宿主。
  const stampPath = path.join(path.resolve(dataRoot), '.runtime', 'host-stopped');
  const hostRef: Array<Awaited<ReturnType<typeof bootHost>> | undefined> = [];
  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  fs.rmSync(stampPath, { force: true });
  const writeStopStamp = () => {
    try { fs.writeFileSync(stampPath, new Date().toISOString(), 'utf-8'); } catch { /* 尽力面 */ }
    process.exit(0);
  };
  process.on('SIGINT', writeStopStamp);
  process.on('SIGTERM', writeStopStamp);

  // 静态面（cr-558）：缺省托管本仓 UI 构建产物——旧宿主在 3830 是带 SPA 的，
  // 新宿主不接静态面就等于「切换后浏览器打不开」。--static-dir 可覆盖
  //（覆盖序：--static-dir > AGENTCHAT_STATIC〔bundle 形态〕> 仓库相对缺省）。
  const staticDir = path.resolve(argOf('static-dir') ?? ANCHORS.staticDir);
  const hasStatic = fs.existsSync(path.join(staticDir, 'index.html'));
  if (!hasStatic) {
    console.warn('[host] 静态面缺席（' + staticDir + '\index.html 不存在）——只有 WS/RPC，浏览器打开是 404');
    console.warn('[host] 先 pnpm --filter ac-ui-app build 生成 dist');
  }
  // 安全重启宿主（cr-629 restart_host；cr-630 修正）：graceful 收面 →
  // exit 42，拉起恒归活壳（D5 边 2 裁决：任意宿主死亡 → 活壳是常态复活
  // 执行者；supervisor 仅兜「宿主+壳同死」）。恒不写停机戳——戳语义 = 用户
  // 有意停机/supervisor 换代（cr-612），借戳压壳 stand down 是单点故障
  //（supervisor 未拉起则宿主永死）。supervisor 在场时它是快路（42 = 固定
  // 小延迟重拉），活壳探测是兜底；两者竞态由既有防线收敛（O_EXCL 壳间
  // 仲裁 + cr-619 strict EADDRINUSE 后到者可读退出 78）。
  const restartHost = (host: Awaited<ReturnType<typeof bootHost>>, sender: string): void => {
    hostLog('I', 'host', '收到 restart_host 请求（sender=' + sender + '）——graceful 重启（exit 42，活壳/监护拉回）');
    setTimeout(() => process.exit(42), 8_000).unref(); // 收面兜底：close 链异常不吊死重启
    // reapShells:false（cr-813）：换代不收割壳——收割会打断在途 run 且壳退 0
    // 不重拉，破坏保壳保 run（restart_host 核心语义，cr-629）。
    void host.close({ reapShells: false }).finally(() => process.exit(42));
  };
  void bootHost({
    dataRoot,
    catalogFile: argOf('catalog') ?? ANCHORS.catalogFile,
    port: argOf('port') !== undefined ? Number(argOf('port')) : undefined,
    onRestartRequest: (sender) => {
      if (hostRef[0] !== undefined) restartHost(hostRef[0], sender);
    },
    // 诊断档（config-write-smoke 同族）：--mock-provider 在场即壳 argv 注入 mock
    ...(args.includes('--mock-provider') ? { mockProvider: true } : {}),
    ...(hasStatic ? { staticDir } : {}),
  }).then((host) => {
    hostRef[0] = host;
    hostLog('I', 'host', 'boot 完成：' + host.rowIds.length + ' 行装配（cordis 面），web 端口 ' + host.web.port);
    // cr-1457 定时面启动自检：异步（不阻塞 boot），断档 → 落 health.json + 全局系统事件。
    // 「断档可能是常态，但断档不被发现不可接受」——此前 13:00–15:24 静默 2h24m 无人察觉。
    runTimerHealthCheck(dataRoot, hostLog);
  }).catch((err: unknown) => {
    // 数据根单写者（IPC 命名管道）或端口被占 = 这个根上已经有宿主在跑。
    // 裸栈会让人以为「切换坏了」——给可读结论 + 该往哪走（cr-560 现场）。
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'EADDRINUSE') {
      console.error('[host] 这个数据根已经有宿主在跑（IPC 管道或端口被占）：' + path.resolve(dataRoot));
      console.error('[host] 一个数据根只允许一个宿主——先停掉旧实例（3830 端口 / supervisor 那个控制台），或换 --data-root 指向别处。');
      console.error('[host] pnpm dev 已是被监护形态（supervisor 快路重拉）；dev:fg 是无监护前台直跑，两者只能开一个。');
      process.exit(78); // 启动期失败：supervisor 协议里 78 = 不重拉
    }
    console.error('[host] boot 失败：', err);
    process.exit(1);
  });
}

/**
 * restart-shell 复活标记扫描（cr-651 换代窗口兜底 + cr-663 单一仲裁）。
 * 纯域可测：ensureAgent / 时钟 / 告警面注入；盘上事实（标记、activation.lock）
 * 用真实 fs（sandbox 数据根）。
 *
 * 语义：
 *   · activation.lock 持有者活 = 已有壳，跳过（锁 = 重拉唯一事实）；
 *   · 领取原子性：标记 rename 成 <agentId>.<pid>.claimed 再拉起——撞名即
 *     他宿主已领，跳过；拉起失败回滚原名（回滚失败留 TTL 清扫）；
 *   · TTL 10min：过期标记丢弃 + 领取者死亡的陈旧 .claimed 清扫（新壳
 *     永不起来时不再每次 boot 白拉）；
 *   · 兑现与自清归新壳 boot（认 .json 与 .claimed 两种名形态——cr-658
 *     conversationId 注入不因领取丢）。
 */
export function sweepRestartShellMarkers(input: {
  dataRoot: string;
  ensureAgent: (agentId: string) => Promise<unknown>;
  now?(): number;
  onError?(msg: string): void;
}): void {
  const markerDir = path.join(input.dataRoot, '.runtime', 'restart-shell');
  const ttlMs = 10 * 60_000;
  const now = input.now ?? Date.now;
  const err = input.onError ?? ((msg: string) => { process.stderr.write(msg + '\n'); });
  let names: string[] = [];
  try { names = fs.readdirSync(markerDir); } catch { return; /* 无标记目录 */ }
  for (const name of names) {
    if (name.endsWith('.claimed')) {
      // 陈旧领取（领取者宿主死亡）：超 TTL 即删；未超 = 他宿主在拉，不动
      try {
        const st = fs.statSync(path.join(markerDir, name));
        if (now() - st.mtimeMs > ttlMs) fs.rmSync(path.join(markerDir, name), { force: true });
      } catch { /* 已收 */ }
      continue;
    }
    if (!name.endsWith('.json')) continue;
    const agentId = name.slice(0, -'.json'.length);
    const markerPath = path.join(markerDir, name);
    let markerAgeMs = 0;
    let markerRaw = '';
    try {
      markerRaw = fs.readFileSync(markerPath, 'utf-8');
      const raw = JSON.parse(markerRaw) as { at?: unknown };
      const at = typeof raw.at === 'string' ? Date.parse(raw.at) : Number.NaN;
      if (Number.isFinite(at)) markerAgeMs = now() - at;
    } catch { /* 坏标记按无时戳处理（不 TTL 丢弃——保守拉一次） */ }
    if (markerAgeMs > ttlMs) {
      fs.rmSync(markerPath, { force: true });
      err('[host] restart_shell 标记超时丢弃（' + agentId + '，age=' + Math.round(markerAgeMs / 1000) + 's）');
      continue;
    }
    const lock = readActivationLock(path.join(input.dataRoot, 'agents', agentId));
    if (lock !== null) {
      let alive = false;
      try { process.kill(lock.pid, 0); alive = true; } catch { /* holder 已死 */ }
      if (alive) continue;
    }
    // O_EXCL 原子领取（cr-663 实测修正）：rename 在 Windows 上并发对同一
    // 源可双双「成功」（MoveFileExW 竞态——复现脚本 c1-double-pull-repro
    // 实锤）；wx 独占创建须用**共享领文件名**（<agentId>.claimed，不带 pid
    // ——各开各名不相斥）才与 activation.lock / host-revive.lock 同款原子。
    // 领文件承载标记原文（壳 boot 自清读它注入 cr-658 conversationId）。
    const claimedPath = path.join(markerDir, agentId + '.claimed');
    try {
      if (markerRaw === '') markerRaw = fs.readFileSync(markerPath, 'utf-8'); // 已被他者收走则此读抛 ENOENT
      const fd = fs.openSync(claimedPath, 'wx');
      fs.writeFileSync(fd, markerRaw, 'utf-8');
      fs.closeSync(fd);
    } catch { continue; /* 他宿主已领（EEXIST）/ 标记已收走（ENOENT） */ }
    fs.rmSync(markerPath, { force: true });
    void input.ensureAgent(agentId).catch((e: unknown) => {
      err('[host] restart_shell 标记重拉失败（' + agentId + '）：' + String(e));
      try {
        fs.rmSync(claimedPath, { force: true });
        fs.writeFileSync(markerPath, markerRaw, 'utf-8');
      } catch { /* 回滚失败留 TTL 清扫 */ }
    });
  }
}

function reconcilePresets(dataRoot: string, templatesDir: string): void {
  const agentsDir = path.join(dataRoot, 'agents');
  let dirs: fs.Dirent[] = [];
  try { dirs = fs.readdirSync(agentsDir, { withFileTypes: true }); } catch { return; }
  for (const d of dirs) {
    if (!isPresetId(d.name)) continue;
    const key = presetTemplateKeyOf(d.name)!;
    const dir = path.join(agentsDir, d.name);
    // 活体 config 读面 = presetLiveConfigOf（readAgentConfig 投影、rows 换为菜单
    // defs 清单去骨架——cr-1995 与 origin.configHash 写面同口径；缺席 = reconcile
    // 内部按重建处理）
    const liveConfig = presetLiveConfigOf(dataRoot, d.name);
    const liveDocs: Record<string, string> = {};
    const template = readTemplate(key, templatesDir);
    const names = new Set<string>((template?.docs ?? []).map((doc) => doc.name));
    try {
      for (const f of fs.readdirSync(dir)) {
        if (DOC_NAME.test(f)) { names.add(f); }
      }
    } catch { /* 目录缺席 = 无文档 */ }
    for (const name of names) {
      try { liveDocs[name] = fs.readFileSync(path.join(dir, name), 'utf-8'); } catch { /* 缺席即不在 */ }
    }
    // 活体技能现状（盘上全量扫描——cr-879 reconcile 判定输入）
    const liveSkills = readAgentSkills(dataRoot, d.name);
    const result = reconcilePresetOrigin({
      agentId: d.name,
      templateKey: key,
      liveConfig,
      liveDocs,
      liveSkills,
      origin: readOrigin(dataRoot, d.name),
      currentTemplate: template,
    });
    if ('baseline' in result) {
      writeOrigin(dataRoot, d.name, result.baseline);
    } else if ('follow' in result) {
      const follow = result.follow;
      // cr-1004 批2：模板升级跟随 = 显式 rebase（follow.config 的 rows 白名单
      // 按当前出厂目录重新差量化；cr-1067 基线戳退役后无 stamp 面）
      writeAgentConfig(dataRoot, follow.config);
      for (const doc of follow.overwriteDocs) {
        const docFile = path.join(dir, doc.name);
        const docTmp = docFile + '.tmp';
        fs.writeFileSync(docTmp, doc.content, 'utf-8');
        fs.renameSync(docTmp, docFile);
      }
      // 技能跟随（cr-879）：判定已确证未编辑 → overwrite 落盘
      materializeTemplateSkills(dataRoot, d.name, follow.overwriteSkills, true);
      // cr-1995：configHash 取落盘后的读面形态——经 recordOriginOf 读回记
      recordOriginOf(dataRoot, d.name, key, follow.hash, follow.overwriteDocs, follow.overwriteSkills);
      const docCount = String(follow.overwriteDocs.length);
      const skillCount = String(follow.overwriteSkills.length);
      hostLog('I', 'host', '预设模板升级跟随：' + d.name + ' ← ' + key + '（config 重物化 + ' + docCount + ' 文档 + ' + skillCount + ' 技能覆盖）');
    } else if ('notice' in result) {
      hostLog('W', 'host', '预设模板升级提示：' + result.notice);
    }
  }
}

/**
 * 子 Agent 待答提问拉壳扫描（cr-734）。提问通知链（watch / boot 对账 /
 * 重试）全住父壳进程，而壳是按需拉起形态——重启后用户不发消息则父壳
 * 永不 boot，pending ask 成死信。boot 扫 children 域 interactions.jsonl
 * 的 pending ask_questions（last-wins per id——reply 追加行覆盖旧 pending
 * 态，同 ac-shell-subagent pendingAskOf 口径），命中即 ensureAgent(父)；
 * 幂等归 orchestrator（活壳在场即无副作用），壳起后对账链自行投递。
 * 与 restart-shell 标记扫描同族：盘上事实 → 拉壳。
 */
export function pendingAskParentIds(dataRoot: string): string[] {
  const agentsDir = path.join(dataRoot, 'agents');
  let agents: fs.Dirent[] = [];
  try { agents = fs.readdirSync(agentsDir, { withFileTypes: true }); } catch { return []; /* 无 agents 域 */ }
  const out: string[] = [];
  for (const a of agents) {
    if (!a.isDirectory()) continue;
    const childrenDir = path.join(agentsDir, a.name, 'children');
    let children: fs.Dirent[] = [];
    try { children = fs.readdirSync(childrenDir, { withFileTypes: true }); } catch { continue; }
    for (const c of children) {
      if (!c.isDirectory()) continue;
      let text: string;
      try { text = fs.readFileSync(path.join(childrenDir, c.name, 'interactions.jsonl'), 'utf-8'); } catch { continue; }
      // last-wins per id（避免旧 pending 行 + 后续 answered 行的假阳性拉壳）
      const byId = new Map<string, boolean>();
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        try {
          const r = JSON.parse(line) as { id?: unknown; kind?: unknown; state?: unknown };
          if (typeof r.id === 'string') byId.set(r.id, r.kind === 'ask_questions' && r.state === 'pending');
        } catch { /* 撕裂行跳过 */ }
      }
      if (![...byId.values()].some(Boolean)) continue;
      out.push(a.name);
      break; // 同父多子一份——壳起后对账扫全部物化子
    }
  }
  return out;
}
