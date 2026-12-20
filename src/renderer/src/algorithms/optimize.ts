import type { OptimizeObjective, Unit } from '@shared/types'

export interface OptimizeOptions {
  /** 最大迭代轮数，默认 100 */
  maxPasses?: number
  /**
   * 候选操作评估次数上限（跨轮累计），默认 2_000_000。
   * 这是主要的确定性预算：同一输入总是评估同样多的候选，
   * 保证结果与机器速度无关。
   */
  maxOps?: number
  /**
   * 墙钟止损（毫秒），默认不启用（Infinity）——默认结果完全由操作数预算决定，
   * 同输入必同结果。仅在显式传入有限值时才按时间止损（命中时结果可能不确定并 console.warn）。
   */
  timeBudgetMs?: number
  /** 锁定的件：不作为移动 / 交换候选（手动锁定重优化用） */
  locked?: ReadonlySet<string>
  /**
   * 每人总价值上限（「允许剩余」模式重新优化时保持人均上限）；
   * 缺省表示不限制。与 greedyAssignCapped 的 1e-9 容差保持一致。
   */
  cap?: number
  /** 优化目标：range=最小化（最高-最低）差值（默认）；std=最小化方差（更均匀） */
  objective?: OptimizeObjective
  /** 进度回调（0~1），仅用于界面进度展示，不影响确定性结果 */
  onProgress?: (progress: number) => void
}

export interface OptimizeResult {
  assignment: Record<string, string>
  /** 实际执行的轮数 */
  passes: number
  /** 是否发生了改进 */
  improved: boolean
}

/** 单次优化操作描述 */
interface Op {
  gain: number
  /** 'move'：unit 移到 toPerson；'swap'：交换 unitA 与 unitB（两人各一件） */
  kind: 'move' | 'swap'
  unitId?: string
  toPerson?: string
  unitA?: string
  unitB?: string
}

const EPS = 1e-9
/** 人均上限容差（与 greedyAssignCapped 保持一致，避免浮点尾差误杀合法操作） */
const CAP_EPS = 1e-9

/**
 * 局部搜索优化：在现有分配基础上，通过「单件移动」与「两件交换」
 * 逐步缩小（最高总价值 - 最低总价值）。
 *
 * 每一轮枚举所有候选操作，取改进量最大者执行（best-improvement），
 * 无改进或达到轮数 / 操作数预算即停止。确定性：按固定顺序枚举、
 * 并列取先者，预算按评估次数计数，与机器速度无关。
 */
export function optimizeAssignment(
  assignment: Record<string, string>,
  units: Unit[],
  personIds: string[],
  options: OptimizeOptions = {}
): OptimizeResult {
  const maxPasses = options.maxPasses ?? 100
  const maxOps = options.maxOps ?? 2_000_000
  const work: Record<string, string> = { ...assignment }
  const result: OptimizeResult = { assignment: work, passes: 0, improved: false }

  if (personIds.length < 2 || units.length === 0) return result

  const unitsById = new Map(units.map((u) => [u.unitId, u]))
  const totalOf = new Map<string, number>(personIds.map((id) => [id, 0]))
  const ownedBy = new Map<string, string[]>() // personId -> unitId[]（按传入顺序）
  for (const id of personIds) ownedBy.set(id, [])
  for (const u of units) {
    const owner = work[u.unitId]
    if (!owner || !totalOf.has(owner)) continue // 忽略指向已删除人员的脏数据
    ownedBy.get(owner)!.push(u.unitId)
    totalOf.set(owner, totalOf.get(owner)! + u.price)
  }

  const objective: OptimizeObjective = options.objective ?? 'range'
  const onProgress = options.onProgress
  const totalSum = personIds.reduce((acc, id) => acc + totalOf.get(id)!, 0)
  const mean = totalSum / personIds.length

  /**
   * 当前分配的目标函数值（越小越好）：
   * range = 最高总价值 - 最低总价值；std = 各人总价值相对均值的平方和（方差的单调量）。
   */
  const costOf = (): number => {
    if (objective === 'std') {
      let sum = 0
      for (const id of personIds) {
        const d = totalOf.get(id)! - mean
        sum += d * d
      }
      return sum
    }
    let max = -Infinity
    let min = Infinity
    for (const id of personIds) {
      const t = totalOf.get(id)!
      if (t > max) max = t
      if (t < min) min = t
    }
    return max - min
  }

  /**
   * 假设把两人（可相同）的总价值分别改为 aNew / bNew 后的目标函数值。
   * 只有两个值变化，直接扫描一遍人员总价即可，无需复制 Map。
   */
  const costWith = (pa: string, aNew: number, pb: string, bNew: number): number => {
    if (objective === 'std') {
      let sum = 0
      for (const id of personIds) {
        const t = id === pa ? aNew : id === pb ? bNew : totalOf.get(id)!
        const d = t - mean
        sum += d * d
      }
      return sum
    }
    let max = -Infinity
    let min = Infinity
    for (const id of personIds) {
      const t = id === pa ? aNew : id === pb ? bNew : totalOf.get(id)!
      if (t > max) max = t
      if (t < min) min = t
    }
    return max - min
  }

  let ops = 0
  let lastProgress = -1
  const outOfBudget = (): boolean => ops >= maxOps
  const reportProgress = (): void => {
    if (!onProgress) return
    const p = Math.min(1, ops / maxOps)
    if (p >= 1 || p - lastProgress >= 0.02) {
      lastProgress = p
      onProgress(p)
    }
  }
  const locked = options.locked
  const cap = options.cap

  /** 枚举全部候选操作，返回改进量最大的一个（无改进返回 null） */
  const findBestOp = (): Op | null => {
    if (outOfBudget()) return null
    const curCost = costOf()
    let best: Op | null = null
    let bestGain = EPS

    // 单件移动：unit 从其主人移到其他人
    for (const u of units) {
      if (outOfBudget()) break
      if (locked?.has(u.unitId)) continue
      const owner = work[u.unitId]
      if (!owner || !totalOf.has(owner)) continue
      const ownerTotal = totalOf.get(owner)!
      for (const target of personIds) {
        if (outOfBudget()) break
        if (target === owner) continue
        const targetTotal = totalOf.get(target)!
        // 允许剩余模式：不能把任何人推过人均上限
        if (cap !== undefined && targetTotal + u.price > cap + CAP_EPS) continue
        ops++
        if ((ops & 2047) === 0) reportProgress()
        const gain = curCost - costWith(owner, ownerTotal - u.price, target, targetTotal + u.price)
        if (gain > bestGain) {
          bestGain = gain
          best = { gain, kind: 'move', unitId: u.unitId, toPerson: target }
        }
      }
    }

    // 两件交换：personA 的一件 与 personB 的一件互换
    swap: for (let i = 0; i < personIds.length; i++) {
      if (outOfBudget()) break
      const paId = personIds[i]
      const listA = ownedBy.get(paId)!
      for (let j = i + 1; j < personIds.length; j++) {
        if (outOfBudget()) break swap
        const pbId = personIds[j]
        const listB = ownedBy.get(pbId)!
        for (const ua of listA) {
          if (outOfBudget()) break swap
          if (locked?.has(ua)) continue
          const priceA = unitsById.get(ua)!.price
          for (const ub of listB) {
            if (outOfBudget()) break swap
            if (locked?.has(ub)) continue
            const priceB = unitsById.get(ub)!.price
            const newA = totalOf.get(paId)! - priceA + priceB
            const newB = totalOf.get(pbId)! - priceB + priceA
            // 允许剩余模式：交换后双方都不得越过人均上限
            if (cap !== undefined && (newA > cap + CAP_EPS || newB > cap + CAP_EPS)) continue
            ops++
            if ((ops & 2047) === 0) reportProgress()
            const gain = curCost - costWith(paId, newA, pbId, newB)
            if (gain > bestGain) {
              bestGain = gain
              best = { gain, kind: 'swap', unitA: ua, unitB: ub }
            }
          }
        }
      }
    }
    return best
  }

  const timeBudgetMs = options.timeBudgetMs ?? Number.POSITIVE_INFINITY
  const hardDeadline = Number.isFinite(timeBudgetMs)
    ? Date.now() + timeBudgetMs
    : Number.POSITIVE_INFINITY
  while (result.passes < maxPasses) {
    if (Date.now() >= hardDeadline) {
      console.warn('[optimize] 命中显式设置的墙钟止损，本次结果可能不确定')
      break
    }
    const op = findBestOp()
    if (!op) break
    if (op.kind === 'move') {
      const owner = work[op.unitId!]!
      const price = unitsById.get(op.unitId!)!.price
      const from = ownedBy.get(owner)!
      const idx = from.indexOf(op.unitId!)
      const to = ownedBy.get(op.toPerson!)!
      if (idx === -1 || !to) throw new Error('内部状态不一致：分配记录与人员映射不同步')
      from.splice(idx, 1)
      to.push(op.unitId!)
      totalOf.set(owner, totalOf.get(owner)! - price)
      totalOf.set(op.toPerson!, totalOf.get(op.toPerson!)! + price)
      work[op.unitId!] = op.toPerson!
    } else {
      const paId = work[op.unitA!]!
      const pbId = work[op.unitB!]!
      const priceA = unitsById.get(op.unitA!)!.price
      const priceB = unitsById.get(op.unitB!)!.price
      work[op.unitA!] = pbId
      work[op.unitB!] = paId
      const listA = ownedBy.get(paId)!
      const listB = ownedBy.get(pbId)!
      const idxA = listA.indexOf(op.unitA!)
      const idxB = listB.indexOf(op.unitB!)
      if (idxA === -1 || idxB === -1) throw new Error('内部状态不一致：分配记录与人员映射不同步')
      listA[idxA] = op.unitB!
      listB[idxB] = op.unitA!
      totalOf.set(paId, totalOf.get(paId)! - priceA + priceB)
      totalOf.set(pbId, totalOf.get(pbId)! - priceB + priceA)
    }
    result.passes++
    result.improved = true
  }
  onProgress?.(1)
  return result
}
