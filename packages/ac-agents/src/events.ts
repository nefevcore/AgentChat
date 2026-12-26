// ============================================================
// ac-agents/src/events.ts —— Agent 域事件目录（声明合并，零运行时）
//
// 谁 emit 谁声明：agents/* 事件由本包 AgentsService 的数据驱动写口
// （reassign/remove）emit：管理面写后（saveAgent → reassign）发
// agents/updated，UI 据此刷新档案。
// ============================================================
import type {} from '@agentchat/cordis';
import type { AgentConfig } from './service.ts';

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * Agent 档案变更通知。
     * reassign（管理面写/预设热更）→ change='updated'；
     * remove（数据驱动撤注册）→ change='removed'（config 为被撤档案）。
     * UI/审计/缓存订阅方据此刷新；register（插件行首注册）不发——
     * 初始清单走 agents/list 拉取。
     * @mode emit
     * @scope host
     */
    'agents/updated'(config: AgentConfig, change: 'updated' | 'removed'): void;
  }
}
