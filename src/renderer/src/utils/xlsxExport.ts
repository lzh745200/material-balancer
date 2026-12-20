import * as XLSX from 'xlsx'
import type { PersonRow } from '@/print/rows'
import { round2 } from '@shared/util'

/** 明细表头：与 A4 横向发放表列顺序一致 */
const DETAIL_HEADERS = ['序号', '姓名', '物资名称', '单价', '数量', '金额', '合计', '签领', '备注']

/**
 * 结果导出 XLSX（双 sheet）：
 * - 分配明细：与 A4 横向发放表同九列；同一人多种物资时序号/姓名/合计/签领/备注
 *   纵向合并单元格，姓名只出现一次；金额 = 单价 × 数量，合计 = 每人全部金额之和；
 * - 按人汇总：序号 / 姓名 / 件数 / 总价值，便于快速核对。
 */
export function buildXlsxWorkbook(rows: PersonRow[], title: string, currency: string): Uint8Array {
  const detail: (string | number)[][] = [DETAIL_HEADERS]
  const merges: XLSX.Range[] = []
  let unitCount = 0
  for (const row of rows) {
    if (row.items.length === 0) {
      detail.push([row.index, row.name, '（无分配物资）', '', '', '', 0, '', ''])
      continue
    }
    const startRow = detail.length
    row.items.forEach((it, idx) => {
      unitCount += it.quantity
      detail.push([
        idx === 0 ? row.index : '',
        idx === 0 ? row.name : '',
        it.name,
        it.price,
        it.quantity,
        it.subtotal,
        idx === 0 ? row.total : '',
        '',
        ''
      ])
    })
    if (row.items.length > 1) {
      const endRow = startRow + row.items.length - 1
      // 序号(0) / 姓名(1) / 合计(6) / 签领(7) / 备注(8) 纵向合并
      for (const c of [0, 1, 6, 7, 8]) {
        merges.push({ s: { r: startRow, c }, e: { r: endRow, c } })
      }
    }
  }
  const grand = round2(rows.reduce((acc, r) => acc + r.total, 0))
  detail.push([`合计（${rows.length} 人 / ${unitCount} 件）`, '', '', '', '', '', grand, '', ''])

  const summary: (string | number)[][] = [['序号', '人员姓名', '物资件数', `总价值（${currency}）`]]
  rows.forEach((row) => {
    summary.push([row.index, row.name, row.items.reduce((acc, it) => acc + it.quantity, 0), row.total])
  })
  summary.push(['', '合计', rows.reduce((acc, r) => acc + r.items.reduce((a, it) => a + it.quantity, 0), 0), grand])

  const wb = XLSX.utils.book_new()
  wb.Props = { Title: title }
  const detailSheet = XLSX.utils.aoa_to_sheet(detail)
  detailSheet['!cols'] = [
    { wch: 6 },
    { wch: 12 },
    { wch: 24 },
    { wch: 10 },
    { wch: 7 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 16 }
  ]
  detailSheet['!merges'] = merges
  const summarySheet = XLSX.utils.aoa_to_sheet(summary)
  summarySheet['!cols'] = [{ wch: 6 }, { wch: 14 }, { wch: 10 }, { wch: 14 }]
  XLSX.utils.book_append_sheet(wb, detailSheet, '分配明细')
  XLSX.utils.book_append_sheet(wb, summarySheet, '按人汇总')
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return new Uint8Array(out)
}
