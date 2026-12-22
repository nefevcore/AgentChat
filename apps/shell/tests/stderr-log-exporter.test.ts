// ============================================================
// cr-1941：壳侧 logger warn / error 落 stderr 诊断面（宿主捕获进 shell-<agent>.log）
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Context } from '@agentchat/cordis';
import { installStderrLogExporter } from '../boot.ts';

afterEach(() => { vi.restoreAllMocks(); });

describe('cr-1941 壳侧 logger → stderr', () => {
  it('warn / error 写 stderr（[shell] 前缀 + 级别 + logger 名 + 原文）；info / debug 不写；dispose 后不再写', () => {
    const ctx = new Context();
    const dispose = installStderrLogExporter(ctx);
    const writes: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    }) as unknown as typeof process.stderr.write);
    ctx.logger('archive').warn('[archive] 整理轮未提交总结且无上一代摘要（c1）——首代不落边界，进冷却');
    ctx.logger('archive').info('[archive] 已归档 3 条');
    ctx.logger('archive').debug('细节');
    ctx.logger('run-code').error(new Error('炸了'));
    expect(writes).toHaveLength(2);
    expect(writes[0]).toContain('[shell] warn archive: [archive] 整理轮未提交总结且无上一代摘要（c1）——首代不落边界，进冷却');
    expect(writes[1]).toContain('[shell] error run-code: ');
    expect(writes[1]).toContain('炸了');
    dispose();
    ctx.logger('archive').warn('dispose 后不应出现');
    expect(writes).toHaveLength(2);
  });
});
