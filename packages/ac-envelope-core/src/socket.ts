// ============================================================
// socket.ts —— ipc socket 命名规则（协议规格 B1/B2）
//
// 规范形态（posix）：<dataRoot>/ipc/<agentId>.sock —— 数据根内聚、
// agent 级唯一（与 activation.lock 同址域）。Windows 无文件域 socket，
// 等价映射为 named pipe：posix 规范路径整体 sanitize 进管道名（多数据
// 根天然不撞名）。输出恒 posix 分隔符——win 数据根入参用 win32 分隔符
// 时先归一（isAbsolute 双平台兼容判定）。
// ============================================================

import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, posix } from 'node:path';

/**
 * sockaddr_un.sun_path 字节上限：Linux 108、macOS 104（含结尾 NUL）——取最严。
 * 规范路径字节长 ≥ 此值时 posix listen 报 EINVAL（cr-2241：GitHub runner 的深
 * checkout 路径 + 测试沙箱即撞限，post-office.sock 112 字节）。
 */
export const POSIX_SUN_PATH_MAX = 104;

/** 回落目录名前缀：<tmpdir>/ac-ipc-<uid>-<规范路径哈希>（ensureSocketParent 据此建 0700） */
const SHORT_DIR_PREFIX = 'ac-ipc-';

/**
 * POSIX 文件域 socket 父目录物化（<dataRoot>/ipc）：内核不代建父目录，缺席时
 * listen 报 EACCES；Windows named pipe 不走文件系统，跳过（cr-2211）。
 */
export function ensureSocketParent(address: string): void {
  if (address.startsWith('\\\\.\\pipe\\')) return;
  const dir = dirname(address);
  // 回落目录落在共享 tmp 下：0700 防本机他人接入 socket（umask 只会再收紧）
  const shortDir = posix.basename(dir).startsWith(SHORT_DIR_PREFIX);
  fs.mkdirSync(dir, { recursive: true, ...(shortDir ? { mode: 0o700 } : {}) });
}

/** posix 规范形态：<dataRoot>/ipc/<agentId>.sock；win32 映射 named pipe */
export function socketPathFor(dataRoot: string, agentId: string, platform: NodeJS.Platform = process.platform): string {
  assertEndpointComponent(agentId, 'agentId');
  if (!isAbsolute(dataRoot) && !/^[A-Za-z]:[\\/]/.test(dataRoot)) {
    throw new Error(`dataRoot 须为绝对路径: ${dataRoot}`);
  }
  const posixPath = posix.join(dataRoot.replaceAll('\\', '/'), 'ipc', `${agentId}.sock`);
  if (platform !== 'win32') return fitPosixSocketPath(posixPath, agentId);
  // named pipe：非字母数字一律折叠为 '-'（管道名全域扁平，路径入名防撞）
  const sanitized = posixPath.replace(/[^a-zA-Z0-9]+/g, '-');
  return `\\\\.\\pipe\\agentchat-${sanitized}`;
}

/**
 * posix 路径超 sun_path 上限的回落（cr-2241）：<tmpdir>/ac-ipc-<uid>-<哈希 12 位>/
 * <agentId>.sock。listen 与 connect 双方同函数同参 → 同地址；哈希以规范目录
 * <dataRoot>/ipc 为料——同数据根各端点共目录、不同数据根不撞名；超长 agentId 亦
 * 哈希成定长名，整体恒 < POSIX_SUN_PATH_MAX 字节。
 */
export function fitPosixSocketPath(posixPath: string, agentId: string): string {
  if (Buffer.byteLength(posixPath, 'utf8') < POSIX_SUN_PATH_MAX) return posixPath;
  const dirHash = createHash('sha1').update(posix.dirname(posixPath)).digest('hex').slice(0, 12);
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : '0';
  const name = agentId.length <= 16 ? agentId : createHash('sha1').update(agentId).digest('hex').slice(0, 16);
  return posix.join(tmpdir().replaceAll('\\', '/'), `${SHORT_DIR_PREFIX}${uid}-${dirHash}`, `${name}.sock`);
}

/** 端点组件断言（fail-loud：防路径穿越——开放词汇不等于可含分隔符） */
export function assertEndpointComponent(value: string, what: string): void {
  if (value.length === 0) throw new Error(`${what} 不得为空`);
  if (/[/\\]/.test(value) || value === '.' || value === '..') {
    throw new Error(`${what} 含路径组件（${value}）——拒绝`);
  }
}
