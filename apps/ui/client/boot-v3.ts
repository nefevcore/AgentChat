// ============================================================
// boot-v3.ts —— 壳 v3 装配序列（webui-v3 §4.1）
//
// 通道装载 → wire 装载：GET /api/ui/wire（全量幂等）→
//   ClientModuleSystem（lazy CJS 模块表 + 种子词表）逐行物化 →
//   default export 插件对象 ctx.plugin → 席位渲染。
//   种子词即解析面：跨行引用一律经 <pkg>/client/api 种子，wire 行只按行 id 物化。
// 更新 = WS wire/graph 帧 / 宿主换代重连（rpc-wire 同通道）→ 重拉全量 wire
//   与上次比对：非隔离行集合或 entry 变化（新增 · rev 变化 · 移除）= 整页
//   重 boot（就地重物化对带 Service 的行不成立：新实例是无人启动的空状态，
//   装配序列即生命周期）；isolated 行 rev 变化 = 重建 iframe；纯样式行就地应用。
// 骨架 3 件 in-bundle 直载（协议持有者）；isolated 行走 isolated-host-v3
//（sandbox iframe 独立模块表 + 自含产物——不进主文档物化面）。
// ============================================================
import type { ClientContext, ClientPluginObject } from 'ac-client-runtime';
import { createClient, traceSwitch } from 'ac-client-runtime';
import type { Wire, WireRow } from 'ac-webui-core';
import { makeRpcHostPlugin, type RpcWire } from './rpc-host.ts';
import { skeletonPlugins, loadChannelCss } from './boot.ts';
import { registerThemeId } from 'ac-client-ui-theme/client';
import { skeletonSeedsV3 } from './seeds-v3.ts';
import { createClientModuleSystem, type ScriptLoader } from './module-system.ts';
import { loadIsolatedRowV3, type IsolatedRowHandle } from './isolated-host-v3.ts';
import { hostUrl } from './host-endpoint.ts';
import { applyFace, detectFace, type Face } from './mobile-face.ts';

/** 重 boot 推迟期间的重判间隔（流式窗口守卫末帧 2.5s + 本间隔 = 推迟上界） */
export const REBOOT_RETRY_MS = 1000;

export interface BootV3Options {
  /** rpc wire（域件公共依赖 ctx.rpc 的传输实现；缺省拒绝桩） */
  rpcWire?: RpcWire;
  /** wire 拉取（缺省 fetch /api/ui/wire；测试注入） */
  fetchWire?: () => Promise<Wire>;
  /** bundle 到达注入点（缺省 <script>；测试 fetch+eval） */
  loadScript?: ScriptLoader;
  /** 种子词表（缺省 skeletonSeedsV3()——壳活实例单源，v3 形态） */
  seeds?: Record<string, unknown>;
  /** 整页重 boot 动作（缺省 location.reload()；测试注入） */
  rebootPage?: () => void;
  /** 重 boot 推迟门：true = 此刻不刷、每 REBOOT_RETRY_MS 重判直到放行（缺省恒放行；
   *  main.ts 接流式窗口守卫） */
  rebootBlocked?: () => boolean;
  /** 面（缺省 detectFace()：壳桥在场 / ?face= → mobile；桌面 → desktop；测试注入） */
  face?: Face;
}

export interface BootV3Result {
  ctx: ClientContext;
  /** 装载结果（行 id → ok/err——逐条隔离，单行失败不拖垮其余） */
  channel: Map<string, 'ok' | 'err'>;
  /** 模块系统（测试/诊断面：import 取行物化 exports；更新语义不走它——见 reload） */
  modules: ReturnType<typeof createClientModuleSystem>;
  wire: Wire;
  /**
   * wire/graph 帧 / 宿主换代重连消费（§4.3.3 断连/更新语义：重拉全量 wire 与上次
   * 比对）。非隔离行集合或 entry 变化 = 整页重 boot（推迟期间基线不更新：页面仍跑
   * 旧行集，下次比对仍判需重 boot）；isolated 行 rev 变化 → 重建 iframe、移除 →
   * 回收；纯样式 / theme 行就地应用；其余零动作。
   */
  reload: () => Promise<void>;
}

async function defaultFetchWire(): Promise<Wire> {
  const res = await fetch(hostUrl('/api/ui/wire'), { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error('wire ' + res.status);
  return await res.json() as Wire;
}

/** 非隔离可装行身份集（id + entry URL）——页面行集变化的判据 */
function loadableKeys(rows: WireRow[]): Set<string> {
  return new Set(rows.filter((row) => !row.isolated && row.entry !== undefined).map((row) => row.id + '\0' + row.entry));
}

/** rows 中 id 对应 isolated 行的 entry（无 / 非隔离 / 无 entry = undefined） */
function isolatedEntryOf(rows: WireRow[], id: string): string | undefined {
  return rows.find((row) => row.id === id && row.isolated)?.entry;
}

/**
 * 壳 v3 装配序列：① createClient → ①.5 rpc host → ② 骨架 3 件 in-bundle
 * → ③ sealFactory → ④ wire 装载（模块表逐行物化 → ctx.plugin）。
 * 可测：options 注入 fetchWire/loadScript 后在 jsdom 内全链跑。
 */
export async function bootUiClientV3(options: BootV3Options = {}): Promise<BootV3Result> {
  const fetchWire = options.fetchWire ?? defaultFetchWire;
  // 移动面：拉取后按允许表裁行（boot 与 reload 同一口径——比对基线恒为裁后行集）
  const face = options.face ?? detectFace();
  const fetchFaced = async (): Promise<Wire> => {
    const sel = applyFace(await fetchWire(), face);
    if (sel.dropped.length > 0) traceSwitch('boot-wire', `面 ${face}：裁 ${sel.dropped.length} 行（${sel.dropped.join(',')}）`);
    return sel.wire;
  };
  const tWire = Date.now();
  const wire = await fetchFaced();
  traceSwitch('boot-wire', `wire 拉取 ${Date.now() - tWire}ms（${wire.rows.length} 行）`);
  const rowsById = new Map<string, WireRow>(wire.rows.map((r) => [r.id, r]));
  // 跨行引用一律经 <pkg>/client/api 种子（提供方声明面）；wire 行只按行 id 物化。
  const modules = createClientModuleSystem({
    seeds: options.seeds ?? skeletonSeedsV3(),
    rowOf: (id) => rowsById.get(id),
    ...(options.loadScript !== undefined ? { loadScript: options.loadScript } : {}),
  });

  // ① client runtime + ①.5 rpc host（先于一切域件——传输基座）
  const ctx = await createClient();
  const rejectWire: RpcWire = {
    call: () => Promise.reject(new Error('rpc wire 未接线（BootV3Options.rpcWire）')),
    onEvent: () => () => { /* 无事件源 */ },
    onOpen: () => () => { /* 无连接 */ },
    onAck: () => () => { /* 无 ack */ },
    onClose: () => () => { /* 无连接 */ },
    connected: () => false,
  };
  await ctx.plugin(makeRpcHostPlugin(options.rpcWire ?? rejectWire));

  // ② 骨架 3 件 in-bundle（await 序装载——形态壳占 root 出厂层）
  for (const plugin of skeletonPlugins) await ctx.plugin(plugin as ClientPluginObject);

  // ③ 出厂封印：此后 root 席位动态注册恒入低优层
  ctx.slots.sealFactory();

  // ④ wire 装载：模块表逐行物化（拓扑序 = wire 行序）→ ctx.plugin → 席位渲染。
  // 附加样式（styles 声明）走 link 注入（revision URL——重载不重复挂）。
  const channel = new Map<string, 'ok' | 'err'>();
  // 附加样式面（纯样式行含 theme 类——revision URL，重载不重复挂）+ theme 行
  // id 登记（registerThemeId——登记面 'classic' 缺省外词汇的单源；幂等）。
  // 独立小函数：boot 与 reload 同一应用面（新 theme 行经 reload 也能到达）。
  // isolated 行的 styles 仍注入主文档——隔离的是脚本执行，不是样式面
  const applyStylesAndThemes = (doc: Wire): void => {
    for (const row of doc.rows) {
      if (row.themeId !== undefined) registerThemeId(row.themeId);
      for (const st of row.styles ?? []) loadChannelCss(hostUrl(st));
    }
  };
  applyStylesAndThemes(wire);
  const loadable = wire.rows.filter((row) => !row.isolated && row.entry !== undefined);
  // 两段装载：先全到达（仅注册 factory——跨行 require 在物化期
  // 同步解析，届时全部 factory 已注册）；再按 wire 行序逐行物化
  for (const row of loadable) {
    try {
      await modules.ensure(row.id);
    } catch (error) {
      console.error(`[boot-v3] 行 bundle 到达失败（跳过）"${row.id}"：`, error);
      channel.set(row.id, 'err');
    }
  }
  for (const row of loadable) {
    if (channel.get(row.id) === 'err') continue;
    try {
      const t0 = Date.now();
      const mod = await modules.import(row.id) as { default?: unknown };
      const plugin = (mod as Record<string, unknown>)['default'] ?? mod;
      await ctx.plugin(plugin as ClientPluginObject);
      const ms = Date.now() - t0;
      // 装载耗时打点（诊断面：>300ms 的行进 [switch] 轨道——冷启慢时
      // 定位到具体行；traceSwitch 开关纪律同源，不新增日志面）
      if (ms > 300) traceSwitch('boot-row', `${row.id} 物化 ${ms}ms`);
      channel.set(row.id, 'ok');
    } catch (error) {
      console.error(`[boot-v3] 行装载失败（跳过）"${row.id}"：`, error);
      channel.set(row.id, 'err');
    }
  }
  // ④b isolated 档：sandbox iframe 自含装载 + 席位占位
  //（不进模块表/种子面——独立于主文档物化面）
  // entry 行判型（属性检查不收窄整对象——hostIsolatedRow 需要 entry 非空）
  const hasEntry = (row: WireRow): row is WireRow & { entry: string } => row.entry !== undefined;
  const isolatedHandles = new Map<string, IsolatedRowHandle>();
  const hostIsolatedRow = (row: WireRow & { entry: string }): boolean => {
    try {
      isolatedHandles.set(row.id, loadIsolatedRowV3(ctx, row));
      return true;
    } catch (error) {
      console.error(`[boot-v3] isolated 行装载失败（跳过）"${row.id}"：`, error);
      return false;
    }
  };
  for (const row of wire.rows) {
    if (!row.isolated || !hasEntry(row)) continue;
    channel.set(row.id, hostIsolatedRow(row) ? 'ok' : 'err');
  }

  // 整页重 boot（推迟门 + 重试）。非隔离行就地重物化对带 Service 的行不成立——
  // 新实例是无人启动的空状态（sessions.init() 等启动链只在 boot 跑一次，
  // 激活态随旧实例蒸发），装配序列即生命周期：行集变了就重走它。
  let rebootTimer: ReturnType<typeof setTimeout> | undefined;
  const rebootPage = options.rebootPage ?? ((): void => { location.reload(); });
  const requestReboot = (): void => {
    if (options.rebootBlocked?.() === true) {
      // 推迟期间每 REBOOT_RETRY_MS 重判；推迟中再来请求且已放行 → 立即刷
      rebootTimer ??= setTimeout(() => { rebootTimer = undefined; requestReboot(); }, REBOOT_RETRY_MS);
      return;
    }
    clearTimeout(rebootTimer);
    rebootPage();
  };
  const reload = async (): Promise<void> => {
    const next = await fetchFaced();
    const before = loadableKeys(wire.rows);
    const after = loadableKeys(next.rows);
    if (before.size !== after.size || [...after].some((key) => !before.has(key))) {
      requestReboot(); // 基线不动：重 boot 前页面仍跑旧行集，下次比对仍判需重 boot
      return;
    }
    // isolated 行：entry 换 = 重建 iframe（独立模块表无失效面——整档重建）；
    // 移除 = 回收。自含生命周期，不走重 boot。
    for (const row of next.rows) {
      if (!row.isolated || !hasEntry(row) || isolatedEntryOf(wire.rows, row.id) === row.entry) continue;
      isolatedHandles.get(row.id)?.cleanup();
      isolatedHandles.delete(row.id);
      channel.set(row.id, hostIsolatedRow(row) ? 'ok' : 'err');
    }
    for (const id of [...isolatedHandles.keys()]) {
      if (isolatedEntryOf(next.rows, id) !== undefined) continue;
      isolatedHandles.get(id)?.cleanup();
      isolatedHandles.delete(id);
      channel.delete(id);
    }
    applyStylesAndThemes(next); // 无 entry 变化也可能有新 theme 行（纯样式）
    rowsById.clear();
    for (const row of next.rows) rowsById.set(row.id, row);
    Object.assign(wire, next);
  };

  return { ctx, channel, modules, wire, reload };
}
