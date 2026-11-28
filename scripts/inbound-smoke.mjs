#!/usr/bin/env node
// ============================================================
// scripts/inbound-smoke.mjs —— 入向通道真机冒烟（cr-1432 / cr-1434 重写）
//
// 用途：运营者拿到 QQ 凭据后，一条命令验证「通道能否真的收发」。
//
// **设计原则（cr-1434）**：直接复用 packages/ac-im-qqbot 的 createQqBotAdapter，
// 不另写一套网关协议。原因：并行实现会带来「测的不是实际跑的代码」的风险——
// 冒烟通过但生产不通（或反之）时，排查方向会被彻底带偏。
// 这里只做「进程编排 + 结果判定」，协议实现零重复。
//
// 用法：
//   $env:QQBOT_APP_ID="..."; $env:QQBOT_CLIENT_SECRET="..."
//   node --experimental-strip-types scripts/inbound-smoke.mjs
//
// 判据（逐项打印）：
//   ① 适配器 start() 成功（token + gateway + WS 握手 + READY 全链，内部完成）
//   ② 60s 内收到一条真实入站消息（需你在 QQ 里给 bot 发私聊）
//   ③ 用收到消息的 msg_id 经适配器 send() 回发（验证 outbound 链路）
//
// 退出码：0 全通 / 1 某步失败（附原因）/ 2 缺凭据
// 安全：不落盘、不打印凭据与 token
// ============================================================
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as path from 'node:path';
import * as fs from 'node:fs';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const WAIT_MSG_MS = 60_000;

const appId = process.env.QQBOT_APP_ID;
const clientSecret = process.env.QQBOT_CLIENT_SECRET;
if (!appId || !clientSecret) {
  console.error('✗ 缺凭据：请设置 QQBOT_APP_ID / QQBOT_CLIENT_SECRET');
  process.exit(2);
}

const step = (n, msg) => console.log('[' + n + '] ' + msg);
const mask = (s) => (typeof s === 'string' && s.length > 6 ? s.slice(0, 6) + '…' : '(empty)');

// 载入适配器（TS 源，经 strip-types 直载）
const ADAPTER_ENTRY = path.join(ROOT, 'packages', 'ac-im-qqbot', 'src', 'index.ts');
if (!fs.existsSync(ADAPTER_ENTRY)) {
  console.error('✗ 找不到适配器源码：' + ADAPTER_ENTRY);
  process.exit(1);
}
const { createQqBotAdapter } = await import(pathToFileURL(ADAPTER_ENTRY).href);

let firstMsg = null;
const logs = [];
const adapter = createQqBotAdapter({ appId, clientSecret });

try {
  // ① 启动（适配器内部完成 token → gateway → WS → IDENTIFY → READY 全链）
  await adapter.start({
    onMessage: (m) => { if (firstMsg === null) firstMsg = m; },
    onFatal: (code, reason) => console.error('  ⚠ 适配器致命：' + code + ' ' + reason),
    log: (l) => { logs.push(l); if (l.includes('已上线')) step(1, '✓ ' + l); },
  });
  // 等 READY（适配器 log 里有「已上线」/「RESUME」）
  const readyDeadline = Date.now() + 30_000;
  while (!logs.some((l) => l.includes('已上线') || l.includes('RESUME')) && Date.now() < readyDeadline) {
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!logs.some((l) => l.includes('已上线') || l.includes('RESUME'))) {
    throw new Error('30s 内未 READY——日志：' + logs.slice(-5).join(' | '));
  }
  step(1, '✓ 适配器已就绪（token → gateway → READY 全链通）');

  // ② 等入站消息
  console.log('[2] 等待你向 bot 发一条私聊消息（60 秒）…');
  const deadline = Date.now() + WAIT_MSG_MS;
  while (firstMsg === null && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
  }
  if (firstMsg === null) {
    console.error('✗ 60 秒内未收到消息——请确认：① allowFrom 白名单 ② 在 QQ 里给 bot 发**私聊**（不是群里）');
    adapter.stop();
    process.exit(1);
  }
  step(2, '✓ 收到入站消息（from=' + mask(firstMsg.from.id) + ' text=' + JSON.stringify(String(firstMsg.text).slice(0, 40)) + '）');

  // ③ 经适配器回发（走真实 send 路径，含 msgRef 被动锚）
  const res = await adapter.send(
    { id: firstMsg.from.id },
    '[inbound-smoke] 收到，这是冒烟回复。',
    firstMsg.msgId !== '' ? firstMsg.msgId : undefined,
  );
  if (!res.ok) throw new Error('回发失败：' + (res.error ?? '未知'));
  step(3, '✓ 回发成功' + (res.messageId !== undefined ? '（messageId=' + mask(res.messageId) + '）' : ''));

  adapter.stop();
  console.log('\n✅ 全链通过：适配器启动 → 收消息 → 回发');
  console.log('   说明：凭据、网络、平台协议、适配器实现均无问题；');
  console.log('   剩余只需把凭据配进 config.json 的 inbound.channels 即可启用通道。');
  process.exit(0);
} catch (err) {
  try { adapter.stop(); } catch { /* 已停 */ }
  console.error('\n✗ 失败：' + (err instanceof Error ? err.message : String(err)));
  if (logs.length > 0) console.error('  适配器日志尾部：\n    ' + logs.slice(-8).join('\n    '));
  console.error('  排查：凭据正确？机器人已上线？网络可达 api.sgroup.qq.com？');
  process.exit(1);
}
