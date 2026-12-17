// ============================================================
// ac-run-code/src/console-collector.ts —— 程序内 console 输出收集器（worker 侧）
//
// cr-1818：run_code 输出通道从闭包参数 log(...) 换成 console.*。
// 根因（账本复盘）：log 是领域高频数据名（git log / *.log / cr 日志），模型把
// 子调用结果命名为 log 时静默遮蔽输出通道——编译通过、子调用全部跑完后第一次
// log(...) 才 TypeError，白耗一轮往返（本机 ≈10 会话各 1-2 次；tools/lib 同类
// 遮蔽 0 例——根因是输出通道占了领域高频名词的顶层标识符位）。
// console 无人用作数据名，且是零学习成本的惯用法。
//
// 形态（cr-1818 实测裁决）：
//   · node:console Console 接内存 sink 替换 globalThis.console——全套标准
//     方法（time/count/group/dir/assert/trace…）零成本到位，不手写方法集；
//   · 一次 console 调用 = 一次 write = 一条目（含空参 / 多行字串 / group 块）；
//   · inspectOptions：compact:true + breakLength:Infinity（缺省 compact:3 对
//     内层元素仍展开，单 Infinity 不生效）+ depth:Infinity（工具结果嵌套 4 层，
//     缺省 depth 2 打成 [Array] 等于逼模型再 log 一次）；
//   · warn/error 行首标签（原生与 log 无区分；assert/trace 内部经 this.warn/
//     this.error，自动带标签）；table 换 Markdown（原生 box 表 20×4 实测
//     1956B/25 行，Markdown 729B/22 行）；profile 族实例上不存在——补 no-op
//     （只在全局 console 上是 no-op，直接调用会 TypeError）。
//
// 零 worker_threads 依赖（sink 为普通 Writable）——可单测（与 lib-runtime.ts
// 的 cr-1652 先例同款：worker.ts 顶层即要求 worker 环境，main() 闭包不可测）。
// ============================================================
import { Console } from 'node:console';
import { Writable } from 'node:stream';

/** 条目上限——防循环刷输出撑爆收集面（超限丢弃计数，合成时标注） */
export const LOG_ENTRY_LIMIT = 500;

/**
 * 输出预算执行：超限中段截断（保头 60% / 尾 20%），标注原始长度
 * （return 值与 console 条目共用）。预算按字节判定，切割偏移同为字节——
 * 经 byteOffsetToIndex 换算成字符索引再 slice。
 * 实测复盘：旧实现把 head/tail 字节数直接当字符索引用，CJK 文本（3B/字符）实际
 * 保留 3x 预算字节——10000B 预算对两万汉字返回约 24000B，预算形同虚设；纯 ASCII
 * 下两口径等价，行为不变。
 */
export function enforceOutputBudget(text: string, maxBytes: number): string {
  const totalBytes = Buffer.byteLength(text, 'utf8');
  if (maxBytes > 0 && totalBytes > maxBytes) {
    const headIdx = byteOffsetToIndex(text, Math.floor(maxBytes * 0.6));
    const tailIdx = byteOffsetToIndex(text, totalBytes - Math.floor(maxBytes * 0.2));
    return `${text.slice(0, headIdx)}…[输出超预算截断：原始 ${totalBytes} 字节 > ${maxBytes}]…${text.slice(tailIdx)}`;
  }
  return text;
}

/** UTF-8 字节偏移 → 字符索引（偏移落在多字节码点内部时左移到码点起始，不撕裂字符） */
function byteOffsetToIndex(text: string, byteOffset: number): number {
  if (byteOffset <= 0) return 0;
  const total = Buffer.byteLength(text, 'utf8');
  if (byteOffset >= total) return text.length;
  const buf = Buffer.from(text, 'utf8');
  let i = byteOffset;
  while (i > 0 && i < buf.length && (buf[i] & 0xc0) === 0x80) i--;
  return buf.slice(0, i).toString('utf8').length;
}

/** 安全序列化（循环引用 / BigInt / 函数 / symbol → 占位）；非 JSON 值域（undefined/函数/symbol）回落 String() */
function safeStringify(value: unknown): string {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return String(value);
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_k, v: unknown) => {
      if (typeof v === 'bigint') return `[BigInt ${v}n]`;
      if (typeof v === 'function') return `[Function${v.name ? ` ${v.name}` : ''}]`;
      if (typeof v === 'symbol') return `[Symbol ${String(v)}]`;
      if (typeof v === 'object' && v !== null && seen.has(v)) return '[Circular]';
      if (typeof v === 'object' && v !== null) seen.add(v);
      return v;
    }, 0);
  } catch {
    return String(value);
  }
}

/** 表单元格转义（| 与换行撕裂表结构） */
function tableCell(v: unknown): string {
  const s = typeof v === 'string' ? v : safeStringify(v);
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * console.table 数据 → Markdown 表（纯函数）。对象数组：键并集为列，首见序；
 * properties 指定时只取指定列。标量数组：index/value 两列。空数据打原生等值提示。
 */
export function markdownTable(data: unknown, properties?: readonly unknown[]): string {
  const rows: unknown[] = Array.isArray(data)
    ? data
    : data !== null && typeof data === 'object'
      ? Object.values(data as Record<string, unknown>)
      : [];
  if (rows.length === 0) return 'No entries';
  const wanted = properties !== undefined && properties.length > 0 ? properties.map(String) : undefined;
  const keys: string[] = [];
  const records = rows.map((row) => {
    if (row === null || typeof row !== 'object') return null;
    const rec = row as Record<string, unknown>;
    for (const k of wanted ?? Object.keys(rec)) {
      if (!keys.includes(k)) keys.push(k);
    }
    return rec;
  });
  const head = (ks: string[]): string => `| ${ks.map((k) => k.replace(/\|/g, '\\|')).join(' | ')} |`;
  const sep = (n: number): string => `|${Array.from({ length: n }, () => '---').join('|')}|`;
  if (keys.length === 0) {
    return [head(['index', 'value']), sep(2), ...rows.map((v, i) => `| ${i} | ${tableCell(v)} |`)].join('\n');
  }
  return [
    head(keys),
    sep(keys.length),
    ...records.map((rec, i) => {
      // 混合数组：非对象行只在首列打其字面值，其余列留空
      const cells = rec === null ? [tableCell(rows[i]), ...keys.slice(1).map(() => '')] : keys.map((k) => (k in rec ? tableCell(rec[k]) : ''));
      return `| ${cells.join(' | ')} |`;
    }),
  ].join('\n');
}

/** 收集器产物：console 替换体 + 条目面 */
export interface ConsoleCollector {
  /** 替换 globalThis.console 的 Console 实例 */
  console: Console;
  /** 已收集条目（每条 = 一次 console 调用） */
  logs: string[];
  /** 超限丢弃计数 */
  dropped: number;
}

/**
 * 建收集器：Console 接内存 sink，一次调用一条目。maxBytes 与 return 值同预算
 * 口径（cr-534：退役独立 2000 字符上限——两套口径是认知税）。
 */
export function createConsoleCollector(maxBytes: number): ConsoleCollector {
  const logs: string[] = [];
  let dropped = 0;
  const sink = new Writable({
    write(chunk, _enc, cb) {
      const s = String(chunk);
      // 一次调用一次 write，尾部 \n 是 Console 的行终止符而非内容；偶发 \r\n（Windows 端
      // 非预期形态）一并剥——条目本身保持模型书写的多行文本
      const line = s.replace(/\r?\n$/, '');
      if (logs.length < LOG_ENTRY_LIMIT) logs.push(enforceOutputBudget(line, maxBytes));
      else dropped++;
      cb();
    },
  });
  const cons = new Console({
    stdout: sink,
    stderr: sink,
    colorMode: false,
    inspectOptions: { breakLength: Infinity, depth: Infinity, compact: true },
  });
  cons.warn = (...args: unknown[]): void => { cons.log('[warn]', ...args); };
  cons.error = (...args: unknown[]): void => { cons.log('[error]', ...args); };
  cons.table = (data: unknown, properties?: readonly unknown[]): void => { cons.log(markdownTable(data, properties)); };
  // Console 实例无 profile 族（只在全局 console 上是 no-op）——补 no-op 防 TypeError
  cons.profile = (): void => {};
  cons.profileEnd = (): void => {};
  cons.timeStamp = (): void => {};
  return { console: cons, logs, get dropped() { return dropped; } };
}

