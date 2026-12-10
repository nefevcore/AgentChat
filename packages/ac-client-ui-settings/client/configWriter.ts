// ============================================================
// configWriter.ts —— 声明键单键写编排（声明驱动的「通用」设置节持有；
// cr-1690 自 GeneralSection 抽出，字段 section 路由 cr-1698 退役后仅通用节消费）
//
// 串行化：busyKey = 在途写的键——在途期间同节控件禁用（防重复点击与回显
// 错位）。成功 = 回读现值（写后面貌以服务端为准）→ 解锁 → 反馈；失败 =
// 解锁 + 错误 toast（表单回滚由调用方按自身草稿态处理）。在途锁覆盖到回读
// 完成——回读失败同归失败臂。
// ============================================================
import { ref, type Ref } from 'vue';
import { toastError, toastOk } from '@agentchat/webui-kit';
import type { GlobalConfigField } from 'ac-extension-core';

/** 声明键写编排面（节持有；字段行消费） */
export interface ConfigWriter {
  /** 在途写的键（'' = 空闲）——在途期间同节控件禁用 */
  busyKey: Ref<string>;
  /**
   * 单键写：op = 落盘动作（setConfigKey / deleteConfigKey）；okText = 成功
   * 反馈（带生效时机）；failText = 失败反馈前缀（后接错误信息）。返回是否
   * 成功（在途让位 / 失败 = false）。
   */
  write(
    field: GlobalConfigField,
    op: () => Promise<unknown>,
    okText: string,
    failText: string,
  ): Promise<boolean>;
}

export function useConfigWriter(reload: () => Promise<void>): ConfigWriter {
  const busyKey = ref('');
  async function write(
    field: GlobalConfigField,
    op: () => Promise<unknown>,
    okText: string,
    failText: string,
  ): Promise<boolean> {
    if (busyKey.value !== '') return false;
    busyKey.value = field.key;
    try {
      await op();
      await reload();
      busyKey.value = '';
      toastOk(okText);
      return true;
    } catch (e) {
      busyKey.value = '';
      toastError(failText + (e instanceof Error ? e.message : String(e)));
      return false;
    }
  }
  return { busyKey, write };
}