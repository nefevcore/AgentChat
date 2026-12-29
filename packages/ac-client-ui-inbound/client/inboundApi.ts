// ============================================================
// inboundApi.ts —— 入向通道数据面（rpc 契约面耦合：不 import 宿主内部）
//
// 读：inbound/channels（ac-inbound-row 行的运行态读面——适配器 / 缺省 / 每条通道
// 为何在跑或没起 / 解析诊断 / 判定职位 / 总开关；行缺席 = null，面板只剩编辑器）
//    + config/get 的 inbound.channels 原值（编辑对象——掩码键原样回传，写面
//    preserveMasked 换回现值，cr-2168）。写：config/set inbound.channels 整值——
//    领域对象清单与 llmProviders / searchProviders 同一条写路（config/changed 热重载）。
// ============================================================
import { callGuarded, defaultRpc, getGlobalConfig } from 'ac-client-ui-settings/client/api';
import type { ChannelState } from './channelModel.ts';

type Rpc = { call<T>(method: string, params?: Record<string, unknown>): Promise<T> };

export interface InboundChannelsView {
  /** 已注册适配器 id（内置 qqbot / webui / system + 插件提供）——适配器下拉选项源 */
  adapters: string[];
  /** 通道级行为参数缺省（表单 placeholder 单源） */
  defaults: Record<string, unknown>;
  channels: ChannelState[];
  /** 最近一次解析的诊断（退役键 / 非法 egress 跳过等——解析期被跳过的通道只在此可见） */
  diagnostics: string[];
  /** 生效判定职位（null = 不可用——全部通道拒启） */
  reception: { agentId: string; workspace?: string; timezone?: string } | null;
  enabled: boolean;
}

/** 运行态读面：行缺席 / 旧宿主 = null（调用方画「运行态不可用」，编辑照常） */
export async function fetchInboundChannels(rpc: Rpc = defaultRpc): Promise<InboundChannelsView | null> {
  try {
    return await rpc.call<InboundChannelsView>('inbound/channels');
  } catch {
    return null;
  }
}

/** 通道清单原值（config/get → inbound.channels；非数组 = 空） */
export async function fetchRawChannels(rpc: Rpc = defaultRpc): Promise<unknown[]> {
  const r = await getGlobalConfig(rpc);
  const inbound = (r.config as Record<string, unknown> | undefined)?.inbound;
  const list = inbound !== null && typeof inbound === 'object' ? (inbound as { channels?: unknown }).channels : undefined;
  return Array.isArray(list) ? list : [];
}

/** 整值写（config/set 单键点路径——兄弟键零触碰；warnings 经 callGuarded toast） */
export async function saveChannels(channels: unknown[], rpc: Rpc = defaultRpc): Promise<void> {
  await callGuarded('config/set', { key: 'inbound.channels', value: channels }, rpc);
}

/** Agent 名册（允许目标 / 派活目标的勾选源；失败 = 空清单退回文本输入） */
export async function fetchAgents(rpc: Rpc = defaultRpc): Promise<Array<{ id: string; name?: string }>> {
  try {
    const r = await rpc.call<{ agents?: unknown }>('agents/list');
    const list: unknown[] = Array.isArray(r.agents) ? r.agents : [];
    return list.flatMap((a) => {
      if (a === null || typeof a !== 'object') return [];
      const { id, name } = a as { id?: unknown; name?: unknown };
      return typeof id === 'string' ? [{ id, ...(typeof name === 'string' ? { name } : {}) }] : [];
    });
  } catch {
    return [];
  }
}
