// ============================================================
// time.ts —— 通道时序标注（cr-1454）判定读面时间戳格式化
//
// 判定者需要「这条消息何时到达」作为时序基准（实测踩坑：把待机读成
// 故障、把「最近活跃」当成「用户指的那个会话」——都缺时间轴）。
//
// 时区单源 = settings〔timers〕.timezone（与 ac-datetime / timer 同词汇，
// cr-1053）；缺省 Asia/Shanghai。绝不用进程本地时区——宿主与壳的 TZ 环境
// 可能不同，账本字段（timestamp）已含偏移，文本标注必须同源。
// ============================================================
import { DEFAULT_TZ, resolveTimezone } from 'ac-core-utils';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const partsFmtCache = new Map<string, Intl.DateTimeFormat>();
const offsetFmtCache = new Map<string, Intl.DateTimeFormat>();

function partsFmt(tz: string): Intl.DateTimeFormat {
  let f = partsFmtCache.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    partsFmtCache.set(tz, f);
  }
  return f;
}

function offsetFmt(tz: string): Intl.DateTimeFormat {
  let f = offsetFmtCache.get(tz);
  if (f === undefined) {
    // longOffset → 'GMT+08:00'（UTC 时区给 'GMT'）
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' });
    offsetFmtCache.set(tz, f);
  }
  return f;
}

interface Zoned {
  y: number; mo: number; d: number;
  h: number; mi: number; s: number;
  weekday: string;
  offset: string;
}

function zoned(ms: number, tz: string): Zoned {
  const date = new Date(ms);
  const parts = partsFmt(tz).formatToParts(date);
  const get = (type: string): string => parts.find((x) => x.type === type)?.value ?? '0';
  const oh = Number(get('hour'));
  const offsetRaw = offsetFmt(tz).formatToParts(date).find((x) => x.type === 'timeZoneName')?.value ?? 'GMT';
  return {
    y: Number(get('year')),
    mo: Number(get('month')),
    d: Number(get('day')),
    // en-US 24h 可能给 '24'（midnight）——归一到 0
    h: oh === 24 ? 0 : oh,
    mi: Number(get('minute')),
    s: Number(get('second')),
    weekday: WEEKDAYS[new Date(Date.UTC(Number(get('year')), Number(get('month')) - 1, Number(get('day')))).getUTCDay()] ?? '',
    offset: offsetRaw === 'GMT' ? '+00:00' : offsetRaw.replace('GMT', ''),
  };
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * 绝对时刻标注：`2026-11-29 周日 16:40:23 +08:00`。
 * 带秒 + 带偏移——判定者要做的判断常常是「相隔几分钟」，秒级与偏移缺一不可。
 */
export function formatStamp(ms: number, tz: string = DEFAULT_TZ): string {
  const z = zoned(ms, resolveTimezone(tz));
  return z.y + '-' + pad2(z.mo) + '-' + pad2(z.d) + ' ' + z.weekday + ' '
    + pad2(z.h) + ':' + pad2(z.mi) + ':' + pad2(z.s) + ' ' + z.offset;
}

/** 只到分钟（pending 表用——表要紧凑，秒级噪声无益于「何时开始」） */
export function formatStampMinute(ms: number, tz: string = DEFAULT_TZ): string {
  const z = zoned(ms, resolveTimezone(tz));
  return z.y + '-' + pad2(z.mo) + '-' + pad2(z.d) + ' ' + z.weekday + ' '
    + pad2(z.h) + ':' + pad2(z.mi) + ' ' + z.offset;
}

/** 时长人读：`0.4 秒` / `37 秒` / `3 分 20 秒` / `2 小时 5 分` */
export function formatSpan(ms: number): string {
  const abs = Math.abs(ms);
  if (abs < 1000) return (Math.round(abs / 100) / 10).toFixed(1) + ' 秒';
  const sec = Math.round(abs / 1000);
  if (sec < 60) return sec + ' 秒';
  const min = Math.floor(sec / 60);
  const restSec = sec % 60;
  if (min < 60) return restSec === 0 ? min + ' 分' : min + ' 分 ' + restSec + ' 秒';
  const hr = Math.floor(min / 60);
  const restMin = min % 60;
  return restMin === 0 ? hr + ' 小时' : hr + ' 小时 ' + restMin + ' 分';
}

/** 距今多久（`3 分钟前` / `2 天 4 小时前` / `3 秒后`） */
export function formatAgo(ms: number): string {
  const delta = Date.now() - ms;
  const abs = Math.abs(delta);
  const day = 24 * 60 * 60 * 1000;
  if (abs < day) return formatSpan(delta) + '前';
  const days = Math.floor(abs / day);
  const rest = abs - days * day;
  const restHr = Math.floor(rest / (60 * 60 * 1000));
  return days + ' 天' + (restHr > 0 ? ' ' + restHr + ' 小时' : '') + '前';
}
