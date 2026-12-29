// ============================================================
// channel-model.test.ts —— 通道表单模型纯函数（node 环境）
// 锁三件事：① 盘上原值 ↔ 草稿往返不丢未管理键（编辑不清空手写配置）；
// ② 缺省不落盘（留空即走后端兜底）；③ 校验文案与词形闸。
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  DIGEST_MODES, emptyDraft, entryOf, rawOf, splitLines, statusOf, validateDraft, type ChannelDraft,
} from '../client/channelModel.ts';

/** 手写配置的典型形态（手册 §2 示例 + 高级键） */
const RAW = {
  // enabled: true 不落盘（缺省即开——只有显式 false 才写键）
  id: 'qq', adapter: 'qqbot', allowFrom: ['o1', 'o2'], credentialsRef: 'env:QQBOT',
  route: { allowedTargets: '*', maxApprovalTier: 'allow-sandbox', templates: { work: { approval: 'ask' } }, defaultTarget: { template: 'work' } },
  mergeWindowMs: 0, mergeMax: 3, digestMode: 'explicit', ticketLedger: { enabled: false },
  custody: { enabled: false, loopRepeats: 4 },
  credentials: { appId: 'a', clientSecret: 's' },
  customKey: 'x',
};

describe('entryOf / rawOf 往返', () => {
  it('手写配置往返逐键等值（未管理键原样携带；缺省不落新键）', () => {
    const e = entryOf(RAW);
    expect(e.broken).toBe(false);
    expect(e.draft).toMatchObject({
      id: 'qq', adapter: 'qqbot', enabled: true, allowFrom: 'o1\no2', credentialsRef: 'env:QQBOT',
      egressMode: 'default', targetsAll: true, targets: [], maxApprovalTier: 'allow-sandbox',
      mergeWindowMs: '0', mergeMax: '3', digestMode: 'explicit', ticketLedger: false, custody: false,
    });
    expect(JSON.parse(e.draft.advanced)).toEqual({
      route: { templates: { work: { approval: 'ask' } }, defaultTarget: { template: 'work' } },
      custody: { loopRepeats: 4 },
      credentials: { appId: 'a', clientSecret: 's' },
      customKey: 'x',
    });
    expect(rawOf(e.draft)).toEqual(RAW);
  });

  it('缺 id / adapter 或非对象 = broken（后端解析期跳过的形态）', () => {
    expect(entryOf(null).broken).toBe(true);
    expect(entryOf([{ id: 'a' }]).broken).toBe(true);
    expect(entryOf({ id: 'a', adapter: 'fake' }).broken).toBe(false);
    expect(entryOf({ adapter: 'fake' })).toMatchObject({ broken: true, draft: { id: '', adapter: 'fake' } });
  });

  it('egress 三形态：false → none；{ channel, openid } → redirect；非法值 → default（保存即修正）', () => {
    expect(entryOf({ id: 'a', adapter: 'webui', egress: false }).draft.egressMode).toBe('none');
    expect(entryOf({ id: 'a', adapter: 'webui', egress: { channel: 'qq', openid: 'u' } }).draft)
      .toMatchObject({ egressMode: 'redirect', egressChannel: 'qq', egressOpenid: 'u' });
    expect(entryOf({ id: 'a', adapter: 'webui', egress: 'bad' }).draft.egressMode).toBe('default');
    expect(rawOf({ ...emptyDraft(), id: 'a', adapter: 'webui', egressMode: 'none' }).egress).toBe(false);
    expect(rawOf({ ...emptyDraft(), id: 'a', adapter: 'webui', egressMode: 'redirect', egressChannel: 'qq', egressOpenid: ' u ' }).egress).toEqual({ channel: 'qq', openid: 'u' });
  });

  it('新建草稿落盘最小形：只写 id / adapter——启用 / 空白名单 / 缺省模式一律不落键', () => {
    expect(rawOf({ ...emptyDraft(), id: ' sys ', adapter: 'system' })).toEqual({ id: 'sys', adapter: 'system' });
    const off = rawOf({ ...emptyDraft(), id: 'sys', adapter: 'system', enabled: false, ticketLedger: false, custody: false, targetsAll: false });
    expect(off).toEqual({ id: 'sys', adapter: 'system', enabled: false, ticketLedger: { enabled: false }, custody: { enabled: false } });
  });

  it('多行文本 → 清单；数值键字符串 → 数字；指定目标清单落 route', () => {
    const raw = rawOf({
      ...emptyDraft(), id: 'qq', adapter: 'qqbot', allowFrom: ' o1 \n\n o2 ', workspaceMenu: 'ws1\nws2',
      targetsAll: false, targets: ['admin', 'bot'], maxApprovalTier: 'ask', digestMode: 'off',
      mergeWindowMs: '0', mergeMax: '8', receptionTimeoutMs: '60000',
    });
    expect(raw.allowFrom).toEqual(['o1', 'o2']);
    expect(raw.workspaceMenu).toEqual(['ws1', 'ws2']);
    expect(raw.route).toEqual({ allowedTargets: ['admin', 'bot'], maxApprovalTier: 'ask' });
    expect(raw.digestMode).toBe('off');
    expect(raw.mergeWindowMs).toBe(0);
    expect(raw.mergeMax).toBe(8);
    expect(raw.receptionTimeoutMs).toBe(60000);
    expect(raw.pendingTimeoutMs).toBeUndefined();
  });

  it('高级 JSON 与表单字段合并：route / custody 合成、其余键原样', () => {
    const raw = rawOf({
      ...emptyDraft(), id: 'qq', adapter: 'qqbot', targetsAll: true, maxApprovalTier: 'ask', custody: false,
      advanced: JSON.stringify({ route: { templates: { work: { approval: 'ask' } } }, custom: 1, id: 'evil' }),
    });
    expect(raw.id).toBe('qq'); // 表单字段压过高级里的同名键
    expect(raw.custom).toBe(1);
    expect(raw.route).toEqual({ templates: { work: { approval: 'ask' } }, allowedTargets: '*', maxApprovalTier: 'ask' });
    expect(raw.custody).toEqual({ enabled: false });
  });
});

describe('validateDraft', () => {
  const ok: ChannelDraft = { ...emptyDraft(), id: 'qq', adapter: 'qqbot' };
  it('通过：null', () => { expect(validateDraft(ok, ['other'])).toBeNull(); });
  it('通道 id：空 / 词形 / 撞名', () => {
    expect(validateDraft({ ...ok, id: ' ' }, [])).toContain('不能为空');
    expect(validateDraft({ ...ok, id: 'qq main' }, [])).toContain('只能含');
    expect(validateDraft(ok, ['qq'])).toContain('已存在');
  });
  it('适配器必选；转送出口三闸', () => {
    expect(validateDraft({ ...ok, adapter: '' }, [])).toContain('适配器');
    const r = { ...ok, egressMode: 'redirect' as const, egressChannel: '', egressOpenid: '' };
    expect(validateDraft(r, [])).toContain('目标通道');
    expect(validateDraft({ ...r, egressChannel: 'qq' }, [])).toContain('自身');
    expect(validateDraft({ ...r, egressChannel: 'sys', egressOpenid: ' ' }, [])).toContain('openid');
    expect(validateDraft({ ...r, egressChannel: 'sys', egressOpenid: 'u' }, [])).toBeNull();
  });
  it('数值键：正整数（合并窗口允许 0）；高级须为 JSON 对象', () => {
    expect(validateDraft({ ...ok, mergeMax: '0' }, [])).toContain('合并上限');
    expect(validateDraft({ ...ok, mergeWindowMs: '0' }, [])).toBeNull();
    expect(validateDraft({ ...ok, pendingTimeoutMs: '1.5' }, [])).toContain('整数');
    expect(validateDraft({ ...ok, advanced: '{' }, [])).toContain('合法 JSON');
    expect(validateDraft({ ...ok, advanced: '[1]' }, [])).toContain('JSON 对象');
  });
});

describe('statusOf / splitLines', () => {
  it('运行中绿 / 停用中性灰 / 未起红——文案双通道', () => {
    expect(statusOf({ id: 'a', adapter: 'x', enabled: true, running: true, egress: 'self', pending: 2 }))
      .toEqual({ dot: 'ok', text: '运行中 · 出口 self · 在飞 2' });
    expect(statusOf({ id: 'a', adapter: 'x', enabled: false, running: false, problem: '已停用（enabled = false）' }))
      .toEqual({ dot: 'idle', text: '已停用（enabled = false）' });
    expect(statusOf({ id: 'a', adapter: 'x', enabled: true, running: false }).dot).toBe('err');
  });
  it('splitLines：去空白行与首尾空白', () => {
    expect(splitLines(' a \n\n b\n')).toEqual(['a', 'b']);
    expect(DIGEST_MODES).toEqual(['always', 'explicit', 'off']);
  });
});
