// ============================================================
// global-config.ts —— 全局配置声明（cr-1984）
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 → 构建期
// ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json → 宿主 config/schema
// RPC → 设置面板泛化渲染。本模块的组落「内部告警」节（节声明随组同居，cr-1757）。
// 纪律：只做 type 导入与引实现侧常量（gen 链直接 import——被引模块须纯数据 / 纯库）；
// 缺省值即实现兜底常量本体。键位 settings.alerts.*（可写域 settings 已注册）。
// ============================================================
import type { GlobalConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { ALERT_KINDS, ALERTS_SETTINGS_UNIT, DEFAULT_COOLDOWNS_MS, DEFAULT_MAX_PER_HOUR, DEFAULT_NOTIFY_VIA, DEFAULT_ROUTES } from './config.ts';

/** 面板落点节：内部告警——额度 / 鉴权 / 异常中止 / 壳崩溃的告警枢轴 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'alerts', label: '内部告警', order: 23, description: '系统内部告警（额度耗尽 / 凭据失效 / 限流 / run 异常中止 / Agent 壳崩溃）的记账与通知：默认零 LLM 广播给所有会话；配置判定 Agent 后异常类告警投判定会话诊断。' },
];

const KIND_LABELS = ALERT_KINDS.join(' / ');

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'alerts',
    label: '内部告警',
    section: 'alerts',
    order: 30, // 通用区 devMode（10）之后、域组缺省位（100）之前
    fields: [
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.enabled',
        label: '启用告警枢轴',
        type: 'boolean',
        default: true,
        description: '总开关：关闭后不记账、不通知、不投判定（行仍在场）。告警源 = run 收束 error（LLM HTTP 文案分类：额度 / 鉴权 / 限流 / 其余异常中止）+ 宿主监护事件（心跳判死 / 崩溃退出 / 熔断）。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.judgeAgentId',
        label: '判定 Agent',
        type: 'string',
        description: '接收告警判定信的 Agent id。缺省 = 入向通道判定者（inbound.reception.agentId）；两者都缺席 = 全部告警仅记账 + 广播。判定会话是该 Agent 上的独立会话（无人身份：判定 run 不能提问、审批 fail-closed）。判定 Agent 不存在时同样降级为仅记账。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.routes',
        label: '路由表',
        type: 'json',
        default: DEFAULT_ROUTES,
        description: 'JSON 对象：按告警类选路由——' + KIND_LABELS + ' → "judge"（投判定会话起 run）或 "notify-only"（只记账 + 零 LLM 广播）。缺省额度 / 鉴权 / 限流仅记账（provider 挂了判定 run 同样会挂，运营者自担回环风险可显式开 judge），异常中止 / 壳崩溃投判定。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.cooldowns',
        label: '冷却阶梯（毫秒）',
        type: 'json',
        default: DEFAULT_COOLDOWNS_MS,
        description: 'JSON 数组，升序正整数：同一 (告警类, 主体) 的复现在冷却窗内只累计次数不通知；冷却过期后复现才再次通知并进位到下一档（末位封顶）。缺省 ' + DEFAULT_COOLDOWNS_MS.map((ms) => (ms / 60_000) + ' 分钟').join(' / ') + '。健康信号（同 provider / 同 Agent 的 run 完成、壳重新拉起）复位到首档。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.maxPerHour',
        label: '每小时判定信上限',
        type: 'number',
        default: DEFAULT_MAX_PER_HOUR,
        min: 1,
        description: '全局闸：一小时内投出的判定信超过此数后，后续告警降为仅记账（防告警风暴把额度烧在判定上）。判定 run 自身撞额度 / 鉴权错误时该告警也降为仅记账，直至健康复位。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.notifyVia',
        label: '通知面',
        type: 'json',
        default: DEFAULT_NOTIFY_VIA,
        description: 'JSON 字符串数组：零 LLM 通知落到哪些面——"system-events"（[系统状态] 注入到各 Agent 下一次 run）、"frame"（alert/raised 前端帧，前端本期不消费）。缺省两者都开。',
      },
    ],
  },
];
