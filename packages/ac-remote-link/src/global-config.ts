// ============================================================
// global-config.ts —— 全局配置声明（cr-1684 2026-12-10）
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 →
// 构建期 ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json →
// 宿主 config/schema RPC → 设置「通用」节泛化渲染（面板不写死键清单）。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { GlobalConfigGroup } from 'ac-extension-core';

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'remoteLink',
    label: '远程链路',
    fields: [
      {
        key: 'settings.remoteLink.relayUrl',
        label: '中继服务器地址',
        type: 'string',
        pattern: '^wss?://',
        description: '手机等远程客户端经中继连接本机（端到端加密）。ws:// 或 wss://；留空 = 清除（不连接）。保存即时生效：换地址会断开现有在线连接，设备无需重新配对。未设置时沿用行配置。当前生效值见「远程设备」节。',
      },
      {
        key: 'settings.remoteLink.tlsPin',
        label: 'TLS 证书指纹',
        type: 'string',
        pattern: '^[0-9a-fA-F]{64}$',
        description: '中继证书 sha256（64 位 hex）；配置后随配对二维码下发，手机端连接时校验证书指纹。留空 = 不校验 / 清除。',
      },
    ],
  },
];