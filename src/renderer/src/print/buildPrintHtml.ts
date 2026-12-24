import type { PrintDensityMode } from '@shared/types'
import type { PersonRow, PrintItem } from './rows'

export interface PrintInput {
  /** 表格标题，如「物资分配领取表」 */
  title: string
  /** 制表单位（显示在表格左上方；留空时打印为手写横线） */
  issuer: string
  remark: string
  currency: string
  rows: PersonRow[]
  generatedAt: string
  /** 排版偏好：single=优先单页（默认）；readable=优先可读（单页不低于 compact 档） */
  densityMode?: PrintDensityMode
}

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ESC[c])
}

/** 金额统一两位小数 + 千分位（如 1,234.50） */
function fmt(v: number): string {
  const n = Math.round(v * 100) / 100
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/* ------------------------------------------------------------------ *
 * 版面规划：按内容估算高度，先尝试紧凑地放进一页 A4（横向），
 * 确实装不下时才退回多页（每页重复表头 + 页脚页码）。
 * 所有档位字号均在 10px（约 7.5pt）及以上，不再使用超小字号。
 * ------------------------------------------------------------------ */

export type PrintDensity = 'normal' | 'compact' | 'dense'

export const PRINT_DENSITY_LABELS: Record<PrintDensity, string> = {
  normal: '宽松',
  compact: '标准',
  dense: '紧凑'
}

/** 密度档位对应的近似字号（pt，按 96dpi 换算：px × 0.75） */
export function densityFontPt(density: PrintDensity): number {
  return Math.round(DENSITY_MAP[density].fontPx * 0.75 * 10) / 10
}

export interface PrintPlan {
  /** 选定的排版密度 */
  density: PrintDensity
  /** 选定密度对应的近似字号（pt） */
  fontPt: number
  /** 估算能否完整放进一页 */
  singlePage: boolean
  /** 估算页数（singlePage 为 true 时恒为 1） */
  estimatedPages: number
  /** 估算的表体高度（mm） */
  estimatedBodyMm: number
  /** 当前密度下一页可用的表体高度（mm） */
  availableBodyMm: number
  /** 表体数据行数（每人每种物资一行） */
  bodyRows: number
}

interface Density {
  key: PrintDensity
  fontPx: number
  /** 标题字号：随密度同步收紧，腾出表体高度 */
  titlePx: number
  padV: number
  padH: number
  lineHeight: number
}

/** 由松到紧三档（9pt / 8.3pt / 7.5pt）；仅调整字号/行距/内边距，不改变任何数据内容 */
const DENSITIES: Density[] = [
  { key: 'normal', fontPx: 12, titlePx: 21, padV: 5, padH: 7, lineHeight: 1.45 },
  { key: 'compact', fontPx: 11, titlePx: 18, padV: 4, padH: 6, lineHeight: 1.32 },
  { key: 'dense', fontPx: 10, titlePx: 16, padV: 3, padH: 5, lineHeight: 1.24 }
]

/** 多页输出统一使用标准档 compact（11px ≈ 8.3pt），保证跨页阅读清晰 */
const MULTI_PAGE_DENSITY: PrintDensity = 'compact'
/** 优先可读模式单页最小字号对应像素：10.5px（compact 11px 满足，dense 10px 不参与单页） */
const READABLE_MIN_FONT_PX = 10.5

const DENSITY_MAP: Record<PrintDensity, Density> = {
  normal: DENSITIES[0],
  compact: DENSITIES[1],
  dense: DENSITIES[2]
}

const MM_PER_PX = 25.4 / 96
/** A4 横向：宽 297mm × 高 210mm */
const PAGE_HEIGHT_MM = 210
/**
 * 页边距按更严格的「带页脚页码」模式取值：上 10mm、下 14mm（页脚占 4mm）、左右 12mm。
 * 页码模式与纯 CSS @page（上下 10mm）共用同一套高度估算，保证单页方案在两种导出模式下
 * 都不会因为底部多出 4mm 页脚空间而溢出到第二页。
 */
const PAGE_MARGIN_TOP_MM = 10
const PAGE_MARGIN_BOTTOM_MM = 14
const PAGE_BODY_HEIGHT_MM = PAGE_HEIGHT_MM - PAGE_MARGIN_TOP_MM - PAGE_MARGIN_BOTTOM_MM
const CONTENT_WIDTH_MM = 297 - 24
/** 估算误差余量：只用到可用高度的 95%，避免临界时溢出到第二页 */
const SAFETY = 0.95

/** 八列宽度占比，合计 100%：序号｜姓名｜物资名称｜单价｜数量｜总计｜签领｜备注 */
const COL = {
  idx: 0.06,
  name: 0.11,
  item: 0.26,
  price: 0.12,
  qty: 0.08,
  amount: 0.13,
  sign: 0.11,
  remark: 0.13
}

/**
 * 每个「人员块」最多保留的行数：块内禁止跨页（序号/姓名/签领/备注纵向合并单元格
 * 不会在分页处被截断）；超过行数或估算高度超过一页时自动分块，后续块标注「（续）」。
 */
const MAX_ROWS_PER_BLOCK = 14

/** 行高估算（与 Chromium 实测对齐：行盒 + 上下内边距 + 折叠边框） */
function rowHeightMm(d: Density, lines: number): number {
  return (d.fontPx * d.lineHeight * lines + d.padV * 2 + 1) * MM_PER_PX
}

function colWidthMm(frac: number): number {
  return CONTENT_WIDTH_MM * frac
}

/** 估算文本占用的字宽单位（中文/全角约 1 字宽，数字与 ASCII 约 0.56 字宽） */
function textUnits(text: string): number {
  let units = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    units += code > 0x2e80 ? 1 : 0.56
  }
  return units
}

/** 按列宽（扣除单元格左右内边距与边框）与字号估算某个单元格会折成几行 */
function estimateLines(text: string, frac: number, d: Density): number {
  const usableMm = Math.max(1, colWidthMm(frac) - 2 * d.padH * MM_PER_PX - 0.8)
  const perLineUnits = Math.max(1, usableMm / (d.fontPx * MM_PER_PX))
  return Math.max(1, Math.ceil(textUnits(text) / perLineUnits - 1e-6))
}

/** 单条物资行的高度估算（取物资名称/单价/总计三列折行数的最大值） */
function itemRowHeightMm(it: PrintItem, currency: string, d: Density): number {
  const money = (v: number): string => `${currency}${fmt(v)}`
  const lines = Math.max(
    1,
    estimateLines(it.name, COL.item, d),
    estimateLines(money(it.price), COL.price, d),
    estimateLines(money(it.subtotal), COL.amount, d)
  )
  return rowHeightMm(d, lines)
}

/**
 * 按估算高度把同一人的物资行切成若干「人员块」：
 * 每块不超过 MAX_ROWS_PER_BLOCK 行，且估算高度不超过一页表体可用高度，
 * 这样 tbody 的 break-inside: avoid 才能真正生效，rowspan 单元格不会被分页截断。
 */
function chunkItems(items: PrintItem[], currency: string, d: Density): PrintItem[][] {
  const maxBlockMm = availableBodyMm(d, false)
  const chunks: PrintItem[][] = []
  let current: PrintItem[] = []
  let currentHeight = 0
  for (const it of items) {
    const h = itemRowHeightMm(it, currency, d)
    if (
      current.length > 0 &&
      (current.length >= MAX_ROWS_PER_BLOCK || currentHeight + h > maxBlockMm)
    ) {
      chunks.push(current)
      current = []
      currentHeight = 0
    }
    current.push(it)
    currentHeight += h
  }
  if (current.length) chunks.push(current)
  return chunks
}

/** 单行表头高度（多页时第 2 页起每页都会重复） */
function headHeightMm(d: Density): number {
  return rowHeightMm(d, 1)
}

/** 标题、制表单位/时间、备注、表头等「首页表头区」固定开销（不含合计行与脚注） */
function headerOverheadMm(d: Density, hasRemark: boolean): number {
  const title = (d.titlePx * d.lineHeight + 6) * MM_PER_PX
  const infoLine = ((d.fontPx + 0.5) * d.lineHeight + 4) * MM_PER_PX
  const remark = hasRemark ? infoLine : 0
  return title + infoLine + remark + headHeightMm(d)
}

/** 合计行 + 签字脚注（只出现在最后一页的尾部） */
function tailHeightMm(d: Density): number {
  return rowHeightMm(d, 1) + ((d.fontPx + 0.5) * d.lineHeight + 8) * MM_PER_PX
}

/** 首页表体可用高度（已为合计行 + 脚注预留位置） */
function availableBodyMm(d: Density, hasRemark: boolean): number {
  return PAGE_BODY_HEIGHT_MM - headerOverheadMm(d, hasRemark) - tailHeightMm(d)
}

/** 续页表体可用高度：只有重复表头，最后一页还要放合计行与脚注 */
function continuationBodyMm(d: Density, withTail: boolean): number {
  const tail = withTail ? tailHeightMm(d) : 0
  return PAGE_BODY_HEIGHT_MM - headHeightMm(d) - tail
}

/**
 * 按真实分页规则（tbody.person-block 均 break-inside: avoid）逐块模拟排版，
 * 返回总页数。块是不可拆的最小单位：放不下就整块移到下一页，
 * 因此页数可能多于「总高度 ÷ 每页高度」的简单估算。
 * 末页需额外容纳合计行与脚注，放不下时整体顺延一页。
 */
function simulatePages(
  rows: PersonRow[],
  currency: string,
  d: Density,
  hasRemark: boolean
): { pages: number; bodyHeight: number } {
  // 首页容量 = 纸张可用高度 − 标题/制表信息/表头；尾部（合计行 + 脚注）在内容装完后单独判断，
  // 不预先扣除，否则会把本可放下的块挤到下一页、平白多出一页
  const firstCapacity = PAGE_BODY_HEIGHT_MM - headerOverheadMm(d, hasRemark)
  const contCapacity = continuationBodyMm(d, false)

  let page = 1
  let used = 0
  let bodyHeight = 0
  const capacity = (): number => (page === 1 ? firstCapacity : contCapacity)

  const place = (blockH: number): void => {
    bodyHeight += blockH
    // 块不可拆：当前页剩余空间放不下就整块移到下一页（避免 rowspan 被截断）
    if (used > 0 && used + blockH > capacity()) {
      page++
      used = 0
    }
    used += blockH
  }

  for (const row of rows) {
    if (row.items.length === 0) {
      place(rowHeightMm(d, Math.max(1, estimateLines(row.name, COL.name, d))))
      continue
    }
    const chunks = chunkItems(row.items, currency, d)
    for (let c = 0; c < chunks.length; c++) {
      const items = chunks[c]
      let sum = 0
      for (const it of items) sum += itemRowHeightMm(it, currency, d)
      const label = c === 0 ? row.name : `${row.name}（续）`
      const spanLines = Math.max(1, estimateLines(label, COL.name, d))
      place(Math.max(sum, rowHeightMm(d, spanLines)))
    }
  }

  // 末页尾部：合计行 + 脚注（不同页表体容量不同）。放不下则尾部顺延到下一页
  const tail = tailHeightMm(d)
  const lastCapacity = page === 1 ? firstCapacity : contCapacity
  if (used + tail > lastCapacity) page++
  return { pages: page, bodyHeight }
}

/**
 * 为一组打印行选择排版密度：
 * - single（默认）：依次尝试 normal → compact → dense，取第一个能放进一页的密度；
 * - readable：只在 normal / compact（≥8.3pt）里争取单页，dense 不用于单页。
 * 多页统一使用 compact（约 8.3pt）：由模板保证 <thead> 每页重复表头，导出 PDF 附加页码。
 */
export function planPrint(
  rows: PersonRow[],
  currency: string,
  hasRemark = false,
  mode: PrintDensityMode = 'single'
): PrintPlan {
  let bodyRows = 0
  for (const row of rows) bodyRows += Math.max(1, row.items.length)

  const candidates =
    mode === 'readable'
      ? DENSITIES.filter((d) => d.fontPx >= READABLE_MIN_FONT_PX - 1e-9)
      : DENSITIES
  for (const d of candidates) {
    const sim = simulatePages(rows, currency, d, hasRemark)
    const avail = availableBodyMm(d, hasRemark)
    if (sim.pages === 1 && sim.bodyHeight <= avail * SAFETY) {
      return {
        density: d.key,
        fontPt: densityFontPt(d.key),
        singlePage: true,
        estimatedPages: 1,
        estimatedBodyMm: Math.round(sim.bodyHeight * 10) / 10,
        availableBodyMm: Math.round(avail * 10) / 10,
        bodyRows
      }
    }
  }

  const d = DENSITY_MAP[MULTI_PAGE_DENSITY]
  const sim = simulatePages(rows, currency, d, hasRemark)
  return {
    density: d.key,
    fontPt: densityFontPt(d.key),
    singlePage: false,
    // 块级模拟已把「块不可拆导致的空隙」算进去，与 Chromium 实际分页基本一致
    estimatedPages: Math.max(2, sim.pages),
    estimatedBodyMm: Math.round(sim.bodyHeight * 10) / 10,
    availableBodyMm: Math.round(availableBodyMm(d, hasRemark) * 10) / 10,
    bodyRows
  }
}

const PRINT_CSS = `
@page { size: A4 landscape; margin: 10mm 12mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  --fs: 12px; --title-fs: 21px; --pad-v: 5px; --pad-h: 7px; --lh: 1.45;
  font-family: 'Noto Sans SC','Microsoft YaHei','Noto Sans CJK SC','WenQuanYi Micro Hei',sans-serif;
  color: #111;
  font-size: var(--fs);
  line-height: var(--lh);
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
body.d-compact { --fs: 11px; --title-fs: 18px; --pad-v: 4px; --pad-h: 6px; --lh: 1.32; }
body.d-dense { --fs: 10px; --title-fs: 16px; --pad-v: 3px; --pad-h: 5px; --lh: 1.24; }
h1 { text-align: center; font-size: var(--title-fs); font-weight: 700; letter-spacing: 4px; margin: 0 0 6px; }
.meta { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; font-size: calc(var(--fs) + 0.5px); margin: 0 2px 5px; }
.meta .issuer { text-align: left; font-weight: 600; }
.meta .time { text-align: right; white-space: nowrap; }
.blank-line { display: inline-block; min-width: 180px; border-bottom: 1px solid #222; height: 1em; vertical-align: -2px; }
.remark-line { margin: 0 2px 5px; font-size: calc(var(--fs) + 0.5px); color: #222; overflow-wrap: anywhere; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; border: 1.5px solid #111; }
col.col-idx { width: 6%; }
col.col-name { width: 11%; }
col.col-item { width: 26%; }
col.col-price { width: 12%; }
col.col-qty { width: 8%; }
col.col-amount { width: 13%; }
col.col-sign { width: 11%; }
col.col-remark { width: 13%; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
tbody.person-block { break-inside: avoid; page-break-inside: avoid; }
tbody.total-body { break-inside: avoid; page-break-inside: avoid; }
th, td {
  border: 1px solid #1f1f1f;
  padding: var(--pad-v) var(--pad-h);
  vertical-align: middle;
  overflow-wrap: anywhere;
  word-break: break-word;
  font-size: var(--fs);
  line-height: var(--lh);
}
th { background: #e9eff6; font-weight: 700; text-align: center; letter-spacing: 0.5px; }
td.item-name { text-align: left; }
td.c { text-align: center; }
td.r { text-align: right; font-variant-numeric: tabular-nums; }
td.idx-cell { text-align: center; font-variant-numeric: tabular-nums; }
td.name-cell { font-weight: 700; text-align: center; }
td.amount-cell { font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
td.sign, td.remark { min-height: 28px; }
.empty-note { color: #555; }
tbody.total-body tr.total td { background: #f3f5f8; font-weight: 700; }
tbody.total-body tr.total td.total-label { text-align: left; letter-spacing: 0.5px; }
.foot { display: flex; justify-content: space-between; margin-top: 8px; font-size: calc(var(--fs) + 0.5px); break-inside: avoid; page-break-inside: avoid; }
`

/**
 * 构建 A4 横向发放表（打印 / PDF / 预览共用）。
 * - 标题居中；标题下方「制表单位」居左、「制表时间」居右；
 * - 单行八列，顺序固定：序号｜姓名｜物资名称｜单价｜数量｜总计｜签领｜备注；
 * - 总计 = 单价 × 数量（该行金额）；底部合计行在「数量」列汇总件数、在「总计」列汇总总金额；
 * - 同一人多项物资时序号 / 姓名 / 签领 / 备注纵向合并，姓名只出现一次；
 * - 全表实线边框、固定列宽、表头浅底色、金额等宽数字右对齐；
 * - 密度自适应：normal → compact → dense 尽量单页（最小约 7.5pt）；
 *   装不下时统一用 compact（约 8.3pt）多页，<thead> 每页重复表头，PDF 附加页脚页码；
 * - <!--FONT_INJECT--> 由主进程替换为内置字体 @font-face；
 * - <!--PDF_PAGE_OVERRIDE--> 在导出 PDF 且开启页码时由主进程注入 @page 覆盖。
 */
export function buildPrintHtml(input: PrintInput): string {
  const { title, issuer, remark, currency, rows, generatedAt } = input

  const money = (v: number): string => `${esc(currency)}${fmt(v)}`
  const hasRemark = remark.trim().length > 0
  const densityMode: PrintDensityMode = input.densityMode ?? 'single'
  const plan = planPrint(rows, currency, hasRemark, densityMode)
  const density = DENSITY_MAP[plan.density]
  const blocks: string[] = []
  let grandTotal = 0
  let unitCount = 0

  const renderPersonBlock = (row: PersonRow): string => {
    if (row.items.length === 0) {
      return (
        `<tbody class="person-block"><tr>` +
        `<td class="idx-cell">${row.index}</td>` +
        `<td class="c name-cell">${esc(row.name)}</td>` +
        `<td class="item-name empty-note">（无分配物资）</td>` +
        `<td class="r">—</td><td class="c">—</td><td class="r">${money(row.total)}</td>` +
        `<td class="sign"></td><td class="remark"></td>` +
        `</tr></tbody>`
      )
    }
    return chunkItems(row.items, currency, density)
      .map((items, chunkIndex) => {
        const label = chunkIndex === 0 ? row.name : `${row.name}（续）`
        const span = items.length
        const trs = items.map((it, idx) => {
          const cells: string[] = [`<td class="item-name">${esc(it.name)}</td>`]
          cells.push(
            `<td class="r">${money(it.price)}</td>`,
            `<td class="c">${it.quantity}</td>`,
            `<td class="r amount-cell">${money(it.subtotal)}</td>`
          )
          if (idx === 0) {
            cells.unshift(
              `<td class="idx-cell" rowspan="${span}">${row.index}</td>`,
              `<td class="c name-cell" rowspan="${span}">${esc(label)}</td>`
            )
            cells.push(
              `<td class="sign" rowspan="${span}"></td>`,
              `<td class="remark" rowspan="${span}"></td>`
            )
          }
          return `<tr>${cells.join('')}</tr>`
        })
        return `<tbody class="person-block">${trs.join('')}</tbody>`
      })
      .join('\n')
  }

  for (const row of rows) {
    grandTotal += row.total
    for (const it of row.items) unitCount += it.quantity
    blocks.push(renderPersonBlock(row))
  }
  grandTotal = Math.round(grandTotal * 100) / 100

  const tableHead =
    `<thead><tr>` +
    `<th>序号</th><th>姓名</th><th>物资名称</th><th>单价</th>` +
    `<th>数量</th><th>总计</th><th>签领</th><th>备注</th>` +
    `</tr></thead>`

  const totalRow =
    `<tbody class="total-body"><tr class="total">` +
    `<td class="total-label" colspan="4">合计（${rows.length} 人）</td>` +
    `<td class="c">${unitCount}</td><td class="r">${money(grandTotal)}</td><td colspan="2"></td>` +
    `</tr></tbody>`

  const issuerHtml = issuer ? esc(issuer) : '<span class="blank-line"></span>'

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>${PRINT_CSS}</style>
<!--FONT_INJECT-->
<!--PDF_PAGE_OVERRIDE-->
</head>
<body class="d-${plan.density}" data-density="${plan.density}" data-single-page="${plan.singlePage}" data-density-mode="${densityMode}" data-font-pt="${plan.fontPt}">
<h1>${esc(title)}</h1>
<div class="meta">
  <span class="issuer">制表单位：${issuerHtml}</span>
  <span class="time">制表时间：${esc(generatedAt)}</span>
</div>
${hasRemark ? `<div class="remark-line">备注：${esc(remark)}</div>` : ''}
<table>
<colgroup><col class="col-idx" /><col class="col-name" /><col class="col-item" /><col class="col-price" /><col class="col-qty" /><col class="col-amount" /><col class="col-sign" /><col class="col-remark" /></colgroup>
${tableHead}
${blocks.join('\n')}
${totalRow}
</table>
<div class="foot">
  <span>发放人（签字）：____________</span>
  <span>监发人（签字）：____________</span>
</div>
</body>
</html>`
}
