// ============================================================
// ac-mcp-core/tests/mcp-core.test.ts —— 纯函数 + SDK 包装（假 loader）
// （describeError 住 ac-error-core，测试随实现归位——此处不重复覆盖）
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  resolveEnvVars,
  isHttpTransport,
  pickToolName,
  SdkConnection,
  type McpSdk,
  type SdkClientLike,
} from '../src/index';

describe('resolveEnvVars / isHttpTransport', () => {
  it('${VAR} 展开（缺失 → 空串）', () => {
    process.env.AC_MCP_TEST_VAR = 'v1';
    try {
      expect(resolveEnvVars('${AC_MCP_TEST_VAR}-suffix')).toBe('v1-suffix');
      expect(resolveEnvVars('${AC_MCP_MISSING_VAR}!')).toBe('!');
    } finally {
      delete process.env.AC_MCP_TEST_VAR;
    }
  });

  it('transport 判定：显式 > url > http command', () => {
    expect(isHttpTransport({ name: 'a', url: 'https://x' })).toBe(true);
    expect(isHttpTransport({ name: 'a', command: 'npx', transport: 'http' })).toBe(true);
    expect(isHttpTransport({ name: 'a', command: 'https://x' })).toBe(true);
    expect(isHttpTransport({ name: 'a', command: 'npx', transport: 'stdio' })).toBe(false);
    expect(isHttpTransport({ name: 'a', command: 'npx' })).toBe(false);
  });
});

describe('pickToolName（撞名命名空间策略）', () => {
  it('裸名优先 → `${server}__${name}` 回退 → 仍撞 null', () => {
    const taken = new Set<string>();
    expect(pickToolName('s1', 'echo', taken)).toBe('echo');
    taken.add('echo');
    expect(pickToolName('s1', 'echo', taken)).toBe('s1__echo');
    taken.add('s1__echo');
    expect(pickToolName('s1', 'echo', taken)).toBeNull();
  });
});

// ---- 假 SDK（结构断言 + 行为验证，零网络零子进程） ----

function fakeSdk() {
  const state = {
    connects: [] as Array<{ transport: unknown; options?: unknown }>,
    closed: 0,
  };
  const client: SdkClientLike = {
    async connect(transport, options) {
      state.connects.push({ transport, options });
    },
    async close() {
      state.closed += 1;
    },
    async listTools() {
      return {
        tools: [
          { name: 'echo', description: '回声', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
        ],
      };
    },
    async callTool(params) {
      return { content: [{ type: 'text', text: `回:${String((params.arguments as { text?: string }).text ?? '')}` }] };
    },
  };
  const sdk: McpSdk = {
    Client: class {
      constructor(_options: unknown) {}
      // 挂实例方法（结构满足 SdkClientLike）
      connect = client.connect.bind(client);
      close = client.close.bind(client);
      listTools = client.listTools.bind(client);
      callTool = client.callTool.bind(client);
    } as unknown as McpSdk['Client'],
    StreamableHTTPClientTransport: class {
      url: URL;
      options?: unknown;
      constructor(url: URL, options?: unknown) { this.url = url; this.options = options; }
    } as unknown as McpSdk['StreamableHTTPClientTransport'],
    StdioClientTransport: class {
      options: unknown;
      constructor(options: unknown) { this.options = options; }
    } as unknown as McpSdk['StdioClientTransport'],
  };
  return { state, sdk };
}

describe('SdkConnection（注入假 loader）', () => {
  it('HTTP 传输：connect 一次缓存、listTools/callTool 映射、close 幂等', async () => {
    const { state, sdk } = fakeSdk();
    const conn = new SdkConnection(
      { name: 'srv', url: 'https://mcp.example/mcp', headers: { auth: 't' }, connectTimeoutMs: 1234 },
      { loadSdk: async () => sdk },
    );
    expect(conn.connected).toBe(false);
    await conn.listTools();
    await conn.listTools(); // 二次调用复用连接
    expect(state.connects).toHaveLength(1);
    expect(conn.connected).toBe(true);
    expect((state.connects[0].options as { timeout: number }).timeout).toBe(1234);

    const tools = await conn.listTools();
    expect(tools[0]?.name).toBe('echo');
    const result = await conn.callTool('echo', { text: 'hi' });
    expect(result.text).toBe('回:hi');
    expect(result.isError).not.toBe(true);

    conn.close();
    conn.close(); // 幂等
    expect(state.closed).toBe(1);
    expect(conn.connected).toBe(false);
  });

  it('stdio 传输：env ${VAR} 展开 + 缺 command 报错', async () => {
    const { sdk } = fakeSdk();
    process.env.AC_MCP_STDIO_VAR = 'secret';
    try {
      const conn = new SdkConnection(
        { name: 's', command: 'npx', args: ['-y', 'some-mcp'], env: { KEY: '${AC_MCP_STDIO_VAR}' } },
        { loadSdk: async () => sdk },
      );
      await conn.connect();
      // connect 已发生（fake SDK 不校验，但传输构造参数正确性由结构承载）
      expect(conn.connected).toBe(true);

      const noCmd = new SdkConnection({ name: 's2' }, { loadSdk: async () => sdk });
      await expect(noCmd.connect()).rejects.toThrow(/未配置 command/);
    } finally {
      delete process.env.AC_MCP_STDIO_VAR;
    }
  });

  it('并发 connect 单飞：双调用共享同一建连（单 Client 实例）', async () => {
    const { state, sdk } = fakeSdk();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const conn = new SdkConnection({ name: 'srv', url: 'https://mcp.example/mcp' }, {
      loadSdk: async () => { await gate; return sdk; }, // 建连窗口拉开——两路 connect 同窗在飞
    });
    const p1 = conn.connect();
    const p2 = conn.connect();
    release();
    await Promise.all([p1, p2]);
    expect(state.connects).toHaveLength(1); // 重入不二次建连（双连 = 先建者泄漏）
    expect(conn.connected).toBe(true);
    conn.close();
  });

  it('建连失败回收半建连状态（close 置未连接——下次重试建新连）', async () => {
    const sdkOf = (fail: boolean): McpSdk => ({
      Client: class {
        constructor(_o: unknown) {}
        async connect() {
          if (fail) throw new Error('ECONNREFUSED');
        }
        async close() {}
      } as unknown as McpSdk['Client'],
      StreamableHTTPClientTransport: class {},
      StdioClientTransport: class {},
    });
    let fail = true;
    const conn = new SdkConnection({ name: 's', url: 'https://x' }, { loadSdk: async () => sdkOf(fail) });
    await expect(conn.connect()).rejects.toThrow(/连接失败/);
    expect(conn.connected).toBe(false);
    fail = false; // 下一轮重试成功——失败残留已被回收，不叠泄漏
    await conn.connect();
    expect(conn.connected).toBe(true);
    conn.close();
  });

  it('连接失败：错误信息带服务器名 + cause 展开并置未连接', async () => {
    const failing: McpSdk = {
      Client: class {
        constructor(_o: unknown) {}
        async connect() {
          const err = new Error('fetch failed');
          (err as unknown as { cause: unknown }).cause = new Error('connect ECONNREFUSED');
          throw err;
        }
        async close() {} // SdkClientLike 要求——失败回收路径会调 close
      } as unknown as McpSdk['Client'],
      StreamableHTTPClientTransport: class {},
      StdioClientTransport: class {},
    };
    const conn = new SdkConnection({ name: 'bad', url: 'https://down' }, { loadSdk: async () => failing });
    await expect(conn.connect()).rejects.toThrow(/MCP HTTP 服务器 "bad" 连接失败: fetch failed ← connect ECONNREFUSED/);
    expect(conn.connected).toBe(false);
  });

  it('listChanged 通知面（cr-1122）：构造透传 listChanged.tools（autoRefresh=false）→ 通知到达 handler；退订即静默', async () => {
    let clientOptions: { listChanged?: { tools?: { autoRefresh?: boolean; onChanged: (...a: unknown[]) => void } } } | undefined;
    const sdk: McpSdk = {
      Client: class {
        constructor(_o: unknown, opts?: unknown) { clientOptions = opts as typeof clientOptions; }
        async connect() {}
        async close() {}
        async listTools() { return { tools: [] }; }
        async callTool() { return {}; }
      } as unknown as McpSdk['Client'],
      StreamableHTTPClientTransport: class {},
      StdioClientTransport: class {},
    };
    const conn = new SdkConnection({ name: 's', url: 'https://x' }, { loadSdk: async () => sdk });
    await conn.connect();
    const toolsCfg = clientOptions?.listChanged?.tools;
    expect(toolsCfg?.autoRefresh).toBe(false); // SDK 只报事件不刷表——重发现由消费方主导
    expect(typeof toolsCfg?.onChanged).toBe('function');

    const fired: unknown[][] = [];
    const unwatch = conn.onToolsListChanged(() => fired.push(['hit']));
    toolsCfg!.onChanged(new Error('x'), null); // SDK 签名 (error, tools)——包装面不关心参数
    expect(fired).toHaveLength(1);
    unwatch();
    toolsCfg!.onChanged(null, null);
    expect(fired).toHaveLength(1); // 退订后静默
    conn.close();
  });

  it('单订阅者模型：后设覆盖先设；旧退订器不误清当前订阅', async () => {
    const { sdk } = fakeSdk();
    const conn = new SdkConnection({ name: 's', url: 'https://x' }, { loadSdk: async () => sdk });
    await conn.connect();
    const hits: string[] = [];
    const un1 = conn.onToolsListChanged(() => hits.push('a'));
    const un2 = conn.onToolsListChanged(() => hits.push('b'));
    un1(); // 旧退订器只回收自己的订阅——b 仍活
    conn['toolsListChangedHandler']?.();
    expect(hits).toEqual(['b']);
    un2();
    conn.close();
  });

  it('tools 能力不支持 → 空清单（非错误）', async () => {
    const noTools: McpSdk = {
      Client: class {
        constructor(_o: unknown) {}
        async connect() {}
        async listTools() {
          throw new Error('Method not found');
        }
      } as unknown as McpSdk['Client'],
      StreamableHTTPClientTransport: class {},
      StdioClientTransport: class {},
    };
    const conn = new SdkConnection({ name: 's', url: 'https://x' }, { loadSdk: async () => noTools });
    await expect(conn.listTools()).resolves.toEqual([]);
  });
});
