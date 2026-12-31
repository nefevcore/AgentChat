#!/usr/bin/env bash
# cr-2240 2026-12-31 CI 收件箱投递：curl -T 把文件 PUT 到下载服务器的 nginx 收件箱
# （/ci-upload/ → /var/www/agentchat/inbox/，basic auth）。之后由 ecs-run.mjs 在服务器本地
# 校验 sha256 再换入下载面——替代原先 scp（sshd 登录触发「非常用地登录」告警）。
#
# 用法：inbox-push.sh <收件箱前缀> <本地文件>...
#   例：inbox-push.sh "d-$VER__" desktop/release/*.AppImage
#   每个文件落为 inbox/<前缀><basename>。收件箱是平铺目录（nginx DAV 不建多级目录）：
#   版本/产品/腿等信息用前缀拼进文件名，服务器脚本按前缀 glob 归位。
# 环境：CI_INBOX_URL（如 http://1.2.3.4/ci-upload）/ CI_INBOX_USER / CI_INBOX_PASS（缺一即报错）
set -euo pipefail
export LC_ALL=C   # urlencode 按字节处理

PREFIX=$1; shift
[ $# -ge 1 ] || { echo "usage: $0 <prefix> <file>..." >&2; exit 2; }
: "${CI_INBOX_URL:?CI_INBOX_URL 未设置}" "${CI_INBOX_USER:?CI_INBOX_USER 未设置}" "${CI_INBOX_PASS:?CI_INBOX_PASS 未设置}"

# 文件名含空格（AgentChat Setup x.y.z.exe）：URL 路径段百分号编码，服务器侧 nginx 解码落盘
urlencode() {
  local s=$1 i c out='' hex
  for ((i = 0; i < ${#s}; i++)); do
    c=${s:i:1}
    case $c in
      [A-Za-z0-9.~_-]) out+=$c ;;
      *) printf -v hex '%%%02X' "'$c"; out+=$hex ;;
    esac
  done
  printf '%s' "$out"
}

for f in "$@"; do
  [ -f "$f" ] || { echo "::error::inbox-push：文件不存在 $f" >&2; exit 1; }
  name=$(basename "$f")
  bytes=$(wc -c <"$f" | tr -d ' ')
  echo "[push] $PREFIX$name ($bytes bytes)"
  # --retry-all-errors（cr-2245）：--retry 默认只重试超时 / 5xx，不覆盖 55（send failure——
  # 大包中途 Connection reset，v0.9.0 第二轮 macos 腿实锤）；curl ≥ 7.71，runner 自带 8.x
  curl -fsS --retry 3 --retry-all-errors --retry-delay 2 --connect-timeout 20 --max-time 1800 \
    -T "$f" -u "$CI_INBOX_USER:$CI_INBOX_PASS" "$CI_INBOX_URL/$(urlencode "$PREFIX$name")"
done
