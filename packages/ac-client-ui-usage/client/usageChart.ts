// ============================================================
// ac-client-ui-usage/client/usageChart.ts —— 图表共用纯函数
//（cr-1567 原生 SVG 重绘：数值约化 / 分类色板 / 坐标轴步长）
// ============================================================

/** 数值约化：K/M/B 三档（2 位有效数字——8.28B 比 8282.3M 可读；<1000 取整） */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '--';
  if (n >= 1_000_000_000) return (n / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '') + 'B';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.?0+$/, '') + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.?0+$/, '') + 'K';
  return String(Math.round(n));
}

/** 百分比文本（分母 ≤ 0 → 0.0%） */
export function formatPct(part: number, total: number, digits = 1): string {
  return (total > 0 ? (part / total) * 100 : 0).toFixed(digits) + '%';
}

/** 18 色分类板（cr-122：绿系全数移除——与页面汇总条 --ok 同屏撞绿系；
 *  分类色板语义 = Agent / 模型身份，与语义色无关，暗亮两档共用） */
const CLOUD_COLORS = [
  '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f59e0b', '#7c3aed',
  '#06b6d4', '#3b82f6', '#a855f7', '#ef4444', '#0ea5e9', '#0284c7',
  '#f97316', '#d946ef', '#22d3ee', '#fb7185', '#64748b', '#facc15',
];

/** 字符串 → 恒定颜色（哈希取模；Agent / 模型名共用同一调色板语义） */
export function paletteColor(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return CLOUD_COLORS[h % CLOUD_COLORS.length];
}

/** 坐标轴步长：≥ v 的 1/2/5 × 10^k 档，且不小于 1（4 等分刻度恒为整数，
 *  formatNumber 不出小数） */
export function niceStep(v: number): number {
  if (!(v > 1)) return 1;
  const base = 10 ** Math.floor(Math.log10(v));
  const f = v / base;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * base;
}
