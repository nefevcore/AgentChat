// ============================================================
// ac-core-utils —— 跨行共享的基础纯函数 / 协议常量（零 cordis 依赖）
//
// 收录判据（唯一准入条件，防 grab-bag 化）：跨 ≥2 行共享的小纯函数 /
// 常量，且随 owning 行导出会形成行间【运行时环】或【反向依赖】——
// 域词汇本身（契约/事件/服务面）仍归 owning 包，本库只收"会成环的
// 那一小块"。域逻辑、状态、cordis 注册面禁止入内。
//
// 词汇分组（各子模块文件头讲自身为何在此）：
//   · GROUP_HINT_META / isGroupHint —— 群 hint 投递标记协议（group 生产，
//     session/conversation/ws-bridge 消费；session→group 与存储归属方向
//     相逆，环的一边）
//   · maxSeqOf —— 记录集 seq 极值（group/archive 轮转窗口基线；group→session
//     的运行时 import 会让群行无法独立于会话行装载，环的另一边）
//   · ARCHIVE_REVIEW_META / isArchiveReviewRun / ARCHIVE_RUN_ORIGIN —— 机制 run 标记
//   · runAddress / pairKey / participantsOfKey / memberStreamKey —— 会话键词法
//     （本体在 ac-conv-keys，本库 re-export 兼容）
//   · 子模块 export *：persona / session-title / groups / tail-lines /
//     workspaces / time-keys / unread / anchor-map / replay / replay-wrap
// session 与 group 两行互相零 import：协作只经 ctx.get 服务面（跨域读写口），
// 两行可独立停用。
// ============================================================

/**
 * 群投递触发信封标记键：值恒 true。群 send 的逐成员 hint 投递携带——
 * hint 是「投递触发器」（事实行已由 post 落入群本体），ac-session 的
 * message-received 入账据此跳过（防影子桶 hint 按成员重复入账）；群 run
 * 终稿不入本体（群内容 = post 唯一口，send_group 才是发言）。生产方
 * ac-group；消费方 ac-session / ac-conversation / ac-ws-bridge（跳过
 * 逐成员 hint 的入账与视图）。
 */
export const GROUP_HINT_META = 'group-hint';

/**
 * 群 hint 投递触发判定（与 GROUP_HINT_META 同源单导出）：
 * 事实行已入群本体，session 入账/上下文视图据此跳过逐成员 hint。
 */
export function isGroupHint(meta: Record<string, unknown> | undefined): boolean {
  return meta?.[GROUP_HINT_META] === true;
}

/** 记录集最大 seq（无 seq 行忽略；空集 → undefined）——重写窗口基线用。
 *  session.compact / group 轮转 / archive 快照共用的窗口协议：
 *  调用方传 baselineSeq = 其 records 快照的 max seq，快照之后新落的
 *  记录并入保留窗。
 */
export function maxSeqOf(records: Array<{ seq?: number }>): number | undefined {
  let max: number | undefined;
  for (const r of records) {
    if (typeof r.seq === 'number' && r.seq > (max ?? 0)) max = r.seq;
  }
  return max;
}

/**
 * run 寻址（steer 注入 / 串行化门共用的地址词汇，
 * conversation/skill/ask-questions/security 等共用）：
 *   · agent 缺省 → 无地址（subagent 直连形态，steer 不适用）
 *   · conversationId 缺省或 = agent → agent（1v1：一个 Agent 一条会话门）
 *   · conversationId ≠ agent → `${conversationId}~${agent}`（群聊：组键共享
 *     会话桶，但每个参与者是独立 run——对齐 src group~gid~aid 语义）
 * 无歧义前提：Agent id 禁 `~`（agents.register 校验），对键从右起最后
 * 一段即 agent——全对键桶模型的承重墙。
 */
// runAddress 本体在 ac-conv-keys，本库 re-export 兼容

/**
 * 对键构造（全对键桶模型的会话归属键，conversationId 词汇与信封契约归此）：
 * 两端排序后 `~` 连接；a===b 即自会话对角线 a~a。一切双端会话（user⇄agent
 * 直答 / agent⇄agent 委托 / 机制自会话）共用。
 */
// pairKey 本体在 ac-conv-keys，本库 re-export 兼容

/**
 * 会话键键形反演：participants 权威从键本身反解，不从首封信封的 sender/to
 * 推导——任何一封信都无法毒化会话键的参与者登记。
 * 键形词汇：1v1 对键（a~b 两段）名册 = 两端点——唯一可反演键形。单段键
 * （裸身份 / UUIDv7 会话键）与三段+ 键面无权威名册，恒 undefined——归
 * registry 首见 [sender, to]（对话两端）。**群成员流键（gid~member）词法
 * 同形但名册 = 群全名册**——键面不可分辨，权威归群行 authoritative 注入面
 * （registry lookup-first：登记集优先于键形反演）。
 */
// participantsOfKey 本体在 ac-conv-keys，本库 re-export 兼容

/**
 * 群成员私有转录流键：sessions/<gid>~<member>/——runAddress 同形（member
 * 恒最右，右起解析无歧义；gid 禁 ~ 使拆分唯一）。撞形防线：群 id 禁 ~
 * （规约）+ 双向名册校验（create/register 双卡）+ 一致性测试。跨行消费
 * （ac-file-snapshots 级联清理）走本单源。
 */
// memberStreamKey 本体在 ac-conv-keys，本库 re-export 兼容

/**
 * 归档整理 run 的信封标记键（对齐 src META_ARCHIVE_REVIEW）：值恒为 true。
 * 透传链 conversation.deliver → router.send → LoopRunRequest.meta；三个
 * 消费方各查本键跳过副作用——ac-session（入账）、ac-usage（记账）、
 * ac-conversation（上下文视图）。ws-bridge 的流式过滤仍按 source='event'。
 */
export const ARCHIVE_REVIEW_META = 'archive-review';

/**
 * 机制标记 run（归档整理等）判定（ac-session 不入账 / ac-usage 不记账 /
 * ac-conversation 不进上下文视图 / ac-group 不入账）：见标记即跳过，
 * 回复照常（回复是会话事实）。
 */
export function isArchiveReviewRun(meta: Record<string, unknown> | undefined): boolean {
  return meta?.[ARCHIVE_REVIEW_META] === true;
}

/**
 * 归档整理轮的 run 成因词（整理轮 = 普通 deliver + meta.origin，随 usage-run
 * 信透传）。消费方按它判「压缩机制成本」：ac-usage / 宿主 usage 受理面累加轨
 * 照记、覆盖轨与 KV 轨不记（否则压缩成本从看板蒸发）；群节奏刻度（recentSpend）
 * 不计（档位按帖子驱动成本标定）。不扩 isArchiveReviewRun：那是「三不」语义
 * 载体，消费方含 ws-bridge isHiddenRun——扩了会把整理轮流式帧重新隐藏。
 */
export const ARCHIVE_RUN_ORIGIN = 'archive';



export {
  pairKey, runAddress, participantsOfKey, memberStreamKey,
} from 'ac-conv-keys'; // 键词法本体在 ac-conv-keys，本库兼容 re-export

export * from './persona.ts';
export * from './session-title.ts';
export * from './groups.ts'; // 群配置纯读面（宿主 groups 行与壳侧 group 垫片共用）
export * from './tail-lines.ts'; // 追加日志尾读原语（账本按窗数帖 / usage 流水按窗累加 token 共用）
export * from './workspaces.ts'; // 工作区登记表读写面（宿主行与主线 WorkspaceService 共用，防「读旧写新」两处走散）
export * from './time-keys.ts'; // UTC 日/月键 + 缺省时区基线（时间词法单源——usage/relay/timer-core/timers-row/datetime 共用）

export * from './replay-wrap.ts';
export * from './unread.ts'; // 未读读位读写面 + 未读派生纯函数（宿主 web-api 行读写——meta/unread.json 单源）
export * from './anchor-map.ts'; // per-agent×会话水位锚文件读写（六处注入行共用）
export * from './replay.ts'; // 注入行回放在场判定（五处同骨架：session.records 读面缺席 / 读失败 fail-open）
