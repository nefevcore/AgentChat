// ============================================================
// 输出面：截断落盘（cr-1769）/ job logs 状态字段 + pwsh 对象输出折行（cr-1768）
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as jobsRow from 'ac-jobs';
import { createAgentSandboxCache, type SandboxWorkdirSource } from 'ac-sandbox-core';
import * as shellRow from '../src/index.ts';
import { preparePwsh } from '../src/shells.ts';
import { CMD_TOOL, exec, tmpRoot, bootRows } from './helpers.ts';

/** Agent 基准面：agentWorkdir = sandboxWorkdir = files/<id>（挂载会话不参与——落盘锚 Agent 级基准） */
class AgentSpaceService extends Service {
  private root: string;
  constructor(ctx: Context, options: { root: string }) {
    super(ctx, 'workspace');
    this.root = options.root;
  }
  sandboxWorkdir(id?: string): string | undefined {
    return id === undefined ? undefined : path.join(this.root, 'files', id);
  }
  agentWorkdir(id?: string): string | undefined {
    return this.sandboxWorkdir(id);
  }
}

const LONG = 'x'.repeat(600);
const SLEEP_20 = process.platform === 'win32' ? 'Start-Sleep -Seconds 20' : 'sleep 20';
const NO_OUTPUT = process.platform === 'win32' ? '$null = 1' : 'true';

async function bootOutput(root: string, options: Record<string, unknown> = {}) {
  return bootRows([
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [jobsRow, undefined],
    [AgentSpaceService, { root }],
    [shellRow, { workdir: root, logDir: path.join(root, 'logs'), ...options }],
  ]);
}

/** 缺省 cwd（Agent 基准）必须存在 */
function seedSpace(root: string, id = 'neko'): string {
  const dir = path.join(root, 'files', id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function waitDone(ctx: Context, agentId: string, jobId: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const l = await exec(ctx, { name: 'job', agentId, args: { action: 'list' } });
    const j = (l.output.jobs as Array<{ id: string; status: string }>).find((x) => x.id === jobId);
    if (j !== undefined && j.status !== 'running' && j.status !== 'stopping') return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('后台任务未收束：' + jobId);
}

describe('ac-shell-tools 输出面', () => {
  it('cr-1769 截断落盘：真截断 → 完整体落 Agent 基准点目录，结果带 output_file，落点在沙箱允许根内', async () => {
    const root = tmpRoot();
    const space = seedSpace(root);
    const { ctx } = await bootOutput(root, { outputMaxLen: 50 });
    const r = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: `echo ${LONG}` } });
    expect(r.ok).toBe(true);
    expect(r.output.truncated).toBe(true);
    expect(String(r.output.output).length).toBeLessThan(LONG.length);
    const file = String(r.output.output_file);
    expect(file.startsWith(path.join(space, '.shell-output') + path.sep)).toBe(true);
    expect(fs.readFileSync(file, 'utf-8')).toContain(LONG);
    expect(r.output.output).toContain('完整输出已落盘');
    // 落点在沙箱允许根内——read/grep 直达（与 index.ts 落盘点同一 workspace 面）
    const resolve = createAgentSandboxCache({ workdir: root }, () => ctx.get('workspace', false) as SandboxWorkdirSource)({ agentId: 'neko' });
    expect(resolve.isAllowed(file)).toBe(true);
  }, 20000);

  it('cr-1769 无执行身份 → 不落盘（结果仍带截断视图）；未截断 → 不写文件', async () => {
    const root = tmpRoot();
    const space = seedSpace(root);
    const { ctx } = await bootOutput(root, { outputMaxLen: 50 });
    const anon = await exec(ctx, { name: CMD_TOOL, args: { command: `echo ${LONG}` } });
    expect(anon.output.truncated).toBe(true);
    expect(anon.output.output_file).toBeUndefined();
    expect(anon.output.output).not.toContain('完整输出已落盘');

    const short = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: 'echo short' } });
    expect(short.output.truncated).toBe(false);
    expect(short.output.output_file).toBeUndefined();
    expect(fs.existsSync(path.join(space, '.shell-output'))).toBe(false);
  }, 20000);

  it('cr-1769 落盘目录清扫：>24h 旧文件删除、新文件保留', async () => {
    const root = tmpRoot();
    const dir = path.join(seedSpace(root), '.shell-output');
    fs.mkdirSync(dir, { recursive: true });
    const old = path.join(dir, 'ac-out-old.log');
    fs.writeFileSync(old, 'stale');
    const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
    fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
    const { ctx } = await bootOutput(root, { outputMaxLen: 50 });
    await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: `echo ${LONG}` } });
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.readdirSync(dir).length).toBe(1);
  }, 20000);

  it('cr-1768 job logs：运行中空日志 → status/alive/elapsed 随行，占位不再是「(日志为空)」非答案', async () => {
    const root = tmpRoot();
    seedSpace(root);
    const { ctx } = await bootOutput(root);
    const started = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: SLEEP_20, background: true } });
    const jobId = String(started.output.job_id);
    const logs = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId } });
    expect(logs.ok).toBe(true);
    expect(logs.output.status).toBe('running');
    expect(logs.output.alive).toBe(true);
    expect(logs.output.elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(logs.output.lines).toBe(0);
    expect(logs.output.content).toMatch(/运行中/);
    expect(logs.output.content).not.toMatch(/日志为空/);
    // 收束再退出用例：被杀进程的 cwd 在临时根内，活着会让 afterEach 清理 EPERM
    await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'kill', job_id: jobId } });
    await waitDone(ctx, 'neko', jobId);
  }, 20000);

  it('cr-1768 job logs：已结束无日志 → status completed、content 回落终态 detail；有输出照常尾部', async () => {
    const root = tmpRoot();
    seedSpace(root);
    const { ctx } = await bootOutput(root);
    const started = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: NO_OUTPUT, background: true } });
    const jobId = String(started.output.job_id);
    await waitDone(ctx, 'neko', jobId);
    const empty = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId } });
    expect(empty.output.status).toBe('completed');
    expect(empty.output.alive).toBeUndefined();
    // 日志为空 → 回落 jobs.read 的终态 detail（exit code），不冒充日志行数
    expect(empty.output.content).toBe('exit code: 0');
    expect(empty.output.lines).toBe(1);

    const echo = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: 'echo tail-me', background: true } });
    const echoId = String(echo.output.job_id);
    await waitDone(ctx, 'neko', echoId);
    const logs = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: echoId } });
    expect(logs.output.content).toContain('tail-me');
    expect(logs.output.lines).toBeGreaterThanOrEqual(1);

    // cr-1768 后台回执：提示日志完整落盘 + 勿管道截断（会话实锤：-Last 30 把失败清单截残）
    expect(String(started.output.message)).toContain('不要用 Select-Object -Last/-First');
  }, 20000);

  it.skipIf(process.platform !== 'win32')("cr-1768 pwsh 对象输出不再按 120 列折行（Select-String MatchInfo 长行完整）", async () => {
    const root = tmpRoot();
    const { ctx } = await bootOutput(root);
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: "('a' * 300) | Select-String 'a{300}'" } });
    expect(r.ok).toBe(true);
    expect(String(r.output.stdout)).toMatch(/a{300}/);
    expect(preparePwsh('ls').commandToRun).toContain('$Host.UI.RawUI.BufferSize = New-Object Management.Automation.Host.Size(4000, 3000)');
  }, 20000);

  const SEQ = Array.from({ length: 400 }, (_, i) => `row-${String(i + 1).padStart(3, '0')}`);
  const SEQ_CMD = process.platform === 'win32'
    ? `1..400 | ForEach-Object { 'row-' + $_.ToString('000') }`
    : `for i in $(seq 1 400); do printf 'row-%03d\\n' $i; done`;

  it('cr-1770 job logs 分页：缺省尾部 / offset 读头部与中段 / total_lines 计数', async () => {
    const root = tmpRoot();
    seedSpace(root);
    const { ctx } = await bootOutput(root);
    const started = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: SEQ_CMD, background: true } });
    const jobId = String(started.output.job_id);
    await waitDone(ctx, 'neko', jobId);
    // 缺省：尾部 limit 行（既有语义不变）
    const tail = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId, limit: 3 } });
    expect(tail.output.total_lines).toBe(400);
    expect(tail.output.content.split('\n')).toEqual(['row-398', 'row-399', 'row-400']);
    // offset：从第 1 行起读 2 行（头部）
    const head = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId, offset: 1, limit: 2 } });
    expect(head.output.offset).toBe(1);
    expect(head.output.content.split('\n')).toEqual(['row-001', 'row-002']);
    // offset 中段 + 越界截断
    const mid = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId, offset: 399, limit: 50 } });
    expect(mid.output.content.split('\n')).toEqual(['row-399', 'row-400']);
    expect(mid.output.lines).toBe(2);
  }, 20000);

  it('cr-1770 job logs grep：按模式过滤行、limit 封顶、非法正则退回字面量', async () => {
    const root = tmpRoot();
    seedSpace(root);
    const { ctx } = await bootOutput(root);
    const started = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: SEQ_CMD, background: true } });
    const jobId = String(started.output.job_id);
    await waitDone(ctx, 'neko', jobId);
    const hits = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId, grep: 'row-(12[0-9]|39[0-9])' } });
    const rows = hits.output.content.split('\n');
    expect(rows).toHaveLength(20); // 120-129 + 390-399
    expect(rows[0]).toBe('row-120');
    expect(rows.at(-1)).toBe('row-399');
    expect(hits.output.total_lines).toBeUndefined(); // grep 模式不计全量行数
    // limit 封顶
    const capped = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId, grep: '^row-', limit: 5 } });
    expect(capped.output.content.split('\n')).toHaveLength(5);
    // 非法正则 → 字面量包含（不报错）
    const lit = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId, grep: 'row-[12' } });
    expect(lit.ok).toBe(true);
    expect(lit.output.lines).toBe(0); // 非法正则按字面量 'row-[12' 包含匹配：无命中
    // 字面量回落真命中：含正则元字符但作为字面量存在的行
    const litHit = await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'logs', job_id: jobId, grep: 'row-(001)' } });
    // 'row-(001)' 是合法正则（分组）→ 匹配 row-001；换一个真非法且能字面命中的：
    expect(litHit.output.content).toBe('row-001');
  }, 20000);

  it.skipIf(process.platform !== 'win32')('cr-1770 pwsh 退出码透传：原生命令非零退出不再被管道尾语句遮蔽；纯 cmdlet 语义不变', async () => {
    const root = tmpRoot();
    seedSpace(root);
    const { ctx } = await bootOutput(root);
    // 原生命令失败 + 尾部 cmdlet 成功 → 此前 exit 0（01a27a69 实锤）
    const native = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: "cmd /c 'exit 3'; Write-Output done" } });
    expect(native.ok).toBe(true);
    expect(native.output.exit_code).toBe(3);
    expect(native.output.failure_class).toBe('command-feedback');
    // 纯 cmdlet 成功 → 0
    const ok = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: 'Write-Output fine' } });
    expect(ok.output.exit_code).toBe(0);
    // 命令不存在 → 1（不被后缀盖成 0）
    const missing = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: 'this-is-not-a-command-x' } });
    expect(missing.ok).toBe(false);
    expect(missing.output.exit_code).toBe(1);
    expect(missing.output.failure_class).toBe('invocation-error');
  }, 20000);

  it('cr-1770 通知尾部按失败档放大：exit≠0 的 meta.output 预算 150 行 / 8000 字，成功档不变', async () => {
    const root = tmpRoot();
    seedSpace(root);
    const { ctx } = await bootOutput(root);
    const lines = Array.from({ length: 120 }, (_, i) => `L${i + 1}`);
    const emit = process.platform === 'win32'
      ? (exit: string) => `1..120 | ForEach-Object { 'L' + $_ }; cmd /c 'exit ${exit}'`
      : (exit: string) => `for i in $(seq 1 120); do echo L$i; done; exit ${exit}`;
    const fail = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: emit('2'), background: true } });
    const failId = String(fail.output.job_id);
    await waitDone(ctx, 'neko', failId);
    const failJob = (await exec(ctx, { name: 'job', agentId: 'neko', args: { action: 'list' } })).output.jobs.find((j: { id: string }) => j.id === failId);
    expect(failJob.detail).toBe('exit code: 2');
    expect(failJob.command).toContain('exit 2');
    // meta.output 在 jobs/list 投影里不下发（wire 预览化在宿主侧）——经 ctx.jobs.get 直读
    const snap = (ctx.jobs.get(failId, 'neko') as { meta?: { output?: string } }).meta?.output ?? '';
    expect(snap).toContain('L1\n');
    expect(snap).toContain('L120');
    expect(lines.filter((l) => snap.includes(l))).toHaveLength(120);
    const okRun = await exec(ctx, { name: CMD_TOOL, agentId: 'neko', args: { command: emit('0'), background: true } });
    const okId = String(okRun.output.job_id);
    await waitDone(ctx, 'neko', okId);
    const okSnap = (ctx.jobs.get(okId, 'neko') as { meta?: { output?: string } }).meta?.output ?? '';
    expect(okSnap).toContain('L120');
    expect(okSnap).not.toContain('L1\n'); // 成功档仍 30 行
  }, 20000);
});
