// ============================================================
// ac-tools/src/help.ts —— help 工具（cr-1819 按需披露，tc-base 面）
//
// cr-1284 §3.4 tools_help 的落地（名 help，与 run_code 内置 tools.help 同名
// 同义）。三形态：
//   · 目录（无参）：面内全部工具 name + 摘要（与模型常驻面同一派生口径）
//   · 全文（names[]）：每工具 renderToolHelp = description 全文 + 参数表
//     （名 / 类型 / 必填 / 枚举 / 描述全文）+ 契约 help()
//   · 未知名：可读错误 + 编辑距离最近名（ac-core-utils nearestName，与
//     validateInvoke 同闸）
// 可见面 = call.face（loop 透传的请求面）——与真 run 同源，不泄露被收窄 /
// 模式入口工具；缺席（直接调用 / 宿主直调）= 注册面减模式入口（discover 在场者）。
// 注册位置 = ac-tools 骨架行（恒在菜单 ⇒ 恒在面内）。不挂 discover：tc-base
// 经 baseFace 可见；tc-programmatic 经 narrowToolsByMode 收窄到入口集自动隐藏
// ——挂 discover 会让它成为「模式入口」，破坏 isModeToolFace 的入口集等式
// （PTC 基线段丢失事故同款）。SDK 投影剔除名单含 help（worker 内置
// tools.help 已覆盖，索引里再出现即双轨）。
// 成本纪律（cr-1284 §2.4：一次 help 往返 ≈ 该步整份 prompt，只许偶发）：
// description 明写「常规工具不要先取」；参数形状类错误走报错即文档
// （service.execute 入口内联用法全文，零额外轮次）。
// ============================================================
import type { ToolsService } from './service.ts';
import type { ToolDefinition } from './contract.ts';
import type { ToolCall, ToolResult } from './contract.ts';
import { nearestName, renderToolHelp, resolveSummary } from 'ac-tool-disclosure';

export const HELP_TOOL_NAME = 'help';

/** 单次全文上限（工具数）——超出部分跳过并在回执点名（防一次拉半个面的全文进历史） */
export const HELP_MAX_NAMES = 8;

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

/** 可见面解析：call.face 点名 ∩ 注册面；缺席 = 注册面减模式入口；字典序稳定 */
function helpFace(call: ToolCall, all: readonly ToolDefinition[]): ToolDefinition[] {
  const picked = Array.isArray(call.face)
    ? all.filter((d) => call.face!.includes(d.name))
    : all.filter((d) => d.discover === undefined);
  return picked.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** help 工具定义（ac-tools 骨架行 apply 内注册进自家服务——owner 即本行） */
export function createHelpTool(tools: ToolsService): ToolDefinition {
  return {
    name: HELP_TOOL_NAME,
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
  };
}
