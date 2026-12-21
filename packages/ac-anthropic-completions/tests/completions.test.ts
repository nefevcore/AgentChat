import { describe, it, expect } from 'vitest';
import { AnthropicCompletions, toAnthropicMessages, toAnthropicTools, mapAnthropicUsage, mapFinishReason, createAnthropicChunkMapper } from '../src/index';

function textStream(text: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

function sseResponse(events: unknown[], status = 200): Response {
  const body = textStream(events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''));
  return new Response(body, { status });
}

describe('toAnthropicMessages', () => {
  it('system 抽出顶层 + tool_calls → tool_use 块 + tool 角色 → user tool_result', () => {
    const out = toAnthropicMessages([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'thinking...', tool_calls: [{ id: 't1', function: { name: 'read', arguments: '{"a":1}' } }] },
      { role: 'tool', tool_call_id: 't1', content: 'ok' },
    ]);
    expect(out.system).toBe('sys');
    expect(out.messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'thinking...' }, { type: 'tool_use', id: 't1', name: 'read', input: { a: 1 } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
    ]);
  });
});

describe('toAnthropicTools', () => {
  it('OpenAI function 嵌套 → 扁平 {name, description, input_schema}', () => {
    const out = toAnthropicTools([{ type: 'function', function: { name: 'read', description: 'd', parameters: { type: 'object' } } }]);
    expect(out).toEqual([{ name: 'read', description: 'd', input_schema: { type: 'object' } }]);
  });
});

describe('mapFinishReason / mapAnthropicUsage', () => {
  it('tool_use → tool_calls；cache 归一', () => {
    expect(mapFinishReason('tool_use')).toBe('tool_calls');
    expect(mapFinishReason('stop')).toBe('stop');
    // cr-440 官方口径：input_tokens 仅非缓存输入（100），prompt = 100+60 = 160
    expect(mapAnthropicUsage({ input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 60 })).toEqual({
      prompt: 160, completion: 5, total: 165, cacheHit: 60, cacheMiss: 100,
    });
  });
});

describe('createAnthropicChunkMapper', () => {
  it('text/tool_use/input_json_delta/thinking/message_delta 全事件链', () => {
    const m = createAnthropicChunkMapper();
    expect(m({ type: 'message_start', message: { usage: { input_tokens: 3 } } })).toEqual({ delta: '', usage: { prompt: 3, completion: 0, total: 3 } });
    expect(m({ type: 'content_block_start', index: 0, content_block: { type: 'text' } })).toBeNull();
    expect(m({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } })).toEqual({ delta: 'hi' });
    expect(m({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'th' } })).toEqual({ delta: '', reasoning: 'th' });
    expect(m({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'read' } })).toEqual({
      delta: '', toolCalls: [{ index: 0, id: 'tu1', name: 'read', argumentsDelta: '' }],
    });
    expect(m({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a":1}' } })).toEqual({
      delta: '', toolCalls: [{ index: 0, argumentsDelta: '{"a":1}' }],
    });
    expect(m({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } })).toEqual({
      delta: '', stopReason: 'tool_calls', usage: { prompt: 3, completion: 7, total: 10 },
    });
    expect(m({ type: 'ping' })).toBeNull();
  });
});

describe('AnthropicCompletions.stream（SSE 全链路）', () => {
  it('x-api-key + anthropic-version 头 + system 顶层 + 聚合 text/usage', async () => {
    const captured: { url?: unknown; init?: any } = {};
    const client = new AnthropicCompletions({
      apiKey: 'sk-ant',
      baseUrl: 'https://api.anthropic.com',
      fetchImpl: (async (url: any, init: any) => {
        captured.url = url;
        captured.init = init;
        return sseResponse([
          { type: 'message_start', message: { usage: { input_tokens: 10 } } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '好' } },
          { type: 'message_delta', delta: { stop_reason: 'stop' }, usage: { output_tokens: 2 } },
          { type: 'message_stop' },
        ]);
      }) as unknown as typeof fetch,
    });
    const chunks: unknown[] = [];
    for await (const c of client.stream({ model: 'claude-sonnet-4-5', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'hi' }] })) chunks.push(c);
    expect(captured.url).toBe('https://api.anthropic.com/v1/messages');
    expect(captured.init.headers['x-api-key']).toBe('sk-ant');
    expect(captured.init.headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(captured.init.body);
    expect(body.system).toBe('s');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.max_tokens).toBe(4096);
    expect(chunks.at(-1)).toEqual({ delta: '', stopReason: 'stop', usage: { prompt: 10, completion: 2, total: 12 } });
  });

  it('api_key 传输层键单次覆盖；provider/headers 剥离不进 body', async () => {
    const captured: { init?: any } = {};
    const client = new AnthropicCompletions({
      fetchImpl: (async (_url: any, init: any) => {
        captured.init = init;
        return sseResponse([{ type: 'message_delta', delta: { stop_reason: 'stop' } }]);
      }) as unknown as typeof fetch,
    });
    for await (const _c of client.stream({ model: 'm', messages: [], api_key: 'sk-per', provider: 'px', headers: { 'x-session': 's1' } }));
    expect(captured.init.headers['x-api-key']).toBe('sk-per');
    expect(captured.init.headers['x-session']).toBe('s1');
    const body = JSON.parse(captured.init.body);
    expect('provider' in body).toBe(false);
    expect('api_key' in body).toBe(false);
  });

  it('HTTP 错误透传（401 文案前缀）', async () => {
    const client = new AnthropicCompletions({
      fetchImpl: (async () => new Response('{"error":"auth"}', { status: 401 })) as unknown as typeof fetch,
    });
    await expect(client.stream({ model: 'm', messages: [] }).next()).rejects.toThrow(/LLM HTTP 401/);
  });
});

describe('AnthropicCompletions.listModels', () => {
  it('GET /v1/models + x-api-key，返回字典序', async () => {
    const captured: { url?: unknown; init?: any } = {};
    const client = new AnthropicCompletions({
      fetchImpl: (async (url: any, init: any) => {
        captured.url = url;
        captured.init = init;
        return new Response(JSON.stringify({ data: [{ id: 'claude-b' }, { id: 'claude-a' }] }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const models = await client.listModels({ api_key: 'k' });
    expect(captured.url).toBe('https://api.anthropic.com/v1/models?limit=1000');
    expect(captured.init.headers['x-api-key']).toBe('k');
    expect(models).toEqual([{ id: 'claude-a' }, { id: 'claude-b' }]); // 条目形态（cr-1881）；端点不暴露窗口
  });

  it('close 后拒绝调用', async () => {
    const client = new AnthropicCompletions({
      fetchImpl: (async () => new Response('{}')) as unknown as typeof fetch,
    });
    client.close();
    await expect(client.listModels()).rejects.toThrow(/已 close/);
  });
});

describe('thinking 回放（cr-98：签名捕获 → 历史重建）', () => {
  it('signature_delta 增量累积、content_block_stop 收束发射（官方流式形态）', () => {
    const map = createAnthropicChunkMapper();
    expect(map({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } })).toBeNull();
    expect(map({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '让我想想' } }))
      .toEqual({ delta: '', reasoning: '让我想想' });
    // 官方形态：签名走 signature_delta 增量事件（split 多段），stop 不携带载荷
    expect(map({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-' } })).toBeNull();
    expect(map({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } })).toBeNull();
    expect(map({ type: 'content_block_stop', index: 0 })).toEqual({ delta: '', thinkingSignature: 'sig-abc' });
    // 非 thinking 块的 stop 不发 signature
    expect(map({ type: 'content_block_stop', index: 1, content_block: { type: 'text' } })).toBeNull();
  });

  it('assistant 历史（reasoning + thinkingSignature + tool_calls）重建 thinking 块', () => {
    const { system, messages } = toAnthropicMessages([
      { role: 'user', content: '查一下' },
      {
        role: 'assistant',
        content: '',
        reasoning: '先调工具',
        thinkingSignature: 'sig-abc',
        tool_calls: [{ id: 't1', type: 'function', function: { name: 'search', arguments: '{"q":"x"}' } }],
      },
      { role: 'tool', tool_call_id: 't1', content: '结果' },
    ] as never);
    expect(system).toBeUndefined();
    const assistant = messages[1] as { role: string; content: Array<Record<string, unknown>> };
    expect(assistant.role).toBe('assistant');
    expect(assistant.content[0]).toEqual({ type: 'thinking', thinking: '先调工具', signature: 'sig-abc' });
    expect(assistant.content[1]).toMatchObject({ type: 'tool_use', id: 't1', name: 'search' });
    // tool 结果照常映射
    expect(messages[2]).toMatchObject({ role: 'user' });
  });

  it('无签名的历史不重建 thinking 块（DeepSeek/GLM 等其余协议零影响）', () => {
    const { messages } = toAnthropicMessages([
      { role: 'assistant', content: '正文', reasoning: '纯思考', tool_calls: [] },
    ] as never);
    // 无签名 → 不走重建分支：纯文本原样直传（string content，与旧行为一致）
    expect(messages[0]).toEqual({ role: 'assistant', content: '正文' });
  });
});

describe('usage 分段合并（cr-440：message_start 输入侧 + message_delta 输出侧）', () => {
  it('分段报告合并后 prompt 不被输出段归零（真机形态）', () => {
    const m = createAnthropicChunkMapper();
    // 官方真机形态：message_start 报输入侧，message_delta 只报输出侧
    const start = m({ type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 60 } } }) as { usage?: unknown };
    expect(start.usage).toEqual({ prompt: 160, completion: 0, total: 160, cacheHit: 60, cacheMiss: 100 });
    const end = m({ type: 'message_delta', delta: { stop_reason: 'stop' }, usage: { output_tokens: 5 } }) as { usage?: unknown };
    // 输出段不含输入字段——合并保留输入侧，非 spread 覆盖归零
    expect(end.usage).toEqual({ prompt: 160, completion: 5, total: 165, cacheHit: 60, cacheMiss: 100 });
  });

  it('cache 字段首报后保持（message_delta 稀缺重复时不清空）', () => {
    const m = createAnthropicChunkMapper();
    m({ type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 4 } } });
    const end = m({ type: 'message_delta', delta: { stop_reason: 'stop' }, usage: { input_tokens: 10, output_tokens: 3 } }) as { usage?: unknown };
    // message_delta 重复报输入侧但缺 cache 桶——max 合并取更全的首报
    // （prompt=14 含 cache 桶），残缺的 10 不回退；cacheMiss 保持
    // （cacheHit=0 不落键——缓存活动信号由 cacheMiss 承载即可）
    expect(end.usage).toEqual({ prompt: 14, completion: 3, total: 17, cacheMiss: 14 });
  });

  it('chat() 聚合 stream 分段 usage（端到端替换式）', async () => {
    const client = new AnthropicCompletions({
      fetchImpl: (async () =>
        sseResponse([
          { type: 'message_start', message: { usage: { input_tokens: 10 } } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
          { type: 'message_delta', delta: { stop_reason: 'stop' }, usage: { output_tokens: 2 } },
        ])) as unknown as typeof fetch,
    });
    const result = await client.chat({ model: 'claude-sonnet-4-5', messages: [] });
    expect(result.usage).toEqual({ prompt: 10, completion: 2, total: 12 });
  });
});

describe('attachments 物化（cr-1909：vision 门控 + Anthropic 原生块 + 剥离不漏体）', () => {
  function sseOk(): Response {
    return sseResponse([
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    ]);
  }

  async function bodyMessagesOf(
    options: ConstructorParameters<typeof AnthropicCompletions>[0],
    messages: Array<{ role: string; content: unknown; attachments?: unknown }>,
    model = 'claude-v',
  ): Promise<any[]> {
    const captured: { init?: any } = {};
    const client = new AnthropicCompletions({
      ...options,
      fetchImpl: (async (_u: any, init: any) => { captured.init = init; return sseOk(); }) as unknown as typeof fetch,
    });
    await client.chat({ model, messages: messages as any });
    return JSON.parse(captured.init.body).messages;
  }

  it('视觉模型 + user：workspace 图经 resolveMedia → [text, image(base64 源)]；attachments 键不进 body', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['claude-v'], resolveMedia: async (ref) => `data:image/png;base64,${ref}` },
      [{ role: 'user', content: '看图', attachments: [{ kind: 'image', ref: 'files/a/_tmp/x.png', filename: 'x.png', detail: 'low' }] }],
    );
    expect(messages[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '看图' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'files/a/_tmp/x.png' } },
      ],
    });
    expect(JSON.stringify(messages)).not.toContain('attachments');
    expect(JSON.stringify(messages)).not.toContain('detail'); // Anthropic image 块无 detail 字段
  });

  it('http(s) 引用 → source.url 官方 URL 源（不经 resolveMedia）', async () => {
    const resolved: string[] = [];
    const messages = await bodyMessagesOf(
      { visionModels: ['*'], resolveMedia: async (ref) => { resolved.push(ref); return 'data:image/png;base64,zz'; } },
      [{ role: 'user', content: '', attachments: [{ kind: 'image', ref: 'https://cdn.example.com/a.jpg' }] }],
    );
    expect(resolved).toEqual([]);
    expect(messages[0].content).toEqual([{ type: 'image', source: { type: 'url', url: 'https://cdn.example.com/a.jpg' } }]);
  });

  it('非视觉模型 / visionModels 未配置：剥离，content 保持字符串，attachments 键不进 body（fail-closed）', async () => {
    const att = [{ kind: 'image', ref: 'files/a/_tmp/x.png' }];
    const off = await bodyMessagesOf(
      { visionModels: ['other'], resolveMedia: async () => 'data:image/png;base64,zz' },
      [{ role: 'user', content: '看图\n[附件] files/a/_tmp/x.png', attachments: att }],
    );
    expect(off[0]).toEqual({ role: 'user', content: '看图\n[附件] files/a/_tmp/x.png' });
    const unset = await bodyMessagesOf({ resolveMedia: async () => 'data:image/png;base64,zz' }, [{ role: 'user', content: 'q', attachments: att }]);
    expect(unset[0]).toEqual({ role: 'user', content: 'q' });
  });

  it('非 user 角色带 attachments：剥离（system 抽顶层不受影响）', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['*'], resolveMedia: async () => 'data:image/png;base64,zz' },
      [{ role: 'system', content: 'sys', attachments: [{ kind: 'image', ref: 'files/a.png' }] }, { role: 'user', content: 'hi' }],
    );
    expect(messages[0]).toEqual({ role: 'user', content: 'hi' });
  });

  it('物化失败（无 resolver / resolver 返回 undefined）→ 图片不可用占位（cr-1470 文案与 openai 库同源）', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['claude-v'] },
      [{ role: 'user', content: '看', attachments: [{ kind: 'image', ref: 'files/gone.png', filename: 'gone.png' }] }],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: '看' },
      { type: 'text', text: '[图片不可用（文件缺失或超限，重试无意义；附件每轮按文件现状重新加载，注入后文件被删除或清理的，此后各轮恒显示本占位——此前对它的观察仍有效）: gone.png]' },
    ]);
  });

  it('媒体类型不在官方清单（svg）→ 格式不支持占位；词表外 kind 过滤', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['claude-v'], resolveMedia: async (ref) => `data:${ref.endsWith('.svg') ? 'image/svg+xml' : 'image/webp'};base64,zz` },
      [{ role: 'user', content: 'q', attachments: [{ kind: 'image', ref: 'files/a.svg', filename: 'a.svg' }, { kind: 'audio', ref: 'files/a.mp3' }, { kind: 'image', ref: 'files/b.webp' }] }],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: 'q' },
      { type: 'text', text: '[图片格式不支持（Anthropic 仅收 jpeg/png/gif/webp）: a.svg]' },
      { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'zz' } },
    ]);
  });

  it('file：PDF → document 块（data: → base64 源；http → url 源 + title）；非 PDF / video → 不支持占位', async () => {
    const messages = await bodyMessagesOf(
      { visionModels: ['*'], resolveMedia: async (ref) => `data:${ref.endsWith('.pdf') ? 'application/pdf' : 'text/plain'};base64,${ref}` },
      [{
        role: 'user',
        content: '读文档',
        attachments: [
          { kind: 'file', ref: 'files/u/b.pdf', filename: 'b.pdf' },
          { kind: 'file', ref: 'https://cdn.example.com/a.pdf', filename: 'a.pdf' },
          { kind: 'file', ref: 'files/u/c.txt', filename: 'c.txt' },
          { kind: 'video', ref: 'https://cdn.example.com/v.mp4', filename: 'v.mp4' },
        ],
      }],
    );
    expect(messages[0].content).toEqual([
      { type: 'text', text: '读文档' },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'files/u/b.pdf' }, title: 'b.pdf' },
      { type: 'document', source: { type: 'url', url: 'https://cdn.example.com/a.pdf' }, title: 'a.pdf' },
      { type: 'text', text: '[文件类型不支持（Anthropic 文档块仅收 PDF）: c.txt]' },
      { type: 'text', text: '[视频不支持（Anthropic 无视频输入面）: v.mp4]' },
    ]);
  });

  it('附件超出单条 50 上限：截断 + 溢出行（骨架同源）', async () => {
    const many = Array.from({ length: 53 }, (_, i) => ({ kind: 'image' as const, ref: `https://cdn.example.com/${i}.png` }));
    const messages = await bodyMessagesOf({ visionModels: ['claude-v'] }, [{ role: 'user', content: '多图', attachments: many }]);
    const blocks = messages[0].content as any[];
    expect(blocks.filter((b) => b.type === 'image')).toHaveLength(50);
    expect(blocks.at(-1)).toEqual({ type: 'text', text: '[其余 3 个附件未发送（超出单条 50 上限）]' });
  });

  it('cr-1472 自愈：带图 400 → 降级重试成功 + 后续轮次跳过坏引用；仍 400 → 撤回标记抛原错；无媒体不重试', async () => {
    const bodies: any[] = [];
    let n = 0;
    const client = new AnthropicCompletions({
      visionModels: ['claude-v'],
      resolveMedia: async (ref) => `data:image/png;base64,${ref}`,
      fetchImpl: (async (_u: any, init: any) => {
        bodies.push(JSON.parse(init.body));
        n += 1;
        // 第 1 次（带图）400；第 2 次（已降级）成功；第 3 次起成功
        return n === 1 ? new Response('image rejected', { status: 400 }) : sseOk();
      }) as unknown as typeof fetch,
    });
    const msgs = [{ role: 'user' as const, content: 'q', attachments: [{ kind: 'image' as const, ref: 'files/a/_tmp/x.png', filename: 'x.png' }] }];
    await client.chat({ model: 'claude-v', messages: msgs as any });
    expect(bodies[0].messages[0].content[1].type).toBe('image');
    expect(JSON.stringify(bodies[1].messages[0].content)).toContain('已跳过');
    // 后续轮次：坏引用不再进体
    await client.chat({ model: 'claude-v', messages: msgs as any });
    expect(JSON.stringify(bodies[2].messages[0].content)).not.toContain('"image"');
    // 降级重试仍 400 → 撤回标记、抛原错（原始 + 一次降级 = 2 次）
    let m = 0;
    const stub = new AnthropicCompletions({
      visionModels: ['claude-v'],
      resolveMedia: async (ref) => `data:image/png;base64,${ref}`,
      fetchImpl: (async () => { m += 1; return new Response('still bad', { status: 400 }); }) as unknown as typeof fetch,
    });
    await expect(stub.chat({ model: 'claude-v', messages: msgs as any })).rejects.toThrow(/400/);
    expect(m).toBe(2);
    // 标记已撤回：下一次仍带图（不当成坏引用永久丢弃）
    const bodies2: any[] = [];
    const stub2 = new AnthropicCompletions({
      visionModels: ['claude-v'],
      resolveMedia: async (ref) => `data:image/png;base64,${ref}`,
      fetchImpl: (async (_u: any, init: any) => { bodies2.push(JSON.parse(init.body)); return new Response('still bad', { status: 400 }); }) as unknown as typeof fetch,
    });
    await stub2.chat({ model: 'claude-v', messages: msgs as any }).catch(() => undefined);
    await stub2.chat({ model: 'claude-v', messages: msgs as any }).catch(() => undefined);
    expect(bodies2[2].messages[0].content[1].type).toBe('image');
    // 无媒体的 400 不触发降级重试（只发一次）
    let k = 0;
    const plain = new AnthropicCompletions({
      fetchImpl: (async () => { k += 1; return new Response('bad', { status: 400 }); }) as unknown as typeof fetch,
    });
    await expect(plain.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] })).rejects.toThrow(/400/);
    expect(k).toBe(1);
  });
});

describe('鉴权头形态 + 视觉探测（cr-1910）', () => {
  function captureFetch(statusOf: Record<string, number> = {}): { seen: Array<{ url: string; headers: Record<string, string>; body: any }>; fetch: typeof fetch } {
    const seen: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
    const impl = (async (url: any, init: any) => {
      const body = init.body ? JSON.parse(init.body) : {};
      seen.push({ url: String(url), headers: init.headers, body });
      const status = statusOf[String(body.model)] ?? 200;
      return new Response(JSON.stringify({ data: [{ id: 'm' }] }), { status });
    }) as unknown as typeof fetch;
    return { seen, fetch: impl };
  }

  it('authHeader 缺省 → x-api-key（官方）；api_key 单次覆盖同头', async () => {
    const { seen, fetch } = captureFetch();
    const client = new AnthropicCompletions({ apiKey: 'sk-ctor', fetchImpl: fetch });
    await client.chat({ model: 'm', messages: [] }).catch(() => undefined);
    await client.chat({ model: 'm', messages: [], api_key: 'sk-per' }).catch(() => undefined);
    expect(seen[0].headers['x-api-key']).toBe('sk-ctor');
    expect(seen[0].headers.authorization).toBeUndefined();
    expect(seen[1].headers['x-api-key']).toBe('sk-per');
  });

  it("authHeader='authorization' → stream / listModels / probeVision 三面同一 Bearer 拼装，无 x-api-key", async () => {
    const { seen, fetch } = captureFetch();
    const client = new AnthropicCompletions({ apiKey: 'sk-gw', authHeader: 'authorization', fetchImpl: fetch });
    await client.chat({ model: 'm', messages: [] }).catch(() => undefined);
    await client.listModels().catch(() => undefined);
    await client.probeVision('m');
    expect(seen.map((s) => s.url)).toEqual(['https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/models?limit=1000', 'https://api.anthropic.com/v1/messages']);
    for (const s of seen) {
      expect(s.headers.authorization).toBe('Bearer sk-gw');
      expect(s.headers['x-api-key']).toBeUndefined();
      expect(s.headers['anthropic-version']).toBe('2023-06-01');
    }
  });

  it('probeVision 三态：2xx true / 400 false / 401 undefined；请求体 = 1×1 PNG base64 image 块 + max_tokens=1 非流式；400 不触发媒体自愈（只发一次）', async () => {
    const ok = captureFetch();
    expect(await new AnthropicCompletions({ fetchImpl: ok.fetch }).probeVision('m')).toBe(true);
    expect(ok.seen[0].body).toMatchObject({
      model: 'm', max_tokens: 1, stream: false,
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png' } }, { type: 'text', text: '1' }] }],
    });
    expect(ok.seen[0].body.messages[0].content[0].source.data).toBe('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='); // 与 openai 库同一张探测图
    const bad = captureFetch({ m: 400 });
    expect(await new AnthropicCompletions({ visionModels: ['m'], fetchImpl: bad.fetch }).probeVision('m')).toBe(false);
    expect(bad.seen).toHaveLength(1); // 不经 stream()：400 是结论不是故障
    const unk = captureFetch({ m: 401 });
    expect(await new AnthropicCompletions({ fetchImpl: unk.fetch }).probeVision('m')).toBeUndefined();
    const down = new AnthropicCompletions({ fetchImpl: (async () => { throw new Error('net'); }) as unknown as typeof fetch });
    expect(await down.probeVision('m')).toBeUndefined();
    const closed = new AnthropicCompletions({ fetchImpl: ok.fetch });
    closed.close();
    await expect(closed.probeVision('m')).rejects.toThrow(/已 close/);
  });
});


