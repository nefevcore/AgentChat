// ============================================================
// ac-extension-core：纯类型契约包冒烟（零运行时导出 + 契约编译期形状）
// ============================================================
import { describe, it, expect } from 'vitest';
import * as core from '../src/index.ts';
import type { AgentConfigGroup, ExtensionMeta } from '../src/index.ts';

describe('ac-extension-core', () => {
  it('模块可加载且零运行时导出（纯类型包不得出现运行时导出）', () => {
    // 锁定契约：本包只允许 export interface / type——一旦有人加运行时导出，此处即红
    expect(core).toBeDefined();
    expect(Object.keys(core)).toEqual([]);
  });

  it('ExtensionMeta：满足接口的对象可构造（字段级形状锁定；fields 已随 cr-1760 退役）', () => {
    const meta: ExtensionMeta = {
      name: 'smoke-extension',
      label: '冒烟扩展',
      description: '满足 ExtensionMeta 的全字段样例（形状校验发生在编译期）',
      automatic: true,
      listeners: [
        {
          event: 'tool/after-execute',
          role: 'observer',
          description: '观察工具执行结果',
          facet: 'log',
          respectsEnabled: true,
        },
      ],
    };
    // 运行时断言字段即可（编译期形状由上面的类型标注保证）
    expect(meta.name).toBe('smoke-extension');
    expect(meta.label).toBe('冒烟扩展');
    expect(meta.automatic).toBe(true);
    expect(meta.listeners?.[0]).toMatchObject({ event: 'tool/after-execute', facet: 'log', respectsEnabled: true });
    expect('fields' in meta).toBe(false); // per-Agent 参数面字段住声明模块 agentConfig（cr-1760）
  });

  it('AgentConfigGroup：一单元一组——unit / label / fields 必填，字段词汇与全局字段同轴（编译期形状锁定）', () => {
    const group: AgentConfigGroup = {
      unit: 'smoke-unit',
      label: '冒烟单元',
      order: 20,
      section: 'smoke',
      fields: [
        { name: 'greeting', label: '问候语', type: 'string', enum: ['你好', '嗨'], enumLabels: { 你好: '你好呀' }, default: '你好' },
        { name: 'limit', label: '上限', type: 'number', min: 1, max: 10, step: 1, default: 5, effect: 'new-shell' },
        { name: 'note', label: '备注', type: 'text', agentDescription: 'Agent 面板的分述说明' },
      ],
    };
    expect(group.fields.map((f) => f.name)).toEqual(['greeting', 'limit', 'note']);
    expect(group.fields[0].enumLabels?.['你好']).toBe('你好呀');
  });
});
