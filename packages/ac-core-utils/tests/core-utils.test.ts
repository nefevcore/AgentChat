// ============================================================
// ac-core-utils：跨行协议纯函数（GROUP_HINT_META/isGroupHint、maxSeqOf、
// runAddress/pairKey/memberStreamKey/ARCHIVE_REVIEW_META/isArchiveReviewRun/
// normalizeToolSpecs)
// persona 解析词法测试住 tests/persona.test.ts（cr-321 随迁）
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ARCHIVE_REVIEW_META,
  GROUP_HINT_META,
  groupSpeakerLabelOf,
  GROUP_RHYTHM_TOKEN_THRESHOLD_DEFAULT,
  GROUP_RHYTHM_WEIGHTS_DEFAULT,
  GROUP_RHYTHM_WINDOW_MS,
  billingEquivalentOf,
  groupRhythmTierOf,
  groupRhythmTokenThresholdOf,
  groupRhythmWeightsOf,
  isArchiveReviewRun,
  isGroupHint,
  maxSeqOf,
  memberStreamGroupOf,
  memberStreamKey,
  normalizeToolSpecs,
  pairKey,
  participantsOfKey,
  runAddress,
  TITLE_MAX_LEN,
  cleanTitle,
  fallbackTitle,
  titleMaterialOf,
  titlePrompt,
} from '../src/index.ts';

describe('participantsOfKey（cr-1213 键形反演）', () => {
  it('1v1 对键 → 两端点名册（与 pairKey 产物对称）', () => {
    expect(participantsOfKey('user~alpha')).toEqual(['user', 'alpha']);
    expect(participantsOfKey('beta~news')).toEqual(['beta', 'news']);
  });

  it('自会话对角线（a~a）→ 两端重合名册', () => {
    expect(participantsOfKey('alpha~alpha')).toEqual(['alpha', 'alpha']);
  });

  it('单段键（裸身份 / UUIDv7）→ undefined（键面无权威名册，归 registry 首见 [sender, to]）', () => {
    expect(participantsOfKey('alpha')).toBeUndefined();
    expect(participantsOfKey('01a2011e-54fe-7a4f-b1e3-3fcd8e58e174')).toBeUndefined();
  });

  it('群流键词法同形——键面不可分辨，返回两端（区分归 registry lookup-first 优先级）', () => {
    // g1~m1 既可能是群流键也可能是 1v1 键——participantsOfKey 无法区分；
    // registry 对已注入名册的键用登记集（setRoster 权威），仅 miss 时反演
    expect(participantsOfKey('g1~m1')).toEqual(['g1', 'm1']);
  });

  it('多段 / 空段键 → undefined（非键形）', () => {
    expect(participantsOfKey('a~b~c')).toBeUndefined();
    expect(participantsOfKey('')).toBeUndefined();
    expect(participantsOfKey('user~')).toBeUndefined();
    expect(participantsOfKey('~alpha')).toBeUndefined();
  });
});

describe('GROUP_HINT_META / isGroupHint', () => {
  it('标记键恒为 group-hint（wire 协议锁定）', () => {
    expect(GROUP_HINT_META).toBe('group-hint');
  });

  it('仅 meta[GROUP_HINT_META] === true 判为群 hint', () => {
    expect(isGroupHint({ [GROUP_HINT_META]: true })).toBe(true);
    expect(isGroupHint({ [GROUP_HINT_META]: false })).toBe(false); // 假值不放行
    expect(isGroupHint({ [GROUP_HINT_META]: 'true' })).toBe(false); // 字符串形态不放行
    expect(isGroupHint({})).toBe(false);
    expect(isGroupHint(undefined)).toBe(false);
  });

  it('与其他 meta 键共存时不误判', () => {
    expect(isGroupHint({ other: true })).toBe(false);
    expect(isGroupHint({ other: 1, [GROUP_HINT_META]: true })).toBe(true);
  });
});

describe('runAddress（steer/串行化门共用的寻址词汇）', () => {
  it('agent 缺省 → 无地址；conversationId 缺省/=agent → agent；群聊 → conversationId~agent', () => {
    expect(runAddress(undefined, undefined)).toBeUndefined();
    expect(runAddress('a1', undefined)).toBe('a1');
    expect(runAddress('a1', 'a1')).toBe('a1');
    expect(runAddress('a1', 'g1')).toBe('g1~a1');
  });
});

describe('pairKey（M19 对桶键：排序 ~ 连接，自会话 = 对角线）', () => {
  it('两端排序后连接——参数序无关', () => {
    expect(pairKey('b', 'a')).toBe('a~b');
    expect(pairKey('a', 'b')).toBe('a~b');
  });
  it('a===b 即自会话对角线', () => {
    expect(pairKey('x', 'x')).toBe('x~x');
  });
});

describe('memberStreamKey（cr-4 成员私有流键：gid~member，member 恒最右）', () => {
  it('键值 = groupId~member 字面拼接（gid 禁 ~ 规约下右起解析无歧义）', () => {
    expect(memberStreamKey('g1', 'alice')).toBe('g1~alice');
    expect(memberStreamKey('fanout', 'b')).toBe('fanout~b');
  });
});

describe('memberStreamGroupOf / groupSpeakerLabelOf（cr-1562 成员流键判定与回放说话人标注）', () => {
  const ROOT = path.join('sandbox', 'test-coreutils-groups-' + process.pid);
  beforeEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));
  afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));
  function seedGroup(gid: string, members: string[]): void {
    fs.mkdirSync(path.join(ROOT, 'meta', 'groups', gid), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'groups', gid, 'group.json'),
      JSON.stringify({ id: gid, name: 'n', members, createdAt: 1 }), 'utf-8');
  }

  it('在册群 + 右段是成员 → 该群；非成员 / 非在册 / 非 pair 形 / 多段 → null（键面不可辨，语义问名册）', () => {
    seedGroup('g1', ['alice', 'bob']);
    expect(memberStreamGroupOf(ROOT, 'g1~alice')?.id).toBe('g1');
    expect(memberStreamGroupOf(ROOT, 'g1~bob')?.id).toBe('g1');
    expect(memberStreamGroupOf(ROOT, 'g1~carol')).toBeNull(); // 右段非成员
    expect(memberStreamGroupOf(ROOT, 'g2~alice')).toBeNull(); // 群不在册（1v1 对桶同形）
    expect(memberStreamGroupOf(ROOT, 'plain')).toBeNull();
    expect(memberStreamGroupOf(ROOT, 'a~b~c')).toBeNull(); // gid 禁 ~：首段 a 不在册
    expect(memberStreamGroupOf(ROOT, '~x')).toBeNull();
    expect(memberStreamGroupOf(ROOT, 'g1~')).toBeNull();
  });

  it('说话人标注词法（cr-1563）：有名 → [成员 <显示名> (<id>)]（对齐 send_group 回执词形）；无名 / 空白 / 与 id 同名 → [成员 <id>]；user 端点同款', () => {
    expect(groupSpeakerLabelOf('user', '风栗')).toBe('[成员 风栗 (user)] ');
    expect(groupSpeakerLabelOf('news', '莉莉新闻')).toBe('[成员 莉莉新闻 (news)] ');
    expect(groupSpeakerLabelOf('nana')).toBe('[成员 nana] ');
    expect(groupSpeakerLabelOf('nana', '   ')).toBe('[成员 nana] ');
    expect(groupSpeakerLabelOf('nana', 'nana')).toBe('[成员 nana] ');
    expect(groupSpeakerLabelOf('nana', ' 小七 ')).toBe('[成员 小七 (nana)] ');
  });
});

describe('ARCHIVE_REVIEW_META / isArchiveReviewRun（机制 run 标记）', () => {
  it('标记键恒为 archive-review（wire 协议锁定）', () => {
    expect(ARCHIVE_REVIEW_META).toBe('archive-review');
  });
  it('仅 meta[ARCHIVE_REVIEW_META] === true 判为机制 run', () => {
    expect(isArchiveReviewRun({ [ARCHIVE_REVIEW_META]: true })).toBe(true);
    expect(isArchiveReviewRun({ [ARCHIVE_REVIEW_META]: false })).toBe(false);
    expect(isArchiveReviewRun({ [ARCHIVE_REVIEW_META]: 'true' })).toBe(false); // 字符串形态不放行
    expect(isArchiveReviewRun({})).toBe(false);
    expect(isArchiveReviewRun(undefined)).toBe(false);
  });
});

describe('normalizeToolSpecs（M21/D4 字典序规范化）', () => {
  const defs = [
    { name: 'zulu_tool', description: 'z' },
    { name: 'alpha_tool', description: 'a' },
    { name: 'mid_tool', description: 'm' },
  ];
  it('按工具名字典序输出，与注册序无关', () => {
    const names = normalizeToolSpecs(defs, undefined).map((t) => t.function.name);
    expect(names).toEqual(['alpha_tool', 'mid_tool', 'zulu_tool']);
  });
  it('names 白名单过滤后仍字典序；空清单 = 空集', () => {
    const names = normalizeToolSpecs(defs, ['zulu_tool', 'alpha_tool']).map((t) => t.function.name);
    expect(names).toEqual(['alpha_tool', 'zulu_tool']);
    expect(normalizeToolSpecs(defs, [])).toEqual([]);
  });
  it('shape：type=function，description/parameters 缺省省略', () => {
    expect(normalizeToolSpecs([{ name: 'bare' }], undefined)).toEqual([
      { type: 'function', function: { name: 'bare' } },
    ]);
    const withParams = normalizeToolSpecs(
      [{ name: 'p', parameters: { type: 'object' } }],
      undefined,
    );
    expect(withParams[0].function.parameters).toEqual({ type: 'object' });
  });
});

describe('maxSeqOf', () => {
  it('空集 / 全无 seq → undefined', () => {
    expect(maxSeqOf([])).toBeUndefined();
    expect(maxSeqOf([{}, {}])).toBeUndefined(); // 无 seq 字段的行忽略
  });

  it('取最大 seq；无 seq 行忽略；0 地板（非正 seq 不入选——seq 是 1 起单调计数器）', () => {
    expect(maxSeqOf([{ seq: 3 }, { seq: 7 }, { seq: 5 }])).toBe(7);
    expect(maxSeqOf([{ seq: 1 }, {}, { seq: 2 }])).toBe(2);
    expect(maxSeqOf([{ seq: -5 }, { seq: -1 }])).toBeUndefined(); // 0 地板：负值视同缺席
    expect(maxSeqOf([{ seq: -5 }, { seq: 4 }])).toBe(4);
    expect(maxSeqOf([{ seq: 0 }])).toBeUndefined(); // 0 不大于地板 0，视同缺席
    expect(maxSeqOf([{ seq: 0 }, { seq: 2 }])).toBe(2);
  });

  it('非 number 形态的 seq 忽略（宽容读取）', () => {
    expect(maxSeqOf([{ seq: '9' } as never])).toBeUndefined();
    expect(maxSeqOf([{ seq: '9' } as never, { seq: 4 }])).toBe(4);
  });
});

const BS = String.fromCharCode(92);
const NL = String.fromCharCode(10);
const CR = String.fromCharCode(13);

describe('会话标题词法（cr-672 下沉：生成面与派生面同口径）', () => {
  it('上限 24 字；超长回落补省略号（不切代理对）', () => {
    expect(TITLE_MAX_LEN).toBe(24);
    const long = '一二三四五六七八九十一二三四五六七八九十一二三四五';
    const title = fallbackTitle(long);
    expect(title).toHaveLength(25);
    expect(title.endsWith('…')).toBe(true);
    // 代理对（emoji）不切断：24 code unit 上限 = 12 个完整 emoji（+省略号）
    const emoji = '😀'.repeat(20);
    const cut = fallbackTitle(emoji);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).toBe('😀'.repeat(12) + '…');
  });
  it('材料行：跳过空行 / 日期快照行 / 路径与引用行，取首个「像发言」的行', () => {
    expect(titleMaterialOf('C:' + BS + 'repo' + BS + 'a.md' + NL + '分析文档反馈的问题')).toBe('分析文档反馈的问题');
    expect(titleMaterialOf('@docs/cutover/spec.md' + NL + '补规格')).toBe('补规格');
    expect(titleMaterialOf('https://example.com/x' + NL + '看这个')).toBe('看这个');
    expect(titleMaterialOf('[当前时间] 2026-10-24 周五' + NL + '真正的内容')).toBe('真正的内容');
    expect(titleMaterialOf(NL + NL + '  第一行内容  ' + NL + '第二行')).toBe('第一行内容');
    // 全是路径 → 回落首个非空行（消息本身只有路径）
    expect(titleMaterialOf('C:' + BS + 'repo' + BS + 'a.md')).toBe('C:' + BS + 'repo' + BS + 'a.md');
  });
  it('fallbackTitle / cleanTitle 都从材料行出发；CRLF 不把 CR 留在标题里', () => {
    expect(fallbackTitle('【第二次测试】 ' + CR + NL + CR + NL + '继续')).toBe('【第二次测试】');
    expect(cleanTitle('「 会话标题 」')).toBe('会话标题');
    expect(cleanTitle('第一行' + NL + '第二行')).toBe('第一行');
    expect(cleanTitle('')).toBe('');
  });
  it('titlePrompt 含材料与上限说明；无 Agent 材料时不留占位段', () => {
    const withAgent = titlePrompt('用户消息甲', 'Agent 的思考');
    expect(withAgent).toContain('不超过24字');
    expect(withAgent).toContain('用户消息甲');
    expect(withAgent).toContain('Agent 的思考');
    const bare = titlePrompt('用户消息甲');
    expect(bare).not.toContain('Agent 的初步思考');
  });
});

describe('群节奏档位（cr-1728 / cr-1731 / cr-1733 计费口径）', () => {
  it('窗 = 1 小时；失控线缺省 100 万（计费等效 token），settings.group.rhythmTokenThreshold 正数覆盖，缺席 / 非正数 / 非数值回落', () => {
    expect(GROUP_RHYTHM_WINDOW_MS).toBe(3_600_000);
    expect(GROUP_RHYTHM_TOKEN_THRESHOLD_DEFAULT).toBe(1_000_000);
    expect(groupRhythmTokenThresholdOf(undefined)).toBe(1_000_000);
    expect(groupRhythmTokenThresholdOf({})).toBe(1_000_000);
    expect(groupRhythmTokenThresholdOf({ rhythmTokenThreshold: 0 })).toBe(1_000_000);
    expect(groupRhythmTokenThresholdOf({ rhythmTokenThreshold: -5 })).toBe(1_000_000);
    expect(groupRhythmTokenThresholdOf({ rhythmTokenThreshold: '9e6' })).toBe(1_000_000);
    expect(groupRhythmTokenThresholdOf({ rhythmTokenThreshold: 9_000_000 })).toBe(9_000_000);
    expect(groupRhythmTokenThresholdOf({ rhythmTokenThreshold: 1.5 })).toBe(1.5);
  });

  it('计费权重：缺省命中 0.02 / 输出 4（deepseek-flash 闲时 ¥0.02 / ¥1 / ¥4 的比例）；settings.group.rhythmWeights 逐键非负有限数覆盖，其余回落', () => {
    expect(GROUP_RHYTHM_WEIGHTS_DEFAULT).toEqual({ cacheHit: 0.02, completion: 4 });
    expect(groupRhythmWeightsOf(undefined)).toEqual({ cacheHit: 0.02, completion: 4 });
    expect(groupRhythmWeightsOf({})).toEqual({ cacheHit: 0.02, completion: 4 });
    expect(groupRhythmWeightsOf({ rhythmWeights: { cacheHit: 0.1, completion: 3 } })).toEqual({ cacheHit: 0.1, completion: 3 });
    expect(groupRhythmWeightsOf({ rhythmWeights: { cacheHit: 0 } })).toEqual({ cacheHit: 0, completion: 4 }); // 0 是合法权重（命中不计费）
    expect(groupRhythmWeightsOf({ rhythmWeights: { cacheHit: -1, completion: Number.NaN } })).toEqual({ cacheHit: 0.02, completion: 4 });
    expect(groupRhythmWeightsOf({ rhythmWeights: 'x' })).toEqual({ cacheHit: 0.02, completion: 4 });
  });

  it('计费等效量 = 未命中输入 + 命中 × 0.02 + 输出 × 4：全命中的大上下文很便宜，长输出贵', () => {
    expect(billingEquivalentOf({ cacheHit: 1_000_000, cacheMiss: 0, completion: 0 })).toBe(20_000);
    expect(billingEquivalentOf({ cacheHit: 0, cacheMiss: 1_000_000, completion: 0 })).toBe(1_000_000);
    expect(billingEquivalentOf({ cacheHit: 0, cacheMiss: 0, completion: 1_000_000 })).toBe(4_000_000);
    // 今晚风暴峰值窗的真实读面实测（2026-12-12 21:58，近 1 小时 1099 run）：命中 3.57 亿 /
    // 未命中 262 万 / 输出 108 万 = 2,618,082 + 7,145,989（命中 × 0.02）+ 4,325,840（输出 × 4）
    expect(billingEquivalentOf({ cacheHit: 357_299_456, cacheMiss: 2_618_082, completion: 1_081_460 })).toBeCloseTo(14_089_911.12, 2);
    // 自定义权重（如某模型命中 1/10、输出 2）
    expect(billingEquivalentOf({ cacheHit: 100, cacheMiss: 100, completion: 100 }, { cacheHit: 0.1, completion: 2 })).toBe(310);
  });

  it('档位：超线 storm；线内按 1/3、2/3 等分——分界取右开（恰在 1/3、2/3 与线本值都不进上一档）；小数刻度不漂移', () => {
    const tier = (cost: number) => groupRhythmTierOf(cost, 1_000_000);
    expect(tier(0)).toBe('calm');
    expect(tier(333_333.33)).toBe('calm');
    expect(tier(333_333.34)).toBe('lively'); // 1M/3 = 333333.33（浮点）之上
    expect(tier(666_666.66)).toBe('lively');
    expect(tier(666_666.67)).toBe('heated');
    expect(tier(913_967)).toBe('heated'); // 非风暴段窗内峰值（12-12 13 时那段）：线内最热的一段，不熔断
    expect(tier(1_000_000)).toBe('heated'); // 恰在线上：未超 → 不熔断
    expect(tier(1_000_000.01)).toBe('storm');
    expect(tier(1_423_672)).toBe('storm'); // 12-11 19 时那场 68 帖风暴的窗内峰值——最轻的一场也拦
    expect(tier(29_984_271)).toBe('storm'); // 12-08 历史峰值窗
  });
});


