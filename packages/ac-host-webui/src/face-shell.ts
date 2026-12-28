// ============================================================
// face-shell.ts —— 壳内服务面的宿主 RPC 半边
//
// 读面分类：
//   · goal/get、todo/get、interaction/list、tasks/list|get = **盘直读**（truth 在盘上：
//     entries/{goal,todo}.json / interactions.jsonl / agents/<leadId>/tickets/*.json——壳不在场
//     100% 可靠，读操作不拉起壳）；投影复用 owning 包导出的纯函数，禁 webui 重写第二份。
//   · 其余（写动作 / 真壳内瞬态）走控制帧（stdin 行协议 → 壳
//     control() → ctrl.done 回执），编排面按需拉起壳（ensureAgent 幂等）。
//
// 时序：web 面先装配、orchestrator 后创建 → 端口经**惰性 getter**注入
//（boot 在创建编排面后回填），此处只按调用时刻取。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentDir, PROFILE_FILE, readAgentConfig, readAgentProfileAt, resolveToolNames } from 'ac-agents-core';
import { effectiveToolMode, narrowToolsByMode } from 'ac-agents';
import { pairKey } from 'ac-core-utils';
import { disclosureFor, projectToolSpec } from 'ac-tool-disclosure';
import { goalSnapshotOf } from 'ac-goal';
import { todoListOf } from 'ac-todo';
import { ReadOnlyJsonlDurableInteractionStore, type DurableInteraction } from 'ac-durable-interaction';
import { answerLines, answerPayload } from 'ac-ask-questions';
import { foldSession, foldViewRecords, metaSessionsDir, readSubcalls } from 'ac-ledger';
import { listAgentTickets, readAgentTicket, ticketStatusOf } from 'ac-host-rows';
import { PANEL_PRESENCE_FRAME, PANEL_PRESENCE_TTL_MS, parsePanelPresence } from 'ac-wire-format'; // 面板在场回报的入站载荷解析（cr-2120）
import type { Context } from '@agentchat/cordis';

interface WebFace {
  registerRpc(method: string, handler: (params: unknown) => unknown): void;
}

/** 编排面最小面（OrchestratorHandle 的结构子集——同 admin-preview 的接缝纪律） */
export interface ShellAdminPort {
  ensureAgent(agentId: string): Promise<{ control(frame: Record<string, unknown>): Promise<unknown> }>;
  /** 控制面统一入口（池外活壳经 socket manage 通道受控——在则优先） */
  control?(agentId: string, frame: Record<string, unknown>): Promise<unknown>;
  /** 盘上活壳清单（含宿主换代前拉起的孤壳；缺席 = 退化为句柄池枚举） */
  liveShellIds?(): string[];
  /** 活壳清单（jobs / interaction 这类「无 agentId 入参」的面按活壳枚举——
   *  只查已在跑的壳，不因一次查询拉起全部 Agent） */
  handles?(): Map<string, { control(frame: Record<string, unknown>): Promise<unknown> }>;
  /** 拉壳在飞集：spawn → boot.ready 窗口——前端「正在启动 Agent 壳」
   *  相位的宿主侧真源；缺席 = 无此能力的编排面，stats 不带 spawning 字段 */
  spawningIds?(): string[];
}

export interface ShellFaceDeps {
  dataRoot: string;
  /** 编排面惰性端口（boot 创建后回填；null = 编排面缺失） */
  port: () => ShellAdminPort | null;
  /** 行集目录（tool-catalog.json 快照与 row-catalog.json 同目录；
   *  缺省 = 本包相对 apps/catalog） */
  catalogFile?: string;
  /** user 桩写面（ask 作答落 user 域出站行——IM 视图 = user 账本）；
   *  缺席 = 不落（独立/测试形态） */
  user?: { writeOutbound(uuid: string, text: string, options?: { requestId?: string; payload?: Record<string, unknown> }): Promise<string> };
}

function obj(params: unknown): Record<string, unknown> {
  return params !== null && typeof params === 'object' ? params as Record<string, unknown> : {};
}

function reqStr(source: Record<string, unknown>, key: string): string {
  const v = source[key];
  if (typeof v !== 'string' || v === '') throw new Error('参数 ' + key + ' 缺失或非非空字符串');
  return v;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** entries/<key>.json 直读：agentStore readEntry 同语义——
 *  损坏/缺席 = undefined；路径经 agents-core agentDir（词法防线单源）。 */
function readEntryRaw(dataRoot: string, agentId: string, key: string): unknown {
  const file = path.join(agentDir(dataRoot, agentId), 'entries', key + '.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return undefined;
  }
}

/** 工具/事件目录静态快照：tool-catalog.json 直读（真装配
 *  dump 产物——时效守门 apps/shell/tests/tool-catalog.integration.test.ts（cr-2138）；mtime 缓存：进程内
 *  不重读，重生成为新文件即失效）。缺席/损坏 = 空底座（活壳增量仍在）。
 *  face-ops events 目录面共用本读口（单缓存单源）。 */
export interface CatalogSnapshot {
  tools: Array<Record<string, unknown>>;
  events: Array<{ name: string; listeners: Array<Record<string, unknown>> }>;
  eventDescs: Array<Record<string, unknown>>;
}
let snapshotCache: { file: string; at: number; snap: CatalogSnapshot } | null = null;
export function readCatalogSnapshot(catalogFile: string | undefined): CatalogSnapshot {
  const file = catalogFile !== undefined
    ? path.join(path.dirname(catalogFile), 'tool-catalog.json')
    : fileURLToPath(new URL('../../../apps/catalog/tool-catalog.json', import.meta.url));
  try {
    const st = fs.statSync(file);
    if (snapshotCache !== null && snapshotCache.file === file && snapshotCache.at === st.mtimeMs) {
      return snapshotCache.snap;
    }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
      tools?: unknown; events?: unknown; eventDescs?: unknown;
    };
    const snap: CatalogSnapshot = {
      tools: Array.isArray(parsed.tools) ? parsed.tools.filter((t) => typeof t === 'object' && t !== null) as Array<Record<string, unknown>> : [],
      events: Array.isArray(parsed.events) ? parsed.events.filter((e) => typeof e === 'object' && e !== null) as CatalogSnapshot['events'] : [],
      eventDescs: Array.isArray(parsed.eventDescs) ? parsed.eventDescs.filter((d) => typeof d === 'object' && d !== null) as Array<Record<string, unknown>> : [],
    };
    snapshotCache = { file, at: st.mtimeMs, snap };
    return snap;
  } catch {
    return { tools: [], events: [], eventDescs: [] };
  }
}
function staticToolCatalog(deps: ShellFaceDeps): Array<Record<string, unknown>> {
  return readCatalogSnapshot(deps.catalogFile).tools;
}

/** tool-defs 静态算：壳内 ConversationService.llmToolFace
 *  同口径的静态数据源版——config.rows 盘读（readAgentConfig）× tool-catalog
 *  快照；mode 收窄复用 ac-agents 纯函数（估算与真实 run 同口径的既定
 *  纪律）。caps 门禁/form 终滤不在本面（llmToolFace 同口径——那是 router
 *  执行面）。行展开词形映射 = tool-catalog rows 段（boot fiber 归属 dump，与壳内 rowTools 同源）。 */
function staticToolDefs(
  ctx: Context,
  deps: ShellFaceDeps,
  agentId: string,
  conversationId: string | undefined,
): { names: string[]; defs: Array<{ name: string; description: string; parameters: Record<string, unknown> }> } {
  const defs = staticToolCatalog(deps);
  const config = readAgentConfig(deps.dataRoot, agentId) ?? undefined;
  // 行 id → 工具名展开（壳内 rowTools 同源数据 = tool-catalog rows 段）
  const rowTools = readRowTools(deps);
  const mode = effectiveToolMode(config, conversationId, {
    convSettings: ctx.get('convSettings', false) as
      | { effective(conversationId: string): { toolMode?: 'tc-base' | 'tc-programmatic' | 'tc-none' } }
      | undefined,
  });
  // 两步投影：①发现 → ②处理。估算面静态数据源——catalog
  // 条目携带 discover 布尔在场标记（gen 链从注册面 ToolDefinition 投影：
  // 无谓词 → 可发现，有谓词 → 不可发现——静态估算无面上下文不求值谓词，
  // 会话 / run 门控工具不计固定开销）；扩展档入口集按 catalog 的
  // modeEntry 标记经处理步合成
  const discSet = new Set(
    defs.filter((t) => (t as { discover?: unknown }).discover !== false)
      .map((t) => String(t.name)),
  );
  const resolved = resolveToolNames(config?.rows);
  const names = resolved === undefined
    ? [...discSet]
    : [...new Set(resolved.flatMap((token) => rowTools[token] ?? [token]))]
      .filter((n) => discSet.has(n));
  // 入口工具的 discover 谓词静态面不求值：入口按 modeEntry 标记直接视为已发现
  //（扩展档生效 = 该档入口行在装；tc-base 下入口不进常规面由下游 narrowToolsByMode 恒等保证）
  const entryNames = defs.filter((t) => typeof (t as { modeEntry?: unknown }).modeEntry === 'string').map((t) => String(t.name));
  const narrowed = narrowToolsByMode(names, [...discSet, ...entryNames], defs as Array<{ name: string }>, mode);
  // 扩展档回退留痕：与 llmToolFace 同口径——生效扩展档但
  // 估算面无该档入口工具时回退常规面并 warn
  if (mode !== 'tc-base' && mode !== 'tc-none'
    && !defs.some((t) => (t as { modeEntry?: unknown }).modeEntry === mode)) {
    ctx.logger.warn(
      '[face-shell] ' + mode + ' 会话无入口工具（模式行未装/被停用）——估算工具面回退常规面：'
      + agentId + (conversationId ? ' @ ' + conversationId : ''),
    );
  }
  const byName = new Map(defs.map((t) => [String(t.name), t]));
  // 压缩前置条件与真 run 同源（disclosureFor——help 不在面按全文估算）
  const disclosure = disclosureFor(narrowed, mode);
  return {
    names: narrowed,
    // 与壳内 toolDefs 同一压缩投影（摘要 + 参数首分句）
    defs: narrowed
      .map((n) => byName.get(n))
      .filter((t): t is Record<string, unknown> => t !== undefined)
      .map((t) => {
        const spec = projectToolSpec(t as { name: string; description?: string; summary?: string; parameters?: Record<string, unknown> }, disclosure);
        return { name: spec.name, description: spec.description ?? '', parameters: (spec.parameters ?? {}) as Record<string, unknown> };
      }),
  };
}

/** 行 id → 工具名清单：数据源 = tool-catalog.json 的 rows 段（boot 真装配
 * fiber 归属反查 dump，与壳内 rowTools 同源）；快照缺席 = 空映射 */
let rowToolsCache: { file: string; at: number; map: Record<string, string[]> } | null = null;
function readRowTools(deps: ShellFaceDeps): Record<string, string[]> {
  const file = deps.catalogFile !== undefined
    ? path.join(path.dirname(deps.catalogFile), 'tool-catalog.json')
    : fileURLToPath(new URL('../../../apps/catalog/tool-catalog.json', import.meta.url));
  try {
    const st = fs.statSync(file);
    if (rowToolsCache !== null && rowToolsCache.file === file && rowToolsCache.at === st.mtimeMs) return rowToolsCache.map;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as { rows?: Record<string, unknown> };
    const map: Record<string, string[]> = {};
    for (const [id, tools] of Object.entries(parsed.rows ?? {})) {
      if (Array.isArray(tools)) map[id] = tools.filter((t): t is string => typeof t === 'string');
    }
    rowToolsCache = { file, at: st.mtimeMs, map };
    return map;
  } catch {
    return {};
  }
}

/** interactions.jsonl 域文件枚举：全部 agents/<id>/ 顶层
 *  域 + children 嵌套域（子 Agent 待答提问住父域树——pendingAskParentIds
 *  同款扫描布局）。缺席域跳过；目录结构异常静默空面。 */
function interactionFiles(dataRoot: string): string[] {
  const out: string[] = [];
  const collect = (dir: string): void => {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const file = path.join(dir, e.name, 'interactions.jsonl');
      if (fs.existsSync(file)) out.push(file);
    }
  };
  const agentsDir = path.join(dataRoot, 'agents');
  let agents: fs.Dirent[] = [];
  try { agents = fs.readdirSync(agentsDir, { withFileTypes: true }); } catch { return out; }
  for (const a of agents) {
    if (!a.isDirectory()) continue;
    const dir = path.join(agentsDir, a.name);
    const file = path.join(dir, 'interactions.jsonl');
    if (fs.existsSync(file)) out.push(file);
    collect(path.join(dir, 'children'));
  }
  return out;
}

/** 顶层域交互 id → 持有该域的 Agent。reply 的拉起依据用目录名而非
 *  记录 owner 字段（owner 可缺席，目录恒在）；children 域不进本面——子域 pending
 *  由 boot 扫描拉父、父壳代答走 subagents.answer。 */
function interactionTopOwnerOf(dataRoot: string, id: string): string | null {
  const agentsDir = path.join(dataRoot, 'agents');
  let agents: fs.Dirent[] = [];
  try { agents = fs.readdirSync(agentsDir, { withFileTypes: true }); } catch { return null; }
  for (const a of agents) {
    if (!a.isDirectory()) continue;
    const file = path.join(agentsDir, a.name, 'interactions.jsonl');
    if (!fs.existsSync(file)) continue;
    if (new ReadOnlyJsonlDurableInteractionStore(file).list().some((r) => r.id === id)) return a.name;
  }
  return null;
}

/** 注册壳内服务面（goal / todo / 运行中断） */
export function registerShellFace(web: WebFace, ctx: Context, deps: ShellFaceDeps): void {
  /** 控制帧往返：编排面统一入口优先——池外活壳（宿主换代后的
   *  孤壳）经它自己的 transportHint 答帧；缺此入口才退回「按需拉起 → 句柄
   *  控制」（壳已在跑时那条链必被单例锁拒）。 */
  const shellCall = async (agentId: string, frame: Record<string, unknown>): Promise<unknown> => {
    const port = deps.port();
    if (port === null) {
      throw new Error('编排面未就绪（orchestrate:false 或 boot 未完成）——壳内服务面不可用');
    }
    if (port.control !== undefined) return port.control(agentId, frame);
    const handle = await port.ensureAgent(agentId);
    return handle.control(frame);
  };
  const call = <T>(agentId: string, frame: Record<string, unknown>): Promise<T> =>
    shellCall(agentId, { ctrl: 'admin', agentId, ...frame }) as Promise<T>;

  // 读面盘直读：entries/goal.json（readEntry 语义：损坏/
  // 缺席 = 零值）；投影 = ac-goal 导出的 goalSnapshotOf（与壳内服务同源）。
  // goal-update/delete 保持控制帧——写口在壳内 agentStore（拉起即语义）。
  web.registerRpc('goal/get', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const conversationId = reqStr(p, 'conversationId');
    return { goal: goalSnapshotOf(readEntryRaw(deps.dataRoot, agentId, 'goal'), conversationId) };
  });

  web.registerRpc('goal/update', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const patch = p.patch;
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('参数 patch 须为对象');
    return call(agentId, { op: 'goal-update', conversationId: reqStr(p, 'conversationId'), patch });
  });

  web.registerRpc('goal/delete', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    return call(agentId, { op: 'goal-delete', conversationId: reqStr(p, 'conversationId') });
  });

  // 读面盘直读：entries/todo.json——形状与壳内半边一致
  //（{ todos: [...] }，admin-frame todo-get 同键名）。
  web.registerRpc('todo/get', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const conversationId = reqStr(p, 'conversationId');
    return { todos: todoListOf(readEntryRaw(deps.dataRoot, agentId, 'todo'), conversationId) };
  });

  // 运行中断（stop 按钮）：壳 conversation 服务的中止面（ADR-2 步边界检查）。
  // conversationId 透传：前端按当前视角算好会话键（single sid /
  // 1v1 对桶键，与 web-api deliver 键归一同口径），壳侧 interrupt 键命中即
  // 只中止该会话的 run。缺席 = 全中止（向后兼容）。
  web.registerRpc('conversation/interrupt', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const conversationId = optStr(p.conversationId);
    const port = deps.port();
    if (port === null) throw new Error('编排面未就绪（orchestrate:false 或 boot 未完成）——中断面不可用');
    return shellCall(agentId, { ctrl: 'interrupt', ...(conversationId !== undefined ? { conversationId } : {}) });
  });

  // 活壳枚举（interaction/jobs 这类无 agentId 入参的聚合面）：优先盘上活壳
  // 清单（宿主换代后孤壳不在句柄池，聚合面不能因换代而空），
  // 无非侵入清单时退回句柄池。
  const liveShells = (): Array<{ agentId: string; control(frame: Record<string, unknown>): Promise<unknown> }> => {
    const port = deps.port();
    if (port === null) return [];
    const unified = port.control;
    if (unified !== undefined && port.liveShellIds !== undefined) {
      return port.liveShellIds()
        .map((agentId) => ({ agentId, control: (frame: Record<string, unknown>) => unified(agentId, frame) }))
        .sort((a, b) => (a.agentId < b.agentId ? -1 : 1));
    }
    if (port.handles === undefined) return [];
    return [...port.handles().entries()]
      .map(([agentId, handle]) => ({ agentId, control: (frame: Record<string, unknown>) => handle.control(frame) }))
      .sort((a, b) => (a.agentId < b.agentId ? -1 : 1));
  };

  /** 交互 id 壳寻址（reply / act / panel-call 同一骨架——cr-2120 收编三份同构
   *  循环）：按活壳枚举直到回执 status 非 not-found（not-found = 该壳不持此
   *  id，继续）；无活壳持有时盘上定位持有 Agent → ensureAgent 拉起后重投（壳
   *  按需拉起是常态——重启后无活壳持有该 id 不等于死信，动作自身即唤醒面，
   *  与 shellCall「写面按需拉壳」同纪律）。单壳不应答（boot 窗口 / 换代瞬态）
   *  不拖垮整次调用：跳过继续枚举并由拉起兜底。onOutcome = 命中回执旁路
   *  （reply 的 ask 作答落 user 出站行）；label 进日志与报错；ownerFirst = 盘上
   *  归属先于枚举（壳侧不核交互归属的 op 用，见函数体内注释）。 */
  const addressInteraction = async (
    id: string,
    label: string,
    frameOf: (agentId: string) => Record<string, unknown>,
    onOutcome?: (outcome: unknown) => void,
    ownerFirst = false,
  ): Promise<unknown> => {
    const port = deps.port();
    /** 定向投递：持有 Agent 的活壳直投，不在则拉起后重投 */
    const deliverToOwner = async (owner: string, port: ShellAdminPort): Promise<unknown> => {
      const live = liveShells().find((s) => s.agentId === owner);
      const control = live !== undefined
        ? live.control
        : (await port.ensureAgent(owner).catch((err: unknown) => {
          throw new Error(label + '所在 Agent 拉起失败（' + owner + '）：' + (err instanceof Error ? err.message : String(err)));
        })).control;
      const outcome = await control(frameOf(owner));
      onOutcome?.(outcome);
      return outcome;
    };
    // 归属优先（ownerFirst）：壳侧不核交互归属的 op（panel-call 直接 tools.execute，
    // 回执恒非 not-found）走活壳枚举会落到首个活壳（agentId 序）而非持有该交互
    // 的壳——工具面 / 权限层 / 账本域全部错位；盘上定位先于枚举。盘上无归属
    // 仍退回下方枚举（记录未落盘等窗口）。
    if (ownerFirst && port !== null) {
      const owner = interactionTopOwnerOf(deps.dataRoot, id);
      if (owner !== null) return deliverToOwner(owner, port);
    }
    let last: unknown = null;
    for (const shell of liveShells()) {
      try {
        const outcome = await shell.control(frameOf(shell.agentId));
        last = outcome;
        if ((outcome as { status?: string } | null)?.status !== 'not-found') {
          onOutcome?.(outcome);
          return outcome;
        }
      } catch (err) {
        ctx.logger.warn('[face-shell] ' + label + ' 壳 ' + shell.agentId + ' 不应答：' + (err instanceof Error ? err.message : String(err)));
      }
    }
    const owner = interactionTopOwnerOf(deps.dataRoot, id);
    if (owner !== null && port !== null) {
      const outcome = await deliverToOwner(owner, port);
      last = outcome;
      if ((outcome as { status?: string } | null)?.status !== 'not-found') return outcome;
    }
    if (last === null) throw new Error('未找到' + label + '：当前没有活壳持有该 id（先让目标 Agent 跑起来）');
    return last;
  };

  // 待答清单的应答（参数只有 {id, answer}——条目住在某只壳的 durable 存储里）
  web.registerRpc('interaction/reply', async (params) => {
    const p = obj(params);
    const id = reqStr(p, 'id');
    const answer = p.answer ?? null;
    // ask 作答 user 域出站行（IM 视图 = user 账本直读——作答是用户的发言）。
    // 正文 = owning 包 answerLines 单源；幂等键 = 交互 id（重答 duplicate 非 ok）。
    const noteUserAnswer = (outcome: unknown): void => {
      const o = outcome as { status?: string; interaction?: DurableInteraction } | null;
      const record = o?.interaction;
      if (o?.status !== 'ok' || record === undefined || record.kind !== 'ask_questions' || deps.user === undefined) return;
      // 行载荷 = 问答 Q/A + 关联键（owning 包 answerPayload 单源）——前端
      // 转录视图渲染 QA 两行专用气泡；正文 answerLines 仍是 IM 视图 / 复制文本
      void deps.user.writeOutbound(record.key, answerLines(record).join('\n'), { requestId: 'ask-' + record.id, payload: answerPayload(record) })
        .catch((err: unknown) => { ctx.logger.warn('[face-shell] ask 作答出站行落账失败（' + record.id + '）：' + String(err)); });
    };
    return addressInteraction(id, '待答条目', (agentId) => ({ ctrl: 'admin', agentId, op: 'interaction-reply', id, answer }), noteUserAnswer);
  });

  // 用户侧中途动作（cr-2119）：{id, action, actionId?, expectedRev?}——与 reply
  // 同一壳寻址；不落 user 出站行（动作不是发言，回投链由 ac-panel 经 acted
  // 事件 + relayReply 承担）
  web.registerRpc('interaction/act', async (params) => {
    const p = obj(params);
    const id = reqStr(p, 'id');
    return addressInteraction(id, '动作目标', (agentId) => ({
      ctrl: 'admin', agentId, op: 'interaction-act', id, action: p.action ?? null,
      ...(p.actionId !== undefined ? { actionId: p.actionId } : {}),
      ...(typeof p.expectedRev === 'number' ? { expectedRev: p.expectedRev } : {}),
    }));
  });

  // 面板反向调工具（cr-2120 P3）：{ interactionId, panelType, name, args?, conversationId? }
  // → 壳 admin panel-call → ToolResult { ok, output?, error? } 原样透传。壳寻址
  // 归属优先（盘上定位持有 Agent 定向，见 addressInteraction）；三级门控（L1 直调 /
  // L2 恒弹卡 / L3 拒绝）与账本落行全在壳侧——宿主只寻址与透传，结果回组件
  // 不进模型上下文（不变式 I5）。
  web.registerRpc('panel/tool-call', async (params) => {
    const p = obj(params);
    const id = reqStr(p, 'interactionId');
    const panelType = reqStr(p, 'panelType');
    const name = reqStr(p, 'name');
    const args: unknown = p.args ?? {};
    if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Error('参数 args 须为对象');
    const conversationId = optStr(p.conversationId);
    // 盘上无归属 = 不枚举、直接 not-found：反向调用的身份根是「盘上那张卡」（open
    // 是 write-ahead，卡能被组件操作时记录必已落盘）；盲枚举会把伪造 id 投到
    // 任一活壳——上一代壳对未知 op 的兜底回执会被当命中（运行时实测）。
    const port = deps.port();
    if (port === null || interactionTopOwnerOf(deps.dataRoot, id) === null) return { status: 'not-found' };
    return addressInteraction(id, '面板交互', (agentId) => ({
      ctrl: 'admin', agentId, op: 'panel-call', id, panelType, name, args,
      ...(conversationId !== undefined ? { conversationId } : {}),
    }), undefined, true);
  });

  // 面板在场回报（cr-2120 P3）：前端会话激活期间每 30s 重发，types 空 = 离场。
  // 入站走 RPC——ac-web-server 只分发 rpc/call（业务帧是出站语义，裸
  // {type:'panel/presence'} 帧静默丢弃）；载荷解析 / TTL 单源住 ac-wire-format。
  // 广播给全部活壳（壳侧 panelPresence 登记表按会话键自取所需），单壳失败只
  // warn——在场是尽力而为的发现门控信号，不是必须送达的写；不拉起壳（无人
  // 观看的 Agent 不因一次心跳被拉起）；编排面缺席 = delivered 0 良定义降级。
  web.registerRpc(PANEL_PRESENCE_FRAME, async (params) => {
    const entries = parsePanelPresence(params);
    if (entries.length === 0) throw new Error('panel/presence：参数须为 { key, types }（或 { args: [{ key, types }, …] }）');
    let delivered = 0;
    // 壳间并行、同壳条目保序（前端切会话一帧带「旧键撤场 + 新键在场」两条——
    // 乱序到达会让新键在场被旧键撤场覆盖成离场）
    await Promise.all(liveShells().map(async (shell) => {
      for (const entry of entries) {
        try {
          await shell.control({
            ctrl: 'admin', agentId: shell.agentId, op: 'panel-presence',
            conversationId: entry.key, types: entry.types, ttlMs: PANEL_PRESENCE_TTL_MS,
          });
          delivered += 1;
        } catch (err) {
          ctx.logger.warn('[face-shell] panel-presence 壳 ' + shell.agentId + ' 不应答：' + (err instanceof Error ? err.message : String(err)));
        }
      }
    }));
    return { delivered };
  });

  // 待答清单——盘直读：durable 落盘 per-agent 域
  //（agents/<id>/interactions.jsonl + children 嵌套域），聚合全部域文件即
  // 全量；壳不在场照样可读（pending 提问在壳死/换代窗口不丢）。filter 白名单窄化沿用。
  web.registerRpc('interaction/list', async (params) => {
    const p = obj(params);
    const raw = optStr(p.state);
    const state: 'pending' | 'answered' | 'closed' | undefined = raw === 'pending' || raw === 'answered' || raw === 'closed' ? raw : undefined;
    const filter = {
      ...(optStr(p.key) !== undefined ? { key: optStr(p.key) } : {}),
      ...(optStr(p.owner) !== undefined ? { owner: optStr(p.owner) } : {}),
      ...(state !== undefined ? { state } : {}),
    };
    const interactions: unknown[] = [];
    for (const file of interactionFiles(deps.dataRoot)) {
      try {
        interactions.push(...new ReadOnlyJsonlDurableInteractionStore(file).list(filter));
      } catch { /* 单域损坏不殃及整面——其余域照答 */ }
    }
    return { interactions };
  });

  // lead 票读面——盘直读（truth 在盘上）：
  // agents/<leadId>/tickets/ 一票一文件（壳 TicketStore 单写者），解析经 ac-ticket-core parseTicket
  // 单源（ac-host-rows agent-tickets 纯函数——不立行）；壳不在场 100% 可答、零控制帧。聚合维度：
  // by leadId / by worker（conversation = 派活会话键）/ 全局；等人置顶、盘面时刻新→旧；limit 截断
  // + omitted；digest 短路同 runs/snapshot（指纹相等即 unchanged 轻载荷）。帧 tasks/updated（壳 boot
  // 旁带 event 直通）只触发重拉，权威值恒在本 RPC。
  web.registerRpc('tasks/list', async (params) => {
    const p = obj(params);
    const result = listAgentTickets(deps.dataRoot, {
      leadId: optStr(p.leadId),
      conversation: optStr(p.conversation),
      status: ticketStatusOf(p.status),
      waiting: typeof p.waiting === 'boolean' ? p.waiting : undefined,
      active: typeof p.active === 'boolean' ? p.active : undefined,
      limit: typeof p.limit === 'number' ? p.limit : undefined,
    });
    const reqDigest = optStr(p.digest);
    if (reqDigest !== undefined && reqDigest === result.digest) {
      return { unchanged: true, digest: reqDigest, generatedAt: Date.now() };
    }
    return { ...result, generatedAt: Date.now() };
  });
  web.registerRpc('tasks/get', async (params) => {
    const p = obj(params);
    return { task: readAgentTicket(deps.dataRoot, reqStr(p, 'leadId'), reqStr(p, 'ticketId')) };
  });

  // 后台任务清单/终止：jobs 住壳进程（worker = 壳子进程），按活壳枚举汇总
  // 聚合面逐壳容错：活壳清单取自盘上锁（含换代前拉起的孤壳与旧装载壳），
  // 单只壳不应答不该让整张面板失败——跳过并计数。
  // jobWire：meta 预览化与主线 ac-web-api 同款（500 字 + 省略号；
  // jobs/list·kill 共用）——WireJob.meta.output 为预览，全文走 read。
  const jobWire = (job: Record<string, unknown>): Record<string, unknown> => {
    const meta = job.meta;
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return job;
    const wired: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(meta as Record<string, unknown>)) {
      wired[k] = typeof v === 'string' && v.length > 500 ? v.slice(0, 500) + '…' : v;
    }
    return { ...job, meta: wired };
  };
  web.registerRpc('jobs/list', async () => {
    const out: unknown[] = [];
    let skipped = 0;
    for (const shell of liveShells()) {
      try {
        const reply = await shell.control({ ctrl: 'admin', agentId: shell.agentId, op: 'jobs-list' }) as { jobs?: unknown[] } | null;
        for (const job of reply?.jobs ?? []) out.push(jobWire({ ...(job as Record<string, unknown>), agentId: shell.agentId }));
      } catch { skipped += 1; }
    }
    return { jobs: out, skipped };
  });

  web.registerRpc('jobs/kill', async (params) => {
    const id = reqStr(obj(params), 'id');
    for (const shell of liveShells()) {
      try {
        const reply = await shell.control({ ctrl: 'admin', agentId: shell.agentId, op: 'jobs-kill', id }) as
          | { outcome?: string; job?: Record<string, unknown> }
          | null;
        if (reply?.outcome !== undefined) {
          return { outcome: reply.outcome, ...(reply.job !== undefined ? { job: jobWire(reply.job) } : {}) };
        }
      } catch { /* 该壳没有这个 job —— 继续找 */ }
    }
    throw new Error('未找到该后台任务：当前没有活壳持有 id ' + id);
  });

  /** 持有 agents/<agent>/<sub>/<id>/ 子目录的 Agent：children = 存量铸子的父；
   *  delegations = 同壳任务的父壳（run 在父壳跑、账本落父域
   *  sessions/<uuid>/，无 meta 登记，按委派域识别）。 */
  const agentHosting = (id: string, sub: 'children' | 'delegations'): string | undefined => {
    let agents: fs.Dirent[] = [];
    try { agents = fs.readdirSync(path.join(deps.dataRoot, 'agents'), { withFileTypes: true }); } catch { return undefined; }
    for (const a of agents) {
      if (a.isDirectory() && fs.existsSync(path.join(deps.dataRoot, 'agents', a.name, sub, id))) return a.name;
    }
    return undefined;
  };

  /** 任务会话元信息：meta/sessions 中 origin=agent:* 的条目；
   *  无 meta 时回落同壳任务（delegations 域识别，服务方 = 父壳自身）。
   *  返回 null = 非任务会话（走 children 路径）。 */
  const taskSessionOf = (id: string): { target?: string; initiator: string } | null => {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(metaSessionsDir(deps.dataRoot), id + '.json'), 'utf-8')) as Record<string, unknown>;
      const origin = typeof raw.origin === 'string' ? raw.origin : '';
      if (origin.startsWith('agent:')) {
        return {
          initiator: origin.slice('agent:'.length),
          ...(typeof raw.agentId === 'string' ? { target: raw.agentId } : {}),
        };
      }
    } catch { /* 无 meta——同壳任务回落 */ }
    const owner = agentHosting(id, 'delegations');
    return owner === undefined ? null : { initiator: owner, target: owner };
  };

  // 子 Agent 会话消息（展示口径）：读子壳自己的账本（children 嵌套域），
  // 与 session/history 同形（role/agent_id 投影 + 尾部 limit/offset 分页）。
  // 任务会话（uuid + meta origin=agent:*）走服务方 Agent 的
  // sessions/<uuid> 同源读面（不进 children 域）。
  web.registerRpc('subagents/history', (params) => {
    const p = obj(params);
    const id = reqStr(p, 'id');
    const task = taskSessionOf(id);
    const parent = task === null ? agentHosting(id, 'children') : undefined;
    if (task === null && parent === undefined) throw new Error('子 Agent 不存在：' + id);
    const root = task !== null
      ? (task.target !== undefined ? path.join(deps.dataRoot, 'agents', task.target) : undefined)
      : path.join(deps.dataRoot, 'agents', parent!, 'children', id);
    if (root === undefined) throw new Error('任务会话缺服务方 Agent（meta 未带 agentId）：' + id);
    let convs: string[] = [];
    try { convs = fs.readdirSync(path.join(root, 'sessions'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { /* 未开跑 */ }
    // 任务会话：会话键即请求的 uuid（不走「最新 mtime」——一个目标 Agent 可有
    // 多个任务会话，必须按 id 精确取）。子 Agent：取最新会话（展示面）。
    const latest = task !== null
      ? (convs.includes(id) ? id : undefined)
      : convs
        .map((c) => ({ c, m: (() => { try { return fs.statSync(path.join(root, 'sessions', c)).mtimeMs; } catch { return 0; } })() }))
        .sort((a, b) => b.m - a.m)[0]?.c;
    // 子壳账本是 agent 域文件（不是 user 投影账本）。fold 单源
    //（foldSession + foldViewRecords——与主投影 session/history 完全同源）：
    // 判据复制（inject 行 / context 直落 / steps 单锚 / 盲区配平）清零，时间
    // 全序 + anchor 派生随主投影自动获得。子会话目录无 viewer 域，viewer 归
    // 一不适用。行形状对齐 session/history（role/agent_id/content/timestamp/
    // run + steps + anchor）。
    let all: Array<Record<string, unknown>> = [];
    // 守卫用 latest !== undefined（任务会话目录未落盘时 latest 缺席，直接空面）
    if (latest !== undefined) {
      const dir = path.join(root, 'sessions', latest);
      // subcall 档案直读子会话目录（fold 回落键 sessionDir 按 agents/<id>/
      // sessions 解析——children 嵌套域路径不适用，钩子短路之）
      let subcallCache: ReturnType<typeof readSubcalls> | undefined;
      const subcallsOf = (): ReturnType<typeof readSubcalls> => {
        if (subcallCache === undefined) subcallCache = readSubcalls(dir);
        return subcallCache;
      };
      all = foldViewRecords(foldSession(deps.dataRoot, latest, [dir]), deps.dataRoot, latest, { subcallsOf }) as unknown as Array<Record<string, unknown>>;
    }
    const limit = typeof p.limit === 'number' && p.limit > 0 ? Math.floor(p.limit) : undefined;
    const offset = typeof p.offset === 'number' && p.offset >= 0 ? Math.floor(p.offset) : 0;
    const page = limit === undefined ? all : all.slice(Math.max(0, all.length - offset - limit), Math.max(0, all.length - offset));
    return {
      id,
      records: page,
      total: all.length,
      ...(limit !== undefined ? { hasMore: offset + limit < all.length } : {}),
    };
  });

  // 停止子 Agent 的当前推理（父壳内 stopOp → 子壳 interrupt；实体保留可续聊）。
  // 任务会话 = 服务方壳按会话键 interrupt（同 conversation/interrupt
  // 通道）；同壳任务同路（taskSessionOf 回落识别，服务方 = 父壳）。

  web.registerRpc('subagents/stop', async (params) => {
    const p = obj(params);
    const id = reqStr(p, 'id');
    const task = taskSessionOf(id);
    if (task !== null) {
      if (task.target === undefined) throw new Error('任务会话缺服务方 Agent（meta 未带 agentId）：' + id);
      const out = await shellCall(task.target, { ctrl: 'interrupt', conversationId: id }) as { interrupted?: unknown } | null;
      return { stopped: out?.interrupted === true };
    }
    const parent = agentHosting(id, 'children');
    if (parent === undefined) throw new Error('子 Agent 不存在：' + id);
    const port = deps.port();
    if (port === null) throw new Error('编排面未就绪——子 Agent 停止面不可用');
    const handle = await port.ensureAgent(parent);
    return handle.control({ ctrl: 'admin', agentId: parent, op: 'subagents-stop', id });
  });

  // 子 Agent 持久化清单：跨父盘读聚合——subagents/updated 帧（壳
  // 旁带桥接）驱动前端 subagentBoard 重拉本面（帧载荷仅触发器）。数据源 =
  // children/ 物化树（跨重启完整）：与 ShellSubagentService.infoOf 同口径投影
  // （盘上直读——会话账本统计 runs/task，name 走 owning 包档案读面
  //〔agent.json 主读 + config.json 存量回落〕）。busy/exited
  // 是父壳进程内态，盘读不可见——叠加活壳清单（subagents-list 管理
  // 帧只问在跑的壳，不因清单查询拉起壳；壳死/答错跳过，盘读兜底），否则
  // 运行中徽章恒 idle。query/runningOnly 在叠加后过滤。
  // include_deleted：preview 域 delete = 物理删除（无墓碑），deleted 恒 false
  // ——参数兼容接受（前端照传），空墓碑集为终态。
  // 子 Agent 盘读派生缓存：list 每次全量读 children 树全部会话
  // 账本（规模如 154 子 / 37MB / 21k 行时，同步 JSON.parse + 档案 YAML 解析
  // ≈ 500ms 独占事件循环——同 tick 到达的 stats/jobs/singles 全部陪绑成
  // rpc-slow ~1s）。派生值只依赖文件内容：task/runs 按 messages.jsonl
  // (size, mtime) 指纹缓存、name 按两档档案 mtime 缓存，失配才重读（与 singles
  // 注册表指纹复验同款）。缓存随注册面生存（dataRoot 私有，多面
  // 不串）；本轮未触达的条目随手清——规模随 children 树有界。
  interface ChildSessionDerived { size: number; mtimeMs: number; task: string; runs: number }
  const childSessionCache = new Map<string, ChildSessionDerived>();
  const childNameCache = new Map<string, { stamp: string; name: string }>();
  /** 存量铸子发起会话键派生缓存（childNameOf 同款指纹：两档文件 mtime） */
  const childOriginCache = new Map<string, { stamp: string; origin: string | undefined }>();
  /** 同壳任务快照派生缓存：sessions/<uuid>/session.json 按 (size, mtime)
   *  指纹缓存——身份（origin='subagent'）/ 发起会话键（replyConversation）/ name 一读三用 */
  const taskSnapCache = new Map<string, { size: number; mtimeMs: number; row: Record<string, unknown> }>();
  /** 任务会话 meta 派生缓存（见下文任务会话聚合段）；本轮未触达的条目随手清 */
  const metaTaskCache = new Map<string, { size: number; mtimeMs: number; row: Record<string, unknown> | null }>();
  /** 会话账本派生：首条对端行 = task（agent_id !== 子——viewer 投影同判据）；子自己带 run 的行数 = runs。
   *  inProcess（同壳任务）：run 在父壳跑、终稿 agent_id 是父——runs 不按
   *  agent_id 过滤、task 取首条 agent 行（= 委派的任务信；ShellSubagentService
   *  infoOf / settledRows 对 uuid 键同判据） */
  const deriveChildSession = (text: string, childId: string, inProcess = false): { task: string; runs: number } => {
    let task = '';
    let runs = 0;
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      let row: { role?: unknown; agent_id?: unknown; content?: unknown; run?: unknown };
      try { row = JSON.parse(line) as typeof row; } catch { continue; }
      if (row.role !== 'agent') continue;
      if (inProcess) {
        if (task === '' && typeof row.content === 'string') task = row.content.slice(0, 120);
        if (typeof row.run === 'string' && row.run !== '') runs += 1;
        continue;
      }
      if (row.agent_id === childId) {
        if (typeof row.run === 'string' && row.run !== '') runs += 1;
      } else if (task === '' && typeof row.content === 'string') {
        task = row.content.slice(0, 120);
      }
    }
    return { task, runs };
  };
  /**
   * name 单源读面：物化的子写 agent.json（v2 档案），存量铸子仍住
   * config.json（只读前者会让新物化子读不到 name，整条目被静默丢弃）。
   * 读序对齐 readAgentConfig：agent.json 赢，缺席回落 config.json；都缺席/
   * 损坏 = 条目保留、name 空串（childMeta 的 name 是进程内态，盘读面无来源）。
   * 指纹 = 两档 mtime（缺席记 0——档案出现即失配重读）。
   */
  const mtimeOf = (file: string): number => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
  const childNameOf = (root: string): string => {
    const stamp = mtimeOf(path.join(root, PROFILE_FILE)) + '/' + mtimeOf(path.join(root, 'config.json'));
    const hit = childNameCache.get(root);
    if (hit !== undefined && hit.stamp === stamp) return hit.name;
    let name = '';
    try {
      const profile = readAgentProfileAt(root); // 损坏 throw——清单面降级空名不炸
      if (typeof profile?.name === 'string' && profile.name !== '') name = profile.name;
    } catch { /* 档案损坏 = 走存量回落 */ }
    if (name === '') {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf-8')) as { name?: unknown };
        if (typeof raw.name === 'string') name = raw.name;
      } catch { /* 存量窗口缺席——name 保持空串 */ }
    }
    childNameCache.set(root, { stamp, name });
    return name;
  };
  /** 存量铸子的发起会话键（与 ShellSubagentService.readOriginConversation 前两级
   *  同源：单元 origin.json → config.json 存量窗口。inbox 回落不在宿主做——活壳叠加
   *  面（listOp 的 originConversation）补齐。缺席记 undefined 并同样缓存（负结果）。 */
  const childOriginOf = (root: string): string | undefined => {
    const unitFile = path.join(root, 'origin.json');
    const stamp = mtimeOf(unitFile) + '/' + mtimeOf(path.join(root, 'config.json'));
    const hit = childOriginCache.get(root);
    if (hit !== undefined && hit.stamp === stamp) return hit.origin;
    let origin: string | undefined;
    for (const file of [unitFile, path.join(root, 'config.json')]) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as { originConversation?: unknown };
        if (typeof raw.originConversation === 'string' && raw.originConversation !== '') { origin = raw.originConversation; break; }
      } catch { /* 缺席 / 损坏——下一档 */ }
    }
    childOriginCache.set(root, { stamp, origin });
    return origin;
  };
  web.registerRpc('subagents/list', async (params) => {
    const p = obj(params);
    const query = optStr(p.query);
    const runningOnly = p.running_only === true;
    // 按发起会话键过滤（会话头子Agent chip）。服务端在截断前过滤——
    // 全局清单按 updatedAt 降序截 limit，老会话的条目会被挤出，客户端过滤必然少数
    const conversation = optStr(p.conversation);

    let limit = 50;
    if (typeof p.limit === 'number' && p.limit > 0) limit = Math.min(Math.floor(p.limit), 100);
    const subs: Array<Record<string, unknown>> = [];
    const seenSessions = new Set<string>();
    const seenRoots = new Set<string>();
    const seenSnaps = new Set<string>();
    const seenMeta = new Set<string>();
    let agents: fs.Dirent[] = [];
    try { agents = fs.readdirSync(path.join(deps.dataRoot, 'agents'), { withFileTypes: true }); } catch { /* 无 agents 目录 */ }
    for (const a of agents) {
      if (!a.isDirectory()) continue;
      // 同壳任务（subagent 默认 spawn 形态：本壳内 uuid 会话，不写 children、
      // 无 meta 登记）纳入清单——不纳入则默认形态的子 Agent 在运行跟踪面板 /
      // 会话头都不可见。身份 = delegations/<uuid>/（委派方账本域）∧
      // sessions/<uuid>/session.json origin='subagent'；
      // 发起会话键 = 快照 replyConversation（spawn 落盘）；task/runs 读被委派方账本
      //（与铸子同一派生缓存）。归档者隐去（两域任一 archived.json）。
      const delegDir = path.join(deps.dataRoot, 'agents', a.name, 'delegations');
      let delegs: fs.Dirent[] = [];
      try { delegs = fs.readdirSync(delegDir, { withFileTypes: true }); } catch { /* 无委派域 */ }
      for (const d of delegs) {
        if (!d.isDirectory() || d.name.startsWith('.')) continue;
        const sessDir = path.join(deps.dataRoot, 'agents', a.name, 'sessions', d.name);
        if (fs.existsSync(path.join(delegDir, d.name, 'archived.json')) || fs.existsSync(path.join(sessDir, 'archived.json'))) continue;
        const snapFile = path.join(sessDir, 'session.json');
        let snapStat: fs.Stats;
        try { snapStat = fs.statSync(snapFile); } catch { continue; } // 无快照 = 非任务会话（旧委派域残留）
        let snap = taskSnapCache.get(snapFile);
        if (snap === undefined || snap.size !== snapStat.size || snap.mtimeMs !== snapStat.mtimeMs) {
          let row: Record<string, unknown> = {};
          try { row = JSON.parse(fs.readFileSync(snapFile, 'utf-8')) as Record<string, unknown>; } catch { /* 撕裂——按空快照 */ }
          snap = { size: snapStat.size, mtimeMs: snapStat.mtimeMs, row };
          taskSnapCache.set(snapFile, snap);
        }
        seenSnaps.add(snapFile);
        if (snap.row.origin !== 'subagent') continue;
        let task = '';
        let runs = 0;
        let createdAt = 0;
        let updatedAt = 0;
        const ledgerFile = path.join(sessDir, 'messages.jsonl');
        let ledger: fs.Stats | undefined;
        try { ledger = fs.statSync(ledgerFile); } catch { /* 未开跑（spawn 未投任务）——零值行 */ }
        if (ledger !== undefined) {
          seenSessions.add(ledgerFile);
          let dv = childSessionCache.get(ledgerFile);
          if (dv === undefined || dv.size !== ledger.size || dv.mtimeMs !== ledger.mtimeMs) {
            let text: string;
            try { text = fs.readFileSync(ledgerFile, 'utf-8'); } catch { text = ''; }
            dv = { size: ledger.size, mtimeMs: ledger.mtimeMs, ...deriveChildSession(text, d.name, true) };
            childSessionCache.set(ledgerFile, dv);
          }
          task = dv.task;
          runs = dv.runs;
          createdAt = ledger.birthtimeMs;
          updatedAt = ledger.mtimeMs;
        }
        const origin = snap.row.replyConversation;
        subs.push({
          id: d.name,
          parentId: a.name,
          kind: 'task',
          status: 'ready',
          ...(typeof snap.row.name === 'string' && snap.row.name !== '' ? { name: snap.row.name } : {}),
          displayStatus: runs > 0 ? 'done' : 'idle',
          task,
          runs,
          createdAt,
          updatedAt,
          deleted: false,
          ...(typeof origin === 'string' && origin !== '' ? { originConversation: origin } : {}),
        });
      }
      const childrenDir = path.join(deps.dataRoot, 'agents', a.name, 'children');
      let children: fs.Dirent[] = [];
      try { children = fs.readdirSync(childrenDir, { withFileTypes: true }); } catch { continue; }
      for (const c of children) {
        if (!c.isDirectory()) continue;
        const root = path.join(childrenDir, c.name);
        seenRoots.add(root);
        let task = '';
        let runs = 0;
        let createdAt = 0;
        let updatedAt = 0;
        let sessions: string[] = [];
        try { sessions = fs.readdirSync(path.join(root, 'sessions'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { /* 未开跑 */ }
        for (const s of sessions) {
          const file = path.join(root, 'sessions', s, 'messages.jsonl');
          let st: fs.Stats;
          try { st = fs.statSync(file); } catch { continue; } // 账本缺席（空会话目录）
          let d = childSessionCache.get(file);
          if (d === undefined || d.size !== st.size || d.mtimeMs !== st.mtimeMs) {
            let text: string;
            try { text = fs.readFileSync(file, 'utf-8'); } catch { continue; } // 读失败（删除竞态）= 跳过该会话
            d = { size: st.size, mtimeMs: st.mtimeMs, ...deriveChildSession(text, c.name) };
            childSessionCache.set(file, d);
          }
          seenSessions.add(file);
          if (task === '') task = d.task;
          runs += d.runs;
          if (createdAt === 0 || st.birthtimeMs < createdAt) createdAt = st.birthtimeMs;
          if (st.mtimeMs > updatedAt) updatedAt = st.mtimeMs;
        }
        const origin = childOriginOf(root);
        subs.push({
          id: c.name,
          parentId: a.name,
          kind: 'child',
          name: childNameOf(root),
          status: 'ready',
          // 盘读面无进程内 busy 态：终稿在场 = 已收束（done）；实时运行徽章
          // 由 subagents/updated 帧驱动重拉保持（帧载荷携带 displayStatus）。
          displayStatus: runs > 0 ? 'done' : 'idle',
          task,
          runs,
          createdAt,
          updatedAt,
          deleted: false,
          ...(origin !== undefined ? { originConversation: origin } : {}),
        });
      }
    }
    for (const key of childSessionCache.keys()) if (!seenSessions.has(key)) childSessionCache.delete(key);
    for (const key of childNameCache.keys()) if (!seenRoots.has(key)) childNameCache.delete(key);
    for (const key of childOriginCache.keys()) if (!seenRoots.has(key)) childOriginCache.delete(key);
    for (const key of taskSnapCache.keys()) if (!seenSnaps.has(key)) taskSnapCache.delete(key);

    // 任务会话聚合：meta/sessions 中 origin=agent:<id> 的
    // 条目——Agent 经 subagent(target) 向既有端点开的 uuid session，与铸子条目
    // 同面（kind='task'），前端按 kind 分组。
    // 盘读派生缓存：全量 read+parse 全部 meta 代价高（533 文件即 ~60ms 同步段）
    // ——判定「是否 agent: 发起」也要读完整个文件，正负结果同样按
    // (size, mtime) 指纹缓存，失配才重读（childSessionCache 同款）。
    // meta/sessions 是登记面真源（非账本），不走 sessionIndex（指针
    // 索引只指账本行，零语义红线）。
    const metaDir = metaSessionsDir(deps.dataRoot);
    let metaNames: fs.Dirent[] = [];
    try { metaNames = fs.readdirSync(metaDir, { withFileTypes: true }); } catch { /* 无元数据域 */ }
    const taskRowOf = (sid: string, raw: Record<string, unknown>): Record<string, unknown> | null => {
      const origin = typeof raw.origin === 'string' ? raw.origin : undefined;
      if (origin === undefined || !origin.startsWith('agent:')) return null;
      const initiator = origin.slice('agent:'.length);
      const target = typeof raw.agentId === 'string' ? raw.agentId : undefined;
      const participants = Array.isArray(raw.participants) ? raw.participants.filter((x): x is string => typeof x === 'string') : [];
      const createdAtMs = typeof raw.createdAt === 'string' ? Date.parse(raw.createdAt) || 0 : 0;
      const updatedAtMs = typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) || 0 : 0;
      return {
        id: sid,
        kind: 'task',
        parentId: initiator,
        ...(target !== undefined ? { agentId: target } : {}),
        participants,
        ...(typeof raw.title === 'string' ? { name: raw.title } : {}),
        // 发起会话键（任务会话登记时经 session.register 落 meta；服务方壳
        // 的 session.json 快照在对方域，宿主读不到）
        ...(typeof raw.originConversation === 'string' && raw.originConversation !== '' ? { originConversation: raw.originConversation } : {}),
        status: 'ready',
        displayStatus: 'idle',
        task: typeof raw.title === 'string' ? raw.title : '',
        runs: 0,
        createdAt: createdAtMs,
        updatedAt: updatedAtMs,
        deleted: false,
      };
    };
    for (const m of metaNames) {
      if (!m.isFile() || !m.name.endsWith('.json') || m.name.startsWith('.')) continue;
      const file = path.join(metaDir, m.name);
      let st: fs.Stats;
      try { st = fs.statSync(file); } catch { continue; } // 删除竞态
      let d = metaTaskCache.get(file);
      if (d === undefined || d.size !== st.size || d.mtimeMs !== st.mtimeMs) {
        let raw: Record<string, unknown> | undefined;
        try { raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>; } catch { /* 撕裂/损坏——按非任务条目计，写者原子换文件后指纹即变 */ }
        d = { size: st.size, mtimeMs: st.mtimeMs, row: raw === undefined ? null : taskRowOf(m.name.slice(0, -5), raw) };
        metaTaskCache.set(file, d);
      }
      seenMeta.add(file);
      if (d.row !== null) subs.push(d.row);
    }
    for (const key of metaTaskCache.keys()) if (!seenMeta.has(key)) metaTaskCache.delete(key);
    // 活壳态叠加：对每个在跑壳问 subagents-list，把 busy/exited
    // 覆盖到对应行（displayStatus 口径与 ShellSubagentService.infoOf 一致：
    // busy → running；aborted 硬退 → error；exited → stopped；否则盘读值）。
    // 叠加通道 = liveShells()（与 jobs/interaction 对齐：
    // 优先盘上活锁清单 + 统一控制入口，宿主换代后孤壳不丢；无则退句柄池）。
    const byId = new Map(subs.map((s) => [String(s.id), s]));
    await Promise.all(liveShells().map(async (shell) => {
      let agents: Array<{ childId?: unknown; status?: unknown; busy?: unknown; exit?: { aborted?: unknown } | null; originConversation?: unknown }> | undefined;
      try {
        const out = await shell.control({ ctrl: 'admin', agentId: shell.agentId, op: 'subagents-list' }) as { agents?: unknown };
        if (Array.isArray(out.agents)) agents = out.agents as typeof agents;
      } catch { /* 壳正死于途/答错——盘读值兜底 */ }
      if (agents === undefined) return;
      for (const e of agents) {
        if (typeof e.childId !== 'string') continue;
        const row = byId.get(e.childId);
        if (row === undefined) continue;
        // 发起会话键——壳侧 listOp 带三级回落（含 inbox 扫），宿主盘读只做前两级
        if (row.originConversation === undefined && typeof e.originConversation === 'string') row.originConversation = e.originConversation;
        row.status = typeof e.status === 'string' ? e.status : row.status;

        row.displayStatus = e.busy === true ? 'running'
          : e.exit?.aborted === true ? 'error'
          : e.status === 'exited' ? 'stopped'
          : row.displayStatus;
      }
    }));
    // 会话过滤在截断前；total / activeCount = 过滤后（截断前）计数——
    // 会话头子Agent chip 以 total 为该会话子 Agent 总数。
    const scoped = subs
      .filter((s) => query === undefined || String(s.id).includes(query) || String(s.name).includes(query))
      .filter((s) => !runningOnly || s.displayStatus === 'running')
      .filter((s) => conversation === undefined || s.originConversation === conversation);
    return {
      activeCount: scoped.filter((s) => s.displayStatus === 'running').length,
      total: scoped.length,
      subs: scoped.sort((x, y) => Number(y.updatedAt) - Number(x.updatedAt)).slice(0, limit),
    };

  });

  // 归档触发（全壳内）：整理 run + 归档重建都在目标壳内执行，宿主只发帧
  web.registerRpc('session/archive', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const conversationId = reqStr(p, 'conversationId');
    return call(agentId, { op: 'session-archive', conversationId });
  });

  // 软中断（runs 面词汇——运行跟踪面板中止按钮）：按会话键命中活壳
  // 在途 run（run-state 对拍），每命中壳一帧 interrupt（步边界中止）。
  // 无活壳/无在途 = aborted 0（不拉起壳——中断没有目标就是无动作）。
  web.registerRpc('runs/interrupt', async (params) => {
    const conversationId = reqStr(obj(params), 'conversationId');
    let aborted = 0;
    for (const shell of liveShells()) {
      try {
        const st = await shell.control({ ctrl: 'admin', agentId: shell.agentId, op: 'run-state' }) as
          | { busy?: unknown; conversationId?: unknown; runs?: unknown; conversations?: unknown }
          | null;
        // 分桶回执：该会话有在途 run 即命中；兼容老壳回执（runs 数组 /
        // 顶层单 run 字段）
        const hit = Array.isArray(st?.conversations)
          ? (st.conversations as Array<{ conversationId?: unknown; run?: unknown }>).some((c) => c.conversationId === conversationId && c.run != null)
          : Array.isArray(st?.runs)
            ? (st.runs as Array<{ conversationId?: unknown }>).some((r) => r.conversationId === conversationId)
            : st?.busy === true && st.conversationId === conversationId;
        if (!hit) continue;
        const out = await shell.control({ ctrl: 'interrupt', conversationId }) as { interrupted?: unknown } | null;
        if (out?.interrupted === true) aborted += 1;
      } catch { /* 壳在退出——跳过 */ }
    }
    return { aborted };
  });

  // next-turn 排队面：队列住壳内 ConversationMachine——
  // 队列随壳生灭（机器队列在内存，壳 idle-exit 后必空），故只查活壳不拉起：
  // 无活壳 = 空清单 / not-found（与主线「已消费条目 not-found」同 UI 语义）。
  const shellOf = (agentId: string): { control(frame: Record<string, unknown>): Promise<unknown> } | null => {
    const port = deps.port();
    const handle = port?.handles?.().get(agentId);
    return handle ?? null;
  };
  const queueConvOf = (p: Record<string, unknown>, agentId: string): string =>
    optStr(p.conversationId) ?? pairKey(optStr(p.sender) ?? 'user', agentId);

  web.registerRpc('conversation/queue', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const shell = shellOf(agentId);
    if (shell === null) return { items: [] };
    return shell.control({ ctrl: 'admin', agentId, op: 'queue-list', conversationId: queueConvOf(p, agentId) });
  });

  web.registerRpc('conversation/queue-remove', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const shell = shellOf(agentId);
    if (shell === null) return { removed: false };
    return shell.control({ ctrl: 'admin', agentId, op: 'queue-remove', conversationId: queueConvOf(p, agentId), id: reqStr(p, 'id') });
  });

  // 生效工具集（agents/tool-defs）：Token 仪表固定开销估算的唯一
  // 消费面。活壳在场 → 壳内真值（与 run 同口径，会话覆盖生效）；壳缺席
  // → 静态算（config.rows 盘读 × tool-catalog 快照 + mode/
  // 交互收窄纯函数——估算面不需要活壳，读操作不拉起）。
  web.registerRpc('agents/tool-defs', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const conversationId = optStr(p.conversationId);
    const shell = shellOf(agentId);
    if (shell !== null) {
      const out = await shell.control({
        ctrl: 'admin', agentId, op: 'tool-defs',
        ...(conversationId !== undefined ? { conversationId } : {}),
      }) as Record<string, unknown>;
      return { agentId, ...out };
    }
    return { agentId, ...staticToolDefs(ctx, deps, agentId, conversationId) };
  });

  // 全量工具目录（tools/list）：底座 = 静态快照
  // tool-catalog.json（真装配 dump——冷面零拉起）；
  // 活壳在场时 tools-catalog 真值覆盖（动态插件/会话装载工具增量并入）。
  web.registerRpc('tools/list', async () => {
    const byName = new Map<string, Record<string, unknown>>();
    for (const t of staticToolCatalog(deps)) byName.set(String(t.name), t);
    for (const shell of liveShells()) {
      try {
        const out = await shell.control({ ctrl: 'admin', agentId: shell.agentId, op: 'tools-catalog' }) as { tools?: unknown[] } | null;
        for (const t of out?.tools ?? []) {
          const name = (t as { name?: unknown }).name;
          if (typeof name === 'string') byName.set(name, t as Record<string, unknown>);
        }
      } catch { /* 壳在退出——跳过 */ }
    }
    return { tools: [...byName.values()].sort((a, b) => (String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0)) };
  });

  web.registerRpc('conversation/queue-steer', async (params) => {
    const p = obj(params);
    const agentId = reqStr(p, 'agentId');
    const shell = shellOf(agentId);
    if (shell === null) return { outcome: 'not-found' };
    return shell.control({ ctrl: 'admin', agentId, op: 'queue-steer', conversationId: queueConvOf(p, agentId), id: reqStr(p, 'id') });
  });
}