// ============================================================
// project.ts —— user 终稿层读时投影
//
// 终稿层不是落盘派生物，而是账本的纯读时投影。谓词单源归
// foldUserReplay（ac-ledger-core fold-core——user 域 agent 行投 peer
// 且同键优先、agent 域自著行走原谓词），本文件只是薄包装——防两套
// 实现走散。
// ============================================================
import { foldSession, foldWithoutChannelEcho } from './fold.ts';
import { foldUserReplay } from 'ac-ledger-core/src/fold-core.ts';
import type { UserReplayRow } from './user.ts';

/**
 * user 视角终稿层投影（读时纯函数）。
 * 输入 = 全域账本（conversationDirs 对桶键双端并读，行时间戳归并）。
 * 通道通信账行同 webui 视图归位（出向回声不进摘要——标题 / 末行
 * 时刻不取通道侧回执）。
 */
export function projectUserReplay(dataRoot: string, uuid: string): UserReplayRow[] {
  return foldUserReplay(foldWithoutChannelEcho(foldSession(dataRoot, uuid)));
}
