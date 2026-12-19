// ============================================================
// ac-artifacts —— 产出物引用指引行（cr-881 system prompt 去中心化新行）
//
// 极薄事件行：GUIDELINES_ARTIFACTS 段（有文件产出能力即适用），无工具无服务。
// cr-1865 补图片内嵌展示引导：前端 markdown 渲染把 ![说明](路径) 的本地 src
// 重写为 workspace raw 直链（ac-client-ui-renderer useMarkdown——词表 = files/ 前缀
// 或绝对路径；直链不带会话上下文 → 仅数据根内可解析），正文路径 / <file> 标注
// 则带会话上下文走预览面板——引导句按这两条真实链路写，不承诺范围外内嵌。
// 门控 = 写面任一在场（write/edit/str_replace_editor/bash/pwsh——shell 也能产出文件）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import { widenToolsForGating } from 'ac-agents';

export const name = 'ac-artifacts';

import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'artifacts',
  label: '产出物引用指引',
  description: 'GUIDELINES_ARTIFACTS 段：创建/修改文件后列出产出文件、优先改既有文件、<file> 标注教学、图片内嵌展示引导（写面工具在场才注入）',
  automatic: true,
};

export const inject = ['agentLoop'];

export function apply(ctx: Context) {
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_ARTIFACTS',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      const writable = names.has('write') || names.has('edit') || names.has('str_replace_editor') || names.has('bash') || names.has('pwsh');
      if (!writable) return '';
      // cr-1865 图片展示句：路径词表与可解析范围对齐前端真实链路（见文件头注释）
      return '产出物引用：创建或修改文件后，最终回复中简要列出主要产出文件，路径用 markdown 行内代码格式；优先改既有文件而非新建（含 markdown 文档——除非用户明确要求，不主动创建文档文件）。交付文档/报告等成果物时，可用 <file path="完整路径">文件名</file> 标注——渲染为可点击预览链接；仅在正文自然提及成果物时使用，不必为罗列改动的源码文件而标注。图片展示：要让图片直接显示在回复里，用 markdown 图片语法 ![说明](路径)——路径写绝对路径或 files/… 数据根相对形（裸相对路径不会被识别），且只有数据根内的图片（Agent 私有工作区 files/<agentId>/…、上传文件等）能内嵌渲染；数据根外（如会话挂载的共享工作区）的图片用 <file path="绝对路径">文件名</file> 给出可点击预览入口。';
    },
  }, 'ac-artifacts');
}