// ============================================================
// gen-tool-catalog.mjs —— 工具/事件目录快照生成器
//
// 形态：真装配 dump（非源码扫描——sap-adt 等 description 内嵌运行时值，
//   字面量提取拿不到完整定义）。以 row-catalog.json 的行声明为寻址单源，
//   临时数据根 bootShell 点名全部工具行（行集闭包自动补依赖），等注册面
//   稳定后 dump → apps/catalog/tool-catalog.json。数据 = 注册代码的
//   单源派生物（零人工维护）；时效守门 = apps/shell/tests/
//   tool-catalog.integration.test.ts：经 --out 重生成到临时目录与入库快照
//   对拍（除 generatedAt 外须一致——漂移即红，提示重跑本脚本；cr-2138）。
//
// 用法：node scripts/gen-tool-catalog.mjs [--out <path>]
//   --out：产物改写到指定路径（守门测试用；缺省写 apps/catalog 快照）
//
// 产物三段：
//   · tools      —— ctx.tools.listWithOwner()（tools/list 静态底座）
//   · events     —— _hooks 注册面投影（events/listeners 快照底座；过滤
//                   internal/*——治理面词汇）
//   · eventDescs —— 各行包顶层 export const extension 的 listeners 声明
//                   （events/descriptions 静态目录——按行 path 动态 import）
// ============================================================
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = path.resolve(import.meta.dirname, '..');
const CATALOG = path.join(REPO, 'apps', 'catalog', 'row-catalog.json');
const OUT_IDX = process.argv.indexOf('--out');
if (OUT_IDX !== -1 && process.argv[OUT_IDX + 1] === undefined) throw new Error('--out 须带产物路径');
const OUT = OUT_IDX === -1
  ? path.join(REPO, 'apps', 'catalog', 'tool-catalog.json')
  : path.resolve(process.argv[OUT_IDX + 1]);

// 数据根隔离红线：生成器进程必须独立临时目录（不触真实数据根）
const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-catalog-'));

const { bootShell } = await import('../apps/shell/boot.ts');

const catalog = JSON.parse(fs.readFileSync(CATALOG, 'utf-8'));
// 行词汇无 tools 声明可作寻址——全行点名（skeleton ∪ capability；requires
// 完备性由菜单合成保证，依赖随行）
const toolRowIds = catalog.rows
  .filter((r) => r.tree === 'shell')
  .map((r) => r.id);
/** 单个工具注册面投影（原生 boot 与平台补齐趟共用单源） */
function projectTool(t) {
  return {
    name: t.name,
    description: t.description ?? '',
    parameters: t.parameters ?? {},
    // authored 摘要：静态估算面与真 run 同派生口径需要它
    ...(typeof t.summary === 'string' && t.summary !== '' ? { summary: t.summary } : {}),
    owner: t.owner,
    ...(t.requiredTags ? { requiredTags: t.requiredTags } : {}),
    ...(t.needPermission ? { needPermission: true } : {}),
    ...(t.discover !== undefined ? { discover: false } : {}),
    // 模式入口标记：静态估算面按它合成扩展档入口集
    ...(typeof t.modeEntry === 'string' && t.modeEntry !== '' ? { modeEntry: t.modeEntry } : {}),
    ...(t.requiresInteraction ? { requiresInteraction: true } : {}),
  };
}

/**
 * 平台分支工具定义（快照须跨宿主平台一致）：
 *   · ac-shell-tools：pwsh / bash 按 process.platform 二选一，描述文案也随平台分叉；
 *   · ac-computer-use：ui_* 动作族仅 win32 注册。
 * 缺席侧不能从在场侧克隆（会把描述与缺项一起带偏）——按各目标平台做一次
 * 最小真装配各取定义（真注册代码单源，非手抄）。
 */
async function collectPlatformGatedTools() {
  const { Context } = await import('@agentchat/cordis');
  const toolsRow = await import('../packages/ac-tools/src/index.ts');
  const llmRow = await import('../packages/ac-llm/src/index.ts');
  const loopRow = await import('../packages/ac-agent-loop/src/index.ts');
  const jobsRow = await import('../packages/ac-jobs/src/index.ts');
  const shellRow = await import('../packages/ac-shell-tools/src/index.ts');
  const computerRow = await import('../packages/ac-computer-use/src/index.ts');
  const base = [[toolsRow, undefined], [llmRow, undefined], [loopRow, undefined], [jobsRow, undefined]];
  const collect = async (platform, row, options, owner) => {
    const prev = process.platform;
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    const ctx = new Context();
    const fibers = [];
    try {
      for (const [p, c] of [...base, [row, options]]) {
        const fiber = c === undefined ? ctx.plugin(p) : ctx.plugin(p, c);
        await fiber;
        fibers.push(fiber);
      }
      return ctx.get('tools').listWithOwner().filter((t) => t.owner === owner).map(projectTool);
    } finally {
      for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
      Object.defineProperty(process, 'platform', { value: prev, configurable: true });
    }
  };
  const out = new Map();
  for (const [platform, row, options, owner] of [
    ['win32', shellRow, undefined, 'ac-shell-tools'],
    ['linux', shellRow, undefined, 'ac-shell-tools'],
    ['win32', computerRow, { platform: 'win32' }, 'ac-computer-use'],
  ]) {
    for (const t of await collect(platform, row, options, owner)) out.set(t.name, t);
  }
  return [...out.values()];
}

const agentId = '__tool_catalog_gen__';
const agentDir = path.join(DATA_ROOT, 'agents', agentId);
fs.mkdirSync(agentDir, { recursive: true });
fs.writeFileSync(path.join(agentDir, 'config.json'), JSON.stringify({
  id: agentId,
  model: 'mock',
  mockProvider: true,
  rows: toolRowIds,
}), 'utf-8');

const boot = await bootShell(
  { dataRoot: DATA_ROOT, agentId, catalogFile: CATALOG, mockProvider: true },
  { emit: () => {} },
);
try {
  const tools = boot.ctx.get('tools');
  // 收敛判据 = 注册面稳定（连续 3 轮同形）∧ 最短窗口（sap-adt apply 尾部
  // 异步 init 晚于行 ACTIVE——无声明全集可对账，改为稳定性 + 有界等待）
  const deadline = Date.now() + 45_000;
  const minWait = Date.now() + 5_000;
  const project = (list) => JSON.stringify(list.map((t) => t.name).sort());
  let entries = [];
  let stable = 0;
  let lastSig = '';
  while (Date.now() < deadline) {
    entries = tools.listWithOwner().map(projectTool);
    const sig = project(entries);
    stable = sig === lastSig ? stable + 1 : 0;
    lastSig = sig;
    if (stable >= 3 && Date.now() >= minWait) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  // 平台分支工具按目标平台真装配补齐/覆盖（跨宿主同快照）
  const canonicalPlatform = await collectPlatformGatedTools();
  const canonicalByName = new Map(canonicalPlatform.map((t) => [t.name, t]));
  for (const [name, tool] of canonicalByName) {
    const i = entries.findIndex((e) => e.name === name);
    if (i >= 0) entries[i] = tool;
    else entries.push(tool);
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  // 行 → 工具展开投影同样规范化（平台专属行取两平台并集，排序定值）
  const rowTools = { ...boot.rowTools };
  for (const owner of ['ac-shell-tools', 'ac-computer-use']) {
    const rowId = owner === 'ac-shell-tools' ? 'shell-tools' : 'computer';
    rowTools[rowId] = canonicalPlatform
      .filter((t) => t.owner === owner)
      .map((t) => t.name)
      .sort();
  }

  // ---- 事件目录：监听器注册面 dump ----
  // _hooks 私有读（与 ac-event-policy service 同款立场——vendor 无公开列举
  // API）；过滤 internal/*（框架 seam 不进治理视图）。owner = fiber 名，
  // row = 聚合行名（computeRowAggregates——别名不同才写）。
  const { computeRowAggregates } = await import('ac-event-policy/src/aggregate.ts');
  const alias = computeRowAggregates(boot.ctx);
  const eventsOut = [];
  const hooksTable = boot.ctx.events;
  for (const [name, hooks] of Object.entries(hooksTable._hooks)) {
    if (name.startsWith('internal/')) continue;
    if (!Array.isArray(hooks) || hooks.length === 0) continue;
    const listeners = hooks.map((h) => ({
      owner: h.ctx?.fiber?.name ?? '(anonymous)',
      ...(alias.get(h.ctx?.fiber?.name ?? '') !== undefined && alias.get(h.ctx?.fiber?.name ?? '') !== h.ctx?.fiber?.name
        ? { row: alias.get(h.ctx?.fiber?.name ?? '') }
        : {}),
      prepend: h.prepend === true,
      global: h.global === true,
      ...(typeof h.description === 'string' && h.description !== '' ? { description: h.description } : {}),
    }));
    eventsOut.push({ name, listeners });
  }
  eventsOut.sort((a, b) => (a.name < b.name ? -1 : 1));

  // ---- 事件描述声明：行包顶层 extension.listeners ----
  // 按行 path 动态 import 行包模块读 export const extension（有则收；
  // 未声明的行不产生条目——前端「未声明不渲染」契约）。dynamic 源（插件
  // manifest provides.events）不在静态快照——活态消费面补。
  const descs = [];
  for (const r of catalog.rows) {
    if (r.tree !== 'shell' || r.path === undefined) continue;
    const paths = Array.isArray(r.path) ? r.path : [r.path];
    for (const p of paths) {
      try {
        // Windows 动态 import 绝对路径须 file:// URL（裸路径说明符非法）
        const mod = await import(pathToFileURL(path.join(REPO, p, 'src', 'index.ts')).href);
        const ext = mod.extension;
        if (ext === undefined || !Array.isArray(ext.listeners)) continue;
        for (const l of ext.listeners) {
          if (typeof l.event !== 'string') continue;
          descs.push({
            owner: typeof ext.name === 'string' ? ext.name : r.id,
            event: l.event,
            ...(typeof l.description === 'string' ? { description: l.description } : {}),
            ...(typeof l.role === 'string' ? { role: l.role } : {}),
            ...(typeof l.facet === 'string' ? { facet: l.facet } : {}),
            ...(l.respectsEnabled === true ? { respectsEnabled: true } : {}),
            source: 'builtin',
            ...(ext.automatic === true ? { automatic: true } : {}),
          });
        }
        break; // 一行多包取首个命中声明的包（同行多包 = 同一行的并入件）
      } catch { /* 无声明/导入失败——跳过 */ }
    }
  }
  descs.sort((a, b) => ((a.owner + a.event) < (b.owner + b.event) ? -1 : 1));

  fs.writeFileSync(OUT, JSON.stringify({
    // 快照元信息（诊断面：何时/何源生成）
    generatedAt: new Date().toISOString(),
    source: 'bootShell 真装配 dump（scripts/gen-tool-catalog.mjs）',
    tools: entries,
    // 行 id → 工具名（boot 装配期 fiber 归属反查——face-shell 行展开单源；
    // 同包多行并集；平台专属行经上面并集规范化）
    rows: rowTools,
    events: eventsOut,
    eventDescs: descs,
  }, null, 2) + '\n', 'utf-8');
  console.log('已生成 ' + OUT + '（' + entries.length + ' 工具 / ' + eventsOut.length + ' 事件 / ' + descs.length + ' 声明）');
} finally {
  await boot.close();
  fs.rmSync(DATA_ROOT, { recursive: true, force: true });
}
