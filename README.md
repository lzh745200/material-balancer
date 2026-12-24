# 物资均衡分配工具（material-balancer）

将一份物资清单（名称 + 单价 + 数量）尽可能公平地分配给若干人员，并生成可打印的 A4 签字表格。
**完全离线运行**，支持 **Windows x64** 与 **麒麟 V10 / Linux x64、ARM64**。

> 📚 文档导航：
> [使用手册](docs/使用手册.md)（安装 / 上手 / 功能 / FAQ，面向使用者）·
> [麒麟安装与故障排查](docs/麒麟V10安装与故障排查.md)（deb 安装器报错根因与一键安装验收）·
> [项目文件结构说明](docs/项目文件结构说明.md)（大白话讲解每个目录职责与「改哪儿」速查表）·
> [系统介绍 PPT](docs/系统介绍.pptx)（44 页演示文稿，可用 `npm run ppt` 重新生成）。


## 功能特性

- **物资管理**：逐条录入（名称 / 单价 / 数量）、编辑、删除、排序、**名称搜索**；名称输入框自动增高换行，长名称可完整查看，表格中长名称同样完整换行不截断；支持从 **CSV / Excel(.xlsx)** 批量导入（兼容有无表头、GBK 编码、名称含逗号引号、全角数字）。
- **人员管理**：逐个添加或从 **txt / CSV / Excel(.xlsx)** 导入（每行一个姓名，自动去重去空行、自动跳过表头），支持改名 / 删除 / 排序；同名会被拦截。
- **自动均衡分配**，三种策略（计算在 **Web Worker** 中执行，界面不冻结，显示进度并可随时取消）：
  - **贪心均衡**：LPT 贪心（单价降序 → 分给当前总价最低者），O(n log n)；
  - **贪心 + 优化（推荐）**：贪心基础上做「单件移动 + 两件交换」局部搜索，直到无法继续缩小差距；优化目标可选 **最小化最大差值**（默认）或 **最小化方差**（更均匀）；
  - **随机模式**：抽奖式，多次随机重启取最优，均衡与随机兼顾。
- **分配偏好**（设置对话框，会话级）：
  - **允许剩余**：每人不超过上限（默认人均价值，可自定义每人上限），装不下的件留在「未分配池」，可在池与人员卡片间拖拽；池中件记录在方案里，不会把方案误判为失效，重新优化仍遵守上限；
  - **按人排除**：人员卡片上的开关可把某人排除在本轮分配外（统计与导出同步排除）；
  - **锁定 + 重新优化**：点击物资标签锁定归属，「重新优化」在当前方案上继续缩小差距而不重建；
  - 优化轮数 / 优化目标 / 随机重启次数 / 随机种子可调（固定种子可复现结果）。
- **数量拆分**：`笔记本 ×5` 自动拆为 5 件独立参与分配，打印/导出时按人聚合数量。
- **手动调整**：生成后可直接把人员卡片 / 未分配池里的物资标签**拖拽**到其他人员卡片（拖到未分配池即取消分配），统计实时更新。
- **统计与提示**：平均 / 最高 / 最低 / 最大差值 / 标准差 / 未分配件数；差值超过平均值 10% 时提示调整；物资增删后方案自动判定「失效」并提示重新生成。
- **方案历史**：自动保存多个分配方案（上限 30 个，编号不重复），可切换 / 重命名 / 删除。
- **导出与打印**：
  - **打印预览**：工具栏「打印预览」按 A4 横向内容宽度实时渲染发放表，显示密度档位、近似字号、预计页数；可在预览中切换「优先单页 / 优先可读」与页码开关，多页时自动提示重复表头与页码；
  - **A4 横向物资发放表 PDF**（printToPDF，内置思源黑体保证跨平台字体一致；页脚页码「第 X 页 / 共 Y 页」）：标题居中，**制表单位居左、制表时间居右**；左右结构为左侧固定列 **序号 / 姓名**（同一人纵向合并，姓名只出现一次）+ 右侧六列 **物资名称 / 单价 / 数量 / 总计 / 签领 / 备注**（合计八列单行表头）；总计 = 单价 × 数量（该行金额），表末合计行在「数量」列汇总件数、在「总计」列汇总总金额；全表完整实线边框、固定列宽、表头浅底色、金额等宽数字右对齐；每项物资必填单价（两位小数）；**排版偏好**可选「优先单页」（自动收紧字号/行距/内边距尽量放进一页，三档 9pt / 8.3pt / 7.5pt）或「优先可读」（单页不低于约 8.3pt，放不下自动按 8.3pt 分页）；分页时自动附加页脚页码、每页重复表头、人员块按高度分块不跨页（续块标注「（续）」）；导出即可直接打印；
  - **系统打印对话框**（复用同一模板，默认 A4 横向）；
  - **Excel 双表导出**：分配明细（与发放表同八列，序号 / 姓名 / 签领 / 备注纵向合并）+ 按人汇总；
  - **CSV 明细**（同八列，UTF-8 BOM，Excel 直接打开不乱码；已防公式注入）。
- **数据持久化**：项目保存为 `.mproj`（JSON）文件，支持打开 / 保存 / 另存为 / **最近打开列表** / **拖拽打开**；保存前自动写 `.bak` 备份、原子写入防损坏；**草稿自动保存**（防抖 1.5s + 关窗同步兜底），意外关闭后下次启动询问恢复。
- **关窗保护**：有未保存修改时关闭窗口会弹确认，退出前自动保留草稿。
- **撤销 / 重做**：Ctrl+Z / Ctrl+Y（最多 50 步快照 + 48MB 历史内存预算，超限自动淘汰最旧快照），覆盖物资、人员、方案的全部修改。
- **快捷键**：Ctrl+N 新建、Ctrl+O 打开、Ctrl+S 保存、Ctrl+Shift+S 另存为、Ctrl+P 打印（应用菜单）。
- **导入模板**：工具栏一键下载含示例数据的模板（物资表 + 人员名单双 sheet）。
- **其他**：表格标题 / 制表单位 / 备注自定义、货币符号切换（¥ $ € £ 或自定义）。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 框架 | Electron + electron-vite（主进程 / preload / 渲染层一体构建） |
| 界面 | Vue 3 + TypeScript + Pinia + Element Plus（中文语言包） |
| 算法 | 纯 TypeScript（贪心 LPT + 局部搜索 + 种子随机），Vitest 单测 |
| PDF | 隐藏窗口渲染 HTML 模板 → `printToPDF`；内置 Noto Sans SC（OFL 许可） |
| 导入解析 | papaparse（CSV）+ SheetJS（xlsx）+ iconv-lite（GBK 识别） |
| 代码质量 | ESLint（flat config）+ Prettier + vue-tsc 类型检查，CI 三道闸 |
| 打包 | electron-builder（Windows nsis/portable x64；Linux deb/tar.gz/自解压 `installer.run`，x64 + ARM64） |

## 本地开发

```bash
npm install        # 安装依赖（.npmrc 已配置 Electron 国内镜像）
npm run dev        # 开发模式（热更新）
npm test           # 运行全部单元、主进程与组件测试
npm run e2e        # 构建后用 Playwright 驱动真实 Electron 跑关键链路冒烟（11 个环节）
npm run meta:check # 校验文档 / PPT 脚本中的版本号与测试数是否与 package.json、vitest 报告一致
npm run meta:sync  # 按 package.json 版本与最新 vitest 报告同步文档、PPT 脚本并重生成 PPT
npm run lint       # ESLint 检查
npm run typecheck  # TypeScript 类型检查
npm run build      # 构建产物到 out/
npm run ppt        # 重新生成 docs/系统介绍.pptx（44 页）
```

Node.js ≥ 22（CI 使用 22，见 `.nvmrc`）。

## 获取安装包（GitHub Releases）

正式安装包统一发布在 [GitHub Releases](https://github.com/lzh745200/material-balancer/releases/latest)：

- Windows：`material-balancer-1.3.0-win64-setup.exe`、`...-win64-portable.exe`
- Linux x64 / ARM64：
  - `material-balancer-1.3.0-linux-<arch>-installer.run`：**推荐的一键安装器**
  - `...-linux-<arch>.tar.gz`：解压后运行 `install.sh`
  - `...-linux-<arch>.deb`：**仅限** `sudo apt install ./xxx.deb` 命令行安装（x64 机器的 deb 文件名后缀为 `amd64`，ARM64 为 `arm64`）

研发测试构建由 GitHub Actions 自动执行（lint → typecheck → 测试 → 双平台打包 → 安装器验收），tag 推送后才创建正式 Release。

### 麒麟 V10 一键安装（推荐）

> **根因说明**：双击 deb 报 `local variable 'deb' referenced before assignment`，来自麒麟自带的
> `kylin-installer` 图形安装器，不是本应用脚本。任何第三方 deb 都可能触发；应用无法修改系统
> 内部 Python 程序，因此 v1.1.3 起提供完全不经过它的 `.run` 一键安装器。

```bash
# 1. 下载对应架构的 .run（x86_64 → linux-x64；ARM64 → linux-arm64）
# 2. 普通用户安装（无需 root，安装到 ~/.local/opt/material-balancer）
bash material-balancer-1.3.0-linux-arm64-installer.run

# 可选：系统级安装到 /opt/material-balancer（创建所有用户菜单）
sudo bash material-balancer-1.3.0-linux-arm64-installer.run

# 安装器会自动检查架构/GLIBC/依赖、实际启动自检、原子切换，并创建桌面与开始菜单图标
```

**安装链路（v1.1.3 起，v1.1.4 加固）**：

- `.run` 是单文件自解压安装器，只依赖 `bash/tar/awk/mktemp`，**完全不调用 `kylin-installer`**；
- Linux 构建固定 Electron 33.4.11，CI 扫描所有 ELF 文件，最高仅依赖 **GLIBC 2.25**，
  覆盖麒麟 V10 SP1（2.28）及更新版本；v1.1.2 使用 Electron 37，其 GLIBC 2.29 要求会导致
  部分 V10 SP1 启动失败；
- 安装前检查架构、GLIBC 与缺失运行库；先暂存并运行 `--self-test`，通过后才原子替换；
- 图形会话下真实启动自检，失败自动回滚；支持中文 `~/桌面` 与英文 `~/Desktop`；
- **v1.1.4**：升级失败自动回滚到旧版本；全新安装失败会清理半成品目录，不留不可用残留；
  卸载按「实际存在哪一份安装」判定作用域，未安装时明确提示而不是误报「卸载完成」；
  自检新增真实 A4 PDF 渲染探测（`pdfOk`），字体/打印链路异常会给出提示但不阻塞安装；
- 卸载：`bash ~/.local/opt/material-balancer/install.sh --uninstall`
  （系统安装用 `sudo bash /opt/material-balancer/install.sh --uninstall`）。

**验证安装（终端）**：

```bash
~/.local/opt/material-balancer/material-balancer --self-test
echo $?   # 0 且输出 MATERIAL_BALANCER_SELF_TEST={"ok":true,...,"pdfOk":true,...}
```

完整根因、系统侧 deb 安装器修复方式、验收步骤见
[麒麟 V10 安装与故障排查](docs/麒麟V10安装与故障排查.md)。

**沙箱与显示**：

- 系统级安装会把 `chrome-sandbox` 设为 root:root + 4755；用户级安装不保留 SUID，
  应用自动降级 no-sandbox，保证普通用户也能启动；
- 如遇老旧 GPU 白屏或 GPU 进程反复崩溃，可用软件渲染：
  `MB_DISABLE_GPU=1 /opt/material-balancer/material-balancer`（v1.1.4 起同时关闭 GPU 子进程）；
- `deb` 仅供批量部署/命令行使用，切勿双击，否则会进入有缺陷的麒麟图形安装器。

依赖库：`libgtk-3`、`libnss3`、`libxss1`、`libasound2` 等（麒麟 V10 桌面版一般自带）；
PDF / 打印所需中文字体已随包内置，不依赖系统字体。

## 导入格式

- **物资表**（CSV / xlsx）：列 `名称, 单价, 数量`，有表头或无表头均可，数量列可省略（默认 1）；
  单价列按「单价 / 价格 / 金额」优先级识别；全角数字、货币符号、千分位逗号自动处理。
- **人员名单**（txt / CSV / xlsx）：每行一个姓名（xlsx 取第一列），`姓名 / Name` 等表头自动跳过。
- **项目文件**：`.mproj`（JSON），载入时逐条校验，畸形数据自动剔除而不是崩溃；
  人员 > 200、方案 > 30、物资条目或**总件数** > 5000 时直接拒绝并说明原因，不会静默截断。

## 项目结构

```
├─ .github/workflows/build.yml   # CI：质量门禁（lint+typecheck+test）→ 双平台构建 → tag 发 Release
├─ electron-builder.yml          # 通用打包配置（Windows + Linux 基础项）
├─ electron-builder.linux.yml    # Linux 专用：Electron 33（GLIBC 2.25）+ x64/ARM64
├─ build/                        # 图标、沙箱钩子、install.sh、.run 自解压头与生成钩子
├─ docs/                         # 使用手册 / 麒麟故障排查 / 项目结构 / 系统介绍 PPT
├─ resources/fonts/              # 打印模板内置中文字体
├─ scripts/                      # gen-icons / build-ppt / verify-linux-installer / sync-meta（版本与测试数单一来源）
├─ src/
│  ├─ shared/                    # 数据模型 + IPC 通道 + 项目校验 + 共享小工具（主/渲染共享）
│  ├─ main/                      # 主进程：窗口、菜单、文件IO、导入解析、草稿、最近文件、PDF/打印
│  ├─ preload/index.ts           # contextBridge 暴露 window.api（sandbox 开启）
│  └─ renderer/src/
│     ├─ algorithms/             # 分配算法（可独立单测，支持进度回调与优化目标）
│     ├─ workers/                # 分配 Worker（协议 / 计算核心 / Worker 入口 / 主线程客户端）
│     ├─ stores/project.ts       # Pinia 主 store（状态 + 撤销重做 + 历史内存预算 + 异步生成 + 分配偏好）
│     ├─ composables/            # 用户动作 / 生成反馈 / 草稿自动保存 / 快捷键
│     ├─ components/             # 工具栏 / 三栏面板 / 人员卡片 / 未分配池 / 打印预览与设置对话框
│     ├─ print/                  # A4 横向打印模板构建（八列单行表头 / 密度规划 / 可读模式 / 分页模拟）
│     └─ utils/                  # 格式化 / CSV 导出 / XLSX 导出 / id
└─ tests/                        # Vitest：算法、Worker 计算核心、导入解析、store（含异步路径）、打印模板、主进程 IPC/导出、组件冒烟、安装脚本（Linux）；tests/e2e 为 Playwright Electron 冒烟
```

## 算法说明

分配目标为最小化（最高总价值 − 最低总价值）：

1. **展开**：数量 > 1 的物资拆为独立件（上限 5000 件护栏）；
2. **LPT 贪心**：按单价降序，依次分给当前总价值最低的人（并列取人员列表靠前者，保证确定性）；
3. **局部搜索**：每轮枚举全部「单件移动」与「跨人两件交换」，取改进量最大者执行，无改进或达到确定性操作数预算（默认 200 万次候选评估）停止；目标可选最小化最大差值（默认）或最小化方差；
4. **结果确定性**：预算按评估次数计数而非墙钟时间，相同输入多次运行结果完全一致（默认完全关闭墙钟止损；仅当调用方显式传入有限的 `timeBudgetMs` 时才按时间止损并输出警告；固定种子的随机模式完全不受墙钟影响）；
5. **允许剩余模式**：带每人上限（默认人均价值，可自定义）的贪心装填，超限件留在未分配池；方案会把池中件记录在 `poolUnits`，因此不会被误判为「失效」，之后「重新优化」也继续遵守上限，只有新增物资/调大数量或删除池中物资才会判定失效。

单测断言：100 种物资 / 20 人、价值分布均匀时最大差值 ≤ 平均值 5%；500 件 / 50 人 3 秒内完成且两次运行结果全等。

## 许可

MIT。内置字体 Noto Sans SC 遵循 SIL Open Font License 1.1。
