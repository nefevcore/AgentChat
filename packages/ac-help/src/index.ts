// ============================================================
// ac-help/src/index.ts —— help 工具行（cr-1819 按需披露；cr-1934 归位能力行）
//
// 设计 run-level-slots §五「投影轴」：help 在场 ⇔ 其他工具的描述可压缩成摘要——
// 模型见摘要时必须能按需取回全文，否则「摘要形态出现、全文为功能」的契约断裂。
// 本行是那个取回通道：摘除 = loop 投影压缩关（disclosureFor 判 help ∉ 面 → 全文），
// 多付 token 不丢功能——良定义降级。「要不要给判定会话加 help」是运营者的 token
// 取舍，不再是正确性前提（cr-1914 之前是）。
//
// 可见性 = discover `tc-base` only（cr-1930 入口解耦后条件门控工具可以挂 discover）：
// tc-programmatic 由 worker 内置 `tools.help` 覆盖（SDK 契约的一部分，不依赖注册工具），
// 注册 help 进索引只会双轨——两实现共享词法（ac-tool-disclosure），该锁的是不变量
// 「两种 help 描述的集合 = 该模式下模型可调集」（见本包 tests 双 help 同集测试）。
//
// 可见面 = call.face（loop 透传的请求面）∪ call.deferred（延迟面，cr-1951：discover 按 run 事实发现、
// 经 invoke 按名可达的载体——目录态列得出、全文取得到）——与真 run 同源，不泄露被收窄 / 模式入口
// 工具；缺席（直接调用 / 宿主直调）= 注册面减模式入口（modeEntry 声明者）。
// 成本纪律（cr-1284 §2.4：一次 help 往返 ≈ 该步整份 prompt，只许偶发）：description
// 明写「常规工具不要先取」；参数形状类错误走报错即文档（ac-tools 执行入口内联用法
// 全文，零额外轮次）。
// 落位：独立薄行包（依赖 ac-tool-disclosure + ac-tools，ac.rows 能力行 requires tools）——
// 不并入纯库（零依赖是 R3 与 worker 镜像零膨胀的前提，cr-1819）；不留骨架（menu-assembly
// §2.1 全文禁令，cr-1934）。ac-tools 回归纯注册中心。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ExtensionMeta } from 'ac-extension-core';
import type { ToolCall, ToolDefinition, ToolFaceContext, ToolResult } from 'ac-tools';
import { nearestName, renderToolHelp, resolveSummary } from 'ac-tool-disclosure';

export const name = 'ac-help';

export const extension: ExtensionMeta = {
  name: 'help',
  label: '按需披露',
  description: 'help 工具：tc-base 面取指定工具完整 schema 与用法（投影轴的槽——在场才压缩工具描述）',
};

export const inject = ['tools'];

const HELP_TOOL_NAME = 'help';

/** 单次全文上限（工具数）——超出部分跳过并在回执点名（防一次拉半个面的全文进历史） */
const HELP_MAX_NAMES = 8;

const HELP_PARAMETERS = {
  type: 'object',
  properties: {
    names: {
      type: 'array',
      items: { type: 'string' },
      description: `要取全文的工具名列表（一次最多 ${HELP_MAX_NAMES} 个）；缺省 = 列出当前面内全部工具名 + 摘要`,
    },
  },
  additionalProperties: false,
} as const;

/**
 * 可见面解析（共享纯函数）：call.face 点名 ∩ 注册面；缺席 = 注册面减模式入口
 * （modeEntry 声明者，cr-1930）；字典序稳定。自省工具读面唯一口径——面只有一处权威
 * （llmToolFace → request.tools → ToolCall.face），自省工具从权威通道读就是普通消费者。
 */
export function helpFace(call: Pick<ToolCall, 'face' | 'deferred'>, all: readonly ToolDefinition[]): ToolDefinition[] {
  const picked = Array.isArray(call.face)
    ? all.filter((d) => call.face!.includes(d.name) || call.deferred?.includes(d.name) === true)
    : all.filter((d) => d.modeEntry === undefined);
  return picked.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 可见性：tc-base only（tc-programmatic 由 SDK 内置 tools.help 覆盖；tc-none 恒空面） */
function helpVisible(f: ToolFaceContext): boolean {
  return f.toolMode === 'tc-base';
}

export function apply(ctx: Context) {
  const tools = ctx.tools;
  tools.register({
    name: HELP_TOOL_NAME,
    discover: helpVisible,
    description: [
      '按需披露：返回指定工具的完整 schema（描述全文 + 各参数语义 / 类型 / 必填 / 枚举）与用法说明。',
      '仅在将要调用不熟的工具（多参数 / 带 action 枚举 / 参数语义不明）时取；常规工具按常驻 schema 直接调，不要为常规工具先取文档。',
      '无参调用 = 列出当前面内全部工具名 + 摘要。参数填错时错误自带该工具用法全文，按它改参即可，不必再取。',
    ].join(''),
    summary: '按需取指定工具的完整 schema 与用法说明（仅在要调用不熟的工具时取；常规工具直接调；无参 = 面内目录）',
    parameters: HELP_PARAMETERS as unknown as Record<string, unknown>,
    execute(args, call): ToolResult {
      const all = tools.list();
      const face = helpFace(call, all);
      const raw = args.names;
      if (!Array.isArray(raw) || raw.length === 0) {
        return {
          ok: true,
          output: {
            count: face.length,
            tools: face.map((d) => ({ name: d.name, summary: resolveSummary(d) })),
          },
        };
      }
      const names = raw.map((x) => String(x));
      const docs: string[] = [];
      const unknown: string[] = [];
      const skipped = names.slice(HELP_MAX_NAMES);
      for (const n of names.slice(0, HELP_MAX_NAMES)) {
        const def = face.find((d) => d.name === n);
        if (def === undefined) {
          const near = nearestName(face.map((d) => d.name), n);
          unknown.push(near !== undefined ? `${n}（最近名：${near}）` : n);
          continue;
        }
        docs.push(renderToolHelp(def));
      }
      return {
        ok: unknown.length === 0,
        output: {
          docs: docs.join('\n\n'),
          ...(unknown.length > 0 ? { unknown } : {}),
          ...(skipped.length > 0 ? { skipped, note: `一次最多 ${HELP_MAX_NAMES} 个，其余请另起一次调用` } : {}),
        },
      };
    },
  });
}
