#!/bin/bash
# Linux 安装产物验收：GLIBC、Electron 版本、SUID、.run 自解压安装/卸载。
# 由 CI 在 Linux x64 runner 上执行；不会触碰系统级目录（全部使用 --prefix）。
set -Eeuo pipefail

ROOT="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
MAX_GLIBC="2.25"
TMP="$(mktemp -d)"
trap 'rm -rf -- "$TMP"' EXIT

fail() {
  echo "验收失败：$*" >&2
  exit 1
}

version_gt() {
  [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | tail -n1)" = "$1" ] && [ "$1" != "$2" ]
}

check_glibc() {
  local app_dir="$1"
  command -v readelf >/dev/null 2>&1 || fail "runner 缺少 readelf"
  local max="" f versions
  for f in "$app_dir/material-balancer" "$app_dir"/lib*.so* "$app_dir/chrome-sandbox" "$app_dir/chrome_crashpad_handler"; do
    [ -f "$f" ] || continue
    versions="$(readelf --version-info "$f" 2>/dev/null | grep -oE 'GLIBC_[0-9]+\.[0-9]+' | sed 's/GLIBC_//' | sort -Vu || true)"
    [ -n "$versions" ] || continue
    local current
    current="$(printf '%s\n' "$versions" | tail -n1)"
    if [ -z "$max" ] || version_gt "$current" "$max"; then max="$current"; fi
  done
  [ -n "$max" ] || fail "无法读取 GLIBC 版本需求"
  echo "最高 GLIBC 依赖：$max（上限 $MAX_GLIBC）"
  if version_gt "$max" "$MAX_GLIBC"; then
    fail "GLIBC 依赖 $max 超过麒麟兼容上限 $MAX_GLIBC"
  fi
}

for tarball in dist/*linux-*.tar.gz; do
  [ -f "$tarball" ] || fail "没有找到 Linux tar.gz"
  arch="$(basename "$tarball" | sed -n 's/.*linux-\(x64\|arm64\)\.tar\.gz/\1/p')"
  [ -n "$arch" ] || fail "无法从文件名识别架构：$tarball"
  case_dir="$TMP/$arch"
  mkdir -p "$case_dir/unpack" "$case_dir/home" "$case_dir/prefix" "$case_dir/run-prefix"
  tar -xzf "$tarball" -C "$case_dir/unpack"
  app_src="$(find "$case_dir/unpack" -maxdepth 1 -mindepth 1 -type d -print -quit)"
  [ -n "$app_src" ] || fail "tar.gz 结构异常"

  echo "== 检查 Linux $arch =="
  [ -x "$app_src/material-balancer" ] || fail "主程序不可执行"
  [ -f "$app_src/install.sh" ] || fail "缺少 install.sh"
  # 普通用户解包时 GNU tar 会主动剥离 SUID，必须检查归档元数据而不是解包结果
  tar tvzf "$tarball" | grep '/chrome-sandbox$' | grep -q 'rws' ||
    fail "tar 归档内 chrome-sandbox 不是 4755"
  grep -aq 'Electron/33\.4\.11' "$app_src/material-balancer" || fail "Linux 产物未使用兼容版 Electron 33.4.11"
  check_glibc "$app_src"

  HOME="$case_dir/home" bash "$app_src/install.sh" \
    --prefix "$case_dir/prefix" --no-desktop --skip-runtime-check
  [ -x "$case_dir/prefix/material-balancer" ] || fail "一键安装后主程序缺失"
  [ -f "$case_dir/prefix/resources/app.asar" ] || fail "一键安装后 app.asar 缺失"
  [ "$(stat -c '%a' "$case_dir/prefix/chrome-sandbox")" = "755" ] || fail "用户安装不应保留 SUID"

  # 实际启动自检（仅当前 runner 架构可执行）
  host_arch="$(uname -m)"
  if { [ "$arch" = "x64" ] && { [ "$host_arch" = "x86_64" ] || [ "$host_arch" = "amd64" ]; }; } ||
    { [ "$arch" = "arm64" ] && [ "$host_arch" = "aarch64" ]; }; then
    if command -v xvfb-run >/dev/null 2>&1; then
      self_test="$(
        xvfb-run -a env MB_DISABLE_GPU=1 \
          "$case_dir/prefix/material-balancer" --no-sandbox --self-test 2>&1 || true
      )"
      printf '%s\n' "$self_test"
      printf '%s\n' "$self_test" | grep -q '^MATERIAL_BALANCER_SELF_TEST=' ||
        fail "打包应用启动自检失败"
      printf '%s\n' "$self_test" | grep -q '"ok":true' ||
        fail "打包应用自检 ok 不为 true"
      # 真实 A4 PDF 渲染（含内置中文字体注入）必须成功
      printf '%s\n' "$self_test" | grep -q '"pdfOk":true' ||
        fail "打包应用 PDF 渲染自检未通过"
      printf '%s\n' "$self_test" | grep -q '"fontPackaged":true' ||
        fail "打包产物缺少内置中文字体"
    else
      echo "未安装 xvfb-run，跳过 GUI 启动自检"
    fi
  fi

  bash "$case_dir/prefix/install.sh" --uninstall --prefix "$case_dir/prefix" --no-desktop
  [ ! -e "$case_dir/prefix" ] || fail "卸载后安装目录仍存在"

  # 失败回滚：包内放一个名为 bin 的普通文件，切换完成后 mkdir "$DEST/bin" 必然失败
  echo "== 检查失败回滚（Linux $arch）=="
  rollback_pkg="$case_dir/rollback-pkg"
  mkdir -p "$rollback_pkg"
  cp -a "$app_src/." "$rollback_pkg/"
  printf 'not-a-directory' > "$rollback_pkg/bin"

  if HOME="$case_dir/home" bash "$rollback_pkg/install.sh" \
    --prefix "$case_dir/rb-fresh" --no-desktop --skip-runtime-check >"$case_dir/rb1.log" 2>&1; then
    fail "注入失败后安装仍返回成功"
  fi
  [ ! -e "$case_dir/rb-fresh" ] || fail "全新安装失败后残留了半成品目录"
  grep -q '安装失败' "$case_dir/rb1.log" || fail "失败时未输出可诊断的错误信息"

  HOME="$case_dir/home" bash "$app_src/install.sh" \
    --prefix "$case_dir/rb-upgrade" --no-desktop --skip-runtime-check >/dev/null
  printf 'old-version' > "$case_dir/rb-upgrade/marker.txt"
  if HOME="$case_dir/home" bash "$rollback_pkg/install.sh" \
    --prefix "$case_dir/rb-upgrade" --no-desktop --skip-runtime-check >"$case_dir/rb2.log" 2>&1; then
    fail "升级注入失败后仍返回成功"
  fi
  [ -f "$case_dir/rb-upgrade/marker.txt" ] || fail "升级失败后旧版本未被回滚"
  grep -q '回滚到安装前版本' "$case_dir/rb2.log" || fail "升级失败时未提示回滚"

  # 未安装时卸载必须明确提示并以 0 退出（不触碰系统目录）
  if [ ! -e /opt/material-balancer ] && [ ! -e /opt/物资均衡分配工具 ]; then
    HOME="$case_dir/home" bash "$app_src/install.sh" uninstall --no-desktop --skip-runtime-check \
      >"$case_dir/none.log" 2>&1 || fail "未安装时卸载返回了非 0 退出码"
    grep -q '未检测到已安装的程序' "$case_dir/none.log" || fail "未安装时卸载未给出明确提示"
  fi

  run_file="${tarball%.tar.gz}-installer.run"
  [ -f "$run_file" ] || fail "缺少自解压安装器：$run_file"
  [ -x "$run_file" ] || fail "自解压安装器不可执行"
  marker_line="$(awk '/^__MATERIAL_BALANCER_PAYLOAD_BELOW__$/{print NR; exit}' "$run_file")"
  [ -n "$marker_line" ] || fail ".run 载荷标记缺失"
  head -n "$marker_line" "$run_file" | bash -n || fail ".run 头部 shell 语法错误"

  bash "$run_file" --prefix "$case_dir/run-prefix" --no-desktop --skip-runtime-check
  [ -x "$case_dir/run-prefix/material-balancer" ] || fail ".run 安装后主程序缺失"
  bash "$run_file" --uninstall --prefix "$case_dir/run-prefix" --no-desktop
  [ ! -e "$case_dir/run-prefix" ] || fail ".run 卸载失败"
done

for deb in dist/*linux-*.deb; do
  [ -f "$deb" ] || fail "没有找到 Linux deb"
  echo "== 检查 deb：$(basename "$deb") =="
  control="$(dpkg-deb -f "$deb")"
  echo "$control" | grep -q '^Package: material-balancer$' || fail "deb Package 字段异常"
  echo "$control" | grep -q '^Maintainer: .*<.*@.*>' || fail "deb Maintainer 不是标准 Name <email>"
  dpkg-deb -c "$deb" | grep 'chrome-sandbox$' | grep -q 'rws' ||
    fail "deb 归档内 chrome-sandbox 不是 4755"
  extract="$TMP/deb-$(basename "$deb")"
  dpkg-deb -x "$deb" "$extract"
  helper="$(find "$extract" -name chrome-sandbox -type f -print -quit)"
  [ -n "$helper" ] || fail "deb 内缺少 chrome-sandbox"
done

echo "Linux 安装器验收全部通过。"
