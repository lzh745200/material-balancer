#!/bin/bash
# deb 卸载后刷新桌面数据库；任何失败都不能阻塞 dpkg 卸载。
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
fi
exit 0
