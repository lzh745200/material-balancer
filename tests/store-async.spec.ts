import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const client = vi.hoisted(() => ({
  available: true,
  runAllocation: vi.fn(),
  cancelAllocation: vi.fn(),
  workerAvailable: () => client.available
}))

vi.mock('@/workers/client', () => ({
  runAllocation: client.runAllocation,
  cancelAllocation: client.cancelAllocation,
  workerAvailable: client.workerAvailable,
  isAbortError: (err: unknown) => err instanceof Error && err.name === 'AbortError'
}))

import { useProjectStore } from '@/stores/project'
import type { AllocationOutcome } from '@/workers/client'

function abortError(): Error {
  const err = new Error('已取消生成')
  err.name = 'AbortError'
  return err
}

function setup(): { store: ReturnType<typeof useProjectStore>; unitId: string; p1: string; p2: string } {
  const store = useProjectStore()
  store.addMaterial('A', 10, 1)
  store.addPerson('张三')
  store.addPerson('李四')
  return {
    store,
    unitId: store.units[0].unitId,
    p1: store.people[0].id,
    p2: store.people[1].id
  }
}

describe('store 异步生成（Worker 路径）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    client.available = true
    client.runAllocation.mockReset()
    client.cancelAllocation.mockReset()
  })

  it('生成期间暴露进度，完成后写入方案并清理状态', async () => {
    const { store, unitId, p1 } = setup()
    let progressCb: ((p: number) => void) | undefined
    let resolveFn: ((v: AllocationOutcome) => void) | undefined
    client.runAllocation.mockImplementation((_req, onProgress) => {
      progressCb = onProgress
      return new Promise<AllocationOutcome>((resolve) => {
        resolveFn = resolve
      })
    })

    const promise = store.generateAllocationAsync('optimized')
    expect(store.generating).toBe(true)
    expect(store.generateStage).toContain('生成')
    progressCb?.(0.42)
    expect(store.generateProgress).toBeCloseTo(0.42)
    resolveFn?.({ assignment: { [unitId]: p1 }, improved: true })

    await expect(promise).resolves.toBe(true)
    expect(store.generating).toBe(false)
    expect(store.generateProgress).toBe(0)
    expect(store.schemes).toHaveLength(1)
    expect(store.activeAssignment[unitId]).toBe(p1)
  })

  it('取消生成：调用取消并静默返回 false，不产生方案', async () => {
    const { store } = setup()
    let rejectFn: ((e: Error) => void) | undefined
    client.runAllocation.mockImplementation(
      () =>
        new Promise<AllocationOutcome>((_resolve, reject) => {
          rejectFn = reject
        })
    )
    client.cancelAllocation.mockImplementation(() => {
      rejectFn?.(abortError())
    })

    const promise = store.generateAllocationAsync('optimized')
    expect(store.generating).toBe(true)
    store.cancelGeneration()
    expect(client.cancelAllocation).toHaveBeenCalledTimes(1)
    await expect(promise).resolves.toBe(false)
    expect(store.generating).toBe(false)
    expect(store.schemes).toHaveLength(0)
  })

  it('生成期间数据发生变化时丢弃过期结果并报错', async () => {
    const { store, unitId, p1 } = setup()
    let resolveFn: ((v: AllocationOutcome) => void) | undefined
    client.runAllocation.mockImplementation(
      () =>
        new Promise<AllocationOutcome>((resolve) => {
          resolveFn = resolve
        })
    )

    const promise = store.generateAllocationAsync('optimized')
    store.addMaterial('B', 5, 1) // 触发 dataRevision 变化
    resolveFn?.({ assignment: { [unitId]: p1 }, improved: true })
    await expect(promise).rejects.toThrow(/数据已发生变化/)
    expect(store.generating).toBe(false)
    expect(store.schemes).toHaveLength(0)
  })

  it('计算异常向上抛出并恢复状态', async () => {
    const { store } = setup()
    client.runAllocation.mockRejectedValue(new Error('算法线程异常'))
    await expect(store.generateAllocationAsync('greedy')).rejects.toThrow('算法线程异常')
    expect(store.generating).toBe(false)
    expect(store.schemes).toHaveLength(0)
  })

  it('重新优化走异步路径：有改进写入历史，无改进不写', async () => {
    const { store, unitId, p1 } = setup()
    store.generateAllocation('greedy')
    const historyBefore = store.past.length

    client.runAllocation.mockResolvedValueOnce({ assignment: { [unitId]: p1 }, improved: true })
    await expect(store.reoptimizeCurrentAsync()).resolves.toBe(true)
    expect(store.past.length).toBe(historyBefore + 1)

    client.runAllocation.mockResolvedValueOnce({
      assignment: { [unitId]: p1 },
      improved: false
    })
    await expect(store.reoptimizeCurrentAsync()).resolves.toBe(false)
    expect(store.past.length).toBe(historyBefore + 1)
    expect(store.generating).toBe(false)
  })

  it('取消重新优化返回 null（与「已最优」false 区分）', async () => {
    const { store } = setup()
    store.generateAllocation('greedy')
    let rejectFn: ((e: Error) => void) | undefined
    client.runAllocation.mockImplementation(
      () =>
        new Promise<AllocationOutcome>((_resolve, reject) => {
          rejectFn = reject
        })
    )
    client.cancelAllocation.mockImplementation(() => {
      rejectFn?.(abortError())
    })

    const promise = store.reoptimizeCurrentAsync()
    expect(store.generating).toBe(true)
    store.cancelGeneration()
    await expect(promise).resolves.toBeNull()
    expect(store.generating).toBe(false)
  })

  it('新建项目时终止进行中的后台计算，过期结果不会报错或写入', async () => {
    const { store } = setup()
    let rejectFn: ((e: Error) => void) | undefined
    client.runAllocation.mockImplementation(
      () =>
        new Promise<AllocationOutcome>((_resolve, reject) => {
          rejectFn = reject
        })
    )
    client.cancelAllocation.mockImplementation(() => {
      rejectFn?.(abortError())
    })

    const promise = store.generateAllocationAsync('optimized')
    expect(store.generating).toBe(true)
    store.newProject()
    expect(client.cancelAllocation).toHaveBeenCalled()
    await expect(promise).resolves.toBe(false)
    expect(store.generating).toBe(false)
    expect(store.schemes).toHaveLength(0)
  })

  it('无 Worker 环境自动降级同步计算', async () => {
    const { store, unitId } = setup()
    client.available = false
    await expect(store.generateAllocationAsync('greedy')).resolves.toBe(true)
    expect(client.runAllocation).not.toHaveBeenCalled()
    expect(store.activeAssignment[unitId]).toBeDefined()
  })
})
