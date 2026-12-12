// ============================================================
// ac-str-replace-editor/src/index.ts —— str_replace_editor 工具行
//
// DSH dsh-tool-str-replace-editor 语义原样移植（src 平移，输出归一 {ok, output}）：
//   · view：文件 → 带行号文本（view_range [起,止]，-1 到文件尾）；
//     目录 → 下探两层的浅层列表（d/f 前缀）
//   · create：创建新文件（已存在拒绝）
//   · str_replace：字面量精确替换（old_str 须唯一；new_str 缺省空 = 删除）
//   · insert：插到第 insert_line 行之后（1 基，与 view 行号一致；0=开头）
// 修 src 已知缺口（地图 §3.4）：写操作经 ac-edit-core 突变队列串行化
// （同文件并行编辑交错风险收敛——与 read/write/edit 共享同一把锁；
// cr-364：读改写整段进队列——队列外先读再队列内写仍有 lost update 窗口）。
//
// 默认工具面之外（与 read/write/edit 功能重叠，DSH 兼容定位；原 fs_minimal
// 标签门禁随 requiredTags 退役——cr-953 起授权 = 行装载单闸）：不在任何
// 内置模板（最后一个引用方 __dsh_minimal__ 极简预设已退役，cr-1724），
// Agent 显式加装 str-replace-editor 行才装载。
// access-tier：needPermission=true（写面工具——权限轴档位门）；写基线
// 档位感知（full/审批 access 跳过沙箱白名单，accessDeny 不跳过）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context } from '@agentchat/cordis';
import {
  createAgentSandboxCache,
  createDenyListsFactory,
  DEV_MODE,
  isDeniedPath,
  isPlainRelativePath,
  type DenyRowOptions,
  type SandboxResolverOptions,
  type SandboxWorkdirSource,
} from 'ac-sandbox-core';
import { isFullAccessCall } from 'ac-agents';
import type { AgentConfig } from 'ac-agents';
import { isSharedTo } from 'ac-agents-core';
import { countLineChanges, withFileMutationQueue } from 'ac-edit-core';

export type StrReplaceEditorRowOptions = SandboxResolverOptions & DenyRowOptions;

/** 查看输出保留的字符上限（与 DSH maxOutputChars 缺省一致） */
const MAX_OUTPUT_CHARS = 16000;
/** 目录查看下探层数（与 DSH listDirectory 一致） */
const DIR_DEPTH = 2;
/** 目录查看跳过的条目（隐藏项 + node_modules + Python 缓存，与 DSH 一致） */
const DIR_SKIP = new Set(['node_modules', '__pycache__']);

const TRUNCATED_NOTE =
  '<response clipped><NOTE>为节省上下文仅展示了文件的一部分。请先用 grep 工具在文件内搜索以定位目标行号，再用 view_range 查看对应区间。</NOTE>';

function maybeTruncate(content: string): string {
  return content.length <= MAX_OUTPUT_CHARS ? content : content.slice(0, MAX_OUTPUT_CHARS) + TRUNCATED_NOTE;
}

/** 参数缺省校验（对齐 DSH requiredForCommand：undefined 报错；allowEmpty 控制空串） */
function requiredFor(value: string | undefined, parameter: string, command: string, allowEmpty = true): string {
  if (value === undefined) throw new Error(`命令 ${command} 缺少必填参数 \`${parameter}\``);
  if (!allowEmpty && value.length === 0) throw new Error(`命令 ${command} 的参数 \`${parameter}\` 不能为空`);
  return value;
}

/** 找出 search 在 content 中全部出现偏移 */
function matchOffsets(content: string, search: string): number[] {
  const offsets: number[] = [];
  let offset = 0;
  for (;;) {
    const idx = content.indexOf(search, offset);
    if (idx < 0) return offsets;
    offsets.push(idx);
    offset = idx + search.length;
  }
}

/** 偏移 → 1 基行号（多匹配报错时指明位置） */
function lineNumbersAt(content: string, offsets: number[]): number[] {
  let line = 1;
  let cursor = 0;
  return offsets.map((offset) => {
    while (cursor < offset) {
      if (content[cursor] === '\n') line += 1;
      cursor += 1;
    }
    return line;
  });
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/** 行尾归一（cr-1000 统一 LF）：bat/cmd 例外保持 CRLF（批处理执行必需）。
 *  view 显示层与 create/str_replace/insert 读写均过此门——严格逐字匹配
 *  空间与写入空间同为 LF，old_str 复制不再撞行尾差。 */
function eolNormalize(text: string, target: string): string {
  if (/\.(bat|cmd)$/i.test(target)) return text;
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/** 文件查看：cat -n 风格行号（6 宽右对齐 + 两空格） */
function formatFileView(displayPath: string, content: string, viewRange?: number[]): string {
  const allLines = content.split('\n');
  let lines = allLines;
  let initialLine = 1;
  let finalLine: number;
  let header = `以下是 ${displayPath} 的内容（共 ${allLines.length} 行，带行号）`;
  if (viewRange !== undefined) {
    const [start, end] = viewRange as number[];
    if (viewRange.length !== 2 || !Number.isInteger(start) || !Number.isInteger(end)) {
      throw new Error('无效的 view_range：应为两个整数组成的数组，如 [11, 12] 或 [11, -1]');
    }
    initialLine = start;
    finalLine = end;
    if (initialLine < 1 || initialLine > allLines.length) {
      throw new Error(`无效的 view_range [${viewRange.join(', ')}]：首元素 ${initialLine} 超出文件行范围 [1, ${allLines.length}]`);
    }
    if (finalLine !== -1 && finalLine > allLines.length) {
      throw new Error(`无效的 view_range [${viewRange.join(', ')}]：次元素 ${finalLine} 超出文件行范围 [1, ${allLines.length}]`);
    }
    if (finalLine !== -1 && finalLine < initialLine) {
      throw new Error(`无效的 view_range [${viewRange.join(', ')}]：次元素 ${finalLine} 应不小于首元素 ${initialLine}（-1 表示到文件尾）`);
    }
    lines = finalLine === -1 ? allLines.slice(initialLine - 1) : allLines.slice(initialLine - 1, finalLine);
    header += `，view_range=[${initialLine}, ${finalLine}]`;
  }
  const numbered = lines.map((line, idx) => `${String(initialLine + idx).padStart(6, ' ')}  ${line}`).join('\n');
  return maybeTruncate(`${header}:\n${numbered}\n`);
}

/** 目录查看：下探两层浅层列表（跳过隐藏/node_modules/__pycache__；d/f 前缀；按路径排序）。
 *  denyFilterOf：条目级双黑名单过滤（cr-364 发现面对齐——列目录时敏感条目
 *  不外显，与 fs-tools read 目录列表同口径；目录自身已过路径级判定） */
function formatDirectoryView(
  displayPath: string,
  rootAbs: string,
  denyFilterOf?: () => (abs: string) => 'access' | 'read' | undefined,
): string {
  const rows: string[] = [];
  const hitOf = denyFilterOf?.();
  const visit = (dirAbs: string, depth: number): void => {
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of dirents) {
      if (ent.name.startsWith('.') || DIR_SKIP.has(ent.name)) continue;
      const abs = path.join(dirAbs, ent.name);
      if (hitOf !== undefined && hitOf(abs) !== undefined) continue;
      const type = ent.isDirectory() ? 'd' : ent.isFile() ? 'f' : '?';
      rows.push(`${type}\t${toPosix(abs)}`);
      if (ent.isDirectory() && depth < DIR_DEPTH) visit(abs, depth + 1);
    }
  };
  rows.push(`d\t${toPosix(rootAbs)}`);
  visit(rootAbs, 1);
  const key = (row: string) => row.slice(row.indexOf('\t') + 1);
  rows.sort((left, right) => {
    const l = key(left);
    const r = key(right);
    return l < r ? -1 : l > r ? 1 : 0;
  });
  return maybeTruncate(
    `以下是 ${displayPath} 下最深两层的文件与目录（不含隐藏项、node_modules 与 Python 缓存目录）:\n${rows.join('\n')}\n`,
  );
}

/** 解析已存在目标（view 允许目录；修改命令仅限常规文件） */
function statExisting(pathInput: string, target: string, command: string): 'file' | 'directory' {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    throw new Error(`路径不存在: ${pathInput}（${command} 需要已存在的目标）`);
  }
  if (stat.isDirectory() && command !== 'view') {
    throw new Error(`path 是目录（${pathInput}）：只有 view 命令可用于目录`);
  }
  return stat.isDirectory() ? 'directory' : 'file';
}

export const name = 'ac-str-replace-editor';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明——插件清单 label 数据源）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'str-replace-editor',
  label: '精准编辑器',
  description: 'str_replace_editor 工具行（精准字符串替换原子改写；默认工具面之外，Agent 显式加装才装载）',
};

export const inject = ['tools'];

export function apply(ctx: Context, options: StrReplaceEditorRowOptions = {}) {
  // 沙箱解析基准（M18 反馈 #3）：Agent 专用空间（ac-workspace.sandboxWorkdir
  // 唯一事实源；缺 → 行缺省）。按基准缓存解析器（共用实现住 ac-sandbox-core）。
  const sandboxOf = createAgentSandboxCache(options, () =>
    ctx.get('workspace') as SandboxWorkdirSource | undefined,
  );

  /** agents 软依赖（档位判定 tierOf 单源） */
  const agentsOf = (): { get(id: string): AgentConfig | undefined } | undefined =>
    ctx.get('agents', false) as { get(id: string): AgentConfig | undefined } | undefined;

  /**
   * 文件首见快照软依赖（方案 C）：create/str_replace/insert 写路径前
   * 调 ensure——会话×文件首见时存磁盘内容。本行缺席 / 无会话上下文
   * = 静默跳过，不阻断写。
   */
  function snapshotBefore(call: { conversationId?: string }, file: string): void {
    if (!call.conversationId) return;
    const svc = ctx.get('fileSnapshots', false) as
      | { ensure(conversationId: string, absPath: string): boolean }
      | undefined;
    svc?.ensure(call.conversationId, file);
  }

  /** 共享授予预授权（cr-1654；与 ac-fs-tools sharedTo 同形） */
  function sharedTo(call: { agentId?: string } | undefined, p: string): boolean {
    if (call?.agentId === undefined) return false;
    const ws = ctx.get('workspace') as { root?: unknown } | undefined;
    if (typeof ws?.root !== 'string') return false;
    return isSharedTo(ws.root, call.agentId, path.resolve(sandboxOf(call).workdir, p));
  }

  /**
   * 文件版本服务软依赖面（cr-1653；与 ac-fs-tools VersionsFace 同形）：

   * 行缺席 = 不检测，不阻断写。str_replace/insert = edit 类（有 old_str/行号
   * 兜底）；create 只新建不覆盖，不经版本门（存在性检查已是它的保护）。
   */
  function versionsOf(): {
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
    ): void;
  } | undefined {
    return ctx.get('fileVersions', false) as ReturnType<typeof versionsOf> | undefined;
  }


  /** per-call 两态判定（cr-1082 批B）：full 唯一来源 = 门注入的
   *  call.access——isFullAccessCall 单源；沙箱态 = 其余一切 */
  function isFull(call: { agentId?: string; access?: string }): boolean {
    return isFullAccessCall(call);
  }

  /** 读面双黑名单命中判定（view 路径判定与目录列表条目过滤共用单源；
   * accessDeny 全档 + readDeny 非 full 档——与 fs-tools readDenyHitOf 同口径，
   * cr-364 条目过滤对齐） */
  function readDenyHitOf(
    call: { agentId?: string; access?: string },
  ): (abs: string) => 'access' | 'read' | undefined {
    const deny = denyListsOf(call);
    const skipReadDeny = isFull(call);
    return (abs: string): 'access' | 'read' | undefined => {
      if (isDeniedPath(deny.accessDeny, abs)) return 'access';
      if (!skipReadDeny && isDeniedPath(deny.readDeny, abs)) return 'read';
      return undefined;
    };
  }

  // 双黑名单装配（per-call，cr-363 并源 ac-sandbox-core createDenyListsFactory
  // ——与 fs-tools / fs-search 基线同源不漂移；workspace 缺失时 best-effort
  // 只查追加项并告警一次（本行原缺失告警——三姊妹走散的实证，随并源补齐），
  // ac-security 加严层 fail-closed 兜底）
  const denyListsOf = createDenyListsFactory(
    options,
    {
      workspaceOf: () => ctx.get('workspace') as { root?: unknown } | undefined,
      agentsOf: () => agentsOf() as { settingsOf?(id: string, name?: string): unknown } | undefined,
    },
    () => ctx.logger.warn(
      '[str-replace-editor] workspace 服务不可用：访问黑名单系统域部分（控制面/持久化域）无法锚定数据根——基线仅检查追加项（best-effort；ac-security 行如装载则 fail-closed 兜底）。',
    ),
  );

  ctx.tools.register({
    name: 'str_replace_editor',
    // 默认不启用（与 read/write/edit 重叠）：不在任何内置模板，Agent 显式
    // 加装 str-replace-editor 行才装载（授权 = 行装载单闸，cr-953）
    // 权限轴（access-tier §3.3）：写面工具——无人审时需要档位门
    needPermission: true,
    // risk 自评（cr-1078 遗留项①A）：view = 纯读面恒 allow；写命令
    // （create/str_replace/insert）与 write/edit 同款——朴素相对路径 →
    // allow（沙箱轴照拦），其余 ask。
    risk: (args, call) => {
      const cmd = String(args.command ?? '');
      if (cmd === 'view') return 'allow';
      const p = String(args.path ?? '');
      return isPlainRelativePath(p) || sharedTo(call, p) ? 'allow' : 'ask';
    },
    description:
      '四合一文件编辑器：view 查看文件（带行号）或目录、create 创建文件、str_replace 精确文本替换、insert 按行号插入。',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          enum: ['view', 'create', 'str_replace', 'insert'],
          description: '命令：view / create / str_replace / insert',
        },
        path: { type: 'string', description: '目标文件或目录路径' },
        file_text: { type: 'string', description: 'create：新文件的完整内容' },
        old_str: { type: 'string', description: 'str_replace：要替换的原文（须唯一）' },
        new_str: { type: 'string', description: 'str_replace：替换后的文本（须与 old_str 不同；空 = 删除）；insert：要插入的文本' },
        insert_line: { type: 'integer', description: 'insert：插到第几行之后（与 view 显示的行号一致，0 = 文件开头）' },
        view_range: {
          type: 'array',
          items: { type: 'integer' },
          description: 'view：[起始行, 结束行]，-1 表示到文件尾',
        },
      },
      required: ['command', 'path'],
    },
    async execute(args, call) {
      // 工具体抛错（沙箱越界/参数校验）由 ac-tools 统一收敛为 { ok:false, error }
      const command = String(args.command ?? '');
      const pathInput = String(args.path ?? '');
      if (!pathInput.trim()) return { ok: false, error: 'path 不能为空' };
      // 写基线档位感知（§9.3）：full（门注入）跳过沙箱白名单；
      // accessDeny 不随档位跳过（域规则与档位正交）
      const sandbox = sandboxOf(call);
      const target = isFull(call)
        ? path.resolve(sandbox.workdir, pathInput)
        : sandbox.resolve(pathInput);
      // accessDeny 全档拦截（写命令同样适用——系统域读+写双禁）；view 是
      // 读面另过 readDeny（§9.1 口径对齐 read/glob/grep；cr-363 修本行原
      // 只查 accessDeny 的走散）。路径判定与目录列表条目过滤共用单源。
      const hit = readDenyHitOf(call)(target);
      // cr-1097：dev 模式下系统域默认表不注入——命中即追加项（消息如实呈现）
      const devTag = DEV_MODE ? '（开发者模式：系统域默认表已解除，此为显式追加项拦截）' : '';
      if (command !== 'view' && hit === 'access') {
        return { ok: false, error: '路径被访问黑名单拒绝（系统域读+写双禁，不随档位跳过）' + devTag + '：' + pathInput };
      }
      if (command === 'view' && hit !== undefined) {
        return {
          ok: false,
          error: hit === 'access'
            ? '路径被访问黑名单拒绝（系统域读+写双禁，不随档位跳过）' + devTag + '：' + pathInput
            : '路径被读黑名单拒绝（用户域机密；full-access 档跳过）：' + pathInput,
        };
      }

      switch (command) {
        case 'view': {
          const kind = statExisting(pathInput, target, 'view');
          if (kind === 'directory') {
            if (args.view_range !== undefined) return { ok: false, error: 'view_range 仅在 path 为文件时可用' };
            return {
              ok: true,
              output: { path: pathInput, type: 'directory', content: formatDirectoryView(pathInput, target, () => readDenyHitOf(call)) },
            };
          }
          const viewRange = args.view_range as number[] | undefined;
          const content = eolNormalize(fs.readFileSync(target, 'utf-8'), target);
          const totalLines = content.split('\n').length;
          return {
            ok: true,
            output: {
              path: pathInput,
              type: 'file',
              total_lines: totalLines,
              content: formatFileView(pathInput, content, viewRange),
            },
          };
        }
        case 'create': {
          const content = requiredFor(args.file_text as string | undefined, 'file_text', 'create');
          // 存在性检查入队（cr-364：TOCTOU 断根——check-then-act 需与写同
          // 持锁，否则并发 create 挤过检查双写覆盖）。快照在队列回调内取。
          const existed = await withFileMutationQueue(target, async () => {
            if (fs.existsSync(target)) return true;
            snapshotBefore(call, target); // 首见快照（方案 C；幂等）
            fs.mkdirSync(path.dirname(target), { recursive: true });
            const written = eolNormalize(content, target);
            fs.writeFileSync(target, written, 'utf-8');
            // cr-1653：新建落链（prev=null）+ 票据——不经写前门（create 不覆盖）
            versionsOf()?.afterWrite(call, target, 'str_replace_editor.create', null, written, written.split('\n').length, 0);
            return false;
          });
          if (existed) {
            return {
              ok: false,
              error: `文件已存在: ${pathInput}（create 不能覆盖已有文件；修改请用 str_replace/insert）`,
            };
          }
          return {
            ok: true,
            output: {
              message: `已创建文件 ${pathInput}`,
              path: pathInput,
              bytes: Buffer.byteLength(content, 'utf-8'),
              // 新建文件 = 全量新增（工具卡 Label +N 数据源）
              diff_added: content.split('\n').length,
              diff_removed: 0,
            },
          };
        }
        case 'str_replace': {
          const oldValue = requiredFor(args.old_str as string | undefined, 'old_str', 'str_replace', false);
          const newValue = (args.new_str as string | undefined) ?? '';
          statExisting(pathInput, target, 'str_replace');

          // 读改写整段进队列（cr-364）：读-匹配-写同持锁——队列外先读再
          // 队列内写会与并发写交错（lost update：旧读覆盖新写）。校验失败
          // 形态在队列回调内判出，未写盘即直接返回（文件保持原状）。
          const result = await withFileMutationQueue(target, async () => {
            const before = eolNormalize(fs.readFileSync(target, 'utf-8'), target);
            const offsets = matchOffsets(before, eolNormalize(oldValue, target));
            if (offsets.length === 0) {
              return { ok: false as const, error: `未执行替换：old_str 未在 ${pathInput} 中逐字出现。请检查空白/缩进/换行是否与原文完全一致` };
            }
            if (offsets.length > 1) {
              const lines = lineNumbersAt(before, offsets).join(', ');
              return { ok: false as const, error: `未执行替换：old_str 在 ${pathInput} 中出现 ${offsets.length} 次（行 [${lines}]）。请扩大 old_str 上下文使其唯一` };
            }
            if (oldValue === newValue) {
              return {
                ok: false as const,
                error: `未执行替换：new_str 与 old_str 完全相同，替换后文件不会有任何变化。多半是笔误（写错了其中一侧）：new_str 填替换后的完整新文本。`,
              };
            }
            // cr-1653 版本保护：写前校验（队列内、匹配通过之后、写盘之前）
            const versions = versionsOf();
            let versionPrev: string | null = null;
            if (versions) {
              const gate = versions.beforeWrite(call, target, 'edit');
              if (!gate.ok) return { ok: false as const, error: gate.message };
              versionPrev = gate.prev;
            }
            snapshotBefore(call, target); // 首见快照（方案 C；幂等）
            const offset = offsets[0];
            const after = before.slice(0, offset) + eolNormalize(newValue, target) + before.slice(offset + eolNormalize(oldValue, target).length);
            fs.writeFileSync(target, after, 'utf-8');
            const { added, removed } = countLineChanges(before, after);
            versions?.afterWrite(call, target, 'str_replace_editor.str_replace', versionPrev, after, added, removed);
            return {
              ok: true as const,
              output: { message: `已替换 ${pathInput} 中的 1 处匹配`, path: pathInput, replacements: 1, diff_added: added, diff_removed: removed },
            };
          });
          return result;
        }
        case 'insert': {
          const insertLine = args.insert_line as number | undefined;
          if (insertLine === undefined || !Number.isInteger(insertLine)) {
            return { ok: false, error: 'insert 命令缺少必填参数 `insert_line`（整数）' };
          }
          const value = requiredFor(args.new_str as string | undefined, 'new_str', 'insert');
          statExisting(pathInput, target, 'insert');

          // 读改写整段进队列（cr-364，与 str_replace 同因）：行边界校验
          // 基于持锁读的当下内容，杜绝「校验时 100 行、写入时 50 行」漂移。
          const result = await withFileMutationQueue(target, async () => {
            const before = eolNormalize(fs.readFileSync(target, 'utf-8'), target);
            const lines = before.split('\n');
            if (insertLine < 0 || insertLine > lines.length) {
              return { ok: false as const, error: `无效的 insert_line ${insertLine}：应在文件行边界范围内 [0, ${lines.length}]` };
            }
            // cr-1653 版本保护（与 str_replace 同款）
            const versions = versionsOf();
            let versionPrev: string | null = null;
            if (versions) {
              const gate = versions.beforeWrite(call, target, 'edit');
              if (!gate.ok) return { ok: false as const, error: gate.message };
              versionPrev = gate.prev;
            }
            snapshotBefore(call, target); // 首见快照（方案 C；幂等）
            const after = [...lines.slice(0, insertLine), ...eolNormalize(value, target).split('\n'), ...lines.slice(insertLine)].join('\n');
            fs.writeFileSync(target, after, 'utf-8');
            versions?.afterWrite(call, target, 'str_replace_editor.insert', versionPrev, after, value.split('\n').length, 0);
            // 位置双表述（自校验用；0/尾部分支单独措辞，避免"第 0 行之后"式歧义）
            const where =
              insertLine === 0
                ? '文件开头（第 1 行之前）'
                : insertLine === lines.length
                  ? `文件尾（原第 ${lines.length} 行之后）`
                  : `第 ${insertLine} 行之后 / 第 ${insertLine + 1} 行之前`;
            return {
              ok: true as const,
              output: {
                message: `已在 ${pathInput} 插入文本（insert_line=${insertLine} → ${where}；文件现 ${after.split('\n').length} 行）`,
                path: pathInput,
                insert_line: insertLine,
                // 纯插入：新增 = 插入行数，删除 0
                diff_added: value.split('\n').length,
                diff_removed: 0,
              },
            };
          });
          return result;
        }
        default:
          return { ok: false, error: `未知 command "${command}"（允许：view / create / str_replace / insert）` };
      }
    },
  });
}
