// ============================================================
// ac-sandbox-core/src/bash-scan.ts —— bash 命令级沙箱（src shell 原样平移）
//
// 启发式静态检查（纵深防御非完备沙箱——src 明示，语义原样继承）：
//   · 拦截允许范围外访问——盘符绝对路径 / Unix 绝对路径 / cd 越界 /
//     独立 ../ 引用
//   · here-string / heredoc 载荷剥离（数据非命令）——避免载荷中的正则
//     字面量 / 路径样例常量被启发式误判
//   · 目标路径解析后落在 allowedRoots 内则放行（与 resolveSafePath
//     白名单同源判定：词法 + 身份回退——大小写/8.3/junction 别名词形
//     不误拦，见 paths.ts createRootsContainment）
// 差异：roots/cwd 显式参数化（src 内部读 workspaceRoot 全局）。
//
// hostKillViolation（2026-09-15 后端无端中断事故）：按进程名广谱杀
// node/pnpm 的检测——宿主进程本身就是 node.exe（supervisor 同为 node），
// `Stop-Process -Name node` / `taskkill /IM node.exe` / `pkill node` 类
// 命令会把后端连同监护一起杀掉。**任何档位（含 full-access）都必须拦**，
// 与路径越界的 bashCommandViolation（full 跳过）分开成独立函数。
// ============================================================
import * as path from 'node:path';
import { createRootsContainment } from './paths.ts';

/**
 * 剥离 heredoc / here-string 载荷（数据非命令）后再做启发式扫描。
 *
 * here-string（`@'…'@` / `@"…"@`）与 bash heredoc（`<<'EOF' … EOF`）的
 * 内容是要写入文件的代码/文本载荷，不是 shell 路径语法——其中的正则
 * 字面量（如 JS `/const\s+…/`）、代码里的路径样例常量都会被盘符/Unix
 * 路径启发式误判。剥离后，载荷之后同一行的管道/命令保留继续受检。
 *
 * 匹配规则与 shell 语法对齐（匹配失败时保留原文继续扫描 → 只可能多拦
 * 不可能漏拦）：PS 开标记必须行尾（`@'⏎`）、闭标记必须行首（`⏎'@`），
 * 惰性匹配到首个闭标记即止；bash `<<X` 需后随空白/重定向/EOL（避开
 * 位移运算 `a << b`），闭定界符独占一行。
 */
export function stripHeredocPayloads(command: string): string {
  return (
    stripInlineCodePayloads(command)
      // PowerShell here-string（单引号原文 / 双引号可展开）
      .replace(/@'\r?\n[\s\S]*?\r?\n'@/g, ' <heredoc-payload> ')
      .replace(/@"\r?\n[\s\S]*?\r?\n"@/g, ' <heredoc-payload> ')
      // bash heredoc：<<'X' / <<"X" / <<X …（X 行首独占一行收尾）
      .replace(
        /<<-?(['"]?)([A-Za-z_]\w*)\1(?=[\s>|\n]|$)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\r?\n|$)/g,
        ' <heredoc-payload> ',
      )
  );
}

/**
 * 剥离引号包裹的内联代码载荷（cr-1224/ISSUE-17，src 已知残留的根除）：
 * `node -e "…"` / `python -c '…'` / `pwsh -Command "…"` 的引号内是代码
 * 不是 shell 路径语法——其中的 JS 正则字面量（/^>/.test(s)）与除号会被
 * Unix 路径启发式误判。与 heredoc 同理（数据非命令），剥离后载荷外的
 * 命令段照常受检；匹配失败保留原文 → 只可能多拦不可能漏拦。
 */
function stripInlineCodePayloads(command: string): string {
  return command.replace(
    /(?:\bnode|\bdeno|\bbun)\s+(?:-[A-Za-z]+\s+)*-e\s+("[^"]*"|'[^']*')/gi,
    ' <code-payload> ',
  ).replace(
    /(?:\bpython\d?|\bperl|\bruby)\s+(?:-[A-Za-z]+\s+)*-[cm]\s+("[^"]*"|'[^']*')/gi,
    ' <code-payload> ',
  ).replace(
    /(?:\bpwsh|\bpowershell)\s+(?:-[A-Za-z]+\s+)*-(?:Command|EncodedCommand)\s+("[^"]*"|'[^']*')/gi,
    ' <code-payload> ',
  );
}

/**
 * 引号感知的命令段切分（; && || | 换行；cr-1257/ISSUE-31）：
 * ' " 内的分隔符不是分隔符——引号载荷里的正则交替 |（Select-String
 * 'a|\d+'）不该切段；切段后以 \ 开头的段（正则转义 \[ \d \w）经
 * 反斜杠归一化成 /，恰好满足「段首 Unix 绝对路径」启发式 → 整条命令
 * 被误拦。未闭合引号原文不拆（只可能多拦不可能漏拦）。
 */
function splitSegments(cmd: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | '' = '';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    if (quote) {
      cur += ch;
      if (ch === quote) quote = ''; // PS 单引号 '' 与 bash 双引号 \" 均原样保留——分隔符语义不受影响
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (/[;&|\n]/.test(ch)) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

export interface BashScanOptions {
  /** 允许根（与沙箱白名单同源；缺省 = cwd） */
  roots?: string[];
  /** 相对路径解析基准（缺省 process.cwd()） */
  cwd?: string;
}

/** 已知 Unix 顶层目录（单段短路径不按 Windows 开关豁免——保持拦截） */
const UNIX_TOP_DIRS = new Set([
  'etc', 'tmp', 'var', 'usr', 'bin', 'sbin', 'opt', 'dev', 'proc', 'sys',
  'run', 'home', 'root', 'lib', 'lib64', 'mnt', 'srv', 'media', 'boot',
]);

/**
 * Windows 开关参数判定（2026-09-02 反馈：`dir /b`、`date /t`、
 * `taskkill /PID` 被误判为 Unix 绝对路径拦截）：单段、≤6 字符、
 * 字母/数字/?（可带 `:值`，如 /pid:123）、非已知 Unix 顶层目录的
 * `/token` 视为开关——多段路径（/etc/passwd）与已知 Unix 目录不豁免。
 */
function isWindowsSwitch(token: string): boolean {
  const m = /^\/([A-Za-z?][A-Za-z0-9]{0,5})(?::[A-Za-z0-9_.\-]+)?$/.exec(token);
  if (!m) return false;
  return !UNIX_TOP_DIRS.has(m[1]!.toLowerCase());
}

/**
 * bash 命令级沙箱（启发式静态检查）：返回违规说明或 null（允许）。
 * 目标路径解析后落在允许根内则放行。
 */
export function bashCommandViolation(command: string, options: BashScanOptions = {}): string | null {
  const base = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const roots =
    options.roots && options.roots.length > 0 ? options.roots.map((r) => path.resolve(r)) : [base];
  // 载荷先行剥离（数据非命令），其余照旧归一化反斜杠后分段扫描。
  // 双轨（cr-1258）：norm 反斜杠归一（规则 1/3/4 用）；raw 保留原文反斜杠
  // （规则 2 用——正则转义 \d 与路径 \ 在原文层天然分离，见下）。
  // 不做八进制转义剥离（cr-1703 2026-12-11）：2026-09-13 为 printf
  // "\033[31m" 归一成 /033 假 Unix 路径 token 引入过 `\[0-7]{1,3}` 剥离，
  // cr-1258 规则 2 改取原文轨后它已无作用面，只剩破坏面——Windows 路径的
  // \03 是「分隔符 + 数字开头目录名」（\03.lowcode、\2024、\7-Zip），被吃掉
  // 后路径粘连成另一条词形：盘符路径按粘连词形判定（根内误拦 + 报错路径
  // 失真）、`..\04x` 粘成 `...x` 根内相对路径而漏拦、`D:\7-Zip` 吃散成
  // 非盘符形态而漏拦。printf 转义无需剥离：规则 2 的 token 在原文轨取，
  // 转义序列在原文层无 /，不构成 Unix 绝对路径。
  const raw = stripHeredocPayloads(command);
  const norm = raw.replace(/\\/g, '/');
  /** 目标是否落在允许根内（与 resolveSafePath 同一判定：词法 + 身份回退） */
  const contains = createRootsContainment(roots);
  const isAllowed = (target: string): boolean => contains(path.resolve(base, target));

  // 按命令段拆分（; && || | 换行）——引号内不拆（cr-1257/ISSUE-31）：
  // 引号载荷里的正则交替 |（Select-String 'a|\d+'）不是分隔符；切段后
  // 以 \ 开头的段（正则转义 \[ \d \w）归一化成 / 会被误判「Unix 绝对
  // 路径」而整体拦截。未闭合引号原文不拆（只可能多拦不可能漏拦）。
  // 双轨平行切段：norm 轨供规则 1/3/4，raw 轨供规则 2（见下）。
  const segments = splitSegments(norm).map((s) => s.trim()).filter(Boolean);
  const rawSegments = splitSegments(raw).map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const segRaw = rawSegments[i] ?? '';
    // 1. 盘符绝对路径（C:\ 或 C:/）。盘符前邻必须是行首或非「字母/数字/下划线」字符，
    //    排除 URL scheme（https:// … 字母串后的冒号+斜杠——曾把 https:// 里的
    //    s:// 误判成 S: 盘）与 $env: / %VAR% 变量展开（无 \ / 后缀）
    const drive = seg.match(/(?<![A-Za-z0-9_])[A-Za-z]:[\\/]/);
    if (drive) {
      const m = seg.match(/(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\s;|&"'`]*/);
      const p = m ? m[0] : drive[0];
      if (!isAllowed(p)) {
        return `命令包含允许范围外的绝对路径（${p}）访问，被沙箱拦截。仅这一个越界路径被拦——工作目录与 security.allowedPaths 白名单内的绝对/相对路径均可正常使用；确需访问该路径时请先将其加入白名单。`;
      }
      continue; // 盘符在白名单内 → 放行
    }
    // 2. Unix 风格绝对路径（独立路径参数，如 /etc /tmp）。token 在原文轨
    //    （raw）上取（cr-1258）：真路径的 / 是原文就有的；引号包裹的路径
    //    （Get-Content '/etc/passwd'）与规则 1/4 一致把引号当 token 边界
    //    （ISSUE-28 缺口①同类）。正则转义 \d \[ 形 token 在原文层不存在
    //    （/ 由反斜杠归一化而来），天然不中——无需形状启发式，cr-1257 的
    //    引号感知切段修复不回退。
    //    Windows 开关参数豁免（isWindowsSwitch）：`dir /b` / `date /t` 等
    //    不是路径——跳过路径判定，cd/.. 规则照跑。
    const absTokens = segRaw.match(/(?:^|[\s'"`])\/[^\s;|&"'`]*/g) ?? [];
    // 裸 /（cr-1224/ISSUE-17）：除号或撕裂的正则片段，非路径形态——
    // 路径至少含一个非斜杠字符。
    // token 边界含引号（cr-1258）——剥掉前导引号再判：带引号的串会被当
    // 相对路径 resolve 进根内而误放行（trim 只剥空白）。
    // URL 路径段豁免（cr-1354）：裸 /token 前邻 token 是 scheme:// 形态
    // （含 ://——http://x 等）时，本 token 是 URL 的路径尾巴（路由参数
    // /api/health——拼接与分离形态都覆盖），不是文件路径访问，跳过 Unix
    // 绝对路径判定。仅豁免多段 token（含内部 /，URL 路径形态）；单段
    // /etc /tmp（真 Unix 目录词）与前邻非 URL 的 token 照拦——绕过需
    // 主动构造「URL + 私密路径」并存形态，可审计可接受。
    const segTokens = segRaw.split(/[\s;|&]+/).filter(Boolean);
    const urlPathTokens = new Set<string>();
    for (let ti = 1; ti < segTokens.length; ti++) {
      const prev = segTokens[ti - 1]!;
      const tok = segTokens[ti]!;
      // 首段撞 Unix 系统目录词（/etc/… /tmp/…）不豁免——cat http://x
      // /etc/passwd 攻击形态（假 URL 前缀 + 系统路径）：URL 路由参数首段
      // 撞系统目录词概率极低，宁拦不漏。
      const firstSeg = /^\/([^/]+)/.exec(tok)?.[1]?.toLowerCase() ?? '';
      if (prev.includes('://') && /^\/[^\s]+\//.test(tok) && !UNIX_TOP_DIRS.has(firstSeg)) {
        urlPathTokens.add(tok);
      }
    }
    const pathLike = absTokens
      .map((m) => m.trim().replace(/^['"`]/, ''))
      .filter((p) => p !== '/' && !isWindowsSwitch(p) && !urlPathTokens.has(p));
    if (pathLike.length > 0) {
      for (const p of pathLike) {
        if (!isAllowed(p)) {
          return `命令包含允许范围外的 Unix 绝对路径（${p}）访问，被沙箱拦截。仅这一个越界路径被拦——工作目录与 security.allowedPaths 白名单内的绝对/相对路径均可正常使用；确需访问该路径时请先将其加入白名单。`;
        }
      }
      continue; // 段内 Unix 绝对路径全在白名单内 → 放行
    }
    // 3. cd 越界：cd .. / cd ../x / cd 绝对路径（目标解析后判断）
    const cd = seg.match(/\b(?:cd|Set-Location|pushd|chdir)\s+("?[^\s"]+"?)/i);
    if (cd) {
      const target = cd[1].replace(/^["']|["']$/g, '');
      if (
        target === '..' ||
        target.startsWith('../') ||
        target.includes('..') ||
        target.startsWith('/') ||
        /^[A-Za-z]:/.test(target)
      ) {
        if (!isAllowed(target)) {
          return `命令中 cd 到 "${target}" 越出允许范围，被沙箱拦截。仅允许工作区及 security.allowedPaths 白名单内目录。`;
        }
      }
    }
    // 4. 相对 ../.. 引用（解析后判断）。前邻限界用否定 lookbehind 覆盖
    //    行首/空白/引号/=/括号——原实现要求前邻是行首或空白，引号包裹的
    //    cat ../../x 形态整条绕过扫描（真机复现：无引号拦、单双引号均放行）。
    //    token 内 ..（git diff a..b）第二个点后非斜杠，本正则不匹配，行为不变。
    const refs = seg.match(/[^\s;|&"'`]*\.\.[\\/][^\s;|&"'`]*/g);
    if (refs) {
      for (const ref of refs) {
        const p = ref.trim();
        // 选项前缀会让整体 resolve 与真实访问位置偏差：`--file=..` 被当普通
        // 目录名吃掉一次上跳（--file=../../x resolve 到根内，实际访问在根外）。
        // 故对「去掉前缀的上跳后缀」再判一次——多拦不少拦，安全侧。
        const cut = p.search(/\.\.[\\/]/);
        const tail = cut > 0 ? p.slice(cut) : undefined;
        if (!isAllowed(p) || (tail !== undefined && !isAllowed(tail))) {
          return `命令包含 ".." 相对路径引用（${p}），解析后越出允许范围，被沙箱拦截。仅这一个越界路径被拦——工作目录与 security.allowedPaths 白名单内的绝对/相对路径均可正常使用。`;
        }
      }
    }
    // 5. 独立 .. 参数（无尾斜杠）：Get-ChildItem .. / -Recurse .. / dir /s ..
    //    上一条规则要求 .. 后跟斜杠，非 cd 命令的裸 .. 参数无人接住——实测
    //    Get-ChildItem -Recurse .. 可枚举整棵父目录树（结构泄露，虽读不到内容）。
    //    按边界切成词取纯 .. 词；a..b（token 内双点）与 ./a.txt 不含纯 .. 词，
    //    不受影响；echo .. 之类若解析后仍在允许根内则放行，不误拦。
    const bareDots = seg.split(/[\s"'`=()]+/).includes("..");
    if (bareDots && !isAllowed("..")) {
      return `命令包含独立的 ".." 参数（解析后越出允许范围），被沙箱拦截。允许根内的 .. 不受影响——若确需访问上级目录，请用允许范围内的绝对路径。`;
    }
  }
  return null;
}

// ============================================================
// 防自杀检测（hostKillViolation）
// ============================================================

/**
 * 宿主进程名清单：本后端宿主与监护进程的运行时进程名。
 * `node`（宿主 boot.ts 与 supervisor.mjs 都是 node 进程）+
 * `pnpm`（pnpm dev 直启形态——宿主的父进程链）。
 */
const HOST_PROCESS_NAMES = ['node', 'pnpm', 'agentchat'];

/**
 * 检测命令是否按进程名广谱杀伤宿主进程。
 *
 * 覆盖形态（对命令原文做小写归一后匹配；不剥 heredoc——载荷里的
 * 字面量误报代价只是多拦一条命令，而漏报代价是宿主死亡）：
 *   · PowerShell：`Stop-Process -Name node` / `kill -name node`（别名）
 *   · Windows：  `taskkill /IM node.exe`（或 node、node* 通配）
 *   · Unix：     `pkill node` / `pkill -f node` / `killall node`
 *
 * 不拦（合法形态）：
 *   · 按进程 ID 点名：`Stop-Process -Id 1234` / `taskkill /PID 1234`
 *     / `kill 1234`——PID 不会命中宿主名，Agent 清理自己 spawn 的
 *     进程应记录 `Start-Process -PassThru` 拿到的 PID；
 *   · 杀其他进程名：`Stop-Process -Name msedge`（Playwright 清理
 *     浏览器是正当操作）；
 *   · `Get-Process node`（只看不杀）。
 *
 * @returns 违规说明或 null（允许）。调用方必须在**任何档位**（含
 *   full-access）下检查——这不是沙箱边界，是宿主存活保护。
 */
export function hostKillViolation(command: string): string | null {
  const norm = command.toLowerCase();
  // PowerShell Stop-Process -Name <宿主名>（含 kill 别名）。名字后允许
  // 引号/逗号分隔多目标：-Name node,pnpm 同拦
  const psKill = /\b(?:stop-process|kill)\s+(?:-[a-z]+\s+)*-name\s+["']?([a-z0-9_*,-]+)/.exec(norm);
  if (psKill && namesHitHost(psKill[1]!)) {
    return hostKillMessage(`Stop-Process -Name ${psKill[1]}`);
  }
  // taskkill /IM <映像名>（node / node.exe / node* 通配全命中）
  const tk = /\btaskkill\b[^\n]*?\/im\s+["']?([a-z0-9_*.,-]+)/.exec(norm);
  if (tk && namesHitHost(tk[1]!)) {
    return hostKillMessage(`taskkill /IM ${tk[1]}`);
  }
  // Unix pkill/killall <宿主名>（开关可含数字如 -9；pkill -f 按命令行
  // 匹配——含宿主入口路径的形态同样致命，下方 pf 规则兜模式形态）
  const pk = /\b(?:pkill|killall)\b\s+(?:-[a-z0-9]+\s+)*["']?([a-z0-9_*.,\-/]+)/.exec(norm);
  if (pk && namesHitHost(pk[1]!)) {
    return hostKillMessage(`pkill/killall ${pk[1]}`);
  }
  // pkill -f <模式>：模式含宿主进程特征（node/pnpm/agentchat 词元且
  // 不是纯路径片段）——按命令行匹配同样杀得到宿主
  const pf = /\bpkill\b\s+(?:-[a-z0-9]+\s+)*-f\s+["']?([^\s"']+)/.exec(norm);
  if (pf && /\b(node|pnpm|agentchat)\b/.test(pf[1]!.replace(/[/\\]/g, ' '))) {
    return hostKillMessage(`pkill -f ${pf[1]}`);
  }
  return null;
}

/** 逗号/空格分隔的名字清单是否命中宿主进程名（支持 .exe 后缀与 * 通配） */
function namesHitHost(names: string): boolean {
  return names
    .split(/[,\s]+/)
    .filter(Boolean)
    .some((raw) => {
      const n = raw.replace(/\.exe$/, '').replace(/\*+$/, '');
      return HOST_PROCESS_NAMES.includes(n);
    });
}

function hostKillMessage(pointed: string): string {
  return (
    `命令包含按进程名广谱杀宿主进程的模式（${pointed}），被防自杀保护拦截——` +
    '后端宿主与 supervisor 本身就是 node/pnpm 进程，按名杀会中断整个后端（含所有运行中会话），任何权限档位都不放行。' +
    '清理进程请改用自己启动时记录的 PID 精确点名（如 Start-Process -PassThru 拿 $p.Id 后 Stop-Process -Id $p.Id、taskkill /PID <pid>），不要按进程名广谱杀。'
  );
}

// ============================================================
// 命令只读性判定（cr-1078 risk 自评支持——遗留项① A 档裁决）
// ============================================================

/** 纯查看动词（首词白名单——参数面由沙箱轴兜底，allow ≠ full-access）。
 *  管道读 cmdlet 入列的前提：{} 全禁封死脚本块/计算属性向量。 */
const READ_ONLY_VERBS: ReadonlySet<string> = new Set([
  'ls', 'dir', 'get-childitem', 'gci', 'get-content', 'gc', 'cat', 'head', 'tail', 'type',
  // cr-1496 2026-12-01 只读动词补全（M-3）：纯查看 PS cmdlet——存在性/元数据/哈希/时刻
  'get-item', 'test-path', 'resolve-path', 'get-filehash', 'get-date',
  'select-string', 'sls', 'findstr', 'grep', 'rg', 'wc', 'stat', 'file',
  'echo', 'write-output',
  'sort-object', 'sort', 'select-object', 'select', 'measure-object', 'measure',
  'where-object', 'where', 'group-object', 'compare-object',
  'format-table', 'format-list', 'format-wide',
]);

/** git 只读子命令（branch/tag/remote 等含写形态的子命令不收） */
const GIT_READ_ONLY: ReadonlySet<string> = new Set(['status', 'diff', 'log', 'show', 'ls-files', 'blame']);

/** npx 低险命令（vitest 须带 run 防 watch 长驻；playwright 须带 test——open/codegen 起 GUI） */
const NPX_LOW_RISK: ReadonlySet<string> = new Set(['eslint', 'tsc']);

/** 测试/构建脚本名（pnpm/npm——脚本名以这些词根开头；install 类不收：postinstall 任意代码） */
const BUILD_TEST_RE = /^(?:pnpm|npm)(?:\s+--filter\s+\S+)?\s+(?:run\s+)?(?:test|typecheck|lint|build|check)[\w:.-]*/;

/** 单段判定：按首词分派（小写归一——命令动词大小写不敏感） */
function isLowRiskSegment(seg: string): boolean {
  const words = seg.toLowerCase().split(/\s+/).filter(Boolean);
  const first = words[0] ?? '';
  if (first === 'pwd' || first === 'get-location' || first === 'whoami') {
    return words.length === 1; // 整词命令（带参数形态罕见，从严不收）
  }
  if (first === 'git') {
    return GIT_READ_ONLY.has(words[1] ?? '');
  }
  if (first === 'node') return words[1] === '-v' || words[1] === '--version';
  if (first === 'pnpm' || first === 'npm') return BUILD_TEST_RE.test(seg.toLowerCase());
  if (first === 'npx') {
    const cmd = words[1] ?? '';
    if (cmd === 'vitest') return words[2] === 'run';
    if (cmd === 'playwright') return words[2] === 'test';
    return NPX_LOW_RISK.has(cmd);
  }
  return READ_ONLY_VERBS.has(first);
}

/**
 * 命令只读性判定（cr-1078 用户裁决 A+测试构建档）：全部命令段
 * （; && || | 换行拆分）都是白名单动词（纯查看 / 测试构建）才 true。
 * 重定向 <>、脚本块 {}、变量/命令替换 $、反引号、heredoc、脚本
 * 解释器直调（node/python/sh …）一律 false（fail-closed）。
 * 纵深保证：true 只回答「risk 自评 allow——不弹审批卡」，执行面仍受
 * 沙箱轴约束（越界路径照拦，D9）；不是执行边界。
 */
export function isLowRiskCommand(command: string): boolean {
  // heredoc/here-string 出现即不收（写关联形态 overwhelmingly：Set-Content/
  // cat > file；读动词带 heredoc 罕见——fail-closed 多问一次）
  if (stripHeredocPayloads(command) !== command) return false;
  // 重定向 <> / 脚本块 {}（PS script block = 代码执行向量，计算属性同理）/
  // 变量展开 $（值不可静态判定，含 $env: 秘钥面）/ 反引号 —— 任一出现即 false
  if (/[<>{}$`]/.test(command)) return false;
  const segments = splitSegments(command).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return false;
  return segments.every(isLowRiskSegment);
}
