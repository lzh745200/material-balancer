import { distribute, expandUnits, greedyAssignCapped, optimizeAssignment } from '@/algorithms'
import type { AllocationRequest } from './protocol'

export interface ComputeResult {
  assignment: Record<string, string>
  /** 是否发生了改进（仅「重新优化」可能为 false；生成新方案恒为 true） */
  improved: boolean
}

/**
 * 纯函数：按请求执行一次分配计算。
 * Worker 与主线程同步降级路径共用，保证两条路径结果逐位一致。
 */
export function computeAllocation(
  request: AllocationRequest,
  onProgress?: (progress: number) => void
): ComputeResult {
  if (request.kind === 'distribute') {
    const assignment = distribute(request.materials, request.people, request.strategy, {
      optimize: request.options?.optimize,
      random: request.options?.random,
      onProgress
    }).assignment
    onProgress?.(1)
    return { assignment, improved: true }
  }
  if (request.kind === 'surplus') {
    onProgress?.(0.1)
    const units = expandUnits(request.materials)
    const assignment = greedyAssignCapped(units, request.personIds, request.cap)
    onProgress?.(1)
    return { assignment, improved: true }
  }
  const result = optimizeAssignment(request.assignment, request.units, request.personIds, {
    ...request.options,
    locked: request.options.locked ? new Set(request.options.locked) : undefined,
    onProgress
  })
  return { assignment: result.assignment, improved: result.improved }
}
