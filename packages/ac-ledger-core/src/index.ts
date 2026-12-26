// ============================================================
// index.ts —— ac-ledger-core 出口面（cr-1245 B1）
//
// 账本域协议纯库：文法（行协议 + 事件词汇归一化）→ 解释（DomainFacts/
// SessionFold）→ 投影谓词（shadow/摘要/步/回放）——解释权单源。
// fs 读面（readDomainFacts/readLedger）与 writer 服务面留 ac-ledger。
// ============================================================

export const name = 'ac-ledger-core';

export * from './records.ts';
export * from './external-writer.ts';
export * from './redirect.ts';
export * from './conversation-dirs.ts'; // 会话目录枚举（cr-2035 自 ac-ledger manage 下沉：宿主读面与判定者读面同一枚举）
export * from './events-core.ts';
export * from './fold-core.ts';
export * from './doctor.ts';
export * from './session-chain.ts';
