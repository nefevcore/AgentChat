// ============================================================
// ac-client-ui-schedule/tests/lunar.test.ts —— 黄历标签纯函数：
// 农历锚点（春节 / 闰月 / 除夕 / 节日 / 干支生肖 / 越界）+ 节气公式（2026 年
// 24 节气对紫金山天文台发布逐条核对 + 例外年）
// ============================================================
import { describe, it, expect } from 'vitest';
import { almanacOf, solarTermsOfYear } from '../client/lunar.ts';

describe('almanacOf · 农历', () => {
  it('春节锚点（四年）：正月初一，标签 = 春节（节日优先）', () => {
    for (const [y, m, d] of [[2025, 1, 29], [2026, 2, 17], [2027, 2, 6], [2024, 2, 10]]) {
      expect(almanacOf(y, m, d)).toMatchObject({ lunar: '正月初一', kind: 'festival', label: '春节', festival: '春节' });
    }
  });

  it('农历日名 / 初一显示月名（全称恒带月名）', () => {
    expect(almanacOf(2026, 12, 28)).toMatchObject({ lunar: '十一月二十', kind: 'day', label: '二十' });
    expect(almanacOf(2026, 12, 29)).toMatchObject({ lunar: '十一月廿一', kind: 'day', label: '廿一' });
    expect(almanacOf(2026, 12, 9)).toMatchObject({ lunar: '十一月初一', kind: 'month', label: '十一月' });
  });

  it('闰月带「闰」；闰月不过节', () => {
    expect(almanacOf(2025, 7, 25)).toMatchObject({ lunar: '闰六月初一', label: '闰六月' });
    expect(almanacOf(2028, 6, 25)?.lunar).toBe('闰五月初三');
    // 2025 闰六月初五不是端午（端午在正六月）
    expect(almanacOf(2025, 7, 29)?.festival).toBeUndefined();
    expect(almanacOf(2025, 5, 31)).toMatchObject({ festival: '端午节' });
  });

  it('除夕 = 次日正月初一（腊月廿九 / 三十都可能，不写死日号）', () => {
    expect(almanacOf(2025, 1, 28)).toMatchObject({ festival: '除夕', lunar: '腊月廿九' });
    expect(almanacOf(2024, 2, 9)).toMatchObject({ festival: '除夕', lunar: '腊月三十' });
    expect(almanacOf(2025, 1, 27)?.festival).toBeUndefined();
  });

  it('农历节日：腊八 / 元宵 / 端午 / 中秋', () => {
    expect(almanacOf(2026, 1, 26)).toMatchObject({ festival: '腊八节', lunar: '腊月初八', label: '腊八节' });
    expect(almanacOf(2026, 3, 3)?.festival).toBe('元宵节');
    expect(almanacOf(2026, 6, 19)?.festival).toBe('端午节');
    expect(almanacOf(2026, 9, 25)?.festival).toBe('中秋节');
  });

  it('干支 + 生肖', () => {
    expect(almanacOf(2026, 12, 29)?.yearName).toBe('丙午年（马）');
    expect(almanacOf(2025, 6, 1)?.yearName).toBe('乙巳年（蛇）');
  });

  it('越界年份 → null', () => {
    expect(almanacOf(1900, 1, 1)).toBeNull();
    expect(almanacOf(2101, 1, 1)).toBeNull();
  });
});

describe('almanacOf · 阳历 / 星期节日', () => {
  it('固定阳历节日', () => {
    expect(almanacOf(2026, 1, 1)).toMatchObject({ festival: '元旦', label: '元旦', kind: 'festival' });
    expect(almanacOf(2026, 10, 1)?.festival).toBe('国庆节');
    expect(almanacOf(2026, 5, 1)?.festival).toBe('劳动节');
  });

  it('母亲节（5 月第二个星期日）/ 父亲节（6 月第三个星期日）；节日与节气同日 → 节日优先、节气仍带', () => {
    expect(almanacOf(2026, 5, 10)?.festival).toBe('母亲节');
    expect(almanacOf(2026, 5, 3)?.festival).toBeUndefined();
    expect(almanacOf(2026, 6, 21)).toMatchObject({ festival: '父亲节', term: '夏至', label: '父亲节', kind: 'festival' });
  });
});

describe('节气 · 寿星公式', () => {
  it('2026 年 24 节气与紫金山天文台发布逐条一致', () => {
    const expected = [[1, 5], [1, 20], [2, 4], [2, 18], [3, 5], [3, 20], [4, 5], [4, 20], [5, 5], [5, 21], [6, 5], [6, 21], [7, 7], [7, 23], [8, 7], [8, 23], [9, 7], [9, 23], [10, 8], [10, 23], [11, 7], [11, 22], [12, 7], [12, 22]];
    const terms = solarTermsOfYear(2026);
    expect(terms?.map((t) => [t.month, t.day])).toEqual(expected);
    expect(terms?.map((t) => t.name)).toEqual(['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至']);
  });

  it('格标签：无节气的日不带；节气日标签 = 节气名', () => {
    expect(almanacOf(2026, 12, 21)?.term).toBeUndefined();
    expect(almanacOf(2026, 12, 22)).toMatchObject({ term: '冬至', label: '冬至', kind: 'term' });
  });

  it('例外年修正', () => {
    expect(solarTermsOfYear(2019)?.[0]).toMatchObject({ name: '小寒', day: 5 });
    expect(solarTermsOfYear(2021)?.[23]).toMatchObject({ name: '冬至', day: 21 });
    expect(solarTermsOfYear(2002)?.[14]).toMatchObject({ name: '立秋', day: 8 });
    expect(solarTermsOfYear(2008)?.[9]).toMatchObject({ name: '小满', day: 21 });
  });

  it('2001–2099 之外 → null', () => {
    expect(solarTermsOfYear(2000)).toBeNull();
    expect(solarTermsOfYear(2100)).toBeNull();
  });
});
