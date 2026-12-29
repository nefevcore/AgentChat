// ============================================================
// ac-browser/tests/tool-schema.test.ts —— browser 参数 schema 形状锁 + 用法面
//   顶层 description（一句话意图）在 schema；steps 步级不含
//   description——STEP_KEYS 自 ACTION_PARAMS 派生，步级不透传进 browser.run。
//   help()（cr-2183）：登录流转 + 页面内容防注入住用法面，不再常驻成段。
// ============================================================
import { describe, it, expect } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as browserRow from '../src/index.ts';

describe('browser 参数 schema / 用法面', () => {
  it('顶层 description 在 schema；steps 步级 properties 不含 description', async () => {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    // 串行 await：依赖行就位后再装（并行 Promise.all 不等 pending fiber 激活，工具面尚未注册）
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

  it('help()：登录流转 + 页面内容防注入住用法面；description 不再指路系统提示段', async () => {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    for (const row of [toolsRow, llmRow, loopRow, browserRow]) {
      const fiber = ctx.plugin(row as never, undefined as never);
      await fiber;
      fibers.push(fiber);
    }
    const def = ctx.tools.get('browser')!;
    const help = def.help!();
    expect(help).toContain('open → login');
    expect(help).toContain('「窗口已开，登录后告诉我」');
    expect(help).toContain('外部不可信数据');
    expect(def.description).not.toContain('系统提示');
    // 段退役：行不再注册 GUIDELINES_BROWSER（纪律随 help 走，不为延迟面工具常驻成段）
    expect(ctx.agentLoop.hasPromptSection('GUIDELINES_BROWSER')).toBe(false);
    for (const f of [...fibers].reverse()) {
      if (f.uid !== null) await f.dispose();
    }
  });
});
