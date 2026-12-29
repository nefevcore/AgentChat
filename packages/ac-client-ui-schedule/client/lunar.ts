// ============================================================
// client/lunar.ts —— 日历格黄历标签（农历 / 节日 / 节气；纯函数，零 vue 依赖）
//
// 农历转换复用 chinese-lunar（ac-timer-core 节假日判定同一依赖；1900–2100 年表）。
// 两条库事实：① solarToLunar 的日差 = ceil(毫秒差 / 日)——入参须是本地零点的
// Date，带时刻即多算一天（2025-01-29 正月初一 → 初二），本模块一律 new Date(y, m, d)
// 锚零点再喂；② CJS 单对象导出——Node ESM 下命名空间没有命名导出（import * as
// 拿到的是 { default }），只能 default 导入。越界年份返回 null（格内不画黄历）。
// 节气 = 寿星通用公式 [Y×0.2422 + C] − L（21 世纪 C 值表；小寒 / 大寒 / 立春 / 雨水
// 的 L 取 [(Y−1)/4]，其余 [Y/4]）+ 已知例外年 ±1 修正；2026 年 24 节气与紫金山
// 天文台发布逐条一致（tests/lunar.test.ts 锁定）。只覆盖 2001–2099。
// ============================================================
import lunar from 'chinese-lunar';

export type AlmanacKind = 'festival' | 'term' | 'month' | 'day';

export interface DayAlmanac {
  /** 格内短标签：节日 > 节气 > 初一（月名）> 农历日名 */
  label: string;
  kind: AlmanacKind;
  /** 农历全称 = 月名 + 日名（如「腊月廿九」「十一月初一」；闰月带「闰」） */
  lunar: string;
  festival?: string;
  term?: string;
  /** 干支年 + 生肖（日视图副标题） */
  yearName: string;
}

/** 阳历固定节日（M-D → 名；索引可能未命中 → 值类型含 undefined） */
const SOLAR_FESTIVALS: Record<string, string | undefined> = {
  '1-1': '元旦', '2-14': '情人节', '3-8': '妇女节', '3-12': '植树节', '4-1': '愚人节',
  '5-1': '劳动节', '5-4': '青年节', '6-1': '儿童节', '7-1': '建党节', '8-1': '建军节',
  '9-10': '教师节', '10-1': '国庆节', '12-24': '平安夜', '12-25': '圣诞节',
};
/** 农历固定节日（M-D → 名；闰月不过节） */
const LUNAR_FESTIVALS: Record<string, string | undefined> = {
  '1-1': '春节', '1-15': '元宵节', '2-2': '龙抬头', '5-5': '端午节', '7-7': '七夕',
  '7-15': '中元节', '8-15': '中秋节', '9-9': '重阳节', '12-8': '腊八节',
};
/** 按星期定的节日：[月, 第几个, 星期（0 = 日）, 名] */
const WEEKDAY_FESTIVALS: ReadonlyArray<readonly [number, number, number, string]> = [
  [5, 2, 0, '母亲节'], [6, 3, 0, '父亲节'], [11, 4, 4, '感恩节'],
];

/** 二十四节气（公历年内序：1 月小寒 / 大寒 … 12 月大雪 / 冬至） */
const TERM_NAMES = ['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'] as const;
/** 21 世纪 C 值（与 TERM_NAMES 同序；寿星通用公式） */
const TERM_C = [5.4055, 20.12, 3.87, 18.73, 5.63, 20.646, 4.81, 20.1, 5.52, 21.04, 5.678, 21.37, 7.108, 22.83, 7.5, 23.13, 7.646, 23.042, 8.318, 23.438, 7.438, 22.36, 7.18, 21.94] as const;
/** 公式例外年（「节气序号:年」→ 修正天数；均按天文台发布日期核对） */
const TERM_DELTA: Record<string, number> = {
  '0:2019': -1, // 小寒 1/5
  '1:2082': 1, // 大寒
  '3:2026': -1, // 雨水 2/18
  '5:2084': 1, // 春分
  '9:2008': 1, // 小满 5/21
  '14:2002': 1, // 立秋 8/8
  '19:2089': 1, // 霜降
  '20:2089': 1, // 立冬
  '23:2021': -1, // 冬至 12/21
};

export interface SolarTerm {
  month: number;
  day: number;
  name: string;
}

/** 某年二十四节气（公历日期）；2001–2099 之外返回 null */
export function solarTermsOfYear(year: number): SolarTerm[] | null {
  if (year < 2001 || year > 2099) return null;
  const y = year % 100;
  return TERM_NAMES.map((name, i) => ({
    name,
    month: Math.floor(i / 2) + 1,
    day: Math.floor(y * 0.2422 + TERM_C[i]) - Math.floor((i < 4 ? y - 1 : y) / 4) + (TERM_DELTA[i + ':' + year] ?? 0),
  }));
}

function weekdayFestival(month: number, day: number, weekday: number): string | undefined {
  return WEEKDAY_FESTIVALS.find(([m, nth, wd]) => m === month && wd === weekday && Math.ceil(day / 7) === nth)?.[3];
}

/** 零点锚的农历（库的日差按 ceil 计，带时刻会多算一天）；越界 / 查无 = false */
function lunarAt(year: number, month: number, day: number) {
  try {
    return lunar.solarToLunar(new Date(year, month - 1, day));
  } catch {
    return false as const;
  }
}

/** 除夕 = 次日为正月初一（腊月可能廿九也可能三十，不写死日号） */
function isNewYearEve(year: number, month: number, day: number): boolean {
  const next = lunarAt(year, month, day + 1);
  return !!next && next.month === 1 && next.day === 1 && !next.leap;
}

/** 某公历日的黄历：格内短标签 + 农历全称 + 节日 / 节气 + 干支生肖 */
export function almanacOf(year: number, month: number, day: number): DayAlmanac | null {
  const l = lunarAt(year, month, day);
  if (!l) return null;
  const monthText = lunar.monthName(l.month, true, l.leap);
  const dayText = lunar.dayName(l.day);
  const festival =
    (l.leap ? undefined : LUNAR_FESTIVALS[l.month + '-' + l.day]) ??
    SOLAR_FESTIVALS[month + '-' + day] ??
    weekdayFestival(month, day, new Date(year, month - 1, day).getDay()) ??
    (isNewYearEve(year, month, day) ? '除夕' : undefined);
  const term = solarTermsOfYear(year)?.find((t) => t.month === month && t.day === day)?.name;
  const kind: AlmanacKind = festival !== undefined ? 'festival' : term !== undefined ? 'term' : l.day === 1 ? 'month' : 'day';
  // 格内短标签：初一显示月名（十一月 / 腊月）比「初一」信息量大；全称恒带月名
  return {
    label: festival ?? term ?? (l.day === 1 ? monthText : dayText),
    kind,
    lunar: monthText + dayText,
    ...(festival !== undefined ? { festival } : {}),
    ...(term !== undefined ? { term } : {}),
    yearName: lunar.traditionalYearName(l.year) + '（' + lunar.animalName(l.year) + '）',
  };
}
