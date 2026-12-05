// ============================================================
// ac-inbound-row config 解析单测（cr-1404 P2）：§8 配置面——
// 缺省值、非法通道跳过（fail-soft）、白名单/路由/模板/凭据解析。
// ============================================================
import { describe, it, expect } from 'vitest';
import { credentialsOf, parseInboundConfig, type InboundChannelConfig } from '../src/config.ts';

describe('parseInboundConfig', () => {
  it('空/非法输入 → 零通道（装配安全）', () => {
    expect(parseInboundConfig(undefined).channels).toEqual([]);
    expect(parseInboundConfig({}).channels).toEqual([]);
    expect(parseInboundConfig({ channels: 'nope' }).channels).toEqual([]);
  });

  it('缺必需键的通道跳过（id/adapter/receptionAgentId）', () => {
    const cfg = parseInboundConfig({ channels: [{ id: 'qq' }, { adapter: 'qqbot' }, { id: 'qq', adapter: 'qqbot' }] });
    expect(cfg.channels).toEqual([]);
  });

  it('完整通道：缺省值补齐', () => {
    const cfg = parseInboundConfig({ channels: [{ id: 'qq', adapter: 'qqbot', receptionAgentId: 'admin', allowFrom: ['u1'] }] });
    expect(cfg.channels).toHaveLength(1);
    const c = cfg.channels[0];
    expect(c.enabled).toBe(true);
    expect(c.receptionTimeoutMs).toBe(120_000);
    expect(c.pendingTimeoutMs).toBe(1_800_000);
    expect(c.maxReplyChars).toBe(1400);
    expect(c.route.maxApprovalTier).toBe('allow-sandbox');
  });

  it('显式值覆盖缺省；enabled:false 保留但关闭', () => {
    const cfg = parseInboundConfig({ channels: [{
      id: 'qq', adapter: 'qqbot', receptionAgentId: 'admin', enabled: false,
      allowFrom: ['u1', 42, ''], receptionTimeoutMs: 60_000, maxReplyChars: 500,
    }] });
    const c = cfg.channels[0];
    expect(c.enabled).toBe(false);
    expect(c.allowFrom).toEqual(['u1']); // 非字符串过滤
    expect(c.receptionTimeoutMs).toBe(60_000);
    expect(c.maxReplyChars).toBe(500);
  });

  it('路由面：allowedTargets 星号/清单 + 模板物化', () => {
    const star = parseInboundConfig({ channels: [{ id: 'qq', adapter: 'qqbot', receptionAgentId: 'a', route: { allowedTargets: '*' } }] });
    expect(star.channels[0].route.allowedTargets).toBe('*');
    const list = parseInboundConfig({ channels: [{ id: 'qq', adapter: 'qqbot', receptionAgentId: 'a',
      route: { allowedTargets: ['work', 7], templates: { work: { model: 'x@y', approval: 'ask', tools: ['fs-tools', 9], levels: { browser: 'observe' } } } } }] });
    expect(list.channels[0].route.allowedTargets).toEqual(['work']);
    // cr-1499：合法值保留 + 诊断（非字符串 tools 项 → invalid；未实现字段
    // model/tools/levels → unsupported）——dispatch 时 fail-loud 拒绝。
    expect(list.channels[0].route.templates.work).toEqual({
      model: 'x@y', approval: 'ask', tools: ['fs-tools'], levels: { browser: 'observe' },
      invalid: ['tools'],
      unsupported: ['model', 'tools', 'levels'],
    });
  });

  it('cr-1499 模板扩展字段：workspace/agent/target 别名/digest/outputLimit', () => {
    const cfg = parseInboundConfig({ channels: [{ id: 'qq', adapter: 'qqbot', receptionAgentId: 'a',
      route: { templates: {
        dev: { approval: 'allow-sandbox', workspace: 'ws-main', agent: 'worker', digest: true, outputLimit: 800 },
        alias: { target: 'worker2' },
      } } }] });
    expect(cfg.channels[0].route.templates.dev).toEqual({
      approval: 'allow-sandbox', workspace: 'ws-main', agent: 'worker', digest: true, outputLimit: 800,
    });
    expect(cfg.channels[0].route.templates.alias).toEqual({ agent: 'worker2' });
  });

  it('cr-1499 模板非法/未知字段进诊断（不静默丢弃）', () => {
    const cfg = parseInboundConfig({ channels: [{ id: 'qq', adapter: 'qqbot', receptionAgentId: 'a',
      route: { templates: {
        bad: { workspace: 42, agent: '', digest: 'yes', outputLimit: -1, workspcae: 'x' },
        conflict: { agent: 'a1', target: 'a2' },
      } } }] });
    const bad = cfg.channels[0].route.templates.bad!;
    expect(bad.invalid).toEqual(expect.arrayContaining(['workspace', 'agent', 'digest', 'outputLimit']));
    expect(bad.unknown).toEqual(['workspcae']);
    expect(cfg.channels[0].route.templates.conflict!.invalid).toEqual(['agent/target']);
  });

  it('defaultTarget 只保留已知键', () => {
    const cfg = parseInboundConfig({ channels: [{ id: 'qq', adapter: 'qqbot', receptionAgentId: 'a',
      route: { defaultTarget: { pair: 'admin', junk: 1 } } }] });
    expect(cfg.channels[0].route.defaultTarget).toEqual({ pair: 'admin' });
  });
});

describe('credentialsOf', () => {
  const base = (over: Partial<InboundChannelConfig>): InboundChannelConfig => ({
    id: 'qq', adapter: 'qqbot', enabled: true, receptionAgentId: 'a', allowFrom: [],
    receptionTimeoutMs: 1, pendingTimeoutMs: 1, maxReplyChars: 1, maxRepliesPerPending: 1,
    route: { allowedTargets: '*', maxApprovalTier: 'allow-sandbox', templates: {} }, ...over,
  });

  it('内联凭据优先', () => {
    expect(credentialsOf(base({ credentials: { appId: 'id', clientSecret: 'sec' } }))).toEqual({ appId: 'id', clientSecret: 'sec' });
  });

  it('env:<PREFIX> 形态', () => {
    process.env.TESTQQ_APP_ID = 'env-id';
    process.env.TESTQQ_CLIENT_SECRET = 'env-sec';
    expect(credentialsOf(base({ credentialsRef: 'env:TESTQQ' }))).toEqual({ appId: 'env-id', clientSecret: 'env-sec' });
    delete process.env.TESTQQ_APP_ID;
    delete process.env.TESTQQ_CLIENT_SECRET;
  });

  it('都不命中 → null（通道不启动）', () => {
    expect(credentialsOf(base({ credentialsRef: 'env:NOPE' }))).toBeNull();
    expect(credentialsOf(base({}))).toBeNull();
  });
});

describe('ticketLedger（cr-1599 任务账开关）', () => {
  it('缺省开（未配置 = undefined）；配置了对象才落键；enabled 非布尔按缺省开（fail-soft）', () => {
    const parse = (ticketLedger: unknown) => parseInboundConfig({ channels: [{ id: 'q', adapter: 'qqbot', receptionAgentId: 'x', ticketLedger }] }).channels[0].ticketLedger;
    expect(parse(undefined)).toBeUndefined();
    expect(parse('nope')).toBeUndefined();
    expect(parse({ enabled: false })).toEqual({ enabled: false });
    expect(parse({ enabled: true })).toEqual({ enabled: true });
    expect(parse({ enabled: 'no' })).toEqual({ enabled: true });
    expect(parse({})).toEqual({ enabled: true });
  });
});

describe('receptionTools（cr-1437 前台能力面固化）', () => {
  it('数组入 + 非法项滤除；未配 undefined', () => {
    const a = parseInboundConfig({ channels: [{ id: 'qq', adapter: 'qqbot', receptionAgentId: 'x',
      receptionTools: ['dispatch', 42, '', 'conversations'] }] });
    expect(a.channels[0].receptionTools).toEqual(['dispatch', 'conversations']);
    const b = parseInboundConfig({ channels: [{ id: 'q2', adapter: 'qqbot', receptionAgentId: 'x' }] });
    expect(b.channels[0].receptionTools).toBeUndefined();
  });

  it('空数组视同未配（走投递处缺省）', () => {
    const c = parseInboundConfig({ channels: [{ id: 'q3', adapter: 'qqbot', receptionAgentId: 'x', receptionTools: [] }] });
    expect(c.channels[0].receptionTools).toBeUndefined();
  });
});
