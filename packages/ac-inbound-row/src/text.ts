// ============================================================
// text.ts —— 入站文本规范化（cr-1461）
//
// QQ 的表情在 content 里是标记形态：
//   <faceType=4,faceId="",ext="eyJ0ZXh0IjoiW+aRhueDgl0ifQ==">
// 其中 ext 是 base64({"text":"[摆烂]"})。
//
// 问题（真机实测）：这段 JSON 原样投进判定会话后，判定者**没有工具**做
// base64 解码，只能凭肉眼猜——实测把 [摆烂] 猜成「捂脸」、[笔芯] 猜成
// 「笑哭」，然后据此向用户复述，产生事实错误。
//
// 修复原则：**能在边界做掉的解码，不要让模型猜**。入站规范化把标记转成
// 可读文本（[表情:摆烂]），原文保留在 payload 供审计。
// ============================================================

/** 单条消息里表情标记的数量上限（防异常消息拼出超长正文） */
const MAX_FACE_MARKERS = 20;

/** QQ 表情标记（content 内联形态） */
const FACE_RE = /<faceType=(\d+),faceId="([^"]*)",ext="([^"]*)">/g;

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
}

/**
 * 入站正文规范化：QQ 表情标记 → 可读文本。
 *  - ext 能解出名字 → `[表情:摆烂]`
 *  - 解不出 → `[表情:faceType=4]`（至少让模型知道「这是个表情」而不是一段乱码）
 * 无标记时原样返回（changed=false，零成本）。
 */
export function normalizeInboundText(raw: string): NormalizedText {
  if (!raw.includes('<faceType=')) return { text: raw, changed: false };
  let count = 0;
  const text = raw.replace(FACE_RE, (_m, faceType: string, _faceId: string, ext: string) => {
    if (++count > MAX_FACE_MARKERS) return '[表情]';
    const name = faceNameOf(ext);
    return name !== undefined ? '[表情:' + name + ']' : '[表情:faceType=' + faceType + ']';
  });
  return { text, changed: text !== raw };
}
