// ============================================================
// global-config.ts —— 全局配置声明（settings.alerts 键元数据单源）
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 → 构建期
// ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json → 宿主 config/schema
// RPC → 设置面板泛化渲染。本模块的组落「内部告警」节（节声明随组同居）。
// 纪律：只做 type 导入与引实现侧常量（gen 链直接 import——被引模块须纯数据 / 纯库）；
// 缺省值即实现兜底常量本体。键位 settings.alerts.*（可写域 settings 已注册）。
// ============================================================
import type { GlobalConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import {
  ALERT_KINDS, ALERTS_SETTINGS_UNIT, DEFAULT_COOLDOWNS_MS, DEFAULT_MAX_PER_HOUR,
  DEFAULT_PROVIDER_OVERRIDES, DEFAULT_ROUTES, DEFAULT_RULES,
} from './config.ts';

/** 面板落点节：内部告警——分级 / 聚合 / 四出口的告警枢轴 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'alerts', label: '内部告警', order: 23, description: '系统内部告警（额度耗尽 / 凭据失效 / 限流 / run 异常中止 / Agent 壳崩溃 / 定时面断档〔timer-health 旁路源〕）的分级、聚合与路由：upstream 上游瞬时按 provider+错误签名 30min 聚合成一卷，默认只记账（silent），累计到阈值才发一封聚合摘要进判定会话；account / platform 走告知运营者或升级；timer-health 只入账（与账号共用账本与统计）。judge 出口的告警经入向通道（inbound.channels 里 adapter 为 system 的通道）进入判定会话，由判定者分派会话处理。统计投影写 meta/alerts-stats.json，WebUI 进程监控页只读展示。' },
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
        description: '总开关：关闭后不记账、不投判定（行仍在场）。告警源 = run 收束 error（LLM HTTP 文案分类 + 网络瞬时码 / 超时 / 流中止签名）+ 宿主监护事件（心跳判死 / 崩溃退出 / 熔断）。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.routes',
        label: '路由覆盖（按告警类）',
        type: 'json',
        default: DEFAULT_ROUTES,
        description: 'JSON 对象，按告警类显式覆盖出口（' + KIND_LABELS + ' → "silent" 仅记账 / "judge-digest" 聚合摘要进判定 / "operator" 告知运营者 / "escalate" 升级需人介入；旧值 "judge"→judge-digest、"notify-only"→silent）。缺省为空 = 按 origin/sig 规则裁断：upstream 瞬时默认 silent（阈值 digest 3 次 / escalate 10 次）；account 额度/凭据 → operator；platform 壳崩溃/未知错误 → judge-digest、熔断 → escalate；timer-health → silent 只入账。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.rules',
        label: '聚合 / 阈值 / 窗口规则',
        type: 'json',
        default: DEFAULT_RULES,
        description: 'JSON 对象：upstreamWindowMs（upstream 聚合窗与安静窗，缺省 1800000 = 30min）、digestThreshold（累计几次发聚合摘要，缺省 3）、escalateThreshold（累计几次升级，缺省 10）、platformQuietMs（平台/账号安静窗自动闭卷，缺省 600000 = 10min）、reopenWindowMs（闭卷后同键复现续同 alertId 的窗，缺省 1800000 = 30min）。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.providerOverrides',
        label: 'provider 覆盖',
        type: 'json',
        default: DEFAULT_PROVIDER_OVERRIDES,
        description: 'JSON 对象：按 provider id 覆盖规则。silentTransient=true → 该 provider 的上游瞬时全程 silent（只记账计数，不叫判定、不打扰人——缺省 zai-coding-cn 为已知常态噪声）；可另配 digestThreshold / escalateThreshold / upstreamWindowMs。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.cooldowns',
        label: '冷却阶梯（毫秒）',
        type: 'json',
        default: DEFAULT_COOLDOWNS_MS,
        description: 'JSON 数组，升序正整数：非 upstream 类（platform / account）同一 (告警类, 主体) 在冷却窗内复现只累计次数不重发；冷却过期后复现进位再处置一次（末位封顶）。缺省 ' + DEFAULT_COOLDOWNS_MS.map((ms) => (ms / 60_000) + ' 分钟').join(' / ') + '。健康信号（upstream 卷看同 provider 的 run 完成；平台类看同 agent 的 run 完成 / 壳重新拉起）或安静窗到期自动闭卷。',
      },
      {
        key: 'settings.' + ALERTS_SETTINGS_UNIT + '.maxPerHour',
        label: '每小时判定信上限',
        type: 'number',
        default: DEFAULT_MAX_PER_HOUR,
        min: 1,
        description: '全局闸：一小时内投入向通道的非 silent 判定信超过此数后，后续告警截流为 silent（防告警风暴把判定者的额度烧在告警上）。判定会话的 run 撞额度 / 鉴权错误时该告警也降为 silent，直至健康复位。',
      },
    ],
  },
];
