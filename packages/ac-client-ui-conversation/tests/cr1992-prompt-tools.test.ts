// ============================================================
// cr1992-prompt-tools.test.ts —— System Prompt 面板「工具面」视图的纯派生（cr-1992）
//
// 引导归位的另一半：schema 只留选型 + 调用语义后，前端要有面能检阅它——工具 schema 走
// request.tools → provider tools[]，不进 system，此前没有任何面展示正文（TokenGauge 只算
// token）。本测锁定 agents/tool-defs 模型面（provider 载荷形）→ 按名排序行 + 参数表的
// 派生口径：类型标签（枚举字面量联合 / 数组 / 联合）、必填标记、坏条目跳过。
// ============================================================
import { describe, it, expect } from 'vitest';
import { toolRowsOf, paramTypeLabel } from '../client/promptTools.ts';

describe('cr-1992 promptTools：工具面行派生', () => {
  it('provider 载荷形 → 按名排序的行；参数表带类型标签与必填标记；坏条目跳过', () => {
    const rows = toolRowsOf([
      { type: 'function', function: { name: 'write', description: '写文件', parameters: { type: 'object', properties: { file_path: { type: 'string', description: '路径' }, content: { type: 'string', description: '内容' } }, required: ['file_path', 'content'] } } },
      { type: 'function', function: { name: 'edit', description: '编辑', parameters: { type: 'object', properties: {
        file_path: { type: 'string' },
        mode: { type: 'string', enum: ['replace', 'insert'], description: '模式' },
        paths: { type: 'array', items: { type: 'string' } },
        extra: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      }, required: ['file_path'] } } },
      { type: 'function', function: { name: '', description: '坏条目' } },
      null,
    ]);
    expect(rows.map((r) => r.name)).toEqual(['edit', 'write']);
    expect(rows[0]!.params.map((p) => [p.name, p.type, p.required])).toEqual([
      ['file_path', 'string', true],
      ['mode', '"replace" | "insert"', false],
      ['paths', 'array<string>', false],
      ['extra', 'string | number', false],
    ]);
    expect(rows[0]!.params[1]!.description).toBe('模式');
    expect(rows[1]!.params.every((p) => p.required)).toBe(true);
    expect(rows.every((r) => r.tokens > 0)).toBe(true); // token 按 JSON 估算（与 TokenGauge 同口径）
  });

  it('非数组 / 空面 / 无参数表 → 空行或零参数，不炸', () => {
    expect(toolRowsOf(undefined)).toEqual([]);
    expect(toolRowsOf([])).toEqual([]);
    expect(toolRowsOf('x')).toEqual([]);
    expect(toolRowsOf([{ type: 'function', function: { name: 'list_agents', description: '列 Agent' } }])[0]!.params).toEqual([]);
  });

  it('paramTypeLabel：object / unknown 回落；oneOf 与 anyOf 同形', () => {
    expect(paramTypeLabel({ type: 'object' })).toBe('object');
    expect(paramTypeLabel({})).toBe('unknown');
    expect(paramTypeLabel({ type: 'array' })).toBe('array<unknown>');
    expect(paramTypeLabel({ oneOf: [{ type: 'boolean' }, { type: 'null' }] })).toBe('boolean | null');
  });
});
