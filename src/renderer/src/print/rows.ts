import type { Person, Unit } from '@shared/types'
import { round2 } from '@shared/util'

/** 按人员聚合的打印 / 导出行数据（同一物资多件合并为数量） */
export interface PrintItem {
  name: string
  price: number
  quantity: number
  subtotal: number
}

export interface PersonRow {
  index: number
  name: string
  items: PrintItem[]
  total: number
}

/**
 * 打印 / 导出时「物资名称」列的统一写法：同一物资多件合并后追加「×N」，
 * 保证没有单独数量列时也能一眼看清件数（打印、CSV、Excel 口径一致）。
 */
export function formatItemName(item: Pick<PrintItem, 'name' | 'quantity'>): string {
  return item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name
}

/**
 * 由分配结果构建每人一组的行数据：
 * - 只统计 assignment 中有效指向的件
 * - 同一人的同一物资多件合并（数量 = 件数，总价 = 单价 × 数量）
 * - 每项物资必须带有效单价（> 0）：数据层已保证，这里对脏数据抛出可读错误，
 *   避免导出一张缺单价的发放表
 */
export function buildPersonRows(
  people: Person[],
  units: Unit[],
  assignment: Record<string, string>
): PersonRow[] {
  return people.map((p, i) => {
    const grouped = new Map<string, PrintItem>()
    for (const u of units) {
      if (assignment[u.unitId] !== p.id) continue
      const price = round2(u.price)
      if (!Number.isFinite(price) || price <= 0) {
        throw new Error(`物资「${u.name}」缺少有效单价，无法生成发放表`)
      }
      const existing = grouped.get(u.materialId)
      if (existing) {
        existing.quantity += 1
        existing.subtotal = round2(existing.price * existing.quantity)
      } else {
        grouped.set(u.materialId, { name: u.name, price, quantity: 1, subtotal: price })
      }
    }
    const items = [...grouped.values()]
    const total = round2(items.reduce((acc, it) => acc + it.subtotal, 0))
    return { index: i + 1, name: p.name, items, total }
  })
}
