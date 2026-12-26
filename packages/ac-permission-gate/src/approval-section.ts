// ============================================================
// ac-permission-gate/src/approval-section.ts —— ENV_APPROVAL 段正文（cr-2039）
//
// [审批档位] 是环境事实（与 [平台环境] / [模型能力] 同类）：按会话现算「本会话生效的
// 审批档位 + 裁决层 + 人可达」，再给该档位下工具自评需审批时的处置。cr-2038 的
// GUIDELINES_SANDBOX 是一段静态机制说明（决策链全貌 + 判轴指引）——模型知道自己处在
// 哪一档仍要靠猜；本文件把「当前档位」作为首要事实写进正文。
// 纯函数零 cordis 依赖：输入由 index.ts 用门的同一裁决链（onAskOf）与 humanReachOf 现算，
// 正文只做措辞。快照：档位变 → 正文变 → sectionTexts 漂移 → ③ 重算
//（ac-shell-conversation syncPrefixSnapshot），无需单独指纹键。
// ============================================================

/** 审批档位词（设置链四档——会话层 allow-sandbox 读侧归一为沙箱档 allow） */
export type ApprovalTier = 'ask' | 'allow' | 'allow-full' | 'deny';

/** 人可达（会话级——会话身份 + 键形，不含本轮说话人）：human = 用户会话（弹卡有人答）；
 *  delegated = 任务 / 子任务 / 入向判定会话（仅运营者本轮发言时可弹卡，机制轮 fail-closed）；
 *  none = 群成员流 / 无会话键（问不到人） */
export type ApprovalReach = 'human' | 'delegated' | 'none';

/** 设置链合成值 → 档位词（value + 强度档 → 四档词；allow 无强度 = 沙箱档） */
export function approvalTierOf(resolved: { value: 'allow' | 'ask' | 'deny'; strength?: 'sandbox' | 'full' }): ApprovalTier {
  if (resolved.value === 'allow') return resolved.strength === 'full' ? 'allow-full' : 'allow';
  return resolved.value;
}

/** 非 ask 档的处置句：工具自评需审批（risk=ask）的调用在该档位下怎么走（与可达无关） */
const TIER_EFFECT: Record<Exclude<ApprovalTier, 'ask'>, string> = {
  allow: '工具自评需审批的调用免卡放行，沙箱白名单照查（沙箱内免问）。',
  'allow-full': '工具自评需审批的调用免卡放行且越过沙箱白名单（全权预授权；恒拦闸照拦）。',
  deny: '工具自评需审批的调用一律拒绝（设置层裁决）。',
};

/** ask 档 × 可达：需审批时弹卡还是 fail-closed */
const ASK_REACH: Record<ApprovalReach, string> = {
  human: '工具自评需审批的调用（绝对路径写、含写动词 / 重定向 / 替换 / 解释器的命令等）弹审批卡问人，批准后执行，拒绝 / 超时则取消。',
  delegated: '工具自评需审批的调用仅运营者本轮发言时弹审批卡；机制触发轮（定时 / 后台任务 / Agent 间）问不到人，直接拒绝（fail-closed）。',
  none: '工具自评需审批的调用不弹卡、直接拒绝（本会话无人类参与，fail-closed）。',
};

/** 路径轴事实（受沙箱约束的文件 / 命令工具在场才给——白名单单源 ENV_WORKDIR 段，引段名不复述） */
const PATH_FACT = '路径白名单见 [工作目录] 段：文件工具（read / write / edit / glob / grep）与命令工具（pwsh / bash）共用同一份白名单，界外一律拒绝，命令同样受限（不可借命令工具绕过）；需要界外路径就请用户把它加进 Agent 设置「沙箱 → 允许路径」或挂载为会话工作区。';

/** 判轴指引（被拒文案归因——防把审批轴拒绝当成路径越界去改路径、或反之盲试） */
const AXIS_HINT = '被拒文案含「越界 / 白名单」= 路径轴，含「无人类参与 / 需审批」= 审批轴。';

/** 段正文：首句即当前档位 + 裁决层，随后是该档位下的处置，再按需给路径轴事实 */
export function buildApprovalSection(input: {
  tier: ApprovalTier;
  /** 裁决层标签（onAskOf 归因——与 veto 文案同词） */
  layer: string;
  reach: ApprovalReach;
  /** 受沙箱约束的文件 / 命令工具在场（路径轴事实才有意义） */
  sandboxTools: boolean;
}): string {
  const effect = input.tier === 'ask' ? ASK_REACH[input.reach] : TIER_EFFECT[input.tier];
  return [
    `[审批档位] 本会话生效 ${input.tier}（裁决层：${input.layer}）。${effect}`,
    ...(input.sandboxTools ? [PATH_FACT] : []),
    AXIS_HINT,
  ].join('');
}
