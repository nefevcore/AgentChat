// ============================================================
// ac-shell-tools/tests/support/bg-job-holder.mjs —— 集成测试支撑（cr-1977）
//
// 模拟「上一世壳」：装配最小行集（tools / llm / loop / jobs[持久面] /
// shell-tools），起一条后台命令后 process.exit(0)——走 executor 的
// process.on('exit') 钩子路径（killChildrenOnExit）。
//   · stdout 首行 JSON：{ jobId, pid, logFile, kind: 'background' | 'handoff' }
//   · 模式：argv[3] = 'handoff' 时改走前台超时 handoff 路径（timeout 800 →
//     自动转后台 job，管道支撑——退出钩子仍杀，rehydrate 报退出码未知）
// 仅测试支撑，不入装载面（browser-holder.mjs 同款形态）。
// ============================================================
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as jobsRow from 'ac-jobs';
import * as shellRow from 'ac-shell-tools';

const home = process.env.HOLDER_HOME;
const command = process.argv[2];
const mode = process.argv[3] ?? 'background';
if (!home || !command) throw new Error('usage: HOLDER_HOME=<dir> bg-job-holder.mjs <command> [handoff]');

const ctx = new Context();
for (const [plugin, config] of [
  [toolsRow, undefined],
  [llmRow, undefined],
  [loopRow, undefined],
  [jobsRow, { persist: jobsRow.fileJobPersist(path.join(home, 'agents', 'holder', 'jobs')) }],
  [shellRow, { workdir: home, logDir: path.join(home, 'rt-tmp') }],
]) {
  await (config === undefined ? ctx.plugin(plugin) : ctx.plugin(plugin, config));
}
const tool = process.platform === 'win32' ? 'pwsh' : 'bash';
const r = await ctx.tools.execute({
  name: tool,
  args: mode === 'handoff' ? { command, timeout: 800 } : { command, background: true, description: 'holder bg' },
  agentId: 'holder',
  conversationId: 'holder~user',
});
const line = JSON.stringify({ jobId: r.output.job_id, pid: r.output.pid, logFile: r.output.log_file, kind: mode });
// Windows 管道异步：等写回调再退，首行不被 process.exit 截断
process.stdout.write(line + '\n', () => process.exit(0));
