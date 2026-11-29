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
    return { ok: true, path: file, bytes: buf.byteLength };
  } catch (err: unknown) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err), url: att.url };
  }
}

/** 批量转存 → 拼进消息正文的附注段（read_image 可直接读本机路径） */
export async function saveImagesIntoText(
  attachments: readonly InboundAttachment[],
  dir: string,
): Promise<{ text: string; paths: string[] }> {
  const images = attachments.filter((a) => a.kind === 'image');
  if (images.length === 0) return { text: '', paths: [] };
  const lines: string[] = ['', '[图片]'];
  const paths: string[] = [];
  for (let i = 0; i < images.length; i++) {
    const r = await saveImage(images[i]!, dir, i);
    if (r.ok) {
      paths.push(r.path);
      lines.push((i + 1) + '. ' + r.path + '（' + Math.round(r.bytes / 1024) + 'KB）');
    } else {
      lines.push((i + 1) + '. 下载失败（' + r.reason + '）：' + r.url.slice(0, 100));
    }
  }
  lines.push('（用 read_image 读上述本地路径查看图片内容）');
  return { text: lines.join('\n'), paths };
}
