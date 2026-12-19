// ============================================================
// artifacts.test.ts —— GUIDELINES_ARTIFACTS 段门控与正文（cr-1865 补图片
// 内嵌展示引导——前端 markdown 渲染链路对齐，见 src/index.ts 头注释）
// ============================================================
import { describe, it, expect } from 'vitest';
import type { Context } from '@agentchat/cordis';
import { apply } from '../src/index.ts';

type Contrib = { name: string; text: string | ((r: { tools?: string[] }) => string); owner?: string };

/** 捕获注册贡献（无 tools 服务 → widenToolsForGating 回落 request.tools 原样） */
function boot(): Contrib {
  const captured: Contrib[] = [];
  const ctx = {
    get: () => undefined,
    agentLoop: {
      registerPromptSection: (s: Contrib, owner: string) => {
        captured.push({ ...s, owner });
        return () => undefined;
      },
    },
  } as unknown as Context;
  apply(ctx);
  return captured[0];
}

const textOf = (s: Contrib, tools?: string[]): string =>
  (typeof s.text === 'function' ? s.text({ tools } as never) : s.text);

describe('GUIDELINES_ARTIFACTS 段（ac-artifacts）', () => {
  it('写面任一在场才注入；正文含产出物引用 + <file> 标注教学 + 图片内嵌展示引导', () => {
    const section = boot();
    expect(section.name).toBe('GUIDELINES_ARTIFACTS');
    expect(section.owner).toBe('ac-artifacts');
    expect(textOf(section, ['read'])).toBe('');
    for (const tool of ['write', 'edit', 'str_replace_editor', 'bash', 'pwsh']) {
      const text = textOf(section, [tool]);
      expect(text).toContain('产出物引用：');
      expect(text).toContain('<file path="完整路径">文件名</file>');
      // cr-1865 图片展示句：markdown 图片语法 + 路径词表 + 范围外改用 <file> 入口
      expect(text).toContain('![说明](路径)');
      expect(text).toContain('files/…');
      expect(text).toContain('数据根外');
    }
  });
});