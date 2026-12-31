#!/usr/bin/env bash
# cr-2240 2026-12-31 失败日志转存下载服务器 /ci-logs/<run_id>/<name>（匿名可读，
# artifact 匿名 API 403 的破解）：先投收件箱（平铺为 <run_id>.<name>），再经 ecs-run.mjs 在
# 服务器侧归位到 ci-logs/<run_id>/。替代原先 ssh mkdir + scp（sshd 登录触发异地登录告警）。
#
# 用法：bash scripts/ci/ci-logs-push.sh <name> <本地文件>      例：ci-logs-push.sh ubuntu-latest desktop/eb-build.log
# 环境：同 inbox-push.sh + ecs-run.mjs（AK / 收件箱密码），GITHUB_RUN_ID（Actions 自带）
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: $0 <name> <file>" >&2; exit 2; }
NAME=$1; FILE=$2
[ -f "$FILE" ] || { echo "::warning::日志文件不存在，跳过转存：$FILE"; exit 0; }
: "${GITHUB_RUN_ID:?GITHUB_RUN_ID 未设置（非 Actions 环境？）}"

# 收件箱平铺：文件名 = <run_id>.<name>，服务器侧按该前缀归位
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
cp "$FILE" "$TMP/$NAME"
bash scripts/ci/inbox-push.sh "$GITHUB_RUN_ID." "$TMP/$NAME"

node scripts/ci/ecs-run.mjs --timeout 60 --name ci-logs --env RUN_ID="$GITHUB_RUN_ID" <<'EOF'
set -euo pipefail
DIR=/var/www/agentchat/ci-logs
INBOX=/var/www/agentchat/inbox
mkdir -p "$DIR/$RUN_ID"
moved=0
for f in "$INBOX/""$RUN_ID".*; do
  [ -e "$f" ] || continue
  mv "$f" "$DIR/$RUN_ID/${f##*"$RUN_ID".}"
  moved=$((moved + 1))
done
[ "$moved" -ge 1 ] || { echo "[ci-logs] 收件箱无 $RUN_ID.* 文件"; exit 1; }
chown -R www-data:www-data "$DIR/$RUN_ID"
echo "[ci-logs] $RUN_ID: $moved 个文件归位"
EOF
