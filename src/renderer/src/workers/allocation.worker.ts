import { computeAllocation } from './compute'
import type { AllocationResponse, WorkerRequest } from './protocol'

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage: (message: AllocationResponse) => void
}

const ctx = self as unknown as WorkerScope

ctx.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const { id, request } = event.data
  try {
    const result = computeAllocation(request, (progress) => {
      ctx.postMessage({ id, type: 'progress', progress })
    })
    ctx.postMessage({
      id,
      type: 'done',
      assignment: result.assignment,
      improved: result.improved
    })
  } catch (err) {
    ctx.postMessage({ id, type: 'error', message: (err as Error).message || '分配计算失败' })
  }
}
