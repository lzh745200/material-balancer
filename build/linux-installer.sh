#!/bin/bash
# 物资均衡分配工具 · 自解压一键安装器
#
# 此文件由 electron-builder 在 Linux tar.gz 后自动追加压缩包生成。
# 不调用麒麟 kylin-installer，不会触发其 deb 变量未初始化缺陷。
#
# 用法：
#   bash material-balancer-*-linux-*-installer.run
#   bash material-balancer-*-linux-*-installer.run --help
#   sudo bash material-balancer-*-linux-*-installer.run       # 安装到 /opt
set -Eeuo pipefail

SELF="$0"
MARKER="__MATERIAL_BALANCER_PAYLOAD_BELOW__"
WORK=""
cleanup() {
  [ -n "${WORK:-}" ] && [ -d "$WORK" ] && rm -rf -- "$WORK"
}
trap cleanup EXIT HUP INT TERM

fail() {
  echo "自解压安装失败：$*" >&2
  exit 1
}

[ -r "$SELF" ] || fail "无法读取安装器文件：$SELF"
command -v tar >/dev/null 2>&1 || fail "系统缺少 tar 命令"
command -v awk >/dev/null 2>&1 || fail "系统缺少 awk 命令"
command -v mktemp >/dev/null 2>&1 || fail "系统缺少 mktemp 命令"
PAYLOAD_LINE="$(awk -v marker="$MARKER" '$0 == marker { print NR + 1; exit }' "$SELF")"
[ -n "$PAYLOAD_LINE" ] || fail "安装器载荷标记缺失，文件可能下载不完整"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/material-balancer-installer.XXXXXX")"
tail -n +"$PAYLOAD_LINE" "$SELF" | tar -xzf - -C "$WORK" || fail "安装包解压失败"

INSTALL_SCRIPT="$(find "$WORK" -maxdepth 3 -type f -name install.sh -print -quit)"
[ -n "$INSTALL_SCRIPT" ] || fail "压缩包中缺少 install.sh"

bash "$INSTALL_SCRIPT" --from-run "$@"
exit $?

__MATERIAL_BALANCER_PAYLOAD_BELOW__
