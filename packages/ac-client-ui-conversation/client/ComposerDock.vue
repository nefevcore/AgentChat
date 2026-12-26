<!-- ComposerDock.vue —— composer 上方 dock 列席位宿主（DSH input dock 姿势）
  dock 卡全部为域行贡献（决策 10 / 审批 20 / 排队 30 / 任务 40 / 目标 50，
  按 order 升序排布；本组件不预设列内容）。席位 conversation:dock-widget（第一段
  = 宿主件域）list 席，本组件为纯席位宿主（owner props 透传
  agentId/conversationId）。零包裹纪律：无容器 div，
  dock 卡纵向节奏（6px 底距）由各卡自带。 -->
<script setup lang="ts">
import { SlotOutlet } from 'ac-client-ui-renderer/client/api';

const props = defineProps<{
  /** 桶归属 Agent（直答 = 激活 Agent；独立会话 = 会话登记 Agent） */
  agentId: string | null | undefined;
  /** 会话桶键（直答 = pairKey(viewer, agent)；独立会话 = sid） */
  conversationId: string | null | undefined;
}>();
</script>

<template>
  <SlotOutlet name="conversation:dock-widget" :data="{ agentId: props.agentId, conversationId: props.conversationId }" />
</template>
