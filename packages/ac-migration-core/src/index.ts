// ============================================================
// ac-migration-core —— 迁移链纯库
//
// 职责：版本化持久形态的换档链统一组织——相邻边迁移 + 四断言完备性
// 校验 + plan/run 执行语义。新增换档 = 注册新边（一次性 migrate 脚本
// 禁令）；完备性注册时即红，不待运行。
// 消费面：agent.patch 格式链（ac-agents-core）、行 config 链、boot 读面
// 惰性迁移、gen 链构建期校验。
// 零 cordis 依赖。
// ============================================================

export const name = 'ac-migration-core';

export * from './chain.ts';
