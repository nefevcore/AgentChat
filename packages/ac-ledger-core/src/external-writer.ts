// ============================================================
// external-writer.ts —— 外账本写入器（cr-1438 双端账本显式注册）
//
// 背景：三态记账模型——对等 a~b（两端各一 sessions 混记）/ 委托 subagent
//（delegations+sessions 按角色分流）/ 通道 IM+timer（发起方无域 → 显式
// 注册双端位置）。第三态的记账方是**域外机制**（宿主通道行 / timer），
// 它们不在任何壳内、拿不到壳侧 ledger 服务——本类给它们一个零 cordis
// 的最小写入面：开卷（session-header）+ append 行（seq 尾扫续接 +
// fsync + requestId 幂等）。
//
// 与 ac-ledger LedgerWriter 的关系：行协议完全同构（同 LedgerRow /
// 同 header 形态 / 同 seq 单调语义）——外卷是合法 v2 账本，壳侧读面
//（readLedger / fold）可直接消费。不复用 LedgerWriter 本体是因为它
// 携带 run 周期机制（journal/admission/archive）——外账本只需追加行。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { deliverTimestampOf, type LedgerRow, type LedgerHeader, type LedgerDeliverRow } from './records.ts';

const MESSAGES = 'messages.jsonl';

/** 尾部 seq 扫描窗口基数（cr-1510 起窗口内未见 seq 行时倍增扩窗直至文件头） */
const TAIL_SEQ_WINDOW = 32 * 1024;

/**
 * 尾行 seq 扫描（seq 种子单源——LedgerWriter / ExternalLedgerWriter 共用）：
 * 文件末 32KB 取各行 seq 最大值；**窗口内一条带 seq 的行都没见到时倍增
 * 扩窗**，直至见到 seq 行或覆盖全文件（cr-1510）。此前固定 32KB：尾部
 * 被无 seq 的 v1 形态行（每条 1~2KB）占满时种子取到 0，新 writer 实例的
 * seq 从 1 重数——与老代 seq 空间重叠，compaction 按老代 max seq 落的
 * 边界把新代整段行划为 shadowed 物理搬走（mathematician~user 现场：
 * 12-01 全天对话随自动归档进了 history_1 尾部，回放只剩摘要）。
 */
export function tailMaxSeq(file: string): number {
  let fd: number | null = null;
  try {
    const size = fs.statSync(file).size;
    if (size === 0) return 0;
    fd = fs.openSync(file, 'r');
    let window = Math.min(size, TAIL_SEQ_WINDOW);
    for (;;) {
      const buf = Buffer.alloc(window);
      fs.readSync(fd, buf, 0, window, size - window);
      let max: number | undefined;
      for (const line of buf.toString('utf8').split('\n')) {
        if (line === '') continue;
        try {
          const seq = (JSON.parse(line) as { seq?: unknown }).seq;
          if (typeof seq === 'number' && (max === undefined || seq > max)) max = seq;
        } catch { /* 损坏行 / 窗口起点切在行中间的首行跳过 */ }
      }
      if (max !== undefined || window >= size) return max ?? 0;
      window = Math.min(size, window * 2);
    }
  } catch {
    return 0;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* */ }
  }
}

/** 外账本写入器：域外机制（通道行 / timer）向已注册的卷位置追加行 */
export class ExternalLedgerWriter {
  private nextSeq = 1;
  private seqSeeded = false;
  private readonly admitted = new Set<string>();

  private readonly dir: string;
  private readonly header: Omit<LedgerHeader, 'type' | 'version' | 'createdAt'>;

  constructor(dir: string, header: Omit<LedgerHeader, 'type' | 'version' | 'createdAt'>) {
    this.dir = dir;
    this.header = header;
    fs.mkdirSync(dir, { recursive: true });
  }

  /** 追加一行（requestId 幂等；返回 true = 新落账，false = 重发） */
  async deliver(row: LedgerDeliverRow): Promise<boolean> {
    const key = row.requestId;
    if (key !== undefined) {
      if (this.admitted.has(key)) return false;
      this.admitted.add(key);
    }
    const ts = deliverTimestampOf(row.timestamp) ?? Date.now();
    // cr-1588：deliveredAt 仅送达点（排队信消费点落账 / steer 落空转投）显式携带
    // （见 LedgerRow.deliveredAt）——writer 不打戳
    const { timestamp: _ts, deliveredAt: explicitAt, ...rest } = row;
    void _ts;
    const file = path.join(this.dir, MESSAGES);
    // 开卷（首写时）：session-header v2
    if (fs.statSync(file, { throwIfNoEntry: false }) === undefined || fs.statSync(file).size === 0) {
      const hd: LedgerHeader = {
        type: 'session-header',
        version: 2,
        createdAt: new Date().toISOString(),
        participants: this.header.participants,
        kind: this.header.kind,
      };
      this.appendLine(file, hd);
    }
    const full: LedgerRow = {
      ...rest,
      type: row.role === 'context' ? 'context' : 'message',
      message_id: key ?? crypto.randomUUID(),
      timestamp: ts,
      ...(explicitAt !== undefined ? { deliveredAt: explicitAt } : {}),
      seq: this.allocSeq(),
    };
    this.appendLine(file, full);
    return true;
  }

  private allocSeq(): number {
    if (!this.seqSeeded) {
      this.seqSeeded = true;
      const tail = tailMaxSeq(path.join(this.dir, MESSAGES)) + 1; // cr-1510 扩窗单源
      if (tail > this.nextSeq) this.nextSeq = tail;
    }
    return this.nextSeq++;
  }

  private appendLine(file: string, line: unknown): void {
    const fd = fs.openSync(file, 'a');
    try {
      fs.writeSync(fd, JSON.stringify(line) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
}
