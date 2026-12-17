#!/bin/bash
# 物资均衡分配工具 · 麒麟 / Linux 一键安装器
#
# 重要：麒麟 V10 的 kylin-installer 图形安装器存在已知 Python 缺陷
# （UnboundLocalError: local variable 'deb' referenced before assignment）。
# 本脚本与 .run 自解压安装器完全不调用 kylin-installer，直接用文件和权限 API 安装，
# 因此不会触发该错误。deb 仅保留给 `sudo apt install ./xxx.deb` 命令行场景。
#
# 用法：
#   bash install.sh                  # 普通用户：安装到 ~/.local/opt/material-balancer
#   sudo bash install.sh             # 系统级：安装到 /opt/material-balancer
#   sudo bash install.sh uninstall   # 卸载程序（保留用户项目与草稿）
#   bash install.sh --help
#
# 仅供自动化测试：--prefix DIR --no-desktop --skip-runtime-check
set -Eeuo pipefail

APP_ID="material-balancer"
APP_NAME="物资均衡分配工具"
MIN_GLIBC="2.25"
MODE="install"
SCOPE="auto"
PREFIX_OVERRIDE=""
NO_DESKTOP=0
SKIP_RUNTIME_CHECK=0
SRC="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"

BACKUP=""
INSTALL_COMMITTED=0
DEST_CREATED=0

on_error() {
  local code=$?
  # 防止回滚过程中的二次失败再次触发本 trap 造成递归
  trap - ERR
  echo >&2
  echo "安装失败（退出码 $code，脚本第 $1 行）。" >&2
  if [ "$INSTALL_COMMITTED" = "0" ]; then
    if [ -n "${DEST:-}" ] && [ -n "$BACKUP" ] && [ -e "$BACKUP" ]; then
      echo "正在回滚到安装前版本……" >&2
      rm -rf -- "$DEST" 2>/dev/null || true
      mv -- "$BACKUP" "$DEST" 2>/dev/null || true
    elif [ "$DEST_CREATED" = "1" ] && [ -n "${DEST:-}" ] && [ "$DEST" != "/" ]; then
      # 本次是全新安装且没有旧版本可回滚：清掉已切换的半成品，避免留下不可用的残留目录
      echo "正在清理本次未完成的安装目录……" >&2
      rm -rf -- "$DEST" 2>/dev/null || true
    fi
  fi
  echo "请复制以上错误信息用于排查。" >&2
  exit "$code"
}
trap 'on_error $LINENO' ERR

die() {
  echo "错误：$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
物资均衡分配工具 · 一键安装器

用法：
  bash install.sh                 普通用户安装（无需 root，推荐）
  sudo bash install.sh            系统级安装到 /opt/material-balancer
  bash install.sh uninstall       卸载当前用户安装
  sudo bash install.sh uninstall  卸载系统级安装

选项：
  --user              强制用户级安装（默认）
  --system            强制系统级安装（需要 sudo/root）
  --prefix DIR        自定义安装目录（自动化测试用）
  --no-desktop        不创建桌面与开始菜单快捷方式
  --skip-runtime-check 跳过架构、依赖与启动自检（仅打包测试用）
  -h, --help          显示本帮助

说明：
  麒麟 V10 双击 deb 出现的 UnboundLocalError 来自系统 kylin-installer，
  本脚本与该图形安装器无关，因此可作为稳定的一键安装入口。
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    uninstall|--uninstall|-u) MODE="uninstall"; shift ;;
    --user) SCOPE="user"; shift ;;
    --system) SCOPE="system"; shift ;;
    --prefix)
      [ "$#" -ge 2 ] || die "--prefix 缺少目录参数"
      PREFIX_OVERRIDE="$2"
      shift 2
      ;;
    --prefix=*)
      PREFIX_OVERRIDE="${1#--prefix=}"
      shift
      ;;
    --no-desktop) NO_DESKTOP=1; shift ;;
    --skip-runtime-check|--no-self-test) SKIP_RUNTIME_CHECK=1; shift ;;
    --from-run) shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; break ;;
    *) die "未知参数：$1（使用 --help 查看用法）" ;;
  esac
done

[ "$(uname -s 2>/dev/null || true)" = "Linux" ] || {
  [ "$SKIP_RUNTIME_CHECK" = "1" ] || die "此安装器仅支持 Linux / 麒麟系统"
}

EUID_VALUE="${EUID:-$(id -u)}"
SCOPE_AUTO=0
if [ "$SCOPE" = "auto" ]; then
  SCOPE_AUTO=1
  if [ "$EUID_VALUE" -eq 0 ]; then SCOPE="system"; else SCOPE="user"; fi
fi

TARGET_USER="$(id -un)"
TARGET_HOME="${HOME:-}"
if [ "$EUID_VALUE" -eq 0 ] && [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
  TARGET_USER="${SUDO_USER}"
  TARGET_HOME="$(getent passwd "$TARGET_USER" 2>/dev/null | cut -d: -f6 || true)"
  [ -n "$TARGET_HOME" ] || die "无法确定用户 $TARGET_USER 的主目录"
fi
[ -n "$TARGET_HOME" ] || die "无法确定当前用户主目录"

# 卸载时按「实际存在哪一份安装」决定作用域：
# sudo 卸载用户级安装（或系统级根本不存在）时，不能误删/漏删后还报「卸载完成」
if [ "$MODE" = "uninstall" ] && [ "$SCOPE_AUTO" = "1" ] && [ -z "$PREFIX_OVERRIDE" ]; then
  system_exists=0
  user_exists=0
  [ -e "/opt/material-balancer" ] && system_exists=1
  [ -e "/opt/物资均衡分配工具" ] && system_exists=1
  [ -e "$TARGET_HOME/.local/opt/material-balancer" ] && user_exists=1
  [ -e "$TARGET_HOME/.local/opt/物资均衡分配工具" ] && user_exists=1
  if [ "$system_exists" = "1" ]; then
    SCOPE="system"
  elif [ "$user_exists" = "1" ]; then
    SCOPE="user"
    [ "$EUID_VALUE" -ne 0 ] || die "检测到用户级安装（$TARGET_HOME/.local/opt），请去掉 sudo：bash $0 uninstall"
  else
    echo "未检测到已安装的程序（系统级 /opt 与用户级 ~/.local/opt 均不存在），无需卸载。"
    exit 0
  fi
fi

if [ -n "$PREFIX_OVERRIDE" ]; then
  SCOPE="custom"
  case "$PREFIX_OVERRIDE" in
    /*) ;;
    *) PREFIX_OVERRIDE="$PWD/$PREFIX_OVERRIDE" ;;
  esac
  PREFIX_PARENT="$(dirname -- "$PREFIX_OVERRIDE")"
  mkdir -p -- "$PREFIX_PARENT"
  DEST="$(cd -P -- "$PREFIX_PARENT" && pwd)/$(basename -- "$PREFIX_OVERRIDE")"
  BIN_DIR="$DEST/bin"
  APPS_DIR=""
elif [ "$SCOPE" = "system" ]; then
  [ "$EUID_VALUE" -eq 0 ] || die "系统级安装需要管理员权限，请使用：sudo bash $0"
  DEST="/opt/material-balancer"
  BIN_DIR="/usr/local/bin"
  APPS_DIR="/usr/share/applications"
else
  [ "$EUID_VALUE" -ne 0 ] || die "用户级安装请勿使用 sudo：bash $0"
  DEST="$TARGET_HOME/.local/opt/material-balancer"
  BIN_DIR="$TARGET_HOME/.local/bin"
  APPS_DIR="$TARGET_HOME/.local/share/applications"
fi

[ -n "$DEST" ] && [ "$DEST" != "/" ] || die "非法的安装目录"

desktop_dirs() {
  local out=()
  [ -n "$APPS_DIR" ] && out+=("$APPS_DIR")
  local desktop_dir=""
  if [ "$EUID_VALUE" -eq 0 ] && [ "$TARGET_USER" != "root" ]; then
    desktop_dir="$(sudo -u "$TARGET_USER" env HOME="$TARGET_HOME" xdg-user-dir DESKTOP 2>/dev/null || true)"
  elif command -v xdg-user-dir >/dev/null 2>&1; then
    desktop_dir="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
  fi
  if [ -z "$desktop_dir" ] || [ "$desktop_dir" = "$TARGET_HOME" ]; then
    for candidate in "$TARGET_HOME/桌面" "$TARGET_HOME/Desktop"; do
      if [ -d "$candidate" ]; then desktop_dir="$candidate"; break; fi
    done
  fi
  if [ -n "$desktop_dir" ] && [ "$desktop_dir" != "/" ]; then
    out+=("$desktop_dir")
  fi
  if [ "${#out[@]}" -gt 0 ]; then
    printf '%s\n' "${out[@]}"
  fi
}

remove_shortcuts() {
  local dir
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    rm -f -- "$dir/material-balancer.desktop" "$dir/物资均衡分配工具.desktop" 2>/dev/null || true
  done < <(desktop_dirs)
}

remove_bin_link() {
  local link="$1/material-balancer"
  if [ -L "$link" ]; then
    local target
    target="$(readlink "$link" 2>/dev/null || true)"
    case "$target" in
      "$DEST/material-balancer"|"/opt/material-balancer/material-balancer"|"$HOME/.local/opt/material-balancer/material-balancer"|"$HOME/.local/opt/物资均衡分配工具/material-balancer")
        rm -f -- "$link"
        ;;
    esac
  fi
}

do_uninstall() {
  if [ "$SCOPE" = "system" ] && [ "$EUID_VALUE" -ne 0 ]; then
    die "卸载系统级安装需要：sudo bash $0 uninstall"
  fi

  local dirs=("$DEST")
  if [ "$SCOPE" != "custom" ]; then
    if [ "$SCOPE" = "system" ]; then
      dirs+=("/opt/material-balancer" "/opt/物资均衡分配工具")
    else
      dirs+=("$TARGET_HOME/.local/opt/material-balancer" "$TARGET_HOME/.local/opt/物资均衡分配工具")
    fi
  fi

  local d removed=0
  for d in "${dirs[@]}"; do
    [ -n "$d" ] && [ "$d" != "/" ] || continue
    if [ -e "$d" ] || [ -L "$d" ]; then
      echo "移除 $d"
      rm -rf -- "$d"
      removed=$((removed + 1))
    fi
  done

  if [ "$SCOPE" != "custom" ]; then
    remove_shortcuts
  fi
  remove_bin_link "$BIN_DIR"
  if [ "$SCOPE" = "system" ]; then
    remove_bin_link "/usr/local/bin"
  fi
  if command -v update-desktop-database >/dev/null 2>&1 && [ -n "$APPS_DIR" ]; then
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
  fi

  if [ "$removed" = "0" ]; then
    echo "未检测到可移除的安装目录（$DEST 不存在），快捷方式与命令入口已尝试清理。"
  else
    echo "卸载完成。项目文件、草稿与最近记录均保留在用户目录中。"
  fi
  exit 0
}

if [ "$MODE" = "uninstall" ]; then
  do_uninstall
fi

# ---------- 安装前检查 ----------

for required in material-balancer resources/app.asar chrome-sandbox; do
  [ -e "$SRC/$required" ] || die "安装包不完整，缺少：$required"
done
[ -f "$SRC/material-balancer" ] || die "主程序缺失：$SRC/material-balancer"

detect_binary_arch() {
  local magic machine
  magic="$(od -An -tx1 -N4 "$SRC/material-balancer" 2>/dev/null | tr -d ' \n')"
  [ "$magic" = "7f454c46" ] || { echo "unknown"; return; }
  machine="$(od -An -tu2 -j18 -N2 "$SRC/material-balancer" 2>/dev/null | tr -d '[:space:]')"
  case "$machine" in
    62) echo "x64" ;;
    183) echo "arm64" ;;
    *) echo "unknown" ;;
  esac
}

normalize_arch() {
  case "$1" in
    x86_64|amd64) echo "x64" ;;
    aarch64|arm64) echo "arm64" ;;
    *) echo "$1" ;;
  esac
}

version_ge() {
  [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]
}

check_runtime_prerequisites() {
  local host_arch package_arch glibc_version missing package_hint missing_packages
  host_arch="$(normalize_arch "$(uname -m)")"
  package_arch="$(detect_binary_arch)"

  if [ "$package_arch" != "unknown" ] && [ "$host_arch" != "$package_arch" ]; then
    die "安装包架构为 $package_arch，当前电脑为 $host_arch。请下载对应架构的安装包。"
  fi

  glibc_version="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}' || true)"
  if [ -z "$glibc_version" ] && command -v ldd >/dev/null 2>&1; then
    glibc_version="$(ldd --version 2>/dev/null | awk 'NR==1{print $NF; exit}' || true)"
  fi
  if [ -n "$glibc_version" ] && ! version_ge "$glibc_version" "$MIN_GLIBC"; then
    die "系统 GLIBC 为 $glibc_version，应用至少需要 $MIN_GLIBC。请升级到麒麟 V10 SP1/SP2 或更新版本。"
  fi

  if command -v ldd >/dev/null 2>&1; then
    missing="$(ldd "$SRC/material-balancer" 2>&1 | awk '/not found/{print $1}' | sort -u || true)"
    if [ -n "$missing" ]; then
      missing_packages=""
      while IFS= read -r lib; do
        [ -n "$lib" ] || continue
        case "$lib" in
          libgtk-3.so.0) package_hint="libgtk-3-0" ;;
          libnss3.so) package_hint="libnss3" ;;
          libnssutil3.so) package_hint="libnss3" ;;
          libsmime3.so) package_hint="libnss3" ;;
          libasound.so.2) package_hint="libasound2" ;;
          libgbm.so.1) package_hint="libgbm1" ;;
          libxss.so.1) package_hint="libxss1" ;;
          libatk-1.0.so.0) package_hint="libatk1.0-0" ;;
          libatk-bridge-2.0.so.0) package_hint="libatk-bridge2.0-0" ;;
          libatspi.so.0) package_hint="libatspi2.0-0" ;;
          libcups.so.2) package_hint="libcups2" ;;
          libdrm.so.2) package_hint="libdrm2" ;;
          libxkbcommon.so.0) package_hint="libxkbcommon0" ;;
          libXcomposite.so.1) package_hint="libxcomposite1" ;;
          libXdamage.so.1) package_hint="libxdamage1" ;;
          libXrandr.so.2) package_hint="libxrandr2" ;;
          libpango-1.0.so.0) package_hint="libpango-1.0-0" ;;
          libcairo.so.2) package_hint="libcairo2" ;;
          *) package_hint="$lib" ;;
        esac
        missing_packages="$missing_packages $package_hint"
      done <<< "$missing"
      missing_packages="$(printf '%s\n' $missing_packages | sort -u | tr '\n' ' ' | sed 's/ $//')"
      die "缺少运行库：$missing。可尝试：sudo apt install $missing_packages"
    fi
  fi

  if command -v dpkg-query >/dev/null 2>&1; then
    local kylin_installer_version
    kylin_installer_version="$(dpkg-query -W -f='${Version}' kylin-installer 2>/dev/null || true)"
    if [ -n "$kylin_installer_version" ]; then
      echo "检测到麒麟图形安装器 kylin-installer $kylin_installer_version。"
      echo "本安装流程不会调用它，因此不会出现 local variable 'deb' 报错。"
    fi
  fi
}

echo "物资均衡分配工具 · 一键安装"
echo "安装目录：$DEST"
if [ "$SKIP_RUNTIME_CHECK" = "0" ]; then
  check_runtime_prerequisites
else
  echo "已跳过架构/依赖/启动自检（测试模式）。"
fi

# ---------- 先复制到同文件系统暂存目录，校验通过后再切换 ----------

PARENT="$(dirname -- "$DEST")"
mkdir -p -- "$PARENT"
STAGE="$(mktemp -d "$PARENT/.${APP_ID}.install.XXXXXX")"
STAGE_APP="$STAGE/app"

cleanup_stage() {
  # 退出清理失败（只读文件系统、权限不足等）绝不能把已经成功的安装改判为失败：
  # 关掉 ERR trap 并吞掉清理错误，保留脚本原本的退出码
  trap - ERR
  if [ -n "${STAGE:-}" ] && [ -d "$STAGE" ]; then
    rm -rf -- "$STAGE" 2>/dev/null || true
  fi
}
trap 'cleanup_stage' EXIT

cp -a -- "$SRC/." "$STAGE_APP/"
chmod 0755 "$STAGE_APP/material-balancer" "$STAGE_APP/chrome-sandbox" 2>/dev/null || true

if [ "$SCOPE" = "system" ]; then
  chown -R root:root "$STAGE_APP"
  chmod 4755 "$STAGE_APP/chrome-sandbox" 2>/dev/null || true
  chmod 0755 "$STAGE"
else
  chmod 0755 "$STAGE" 2>/dev/null || true
  chmod 0755 "$STAGE_APP/chrome-sandbox" 2>/dev/null || true
fi

run_self_test() {
  [ "$SKIP_RUNTIME_CHECK" = "0" ] || return 0
  if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
    echo "提示：当前没有图形会话，跳过启动自检。安装完成后请在桌面环境运行一次。"
    return 0
  fi
  command -v timeout >/dev/null 2>&1 || {
    echo "提示：系统缺少 timeout，跳过启动自检。"
    return 0
  }

  local output=""
  local runtime_dir="${XDG_RUNTIME_DIR:-/run/user/$(id -u "$TARGET_USER" 2>/dev/null || echo 0)}"
  # 不存在的 XDG_RUNTIME_DIR 会让 Chromium 启动失败，进而误判应用不可用；
  # 只有目录真实存在时才透传（用 ${arr[@]+...} 兼容 bash 4.2 的 set -u）
  local runtime_env=()
  [ -d "$runtime_dir" ] && runtime_env=(XDG_RUNTIME_DIR="$runtime_dir")

  if [ "$EUID_VALUE" -eq 0 ] && [ "$TARGET_USER" != "root" ]; then
    output="$(sudo -u "$TARGET_USER" env \
      HOME="$TARGET_HOME" \
      DISPLAY="${DISPLAY:-}" \
      XAUTHORITY="${XAUTHORITY:-$TARGET_HOME/.Xauthority}" \
      WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-}" \
      ${runtime_env[@]+"${runtime_env[@]}"} \
      MB_DISABLE_GPU=1 \
      timeout 25 "$STAGE_APP/material-balancer" --self-test 2>&1 || true)"
  fi

  # sudo 不可用、被策略拒绝或目标用户无法访问显示时，退回当前身份再试一次，
  # 避免「应用本身可用、仅仅因为切换身份失败」而中止安装
  if ! printf '%s\n' "$output" | grep -q '^MATERIAL_BALANCER_SELF_TEST='; then
    output="$(env \
      HOME="$TARGET_HOME" \
      MB_DISABLE_GPU=1 \
      ${runtime_env[@]+"${runtime_env[@]}"} \
      timeout 25 "$STAGE_APP/material-balancer" --self-test 2>&1 || true)"
  fi

  if ! printf '%s\n' "$output" | grep -q '^MATERIAL_BALANCER_SELF_TEST='; then
    echo "启动自检失败，安装已停止（旧版本保持不变）：" >&2
    printf '%s\n' "$output" >&2
    echo >&2
    echo "请将以上输出反馈给维护者；如为旧版麒麟，请先确认 GLIBC >= $MIN_GLIBC。" >&2
    exit 1
  fi
  local self_test_line
  self_test_line="$(printf '%s\n' "$output" | sed -n 's/^MATERIAL_BALANCER_SELF_TEST=//p' | tail -n1)"
  # 自检报告里的 ok 字段才是真正的结论（资源/内置字体缺失时为 false 且进程退出码 1）；
  # 只检查标记行存在会把 ok:false 误报成「自检通过」
  case "$self_test_line" in
    *'"ok":true'*) ;;
    *)
      echo "启动自检失败（ok 不为 true），安装已停止（旧版本保持不变）：" >&2
      printf '%s\n' "$self_test_line" >&2
      exit 1
      ;;
  esac
  echo "启动自检通过：$self_test_line"
  # PDF 渲染只作诊断：失败不阻止安装，但要让用户知道导出 PDF 可能不可用
  case "$self_test_line" in
    *'"pdfOk":false'*)
      echo "提示：PDF 渲染自检未通过，导出 PDF 可能不可用（其余功能不受影响）。" >&2
      ;;
  esac
}

run_self_test

# 原子切换：先移走旧目录，失败则回滚
if [ -e "$DEST" ] || [ -L "$DEST" ]; then
  BACKUP="$PARENT/.${APP_ID}.previous.$$"
  # 同名残留（例如上次异常中断）会让 mv 把 DEST 挪进该目录，必须先清掉
  rm -rf -- "$BACKUP"
  mv -- "$DEST" "$BACKUP"
fi
if ! mv -- "$STAGE_APP" "$DEST"; then
  if [ -n "$BACKUP" ] && [ -e "$BACKUP" ]; then mv -- "$BACKUP" "$DEST"; fi
  die "无法写入安装目录：$DEST"
fi
# 没有旧版本可回滚时标记「本次新建」，失败路径据此清理半成品
[ -n "$BACKUP" ] || DEST_CREATED=1

# 兼容从 v1.1.2 及更早的中文目录升级
if [ "$SCOPE" = "system" ] && [ -d "/opt/物资均衡分配工具" ]; then
  rm -rf -- "/opt/物资均衡分配工具"
elif [ "$SCOPE" = "user" ] && [ -d "$TARGET_HOME/.local/opt/物资均衡分配工具" ]; then
  rm -rf -- "$TARGET_HOME/.local/opt/物资均衡分配工具"
fi

# ---------- 命令入口与桌面快捷方式 ----------

mkdir -p -- "$BIN_DIR"
ln -sfn -- "$DEST/material-balancer" "$BIN_DIR/material-balancer"

write_desktop_file() {
  local file="$1"
  # 用 printf 逐行输出：安装路径含 $ 或反引号时，未引用的 heredoc 会把它当变量展开，
  # 写出被截断的 Exec/Icon，快捷方式直接失效
  {
    printf '%s\n' '[Desktop Entry]'
    printf '%s\n' 'Type=Application'
    printf '%s\n' 'Version=1.0'
    printf 'Name=%s\n' "$APP_NAME"
    printf 'Name[zh_CN]=%s\n' "$APP_NAME"
    printf '%s\n' 'Comment=将物资清单公平分配给人员并生成 A4 签字表格（完全离线）'
    printf 'Exec="%s/material-balancer"\n' "$DEST"
    printf 'TryExec=%s/material-balancer\n' "$DEST"
    printf 'Icon=%s/resources/icon.png\n' "$DEST"
    printf '%s\n' 'Terminal=false'
    printf '%s\n' 'Categories=Office;Utility;'
    printf '%s\n' 'StartupNotify=true'
    printf '%s\n' 'StartupWMClass=material-balancer'
  } > "$file"
}

install_shortcuts() {
  [ "$NO_DESKTOP" = "0" ] || return 0
  [ -n "$APPS_DIR" ] || return 0

  mkdir -p -- "$APPS_DIR"
  write_desktop_file "$APPS_DIR/material-balancer.desktop"
  chmod 0644 "$APPS_DIR/material-balancer.desktop"

  local desktop_dir=""
  if [ "$EUID_VALUE" -eq 0 ] && [ "$TARGET_USER" != "root" ]; then
    desktop_dir="$(sudo -u "$TARGET_USER" env HOME="$TARGET_HOME" xdg-user-dir DESKTOP 2>/dev/null || true)"
  elif command -v xdg-user-dir >/dev/null 2>&1; then
    desktop_dir="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
  fi
  if [ -z "$desktop_dir" ] || [ "$desktop_dir" = "$TARGET_HOME" ]; then
    for candidate in "$TARGET_HOME/桌面" "$TARGET_HOME/Desktop"; do
      if [ -d "$candidate" ]; then desktop_dir="$candidate"; break; fi
    done
  fi
  if [ -n "$desktop_dir" ] && [ "$desktop_dir" != "/" ]; then
    mkdir -p -- "$desktop_dir"
    write_desktop_file "$desktop_dir/material-balancer.desktop"
    chmod 0755 "$desktop_dir/material-balancer.desktop"
    if [ "$EUID_VALUE" -eq 0 ] && [ "$TARGET_USER" != "root" ]; then
      chown "$TARGET_USER:" "$desktop_dir/material-balancer.desktop" 2>/dev/null || true
      sudo -u "$TARGET_USER" gio set "$desktop_dir/material-balancer.desktop" metadata::trusted true >/dev/null 2>&1 || true
    else
      gio set "$desktop_dir/material-balancer.desktop" metadata::trusted true >/dev/null 2>&1 || true
    fi
  fi

  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
  fi
}

install_shortcuts

INSTALL_COMMITTED=1
if [ -n "$BACKUP" ] && [ -e "$BACKUP" ]; then
  rm -rf -- "$BACKUP"
fi

echo
echo "安装完成。"
echo "  - 启动：桌面或开始菜单中的「$APP_NAME」"
echo "  - 命令：$DEST/material-balancer"
echo "  - 诊断：$DEST/material-balancer --self-test"
echo "  - 卸载：sudo bash \"$DEST/install.sh\" uninstall（用户级安装去掉 sudo）"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "  提示：$BIN_DIR 不在 PATH 中，可直接使用上面的完整路径。" ;;
esac
