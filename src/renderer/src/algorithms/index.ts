import type { Material, Person, Strategy, Unit } from '@shared/types'
import { expandUnits } from './expand'
import { greedyAssign } from './greedy'
import { optimizeAssignment, type OptimizeOptions } from './optimize'
import { randomAssign, type RandomOptions } from './random'
import { computeStats, type GlobalStats } from './stats'

export { expandUnits } from './expand'
export { greedyAssign, greedyAssignCapped } from './greedy'
export { optimizeAssignment, type OptimizeOptions, type OptimizeResult } from './optimize'
export { randomAssign, mulberry32, type RandomOptions } from './random'
export { computeStats, type GlobalStats, type PersonStat } from './stats'

/** 自动分配的生成策略（不含 manual，manual 只来自用户手动调整） */
export type AutoStrategy = Exclude<Strategy, 'manual'>

/** 生成参数（来自设置；缺省用算法默认值） */
export interface DistributeOptions {
  optimize?: OptimizeOptions
  random?: RandomOptions
  /** 进度回调（0~1），仅用于界面进度展示，不影响结果 */
  onProgress?: (progress: number) => void
}

export interface DistributeResult {
  /** unitId -> personId */
  assignment: Record<string, string>
  /** 拆分后的独立件（含未分配的） */
  units: Unit[]
  stats: GlobalStats
}

/**
 * 自动分配入口。
 * - greedy：贪心均衡（LPT）
 * - optimized：贪心 + 局部搜索优化（推荐，差距最小）
 * - random：随机模式（抽奖式，多次随机重启取最优）
 *
 * 只统计 active !== false 的人员；被排除的人员不参与均衡。
 * 物资总件数超过上限时抛出异常；无人员或无物资时返回空分配。
 */
export function distribute(
  materials: Material[],
  people: Person[],
  strategy: AutoStrategy,
  options: DistributeOptions = {}
): DistributeResult {
  const units = expandUnits(materials)
  const personIds = people.filter((p) => p.active !== false).map((p) => p.id)

  let assignment: Record<string, string> = {}
  const onProgress = options.onProgress
  if (personIds.length > 0 && units.length > 0) {
    switch (strategy) {
      case 'greedy':
        onProgress?.(0.05)
        assignment = greedyAssign(units, personIds)
        onProgress?.(1)
        break
      case 'optimized':
        assignment = optimizeAssignment(greedyAssign(units, personIds), units, personIds, {
          ...options.optimize,
          maxPasses: options.optimize?.maxPasses,
          maxOps: options.optimize?.maxOps,
          // 局部优化占整体进度的大部分：把内部 0~1 映射到 5%~95%
          onProgress: onProgress ? (r) => onProgress(0.05 + r * 0.9) : undefined
        }).assignment
        onProgress?.(1)
        break
      case 'random':
        assignment = randomAssign(units, personIds, {
          ...options.random,
          onProgress: onProgress ? (r) => onProgress(0.05 + r * 0.9) : undefined
        })
        onProgress?.(1)
        break
      default: {
        // 穷尽性保护：新增策略而忘记在此分发时，编译期与运行期都会失败
        const unreachable: never = strategy
        throw new Error(`未知的分配策略：${String(unreachable)}`)
      }
    }
  } else {
    onProgress?.(1)
  }
  return { assignment, units, stats: computeStats(assignment, units, personIds) }
}
