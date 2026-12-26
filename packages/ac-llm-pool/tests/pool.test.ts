// ============================================================
// ac-llm-pool 测试：配置唯一事实源（种子已移除）——空池零注册 ·
// base_url 必要条件 · 热更 diff · 行卸载回收 · boot 重名 fail-loud
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber, Service } from '@agentchat/cordis';
import * as llmRow from 'ac-llm';
import * as configRow from 'ac-config';
import * as poolRow from '../src/index.ts';
import { desiredProviders, normalizePoolHeaders, PROTOCOLS } from '../src/index.ts';
import { normalizePoolModels } from 'ac-llm'; // 池词汇——cr-319 归位 owning 包

const tmps: string[] = [];
const booted: { ctx: Context; fibers: Fiber[] }[] = [];

function tmpRoot(pool?: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-llm-pool-'));
  tmps.push(dir);
  if (pool !== undefined) {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ llmProviders: pool }), 'utf8');
  }
  return dir;
}

/** boot：llm + config(可选) + pool；返回 ctx 与 fiber 集（逆序回收） */
async function boot(root?: string) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows = root !== undefined ? [llmRow, configRow, poolRow] : [llmRow, poolRow];
  for (const row of rows) {
    const fiber = root !== undefined && row === configRow
      ? ctx.plugin(row as any, { root })
      : ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

/** boot + workspace 桩（M4：真实物化路径只依赖 resolveFile 语义——
 *  构造真 WorkspaceService 会拉起 agentStore 默认 Agent 链，超出本域） */
class StubWorkspaceService extends Service {
  private rootDir: string;
  constructor(ctx: Context, rootDir: string) {
    super(ctx, 'workspace');
    this.rootDir = rootDir;
  }
  resolveFile(relPath: string): string {
    if (!relPath.startsWith('files/')) throw new Error('越界');
    const file = path.resolve(this.rootDir, relPath);
    if (!fs.existsSync(file)) throw new Error('不存在');
    return file;
  }
}

/** boot + workspace（M4：真实 resolveFile 物化路径——LRU 缓存随行覆盖） */
async function bootWithWorkspace(root: string) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const workspace = new StubWorkspaceService(ctx, root);
  void workspace;
  for (const row of [llmRow, configRow, poolRow]) {
    const fiber = row === configRow ? ctx.plugin(row as any, { root }) : ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

async function disposeAll() {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
}

afterEach(async () => {
  await disposeAll();
  for (const t of tmps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});

describe('ac-llm-pool：注册面（连接池 = 唯一事实源）', () => {
  it('空池 → 零注册（未配置 = 不注册；无内置兜底）', async () => {
    const { ctx } = await boot(tmpRoot({}));
    expect(ctx.llm.providers()).toEqual([]);
  });

  it('无 config 行 → 零注册（配置面未装即无 provider）', async () => {
    const { ctx } = await boot();
    expect(ctx.llm.providers()).toEqual([]);
  });

  it('连接条目注册（base_url 必要条件）；models 进路由清单', async () => {
    const { ctx } = await boot(
      tmpRoot({
        myds: { base_url: 'https://my.example.com/v1', defaultModel: 'my-1', models: ['my-1', 'my-2'] },
        deepseek: { base_url: 'https://api.deepseek.com/', models: ['deepseek-v4-flash'] },
        'ds-flash': { provider: 'deepseek', model: 'deepseek-v4-flash' }, // 无 base_url：跳过
        $ref: { note: '内部键忽略' },
      }),
    );
    const names = ctx.llm.providers().sort();
    expect(names).toEqual(['deepseek', 'myds']);
    expect(ctx.llm.stats().find((s) => s.name === 'myds')?.models).toEqual(['my-1', 'my-2']);
    expect(ctx.llm.resolveProvider({ model: 'my-2' })).toBe('myds'); // 发现缓存进路由
    expect(ctx.llm.stats().find((s) => s.name === 'deepseek')?.baseUrl).toBe('https://api.deepseek.com/');
  });

  it('工厂接线：条目 base_url 真正进入请求 URL（全局 fetch 桩）', async () => {
    const root = tmpRoot({ myds: { base_url: 'https://my.example.com/v1', models: ['my-1'] } });
    const { ctx } = await boot(root);
    const captured: { url?: unknown } = {};
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: any) => {
      captured.url = url;
      return new Response('stub', { status: 404 }); // stream 抛 HTTP 500 → catch 掉，只断言 URL
    }) as unknown as typeof fetch;
    try {
      await ctx.llm.chat({ model: 'my-1', messages: [{ role: 'user', content: 'q' }] }).catch(() => undefined);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(captured.url).toBe('https://my.example.com/v1/chat/completions');
  });
});

describe('ac-llm-pool：热更与生命周期', () => {
  it('config/changed → diff 撤/挂：新增条目注册、删除条目回收', async () => {
    const { ctx } = await boot(tmpRoot({ myds: { base_url: 'https://a/v1', models: ['a-1'] } }));
    expect(ctx.llm.providers()).toContain('myds');
    // 变更：换内容（models 变）→ 重挂；stats 反映新清单
    ctx.config.set('llmProviders', { myds: { base_url: 'https://a/v1', models: ['a-1', 'a-2'] } });
    expect(ctx.llm.stats().find((s) => s.name === 'myds')?.models).toEqual(['a-1', 'a-2']);
    // 删除条目 → 撤注册；无隐式兜底（零注册）
    ctx.config.set('llmProviders', {});
    expect(ctx.llm.providers()).toEqual([]);
  });

  it('hidden 切换（观测变化）不重挂：replaceMeta 原位更新；models/门控变化仍重挂（cr-99）', async () => {
    const { ctx } = await boot(tmpRoot({ myds: { base_url: 'https://a/v1', models: ['a-1'] } }));
    // 先实例化（懒加载——让「不换实例」有实际观察对象）。fetch 必须打桩（cr-1628）：
    // 不打桩则 chat 经瞬时错误重试真发 3 次外联（哑主机名也走真实 DNS/TCP，约 2s）
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('stub', { status: 404 })) as unknown as typeof fetch;
    try {
      await ctx.llm.chat({ provider: 'myds', model: 'a-1', messages: [] }).catch(() => {});
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(ctx.llm.stats().find((s) => s.name === 'myds')?.instantiated).toBe(true);
    // 观测变化：hidden 切换（前端下拉过滤——纯 UI 呈现语义；清单不变）
    ctx.config.set('llmProviders', { myds: { base_url: 'https://a/v1', models: [{ model: 'a-1', hidden: true }] } });
    const afterObserved = ctx.llm.stats().find((s) => s.name === 'myds');
    expect(afterObserved?.modelMeta).toEqual({ 'a-1': { hidden: true } }); // meta 已更新
    expect(afterObserved?.instantiated).toBe(true); // 实例未回收（未重挂）
    // 意图变化：baseUrl 换 → 撤/挂（重挂语义保持）
    ctx.config.set('llmProviders', { myds: { base_url: 'https://b/v1', models: ['a-1'] } });
    const afterIntent = ctx.llm.stats().find((s) => s.name === 'myds');
    expect(afterIntent?.baseUrl).toBe('https://b/v1');
  });

  it('并发额度 maxConcurrent 进注册 meta（stats.concurrency）；额度变更走 replaceMeta 不重挂；非法额度不收（cr-2008）', async () => {
    expect(desiredProviders({ a: { base_url: 'x', maxConcurrent: 3 } }).get('a')?.maxConcurrent).toBe(3);
    expect(desiredProviders({ a: { base_url: 'x', maxConcurrent: 0 } }).get('a')?.maxConcurrent).toBeUndefined();
    expect(desiredProviders({ a: { base_url: 'x', maxConcurrent: '3' } }).get('a')?.maxConcurrent).toBeUndefined();
    const root = tmpRoot({ myds: { base_url: 'https://a/v1', models: ['a-1'], maxConcurrent: 2 } });
    const { ctx } = await boot(root);
    const of = () => ctx.llm.stats().find((s) => s.name === 'myds');
    expect(of()?.concurrency).toEqual({ max: 2, inflight: 0, queued: 0 });
    // 先实例化（懒加载——让「不 close」有实际观察对象）；fetch 打桩同上
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('stub', { status: 404 })) as unknown as typeof fetch;
    try {
      await ctx.llm.chat({ provider: 'myds', model: 'a-1', messages: [] }).catch(() => {});
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(of()?.instantiated).toBe(true);
    // 额度变更：意图签名不变 → replaceMeta 原位（实例未回收、在途流不受影响）
    ctx.config.set('llmProviders', { myds: { base_url: 'https://a/v1', models: ['a-1'], maxConcurrent: 5 } });
    expect(of()?.concurrency).toEqual({ max: 5, inflight: 0, queued: 0 });
    expect(of()?.instantiated).toBe(true);
    // 清空额度 = 不限：键消失
    ctx.config.set('llmProviders', { myds: { base_url: 'https://a/v1', models: ['a-1'] } });
    expect(of()?.concurrency).toBeUndefined();
  });

  it('连接说明 description 进注册 meta（stats.description）；未写回落机械描述；说明变更走 replaceMeta 不重挂（cr-2040）', async () => {
    expect(desiredProviders({ a: { base_url: 'x', description: '  朋友部署的小模型  ' } }).get('a')?.description).toBe('朋友部署的小模型');
    expect(desiredProviders({ a: { base_url: 'x', description: '   ' } }).get('a')?.description).toBeUndefined();
    const { ctx } = await boot(tmpRoot({
      mine: { base_url: 'https://a/v1', models: ['a-1'], description: '朋友本地部署，仅限辅助任务' },
      plain: { base_url: 'https://b/v1', models: ['b-1'] },
    }));
    const of = (n: string) => ctx.llm.stats().find((s) => s.name === n);
    expect(of('mine')?.description).toBe('朋友本地部署，仅限辅助任务');
    expect(of('plain')?.description).toContain('https://b/v1'); // 机械描述 = 协议 + 地址
    // 先实例化（懒加载——让「不 close」有实际观察对象）；fetch 打桩同上
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('stub', { status: 404 })) as unknown as typeof fetch;
    try {
      await ctx.llm.chat({ provider: 'mine', model: 'a-1', messages: [] }).catch(() => {});
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(of('mine')?.instantiated).toBe(true);
    // 说明变更：意图签名不变 → replaceMeta 原位（实例未回收）
    ctx.config.set('llmProviders', { mine: { base_url: 'https://a/v1', models: ['a-1'], description: '改写说明' } });
    expect(of('mine')?.description).toBe('改写说明');
    expect(of('mine')?.instantiated).toBe(true);
    // 清空说明 → 回落机械描述
    ctx.config.set('llmProviders', { mine: { base_url: 'https://a/v1', models: ['a-1'] } });
    expect(of('mine')?.description).toContain('https://a/v1');
  });

  it('行卸载 → 全部注册回收', async () => {
    const root = tmpRoot({ myds: { base_url: 'https://a/v1', models: ['a-1'] } });
    const { ctx, fibers } = await boot(root);
    expect(ctx.llm.providers()).toEqual(['myds']);
    const poolFiber = fibers[fibers.length - 1];
    await poolFiber.dispose();
    expect(ctx.llm.providers()).toEqual([]);
  });

  it('boot 期重名 fail-loud：外部先抢注 → pool 行 apply 抛错', async () => {
    const ctx = new Context();
    const llmFiber = ctx.plugin(llmRow);
    const configFiber = ctx.plugin(configRow as any, { root: tmpRoot({ deepseek: { base_url: 'https://x/v1' } }) });
    await llmFiber;
    await configFiber;
    ctx.llm.register('deepseek', () => ({ stream: async function* () {} }), { models: [] });
    // apply 抛错 → fiber 拒绝（boot fail-loud：错误可诊断，注册中止）
    let err: unknown;
    try {
      await ctx.plugin(poolRow as any);
    } catch (e: unknown) {
      err = e;
    }
    expect(err instanceof Error ? err.message : String(err)).toMatch(/已注册/);
    await llmFiber.dispose();
  });
});

describe('ac-llm-pool：visionModels（多模态一期）', () => {
  it('anthropic 协议同款门控：visionModels 透传 → 原生 image 块进 /v1/messages；未命中剥离（cr-1909）', async () => {
    const root = tmpRoot({
      claude: { protocol: 'anthropic', base_url: 'https://api.anthropic.com', models: ['c-v', 'c-t'], visionModels: ['c-v'] },
    });
    const { ctx } = await boot(root);
    const bodies: any[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response('stub', { status: 404 }); // 只断言请求体形状
    }) as unknown as typeof fetch;
    const att = [{ kind: 'image' as const, ref: 'https://cdn.example.com/x.png' }];
    try {
      await ctx.llm
        .chat({ model: 'c-v', messages: [{ role: 'user', content: 'q', attachments: att }] })
        .catch(() => undefined);
      expect(bodies[0].messages[0]).toEqual({
        role: 'user',
        content: [{ type: 'text', text: 'q' }, { type: 'image', source: { type: 'url', url: 'https://cdn.example.com/x.png' } }],
      });
      await ctx.llm
        .chat({ model: 'c-t', messages: [{ role: 'user', content: 'q', attachments: att }] })
        .catch(() => undefined);
      expect(bodies[1].messages[0]).toEqual({ role: 'user', content: 'q' });
      // 门控同源：visionOf 与实例物化读同一份 effectiveVision
      expect(ctx.llm.visionOf('c-v', 'claude')).toBe(true);
      expect(ctx.llm.visionOf('c-t', 'claude')).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('anthropic 条目 authHeader=authorization 透传 → Bearer 头（cr-1910）；缺省 x-api-key；openai 语义不变（裸头值）', async () => {
    const root = tmpRoot({
      'claude-gw': { protocol: 'anthropic', base_url: 'https://gw.example', models: ['m'], authHeader: 'authorization' },
      'claude-official': { protocol: 'anthropic', base_url: 'https://api.anthropic.com', models: ['m'] },
      azure: { base_url: 'https://az.example/openai/v1', models: ['m'], authHeader: 'api-key' },
    });
    const { ctx } = await boot(root);
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
      seen.push({ url: String(url), headers: init.headers });
      return new Response('stub', { status: 404 });
    }) as unknown as typeof fetch;
    try {
      // 本夹具不装 credentials 行——经路由入参 api_key 显式给 key（凭据注入对上游显式值不覆盖）；
      // provider 显式指定（name@model 拆分是调用方职责，路由器不拆）
      for (const provider of ['claude-gw', 'claude-official', 'azure']) {
        await ctx.llm.chat({ provider, model: 'm', messages: [{ role: 'user', content: 'q' }], api_key: 'sk-x' }).catch(() => undefined);
      }


      expect(seen[0].headers.authorization).toBe('Bearer sk-x');
      expect(seen[0].headers['x-api-key']).toBeUndefined();
      expect(seen[1].headers['x-api-key']).toBe('sk-x');
      expect(seen[1].headers.authorization).toBeUndefined();
      expect(seen[2].headers['api-key']).toBe('sk-x'); // openai 库：头名 + 裸值（Azure 形态）——语义不变
      expect(seen[2].headers.authorization).toBeUndefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('contextWindow 容量声明进 modelMeta（正整数收，非正整数/非整数弃；cr-99 观测面）', () => {
    const d = desiredProviders({
      ds: {
        base_url: 'https://a/v1',
        models: [
          { model: 'big', contextWindow: 1_000_000 },
          { model: 'bad-float', contextWindow: 1.5 },
          { model: 'bad-neg', contextWindow: -1 },
          'plain',
        ],
      },
    });
    expect(d.get('ds')!.modelMeta).toEqual({ big: { contextWindow: 1_000_000 } });
  });

  it('desiredProviders 解析 visionModels（非字符串项过滤；缺省空清单）', () => {
    const d = desiredProviders({
      ds: { base_url: 'https://a/v1', visionModels: ['deepseek-v4-flash-vision-exp', 42, null, ''] },
      plain: { base_url: 'https://b/v1' },
    })!;
    expect(d.get('ds')!.visionModels).toEqual(['deepseek-v4-flash-vision-exp']);
    expect(d.get('plain')!.visionModels).toEqual([]);
  });

  it('端到端：命中模型物化 image_url 块、未命中剥离；热更改清单重挂生效', async () => {
    const root = tmpRoot({
      myds: { base_url: 'https://a/v1', models: ['v-1', 't-1'], visionModels: ['v-1'] },
    });
    const { ctx } = await boot(root);
    const bodies: any[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response('stub', { status: 404 }); // 只断言请求体形状
    }) as unknown as typeof fetch;
    const att = [{ kind: 'image' as const, ref: 'https://cdn.example.com/x.png' }];
    try {
      // 命中 v-1：http 引用直传物化为 image_url 块
      await ctx.llm
        .chat({ model: 'v-1', messages: [{ role: 'user', content: 'q', attachments: att }] })
        .catch(() => undefined);
      expect(bodies[0].messages[0].content).toEqual([
        { type: 'text', text: 'q' },
        { type: 'image_url', image_url: { url: 'https://cdn.example.com/x.png' } },
      ]);
      // 未命中 t-1：attachments 剥离、content 保持字符串
      await ctx.llm
        .chat({ model: 't-1', messages: [{ role: 'user', content: 'q', attachments: att }] })
        .catch(() => undefined);
      expect(bodies[1].messages[0].content).toBe('q');
      expect(bodies[1].messages[0]).not.toHaveProperty('attachments');
      // 热更：t-1 加入清单 → 重挂后物化生效（visionModels 进内容签名）
      ctx.config.set('llmProviders', {
        myds: { base_url: 'https://a/v1', models: ['v-1', 't-1'], visionModels: ['v-1', 't-1'] },
      });
      await ctx.llm
        .chat({ model: 't-1', messages: [{ role: 'user', content: 'q', attachments: att }] })
        .catch(() => undefined);
      expect(Array.isArray(bodies[2].messages[0].content)).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('真实 workspace 物化（M4 LRU）：文件 → data: URL，重复物化命中缓存同值', async () => {
    // 上传一张真图进 workspace（saveUpload 服务方法）
    const root = tmpRoot({
      myds: { base_url: 'https://a/v1', models: ['v-1'], visionModels: ['v-1'] },
    });
    const png = Buffer.from(
      // 1×1 PNG（合法文件头即可——物化只读字节不看内容）
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const { ctx } = await bootWithWorkspace(root);
    const rel = 'files/user/_tmp/dot.png';
    fs.mkdirSync(path.join(root, 'files/user/_tmp'), { recursive: true });
    fs.writeFileSync(path.join(root, rel), png);
    const up = { path: rel };

    const bodies: any[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response('stub', { status: 404 });
    }) as unknown as typeof fetch;
    try {
      const att = [{ kind: 'image' as const, ref: up.path }];
      // 同一引用两次物化（第二次经 LRU 缓存）——请求体逐字节同值
      await ctx.llm.chat({ model: 'v-1', messages: [{ role: 'user', content: 'q', attachments: att }] }).catch(() => undefined);
      await ctx.llm.chat({ model: 'v-1', messages: [{ role: 'user', content: 'q', attachments: att }] }).catch(() => undefined);
      const b1 = bodies[0].messages[0].content as any[];
      const b2 = bodies[1].messages[0].content as any[];
      expect(b1[1].image_url.url).toMatch(/^data:image\/png;base64,/);
      expect(b1[1].image_url.url).toBe(b2[1].image_url.url);
      // 文件被覆写（mtime/size 变）→ 缓存失效重新物化
      fs.writeFileSync(path.join(root, up.path), Buffer.concat([png, png]));
      await ctx.llm.chat({ model: 'v-1', messages: [{ role: 'user', content: 'q', attachments: att }] }).catch(() => undefined);
      const b3 = (bodies[2].messages[0].content as any[])[1].image_url.url;
      expect(b3).not.toBe(b1[1].image_url.url);
      // 非 MIME 表扩展名（.exe）→ 不物化 → 降级占位
      fs.writeFileSync(path.join(root, 'files/user/_tmp/bad.exe'), Buffer.from('x'));
      await ctx.llm.chat({
        model: 'v-1',
        messages: [{ role: 'user', content: 'q', attachments: [{ kind: 'image', ref: 'files/user/_tmp/bad.exe', filename: 'bad.exe' }] }],
      }).catch(() => undefined);
      const b4 = bodies[3].messages[0].content as any[];
      expect(b4[1]).toEqual({ type: 'text', text: '[图片不可用（文件缺失或超限，重试无意义；附件每轮按文件现状重新加载，注入后文件被删除或清理的，此后各轮恒显示本占位——此前对它的观察仍有效）: bad.exe]' });
      // cr-1704：注入后文件被删 → 同 ref 后续轮降级占位（LRU 缓存不给已删文件
      // 续命——删除/撤权须即时生效）；占位自带回放语境（此前观察仍有效）
      fs.rmSync(path.join(root, up.path));
      await ctx.llm.chat({ model: 'v-1', messages: [{ role: 'user', content: 'q', attachments: att }] }).catch(() => undefined);
      expect(bodies[4].messages[0].content[1]).toEqual({ type: 'text', text: '[图片不可用（文件缺失或超限，重试无意义；附件每轮按文件现状重新加载，注入后文件被删除或清理的，此后各轮恒显示本占位——此前对它的观察仍有效）: files/user/_tmp/dot.png]' });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('cr-1468 尺寸守卫：超 8192px 图拒物化 → 降级占位；正常尺寸照常物化', async () => {
    // 24 字节合法 PNG 头（IHDR 声明 9000×14000）——物化只看头不看像素数据
    const oversize = Buffer.alloc(24);
    oversize.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    oversize.writeUInt32BE(9000, 16);
    oversize.writeUInt32BE(14000, 20);
    const root = tmpRoot({
      myds: { base_url: 'https://a/v1', models: ['v-1'], visionModels: ['v-1'] },
    });
    const { ctx } = await bootWithWorkspace(root);
    fs.mkdirSync(path.join(root, 'files/user/_tmp'), { recursive: true });
    fs.writeFileSync(path.join(root, 'files/user/_tmp/tall.png'), oversize);
    // 同头但 800×600（不超限——对照组，走正常物化）
    const normal = Buffer.from(oversize);
    normal.writeUInt32BE(800, 16);
    normal.writeUInt32BE(600, 20);
    fs.writeFileSync(path.join(root, 'files/user/_tmp/normal.png'), normal);

    const bodies: any[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response('stub', { status: 404 });
    }) as unknown as typeof fetch;
    try {
      await ctx.llm.chat({
        model: 'v-1',
        messages: [{ role: 'user', content: 'q', attachments: [{ kind: 'image', ref: 'files/user/_tmp/tall.png', filename: 'tall.png' }] }],
      }).catch(() => undefined);
      const tall = bodies[0].messages[0].content as any[];
      expect(tall[1]).toEqual({ type: 'text', text: '[图片不可用（文件缺失或超限，重试无意义；附件每轮按文件现状重新加载，注入后文件被删除或清理的，此后各轮恒显示本占位——此前对它的观察仍有效）: tall.png]' });

      await ctx.llm.chat({
        model: 'v-1',
        messages: [{ role: 'user', content: 'q', attachments: [{ kind: 'image', ref: 'files/user/_tmp/normal.png', filename: 'normal.png' }] }],
      }).catch(() => undefined);
      const okUrl = (bodies[1].messages[0].content as any[])[1].image_url.url as string;
      expect(okUrl).toMatch(/^data:image\/png;base64,/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('模型能力元数据（models 宽容双形态 + vision 并集门控）', () => {
  it('desiredProviders：对象形态 models 进路由清单 + modelMeta 提取', () => {
    const d = desiredProviders({
      ds: {
        base_url: 'https://a/v1',
        models: ['t-1', { model: 'v-1', vision: true }, { model: 'h-1', hidden: true }],
      },
    })!;
    expect(d.get('ds')!.models).toEqual(['t-1', 'v-1', 'h-1']); // 裸名进路由（hidden 不影响）
    expect(d.get('ds')!.modelMeta).toEqual({ 'v-1': { vision: true }, 'h-1': { hidden: true } });
  });

  it('vision 并集门控：models[].vision 标志与显式 visionModels 同效物化；热更探测标志即时生效', async () => {
    const root = tmpRoot({
      myds: { base_url: 'https://a/v1', models: [{ model: 'v-1', vision: true }, 't-1'] },
    });
    const { ctx } = await boot(root);
    const bodies: any[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response('stub', { status: 404 });
    }) as unknown as typeof fetch;
    const att = [{ kind: 'image' as const, ref: 'https://cdn.example.com/x.png' }];
    try {
      // v-1：探测标志 vision:true → 物化（未配置 visionModels）
      await ctx.llm.chat({ model: 'v-1', messages: [{ role: 'user', content: 'q', attachments: att }] }).catch(() => undefined);
      expect(Array.isArray(bodies[0].messages[0].content)).toBe(true);
      // t-1：无标志 → 剥离（fail-closed）
      await ctx.llm.chat({ model: 't-1', messages: [{ role: 'user', content: 'q', attachments: att }] }).catch(() => undefined);
      expect(bodies[1].messages[0].content).toBe('q');
      // 热更：t-1 补探测标志 → 重挂后物化（modelMeta 进内容签名）
      ctx.config.set('llmProviders', {
        myds: { base_url: 'https://a/v1', models: [{ model: 'v-1', vision: true }, { model: 't-1', vision: true }] },
      });
      await ctx.llm.chat({ model: 't-1', messages: [{ role: 'user', content: 'q', attachments: att }] }).catch(() => undefined);
      expect(Array.isArray(bodies[2].messages[0].content)).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('stats 透出 modelMeta（llm/providers → 前端徽章/过滤数据源）', async () => {
    const { ctx } = await boot(
      tmpRoot({ myds: { base_url: 'https://a/v1', models: ['t-1', { model: 'v-1', vision: true }, { model: 'h-1', hidden: true }] } }),
    );
    const stat = ctx.llm.stats().find((s) => s.name === 'myds')!;
    expect(stat.models).toEqual(['t-1', 'v-1', 'h-1']);
    expect(stat.modelMeta).toEqual({ 'v-1': { vision: true }, 'h-1': { hidden: true } });
  });

  it('注册 meta.visionModels 并集透出 + visionOf 与适配层 matcher 对拍（两处单源锁死）', async () => {
    const { ctx } = await boot(
      tmpRoot({
        myds: {
          base_url: 'https://a/v1',
          visionModels: ['explicit-v'],
          models: [{ model: 'probed-v', vision: true }, 't-1'],
        },
      }),
    );
    const stat = ctx.llm.stats().find((s) => s.name === 'myds')!;
    // 有效并集：显式清单 ∪ 探测标志
    expect(stat.visionModels).toEqual(['explicit-v', 'probed-v']);
    // visionOf 判定（系统提示词消费面）
    expect(ctx.llm.visionOf('explicit-v', 'myds')).toBe(true);
    expect(ctx.llm.visionOf('probed-v', 'myds')).toBe(true);
    expect(ctx.llm.visionOf('t-1', 'myds')).toBe(false);
    // 与适配层纯库 matcher 逐组对拍（ac-llm 本地实现同口径——防两处漂移）
    const { modelMatchesPatterns } = await import('ac-openai-completions');
    for (const model of ['explicit-v', 'explicit-v-mini', 'probed-v', 't-1', 'x']) {
      expect(ctx.llm.visionOf(model, 'myds')).toBe(modelMatchesPatterns(model, stat.visionModels));
    }
  });
});

describe('D3 透传：timeout_ms / headers（池条目 → 协议层）', () => {
  it('desiredProviders 解析：正有限数/字符串值项收，其余忽略（回落协议层默认）', () => {
    const d = desiredProviders({
      gw: {
        base_url: 'https://a/v1',
        timeout_ms: 30_000,
        headers: { 'x-gateway-key': 'k1', 'x-num': 42, 'x-obj': { a: 1 }, 'x-null': null },
      },
      bad: { base_url: 'https://b/v1', timeout_ms: -5, headers: ['nope'] },
      plain: { base_url: 'https://c/v1' },
    })!;
    expect(d.get('gw')!.timeoutMs).toBe(30_000);
    expect(d.get('gw')!.headers).toEqual({ 'x-gateway-key': 'k1' });
    expect(d.get('bad')!.timeoutMs).toBeUndefined();
    expect(d.get('bad')!.headers).toBeUndefined();
    expect(d.get('plain')!.timeoutMs).toBeUndefined();
    expect(d.get('plain')!.headers).toBeUndefined();
  });

  it('normalizePoolHeaders：非对象/空对象/全非法值 → undefined；string 值项原样保留', () => {
    expect(normalizePoolHeaders(undefined)).toBeUndefined();
    expect(normalizePoolHeaders(null)).toBeUndefined();
    expect(normalizePoolHeaders(['a'])).toBeUndefined();
    expect(normalizePoolHeaders({})).toBeUndefined();
    expect(normalizePoolHeaders({ a: 'x', b: 1 })).toEqual({ a: 'x' });
    expect(normalizePoolHeaders({ a: 1, b: null })).toBeUndefined();
  });

  it('工厂接线：headers 真正进请求头（同名覆盖内置 authorization）', async () => {
    const root = tmpRoot({
      gw: {
        base_url: 'https://a/v1',
        models: ['m-1'],
        headers: { 'x-gateway-key': 'secret', authorization: 'Bearer gw-token' },
      },
    });
    const { ctx } = await boot(root);
    const captured: { init?: any } = {};
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      captured.init = init;
      return new Response('stub', { status: 404 }); // stream 抛 HTTP 500 → catch 掉，只断言头
    }) as unknown as typeof fetch;
    try {
      await ctx.llm.chat({ model: 'm-1', messages: [{ role: 'user', content: 'q' }] }).catch(() => undefined);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(captured.init.headers['x-gateway-key']).toBe('secret');
    expect(captured.init.headers.authorization).toBe('Bearer gw-token'); // 同名覆盖
  });

  it('timeout_ms 端到端 + 热更重挂：缩短超时 → 挂起连接按新窗口中止', async () => {
    const root = tmpRoot({ gw: { base_url: 'https://a/v1', models: ['m-1'], timeout_ms: 5000 } });
    const { ctx } = await boot(root);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) =>
      new Promise<never>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      })) as unknown as typeof fetch;
    try {
      // 热更：5000 → 80（timeout_ms 进内容签名 → 撤旧挂新，新实例按 80ms 兜底）
      ctx.config.set('llmProviders', { gw: { base_url: 'https://a/v1', models: ['m-1'], timeout_ms: 80 } });
      await expect(ctx.llm.chat({ model: 'm-1', messages: [{ role: 'user', content: 'q' }] })).rejects.toThrow(
        /LLM 响应超时/,
      );
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('D4 接口格式：api 条目（responses = POST /responses）', () => {
  it("api:'responses' → 请求打 /responses；缺省 → /chat/completions", async () => {
    const root = tmpRoot({
      rsp: { base_url: 'https://r.example/v1', models: ['m-1'], api: 'responses' },
      ccm: { base_url: 'https://c.example/v1', models: ['m-2'] },
    });
    const { ctx } = await boot(root);
    const urls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: any) => {
      urls.push(String(url));
      return new Response('stub', { status: 404 }); // 仅捕获 URL，错误被 catch
    }) as unknown as typeof fetch;
    try {
      await ctx.llm.chat({ provider: 'rsp', model: 'm-1', messages: [{ role: 'user', content: 'q' }] }).catch(() => undefined);
      await ctx.llm.chat({ provider: 'ccm', model: 'm-2', messages: [{ role: 'user', content: 'q' }] }).catch(() => undefined);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(urls).toEqual(['https://r.example/v1/responses', 'https://c.example/v1/chat/completions']);
  });

  it('api 进内容签名：热更切格式即重挂（换端点生效）', async () => {
    const root = tmpRoot({ gw: { base_url: 'https://g.example/v1', models: ['m-1'] } });
    const { ctx } = await boot(root);
    const urls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: any) => {
      urls.push(String(url));
      return new Response('stub', { status: 404 });
    }) as unknown as typeof fetch;
    try {
      await ctx.llm.chat({ provider: 'gw', model: 'm-1', messages: [{ role: 'user', content: 'q' }] }).catch(() => undefined);
      ctx.config.set('llmProviders', { gw: { base_url: 'https://g.example/v1', models: ['m-1'], api: 'responses' } });
      await ctx.llm.chat({ provider: 'gw', model: 'm-1', messages: [{ role: 'user', content: 'q' }] }).catch(() => undefined);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(urls).toEqual(['https://g.example/v1/chat/completions', 'https://g.example/v1/responses']);
  });
});

describe('协议多态（cr-39：protocol 字段 + PROTOCOLS 注册表）', () => {
  it('PROTOCOLS 键集 = 四协议；缺省 openai-compat 零迁移', () => {
    expect(Object.keys(PROTOCOLS).sort()).toEqual(['anthropic', 'gemini', 'ollama', 'openai-compat']);
    // 无 protocol 条目 → openai-compat
    const d = desiredProviders({ a: { base_url: 'https://x/v1' } });
    expect(d.get('a')?.protocol).toBe('openai-compat');
    // 显式 protocol 透传
    const d2 = desiredProviders({ b: { protocol: 'anthropic', base_url: 'https://api.anthropic.com' } });
    expect(d2.get('b')?.protocol).toBe('anthropic');
  });

  it('未知协议跳过并带原因（D4）；签名含 protocol——协议变更触发重挂', () => {
    const skipped: Array<[string, string | undefined]> = [];
    desiredProviders({ bad: { protocol: 'nope', base_url: 'https://x' } }, (name, reason) => skipped.push([name, reason]));
    expect(skipped).toHaveLength(1);
    expect(skipped[0][0]).toBe('bad');
    expect(skipped[0][1]).toContain('未知协议');
    // 语义：签名因 protocol 不同而不同（读侧单源验证——signatureOf 未导出，
    // 经 desiredProviders 产物间接锁定的面此处只验 protocol 进 Desired）
    const a = desiredProviders({ x: { protocol: 'ollama', base_url: 'http://l:11434' } });
    expect(a.get('x')?.protocol).toBe('ollama');
  });

  it('anthropic 条目注册：stats 透 protocol + 实例懒构造不触网', async () => {
    const root = tmpRoot({ 'my-claude': { protocol: 'anthropic', base_url: 'https://api.anthropic.com', defaultModel: 'claude-sonnet-4-5' } });
    const { ctx } = await boot(root);
    const stats = ctx.llm.stats().find((s) => s.name === 'my-claude');
    expect(stats?.protocol).toBe('anthropic');
    expect(stats?.description).toContain('Anthropic');
    expect(stats?.instantiated).toBe(false); // 懒构造：注册不触网
    expect(ctx.llm.providers()).toContain('my-claude');
  });

  it('boot 期未知协议 fail-loud（D4 硬错语义）', async () => {
    const root = tmpRoot({ bad: { protocol: 'nope', base_url: 'https://x' } });
    const ctx = new Context();
    const fibers: Fiber[] = [];
    for (const row of [llmRow, configRow, poolRow]) {
      const fiber = row === configRow ? ctx.plugin(row as any, { root }) : ctx.plugin(row as any);
      fibers.push(fiber);
      // pool 行 fail-loud：fiber 以错误 settle
      if (row === poolRow) await expect(fiber).rejects.toThrow(/未知协议|协议配置错误/);
      else await fiber;
    }
    for (const f of [...fibers].reverse()) {
      if (f.uid !== null) await f.dispose();
    }
  });
});

// cr-1280：能力缺口可观测化——此前「服务缺 resolveFile」与「文件不可物化」
// 同形静默 undefined，图片全域降级 `[图片不可用: …]` 却零日志线索
//（cr-1279 第三处断点即此）。告警按 resolver 实例去重（逐 ref 报会刷屏）。
describe('媒体物化能力缺口告警（cr-1280）', () => {
  it('ctx.workspace 缺 resolveFile：首次物化 warn 一次，后续带图轮不再刷屏', async () => {
    const root = tmpRoot({ myds: { base_url: 'https://a/v1', models: ['v-1'], visionModels: ['v-1'] } });
    const { ctx } = await boot(root); // 无 workspace 桩 = 服务面缺 resolveFile
    const warns: string[] = [];
    // 级别闸：logger 缺省阈值 1（info）会把 warn(2) 过滤掉——显式放开到 error 级全收
    ctx.logger.exporter({
      levels: { default: 4 },
      export: (m: { args: unknown[] }) => { warns.push(String(m.args[0])); },
    } as never);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('stub', { status: 404 })) as unknown as typeof fetch;
    try {
      for (let i = 0; i < 3; i++) {
        await ctx.llm.chat({
          model: 'v-1',
          messages: [{ role: 'user', content: 'q', attachments: [{ kind: 'image', ref: `files/user/_tmp/${i}.png` }] }],
        }).catch(() => undefined);
      }
    } finally {
      globalThis.fetch = realFetch;
    }
    const hits = warns.filter((w) => w.includes('缺 resolveFile'));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain('媒体引用一律不可物化');
  });
});

