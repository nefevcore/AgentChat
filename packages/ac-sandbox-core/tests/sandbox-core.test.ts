// ============================================================
// ac-sandbox-core：沙箱路径解析/bash 扫描/双黑名单装配/脱敏/防自杀
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  createSandboxResolver,
  createAgentSandboxCache,
  createDenyListsFactory,
  isPathUnder,
  agentSpaceRoots,
  isDeniedPath,
  BUILTIN_DENY_PATTERNS,
  DEFAULT_READ_DENY,
  bashCommandViolation,
  hostKillViolation,
  stripHeredocPayloads,
  isPlainRelativePath,
  isLowRiskCommand,
  makeSecretRedactor,
  redactSecretValue,
} from 'ac-sandbox-core';

const home = os.homedir().replace(/\\/g, '/');

// ---- 平台参数化路径夹具：解析器/扫描器用宿主 node:path 语义（win32 盘符
// 形态在 posix 是相对路径、反之亦然）——按平台喂对应形态，两侧语义等价：
// 「工作区根」「外部根」「授予根」都取平台真实绝对路径 ----
const IS_WIN = process.platform === 'win32';
/** 工作区根（win: 盘符形态；posix: 顶层目录形态） */
const WS_ROOT = IS_WIN ? 'C:/ws/root' : '/ac-test-ws/root';
/** 另一根（盘符跳转 / 越界目标） */
const OUT_ROOT = IS_WIN ? 'D:/other' : '/ac-other';
/** 授予根（allowedPaths / per-Agent grants） */
const GRANT_A = IS_WIN ? 'E:/granted' : '/ac-granted';
const GRANT_B = IS_WIN ? 'F:/second' : '/ac-second';
const GRANT_DATA = IS_WIN ? 'E:/data' : '/ac-data';
/** 系统敏感区（win: C:/Windows；posix: /etc） */
const SYSTEM_AREA = IS_WIN ? 'C:/Windows/win.ini' : '/etc/hosts';

describe('沙箱路径解析器', () => {
  it('相对路径按 workdir 解析；根内放行', () => {
    const r = createSandboxResolver({ workdir: WS_ROOT });
    expect(r.resolve('src/a.ts')).toBe(path.resolve(WS_ROOT, 'src/a.ts'));
    expect(r.resolve('.')).toBe(path.resolve(WS_ROOT));
  });

  it('越界抛错（含 ../ 逃逸与根外绝对路径）', () => {
    const r = createSandboxResolver({ workdir: WS_ROOT });
    expect(() => r.resolve('../outside.txt')).toThrow(/路径越界/);
    expect(() => r.resolve(path.join(OUT_ROOT, 'file.txt'))).toThrow(/路径越界/);
    expect(() => r.resolve(SYSTEM_AREA)).toThrow(/路径越界/);
  });

  it('allowedPaths 扩展允许根（相对按 workdir 解析）', () => {
    const r = createSandboxResolver({ workdir: WS_ROOT, allowedPaths: ['mount', GRANT_DATA] });
    expect(r.resolve('mount/f.txt')).toBe(path.resolve(WS_ROOT, 'mount/f.txt'));
    expect(r.resolve(path.join(GRANT_DATA, 'x.txt'))).toBe(path.resolve(GRANT_DATA, 'x.txt'));
    expect(() => r.resolve(path.join(OUT_ROOT, 'x.txt'))).toThrow(/路径越界/);
  });

  it('黑名单优先于 allow：内置模式 + 追加模式', () => {
    const r = createSandboxResolver({ workdir: WS_ROOT, denyPatterns: [`${WS_ROOT}/secret-dir`] });
    expect(() => r.resolve('.env')).toThrow(/敏感文件黑名单/);
    expect(() => r.resolve('certs/key.pem')).toThrow(/敏感文件黑名单/);
    expect(() => r.resolve('keys/id_rsa_test')).toThrow(/敏感文件黑名单/);
    expect(() => r.resolve('secret-dir/x.txt')).toThrow(/敏感文件黑名单/);
    expect(r.resolve('normal.txt')).toBe(path.resolve(WS_ROOT, 'normal.txt'));
  });

  it('isDeniedPath：~ 家目录展开 / ** 文件名模式（前后缀通配）', () => {
    expect(isDeniedPath(BUILTIN_DENY_PATTERNS, `${home}/.agentchat/credentials.json`)).toBe(true);
    expect(isDeniedPath(['**/*.pem'], 'C:/any/dir/server.pem')).toBe(true);
    expect(isDeniedPath(['**/id_rsa*'], '/home/u/.ssh/id_rsa.pub')).toBe(true);
    expect(isDeniedPath(['**/backup'], '/x/backup')).toBe(true);
    expect(isDeniedPath(BUILTIN_DENY_PATTERNS, `${home}/documents/file.txt`)).toBe(false);
  });
});

describe('工具行基线双黑名单装配工厂（createDenyListsFactory，cr-363 三姊妹并源）', () => {
  const mkSource = (root: string | undefined, security: unknown = undefined) => ({
    workspaceOf: () => (root === undefined ? undefined : ({ root })),
    agentsOf: () =>
      security === undefined
        ? undefined
        : ({ settingsOf: () => security } as { settingsOf?: (id: string, name?: string) => unknown }),
  });

  it('workspace 可用：accessDeny 锚定控制面+持久化域树；readDeny 含默认读表 + 行配置并集', () => {
    const denyOf = createDenyListsFactory({ accessDenyPaths: ['D:/extra'], readDenyPaths: ['**/*.kdbx'] }, mkSource('C:/data'));
    const d = denyOf({ agentId: 'a1' });
    // path.join 按平台产出（win32 反斜杠）——与实现同构
    expect(d.accessDeny).toContain(path.join('C:/data', 'agents'));
    expect(d.accessDeny).toContain(path.join('C:/data', 'cordis.patch.yml'));
    expect(d.accessDeny).toContain('D:/extra'); // 行配置追加项原样
    expect(d.readDeny).toContain('**/.env*'); // DEFAULT_READ_DENY 内置
    expect(d.readDeny).toContain('**/*.kdbx'); // 行配置追加项
  });

  it('cr-1096：词表对齐数据分层第二层——meta/credentials/index/outbox/.runtime 全锚定，sessions 旧锚点已并入 meta', () => {
    const denyOf = createDenyListsFactory({}, mkSource('C:/data'));
    const d = denyOf({ agentId: 'a1' });
    // 第二层用户域源数据整树 + 派生面（data-root-layers §二）
    expect(d.accessDeny).toContain(path.join('C:/data', 'meta'));
    // cr-1165：source 物化面入双禁表（读 = 绕过视图 ACL；写 = 投喂触发层）
    expect(d.accessDeny).toContain(path.join('C:/data', 'exports'));
    expect(d.accessDeny).toContain(path.join('C:/data', 'credentials'));
    expect(d.accessDeny).toContain(path.join('C:/data', 'index'));
    expect(d.accessDeny).toContain(path.join('C:/data', 'outbox'));
    expect(d.accessDeny).toContain(path.join('C:/data', '.runtime'));
    // 真值账本仍在根级
    expect(d.accessDeny).toContain(path.join('C:/data', 'agents'));
    // 真实攻击路径（修复前可直读/直写）：approval 会话键 / 定时器 / 配对身份
    expect(isDeniedPath(d.accessDeny, path.join('C:/data', 'meta', 'conv-settings', 'sid.json'))).toBe(true);
    expect(isDeniedPath(d.accessDeny, path.join('C:/data', 'meta', 'sessions', 'sid.json'))).toBe(true);
    expect(isDeniedPath(d.accessDeny, path.join('C:/data', 'meta', 'timer', 'state.json'))).toBe(true);
    expect(isDeniedPath(d.accessDeny, path.join('C:/data', 'meta', 'remote', 'pair.json'))).toBe(true);
    // 死锚点清理：sessions 不再单独出现在词表（已由 meta 前缀覆盖）
    expect(d.accessDeny).not.toContain(path.join('C:/data', 'sessions'));
  });

  it('settings[security] 追加项并入；非字符串数组值被 denyExtrasOf 过滤', () => {
    const denyOf = createDenyListsFactory({}, mkSource('C:/data', { accessDenyPaths: ['E:/x'], readDenyPaths: [42, 'ok'] }));
    const d = denyOf({ agentId: 'a1' });
    expect(d.accessDeny).toContain('E:/x');
    expect(d.readDeny).toContain('ok');
    expect(d.readDeny).not.toContain(42 as unknown as string);
  });

  it('workspace 不可用：降级只查追加项，onDegraded 恰好发一次（跨 call）', () => {
    let fired = 0;
    const denyOf = createDenyListsFactory({ accessDenyPaths: ['D:/only'] }, mkSource(undefined), () => { fired++; });
    denyOf({});
    denyOf({ agentId: 'x' });
    expect(fired).toBe(1);
    const d = denyOf({});
    expect(d.accessDeny).toEqual(['**/permission-gate.json', '**/auth.json', '**/shares.json', 'D:/only']); // 系统部分缺失（best-effort）；恒禁保底（cr-1217；shares.json cr-1654）
    expect(d.readDeny).toEqual([...DEFAULT_READ_DENY]);
  });

  it('cr-1097：AGENTCHAT_DEV_MODE=1 时 accessDeny 仅含追加项（默认表解除）；readDeny 照常全量（凭据机密不随 dev 解锁）', async () => {
    process.env.AGENTCHAT_DEV_MODE = '1';
    try {
      vi.resetModules();
      const { createDenyListsFactory: factoryOf, isDeniedPath: deniedOf, accessDenyPatterns: patternsOf } = await import('../src/paths.ts');
      const denyOf = factoryOf({ accessDenyPaths: ['D:/explicit'] }, mkSource('C:/data'));
      const d = denyOf({ agentId: 'a1' });
      // 默认表解除：仅追加项 + 授权工件恒禁（cr-1217 面2 不随 dev 解；恒禁前置）
      expect(d.accessDeny).toEqual(['**/permission-gate.json', '**/auth.json', '**/shares.json', 'D:/explicit']);
      expect(deniedOf(d.accessDeny, path.join('C:/data', 'meta', 'sessions', 'sid.json'))).toBe(false);
      expect(deniedOf(d.accessDeny, path.join('C:/data', 'agents', 'a1', 'messages.jsonl'))).toBe(false);
      expect(deniedOf(d.accessDeny, 'D:/explicit/sub/f.txt')).toBe(true);
      // readDeny 全量照常（凭据机密与开发无关）
      expect(d.readDeny).toEqual([...DEFAULT_READ_DENY]);
      // workspace 缺失告警语义：dev 下系统表本就不注入，root 缺失仍走 best-effort 分支（追加项照查）
      expect(patternsOf('C:/data')).toEqual([]);
      // 恒禁不在 accessDenyPatterns 返回内（工厂层前置——与该函数语义正交）
      expect(d.accessDeny).toContain('**/permission-gate.json');
    } finally {
      delete process.env.AGENTCHAT_DEV_MODE;
      vi.resetModules();
    }
  });

  it('无 agentId（无执行身份）不读 settings；无 onDegraded 不炸', () => {
    const denyOf = createDenyListsFactory({}, mkSource(undefined)); // 无 onDegraded
    expect(() => denyOf({})).not.toThrow();
  });

  it('cr-1217 面2：授权工件恒禁——dev 模式/无 workspace 亦不解除（ISSUE-20 自签事故）', async () => {
    // 生产态（默认表在）
    const denyOf = createDenyListsFactory({}, mkSource('C:/data'));
    const d = denyOf({ agentId: 'a1' });
    expect(isDeniedPath(d.accessDeny, path.join('C:/data', 'agents', 'a1', 'permission-gate.json'))).toBe(true);
    expect(isDeniedPath(d.accessDeny, path.join('C:/data', 'agents', 'a1', 'auth.json'))).toBe(true);
    expect(isDeniedPath(d.accessDeny, path.join('C:/anywhere', 'permission-gate.json'))).toBe(true); // 任意层级
    // dev 模式：系统域默认表解除，授权工件恒禁不随解（与凭据面同拍——cr-1097）
    process.env.AGENTCHAT_DEV_MODE = '1';
    try {
      vi.resetModules();
      const { createDenyListsFactory: factoryOf, isDeniedPath: deniedOf } = await import('../src/paths.ts');
      const devD = factoryOf({}, mkSource('C:/data'))({ agentId: 'a1' });
      expect(devD.accessDeny).toEqual(['**/permission-gate.json', '**/auth.json', '**/shares.json']); // 默认表解除仅剩恒禁（含 cr-1654 shares.json）
      expect(deniedOf(devD.accessDeny, path.join('C:/data', 'agents', 'a1', 'permission-gate.json'))).toBe(true);
      // workspace 缺失降级：追加项 only 的旧形态不再——恒禁表保底
      const degraded = factoryOf({}, mkSource(undefined))({ agentId: 'a1' });
      expect(degraded.accessDeny).toEqual(['**/permission-gate.json', '**/auth.json', '**/shares.json']);
    } finally {
      delete process.env.AGENTCHAT_DEV_MODE;
      vi.resetModules();
    }
  });

  it('cr-1166：source 视图白名单——授权目录前缀产出，未授权/无 workspace 为空', () => {
    const src = mkSource('C:/data');
    const withGrant = createDenyListsFactory({}, { ...src, sourceViewsOf: (id: string) => (id === 'a1' ? ['fs/docs', 'wechat/news'] : []) });
    expect(withGrant({ agentId: 'a1' }).sourceAllowed).toEqual([
      path.join('C:/data', 'exports', 'fs/docs'),
      path.join('C:/data', 'exports', 'wechat/news'),
    ]);
    // 未授权 agent / 无执行身份 → 空（exports 双禁全量生效）
    expect(withGrant({ agentId: 'a2' }).sourceAllowed).toEqual([]);
    expect(withGrant({}).sourceAllowed).toEqual([]);
    // 装配面不提供 sourceViewsOf（旧三姊妹形态）→ 空，不炸
    expect(createDenyListsFactory({}, src)({ agentId: 'a1' }).sourceAllowed).toEqual([]);
  });
});

describe('per-Agent 沙箱解析缓存（createAgentSandboxCache）', () => {
  /** 行基准根（win: C:/ws；posix: /ac-test-ws） */
  const WS_BASE = IS_WIN ? 'C:/ws' : '/ac-test-ws';
  const AGENT_DIR = `${WS_BASE}/files/neko`;
  const ROW_MOUNT = IS_WIN ? 'C:/row-mount' : '/ac-row-mount';

  it('sandboxAllowedPaths 授予根并入允许根（与行配置并集）；基准覆盖行缺省', () => {
    const grants = new Map<string, string[]>([['neko', [GRANT_A]]]);
    const ws = {
      sandboxWorkdir: (id?: string) => (id === 'neko' ? AGENT_DIR : undefined),
      sandboxAllowedPaths: (id?: string) => grants.get(id ?? '') ?? [],
    };
    const sandboxOf = createAgentSandboxCache({ workdir: WS_BASE }, () => ws);

    // 授予根内绝对路径放行；授予外仍越界；基准（files/neko）照常解析相对路径
    expect(sandboxOf({ agentId: 'neko' }).resolve(path.join(GRANT_A, 'x.txt'))).toBe(path.resolve(GRANT_A, 'x.txt'));
    expect(() => sandboxOf({ agentId: 'neko' }).resolve(path.join(OUT_ROOT, 'x.txt'))).toThrow(/路径越界/);
    expect(sandboxOf({ agentId: 'neko' }).resolve('a.txt')).toBe(path.resolve(AGENT_DIR, 'a.txt'));
    // workspace 面无该 Agent → 行缺省基准
    expect(sandboxOf({ agentId: 'mochi' }).resolve('a.txt')).toBe(path.resolve(WS_BASE, 'a.txt'));

    // 授予变化 → 缓存按 基准×允许根 分键，不串旧解析器
    grants.set('neko', [GRANT_B]);
    expect(() => sandboxOf({ agentId: 'neko' }).resolve(path.join(GRANT_A, 'x.txt'))).toThrow(/路径越界/);
    expect(sandboxOf({ agentId: 'neko' }).resolve(path.join(GRANT_B, 'y.txt'))).toBe(path.resolve(GRANT_B, 'y.txt'));

    // 行配置 allowedPaths 与授予并集（双源共存）
    const both = createAgentSandboxCache(
      { workdir: WS_BASE, allowedPaths: [ROW_MOUNT] },
      () => ws,
    );
    const nekoBoth = both({ agentId: 'neko' }); // 基准 files/neko；行配置 ROW_MOUNT ∪ 授予 GRANT_B
    expect(nekoBoth.resolve(path.join(ROW_MOUNT, 'f.txt'))).toBe(path.resolve(ROW_MOUNT, 'f.txt'));
    expect(nekoBoth.resolve(path.join(GRANT_B, 'y.txt'))).toBe(path.resolve(GRANT_B, 'y.txt'));
    expect(nekoBoth.resolve('a.txt')).toBe(path.resolve(AGENT_DIR, 'a.txt'));
  });

  it('源未实现 sandboxAllowedPaths（可选面）→ 无附加授予根，行为与旧版一致', () => {
    const legacy = createAgentSandboxCache(
      { workdir: WS_BASE },
      () => ({ sandboxWorkdir: () => undefined }),
    );
    expect(() => legacy({ agentId: 'x' }).resolve(path.join(GRANT_A, 'x.txt'))).toThrow(/路径越界/);
    expect(legacy({ agentId: 'x' }).resolve('a.txt')).toBe(path.resolve(WS_BASE, 'a.txt'));
  });

  it('conversationId 透传：会话挂载工作区 = 基准指向工作区根（sandboxWorkdir(id, cid)）+ 授予并根；同 Agent 挂/未挂分桶不串', () => {
    /** 会话 → 挂载工作区根（singles 语义的结构面模拟——基准与授予同源会话感知） */
    const attached = new Map<string, string>([['sid-a', GRANT_A]]);
    const ws = {
      sandboxWorkdir: (id?: string, cid?: string) => {
        const session = cid !== undefined ? attached.get(cid) : undefined;
        if (session) return session;
        return id === 'neko' ? AGENT_DIR : undefined;
      },
      sandboxAllowedPaths: (id?: string, cid?: string) => (cid ? attached.get(cid) ? [attached.get(cid)!] : [] : []),
    };
    const sandboxOf = createAgentSandboxCache({ workdir: WS_BASE }, () => ws);

    // 挂载工作区的会话：基准 = 工作区根——相对路径锚工作区（不再落
    // Agent 专用空间）、工作区内绝对路径放行（ToolCall.conversationId 透传）
    const inSession = sandboxOf({ agentId: 'neko', conversationId: 'sid-a' });
    expect(inSession.workdir).toBe(path.resolve(GRANT_A));
    expect(inSession.resolve('src/main.ts')).toBe(path.resolve(GRANT_A, 'src', 'main.ts'));
    expect(inSession.resolve(path.join(GRANT_A, 'src', 'main.ts'))).toBe(path.resolve(GRANT_A, 'src', 'main.ts'));
    // 同一 Agent 的未挂会话：基准回落专用空间，同一路径越界（缓存按
    // 基准×授予集分桶，不串旧解析器）
    expect(sandboxOf({ agentId: 'neko', conversationId: 'sid-b' }).resolve('a.txt')).toBe(path.resolve(AGENT_DIR, 'a.txt'));
    expect(() => sandboxOf({ agentId: 'neko', conversationId: 'sid-b' }).resolve(path.join(GRANT_A, 'x.txt'))).toThrow(/路径越界/);
    // 无会话键（1v1/群/直连）：与既有行为一致
    expect(() => sandboxOf({ agentId: 'neko' }).resolve(path.join(GRANT_A, 'x.txt'))).toThrow(/路径越界/);
    expect(sandboxOf({ agentId: 'neko' }).resolve('a.txt')).toBe(path.resolve(AGENT_DIR, 'a.txt'));
  });

  it('agentSpaceRoots 写侧对齐读侧：基准分叉时专用空间并根（绝对路径可达）；相等/无身份不扩面', () => {
    const custom = {
      sandboxWorkdir: (id?: string) => (id === 'neko' ? ROW_MOUNT : undefined),
      agentWorkdir: (id?: string) => (id === 'neko' ? AGENT_DIR : undefined),
    };
    const sandboxOf = createAgentSandboxCache({ workdir: WS_BASE }, () => custom);
    // 基准 = 挂载目录；专用空间 files/neko 自动并入允许根（绝对路径放行）
    expect(sandboxOf({ agentId: 'neko' }).resolve(path.join(AGENT_DIR, 'memory', 'neko~user.md')))
      .toBe(path.resolve(AGENT_DIR, 'memory', 'neko~user.md'));
    // 相对路径仍锚沙箱基准（挂载目录），授予外仍越界
    expect(sandboxOf({ agentId: 'neko' }).resolve('rel.txt')).toBe(path.resolve(ROW_MOUNT, 'rel.txt'));
    expect(() => sandboxOf({ agentId: 'neko' }).resolve(path.join(OUT_ROOT, 'x.txt'))).toThrow(/路径越界/);
    // 黑名单仍优先于并根（专用空间内敏感文件照拦）
    expect(() => sandboxOf({ agentId: 'neko' }).resolve(path.join(AGENT_DIR, '.env'))).toThrow(/敏感文件黑名单/);

    // 基准与专用空间相等（常规/预设 Agent）→ 不扩面（缓存键与旧版同形）
    const aligned = createAgentSandboxCache({ workdir: WS_BASE }, () => ({
      sandboxWorkdir: () => AGENT_DIR,
      agentWorkdir: () => AGENT_DIR,
    }));
    expect(aligned({ agentId: 'neko' }).resolve('a.txt')).toBe(path.resolve(AGENT_DIR, 'a.txt'));
    expect(() => aligned({ agentId: 'neko' }).resolve(path.join(OUT_ROOT, 'x.txt'))).toThrow(/路径越界/);

    // 基准不可知（sandboxWorkdir undefined——未知/虚拟端）→ 不并根（fail-closed）
    const ghost = createAgentSandboxCache({ workdir: WS_BASE }, () => custom);
    expect(() => ghost({ agentId: 'mochi' }).resolve(path.join(GRANT_A, 'x.txt'))).toThrow(/路径越界/);

    // 纯函数口径：相等 → []；分叉 → [dir]；未实现面/无身份 → []
    expect(agentSpaceRoots(custom, 'neko', ROW_MOUNT)).toEqual([AGENT_DIR]);
    expect(agentSpaceRoots(custom, 'neko', AGENT_DIR)).toEqual([]);
    expect(agentSpaceRoots(custom, 'mochi', ROW_MOUNT)).toEqual([]);
    expect(agentSpaceRoots(undefined, 'neko', ROW_MOUNT)).toEqual([]);
    expect(agentSpaceRoots(custom, undefined, ROW_MOUNT)).toEqual([]);
    expect(agentSpaceRoots({ agentWorkdir: undefined }, 'neko', ROW_MOUNT)).toEqual([]);
  });
});

// ---- 包含判定：平台大小写惯例 + 身份回退（2026-09-05 反馈：同一文件的
// 绝对路径词形——大小写变体/8.3/junction——被词法前缀误判越界，表现为
// 「绝对路径访问自己工作区也被拦，连读都拦」而相对路径恒过）----
describe('包含判定：平台大小写惯例 + 身份回退（别名词形同文件放行）', () => {
  it('isPathUnder 旗标语义：大小写折叠 / 根自身 / 兄弟前缀不误放', () => {
    // 词形按宿主分隔符（生产输入恒经 path.resolve——paths/bash-scan 同一前提）
    const j = (...seg: string[]): string => path.join(...seg);
    // win32 惯例（caseSensitive=false）：大小写变体是同一文件
    expect(isPathUnder(j('/WS/Root/a.txt'), j('/ws/root'), false)).toBe(true);
    expect(isPathUnder(j('/WS/ROOT'), j('/ws/root'), false)).toBe(true);
    // posix 惯例（caseSensitive=true）：大小写即不同路径
    expect(isPathUnder(j('/WS/Root/a.txt'), j('/ws/root'), true)).toBe(false);
    expect(isPathUnder(j('/ws/root/a.txt'), j('/ws/root'), true)).toBe(true);
    // 兄弟前缀（/a/b-c 不在 /a/b 之下）与根自身
    expect(isPathUnder(j('/a/b-c/x'), j('/a/b'), false)).toBe(false);
    expect(isPathUnder(j('/a/b'), j('/a/b'), true)).toBe(true);
  });

  it('resolve：别名词形（junction/symlink 指进工作区）词法失配、身份回退放行；别名指向根外仍拦', ({ skip }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-sbx-'));
    try {
      const ws = path.join(dir, 'ws');
      fs.mkdirSync(path.join(ws, 'sub'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'sub', 'a.txt'), 'x');
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(outside);
      const alias = path.join(dir, 'alias');
      const aliasOut = path.join(dir, 'alias-out');
      try {
        fs.symlinkSync(ws, alias, IS_WIN ? 'junction' : 'dir');
        fs.symlinkSync(outside, aliasOut, IS_WIN ? 'junction' : 'dir');
      } catch {
        skip('当前环境不支持 symlink/junction');
        return;
      }
      const r = createSandboxResolver({ workdir: ws });
      // 存在文件与新建文件（最近存在祖先之下的缺失尾段）都可经别名访问
      expect(r.resolve(path.join(alias, 'sub', 'a.txt'))).toBe(path.join(alias, 'sub', 'a.txt'));
      expect(r.resolve(path.join(alias, 'new.txt'))).toBe(path.join(alias, 'new.txt'));
      // 身份在根外 ≠ 放行（回退按真实落点判，不是见别名就放）
      expect(() => r.resolve(path.join(aliasOut, 'x.txt'))).toThrow(/路径越界/);
      // 词法真越界不受回退影响
      expect(() => r.resolve(path.join(OUT_ROOT, 'x.txt'))).toThrow(/路径越界/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // win32 文件系统大小写不敏感：同一文件的大小写变体不得因词法失配被拦
  (IS_WIN ? it : it.skip)('win32：同文件大小写变体（全大写/全小写）放行；大小写混淆不是根外通行证', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-sbx-case-'));
    try {
      const ws = path.join(dir, 'WsRoot');
      fs.mkdirSync(path.join(ws, 'sub'), { recursive: true });
      const r = createSandboxResolver({ workdir: ws });
      // resolve 返回所给词形（大小写不敏感文件系统按此可开同一文件）
      const upper = path.join(ws.toUpperCase(), 'sub', 'a.ts');
      const lower = path.join(ws.toLowerCase(), 'sub', 'a.ts');
      expect(r.resolve(upper)).toBe(upper);
      expect(r.resolve(lower)).toBe(lower);
      // 兄弟目录（大小写变体名）仍是根外——身份回退按真实落点判
      expect(() => r.resolve(path.join(dir.toUpperCase(), 'wsroot-other', 'a.ts'))).toThrow(/路径越界/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bash 扫描同源：别名词形命令放行；根外绝对路径照拦', ({ skip }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-sbx-bash-'));
    try {
      const ws = path.join(dir, 'ws');
      fs.mkdirSync(path.join(ws, 'sub'), { recursive: true });
      const alias = path.join(dir, 'alias');
      try {
        fs.symlinkSync(ws, alias, IS_WIN ? 'junction' : 'dir');
      } catch {
        skip('当前环境不支持 symlink/junction');
        return;
      }
      const opts = { roots: [ws], cwd: ws };
      expect(bashCommandViolation(`Get-Content ${path.join(alias, 'sub', 'a.txt')}`, opts)).toBeNull();
      if (IS_WIN) {
        // 大小写变体走词法快路径（win32 折叠，无需命中文件系统）
        expect(bashCommandViolation(`Get-Content ${path.join(ws.toUpperCase(), 'a.txt')}`, opts)).toBeNull();
      }
      expect(bashCommandViolation('cat /etc/passwd', opts)).toMatch(/Unix 绝对路径/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('bash 命令扫描（heredoc 剥离 + 段级启发式）', () => {
  const roots = [WS_ROOT];
  const opts = { roots, cwd: WS_ROOT };

  it('根外绝对路径越界拦截；白名单内放行', () => {
    // 盘符形态仅在 win32 是绝对路径（posix 下是相对路径→按根内放行，语义
    // 等价物 = 根外 Unix 绝对路径）；白名单内形态两侧均放行
    if (IS_WIN) {
      expect(bashCommandViolation('Get-Content C:\\Windows\\win.ini', opts)).toMatch(/绝对路径/);
    } else {
      expect(bashCommandViolation('cat /ac-other/x.txt', opts)).toMatch(/Unix 绝对路径/);
      // cr-1354：URL 路径段豁免——前邻 token 含 scheme://（http://x 等）时，
      // 多段 /token 是 URL 尾巴（路由参数），不是文件路径访问
      // 完整 URL 本就不拦（前邻字母/数字非空白边界——规则 2 token 正则不中）
      expect(bashCommandViolation('curl http://localhost:3830/api/health', opts)).toBeNull();
      expect(bashCommandViolation("curl 'https://x.y/api/health'", opts)).toBeNull();
      expect(bashCommandViolation('curl http://localhost:3830 /api/health', opts)).toBeNull();
      expect(bashCommandViolation("curl 'http://x' /v1/tools/fetch", opts)).toBeNull();
      expect(bashCommandViolation('iwr http://x/ /api/health', opts)).toBeNull();
      // 首段撞 Unix 系统目录词不豁免（攻击形态：假 URL 前缀 + 系统路径）——
      // 单段与多段都拦（cat http://x /etc / cat http://x /etc/passwd）
      expect(bashCommandViolation('cat http://x /etc', opts)).toMatch(/Unix 绝对路径/);
      expect(bashCommandViolation('cat http://x /etc/passwd', opts)).toMatch(/Unix 绝对路径/);
      expect(bashCommandViolation('cat http://x /tmp/secret', opts)).toMatch(/Unix 绝对路径/);
      // 前邻非 URL 的裸多段 token 照拦（fail-closed 维持）
      expect(bashCommandViolation('node server.js /etc/passwd', opts)).toMatch(/Unix 绝对路径/);
    }
    expect(bashCommandViolation('cat C:/ws/root/a.txt', opts)).toBeNull();
    expect(bashCommandViolation(`cat ${WS_ROOT}/a.txt`, opts)).toBeNull();
  });

  it('URL scheme 不误判（https:// 里的 s://）', () => {
    expect(bashCommandViolation('curl https://example.com/api | head -5', opts)).toBeNull();
  });

  it('cr-1224/ISSUE-17：引号内 -e/-c 代码载荷剥离——JS 正则字面量/除号不判路径', () => {
    expect(bashCommandViolation('node -e "const s=process.stdin; if (/^>/.test(s) || /^-{3,}/.test(s)) return"', opts)).toBeNull();
    expect(bashCommandViolation("python -c 'import sys; x = len(sys.argv) / 2 if True else 0'", opts)).toBeNull();
    // 裸除号（空格分隔）不是路径形态
    expect(bashCommandViolation('node script.js / tmp-out 2>&1', opts)).toBeNull();
    // 载荷外的越界路径照拦（剥离不豁免命令段）
    expect(bashCommandViolation('node -e "1/2" && cat /etc/passwd', opts)).toMatch(/Unix 绝对路径/);
    // 引号外的 -e（PS 调用形态不匹配 → 原文受检，只可能多拦）
    expect(bashCommandViolation('cat /etc/passwd', opts)).toMatch(/Unix 绝对路径/);
  });

  it('cr-1257/ISSUE-31：引号内正则交替 | 不当分隔符切段——\\[ \\d \\w 转义段首不判路径', () => {
    // 复现现场：切段不感知引号，正则交替切出的段以 \ 开头，归一化后
    // 恰是「段首 Unix 绝对路径」假形态 → 带交替的 Select-String 全中招
    expect(bashCommandViolation("Select-String 'a|\[b\]'", opts)).toBeNull();
    expect(bashCommandViolation("sls 'a|\d+'", opts)).toBeNull();
    expect(bashCommandViolation("grep 'a|\\\\b'", opts)).toBeNull();
    // 引号内 | 前不带转义（b\[c\]）本就 PASS——回归防退化
    expect(bashCommandViolation("sls 'a|b\[c\]' f.txt", opts)).toBeNull();
    // 引号外 / 正常段首路径照拦——引号感知只影响切段，不影响路径判定
    expect(bashCommandViolation("Select-String 'a|\d+' f; cat /etc/passwd", opts)).toMatch(/Unix 绝对路径/);
    // 引号内空白前导的路径 token 照拦（如 -Path ' /etc/x'——现实风险形态）
    expect(bashCommandViolation("Select-String -Path ' /etc/x' 'a|\d+'", opts)).toMatch(/Unix 绝对路径/);
    // 真管道：闭引号后的 | 照切（引号感知不得放过命令拼接）
    expect(bashCommandViolation("echo 'a|\d+' | cat /etc/passwd", opts)).toMatch(/Unix 绝对路径/);
    // 未闭合引号原文不拆——多拦侧（fail-closed）
    expect(bashCommandViolation("Select-String 'a|cat /etc/passwd", opts)).toMatch(/Unix 绝对路径/);
    // cr-1258：引号包裹的越界路径照拦——规则 2 token 边界与规则 1/4 对齐，
    // 引号是 token 起点；token 在反斜杠归一化前的原文轨上取，正则转义形
    // （'\d+'）在原文层无 /，天然不中（不回退 cr-1257）。
    expect(bashCommandViolation("Get-Content '/etc/passwd'", opts)).toMatch(/Unix 绝对路径/);
    expect(bashCommandViolation('Get-Content "/etc/passwd"', opts)).toMatch(/Unix 绝对路径/);
    expect(bashCommandViolation("Select-String -Path '/ws/root/a' 'a|\\d+'", opts)).toBeNull();
    expect(bashCommandViolation("Select-String -Path '/etc/x' 'a|\\d+'", opts)).toMatch(/Unix 绝对路径/);
  });

  it('Unix 绝对路径拦截；白名单内放行', () => {
    expect(bashCommandViolation('cat /etc/passwd', opts)).toMatch(/Unix 绝对路径/);
  });

  it('Windows 开关参数豁免（2026-09-02 反馈：dir /b、date /t 被误判 Unix 绝对路径）；已知 Unix 目录不豁免', () => {
    // Windows 原生命令的开关：单段短 token，不是路径
    expect(bashCommandViolation('echo "bash 工具测试 OK" && dir /b', opts)).toBeNull();
    expect(bashCommandViolation('date /t', opts)).toBeNull();
    expect(bashCommandViolation('taskkill /PID 1234 /F', opts)).toBeNull();
    expect(bashCommandViolation('Get-ChildItem /Force', opts)).toBeNull();
    // 多段路径与已知 Unix 顶层目录仍拦截
    expect(bashCommandViolation('cat /etc/passwd', opts)).toMatch(/Unix 绝对路径/);
    expect(bashCommandViolation('cat /tmp/x', opts)).toMatch(/Unix 绝对路径/);
    expect(bashCommandViolation('ls /usr', opts)).toMatch(/Unix 绝对路径/);
    // 白名单内的真实 Unix 绝对路径照常放行
    expect(bashCommandViolation('cat C:/ws/root//a.txt', opts)).toBeNull();
  });

  it('cd 越界与 ../ 引用拦截', () => {
    expect(bashCommandViolation('cd .. && ls', opts)).toMatch(/cd 到/);
    expect(bashCommandViolation('cat ../outside.txt', opts)).toMatch(/\.\./);
    // git diff a..b 的 token 内 .. 不误判
    expect(bashCommandViolation('git diff HEAD..main', opts)).toBeNull();
  });

  it('拒绝消息点名越界路径（不泛化成「绝对路径都被拦」）', () => {
    // 用户实录（2026-09-05）：一条命令混两个绝对路径——根内一段 + 根外一段，
    // 整条被拦（fail-closed 正确），但消息必须点名越界的那条，让 Agent
    // 能只移除越界部分重试，而不是得出「绝对路径都被拦」
    if (IS_WIN) {
      const inRoot = 'Get-Content "C:\\ws\\root\\files\\a.md" -TotalCount 3';
      const outRoot = 'Get-ChildItem "C:\\ws\\other\\"';
      const v = bashCommandViolation(`${inRoot}; ${outRoot}`, opts);
      expect(v).toMatch(/允许范围外的绝对路径（C:\/ws\/other\/）/);
      expect(v).not.toContain('C:/ws/root');
      // 根内绝对路径单独执行放行（绝对形态本身 ≠ 被拦）
      expect(bashCommandViolation(inRoot, opts)).toBeNull();
    } else {
      const v = bashCommandViolation('cat /ac-other/x.txt', opts);
      expect(v).toMatch(/允许范围外的 Unix 绝对路径（\/ac-other\/x\.txt）/);
      expect(bashCommandViolation('cat /ac-test-ws/root/a.txt', opts)).toBeNull();
    }
  });

  it('heredoc 载荷剥离：载荷内正则/路径样例不误判；闭定界符后命令仍受检', () => {
    const ok = "cat > check.mjs <<'EOF'\nconst re = /const\\s+/g; // 正则字面量\nEOF\nnode check.mjs";
    expect(bashCommandViolation(ok, opts)).toBeNull();
    const bad = "cat > check.mjs <<'EOF'\ncode\nEOF\ncat /etc/passwd";
    expect(bashCommandViolation(bad, opts)).toMatch(/Unix 绝对路径/);
  });

  it('位移运算 a << b 不被当作 heredoc 剥离', () => {
    // `a << b ;` 后随命令——<< 后是 b 空格，构成 heredoc 开标记?
    // 规则要求 <<X 后随空白/重定向/EOL——`<< b` 满足，但闭定界符 `b` 须独占一行，
    // 匹配失败 → 保留原文 → 其后路径仍被扫描
    const cmd = 'echo $((1 << 4)); cat /etc/passwd';
    expect(bashCommandViolation(cmd, opts)).toMatch(/Unix 绝对路径/);
  });

  it('printf 八进制转义不误判为 Unix 绝对路径（2026-09-13 CI：Unix 彩色输出被整体误拦）', () => {
    // \033 归一成 /033 后恰好构成「空白后 / 开头」假路径 token——首字符数字
    // 不落 Windows 开关豁免 → 整条命令被拦。现行防线 = 规则 2 取原文轨
    // （cr-1258）：转义序列在原文层无 /，不构成路径 token——八进制剥离已随
    // cr-1703 删除（Windows 路径 \03 = 分隔符 + 数字开头目录名，见源码注释）。
    expect(bashCommandViolation('printf "begin\\033[31m× fail\\033[0m end\\n"', opts)).toBeNull();
    expect(bashCommandViolation("echo -e '\\033[32mOK\\033[0m done'", opts)).toBeNull();
    // 转义序列不豁免真路径拦截
    expect(bashCommandViolation('printf "x\\033[0m"; cat /etc/passwd', opts)).toMatch(/Unix 绝对路径/);
  });

  it('cr-1703：Windows「分隔符 + 数字开头目录」不被当八进制转义吃掉（\\03.lowcode / \\2024 / \\7-Zip）', ({ skip }) => {
    if (!IS_WIN) {
      skip('反斜杠分隔符仅 win32 是路径语义');
      return;
    }
    const digitDir = path.join(WS_ROOT, '03.lowcode');
    // 根内盘符路径：逐字参与判定，不再粘连成根外词形而误拦（用户实录：
    // \03 被吃 → 「允许范围外的绝对路径（…\root.lowcode\…）」）
    expect(bashCommandViolation(`Get-Content ${digitDir}\\a.md`, opts)).toBeNull();
    expect(bashCommandViolation(`Get-Content "${digitDir}\\7zip\\x.md"`, opts)).toBeNull();
    expect(bashCommandViolation(`Get-ChildItem ${WS_ROOT}\\2024-12\\summary`, opts)).toBeNull();
    expect(bashCommandViolation(`cd ${digitDir}; ls`, opts)).toBeNull();
    // 根外照拦，且报错点名真实路径（此前 \03 被吃 → 报错路径失真成 …\other.x\…）
    const v = bashCommandViolation('Get-Content D:\\other\\03.x\\a.md', opts);
    expect(v).toMatch(/允许范围外的绝对路径（D:\/other\/03\.x\/a\.md）/);
    expect(v).not.toContain('other.x');
    // 漏拦同步封死：剥离曾把 `..\04x` 粘成 `...x` 根内相对路径、
    // 把 `D:\7-Zip` 吃散成非盘符形态（两条根外路径都不受检）
    expect(bashCommandViolation('Get-Content ..\\04other\\secret.txt', opts)).toMatch(/相对路径引用/);
    expect(bashCommandViolation('Get-ChildItem D:\\7-Zip\\7z.exe', opts)).toMatch(/允许范围外的绝对路径（D:\/7-Zip\/7z\.exe）/);
  });

  it('stripHeredocPayloads：PS here-string 剥离', () => {
    const out = stripHeredocPayloads("@'\nconst re = /const\\s+/g;\n'@ | Set-Content f.ps1");
    expect(out).toContain('<heredoc-payload>');
    expect(out).toContain('| Set-Content f.ps1');
  });
});

describe('防自杀检测（hostKillViolation）——按进程名广谱杀宿主进程拦截', () => {
  it('事故原句（2026-09-15）：Stop-Process -Name node 清理测试进程连带杀宿主', () => {
    // 事故实录：Agent 验证 pnpm dev 后清理 demo 进程，按名杀光所有 node
    const v = hostKillViolation(
      'if (!$p.HasExited) { Stop-Process -Id $p.Id -Force; Stop-Process -Name node -Force -ErrorAction SilentlyContinue }',
    );
    expect(v).toMatch(/防自杀保护/);
    expect(v).toContain('Stop-Process -Name node');
    // 报错必须给出 PID 替代方案（可行动的出路）
    expect(v).toMatch(/Stop-Process -Id/);
  });

  it('PowerShell 各形态：-Name node / node.exe / 多目标 / kill 别名全拦', () => {
    expect(hostKillViolation('Stop-Process -Name node')).toMatch(/防自杀/);
    expect(hostKillViolation('Stop-Process -Name "node.exe" -Force')).toMatch(/防自杀/);
    expect(hostKillViolation('Stop-Process -Name node,pnpm -Force')).toMatch(/防自杀/);
    expect(hostKillViolation('Get-Process node -ErrorAction SilentlyContinue | Stop-Process -Name node')).toMatch(/防自杀/);
    expect(hostKillViolation('kill -name pnpm')).toMatch(/防自杀/);
    expect(hostKillViolation('Stop-Process -Name node*')).toMatch(/防自杀/);
  });

  it('taskkill /IM 与 Unix pkill/killall 形态拦截', () => {
    expect(hostKillViolation('taskkill /F /IM node.exe')).toMatch(/防自杀/);
    expect(hostKillViolation('taskkill /IM node* /T')).toMatch(/防自杀/);
    expect(hostKillViolation('pkill -9 node')).toMatch(/防自杀/);
    expect(hostKillViolation('pkill node')).toMatch(/防自杀/);
    expect(hostKillViolation('killall node')).toMatch(/防自杀/);
    expect(hostKillViolation('pkill -f "agentchat.*boot"')).toMatch(/防自杀/);
  });

  it('PID 精确点名放行（合法清理形态——引导 Agent 走这条路）', () => {
    expect(hostKillViolation('Stop-Process -Id 35648,38708 -Force')).toBeNull();
    expect(hostKillViolation('taskkill /PID 1234 /F')).toBeNull();
    expect(hostKillViolation('kill -9 12345')).toBeNull();
    expect(hostKillViolation('Get-Process node | Where-Object { $_.Id -ne 15660 } | Stop-Process -Id $_.Id')).toBeNull();
    // 管道直传 Stop-Process（无 -Name，对象沿管道带 PID）
    expect(hostKillViolation('Get-Process msedge | Stop-Process -Force')).toBeNull();
  });

  it('杀其他进程名放行（Playwright 清理浏览器等正当操作）', () => {
    expect(hostKillViolation('Stop-Process -Name msedge -Force')).toBeNull();
    expect(hostKillViolation('taskkill /IM chromedriver.exe /F')).toBeNull();
    expect(hostKillViolation('pkill -f playwright')).toBeNull();
    expect(hostKillViolation('Get-Process node')).toBeNull(); // 只看不杀
    expect(hostKillViolation('Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne 15660 }')).toBeNull();
  });

  it('大小写与无关命令不受影响', () => {
    expect(hostKillViolation('STOP-PROCESS -NAME NODE')).toMatch(/防自杀/);
    expect(hostKillViolation('echo "node server running" && ls')).toBeNull();
    expect(hostKillViolation('node server.js &')).toBeNull(); // 启动不是杀
    expect(hostKillViolation('npm run dev')).toBeNull();
  });
});

describe('输出脱敏', () => {
  it('精确值替换（过短跳过）+ sk- 模式 + 赋值模式保留前缀（不吞尾引号）', () => {
    const redact = makeSecretRedactor(['supersecretvalue123']);
    expect(redact('key is supersecretvalue123 here')).toBe('key is *** here');
    expect(redact('sk-abcdefghij0123456789abcdefghij')).toBe('***');
    expect(redact('api_key = "abcdef0123456789abcdef"')).toBe('api_key =***"'); // 值掩码，尾引号保留
    expect(redact('token: Zm9vYmFyMTIzNDU2Nzg5')).toBe('token:***');
    expect(redact('short abc')).toBe('short abc'); // 无命中
  });

  it('redactSecretValue：递归对象/数组脱敏；非字符串原样', () => {
    const redact = makeSecretRedactor(['hunter2hunter2']);
    const v = redactSecretValue(
      { items: ['has hunter2hunter2 inside'], nested: { key: 'sk-abcdefghij0123456789abc' }, n: 42 },
      redact,
    );
    expect(v).toMatchObject({ items: ['has *** inside'], nested: { key: '***' }, n: 42 });
    expect(redactSecretValue(7, redact)).toBe(7);
  });
});

describe('isPlainRelativePath（cr-1078 risk 自评判定）', () => {
  it('朴素相对路径 → true', () => {
    expect(isPlainRelativePath('a.txt')).toBe(true);
    expect(isPlainRelativePath('src/index.ts')).toBe(true);
    expect(isPlainRelativePath('src\\index.ts')).toBe(true);
  });
  it('绝对/盘符/.. 段/空 → false', () => {
    expect(isPlainRelativePath('C:/Windows/system32')).toBe(false);
    expect(isPlainRelativePath('/etc/passwd')).toBe(false);
    expect(isPlainRelativePath('../outside.txt')).toBe(false);
    expect(isPlainRelativePath('a/../b.txt')).toBe(false);
    expect(isPlainRelativePath('')).toBe(false);
  });
});

describe('isLowRiskCommand（cr-1078 risk 自评——A+测试构建档裁决）', () => {
  it('纯查看/只读 git/管道读/测试构建 → true', () => {
    expect(isLowRiskCommand('ls')).toBe(true);
    expect(isLowRiskCommand('Get-Content package.json')).toBe(true);
    expect(isLowRiskCommand('Get-ChildItem | Sort-Object Name | Select-Object -First 10')).toBe(true);
    expect(isLowRiskCommand('git status')).toBe(true);
    expect(isLowRiskCommand('git diff HEAD~1')).toBe(true);
    expect(isLowRiskCommand('git status && git diff')).toBe(true);
    expect(isLowRiskCommand('pnpm test')).toBe(true);
    expect(isLowRiskCommand('pnpm run typecheck')).toBe(true);
    expect(isLowRiskCommand('pnpm --filter ac-math run build')).toBe(true);
    expect(isLowRiskCommand('npm test -- foo')).toBe(true);
    expect(isLowRiskCommand('npx eslint src/index.ts')).toBe(true);
    expect(isLowRiskCommand('npx vitest run packages/ac-math')).toBe(true);
  });
  it('写动词/未知动词/重定向/替换/脚本块/解释器 → false（fail-closed）', () => {
    expect(isLowRiskCommand('npm run dev')).toBe(false);
    expect(isLowRiskCommand('pnpm install')).toBe(false);
    expect(isLowRiskCommand('node script.js')).toBe(false);
    expect(isLowRiskCommand('git push')).toBe(false);
    expect(isLowRiskCommand('Get-Content a > b')).toBe(false);
    expect(isLowRiskCommand('echo $HOME')).toBe(false);
    expect(isLowRiskCommand('echo $(whoami)')).toBe(false);
    expect(isLowRiskCommand('Where-Object { rm x }')).toBe(false);
    expect(isLowRiskCommand('rm -rf x')).toBe(false);
    expect(isLowRiskCommand('Set-Content a b')).toBe(false);
    expect(isLowRiskCommand('npx vitest packages/x')).toBe(false);
    expect(isLowRiskCommand('whoami && rm x')).toBe(false);
    expect(isLowRiskCommand('')).toBe(false);
  });
  it('heredoc 出现即不收（写关联形态）', () => {
    expect(isLowRiskCommand('echo @\'\npayload > x\n\'@')).toBe(false);
  });
  // cr-1496 只读动词补全（M-3）：纯查看 PS cmdlet——此前不在表内，无人
  // 会话连「查看」都被拒（排障只剩 read/glob/grep，拿不到存在性/元数据）
  it('cr-1496 补全的纯查看 cmdlet → true；带管道组合照常分段判定', () => {
    expect(isLowRiskCommand('Get-Item sandbox/probe.txt')).toBe(true);
    expect(isLowRiskCommand('Test-Path .git')).toBe(true);
    expect(isLowRiskCommand('Get-Item . | Measure-Object')).toBe(true);
    expect(isLowRiskCommand('Resolve-Path ./sandbox')).toBe(true);
    expect(isLowRiskCommand('Get-FileHash package.json')).toBe(true);
    expect(isLowRiskCommand('Get-Date')).toBe(true);
    expect(isLowRiskCommand('Test-Path .git; Get-Date')).toBe(true);
    // 组合里混入写动词 → 整条 fail-closed（分段 every 语义不变）
    expect(isLowRiskCommand('Test-Path .git; Remove-Item x')).toBe(false);
    // 表达式形态（子表达式/属性访问）非纯 cmdlet 首词 → 仍 ask（从严）
    expect(isLowRiskCommand('(Get-Item .).FullName')).toBe(false);
  });
});
