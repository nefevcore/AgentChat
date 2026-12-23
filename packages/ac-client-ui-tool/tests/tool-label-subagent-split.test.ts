// ============================================================
// ac-client-ui-tool/tests/tool-label-subagent-split.test.ts —— cr-1965 工具拆四后的卡头
// · 四个新名各有友好名 + 参数摘要（spawn 带任务前 40 字与工具数；send 带消息；stop 带 delete）
// · 旧名 subagent 保留（存量消息回落——按 action 分支的旧摘要格式不变）
// ============================================================
import { describe, it, expect } from 'vitest';
import { toolDisplayLabel } from '../client/toolLabel.ts';

describe('cr-1965 toolDisplayLabel · subagent 拆四', () => {
  it('spawn_subagent：友好名 + 任务摘要 + 工具数（tools 为 {include,exclude} 对象时不计）', () => {
    expect(toolDisplayLabel('spawn_subagent', 'spawn_subagent', { task: '调研 X 的现状并给出建议', tools: ['fs-tools', 'web-tools'] }))
      .toBe('派出子 Agent · 调研 X 的现状并给出建议 · 2 工具');
    expect(toolDisplayLabel('spawn_subagent', 'spawn_subagent', { task: '只读审阅', tools: { include: ['fs-tools'], exclude: ['write'] } }))
      .toBe('派出子 Agent · 只读审阅');
  });

  it('send_subagent：消息摘要；mode 非 async 时尾缀；代答（无 message）显示 代答', () => {
    expect(toolDisplayLabel('send_subagent', 'send_subagent', { subagent_id: 's1', message: '继续', mode: 'steer' }))
      .toBe('发消息给子 Agent · 继续 · steer');
    expect(toolDisplayLabel('send_subagent', 'send_subagent', { subagent_id: 's1', answers: ['A'] }))
      .toBe('发消息给子 Agent');
  });

  it('subagents：query 摘要 / timeout_s 等待摘要 / 纯 status 无摘要', () => {
    expect(toolDisplayLabel('subagents', 'subagents', { query: 'review' })).toBe('子 Agent 查询 · 查 review');
    expect(toolDisplayLabel('subagents', 'subagents', { subagent_id: 's1', timeout_s: 30 })).toBe('子 Agent 查询 · 等待 ≤30s');
    expect(toolDisplayLabel('subagents', 'subagents', { subagent_id: 's1' })).toBe('子 Agent 查询');
  });

  it('stop_subagent：delete=true 标「停止并收割」；旧名 subagent 存量回落不变', () => {
    expect(toolDisplayLabel('stop_subagent', 'stop_subagent', { subagent_id: 's1', delete: true })).toBe('停止子 Agent · 停止并收割');
    expect(toolDisplayLabel('subagent', 'subagent', { action: 'spawn', task: '旧消息' })).toBe('子 Agent 调度 · spawn · 旧消息');
  });
});
