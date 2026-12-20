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
  /** 排版偏好：single=优先单页（默认）；readable=优先可读（字号下限约 7.5pt） */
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
 * 版面规划：按内容估算高度，先尝试压缩到一页 A4（横向），
 * 确实装不下时才退回多页（重复表头 + 页脚页码）。
 * ------------------------------------------------------------------ */

export type PrintDensity = 'normal' | 'compact' | 'dense' | 'ultra'

export const PRINT_DENSITY_LABELS: Record<PrintDensity, string> = {
  normal: '宽松',
  compact: '标准',
  dense: '紧凑',
  ultra: '极紧'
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

/** 由松到紧四档；仅通过字号/行距/内边距压缩，不改变任何数据内容 */
const DENSITIES: Density[] = [
  { key: 'normal', fontPx: 11.5, titlePx: 20, padV: 5, padH: 6, lineHeight: 1.45 },
  { key: 'compact', fontPx: 10.5, titlePx: 18, padV: 3, padH: 5, lineHeight: 1.3 },
  { key: 'dense', fontPx: 9.5, titlePx: 16, padV: 2, padH: 4, lineHeight: 1.2 },
  // 极限档：约 6.4pt，仅用于「再紧一点就能塞进单页」的场景，不用于多页文档
  { key: 'ultra', fontPx: 8.5, titlePx: 14, padV: 1.5, padH: 3, lineHeight: 1.15 }
]

/** 四档都放不进一页时的多页排版密度：约 7pt，紧凑且保证可读（不用 ultra 的超小字号） */
const MULTI_PAGE_DENSITY: PrintDensity = 'dense'
/** 优先可读模式的最小字号下限（pt）：约 7.5pt，对应 10px */
const READABLE_MIN_FONT_PX = 10
/** 优先可读模式确实放不进一页时的多页密度（约 7.9pt，保证不低于下限） */
const READABLE_MULTI_PAGE_DENSITY: PrintDensity = 'compact'

const DENSITY_MAP: Record<PrintDensity, Density> = {
  normal: DENSITIES[0],
  compact: DENSITIES[1],
  dense: DENSITIES[2],
  ultra: DENSITIES[3]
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

/** 列宽占比，合计 100% */
const COL = {
  idx: 0.04,
  name: 0.09,
  item: 0.24,
  price: 0.1,
  qty: 0.06,
  amount: 0.1,
  total: 0.11,
  sign: 0.13,
  remark: 0.13
}

/**
 * 每个「人员块」最多保留的行数：块内禁止跨页（序号/姓名/合计/签领/备注纵向合并单元格
 * 不会在分页处被截断）；超过行数或估算高度超过一页时自动分块，后续块标注「（续）」。
 */
const MAX_ROWS_PER_BLOCK = 14

/** 表头两行：第 1 行分组标题 1 行，第 2 行含「金额 / 合计」副标题，按 2 行估算 */
const HEAD_LINES: [number, number] = [1, 2]

/** 行高估算（与 Chromium 实测对齐：行盒 + 上下内边距 + 折叠边框 1px） */
function rowHeightMm(d: Density, lines: number): number {
  return (d.fontPx * d.lineHeight * lines + d.padV * 2 + 1) * MM_PER_PX
}

function colWidthMm(frac: number): number {
  return CONTENT_WIDTH_MM * frac
}

/** 按列宽（扣除单元格左右内边距与边框）与字号估算某个单元格会折成几行 */
function estimateLines(text: string, frac: number, d: Density): number {
  const charW = d.fontPx * MM_PER_PX
  const usableMm = Math.max(1, colWidthMm(frac) - 2 * d.padH * MM_PER_PX - 1)
  const perLine = Math.max(1, Math.floor(usableMm / charW))
  return Math.max(1, Math.ceil([...text].length / perLine))
}

/** 单条物资行的高度估算（取物资名称/单价/金额三列折行数的最大值） */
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

/** 表头高度（多页时每页都会重复） */
function headHeightMm(d: Density): number {
  return rowHeightMm(d, HEAD_LINES[0]) + rowHeightMm(d, HEAD_LINES[1])
}

/** 标题、制表单位/时间、备注、表头、合计行、签字脚注等表体之外的固定开销（首页） */
function overheadMm(d: Density, hasRemark: boolean): number {
  // 实测校准：标题/信息行/脚注行高 = 字号 × 行距，外加各自的固定外边距（6/4/8px）
  const title = (d.titlePx * d.lineHeight + 6) * MM_PER_PX
  const infoLine = ((d.fontPx + 0.5) * d.lineHeight + 4) * MM_PER_PX
  const remark = hasRemark ? infoLine : 0
  const totalRow = rowHeightMm(d, 1)
  const foot = ((d.fontPx + 0.5) * d.lineHeight + 8) * MM_PER_PX
  return title + infoLine + remark + headHeightMm(d) + totalRow + foot
}

function availableBodyMm(d: Density, hasRemark: boolean): number {
  return PAGE_BODY_HEIGHT_MM - overheadMm(d, hasRemark)
}

function estimateBodyMm(rows: PersonRow[], currency: string, d: Density): number {
  const money = (v: number): string => `${currency}${fmt(v)}`
  let height = 0
  for (const row of rows) {
    if (row.items.length === 0) {
      const lines = Math.max(1, estimateLines(row.name, COL.name, d))
      height += rowHeightMm(d, lines)
      continue
    }
    const chunks = chunkItems(row.items, currency, d)
    for (let c = 0; c < chunks.length; c++) {
      const items = chunks[c]
      let sum = 0
      for (const it of items) sum += itemRowHeightMm(it, currency, d)
      // 纵向合并的姓名/序号/合计单元格本身也可能折行，块高取两者较大值
      const label = c === 0 ? row.name : `${row.name}（续）`
      const spanLines = Math.max(
        estimateLines(label, COL.name, d),
        c === 0 ? estimateLines(money(row.total), COL.total, d) : 1
      )
      height += Math.max(sum, rowHeightMm(d, spanLines))
    }
  }
  return height
}

/**
 * 为一组打印行选择排版密度：
 * - single（默认）：依次尝试 normal → compact → dense → ultra，取第一个能放进一页的密度
 *   （优先单页）；四档都装不下时改用可读性更好的 dense 走多页；
 * - readable：只在字号不低于约 7.5pt 的档位（normal / compact）里争取单页，
 *   仍放不下时改用 compact 走多页，保证签字可读性。
 * 多页由模板保证重复表头，调用方附加页码。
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
    const est = estimateBodyMm(rows, currency, d)
    const avail = availableBodyMm(d, hasRemark)
    if (est <= avail * SAFETY) {
      return {
        density: d.key,
        fontPt: densityFontPt(d.key),
        singlePage: true,
        estimatedPages: 1,
        estimatedBodyMm: Math.round(est * 10) / 10,
        availableBodyMm: Math.round(avail * 10) / 10,
        bodyRows
      }
    }
  }

  const multiKey = mode === 'readable' ? READABLE_MULTI_PAGE_DENSITY : MULTI_PAGE_DENSITY
  const d = DENSITY_MAP[multiKey]
  const est = estimateBodyMm(rows, currency, d)
  const avail = availableBodyMm(d, hasRemark)
  // 续页没有标题/制表信息/合计行/脚注，只重复表头，所以续页表体容量比首页更大
  const continuationCapacity = Math.max(1, PAGE_BODY_HEIGHT_MM - headHeightMm(d))
  const extraPages = Math.max(0, Math.ceil((est - avail) / continuationCapacity))
  return {
    density: d.key,
    fontPt: densityFontPt(d.key),
    singlePage: false,
    estimatedPages: Math.max(2, 1 + extraPages),
    estimatedBodyMm: Math.round(est * 10) / 10,
    availableBodyMm: Math.round(avail * 10) / 10,
    bodyRows
  }
}

const PRINT_CSS = `
@page { size: A4 landscape; margin: 10mm 12mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  --fs: 11.5px; --title-fs: 20px; --pad-v: 5px; --pad-h: 6px; --lh: 1.45;
  font-family: 'Noto Sans SC','Microsoft YaHei','Noto Sans CJK SC','WenQuanYi Micro Hei',sans-serif;
  color: #111;
  font-size: var(--fs);
  line-height: var(--lh);
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
body.d-compact { --fs: 10.5px; --title-fs: 18px; --pad-v: 3px; --pad-h: 5px; --lh: 1.3; }
body.d-dense { --fs: 9.5px; --title-fs: 16px; --pad-v: 2px; --pad-h: 4px; --lh: 1.2; }
body.d-ultra { --fs: 8.5px; --title-fs: 14px; --pad-v: 1.5px; --pad-h: 3px; --lh: 1.15; }
h1 { text-align: center; font-size: var(--title-fs); font-weight: 700; letter-spacing: 4px; margin: 0 0 6px; }
.meta { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; font-size: calc(var(--fs) + 0.5px); margin: 0 2px 4px; }
.meta .issuer { text-align: left; }
.meta .time { text-align: right; white-space: nowrap; }
.blank-line { display: inline-block; min-width: 170px; border-bottom: 1px solid #222; height: 1em; vertical-align: -2px; }
.remark-line { margin: 0 2px 4px; font-size: calc(var(--fs) + 0.5px); color: #333; overflow-wrap: anywhere; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
col.col-idx { width: 4%; }
col.col-name { width: 9%; }
col.col-item { width: 24%; }
col.col-price { width: 10%; }
col.col-qty { width: 6%; }
col.col-amount { width: 10%; }
col.col-total { width: 11%; }
col.col-sign { width: 13%; }
col.col-remark { width: 13%; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
tbody.person-block { break-inside: avoid; page-break-inside: avoid; }
tbody.total-body { break-inside: avoid; page-break-inside: avoid; }
th, td {
  border: 1px solid #222;
  padding: var(--pad-v) var(--pad-h);
  vertical-align: middle;
  overflow-wrap: anywhere;
  word-break: break-word;
  font-size: var(--fs);
  line-height: var(--lh);
}
th { background: #eef1f5; font-weight: 700; text-align: center; }
th.th-group { background: #e2e8f0; letter-spacing: 1px; }
th .sub { display: block; font-weight: 400; font-size: max(calc(var(--fs) - 1.5px), 7px); color: #444; letter-spacing: 0; }
td.item-name { text-align: left; }
td.c { text-align: center; }
td.r { text-align: right; font-variant-numeric: tabular-nums; }
td.idx-cell { text-align: center; font-variant-numeric: tabular-nums; }
td.name-cell { font-weight: 700; text-align: center; }
td.total-cell { font-weight: 700; text-align: right; background: #fafbfc; font-variant-numeric: tabular-nums; }
td.sign, td.remark { min-height: 26px; }
.empty-note { color: #666; }
tbody.total-body tr.total td { background: #f5f6f8; font-weight: 700; }
.foot { display: flex; justify-content: space-between; margin-top: 8px; font-size: calc(var(--fs) + 0.5px); break-inside: avoid; page-break-inside: avoid; }
`

/**
 * 构建 A4 横向发放表（打印 / PDF 共用）。
 * - 标题居中；标题下方「制表单位」居左、「制表时间」居右；
 * - 左侧固定列：序号｜姓名（纵向合并，姓名只出现一次）；
 * - 右侧两级表头：分组「物资及单价 / 合计」下辖 物资名称｜单价｜数量｜金额｜合计，
 *   分组「签领及备注」下辖 签领｜备注，字段层级清晰；
 * - 金额 = 单价 × 数量（行小计），合计 = 该人全部金额之和（纵向合并），
 *   表末另起「合计（N 人 / M 件）」总行；
 * - 密度自适应：内容多时自动收紧字号/行距/内边距，优先保证单页完整呈现；
 *   确实无法单页容纳时改用可读的 dense 密度分页：保留 <thead> 每页重复、
 *   人员块按高度分块不跨页、页脚页码由主进程附加；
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
        `<td class="r">—</td><td class="c">—</td><td class="r">—</td>` +
        `<td class="total-cell">${money(row.total)}</td>` +
        `<td class="sign"></td><td class="remark"></td>` +
        `</tr></tbody>`
      )
    }
    return chunkItems(row.items, currency, density)
      .map((items, chunkIndex) => {
        const first = chunkIndex === 0
        const label = first ? row.name : `${row.name}（续）`
        const span = items.length
        const trs = items.map((it, idx) => {
          const head = idx === 0
          const cells: string[] = [`<td class="item-name">${esc(it.name)}</td>`]
          cells.push(
            `<td class="r">${money(it.price)}</td>`,
            `<td class="c">${it.quantity}</td>`,
            `<td class="r">${money(it.subtotal)}</td>`
          )
          if (head) {
            // 纵向合并单元格统一放在该块首行，且必须在数据列之后按列序输出
            cells.unshift(
              `<td class="idx-cell" rowspan="${span}">${row.index}</td>`,
              `<td class="c name-cell" rowspan="${span}">${esc(label)}</td>`
            )
            cells.push(
              `<td class="total-cell" rowspan="${span}">${first ? money(row.total) : '—'}</td>`,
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
    `<thead>` +
    `<tr>` +
    `<th rowspan="2">序号</th><th rowspan="2">姓名</th>` +
    `<th colspan="5" class="th-group">物资及单价 / 合计</th>` +
    `<th colspan="2" class="th-group">签领及备注</th>` +
    `</tr>` +
    `<tr>` +
    `<th>物资名称</th><th>单价</th><th>数量</th>` +
    `<th>金额<span class="sub">单价 × 数量</span></th>` +
    `<th>合计<span class="sub">每人</span></th>` +
    `<th>签领</th><th>备注</th>` +
    `</tr>` +
    `</thead>`

  const totalRow =
    `<tbody class="total-body"><tr class="total">` +
    `<td class="total-label" colspan="6">合计（${rows.length} 人 / ${unitCount} 件）</td>` +
    `<td class="r">${money(grandTotal)}</td><td></td><td></td>` +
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
<colgroup><col class="col-idx" /><col class="col-name" /><col class="col-item" /><col class="col-price" /><col class="col-qty" /><col class="col-amount" /><col class="col-total" /><col class="col-sign" /><col class="col-remark" /></colgroup>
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
