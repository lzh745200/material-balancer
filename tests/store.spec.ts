import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useProjectStore } from '@/stores/project'

/**
 * Pinia store 行为测试（此前 structuredClone 无法拷贝响应式 Proxy 的
 * 回归缺陷就是靠这类测试锁住的）。
 */
beforeEach(() => {
  setActivePinia(createPinia())
})

describe('物资 / 人员管理', () => {
  it('添加物资并更新合计', () => {
    const store = useProjectStore()
    store.addMaterial('笔记本电脑', 5000, 1)
    store.addMaterial('钢笔', 3.5, 2)
    expect(store.materials).toHaveLength(2)
    expect(store.unitCount).toBe(3)
    expect(store.totalValue).toBe(5007)
  })

  it('撤销 / 重做', () => {
    const store = useProjectStore()
    store.addMaterial('A', 1, 1)
    expect(store.canUndo).toBe(true)
    store.undo()
    expect(store.materials).toHaveLength(0)
    expect(store.canRedo).toBe(true)
    store.redo()
    expect(store.materials).toHaveLength(1)
  })

  it('编辑、删除、排序物资', () => {
    const store = useProjectStore()
    store.addMaterial('A', 1, 1)
    store.addMaterial('B', 2, 1)
    const idB = store.materials[1].id
    store.moveMaterial(idB, -1)
    expect(store.materials[0].name).toBe('B')
    store.updateMaterial(idB, { price: 9 })
    expect(store.materials[0].price).toBe(9)
    store.removeMaterial(idB)
    expect(store.materials).toHaveLength(1)
  })

  it('人员添加 / 改名 / 删除 / 去重导入', () => {
    const store = useProjectStore()
    store.addPerson('张三')
    store.addImportedPeople(['张三', '李四'])
    expect(store.people.map((p) => p.name)).toEqual(['张三', '李四'])
    store.renamePerson(store.people[0].id, '张三丰')
    expect(store.people[0].name).toBe('张三丰')
    store.removePerson(store.people[0].id)
    expect(store.people).toHaveLength(1)
  })

  it('人员重名会被拒绝（手动添加与重命名一致）', () => {
    const store = useProjectStore()
    store.addPerson('张三')
    expect(() => store.addPerson('张三')).toThrow(/同名/)
    expect(() => store.renamePerson(store.people[0].id, '张三')).not.toThrow()
    expect(() => store.addPerson('')).toThrow()
  })

  it('批量导入人员执行去空、去重和 200 人上限，超限时不产生部分导入', () => {
    const store = useProjectStore()
    store.addImportedPeople(Array.from({ length: 200 }, (_, i) => `人员${i + 1}`))
    const before = store.snapshot()
    const history = store.past.length
    expect(() => store.addImportedPeople(['  ', '人员1', '新人员'])).toThrow(/200/)
    expect(store.snapshot()).toEqual(before)
    expect(store.past).toHaveLength(history)

    const empty = useProjectStore()
    empty.newProject()
    empty.addImportedPeople([' 张三 ', '张三', '', '李四'])
    expect(empty.people.map((p) => p.name)).toEqual(['张三', '李四'])
  })

  it('物资数量 / 单价非法输入被拒绝', () => {
    const store = useProjectStore()
    expect(() => store.addMaterial('', 1, 1)).toThrow(/名称/)
    expect(() => store.addMaterial('A', 0, 1)).toThrow(/单价/)
    expect(() => store.addMaterial('A', -5, 1)).toThrow(/单价/)
    expect(() => store.addMaterial('A', 1, 0)).not.toThrow() // 归一化为 1 件
    expect(store.materials[0].quantity).toBe(1)

    const id = store.materials[0].id
    expect(() => store.updateMaterial(id, { price: 0 })).toThrow(/单价/)
    expect(() => store.updateMaterial(id, { quantity: 0 })).toThrow(/数量/)
    // 单价会被规整为两位小数
    store.updateMaterial(id, { price: 3.456 })
    expect(store.materials[0].price).toBe(3.46)
  })

  it('编辑物资超过总件数上限时拒绝且不留脏状态', () => {
    const store = useProjectStore()
    store.addMaterial('A', 1, 4999)
    store.addMaterial('B', 1, 1)
    const before = store.snapshot()
    const undoCount = store.past.length
    const idA = store.materials[0].id
    expect(() => store.updateMaterial(idA, { quantity: 5000 })).toThrow(/上限/)
    // 失败后历史与状态均未变化
    expect(store.materials[0].quantity).toBe(4999)
    expect(store.past.length).toBe(undoCount)
    expect(store.snapshot()).toEqual(before)
  })

  it('小数数量统一向下取整，总价与件数口径一致', () => {
    const store = useProjectStore()
    store.addMaterial('A', 2.5, 2.9) // → 2 件
    expect(store.unitCount).toBe(2)
    expect(store.totalValue).toBe(5) // 2.5 × 2
  })

  it('编辑物资名称为空白时拒绝且不产生历史记录', () => {
    const store = useProjectStore()
    store.addMaterial('A', 1, 1)
    const before = store.snapshot()
    const history = store.past.length
    expect(() => store.updateMaterial(store.materials[0].id, { name: '  ' })).toThrow(/名称/)
    expect(store.snapshot()).toEqual(before)
    expect(store.past).toHaveLength(history)
  })

  it('搜索筛选后按可见相邻项交换排序，不改变隐藏项的相对位置', () => {
    const store = useProjectStore()
    store.addMaterial('A-相同', 1, 1)
    store.addMaterial('隐藏项', 1, 1)
    store.addMaterial('C-相同', 1, 1)
    store.moveMaterialTo(store.materials[0].id, store.materials[2].id)
    expect(store.materials.map((m) => m.name)).toEqual(['C-相同', '隐藏项', 'A-相同'])
  })
})

describe('分配方案', () => {
  it('生成方案、统计与手动调整', () => {
    const store = useProjectStore()
    store.addMaterial('A', 3, 1)
    store.addMaterial('B', 3, 1)
    store.addMaterial('C', 2, 1)
    store.addPerson('张三')
    store.addPerson('李四')

    store.generateAllocation('optimized')
    const scheme = store.activeScheme
    expect(scheme).not.toBeNull()
    expect(store.stats).not.toBeNull()
    // 总价 8、人均 4：最优只能到 5/3（差值 2），该场景物理上无法更均衡
    expect(store.stats!.diff).toBe(2)
    // 差值 2 > 平均值 4 的 10%，应触发调整建议
    expect(store.overDiffWarning).toBe(true)

    // 手动拖拽等价动作：把第一件移给另一个人
    const unitId = store.units[0].unitId
    const to = store.people[1].id
    store.moveUnit(unitId, to)
    expect(store.activeScheme!.strategy).toBe('manual')
    expect(store.activeScheme!.assignment[unitId]).toBe(to)
  })

  it('删除人员后激活方案判定为失效', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 2)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    expect(store.isStale).toBe(false)
    store.removePerson(store.people[1].id)
    expect(store.isStale).toBe(true)
  })

  it('数量调大后新件未分配，方案判定失效（回归：新增件静默漏分配）', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 2)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    expect(store.isStale).toBe(false)
    store.updateMaterial(store.materials[0].id, { quantity: 3 })
    // 新增的 m?#3 不在任何方案里
    expect(store.isStale).toBe(true)
    expect(store.unassignedCount).toBe(1)
    expect(store.stats!.unassignedCount).toBe(1)
  })

  it('数量调小后旧件引用失效，方案判定失效', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 3)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    store.updateMaterial(store.materials[0].id, { quantity: 2 })
    expect(store.isStale).toBe(true)
  })

  it('移动不存在的件（幽灵 unitId）会被忽略', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    const before = { ...store.activeScheme!.assignment }
    store.moveUnit('ghost#1', store.people[1].id)
    expect(store.activeScheme!.assignment).toEqual(before)
  })

  it('方案编号在删除中间方案后不重复', () => {
    const store = useProjectStore()
    store.addMaterial('A', 4, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    store.generateAllocation('greedy')
    store.generateAllocation('greedy')
    expect(store.schemes.map((s) => s.name)).toEqual(['方案1', '方案2', '方案3'])
    store.deleteScheme(store.schemes[1].id) // 删除方案2
    store.generateAllocation('greedy')
    expect(store.schemes.map((s) => s.name)).toEqual(['方案1', '方案3', '方案4'])
  })

  it('撤销跨方案上限驱逐后 activeScheme 不会悬空', () => {
    const store = useProjectStore()
    store.addMaterial('A', 4, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    for (let i = 0; i < 31; i++) store.generateAllocation('greedy')
    expect(store.schemes).toHaveLength(30)
    // 回退 30 步，回到只剩最早方案的时刻之前
    for (let i = 0; i < 31; i++) store.undo()
    // activeSchemeId 若指向被驱逐的方案，应回退到最后一个现存方案而不是悬空
    if (store.activeSchemeId) {
      expect(store.schemes.some((s) => s.id === store.activeSchemeId)).toBe(true)
    }
  })

  it('方案历史：切换 / 重命名 / 删除', () => {
    const store = useProjectStore()
    store.addMaterial('A', 4, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    store.generateAllocation('optimized')
    expect(store.schemes).toHaveLength(2)
    const first = store.schemes[0]
    store.switchScheme(first.id)
    expect(store.activeSchemeId).toBe(first.id)
    store.renameScheme(first.id, '首选方案')
    expect(store.schemes[0].name).toBe('首选方案')
    store.deleteScheme(first.id)
    expect(store.schemes).toHaveLength(1)
    expect(store.activeSchemeId).toBe(store.schemes[0].id)
  })

  it('设置更新与项目导出/加载（含制表单位）', () => {
    const store = useProjectStore()
    store.addMaterial('A', 2, 1)
    store.addPerson('张三')
    store.updateSettings({
      title: '年会物资领取表',
      issuer: '某某单位工会',
      currency: '$',
      remark: '年会议'
    })
    const data = store.exportProject()
    expect(data.title).toBe('年会物资领取表')
    expect(data.issuer).toBe('某某单位工会')
    expect(data.currency).toBe('$')
    expect(data.version).toBe(1)

    const other = useProjectStore()
    other.newProject()
    other.loadProject(data, 'C:/tmp/demo.mproj')
    expect(other.materials).toHaveLength(1)
    expect(other.people).toHaveLength(1)
    expect(other.issuer).toBe('某某单位工会')
    expect(other.filePath).toBe('C:/tmp/demo.mproj')
    expect(other.dirty).toBe(false)
  })

  it('导出数据是深拷贝，修改导出结果不影响 store', () => {
    const store = useProjectStore()
    store.addMaterial('A', 2, 1)
    const data = store.exportProject()
    data.materials[0].name = '被篡改'
    data.materials.push({ id: 'mX', name: 'X', price: 1, quantity: 1 })
    expect(store.materials).toHaveLength(1)
    expect(store.materials[0].name).toBe('A')
  })

  it('默认文件名清洗非法字符、控制字符与超长标题（回归：保存/导出对话框拿不到合法路径）', () => {
    const store = useProjectStore()
    // 外部文件带来的标题：含换行、制表符、Windows 非法字符、结尾点与超长
    store.title = 'A/B:C*D?E"F<G>H|I\n换行\t制表.  ' + 'x'.repeat(200)
    const name = store.defaultFileName
    expect(name).not.toMatch(/[\\/:*?"<>|]/)
    // eslint-disable-next-line no-control-regex
    expect(name).not.toMatch(/[\u0000-\u001F]/)
    expect(name.endsWith('.')).toBe(false)
    expect(name.length).toBeLessThanOrEqual(60 + 1 + 10)
    expect(name).toMatch(/^\S/)

    // 清洗后为空时回落到默认标题
    store.title = '///'
    expect(store.defaultFileName.startsWith('物资分配领取表-')).toBe(true)
  })

  it('加载物资总件数超限的项目时抛出具名原因（回归：静默截断后无法生成方案）', () => {
    const store = useProjectStore()
    expect(() =>
      store.loadProject(
        {
          version: 1,
          materials: [
            { id: 'm1', name: '甲', price: 1, quantity: 4000 },
            { id: 'm2', name: '乙', price: 1, quantity: 4000 }
          ],
          people: [{ id: 'p1', name: '张三' }],
          schemes: [],
          activeSchemeId: null
        },
        null
      )
    ).toThrow(/物资总件数/)
    // 校验失败不得污染现有状态
    expect(store.materials).toHaveLength(0)
    expect(store.dirty).toBe(false)
  })

  it('加载畸形项目数据被归一化而不是崩溃（回归：assignment 为 null / title 缺失）', () => {
    const store = useProjectStore()
    store.loadProject(
      {
        version: 1,
        title: undefined,
        remark: null,
        currency: '',
        materials: [
          { id: 'm1', name: '正常', price: 5, quantity: 2 },
          { id: 'm2', name: '负价', price: -3, quantity: 1 },
          { id: 'm3', name: '零数量', price: 2, quantity: 0 },
          { id: '', name: '无id', price: 2, quantity: 1 }
        ],
        people: [
          { id: 'p1', name: '张三' },
          { id: 'p2', name: '' }
        ],
        schemes: [
          {
            id: 's1',
            name: '方案1',
            createdAt: '2026-01-01T00:00:00.000Z',
            strategy: 'greedy',
            assignment: null
          },
          {
            id: 's2',
            name: '方案2',
            createdAt: '2026-01-01T00:00:00.000Z',
            strategy: '未知策略',
            assignment: { 'm1#1': 'p1', 'm1#2': 'ghost', bogus: 'p1' }
          }
        ],
        activeSchemeId: 's3'
      },
      null
    )
    expect(store.title).toBe('物资分配领取表')
    expect(store.currency).toBe('¥')
    // 负价 / 空 id 物资被剔除，零数量归一化为 1 件
    expect(store.materials.map((m) => m.id)).toEqual(['m1', 'm3'])
    expect(store.materials[1].quantity).toBe(1)
    expect(store.people.map((p) => p.id)).toEqual(['p1'])
    // assignment 为 null 的方案被剔除；幽灵指向被清理
    expect(store.schemes).toHaveLength(1)
    expect(store.schemes[0].id).toBe('s2')
    expect(store.schemes[0].strategy).toBe('manual')
    expect(store.schemes[0].assignment).toEqual({ 'm1#1': 'p1' })
    // 悬空的 activeSchemeId 被清掉
    expect(store.activeSchemeId).toBeNull()
  })

  it('加载合法数据后 newProject 会重置草稿时间戳', () => {
    const store = useProjectStore()
    store.draftSavedAt = '10:00:00'
    store.newProject()
    expect(store.draftSavedAt).toBe('')
  })

  it('moveUnit 传 null 把件移出分配（未分配池）', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    const unitId = store.units[0].unitId
    expect(store.unassignedCount).toBe(0)
    store.moveUnit(unitId, null)
    expect(store.unassignedCount).toBe(1)
    expect(store.activeScheme!.strategy).toBe('manual')
    // 撤销恢复
    store.undo()
    expect(store.unassignedCount).toBe(0)
  })

  it('wouldExceedUnitLimit 按归一化件数判断', () => {
    const store = useProjectStore()
    store.addMaterial('A', 1, 4999)
    expect(store.wouldExceedUnitLimit(0)).toBe(false)
    expect(store.wouldExceedUnitLimit(1)).toBe(false)
    expect(store.wouldExceedUnitLimit(2)).toBe(true)
  })

  it('排除人员后生成方案不分给他，且不出现在统计中', () => {
    const store = useProjectStore()
    store.addMaterial('A', 3, 2)
    store.addPerson('张三')
    store.addPerson('李四')
    store.addPerson('王五')
    store.togglePersonActive(store.people[2].id)
    expect(store.people[2].active).toBe(false)
    store.generateAllocation('greedy')
    for (const owner of Object.values(store.activeAssignment)) {
      expect(owner).not.toBe(store.people[2].id)
    }
    expect(store.stats!.totals.map((t) => t.personId)).toEqual([store.people[0].id, store.people[1].id])
    // 重新打开参与开关，撤销链路可用
    store.togglePersonActive(store.people[2].id)
    expect(store.people[2].active).toBe(true)
  })

  it('全部人员被排除时生成报错', () => {
    const store = useProjectStore()
    store.addMaterial('A', 3, 1)
    store.addPerson('张三')
    store.togglePersonActive(store.people[0].id)
    expect(() => store.generateAllocation('greedy')).toThrow(/参与分配/)
  })

  it('锁定件在重新优化时保持归属', () => {
    const store = useProjectStore()
    store.addMaterial('A', 3, 1)
    store.addMaterial('B', 3, 1)
    store.addMaterial('C', 2, 3)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    const unitId = store.units[0].unitId
    const owner = store.activeAssignment[unitId]
    store.toggleUnitLock(unitId)
    expect(store.activeScheme!.lockedUnits).toEqual([unitId])
    store.reoptimizeCurrent()
    expect(store.activeAssignment[unitId]).toBe(owner)
    // 解锁全部
    store.unlockAllUnits()
    expect(store.activeScheme!.lockedUnits).toBeUndefined()
  })

  it('清空当前方案时同时清除锁定标记', () => {
    const store = useProjectStore()
    store.addMaterial('A', 3, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    store.toggleUnitLock(store.units[0].unitId)
    store.clearActiveScheme()
    expect(store.activeAssignment).toEqual({})
    expect(store.activeScheme!.lockedUnits).toBeUndefined()
  })

  it('方案已最优时重新优化不产生空历史与脏标记', () => {
    const store = useProjectStore()
    for (const [name, price] of [
      ['A', 6],
      ['B', 5],
      ['C', 4],
      ['D', 3],
      ['E', 2],
      ['F', 1]
    ] as const) {
      store.addMaterial(name, price, 1)
    }
    store.addPerson('张三')
    store.addPerson('李四')
    store.addPerson('王五')
    store.generateAllocation('optimized')
    expect(store.stats!.diff).toBe(0)
    store.markSaved('C:/tmp/optimal.mproj')
    const history = store.past.length
    // 返回值必须如实反映「没有改进」，界面据此给出准确提示
    expect(store.reoptimizeCurrent()).toBe(false)
    expect(store.past).toHaveLength(history)
    expect(store.dirty).toBe(false)
  })

  it('重新优化有改进时返回 true 并写入历史', () => {
    const store = useProjectStore()
    store.addMaterial('贵重物', 90, 1)
    store.addMaterial('小件', 1, 10)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    // 手动把分配打乱，制造可优化空间
    const [first, second] = store.units
    store.moveUnit(first.unitId, store.people[0].id)
    store.moveUnit(second.unitId, store.people[0].id)
    const history = store.past.length
    expect(store.reoptimizeCurrent()).toBe(true)
    expect(store.past).toHaveLength(history + 1)
  })

  it('允许剩余模式：超人均的件留在未分配池', () => {
    const store = useProjectStore()
    store.addMaterial('贵重物', 90, 1)
    store.addMaterial('小件', 1, 10)
    store.addPerson('张三')
    store.addPerson('李四')
    store.setAlgoPrefs({ allowSurplus: true })
    store.generateAllocation('greedy')
    // 总值 100，人均 50：90 元的贵重物谁拿都超限，留在池里
    expect(store.unassignedCount).toBe(1)
    // 每人不超过 50
    for (const t of store.stats!.totals) expect(t.total).toBeLessThanOrEqual(50 + 1e-9)
    // 方案如实记为 greedy
    expect(store.activeScheme!.strategy).toBe('greedy')
  })

  it('setAlgoPrefs 会钳制非法参数并拒绝 NaN 污染', () => {
    const store = useProjectStore()
    store.setAlgoPrefs({ optimizeMaxPasses: -5, randomRestarts: 999, randomSeed: 42 })
    expect(store.optimizeMaxPasses).toBe(1)
    expect(store.randomRestarts).toBe(100)
    expect(store.randomSeed).toBe(42)
    store.setAlgoPrefs({ optimizeMaxPasses: Number.NaN, randomRestarts: Number.NaN })
    expect(store.optimizeMaxPasses).toBe(1)
    expect(store.randomRestarts).toBe(100)
    store.setAlgoPrefs({ randomSeed: Number.NaN })
    expect(store.randomSeed).toBeNull()
    store.setAlgoPrefs({ randomSeed: 0 })
    expect(store.randomSeed).toBe(1)
    store.setAlgoPrefs({ randomSeed: null })
    expect(store.randomSeed).toBeNull()
  })
})

describe('未保存标志 dirty（回归：此前常规编辑不置位，关窗保护/丢弃确认失效）', () => {
  it('增物资/人员、生成方案、拖拽、改设置都标记 dirty；保存后复位', () => {
    const store = useProjectStore()
    expect(store.dirty).toBe(false)

    store.addMaterial('A', 5, 2)
    expect(store.dirty).toBe(true)
    store.markSaved('C:/tmp/a.mproj')
    expect(store.dirty).toBe(false)

    store.addPerson('张三')
    store.addPerson('李四')
    expect(store.dirty).toBe(true)
    store.markSaved('C:/tmp/a.mproj')
    expect(store.dirty).toBe(false)

    store.generateAllocation('greedy')
    expect(store.dirty).toBe(true)
    store.markSaved('C:/tmp/a.mproj')
    expect(store.dirty).toBe(false)

    store.updateSettings({ title: '新标题' })
    expect(store.dirty).toBe(true)
    store.markSaved('C:/tmp/a.mproj')
    expect(store.dirty).toBe(false)

    store.moveUnit(store.units[0].unitId, null)
    expect(store.dirty).toBe(true)
  })

  it('newProject / loadProject 重置 dirty 为 false', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 1)
    expect(store.dirty).toBe(true)
    store.newProject()
    expect(store.dirty).toBe(false)

    store.addMaterial('B', 3, 1)
    const data = store.exportProject()
    store.loadProject(data, 'C:/tmp/b.mproj')
    expect(store.dirty).toBe(false)
  })
})

describe('moveUnit 未分配池 ↔ 人员（回归：池中的件无法拖回人员）', () => {
  it('把件拖到未分配池后可再拖回指定人员', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    const unitId = store.units[0].unitId
    const owner = store.activeAssignment[unitId]
    expect(owner).toBeTruthy()

    store.moveUnit(unitId, null)
    expect(store.activeAssignment[unitId]).toBeUndefined()
    expect(store.unassignedCount).toBe(1)

    const target = store.people.find((p) => p.id !== owner)!.id
    store.moveUnit(unitId, target)
    expect(store.activeAssignment[unitId]).toBe(target)
    expect(store.unassignedCount).toBe(0)
  })

  it('允许剩余模式下，池中的剩余件可手动分配给人员', () => {
    const store = useProjectStore()
    store.addMaterial('贵重物', 90, 1)
    store.addMaterial('小件', 1, 10)
    store.addPerson('张三')
    store.addPerson('李四')
    store.setAlgoPrefs({ allowSurplus: true })
    store.generateAllocation('greedy')
    const surplusUnit = store.units.find((u) => u.name === '贵重物')!.unitId
    expect(store.activeAssignment[surplusUnit]).toBeUndefined()

    store.moveUnit(surplusUnit, store.people[0].id)
    expect(store.activeAssignment[surplusUnit]).toBe(store.people[0].id)
  })

  it('移动到当前归属者本人是 no-op（不产生历史记录）', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 1)
    store.addPerson('张三')
    store.generateAllocation('greedy')
    const unitId = store.units[0].unitId
    const owner = store.activeAssignment[unitId]
    const historyBefore = store.past.length
    store.moveUnit(unitId, owner)
    expect(store.past.length).toBe(historyBefore)
    expect(store.activeAssignment[unitId]).toBe(owner)
  })
})

describe('允许剩余 / 未分配池方案状态（回归：允许剩余生成后立即被判失效）', () => {
  function setupSurplus(): ReturnType<typeof useProjectStore> {
    const store = useProjectStore()
    store.addMaterial('贵重物', 90, 1)
    store.addMaterial('小件', 1, 10)
    store.addPerson('张三')
    store.addPerson('李四')
    store.setAlgoPrefs({ allowSurplus: true })
    store.generateAllocation('greedy')
    return store
  }

  it('允许剩余生成的方案不失效，池中件被记录在 poolUnits', () => {
    const store = setupSurplus()
    expect(store.unassignedCount).toBe(1)
    expect(store.isStale).toBe(false)
    const surplus = store.units.find((u) => u.name === '贵重物')!.unitId
    expect(store.activeScheme!.poolUnits).toEqual([surplus])
  })

  it('池中件拖给人员后从 poolUnits 移除，再拖回池恢复记录；撤销可还原两者', () => {
    const store = setupSurplus()
    const surplus = store.units.find((u) => u.name === '贵重物')!.unitId
    const target = store.people[0].id
    store.moveUnit(surplus, target)
    expect(store.activeScheme!.poolUnits).toEqual([])
    expect(store.unassignedCount).toBe(0)
    expect(store.isStale).toBe(false)

    store.moveUnit(surplus, null)
    expect(store.activeScheme!.poolUnits).toEqual([surplus])
    expect(store.unassignedCount).toBe(1)

    store.undo()
    expect(store.activeAssignment[surplus]).toBe(target)
    expect(store.activeScheme!.poolUnits).toEqual([])
  })

  it('方案生成后新增物资仍判失效，撤销后恢复；删除池中物资也判失效', () => {
    const store = setupSurplus()
    store.addMaterial('新增', 5, 1)
    expect(store.isStale).toBe(true)
    store.undo()
    expect(store.isStale).toBe(false)

    const expensive = store.materials.find((m) => m.name === '贵重物')!
    store.removeMaterial(expensive.id)
    expect(store.isStale).toBe(true)
  })

  it('旧版方案（无 poolUnits 字段）有未分配件时保守判失效，全部分配则不失效', () => {
    const base = {
      version: 1,
      materials: [{ id: 'm1', name: 'A', price: 5, quantity: 2 }],
      people: [
        { id: 'p1', name: '张三' },
        { id: 'p2', name: '李四' }
      ]
    }
    const store = useProjectStore()
    store.loadProject(
      {
        ...base,
        schemes: [
          { id: 's1', name: '旧方案', createdAt: '', strategy: 'greedy', assignment: { 'm1#1': 'p1' } }
        ],
        activeSchemeId: 's1'
      },
      null
    )
    expect(store.activeScheme!.poolUnits).toBeUndefined()
    expect(store.isStale).toBe(true)

    store.loadProject(
      {
        ...base,
        schemes: [
          {
            id: 's2',
            name: '旧方案全覆盖',
            createdAt: '',
            strategy: 'greedy',
            assignment: { 'm1#1': 'p1', 'm1#2': 'p2' }
          }
        ],
        activeSchemeId: 's2'
      },
      null
    )
    expect(store.isStale).toBe(false)
  })

  it('清空当前方案后全部件进入池记录，不提示失效', () => {
    const store = useProjectStore()
    store.addMaterial('A', 5, 2)
    store.addPerson('张三')
    store.addPerson('李四')
    store.generateAllocation('greedy')
    store.clearActiveScheme()
    expect(store.isStale).toBe(false)
    expect(store.unassignedCount).toBe(2)
    expect(store.activeScheme!.poolUnits).toEqual(store.units.map((u) => u.unitId))
  })

  it('方案列表存在但没有当前方案时统计为 null，而不是全 0 统计', () => {
    const store = useProjectStore()
    store.loadProject(
      {
        version: 1,
        materials: [{ id: 'm1', name: 'A', price: 5, quantity: 1 }],
        people: [{ id: 'p1', name: '张三' }],
        schemes: [
          {
            id: 's1',
            name: '方案1',
            createdAt: '',
            strategy: 'greedy',
            assignment: { 'm1#1': 'p1' }
          }
        ],
        activeSchemeId: null
      },
      null
    )
    expect(store.schemes).toHaveLength(1)
    expect(store.activeScheme).toBeNull()
    expect(store.stats).toBeNull()
    expect(store.overDiffWarning).toBe(false)
  })
})

describe('重新优化与人均上限（回归：允许剩余模式重优化把池外人员推过上限）', () => {
  it('允许剩余模式下重新优化不会把任何人推过人均上限', () => {
    const store = useProjectStore()
    store.addMaterial('甲', 20, 2)
    store.addMaterial('乙', 20, 1)
    store.addMaterial('丙', 10, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.setAlgoPrefs({ allowSurplus: true })
    store.generateAllocation('greedy')
    const [p1, p2] = store.people
    const unit = (name: string): string => store.units.find((u) => u.name === name)!.unitId
    // 生成结果：张三 30（甲×1 + 丙）、李四 20（甲×1）、乙在池中；把乙拖给张三 → 50 / 20
    expect(store.activeAssignment[unit('乙')]).toBeUndefined()
    store.moveUnit(unit('乙'), p1.id)
    expect(store.stats!.totals.map((t) => t.total)).toEqual([50, 20])

    // 人均上限 70 / 2 = 35。把张三的 20 元件直接给李四会把李四推到 40（超限），
    // 合法的最优操作是把丙(10) 给李四 → 张三 40 / 李四 30
    expect(store.reoptimizeCurrent()).toBe(true)
    const totals = store.stats!.totals
    expect(totals.find((t) => t.personId === p2.id)!.total).toBeLessThanOrEqual(35 + 1e-9)
    expect(totals.map((t) => t.total)).toEqual([40, 30])
  })
})

describe('数据边界与导入清洗', () => {
  it('单价上限：新增与编辑都拒绝超限或非有限值，导入清洗为两位小数并保证 id 唯一', () => {
    const store = useProjectStore()
    expect(() => store.addMaterial('A', 100_000_000, 1)).toThrow(/单价/)
    expect(() => store.addMaterial('A', Number.POSITIVE_INFINITY, 1)).toThrow(/单价/)
    store.addMaterial('A', 99_999_999, 1)
    const id = store.materials[0].id
    expect(() => store.updateMaterial(id, { price: 100_000_000 })).toThrow(/单价/)

    store.newProject()
    store.addImportedMaterials([
      { id: 'x1', name: ' 本子 ', price: 12.345, quantity: 2 },
      { id: 'x1', name: '笔', price: 3, quantity: 1 }
    ])
    expect(store.materials[0]).toMatchObject({ id: 'x1', name: '本子', price: 12.35, quantity: 2 })
    expect(store.materials[1].id).not.toBe('x1')
    expect(store.materials[1].name).toBe('笔')

    const before = store.snapshot()
    const past = store.past.length
    expect(() =>
      store.addImportedMaterials([{ id: 'x2', name: '坏', price: 1e308, quantity: 1 }])
    ).toThrow(/单价/)
    expect(store.snapshot()).toEqual(before)
    expect(store.past).toHaveLength(past)
  })

  it('文本长度边界：超长名称拒绝、导入人员截断、设置项截断', () => {
    const store = useProjectStore()
    expect(() => store.addMaterial('x'.repeat(201), 1, 1)).toThrow(/200/)
    expect(() => store.addPerson('张'.repeat(101))).toThrow(/100/)
    store.addPerson('张三')
    expect(() => store.renamePerson(store.people[0].id, '张'.repeat(101))).toThrow(/100/)
    store.addImportedPeople(['李'.repeat(150), '王五'])
    expect(store.people[1].name).toHaveLength(100)
    expect(store.people[2].name).toBe('王五')

    store.updateSettings({
      title: 'T'.repeat(300),
      issuer: 'I'.repeat(300),
      remark: 'R'.repeat(800),
      currency: '  USDDDDDDDDD  '
    })
    expect(store.title).toHaveLength(100)
    expect(store.issuer).toHaveLength(100)
    expect(store.remark).toHaveLength(500)
    expect(store.currency).toBe('USDDDDDD')
    // 撤销可还原制表单位（与其他设置一样进入撤销历史）
    store.undo()
    expect(store.issuer).toBe('')
  })

  it('默认文件名按码点截断，不产生半个 emoji（编码不抛 URIError）', () => {
    const store = useProjectStore()
    store.title = '😀'.repeat(80)
    const name = store.defaultFileName
    expect(() => encodeURIComponent(name)).not.toThrow()
    expect(name.startsWith('😀'.repeat(60))).toBe(true)
  })
})

describe('自定义每人上限、优化目标与排版偏好（会话级偏好）', () => {
  it('允许剩余支持自定义每人上限，重新优化同样遵守该上限', () => {
    const store = useProjectStore()
    store.addMaterial('甲', 20, 2)
    store.addMaterial('乙', 20, 1)
    store.addMaterial('丙', 10, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.setAlgoPrefs({ allowSurplus: true, surplusCap: 30 })
    expect(store.surplusCap).toBe(30)
    store.generateAllocation('greedy')
    const totals = store.stats!.totals.map((t) => t.total)
    expect(totals.every((t) => t <= 30 + 1e-9)).toBe(true)
    // 20→张三，20→李四，10→张三（30），第三件 20 谁都装不下 → 留在未分配池
    expect(totals).toEqual([30, 20])
    expect(store.unassignedCount).toBe(1)

    // 重新优化不能越过 30 的上限
    store.reoptimizeCurrent()
    const after = store.stats!.totals.map((t) => t.total)
    expect(after.every((t) => t <= 30 + 1e-9)).toBe(true)
    expect(after).toEqual([30, 20])

    // 非法上限归一化为 null（回退到人均价值）
    store.setAlgoPrefs({ surplusCap: -5 })
    expect(store.surplusCap).toBeNull()
    store.setAlgoPrefs({ surplusCap: 12.345 })
    expect(store.surplusCap).toBe(12.35)
    store.setAlgoPrefs({ surplusCap: Number.NaN })
    expect(store.surplusCap).toBeNull()
  })

  it('优化目标可选方差最小化，并传入生成请求；结果确定', () => {
    const store = useProjectStore()
    store.addMaterial('甲', 9, 1)
    store.addMaterial('乙', 8, 1)
    store.addMaterial('丙', 7, 1)
    store.addMaterial('丁', 6, 1)
    store.addMaterial('戊', 5, 1)
    store.addPerson('张三')
    store.addPerson('李四')
    store.addPerson('王五')
    store.setAlgoPrefs({ optimizeObjective: 'std' })
    expect(store.optimizeObjective).toBe('std')
    const req = store.buildGenerateRequest('optimized')
    expect(req.kind).toBe('distribute')
    if (req.kind === 'distribute') {
      expect(req.options?.optimize?.objective).toBe('std')
    }
    store.generateAllocation('optimized')
    store.generateAllocation('optimized')
    expect(store.schemes).toHaveLength(2)
    expect(store.schemes[0].assignment).toEqual(store.schemes[1].assignment)

    store.setAlgoPrefs({ optimizeObjective: 'range' })
    expect(store.optimizeObjective).toBe('range')
  })

  it('排版偏好默认优先单页，可切换优先可读，非法值回退 single', () => {
    const store = useProjectStore()
    expect(store.printDensityMode).toBe('single')
    store.setAlgoPrefs({ printDensityMode: 'readable' })
    expect(store.printDensityMode).toBe('readable')
    store.setAlgoPrefs({ printDensityMode: 'weird' as never })
    expect(store.printDensityMode).toBe('single')
  })
})

describe('撤销历史内存预算', () => {
  it('超过内存预算时淘汰最旧快照，最近一步仍可撤销/重做', () => {
    const store = useProjectStore()
    store.historyBudgetBytes = 6000
    for (let i = 0; i < 20; i++) store.addMaterial(`物资${i}`, i + 1, 1)
    expect(store.materials).toHaveLength(20)
    expect(store.past.length).toBeLessThan(20)
    expect(store.past.length).toBeGreaterThan(0)
    expect(store.historyBytes).toBeLessThanOrEqual(store.historyBudgetBytes)
    expect(store.canUndo).toBe(true)

    store.undo()
    expect(store.materials).toHaveLength(19)
    expect(store.canRedo).toBe(true)
    store.redo()
    expect(store.materials).toHaveLength(20)
    expect(store.materials[19].name).toBe('物资19')
  })

  it('预算极小时至少保留最近一条快照，不会丢失撤销能力', () => {
    const store = useProjectStore()
    store.historyBudgetBytes = 1
    store.addMaterial('A', 1, 1)
    store.addMaterial('B', 2, 1)
    expect(store.past).toHaveLength(1)
    store.undo()
    expect(store.materials).toHaveLength(1)
    expect(store.materials[0].name).toBe('A')
  })

  it('条数上限仍为 50，且 pastSizes 与 past 一一对应', () => {
    const store = useProjectStore()
    for (let i = 0; i < 60; i++) store.addMaterial(`物资${i}`, 1, 1)
    expect(store.past).toHaveLength(50)
    expect(store.pastSizes).toHaveLength(50)
    expect(store.historyBytes).toBeGreaterThan(0)
    expect(store.historyBytes).toBe(
      store.pastSizes.reduce((acc, n) => acc + n, 0)
    )
  })
})
