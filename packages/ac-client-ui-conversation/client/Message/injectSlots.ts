// ============================================================
// client/Message/injectSlots.ts —— 轮内注入卡挂位分流
//
// buildTurns 给每张注入卡一个 afterStep（挂靠时刻所在轮已积步数）。它有三个
// 语义不同的落点，渲染序须与账本序一致：
//   · 链内（0 ≤ afterStep < 步数）：run 中途注入 / 轮头请求——渲染在思考链
//     的步之间（TurnDisplayItem 步循环按位插卡，随链栏折叠）；
//   · 链尾（afterStep ≥ 步数，且步数 > 0）：注入发生在该 run 收束之后（归档
//     总结行、收束后记忆写入、收束后到达的 silent 便签……账本里它排在终稿行
//     之后），渲染在终稿气泡之后、不受折叠门控——时间线与账本一致；
//   · 轮头（零步轮 / 纯文本轮专用，chainSteps 为空）：afterStep=0 是**轮头**
//     不是轮尾——它是唤醒这一轮的输入材料（时间信息 / 技能 / 系统状态），时间
//     上早于回复，渲染在回复气泡之前（与链内 afterStep=0 同语义；无链栏可挂，
//     常显）。
//
// 纯函数：输入注入卡 + 链承载步数，输出三落位的卡序列。越界钳制：负值 →
// 链头，超步数 → 链尾。
//
// 合成（cr-2141 2026-12-28）：链头 / 轮头位连续的通用材料卡（before-run 注入
// 的时间信息 / MCP 目录 / 技能目录 / 执行者清单一类——同拍到达、同属「给模型
// 的上下文」）合成一张「上下文注入 ×N」组卡（InjectGroupCard：组内逐卡展开
// 体），不再逐张铺满链头。合成判据 = 走通用卡的行（未注册专用视图、非 error
// 语义、无结构化载荷 / 附件——问答卡与图片注入是内容本体，独立成卡）；组内
// 保持账本序。链尾卡与步间卡不合成（链尾常显位讲求可读、步间卡与步位对应）。
// ============================================================

import type { InjectCard } from '../types.ts';
import { hasInjectCardView } from '../injectCardViews.ts';

/** 合成组：同一落位连续的通用材料卡（渲染为一张组卡，组内逐卡展开） */
export interface InjectGroup {
  key: string;
  cards: InjectCard[];
}

/** 落位渲染单元：单卡或合成组 */
export type InjectEntry = InjectCard | InjectGroup;

export function isInjectGroup(e: InjectEntry): e is InjectGroup {
  return Array.isArray((e as InjectGroup).cards);
}

/** 可合成判定：走通用卡的注入材料（专用视图卡 / error 卡 / 载荷卡 / 附件卡独立） */
const groupable = (c: InjectCard): boolean =>
  !c.payload && !c.files?.length && c.kind !== 'error' && !hasInjectCardView(c.kind);

/** 落位卡序列 → 渲染单元序列：连续 ≥2 张可合成卡并为一组，其余原样透传 */
export function groupInjectCards(cards: InjectCard[] | undefined): InjectEntry[] {
  const out: InjectEntry[] = [];
  let run: InjectCard[] = [];
  const seal = (): void => {
    if (run.length >= 2) out.push({ key: `ing-${run[0]!.key}`, cards: run });
    else out.push(...run);
    run = [];
  };
  for (const c of cards ?? []) {
    if (groupable(c)) run.push(c);
    else {
      seal();
      out.push(c);
    }
  }
  seal();
  return out;
}

export interface InjectSlots {
  /** 链内卡：按插入位分组（key = 该步之后；0 = 链头，随步循环插卡） */
  inChain: Map<number, InjectCard[]>;
  /** 轮头卡（零步轮专用：无链栏可挂，渲染在回复气泡之前——与链内 afterStep=0 同语义） */
  beforeFinal: InjectCard[];
  /** 链尾卡：run 收束后注入——渲染在终稿气泡之后，保持 buildTurns 给出的序 */
  afterFinal: InjectCard[];
}

export function splitInjectSlots(injects: InjectCard[] | undefined, stepCount: number): InjectSlots {
  const inChain = new Map<number, InjectCard[]>();
  const beforeFinal: InjectCard[] = [];
  const afterFinal: InjectCard[] = [];
  for (const c of injects ?? []) {
    const at = c.afterStep ?? 0;
    if (stepCount === 0) {
      beforeFinal.push(c);
      continue;
    }
    if (at >= stepCount) {
      afterFinal.push(c);
      continue;
    }
    const key = Math.max(0, at);
    const list = inChain.get(key) ?? [];
    list.push(c);
    inChain.set(key, list);
  }
  return { inChain, beforeFinal, afterFinal };
}
