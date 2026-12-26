// ============================================================
// ac-client-ui-tool/client/index.ts —— tool 基础件 client 半边
//
// 职责 = 工具结果视图域宿主（席位 + 解析面 + 选举语义，零卡）：
//   · tool-card:result-view 席位声明（keyed presentation——精确名/
//     正则族/priority 选举）；
//   · 解析面 toolResultViews（resolve/registerToolResultView）+ toolLabel/toolIcon
//     展示词条（per-tool 词条随所属卡行）。
// 内置工具卡随所属域行提供：bash → ui-shell、read/write/edit → ui-fs、
// web_search+浏览器族 → ui-web、browser → ui-browser、subagent →
// ui-subagent、todo → ui-todo、goal → ui-goal。卸任一卡行 → 该卡回落文本
// 渲染（解析面 election 未命中 → 默认渲染）。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';

// SlotMap 类型化声明：tool 基础件拥有的席位词表
declare module 'ac-client-slots' {
  interface SlotMap {
    /** 工具结果整卡视图（keyed presentation——精确名/正则族/priority 选举） */
    'tool-card:result-view': { kind: 'list'; elect: true };
  }
}

/** 席位键 + 视图 def 单源住 toolResultViews.ts（解析面——node 测试链不触 .vue）；本模块 re-export 此导出面 */
export { SLOT_KEY } from './toolResultViews.ts';
export type { ToolResultViewDef } from './toolResultViews.ts';
import { SLOT_KEY } from './toolResultViews.ts';

/** tool 基础件 client 半边插件（boot graph base 阶段装载；宿主半边见 src/index.ts） */
export const toolClientPlugin = clientPlugin({
  name: 'ac-client-ui-tool.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    // 工具结果视图席位（keyed presentation seat——精确名/正则族/priority
    // 语义进选举——slot-tree §5.6 状态词汇宿主固定）
    ctx.slots.declare({
      key: SLOT_KEY,
      kind: 'list',
      elect: true,
      public: true,
      description: '工具结果整卡视图（keyed 选举席——精确名/正则族/priority 选举在解析面 toolResultViews）',
      ownerProps: {
        // slot-tree §5 横切契约：状态词汇宿主固定（OK/ERR/BLK +
        // running dots），插件只能附着不能换（除显式 replace seat）
        fixedStatusVocabulary: true,
      },
    });
  },
});

export default toolClientPlugin;
