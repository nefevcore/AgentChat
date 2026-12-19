// ============================================================
// e2e-stream.test.ts —— 8.5d ws-bridge 旁带接线级联验收
//
// 真链路：真子进程壳（--mock-provider）← user 桩投递驱动 mock run
// → 壳 llm/delta → B3 旁带帧 → 宿主 tapAgent（StreamTap +
// ShellStreamBridge）→ webServer.broadcast → 真 WS 客户端收到
// llm/delta-batch / llm/delta-end（前端 wire/feed-core 可直接消费的帧形）。
// 帧形断言 = 主线对拍：args[0] = {model, meta} 投影 + meta 路由键（agent/
// conversationId/stepId）。数据根恒 sandbox/（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { makeEventEnvelope, socketPathFor, waitForShellReady } from 'ac-envelope-core';
import { bootHostWeb, type HostWebResult } from 'ac-host-webui';
import { writeAgentConfig } from 'ac-agents-core';

const ROOT = path.join('sandbox', 'test-stream-e2e-' + process.pid);
const BOOT = fileURLToPath(new URL('../../../apps/shell/boot.ts', import.meta.url));
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
const spawned: ChildProcess[] = [];
afterEach(() => {
  for (const c of spawned.splice(0)) {
    try { if (c.exitCode === null) c.kill('SIGKILL'); } catch { /* 已退出 */ }
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** 真 WS 客户端：连 /ws → 收全部事件帧（过滤 ws/ready 等控制面） */
interface RecvFrame { type: string; data: { args: unknown[] } }
function connectEvents(port: number): Promise<{ ws: WebSocket; frames: RecvFrame[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws');
    const frames: RecvFrame[] = [];
    ws.once('open', () => {
      ws.on('message', (data) => {
        try {
          const m = JSON.parse(String(data)) as { type?: string; data?: { args?: unknown } };
          if (m.type !== undefined && m.type !== 'ws/ready' && Array.isArray(m.data?.args)) {
            frames.push({ type: m.type, data: { args: m.data.args } });
          }
        } catch { /* 非 JSON 忽略 */ }
      });
      resolve({ ws, frames });
    });
    ws.once('error', reject);
  });
}

/** 等待帧断言面（轮询直到谓词命中或超时） */
async function waitFor(frames: RecvFrame[], predicate: (f: RecvFrame) => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (frames.some(predicate)) return;
    if (Date.now() > deadline) throw new Error('等待流式帧超时：' + JSON.stringify(frames.map((f) => f.type)));
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('8.5d ws-bridge 旁带接线（壳 → 宿主 → webui 流式全链）', () => {
  it('真壳 mock run 流式全链：tapAgent → broadcast → WS 客户端收前端帧形', async () => {
    // v3 播种（cr-1022 批3：boot 对 config.json-only 旧形态 fail-loud——「先迁移」）
    fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });

    // 宿主 web 面（邮局 + user 桩 + webServer + broadcast 面）
    const host: HostWebResult = await bootHostWeb({ dataRoot: ROOT });
    // cr-1403 P1.5 ② 运行时验证：宿主行订阅 post-office/frame-projected
    // （inbound 通道行的终稿捕获观察面——§7.2 前提：壳 run 的 run-started /
    // run/settled 帧宿主侧可观察）
    const observed: Array<{ type: string; args: unknown[] }> = [];
    host.ctx.on('post-office/frame-projected', (payload) => {
      observed.push({ type: payload.frame.type, args: payload.frame.data.args });
    });
    const { ws, frames } = await connectEvents(host.port);
    try {
      // 真子进程壳（mock provider——llm 流式事件照常发射）
      const child = spawn(process.execPath, ['--experimental-strip-types', BOOT,
        '--data-root', path.resolve(ROOT), '--agent-id', 'alpha', '--catalog', CATALOG,
        '--mock-provider', '1', '--post-office', socketPathFor(path.resolve(ROOT), 'post-office')],
        { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stderr.on('data', (c: Buffer) => { process.stderr.write('[shell:' + 'alpha] ' + c.toString()); });
      spawned.push(child);
      child.stdout.on('data', () => {}); // cr-1129 批4：排水防反压（stdout 信号退役）
      const hint = (await waitForShellReady(path.join(ROOT, 'agents', 'alpha'), 25_000)).transportHint;
      // 宿主接旁带流（adopt 后 tap——B3 语义）
      await host.tapAgent('alpha', hint);
      // 可达登记（邮局直投面）
      host.po.reach.markReachable('alpha', hint);

      // user 发言驱动 mock run（R-1 签发 + 投递）
      const { uuid } = await host.user.send('alpha', '流式全链');
      expect(typeof uuid).toBe('string');

      // 等流式帧：delta-batch（含 mock 回声增量）+ delta-end（finish ok）
      await waitFor(frames, (f) => f.type === 'llm/delta-batch');
      await waitFor(frames, (f) => f.type === 'llm/delta-end');
      // cr-976 B 案投影帧族：事件落盘通知 → 投影转发（步终值 + run 收束）
      // ——run/settled 到达 = run-end 已 durable（E-2 修复实证：收敛信号有发射方）
      await waitFor(frames, (f) => f.type === 'step/journaled');
      await waitFor(frames, (f) => f.type === 'run/settled');
      const journaled = frames.find((f) => f.type === 'step/journaled')!;
      const jArgs = journaled.data.args[0] as { agent?: string; conversationId?: string; run?: string; rows?: unknown[] };
      expect(jArgs.agent).toBe('alpha');
      expect(jArgs.conversationId).toBe(uuid);
      expect(Array.isArray(jArgs.rows)).toBe(true);
      const settledFrame = frames.find((f) => f.type === 'run/settled')!;
      const sArgs = settledFrame.data.args[0] as { agent?: string; conversationId?: string; finish?: string };
      expect(sArgs.agent).toBe('alpha');
      expect(sArgs.conversationId).toBe(uuid);
      expect(sArgs.finish).toBe('completed');
      // 帧形对拍（前端 feed-core 可路由性）：args = [input(投影), chunk, meta]
      const batch = frames.find((f) => f.type === 'llm/delta-batch')!;
      const deltas = (batch.data.args[0] as { deltas: unknown[][] }).deltas;
      expect(deltas.length).toBeGreaterThanOrEqual(1);
      const [input, chunk] = deltas[0] as [{ meta?: Record<string, string> }, { delta?: string }];
      // input 投影：wireLlmInput 只留 model+meta（主线同源）；model 缺席时
      // JSON 序列化剥键——前端消费面 = meta 路由键，model 键非必需
      // meta 路由键：agent/conversationId/stepId 全套（前端按键寻址会话与步载体）
      expect(input.meta?.agent).toBe('alpha');
      expect(input.meta?.conversationId).toBe(uuid);
      expect(typeof input.meta?.stepId).toBe('string');
      expect(chunk.delta).toContain('[mock 回复');
      // end 帧：args = [input, meta]（meta 双位——前端同源兜底）
      const end = frames.find((f) => f.type === 'llm/delta-end')!;
      const [endInput] = end.data.args as [{ meta?: Record<string, string> }];
      expect(endInput.meta?.agent).toBe('alpha');
      expect(endInput.meta?.conversationId).toBe(uuid);

      // cr-976 B 案（P3-1 验收 #4——E-2 修复实证半边）：run/settled 帧由
      // run-end 行 durable 落盘驱动（与重拉权威同一因果链），帧携带 seq
      // 与日志行一致；旧帧族（loop/after-run / session/run-settled）零出现
      // ——收敛信号单事实。
      await waitFor(frames, (f) => f.type === 'run/settled');
      const settled = frames.filter((f) => f.type === 'run/settled');
      expect(settled).toHaveLength(1);
      const sp = settled[0]!.data.args[0] as { agent?: string; conversationId?: string; run?: string; seq?: number; finish?: string; text?: string };
      expect(sp).toMatchObject({ agent: 'alpha', conversationId: uuid, finish: 'completed' });
      expect(typeof sp.seq).toBe('number');
      expect(sp.text).toContain('[mock 回复');
      // 帧锚 seq ≡ 日志 run-end 行 seq（durable 因果实证：帧 = 事实的视图）
      const logFile = path.join(ROOT, 'agents', 'alpha', 'sessions', uuid, 'messages.jsonl');
      const logRows = fs.readFileSync(logFile, 'utf-8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
      const runEnd = logRows.find((r) => r.type === 'run-end');
      expect(runEnd).toBeDefined();
      expect(runEnd!.seq).toBe(sp.seq);
      // 旧帧族缺席（D3-3 一步切换——直播帧不再是第二事实源）
      expect(frames.some((f) => f.type === 'loop/after-run')).toBe(false);
      expect(frames.some((f) => f.type === 'session/run-settled')).toBe(false);
      // step/journaled 投影帧在场（帧序 ≡ 事件行序的全链体现）
      expect(frames.some((f) => f.type === 'step/journaled')).toBe(true);

      // cr-1403 P1.5 ② 运行时验证：frame-projected 通知面收到的帧 ⊇ 广播面
      // 关键帧——run-started（绑定键 runMeta 承载面）与 run/settled（终稿）。
      // 这是 inbound 终稿捕获的结构前提（§7.2 P2 验证项）。
      expect(observed.some((o) => o.type === 'loop/run-started')).toBe(true);
      const observedSettled = observed.filter((o) => o.type === 'run/settled');
      expect(observedSettled).toHaveLength(1);
      const os = observedSettled[0]!.args[0] as { agent?: string; conversationId?: string; run?: string; text?: string };
      expect(os.agent).toBe('alpha');
      expect(os.conversationId).toBe(uuid);
      expect(typeof os.run).toBe('string');
      expect(os.text).toContain('[mock 回复');

      // cr-1157 未读计数器（settled 源 → bump → take/mark-read RPC）：run
      // 收束即计数 +1；take 取走并清零；重投同 runId 不双计（幂等键）。
      const { readUnread } = await import('ac-core-utils');
      await new Promise((r2) => setTimeout(r2, 100)); // bump 与广播同步——帧已到即已计
      expect(readUnread(ROOT)[uuid]?.n).toBe(1);
      // rpc 往返（e2e-host-web 同款帧协议：rpc/call → rpc/result）
      const rpc = (method: string, params: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
        const requestId = 'unread-' + method;
        ws.send(JSON.stringify({ type: 'rpc/call', data: { method, requestId, params } }));
        const onMsg = (d: WebSocket.RawData): void => {
          try {
            const m = JSON.parse(String(d)) as { type?: string; data?: { requestId?: string; ok?: boolean; result?: unknown; error?: string } };
            if (m.type === 'rpc/result' && m.data?.requestId === requestId) {
              ws.off('message', onMsg);
              if (m.data.ok) resolve(m.data.result); else reject(new Error(m.data.error ?? 'rpc 失败'));
            }
          } catch { /* 非 JSON 忽略 */ }
        };
        ws.on('message', onMsg);
        setTimeout(() => { ws.off('message', onMsg); reject(new Error('RPC 超时：' + method)); }, 5000);
      });
      const taken = await rpc('session/unread', {}) as { entries: Record<string, { n: number }> };
      expect(taken.entries[uuid]?.n).toBe(1);
      expect(readUnread(ROOT)).toEqual({}); // take 即清零
      // 负路径（自会话/agent 对/群轴）不在本链注入——判据单测锁
      //（ac-wire-format cr1157-unread-axis 7 例）；本 e2e 锁正路径真链。
      // take 后 mark-read 幂等（空表上定向清零无副作用）
      await rpc('session/mark-read', { conversationId: uuid });
      expect(readUnread(ROOT)).toEqual({});
    } finally {
      ws.close();
      await host.close();
    }
  }, 45_000);

  it('cr-1157 负路径真链：自会话 a~a 的 run 收束不计未读（用户实测双倍根因）', async () => {
    fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    const host: HostWebResult = await bootHostWeb({ dataRoot: ROOT });
    const { ws, frames } = await connectEvents(host.port);
    try {
      const child = spawn(process.execPath, ['--experimental-strip-types', BOOT,
        '--data-root', path.resolve(ROOT), '--agent-id', 'alpha', '--catalog', CATALOG,
        '--mock-provider', '1', '--post-office', socketPathFor(path.resolve(ROOT), 'post-office')],
        { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stderr.on('data', () => {});
      spawned.push(child);
      child.stdout.on('data', () => {});
      const hint = (await waitForShellReady(path.join(ROOT, 'agents', 'alpha'), 25_000)).transportHint;
      await host.tapAgent('alpha', hint);
      host.po.reach.markReachable('alpha', hint);

      // 自会话投递（机制 run 形态：定时推送/复盘都是 a~a）——uuid 显式指定
      const selfKey = 'alpha~alpha';
      await host.user.send('alpha', '自会话探针', { uuid: selfKey });
      // 等该 run durable 收束（settled 帧在场 = run-end 已落盘）
      await waitFor(frames, (f) => f.type === 'run/settled'
        && (f.data.args[0] as { conversationId?: string })?.conversationId === selfKey, 25_000);
      await new Promise((r2) => setTimeout(r2, 200)); // bump 同步在广播同一 tick
      const { readUnread } = await import('ac-core-utils');
      const entries = readUnread(ROOT);
      // 判据：自会话无 viewer 参与 → 不计（修复前会落 alpha~alpha 轴，
      // 徽章按 Agent 聚合时与 alpha~user 合流 = 一次推送亮两次）
      expect(entries[selfKey]).toBeUndefined();
      expect(Object.keys(entries).some((k) => k === 'alpha~alpha')).toBe(false);
    } finally {
      ws.close();
      await host.close();
    }
  }, 45_000);


  it('cr-1880 负路径真链：归档整理轮（run-archive-run-*）收束不计未读——对照同会话普通 run 照计', async () => {
    fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    const host: HostWebResult = await bootHostWeb({ dataRoot: ROOT });
    const { ws, frames } = await connectEvents(host.port);
    try {
      const child = spawn(process.execPath, ['--experimental-strip-types', BOOT,
        '--data-root', path.resolve(ROOT), '--agent-id', 'alpha', '--catalog', CATALOG,
        '--mock-provider', '1', '--post-office', socketPathFor(path.resolve(ROOT), 'post-office')],
        { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stderr.on('data', () => {});
      spawned.push(child);
      child.stdout.on('data', () => {});
      const hint = (await waitForShellReady(path.join(ROOT, 'agents', 'alpha'), 25_000)).transportHint;
      await host.tapAgent('alpha', hint);
      host.po.reach.markReachable('alpha', hint);
      const userUuid = '0198b2c1-7a2e-7d1e-9f0a-c4e000000881';
      const { readUnread } = await import('ac-core-utils');
      const settleWait = (run: string) => waitFor(frames, (f) => f.type === 'run/settled'
        && (f.data.args[0] as { conversationId?: string; run?: string })?.conversationId === userUuid
        && (f.data.args[0] as { run?: string })?.run === run, 25_000);
      // ① 对照：普通 run 收束照计（基线——证明本链计数生效）
      await host.user.send('alpha', '普通一问', { uuid: userUuid, requestId: 'req-plain-1880' });
      await settleWait('run-req-plain-1880');
      await new Promise((r2) => setTimeout(r2, 100));
      expect(readUnread(ROOT)[userUuid]?.n).toBe(1);
      // ② 整理轮形态：事件信封 origin=archive、requestId 取整理轮前缀（run = 'run-' + requestId
      //    = ARCHIVE_REVIEW_RUN_PREFIX 形）——用户会话收束后不得计数
      // cr-1887 起首代整理轮不提交 digest 不落边界（mock 供应商不调工具）——预置一代摘要行，
      // 探针整理轮走「无新总结压缩、沿用上一代」路径落边界，压缩合成 run 随之产生
      const ledgerPath = path.join(ROOT, 'agents', 'alpha', 'sessions', userUuid, 'messages.jsonl');
      fs.appendFileSync(ledgerPath, JSON.stringify({ role: 'context', source: 'archive-summary', content: '预置的上一代总结（cr-1885 e2e 夹具）', label: '归档总结', agent_id: 'alpha', requestId: 'fixture-summary-1885', uuid: userUuid, timestamp: Date.now() }) + '\n');
      await host.po.dispatch(makeEventEnvelope({
        uuid: userUuid, requestId: 'archive-run-1880-probe', to: 'alpha', origin: 'archive', text: '归档整理探针',
        delivery: 'queue',
      }));
      await settleWait('run-archive-run-1880-probe');
      await new Promise((r2) => setTimeout(r2, 100));
      expect(readUnread(ROOT)[userUuid]?.n).toBe(1); // 仍是 1——整理轮未 +1
      // cr-1883：探针整理轮正常收束 → 归档行在其收束点落边界（无新总结压缩、沿用
      // 预置摘要）→ 压缩合成 run（<ts>-compaction-<uuid>）的 run-end 经 poller 对账成
      // run/settled——cr-1885 前照计 +1（每次归档给用户会话 +1）。合成 run 同不计。
      let compacted = false;

      for (let i = 0; i < 50 && !compacted; i++) {
        compacted = fs.existsSync(ledgerPath) && fs.readFileSync(ledgerPath, 'utf-8').includes('"type":"compaction"');
        if (!compacted) await new Promise((r2) => setTimeout(r2, 100));
      }
      expect(compacted).toBe(true); // 探针整理轮已落边界（cr-1883 收束即回捞）
      await new Promise((r2) => setTimeout(r2, 300)); // 等 poller 对账压缩合成 run-end
      expect(readUnread(ROOT)[userUuid]?.n).toBe(1); // 压缩合成 run 未 +1（cr-1885）
    } finally {
      ws.close();
      await host.close();
    }
  }, 45_000);

  it('cr-1534 负路径真链：uuid 键形但账本头名册无 user（子 Agent / 任务会话形态）的收束不计未读；对照用户 uuid 照计', async () => {
    fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    const childUuid = '0198b2c1-7a2e-7d1e-9f0a-c4e000000041';
    const userUuid = '0198b2c1-7a2e-7d1e-9f0a-c4e000000042';
    // 预置子任务形态账本头（名册 [alpha, parent]——writer 头行首建生效，后到的行不改头）
    const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', childUuid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), JSON.stringify({ type: 'session-header', version: 2, createdAt: '2026-12-02T00:00:00.000Z', participants: ['alpha', 'parent'], kind: 'private' }) + '\n');
    const host: HostWebResult = await bootHostWeb({ dataRoot: ROOT });
    const { ws, frames } = await connectEvents(host.port);
    try {
      const child = spawn(process.execPath, ['--experimental-strip-types', BOOT,
        '--data-root', path.resolve(ROOT), '--agent-id', 'alpha', '--catalog', CATALOG,
        '--mock-provider', '1', '--post-office', socketPathFor(path.resolve(ROOT), 'post-office')],
        { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stderr.on('data', () => {});
      spawned.push(child);
      child.stdout.on('data', () => {});
      const hint = (await waitForShellReady(path.join(ROOT, 'agents', 'alpha'), 25_000)).transportHint;
      await host.tapAgent('alpha', hint);
      host.po.reach.markReachable('alpha', hint);
      const settledOf = (id: string) => waitFor(frames, (f) => f.type === 'run/settled'
        && (f.data.args[0] as { conversationId?: string })?.conversationId === id, 25_000);
      await host.user.send('alpha', '子任务探针', { uuid: childUuid });
      await settledOf(childUuid);
      await host.user.send('alpha', '用户会话探针', { uuid: userUuid });
      await settledOf(userUuid);
      await new Promise((r2) => setTimeout(r2, 200)); // bump 同步在广播同一 tick
      const { readUnread } = await import('ac-core-utils');
      const entries = readUnread(ROOT);
      // 判据：名册无 user → 不计（修复前 uuid 轴直用——会话徽章亮起且无处可消）
      expect(entries[childUuid]).toBeUndefined();
      expect(entries[userUuid]?.n).toBe(1);
    } finally {
      ws.close();
      await host.close();
    }
  }, 60_000);
  // cr-1606 G7 执行面边界（superagent-tickets-plan.md §六 G7；绑定键见 inbound-channel-plan.md
  // §4.2）：inboundRequestId 是「投递信封自带」的机制键，只让 dispatch 出去的 run 有
  // 入站来源可锚（reply / dispatch）。真链三层都在断言面：inbound 行投递形态的信封
  // → 壳 runMeta（ac-shell-conversation runMetaOf）→ boot run-started 帧
  // （meta.runMeta）→ stream-bridge 投影（args[0].meta）。谁把 meta 透传改成全局行为
  //（按会话记最近入站键 / 所有投递一律打标），worker 的两条负例即红。
  it('G7 执行面边界真链：dispatch 信封的绑定键到 run-started.runMeta；WebUI 直聊 / timer 唤醒的 run 到不了', async () => {
    fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    const host: HostWebResult = await bootHostWeb({ dataRoot: ROOT });
    // 宿主观察面 = inbound 行消费 run 绑定的同一帧面（stream-bridge 投影处 emit）
    const observed: Array<{ type: string; args: unknown[] }> = [];
    host.ctx.on('post-office/frame-projected', (payload) => {
      observed.push({ type: payload.frame.type, args: payload.frame.data.args });
    });
    try {
      const child = spawn(process.execPath, ['--experimental-strip-types', BOOT,
        '--data-root', path.resolve(ROOT), '--agent-id', 'alpha', '--catalog', CATALOG,
        '--mock-provider', '1', '--post-office', socketPathFor(path.resolve(ROOT), 'post-office')],
        { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stderr.on('data', () => {});
      spawned.push(child);
      child.stdout.on('data', () => {});
      const hint = (await waitForShellReady(path.join(ROOT, 'agents', 'alpha'), 25_000)).transportHint;
      await host.tapAgent('alpha', hint);
      host.po.reach.markReachable('alpha', hint);

      /** 观察面游标取帧：since 之后首个 (type, conversationId) 命中（超时 fail-loud） */
      const waitFrame = async (since: number, type: string, conv: string): Promise<{ idx: number; arg: Record<string, unknown> }> => {
        const deadline = Date.now() + 25_000;
        for (;;) {
          for (let i = since; i < observed.length; i++) {
            const f = observed[i]!;
            if (f.type !== type) continue;
            const arg = f.args[0] as Record<string, unknown>;
            if (arg.conversationId === conv) return { idx: i, arg };
          }
          if (Date.now() > deadline) {
            throw new Error('等待帧超时：' + type + ' @ ' + conv + '（已见 ' + observed.map((o) => o.type).join(',') + '）');
          }
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      const bindingOf = (arg: Record<string, unknown>): unknown =>
        (arg.meta as { inboundRequestId?: unknown } | undefined)?.inboundRequestId;

      const DISPATCH_CONV = '0198b2c1-7a2e-7d1e-9f0a-c4e000000701';
      let cursor = 0;
      // ① 正向基线：inbound 行 dispatchQueued 的投递形态（事件信封 + payload.meta.inboundRequestId）
      await host.po.dispatch(makeEventEnvelope({
        uuid: DISPATCH_CONV, requestId: 'inbound-dispatch-g7', to: 'alpha', origin: 'inbound',
        text: '派活：整理发布清单', delivery: 'queue',
        payload: { meta: { inboundRequestId: 'qqb-g7-1' } },
      }));
      const dispatched = await waitFrame(cursor, 'loop/run-started', DISPATCH_CONV);
      expect(dispatched.arg.meta).toMatchObject({ inboundRequestId: 'qqb-g7-1' });
      cursor = (await waitFrame(dispatched.idx, 'run/settled', DISPATCH_CONV)).idx;

      // ② 负向：WebUI 直聊（user 桩投递——payload 无 meta）
      await host.user.send('alpha', 'WebUI 直聊探针', { uuid: 'alpha~user' });
      const webui = await waitFrame(cursor, 'loop/run-started', 'alpha~user');
      expect(bindingOf(webui.arg)).toBeUndefined();
      cursor = (await waitFrame(webui.idx, 'run/settled', 'alpha~user')).idx;

      // ③ 防回归：同一分派会话里的人工追问不继承绑定键（键不得从会话态顺延）
      await host.user.send('alpha', '同一会话里的人工追问', { uuid: DISPATCH_CONV });
      const followup = await waitFrame(cursor, 'loop/run-started', DISPATCH_CONV);
      expect(bindingOf(followup.arg)).toBeUndefined();
      cursor = (await waitFrame(followup.idx, 'run/settled', DISPATCH_CONV)).idx;

      // ④ 负向：timer 唤醒（事件信封；timers 行自会话形态 / B8 判定会话形态都不带绑定键）
      await host.po.dispatch(makeEventEnvelope({
        uuid: 'alpha~alpha', requestId: 't-g7-wakeup', to: 'alpha', origin: 'timer', text: '巡检前台',
      }));
      const timer = await waitFrame(cursor, 'loop/run-started', 'alpha~alpha');
      expect(bindingOf(timer.arg)).toBeUndefined();
    } finally {
      await host.close();
    }
  }, 60_000);
  it('桥接收束：close 清在途批不丢帧（untapAgent / host.close 共用面）', async () => {
    const framesSink: Array<{ type: string; data: { args: unknown[] } }> = [];
    const host: HostWebResult = await bootHostWeb({ dataRoot: ROOT, });
    try {
      // 直接构造桥接注入面（不走真壳——untap 语义单元验）
      const { ShellStreamBridge } = await import('ac-post-office');
      const bridge = new ShellStreamBridge({
        send: (f) => framesSink.push(f),
      });
      bridge.ingest({ stream: 's1', kind: 'delta', text: 'x', meta: { agent: 'a', stepId: 's1' } });
      bridge.close();
      expect(framesSink.some((f) => f.type === 'llm/delta-batch')).toBe(true);
    } finally {
      await host.close();
    }
  }, 30_000);
});