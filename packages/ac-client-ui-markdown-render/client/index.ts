// ============================================================
// markdown-render 骨架行：纯资产模块，无服务面。
//
// 消息内容渲染策略：useMarkdown + hljs + KaTeX + 内联语法色板。
// conversation 是消费者而非独占者；第三方可另做自己的内容渲染管线
//（自定义阶梯 ③ 换壳——「完全自定义」达标线）。
// 渲染资产由主线 renderer 持有，本包只做 re-export（零副本）。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';

export { useMarkdown, parseFrontmatterEntries } from 'ac-client-ui-renderer/client/api';
export { ScrollableViewport } from 'ac-client-ui-renderer/client/api';
export { katexVersion } from 'ac-client-ui-renderer/client/api';

/** markdown-render 行插件（无服务面——纯资产模块，装载即注册渲染策略） */
export const markdownRenderPlugin = clientPlugin({
  name: 'ui-channel-markdown-render',
  apply(_ctx: ClientContext) {
    // 纯资产包：无席位注册动作，装载成功即模块在图（graph 条目 ok 态）。
  },
});

export default markdownRenderPlugin;
