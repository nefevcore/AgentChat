// @vitest-environment jsdom
// ============================================================
// third-party-web-plugin.test.ts —— 第三方 UI 插件全链（cr-1642；
// docs/design/webui/webui-channel-split.md §3.3 / §五 切片 1e）
//
// 验证目标「Agent 写的 UI 插件不经仓库构建链即可装载」的回归锁：
//   脚手架（ac plugin init --web 形态，夹具内联）→ installPackage
//   （stage 前自动构建 web 面——build.ts）→ webui fiber 域装载 → wire
//   出行 → bootUiClientV3 物化（种子解析 require('vue') /
//   require('ac-client-runtime')）→ ctx.plugin → 席位贡献落位。
// 全程零 ac- 前缀包名、零仓库 packages/ 依赖、零手写 __ModuleLoader__。
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPinia, setActivePinia } from 'pinia';
import { Context } from '@agentchat/cordis';
import { WebServerService } from 'ac-web-server';
import { installPackage } from 'ac-plugin-core';
import { makeWebuiRowV3, type WebuiRowV3Handle } from '../src/webui-row-v3.ts';
import { bootUiClientV3 } from '../client/boot-v3.ts';

/** 脚手架夹具——与 scripts/plugin-cli.mjs init --web 产物同形（内联以免耦合 CLI） */
function scaffold(dir: string): void {
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'client'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'e2e-third-party-widget',
    version: '0.1.0',
    type: 'module',
    exports: { '.': './src/index.ts', './client': './client/index.ts', './client/api': './client/api.ts' },
    ac: {
      faces: {
        node: { entry: './src/index.ts' },
        web: { entry: './client/dist/index.js', seats: ['aux-sidebar'], isolated: false },
      },
      permissions: ['ui'],
    },
  }, null, 2));
  writeFileSync(join(dir, 'src', 'index.ts'), 'export function apply() {}\n');
  writeFileSync(join(dir, 'client', 'api.ts'), '');
  writeFileSync(join(dir, 'client', 'Widget.vue'), [
    '<template><div data-testid="third-party-widget">third-party</div></template>',
    '<script setup lang="ts">',
    "import { useUiStore } from 'ac-client-ui-layout/client/api'; // 共享面消费（提供方声明面）",
    'defineOptions({ name: "ThirdPartyWidget" });',
    'void useUiStore;',
    '</script>',
    '',
  ].join('\n'));
  writeFileSync(join(dir, 'client', 'index.ts'), [
    "import { clientPlugin } from 'ac-client-runtime';",
    "import Widget from './Widget.vue';",
    "const plugin = clientPlugin({",
    "  name: 'e2e-third-party-widget.client',",
    "  inject: ['rpc', 'slots'], // 依赖一律 inject 声明（D6）——与第一方同模式",
    '  apply(ctx) {',
    "    ctx.slots.inject('aux-sidebar', () => ctx.slots.register('aux-sidebar', { id: 'third-party-widget', component: Widget }));",
    '  },',
    '});',
    'export default plugin;',
    '',
  ].join('\n'));
}

describe('第三方 UI 插件全链（cr-1642 切片 1e）', () => {
  let root = '';
  let svc: WebServerService | undefined;
  const ctxs: Context[] = [];

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'ac-3p-web-'));
    scaffold(join(root, 'src-plugin'));
  }, 60_000);
  afterAll(async () => {
    await svc?.stop();
    ctxs.splice(0);
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('installPackage：stage 前自动构建 web 面 → 产物随物化目录', async () => {
    const receipt = await installPackage({ root, sourceDir: join(root, 'src-plugin'), owner: 'tester', grants: ['ui'] });
    expect(receipt.result, (receipt.reasons ?? []).join('；')).toBe('applied');
    const dist = join(receipt.installedDir!, 'client', 'dist');
    expect(existsSync(join(dist, 'index.js'))).toBe(true);
    expect(existsSync(join(dist, 'manifest.json'))).toBe(true);
    // 产物形态与第一方同构：factory 注册 + 种子外部化（无内联 vue）
    const bundle = readFileSync(join(dist, 'index.js'), 'utf8');
    expect(bundle.startsWith('window.__ModuleLoader__.load({')).toBe(true);
    expect(bundle).toContain("require('ac-client-runtime')");
    expect(bundle).toContain("require('ac-client-ui-layout/client/api')"); // 共享面经种子——与第一方同词
  }, 120_000);

  it('webui 行装载 → wire 出行 → 浏览器侧物化 → 席位落位', async () => {
    mkdirSync(join(root, 'profile'), { recursive: true });
    writeFileSync(join(root, 'profile', 'webui.yml'), '- id: third-party-widget\n  name: link:plugins/e2e-third-party-widget\n');
    const ctx = new Context();
    ctxs.push(ctx);
    svc = new WebServerService(ctx, { port: 0, heartbeatMs: 0 });
    const port = await svc.ready();
    const handle: WebuiRowV3Handle = {};
    ctx.plugin(makeWebuiRowV3({ baseUrl: pathToFileURL(root).href + '/', profileDir: join(root, 'profile'), handle }));
    for (let i = 0; i < 200 && handle.loader === undefined; i++) await new Promise<void>((r) => setImmediate(r));
    await handle.loader!.await();
    await new Promise((r) => setTimeout(r, 200));

    const wire = await (await fetch('http://127.0.0.1:' + port + '/api/ui/wire')).json() as { rows: { id: string; entry?: string; seats: string[]; isolated: boolean }[]; warnings: string[] };
    const row = wire.rows.find((r) => r.id === 'e2e-third-party-widget');
    expect(row, 'wire 行缺席；warnings=' + wire.warnings.join(' | ')).toBeDefined();
    expect(row!.entry).toMatch(/^\/ui-asset\/e2e-third-party-widget\/[0-9a-f]+\/index\.js$/);
    expect(row!.seats).toEqual(['aux-sidebar']);
    expect(row!.isolated).toBe(false);

    setActivePinia(createPinia());
    const result = await bootUiClientV3({
      fetchWire: async () => (await (await fetch('http://127.0.0.1:' + port + '/api/ui/wire')).json()) as never,
      loadScript: async (url) => {
        const res = await fetch('http://127.0.0.1:' + port + url);
        if (!res.ok) throw new Error('bundle ' + res.status + ' ' + url);
        (0, eval)(await res.text());
      },
    });
    expect(result.channel.get('e2e-third-party-widget')).toBe('ok');
    const snap = result.ctx.slots.snapshot() as { slots: Record<string, { id: string }[]> };
    const aux = (snap.slots['aux-sidebar'] ?? []).map((e) => e.id);
    expect(aux).toContain('third-party-widget');
  }, 120_000);
});
