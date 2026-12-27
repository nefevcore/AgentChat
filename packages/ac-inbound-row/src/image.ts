// ============================================================
// image.ts —— 入站图片转存（下载 → 内容寻址不可变快照）
//
// QQ 官方 bot 的图片是鉴权 URL（带有效期），AgentChat 的 read_image 只能
// 读本机文件——故入站即下载落盘，正文附本机路径，并把落盘位置作为多模态
// 附件引用挂进投递信封。
//
// 落位（cr-2123 2026-12-27）：<dataRoot>/files/<bucket>/_tmp/<sha1-12><ext>
// ——与上传 saveWorkspaceUpload / read_image snapshotImage 同形（内容寻址：
// 同内容同名、已存在即跳过；bucket = 判定者 Agent，无合法身份 → shared）。
// 为什么不再是 exports/inbound/<channel>/<openid>/<msgId>/ + 24h 保留期：
//   · 账本行（投递行 attachments[].ref）长期引用该路径，到期即删 = 历史
//     里的图在回放时降级为文本占位（长会话失明）；
//   · provider 物化按 ref 现读（ac-llm-pool workspaceMediaResolver），
//     内容寻址的不可变副本让历史图片字节恒定——KV 前缀缓存与模型所见
//     历史都稳定（cr-2121 同一根因）。
// 回收归数据根 GC（ac-gc 媒体收集器）：账本无引用且过宽限期的孤儿才删；
// 存量 exports/inbound 旧布局同归该收集器按引用判。
// 旧落位选 exports/ 是因「持久化域读写双禁」（判定者读不到、物化读得到）
// ——现与上传同级住 files/<bucket>/_tmp，判定者可按路径再读；物化照旧经
// ctx.workspace.resolveFile（根 = 数据根 ∪ 工作区根，不经 readDeny）。
// 下载失败不丢消息（正文带「图片下载失败」提示与原 URL——用户可换方式）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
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

/** 快照落位（bucket = 判定者 Agent id） */
export interface ImageStore {
  dataRoot: string;
  bucket: string | undefined;
}

/** 桶名守卫：只接受无路径组件的 id（与上传 bucket 同口径），否则 shared */
export function bucketOf(agentId: string | undefined): string {
  return agentId !== undefined && agentId !== ''
    && !/[/\\~]/.test(agentId) && agentId !== '.' && agentId !== '..'
    ? agentId
    : 'shared';
}

export interface SavedImage {
  ok: true;
  /** 数据根相对引用（账本 attachments[].ref 用；provider 物化按它现读） */
  ref: string;
  /** 本机绝对路径（正文附注用） */
  path: string;
  bytes: number;
  /** 图片 MIME（多模态附件直挂要带 mime——provider 侧物化按它选格式） */
  mime: string;
}

export interface FailedImage {
  ok: false;
  reason: string;
  url: string;
}

/**
 * 下载并落内容寻址快照。
 * fetch 失败/非 2xx/超限 → FailedImage（不抛——消息处理不被单图拖死）。
 */
export async function saveImage(att: InboundAttachment, store: ImageStore): Promise<SavedImage | FailedImage> {
  try {
    const res = await fetch(att.url);
    if (!res.ok) return { ok: false, reason: 'HTTP ' + res.status, url: att.url };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_IMAGE_BYTES) {
      return { ok: false, reason: '超过 ' + Math.round(MAX_IMAGE_BYTES / 1024 / 1024) + 'MB 上限', url: att.url };
    }
    const bucket = bucketOf(store.bucket);
    const dir = path.resolve(store.dataRoot, 'files', bucket, '_tmp');
    const storedName = createHash('sha1').update(buf).digest('hex').slice(0, 12) + '.' + extOf(att);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, storedName);
    if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
    return {
      ok: true,
      ref: `files/${bucket}/_tmp/${storedName}`,
      path: file,
      bytes: buf.byteLength,
      mime: MIME_BY_EXT[extOf(att)] ?? 'image/jpeg',
    };
  } catch (err: unknown) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err), url: att.url };
  }
}

/**
 * 批量转存 → 返回附注文本 + 多模态附件引用。
 *
 * 关键事实（决定了"判定者能不能看到图"）：**provider 的媒体物化走
 * ctx.workspace.resolveFile（根 = 数据根 ∪ 工作区根，不经 readDeny）**，
 * 所以把落盘引用挂进投递信封，模型能直接看到图。本函数产出的 images 由
 * 调用方挂 payload.attachments，正文只做事实陈述。
 */
export async function saveImagesIntoText(
  attachments: readonly InboundAttachment[],
  store: ImageStore,
): Promise<{ text: string; paths: string[]; images: Array<{ ref: string; mime: string; bytes: number }> }> {
  const images = attachments.filter((a) => a.kind === 'image');
  if (images.length === 0) return { text: '', paths: [], images: [] };
  const lines: string[] = ['', '[图片]'];
  const paths: string[] = [];
  const refs: Array<{ ref: string; mime: string; bytes: number }> = [];
  for (let i = 0; i < images.length; i++) {
    const r = await saveImage(images[i]!, store);
    if (r.ok) {
      paths.push(r.path);
      refs.push({ ref: r.ref, mime: r.mime, bytes: r.bytes });
      lines.push((i + 1) + '. ' + r.path + '（' + Math.round(r.bytes / 1024) + 'KB, ' + r.mime + '）');
    } else {
      lines.push((i + 1) + '. 下载失败（' + r.reason + '）：' + r.url.slice(0, 100));
    }
  }
  return { text: lines.join('\n'), paths, images: refs };
}
