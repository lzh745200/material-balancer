import type { AllocationRequest, AllocationResponse, WorkerRequest } from './protocol'

export interface AllocationOutcome {
  assignment: Record<string, string>
  improved: boolean
}

interface Pending {
  resolve: (result: AllocationOutcome) => void
  reject: (err: Error) => void
  onProgress?: (progress: number) => void
}

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, Pending>()

/** 当前环境是否支持 Web Worker（happy-dom / SSR 等测试环境下降级为主线程同步计算） */
export function workerAvailable(): boolean {
  return typeof Worker !== 'undefined'
}

/** 是否为用户主动取消（调用方应静默处理，不作为错误提示） */
export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

function failAll(err: Error): void {
  const list = [...pending.values()]
  pending.clear()
  for (const p of list) p.reject(err)
}

function disposeWorker(): void {
  if (worker) {
    worker.terminate()
    worker = null
  }
}

function ensureWorker(): Worker {
  if (worker) return worker
  const w = new Worker(new URL('./allocation.worker.ts', import.meta.url), { type: 'module' })
  w.onmessage = (event: MessageEvent<AllocationResponse>): void => {
    const msg = event.data
    const p = pending.get(msg.id)
    if (!p) return
    if (msg.type === 'progress') {
      p.onProgress?.(Math.max(0, Math.min(1, msg.progress)))
      return
    }
    pending.delete(msg.id)
    if (msg.type === 'done') {
      p.resolve({ assignment: msg.assignment, improved: msg.improved })
    } else {
      p.reject(new Error(msg.message))
    }
  }
  w.onerror = (event: ErrorEvent): void => {
    disposeWorker()
    failAll(new Error(event.message || '算法线程异常，请重试'))
  }
  worker = w
  return w
}

/** 在 Worker 中执行一次分配计算；同一时间界面只发起一个任务 */
export function runAllocation(
  request: AllocationRequest,
  onProgress?: (progress: number) => void
): Promise<AllocationOutcome> {
  return new Promise<AllocationOutcome>((resolve, reject) => {
    const id = nextId++
    const w = ensureWorker()
    pending.set(id, { resolve, reject, onProgress })
    const message: WorkerRequest = { id, request }
    w.postMessage(message)
  })
}

/** 取消当前任务：终止 Worker 并让等待方收到 AbortError（下次调用会重建 Worker） */
export function cancelAllocation(): void {
  if (!pending.size && !worker) return
  const err = new Error('已取消生成')
  err.name = 'AbortError'
  failAll(err)
  disposeWorker()
}
