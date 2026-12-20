import type { PersonRow } from '@/print/rows'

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
 * 列与 A4 横向发放表一致：
 * 序号｜姓名｜物资名称｜单价｜数量｜金额｜合计｜签领｜备注；
 * 同一人多种物资时序号/姓名/合计只写在首行（对应打印表的纵向合并单元格），
 * 金额 = 单价 × 数量（行小计），合计 = 该人全部金额之和。
 */
export function buildDetailCsv(rows: PersonRow[]): string {
  const lines: string[] = []
  lines.push(
    ['序号', '姓名', '物资名称', '单价', '数量', '金额', '合计', '签领', '备注'].map(cell).join(',')
  )
  for (const row of rows) {
    if (row.items.length === 0) {
      lines.push([row.index, cell(row.name), '（无分配物资）', '', '', '', 0, '', ''].join(','))
      continue
    }
    row.items.forEach((it, idx) => {
      lines.push(
        [
          idx === 0 ? row.index : '',
          idx === 0 ? cell(row.name) : '',
          cell(it.name),
          fmt(it.price),
          it.quantity,
          fmt(it.subtotal),
          idx === 0 ? fmt(row.total) : '',
          '',
          ''
        ].join(',')
      )
    })
  }
  const grand = Math.round(rows.reduce((acc, r) => acc + r.total, 0) * 100) / 100
  const units = rows.reduce((acc, r) => acc + r.items.reduce((a, it) => a + it.quantity, 0), 0)
  lines.push(
    [`合计（${rows.length} 人 / ${units} 件）`, '', '', '', '', '', fmt(grand), '', '']
      .map(cell)
      .join(',')
  )
  return lines.join('\r\n') + '\r\n'
}
