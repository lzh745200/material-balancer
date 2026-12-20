import { describe, expect, it } from 'vitest'
import { distribute, expandUnits, greedyAssign, optimizeAssignment } from '@/algorithms'
import { computeAllocation } from '@/workers/compute'
import type { Material, Person, Unit } from '@shared/types'

function mkMaterials(prices: number[]): Material[] {
  return prices.map((p, i) => ({ id: `m${i + 1}`, name: `物资${i + 1}`, price: p, quantity: 1 }))
}
function mkPeople(n: number): Person[] {
  return Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `人员${i + 1}` }))
}

describe('computeAllocation（Worker 与主线程共用计算核心）', () => {
  it('distribute 三种策略与同步 distribute 结果完全一致', () => {
    const materials = mkMaterials(Array.from({ length: 60 }, (_, i) => ((i * 17) % 47) + 1))
    const people = mkPeople(7)
    for (const strategy of ['greedy', 'optimized', 'random'] as const) {
      const options = {
        optimize: { maxPasses: 50 },
        random: { restarts: 4, seed: 123 }
      }
      const sync = distribute(materials, people, strategy, options).assignment
      const viaWorkerCore = computeAllocation({
        kind: 'distribute',
        materials,
        people,
        strategy,
        options
      }).assignment
      expect(viaWorkerCore).toEqual(sync)
    }
  })

  it('surplus 模式遵守自定义上限，装不下的件留空', () => {
    const materials = mkMaterials([6, 5, 4, 3, 2, 1])
    const res = computeAllocation({
      kind: 'surplus',
      materials,
      personIds: ['p1', 'p2'],
      cap: 10.5
    })
    expect(res.improved).toBe(true)
    const units = expandUnits(materials)
    const totals = [0, 0]
    for (const u of units) {
      const owner = res.assignment[u.unitId]
      if (owner === 'p1') totals[0] += u.price
      if (owner === 'p2') totals[1] += u.price
    }
    expect(totals.every((t) => t <= 10.5 + 1e-9)).toBe(true)
    expect(Object.keys(res.assignment).length).toBe(5)
  })

  it('reoptimize 遵守锁定件与上限，并如实返回 improved', () => {
    const units: Unit[] = expandUnits(mkMaterials([20, 20, 10, 20]))
    const ids = ['p1', 'p2']
    const assignment = { 'm1#1': 'p1', 'm2#1': 'p1', 'm3#1': 'p1', 'm4#1': 'p2' }
    const locked = ['m1#1']
    const res = computeAllocation({
      kind: 'reoptimize',
      assignment,
      units,
      personIds: ids,
      options: { cap: 35, locked }
    })
    expect(res.improved).toBe(true)
    // 锁定件必须原地不动
    expect(res.assignment['m1#1']).toBe('p1')
    const sync = optimizeAssignment(assignment, units, ids, {
      cap: 35,
      locked: new Set(locked)
    })
    expect(res.assignment).toEqual(sync.assignment)

    // 已最优时 improved=false
    const done = computeAllocation({
      kind: 'reoptimize',
      assignment: { 'm1#1': 'p1', 'm2#1': 'p2' },
      units: expandUnits(mkMaterials([5, 5])),
      personIds: ['p1', 'p2'],
      options: {}
    })
    expect(done.improved).toBe(false)
  })

  it('进度回调随计算推进并最终到达 1', () => {
    const seen: number[] = []
    computeAllocation(
      {
        kind: 'distribute',
        materials: mkMaterials(Array.from({ length: 40 }, (_, i) => ((i * 11) % 23) + 1)),
        people: mkPeople(5),
        strategy: 'optimized',
        options: { optimize: { maxPasses: 30 } }
      },
      (p) => seen.push(p)
    )
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[seen.length - 1]).toBe(1)
  })

  it('greedy 结果与 greedyAssign 一致（含 0 人边界）', () => {
    const materials = mkMaterials([3, 1, 4])
    const units = expandUnits(materials)
    const ids = mkPeople(2).map((p) => p.id)
    const res = computeAllocation({
      kind: 'distribute',
      materials,
      people: mkPeople(2),
      strategy: 'greedy'
    })
    expect(res.assignment).toEqual(greedyAssign(units, ids))
    const empty = computeAllocation({
      kind: 'distribute',
      materials,
      people: [],
      strategy: 'greedy'
    })
    expect(empty.assignment).toEqual({})
  })
})
