import { describe, expect, it } from 'vitest'
import {
  computeStats,
  distribute,
  expandUnits,
  greedyAssign,
  greedyAssignCapped,
  mulberry32,
  optimizeAssignment,
  randomAssign
} from '@/algorithms'
import type { Material, Person, Unit } from '@shared/types'
import { MAX_UNITS } from '@shared/types'

function mkMaterials(prices: number[], namePrefix = '物资'): Material[] {
  return prices.map((p, i) => ({ id: `m${i + 1}`, name: `${namePrefix}${i + 1}`, price: p, quantity: 1 }))
}
function mkPeople(n: number): Person[] {
  return Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `人员${i + 1}` }))
}
function totalsOf(assignment: Record<string, string>, units: Unit[], people: Person[]): number[] {
  return people.map(
    (p) =>
      units
        .filter((u) => assignment[u.unitId] === p.id)
        .reduce((acc, u) => acc + u.price, 0)
  )
}

describe('expandUnits 物资拆分', () => {
  it('数量 > 1 的物资按件拆分，unitId 符合规则', () => {
    const materials: Material[] = [
      { id: 'a', name: '笔记本', price: 5, quantity: 3 },
      { id: 'b', name: '钢笔', price: 20, quantity: 1 }
    ]
    const units = expandUnits(materials)
    expect(units).toHaveLength(4)
    expect(units.map((u) => u.unitId)).toEqual(['a#1', 'a#2', 'a#3', 'b#1'])
    expect(units[0]).toMatchObject({ name: '笔记本', price: 5, materialId: 'a' })
  })

  it(`总件数超过 ${MAX_UNITS} 时抛出异常`, () => {
    const materials: Material[] = [{ id: 'a', name: '沙子', price: 0.1, quantity: MAX_UNITS + 1 }]
    expect(() => expandUnits(materials)).toThrow(/超过上限/)
  })

  it('数量 0 / 负数 / 小数 / NaN 一律归一化为至少 1 件', () => {
    const materials: Material[] = [
      { id: 'a', name: '零', price: 1, quantity: 0 },
      { id: 'b', name: '负', price: 1, quantity: -3 },
      { id: 'c', name: '小数', price: 1, quantity: 2.5 },
      { id: 'd', name: '非数', price: 1, quantity: Number.NaN }
    ]
    const units = expandUnits(materials)
    // 0/负/NaN → 1 件；2.5 → 向下取整 2 件
    expect(units.map((u) => u.unitId)).toEqual(['a#1', 'b#1', 'c#1', 'c#2', 'd#1'])
  })
})

describe('greedyAssign 贪心 LPT', () => {
  it('经典用例 [6,5,4,3,2,1] 三人均分，每人总价值 7', () => {
    const units = expandUnits(mkMaterials([6, 5, 4, 3, 2, 1]))
    const people = mkPeople(3)
    const assignment = greedyAssign(units, people.map((p) => p.id))
    expect(totalsOf(assignment, units, people)).toEqual([7, 7, 7])
  })

  it('无人员或无物资时返回空分配', () => {
    expect(greedyAssign([], [])).toEqual({})
    const units = expandUnits(mkMaterials([1, 2]))
    expect(greedyAssign(units, [])).toEqual({})
  })

  it('同价物资按名称、unitId 稳定排序（并列决胜）', () => {
    const units: Unit[] = [
      { unitId: 'b#1', materialId: 'b', name: '钢笔', price: 5 },
      { unitId: 'a#2', materialId: 'a', name: '笔记本', price: 5 },
      { unitId: 'a#1', materialId: 'a', name: '笔记本', price: 5 }
    ]
    const ids = ['p1', 'p2', 'p3']
    const assignment = greedyAssign(units, ids)
    // 同价 5：笔记本(a#1) → p1、笔记本(a#2) → p2、钢笔(b#1) → p3
    expect(assignment).toEqual({ 'a#1': 'p1', 'a#2': 'p2', 'b#1': 'p3' })
    // 两次运行顺序一致
    expect(greedyAssign([...units].reverse(), ids)).toEqual(assignment)
  })
})

describe('optimizeAssignment 局部优化', () => {
  it('能通过交换消除贪心遗留的差距：[3,3,2,2,2] 两人', () => {
    const units = expandUnits(mkMaterials([3, 3, 2, 2, 2]))
    const people = mkPeople(2)
    const ids = people.map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    expect(totalsOf(greedy, units, people)).toEqual([7, 5])

    const opt = optimizeAssignment(greedy, units, ids)
    expect(opt.improved).toBe(true)
    expect(totalsOf(opt.assignment, units, people)).toEqual([6, 6])
  })

  it('已经最优时不再改动', () => {
    const units = expandUnits(mkMaterials([6, 5, 4, 3, 2, 1]))
    const ids = mkPeople(3).map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    const opt = optimizeAssignment(greedy, units, ids)
    expect(opt.improved).toBe(false)
    expect(opt.assignment).toEqual(greedy)
  })

  it('指向已删除人员的脏输入被忽略，不影响优化', () => {
    const units = expandUnits(mkMaterials([3, 3, 2, 2, 2]))
    const ids = mkPeople(2).map((p) => p.id)
    const dirty: Record<string, string> = { 'm1#1': 'ghost', 'm2#1': ids[0] }
    const opt = optimizeAssignment(dirty, units, ids)
    // ghost 指向的件被忽略，其余仍可优化且不抛异常
    expect(opt.assignment['m1#1']).toBe('ghost')
    for (const personId of Object.values(opt.assignment)) {
      if (personId !== 'ghost') expect(ids).toContain(personId)
    }
  })

  it('锁定的件不参与移动与交换', () => {
    const units = expandUnits(mkMaterials([3, 3, 2, 2, 2]))
    const ids = mkPeople(2).map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    // 锁住全部高价值件（3,3）后，优化只能动剩下的
    const locked = new Set(['m1#1', 'm2#1'])
    const opt = optimizeAssignment(greedy, units, ids, { locked })
    expect(opt.assignment['m1#1']).toBe(greedy['m1#1'])
    expect(opt.assignment['m2#1']).toBe(greedy['m2#1'])
  })

  it('锁定全部件时结果与输入一致', () => {
    const units = expandUnits(mkMaterials([3, 3, 2, 2, 2]))
    const ids = mkPeople(2).map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    const opt = optimizeAssignment(greedy, units, ids, { locked: new Set(units.map((u) => u.unitId)) })
    expect(opt.assignment).toEqual(greedy)
    expect(opt.improved).toBe(false)
  })

  it('cap 选项：允许剩余模式重优化不会把目标人员推过人均上限', () => {
    const units = expandUnits(mkMaterials([20, 20, 10, 20]))
    const ids = mkPeople(2).map((p) => p.id)
    // 张三 50（20+20+10）、李四 20；cap=35。
    // 把张三的 20 元件给李四 → 30/40（差 10，但李四 40 超限）；
    // 把张三的 10 元件给李四 → 40/30（差 10，李四 30 未超限）→ 必须选后者
    const assignment = { 'm1#1': ids[0], 'm2#1': ids[0], 'm3#1': ids[0], 'm4#1': ids[1] }
    const opt = optimizeAssignment(assignment, units, ids, { cap: 35 })
    expect(opt.improved).toBe(true)
    const totals = totalsOf(opt.assignment, units, mkPeople(2))
    expect(totals).toEqual([40, 30])
    expect(totals[1]).toBeLessThanOrEqual(35 + 1e-9)

    // 不加 cap 时（旧行为）会选先枚举到的 20 元件移动，把李四推到 40
    const noCap = optimizeAssignment(assignment, units, ids)
    expect(totalsOf(noCap.assignment, units, mkPeople(2))).toEqual([30, 40])
  })

  it('timeBudgetMs 为 Infinity 时关闭墙钟止损并正常完成（固定种子随机模式）', () => {
    const units = expandUnits(mkMaterials([3, 3, 2, 2, 2]))
    const ids = mkPeople(2).map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    const opt = optimizeAssignment(greedy, units, ids, { timeBudgetMs: Number.POSITIVE_INFINITY })
    expect(opt.improved).toBe(true)
    expect(totalsOf(opt.assignment, units, mkPeople(2))).toEqual([6, 6])
  })

  it('500 件规模下两次运行结果完全一致（确定性预算）', () => {
    const rng = mulberry32(7)
    const materials = mkMaterials(Array.from({ length: 500 }, () => Math.floor(rng() * 1000) + 1))
    const units = expandUnits(materials)
    const ids = mkPeople(50).map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    const a = optimizeAssignment(greedy, units, ids).assignment
    const b = optimizeAssignment(greedy, units, ids).assignment
    expect(a).toEqual(b)
  })
})

describe('greedyAssignCapped 允许剩余模式', () => {
  it('每人不超过上限，装不下的件留作未分配', () => {
    // 单价 6,5,4,3,2,1，总 21，两人 cap=10.5
    const units = expandUnits(mkMaterials([6, 5, 4, 3, 2, 1]))
    const ids = mkPeople(2).map((p) => p.id)
    const assignment = greedyAssignCapped(units, ids, 10.5)
    const totals = totalsOf(assignment, units, mkPeople(2))
    // 装填结果 6+3+1=10、5+4=9，单价 2 的件谁装都超限，留在池里
    expect(totals.every((t) => t <= 10.5 + 1e-9)).toBe(true)
    expect(Object.keys(assignment)).toHaveLength(5)
    expect(assignment['m5#1']).toBeUndefined()
    expect(assignment['m6#1']).toBeDefined()
  })

  it('无人员或无物资时返回空分配', () => {
    expect(greedyAssignCapped([], ['p1'], 10)).toEqual({})
    const units = expandUnits(mkMaterials([1]))
    expect(greedyAssignCapped(units, [], 10)).toEqual({})
  })
})

describe('randomAssign 随机模式', () => {
  it('固定种子时结果可复现，且差距不劣于纯贪心', () => {
    const materials = mkMaterials(Array.from({ length: 40 }, (_, i) => (i * 7) % 23 + 1))
    const units = expandUnits(materials)
    const ids = mkPeople(5).map((p) => p.id)

    const a = randomAssign(units, ids, { seed: 42, restarts: 5 })
    const b = randomAssign(units, ids, { seed: 42, restarts: 5 })
    expect(a).toEqual(b)

    const greedyDiff = Math.max(...totalsOf(greedyAssign(units, ids), units, mkPeople(5))) -
      Math.min(...totalsOf(greedyAssign(units, ids), units, mkPeople(5)))
    const randomDiff = Math.max(...totalsOf(a, units, mkPeople(5))) -
      Math.min(...totalsOf(a, units, mkPeople(5)))
    expect(randomDiff).toBeLessThanOrEqual(greedyDiff)
  })
})

describe('computeStats 统计', () => {
  it('平均 / 最高 / 最低 / 差值 / 标准差', () => {
    const units = expandUnits(mkMaterials([3, 1]))
    const people = mkPeople(2)
    const assignment = { 'm1#1': 'p1', 'm2#1': 'p2' }
    const stats = computeStats(assignment, units, people.map((p) => p.id))
    expect(stats.totals.map((t) => t.total)).toEqual([3, 1])
    expect(stats.totals.map((t) => t.count)).toEqual([1, 1])
    expect(stats.avg).toBe(2)
    expect(stats.max).toBe(3)
    expect(stats.min).toBe(1)
    expect(stats.diff).toBe(2)
    expect(stats.std).toBe(1)
  })

  it('忽略指向已删除人员的分配记录', () => {
    const units = expandUnits(mkMaterials([5]))
    const stats = computeStats({ 'm1#1': 'ghost' }, units, ['p1'])
    expect(stats.totals).toEqual([{ personId: 'p1', total: 0, count: 0 }])
    expect(stats.diff).toBe(0)
  })

  it('统计未分配件数与覆盖率', () => {
    const units = expandUnits(mkMaterials([5, 4, 3]))
    const ids = mkPeople(2).map((p) => p.id)
    // m3 未分配
    const stats = computeStats({ 'm1#1': 'p1', 'm2#1': 'p2' }, units, ids)
    expect(stats.unassignedCount).toBe(1)
    expect(stats.coverage).toBeCloseTo(2 / 3)
    // 全部分配
    const full = computeStats({ 'm1#1': 'p1', 'm2#1': 'p2', 'm3#1': 'p1' }, units, ids)
    expect(full.unassignedCount).toBe(0)
    expect(full.coverage).toBe(1)
    // 指向已删除人员的件也算未分配
    const ghost = computeStats({ 'm1#1': 'p1', 'm2#1': 'ghost', 'm3#1': 'ghost' }, units, ids)
    expect(ghost.unassignedCount).toBe(2)
    expect(ghost.coverage).toBeCloseTo(1 / 3)
  })
})

describe('distribute 端到端', () => {
  it('无人员或无物资时返回空结果', () => {
    const r = distribute(mkMaterials([1, 2, 3]), [], 'optimized')
    expect(r.assignment).toEqual({})
    expect(r.stats.avg).toBe(0)
  })

  it('active=false 的人员不参与分配与统计', () => {
    const people = [
      ...mkPeople(2),
      { id: 'p3', name: '请假者', active: false }
    ]
    const materials = mkMaterials([3, 3, 2, 2, 2])
    const { assignment, stats } = distribute(materials, people, 'optimized')
    // 全部件都分给前两人
    for (const owner of Object.values(assignment)) {
      expect(['p1', 'p2']).toContain(owner)
    }
    expect(stats.totals.map((t) => t.personId)).toEqual(['p1', 'p2'])
  })

  it('同一输入两次运行结果完全一致（确定性）', () => {
    const materials = mkMaterials(Array.from({ length: 80 }, (_, i) => ((i * 37) % 91) + 1))
    const people = mkPeople(9)
    const a = distribute(materials, people, 'optimized').assignment
    const b = distribute(materials, people, 'optimized').assignment
    expect(a).toEqual(b)
  })

  it('验收标准 3：100 种物资 / 20 人，价值分布均匀时最大差值 ≤ 平均值的 5%', () => {
    const rng = mulberry32(20260829)
    const materials = mkMaterials(Array.from({ length: 100 }, () => Math.floor(rng() * 100) + 1))
    const people = mkPeople(20)
    const { units, stats } = distribute(materials, people, 'optimized')
    expect(units).toHaveLength(100)
    expect(stats.diff).toBeLessThanOrEqual(stats.avg * 0.05)
  })

  it('性能与均衡：500 件物资 / 50 人，3 秒内完成且差值 ≤ 平均值 5%', () => {
    const rng = mulberry32(7)
    const materials = mkMaterials(Array.from({ length: 500 }, () => Math.floor(rng() * 1000) + 1))
    const people = mkPeople(50)
    const start = Date.now()
    const { stats } = distribute(materials, people, 'optimized')
    const elapsed = Date.now() - start
    expect(elapsed).toBeLessThan(3000)
    expect(stats.diff).toBeLessThanOrEqual(stats.avg * 0.05)
  })
})

describe('确定性、优化目标与进度回调', () => {
  it('默认不启用墙钟止损：不传 timeBudgetMs 与显式 Infinity 结果一致', () => {
    const rng = mulberry32(11)
    const units = expandUnits(mkMaterials(Array.from({ length: 200 }, () => Math.floor(rng() * 300) + 1)))
    const ids = mkPeople(12).map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    const a = optimizeAssignment(greedy, units, ids).assignment
    const b = optimizeAssignment(greedy, units, ids, { timeBudgetMs: Number.POSITIVE_INFINITY }).assignment
    expect(a).toEqual(b)
  })

  it('objective=std：最小化方差且结果确定，方差不劣于贪心', () => {
    const rng = mulberry32(23)
    const materials = mkMaterials(Array.from({ length: 60 }, () => Math.floor(rng() * 50) + 1))
    const units = expandUnits(materials)
    const ids = mkPeople(8).map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    const variance = (assignment: Record<string, string>): number => {
      const totals = totalsOf(assignment, units, mkPeople(8))
      const mean = totals.reduce((a, b) => a + b, 0) / totals.length
      return totals.reduce((acc, t) => acc + (t - mean) ** 2, 0)
    }
    const a = optimizeAssignment(greedy, units, ids, { objective: 'std' }).assignment
    const b = optimizeAssignment(greedy, units, ids, { objective: 'std' }).assignment
    expect(a).toEqual(b)
    expect(variance(a)).toBeLessThanOrEqual(variance(greedy) + 1e-9)
  })

  it('优化进度回调单调递增并以 1 结束，且不影响结果', () => {
    const rng = mulberry32(31)
    const units = expandUnits(mkMaterials(Array.from({ length: 80 }, () => Math.floor(rng() * 100) + 1)))
    const ids = mkPeople(6).map((p) => p.id)
    const greedy = greedyAssign(units, ids)
    const seen: number[] = []
    const withCb = optimizeAssignment(greedy, units, ids, { onProgress: (p) => seen.push(p) })
    const without = optimizeAssignment(greedy, units, ids)
    expect(withCb.assignment).toEqual(without.assignment)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[seen.length - 1]).toBe(1)
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1] - 1e-9)
    }
  })

  it('随机模式进度回调按重启次数推进并以 1 结束', () => {
    const units = expandUnits(mkMaterials(Array.from({ length: 30 }, (_, i) => (i % 7) + 1)))
    const ids = mkPeople(4).map((p) => p.id)
    const seen: number[] = []
    const a = randomAssign(units, ids, { seed: 5, restarts: 6, onProgress: (p) => seen.push(p) })
    const b = randomAssign(units, ids, { seed: 5, restarts: 6 })
    expect(a).toEqual(b)
    expect(seen).toEqual([1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1])
  })

  it('distribute 进度回调最终到达 1（三种策略）', () => {
    const materials = mkMaterials(Array.from({ length: 40 }, (_, i) => ((i * 13) % 29) + 1))
    const people = mkPeople(5)
    for (const strategy of ['greedy', 'optimized', 'random'] as const) {
      const seen: number[] = []
      distribute(materials, people, strategy, {
        random: { seed: 9, restarts: 4 },
        onProgress: (p) => seen.push(p)
      })
      expect(seen.length).toBeGreaterThan(0)
      expect(seen[seen.length - 1]).toBe(1)
    }
  })
})
