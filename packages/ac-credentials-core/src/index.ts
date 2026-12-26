// ============================================================
// ac-credentials-core —— 凭据注入纯库
//
// 职责：数据根物理单副本两侧共用——加密算法半边（crypto.ts）+
// credentials/ 目录直读（store.ts）。写者面 = 宿主 auth-registry 行。
// ============================================================

export const name = 'ac-credentials-core';

export * from './crypto.ts';
export * from './store.ts';
