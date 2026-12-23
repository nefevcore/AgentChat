// ============================================================
// brief.ts —— spawn 任务书渲染（cr-1963 2026-12-23）
// 纯函数：brief 四要素（目标 / 输出格式 / 边界 / 完成判据）+ task → 首信正文。
// 落 history 层（对齐 cr-1942 / cr-1944「run 事实层的指令落 history」通则）：
// 只改首信正文，不进 system、不进会话快照；同壳 spawnInProcess 投递路径渲染
//（cr-1969 前 target 路径同一渲染——形态已退役）。
// ============================================================

/** 任务书四要素（spawn 的 brief 参数；键名即工具参数名——SDK 投影类型化直达） */
export interface TaskBrief {
  objective?: string;
  output_format?: string;
  boundaries?: string;
  done_when?: string;
}

const SLOT_LABELS: ReadonlyArray<readonly [keyof TaskBrief, string]> = [
  ['objective', '目标'],
  ['output_format', '输出格式'],
  ['boundaries', '边界'],
  ['done_when', '完成判据'],
];
/** 槽键由标签表派生（cr-1965：加槽只改一处——归一与渲染同源） */
const SLOT_KEYS: ReadonlyArray<keyof TaskBrief> = SLOT_LABELS.map(([key]) => key);

/** 工具参数归一：非对象 → undefined（按缺席渲染）；四槽只收非空字符串，其余槽省略 */
export function briefOf(raw: unknown): TaskBrief | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const out: Partial<Record<keyof TaskBrief, string>> = {};
  for (const key of SLOT_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === 'string' && v.trim() !== '') out[key] = v;
  }
  return out as TaskBrief;
}

/** brief 在场但该槽未给——标注并要求子 Agent 自行合理解释、注明假设 */
const UNSPECIFIED = '派活方未指定——按任务正文最合理解释，并在产出中注明所做假设';

/** 两形态固定收尾：显式提交（cr-1918）+ 长产出走文件（回传通道有体积预算） */
const RETURN_PACT = '【回传约定】经 submit 显式交付；长产出写入工作区文件并以 artifacts 带路径，result 只给摘要与要点（长回复会被截断）。';

/**
 * 首信正文：brief 在场 = 【任务书】块在 task 之前（四槽逐条，缺省槽标注）；
 * brief 缺席 = task 之后一段简短提示（告知无结构化任务书，同样要求注明假设）。
 * 两形态末尾固定【回传约定】。task 与 brief 皆空 → 原样返回空串
 *（「省略 task 仅创建不启动」语义不变——不得因拼装提示块把空任务变成一轮 run）。
 * ticketId 在场（cr-1970 通用任务账）：【任务书】块加「所属票」一行——子据此知道自己在哪张票上
 *（快照是配置不存票，票随首信正文到子）；brief 缺席时块只有这一行，【说明】照出。
 */
export function renderTaskBrief(task: string, brief: TaskBrief | undefined, ticketId?: string): string {
  // 空白串视同空 task（cr-1965：判定走 trim——纯空白任务同样不得被提示块点成一轮 run）
  if (task.trim() === '' && brief === undefined) return '';
  const ticketLine = ticketId !== undefined
    ? '- 所属票：' + ticketId + '（同票其他派活与阶段产出可经 subagents 查询；阶段产出经 submit 登记型提交写票，摘要 + artifacts 路径）'
    : undefined;
  const head = brief !== undefined || ticketLine !== undefined
    ? ['【任务书】',
      ...(brief !== undefined ? SLOT_LABELS.map(([key, label]) => '- ' + label + '：' + (brief[key] ?? UNSPECIFIED)) : []),
      ...(ticketLine !== undefined ? [ticketLine] : [])].join('\n') + '\n\n'
    : '';
  const note = brief === undefined
    ? '\n\n【说明】派活方未提供结构化任务书（目标 / 输出格式 / 边界 / 完成判据四要素）——请按任务正文推断，并在产出中注明所做假设。'
    : '';
  return head + task + note + '\n\n' + RETURN_PACT;
}
