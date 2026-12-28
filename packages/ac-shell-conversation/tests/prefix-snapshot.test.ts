// ============================================================
// prefix-snapshot.test.ts —— singles system prompt 物化：物化 / 冻结 / 重算触发（仅 model）/
// 注入文本措辞锁定 / 幂等 / 崩溃窗口 / 非 singles 不激活 / 预览镜像 / 指纹缺 model
// 红线（快照 ENV_MODEL 与 request.model 一致）。
// 夹具：真 cordis 树（复用 service.test.ts 形态）× .singles-registry.json 直投
// （SinglesShim 同款判定面）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import type { LoopRunRequest } from 'ac-agent-loop';
import { makeLedgerRow, readLedger } from 'ac-ledger';
// SinglesShim 同款判定面（ac-host-face-client 提供；测试树显式注册——真实壳行集恒有）
class SinglesShim extends Service {
  private dataRoot: string;
  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'singles');
    this.dataRoot = dataRoot;
  }
  get(conversationId: string): unknown {
    try {
      // 对齐生产 SinglesShim（ac-host-face-client）：注册表住 meta/sessions/
      const raw = JSON.parse(fs.readFileSync(
        path.join(this.dataRoot, 'meta', 'sessions', '.singles-registry.json'), 'utf-8'),
      ) as { entries?: Record<string, unknown> };
      return raw.entries !== undefined && conversationId in raw.entries ? { id: conversationId } : undefined;
    } catch {
      return undefined;
    }
  }
}
/** conv-settings 读面垫片（壳内 ConvSettingsShim 同款——直读 <root>/conv-settings/<sid>.json）。
 *  effective 带人类门（与真实垫片同语义：无人桶恒 {}）——会话模型进 run 装配，
 *  无人桶用例（agent~agent）须走真实门。 */
class ConvSettingsShim extends Service {
  private dataRoot: string;
  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'convSettings');
    this.dataRoot = dataRoot;
  }
  get(conversationId: string): Record<string, string> {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.dataRoot, 'conv-settings', conversationId + '.json'), 'utf-8')) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string' && v !== '') out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }
  effective(conversationId: string): Record<string, string> {
    return humanPresentOf(conversationId) ? this.get(conversationId) : {};
  }
}
import { makeConversationRow, type ConversationService } from 'ac-shell-conversation';
import { makeEnvelope, makeEventEnvelope, type Envelope } from 'ac-envelope-core';
import { readPrefixSnapshot, diffFingerprints, driftedKeysOf } from '../src/prefix-snapshot.ts';
import { writeAgentConfig } from 'ac-agents-core';
import { humanPresentOf } from 'ac-agents';

const ROOT = path.join('sandbox', 'test-prefix-snapshot-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

function seedAgent(agentId: string, extra: Record<string, unknown> = {}): void {
  // v3 写口：seed 走 writeAgentConfig
  writeAgentConfig(ROOT, { id: agentId, model: 'mock-1', ...extra } as import('ac-agents-core').AgentConfig);
}

/** singles 注册表直投（SinglesShim 读面——注册表住 meta/sessions/） */
function seedSingles(sid: string): void {
  const dir = path.join(ROOT, 'meta', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.singles-registry.json'), JSON.stringify({ version: 1, entries: { [sid]: {} } }), 'utf-8');
}

/** conv-settings 直投（ConvSettingsShim 读面） */
function seedConvSettings(sid: string, patch: Record<string, string>): void {
  const dir = path.join(ROOT, 'conv-settings');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, sid + '.json'), JSON.stringify(patch), 'utf-8');
}

/** ctx.workspace 测试垫片（WorkspaceShim 子集——挂载根可变，模拟会话挂载/移除；
 *  基准 / 允许根语义与 ac-shell-rows WorkspaceShim 同构） */
class TestWorkspaceShim extends Service {
  private dataRoot: string;
  mounted: string | null = null;
  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'workspace');
    this.dataRoot = path.resolve(dataRoot); // 生产垫片数据根 boot 期已 resolve
  }
  get root(): string { return this.dataRoot; }
  sandboxWorkdir(agentId?: string, _conversationId?: string): string {
    return this.mounted ?? path.join(this.dataRoot, 'files', agentId ?? 'shared');
  }
  agentWorkdir(agentId?: string): string {
    return path.join(this.dataRoot, 'files', agentId ?? 'shared');
  }
  conversationWorkspaceRoot(): string | null { return this.mounted; }
  sandboxAllowedPaths(): string[] { return this.mounted === null ? [] : [this.mounted]; }
}

interface Boot { ctx: Context; fibers: Fiber[]; conv: ConversationService; sysPrompts: string[]; models: string[]; }

async function bootTree(agentId: string): Promise<Boot> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow]) {
    fibers.push(ctx.plugin(row as never, undefined as never));
  }
  const sysPrompts: string[] = [];
  const models: string[] = [];
  fibers.push(ctx.plugin({
    name: 'mock-provider',
    inject: ['llm'],
    apply(c: Context) {
      c.llm.register('mock', () => ({
        stream: async function* (input: { model?: string; messages: Array<{ role: string; content: string }> }) {
          const sys = input.messages.find((m) => m.role === 'system');
          if (sys) sysPrompts.push(sys.content);
          models.push(input.model ?? '');
          const last = input.messages.filter((m) => m.role === 'user').at(-1);
          yield { delta: '[回复]' };
          yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
        },
      }), { models: ['mock-1', 'mock-2'], visionModels: ['mock-1'] });
    },
  }));
  fibers.push(ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId })));
  fibers.push(ctx.plugin({ name: 'test-singles-shim', apply(c: Context) { new SinglesShim(c, ROOT); } }));
  fibers.push(ctx.plugin({ name: 'test-conv-settings-shim', apply(c: Context) { new ConvSettingsShim(c, ROOT); } }));
  fibers.push(ctx.plugin(makeConversationRow({ dataRoot: ROOT, agentId })));
  for (const f of fibers) await f;
  return { ctx, fibers, conv: ctx.get('conversation', false) as unknown as ConversationService, sysPrompts, models };
}

function msg(sid: string, requestId: string, text: string, model?: string): Envelope {
  // 发信点显式 meta.origin:'direct'（web-api conversation/deliver 同形）
  return makeEnvelope({ uuid: sid, requestId, sender: 'user', to: 'alpha', payload: { text, meta: { origin: 'direct' } }, ...(model !== undefined ? { model } : {}) });
}

const SID = 'sid-snap-1';

describe('singles system prompt 物化', () => {
  it('① 物化：首 run 落 prefix-snapshot.json（段数组 + 指纹）；② 正文域漂移 → ③ 重算：注册面段变化进正文', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { ctx, fibers, conv, sysPrompts } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '第一问'), { fresh: true });
      const snap = readPrefixSnapshot(ROOT, SID);
      expect(snap).not.toBeNull();
      expect(snap!.settingsFingerprint.model).toBe('mock-1');
      // 快照含 ENV_MODEL 段（红线前提）
      expect(snap!.sections.some((s) => s.name === 'ENV_MODEL')).toBe(true);
      const first = sysPrompts[0];
      expect(first).toContain('[模型能力]');
      // 注册面后续变化：新注册一个段（模拟行装卸/描述更新）——sectionTexts
      // 漂移升 ③ 重算：正文域字节变 = KV cache 前缀必死，重算白纸无代价
      // （冻结不动会让懒注册工具三面失明）
      ctx.agentLoop.registerPromptSection({ name: 'TERMINOLOGY', text: '后注册段' }, 'test');
      await conv.receiveEnvelope(msg(SID, 'r2', '第二问'), { fresh: true });
      expect(sysPrompts[1]).not.toBe(first); // 正文已重算（新段进正文）
      expect(sysPrompts[1]).toContain('后注册段');
      // 重算后稳定：再跑一轮不再变（新基线冻结）
      await conv.receiveEnvelope(msg(SID, 'r3', '第三问'), { fresh: true });
      expect(sysPrompts[2]).toBe(sysPrompts[1]);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  // 冻结前缀 = 无 run 事实的基线，带投递契约的机制轮（archive 整理轮
  // meta.deliverable.via=session_digest）**同样吃冻结段**——system 字节与基线轮一致，KV cache
  // 前缀命中；读 run meta 的段在契约轮按快照（基线值）出，载体可见性归机制入站指令（归档请求行正文写明
  // 载体名与调用方式）。契约轮若现场求值则 cacheHit=0：system 在 history 之前，改 system 则其后
  // history 缓存一并失效。
  it('带投递契约的机制轮吃冻结前缀——system 与基线轮字节一致；快照不变、下一用户轮仍冻结', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { ctx, fibers, conv, sysPrompts } = await bootTree('alpha');
    try {
      // 读 run 事实的段（PTC_SDK 投影轴同形——载体按 meta.deliverable.via 进出）
      const carrierText = (req: { meta?: Record<string, unknown> }) => '载体面:' + ((req.meta?.deliverable as { via?: string } | undefined)?.via ?? 'none');
      ctx.agentLoop.registerPromptSection({ name: 'GUIDELINES_ASK', text: carrierText }, 'test');
      await conv.receiveEnvelope(msg(SID, 'r1', '第一问'), { fresh: true });
      expect(sysPrompts[0]).toContain('载体面:none');
      expect(readPrefixSnapshot(ROOT, SID)!.sections.find((s) => s.name === 'GUIDELINES_ASK')!.text).toBe('载体面:none');
      // 整理轮形态：事件信封 payload.meta 带 deliverable（archive requestReview 的 deliver 同形）
      await conv.receiveEnvelope(makeEventEnvelope({ uuid: SID, requestId: 'archive-run-1', to: 'alpha', origin: 'archive', text: '整理', delivery: 'steer', payload: { meta: { origin: 'archive', deliverable: { kind: 'summary', via: 'session_digest', stop: true } } } }), { fresh: true });
      // 契约轮 system = 基线轮 system（逐字节）——读 run meta 的段不吃本轮值，前缀稳定
      expect(sysPrompts[1]).toBe(sysPrompts[0]);
      expect(sysPrompts[1]).toContain('载体面:none');
      // 快照基线不动（指纹无 meta 维度，契约轮不重算不重写）；下一用户轮仍吃冻结前缀
      expect(readPrefixSnapshot(ROOT, SID)!.sections.find((s) => s.name === 'GUIDELINES_ASK')!.text).toBe('载体面:none');
      await conv.receiveEnvelope(msg(SID, 'r2', '第二问'), { fresh: true });
      expect(sysPrompts[2]).toBe(sysPrompts[1]);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });


  it('③ 重算：仅 provider/model 变化触发快照重写（缓存域必死白纸）；非 model 变化不重写', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { fibers, conv, sysPrompts } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      const created1 = readPrefixSnapshot(ROOT, SID)!.createdAt;
      // toolMode 覆盖（非 model 变化）：通知行 + 指纹更新，正文不重写
      seedConvSettings(SID, { toolMode: 'tc-programmatic' });
      await conv.receiveEnvelope(msg(SID, 'r2', '问二'), { fresh: true });
      const snap2 = readPrefixSnapshot(ROOT, SID)!;
      expect(snap2.createdAt).toBe(created1); // 正文未重写（createdAt 不变）
      expect(snap2.settingsFingerprint.toolMode).toBe('tc-programmatic');
      // model 切换：快照重写（createdAt 更新），ENV_MODEL 重算
      await conv.receiveEnvelope(msg(SID, 'r3', '问三', 'mock-2'), { fresh: true });
      const snap3 = readPrefixSnapshot(ROOT, SID)!;
      expect(snap3.createdAt).not.toBe(created1);
      expect(snap3.settingsFingerprint.model).toBe('mock-2');
      // 重算后 system 变化（ENV_MODEL 已按新模型重算——此处 mock 无 vision 元数据，断言指纹域）
      expect(sysPrompts.length).toBe(3);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  it('④ 注入：toolMode 切换落 context+event 通知行（label=会话设置变更）且消息天然自带；幂等键收敛重放', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { fibers, conv, sysPrompts } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      seedConvSettings(SID, { toolMode: 'tc-programmatic' });
      await conv.receiveEnvelope(msg(SID, 'r2', '问二'), { fresh: true });
      // 通知行落账（本 run 消息复读即含）
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', SID)).rows;
      const notices = rows.filter((r) => r.role === 'context' && r.source === 'event');
      expect(notices.length).toBe(1);
      expect(notices[0].label).toBe('会话设置变更');
      expect(notices[0].content).toContain('[会话设置] 工具调用模式已切换：程序化——一切工具调用经 run_code 编排完成，不再逐个直调。');
      // 本 run messages 自带（无需 splice）——sysPrompt 之后的 user 尾消息含通知文本
      expect(sysPrompts.length).toBe(2);
      // 指纹已更新：同状态下再跑（无变化）不再落通知
      await conv.receiveEnvelope(msg(SID, 'r3', '问三'), { fresh: true });
      const rows2 = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', SID)).rows;
      expect(rows2.filter((r) => r.role === 'context' && r.source === 'event').length).toBe(1);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  it('注入措辞锁定（diffFingerprints 纯函数——tier/elevation 合并为 access 单类；新指纹无 access 键）', () => {
    const base: Record<string, string> = {
      provider: '', model: 'm', tools: 'read,write', toolMode: 'tc-base', browserTier: '',
      workspace: '', ptcSdk: 'h1', skills: '',
    };
    // #1 工具集（tools 漂移升 ③ 重算抢先，零通知）
    expect(diffFingerprints(base, { ...base, tools: 'read' }, { defaultWorkdir: '/w' }).notices)
      .toEqual([]);
    // #2 toolMode →tc-programmatic / →tc-none / →tc-base 恢复
    expect(diffFingerprints(base, { ...base, toolMode: 'tc-programmatic' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 工具调用模式已切换：程序化——一切工具调用经 run_code 编排完成，不再逐个直调。']);
    expect(diffFingerprints(base, { ...base, toolMode: 'tc-none' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 工具调用模式已切换：工具已全部停用，纯对话。']);
    expect(diffFingerprints({ ...base, toolMode: 'tc-programmatic' }, base, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 工具调用模式已恢复工具直调。']);
    // #3 browserTier 降档 / disabled
    expect(diffFingerprints({ ...base, browserTier: 'manipulate' }, { ...base, browserTier: 'observe' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 浏览器能力档位已调整：manipulate → observe（交互动作不再可用）。']);
    expect(diffFingerprints({ ...base, browserTier: 'observe' }, { ...base, browserTier: 'disabled' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 浏览器工具本会话已停用。']);
    expect(diffFingerprints({ ...base, browserTier: 'disabled' }, { ...base, browserTier: 'observe' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 浏览器工具已恢复可用（档位 observe）。']);
    // #4 issueSubmit（非指纹键，无消费面）：存量快照旧键变化不产生通知
    expect(diffFingerprints({ ...base, issueSubmit: 'disabled' }, base, { defaultWorkdir: '/w' }).notices)
      .toEqual([]);
    // #5 workspace 切换 / 移除
    expect(diffFingerprints({ ...base, workspace: '/old' }, { ...base, workspace: '/new' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 工作区已切换：/old → /new。']);
    expect(diffFingerprints({ ...base, workspace: '/old' }, base, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 工作区已移除，回到默认工作目录 /w。']);
    // #6 技能卸载（装载不注入）
    expect(diffFingerprints({ ...base, skills: 'a,b' }, { ...base, skills: 'b' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 技能 a 已卸载，其指引不再适用。']);
    expect(diffFingerprints({ ...base, skills: 'b' }, { ...base, skills: 'a,b' }, { defaultWorkdir: '/w' }).notices)
      .toEqual([]);
    // #7 安全档位（仅存量快照迁移：旧值在场 → 新缺键，一次性通知；两边缺席零噪声）
    expect(diffFingerprints({ ...base, access: 'full-access' }, base, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 安全档位已调整：full-access → 默认，部分工具调用将需要授权。']);
    expect(diffFingerprints(base, base, { defaultWorkdir: '/w' }).notices)
      .toEqual([]);
    // #9 PTC_SDK 漂移（ptcSdk 漂移升 ③ 重算抢先，零通知）
    expect(diffFingerprints({ ...base, ptcSdk: 'h1' }, { ...base, ptcSdk: 'h2' }, { defaultWorkdir: '/w' }).notices)
      .toEqual([]);
    // #10 扩展键
    expect(diffFingerprints(base, { ...base, 'ext.ui-theme': 'dark' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] ui-theme 已变化：无 → dark。']);
    // #7 审批档位（ENV_APPROVAL 段正文 approval 键）：变化携带新正文；存量无键首见不发
    expect(diffFingerprints({ ...base, approval: '[审批档位] 本会话生效 ask。' }, { ...base, approval: '[审批档位] 本会话生效 allow。' }, { defaultWorkdir: '/w' }).notices)
      .toEqual(['[会话设置] 审批档位已变化，以当前为准：[审批档位] 本会话生效 allow。']);
    expect(diffFingerprints(base, { ...base, approval: '[审批档位] 本会话生效 ask。' }, { defaultWorkdir: '/w' }).notices)
      .toEqual([]);
    // 存量 ext.approval（cr-2133 前会话键进 ext）不进 #10 通用模板——由 #7 承接；否则物化时
    // ENV_APPROVAL 为空段的存量快照（不触发 ③）会发「approval 已变化：X → 无」噪声
    expect(diffFingerprints({ ...base, 'ext.approval': 'allow-full' }, base, { defaultWorkdir: '/w' }).notices).toEqual([]);
    // 合并规则：多项变化 → 多句并列（一条 context 行）
    const multi = diffFingerprints(base, { ...base, tools: 'read', browserTier: 'disabled' }, { defaultWorkdir: '/w' });
    expect(multi.notices.length).toBe(1);
    // toolMode 连带的清单变化归 toolMode 一句
    const modeAndTools = diffFingerprints(base, { ...base, toolMode: 'tc-none', tools: '' }, { defaultWorkdir: '/w' });
    expect(modeAndTools.notices).toEqual(['[会话设置] 工具调用模式已切换：工具已全部停用，纯对话。']);
  });

  it('崩溃窗口与幂等：落账后崩（指纹未更新）→ 重放落同内容行（requestId 幂等键收敛冗余）', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      seedConvSettings(SID, { browserTier: 'disabled' });
      // 模拟「落账后崩」：手动预置同内容通知行 + 保持指纹陈旧
      const snap0 = readPrefixSnapshot(ROOT, SID)!;
      const d = diffFingerprints(snap0.settingsFingerprint, { ...snap0.settingsFingerprint, browserTier: 'disabled' }, { defaultWorkdir: '/w' });
      expect(d.notices.length).toBe(1);
      // requestId 由内容对（旧指纹|新指纹）决定——确定性幂等键
      const d2 = diffFingerprints(snap0.settingsFingerprint, { ...snap0.settingsFingerprint, browserTier: 'disabled' }, { defaultWorkdir: '/w' });
      expect(d2.requestId).toBe(d.requestId);
      // 实跑：通知行落账（deliverRow 的 writer admission 幂等——同 requestId 不重复）
      await conv.receiveEnvelope(msg(SID, 'r2', '问二'), { fresh: true });
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', SID)).rows;
      expect(rows.filter((r) => r.role === 'context' && r.source === 'event').length).toBe(1);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  it('非 singles 不激活：无注册表命中 = 无快照、无通知行；子域（child）同样不激活', async () => {
    seedAgent('alpha');
    const { fibers, conv, sysPrompts } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg('u-pair-1', 'r1', '问一'), { fresh: true });
      expect(readPrefixSnapshot(ROOT, 'u-pair-1')).toBeNull();
      expect(sysPrompts.length).toBe(1);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'u-pair-1')).rows;
      expect(rows.filter((r) => r.role === 'context' && r.source === 'event').length).toBe(0);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  it('预览镜像：previewSystemPrompt 读快照（正文域微调不出现在预览；段集新增走注册面）；非 singles 会话预览走注册面', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '第一问'), { fresh: true });
      const p1 = await conv.previewSystemPrompt(SID);
      expect(p1).toContain('[模型能力]'); // ENV_MODEL 段冻结进快照（树上真实段）
      // 注册面新增段 = 段集指纹变 → 预览不镜像旧快照，改走注册面
      //（新段可见；盘上快照不动——③ 重算仍是真实 run 入口的唯一重写通道）
      ctx.agentLoop.registerPromptSection({ name: 'TERMINOLOGY', text: '后注册段' }, 'test');
      const p2 = await conv.previewSystemPrompt(SID);
      expect(p2).not.toBe(p1);
      expect(p2).toContain('后注册段');
      expect(readPrefixSnapshot(ROOT, SID)!.sections.some((s) => s.name === 'TERMINOLOGY')).toBe(false);
      // 真实 run 到来：③ 重算对齐，预览回到镜像快照
      await conv.receiveEnvelope(msg(SID, 'r2', '第二问'), { fresh: true });
      expect(readPrefixSnapshot(ROOT, SID)!.sections.some((s) => s.name === 'TERMINOLOGY')).toBe(true);
      expect(await conv.previewSystemPrompt(SID)).toBe(p2);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  // 预览面陈旧检测：段集 / 段位相对注册面不符 → 预览改走注册面（不落盘）；
  // 正文域微调仍镜像冻结正文（模型此刻看到的）；无指纹键的存量快照按陈旧处理。
  it('快照段位漂移 / 无指纹键存量快照 → 预览走注册面；正文微调仍镜像；判定只读不落盘', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '第一问'), { fresh: true });
      const snap0 = readPrefixSnapshot(ROOT, SID)!;
      const created0 = snap0.createdAt;
      const p0 = await conv.previewSystemPrompt(SID);
      // 正文微调（同段名同段位、仅文本变）：预览仍镜像冻结正文；判定不写盘
      const probe = ctx.agentLoop.registerPromptSection({ name: 'TERMINOLOGY', text: 'v1' }, 'test');
      const p1 = await conv.previewSystemPrompt(SID); // 段集变 → 注册面（含 TERMINOLOGY v1）
      expect(p1).toContain('v1');
      await conv.receiveEnvelope(msg(SID, 'r2', '第二问'), { fresh: true }); // ③ 重算冻结 v1 进快照
      const snap1 = readPrefixSnapshot(ROOT, SID)!;
      expect(snap1.sections.find((s) => s.name === 'TERMINOLOGY')?.text).toBe('v1');
      probe();
      const probe2 = ctx.agentLoop.registerPromptSection({ name: 'TERMINOLOGY', text: 'v2-正文微调' }, 'test');
      const p2 = await conv.previewSystemPrompt(SID);
      expect(p2).toContain('v1'); // 镜像冻结正文（sectionTexts 不在预览判定面）
      expect(p2).not.toContain('v2-正文微调');
      expect(readPrefixSnapshot(ROOT, SID)!.createdAt).toBe(snap1.createdAt); // 只读
      // 段位漂移：同段名改 order → sectionOrders 变 → 预览走注册面
      probe2();
      const probe3 = ctx.agentLoop.registerPromptSection({ name: 'TERMINOLOGY', order: 130, text: 'v3' }, 'test');
      const view = await conv.previewSystemPromptView(SID);
      expect(view.sections.find((s) => s.name === 'TERMINOLOGY')?.order).toBe(130);
      expect(readPrefixSnapshot(ROOT, SID)!.settingsFingerprint.sectionOrders).toBe(snap1.settingsFingerprint.sectionOrders);
      // 存量快照：无 sectionSet / sectionOrders 键 → 按陈旧处理（注册面预览恒安全）
      const legacy = { ...snap1, createdAt: created0, settingsFingerprint: { ...snap1.settingsFingerprint } as Record<string, string> };
      delete legacy.settingsFingerprint.sectionSet;
      delete legacy.settingsFingerprint.sectionOrders;
      fs.writeFileSync(path.join(ROOT, 'meta', 'prefix-snapshots', SID + '.json'), JSON.stringify(legacy));
      expect((await conv.previewSystemPromptView(SID)).sections.some((s) => s.name === 'TERMINOLOGY')).toBe(true);
      probe3();
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  it('存量快照冻结的 DATETIME 段读面剔除——预览不带出旧日期行；真实 run ③ 重算重写盘上快照', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '第一问'), { fresh: true });
      // 模拟旧物化的存量快照：段数组尾部冻结旧日期行，指纹为旧注册面
      const snap = readPrefixSnapshot(ROOT, SID)!;
      const legacy = {
        ...snap,
        sections: [...snap.sections, { name: 'DATETIME', order: 910, text: '[当前时间] 2026-11-16 周一' }],
        settingsFingerprint: { ...snap.settingsFingerprint, sectionTexts: 'legacy-registration-face' },
      };
      fs.writeFileSync(path.join(ROOT, 'meta', 'prefix-snapshots', SID + '.json'), JSON.stringify(legacy));
      expect(readPrefixSnapshot(ROOT, SID)!.sections.some((s) => s.name === 'DATETIME')).toBe(false);
      expect(await conv.previewSystemPrompt(SID)).not.toContain('[当前时间]');
      // 真实 run：指纹 sectionTexts 键变 → ③ 重算，盘上快照被重写（墓碑只兜读面窗口）
      await conv.receiveEnvelope(msg(SID, 'r2', '第二问'), { fresh: true });
      const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'prefix-snapshots', SID + '.json'), 'utf-8')) as { sections: Array<{ name: string }> };
      expect(raw.sections.some((s) => s.name === 'DATETIME')).toBe(false);
      expect(readPrefixSnapshot(ROOT, SID)!.settingsFingerprint.sectionTexts).not.toBe('legacy-registration-face');
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  it('红线：快照指纹缺 model 键 = ENV_MODEL 永久错误——物化必含 model 且与 request.model 一致', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      const snap = readPrefixSnapshot(ROOT, SID)!;
      // 指纹必含 model 键且值 = 生效模型（红线测试锁定）
      expect(typeof snap.settingsFingerprint.model).toBe('string');
      expect(snap.settingsFingerprint.model).toBe('mock-1');
      // 篡改指纹移除 model 键 = 下 run 必触发重算（防御性快照不崩）
      const broken = { ...snap, settingsFingerprint: { ...snap.settingsFingerprint } as Record<string, string> };
      delete broken.settingsFingerprint.model;
      const fsmod = await import('node:fs');
      // 快照落点 meta/prefix-snapshots/<sid>.json（与 meta/sessions/ 分居：
      // 住 sessions 会被宿主 listIds 通配误收成幻影会话）
      fsmod.writeFileSync(path.join(ROOT, 'meta', 'prefix-snapshots', SID + '.json'), JSON.stringify(broken));
      await conv.receiveEnvelope(msg(SID, 'r2', '问二'), { fresh: true });
      expect(readPrefixSnapshot(ROOT, SID)!.settingsFingerprint.model).toBe('mock-1');
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  // run 生效模型 = 信封显式 > 会话模型（conv-settings）> Agent 默认。事件信封无
  // model 位——若回落 Agent 默认，restart_shell 续跑轮由另一档模型执行，且与用户轮
  // （会话模型）交替逐轮触发快照 ③ 重算（指纹 model 域变）。
  it('会话模型对接事件轮 / 无 model 位的信封生效；快照指纹与 request.model 同值（不交替重算）', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    seedConvSettings(SID, { model: 'mock-2' });
    const { fibers, conv, models } = await bootTree('alpha');
    try {
      // 话语信封无 model 位（存量 / agent 发的形态）→ 会话模型
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      expect(models).toEqual(['mock-2']);
      const created = readPrefixSnapshot(ROOT, SID)!.createdAt;
      // 事件轮（restart_shell 续跑注入同形：无 model 位）→ 会话模型；指纹 model 不变 → 不重算
      await conv.receiveEnvelope(makeEventEnvelope({ uuid: SID, requestId: 'ev-1', to: 'alpha', origin: 'mechanism', text: '壳已重启完成', delivery: 'steer' }), { fresh: true });
      expect(models).toEqual(['mock-2', 'mock-2']);
      const snap = readPrefixSnapshot(ROOT, SID)!;
      expect(snap.settingsFingerprint.model).toBe('mock-2'); // 红线：指纹 model ≡ request.model
      expect(snap.createdAt).toBe(created);
      // 信封显式 model 仍最高优先
      await conv.receiveEnvelope(msg(SID, 'r2', '问二', 'mock-1'), { fresh: true });
      expect(models.at(-1)).toBe('mock-1');
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  it('无人桶不受会话模型影响（残留值不压 Agent 配置）', async () => {
    seedAgent('alpha');
    const PAIR = 'alpha~beta';
    seedConvSettings(PAIR, { model: 'mock-2' });
    const { fibers, conv, models } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(makeEventEnvelope({ uuid: PAIR, requestId: 'ev-p', to: 'alpha', origin: 'mechanism', text: '机制轮', delivery: 'steer' }), { fresh: true });
      expect(models).toEqual(['mock-1']); // Agent 默认
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  // 工作区事实进正文（ENV_WORKDIR 段：工作目录 / Agent 私有工作区 / 穿透白名单）——
  // 挂载变化走 ③ 重算（段正文携带挂载根 = sectionTexts 漂移），工作区通知句在重算
  // 路径补发（切换事实正文表达不了），requestId 同幂等键。
  it('ENV_WORKDIR 段随会话挂载工作区进正文——挂载变化 ③ 重算 + 工作区通知句照发、幂等', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { ctx, fibers, conv, sysPrompts } = await bootTree('alpha');
    let ws: TestWorkspaceShim | undefined;
    const wsFiber = ctx.plugin({ name: 'test-workspace-shim', apply(c: Context) { ws = new TestWorkspaceShim(c, ROOT); } });
    fibers.push(wsFiber);
    await wsFiber;
    try {
      const own = path.resolve(ROOT, 'files', 'alpha');
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      expect(sysPrompts[0]).toContain(`[工作目录] ${own}（相对路径与命令 cwd 的解析基准）`);
      expect(sysPrompts[0]).toContain('[Agent 私有工作区] 即工作目录');
      // 会话挂载共享工作区 → 段正文变 → ③ 重算（system 带新根，快照冻结新正文）
      const mounted = path.resolve(ROOT, 'ws-a');
      ws!.mounted = mounted;
      await conv.receiveEnvelope(msg(SID, 'r2', '问二'), { fresh: true });
      expect(sysPrompts[1]).toContain(`[工作目录] ${mounted}（本会话挂载的共享工作区`);
      expect(sysPrompts[1]).toContain(`[Agent 私有工作区] ${own}（`);
      expect(readPrefixSnapshot(ROOT, SID)!.sections.find((s) => s.name === 'ENV_WORKDIR')?.text).toContain(mounted);
      const noticesOf = (): string[] => readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', SID)).rows
        .filter((r) => r.role === 'context' && r.source === 'event').map((r) => r.content);
      expect(noticesOf()).toEqual(['[会话设置] 工作区已挂载：' + mounted + '。']);
      // 幂等：同状态再跑——正文稳定、不重发
      await conv.receiveEnvelope(msg(SID, 'r3', '问三'), { fresh: true });
      expect(sysPrompts[2]).toBe(sysPrompts[1]);
      expect(noticesOf()).toHaveLength(1);
      // 移除挂载 → 回落私有工作区，通知句同口径（单源 workspaceNotice）
      ws!.mounted = null;
      await conv.receiveEnvelope(msg(SID, 'r4', '问四'), { fresh: true });
      expect(sysPrompts[3]).toContain(`[工作目录] ${own}（`);
      expect(noticesOf()).toEqual([
        '[会话设置] 工作区已挂载：' + mounted + '。',
        '[会话设置] 工作区已移除，回到默认工作目录 ' + own + '。',
      ]);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  // 快照求值请求携带会话身份（sessionOrigin 与真实 run 同源——session.json.origin）。
  // 按会话身份求值的段（审批档位的子任务 / 入向臂）若不携带身份，冻结快照按标准链算，
  // 模型看到的档位与门的实际裁决不一致。
  it('会话身份进快照求值请求——按 sessionOrigin 求值的段冻结正确正文；身份变化 ③ 重算', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { ctx, fibers, conv, sysPrompts } = await bootTree('alpha');
    ctx.agentLoop.registerPromptSection({
      name: 'test-identity-probe', order: 299,
      text: (request) => '[probe] identity=' + (request.sessionOrigin ?? 'none'),
    }, 'test');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      expect(sysPrompts[0]).toContain('[probe] identity=direct'); // 首信 meta.origin direct 已固化
      // 身份改写入向判定会话（快照写口——首见固化语义下由 writeSessionSnapshot 显式改）
      conv.writeSessionSnapshot(SID, { origin: 'inbound' });
      await conv.receiveEnvelope(msg(SID, 'r2', '问二'), { fresh: true });
      expect(sysPrompts[1]).toContain('[probe] identity=inbound');
      expect(readPrefixSnapshot(ROOT, SID)!.sections.find((s) => s.name === 'test-identity-probe')?.text).toBe('[probe] identity=inbound');
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  // 审批档位（ENV_APPROVAL）不计 sectionTexts：切档位不 ③ 重算（system 与首 run 字节
  // 一致、快照 createdAt 不动——头部留首 run 档位），指纹 approval 键 diff → ④ 通知行
  // 携带新段正文；指纹对齐后不重发（此前经 sectionTexts 落 ③，每次切档位杀整前缀）。
  it('ENV_APPROVAL 档位变化走 ④——前缀冻结不重算、通知行带新正文、幂等', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { ctx, fibers, conv, sysPrompts } = await bootTree('alpha');
    // 门行替身：段正文按会话 conv-settings approval 现算（真实段走 onAskOf 同链）
    const tierOf = (): string => {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'conv-settings', SID + '.json'), 'utf-8')) as { approval?: string };
        return raw.approval ?? 'ask';
      } catch {
        return 'ask';
      }
    };
    ctx.agentLoop.registerPromptSection({
      name: 'ENV_APPROVAL', order: 215,
      text: () => '[审批档位] 本会话生效 ' + tierOf() + '（裁决层：会话键）。',
    }, 'test-permission-gate');
    const noticesOf = (): string[] => readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', SID)).rows
      .filter((r) => r.role === 'context' && r.source === 'event').map((r) => r.content);
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      expect(sysPrompts[0]).toContain('[审批档位] 本会话生效 ask');
      const created = readPrefixSnapshot(ROOT, SID)!.createdAt;
      seedConvSettings(SID, { approval: 'allow' });
      await conv.receiveEnvelope(msg(SID, 'r2', '问二'), { fresh: true });
      expect(sysPrompts[1]).toBe(sysPrompts[0]); // 前缀冻结
      expect(readPrefixSnapshot(ROOT, SID)!.createdAt).toBe(created); // 未 ③
      expect(readPrefixSnapshot(ROOT, SID)!.settingsFingerprint.approval).toContain('本会话生效 allow');
      expect(noticesOf()).toEqual(['[会话设置] 审批档位已变化，以当前为准：[审批档位] 本会话生效 allow（裁决层：会话键）。']);
      // 幂等：同状态再跑不重发；再切一档再发一句，前缀仍冻结
      await conv.receiveEnvelope(msg(SID, 'r3', '问三'), { fresh: true });
      expect(noticesOf()).toHaveLength(1);
      seedConvSettings(SID, { approval: 'allow-full' });
      await conv.receiveEnvelope(msg(SID, 'r4', '问四'), { fresh: true });
      expect(noticesOf()).toHaveLength(2);
      expect(noticesOf()[1]).toContain('本会话生效 allow-full');
      expect(sysPrompts[3]).toBe(sysPrompts[0]);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });

  it('driftedKeysOf 只报差异键——值取短哈希、缺键记 ∅、无差异为空', () => {
    const d = driftedKeysOf({ a: '1', b: 'same', c: 'x' }, { a: '2', b: 'same', d: 'y' });
    expect(d).toHaveLength(3); // a 变、c 移除、d 新增；b 同值不报
    expect(d[0]).toMatch(/^a [0-9a-f]{8}→[0-9a-f]{8}$/);
    expect(d[1]).toMatch(/^c [0-9a-f]{8}→∅$/);
    expect(d[2]).toMatch(/^d ∅→[0-9a-f]{8}$/);
    expect(driftedKeysOf({ a: '1' }, { a: '1' })).toEqual([]);
  });

  // 对账先于物化——prepare 缝（host-face 契约对账的生产形态）在首 run 补注册的段
  // 必须进首 run 的冻结快照；物化若抢在 run() 入口的 prepare 之前，首 run 冻结旧面、
  // 下一 run 才 ③ 自愈（同代代码一次冷前缀）。
  it('prepare 缝首 run 补注册的段进首 run 冻结快照——同代不得 ③', async () => {
    seedAgent('alpha');
    seedSingles(SID);
    const { ctx, fibers, conv, sysPrompts } = await bootTree('alpha');
    let calls = 0;
    ctx.agentLoop.registerSectionPrepare(() => {
      calls += 1;
      if (calls === 1) ctx.agentLoop.registerPromptSection({ name: 'test-reconciled-face', order: 299, text: '[reconciled] 对账补位段' }, 'test-reconciled');
    }, 'test-reconcile');
    try {
      await conv.receiveEnvelope(msg(SID, 'r1', '问一'), { fresh: true });
      expect(calls).toBeGreaterThanOrEqual(1);
      expect(sysPrompts[0]).toContain('[reconciled] 对账补位段'); // 冻结的已是对账后的面
      expect(readPrefixSnapshot(ROOT, SID)!.sections.some((s) => s.name === 'test-reconciled-face')).toBe(true);
      const createdAt = readPrefixSnapshot(ROOT, SID)!.createdAt;
      await conv.receiveEnvelope(msg(SID, 'r2', '问二'), { fresh: true });
      expect(sysPrompts[1]).toBe(sysPrompts[0]); // 同代字节恒定——无 ③
      expect(readPrefixSnapshot(ROOT, SID)!.createdAt).toBe(createdAt);
    } finally {
      for (const f of [...fibers].reverse()) await f.dispose();
    }
  });
});
