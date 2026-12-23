// ============================================================
// anchor-map.ts —— per-agent×会话水位锚文件读写（cr-1972 2026-12-23）
//
// 私有状态文件 { <会话键>: <值> }（files/<agentId>/<域>/.anchors.json 一族）
// 的按键读 + 整文件 read-modify-write，六处注入行同构并源：ac-skill（目录
// 指纹 + 已通知指纹，cr-1249 / cr-1465）、ac-memory（注入水位，cr-1154）、
// ac-env-pulse（事件水位，cr-1182）、ac-datetime（小时桶键，cr-1863）、
// ac-shell-subagent 执行者目录指纹（cr-1968）与在飞票块指纹（cr-1970）。
// 文件路径归各消费方（目录约定不同），值的合法性与存量形态归一归 parse：
// 回 undefined = 该键无值（缺席 / 坏 JSON / 顶层非对象 / 值非法一律同口径，
// 调用方按「无锚」处理）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

/** 锚值解析器：合法 → 归一后的值（存量形态在此归一）；非法 → undefined */
export type AnchorParser<V> = (v: unknown) => V | undefined;

/** 非空字符串锚（目录指纹 / 小时桶键一类文本值的现成 parse） */
export function parseNonEmptyString(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** 现有键值表：缺席 / 坏 JSON / 顶层非普通对象 → 空（写入侧 = 覆盖重建） */
function readRawMap(file: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown;
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 锚读：会话键 → 锚值；无值 / 非法 → undefined */
export function readAnchorMap<V>(file: string, key: string, parse: AnchorParser<V>): V | undefined {
  return parse(readRawMap(file)[key]);
}

/**
 * 锚写：整文件 read-modify-write——只改本键（已有键原位、新键尾追），其余键
 * 经 parse 归一后原样保留（键序不动，存量文件零迁移）；tmp + rename 原子落盘，
 * 写失败 fail-soft（调用方下次重算幂等收敛）。单调不降一类守卫归调用方
 * （水位语义各异：ac-env-pulse 首写 0 落盘，ac-memory 0 = 无锚）。
 */
export function writeAnchorMap<V>(file: string, key: string, value: V, parse: AnchorParser<V>): void {
  const map = readRawMap(file);
  for (const k of Object.keys(map)) map[k] = parse(map[k]) ?? map[k];
  map[key] = value;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(map), 'utf-8');
    fs.renameSync(file + '.tmp', file);
  } catch { /* fail-soft：写失败 → 下次重算一次，幂等收敛 */ }
}
