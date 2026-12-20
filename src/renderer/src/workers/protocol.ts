import type { AutoStrategy, OptimizeOptions, RandomOptions } from '@/algorithms'
import type { Material, Person, Unit } from '@shared/types'

/**
 * 主线程与分配 Worker 之间的消息协议。
 * 所有字段都必须是可结构化克隆的纯数据（不能含 Set / 函数 / Vue 响应式代理）。
 */

export type SerializableOptimizeOptions = Omit<OptimizeOptions, 'locked' | 'onProgress'>

export interface SerializableReoptimizeOptions extends SerializableOptimizeOptions {
  /** 锁定件 id（Worker 内重建为 Set） */
  locked?: string[]
}

export interface SerializableDistributeOptions {
  optimize?: SerializableOptimizeOptions
  random?: Omit<RandomOptions, 'onProgress'>
}

export type AllocationRequest =
  | {
      kind: 'distribute'
      materials: Material[]
      people: Person[]
      strategy: AutoStrategy
      options?: SerializableDistributeOptions
    }
  | { kind: 'surplus'; materials: Material[]; personIds: string[]; cap: number }
  | {
      kind: 'reoptimize'
      assignment: Record<string, string>
      units: Unit[]
      personIds: string[]
      options: SerializableReoptimizeOptions
    }

export interface WorkerRequest {
  id: number
  request: AllocationRequest
}

export type AllocationResponse =
  | { id: number; type: 'progress'; progress: number }
  | {
      id: number
      type: 'done'
      assignment: Record<string, string>
      improved: boolean
    }
  | { id: number; type: 'error'; message: string }
