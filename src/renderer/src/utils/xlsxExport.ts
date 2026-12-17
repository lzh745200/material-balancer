import * as XLSX from 'xlsx'
import type { PersonRow } from '@/print/rows'
import { formatItemName } from '@/print/rows'
import { round2 } from '@shared/util'

/**
 * 结果导出 XLSX（双 sheet）：
 * - 分配明细：与 A4 发放表同列（物资名称｜姓名｜单价｜总价｜签领｜备注），
 *   同一人多种物资时姓名/签领/备注纵向合并单元格，姓名只出现一次；
 * - 按人汇总：序号 / 姓名 / 件数 / 总价值，便于快速核对。
 */
export function buildXlsxWorkbook(rows: PersonRow[], title: string, currency: string): Uint8Array {
  const detail: (string | number)[][] = [['物资名称', '姓名', '单价', '总价', '签领', '备注']]
  const merges: XLSX.Range[] = []
  let unitCount = 0
  for (const row of rows) {
    if (row.items.length === 0) {
      detail.push(['（无分配物资）', row.name, '', '', '', ''])
      continue
    }
    const startRow = detail.length
    row.items.forEach((it, idx) => {
      unitCount += it.quantity
      detail.push([
        formatItemName(it),
        idx === 0 ? row.name : '',
        it.price,
        it.subtotal,
        '',
        ''
      ])
    })
    if (row.items.length > 1) {
      const endRow = startRow + row.items.length - 1
      merges.push(
        { s: { r: startRow, c: 1 }, e: { r: endRow, c: 1 } },
        { s: { r: startRow, c: 4 }, e: { r: endRow, c: 4 } },
        { s: { r: startRow, c: 5 }, e: { r: endRow, c: 5 } }
      )
    }
  }
  const grand = round2(rows.reduce((acc, r) => acc + r.total, 0))
  detail.push([`合计（${rows.length} 人 / ${unitCount} 件）`, '', '', grand, '', ''])

  const summary: (string | number)[][] = [['序号', '人员姓名', '物资件数', `总价值（${currency}）`]]
  rows.forEach((row) => {
    summary.push([row.index, row.name, row.items.reduce((acc, it) => acc + it.quantity, 0), row.total])
  })
  summary.push(['', '合计', rows.reduce((acc, r) => acc + r.items.reduce((a, it) => a + it.quantity, 0), 0), grand])

  const wb = XLSX.utils.book_new()
  wb.Props = { Title: title }
  const detailSheet = XLSX.utils.aoa_to_sheet(detail)
  detailSheet['!cols'] = [
    { wch: 26 },
    { wch: 12 },
    { wch: 10 },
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
