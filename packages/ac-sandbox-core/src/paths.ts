// ============================================================
// ac-sandbox-core/src/paths.ts —— 沙箱路径解析器（src toolkit 参数化平移）
//
// 解除 src toolkit→agent-config 依赖倒挂（地图 §3.4）：解析器不再读
// AgentConfig，而是显式参数 createSandboxResolver({workdir, allowedPaths,
// denyPatterns})——调用方（ac-security 行）负责从 AgentConfig.settings['security']
// 取参。语义原样：目标必须落在允许根内，且不得命中敏感黑名单（DENY
// 优先于 allow）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/**
 * 内置敏感路径黑名单（不可覆盖）：
 *   · 家目录凭据目录（~/.agentchat 整目录）
 *   · 常见密钥/凭据文件名模式
 */
export const BUILTIN_DENY_PATTERNS: string[] = [
  '~/.agentchat',
  '**/.env',
  '**/*.pem',
  '**/id_rsa*',
  '**/*_rsa',
  '**/.npmrc',
  '**/.git-credentials',
  // A3：凭据库文件名（ac-credentials owning 文件；任意目录层级同名全拦
  // ——名字足够特异无误伤。config.json 不走文件名模式：通用名会误伤用户
  // 项目文件，由控制面黑名单按数据根绝对路径精确注入）
  '**/credentials.json',
];

/**
 * 控制面文件（相对数据根的路径词表——运行时按 workspace.root 解析为
 * 绝对路径注入 deny 面；裸文件名在 isDeniedPath 三模式下永不匹配）：
 * 宿主配置（读改写 = 改装配/密钥池）/ 凭据库 / 补丁层 / 插件安装态。
 * 双消费方同词汇不漂移（词表单源住本纯库）：
 *   · ac-security 行——工具沙箱 denyPaths 注入（M23 E4/F1、G3）；
 *   · ac-workspace 行——HTTP 树/预览面的敏感遮蔽（会话区重构二轮：
 *     工作区树自 <root>/files 扩面到数据根后的读面防线）。
 * cr-1096 2026-11-15：对齐数据分层现状（data-root-layers §二）——
 * plugins/ 已不存在（目录缺席、词表保留为部署形态防御——远程/旧数据根
 * 仍可能存在）；credentials.json 文件名形态保留（BUILTIN 同款兜底——
 * 远程部署可能未迁）；config.json 留根级不变。
 */
export const CONTROL_PLANE_FILES: readonly string[] = [
  'cordis.patch.yml',
  'plugins/registry.json',
  'plugins/audit.jsonl',
  'plugins/.load-health.json',
  '.safe-mode',
  // A3（2026-08-31 审计）：凭据库与宿主配置——预设 Agent 沙箱 = 数据根，
  // read 可直读凭据库；config.json 同为控制面。
  'credentials.json',
  'config.json',
];

/**
 * 持久化域树（access-tier §9.2，相对数据根的目录前缀禁）：owning
 * service 的数据目录——"跨域写走服务方法"映射为文件层"持久化域 fs
 * 双禁"。含本次核查发现的洞：agents/<id>/config.json（AgentConfig 落盘
 * 处，tags = 档位住在这里）此前不在黑名单——预设 Agent 可 fs 直写任意
 * Agent 的档位，绕过管理面与 update_agent_profile 白名单；sessions/ 同理
 * （改写 jsonl = 伪造历史/给未来上下文投毒）。
 *
 * cr-1096 2026-11-15：对齐数据分层第二层（data-root-layers §二）——
 * cr-1008/1081 把 sessions/subagents/usage/backups 迁入 meta/ 并物理删除
 * 旧根级目录后，词表未跟：根级锚点悬空（deny 面对真实数据树失配——
 * meta/sessions 实测可直读，写侧同查同表 = 篡改审批键/定时器/配对身份
 * 的静默通道）。修复：meta/ 整树 + 凭据目录 + 索引 + 在途队列 + 运行态
 * 一并入表（第二层用户域源数据全量 + 派生面）；usage/backups 为旧数据根
 * 防御性保留（新数据根不再生成）；agents/ 仍根级（真值账本）。
 */
export const PERSISTENCE_TREES: readonly string[] = [
  'agents',
  'meta',
  'credentials',
  'index',
  'outbox',
  '.runtime',
  // cr-1165：source 物化面（exports/<source>/<view>/rows.jsonl——timer 源触发的
  // 输入）。读写双禁防两条静默通道：读 = 绕过视图 ACL 直读全量行；写 = 追加
  // 伪造行让 rows-added+match 命中，向另一 Agent 语境投喂（timer-v3 §五明令
  // 「不放 agents/<id>/files/」的同款威胁）。读授权走 inline asset 白名单（后续批）。
  'exports',
  // 会话文件首见快照（ac-file-snapshots owning 数据目录；实测复盘
  // 4cd1a90d：glob **/*run*code* 返回 48 条中约 40 条是快照路径——检索面
  // 纯噪音且量随会话数无界增长，收录标准与本表其余条目一致）
  'file-snapshots',
  // 文件版本链（cr-1653：ac-file-snapshots 版本面 owning 数据目录——
  // 全文 blob 按内容寻址 + 版本日志；Agent 经 fs 直写 = 伪造归因/篡改
  // 票据比对基准，读写双禁）
  'file-versions',
  // 旧数据根防御（cr-1081 已物理删除本地目录——远程/旧部署可能仍存在）
  'usage',
  'backups',
  'subagents',
];

/**
 * 用户域机密读黑名单默认表（access-tier §9.2 DEFAULT_READ_DENY，内置
 * 不可覆盖）：文件名模式（任意目录层级）。守护机密性——用户域秘密不进
 * 上下文。分层语义：黑名单保护的是无 bash 的低档读路径；sandbox+ 持
 * bash 者 `cat` 可绕（软边界，如实接受）。
 */
export const DEFAULT_READ_DENY: readonly string[] = [
  '**/.env*',
  '**/*.pem',
  '**/id_rsa*',
  '**/*_rsa',
  '**/*.key',
  '**/.git-credentials',
];

/**
 * 授权工件恒禁模式（cr-1217 面2，ISSUE-20 自签事故）：permission-gate.json
 * = 审批裁决的 Agent 设置单元；auth.json = per-Agent 授权层。二者是
 * 「onAsk=allow ⇒ 运营者预授权」语义（cr-1079）的信任根——受管对象自写
 * 即自授（2026-11-16 __creator__ 被 deny 33 次后 write 自签 onAsk=allow
 * 解锁，八分钟盲试风暴的终点）。与凭据面同等待遇：前置进 accessDeny
 * **不随 dev 模式解除**（dev 解锁的是系统域默认表，见 accessDenyPatterns
 * ——本表独立于该分支）；运营者写口（UI/host 服务面）不经 fs 工具链路，
 * 不受影响。文件名模式任意层级（agents/<id>/ 与其余位置同拦——授权工件
 * 不该在任何工具可达处存在第二份）。
 */
export const AUTHZ_FILE_PATTERNS: readonly string[] = [
  '**/permission-gate.json',
  '**/auth.json',
  // 共享授予登记（cr-1654）：自写 = 把任意路径「授予」自己或他人——与授权
  // 工件同等待遇，唯一写口 = share/unshare 工具（内部过四边界校验）
  '**/shares.json',
];

/**
 * 开发者模式（cr-1097 2026-11-15）：AGENTCHAT_DEV_MODE=1 时系统域默认表
 * 不注入 accessDeny（解锁全部范围——控制面 + 持久化域，供开发迭代直读
 * 直写系统域）。凭据面**恒禁不随 dev 解锁**：BUILTIN_DENY_PATTERNS
 * （~/.agentchat、credentials.json 文件名模式等）与 readDeny 全量照常
 * ——凭据机密性与开发无关。env 是进程级开关：supervisor→host→shell
 * 全链继承（spawnOpts 不传 env = 子进程继承父 env；子 Agent 与父同进程
 * 不可逃逸）；recipe 盘面只记 argv 不记 env，开关不落盘——unset 后重拉
 * 壳即回到守卫态。
 */
export const DEV_MODE = process.env.AGENTCHAT_DEV_MODE === '1';

/**
 * 组装访问黑名单（读 + 写双禁；access-tier §9.2）：控制面文件 +
 * 持久化域树（均按数据根解析为绝对路径——deny 目录前缀判定）+ 调用方
 * 追加项（settings/行配置原样：绝对路径前缀或任意层级文件名模式）。
 * 消费方：ac-security 复检 + fs 工具行基线（两层同源不漂移）。
 * cr-1096 2026-11-15：sessions/ 已并入 meta/ 整树（数据分层第二层）。
 */
export function accessDenyPatterns(dataRoot: string, extra: readonly string[] = []): string[] {
  if (DEV_MODE) return [...extra];
  return [
    ...CONTROL_PLANE_FILES.map((rel) => path.join(dataRoot, rel)),
    ...PERSISTENCE_TREES.map((rel) => path.join(dataRoot, rel)),
    ...extra,
  ];
}

/**
 * 组装读黑名单（仅读禁）：DEFAULT_READ_DENY + 调用方追加项。
 * full 档读路径只查访问黑名单、跳过读黑名单（§9.3 执行面分层）。
 */
export function readDenyPatterns(extra: readonly string[] = []): string[] {
  return [...DEFAULT_READ_DENY, ...extra];
}

/**
 * settings['security'] 形状的 deny 键读取（跨行共用单源——工具行基线与
 * ac-security 复检不漂移）：非字符串数组值忽略（追加式，内置表不可覆盖）。
 */
export function denyExtrasOf(security: unknown): { accessDenyPaths: string[]; readDenyPaths: string[] } {
  const s = security !== null && typeof security === 'object' && !Array.isArray(security)
    ? (security as { accessDenyPaths?: unknown; readDenyPaths?: unknown })
    : {};
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  return { accessDenyPaths: list(s.accessDenyPaths), readDenyPaths: list(s.readDenyPaths) };
}

/**
 * 工具行基线的行级 deny 追加项形状（fs-search / fs-tools / str-replace-editor
 * 的 RowOptions 共用段——cr-363 随装配并源收拢）。
 */
export interface DenyRowOptions {
  /** 追加访问黑名单（读+写双禁；系统默认表随 workspace 锚定自动内置） */
  accessDenyPaths?: string[];
  /** 追加读黑名单（仅读禁；默认表 .env 系/密钥文件模式自动内置） */
  readDenyPaths?: string[];
}

/**
 * 双黑名单装配源（工具行注入的软依赖面——结构化注入保持纯库零 cordis
 * 依赖，与 SandboxWorkdirSource 同款形态）。
 */
export interface DenyListsSource {
  /** workspace 服务（root 锚定系统域默认表；不可得 = best-effort 缺系统部分） */
  workspaceOf(): { root?: unknown } | undefined;
  /** agents 注册表（settingsOf 读取器——追加项来源） */
  agentsOf(): { settingsOf?(id: string, name?: string): unknown } | undefined;
  /**
   * source 视图读授权（cr-1166）：agentId → 已授权物化目录前缀（绝对路径）。
   * 缺席 = 无授权面（exports/ 双禁全量生效）。软依赖——ac-auth-core 消费方
   * 注入；纯库不 import 它（保持零依赖，测试可不注）。
   */
  sourceViewsOf?(agentId: string): string[];
}

/**
 * per-call 双黑名单装配工厂（工具行基线共用单源）。cr-363 并源三姊妹：
 * fs-search searchDenyFilterOf / fs-tools denyListsOf / sre accessDenyListOf
 * 各持一份同构装配且已走散（sre 缺 workspace 缺失告警）——趁早并源。
 * workspace 可用时锚定系统域默认表（控制面 + 持久化域树）；不可用 =
 * 系统部分缺失（best-effort 只查追加项，onDegraded 只发一次——ac-security
 * 加严层对 workspace 缺失 fail-closed 兜底）。追加项 = 行配置 ∪
 * settings['security']（denyExtrasOf 单源读取）。
 */
export function createDenyListsFactory(
  options: DenyRowOptions,
  source: DenyListsSource,
  onDegraded?: () => void,
): (call: { agentId?: string }) => { accessDeny: string[]; readDeny: string[]; sourceAllowed: string[] } {
  let warned = false;
  return (call) => {
    // root 防御性校验：mock/部分实现可能无 root（非 string = 视同未装）
    const wsRaw = source.workspaceOf();
    const root = typeof wsRaw?.root === 'string' ? wsRaw.root : undefined;
    const agents = source.agentsOf();
    const s = call.agentId !== undefined ? agents?.settingsOf?.(call.agentId, 'security') : undefined;
    const extras = denyExtrasOf(s);
    const accessExtra = [...(options.accessDenyPaths ?? []), ...extras.accessDenyPaths];
    const readExtra = [...(options.readDenyPaths ?? []), ...extras.readDenyPaths];
    if (root === undefined && !warned) {
      warned = true;
      onDegraded?.();
    }
    // source 视图读授权（cr-1166）：授权目录仅豁免【读】——白名单不是
    // allowlist 语义（accessDeny 照常全量），消费方在读路径先查它再查 deny。
    const sourceAllowed = root !== undefined && call.agentId !== undefined && source.sourceViewsOf !== undefined
      ? source.sourceViewsOf(call.agentId).map((rel) => path.join(root, 'exports', rel))
      : [];
    return {
      // 授权工件恒禁前置（cr-1217 面2）：不随 dev 解除、不随 workspace
      // 缺失降级丢失（root 不可达时仍保本表——降级面只剩追加项也不放
      // 授权工件）
      accessDeny: [...AUTHZ_FILE_PATTERNS, ...(root !== undefined ? accessDenyPatterns(root, accessExtra) : accessExtra)],
      readDeny: readDenyPatterns(readExtra),
      sourceAllowed,
    };
  };
}

/** 沙箱解析器参数（ac-security 行从 AgentConfig.settings['security'] 装配） */
export interface SandboxResolverOptions {
  /** 相对路径解析基准（缺省 process.cwd()；src security.workdir 对应物） */
  workdir?: string;
  /** 额外允许根（相对路径按 workdir 解析；src security.allowedPaths 对应物） */
  allowedPaths?: string[];
  /** 追加黑名单（内置不可覆盖；src security.denyPaths 对应物） */
  denyPatterns?: string[];
}

export interface SandboxResolver {
  /** 相对路径解析基准（bash cwd / 提示词 [工作目录] 同源） */
  readonly workdir: string;
  /** 全部允许根（workdir + allowedPaths 展开） */
  readonly allowedRoots: string[];
  /** 沙箱解析：越界 / 命中黑名单抛错（错误消息面向模型可读） */
  resolve(p: string): string;
  /** 目标是否落在允许根内（不检查黑名单） */
  isAllowed(target: string): boolean;
  /** 目标是否命中黑名单（内置 + 追加） */
  isDenied(target: string): boolean;
}

/** workspace 服务的最小结构面（ac-workspace 沙箱面；结构化注入保持纯库零 cordis 依赖） */
export interface SandboxWorkdirSource {
  /**
   * 沙箱基准推导。conversationId 随工具执行身份透传：会话挂载工作区
   * （singles）已分配时基准指向工作区根（会话级意图 > Agent 级配置，
   * 2026-09-13 裁决——相对路径/bash cwd 锚工作区，而非并白名单）；缺省/
   * 未挂 = Agent 级基准（显式 settings workdir > 专用空间）。
   */
  sandboxWorkdir(id?: string, conversationId?: string): string | undefined;
  /**
   * 会话感知的允许根并出面（settings['security'].allowedPaths ∪ singles
   * 会话挂载工作区根，经 workspace 合成——工具行基线端到端消费）。
   * conversationId 随工具执行身份透传：同 Agent 不同会话（挂/未挂工作区）
   * 得到不同授予集，缓存键随 granted 集自然分桶。可选面：源未实现 = 无附加授予根。
   */
  sandboxAllowedPaths?(id?: string, conversationId?: string): string[];
  /**
   * Agent 专用空间面（写侧对齐读侧，2026-09-05 裁决）：ac-memory 注入 /
   * ac-archive 概要读取 / ac-skill 专属技能等读侧服务都锚
   * workspace.agentWorkdir——显式 settings['security'].workdir 使沙箱
   * 基准与其分叉时，专用空间经 agentSpaceRoots 自动并入允许根（Agent
   * 经绝对路径维护记忆/概要可达）。可选面：源未实现 = 不扩面。
   */
  agentWorkdir?(id?: string): string | undefined;
}

/**
 * 写侧对齐读侧——Agent 专用空间自动并根（2026-09-05 裁决）：
 * 读侧服务（ac-memory 注入 / ac-archive 概要 / ac-skill 专属技能）锚定
 * agentWorkdir，而 fs 工具相对路径按沙箱基准（sandboxWorkdir）解析——
 * 显式 settings['security'].workdir 使两者分叉时，hint 相对路径会写错
 * 位置、绝对路径又会越界，记忆维护"无路可走"。本函数在基准分叉时把
 * 专用空间并入允许根（调用方 = 工具行基线缓存 + ac-security 复检，两处
 * 同源防漂移）：
 *   · 基准与专用空间相等（常规 Agent = files/<id>、预设 = 根）→ 空数组
 *     （不扩面，缓存键与旧版同形）；
 *   · 基准不可知（sandboxWorkdir undefined——未知/虚拟端）或源未实现
 *     agentWorkdir 面 → 空数组（行为与旧版一致，fail-closed）。
 * 黑名单（denyPatterns）仍优先于允许根——并根不放行敏感文件。
 */
export function agentSpaceRoots(
  ws: Pick<SandboxWorkdirSource, 'agentWorkdir'> | undefined,
  agentId: string | undefined,
  base: string | undefined,
): string[] {
  if (ws === undefined || agentId === undefined || base === undefined) return [];
  const dir = ws.agentWorkdir?.(agentId);
  if (dir === undefined || !dir) return [];
  return path.resolve(dir) === path.resolve(base) ? [] : [dir];
}

/**
 * 判断目标路径是否命中黑名单。
 * 支持模式：`**` 斜杠前缀 = 文件名模式（任意目录层级，如 `.env`、`*.pem`、`id_rsa*`）、
 *           `~` = 家目录展开、其余为绝对路径前缀。
 */
export function isDeniedPath(patterns: string[], target: string): boolean {
  const norm = target.replace(/\\/g, '/');
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  for (const raw of patterns) {
    if (!raw) continue;
    // 模式分隔符归一化（Windows 反斜杠绝对路径模式与归一化目标同形可比）
    const pattern = raw.replace(/\\/g, '/');
    if (pattern.startsWith('**/')) {
      // 文件名模式（任意目录层级）
      const p = pattern.slice(3);
      if (p.startsWith('*') && p.length > 1) {
        if (base.endsWith(p.slice(1))) return true;
      } else if (p.endsWith('*') && p.length > 1) {
        if (base.startsWith(p.slice(0, -1))) return true;
      } else if (base === p) {
        return true;
      }
    } else if (pattern.startsWith('~')) {
      // 家目录展开 + 前缀匹配
      const home = os.homedir().replace(/\\/g, '/');
      const p = home + pattern.slice(1);
      if (norm === p || norm.startsWith(p + '/')) return true;
    } else if (norm === pattern || norm.startsWith(pattern + '/')) {
      // 绝对路径前缀
      return true;
    }
  }
  return false;
}

/**
 * 词法包含判定：target === root 或落在 root 之下。大小写按平台文件系统
 * 惯例（win32 不敏感——同一文件的大小写变体不得因词法失配被判越界；
 * posix 保留）。机制对齐 DSH dsh-fs-sandbox containment 的快路径。
 */
export function isPathUnder(
  target: string,
  root: string,
  caseSensitive = process.platform !== 'win32',
): boolean {
  const fold = (p: string): string => (caseSensitive ? p : p.toLowerCase());
  const t = fold(target);
  const r = fold(root);
  if (t === r) return true;
  return t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/**
 * 朴素相对路径判定（cr-1078 risk 自评支持）：非空、无盘符/协议冒号、
 * 不以分隔符开头（绝对路径）、无 .. 段——写入此类路径的目标必然落在
 * 沙箱基准之内，risk 自评 allow 的实权限不越沙箱面（越界路径仍可
 * ask 后经审批注入 full-access——那是人的裁决，不是自评）。
 */
export function isPlainRelativePath(p: string): boolean {
  if (!p) return false;
  if (p.includes(':')) return false; // 盘符 C:/、协议头、ADS 形态
  if (p.startsWith('/') || p.startsWith('\\')) return false;
  return !p.split(/[\\/]/).includes('..');
}

/** realpath（不存在/不可达 → undefined）。优先 native 实现（win32
 * GetFinalPathNameByHandle / posix realpath(3)）：把大小写变体、8.3 短名、
 * junction/reparse point 一并规范化为唯一词形——纯 JS 回退实现不展开
 * 8.3（DOCUME~1 原样返回），身份比对会失配。 */
function realpathQuiet(p: string): string | undefined {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return undefined;
  }
}

/**
 * 词法 + 身份双通道包含判定（单一事实源：resolve 白名单与 bash 扫描共用，
 * 两处判定永不漂移）。
 *
 * 身份回退的动机（2026-09-05 反馈）：词法前缀匹配在 win32 上对同一文件的
 * 别名词形全部失配——大小写变体（C:\USERS\… 与 C:\Users\… 同文件）、
 * 8.3 短名（DOCUME~1）、junction/符号链接路径。相对路径不含根前缀恒过、
 * 绝对路径却因拼写被拦，表现为「绝对路径访问自己工作区也被拒（连读都
 * 拦）」。回退在词法失配时取目标最近存在祖先（write 可指向新文件，祖先
 * 之下的缺失尾段保留拼接）的 realpath，与各根 realpath 做精确前缀比对
 * ——文件系统身份是别名的唯一权威，两侧均已规范化故大小写敏感比较。
 *
 * 强度不降：词法命中走 O(1) 快路径不触 fs；回退只可能**追加**放行（身份
 * 证明目标确在某根之内），词法放行集合不变。根不存在（realpath 不可得）
 * → 该根无身份面（fail-closed）。
 */
export function createRootsContainment(roots: string[]): (target: string) => boolean {
  let realRoots: string[] | undefined;
  const realRootsOf = (): string[] => {
    if (realRoots === undefined) {
      realRoots = roots.flatMap((r) => {
        const real = realpathQuiet(r);
        return real === undefined ? [] : [real];
      });
    }
    return realRoots;
  };
  return (target: string): boolean => {
    if (roots.some((r) => isPathUnder(target, r))) return true;
    let head = target;
    let tail = '';
    for (;;) {
      const real = realpathQuiet(head);
      if (real !== undefined) {
        const realTarget = tail === '' ? real : real + path.sep + tail;
        return realRootsOf().some((r) => isPathUnder(realTarget, r, true));
      }
      const parent = path.dirname(head);
      if (parent === head) return false;
      tail = tail === '' ? path.basename(head) : path.basename(head) + path.sep + tail;
      head = parent;
    }
  };
}

/**
 * 构建沙箱路径解析器。
 * resolve 语义（src resolveSafePath 原样）：
 *   · 相对路径以 workdir 为基准解析
 *   · 目标必须 === 某允许根，或落在某允许根之下（isPathUnder——平台
 *     大小写惯例 + 身份回退，见 createRootsContainment）
 *   · 黑名单优先于 allow
 * @throws 越界 / 命中黑名单抛错
 */
export function createSandboxResolver(options: SandboxResolverOptions = {}): SandboxResolver {
  const workdir = options.workdir ? path.resolve(options.workdir) : process.cwd();
  // 允许根统一 resolve（绝对路径原样保留但归一化分隔符——Windows 上
  // 'E:/data' 与 path.resolve 产出的 'E:\data' 必须同形才能前缀匹配）
  const allowedRoots = [workdir, ...(options.allowedPaths ?? []).map((a) => path.resolve(workdir, a))];
  const denyPatterns = [...BUILTIN_DENY_PATTERNS, ...(options.denyPatterns ?? [])];

  const contains = createRootsContainment(allowedRoots);
  const isAllowed = (target: string): boolean => contains(path.resolve(target));
  const isDenied = (target: string): boolean => isDeniedPath(denyPatterns, target);

  return {
    workdir,
    allowedRoots,
    isAllowed,
    isDenied,
    resolve(p: string): string {
      const target = path.resolve(workdir, p);
      if (!isAllowed(target)) throw new Error(`路径越界（沙箱限制）：${p}`);
      if (isDenied(target)) throw new Error(`路径被沙箱拒绝（敏感文件黑名单）：${p}`);
      return target;
    },
  };
}

/**
 * per-Agent（× 会话）沙箱解析缓存（沙箱化工具行共用）：基准 =
 * workspace.sandboxWorkdir(agentId, conversationId) ?? options.workdir，同基准不重建解析器。
 * conversationId 随工具执行身份透传——会话挂载工作区（singles）已分配时
 * 基准即工作区根（会话级工作目录；同 Agent 挂/未挂的会话自然分桶）。
 * 允许根 = 行配置 allowedPaths ∪ workspace.sandboxAllowedPaths(agentId,
 * conversationId)（settings['security'].allowedPaths ∪ singles 会话挂载
 * 工作区根，经 workspace 面并出——显式授予随基线端到端生效，不依赖
 * ac-security 行的 enabled 开关；conversationId 随工具执行身份透传，
 * 同 Agent 挂/未挂工作区的会话得到不同授予集，缓存键随 granted 集分桶）
 * ∪ Agent 专用空间（agentSpaceRoots：基准分叉时并根——写侧对齐读侧，见其注释）。
 * workspace 以 getter 注入（行内 `() => ctx.get('workspace')`）——无执行
 * 身份 / 未装 workspace 行 → 行缺省基准（M18 反馈 #3 语义原样收拢）。
 */
export function createAgentSandboxCache(
  options: SandboxResolverOptions,
  getWorkdirSource: () => SandboxWorkdirSource | undefined,
): (call: { agentId?: string; conversationId?: string }) => SandboxResolver {
  const resolvers = new Map<string, SandboxResolver>();
  return (call) => {
    const ws = getWorkdirSource();
    const base = ws?.sandboxWorkdir(call.agentId, call.conversationId) ?? options.workdir;
    const granted = ws?.sandboxAllowedPaths?.(call.agentId, call.conversationId) ?? [];
    const agentSpace = agentSpaceRoots(ws, call.agentId, base);
    const allowedPaths = [...(options.allowedPaths ?? []), ...granted, ...agentSpace];
    const key = JSON.stringify([base ?? null, allowedPaths]);
    let r = resolvers.get(key);
    if (!r) {
      r = createSandboxResolver({
        ...options,
        ...(base !== undefined ? { workdir: base } : {}),
        ...(allowedPaths.length > 0 ? { allowedPaths } : {}),
      });
      resolvers.set(key, r);
    }
    return r;
  };
}
