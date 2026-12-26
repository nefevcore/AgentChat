// ============================================================
// ac-client-runtime/src/viewer.ts —— viewer 端点 id 单一出处
//
// 信封拓扑里 user 只是端点之一；ref 形态对齐最大消费面（.value 读取）。
// ============================================================
import { ref } from 'vue';

/** viewer 端点 id（恒 'user'；ref 形态维持既有消费面 .value 读取） */
export const VIEWER_ID = ref('user');
