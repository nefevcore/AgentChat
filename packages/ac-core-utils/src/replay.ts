// ============================================================
// replay.ts —— 注入行回放在场判定（cr-1972 2026-12-23 并源；原住 cr-1645）
//
// 注入行「锚命中但模型手里已没有」的补判：压缩边界 shadow 旧行而私有锚
// 不动，仅凭锚 = 压缩后永久失忆。回放读面 = session.records（cr-1191 起
// 滤压缩边界，物理在场 ≠ 回放在场）。ac-skill 目录行 / ac-datetime 时间行 /
// ac-memory 记忆行 / ac-shell-subagent 执行者清单行与在飞票行五处同骨架，
// 只差在场判据（hit）；session 行未装 / 读失败一律 fail-open（true = 维持
// 锚判定，无账本组合不逐 run 重注）。
// ============================================================

/** ctx 最小结构面（session 行未装 → get 回 undefined；结构化读取，零 cordis 依赖） */
interface ReplayFace {
  get(name: string, strict?: boolean): unknown;
}

/** 回放行判据可读字段（结构面只声明判据消费的字段） */
export interface ReplayRow {
  source?: string;
  content?: unknown;
  agent_id?: string;
}

/** 回放在场：读面缺席 / 读失败 → true（无法证伪即维持锚-only 口径）；否则以 hit(records) 定在场 */
export async function inReplay(ctx: ReplayFace, conversationId: string, hit: (rows: ReplayRow[]) => boolean): Promise<boolean> {
  const session = ctx.get('session', false) as { records?(id: string): Promise<ReplayRow[]> } | undefined;
  if (!session || typeof session.records !== 'function') return true;
  try {
    return hit(await session.records(conversationId));
  } catch {
    return true;
  }
}
