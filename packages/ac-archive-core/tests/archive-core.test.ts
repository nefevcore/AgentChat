// ============================================================
// ac-archive-core：估算 / 阈值 / 尾部截断（工具对不拆）/ 去重分割
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  ASSUMED_MODEL_WINDOW_TOKENS,
  DEFAULT_ARCHIVE_BUDGETS,
  DEFAULT_SELF_CONTEXT_TOKENS,
  archiveBucketOf,
  archiveMaxTokensOfConvSettings,
  DEFAULT_GROUP_CONTEXT_TOKENS,
  DEFAULT_RECEPTION_CONTEXT_TOKENS,
  contextOverflowOf,
  dedupCutoff,
  effectiveModelWindow,
  estimateMessagesTokens,
  estimateReplayTokens,
  keepBudgetOf,
  learnedModelWindow,
  learnedWindowsFile,
  mergeLearnedWindow,
  parseLearnedWindows,
  poolModelWindow,
  replayTokensOf,
  resolveArchiveBudgets,
  safeSplitIdx,
  splitForArchive,
  thresholdOf,
  truncateByTokenBudget,
  truncateTail,
  type ArchiveMessage,
} from '../src/index.ts';

/** 中文文本：每字 0.6 token（估算器口径），n 字 ≈ ceil(n*0.6) */
function zh(n: number): string {
  return '话'.repeat(n);
}

const msg = (role: string, content: string, message_id?: string): ArchiveMessage => ({
  role,
  content,
  ...(message_id ? { message_id } : {}),
});

describe('ac-archive-core 估算与阈值', () => {
  it('estimateMessagesTokens：仅计 content（CJK 0.6/字）', () => {
    expect(estimateMessagesTokens([{ content: zh(10) }, { content: zh(10) }])).toBe(12); // 2×ceil(6)
    expect(estimateMessagesTokens([{ content: '' }, { content: null }])).toBe(0);
  });

  it('resolveArchiveBudgets（cr-1548/1549/1556）：会话级 → 机制桶档键（Agent → 全局 → 档缺省）→ maxContextTokens（Agent → 全局）→ 行缺省', () => {
    const settings = { maxContextTokens: 800_000, archiveTokenRatio: 0.5, maxSelfContextTokens: 100 };
    // settings 缺席 = 行缺省
    expect(resolveArchiveBudgets(undefined, 'x~y', 'alpha')).toEqual(DEFAULT_ARCHIVE_BUDGETS);
    // ① per-Agent 面；② 自会话桶 maxSelfContextTokens 压过 ① 的 maxContextTokens
    expect(resolveArchiveBudgets(settings, 'user~alpha', 'alpha').maxContextTokens).toBe(800_000);
    expect(resolveArchiveBudgets(settings, 'alpha~alpha', 'alpha').maxContextTokens).toBe(100);
    expect(resolveArchiveBudgets({}, 'alpha~alpha', 'alpha').maxContextTokens).toBe(DEFAULT_SELF_CONTEXT_TOKENS);
    // ③ 会话级：压过一切；ratio / keep 无会话级口径沿合成层
    const c = resolveArchiveBudgets(settings, 'c-uuid', 'alpha', undefined, 120_000);
    expect(c).toEqual({ maxContextTokens: 120_000, archiveTokenRatio: 0.5, keepRecentRatio: DEFAULT_ARCHIVE_BUDGETS.keepRecentRatio, maxDigestChars: DEFAULT_ARCHIVE_BUDGETS.maxDigestChars });
    expect(resolveArchiveBudgets(settings, 'alpha~alpha', 'alpha', undefined, 50).maxContextTokens).toBe(50);
    // 非法值回落（字符串 maxContextTokens 回行缺省）
    expect(resolveArchiveBudgets({ maxContextTokens: 'x' }, 'c-uuid', 'alpha').maxContextTokens).toBe(DEFAULT_ARCHIVE_BUDGETS.maxContextTokens);
    // cr-1754 maxDigestChars：Agent 层覆盖、非法值回行缺省、无会话级与档口径（自会话桶同吃）
    expect(DEFAULT_ARCHIVE_BUDGETS.maxDigestChars).toBe(24_000);
    expect(resolveArchiveBudgets({ maxDigestChars: 5_000 }, 'alpha~alpha', 'alpha').maxDigestChars).toBe(5_000);
    expect(resolveArchiveBudgets({ maxDigestChars: 'x' }, 'c-uuid', 'alpha').maxDigestChars).toBe(DEFAULT_ARCHIVE_BUDGETS.maxDigestChars);
  });

  it('cr-1556 机制桶三档：group（gid~member 名册判定）/ reception（登记面判定）/ self（键面）——档键 Agent 层 → 全局层 → 档缺省 120K', () => {
    // 三档缺省同值 12 万（此前自会话独享 40 万）
    expect(DEFAULT_SELF_CONTEXT_TOKENS).toBe(120_000);
    expect(DEFAULT_GROUP_CONTEXT_TOKENS).toBe(120_000);
    expect(DEFAULT_RECEPTION_CONTEXT_TOKENS).toBe(120_000);
    const registry = {
      isGroupMemberStream: (key: string) => key === 'g-1~beta',
      isReception: (key: string) => key === '01a224ab-0000-4000-8000-000000000000',
    };
    // 档判别：reception > group > self；非机制桶 = undefined
    expect(archiveBucketOf('alpha~alpha', 'alpha', registry)).toBe('self');
    expect(archiveBucketOf('g-1~beta', 'beta', registry)).toBe('group');
    expect(archiveBucketOf('01a224ab-0000-4000-8000-000000000000', 'admin', registry)).toBe('reception');
    expect(archiveBucketOf('user~alpha', 'alpha', registry)).toBeUndefined();
    // 群成员流：无任何配置 → 档缺省 12 万（不是 maxContextTokens 的 100 万）
    expect(resolveArchiveBudgets(undefined, 'g-1~beta', 'beta', undefined, undefined, undefined, registry).maxContextTokens).toBe(120_000);
    // Agent 层 maxContextTokens 不污染机制桶（机制桶语义：不配置即收紧）
    expect(resolveArchiveBudgets({ maxContextTokens: 800_000 }, 'g-1~beta', 'beta', undefined, undefined, undefined, registry).maxContextTokens).toBe(120_000);
    // 全局层档键 → Agent 层档键逐级覆盖
    const global = { archive: { maxGroupContextTokens: 200_000, maxReceptionContextTokens: 300_000 } };
    expect(resolveArchiveBudgets(undefined, 'g-1~beta', 'beta', undefined, undefined, global.archive, registry).maxContextTokens).toBe(200_000);
    expect(resolveArchiveBudgets({ maxGroupContextTokens: 150_000 }, 'g-1~beta', 'beta', undefined, undefined, global.archive, registry).maxContextTokens).toBe(150_000);
    expect(resolveArchiveBudgets(undefined, '01a224ab-0000-4000-8000-000000000000', 'admin', undefined, undefined, global.archive, registry).maxContextTokens).toBe(300_000);
    // 会话级压过机制桶
    expect(resolveArchiveBudgets(undefined, 'g-1~beta', 'beta', undefined, 90_000, global.archive, registry).maxContextTokens).toBe(90_000);
    // 自会话同样吃全局层
    expect(resolveArchiveBudgets(undefined, 'alpha~alpha', 'alpha', undefined, undefined, { maxSelfContextTokens: 88_000 }, registry).maxContextTokens).toBe(88_000);
    // 登记面缺席（registry 空）= 群/接待档不识别 → 回落常规链
    expect(resolveArchiveBudgets(undefined, 'g-1~beta', 'beta').maxContextTokens).toBe(DEFAULT_ARCHIVE_BUDGETS.maxContextTokens);
  });

  it('cr-1556 全局层（config.json settings.archive）：常规会话 maxContextTokens / ratio / keep 全局打底、Agent 覆盖', () => {
    const global = { maxContextTokens: 600_000, archiveTokenRatio: 0.4, keepRecentRatio: 0.05 };
    // 只有全局层
    expect(resolveArchiveBudgets(undefined, 'user~alpha', 'alpha', undefined, undefined, global)).toEqual({ maxContextTokens: 600_000, archiveTokenRatio: 0.4, keepRecentRatio: 0.05, maxDigestChars: DEFAULT_ARCHIVE_BUDGETS.maxDigestChars });
    // Agent 层覆盖全局层同名键，其余沿全局
    expect(resolveArchiveBudgets({ maxContextTokens: 100_000 }, 'user~alpha', 'alpha', undefined, undefined, global))
      .toEqual({ maxContextTokens: 100_000, archiveTokenRatio: 0.4, keepRecentRatio: 0.05, maxDigestChars: DEFAULT_ARCHIVE_BUDGETS.maxDigestChars });
    // cr-1754 maxDigestChars 全局层打底、Agent 层覆盖
    expect(resolveArchiveBudgets(undefined, 'user~alpha', 'alpha', undefined, undefined, { maxDigestChars: 9_000 }).maxDigestChars).toBe(9_000);
    expect(resolveArchiveBudgets({ maxDigestChars: 7_000 }, 'user~alpha', 'alpha', undefined, undefined, { maxDigestChars: 9_000 }).maxDigestChars).toBe(7_000);
    // 都缺席 = 行缺省
    expect(resolveArchiveBudgets(undefined, 'user~alpha', 'alpha', undefined, undefined, undefined)).toEqual(DEFAULT_ARCHIVE_BUDGETS);
  });

  it('archiveMaxTokensOfConvSettings（cr-1549）：conv-settings 字符串值解析——非有限正数 = 未设', () => {
    expect(archiveMaxTokensOfConvSettings({ archiveMaxContextTokens: '120000' })).toBe(120_000);
    expect(archiveMaxTokensOfConvSettings({ archiveMaxContextTokens: ' 300 ' })).toBe(300);
    expect(archiveMaxTokensOfConvSettings({ archiveMaxContextTokens: 120000 })).toBe(120_000);
    expect(archiveMaxTokensOfConvSettings({ archiveMaxContextTokens: 'abc' })).toBeUndefined();
    expect(archiveMaxTokensOfConvSettings({ archiveMaxContextTokens: '0' })).toBeUndefined();
    expect(archiveMaxTokensOfConvSettings({ archiveMaxContextTokens: '-5' })).toBeUndefined();
    expect(archiveMaxTokensOfConvSettings({ archiveMaxContextTokens: '' })).toBeUndefined();
    expect(archiveMaxTokensOfConvSettings({ model: 'x' })).toBeUndefined();
    expect(archiveMaxTokensOfConvSettings(undefined)).toBeUndefined();
  });

  it('thresholdOf / keepBudgetOf：预算推导', () => {
    const b = { ...DEFAULT_ARCHIVE_BUDGETS, maxContextTokens: 1000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 };
    expect(thresholdOf(b)).toBe(500);
    expect(keepBudgetOf(b)).toBe(30);
  });
});

describe('ac-archive-core 尾部截断', () => {
  it('truncateByTokenBudget：从尾部累积到预算', () => {
    const ms = [msg('user', zh(100)), msg('assistant', zh(10)), msg('user', zh(10))];
    const kept = truncateByTokenBudget(ms, 12); // 预算 12 token ≈ 20 字
    expect(kept).toHaveLength(2); // 末两条（各 6 token）留下，首条（60）弹出
  });

  it('safeSplitIdx：分割点落在 tool 消息 → 回退到配对 assistant(tool_calls) 之前', () => {
    const ms: ArchiveMessage[] = [
      msg('user', 'q1'),
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1' }] },
      { role: 'tool', content: 'r1', tool_call_id: 'c1' },
      msg('assistant', 'a1'),
    ];
    expect(safeSplitIdx(ms, 2)).toBe(1); // tool 位置 → 回退到 assistant(tool_calls)
    expect(safeSplitIdx(ms, 3)).toBe(3); // 非-tool 位置不动
    expect(safeSplitIdx(ms, 0)).toBe(0); // 边界不动
  });

  it('truncateTail：预算截断后不拆 tool-call/response 对', () => {
    const ms: ArchiveMessage[] = [
      msg('user', zh(100)),
      msg('assistant', zh(100)),
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1' }] },
      { role: 'tool', content: '结果', tool_call_id: 'c1' },
      msg('assistant', '终答'),
    ];
    const kept = truncateTail(ms, 3); // 极小预算 → 尽量少留
    // 任何保留都必须以完整工具对出现：tool 在则其 assistant(tool_calls) 也在
    const toolIdx = kept.findIndex((m) => m.role === 'tool');
    if (toolIdx >= 0) {
      expect(kept[toolIdx - 1].role).toBe('assistant');
      expect(Array.isArray(kept[toolIdx - 1].tool_calls)).toBe(true);
    }
    expect(kept.at(-1)?.content).toBe('终答');
  });
});

describe('ac-archive-core 去重与分割', () => {
  it('dedupCutoff：message_id 精确匹配优先', () => {
    const ms = [msg('user', 'a', 'm1'), msg('assistant', 'b', 'm2'), msg('user', 'c', 'm3')];
    expect(dedupCutoff(ms, msg('assistant', 'b', 'm2'))).toBe(2);
    expect(dedupCutoff(ms, msg('assistant', '不同内容', 'm2'))).toBe(2); // id 优先于 content
    expect(dedupCutoff(ms, null)).toBe(0);
    expect(dedupCutoff(ms, msg('user', '不在流中', 'mx'))).toBe(0);
  });

  it('dedupCutoff：无 id 时 role+content 兜底', () => {
    const ms = [msg('user', 'a'), msg('assistant', 'b')];
    expect(dedupCutoff(ms, msg('assistant', 'b'))).toBe(2);
  });

  it('splitForArchive：archive = 去重后截断前；keep = 尾部水位', () => {
    const budgets = { ...DEFAULT_ARCHIVE_BUDGETS, maxContextTokens: 1000, keepRecentRatio: 0.03 };
    // 4 条大消息 + 1 条小尾巴；预算 30 token ≈ 50 字
    const ms = [
      msg('user', zh(100), 'm1'),
      msg('assistant', zh(100), 'm2'),
      msg('user', zh(100), 'm3'),
      msg('assistant', zh(100), 'm4'),
      msg('user', '小尾巴', 'm5'),
    ];
    const split = splitForArchive(ms, budgets, msg('user', zh(100), 'm1'));
    expect(split.cutoff).toBe(1); // m1 已被上次归档覆盖
    expect(split.keep.map((m) => m.message_id)).toEqual(['m5']); // 尾部水位只留小尾巴
    expect(split.archive.map((m) => m.message_id)).toEqual(['m2', 'm3', 'm4']); // 去重后、截断前
    expect(split.truncStart).toBe(4);
  });

  it('splitForArchive：无上次归档时 cutoff=0（全量）', () => {
    const budgets = { ...DEFAULT_ARCHIVE_BUDGETS, maxContextTokens: 100, keepRecentRatio: 0.5 };
    const ms = [msg('user', zh(100), 'm1'), msg('assistant', zh(100), 'm2')];
    const split = splitForArchive(ms, budgets, null);
    expect(split.cutoff).toBe(0);
    expect(split.keep).toHaveLength(1); // 预算 50（软上限 75）→ 只留末条（60 token）
    expect(split.archive.map((m) => m.message_id)).toEqual(['m1']);
  });
});

// ============================================================
// 回放口径估算（2026-09-04 事故回归）：replayTrajectory 缺省 true 后
// LLM 上下文含 viewer 自有 steps 轨迹展开（实测 196K），content-only
// 估算只见 4.3K → 归档阈值/水位恒判"无需移出"——估算必须镜像 history()
// 的注入形状
// ============================================================
describe('ac-archive-core 回放口径估算', () => {
  /** 轨迹行：正文 zh(10)，两步（首步带 bash 调用 + reasoning，末步 = 正文） */
  const trajRow: ArchiveMessage = {
    role: 'agent',
    agent_id: 'a',
    content: zh(10),
    steps: [
      { content: zh(5), reasoning: zh(5), toolCalls: [{ id: 'c1', name: 'bash', arguments: '{}', result: 'x'.repeat(100) }] },
      { content: zh(10) },
    ],
  };

  it('replayTokensOf：viewer 自有行按轨迹展开（步 content + reasoning + 工具名/参数 + 结果 JSON；行 content 不重复计）', () => {
    // 3（zh5）+ 3（reasoning zh5）+ 2（bash{}）+ 31（result 100 ASCII + JSON 引号）+ 6（末步 zh10）= 45
    expect(replayTokensOf(trajRow, 'a')).toBe(45);
  });

  it('replayTokensOf：非 viewer / 匿名读者 = 对话级 content-only', () => {
    expect(replayTokensOf(trajRow, 'b')).toBe(6);
    expect(replayTokensOf(trajRow)).toBe(6);
  });

  it('replayTokensOf：partial 行按补记齐全与否分流（与 history() 同判）', () => {
    // 工具结果补记齐全 → 视同普通轨迹行回放（中断 run 已见前缀，2026-09-04）
    expect(replayTokensOf({ ...trajRow, partial: true }, 'a')).toBe(45);
    // 悬空 tool_calls（结果缺失）→ 跳过计 0（破坏 provider 消息序的不回放）
    const dangling: ArchiveMessage = {
      ...trajRow,
      partial: true,
      steps: [
        { content: zh(5), toolCalls: [{ id: 'c1', name: 'bash', arguments: '{}', result: undefined }] },
        { content: zh(10) },
      ],
    };
    expect(replayTokensOf(dangling, 'a')).toBe(0);
  });

  it('replayTokensOf：空 content 的 agent 行——viewer 带 steps 即保留展开（中断/max-steps 收束行），否则计 0', () => {
    // 事故形态：正文空、轨迹大（实测 448KB steps vs 1 万字符 content）——
    // 计 0 会让含中断 run 历史的会话阈值恒不触发、归档恒 0 移出
    expect(replayTokensOf({ role: 'agent', agent_id: 'a', content: '   ', steps: trajRow.steps }, 'a')).toBe(45);
    // 无 steps（或非 viewer 行）不展开 → 0
    expect(replayTokensOf({ role: 'agent', agent_id: 'a', content: '   ' }, 'a')).toBe(0);
    expect(replayTokensOf({ role: 'agent', agent_id: 'b', content: '   ', steps: trajRow.steps }, 'a')).toBe(0);
  });

  it('replayTokensOf：event 行按投递目标视点过滤（匿名读者不过滤）', () => {
    const ev: ArchiveMessage = { role: 'event', agent_id: 'b', content: zh(10) };
    expect(replayTokensOf(ev, 'a')).toBe(0); // 发给 b 的 hint 不进 a 的上下文
    expect(replayTokensOf(ev, 'b')).toBe(6);
    expect(replayTokensOf(ev)).toBe(6);
  });

  it('replayTokensOf：subcall 平铺卡不计（cr-760 估算口径 = 注入口径）', () => {
    // run_code 宿主调用对计入；程序内子调用（subcall 卡）不进回放注入——不计
    const host: ArchiveMessage = {
      role: 'agent', agent_id: 'a', content: '',
      steps: [{
        content: '',
        toolCalls: [
          { id: 'h1', name: 'run_code', arguments: '{}', result: { ok: true, output: 'DONE' } },
          { id: 'h1#1', name: 'read', arguments: '{}', result: { ok: true, output: '巨长子调用输出'.repeat(50) }, subcall: true },
        ],
      }],
    };
    const withSub = replayTokensOf(host, 'a');
    const withoutSub = replayTokensOf({ ...host, steps: [{ ...host.steps![0]!, toolCalls: host.steps![0]!.toolCalls!.slice(0, 1) }] }, 'a');
    expect(withSub).toBe(withoutSub); // 子调用体积零贡献
  });

  it('estimateReplayTokens：会话合计（viewer 口径 vs content-only）', () => {
    const ms = [msg('user', zh(10)), trajRow];
    expect(estimateReplayTokens(ms, 'a')).toBe(51); // 6 + 45
    expect(estimateMessagesTokens(ms)).toBe(12); // content-only 口径（对比锚）
  });

  it('estimateReplayTokens：opts.summary 计入概要头（history() 注入形状）', () => {
    const ms = [msg('user', zh(10))];
    expect(estimateReplayTokens(ms, 'a', { summary: zh(10) })).toBe(12); // 6 + 6
    expect(estimateReplayTokens(ms, 'a')).toBe(6); // 缺省不重复计
  });

  it('replayTokensOf：context 行按投递目标视点过滤（对齐 history() 双角色——cr-424 修复锚）', () => {
    // journal-inject 机制行主流载体：发给 b 的技能注入正文不进 a 的注入形状
    const inject: ArchiveMessage = { role: 'context', agent_id: 'b', content: zh(10) };
    expect(replayTokensOf(inject, 'a')).toBe(0);
    expect(replayTokensOf(inject, 'b')).toBe(6);
    expect(replayTokensOf(inject)).toBe(6); // 匿名读者不过滤
  });

  it('splitForArchive：小 content + 大轨迹 → viewer 口径尾部水位生效（content-only 口径为 0 移出）', () => {
    const budgets = { ...DEFAULT_ARCHIVE_BUDGETS, maxContextTokens: 1000, keepRecentRatio: 0.03 }; // keep 30
    const ms: ArchiveMessage[] = [
      { role: 'user', content: zh(10), message_id: 'm1' },
      {
        role: 'agent', agent_id: 'a', content: zh(10), message_id: 'm2',
        steps: [{ content: zh(10), toolCalls: [{ name: 'bash', arguments: '{}', result: 'x'.repeat(200) }] }],
      },
      { role: 'user', content: zh(10), message_id: 'm3' },
    ];
    // 旧行为（事故形态）：content 18 ≤ 30 → 全保留、0 移出
    expect(splitForArchive(ms, budgets, null).archive).toHaveLength(0);
    // 回放口径：m2 展开 68（6+2+60）超水位 ×1.5 → m1/m2 移出、尾部留 m3
    const split = splitForArchive(ms, budgets, null, { viewer: 'a' });
    expect(split.archive.map((m) => m.message_id)).toEqual(['m1', 'm2']);
    expect(split.keep.map((m) => m.message_id)).toEqual(['m3']);
  });
});

describe('ac-archive-core 模型上下文窗口（cr-1876：归档预算的物理上限面）', () => {
  it('contextOverflowOf：逐家网关的超限文案识别 + 窗口 / 请求量解析；非超限 400 不命中', () => {
    // OpenAI / DeepSeek / vLLM：窗口 + 请求量
    expect(contextOverflowOf('LLM HTTP 400: This model\'s maximum context length is 128000 tokens. However, you requested 150000 tokens. Please reduce your prompt or output tokens.'))
      .toEqual({ window: 128_000, requested: 150_000 });
    // 千分位 / 下划线分隔
    expect(contextOverflowOf('maximum context length is 1,048,576 tokens')).toEqual({ window: 1_048_576 });
    // Anthropic：「N tokens > M maximum」→ M
    expect(contextOverflowOf('Error: prompt is too long: 213456 tokens > 200000 maximum')).toEqual({ window: 200_000 });
    // Gemini
    expect(contextOverflowOf('400 The input token count (312000) exceeds the maximum number of tokens allowed (1048576).'))
      .toEqual({ window: 1_048_576 });
    // GLM 1214
    expect(contextOverflowOf('{"error":{"code":"1214","message":"The prompt tokens have exceeded the maximum limit 131072, please reduce the number of tokens"}}'))
      .toEqual({ window: 131_072 });
    // 无数值形态（Ollama / 中文网关）→ 命中但无窗口
    expect(contextOverflowOf('ollama: input length exceeds context length')).toEqual({});
    expect(contextOverflowOf('400 输入长度超限，请减少输入内容')).toEqual({});
    expect(contextOverflowOf('context_length_exceeded')).toEqual({});
    // 非超限：媒体 400 / max_tokens 改名指误 / 限流 / 空值
    expect(contextOverflowOf('LLM HTTP 400: The image is too large to process')).toBeNull();
    expect(contextOverflowOf('LLM HTTP 400: Unsupported parameter: max_tokens is not supported with this model. Use max_completion_tokens')).toBeNull();
    expect(contextOverflowOf('LLM HTTP 429: Rate limit reached for requests')).toBeNull();
    expect(contextOverflowOf('LLM HTTP 400: Requested an unknown model')).toBeNull();
    expect(contextOverflowOf(undefined)).toBeNull();
    expect(contextOverflowOf('')).toBeNull();
    // 命中但数值不合理（状态码量级 / 过大）→ 视同无数值
    expect(contextOverflowOf('maximum context length is 400 tokens')).toEqual({});
  });

  it('learnedWindowsFile / parseLearnedWindows：往返；坏形状 / 版本不符 = 空表', () => {
    const file = learnedWindowsFile({ 'p/m': { window: 2_000, at: 1 } });
    expect(file.v).toBe(1);
    expect(parseLearnedWindows(JSON.parse(JSON.stringify(file)))).toEqual(file.models);
    expect(parseLearnedWindows(null)).toEqual({});
    expect(parseLearnedWindows({ v: 0, models: {} })).toEqual({});
    expect(parseLearnedWindows({ v: 1, models: [] })).toEqual({});
  });

  it('mergeLearnedWindow：精确窗口覆盖并作废旧上界；上界取 min；旧精确 + 新上界并存（读侧 min）', () => {
    const prev = { below: 1_800, at: 1, sample: 'a' };
    expect(mergeLearnedWindow(prev, { window: 2_000, at: 2, sample: 'b' })).toEqual({ window: 2_000, at: 2, sample: 'b' });
    expect(mergeLearnedWindow(prev, { below: 1_500, at: 3 })).toEqual({ below: 1_500, at: 3, sample: 'a' });
    expect(mergeLearnedWindow(prev, { below: 2_500, at: 3 })).toEqual({ below: 1_800, at: 3, sample: 'a' });
    expect(mergeLearnedWindow({ window: 2_000, at: 1 }, { below: 1_500, at: 2 })).toEqual({ window: 2_000, below: 1_500, at: 2 });
    expect(mergeLearnedWindow(undefined, { window: 2_000, at: 1 })).toEqual({ window: 2_000, at: 1 });
  });

  it('learnedModelWindow：按模型名归并（精确 / 裸名 / 后缀键全命中），多条取 min；非有限 / 非正值条目视同缺席', () => {
    const learned = {
      'intranet/qwen': { window: 2_000, at: 1 },
      'other/qwen': { below: 1_500, at: 1 },
      'unrelated': { window: 999, at: 1 },
      'ghost': { window: 0, below: -1, at: 1 },
    };
    expect(learnedModelWindow(learned, { provider: 'intranet', model: 'qwen' })).toBe(1_500);
    expect(learnedModelWindow(learned, { model: 'qwen' })).toBe(1_500);
    expect(learnedModelWindow(learned, { model: 'unrelated' })).toBe(999);
    expect(learnedModelWindow(learned, { model: 'ghost' })).toBeUndefined();
    expect(learnedModelWindow(learned, { model: 'missing' })).toBeUndefined();
    expect(learnedModelWindow(undefined, { model: 'qwen' })).toBeUndefined();
    expect(learnedModelWindow(learned, { model: '' })).toBeUndefined();
  });

  it('poolModelWindow：provider 在场只看该连接；缺席扫全部取 min；非法 contextWindow / $ 键 / 非对象跳过', () => {
    const pool = {
      $comment: { models: [{ model: 'm', contextWindow: 1 }] },
      a: { base_url: 'x', models: ['bare', { model: 'm', contextWindow: 300_000 }, { model: 't', contextWindow: 1.5 }, { model: 'n', contextWindow: -1 }, { model: 'f', contextWindow: 2.5 }] },
      b: { base_url: 'y', models: [{ model: 'm', contextWindow: 400_000 }] },
      c: 'junk',
    };
    expect(poolModelWindow(pool, { provider: 'a', model: 'm' })).toBe(300_000);
    expect(poolModelWindow(pool, { model: 'm' })).toBe(300_000);
    expect(poolModelWindow(pool, { provider: 'c', model: 'm' })).toBeUndefined();
    expect(poolModelWindow(pool, { provider: 'a', model: 't' })).toBeUndefined();
    expect(poolModelWindow(pool, { provider: 'a', model: 'n' })).toBeUndefined();
    expect(poolModelWindow(pool, { provider: 'a', model: 'f' })).toBeUndefined();
    expect(poolModelWindow(pool, { model: 'bare' })).toBeUndefined();
    expect(poolModelWindow(undefined, { model: 'm' })).toBeUndefined();
  });

  it('effectiveModelWindow：min(手配, 学习)；皆无 → 假定 256K；模型不可辨 → undefined（不钳）', () => {
    const pool = { a: { models: [{ model: 'm', contextWindow: 300_000 }] } };
    expect(ASSUMED_MODEL_WINDOW_TOKENS).toBe(256_000);
    expect(effectiveModelWindow(undefined, pool, undefined)).toBeUndefined();
    expect(effectiveModelWindow({ model: '' }, pool, undefined)).toBeUndefined();
    expect(effectiveModelWindow({ model: 'm' }, undefined, undefined)).toBe(256_000);
    expect(effectiveModelWindow({ model: 'm' }, pool, undefined)).toBe(300_000);
    expect(effectiveModelWindow({ model: 'm' }, undefined, { m: { window: 200_000, at: 1 } })).toBe(200_000);
    expect(effectiveModelWindow({ model: 'm' }, pool, { m: { window: 400_000, at: 1 } })).toBe(300_000);
    expect(effectiveModelWindow({ model: 'm' }, pool, { 'x/m': { below: 100_000, at: 1 } })).toBe(100_000);
  });

  it('resolveArchiveBudgets + modelWindow：链尾取 min——配置压不过物理窗口；会话级 / 机制桶同钳；缺席不钳', () => {
    // 缺席（调用方无模型知识）= 既有链不变
    expect(resolveArchiveBudgets(undefined, 'u~a', 'a').maxContextTokens).toBe(DEFAULT_ARCHIVE_BUDGETS.maxContextTokens);
    expect(resolveArchiveBudgets(undefined, 'u~a', 'a', undefined, undefined, undefined, {}, 256_000).maxContextTokens).toBe(256_000);
    // 配置低于窗口 → 配置胜出
    expect(resolveArchiveBudgets({ maxContextTokens: 100_000 }, 'u~a', 'a', undefined, undefined, undefined, {}, 256_000).maxContextTokens).toBe(100_000);
    // 会话级 300 压过一切，但压不过窗口 200
    expect(resolveArchiveBudgets(undefined, 'u~a', 'a', undefined, 300_000, undefined, {}, 200_000).maxContextTokens).toBe(200_000);
    // 机制桶档缺省 120K 被更小窗口钳
    expect(resolveArchiveBudgets(undefined, 'a~a', 'a', undefined, undefined, undefined, {}, 50_000).maxContextTokens).toBe(50_000);
    // 其余字段不受钳位影响
    expect(resolveArchiveBudgets({ archiveTokenRatio: 0.4, keepRecentRatio: 0.05 }, 'u~a', 'a', undefined, undefined, undefined, {}, 256_000))
      .toEqual({ maxContextTokens: 256_000, archiveTokenRatio: 0.4, keepRecentRatio: 0.05, maxDigestChars: DEFAULT_ARCHIVE_BUDGETS.maxDigestChars });
    // 钳位后阈值随动（token-threshold / ledger-bytes / 硬上限三触发器同源）
    const b = resolveArchiveBudgets({ maxContextTokens: 1_000_000 }, 'u~a', 'a', undefined, undefined, undefined, {}, 200_000);
    expect(thresholdOf(b)).toBe(100_000);
    expect(keepBudgetOf(b)).toBe(6_000);
  });
});