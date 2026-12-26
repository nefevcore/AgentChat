// ============================================================
// judge-gate.ts —— 判定者门控 + 热切换 resync（cr-1438 立形于 inbound-face；
// cr-2015 alerts-face 同形复制；cr-2035 并源）
//
// 判定者是 inbound.reception 的一个职位（cr-1899）：契约里按它门控的工具 / 段
// 持有同一个 gate 对象；config/changed 时重算判定者集——变了就地改字段（契约
// 持有方立即可见）并让 host-face registry 重写契约 + 广播 invalidate，壳侧
// 重 discover；没变不重同步（config 写入频繁，判定者不常变）。
// 解析单源 = receptionAgentsOf（parseInboundConfig 纯解析器——与行侧同一口径，
// 块非法即空门控：工具不下发给任何人）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import { parseInboundConfig } from './config.ts';

/** 判定 Agent 全集（inbound.reception.agentId；配置缺席 / 非法 / 读失败 = 空集） */
export function receptionAgentsOf(ctx: Context): string[] {
  try {
    const cfgSvc = ctx.get('config', false) as { get<T>(k: string, f?: T): T | undefined } | undefined;
    const agentId = parseInboundConfig(cfgSvc?.get('inbound')).reception?.agentId;
    return agentId === undefined ? [] : [agentId];
  } catch { return []; }
}

/** 契约重同步面（HostFaceRegistry 的最小子集——贡献行只用到 resync） */
export type FaceRegistryLike = { resync?(): void };

/**
 * 建 gate 并订阅 config/changed：resolve 现算判定者集；与 gate.agents 集合不等
 * 即就地改写 + registry.resync。onChange 只在真变更后触发（调用方的日志钩子）。
 */
export function judgeGate(
  ctx: Context,
  registry: FaceRegistryLike,
  resolve: () => string[],
  onChange?: (next: string[]) => void,
): { agents: string[] } {
  const gate: { agents: string[] } = { agents: resolve() };
  ctx.on('config/changed', () => {
    const next = resolve();
    if (next.length === gate.agents.length && next.every((a) => gate.agents.includes(a))) return;
    // 共享 gate 对象被工具/段持有——就地改字段即生效，再让 registry 重写契约
    gate.agents = next;
    registry.resync?.();
    onChange?.(next);
  });
  return gate;
}
