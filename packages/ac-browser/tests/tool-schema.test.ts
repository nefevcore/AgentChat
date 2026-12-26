// ============================================================
// ac-browser/tests/tool-schema.test.ts —— browser 参数 schema 形状锁
//   cr-2053：顶层 description（一句话意图）在 schema；steps 步级不含
//   description——STEP_KEYS 自 ACTION_PARAMS 派生，步级不透传进 browser.run。
// ============================================================
import { describe, it, expect } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as browserRow from '../src/index.ts';

describe('browser 参数 schema（cr-2053）', () => {
  it('顶层 description 在 schema；steps 步级 properties 不含 description', async () => {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    // 串行 await：browser 行 inject agentLoop——依赖行就位后再装（并行 Promise.all
    // 不等 pending fiber 激活，工具面尚未注册）
    for (const row of [toolsRow, llmRow, loopRow, browserRow]) {
      const fiber = ctx.plugin(row as never, undefined as never);
      await fiber;
      fibers.push(fiber);
    }
    const props = (ctx.tools.get('browser')!.parameters as { properties: Record<string, unknown> }).properties;
    expect(props.description).toEqual({ type: 'string', description: expect.any(String) });
    const stepProps = (props.steps as { items: { properties: Record<string, unknown> } }).items.properties;
    expect(stepProps.action).toBeDefined();
    expect(stepProps.description).toBeUndefined();
    for (const f of [...fibers].reverse()) {
      if (f.uid !== null) await f.dispose();
    }
  });
});
