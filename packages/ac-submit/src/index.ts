// ============================================================
// ac-submit/src/index.ts —— submit 工具行（cr-1918 显式提交）
//
// 投递槽的载体（cr-1931；设计 run-level-slots §四）：发起方声明 run.deliverable
// {kind:'result', via:'submit', stop:true}（任务会话——同壳子 Agent / reception 委派
// 的 worker，driveRun 按会话身份派生），本工具只返 ToolResult.submit——不知道谁在
// 要；loop 见键即收束（不进下一模型步）、终稿正文取提交正文、submission 盖 via、
// run-end 行落 submission + deliverable 回声。消费面据此把「有契约 ∧ completed ∧
// 无提交」读作未确认完成（缺席即异常——隐式终稿做不到的判定），载体缺席另有其态。
// 可见性与授权同一谓词 submitRequested（cr-1939）：读面上下文（会话身份 / meta.deliverable）
// ——提示与闸门是同一个函数，不分叉（此前 discover 按身份可见、守卫只认 meta.deliverable，
// 宿主直调 / 存量缺派生时「看得见、一调就被拒」）。
// 落位 = 能力行（ac.rows 声明；cr-1932 撤 cr-1918 骨架例外——骨架零工具面，
// menu-assembly §2.1）：Agent 不装本行 = 工具面无 submit、任务会话退回隐式终稿 +
// 回执标「无提交面」（良定义降级）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ToolCall, ToolFaceContext, ToolResult } from 'ac-tools';
import { widenToolsForGating } from 'ac-agents';
import { deliverableOf } from 'ac-agent-loop';

export const name = 'ac-submit';

const SUBMIT_NAME = 'submit';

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

/**
 * 本轮是否向 submit 要产出（discover 与 execute 守卫同一函数，cr-1939）：
 *   · 任务 / 子 Agent 会话按会话身份——会话事实，估算面同样可读（真 run 由 driveRun 派生契约，
 *     宿主直调 / 存量缺派生时 meta 里没有也不该「看得见、一调就被拒」）；
 *   · 其余会话（reception worker：inbound 身份不派生）读 run meta 的契约 via——只有真 run 带 meta。
 * 菜单（rows）答「有没有」，本谓词答「这轮露不露 / 受不理」。契约指名别的载体 → 拒：受理一份
 * 机制会按 via 丢弃的提交，只会让模型误以为已交付（纠错回填让它改用指名载体）。
 */
function submitRequested(f: Pick<ToolFaceContext, 'sessionOrigin' | 'meta'>): boolean {
  if (f.sessionOrigin === 'task' || f.sessionOrigin === 'subagent') return true;
  return deliverableOf(f.meta?.deliverable)?.via === SUBMIT_NAME;
}

export function apply(ctx: Context) {
  ctx.tools.register({
    name: SUBMIT_NAME,
    discover: submitRequested,
    description: '显式提交本任务产出（任务会话专用：产出由父 Agent / 判定者机器消费）。result = 给消费者的完整答复（结论 + 关键依据；长报告 / 清单给文件指引）；status：completed 做完 / blocked 受阻（result 写清卡在哪、缺什么、建议下一步）；artifacts = 产出物坐标（文件路径 / 链接）。提交后产出即登记——有补充可以再提交一次（内容合并汇总，不覆盖），没有就用一句话收束；不调 submit 的收束会被标为「未提交」、按草稿对待。',
    parameters: {
      type: 'object',
      properties: {
        result: { type: 'string', description: '提交正文：给消费者的完整答复（结论 + 关键依据；长文给文件指引）' },
        status: { type: 'string', enum: ['completed', 'blocked'], description: 'completed = 做完（缺省）；blocked = 受阻——result 写清卡点与下一步建议' },
        artifacts: { type: 'array', items: { type: 'string' }, description: '产出物坐标（文件路径 / 链接）——消费者按需拉取' },
      },
      required: ['result'],
    },
    execute: (args, call) => (submitRequested(call)
      ? normalizeSubmit(args)
      : { ok: false, error: 'submit 仅在向它要产出的任务会话可用（本轮 run 未声明 via=submit 的投递契约' + (deliverableOf(call.meta?.deliverable) !== undefined ? '——契约指名了其他载体，请用指名的载体提交' : '') + '）——直接在回复正文给出结论。' }),
  });

  // ---- GUIDELINES_SUBMIT 段：门控 = 本 run 带投递契约 ∧ via 命中（或未指名）∧ submit 能力在场 ----
  //（cr-1931：此前以「submit 在请求面」当机制标记——工具名不该承载机制身份）
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_SUBMIT',
    text: (request) => {
      const d = request.deliverable;
      if (d === undefined || (d.via !== undefined && d.via !== SUBMIT_NAME)) return '';
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      if (!names.has(SUBMIT_NAME)) return '';
      return '显式提交：本会话的产出有机器消费者（父 Agent / 判定者），不是给人聊天——任务完成时调 submit 提交产出（result = 给消费者的完整答复；受阻时 status=blocked 并写清卡点与下一步；产出物给 artifacts 坐标）。提交后产出即登记：有补充可再提交（内容合并），没有就用一句话收束。不调 submit 的收束会被标为「未提交」、按草稿对待；过程叙述不是交付物，不要把它当终稿。';
    },
  }, 'ac-submit');
}
