import { app, BrowserWindow } from 'electron'
import { pathToFileURL } from 'url'
import * as fs from 'fs'
import * as path from 'path'

/**
 * PDF 生成与打印：用隐藏 BrowserWindow 渲染 A4 HTML 模板，
 * 复用 Chromium 排版引擎，中文字体由「内置字体 + 系统字体回退」保证。
 */

const PRINT_FONT_CANDIDATES = ['NotoSansSC-Regular.otf', 'NotoSansSC-Regular.ttf']

/**
 * 打印页专用内存会话。
 * 注意：不能每次导出都用随机 partition —— Electron 会按 partition 名长期持有
 * 对应的 BrowserContext，导出次数多了会持续占用内存；共用一个固定分区即可，
 * 并发导出之间互不干扰（每个窗口加载各自的临时文件）。
 */
const PRINT_PARTITION = 'mb-print'
const PRINT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; font-src file:; img-src data:; base-uri 'none'; form-action 'none'"
let printPolicyInstalled = false

/** 内置中文字体的 @font-face 注入片段；未随包携带字体时返回空串（走系统字体回退） */
export function fontFaceStyle(): string {
  const dir = app.isPackaged
    ? path.join(process.resourcesPath, 'fonts')
    : path.join(app.getAppPath(), 'resources', 'fonts')
  for (const name of PRINT_FONT_CANDIDATES) {
    const file = path.join(dir, name)
    if (fs.existsSync(file)) {
      // pathToFileURL 不会编码单引号，直接拼进 CSS url('') 会在含 ' 的安装路径下截断
      const url = pathToFileURL(file).href.replace(/'/g, '%27')
      return `<style>
@font-face{font-family:'NotoSansSC';src:url('${url}') format('${name.endsWith('.otf') ? 'opentype' : 'truetype'}');font-weight:normal;font-style:normal;}
body{font-family:'NotoSansSC','Microsoft YaHei','Noto Sans CJK SC','WenQuanYi Micro Hei',sans-serif !important;}
</style>`
    }
  }
  return ''
}

interface RenderedPrint {
  win: BrowserWindow
  /** 结束后销毁窗口并清理临时目录 */
  cleanup: () => void
}

async function renderToHiddenWindow(html: string): Promise<RenderedPrint> {
  // 每次渲染用独立临时目录，避免并发导出 / 打印时互相覆盖
  const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'mb-print-'))
  const tmp = path.join(dir, 'print.html')
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      // 独立内存会话：打印页的 CSP 不污染主窗口
      partition: PRINT_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      offscreen: false
    }
  })
  let cleaned = false
  const cleanup = (): void => {
    if (cleaned) return
    cleaned = true
    if (!win.isDestroyed()) win.destroy()
    // Windows 上窗口销毁后 Chromium 可能仍短暂占用临时文件，单次 rm 会失败并留下
    // 一堆 mb-print-* 目录；这里失败后做几次退避重试，仍失败则放弃（不影响导出结果）
    const remove = (attempt: number): void => {
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {
        if (attempt >= 4) return
        const timer = setTimeout(() => remove(attempt + 1), 100 * (attempt + 1))
        timer.unref?.()
      })
    }
    remove(0)
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // 同一分区只需安装一次响应头策略，重复注册会叠加监听
  if (!printPolicyInstalled) {
    printPolicyInstalled = true
    win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [PRINT_CSP]
        }
      })
    })
  }
  try {
    // 用函数形式替换：安装路径含 $&、$' 等序列时，字符串替换会被当成特殊占位符解释，
    // 导致 @font-face 的 url 被截断、PDF 中文回退或样式错乱
    await fs.promises.writeFile(
      tmp,
      html.replace('<!--FONT_INJECT-->', () => fontFaceStyle()),
      'utf-8'
    )
    await win.loadFile(tmp)
  } catch (err) {
    cleanup()
    throw err
  }
  // 等待字体加载完成，替代固定延时；加超时兜底，损坏字体不会让导出永久挂起。
  // document.fonts.ready 只反映「当前正在加载」的字体：排版尚未发生时它会立刻 resolve，
  // 慢磁盘（麒麟 ARM 常见）上 8MB 中文字体可能还没开始加载就被打印出去，
  // 因此先显式 load() 触发并等待，再等 ready，最后才渲染。
  let timeout: ReturnType<typeof setTimeout> | null = null
  await Promise.race([
    win.webContents
      .executeJavaScript(
        `(() => {
          if (!document.fonts || !document.fonts.load) return true
          return document.fonts
            .load("16px 'NotoSansSC'")
            .then(() => document.fonts.ready)
            .then(() => true)
            .catch(() => true)
        })()`
      )
      .catch(() => undefined),
    new Promise<void>((resolve) => {
      timeout = setTimeout(resolve, 5000)
    })
  ])
  if (timeout) clearTimeout(timeout)
  // 少量余量等待排版稳定
  await new Promise((r) => setTimeout(r, 60))
  return { win, cleanup }
}

/** 生成 A4 横向 PDF 字节流。pageNumbers 时附加「第 X 页 / 共 Y 页」页脚 */
export async function generatePdf(
  html: string,
  options: { pageNumbers?: boolean } = {}
): Promise<Buffer> {
  // 页码模式由 Chromium 页眉/页脚承载，改用选项边距并清零 CSS @page 边距（二者不能叠加）；
  // 纸张方向在选项里显式指定为横向，与模板 CSS 的 @page size: A4 landscape 保持一致
  const override =
    options.pageNumbers === true ? '<style>@page { margin: 0; }</style>' : ''
  const { win, cleanup } = await renderToHiddenWindow(
    html.replace('<!--PDF_PAGE_OVERRIDE-->', () => override)
  )
  try {
    if (options.pageNumbers === true) {
      // 与模板 CSS @page 的 10mm/12mm 对齐；底部多留 4mm 给页脚
      const m = (v: number): number => v / 25.4
      return await win.webContents.printToPDF({
        landscape: true,
        printBackground: true,
        pageSize: 'A4',
        preferCSSPageSize: false,
        margins: { top: m(10), bottom: m(14), left: m(12), right: m(12) },
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate:
          '<div style="width:100%;font-size:9px;text-align:center;color:#222;">' +
          '第 <span class="pageNumber"></span> 页 / 共 <span class="totalPages"></span> 页</div>'
      })
    }
    // 不开页码时完全采用模板 CSS 的 @page 设置（A4 横向 + 页边距），不再叠加选项边距
    return await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 }
    })
  } finally {
    cleanup()
  }
}

/** 调起系统打印对话框（复用同一份 A4 横向模板） */
export async function printHtml(html: string): Promise<void> {
  const { win, cleanup } = await renderToHiddenWindow(html)
  try {
    await new Promise<void>((resolve, reject) => {
      win.webContents.print(
        { silent: false, printBackground: true, landscape: true, pageSize: 'A4' },
        (success, reason) => {
        if (success || reason === 'cancelled') {
          resolve()
          return
        }
        // NotaMemberOfAppGroup 是 Windows 打印后端拒绝，不是用户取消，必须如实报错
        const detail =
          reason === 'NotaMemberOfAppGroup'
            ? '系统打印服务拒绝了本次打印请求（NotaMemberOfAppGroup）。可改用「导出 PDF」后手动打印。'
            : `打印失败（${reason || '未知原因'}）`
        reject(new Error(detail))
      })
    })
  } finally {
    cleanup()
  }
}
