// ============================================================
// client/useGoalTracking.ts —— 会话级目标追踪状态（goal；M28 P1 自
// conversation 随域迁入 ui-goal；rpc 契约面参数化）
//
// DSH 投影姿势的 Port B 形态：本 composable 不持领域 store——活值经
// goal/get RPC 拉取，刷新时机全事件化：
//   · 会话上下文切换（agentId/conversationId watch，immediate）
//   · tool/result 帧（cr-976 B 案投影帧；name=goal 且会话命中本桶）
//   · run/settled 帧（同桶收束兜底——durable 落盘驱动，后台过滤抑制的
//     帧之后仍能对齐）
// 服务未装载（ac-goal 行摘除）→ fetch 返回 null → 状态收敛为
// undefined，dock 静默隐藏。
// ============================================================

import { ref, watch, onUnmounted, type Ref } from 'vue';
import { clientRuntime, type RpcClientFace } from 'ac-client-runtime';
import { fetchGoal } from './goalApi.ts';
import type { TaskGoal } from './goalCard.ts';

export interface GoalTracking {
  /** 当前未完成目标（undefined = 面不可用；null = 无目标——两者都不渲染） */
  goal: Ref<TaskGoal | null | undefined>;
  /** 手动刷新（会话切换/帧触发之外的对账口；dock 直编落定后调） */
  refresh: () => Promise<void>;
  /** rpc 契约面（与拉取同源——dock 卡写操作透传，测试可注入桩） */
  rpc: RpcClientFace | null;
}

export function useGoalTracking(
  agentId: Ref<string | null | undefined>,
  conversationId: Ref<string | null | undefined>,
  /** rpc 契约面（缺省取 clientRuntime 单例——app 内恒在场；测试可注入桩） */
  rpc: RpcClientFace | null = clientRuntime()?.rpc ?? null,
): GoalTracking {
  const goal = ref<TaskGoal | null | undefined>(undefined);

  async function refresh(): Promise<void> {
    const a = agentId.value;
    const c = conversationId.value;
    if (!a || !c || !rpc) {
      goal.value = undefined;
      return;
    }
    const g = await fetchGoal(a, c, rpc);
    // 拉取期间会话已切换 → 丢弃过期结果（防串台）
    if (agentId.value !== a || conversationId.value !== c) return;
    goal.value = g === null ? undefined : (g.current ?? null);
  }

  watch([agentId, conversationId], () => void refresh(), { immediate: true });

  const off = rpc?.onEvent((type, args) => {
    const c = conversationId.value;
    if (!c) return;
    if (type === 'tool/result') {
      const [p] = args as Array<{ name?: string; conversationId?: string } | undefined>;
      if (p?.name === 'goal' && p.conversationId === c) {
        void refresh();
      }
      return;
    }
    if (type === 'run/settled') {
      const [p] = args as Array<{ conversationId?: string } | undefined>;
      if (p?.conversationId === c) void refresh();
    }
  }) ?? (() => undefined);
  // 全量对账位（cr-1996：宿主换代 / 页内人工刷新——同 rpc.reconcile 广播）
  const offEpoch = rpc?.onEpoch?.(() => { void refresh(); }) ?? (() => undefined);
  onUnmounted(() => { off(); offEpoch(); });

  return { goal, refresh, rpc: rpc ?? null };
}
