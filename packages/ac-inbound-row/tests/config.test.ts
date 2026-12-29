// ============================================================
// ac-inbound-row config 解析单测：缺省值、非法通道跳过（fail-soft）、
// 白名单/路由/模板/凭据解析；全局判定职位块 inbound.reception
// （缺席 / 非法 → undefined + 诊断）与通道级废弃键告警。
// ============================================================
import { describe, it, expect } from 'vitest';
import { credentialsOf, parseInboundConfig, type InboundChannelConfig } from '../src/config.ts';

const RECEPTION = { agentId: 'admin' };

describe('parseInboundConfig · 全局判定职位块', () => {
  it('缺席 / agentId 非法 / 非对象 → reception undefined + 诊断（行侧全部通道拒启）', () => {
    const none = parseInboundConfig({ channels: [{ id: 'qq', adapter: 'qqbot' }] });
    expect(none.reception).toBeUndefined();
    expect(none.diagnostics.join('\n')).toContain('inbound.reception 缺席');
    expect(none.channels).toHaveLength(1); // 通道照常解析（拒启是行侧按职位缺席决定）
    const badAgent = parseInboundConfig({ reception: { agentId: '' }, channels: [] });
    expect(badAgent.reception).toBeUndefined();
    expect(badAgent.diagnostics.join('\n')).toContain('agentId 缺席或非法');
    expect(parseInboundConfig({ reception: 'nope' }).reception).toBeUndefined();
    expect(parseInboundConfig({ reception: ['x'] }).diagnostics.join('\n')).toContain('非对象');
  });

  it('块键：agentId 必填；timezone 可选；tools / workspace 已退役（在场即诊断、值被忽略，cr-2169）；未知键进诊断', () => {
    const full = parseInboundConfig({ reception: { agentId: 'admin', tools: ['dispatch_task'], workspace: 'ws-hb', timezone: 'Asia/Tokyo', toolz: 1 } });
    expect(full.reception).toEqual({ agentId: 'admin', timezone: 'Asia/Tokyo' });
    expect(full.diagnostics).toEqual([
      '全局块 inbound.reception.tools 已退役——判定工具面由系统指定（DEFAULT_RECEPTION_TOOLS），值被忽略',
      '全局块 inbound.reception.workspace 已退役——判定工作区由系统指定（<数据根>/reception-workspace，手册放其 skills/），值被忽略',
      '全局块 inbound.reception 含未知键 toolz（已忽略）',
    ]);
    expect(parseInboundConfig({ reception: { agentId: 'admin' } }).reception).toEqual({ agentId: 'admin' });
    expect(parseInboundConfig({ reception: { agentId: 'admin' } }).diagnostics).toEqual([]);
  });

  it('通道级废弃键在场 → 诊断列键（不静默）、值被忽略、通道照常解析', () => {
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'qq', adapter: 'qqbot',
      receptionAgentId: 'boss', receptionTools: ['fs-tools'], receptionWorkspace: 'ws-x', timezone: 'UTC', userIsolation: true, allowFrom: ['u1'] }] });
    expect(cfg.channels[0]).not.toHaveProperty('receptionAgentId');
    expect(cfg.channels[0]).not.toHaveProperty('receptionTools');
    expect(cfg.channels[0]).not.toHaveProperty('receptionWorkspace');
    expect(cfg.channels[0]).not.toHaveProperty('timezone');
    expect(cfg.channels[0]).not.toHaveProperty('userIsolation');
    expect(cfg.channels[0].allowFrom).toEqual(['u1']);
    expect(cfg.diagnostics).toHaveLength(1);
    for (const k of ['receptionAgentId', 'receptionTools', 'receptionWorkspace', 'timezone', 'userIsolation']) {
      expect(cfg.diagnostics[0]).toContain(k);
    }
    expect(cfg.diagnostics[0]).toContain('通道 qq');
  });
});

describe('parseInboundConfig · 通道', () => {
  it('system 通道 allowFrom 缺省 = [system]（入口封闭——只有宿主内部源从它进来）；显式配置以配置为准；其余适配器缺省仍空（fail-closed）', () => {
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [
      { id: 'alerts', adapter: 'system' },
      { id: 'alerts-2', adapter: 'system', allowFrom: ['x'] },
      { id: 'qq', adapter: 'qqbot' },
    ] });
    expect(cfg.channels.map((c) => c.allowFrom)).toEqual([['system'], ['x'], []]);
    expect(cfg.diagnostics).toEqual([]);
  });
  it('空/非法输入 → 零通道（装配安全）', () => {
    expect(parseInboundConfig(undefined).channels).toEqual([]);
    expect(parseInboundConfig({}).channels).toEqual([]);
    expect(parseInboundConfig({ channels: 'nope' }).channels).toEqual([]);
  });

  it('缺 id / adapter 的通道跳过（判定者住全局块，不是通道必需键）', () => {
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'qq' }, { adapter: 'qqbot' }, { id: 'qq', adapter: 'qqbot' }] });
    expect(cfg.channels.map((c) => c.id)).toEqual(['qq']);
  });

  it('完整通道：缺省值补齐', () => {
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'qq', adapter: 'qqbot', allowFrom: ['u1'] }] });
    expect(cfg.channels).toHaveLength(1);
    const c = cfg.channels[0];
    expect(c.enabled).toBe(true);
    expect(c.receptionTimeoutMs).toBe(120_000);
    expect(c.pendingTimeoutMs).toBe(1_800_000);
    expect(c.maxReplyChars).toBe(1400);
    expect(c.route.maxApprovalTier).toBe('allow-sandbox');
  });

  it('显式值覆盖缺省；enabled:false 保留但关闭', () => {
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [{
      id: 'qq', adapter: 'qqbot', enabled: false,
      allowFrom: ['u1', 42, ''], receptionTimeoutMs: 60_000, maxReplyChars: 500,
    }] });
    const c = cfg.channels[0];
    expect(c.enabled).toBe(false);
    expect(c.allowFrom).toEqual(['u1']); // 非字符串过滤
    expect(c.receptionTimeoutMs).toBe(60_000);
    expect(c.maxReplyChars).toBe(500);
  });

  it('路由面：allowedTargets 星号/清单 + 模板物化', () => {
    const star = parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'qq', adapter: 'qqbot', route: { allowedTargets: '*' } }] });
    expect(star.channels[0].route.allowedTargets).toBe('*');
    const list = parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'qq', adapter: 'qqbot',
      route: { allowedTargets: ['work', 7], templates: { work: { model: 'x@y', approval: 'ask', tools: ['fs-tools', 9], levels: { browser: 'observe' } } } } }] });
    expect(list.channels[0].route.allowedTargets).toEqual(['work']);
    // 合法值保留 + 诊断（非字符串 tools 项 → invalid；未实现字段
    // tools/levels → unsupported）——dispatch_task 时 fail-loud 拒绝。model 是生效字段
    // （模板级模型选择；连接 / 清单校验在派发闸③，非解析期）。
    expect(list.channels[0].route.templates.work).toEqual({
      model: 'x@y', approval: 'ask', tools: ['fs-tools'], levels: { browser: 'observe' },
      invalid: ['tools'],
      unsupported: ['tools', 'levels'],
    });
  });

  it('模板扩展字段：workspace/agent/target 别名/digest/outputLimit', () => {
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'qq', adapter: 'qqbot',
      route: { templates: {
        dev: { approval: 'allow-sandbox', workspace: 'ws-main', agent: 'worker', digest: true, outputLimit: 800 },
        alias: { target: 'worker2' },
      } } }] });
    expect(cfg.channels[0].route.templates.dev).toEqual({
      approval: 'allow-sandbox', workspace: 'ws-main', agent: 'worker', digest: true, outputLimit: 800,
    });
    expect(cfg.channels[0].route.templates.alias).toEqual({ agent: 'worker2' });
  });

  it('模板非法/未知字段进诊断（不静默丢弃）', () => {
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'qq', adapter: 'qqbot',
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
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'qq', adapter: 'qqbot',
      route: { defaultTarget: { pair: 'admin', junk: 1 } } }] });
    expect(cfg.channels[0].route.defaultTarget).toEqual({ pair: 'admin' });
  });
});

describe('credentialsOf', () => {
describe('egress（出口显式配置）', () => {
  const parse = (egress: unknown, id = 'git') => parseInboundConfig({ reception: RECEPTION,
    channels: [{ id, adapter: 'event-source', allowFrom: ['git'], egress }] });

  it('缺省不落键（行侧按适配器能力解析）；false 原样；{ channel, openid } 规范保留', () => {
    expect(parse(undefined).channels[0]).not.toHaveProperty('egress');
    expect(parse(false).channels[0].egress).toBe(false);
    expect(parse({ channel: 'qqbot', openid: 'alice' }).channels[0].egress).toEqual({ channel: 'qqbot', openid: 'alice' });
    expect(parse(null).channels[0]).not.toHaveProperty('egress');
  });

  it('非法形态（缺 openid / 空通道 / 字符串 / 数组 / 布尔 true）→ 诊断 + 通道跳过（fail-closed）', () => {
    for (const bad of [{ channel: 'qqbot' }, { channel: '', openid: 'x' }, 'qqbot', ['qqbot'], true, 42]) {
      const cfg = parse(bad);
      expect(cfg.channels).toHaveLength(0);
      expect(cfg.diagnostics.join('\n')).toContain('egress');
    }
  });

  it('指向自身通道 → 诊断 + 跳过（self 出口不需要配置——防「配了以为转送、实际回本通道」）', () => {
    const cfg = parse({ channel: 'git', openid: 'x' });
    expect(cfg.channels).toHaveLength(0);
    expect(cfg.diagnostics[0]).toContain('指向自身');
  });
});
  const base = (over: Partial<InboundChannelConfig>): InboundChannelConfig => ({
    id: 'qq', adapter: 'qqbot', enabled: true, allowFrom: [],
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

describe('ticketLedger（任务账开关）', () => {
  it('缺省开（未配置 = undefined）；配置了对象才落键；enabled 非布尔按缺省开（fail-soft）', () => {
    const parse = (ticketLedger: unknown) => parseInboundConfig({ reception: RECEPTION, channels: [{ id: 'q', adapter: 'qqbot', ticketLedger }] }).channels[0].ticketLedger;
    expect(parse(undefined)).toBeUndefined();
    expect(parse('nope')).toBeUndefined();
    expect(parse({ enabled: false })).toEqual({ enabled: false });
    expect(parse({ enabled: true })).toEqual({ enabled: true });
    expect(parse({ enabled: 'no' })).toEqual({ enabled: true });
    expect(parse({})).toEqual({ enabled: true });
  });
});
