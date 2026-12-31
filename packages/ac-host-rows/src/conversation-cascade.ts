// ============================================================
// conversation-cascade.ts —— 会话键的「账本外」副本清单（单源）
//
// 一个会话键（uuid 形独立会话 / 对桶 a~b / 群成员流 gid~m）在
// agents/*/sessions/<key>/ 账本之外，还有一组按会话键寻址的副本身份：
//   meta/sessions/<key>.json 登记（宿主 singles 行单写）
//   会话设置 conv-settings（owner ac-conv-settings：meta/conv-settings/
//     <key>.json + 兼容窗旧位 <root>/conv-settings/<key>.json）
//   singles 前缀快照 meta/prefix-snapshots/<key>.json（落点 owner：
//     ac-shell-conversation snapshotFileOf——壳侧包，宿主不引，路径同形）
//   未读计数（ac-core-utils clearUnread）
//   工具文件快照 file-snapshots/<encodeURIComponent(key)>（SnapshotStore）
// 删除路径（singles/delete、agent 删除级联、group/delete|leave）一律经本清单
// 清：新增 meta 域只登记一处。cr-2231 实锤：此前各路径手抄清单，conv-settings
// 与前缀快照两处漏项 → 删会话后永久残留（对账侧表现为「会话无目录却有 usage
// 行」的幻影）。文件快照为何在宿主直清：壳内事件订阅跨进程不可达（宿主只
// web.broadcast 不 emit 总线），本清单与快照根同进程。
// 纯库纪律（agent-cascade 同款）：零 cordis 符号依赖，可独立单测。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { conversationDirs, userMetaFile } from 'ac-ledger';
import { dropConvSettings } from 'ac-conv-settings';
import { clearUnread } from 'ac-core-utils';
import type { SnapshotStore } from 'ac-file-snapshots/src/store.ts';

export interface DropSidecarsOptions {
  /** 连带删各 agent 域账本目录（含仅存 journal 的崩溃孤儿域）；缺省只清副本身份 */
  ledgerDirs?: boolean;
}

export interface SidecarDropStats {
  /** 删掉的账本目录数（ledgerDirs 时计） */
  dirs: number;
  /** meta/sessions 登记文件在场且已删 */
  metaFile: boolean;
  /** 删掉的文件快照目录数 */
  snapshots: number;
}

/** 删一个会话键的全部副本身份（幂等：缺席即跳过；统计供回执与日志） */
export function dropConversationSidecars(
  dataRoot: string,
  cid: string,
  store: Pick<SnapshotStore, 'dropConversation'>,
  opts: DropSidecarsOptions = {},
): SidecarDropStats {
  let dirs = 0;
  if (opts.ledgerDirs === true) {
    for (const dir of conversationDirs(dataRoot, cid, { includeJournalOnly: true })) {
      fs.rmSync(dir, { recursive: true, force: true });
      dirs += 1;
    }
  }
  const metaFile = userMetaFile(dataRoot, cid);
  const hadMeta = fs.existsSync(metaFile);
  fs.rmSync(metaFile, { force: true });
  dropConvSettings(dataRoot, cid);
  fs.rmSync(path.join(dataRoot, 'meta', 'prefix-snapshots', cid + '.json'), { force: true });
  clearUnread(dataRoot, cid);
  return { dirs, metaFile: hadMeta, snapshots: store.dropConversation(cid) };
}
