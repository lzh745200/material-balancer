import type { PersonRow } from '@/print/rows'
import { formatItemName } from '@/print/rows'

/**
 * CSV 单元格转义。
 * 除分隔符/换行加引号外，对可能被 Excel 当公式执行的值（以 = + - @ 或制表符开头）
 * 前置单引号，防止导入数据经导出后触发公式注入。
 */
function cell(v: string | number): string {
  const s = String(v)
  const guarded = /^(?:\s*[=+\-@]|[\t\r])/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded
}

const fmt = (v: number) => String(Math.round(v * 100) / 100)

/**
 * 构建物资发放明细 CSV（不含 BOM，主进程写盘时统一加 BOM）。
 * 列与 A4 发放表完全一致：物资名称｜姓名｜单价｜总价｜签领｜备注；
 * 同一人多种物资时姓名只写在首行（对应打印表的纵向合并单元格）。
 */
export function buildDetailCsv(rows: PersonRow[]): string {
  const lines: string[] = []
  lines.push(['物资名称', '姓名', '单价', '总价', '签领', '备注'].map(cell).join(','))
  for (const row of rows) {
    if (row.items.length === 0) {
      lines.push(['（无分配物资）', cell(row.name), '', '', '', ''].join(','))
      continue
    }
    row.items.forEach((it, idx) => {
      lines.push(
        [
          cell(formatItemName(it)),
          idx === 0 ? cell(row.name) : '',
          fmt(it.price),
          fmt(it.subtotal),
          '',
          ''
        ].join(',')
      )
    })
  }
  const grand = Math.round(rows.reduce((acc, r) => acc + r.total, 0) * 100) / 100
  const units = rows.reduce((acc, r) => acc + r.items.reduce((a, it) => a + it.quantity, 0), 0)
  lines.push(
    [`合计（${rows.length} 人 / ${units} 件）`, '', '', fmt(grand), '', ''].map(cell).join(',')
  )
  return lines.join('\r\n') + '\r\n'
}
