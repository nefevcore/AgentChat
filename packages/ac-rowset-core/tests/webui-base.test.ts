// ============================================================
// webui-base.test.ts —— webui 基座源文档漂移锁定
// 不变量：通道目录增删或改 manifest 而未重跑 gen-webui-base → 红；
//         生成器按整份文档（含头注释）升戳——只比条目体会让同版本内容漂移
//         带进数据根（boot 物化 fail-loud）
// ============================================================
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const OUT = path.join(REPO, 'apps/catalog/profile/webui.yml');

describe('webui 基座源文档（生成物漂移锁定）', () => {
  it('通道目录与基座文档同步（重生成零差异）', () => {
    const before = fs.readFileSync(OUT, 'utf-8');
    const out = execFileSync('node', [path.join(REPO, 'scripts/gen-webui-base.mjs')], { encoding: 'utf-8' });
    expect(out).toContain('已同步');
    expect(fs.readFileSync(OUT, 'utf-8')).toBe(before);
  });

  it('版本戳在位 + 条目 id 与 web 面包一致 + name = link: 词形', () => {
    const text = fs.readFileSync(OUT, 'utf-8');
    expect(text).toMatch(/^# ac-base-version: \d+$/m);
    const dirs = fs.readdirSync(path.join(REPO, 'packages'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && (e.name.startsWith('ac-client-ui-') || e.name.startsWith('ac-client-theme-')))
      .filter((e) => {
        const web = JSON.parse(fs.readFileSync(path.join(REPO, 'packages', e.name, 'package.json'), 'utf-8')).ac?.faces?.web;
        // 包族词形与生成器同步：entry 行或 theme 行（纯样式）
        return web !== undefined
          && ((typeof web.entry === 'string' && web.entry !== '') || typeof web.theme === 'string');
      })
      // 生成器按包目录名排序（ac-client-theme-* 族前序）——期望面同序
      .map((e) => e.name).sort()
      .map((name) => name.slice(name.startsWith('ac-client-theme-') ? 'ac-client-theme-'.length : 'ac-client-ui-'.length));
    const ids = [...text.matchAll(/^- id: (.+)$/gm)].map((m) => m[1]);
    expect(ids).toEqual(dirs);
    for (const line of text.split('\n')) {
      if (line.startsWith('  name: ')) expect(line).toContain('link:packages/ac-client-');
    }
  });

  it('生成器按整份文档升戳（头注释改动也 +1）', () => {
    const root = fs.mkdtempSync(path.join(REPO, 'sandbox', 'gen-webui-base-'));
    try {
      const gen = path.join(root, 'scripts/gen-webui-base.mjs');
      fs.mkdirSync(path.dirname(gen), { recursive: true });
      fs.mkdirSync(path.join(root, 'apps/catalog/profile'), { recursive: true });
      fs.mkdirSync(path.join(root, 'packages/ac-client-ui-fake'), { recursive: true });
      fs.copyFileSync(path.join(REPO, 'scripts/gen-webui-base.mjs'), gen);
      fs.writeFileSync(path.join(root, 'packages/ac-client-ui-fake/package.json'), JSON.stringify({
        name: 'ac-client-ui-fake',
        ac: { faces: { web: { entry: 'client/index.ts' } } },
      }));
      const out = path.join(root, 'apps/catalog/profile/webui.yml');
      const run = () => execFileSync(process.execPath, [gen], { encoding: 'utf-8' });
      run();
      expect(fs.readFileSync(out, 'utf-8')).toMatch(/^# ac-base-version: 1$/m);
      // 只改头注释模板：条目体不变也必须升戳
      fs.writeFileSync(gen, fs.readFileSync(gen, 'utf-8').replace('webui 进程基座源文档——', 'webui 进程基座源文档（改）——'));
      expect(run()).toContain('v2');
      expect(fs.readFileSync(out, 'utf-8')).toMatch(/^# ac-base-version: 2$/m);
      expect(run()).toContain('已同步');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
