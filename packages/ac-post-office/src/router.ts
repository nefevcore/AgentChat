// ============================================================
// router.ts —— 邮局投递路由（B1 三通道 + 扇出）
//
// 通道决策：可达（可达表命中）→ 直投 hint；不可达 → 发件箱滞留
//（at-least-once）。多播地址（group）→ 逐成员展开投递（扇出 = 邮局
// 执行面，群拓扑在数据根）。降级不改变语义只改变路径（D2）。
// ============================================================

import { isEventEnvelope, type AnyEnvelope } from 'ac-envelope-core';
import type { ConversationRegistry, ReachabilityTable } from './registry.ts';

/** 投递目标端点 id（编排面按需拉起的寻址面——agent 端点） */
export type RouteTarget = string;

/** 单端点投递指令（IO 半边——transport 执行） */
export type DeliveryInstruction =
  | { channel: 'direct'; to: string; transportHint: string; envelope: AnyEnvelope; hop: number }
  | { channel: 'outbox'; to: string; envelope: AnyEnvelope; reason: 'unreachable' | 'no-hint' };

/** 扇出解析面（多播地址表——群拓扑在数据根，邮局只持执行期快照） */
export interface MulticastTable {
  /** group 地址 → 成员端点清单（宿主从数据根拓扑读出后注入） */
  membersOf(address: string): string[] | undefined;
}

/**
 * 投递路由（纯决策——不碰 IO）：
 *   · uuid 登记校验先行（冲突 fail-loud——防身份冒用）
 *   · 多播地址展开（跳过发送方自身——回声不投）
 *   · 可达 → direct（hop+1 经中继）；不可达 → outbox 滞留
 * 事件信封（cr-1520 B3）：无 sender 面——登记走 registerEvent（pair 键形反演 /
 *    其余 defer），无多播展开（事件目标恒是单个 Agent 端点），通道决策同话语。
 */
export function routeEnvelope(
  envelope: AnyEnvelope,
  deps: { registry: ConversationRegistry; reach: ReachabilityTable; multicast?: MulticastTable },
): DeliveryInstruction[] {
  if (isEventEnvelope(envelope)) {
    deps.registry.registerEvent(envelope.uuid);
    const hop = (envelope.hop ?? 0) + 1;
    const hint = deps.reach.hintFor(envelope.to);
    if (hint === undefined) return [{ channel: 'outbox', to: envelope.to, envelope, reason: 'no-hint' }];
    return [{ channel: 'direct', to: envelope.to, transportHint: hint, envelope: { ...envelope, hop }, hop }];
  }
  // uuid 登记校验（cr-1213 键形权威制）：sender 须在名册内（1v1 键名册 =
  // 键两端；群流键名册 = 群行 authoritative 注入）；infra 端点（host/@ 群地址）
  // 豁免——机制信投递语义，非会话发言。多播（to = 组地址）时成员表本身是
  // 宿主注入的权威拓扑——setRoster 覆盖（多发送方共享组 uuid，任一成员可
  // 发言）；首见建立按键形反演（键即权威）。
  const members = deps.multicast?.membersOf(envelope.to);
  if (members !== undefined) {
    deps.registry.setRoster(envelope.uuid, [envelope.sender, ...members]);
  }
  const reg = deps.registry.register(envelope.uuid, envelope.sender, envelope.to);
  if (reg.kind === 'conflict') {
    throw new Error(
      'uuid 登记冲突：' + envelope.uuid
      + ' 已登记 [' + reg.registered.participants.join(',') + ']'
      + ' 来信 sender [' + reg.incoming.join(',') + ']——fail-loud（防身份冒用）',
    );
  }
  const targets = members !== undefined
    ? members.filter((m) => m !== envelope.sender)
    : [envelope.to];
  const hop = (envelope.hop ?? 0) + 1; // 经一次邮局中继 +1
  return targets.map((to): DeliveryInstruction => {
    const hint = deps.reach.hintFor(to);
    if (hint === undefined) {
      return { channel: 'outbox', to, envelope, reason: 'no-hint' };
    }
    return { channel: 'direct', to, transportHint: hint, envelope: { ...envelope, hop }, hop };
  });
}
