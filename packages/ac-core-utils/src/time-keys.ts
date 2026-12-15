// ============================================================
// time-keys.ts —— 时间词法单源：UTC 日/月键派生（cr-1052）+ 缺省时区
// 基线（cr-1053）+ 展示时区的日/小时键（cr-1751）
//
// 全仓时间规约：存储与键派生一律 UTC（ledger 时间戳 = UTC ISO），
// 本地化只发生在展示层（webui-kit formatRelativeTime / hostLog /
// ac-datetime 日期行——各自注释已声明本地时区语义）。从时间戳派生
// YYYY-MM-DD / YYYYMM 键的出口收口于此：此前 ac-usage 聚合键（本地
// getter）与流水文件名（UTC 切片）各写一份、relay 房间日键本地且不
// 补零、两份 download-gate 月键一本地一 UTC——手写 getter 是口径
// 漂移的根因。无效输入抛 RangeError（toISOString 语义），调用方按
// 需前置校验。
//
// 展示时区键（cr-1751）：聚合桶的「日 / 小时」是给人看的墙钟切分，
// 不是存储口径——按统一时区（resolveTimezone 归一）派生，与存储键
//（UTC）分离。此前 ac-usage 日桶走 UTC 日、小时桶走进程本地小时：
// 同一个 byDayHour 键里两个时区（00:00~08:00 的负载画到前一天的行上）。
// 日与小时必须同 tz 派生，故两函数并列于此。
//
// 缺省时区（cr-1053）：墙上时钟语义面（定时触发/日期注入行/本地 ISO）
// 的统一基线 DEFAULT_TZ 与降级链 resolveTimezone——timer-core 函数缺省、
// timers-row 行基线、ac-datetime 注入行同源引用；此前三层各写一份
// （进程本地 / Asia/Shanghai 字面量 / 无缺省），部署环境一换即漂移。
// ============================================================

/** 全仓缺省时区（墙上时钟语义的统一基线；存储与键派生恒 UTC 不涉此） */
export const DEFAULT_TZ = 'Asia/Shanghai';

/** 时区解析：空/非法 → DEFAULT_TZ（墙上时钟语义的统一降级链终点） */
export function resolveTimezone(tz: string | undefined): string {
  const t = tz?.trim();
  if (!t) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: t });
    return t;
  } catch {
    return DEFAULT_TZ;
  }
}

function toDate(input: number | Date | string): Date {
  return input instanceof Date ? input : new Date(input);
}

/** UTC 日键（YYYY-MM-DD；输入 = 毫秒时间戳 / Date / ISO 串，缺省当下） */
export function utcDayKey(input: number | Date | string = new Date()): string {
  return toDate(input).toISOString().slice(0, 10);
}

/** UTC 月键（YYYYMM；配额月片等月粒度文件名，缺省当下） */
export function utcMonthKey(input: number | Date | string = new Date()): string {
  return toDate(input).toISOString().slice(0, 7).replace('-', '');
}

// 展示时区格式器按「种类 × tz」缓存：Intl.DateTimeFormat 构造是格式化的
// 数倍开销，流水回放 / 逐行记账若每行新建即百毫秒级（formatToParts 同理）。
const zonedFmts = new Map<string, Intl.DateTimeFormat>();

function zonedFmt(kind: 'day' | 'hour', tz: string): Intl.DateTimeFormat {
  const key = kind + '\u0000' + tz;
  let fmt = zonedFmts.get(key);
  if (fmt === undefined) {
    fmt = kind === 'day'
      ? new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
      : new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' });
    zonedFmts.set(key, fmt);
  }
  return fmt;
}

/** 展示时区日键（YYYY-MM-DD；tz 经 resolveTimezone 归一）——聚合桶日键用 */
export function zonedDayKey(input: number | Date | string, tz: string): string {
  const parts = zonedFmt('day', resolveTimezone(tz)).formatToParts(toDate(input));
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return get('year') + '-' + get('month') + '-' + get('day');
}

/** 展示时区小时（0-23；与 zonedDayKey 同 tz——日 × 小时桶两维必须同时区） */
export function zonedHour(input: number | Date | string, tz: string): number {
  return Number(zonedFmt('hour', resolveTimezone(tz)).format(toDate(input)));
}
