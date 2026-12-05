// ============================================================
// github-actions.test.ts —— GitHub Actions provider（cr-1607 B7 的 CI 面）
//
// 覆盖：run → 事件映射（结论 / 作者类型 / PR 线程键 / URL）、updated_at 游标语义
// （同毫秒多 run 不互吞、状态变化成新事件、被过滤的 run 也推进游标）、分页与上限、
// HTTP 失败上抛（适配器据此退避）。网络经注入 fetch，不起真网。
// ============================================================
import { describe, it, expect } from 'vitest';
import { toInboundMessage } from '../src/mapping.ts';
import { createGithubActionsProvider, type GithubActionsRun } from '../src/github-actions.ts';

const RUN = (over: Partial<GithubActionsRun> = {}): GithubActionsRun => ({
  id: 1,
  name: 'build',
  status: 'completed',
  conclusion: 'failure',
  event: 'push',
  head_branch: 'main',
  run_number: 7,
  run_attempt: 1,
  html_url: 'https://github.com/o/r/actions/runs/1',
  created_at: '2026-12-05T10:00:00Z',
  updated_at: '2026-12-05T10:05:00Z',
  actor: { login: 'alice', type: 'User' },
  ...over,
});

const T = (iso: string): number => Date.parse(iso);

/** 假 fetch：按 page 参数返回页；可记录请求 URL / 指定失败 */
function fetchFor(pages: GithubActionsRun[][], opts: { calls?: string[]; status?: number } = {}) {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    opts.calls?.push(url.toString());
    if (opts.status !== undefined && opts.status !== 200) {
      return new Response('{"message":"boom"}', { status: opts.status });
    }
    const page = Number(url.searchParams.get('page') ?? '1');
    const runs = pages[page - 1] ?? [];
    return new Response(JSON.stringify({ total_count: runs.length, workflow_runs: runs }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

describe('run → 事件映射', () => {
  it('结论行 + 元信息行 + URL；PR 号成线程键；User 作者映射 human', async () => {
    const provider = createGithubActionsProvider({
      repository: 'o/r',
      fetchImpl: fetchFor([[
        RUN({
          pull_requests: [{ number: 12 }],
          actor: { login: 'alice', type: 'User' },
        }),
      ]]),
    });
    const batch = await provider.poll(null);
    expect(batch.events).toHaveLength(1);
    const event = batch.events[0]!;
    expect(event).toMatchObject({
      id: 'gh-run-1-1-completed-failure',
      kind: 'ci.run.failure',
      title: 'CI「build」失败 · main',
      text: '触发 push · run #7 · 作者 alice',
      thread: 'pr-12',
      url: 'https://github.com/o/r/actions/runs/1',
    });
    expect(event.at).toBe(T('2026-12-05T10:05:00Z'));

    // 经映射成入站消息：人作者照常判定
    const msg = toInboundMessage(event, { sourceId: 'git', sourceName: 'GitHub Actions' });
    expect(msg).toMatchObject({ author: 'human', thread: 'pr-12', msgId: event.id });
    expect(msg.text).toContain('CI「build」失败 · main');
    expect(msg.text).toContain('https://github.com/o/r/actions/runs/1');
  });

  it('Bot 作者 → author:bot（行侧强度 Gate → observed，不起判定 run）', async () => {
    const provider = createGithubActionsProvider({
      repository: 'o/r',
      fetchImpl: fetchFor([[RUN({ actor: { login: 'dependabot[bot]', type: 'Bot' } })]]),
    });
    const [event] = (await provider.poll(null)).events;
    expect(toInboundMessage(event!, { sourceId: 'git' }).author).toBe('bot');
  });

  it('无 actor 的 run：事件不带 actor（映射层按机器作者缺省）', async () => {
    const provider = createGithubActionsProvider({
      repository: 'o/r',
      fetchImpl: fetchFor([[RUN({ actor: null })]]),
    });
    const [event] = (await provider.poll(null)).events;
    expect(event!.actor).toBeUndefined();
    expect(toInboundMessage(event!, { sourceId: 'git' }).author).toBe('bot');
  });

  it('未知结论回落原文；无 URL 不出尾部空行', async () => {
    const provider = createGithubActionsProvider({
      repository: 'o/r',
      fetchImpl: fetchFor([[RUN({ conclusion: 'weird_conclusion', html_url: undefined })]]),
    });
    const [event] = (await provider.poll(null)).events;
    expect(event!.title).toBe('CI「build」weird_conclusion · main');
    expect(event!.url).toBeUndefined();
    expect(toInboundMessage(event!, { sourceId: 'git' }).text.endsWith('\n')).toBe(false);
  });
});

describe('游标语义（updated_at 水位）', () => {
  it('首拉：只投结论文本（completedOnly 缺省开），但游标推进到全部 run 的最新 updated_at', async () => {
    const provider = createGithubActionsProvider({
      repository: 'o/r',
      fetchImpl: fetchFor([[
        RUN({ id: 1, updated_at: '2026-12-05T10:05:00Z' }),
        RUN({ id: 2, status: 'in_progress', conclusion: null, updated_at: '2026-12-05T10:09:00Z' }),
      ]]),
    });
    const batch = await provider.poll(null);
    expect(batch.events.map((e) => e.id)).toEqual(['gh-run-1-1-completed-failure']);
    expect(JSON.parse(batch.cursor)).toMatchObject({ at: T('2026-12-05T10:09:00Z') });

    // 同数据再拉：零事件（不重拉），游标不变
    const again = await provider.poll(batch.cursor);
    expect(again.events).toEqual([]);
    expect(again.cursor).toBe(batch.cursor);
  });

  it('同毫秒多 run 不互吞：游标记该毫秒的状态键集合，新 run 出现即投递', async () => {
    const ts = '2026-12-05T10:05:00Z';
    const pages: GithubActionsRun[][] = [[
      RUN({ id: 1, updated_at: ts }),
      RUN({ id: 2, updated_at: ts, conclusion: 'success' }),
    ]];
    const provider = createGithubActionsProvider({ repository: 'o/r', fetchImpl: fetchFor(pages) });
    const first = await provider.poll(null);
    expect(first.events).toHaveLength(2);
    const cursor = JSON.parse(first.cursor) as { ids: string[] };
    expect(cursor.ids).toHaveLength(2);

    // 第三个 run 落在同一毫秒 → 不在 ids 里 → 算新事件
    pages[0] = [
      RUN({ id: 1, updated_at: ts }),
      RUN({ id: 2, updated_at: ts, conclusion: 'success' }),
      RUN({ id: 3, updated_at: ts }),
    ];
    const second = await provider.poll(first.cursor);
    expect(second.events.map((e) => e.id)).toEqual(['gh-run-3-1-completed-failure']);
  });

  it('同一 run 状态变化 = 新事件（updated_at 前进）', async () => {
    const pages: GithubActionsRun[][] = [[RUN({ id: 1, status: 'in_progress', conclusion: null })]];
    const provider = createGithubActionsProvider({ repository: 'o/r', fetchImpl: fetchFor(pages) });
    const first = await provider.poll(null);
    expect(first.events).toEqual([]); // 进行中不投递
    pages[0] = [RUN({ id: 1, status: 'completed', conclusion: 'success', updated_at: '2026-12-05T10:20:00Z' })];
    const second = await provider.poll(first.cursor);
    expect(second.events.map((e) => e.id)).toEqual(['gh-run-1-1-completed-success']);
  });

  it('被结论过滤掉的 run 也推进游标（不永远挡路）：重复拉取零事件', async () => {
    const provider = createGithubActionsProvider({
      repository: 'o/r',
      conclusions: ['failure'],
      fetchImpl: fetchFor([[RUN({ id: 1 }), RUN({ id: 2, conclusion: 'success', updated_at: '2026-12-05T10:07:00Z' })]]),
    });
    const first = await provider.poll(null);
    expect(first.events.map((e) => e.id)).toEqual(['gh-run-1-1-completed-failure']);
    expect(JSON.parse(first.cursor).at).toBe(T('2026-12-05T10:07:00Z'));
    expect((await provider.poll(first.cursor)).events).toEqual([]);
  });

  it('completedOnly=false：进行中的 run 也投递（标题标「进行中」）', async () => {
    const provider = createGithubActionsProvider({
      repository: 'o/r',
      completedOnly: false,
      fetchImpl: fetchFor([[RUN({ status: 'in_progress', conclusion: null })]]),
    });
    const batch = await provider.poll(null);
    expect(batch.events[0]!.title).toBe('CI「build」进行中 · main');
  });

  it('坏游标 = 从头拉（重复由行侧 msgId 幂等吸收）', async () => {
    const provider = createGithubActionsProvider({ repository: 'o/r', fetchImpl: fetchFor([[RUN()]]) });
    expect((await provider.poll('{坏')).events).toHaveLength(1);
  });
});

describe('抓取面', () => {
  it('分页：页满即翻下一页；maxPages 封顶', async () => {
    const calls: string[] = [];
    const pages = [[RUN({ id: 1 }), RUN({ id: 2 })], [RUN({ id: 3 })]];
    const provider = createGithubActionsProvider({
      repository: 'o/r', perPage: 2, fetchImpl: fetchFor(pages, { calls }),
    });
    const batch = await provider.poll(null);
    expect(batch.events.map((e) => e.id)).toHaveLength(3);
    expect(calls).toHaveLength(2); // 第二页未满 → 到底

    const capped: string[] = [];
    const provider2 = createGithubActionsProvider({
      repository: 'o/r', perPage: 2, maxPages: 1, fetchImpl: fetchFor(pages, { calls: capped }),
    });
    expect((await provider2.poll(null)).events).toHaveLength(2);
    expect(capped).toHaveLength(1);
  });

  it('branch 参数进请求；provider id 含仓库与分支（游标键互不覆盖）', async () => {
    const calls: string[] = [];
    const provider = createGithubActionsProvider({
      repository: 'o/r', branch: 'main', fetchImpl: fetchFor([[RUN()]], { calls }),
    });
    expect(provider.id).toBe('github-actions:o/r@main');
    await provider.poll(null);
    expect(calls[0]).toContain('branch=main');
    expect(calls[0]).toContain('/repos/o/r/actions/runs');
  });

  it('HTTP 失败上抛（适配器据此退避重试）', async () => {
    const provider = createGithubActionsProvider({
      repository: 'o/r', fetchImpl: fetchFor([], { status: 502 }),
    });
    await expect(provider.poll(null)).rejects.toThrow(/502/);
  });

  it('空仓库：零事件、游标不动', async () => {
    const provider = createGithubActionsProvider({ repository: 'o/r', fetchImpl: fetchFor([[]]) });
    const batch = await provider.poll(null);
    expect(batch.events).toEqual([]);
    expect(JSON.parse(batch.cursor)).toEqual({ v: 1, at: 0, ids: [] });
  });

  it('repository 必须 owner/repo（fail-loud）', () => {
    expect(() => createGithubActionsProvider({ repository: 'nope' })).toThrow(/owner\/repo/);
  });
});
