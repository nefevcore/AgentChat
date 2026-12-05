// ============================================================
// github-actions.ts —— GitHub Actions 事件源 provider（cr-1607 B7 的 CI 面）
//
// 事件源适配器的第一个具体协议实现：拉 `GET /repos/{owner}/{repo}/actions/runs`
// （workflow runs 列表），把 run 状态变化映射成 SourceEvent。纯库——网络经注入的
// fetch（缺省全局 fetch），测试注入假 fetch / 假 apiBase，不起真网。
//
// 游标语义（对外不透明，内部是这个形状）：
//   { v: 1, at: <最新 updated_at epoch ms>, ids: [<at 这一毫秒上的 run 状态键>] }
// 过滤：run 的 updated_at 严格大于 at，或等于 at 且状态键不在 ids 里
//       （同毫秒多 run 不互相吞）。推进：取本次**已抓到全部 run** 的最大 updated_at
//       与该毫秒上的状态键集合——被过滤掉的 run（如未完成、结论被排除）同样在
//       推进范围内，否则它们会永远挡住游标。
//
// 固有边界（如实记录）：列表接口按 created_at 降序、不认识 updated_at，故翻页
// 到上限就停（maxPages，缺省 5 → 150 run）。比页底更旧的长跑 run 完成时若不在
// 页内，其事件会漏——高频仓库调大 perPage / maxPages，或改用专用事件接口
// （provider 契约不变，换实现即可）。
// ============================================================
import type { EventBatch, EventSourceProvider, SourceEvent } from './types.ts';

/** GitHub run 形状（只取用到的字段；raw 原样留审计） */
export interface GithubActionsRun {
  id?: number;
  name?: string;
  display_title?: string;
  status?: string;
  conclusion?: string | null;
  event?: string;
  head_branch?: string | null;
  run_number?: number;
  run_attempt?: number;
  html_url?: string;
  created_at?: string;
  updated_at?: string;
  actor?: { login?: string; type?: string } | null;
  pull_requests?: Array<{ number?: number }> | null;
}

export interface GithubActionsProviderOptions {
  /** 'owner/repo' */
  repository: string;
  /** 私仓 / 提高限额（Bearer）；公仓可省 */
  token?: string;
  /** API 根（缺省 https://api.github.com；GitHub Enterprise / 测试假服务可覆盖） */
  apiBase?: string;
  /** fetch 注入（缺省全局 fetch） */
  fetchImpl?: typeof fetch;
  /** 只关心某分支 */
  branch?: string;
  /** 只要结论文本（缺省 true）——进行中的 run 不投递，但游标照推进 */
  completedOnly?: boolean;
  /** 结论白名单（如 ['failure','timed_out']；缺省不限） */
  conclusions?: readonly string[];
  /** 每页条数（缺省 30，1..100） */
  perPage?: number;
  /** 最多翻几页（缺省 5） */
  maxPages?: number;
  /** 单次请求超时（缺省 30s） */
  timeoutMs?: number;
}

/** 结论中文（判定读面要一眼可读；未知结论回落原文） */
const CONCLUSION_LABELS: Record<string, string> = {
  success: '成功',
  failure: '失败',
  cancelled: '取消',
  timed_out: '超时',
  action_required: '需人工处理',
  neutral: '中性',
  skipped: '跳过',
  stale: '过期',
  startup_failure: '启动失败',
};

interface ActionsCursor {
  at: number;
  ids: string[];
}

/** run 状态键（同一 run 的不同状态 = 不同事件；也是游标同毫秒去重键） */
function stateKeyOf(run: GithubActionsRun): string {
  return 'run-' + String(run.id ?? '?') + '-' + String(run.run_attempt ?? 1)
    + '-' + String(run.status ?? '') + '-' + String(run.conclusion ?? 'none');
}

function msOf(iso: string | undefined): number {
  if (typeof iso !== 'string' || iso === '') return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function parseCursor(raw: string | null): ActionsCursor {
  if (raw === null || raw === '') return { at: 0, ids: [] };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const at = typeof parsed.at === 'number' && Number.isFinite(parsed.at) && parsed.at > 0 ? parsed.at : 0;
    const ids = Array.isArray(parsed.ids) ? parsed.ids.filter((x): x is string => typeof x === 'string') : [];
    return { at, ids };
  } catch {
    // 坏游标 = 从头拉（重复事件由行侧 msgId 幂等去重吸收）
    return { at: 0, ids: [] };
  }
}

function formatCursor(state: ActionsCursor): string {
  return JSON.stringify({ v: 1, at: state.at, ids: state.ids });
}

/** run → SourceEvent（正文形态：结论行 + 元信息行；URL 交给映射层附尾行） */
function eventOf(run: GithubActionsRun): SourceEvent {
  const conclusion = typeof run.conclusion === 'string' ? run.conclusion : '';
  const label = conclusion !== ''
    ? (CONCLUSION_LABELS[conclusion] ?? conclusion)
    : (run.status === 'in_progress' ? '进行中' : (run.status ?? '状态未知'));
  const branch = typeof run.head_branch === 'string' ? run.head_branch : '';
  const title = 'CI「' + (typeof run.name === 'string' && run.name !== '' ? run.name : '未命名流程') + '」' + label
    + (branch !== '' ? ' · ' + branch : '');
  const meta: string[] = [];
  if (typeof run.event === 'string' && run.event !== '') meta.push('触发 ' + run.event);
  if (typeof run.run_number === 'number') meta.push('run #' + run.run_number);
  if (typeof run.run_attempt === 'number' && run.run_attempt > 1) meta.push('第 ' + run.run_attempt + ' 次尝试');
  const actorLogin = typeof run.actor?.login === 'string' ? run.actor.login : '';
  if (actorLogin !== '') meta.push('作者 ' + actorLogin);
  const prNumber = Array.isArray(run.pull_requests) && typeof run.pull_requests[0]?.number === 'number'
    ? run.pull_requests[0]!.number
    : undefined;
  const htmlUrl = typeof run.html_url === 'string' ? run.html_url : '';
  return {
    id: 'gh-' + stateKeyOf(run),
    at: msOf(run.updated_at) || msOf(run.created_at) || Date.now(),
    kind: 'ci.run.' + (conclusion !== '' ? conclusion : (run.status ?? 'update')),
    title,
    ...(meta.length > 0 ? { text: meta.join(' · ') } : {}),
    ...(actorLogin !== ''
      ? {
          // 作者类型映射：GitHub 的 actor.type = 'User' | 'Bot'（Dependabot / 自建 bot）
          actor: { id: actorLogin, name: actorLogin, type: run.actor?.type === 'Bot' ? 'bot' : 'human' },
        }
      : {}),
    ...(prNumber !== undefined ? { thread: 'pr-' + prNumber } : {}),
    ...(htmlUrl !== '' ? { url: htmlUrl } : {}),
    raw: run,
  };
}

/** provider 工厂（详见文件头游标语义与固有边界） */
export function createGithubActionsProvider(opts: GithubActionsProviderOptions): EventSourceProvider {
  const raw = opts as unknown;
  if (raw === null || typeof raw !== 'object') throw new Error('GitHub Actions provider 缺少 options');
  if (typeof opts.repository !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(opts.repository)) {
    throw new Error('GitHub Actions provider 的 repository 须为 owner/repo 形态：' + String(opts.repository));
  }
  const repository = opts.repository;
  const apiBase = (opts.apiBase ?? 'https://api.github.com').replace(/\/+$/, '');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const completedOnly = opts.completedOnly !== false;
  const conclusions = opts.conclusions !== undefined && opts.conclusions.length > 0
    ? new Set(opts.conclusions)
    : null;
  const perPage = Math.min(100, Math.max(1, Math.floor(opts.perPage ?? 30)));
  const maxPages = Math.max(1, Math.floor(opts.maxPages ?? 5));
  const timeoutMs = Math.max(1_000, opts.timeoutMs ?? 30_000);

  const fetchPage = async (page: number): Promise<GithubActionsRun[]> => {
    const url = new URL(apiBase + '/repos/' + repository + '/actions/runs');
    url.searchParams.set('per_page', String(perPage));
    url.searchParams.set('page', String(page));
    if (opts.branch !== undefined && opts.branch !== '') url.searchParams.set('branch', opts.branch);
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'agentchat-event-source',
    };
    if (opts.token !== undefined && opts.token !== '') headers.Authorization = 'Bearer ' + opts.token;
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    if (!res.ok) {
      throw new Error('GET ' + url.pathname + ' ' + res.status + ' ' + text.slice(0, 200));
    }
    const parsed = JSON.parse(text) as { workflow_runs?: unknown };
    const runs = Array.isArray(parsed.workflow_runs) ? parsed.workflow_runs : [];
    return runs.filter((r): r is GithubActionsRun => r !== null && typeof r === 'object');
  };

  return {
    id: 'github-actions:' + repository + (opts.branch !== undefined && opts.branch !== '' ? '@' + opts.branch : ''),
    async poll(cursor: string | null): Promise<EventBatch> {
      const state = parseCursor(cursor);
      // 抓取（多页）：页未满即到底；页数上限防把接口当爬虫
      const runs: GithubActionsRun[] = [];
      for (let page = 1; page <= maxPages; page++) {
        const pageRuns = await fetchPage(page);
        runs.push(...pageRuns);
        if (pageRuns.length < perPage) break;
      }
      if (runs.length === 0) return { events: [], cursor: formatCursor(state) };

      // 游标推进范围 = 全部抓到的 run（含被过滤的：否则它们永远挡住游标）
      const next: ActionsCursor = { at: state.at, ids: [...state.ids] };
      for (const run of runs) {
        const ms = msOf(run.updated_at) || msOf(run.created_at);
        if (ms <= 0) continue;
        const key = stateKeyOf(run);
        if (ms > next.at) {
          next.at = ms;
          next.ids = [key];
        } else if (ms === next.at && !next.ids.includes(key)) {
          next.ids.push(key);
        }
      }

      // 新事件：更新时刻在游标之后（或同毫秒但状态键未见过）
      const fresh = runs.filter((run) => {
        const ms = msOf(run.updated_at) || msOf(run.created_at);
        if (ms <= 0) return false;
        return ms > state.at || (ms === state.at && !state.ids.includes(stateKeyOf(run)));
      });
      const passed = fresh.filter((run) => {
        if (completedOnly && run.status !== 'completed') return false;
        if (conclusions !== null && !conclusions.has(String(run.conclusion ?? ''))) return false;
        return true;
      });
      const events = passed
        .slice()
        .sort((a, b) => (msOf(a.updated_at) - msOf(b.updated_at)) || (Number(a.id ?? 0) - Number(b.id ?? 0)))
        .map(eventOf);
      return { events, cursor: formatCursor(next) };
    },
  };
}
