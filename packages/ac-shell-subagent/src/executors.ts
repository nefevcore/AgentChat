// ============================================================
// executors.ts —— 执行者角色注册表（cr-1968 2026-12-23）
//
// 角色模板住 Agent 私有文件区 files/<agentId>/executors/<name>.md（正文可被
// Agent read 回看；沙箱白名单天然覆盖）。解析 / 校验 / 序列化 / 扫描收敛在
// 纯库 ac-executor-core，本模块只做 IO 编排：目录扫描的指纹缓存 + 原子写 +
// per-agent×会话目录锚（before-run 注入判重——ac-skill cr-1249 同构）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  EXECUTORS_DIR,
  discoverExecutors,
  executorFileName,
  hash16,
  isExecutorName,
  serializeExecutor,
  validateExecutor,
  type ExecutorDiscovery,
  type ExecutorManifest,
} from 'ac-executor-core';

/** workspace 服务最小结构面（agentWorkdir 唯一事实源） */
interface WorkdirSource {
  agentWorkdir(agentId: string): string;
}

export class ExecutorRegistry {
  private dataRoot: string;
  private agentId: string;
  private workspaceOf: () => WorkdirSource | undefined;
  /** 扫描缓存：键 = 目录条目签名（<kebab>.md 的 name:size:mtimeMs 序列）。目录 mtime 不反映就地
   *  改写，签名按文件 stat——任一文件增删改即失配重扫；锚等非 .md 文件不进签名 */
  private cache: { signature: string; found: ExecutorDiscovery } | undefined;

  constructor(dataRoot: string, agentId: string, workspaceOf: () => WorkdirSource | undefined) {
    this.dataRoot = dataRoot;
    this.agentId = agentId;
    this.workspaceOf = workspaceOf;
  }

  /** 角色目录：workspace.agentWorkdir 唯一事实源；未装 workspace 行回落 <数据根>/files/<agentId>/（ac-skill 同口径） */
  dir(): string {
    const ws = this.workspaceOf();
    const root = ws !== undefined ? ws.agentWorkdir(this.agentId) : path.join(this.dataRoot, 'files', this.agentId);
    return path.join(root, EXECUTORS_DIR);
  }

  list(): ExecutorDiscovery {
    const dir = this.dir();
    const signature = statSignatureOf(dir);
    if (this.cache !== undefined && this.cache.signature === signature) return this.cache.found;
    const found = discoverExecutors(dir);
    this.cache = { signature, found };
    return found;
  }

  read(name: string): ExecutorManifest | undefined {
    return this.list().executors.find((e) => e.name === name);
  }

  /** 同名直接覆盖（cr-1968 用户裁决：Agent 自生长，清单在场时覆盖是其自主行为）；tmp + rename 原子落盘 */
  define(args: Record<string, unknown>): { ok: true; path: string; overwritten: boolean; manifest: ExecutorManifest } | { ok: false; error: string } {
    // 工具参数原形直入纯库校验（name / description / system / tools? / model?——多余键忽略）
    const v = validateExecutor(args);
    if (!v.ok) return v;
    const dir = this.dir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, executorFileName(v.manifest.name));
    const overwritten = fs.existsSync(file);
    fs.writeFileSync(file + '.tmp', serializeExecutor(v.manifest), 'utf-8');
    fs.renameSync(file + '.tmp', file);
    this.cache = undefined;
    return { ok: true, path: file, overwritten, manifest: { ...v.manifest, bodyHash: hash16(v.manifest.system) } };
  }

  /** 删文件（在飞任务不受影响——spawn 时角色已求值进快照）；false = 本就不存在 / 名非法 */
  forget(name: string): boolean {
    if (!isExecutorName(name)) return false;
    this.cache = undefined;
    try {
      fs.unlinkSync(path.join(this.dir(), executorFileName(name)));
      return true;
    } catch {
      return false;
    }
  }

  /** 目录锚文件（executors/.anchors.json——点文件不进角色扫描）：conversationId → 上次注入的目录指纹 */
  private anchorFile(): string {
    return path.join(this.dir(), '.anchors.json');
  }

  /** 锚读（缺席 / 坏文件 → undefined = 视为变化） */
  readAnchor(conversationId: string): string | undefined {
    try {
      const v = (JSON.parse(fs.readFileSync(this.anchorFile(), 'utf-8')) as Record<string, unknown>)[conversationId];
      return typeof v === 'string' ? v : undefined;
    } catch {
      return undefined;
    }
  }

  /** 锚写（tmp + rename；fail-soft——写失败下次重注同目录一次，幂等收敛） */
  writeAnchor(conversationId: string, fingerprint: string): void {
    const file = this.anchorFile();
    let anchors: Record<string, string> = {};
    try {
      anchors = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, string>;
    } catch { /* 缺席 / 坏文件 → 重建 */ }
    anchors[conversationId] = fingerprint;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(anchors), 'utf-8');
      fs.renameSync(file + '.tmp', file);
    } catch { /* fail-soft */ }
  }
}

/** 目录签名：<kebab>.md 条目的 name:size:mtimeMs 序列（目录缺席 = 空串） */
function statSignatureOf(dir: string): string {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return '';
  }
  const parts: string[] = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md') || e.name.startsWith('.')) continue;
    try {
      const st = fs.statSync(path.join(dir, e.name));
      parts.push(e.name + ':' + st.size + ':' + st.mtimeMs);
    } catch { /* 扫描期删除竞争：跳过 */ }
  }
  return parts.sort().join('\n');
}
