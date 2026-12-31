import { describe, it, expect } from 'vitest';
import { OpenAICompletions, mapChunk, sseDataEvents } from '../src/index';

function textStream(text: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

function sseResponse(events: string[], status = 200): Response {
  const body = textStream(events.map((e) => `data: ${e}\n\n`).join(''));
  return new Response(body, { status });
}

function jsonFetch(captured: { url?: unknown; init?: any }, respond: () => Response): typeof fetch {
  return (async (url: any, init: any) => {
    captured.url = url;
    captured.init = init;
    return respond();
  }) as unknown as typeof fetch;
}

describe('sseDataEvents', () => {
  it('切分事件、忽略非 data 行、兼容 \\r\\n 与结尾残包', async () => {
    const raw = 'event: x\ndata: {"a":1}\n\r\ndata: {"b":2}\n\n: ping\ndata: tail';
    const out: string[] = [];
    for await (const data of sseDataEvents(textStream(raw))) out.push(data);
    expect(out).toEqual(['{"a":1}', '{"b":2}', 'tail']);
  });
});

describe('mapChunk', () => {
  it('content / reasoning_content / stopReason / usage 映射，空片返回 null', () => {
    expect(mapChunk({ choices: [{ delta: { content: '嗨' }, finish_reason: null }] })).toEqual({ delta: '嗨' });
    expect(mapChunk({ choices: [{ delta: { reasoning_content: '思考' } }] })).toEqual({ delta: '', reasoning: '思考' });
    expect(
      mapChunk({
        choices: [{ delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      }),
    ).toEqual({ delta: '', stopReason: 'stop', usage: { prompt: 3, completion: 4, total: 7 } });
    expect(mapChunk({ choices: [{ delta: {} }] })).toBeNull();
    expect(mapChunk({ usage: { prompt_tokens: 1, completion_tokens: 1 } })).toEqual({
      delta: '',
      usage: { prompt: 1, completion: 1 },
    });
  });

  it('tool_calls 空冲洗片（仅 index，id/name/arguments 全空）被丢弃', () => {
    // 全空分片进聚合器会产出 id/name 双空的幻影调用
    // → loop 执行 "unknown tool:" + 落一条无结果的工具卡
    expect(mapChunk({ choices: [{ delta: { tool_calls: [{ index: 0 }] } }] })).toBeNull();
    // 与真实分片混排时只保留真实分片
    expect(
      mapChunk({ choices: [{ delta: { tool_calls: [
        { index: 0, id: 'c1', function: { name: 'read', arguments: '{"a":1}' } },
        { index: 1 },
      ] } }] }),
    ).toEqual({ delta: '', toolCalls: [{ index: 0, id: 'c1', name: 'read', argumentsDelta: '{"a":1}' }] });
  });
});

describe('OpenAICompletions', () => {
  it('stream：请求形态（URL 归一/鉴权/stream 标志）与 [DONE] 终止', async () => {
    const captured: { url?: unknown; init?: any } = {};
    const client = new OpenAICompletions({
      apiKey: 'sk-test',
      baseUrl: 'https://api.example.com/v1/',
      fetchImpl: jsonFetch(captured, () =>
        sseResponse([
          JSON.stringify({ choices: [{ delta: { content: '你' } }] }),
          JSON.stringify({ choices: [{ delta: { content: '好' } }] }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
          '[DONE]',
        ]),
      ),
    });
    const chunks: Array<{ delta: string; stopReason?: string }> = [];
    for await (const chunk of client.stream({ model: 'x-1', messages: [{ role: 'user', content: 'hi' }] })) {
      chunks.push(chunk);
    }
    expect(captured.url).toBe('https://api.example.com/v1/chat/completions');
    expect(captured.init.headers.authorization).toBe('Bearer sk-test');
    expect(JSON.parse(captured.init.body)).toMatchObject({
      model: 'x-1',
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(chunks.map((c) => c.delta).join('')).toBe('你好');
    expect(chunks.at(-1)?.stopReason).toBe('stop');
  });

  it('请求体 lone surrogate 清洗（防线3）：孤立转义替换为替换符，成对转义不动', async () => {
    // DeepSeek 400 兜底：上游截断面失守产出 lone surrogate
    // 进消息 content → JSON.stringify 输出 \ud83d 孤立转义文本 → 网关 400
    // "lone leading surrogate"
    const captured: { url?: unknown; init?: any } = {};
    const client = new OpenAICompletions({
      fetchImpl: jsonFetch(captured, () => sseResponse([
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        '[DONE]',
      ])),
    });
    for await (const _c of client.stream({ model: 'm', messages: [
      { role: 'user', content: '毒\uD83D料' }, // lone high surrogate
      { role: 'user', content: '好😀的' },   // 成对代理对（必须原样保留）
    ] })) { /* 收尽流 */ }
    const body = captured.init.body as string;
    expect(body).not.toContain('\\ud83d"');
    expect(body).toContain('\\ufffd');
    // 合法 emoji 字面存活（JSON.stringify 只转义不可表示字符——成对代理对
    // 原样输出，不受清洗牵连）
    expect(body).toContain('好😀的');
  });

  it('chat：聚合 delta/reasoning/usage，defaultModel 兜底', async () => {
    const client = new OpenAICompletions({
      defaultModel: 'm-1',
      fetchImpl: jsonFetch({}, () =>
        sseResponse([
          JSON.stringify({ choices: [{ delta: { reasoning_content: '想一想' } }] }),
          JSON.stringify({ choices: [{ delta: { content: '答案' } }] }),
          JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 2 },
          }),
          '[DONE]',
        ]),
      ),
    });
    const result = await client.chat({ messages: [{ role: 'user', content: 'q' }] });
    expect(result).toMatchObject({
      model: 'm-1',
      text: '答案',
      reasoning: '想一想',
      stopReason: 'stop',
      usage: { prompt: 1, completion: 2 },
    });
  });

  it('HTTP 非 2xx → 抛错含状态码与响应体', async () => {
    const client = new OpenAICompletions({
      fetchImpl: jsonFetch({}, () => new Response('{"error":"bad key"}', { status: 401 })),
    });
    await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] })).rejects.toThrow(
      /LLM HTTP 401/,
    );
  });

  it('close 后拒绝后续调用', async () => {
    const client = new OpenAICompletions({
      fetchImpl: jsonFetch({}, () => sseResponse(['[DONE]'])),
    });
    client.close();
    await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] })).rejects.toThrow(/已 close/);
  });

  it('params.api_key 单次覆盖构造 key，且绝不进请求体（传输层键剥离）', async () => {
    // ① 覆盖：authorization 用 params.api_key 而非构造 apiKey
    const captured: { url?: unknown; init?: any } = {};
    const client = new OpenAICompletions({
      apiKey: 'sk-ctor',
      fetchImpl: jsonFetch(captured, () => sseResponse(['[DONE]'])),
    });
    await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }], api_key: 'sk-percall' });
    expect(captured.init.headers.authorization).toBe('Bearer sk-percall');
    expect(JSON.parse(captured.init.body)).not.toHaveProperty('api_key');

    // ② 无覆盖：回落构造 key
    await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] });
    expect(captured.init.headers.authorization).toBe('Bearer sk-ctor');

    // ③ 两者皆无：无 authorization 头
    const bare = new OpenAICompletions({ fetchImpl: jsonFetch(captured, () => sseResponse(['[DONE]'])) });
    await bare.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] });
    expect(captured.init.headers.authorization).toBeUndefined();
  });

  it('provider 路由键不进请求体（OpenAI 严格校验未知顶层字段）', async () => {
    const captured: { init?: any } = {};
    const client = new OpenAICompletions({ fetchImpl: jsonFetch(captured, () => sseResponse(['[DONE]'])) });
    await client.chat({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'q' }], provider: 'openai' });
    const body = JSON.parse(captured.init.body);
    expect(body).not.toHaveProperty('provider');
    expect(body).toMatchObject({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'q' }] });
  });

  it('max_tokens 指误 400 → 改名 max_completion_tokens 重试一次（OpenAI 推理系模型）', async () => {
    const bodies: any[] = [];
    const client = new OpenAICompletions({
      fetchImpl: (async (_url: any, init: any) => {
        bodies.push(JSON.parse(init.body));
        if (bodies.length === 1) {
          return new Response(
            JSON.stringify({
              error: { message: "'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." },
            }),
            { status: 400 },
          );
        }
        return sseResponse([
          JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }),
          '[DONE]',
        ]);
      }) as unknown as typeof fetch,
    });
    const result = await client.chat({ model: 'gpt-5', messages: [{ role: 'user', content: 'q' }], max_tokens: 512 });
    expect(result.text).toBe('ok');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ model: 'gpt-5', max_tokens: 512 });
    expect(bodies[1]).not.toHaveProperty('max_tokens');
    expect(bodies[1]).toMatchObject({ model: 'gpt-5', max_completion_tokens: 512 });
  });

  it('普通 400（非 max_tokens 指误）不改写不重试，原样抛错', async () => {
    let calls = 0;
    const client = new OpenAICompletions({
      fetchImpl: (async () => {
        calls += 1;
        return new Response('{"error":{"message":"invalid model id"}}', { status: 400 });
      }) as unknown as typeof fetch,
    });
    await expect(
      client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }], max_tokens: 10 }),
    ).rejects.toThrow(/LLM HTTP 400: .*invalid model id/);
    expect(calls).toBe(1);
  });

  // cr-2229 2026-12-31：智谱网关缺省整段缓冲 tool_calls 参数（生成期零 data
  // 事件，大参数撞 180s 无进展超时）——官方 tool_stream 切换为随流逐步返回
  describe('tool_stream 方言（智谱端点）', () => {
    const tools = [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }];
    const okSse = () => sseResponse([JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }), '[DONE]']);

    it('智谱域 + tools → 注入 tool_stream:true；无 tools 不注入；调用方显式给值不覆盖', async () => {
      const bodies: any[] = [];
      const client = new OpenAICompletions({
        baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
        fetchImpl: (async (_url: any, init: any) => {
          bodies.push(JSON.parse(init.body));
          return okSse();
        }) as unknown as typeof fetch,
      });
      await client.chat({ model: 'glm-5.4', messages: [{ role: 'user', content: 'q' }], tools });
      await client.chat({ model: 'glm-5.4', messages: [{ role: 'user', content: 'q' }] });
      await client.chat({ model: 'glm-5.4', messages: [{ role: 'user', content: 'q' }], tools, tool_stream: false });
      expect(bodies[0]).toMatchObject({ tool_stream: true, tools });
      expect(bodies[1]).not.toHaveProperty('tool_stream');
      // 显式值原样透传（spread 序：bodyParams 后置胜出）
      expect(bodies[2]).toMatchObject({ tool_stream: false });
    });

    it('非智谱域不注入（OpenAI / DeepSeek 零影响）', async () => {
      for (const baseUrl of ['https://api.openai.com/v1', 'https://api.deepseek.com']) {
        const captured: { init?: any } = {};
        const client = new OpenAICompletions({ baseUrl, fetchImpl: jsonFetch(captured, () => okSse()) });
        await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }], tools });
        expect(JSON.parse(captured.init.body)).not.toHaveProperty('tool_stream');
      }
    });

    it('端点对 tool_stream 回 400 → 摘键重试一次（老模型不支持的形态）', async () => {
      const bodies: any[] = [];
      const client = new OpenAICompletions({
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        fetchImpl: (async (_url: any, init: any) => {
          bodies.push(JSON.parse(init.body));
          if (bodies.length === 1) {
            return new Response(JSON.stringify({ error: { message: 'model does not support tool_stream' } }), { status: 400 });
          }
          return okSse();
        }) as unknown as typeof fetch,
      });
      const result = await client.chat({ model: 'glm-4-flash', messages: [{ role: 'user', content: 'q' }], tools });
      expect(result.text).toBe('ok');
      expect(bodies).toHaveLength(2);
      expect(bodies[0].tool_stream).toBe(true);
      expect(bodies[1]).not.toHaveProperty('tool_stream');
      expect(bodies[1]).toMatchObject({ tools });
    });

    it('与 tool_stream 无关的 400 不触发摘键重试，原样抛错', async () => {
      let calls = 0;
      const client = new OpenAICompletions({
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        fetchImpl: (async () => {
          calls += 1;
          return new Response('{"error":{"message":"invalid model id"}}', { status: 400 });
        }) as unknown as typeof fetch,
      });
      await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }], tools })).rejects.toThrow(/LLM HTTP 400: .*invalid model id/);
      expect(calls).toBe(1);
    });
  });
});

describe('attachments 物化（多模态传输边界）', () => {
  /** 捕获请求体消息的快捷件 */
  async function bodyMessagesOf(
    options: ConstructorParameters<typeof OpenAICompletions>[0],
    messages: Array<{ role: string; content: unknown; attachments?: unknown }>,
    model = 'vision-x',
  ): Promise<any[]> {
    const captured: { init?: any } = {};
    const client = new OpenAICompletions({
      ...options,
      fetchImpl: jsonFetch(captured, () => sseResponse(['[DONE]'])),
    });
    await client.chat({ model, messages: messages as any });
    return JSON.parse(captured.init.body).messages;
  }

  it('视觉模型 + user 消息：物化为 [text, image_url] 块，attachments 键不进 body', async () => {
    const messages = await bodyMessagesOf(
      {
        visionModels: ['vision-x'],
        resolveMedia: async (ref) => `data:image/png;base64,${ref}`,
      },
      [
        {
          role: 'user',
          content: '看图',
          attachments: [{ kind: 'image', ref: 'files/a/_tmp/x.png', filename: 'x.png', detail: 'low' }],
        },
      ],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: '看图' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,files/a/_tmp/x.png', detail: 'low' } },
    ]);
    expect(messages[0]).not.toHaveProperty('attachments');
  });

  it('http(s) 引用直传 provider，不经 resolveMedia', async () => {
    const resolved: string[] = [];
    const messages = await bodyMessagesOf(
      {
        visionModels: ['*'],
        resolveMedia: async (ref) => {
          resolved.push(ref);
          return 'data:image/png;base64,zz';
        },
      },
      [{ role: 'user', content: '', attachments: [{ kind: 'image', ref: 'https://cdn.example.com/a.jpg' }] }],
    );
    expect(resolved).toEqual([]);
    expect(messages[0].content).toEqual([{ type: 'image_url', image_url: { url: 'https://cdn.example.com/a.jpg' } }]);
  });

  it('非视觉模型：attachments 剥离、content 保持字符串（非视觉模型不 400）', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['other-v'], resolveMedia: async () => 'data:image/png;base64,zz' },
      [{ role: 'user', content: '看图\n[附件] files/a/_tmp/x.png', attachments: [{ kind: 'image', ref: 'files/a/_tmp/x.png' }] }],
    );
    expect(messages[0].content).toBe('看图\n[附件] files/a/_tmp/x.png');
    expect(messages[0]).not.toHaveProperty('attachments');
  });

  it('visionModels 未配置：一律剥离（fail-closed）', async () => {
    const messages = await bodyMessagesOf(
      { resolveMedia: async () => 'data:image/png;base64,zz' },
      [{ role: 'user', content: 'q', attachments: [{ kind: 'image', ref: 'files/a/_tmp/x.png' }] }],
    );
    expect(messages[0].content).toBe('q');
    expect(messages[0]).not.toHaveProperty('attachments');
  });

  it('前缀/通配匹配：vision-x-mini 命中 vision-x 前缀；* 全放行', async () => {
    const resolved = async () => 'data:image/png;base64,zz';
    const byPrefix = await bodyMessagesOf(
      { visionModels: ['vision-x'], resolveMedia: resolved },
      [{ role: 'user', content: 'q', attachments: [{ kind: 'image', ref: 'files/a.png' }] }],
      'vision-x-mini',
    );
    expect(Array.isArray(byPrefix[0].content)).toBe(true);
  });

  it('自愈：带媒体 400 → 降级剔除媒体重试成功；后续轮次直接跳过坏引用', async () => {
    const bodies: any[] = [];
    let n = 0;
    const client = new OpenAICompletions({
      visionModels: ['v'],
      resolveMedia: async (ref) => `data:image/png;base64,${ref}`,
      fetchImpl: (async (_u: any, init: any) => {
        bodies.push(JSON.parse(init.body));
        n += 1;
        // 第 1 次（带图）400；第 2 次（已降级）成功；第 3 次起成功
        return n === 1 ? new Response('image rejected', { status: 400 }) : sseResponse(['[DONE]']);
      }) as unknown as typeof fetch,
    });
    const msgs = [{ role: 'user' as const, content: 'q', attachments: [{ kind: 'image' as const, ref: 'files/a/_tmp/x.png', filename: 'x.png' }] }];
    await client.chat({ model: 'v', messages: msgs as any });
    // 第 1 次带图（image_url 块），第 2 次降级（占位文本）
    expect(Array.isArray(bodies[0].messages[0].content)).toBe(true);
    expect(JSON.stringify(bodies[1].messages[0].content)).toContain('已跳过');
    // 后续轮次：坏引用不进体（只剩跳过说明，不发 image_url 块）
    await client.chat({ model: 'v', messages: msgs as any });
    expect(JSON.stringify(bodies[2].messages[0].content)).not.toContain('image_url');
    expect(JSON.stringify(bodies[2].messages[0].content)).toContain('已跳过');
  });

  it('自愈：降级重试仍 400 → 撤回标记并如实抛原错（媒体非成因）', async () => {
    let n = 0;
    const bodies: any[] = [];
    const client = new OpenAICompletions({
      visionModels: ['v'],
      resolveMedia: async (ref) => `data:image/png;base64,${ref}`,
      fetchImpl: (async (_u: any, init: any) => {
        bodies.push(JSON.parse(init.body));
        n += 1;
        return new Response('still bad', { status: 400 });
      }) as unknown as typeof fetch,
    });
    const msgs = [{ role: 'user' as const, content: 'q', attachments: [{ kind: 'image' as const, ref: 'files/a/_tmp/y.png' }] }];
    await expect(client.chat({ model: 'v', messages: msgs as any })).rejects.toThrow(/400/);
    expect(n).toBe(2); // 原始 + 一次降级重试
    // 标记已撤回：下一次仍带图（不当成坏引用永久丢弃）
    await client.chat({ model: 'v', messages: msgs as any }).catch(() => undefined);
    expect(JSON.stringify(bodies[2].messages[0].content)).toContain('image_url');
  });

  it('自愈：无媒体的 400 不触发降级重试（只发一次）', async () => {
    let n = 0;
    const client = new OpenAICompletions({
      visionModels: ['v'],
      fetchImpl: (async () => { n += 1; return new Response('bad', { status: 400 }); }) as unknown as typeof fetch,
    });
    await expect(client.chat({ model: 'v', messages: [{ role: 'user', content: 'q' }] as any })).rejects.toThrow(/400/);
    expect(n).toBe(1);
  });

  it('文件附件物化失败 → 同款不可用文案（毒化会话治理：不重试表述）', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['vision-x'], resolveMedia: async () => undefined }, // resolver 拒物化（超限/失效同路径）
      [{ role: 'user', content: '查', attachments: [{ kind: 'file', ref: 'files/gone.pdf', filename: 'gone.pdf' }] }],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: '查' },
      { type: 'text', text: '[文件不可用（文件缺失或超限，重试无意义；附件每轮按文件现状重新加载，注入后文件被删除或清理的，此后各轮恒显示本占位——此前对它的观察仍有效）: gone.pdf]' },
    ]);
  });

  it('物化失败（无 resolver / ref 缺文件）→ 降级文本占位块，不炸请求', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['vision-x'] }, // 无 resolveMedia
      [{ role: 'user', content: '看', attachments: [{ kind: 'image', ref: 'files/gone.png', filename: 'gone.png' }] }],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: '看' },
      { type: 'text', text: '[图片不可用（文件缺失或超限，重试无意义；附件每轮按文件现状重新加载，注入后文件被删除或清理的，此后各轮恒显示本占位——此前对它的观察仍有效）: gone.png]' },
    ]);
  });

  it('注入后文件被删：同一引用首轮成图、次轮降级——占位自带回放语境', async () => {
    let present = true;
    const options = {
      visionModels: ['vision-x'],
      resolveMedia: async () => (present ? 'data:image/png;base64,zz' : undefined),
    };
    const msgs = [{ role: 'user', content: '已注入图片 a.png（read_image 调用回执）', attachments: [{ kind: 'image', ref: 'files/a/_tmp/a.png', filename: 'a.png' }] }];
    const first = await bodyMessagesOf(options, msgs);
    expect(JSON.stringify(first[0].content)).toContain('image_url');
    present = false; // 注入后临时文件被清理——次轮起 resolver 拿不到文件
    const second = await bodyMessagesOf(options, msgs);
    expect(second[0].content).toEqual([
      { type: 'text', text: '已注入图片 a.png（read_image 调用回执）' },
      { type: 'text', text: '[图片不可用（文件缺失或超限，重试无意义；附件每轮按文件现状重新加载，注入后文件被删除或清理的，此后各轮恒显示本占位——此前对它的观察仍有效）: a.png]' },
    ]);
  });

  it('非 user 角色带 attachments：剥离（图片仅 user 位合法）', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['*'], resolveMedia: async () => 'data:image/png;base64,zz' },
      [
        { role: 'system', content: 'sys', attachments: [{ kind: 'image', ref: 'files/a.png' }] },
        { role: 'user', content: 'hi' },
      ],
    );
    expect(messages[0].content).toBe('sys');
    expect(messages[0]).not.toHaveProperty('attachments');
  });

  it('无 attachments 的消息：请求体形状与既有完全一致', async () => {
    const captured: { init?: any } = {};
    const client = new OpenAICompletions({ fetchImpl: jsonFetch(captured, () => sseResponse(['[DONE]'])) });
    await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] });
    expect(JSON.parse(captured.init.body).messages).toEqual([{ role: 'user', content: 'q' }]);
  });

  it('video 附件：http 引用 → video_url 块；workspace 引用 → 降级占位', async () => {
    const messages = await bodyMessagesOf(
      {
        visionModels: ['vision-x'],
        resolveMedia: async () => 'data:video/mp4;base64,zz',
      },
      [
        { role: 'user', content: '看视频', attachments: [{ kind: 'video', ref: 'https://cdn.example.com/a.mp4', filename: 'a.mp4' }] },
        { role: 'user', content: '本地视频', attachments: [{ kind: 'video', ref: 'files/user/_tmp/b.mp4', filename: 'b.mp4' }] },
      ],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: '看视频' },
      { type: 'video_url', video_url: { url: 'https://cdn.example.com/a.mp4' } },
    ]);
    expect(messages[1].content).toEqual([
      { type: 'text', text: '本地视频' },
      { type: 'text', text: '[视频仅支持 URL 引用: b.mp4]' },
    ]);
  });

  it('file 附件：http → file_url；workspace → resolveMedia 物化 file_data（GLM 形状）', async () => {
    const messages = await bodyMessagesOf(
      {
        visionModels: ['*'],
        resolveMedia: async (ref) => `data:application/pdf;base64,${ref}`,
      },
      [
        {
          role: 'user', content: '读文档',
          attachments: [
            { kind: 'file', ref: 'https://cdn.example.com/a.pdf', filename: 'a.pdf' },
            { kind: 'file', ref: 'files/user/_tmp/b.pdf', filename: 'b.pdf' },
          ],
        },
      ],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: '读文档' },
      { type: 'file', file: { file_url: 'https://cdn.example.com/a.pdf', filename: 'a.pdf' } },
      { type: 'file', file: { file_data: 'data:application/pdf;base64,files/user/_tmp/b.pdf', filename: 'b.pdf' } },
    ]);
  });

  it('附件超出单条 50 上限：截断 + 溢出行（与 deliver 入口上限对齐）', async () => {
    const many = Array.from({ length: 53 }, (_, i) => ({ kind: 'image' as const, ref: `https://cdn.example.com/${i}.png` }));
    const messages = await bodyMessagesOf(
      { visionModels: ['vision-x'] },
      [{ role: 'user', content: '多图', attachments: many }],
    );
    const blocks = messages[0].content as any[];
    const imageBlocks = blocks.filter((b) => b.type === 'image_url');
    expect(imageBlocks).toHaveLength(50);
    expect(blocks.at(-1)).toEqual({ type: 'text', text: '[其余 3 个附件未发送（超出单条 50 上限）]' });
  });

  it('未知 kind（词表外）项被过滤，不进块也不炸', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['vision-x'], resolveMedia: async () => 'data:image/png;base64,zz' },
      [{ role: 'user', content: 'q', attachments: [{ kind: 'audio' as never, ref: 'files/a.mp3' }, { kind: 'image', ref: 'files/ok.png' }] }],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: 'q' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,zz' } },
    ]);
  });

  it('物化累计超限的附件降级为溢出行，未超限的正常物化（20MiB 封顶防 413 死锁）', async () => {
    const big = (tag: string) => tag.repeat(8 * 1024 * 1024); // ~8M 字符 ref → data URL 同量级
    const messages = await bodyMessagesOf(
      {
        visionModels: ['vision-x'],
        resolveMedia: async (ref) => `data:image/png;base64,${ref}`,
      },
      [
        {
          role: 'user',
          content: '看图',
          attachments: [
            { kind: 'image', ref: big('a'), filename: 'a.png' },
            { kind: 'image', ref: big('b'), filename: 'b.png' },
            { kind: 'image', ref: big('c'), filename: 'c.png' }, // 第三张累计 24M > 20MiB → 拒
          ],
        },
      ],
    );
    const parts = (messages[0] as { content: Array<{ type: string; text?: string }> }).content;
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(2);
    expect(parts.some((p) => p.type === 'text' && p.text?.includes('未发送'))).toBe(true);
  });
});

describe('probeVision（视觉能力探测：三态判定）', () => {
  function probeFetch(status: number, captured: { body?: any } = {}): typeof fetch {
    return (async (_url: any, init: any) => {
      captured.body = JSON.parse(init.body);
      return new Response('{"choices":[]}', { status });
    }) as unknown as typeof fetch;
  }

  it('2xx → true；请求体 = 1×1 图块 + 最小文本 + max_tokens 1（非流式）', async () => {
    const captured: { body?: any } = {};
    const client = new OpenAICompletions({ apiKey: 'sk', fetchImpl: probeFetch(200, captured) });
    expect(await client.probeVision('v-1', { api_key: 'sk-x' })).toBe(true);
    expect(captured.body).toMatchObject({
      model: 'v-1', stream: false, max_tokens: 1,
      messages: [{ role: 'user', content: [{ type: 'image_url' }, { type: 'text', text: '1' }] }],
    });
  });

  it('400 → false（文本模型拒图）', async () => {
    const client = new OpenAICompletions({ fetchImpl: probeFetch(400) });
    expect(await client.probeVision('t-1')).toBe(false);
  });

  it('authHeader 指定（Azure api-key 形态）→ 探测请求同发裸 key 头、无 Bearer（与 stream/listModels 同一 authHeaders 拼装）', async () => {
    const captured: { headers?: Record<string, string> } = {};
    const client = new OpenAICompletions({
      authHeader: 'api-key',
      fetchImpl: (async (_url: any, init: any) => {
        captured.headers = init.headers;
        return new Response('{"choices":[]}', { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(await client.probeVision('v-1', { api_key: 'sk-x' })).toBe(true);
    expect(captured.headers).toMatchObject({ 'api-key': 'sk-x' });
    expect(captured.headers).not.toHaveProperty('authorization');
  });

  it('max_tokens 指误 400 → 改名重试再判定（gpt-5 不因参数名被误判非视觉）', async () => {
    const bodies: any[] = [];
    const client = new OpenAICompletions({
      fetchImpl: (async (_url: any, init: any) => {
        bodies.push(JSON.parse(init.body));
        return bodies.length === 1
          ? new Response(
              JSON.stringify({
                error: { message: "'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." },
              }),
              { status: 400 },
            )
          : new Response('{"choices":[]}', { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(await client.probeVision('gpt-5')).toBe(true);
    expect(bodies[0]).toHaveProperty('max_tokens', 1);
    expect(bodies[1]).toHaveProperty('max_completion_tokens', 1);
    expect(bodies[1]).not.toHaveProperty('max_tokens');
  });

  it('401/429/5xx → undefined（未知——凭据错/限流不可归因为拒图）', async () => {
    for (const status of [401, 429, 500]) {
      const client = new OpenAICompletions({ fetchImpl: probeFetch(status) });
      expect(await client.probeVision('m')).toBeUndefined();
    }
  });

  it('网络异常 → undefined（不抛错）', async () => {
    const client = new OpenAICompletions({
      fetchImpl: (async () => { throw new Error('network down'); }) as unknown as typeof fetch,
    });
    expect(await client.probeVision('m')).toBeUndefined();
  });
});

describe('无进展超时（idle 语义：活跃流不限总时长，静默/滴流窗口内中止）', () => {
  /** 永不落地的 fetch（对齐 undici：abort 即以 reason 拒绝在途请求） */
  function hangingFetch(): typeof fetch {
    return (async (_url: any, init: any) =>
      new Promise<never>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      })) as unknown as typeof fetch;
  }

  /** 定时滴流 body：gapMs 间隔逐条 enqueue payload；abort 即 error（对齐
   *  undici body 行为）。hangAfter = 发完既定条目后不 close——模拟"首包
   *  后静默"的死流（超时测定的前提） */
  function drippingBody(
    pieces: string[],
    gapMs: number,
    signal: AbortSignal,
    opts: { hangAfter?: boolean } = {},
  ): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        let i = 0;
        let timer: ReturnType<typeof setTimeout>;
        const emit = () => {
          if (i >= pieces.length) {
            if (opts.hangAfter) return; // 静默：不 close、不排程
            controller.close();
            return;
          }
          controller.enqueue(encoder.encode(pieces[i++]));
          timer = setTimeout(emit, gapMs);
        };
        timer = setTimeout(emit, gapMs);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          controller.error(signal.reason);
        });
      },
    });
  }

  it('建连挂起：窗口内无响应 → 中止并给出可诊断错误', async () => {
    const client = new OpenAICompletions({ timeoutMs: 60, fetchImpl: hangingFetch() });
    await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] })).rejects.toThrow(
      /LLM 响应超时/,
    );
  });

  it('流静默：首条数据到达后长期无新事件 → 窗口内中止（已收分片保留在异常前）', async () => {
    const client = new OpenAICompletions({
      timeoutMs: 60,
      fetchImpl: (async (_url: any, init: any) =>
        new Response(
          drippingBody(['data: {"choices":[{"delta":{"content":"一"}}]}\n\n'], 10, init.signal, { hangAfter: true }),
        )) as unknown as typeof fetch,
    });
    const chunks: string[] = [];
    await expect(
      (async () => {
        for await (const c of client.stream({ model: 'm', messages: [{ role: 'user', content: 'q' }] })) {
          chunks.push(c.delta);
        }
      })(),
    ).rejects.toThrow(/LLM 响应超时/);
    expect(chunks).toEqual(['一']); // 首条真实到达（每条 data 事件刷新计时器）
  });

  it('活跃长流不限总时长：gap < 窗口的多事件流跑完（总时长封顶会在此中断）', async () => {
    const events = [1, 2, 3, 4, 5, 6].map((i) => `data: ${JSON.stringify({ choices: [{ delta: { content: `字${i}` } }] })}\n\n`);
    const client = new OpenAICompletions({
      timeoutMs: 80, // 流总时长 7×30=210ms > 80ms——idle 语义必须跑完
      fetchImpl: (async (_url: any, init: any) =>
        new Response(drippingBody([...events, 'data: [DONE]\n\n'], 30, init.signal))) as unknown as typeof fetch,
    });
    const result = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] });
    expect(result.text).toBe('字1字2字3字4字5字6');
  });

  it('注释行/滴流 keep-alive 不算进展：字节在流但无 data 事件 → 窗口内中止', async () => {
    const client = new OpenAICompletions({
      timeoutMs: 80,
      fetchImpl: (async (_url: any, init: any) =>
        new Response(drippingBody(Array.from({ length: 8 }, () => ': ping\n\n'), 30, init.signal))) as unknown as typeof fetch,
    });
    await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] })).rejects.toThrow(
      /LLM 响应超时/,
    );
  });

  it('timeoutMs ≤ 0 禁用兜底：挂起连接不超时，调用方 signal 仍可中止（reason 透传）', async () => {
    const client = new OpenAICompletions({ timeoutMs: 0, fetchImpl: hangingFetch() });
    const ctrl = new AbortController();
    const p = client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }], signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 120)); // 禁用兜底：120ms 内不得自行中止
    ctrl.abort(new Error('用户中止'));
    await expect(p).rejects.toThrow(/用户中止/);
  });

  it('调用前已中止的 signal：fetch 前即拒（addEventListener 不补发已触发事件——显式快路径）', async () => {
    let reached = false;
    const client = new OpenAICompletions({
      fetchImpl: (async (_url: any, init: any) => {
        if (init.signal.aborted) throw init.signal.reason; // 对齐 undici：预中止信号即拒
        reached = true;
        return sseResponse(['[DONE]']);
      }) as unknown as typeof fetch,
    });
    const ctrl = new AbortController();
    ctrl.abort(new Error('提前中止'));
    await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }], signal: ctrl.signal })).rejects.toThrow(
      /提前中止/,
    );
    expect(reached).toBe(false);
  });
});
