#!/usr/bin/env node
// cr-2240 2026-12-31 CI 部署通道：阿里云云助手 RunCommand 最小客户端（零依赖，Node ≥ 18）。
//
// 用途：GitHub runner 把一段 shell 脚本送到指定 ECS 上由云助手 agent 以 root 执行，等到结束、
// 透传远端退出码与输出。替代原先 `ssh root@ECS bash -s`：不碰 sshd（云安全中心「非常用地登录」
// 告警归零），GitHub 侧也不再需要 root 私钥——只有一枚 RAM 子账号 AK，权限收窄到
// ecs:RunCommand / ecs:DescribeInvocationResults 且资源限定单台实例。
//
// 用法：node scripts/ci/ecs-run.mjs [--timeout 秒] [--name 名] [--env K=V]... (< script.sh | --file script.sh)
//   --env 以 export K='V' 形式前置进脚本（替代原先 `ssh host VER=… bash -s` 的环境透传，heredoc 体保持引用定界不展开）
// 环境：ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET（必需）
//       ALIBABA_CLOUD_ECS_INSTANCE_ID（必需）/ ALIBABA_CLOUD_ECS_REGION_ID（缺省 cn-hangzhou）
// 退出码：远端脚本的退出码；124 = 等待超时；2 = API 调用失败（签名 / 权限 / 参数）。
//
// 签名：OpenAPI V3（ACS3-HMAC-SHA256），RPC 风格 POST——Action/Version 走 x-acs-* 头，其余参数
// 进 form 体；参与签名的头六个（host / x-acs-action / x-acs-version / x-acs-content-sha256 / x-acs-date /
// x-acs-signing-nonce）——x-acs-action 不签会 400 HeaderUnsigned（实测）。
// 产物上传不在这里：见同目录 inbox-push.sh（文件走 nginx 收件箱，脚本走这里，服务器本地校验换入）。

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const VERSION = '2014-05-26';
const TERMINAL = new Set(['Success', 'Failed', 'Finished', 'Stopped', 'Timeout', 'Error', 'PartialFailed']);
const MAX_SCRIPT_BYTES = 12_000; // RunCommand CommandContent base64 后上限 18 KB

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const out = { timeout: 300, name: 'agentchat-ci', file: null, env: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--timeout') out.timeout = Number(argv[++i]);
    else if (a === '--name') out.name = argv[++i];
    else if (a === '--file') out.file = argv[++i];
    else if (a === '--env') {
      const kv = argv[++i];
      const eq = kv?.indexOf('=') ?? -1;
      if (!kv || eq <= 0) throw new Error(`--env 须为 K=V 形式：${kv}`);
      out.env.push([kv.slice(0, eq), kv.slice(eq + 1)]);
    }
    else throw new Error(`未知参数 ${a}`);
  }
  if (!Number.isInteger(out.timeout) || out.timeout <= 0) throw new Error('--timeout 须为正整数秒');
  return out;
}

function requireEnv(name) {
  const v = process.env[name];
  if (!v) {
    console.error(`[ecs-run] 缺少环境变量 ${name}`);
    process.exit(2);
  }
  return v;
}

// 一次 OpenAPI 调用；网络抖动重试三次（签名每次重算：date / nonce 随之更新）
async function callApi({ action, params, cfg }) {
  const host = `ecs.${cfg.region}.aliyuncs.com`;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const date = new Date().toISOString().replace(/\.[0-9]{3}Z$/, 'Z');
    const nonce = randomUUID();
    const body = new URLSearchParams({ Format: 'JSON', ...params }).toString();
    const payloadHash = sha256(body);
    // 服务端要求 x-acs-action / x-acs-version 也必须签名（HeaderUnsigned 400 实测）；头名排序后规范化
    const signed = {
      host,
      'x-acs-action': action,
      'x-acs-content-sha256': payloadHash,
      'x-acs-date': date,
      'x-acs-signing-nonce': nonce,
      'x-acs-version': VERSION,
    };
    const signedKeys = Object.keys(signed).sort();
    const signedHeaders = signedKeys.join(';');
    const canonicalHeaders = signedKeys.map((k) => `${k}:${signed[k]}\n`).join('');
    const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const stringToSign = `ACS3-HMAC-SHA256\n${sha256(canonicalRequest)}`;
    const signature = createHmac('sha256', cfg.secret).update(stringToSign).digest('hex');
    try {
      const res = await fetch(`https://${host}/`, {
        method: 'POST',
        headers: {
          ...signed,
          'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
          accept: 'application/json',
          authorization: `ACS3-HMAC-SHA256 Credential=${cfg.key},SignedHeaders=${signedHeaders},Signature=${signature}`,
        },
        body,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* 非 JSON（网关 5xx 页）→ 下方按失败处理 */ }
      if (res.ok && json) return json;
      // 4xx 是确定性错误（签名 / 权限 / 参数）——重试无意义，直接抛
      const detail = json ? `${json.Code ?? ''} ${json.Message ?? ''}`.trim() : text.slice(0, 300);
      if (res.status < 500) throw new Error(`${action} HTTP ${res.status}: ${detail}`);
      lastErr = new Error(`${action} HTTP ${res.status}: ${detail}`);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith(action) && /HTTP 4\d\d/.test(e.message)) throw e;
      lastErr = e;
    }
    if (attempt < 3) await sleep(2000 * attempt);
  }
  throw lastErr;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = {
    key: requireEnv('ALIBABA_CLOUD_ACCESS_KEY_ID'),
    secret: requireEnv('ALIBABA_CLOUD_ACCESS_KEY_SECRET'),
    region: process.env.ALIBABA_CLOUD_ECS_REGION_ID || 'cn-hangzhou',
    instance: requireEnv('ALIBABA_CLOUD_ECS_INSTANCE_ID'),
  };
  const body = args.file ? readFileSync(args.file, 'utf8') : readFileSync(0, 'utf8');
  if (!body.trim()) throw new Error('脚本为空（stdin 或 --file）');
  // --env → export 行（单引号包裹，内嵌单引号用 '\'' 转义）
  const shq = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
  // 云助手在 Linux 上以 /bin/sh（Ubuntu 即 dash）执行 RunShellScript，正文的 bash 语义（set -o pipefail /
  // 数组 / [[ ]]）在第二行就炸（cr-2248：v0.9.0 第三轮 manifest job「set: Illegal option -o pipefail」，三腿产物
  // 已入收件箱只差换入）。故外层只用 POSIX sh 子集：export 行 + 引用定界 heredoc 把正文落临时文件再交 bash；
  // 退出码透传、临时文件清理。--env 的 export 留在外层，bash 子进程继承。
  const DELIM = '__AC_ECS_RUN_BASH__';
  if (new RegExp(`^${DELIM}$`, 'm').test(body)) throw new Error(`脚本正文不得含定界行 ${DELIM}`);
  const script =
    args.env.map(([k, v]) => `export ${k}=${shq(v)}\n`).join('') +
    `__ac_script=$(mktemp /tmp/agentchat-ci-XXXXXX.sh) || exit 1\n` +
    `cat > "$__ac_script" <<'${DELIM}'\n` +
    `#!/usr/bin/env bash\n${body}${body.endsWith('\n') ? '' : '\n'}` +
    `${DELIM}\n` +
    `bash "$__ac_script"; __ac_rc=$?; rm -f "$__ac_script"; exit $__ac_rc\n`;
  if (Buffer.byteLength(script, 'utf8') > MAX_SCRIPT_BYTES) throw new Error(`脚本超过 ${MAX_SCRIPT_BYTES} 字节（RunCommand 上限）`);

  // Name 同地域内须唯一——拼时间戳；字符集限 [A-Za-z0-9_-]
  const name = `${args.name.replace(/[^A-Za-z0-9_-]/g, '-')}-${Date.now()}`;
  const run = await callApi({
    action: 'RunCommand',
    cfg,
    params: {
      RegionId: cfg.region,
      Type: 'RunShellScript',
      CommandContent: Buffer.from(script, 'utf8').toString('base64'),
      ContentEncoding: 'Base64',
      'InstanceId.1': cfg.instance,
      Timeout: String(args.timeout),
      Name: name,
    },
  });
  const invokeId = run.InvokeId;
  if (!invokeId) throw new Error(`RunCommand 未返回 InvokeId：${JSON.stringify(run).slice(0, 300)}`);

  // 轮询到终态；截止 = 执行超时 + 60 s 余量（agent 拉取 / 回传延迟）
  const deadline = Date.now() + (args.timeout + 60) * 1000;
  let result;
  while (!result || !TERMINAL.has(result.InvocationStatus)) {
    if (Date.now() > deadline) {
      console.error(`[ecs-run] 等待超时（InvokeId ${invokeId}，最后状态 ${result?.InvocationStatus ?? '未知'}）`);
      process.exit(124);
    }
    const r = await callApi({
      action: 'DescribeInvocationResults',
      cfg,
      params: { RegionId: cfg.region, InvokeId: invokeId, ContentEncoding: 'PlainText' },
    });
    const list = r?.Invocation?.InvocationResults?.InvocationResult ?? [];
    result = (Array.isArray(list) ? list : [list])[0];
    if (!result || !TERMINAL.has(result.InvocationStatus)) await sleep(2000);
  }

  const status = result.InvocationStatus;
  const exitCode = Number.isInteger(result.ExitCode) ? result.ExitCode : status === 'Success' ? 0 : 1;
  console.error(`[ecs-run] ${status} exit=${exitCode} status_message=${result.StatusMessage ?? ''} error=${result.ErrorCode ?? ''} invocation=${result.InvocationId ?? invokeId}`);
  const output = result.Output ?? '';
  if (output) process.stdout.write(output.endsWith('\n') ? output : output + '\n');
  process.exit(exitCode);
}

main().catch((e) => {
  console.error(`[ecs-run] ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
});
