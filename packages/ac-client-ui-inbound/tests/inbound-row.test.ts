// ============================================================
// inbound-row.test.ts —— 前端行契约 + 跨包对账锁（node 环境）
// 宿主半边零副作用；席位贡献形态；写面只动 inbound.channels（判定职位 /
// 总开关是声明键，归 ui-settings 共用件写）；词汇与缺省值与 ac-inbound-row 源同词。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Context, type Fiber } from '@agentchat/cordis';
import * as row from '../src/index.ts';
import { APPROVAL_TIERS, DIGEST_MODES } from '../client/channelModel.ts';

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');

async function loadRow(ctx: Context): Promise<Fiber> {
  const plug = ctx.plugin as unknown as (p: unknown, c?: unknown) => Promise<Fiber> & Fiber;
  return plug(row, undefined);
}

describe('ac-client-ui-inbound 宿主半边（零功能行）', () => {
  it('行装载/卸载零副作用（apply 空实现，无宿主面注册）', async () => {
    const ctx = new Context();
    const fiber = await loadRow(ctx);
    await fiber.dispose();
  });

  it('extension 自述形状（extension-catalog 聚合面契约）', () => {
    expect(row.extension.name).toBe(row.extension.name.trim());
    expect(row.extension.label.length).toBeGreaterThan(0);
    expect(row.extension.automatic).toBe(true);
  });
});

describe('席位贡献与写面对账', () => {
  it('settings:section 贡献 inbound 节：section 与 ac-inbound-row 节声明同 id、order 同轴 22', () => {
    const src = read('../client/index.ts');
    expect(src).toContain("section: 'inbound'");
    expect(src).toContain('order: 22');
    expect(src).toContain("id: 'webui-domain-inbound.channels'");
    // 节声明是摘掉本行后的兜底叶——两处 order 须同轴（左树位置不因行装卸跳动）
    const decl = read('../../ac-inbound-row/src/global-config.ts');
    expect(decl).toContain("{ id: 'inbound', label: '入向通道', order: 22");
  });

  it('写面只动 inbound.channels（config/set 单键整值）；声明键（reception / enabled）不经本行写', () => {
    const api = read('../client/inboundApi.ts');
    expect(api.match(/callGuarded\('config\/set'/g)).toHaveLength(1);
    expect(api).toContain("key: 'inbound.channels'");
    expect(api).not.toContain('inbound.reception');
    expect(api).not.toContain('settings.inbound.enabled');
    expect(api).toContain("rpc.call<InboundChannelsView>('inbound/channels')");
    const host = read('../client/InboundChannelsHost.vue');
    expect(host).not.toContain("'config/set'");
    expect(host).not.toContain("'config/delete'");
  });

  it('词汇与缺省值与 ac-inbound-row 源同词（档位 / 终稿模式 / 合并窗口与上限）', () => {
    const svc = read('../../ac-inbound-row/src/service.ts');
    const cfg = read('../../ac-inbound-row/src/config.ts');
    const tiers = /const APPROVAL_TIERS = \[([^\]]+)\]/.exec(svc)?.[1] ?? '';
    for (const t of APPROVAL_TIERS) expect(tiers).toContain("'" + t + "'");
    for (const m of DIGEST_MODES) expect(cfg).toContain("'" + m + "'");
    expect(svc).toContain('const DEFAULT_MERGE_WINDOW_MS = 1_200');
    expect(svc).toContain('const DEFAULT_MERGE_MAX = 5');
    // 声明缺省 / 表单 placeholder 单源：通道级行为参数缺省住 config.ts CHANNEL_DEFAULTS
    expect(cfg).toContain('export const CHANNEL_DEFAULTS');
    // 判定工具面 / 判定工作区由系统指定（cr-2169）：不进声明面，常量住 config.ts
    const decl = read('../../ac-inbound-row/src/global-config.ts');
    expect(decl).not.toContain('inbound.reception.tools');
    expect(decl).not.toContain('inbound.reception.workspace');
    expect(cfg).toContain('export const RECEPTION_WORKSPACE_ID');
  });
});
