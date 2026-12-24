// ============================================================
// stable-json.ts —— 稳定序列化（键排序）：内容指纹 / 相等比较用——外部
// 写入改变键序不构成内容变化。cr-1995 并源：timers-row 乐观并发快照比较
// 与 preset-origin config 指纹两处共用一份（此前 preset-origin 用裸
// JSON.stringify——写面内存形态与读面投影形态键序不同即判不等）。
// 数组保序：顺序本身是内容的集合由调用方先排序（preset-origin 的 rows 清单）。
// ============================================================

/** 稳定序列化：对象键递归排序；数组保序；标量走 JSON.stringify */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return String(JSON.stringify(value));
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(obj)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k]))
      .join(',') +
    '}'
  );
}
