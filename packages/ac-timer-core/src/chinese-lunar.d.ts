declare module 'chinese-lunar' {
  interface LunarDate {
    year: number;
    month: number;
    day: number;
    leap: boolean;
  }
  export function solarToLunar(date: Date): LunarDate;
  export function monthName(month: number, traditional?: boolean, leap?: boolean): string;
  export function dayName(day: number): string;
  export function traditionalYearName(year: number): string;
  export function animalName(year: number): string;
}
