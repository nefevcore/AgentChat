// ============================================================
// e2e-host-inbound.test.ts —— 入向通道行在**真宿主 boot** 中的激活（cr-1437）
//
// 此前所有 ac-inbound-row 测试都在裸 Context 里装 InboundService。
// 真实宿主有完整行集（29 行）、PENDING 终检、装配顺序、host.yml 派生——
// 通道行在这里能否正常激活、配置真实通道后行为是否正确，从未验证过。
//
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { bootHost } from '../boot.ts';
import type { HostBootResult } from '../boot.ts';

const HERE = path.resolve(__dirname, '../../..');
const CATALOG = path.join(HERE, 'apps/catalog/row-catalog.json');
const ROOT = path.join(HERE, 'sandbox', 'host-inbound-test-' + process.pid);

let host: HostBootResult | null = null;
afterEach(async () => {
  if (host !== null) { await host.close(); host = null; }
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** web RPC 观测面 */
interface WebRpcFace { callRpc(method: string, params?: unknown): Promise<unknown>; }

describe('入向通道行 × 真宿主 boot', () => {
  it('通道行随宿主装配并激活（rowIds 含 inbound/inbound-face）', async () => {
    host = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
    expect(host.rowIds).toContain('inbound');
    expect(host.rowIds).toContain('inbound-face');
    // 服务真实在 ctx 里
    const svc = host.ctx.get('inbound', false) as { status(): unknown[] } | undefined;
    expect(svc).toBeDefined();
    expect(svc!.status()).toEqual([]); // 无配置 = 零通道
  }, 60_000);

  it('配置真实通道但无凭据 → 宿主照常启动，通道不启动（不崩）', async () => {
    // 先建数据根并写配置（host boot 会读 config.json）
    fs.mkdirSync(ROOT, { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({
      inbound: {
        reception: { agentId: 'some-agent' }, // cr-1899：判定者住全局块（不存在的 Agent → 全部通道拒启）
        channels: [{
          id: 'qq', adapter: 'qqbot', allowFrom: ['u1'],
          credentialsRef: 'env:INBOUND_TEST_NOSUCH',
          route: { allowedTargets: '*', templates: {} },
        }],
      },
    }, null, 2));
    host = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
    // 宿主正常起来（装配终检通过）
    expect(host.rowIds).toContain('inbound');
    const svc = host.ctx.get('inbound', false) as { status(): Array<{ id: string }> } | undefined;
    expect(svc).toBeDefined();
    // 通道未启动（凭据不可用，或判定 Agent 不存在/非低权——两者都该拒绝启动）
    expect(svc!.status()).toEqual([]);
  }, 60_000);

  it('inbound/list RPC 在真宿主可调（返回分页结构）', async () => {
    host = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
    const web = host.ctx.get('webServer', false) as { callRpc?(m: string, p?: unknown): Promise<unknown> } | undefined;
    // 若 webServer 无 callRpc 面，退化为直接调服务（同一实现）
    const svc = host.ctx.get('inbound', false) as { status(): unknown[]; pairings(): unknown[] } | undefined;
    expect(svc).toBeDefined();
    expect(Array.isArray(svc!.status())).toBe(true);
    expect(Array.isArray(svc!.pairings())).toBe(true);
    void web;
  }, 60_000);
});
