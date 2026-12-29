// ============================================================
// ac-fs-tools/src/index.ts —— 文件读写工具行（read/write/edit）
//
// 输出形态归一：工具体返回 {ok, output:<src data 形状>}；展示词汇由 web 表面
// 订阅 tool/after-execute 自取。
// 沙箱基线（执行面分层）：
//   · read 读不设防：脱离工作区沙箱——相对路径仍按锚点（sandboxWorkdir）解析，
//     只过双黑名单（accessDeny 全档 + readDeny 非 full 档）；目录列表 = 发现面，
//     条目过滤对齐 glob/grep 结果过滤（敏感条目名不外显）；
//   · write/edit 写侧防线不动：沙箱白名单 + denyPatterns（full 档 / 审批
//     access 跳过白名单，accessDeny 不跳过）。
// per-call 基准经 ac-workspace.sandboxWorkdir（Agent 专用空间 files/<id>；
// 行缺省 cwd 仅在无执行身份/未装 workspace 行时兜底）。
// per-Agent 档位门/询问提权归 ac-security 行（needPermission 标注：
// write/edit=true）。算法住纯库：ac-edit-core（编辑引擎）+ ac-text-budget（token 截断）。
// 路径不存在：read 的 ENOENT 与 edit 的「文件不存在」附纠偏提示（最近存在祖先 /
// 近似条目 / 末段同名命中 / 换基准可解析——单源 ac-glob-core pathNotFoundHint，
// 与 grep/glob 同文案）；条目过滤与 read 目录列表同一黑名单判定。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { Context } from '@agentchat/cordis';
import {
  createAgentSandboxCache,
  createDenyListsFactory,
  DEV_MODE,
  isDeniedPath,
  isPathUnder,
  isPlainRelativePath,
  type DenyRowOptions,
  type SandboxResolverOptions,
  type SandboxWorkdirSource,
} from 'ac-sandbox-core';
import { sourceViewsOf } from 'ac-auth-core';
import { isFullAccessCall, widenToolsForGating } from 'ac-agents';
import type { AgentConfig } from 'ac-agents';
import { applyEditBatch, countLineChanges, normalizeToLF, withFileMutationQueue } from 'ac-edit-core';
import { isSharedTo, validateShare, addShare, removeShare, isValidAgentId, type ShareError } from 'ac-agents-core';
import { pathNotFoundHint } from 'ac-glob-core';
import { estimateTokens, safeClipByTokens } from 'ac-text-budget';
import { runAddress } from 'ac-conv-keys';
import { imageDimensionsOf } from 'ac-image-size'; // 读图前尺寸前置判定（与物化守卫同源）
import { displayEol, writeEol } from './eol.ts';

export type FsToolsRowOptions = SandboxResolverOptions & DenyRowOptions;

/** read 输出的 token 预算（防大文件撑爆上下文；超出安全截断并标注） */
const READ_TOKEN_BUDGET = 24000;

/** 图片边长硬限（px）：provider 视觉面统一口径（DeepSeek/GLM 8192）——
 *  与 ac-llm-pool 物化守同一值；read_image 源头前置判 */
const MAX_IMAGE_DIMENSION_PX = 8192;

/** 只读文件头部（≤limit 字节）：头解析判尺寸不解码像素，不必全读大图 */
function readFileHead(file: string, size: number, limit: number): Buffer {
  const buf = Buffer.alloc(Math.min(size, limit));
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buf, 0, buf.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  return buf;
}

/**
 * 图片内嵌指引（cr-2196 2026-12-29）。数据根内图片直接引用、不为内嵌复制——
 * cr-2170 起裸相对 screenshots/x.png 经读面上下文可渲染，旧文「裸相对不识别」
 * 已过时，且它促使模型把 browser 截图搬进 _tmp：搬运要拼数据根绝对路径（cwd
 * 是挂载工作区时数据根相对形 files/… 用不上），实拍三种失败——拼错数据根
 * New-Item 出影子目录 / 重命名了没搬 / 正文引用名与副本名不符。数据根外的
 * 复制目标给**可照抄**的绝对路径（正斜杠形——PowerShell 与 markdown 都认）；
 * dataRoot / agentId 缺席回落相对形描述。
 */
function imageEmbedGuide(dataRoot: unknown, agentId: unknown): string {
  const head = '图片展示：用 ![说明](路径)。数据根内图片直接引用、不要为内嵌复制文件——以下形态都能渲染：files/…（数据根相对形：上传 / read_image 返回的 ref）、screenshots/x.png（browser 截图的 relPath）、工作区内绝对路径。';
  if (typeof dataRoot === 'string' && dataRoot !== '' && typeof agentId === 'string' && agentId !== '') {
    const dir = path.resolve(dataRoot, 'files', agentId, '_tmp').replace(/\\/g, '/');
    return head + '只有工作区外的图片才需先复制到本 Agent 临时图片区（目标目录绝对路径，照抄勿凭记忆拼：' + dir + '/），再按 files/' + agentId + '/_tmp/<文件名> 引用；该区 GC 按引用回收。';
  }
  return head + '只有工作区外的图片才需先复制到本 Agent 临时图片区 files/<本 Agent>/_tmp/（上传/截图同区，GC 按引用回收），再内嵌。';
}

/**
 * 注入即快照（cr-2121 2026-12-27）：图片落内容寻址的不可变副本
 * `<dataRoot>/files/<bucket>/_tmp/<sha1-12><ext>`（与上传 saveWorkspaceUpload
 * 同形：同内容同名、已存在即跳过），返回数据根相对 ref；dataRoot 缺席 /
 * 读写失败 → undefined（调用方回落源路径，注入不因此失败）。
 * 为什么必须快照：回放物化按 ref 现读文件、mtime/size 变即重物化
 *（ac-llm-pool workspaceMediaResolver）——ref 指向可变路径时，源文件被覆写
 *（测试脚本重生成截图）会让历史图片字节漂移：provider 前缀缓存从该图起
 * 全断（实测单步丢 8~41 万 token 命中），且模型所见的历史画面被事后改写。
 */
function snapshotImage(file: string, bucket: string, dataRoot: string | undefined): string | undefined {
  if (typeof dataRoot !== 'string' || dataRoot === '') return undefined;
  try {
    const data = fs.readFileSync(file);
    const dir = path.resolve(dataRoot, 'files', bucket, '_tmp');
    const storedName = createHash('sha1').update(data).digest('hex').slice(0, 12) + path.extname(file).toLowerCase();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, storedName);
    if (!fs.existsSync(target)) fs.writeFileSync(target, data);
    return `files/${bucket}/_tmp/${storedName}`;
  } catch {
    return undefined;
  }
}

/** Node「未找到」类错误码：ENOENT 路径不存在 / ENOTDIR 中间段是文件 */
function isNotExistError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** 版本保护拒绝（applyEditBatch beforeWrite 钩子抛出；与编辑引擎错误分流） */
class VersionRejectedError extends Error {}

/** 兼容旧 camelCase 入参的兜底读取 */

function runAddressOf(call: { agentId?: string; conversationId?: string }): string | undefined {
  return runAddress(call.agentId, call.conversationId);
}

function readPathArg(args: Record<string, unknown>): string {
  const p = args.file_path ?? args.filePath ?? args.path;
  if (typeof p !== 'string' || !p) {
    throw new Error('缺少 file_path 参数（目标文件路径，相对工作区）。');
  }
  return p;
}

export const name = 'ac-fs-tools';

// ── 扩展自述（注册制目录：ac-web-api 扫 cordis registry 读取本声明——插件清单 label 数据源）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'fs-tools',
  label: '文件读写',
  description: '文件读写工具行（read/write/edit 等）',
};

export const inject = ['tools', 'agentLoop'];

/** @ 路径引用约定（DSH FILE_REFERENCE_PROMPT 同族）：read 的 owner 行
 *  教语法——条件安装（Agent 生效工具集含 read 才注入，不教做不到的事）；
 *  只依赖工具集 → KV 前缀随工具集稳定（段名 = REFERENCE_FS）。 */
const FILE_MENTION_GUIDE =
  '[引用约定] 用户消息中的 @<路径>（含空格形如 @"路径"，目录以尾斜杠标识）是用户明确引用的文件/目录：'
  + '需要内容时用 read 读取（read 目录即列表）；未读取前不要声称已查看其内容。';

export function apply(ctx: Context, options: FsToolsRowOptions = {}) {
  // 沙箱解析基准：Agent 专用空间 <root>/files/<agentId>
  // （ac-workspace.sandboxWorkdir 唯一事实源；无执行身份/未装 workspace 行
  // → 行缺省 cwd）。按基准缓存解析器（共用实现住 ac-sandbox-core）。
  const sandboxOf = createAgentSandboxCache(options, () =>
    ctx.get('workspace') as SandboxWorkdirSource | undefined,
  );

  /** agents 软依赖（档位判定 tierOf 单源） */
  const agentsOf = (): { get(id: string): AgentConfig | undefined } | undefined =>
    ctx.get('agents', false) as { get(id: string): AgentConfig | undefined } | undefined;

/**
 * 文件版本服务软依赖面：行缺席 / 无流身份 = 不检测，不阻断写。
 * 与 snapshotBefore 同款探测——版本保护是正确性增强而非写路径前提。
 */
type VersionsFace = {
  noteRead(call: { agentId?: string; conversationId?: string }, absPath: string, content: string): boolean;
  beforeWrite(call: { agentId?: string; conversationId?: string }, absPath: string, kind: 'edit' | 'write'):
    | { ok: true; prev: string | null }
    | { ok: false; message: string };
  afterWrite(
    call: { agentId?: string; conversationId?: string },
    absPath: string,
    tool: string,
    prev: string | null,
    content: string | null,
    added: number | null,
    removed: number | null,
  ): string | undefined; // 返回 = 连续编辑提示，undefined = 无
};

  /**
   * 文件首见快照软依赖：write/edit 写路径前调 ensure——

   * 会话×文件首见时存磁盘内容（前端文件编辑面板的存量初版 diff 底）。
   * 本行缺席（ctx.get 可选探测）/ 无会话上下文 = 静默跳过，不阻断写。
   */
  function snapshotBefore(call: { conversationId?: string }, file: string): void {
    if (!call.conversationId) return;
    const svc = ctx.get('fileSnapshots', false) as
      | { ensure(conversationId: string, absPath: string): boolean }
      | undefined;
    void svc?.ensure(call.conversationId, file);
  }

  /** 版本服务软探测（见 VersionsFace） */
  function versionsOf(): VersionsFace | undefined {
    return ctx.get('fileVersions', false) as VersionsFace | undefined;
  }

  /**
   * 共享授予预授权：目标落在其他 Agent 共享给本 Agent 的根内
   * → 写入是「知情协作」，与朴素相对路径同权放行（allow ≠ full-access，
   * 沙箱轴仍管范围——共享根已由 WorkspaceShim 并入允许根）。不加这条，
   * 成员写共享文件必用绝对路径 → ask → 无人协作（agent~agent）直接拒。
   * dataRoot 取 workspace.root（与 deny 装配同源）。
   */
  function sharedTo(call: { agentId?: string } | undefined, p: string): boolean {
    if (call?.agentId === undefined) return false;
    const ws = ctx.get('workspace') as { root?: unknown } | undefined;
    if (typeof ws?.root !== 'string') return false;
    return isSharedTo(ws.root, call.agentId, path.resolve(sandboxOf(call).workdir, p));
  }



  /** per-call 两态判定：full 唯一来源 = 门注入的
   *  call.access——isFullAccessCall 单源；沙箱态 = 其余一切 */
  function isFull(call: { agentId?: string; access?: string }): boolean {
    return isFullAccessCall(call);
  }

  // 双黑名单装配（per-call，单源 ac-sandbox-core createDenyListsFactory
  // ——与 fs-search / str-replace-editor 基线同源不漂移；workspace 缺失时
  // best-effort 只查追加项并告警一次，ac-security 加严层 fail-closed 兜底）
  const denyListsOf = createDenyListsFactory(
    options,
    {
      workspaceOf: () => ctx.get('workspace') as { root?: unknown } | undefined,
      agentsOf: () => agentsOf() as { settingsOf?(id: string, name?: string): unknown } | undefined,
      // source 视图读授权：inline grant 投影 → 物化目录前缀。
      // sourceViewsOf 是 ac-auth-core 纯函数（读 agents/<id>/auth.json 投影），
      // 每 call 现算——与授权面「每 run 前重读」的最终一致语义同拍。
      sourceViewsOf: (agentId) => {
        const ws = ctx.get('workspace') as { root?: unknown } | undefined;
        const root = typeof ws?.root === 'string' ? ws.root : undefined;
        if (root === undefined) return [];
        return sourceViewsOf(root, agentId).map((sv) => sv.source + '/' + sv.view);
      },
    },
    () => ctx.logger.warn(
      '[fs-tools] workspace 服务不可用：访问黑名单系统域部分（控制面/持久化域）无法锚定数据根——基线仅检查追加项（best-effort；ac-security 行如装载则 fail-closed 兜底）。',
    ),
  );

  /** 读面双黑名单命中判定（read 路径判定与目录列表条目过滤共用单源；
   * accessDeny 全档 + readDeny 非 full 档——与 fs-search 检索结果过滤同口径。
   * source 视图白名单豁免：落在授权物化目录内的【读】放行
   * （exports/ 双禁表上的授权读口）；写路径不豁免（readDenyHitOf 只辖读）。 */
  function readDenyHitOf(
    call: { agentId?: string; access?: string },
  ): (abs: string) => 'access' | 'read' | undefined {
    const deny = denyListsOf(call);
    const skipReadDeny = isFull(call);
    return (abs: string): 'access' | 'read' | undefined => {
      if (deny.sourceAllowed.some((dir) => isPathUnder(abs, dir))) return undefined;
      if (isDeniedPath(deny.accessDeny, abs)) return 'access';
      if (!skipReadDeny && isDeniedPath(deny.readDeny, abs)) return 'read';
      return undefined;
    };
  }

  /** 读路径黑名单判定（read/glob/grep 共用口径）：命中类别 → 面向模型的消息 */
  function readDeniedMessage(
    call: { agentId?: string; access?: string },
    file: string,
    raw: string,
  ): string | undefined {
    const hit = readDenyHitOf(call)(file);
    // dev 模式下系统域默认表不注入，命中 access = 追加项（行配置/
    // settings 显式追加）——消息如实呈现，不误导为默认表拦截
    if (hit === 'access') {
      const tag = DEV_MODE ? '（开发者模式：系统域默认表已解除，此为显式追加项拦截）' : '';
      return '路径被访问黑名单拒绝（系统域读+写双禁）' + tag + '：' + raw;
    }
    if (hit === 'read') return '路径被读黑名单拒绝（用户域机密；full-access 档跳过）：' + raw;
    return undefined;
  }

  /**
   * 「路径不存在」纠偏提示行（read/edit 共用；grep/glob 同源）：
   * 空串或以 \n 起头的多行文案，调用方接在各自首行之后。黑名单判定与 read 目录
   * 列表同一来源——被拒条目名不进提示。
   */
  async function notFoundHint(
    call: { agentId?: string; access?: string },
    raw: string,
    abs: string,
  ): Promise<string> {
    const hitOf = readDenyHitOf(call);
    const lines = await pathNotFoundHint(raw, abs, {
      anchor: sandboxOf(call).workdir,
      isDenied: (a) => hitOf(a) !== undefined,
    });
    return lines.length > 0 ? '\n' + lines.join('\n') : '';
  }

  // ---- REFERENCE_FS 段：@ 路径引用约定 + GUIDELINES_FS 段：文件操作指引 ----
  // （read 的 owner 行条件注入；门控 = widenToolsForGating 展开面，
  //  PTC 下 request.tools 收窄成 ['run_code']——按能力面展开判「read 在场」，
  //  否则 @ 引用约定整段丢失（模型能 tools.read 却不识 @ 语法））
  ctx.agentLoop.registerPromptSection({
    name: 'REFERENCE_FS',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools, request.deferred));
      return names.has('read') ? FILE_MENTION_GUIDE : '';
    },
  }, 'ac-fs-tools');
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_FS',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools, request.deferred));
      if (names.has('read') && names.has('write') && names.has('edit')) {
        return "文件操作：改现有文件用 edit——old_string 从 read 输出原样复制（自拟文本会匹配失败）；连续编辑同一段前重新 read（上次编辑的产物 ≠ 记忆中的文本）；多处独立修改并行发多个 edit。write 是整文件覆盖，只用于新建；覆盖已存在文件前必须先 read（版本保护拒绝没读过的文件）。pwsh 改过的文件要重读再 edit（版本保护会拒绝基于陈旧 read 的改写并附 diff）。找文件用 glob、搜内容用 grep，不确定位置先 glob，不凭记忆拼路径。重复/相似文本块优先用命令工具或 write 整段重写。发现文件存在非本会话的未预期内容（他人在途工作）先停下询问，不要覆盖。大文件改写：read 可能截断（size/total_lines 远超所读行数），禁「read 全文 → 内存拼改 → write 整写」；用 edit（不触碰未读区段）或命令工具原生读改写，写前核对 total_lines。" + imageEmbedGuide((ctx.get('workspace') as { root?: unknown } | undefined)?.root, request.agent) + "无法内嵌的用行内代码给原路径。";
      }
      if (names.has('read') && names.has('write') && !names.has('edit')) {
        return '文件操作：edit 不可用，修改文件需先 read 再用 write 写入完整内容。';
      }
      return '';
    },
  }, 'ac-fs-tools');

  // ---- read：文件（行号分页 + token 预算截断）或目录列表 ----
  // fs 标签：文件族门禁——存量 Agent 由
  // agent-store 读边界归一补 'fs'；程序化模式 include 用 tag:fs 引用
  ctx.tools.register({
    name: 'read',
    description:
      '读取文本文件并返回带行号的内容（output: { path, content: "1:…\\n2:…", size, total_lines, … }）；read 同时登记文件版本票据——后续 edit/write 据此检测陈旧写（文件被其他执行流/命令改过则拒绝）；note 含「已被修改」= 相对你上次读取变了，此前读过的页可能过时。'
      + 'file_path 是目录时返回条目清单（output: { path, type: "directory", items: Array<{ name, type: "file"|"directory" }>, count }——目录在前、按名排序，条目是对象数组不是字符串数组）。',
    // authored 摘要：派生首句会带 output 形状（用法非选型）
    summary: '读取文本文件（带行号；大文件可能截断，按 offset/limit 分页；登记版本票据供 edit/write 陈旧检测）；路径是目录时返回条目清单',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '文件或目录路径' },
        offset: { type: 'number', description: '起始行号（默认 1）', minimum: 1 },
        limit: { type: 'number', description: '最多返回的行数（默认 2000，最大 5000）', minimum: 1, maximum: 5000 },
      },
      required: ['file_path'],
    },
    async execute(args, call) {
      try {
        const p = readPathArg(args);
        // 读不设防：脱离工作区沙箱——相对路径按锚点解析（与写侧
        // 基线同源锚点），只过双黑名单（无 allowed-roots 越界判定）
        const file = path.resolve(sandboxOf(call).workdir, p);
        const denied = readDeniedMessage(call, file, p);
        if (denied) return { ok: false, error: denied };
        let stat: fs.Stats;
        try {
          stat = fs.statSync(file);
        } catch (err) {
          // ENOENT/ENOTDIR 不回 Node 裸文案（stat 'C:\…' 不含纠偏信息）——
          // 改走纠偏提示；其他错误交给外层 catch 原样回报
          if (!isNotExistError(err)) throw err;
          return { ok: false, error: '路径不存在: ' + p + await notFoundHint(call, p, file) };
        }
        if (stat.isDirectory()) {
          // 条目级双黑名单过滤（发现面口径对齐 glob/grep 结果过滤：列父目录
          // 时 .env / 持久化域树等敏感条目名不外显——文件分支由上方路径判定拦截）
          const hitOf = readDenyHitOf(call);
          const entries = fs.readdirSync(file, { withFileTypes: true });
          const items = entries
            .filter((entry) => hitOf(path.join(file, entry.name)) === undefined)
            .map((entry) => ({
              name: entry.name,
              type: entry.isDirectory() ? 'directory' : 'file',
            }));
          items.sort((a, b) => {
            if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
            return a.name.localeCompare(b.name);
          });
          return { ok: true, output: { path: p, type: 'directory', items, count: items.length } };
        }
        const rawText = fs.readFileSync(file, 'utf-8');
        const content = displayEol(rawText, file);
        const lines = content.split('\n');
        const total = lines.length;
        // 版本票据：本次 read 的版本入表（后续 edit/write 写前比对）。
        // 返回 true = 相对本流上次 read 已变更（别的流/外部改了）——分页读取
        // 时附警告，防第 1 页旧内容 + 第 2 页新票据把陈旧视图洗白
        const changedSinceLastRead = versionsOf()?.noteRead(call, file, rawText) ?? false;


        // 分段读取（offset 1 基；limit 缺省 2000）
        const start = Math.max(1, Math.floor(Number(args.offset) || 1));
        const maxLines = Math.min(5000, Math.max(1, Math.floor(Number(args.limit) || 2000)));
        const slice = lines.slice(start - 1, start - 1 + maxLines);
        const truncated = start - 1 + maxLines < total;

        const numbered = slice.map((l, idx) => `${start + idx}:${l}`).join('\n');
        // token 预算截断：超出预算保头截断 + 标注
        let text = numbered;
        const notes: string[] = [];
        if (estimateTokens(text) > READ_TOKEN_BUDGET) {
          text = safeClipByTokens(text, READ_TOKEN_BUDGET, false);
          notes.push(`内容超出 token 预算（${READ_TOKEN_BUDGET}），已截断；用 offset/limit 分段读取`);
        }
        if (truncated) notes.push(`共 ${total} 行，仅返回 ${slice.length} 行；next_offset=${start + maxLines}`);
        if (changedSinceLastRead) notes.push('⚠️ 此文件自你上次读取后已被修改（其他执行流/Agent/外部进程）——本页内容是当前磁盘版本，此前读过的页可能已过时');

        return {
          ok: true,
          output: {
            path: p,
            content: text,

            size: stat.size,
            total_lines: total,
            ...(notes.length > 0 ? { note: notes.join('；') } : {}),
            ...(truncated ? { truncated: true, next_offset: start + maxLines } : {}),
          },
        };
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });

  // ---- read_image：本地图片 → 多模态注入 ----
  // 注入型工具（load_skill 同款哲学）：返回轻量回执 status:"injected"，
  // 图片本体经 run 级 durable 注入（injectDurable user 消息携带 attachments
  // 引用）——provider 适配层物化 image_url（workspace resolveFile → data
  // base64，LRU 缓存）；非视觉模型自动剥离附件（降级文本占位）。
  // 引用 = 不可变快照（snapshotImage，cr-2121）：源文件之后被覆写不漂移
  // 历史图片字节——provider 前缀缓存与模型所见历史都因此稳定。
  // 图片域白名单（与 ac-llm-pool MEDIA_MIME 图片子集同口径）。
  ctx.tools.register({
    name: 'read_image',
    description:
      '读取本地图片文件并注入多模态上下文（png/jpg/jpeg/gif/webp）。注意：注入型工具——返回值只有 path/mime/size/status:"injected" 回执，图片不进返回值（由注入机制随后进入上下文，模型在下一步看到图片本体；注入的是调用时的快照——之后源文件被改写不影响已注入的图，要看新图请重新调用）；程序内判定成功看 status 字段，不要把返回值当数据处理。多图可传 paths 数组（一次注入多张）。非视觉模型会剥离图片（文本占位）；宽或高超 8192px 的图会被拒物化为文本占位（provider 硬限）——超长截图请先缩小或分段。图片必须在 workspace 可解析范围内（Agent 专用空间或挂载的工作区）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图片文件路径（相对工作目录或绝对路径）' },
        paths: { type: 'array', items: { type: 'string' }, description: '多图批量：图片路径数组（与 path 二选一）' },
        detail: { type: 'string', enum: ['low', 'high', 'original', 'auto'], description: '细节级别（DeepSeek 语义；GLM 忽略。默认 auto）' },
      },
    },
    async execute(args, call) {
      try {
        const listed: string[] = [];
        if (typeof args.path === 'string' && args.path) listed.push(args.path);
        if (Array.isArray(args.paths)) {
          for (const p of args.paths) if (typeof p === 'string' && p) listed.push(p);
        }
        if (listed.length === 0) return { ok: false, error: '缺少 path/paths 参数（图片文件路径）' };
        if (listed.length > 5) return { ok: false, error: '单次最多注入 5 张图片' };
        const detail = args.detail === 'low' || args.detail === 'high' || args.detail === 'original' || args.detail === 'auto' ? args.detail : undefined;
        const IMAGE_MIME: Partial<Record<string, string>> = {
          '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
          '.gif': 'image/gif', '.webp': 'image/webp',
        };
        // 解析 + 校验（读不设防语义与 read 同源：锚点解析 + 双黑名单）
        const sandbox = sandboxOf(call);
        const images: Array<{ ref: string; mime: string; size: number; name: string }> = [];
        const errors: string[] = [];
        const ws = ctx.get('workspace', false) as { root?: string; resolveFile?(ref: string): string } | undefined;
        // 快照桶 = 执行 Agent（无身份 / 含路径组件 → shared，与上传同口径）
        const bucket = call.agentId !== undefined && isValidAgentId(call.agentId) ? call.agentId : 'shared';
        for (const raw of listed) {
          const file = path.resolve(sandbox.workdir, raw);
          const denied = readDeniedMessage(call, file, raw);
          if (denied) { errors.push(raw + ': ' + denied); continue; }
          let stat: fs.Stats;
          try {
            stat = fs.statSync(file);
          } catch {
            errors.push(raw + ': 文件不存在');
            continue;
          }
          if (!stat.isFile()) { errors.push(raw + ': 不是文件'); continue; }
          const ext = path.extname(file).toLowerCase();
          const mime = IMAGE_MIME[ext];
          if (mime === undefined) { errors.push(raw + ': 不支持的图片格式（png/jpg/jpeg/gif/webp）'); continue; }
          // ref = 绝对路径（resolveFile 受理 workspace 根内绝对路径）；
          // workspace 服务缺席 / 不可解析（workspace 根外）→ 该图降级报错
          if (typeof ws?.resolveFile !== 'function') {
            errors.push(raw + ': workspace 服务不可用——图片注入需要 workspace 解析面');
            continue;
          }
          try {
            ws.resolveFile(file);
          } catch {
            errors.push(raw + ': 图片在 workspace 范围外（媒体物化仅限工作区目录内；请把图片复制到工作区后重试）');
            continue;
          }
          // 源头可判即前置判——超 8192px 的图注入后必被物化层拒
          // （provider 视觉面硬限），此处直接给出可操作原因，模型不必等
          // 到「图片无法加载」的含糊降级再猜
          const dims = imageDimensionsOf(readFileHead(file, stat.size, 64 * 1024));
          if (dims !== undefined && Math.max(dims.width, dims.height) > MAX_IMAGE_DIMENSION_PX) {
            errors.push(raw + ': 图片 ' + dims.width + '×' + dims.height + ' 超出 ' + MAX_IMAGE_DIMENSION_PX + 'px 硬限（provider 视觉面）——请缩小或分段后再注入');
            continue;
          }
          // 注入即快照（cr-2121）：ref 指向不可变副本；快照不可得 / 不可物化
          // （resolveFile 拒）→ 回落源路径（旧行为，注入不因此失败）
          const snapshot = snapshotImage(file, bucket, ws.root);
          let ref = file;
          if (snapshot !== undefined) {
            try { ws.resolveFile(snapshot); ref = snapshot; } catch { /* 不可物化：回落源路径 */ }
          }
          images.push({ ref, mime, size: stat.size, name: path.basename(file) });
        }
        if (images.length === 0) {
          return { ok: false, error: '没有可注入的图片：' + errors.join('；') };
        }
        // 注入：run 级 durable（与 skill 正文同通道——进工作数组一次、后续
        // 步继承；落账经 loop/inject-consumed → ac-ledger，attachments 随行）
        // attachments 带 filename——降级占位/跳过说明按名指认（缺省回落
        // ref = 绝对路径长串，与回执里的文件名对不上）
        const loop = ctx.get('agentLoop', false) as
          | { injectDurable(handle: string, message: { role: string; content: string; attachments?: unknown[] }, meta?: { injectSource: string; label?: string }): boolean }
          | undefined;
        const handle = runAddressOf(call);
        if (loop === undefined || handle === undefined) {
          return { ok: false, error: '当前无活跃 run 或 agentLoop 不可用——图片注入需要 run 上下文（在 run 内调用，勿在收束后的续发里用）' };
        }
        const names = images.map((i) => i.name).join('、');
        const ok = loop.injectDurable(
          handle,
          {
            role: 'user',
            content: '已注入图片 ' + names + '（read_image 调用回执）——图片本体随本消息的附件投递，请基于图片内容继续任务。',
            attachments: images.map((i) => ({ kind: 'image', ref: i.ref, mime: i.mime, filename: i.name, ...(detail !== undefined ? { detail } : {}) })),
          },
          { injectSource: 'image', label: '已注入图片 ' + names },
        );
        if (!ok) return { ok: false, error: '注入失败（run 已收束）——在 run 内调用 read_image' };
        return {
          ok: true,
          output: {
            injected: images.length,
            images: images.map((i) => ({ name: i.name, mime: i.mime, size: i.size })),
            ...(errors.length > 0 ? { skipped: errors } : {}),
            status: 'injected',
          },
        };
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });

  // ---- write：创建/覆盖文件（同文件经突变队列串行化） ----
  ctx.tools.register({
    name: 'write',
    needPermission: true,
    // risk 自评：朴素相对路径 → allow——直通后沙箱轴照拦（allow ≠ full-access，
    // 实权限比「批准→full-access」窄）；其余（绝对路径/../.. 段）→ ask 上抛审批链。
    // 落在他人共享给本 Agent 的根内 → allow（知情协作预授权，见 sharedTo）。
    risk: (args, call) => (isPlainRelativePath(readPathArg(args)) || sharedTo(call, readPathArg(args)) ? 'allow' : 'ask'),

    description: '创建或覆盖文本文件。版本保护：覆盖已存在的文件前必须先 read（否则拒绝——write 没有兜底，会抹掉他人/其他进程的在途修改）；新建文件不受限。',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '文件路径' },
        content: { type: 'string', description: '文件完整内容' },
      },
      required: ['file_path', 'content'],
    },
    async execute(args, call) {
      // 行变更统计（队列回调内赋值；扩散进结果——undefined 时省略键）
      let writeDiffStat: { diff_added: number; diff_removed: number } | undefined;
      try {
        const p = readPathArg(args);
        const content = args.content;
        if (typeof content !== 'string') {
          return { ok: false, error: '缺少 content 参数（文件完整内容）' };
        }
        // 写基线档位感知：full（门注入）跳过沙箱白名单
        // （accessDeny 不跳过——域规则与档位正交）；沙箱态沙箱内
        const sandbox = sandboxOf(call);
        const file = isFull(call)
          ? path.resolve(sandbox.workdir, p)
          : sandbox.resolve(p);
        const deny = denyListsOf(call);
        if (isDeniedPath(deny.accessDeny, file)) {
          // dev 模式下系统域默认表不注入——命中即追加项（行配置/
          // settings 显式追加），消息如实呈现
          const devTag = DEV_MODE ? '（开发者模式：系统域默认表已解除，此为显式追加项拦截）' : '';
          return { ok: false, error: '路径被访问黑名单拒绝（系统域读+写双禁，不随档位跳过）' + devTag + '：' + p };
        }
        snapshotBefore(call, file); // 首见快照（覆盖写前存底；幂等）
        const versions = versionsOf();
        const rejection = await withFileMutationQueue(file, async (): Promise<string | undefined> => {
          // 版本保护：写前校验（队列内——与写同临界区）
          let versionPrev: string | null = null;
          if (versions) {
            const gate = versions.beforeWrite(call, file, 'write');
            if (!gate.ok) return gate.message;
            versionPrev = gate.prev;
          }
          fs.mkdirSync(path.dirname(file), { recursive: true });
          // 旧内容快照（行变更统计 +N/-M 数据源；不存在/二进制读失败按新建计）
          let prev = '';
          let existed = false;
          try {
            prev = fs.readFileSync(file, 'utf-8');
            existed = true;
          } catch { /* 新建文件 */ }
          const normalized = writeEol(content, file);
          fs.writeFileSync(file, normalized, 'utf-8');
          const { added, removed } = existed ? countLineChanges(prev, normalized) : { added: normalized.split('\n').length, removed: 0 };
          writeDiffStat = { diff_added: added, diff_removed: removed };
          // 写后落链 + 票据更新
          versions?.afterWrite(call, file, 'write', versionPrev, normalized, added, removed);
          return undefined;
        });
        if (rejection !== undefined) return { ok: false, error: rejection };
        return { ok: true, output: { message: `已写入 ${p}`, path: p, ...(writeDiffStat ?? {}) } };
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });

  // ---- edit：old_string/new_string 文本匹配编辑（编辑引擎住 ac-edit-core） ----
  ctx.tools.register({
    name: 'edit',
    needPermission: true,
    // risk 自评——判定与 write 同款（详见 write 注释；含共享预授权）
    risk: (args, call) => (isPlainRelativePath(readPathArg(args)) || sharedTo(call, readPathArg(args)) ? 'allow' : 'ask'),
    summary: '替换文本编辑现有文件（old_string 须在文件中唯一、从 read 输出原样复制；文件被他人改过则拒绝——重新 read 再编辑）',
    description: '通过替换文本内容来编辑文本文件。old_string 必须在文件中唯一、从 read 输出原样复制，须与 new_string 不同；行首缩进不同的文本会被拒绝（精确唯一即可——仅当 old_string 自身重复时才要求扩大上下文）。json/代码文件写回前做语法预检。版本保护：文件自你上次 read 后被其他执行流/Agent/命令修改过则拒绝，返回变更归因与 diff——重新 read 后再编辑。',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '文件路径' },
        old_string: { type: 'string', description: '要替换的原文（从 read 输出原样复制；须在文件中唯一）' },
        new_string: { type: 'string', description: '替换后的文本（须与 old_string 不同；传空字符串表示删除）' },
      },
      required: ['file_path', 'old_string', 'new_string'],
    },

    async execute(args, call) {
      let filePath = '';
      let fileAbs: string | undefined; // 解析后绝对路径提升到 try 外——catch 的纠偏提示需要它
      try {
        // ac-tools 执行入口按 schema 收敛（缺 old_string / 未知键即拒绝并内联参数表），
        // 工具体走到这里的 args 必已含三个 required 参数
        filePath = readPathArg(args);
        const oldText = args.old_string;
        const newText = args.new_string;
        if (typeof oldText !== 'string' || oldText.length === 0) {
          return { ok: false, error: '缺少 old_string 参数（要替换的原文，可从 read 输出原样复制）。' };
        }
        if (typeof newText !== 'string') {
          return { ok: false, error: '缺少 new_string 参数（替换后的新文本；传空字符串表示删除 old_string）。' };
        }

        // 写基线档位感知（与 write 同款）：full（门注入）
        // 跳过沙箱白名单；accessDeny 不随档位跳过
        const sandbox = sandboxOf(call);
        const file = isFull(call)
          ? path.resolve(sandbox.workdir, filePath)
          : sandbox.resolve(filePath);
        fileAbs = file;
        const deny = denyListsOf(call);
        if (isDeniedPath(deny.accessDeny, file)) {
          const devTag = DEV_MODE ? '（开发者模式：系统域默认表已解除，此为显式追加项拦截）' : '';
          return { ok: false, error: '路径被访问黑名单拒绝（系统域读+写双禁，不随档位跳过）' + devTag + '：' + filePath };
        }
        snapshotBefore(call, file); // 首见快照（编辑前存底；幂等）
        call.onProgress?.(`正在编辑: ${filePath}（1 处文本匹配）...\n`);
        const versions = versionsOf();
        let versionPrev: string | null = null;
        let burstNote: string | undefined;

        const { firstChangedLine, fuzzyMatches, diffAdded, diffRemoved, readback } = await applyEditBatch(file, {
          textEdits: [{ oldText: oldText as string, newText }],
          // 版本保护：校验在队列内、先于 old_string 匹配（外部改了但
          // old_string 恰好仍匹配 = 静默成功——正是要堵的洞）。抛 VersionRejected
          // 由外层 catch 转为引导消息。
          beforeWrite: versions
            ? () => {
                const gate = versions.beforeWrite(call, file, 'edit');
                if (!gate.ok) throw new VersionRejectedError(gate.message);
                versionPrev = gate.prev;
              }
            : undefined,
          afterWrite: versions
            ? (written, prevRaw) => {
                const stat = countLineChanges(prevRaw, written);
                burstNote = versions.afterWrite(call, file, 'edit', versionPrev, written, stat.added, stat.removed);
              }
            : undefined,
        });
        // 单处替换已落盘（old===new 前置拒绝）——输出不带 edits_applied 与 diff 文本
        // （模型自付 old/new 的复述），落点核验由 readback 承担
        call.onProgress?.(
          `编辑完成，1 处替换` + (fuzzyMatches > 0 ? `（含 ${fuzzyMatches} 处模糊匹配）` : '') + '\n',
        );
        const notes = [
          fuzzyMatches > 0
            ? '⚠️ 本次编辑含归一化模糊匹配（old_string 非原文精确复制）：编辑落点可能偏离预期，请核对下方 readback 与预期位置是否一致；连续编辑同一文件时 old_string 必须重新 read 获取。'
            : '',
          burstNote ?? '',
        ].filter(Boolean);
        return {
          ok: true,
          output: {
            path: filePath,
            file: path.basename(file),
            fuzzy_matches: fuzzyMatches,
            ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
            first_changed_line: firstChangedLine,
            diff_added: diffAdded,
            diff_removed: diffRemoved,
            ...(readback !== undefined ? { readback } : {}),
          },
        };
      } catch (err: unknown) {
        // 版本保护拒绝——引导消息原样透出（含归因 + diff + 指引）
        if (err instanceof VersionRejectedError) return { ok: false, error: err.message };
        let message = err instanceof Error ? err.message : String(err);
        if (/文件不存在/.test(message)) {

          // 纠偏提示：与 read/grep/glob 同源；abs 用 try 内已解析
          // 的值（未解析到即按锚点直解——resolve 抛错的消息不会命中「文件不存在」）
          message += await notFoundHint(call, filePath, fileAbs ?? path.resolve(sandboxOf(call).workdir, filePath));
        }
        // 转义指纹提示：只有这里握有**未解析的** filePath
        //（下面传给 applyEditBatch 的 file 已被 sandbox.resolve 成绝对路径，恒含
        // 分隔符）。「文件不存在 且 原始路径一个分隔符都没有」是模型把 Windows
        // 反斜杠路径写进 JS 字符串字面量、反斜杠被转义吃掉的典型指纹。
        if (/文件不存在/.test(message) && !/[\\/]/.test(filePath)) {
          return {
            ok: false,
            error: message + '（传入的路径不含任何分隔符——若你写的是 Windows 反斜杠路径，反斜杠可能已被字符串转义吃掉，请改用 / 或双反斜杠）',
          };
        }
        return { ok: false, error: message };
      }
    },
  });

  // ---- share / unshare：文件共享授予----
  // 自授语义：共享个人工作区的文件与在个人工作区写文件同权，只是让其他
  // Agent 可访问。四边界在 validateShare 一次判齐（只能分享自己能碰的 /
  // 不可转授 / deny 恒优先 / 登记文件恒禁 fs 直写——AUTHZ_FILE_PATTERNS）。
  const SHARE_ERR_TEXT: Record<ShareError['kind'], string> = {
    'not-allowed': '目标不在你的沙箱允许根内——只能共享你自己能访问的路径。',
    denied: '目标命中访问黑名单（凭据/授权工件/系统域）——不可共享。',
    're-share': '目标是其他 Agent 共享给你的——不可转授（防授权扩散）。让所有者直接共享给对方。',
    'not-found': '该路径不在你的共享登记中。',
    'bad-member': '成员 Agent id 非法（含路径组件或 ~）。',
  };

  /** 共享数据根（workspace.root——与 deny 装配同源） */
  function sharesDataRoot(): string | undefined {
    const ws = ctx.get('workspace') as { root?: unknown } | undefined;
    return typeof ws?.root === 'string' ? ws.root : undefined;
  }

  ctx.tools.register({
    name: 'share',
    needPermission: true,
    // 共享是授权动作：相对路径（共享自己空间内的东西）allow；绝对路径 ask
    risk: (args) => (isPlainRelativePath(readPathArg(args)) ? 'allow' : 'ask'),
    description:
      '把你工作区内的一个文件或目录以读写方式共享给其他 Agent。成员此后可直接 edit/write/pwsh 该路径（沙箱允许根并入 + 审批预授权）。只能共享你自己能访问的路径；不能转授他人共享给你的路径；撤销用 unshare。',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '要共享的文件或目录（相对你的工作区，或绝对路径）' },
        members: { type: 'array', items: { type: 'string' }, description: '成员 Agent id 列表' },
      },
      required: ['file_path', 'members'],
    },
    async execute(args, call) {
      try {
        if (call.agentId === undefined) return { ok: false, error: '共享需要执行身份（agentId）——宿主直调不可用。' };
        const dataRoot = sharesDataRoot();
        if (dataRoot === undefined) return { ok: false, error: 'workspace 服务不可用——无法定位共享登记。' };
        const p = readPathArg(args);
        const members = Array.isArray(args.members) ? (args.members as unknown[]).filter((x): x is string => typeof x === 'string') : [];
        if (members.length === 0) return { ok: false, error: '缺少 members（成员 Agent id 列表，至少一个）。' };
        const bad = members.find((m) => !isValidAgentId(m));
        if (bad !== undefined) return { ok: false, error: SHARE_ERR_TEXT['bad-member'] + '：' + bad };
        const self = members.find((m) => m === call.agentId);
        if (self !== undefined) return { ok: false, error: '不能把自己列为成员。' };
        // 不先过 sandbox.resolve：越界路径由 validateShare 的边界 1（只能分享
        // 自己能碰的）给出针对性引导，而非泛化的「路径越界」
        const sandbox = sandboxOf(call);
        const target = path.resolve(sandbox.workdir, p);
        const deny = denyListsOf(call);
        const isDenied = (abs: string): boolean => isDeniedPath(deny.accessDeny, abs) || isDeniedPath(deny.readDeny, abs);
        const v = validateShare(dataRoot, call.agentId, target, sandbox.allowedRoots, isDenied);
        if (!v.ok) return { ok: false, error: '共享被拒绝：' + SHARE_ERR_TEXT[v.error.kind] + ' 目标：' + p };
        if (!fs.existsSync(v.path)) return { ok: false, error: '目标不存在：' + p + '（共享要求路径已存在——先创建再共享）' };
        const entry = addShare(dataRoot, call.agentId, v.path, members);
        return {
          ok: true,
          output: {
            message: `已共享 ${p} 给 ${members.join('、')}（读写）`,
            path: p,
            abs: v.path,
            members: entry.members,
            note: '成员需用绝对路径访问该目标；成员侧沙箱与审批已放行。撤销：unshare。',
          },
        };
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });

  ctx.tools.register({
    name: 'unshare',
    needPermission: true,
    risk: (args) => (isPlainRelativePath(readPathArg(args)) ? 'allow' : 'ask'),
    description:
      '撤销对某文件/目录的共享。不给 members = 整条撤销；给 members = 只移出这些成员。对成员的下一次工具调用即时生效（表现为路径越界）。',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '要撤销共享的文件或目录' },
        members: { type: 'array', items: { type: 'string' }, description: '只移出的成员（省略 = 整条撤销）' },
      },
      required: ['file_path'],
    },
    async execute(args, call) {
      try {
        if (call.agentId === undefined) return { ok: false, error: '撤销共享需要执行身份（agentId）。' };
        const dataRoot = sharesDataRoot();
        if (dataRoot === undefined) return { ok: false, error: 'workspace 服务不可用——无法定位共享登记。' };
        const p = readPathArg(args);
        const members = Array.isArray(args.members) ? (args.members as unknown[]).filter((x): x is string => typeof x === 'string') : undefined;
        // 不经 sandbox.resolve：撤销不该因路径被移出允许根而做不到（读自己的登记）
        const target = path.resolve(sandboxOf(call).workdir, p);
        const r = removeShare(dataRoot, call.agentId, target, members);
        if (!r.ok) return { ok: false, error: '撤销失败：' + SHARE_ERR_TEXT[r.error.kind] + ' 目标：' + p };
        return {
          ok: true,
          output: { message: r.removed === 'entry' ? `已撤销 ${p} 的共享` : `已从 ${p} 的共享中移出 ${members!.join('、')}`, path: p },
        };
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });
}
