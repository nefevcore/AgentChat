// ============================================================
// registry.ts —— 会话登记面（cr-1213：键形权威制）+ 在场可达表
//
// 名册按 uuid 键形分派（登记集优先）：
//   1. 群成员流键（gid~member）——群行 authoritative 注入（boot/join
//      重放 setRoster，无条件覆盖支持名册演化）；
//   2. 1v1 对键（a~b）——键形反演名册 = 两端点（键即权威，首封无毒化）；
//   3. UUIDv7 形等其余键形——首见 [sender, to]（对话两端，A3 语义）。
// 来信校验 = sender 名册成员判定，集外 fail-loud（防身份冒用——cr-641/1046/
// 1177 三连点修的根除语义：任何一封信都无法毒化会话键登记）。机制域
// sender（host / event / @群地址）豁免面随 cr-1520 退役：机制信走事件信封
//（registerEvent，无 sender 面），host 不再发信（receipt 删除）。to 退出
// 校验面：投递目标由路由可达性裁决。
// 在场可达表：endpointId → transportHint（guardian adopt 时登记——
// 壳 boot.ready 携带 hint，宿主标记可达）。
// ============================================================

import { participantsOfKey } from 'ac-core-utils';

/** 会话登记条目（uuid → participants） */
export interface ConversationEntry {
  uuid: string;
  participants: string[];
  firstSeenAt: string;
}

export type RegisterResult =
  | { kind: 'registered'; entry: ConversationEntry }
  | { kind: 'consistent' }
  | { kind: 'conflict'; registered: ConversationEntry; incoming: string[] };

/** uuid 登记表（内存——邮局会话期状态；持久化随 M5+ 按需）。键形键
 * （1v1/自会话）重启后丢失无需恢复——首封再来信按键形反演重建，结果
 * 与重启前恒一致（键即权威）；群流键由群行 boot 重放重建。 */
export class ConversationRegistry {
  private readonly byUuid = new Map<string, ConversationEntry>();

  /** authoritative 名册注入（群行 boot/join 重放）：无条件覆盖——名册
   *  演化（join/leave）不以 conflict 拦截，且可矫正 boot 窗口内键形反演
   *  的临时误登（群流键与 1v1 键词法同形，键面不可分辨）。 */
  setRoster(uuid: string, participants: string[]): void {
    if (uuid.length === 0) throw new Error('uuid 不得为空');
    const norm = [...new Set(participants)].sort();
    const existing = this.byUuid.get(uuid);
    if (existing !== undefined) existing.participants = norm;
    else this.byUuid.set(uuid, { uuid, participants: norm, firstSeenAt: new Date().toISOString() });
  }

  /**
   * 来信登记/校验（R-1 语义面——按 uuid 键形分派）：
   *   · 对键形（a~b）/裸身份键 → 键反演建立（键即权威，首封无毒化）；
   *   · UUIDv7 形等其他键形 → 首见 [sender, to]（对话两端——uuid 为发送方
   *     签发的会话身份键，A3「双方互发首条」语义下两端即名册）；
   *   · hit → sender 名册成员判定，集外 fail-loud（防身份冒用）。
   * 机制信（事件信封）不走本面——见 registerEvent。
   */
  register(uuid: string, sender: string, to?: string): RegisterResult {
    if (uuid.length === 0) throw new Error('uuid 不得为空');
    const existing = this.byUuid.get(uuid);
    if (existing === undefined) {
      const roster = participantsOfKey(uuid)
        ?? (to !== undefined && to !== '' ? [sender, to] : [sender]);
      const entry: ConversationEntry = { uuid, participants: [...new Set(roster)].sort(), firstSeenAt: new Date().toISOString() };
      this.byUuid.set(uuid, entry);
      return { kind: 'registered', entry };
    }
    return existing.participants.includes(sender)
      ? { kind: 'consistent' }
      : { kind: 'conflict', registered: existing, incoming: [sender] };
  }

  /**
   * 事件信封登记（cr-1520 B3）：事件没有 sender——不走名册成员校验面。
   * 已登记恒 consistent；未登记时 pair 键形按键反演建名册（键即权威，与
   * register 的首封反演同结果），其余键形（uuid / 裸 id）**defer 不建**——
   * 事件不是会话发言，不定义会话成员，条目留给首见话语信建立（inbound
   * 判定会话常先于任何话语信到达：单方 [to] 名册会把头钉成 self，R9）。
   */
  registerEvent(uuid: string): RegisterResult {
    if (uuid.length === 0) throw new Error('uuid 不得为空');
    if (this.byUuid.has(uuid)) return { kind: 'consistent' };
    const roster = participantsOfKey(uuid);
    if (roster === undefined) return { kind: 'consistent' };
    const entry: ConversationEntry = { uuid, participants: [...new Set(roster)].sort(), firstSeenAt: new Date().toISOString() };
    this.byUuid.set(uuid, entry);
    return { kind: 'registered', entry };
  }

  lookup(uuid: string): ConversationEntry | undefined {
    return this.byUuid.get(uuid);
  }
}

/** 端点可达表（在场轴——guardian adopt 登记，心跳维持，崩溃摘除） */
export class ReachabilityTable {
  private readonly endpoints = new Map<string, { transportHint: string; since: string }>();

  markReachable(endpointId: string, transportHint: string): void {
    this.endpoints.set(endpointId, { transportHint, since: new Date().toISOString() });
  }

  markGone(endpointId: string): void {
    this.endpoints.delete(endpointId);
  }

  /** 可达提示（投递路由用）；不可达 = undefined → 发件箱滞留 */
  hintFor(endpointId: string): string | undefined {
    return this.endpoints.get(endpointId)?.transportHint;
  }

}
