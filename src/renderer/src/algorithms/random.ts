import type { Unit } from '@shared/types'
import { greedyAssign } from './greedy'
import { optimizeAssignment } from './optimize'

/** mulberry32 伪随机数生成器（0 < seed <= 2^32），可注入固定种子以便测试 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a += 0x6d2b79f5
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface RandomOptions {
  /** 随机重启次数，默认 24 */
  restarts?: number
  /** 固定随机种子（测试用）；缺省时使用 Math.random，每次结果不同 */
  seed?: number
  /** 进度回调（0~1），仅用于界面进度展示，不影响结果 */
  onProgress?: (progress: number) => void
}

/**
 * 随机模式（抽奖式）：多次随机打乱物资顺序后贪心 + 局部优化，
 * 取差值最小的结果。在保证均衡的前提下引入随机性。
 */
export function randomAssign(
  units: Unit[],
  personIds: string[],
  options: RandomOptions = {}
): Record<string, string> {
  const restarts = options.restarts ?? 24
  if (personIds.length === 0 || units.length === 0) return {}
  const deterministic = options.seed !== undefined
  const rng = deterministic ? mulberry32(options.seed!) : Math.random

  const shuffled = (): Unit[] => {
    const arr = [...units]
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
    }
    return arr
  }

  let best = greedyAssign(units, personIds)
  let bestDiff = diffOf(best)
  for (let r = 0; r < restarts; r++) {
    const cand = optimizeAssignment(greedyAssign(shuffled(), personIds), units, personIds, {
      maxPasses: 30,
      // 用确定性的操作数预算替代墙钟：同一种子在慢机器上也能复现同一结果。
      // 固定种子时彻底关闭墙钟止损（结果必须可复现）；未固定种子时保留 1.5s 止损保证响应。
      maxOps: 150_000,
      timeBudgetMs: deterministic ? Number.POSITIVE_INFINITY : 1500
    }).assignment
    const d = diffOf(cand)
    if (d < bestDiff - 1e-12) {
      bestDiff = d
      best = cand
    }
    options.onProgress?.((r + 1) / Math.max(1, restarts))
  }
  if (restarts === 0) options.onProgress?.(1)
  return best

  function diffOf(a: Record<string, string>): number {
    if (personIds.length < 2) return 0
    const totals = new Map(personIds.map((id) => [id, 0]))
    for (const u of units) {
      const p = a[u.unitId]
      if (p && totals.has(p)) totals.set(p, totals.get(p)! + u.price)
    }
    let max = -Infinity
    let min = Infinity
    for (const id of personIds) {
      const t = totals.get(id)!
      if (t > max) max = t
      if (t < min) min = t
    }
    return max - min
  }
}
