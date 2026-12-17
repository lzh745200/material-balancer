import type { PersonRow, PrintItem } from './rows'
import { formatItemName } from './rows'

export interface PrintInput {
  /** 表格标题，如「物资分配领取表」 */
  title: string
  /** 制表单位（显示在表格左上方；留空时打印为手写横线） */
  issuer: string
  remark: string
  currency: string
  rows: PersonRow[]
  generatedAt: string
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

const PRINT_CSS = `
@page { size: A4 landscape; margin: 10mm 12mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: 'Noto Sans SC','Microsoft YaHei','Noto Sans CJK SC','WenQuanYi Micro Hei',sans-serif;
  color: #111;
  font-size: 12.5px;
  line-height: 1.5;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
h1 { text-align: center; font-size: 22px; font-weight: 700; letter-spacing: 4px; margin: 0 0 8px; }
.meta { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; font-size: 13px; margin: 0 2px 6px; }
.meta .issuer { text-align: left; }
.meta .time { text-align: right; white-space: nowrap; }
.blank-line { display: inline-block; min-width: 170px; border-bottom: 1px solid #222; height: 1em; vertical-align: -2px; }
.remark-line { margin: 0 2px 6px; font-size: 12px; color: #333; overflow-wrap: anywhere; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
col.col-material { width: 34%; }
col.col-person { width: 12%; }
col.col-price { width: 14%; }
col.col-total { width: 14%; }
col.col-sign { width: 13%; }
col.col-remark { width: 13%; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
tbody.person-block { break-inside: avoid; page-break-inside: avoid; }
tbody.total-body { break-inside: avoid; page-break-inside: avoid; }
th, td { border: 1px solid #222; padding: 7px 8px; vertical-align: middle; overflow-wrap: anywhere; word-break: break-word; }
th { background: #eef1f5; font-size: 13px; font-weight: 700; text-align: center; letter-spacing: 1px; padding: 8px 6px; white-space: nowrap; }
td.item-name { text-align: left; padding-left: 10px; }
td.c { text-align: center; }
td.r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.name-cell { font-weight: 700; }
td.sign, td.remark { min-height: 28px; }
tbody.total-body tr.total td { background: #f5f6f8; font-weight: 700; }
.empty-note { color: #666; }
.foot { display: flex; justify-content: space-between; margin-top: 12px; font-size: 12.5px; break-inside: avoid; page-break-inside: avoid; }
`

/**
 * 每个「人员块」最多保留的行数：不超过该值时整块禁止跨页（姓名/签领/备注纵向合并单元格
 * 不会在分页处被截断）；超过时按块拆分，后续块姓名标注「（续）」，保证每页都完整可读。
 */
const MAX_ROWS_PER_BLOCK = 14

/**
 * 构建 A4 横向发放表（打印 / PDF 共用）。
 * - 标题居中；标题下方「制表单位」居左、「制表时间」居右；
 * - 列依次为：物资名称｜姓名｜单价｜总价｜签领｜备注；
 * - 全表实线边框、固定列宽、行距列距适中；
 * - 同一人姓名/签领/备注纵向合并，姓名只出现一次（杜绝姓名重复）；
 * - <thead> 每页自动重复；人员块不跨页；合计行独立成块；
 * - 同一物资多件合并为一行，物资名称显示「名称 ×N」，总价 = 单价 × N；
 * - <!--FONT_INJECT--> 由主进程替换为内置字体 @font-face；
 * - <!--PDF_PAGE_OVERRIDE--> 在导出 PDF 且开启页码时由主进程注入 @page 覆盖。
 */
export function buildPrintHtml(input: PrintInput): string {
  const { title, issuer, remark, currency, rows, generatedAt } = input

  const money = (v: number): string => `${esc(currency)}${fmt(v)}`
  const blocks: string[] = []
  let grandTotal = 0
  let unitCount = 0

  const renderPersonBlock = (row: PersonRow): string => {
    if (row.items.length === 0) {
      return (
        `<tbody class="person-block"><tr>` +
        `<td class="item-name empty-note">（无分配物资）</td>` +
        `<td class="c name-cell">${esc(row.name)}</td>` +
        `<td class="c">—</td><td class="r">—</td><td class="sign"></td><td class="remark"></td>` +
        `</tr></tbody>`
      )
    }
    const chunks: PrintItem[][] = []
    for (let i = 0; i < row.items.length; i += MAX_ROWS_PER_BLOCK) {
      chunks.push(row.items.slice(i, i + MAX_ROWS_PER_BLOCK))
    }
    return chunks
      .map((items, chunkIndex) => {
        const label = chunkIndex === 0 ? row.name : `${row.name}（续）`
        const trs = items.map((it, idx) => {
          const first = idx === 0
          const cells: string[] = [`<td class="item-name">${esc(formatItemName(it))}</td>`]
          if (first) {
            cells.push(`<td class="c name-cell" rowspan="${items.length}">${esc(label)}</td>`)
          }
          cells.push(`<td class="r">${money(it.price)}</td>`, `<td class="r">${money(it.subtotal)}</td>`)
          if (first) {
            cells.push(
              `<td class="sign" rowspan="${items.length}"></td>`,
              `<td class="remark" rowspan="${items.length}"></td>`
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
    `<th>物资名称</th><th>姓名</th><th>单价</th><th>总价</th><th>签领</th><th>备注</th>` +
    `</tr></thead>`

  const totalRow =
    `<tbody class="total-body"><tr class="total">` +
    `<td class="total-label" colspan="2">合计（${rows.length} 人 / ${unitCount} 件）</td>` +
    `<td class="r">—</td><td class="r">${money(grandTotal)}</td><td></td><td></td>` +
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
<body>
<h1>${esc(title)}</h1>
<div class="meta">
  <span class="issuer">制表单位：${issuerHtml}</span>
  <span class="time">制表时间：${esc(generatedAt)}</span>
</div>
${remark ? `<div class="remark-line">备注：${esc(remark)}</div>` : ''}
<table>
<colgroup><col class="col-material" /><col class="col-person" /><col class="col-price" /><col class="col-total" /><col class="col-sign" /><col class="col-remark" /></colgroup>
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
