// ============================================================
// cr-1403 P1.5 ③：spawnToTarget snapshot 贯通测试——快照四键（model/
// approval/tools/levels）经首信封 meta 跨壳（snapshotMetaOf 单源），
// 服务方壳 recordSessionOrigin 落快照的承载面。
// ============================================================
import { describe, it, expect } from 'vitest';
import { snapshotMetaOf } from '../src/service.ts';

describe('snapshotMetaOf（快照四键 → 信封 meta 词，cr-1403 P1.5 ③）', () => {
  it('全键搬运：model/approval/tools/levels 原样入 meta', () => {
    const meta = snapshotMetaOf({ model: 'zai-coding-cn@glm-5.3', approval: 'allow-sandbox', tools: ['fs-tools', 'shell-tools'], levels: { browser: 'observe' } });
    expect(meta).toEqual({ model: 'zai-coding-cn@glm-5.3', approval: 'allow-sandbox', tools: ['fs-tools', 'shell-tools'], levels: { browser: 'observe' } });
  });

  it('缺席键不产 meta 词（空快照不注水）', () => {
    expect(snapshotMetaOf({})).toEqual({});
    expect(snapshotMetaOf({ model: 'glm-5.3' })).toEqual({ model: 'glm-5.3' });
  });

  it('空数组和空对象照搬（tools: [] = 纯推理会话语义——cr-1390 F2）', () => {
    const meta = snapshotMetaOf({ tools: [], levels: {} });
    expect(meta).toEqual({ tools: [], levels: {} });
  });
});
