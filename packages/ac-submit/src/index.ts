// ============================================================
// ac-submit/src/index.ts —— submit 工具行（cr-1918 显式提交）
//
// 需显式产出的会话（同壳子 Agent 任务 / reception 委派的 worker——发起方在
// 会话快照写 submit:true，effectiveConfigOf 把本行并入 rows）以此工具声明
// 「本任务产出即此」：execute 返回 ToolResult.submit，loop 见键即收束（不进
// 下一模型步）、终稿正文取提交正文、run-end 行落 submission。消费面据此把
// 「completed 且无提交」读作未确认完成（缺席即异常——隐式终稿做不到的判定）。
//
// 骨架行（shell.yml）：任务会话的结构性工具，不经父授予；摘除 = 工具面无
// submit、退回隐式终稿（良定义降级）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ToolResult } from 'ac-tools';
import { widenToolsForGating } from 'ac-agents';

export const name = 'ac-submit';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明——插件清单 label 数据源）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'submit',
  label: '显式提交',
  description: '任务会话显式提交产出（submit 收束 run；不调 submit 的收束被标为未提交）',
};

export const inject = ['tools', 'agentLoop'];

/** 提交参数归一（校验失败 → ok:false 纠错回填，run 照常继续） */
export function normalizeSubmit(args: Record<string, unknown>): ToolResult {
  const result = typeof args.result === 'string' ? args.result.trim() : '';
  if (result === '') {
    return { ok: false, error: '缺少 result（提交正文）——写清给消费者的完整答复后再提交' };
  }
  const artifacts = Array.isArray(args.artifacts)
    ? args.artifacts.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : [];
  return {
    ok: true,
    submit: {
      result,
      status: args.status === 'blocked' ? 'blocked' : 'completed',
      ...(artifacts.length > 0 ? { artifacts } : {}),
    },
  };
}

export function apply(ctx: Context) {
  ctx.tools.register({
    name: 'submit',
    description: '显式提交本任务产出并结束本轮（任务会话专用：产出由父 Agent / 判定者机器消费）。result = 给消费者的完整答复（结论 + 关键依据；长报告 / 清单给文件指引）；status：completed 做完 / blocked 受阻（result 写清卡在哪、缺什么、建议下一步）；artifacts = 产出物坐标（文件路径 / 链接）。提交后 run 立即收束、无补充机会——确认 result 完整再调；不调 submit 的收束会被标为「未提交」、按草稿对待。',
    parameters: {
      type: 'object',
      properties: {
        result: { type: 'string', description: '提交正文：给消费者的完整答复（结论 + 关键依据；长文给文件指引）' },
        status: { type: 'string', enum: ['completed', 'blocked'], description: 'completed = 做完（缺省）；blocked = 受阻——result 写清卡点与下一步建议' },
        artifacts: { type: 'array', items: { type: 'string' }, description: '产出物坐标（文件路径 / 链接）——消费者按需拉取' },
      },
      required: ['result'],
    },
    execute: (args) => normalizeSubmit(args),
  });

  // ---- GUIDELINES_SUBMIT 段：门控 = submit 在本 run 工具面（即会话快照声明了需显式产出） ----
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_SUBMIT',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      if (!names.has('submit')) return '';
      return '显式提交：本会话的产出有机器消费者（父 Agent / 判定者），不是给人聊天——任务完成时调 submit 提交产出（result = 给消费者的完整答复；受阻时 status=blocked 并写清卡点与下一步；产出物给 artifacts 坐标），提交即收束。不调 submit 的收束会被标为「未提交」、按草稿对待；过程叙述不是交付物，不要把它当终稿。';
    },
  }, 'ac-submit');
}
