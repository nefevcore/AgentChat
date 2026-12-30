// ============================================================
// text.ts —— 入站文本规范化
//
// QQ 的表情在 content 里是标记形态：
//   <faceType=4,faceId="",ext="eyJ0ZXh0IjoiW+aRhueDgl0ifQ==">
// 其中 ext 是 base64({"text":"[摆烂]"}).
//
// 问题：这段 JSON 原样投进判定会话后，判定者**没有工具**做
// base64 解码，只能凭肉眼猜——会把 [摆烂] 猜成「捂脸」、[笔芯] 猜成
// 「笑哭」，然后据此向用户复述，产生事实错误。
//
// 原则：**能在边界做掉的解码，不要让模型猜**。入站规范化把标记转成
// 可读文本（[表情:摆烂]），同时产出结构化 faces[]（faceId/faceType/名称）
// 供通信账与 WebUI 渲染；原文保留在 raw / 通信账 rawContent 供审计。
// ============================================================
import type { InboundFace } from 'ac-inbound-core';

/** 单条消息里表情标记的数量上限（防异常消息拼出超长正文） */
const MAX_FACE_MARKERS = 20;

/** QQ 表情标记（content 内联形态） */
const FACE_RE = /<faceType=(\d+),faceId="([^"]*)",ext="([^"]*)">/g;

/** 常见 faceId → 名称兜底（ext 缺失/解不出名时用；覆盖实测与高频经典表情） */
const FACE_ID_NAMES: Record<string, string | undefined> = {
  '14': '微笑', '13': '呲牙', '5': '流泪', '32': '疑问', '66': '爱心',
  '76': '赞', '85': '飞吻', '175': '捂脸', '264': '害羞',
};

interface FaceExt {
  text?: unknown;
}

/** ext → 表情名（解码失败返回 undefined——宁可给 faceType 也不给错名） */
function faceNameOf(ext: string): string | undefined {
  if (ext === '') return undefined;
  try {
    const json = Buffer.from(ext, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as FaceExt;
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    if (text === '') return undefined;
    // ext 的 text 自带方括号（如 "[摆烂]"）——剥掉后统一由我们包一层
    return text.replace(/^\[|\]$/g, '');
  } catch {
    return undefined;
  }
}

export interface NormalizedText {
  /** 规范化后的正文（表情标记 → [表情:名称]） */
  text: string;
  /** 是否真的替换过（调用方据此决定是否把原文留档） */
  changed: boolean;
  /** 结构化表情（按出现顺序；与正文 [表情:…] 占位一一对应） */
  faces: InboundFace[];
}

/**
 * 入站正文规范化：QQ 表情标记 → 可读文本 + 结构化 faces[]。
 *  - ext 能解出名字 → `[表情:摆烂]`
 *  - ext 解不出但 faceId 在映射表 → `[表情:疑问]`（名称美化）
 *  - 都不行 → `[表情:faceType=4]`（至少让模型知道「这是个表情」而不是一段乱码）
 * 无标记时原样返回（changed=false，零成本）。
 */
export function normalizeInboundText(raw: string): NormalizedText {
  if (!raw.includes('<faceType=')) return { text: raw, changed: false, faces: [] };
  let count = 0;
  const faces: InboundFace[] = [];
  const text = raw.replace(FACE_RE, (_m, faceType: string, faceId: string, ext: string) => {
    if (++count > MAX_FACE_MARKERS) return '[表情]';
    const name = faceNameOf(ext) ?? FACE_ID_NAMES[faceId];
    faces.push({
      faceType: Number(faceType),
      faceId,
      ...(name !== undefined ? { name } : {}),
    });
    return name !== undefined ? '[表情:' + name + ']' : '[表情:faceType=' + faceType + ']';
  });
  return { text, changed: text !== raw, faces };
}
