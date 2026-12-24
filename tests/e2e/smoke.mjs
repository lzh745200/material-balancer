/**
 * 关键链路端到端冒烟（Playwright + Electron 生产构建）：
 * 启动 → 录入长名称物资 → 添加人员 → 生成方案（Web Worker）→ 打印预览（iframe）
 * → 导出 PDF → 导出 CSV/XLSX → 保存项目 → 新建并重新打开 → 草稿恢复。
 *
 * 运行：npm run e2e（会先执行 npm run build）
 */
import { _electron as electron } from 'playwright-core'
import { createRequire } from 'module'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { fileURLToPath } from 'url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '../..')
const XLSX = require('xlsx')

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-e2e-'))
const outDir = path.join(tmpRoot, 'out')
const userDataDir = path.join(tmpRoot, 'userData')
fs.mkdirSync(outDir, { recursive: true })
fs.mkdirSync(userDataDir, { recursive: true })

const steps = []
function ok(name, detail = '') {
  steps.push(name)
  console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`)
}
function assert(cond, msg) {
  if (!cond) throw new Error(`断言失败：${msg}`)
}

function launchApp() {
  const env = { ...process.env, MB_USER_DATA_DIR: userDataDir, MB_DISABLE_GPU: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  return electron.launch({
    executablePath: require('electron'),
    args: ['.', '--no-sandbox'],
    cwd: root,
    env,
    timeout: 60000
  })
}

async function stubDialogs(app) {
  await app.evaluate(({ dialog }, out) => {
    const sep = process.platform === 'win32' ? '\\' : '/'
    const optsOf = (args) => (args.length > 1 ? args[1] : args[0]) || {}
    dialog.showSaveDialog = async (...args) => {
      const opts = optsOf(args)
      const base = String(opts.defaultPath || 'output.bin').split(/[\\/]/).pop()
      return { canceled: false, filePath: out + sep + base }
    }
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: process.env.MB_E2E_OPEN_PATH ? [process.env.MB_E2E_OPEN_PATH] : []
    })
    dialog.showMessageBoxSync = () => 0
  }, outDir)
}

async function waitForMessage(page, text, timeout = 15000) {
  await page.locator('.el-message', { hasText: text }).first().waitFor({ state: 'visible', timeout })
}

async function closeMessages(page) {
  // 关闭可能残留的提示，避免遮挡点击
  await page.evaluate(() => {
    document.querySelectorAll('.el-message').forEach((el) => el.remove())
  })
}

function pdfInfo(file) {
  const buf = fs.readFileSync(file)
  const s = buf.toString('latin1')
  const box = (s.match(/\/MediaBox\s*\[([^\]]+)\]/) || [])[1] || ''
  const nums = box.trim().split(/\s+/).map(Number)
  const pages = (s.match(/\/Type\s*\/Page[^s]/g) || []).length
  return { bytes: buf.length, header: s.slice(0, 5), width: nums[2], height: nums[3], pages }
}

async function main() {
  let app = await launchApp()
  const errors = []
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(20000)
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
    })
    await page.waitForSelector('.app-root')
    await stubDialogs(app)
    ok('应用启动并完成窗口初始化')

    // 1. 录入物资（含 60+ 字长名称）
    const longName = '超长物资名称测试——带保温功能的真空不锈钢办公保温杯 500ml 礼盒装'
    const nameBox = page.locator('textarea[placeholder="物资名称（必填）"]')
    await nameBox.fill(longName)
    await page.locator('.price-input input').fill('128.5')
    await page.locator('.submit-btn').click()
    await page.locator('.price-input input').fill('5')
    await nameBox.fill('笔记本')
    await page.locator('.submit-btn').click()
    await page.waitForFunction(
      (name) => document.body.innerText.includes(name),
      longName
    )
    ok('录入长名称物资与普通物资', '2 种物资')

    // 2. 添加人员
    const personInput = page.locator('input[placeholder="输入姓名后回车"]')
    for (const name of ['张三', '李四', '王五']) {
      await personInput.fill(name)
      await personInput.press('Enter')
      await page.waitForFunction((n) => document.body.innerText.includes(n), name)
    }
    ok('添加 3 名人员')

    // 3. 生成方案（Worker）
    await page.locator('.toolbar').getByRole('button', { name: /生成分配方案/ }).click()
    await page.locator('.el-dropdown-menu__item:visible', { hasText: '贪心 + 优化' }).click()
    await waitForMessage(page, '方案已生成')
    ok('生成分配方案（Worker 路径）')
    await closeMessages(page)

    // 4. 打印预览（iframe srcdoc）
    await page.getByRole('button', { name: '打印预览' }).click()
    await page.waitForSelector('.preview-frame')
    const frame = page.frameLocator('iframe.preview-frame')
    await frame.locator('body').waitFor()
    const previewInfo = await frame.locator('body').evaluate((el) => ({
      density: el.getAttribute('data-density'),
      single: el.getAttribute('data-single-page'),
      mode: el.getAttribute('data-density-mode'),
      text: el.innerText.slice(0, 400)
    }))
    assert(previewInfo.text.includes('物资分配领取表'), '预览中应包含表格标题')
    assert(previewInfo.text.includes('物资名称'), '预览中应包含物资名称列')
    assert(previewInfo.text.includes('总计'), '预览中应包含总计列')
    assert(previewInfo.text.includes('签领') && previewInfo.text.includes('备注'), '预览中应包含签领与备注列')
    assert(previewInfo.text.includes('笔记本'), '预览中应包含物资名称')
    assert(previewInfo.mode === 'single', '默认排版偏好应为优先单页')
    ok('打印预览渲染', `density=${previewInfo.density} single=${previewInfo.single}`)
    await page.screenshot({ path: path.join(outDir, 'preview-single.png') })

    // 在预览中切换「优先可读」，iframe 实时重排
    await page.locator('.el-dialog .el-radio-button', { hasText: '优先可读' }).click()
    await page.waitForFunction(() => {
      const f = document.querySelector('iframe.preview-frame')
      try {
        return f && f.contentDocument && f.contentDocument.body
          ? f.contentDocument.body.getAttribute('data-density-mode') === 'readable'
          : false
      } catch {
        return false
      }
    })
    const readableSummary = await page.locator('.el-dialog').innerText()
    assert(readableSummary.includes('优先可读'), '预览中应显示已切换到优先可读')
    await page.locator('.el-dialog .el-radio-button', { hasText: '优先单页' }).click()
    await page.waitForFunction(() => {
      const f = document.querySelector('iframe.preview-frame')
      try {
        return f && f.contentDocument && f.contentDocument.body
          ? f.contentDocument.body.getAttribute('data-density-mode') === 'single'
          : false
      } catch {
        return false
      }
    })
    ok('打印预览切换排版偏好（实时重排）')
    await page.locator('.el-dialog').getByRole('button', { name: '关闭', exact: true }).click()
    await page.waitForSelector('.preview-frame', { state: 'detached' }).catch(() => {})

    // 5. 导出 PDF
    await page.getByRole('button', { name: '导出 PDF' }).click()
    await page.waitForSelector('.el-message-box', { timeout: 20000 })
    const alertText = await page.locator('.el-message-box').innerText()
    assert(alertText.includes('导出成功') && alertText.includes('PDF 已保存到'), '应弹出导出成功提示')
    const pdfPath = await page.evaluate(() => {
      const m = document.body.innerText.match(/PDF 已保存到：([^\n]+)/)
      return m ? m[1].trim() : ''
    })
    const pdfFile = pdfPath && fs.existsSync(pdfPath)
      ? pdfPath
      : fs.readdirSync(outDir).filter((n) => n.endsWith('.pdf')).map((n) => path.join(outDir, n))[0]
    assert(pdfFile && fs.existsSync(pdfFile), 'PDF 文件应已写入磁盘')
    const pdf = pdfInfo(pdfFile)
    assert(pdf.header === '%PDF-', 'PDF 文件头正确')
    assert(Math.abs(pdf.width - 841.89) < 1.5 && Math.abs(pdf.height - 595.28) < 1.5, `应为 A4 横向，实际 ${pdf.width}x${pdf.height}`)
    assert(pdf.pages >= 1, 'PDF 至少 1 页')
    await page.locator('.el-message-box').getByRole('button', { name: '关闭' }).click()
    ok('导出 PDF', `${path.basename(pdfFile)} ${pdf.bytes} bytes，${pdf.pages} 页，${Math.round(pdf.width)}x${Math.round(pdf.height)}`)
    await closeMessages(page)

    // 6. 导出 CSV 与 XLSX
    await page.getByRole('button', { name: '导出 CSV' }).click()
    await waitForMessage(page, 'CSV 已保存到')
    const csvFile = fs.readdirSync(outDir).find((n) => n.endsWith('.csv'))
    assert(csvFile, 'CSV 文件应已写入')
    const csvText = fs.readFileSync(path.join(outDir, csvFile), 'utf-8')
    assert(csvText.startsWith('\uFEFF'), 'CSV 应带 UTF-8 BOM')
    assert(csvText.includes('序号,姓名,物资名称,单价,数量,总计,签领,备注'), 'CSV 应为八列表头')
    assert(csvText.includes('笔记本'), 'CSV 应包含物资')
    await closeMessages(page)

    await page.getByRole('button', { name: '导出 Excel' }).click()
    await waitForMessage(page, 'Excel 已保存到')
    const xlsxFile = fs.readdirSync(outDir).find((n) => n.endsWith('.xlsx'))
    assert(xlsxFile, 'XLSX 文件应已写入')
    const wb = XLSX.readFile(path.join(outDir, xlsxFile))
    assert(wb.SheetNames.join(',') === '分配明细,按人汇总', 'XLSX 应包含两个工作表')
    const detail = XLSX.utils.sheet_to_json(wb.Sheets['分配明细'], { header: 1 })
    assert(String(detail[0].join('')) === '序号姓名物资名称单价数量总计签领备注', 'XLSX 明细表头应为八列')
    ok('导出 CSV / Excel', `${csvFile} / ${xlsxFile}`)
    await closeMessages(page)

    // 7. 保存项目
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await waitForMessage(page, '已保存到')
    const projFile = fs.readdirSync(outDir).find((n) => n.endsWith('.mproj'))
    assert(projFile, '项目文件应已写入')
    const projPath = path.join(outDir, projFile)
    const project = JSON.parse(fs.readFileSync(projPath, 'utf-8'))
    assert(project.version === 1 && project.materials.length === 2 && project.people.length === 3, '项目内容完整')
    assert(project.schemes.length === 1 && project.activeSchemeId === project.schemes[0].id, '项目应保存当前方案')
    ok('保存项目', projFile)
    await closeMessages(page)

    // 8. 新建 → 打开（按路径）
    await page.getByRole('button', { name: '新建', exact: true }).click()
    await page.waitForFunction((name) => !document.body.innerText.includes(name), longName)
    await app.evaluate((_electron, p) => {
      process.env.MB_E2E_OPEN_PATH = p
    }, projPath)
    await page.getByRole('button', { name: '打开', exact: true }).click()
    await waitForMessage(page, '已打开')
    await page.waitForFunction((name) => document.body.innerText.includes(name), longName)
    ok('新建后重新打开项目', '数据完整恢复')
    await closeMessages(page)

    // 9. 草稿恢复：编辑后等待自动保存，关闭应用再启动
    await nameBox.fill('草稿测试物资')
    await page.locator('.price-input input').fill('3')
    await page.locator('.submit-btn').click()
    await page.waitForFunction(() => document.body.innerText.includes('草稿测试物资'))
    const draftPath = path.join(userDataDir, 'draft.mproj.json')
    const deadline = Date.now() + 8000
    while (!fs.existsSync(draftPath) && Date.now() < deadline) {
      await page.waitForTimeout(200)
    }
    assert(fs.existsSync(draftPath), '草稿文件应已自动写入')
    ok('草稿自动保存')
    await app.close()

    app = await launchApp()
    const page2 = await app.firstWindow()
    page2.setDefaultTimeout(20000)
    page2.on('pageerror', (err) => errors.push(`pageerror(2): ${err.message}`))
    await page2.waitForSelector('.el-message-box', { timeout: 15000 })
    const boxText = await page2.locator('.el-message-box').innerText()
    assert(boxText.includes('草稿'), '启动时应提示恢复草稿')
    await page2.locator('.el-message-box').getByRole('button', { name: '恢复草稿' }).click()
    await waitForMessage(page2, '已恢复上次草稿')
    await page2.waitForFunction(() => document.body.innerText.includes('草稿测试物资'))
    ok('异常关闭后草稿恢复', '草稿数据完整')

    if (errors.length) {
      throw new Error(`渲染进程报错：\n${errors.join('\n')}`)
    }
    console.log(`\nE2E 冒烟通过：${steps.length} 个环节`)
  } finally {
    // app.close() 在个别环境可能等待 Electron 子进程退出较久，限时兜底并强制清理
    await Promise.race([
      app.close().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 4000))
    ])
    try {
      const proc = app.process()
      if (proc && proc.exitCode === null) proc.kill()
    } catch {
      // 进程已退出
    }
    if (process.env.KEEP_E2E === '1') {
      console.log(`临时目录保留：${tmpRoot}`)
    } else {
      // Electron 子进程退出后可能短暂占用用户数据目录文件：重试清理，失败不视为测试失败
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
      } catch {
        console.warn(`临时目录稍后清理：${tmpRoot}`)
      }
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nE2E 冒烟失败：', err)
    process.exit(1)
  })
