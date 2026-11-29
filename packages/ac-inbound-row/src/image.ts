// ============================================================
// image.ts —— 入站图片转存（cr-1406 P4，§11 #2 裁决：下载转存）
//
// QQ 官方 bot 的图片是鉴权 URL（带有效期），AgentChat 的 read_image 只能
// 读本机文件——故入站即下载到工作区，消息正文附本地路径：
//   <dataRoot>/exports/inbound/<channel>/<openid>/<msgId>/<n>.<ext>
//   （目录由行侧 imageDirOf 决定：多用户按 openid 隔离，同一 msgId 一组图。
//     保留期 24h，随 sweepImages 成组清理）
// 下载失败不丢消息（正文带「图片下载失败」提示与原 URL——用户可换方式）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { InboundAttachment } from 'ac-inbound-core';

/** 单图大小上限（缺省 20MB——超限跳过并提示） */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

/** 扩展名 → MIME（落盘产物的多模态附件用；与 ac-fs-tools read_image 白名单同口径） */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};

function extOf(att: InboundAttachment): string {
  if (att.mime !== undefined) {
    const key = att.mime.toLowerCase();
    if (Object.hasOwn(EXT_BY_MIME, key)) return EXT_BY_MIME[key]!;
  }
  const m = /\.(png|jpe?g|gif|webp|bmp)(?:\?|$)/i.exec(att.url);
  return m !== null ? m[1]!.toLowerCase().replace('jpeg', 'jpg') : 'bin';
}

export interface SavedImage {
  ok: true;
  path: string;
  bytes: number;
  /** 图片 MIME（cr-1460：多模态附件直挂要带 mime——provider 侧物化按它选格式） */
  mime: string;
}

export interface FailedImage {
  ok: false;
  reason: string;
  url: string;
}

/**
 * 下载并落盘图片。dir 由调用方按 channel/msgId 给出。
 * fetch 失败/非 2xx/超限 → FailedImage（不抛——消息处理不被单图拖死）。
 */
export async function saveImage(att: InboundAttachment, dir: string, index: number): Promise<SavedImage | FailedImage> {
  try {
    const res = await fetch(att.url);
    if (!res.ok) return { ok: false, reason: 'HTTP ' + res.status, url: att.url };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_IMAGE_BYTES) {
      return { ok: false, reason: '超过 ' + Math.round(MAX_IMAGE_BYTES / 1024 / 1024) + 'MB 上限', url: att.url };
    }
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, String(index) + '.' + extOf(att));
    fs.writeFileSync(file, buf);
    return { ok: true, path: file, bytes: buf.byteLength, mime: MIME_BY_EXT[extOf(att)] ?? 'image/jpeg' };
  } catch (err: unknown) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err), url: att.url };
  }
}

/**
 * 批量转存 → 返回附注文本 + 多模态附件引用（cr-1460）。
 *
 * 关键事实（决定了"判定者能不能看到图"）：
 *   exports/ 属**持久化域读写双禁**（ac-sandbox-core PERSISTENCE_TREES）——
 *   即便给判定者 read_image 也读不到这里的文件。但 **provider 的媒体物化
 *   走 ctx.workspace.resolveFile（根 = 数据根 ∪ 工作区根，不经 readDeny）**，
 *   所以把落盘路径作为附件引用挂进投递信封，模型能直接看到图。
 *   故本函数产出的 images 由调用方挂 payload.attachments，正文只做事实陈述
 *   （不再写「用 read_image 读」——那是给不了的工具，属误导）。
 */
export async function saveImagesIntoText(
  attachments: readonly InboundAttachment[],
  dir: string,
): Promise<{ text: string; paths: string[]; images: Array<{ ref: string; mime: string; bytes: number }> }> {
  const images = attachments.filter((a) => a.kind === 'image');
  if (images.length === 0) return { text: '', paths: [], images: [] };
  const lines: string[] = ['', '[图片]'];
  const paths: string[] = [];
  const refs: Array<{ ref: string; mime: string; bytes: number }> = [];
  for (let i = 0; i < images.length; i++) {
    const r = await saveImage(images[i]!, dir, i);
    if (r.ok) {
      paths.push(r.path);
      refs.push({ ref: r.path, mime: r.mime, bytes: r.bytes });
      lines.push((i + 1) + '. ' + r.path + '（' + Math.round(r.bytes / 1024) + 'KB, ' + r.mime + '）');
    } else {
      lines.push((i + 1) + '. 下载失败（' + r.reason + '）：' + r.url.slice(0, 100));
    }
  }
  return { text: lines.join('\n'), paths, images: refs };
}
