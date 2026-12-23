// ============================================================
// ac-jobs/src/persist.ts —— 文件形态持久登记（cr-1977）
//
// JobPersist 的落盘实现：一任务一文件 <dir>/<jobId>.json，内容 = 运行态
// JobSnapshot（id / kind / label / startedAt / ownerAgentId /
// conversationId / meta——producer 续接所需全部事实）。壳侧由
// ac-shell-rows rowOptionsFor 接线 agents/<agentId>/jobs（单写者 = 本壳，
// D4 同构）。写走 tmp + rename 原子替换：崩溃窗不留半截 JSON。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { JobPersist, JobSnapshot } from './contract.ts';

/** 形状校验：续接只需身份四字段；缺任一 = 不可用条目（跳过不炸整批） */
function usable(snap: unknown): snap is JobSnapshot {
  if (typeof snap !== 'object' || snap === null) return false;
  const j = snap as Partial<JobSnapshot>;
  return typeof j.id === 'string' && typeof j.kind === 'string' && typeof j.label === 'string' &&
    typeof j.startedAt === 'number' && typeof j.status === 'string';
}

export function fileJobPersist(dir: string): JobPersist {
  const fileOf = (id: string): string => path.join(dir, id + '.json');
  return {
    load(): JobSnapshot[] {
      let names: string[];
      try {
        names = fs.readdirSync(dir);
      } catch {
        return []; // 目录缺失 = 无持久记录（首启 / 从未登记）
      }
      const out: JobSnapshot[] = [];
      for (const name of names) {
        if (!name.endsWith('.json')) continue; // .json.tmp 写入中间态不入
        try {
          const snap: unknown = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8'));
          if (usable(snap)) out.push(snap);
        } catch {
          /* 损坏条目跳过——不可续接，其余记录照常 */
        }
      }
      return out;
    },
    save(job): void {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = fileOf(job.id) + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(job), 'utf-8');
      fs.renameSync(tmp, fileOf(job.id));
    },
    remove(id): void {
      try {
        fs.rmSync(fileOf(id), { force: true });
      } catch {
        /* 删不掉 = 残留终态文件，下次 rehydrate 按终态清掉 */
      }
    },
  };
}
