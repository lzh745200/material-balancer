import { defineStore } from 'pinia'
import type {
  AllocationScheme,
  Material,
  Person,
  ProjectFile,
  Unit
} from '@shared/types'
import {
  MAX_CURRENCY,
  MAX_MATERIAL_NAME,
  MAX_PEOPLE,
  MAX_PERSON_NAME,
  MAX_PRICE,
  MAX_REMARK,
  MAX_SCHEMES,
  MAX_TITLE,
  MAX_UNITS
} from '@shared/types'
import { validateProjectDetailed, DEFAULT_TITLE } from '@shared/validate'
import { clipText, normalizeName, round2 } from '@shared/util'
import {
  computeStats,
  distribute,
  expandUnits,
  greedyAssignCapped,
  optimizeAssignment,
  type AutoStrategy,
  type GlobalStats
} from '@/algorithms'
import { uid } from '@/utils/id'
import { formatDate } from '@/utils/format'

// 供既有组件从 store 模块导入默认标题
export { DEFAULT_TITLE }

const HISTORY_LIMIT = 50
const SCHEME_LIMIT = MAX_SCHEMES

interface Snapshot {
  title: string
  issuer: string
  remark: string
  currency: string
  materials: Material[]
  people: Person[]
  schemes: AllocationScheme[]
  activeSchemeId: string | null
}

function emptySnapshot(): Snapshot {
  return {
    title: DEFAULT_TITLE,
    issuer: '',
    remark: '',
    currency: '¥',
    materials: [],
    people: [],
    schemes: [],
    activeSchemeId: null
  }
}

/** 数量归一化：取整且至少 1（与 expandUnits / shared/validate 一致） */
function normalizeQuantity(quantity: unknown): number {
  const n = Math.floor(Number(quantity))
  return Number.isFinite(n) && n >= 1 ? n : 1
}

function unitsOfMaterial(m: Material): number {
  return normalizeQuantity(m.quantity)
}

/**
 * 深拷贝纯 JSON 数据模型。
 * 注意不能用 structuredClone：入参是 Vue 响应式 Proxy，会抛 DataCloneError。
 */
function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * 项目主 store：物资 + 人员 + 分配方案 + 文件状态 + 撤销重做。
 * 一切可撤销的修改都先调用 pushHistory() 记录快照。
 *
 * 校验约定：add/update 系 action 对非法输入抛 Error（调用方负责提示），
 * pushHistory 一定在校验通过之后调用，失败时不产生任何状态变化。
 */
export const useProjectStore = defineStore('project', {
  state: () => ({
    filePath: null as string | null,
    dirty: false,
    ...emptySnapshot(),
    past: [] as Snapshot[],
    future: [] as Snapshot[],
    draftSavedAt: '' as string,
    /* ----- 分配偏好（会话级，不随项目文件保存） ----- */
    /** 允许剩余：每人不超过平均价值，装不下的件留作未分配 */
    allowSurplus: false,
    /** 优化策略最大轮数 */
    optimizeMaxPasses: 100,
    /** 随机模式重启次数 */
    randomRestarts: 24,
    /** 随机种子（null = 每次随机） */
    randomSeed: null as number | null,
    /** 导出 PDF 时附加页码页脚 */
    printPageNumbers: true
  }),

  getters: {
    /** 拆分后的全部独立件（数量 > 1 的物资按件展开） */
    units(state): Unit[] {
      try {
        return expandUnits(state.materials)
      } catch {
        // 超过拆分上限时按顺序截断到上限，unitTruncated 供 UI 警告
        const units: Unit[] = []
        let total = 0
        for (const m of state.materials) {
          for (let k = 1; k <= unitsOfMaterial(m); k++) {
            if (total >= MAX_UNITS) return units
            total++
            units.push({ unitId: `${m.id}#${k}`, materialId: m.id, name: m.name, price: m.price })
          }
        }
        return units
      }
    },

    /** 物资总件数是否超过拆分上限（units 将被截断展示，正常编辑守卫下不应出现） */
    unitTruncated(state): boolean {
      return state.materials.reduce((acc, m) => acc + unitsOfMaterial(m), 0) > MAX_UNITS
    },

    unitMap(): Map<string, Unit> {
      return new Map(this.units.map((u) => [u.unitId, u]))
    },

    activeScheme(state): AllocationScheme | null {
      return state.schemes.find((s) => s.id === state.activeSchemeId) ?? null
    },

    activeAssignment(): Record<string, string> {
      return this.activeScheme?.assignment ?? {}
    },

    /** 查询某人当前分到的物资件（仅统计有效指向） */
    unitsOf(): (personId: string) => Unit[] {
      const units = this.units
      const assignment = this.activeAssignment
      return (personId: string) => units.filter((u) => assignment[u.unitId] === personId)
    },

    stats(state): GlobalStats | null {
      // 必须存在「当前方案」：方案列表非空但 activeSchemeId 悬空（外部文件）时
      // 不能拿空 assignment 算出一排全 0 的统计误导用户
      if (!this.activeScheme || !state.people.length) return null
      // 只统计参与分配的人员：被排除者按 0 计会虚高最大差值
      const ids = state.people.filter((p) => p.active !== false).map((p) => p.id)
      if (!ids.length) return null
      return computeStats(this.activeAssignment, this.units, ids)
    },

    /** 当前方案未覆盖到的件数（未分配 或 指向已删除人员） */
    unassignedCount(state): number {
      const scheme = this.activeScheme
      if (!scheme) return 0
      const personIds = new Set(state.people.map((p) => p.id))
      return this.units.filter((u) => {
        const owner = scheme.assignment[u.unitId]
        return !owner || !personIds.has(owner)
      }).length
    },

    /**
     * 方案是否已与当前物资清单不一致：
     * 1) assignment 引用了不存在的件或人员（删物资 / 删人 / 数量减少）；
     * 2) poolUnits 引用了不存在的件（池里的件被删除）；
     * 3) 存在既不在 assignment 也不在 poolUnits 的件（数量调大 / 新增物资）。
     * 「允许剩余」模式有意留在池中的件已记录在 poolUnits，不会误判失效；
     * 旧版方案没有 poolUnits 字段，保守地按「任何未分配件都视为失效」处理。
     */
    isStale(state): boolean {
      const scheme = this.activeScheme
      if (!scheme) return false
      const map = this.unitMap
      const personIds = new Set(state.people.map((p) => p.id))
      const assignment = scheme.assignment
      for (const [unitId, personId] of Object.entries(assignment)) {
        if (!map.has(unitId) || !personIds.has(personId)) return true
      }
      const pool = scheme.poolUnits
      if (pool === undefined) {
        // 旧版方案：没有池记录，任何未分配件都可能是漏分
        for (const u of this.units) {
          if (!assignment[u.unitId]) return true
        }
        return false
      }
      const poolSet = new Set(pool)
      for (const unitId of poolSet) {
        // 池里的件已不存在，或数据不一致地同时处于已分配与池中
        if (!map.has(unitId) || assignment[unitId]) return true
      }
      for (const u of this.units) {
        if (!assignment[u.unitId] && !poolSet.has(u.unitId)) return true
      }
      return false
    },

    /** 差值超过平均值 10% 时给出调整建议 */
    overDiffWarning(): boolean {
      const stats = this.stats
      if (!stats || stats.totals.length < 2) return false
      const assigned = this.units.some((u) => this.activeAssignment[u.unitId])
      return assigned && stats.avg > 0 && stats.diff > stats.avg * 0.1
    },

    totalValue(state): number {
      return round2(state.materials.reduce((acc, m) => acc + m.price * unitsOfMaterial(m), 0))
    },

    unitCount(state): number {
      return state.materials.reduce((acc, m) => acc + unitsOfMaterial(m), 0)
    },

    canUndo(state): boolean {
      return state.past.length > 0
    },

    canRedo(state): boolean {
      return state.future.length > 0
    },

    /**
     * 默认文件名（不含扩展名）。标题可能来自外部文件：控制字符、换行、
     * Windows 非法字符、结尾的点/空格与超长都会让保存/导出对话框拿不到合法路径，
     * 因此统一清洗并截断，兜底回落到默认标题。
     */
    defaultFileName(state): string {
      const cleaned = state.title
        // 控制字符（换行/制表符等）在文件名中非法，必须剔除
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/, '')
      // 按码点截断，避免把 emoji 等代理对切成半个字符
      const clipped = clipText(cleaned, 60)
        .replace(/[. ]+$/, '')
        .trim()
      return `${clipped || DEFAULT_TITLE}-${formatDate()}`
    }
  },

  actions: {
    /* ---------- 撤销 / 重做 ---------- */

    snapshot(): Snapshot {
      return deepClone({
        title: this.title,
        issuer: this.issuer,
        remark: this.remark,
        currency: this.currency,
        materials: this.materials,
        people: this.people,
        schemes: this.schemes,
        activeSchemeId: this.activeSchemeId
      })
    },

    pushHistory(): void {
      this.past.push(this.snapshot())
      if (this.past.length > HISTORY_LIMIT) this.past.shift()
      this.future = []
      // 一切可撤销的前向修改都经此记录快照，统一在此标记「有未保存修改」，
      // 驱动关窗确认、状态栏「● 未保存」与新建/打开前的丢弃确认。
      this.dirty = true
    },

    restore(snap: Snapshot): void {
      const s = deepClone(snap)
      this.title = s.title
      this.issuer = s.issuer ?? ''
      this.remark = s.remark
      this.currency = s.currency
      this.materials = s.materials
      this.people = s.people
      this.schemes = s.schemes
      this.activeSchemeId = s.activeSchemeId
      // 撤销可能回退到方案上限驱逐前的快照，activeSchemeId 或已悬空
      if (this.activeSchemeId && !this.schemes.some((x) => x.id === this.activeSchemeId)) {
        this.activeSchemeId = this.schemes.length ? this.schemes[this.schemes.length - 1].id : null
      }
    },

    undo(): void {
      const snap = this.past.pop()
      if (!snap) return
      this.future.push(this.snapshot())
      this.restore(snap)
      this.dirty = true
    },

    redo(): void {
      const snap = this.future.pop()
      if (!snap) return
      this.past.push(this.snapshot())
      this.restore(snap)
      this.dirty = true
    },

    /* ---------- 项目文件 ---------- */

    exportProject(): ProjectFile {
      return {
        version: 1,
        title: this.title,
        issuer: this.issuer,
        remark: this.remark,
        currency: this.currency,
        materials: deepClone(this.materials),
        people: deepClone(this.people),
        schemes: deepClone(this.schemes),
        activeSchemeId: this.activeSchemeId
      }
    },

    newProject(): void {
      Object.assign(this, emptySnapshot(), { past: [], future: [], draftSavedAt: '' })
      this.filePath = null
      this.dirty = false
    },

    /**
     * 加载项目数据。接受 unknown：打开文件 / 恢复草稿的数据一律先经
     * validateProject 归一化，畸形数据不会进入状态（引用 undefined 崩溃）。
     */
    loadProject(data: unknown, filePath: string | null): void {
      const result = validateProjectDetailed(data)
      if (!result.ok) throw new Error(result.reason)
      const project = result.project
      this.title = project.title
      this.issuer = project.issuer
      this.remark = project.remark
      this.currency = project.currency
      this.materials = project.materials
      this.people = project.people
      this.schemes = project.schemes
      this.activeSchemeId = project.activeSchemeId
      this.filePath = filePath
      this.past = []
      this.future = []
      this.dirty = false
      this.draftSavedAt = ''
    },

    markSaved(filePath: string): void {
      this.filePath = filePath
      this.dirty = false
    },

    /* ---------- 物资 ---------- */

    addMaterial(name: string, price: number, quantity: number): void {
      const trimmed = normalizeName(name)
      if (!trimmed) throw new Error('物资名称不能为空')
      if (trimmed.length > MAX_MATERIAL_NAME) {
        throw new Error(`物资名称不能超过 ${MAX_MATERIAL_NAME} 个字符`)
      }
      const p = round2(Number(price))
      if (!Number.isFinite(p) || p <= 0) throw new Error('单价必须为大于 0 的数字')
      if (p > MAX_PRICE) throw new Error(`单价不能超过 ${MAX_PRICE}`)
      const q = normalizeQuantity(quantity)
      if (this.wouldExceedUnitLimit(q)) {
        throw new Error(`物资总件数将超过上限（${MAX_UNITS}），请减少数量`)
      }
      this.pushHistory()
      this.materials.push({ id: uid('m'), name: trimmed, price: p, quantity: q })
    },

    updateMaterial(id: string, patch: Partial<Omit<Material, 'id'>>): void {
      const m = this.materials.find((x) => x.id === id)
      if (!m) return
      if (patch.name !== undefined) {
        const trimmed = normalizeName(patch.name)
        if (!trimmed) throw new Error('物资名称不能为空')
        if (trimmed.length > MAX_MATERIAL_NAME) {
          throw new Error(`物资名称不能超过 ${MAX_MATERIAL_NAME} 个字符`)
        }
      }
      if (patch.price !== undefined) {
        const p = round2(Number(patch.price))
        if (!Number.isFinite(p) || p <= 0) throw new Error('单价必须为大于 0 的数字')
        if (p > MAX_PRICE) throw new Error(`单价不能超过 ${MAX_PRICE}`)
      }
      const nextName = patch.name !== undefined ? normalizeName(patch.name) : m.name
      const nextPrice = patch.price !== undefined ? round2(Number(patch.price)) : m.price
      let nextQty = m.quantity
      if (patch.quantity !== undefined) {
        const q = Math.floor(Number(patch.quantity))
        if (!Number.isFinite(q) || q < 1) throw new Error('数量必须为不小于 1 的整数')
        const others = this.materials.reduce(
          (acc, x) => (x.id === id ? acc : acc + unitsOfMaterial(x)),
          0
        )
        if (others + q > MAX_UNITS) {
          throw new Error(`物资总件数将超过上限（${MAX_UNITS}），请减小数量`)
        }
        nextQty = q
      }
      if (nextName === m.name && nextPrice === m.price && nextQty === m.quantity) return
      this.pushHistory()
      m.name = nextName
      m.price = nextPrice
      m.quantity = nextQty
    },

    removeMaterial(id: string): void {
      const idx = this.materials.findIndex((x) => x.id === id)
      if (idx === -1) return
      this.pushHistory()
      this.materials.splice(idx, 1)
    },

    moveMaterial(id: string, dir: -1 | 1): void {
      const idx = this.materials.findIndex((x) => x.id === id)
      const target = idx + dir
      if (idx === -1 || target < 0 || target >= this.materials.length) return
      this.pushHistory()
      ;[this.materials[idx], this.materials[target]] = [this.materials[target], this.materials[idx]]
    },

    /** 搜索筛选后，与上/下一个可见物资交换位置（隐藏项不参与排序） */
    moveMaterialTo(id: string, targetId: string): void {
      const idx = this.materials.findIndex((x) => x.id === id)
      const target = this.materials.findIndex((x) => x.id === targetId)
      if (idx === -1 || target === -1 || idx === target) return
      this.pushHistory()
      ;[this.materials[idx], this.materials[target]] = [this.materials[target], this.materials[idx]]
    },

    /**
     * 批量导入物资：解析层已过滤非法行，这里再做一次入口清洗（防御外部直接调用），
     * 统一名称长度、两位小数单价、数量口径，并保证 id 唯一（重复 id 会撞 unitId）。
     * 任何一条非法都会整体拒绝，不产生部分导入或脏历史。
     */
    addImportedMaterials(list: Material[]): void {
      if (!list.length) return
      const seenIds = new Set<string>()
      const sanitized: Material[] = list.map((raw) => {
        const name = clipText(normalizeName(String(raw?.name ?? '')), MAX_MATERIAL_NAME)
        if (!name) throw new Error('导入数据包含空名称的物资，已取消导入')
        const price = round2(Number(raw?.price))
        if (!Number.isFinite(price) || price <= 0 || price > MAX_PRICE) {
          throw new Error(
            `导入数据中「${name}」的单价非法（需大于 0 且不超过 ${MAX_PRICE}），已取消导入`
          )
        }
        const quantity = normalizeQuantity(raw?.quantity)
        let id = typeof raw?.id === 'string' && raw.id ? raw.id : ''
        if (!id || seenIds.has(id)) id = uid('m')
        seenIds.add(id)
        return { id, name, price, quantity }
      })
      const add = sanitized.reduce((acc, m) => acc + unitsOfMaterial(m), 0)
      if (this.wouldExceedUnitLimit(add)) {
        throw new Error(`导入后物资总件数将超过上限（${MAX_UNITS}），请精简后再导入`)
      }
      this.pushHistory()
      this.materials.push(...sanitized)
    },

    /* ---------- 人员 ---------- */

    addPerson(name: string): void {
      const trimmed = normalizeName(name)
      if (!trimmed) throw new Error('姓名不能为空')
      if (trimmed.length > MAX_PERSON_NAME) {
        throw new Error(`姓名不能超过 ${MAX_PERSON_NAME} 个字符`)
      }
      if (this.people.some((p) => p.name === trimmed)) {
        throw new Error(`已有同名人员「${trimmed}」`)
      }
      if (this.people.length >= MAX_PEOPLE) {
        throw new Error(`人员数量已达上限（${MAX_PEOPLE} 人）`)
      }
      this.pushHistory()
      this.people.push({ id: uid('p'), name: trimmed })
    },

    renamePerson(id: string, name: string): void {
      const p = this.people.find((x) => x.id === id)
      const trimmed = normalizeName(name)
      if (!p || !trimmed) throw new Error('姓名不能为空')
      if (trimmed.length > MAX_PERSON_NAME) {
        throw new Error(`姓名不能超过 ${MAX_PERSON_NAME} 个字符`)
      }
      if (this.people.some((x) => x.id !== id && x.name === trimmed)) {
        throw new Error(`已有同名人员「${trimmed}」`)
      }
      if (p.name === trimmed) return
      this.pushHistory()
      p.name = trimmed
    },

    removePerson(id: string): void {
      const idx = this.people.findIndex((x) => x.id === id)
      if (idx === -1) return
      this.pushHistory()
      this.people.splice(idx, 1)
    },

    movePerson(id: string, dir: -1 | 1): void {
      const idx = this.people.findIndex((x) => x.id === id)
      const target = idx + dir
      if (idx === -1 || target < 0 || target >= this.people.length) return
      this.pushHistory()
      ;[this.people[idx], this.people[target]] = [this.people[target], this.people[idx]]
    },

    /** 切换人员是否参与分配（排除后生成方案时不再分给他） */
    togglePersonActive(id: string): void {
      const p = this.people.find((x) => x.id === id)
      if (!p) return
      this.pushHistory()
      p.active = p.active === false
    },

    addImportedPeople(names: string[]): void {
      if (!names.length) return
      const existing = new Set(this.people.map((p) => p.name))
      const additions: string[] = []
      for (const raw of names) {
        const name = clipText(normalizeName(raw), MAX_PERSON_NAME)
        if (!name || existing.has(name)) continue
        existing.add(name)
        additions.push(name)
      }
      if (!additions.length) return
      if (this.people.length + additions.length > MAX_PEOPLE) {
        throw new Error(`导入后人员数量将超过上限（${MAX_PEOPLE} 人），请精简名单后再导入`)
      }
      this.pushHistory()
      this.people.push(...additions.map((name) => ({ id: uid('p'), name })))
    },

    /* ---------- 分配方案 ---------- */

    /** 生成新方案（自动策略）。物资超限 / 无参与人员时抛出异常，由调用方提示。 */
    generateAllocation(strategy: AutoStrategy): void {
      if (!this.materials.length) throw new Error('没有可分配的物资，请先添加或导入物资')
      // 只让 active !== false 的人参与均衡
      const participants = this.people.filter((p) => p.active !== false)
      if (!participants.length) {
        throw new Error('没有参与分配的人员，请在人员卡片上打开「参与分配」开关')
      }
      // 先计算再入历史：抛异常时不产生任何状态变化
      const units = expandUnits(this.materials)
      let assignment: Record<string, string>
      if (this.allowSurplus) {
        // 允许剩余：每人不超过人均价值，装不下的件留作未分配
        const totalValue = units.reduce((acc, u) => acc + u.price, 0)
        assignment = greedyAssignCapped(units, participants.map((p) => p.id), totalValue / participants.length)
      } else {
        assignment = distribute(this.materials, participants, strategy, {
          optimize: { maxPasses: this.optimizeMaxPasses },
          random: { restarts: this.randomRestarts, seed: this.randomSeed ?? undefined }
        }).assignment
      }
      // 记录明确留在未分配池的件：方案生成后池中的件不算「失效」，
      // 只有生成后才新增的件（不在 assignment 也不在 poolUnits）才会触发失效判定
      const poolUnits = units.filter((u) => !assignment[u.unitId]).map((u) => u.unitId)
      this.pushHistory()
      // 编号取现有最大编号 + 1，删除中间方案后不会重名
      const maxNum = this.schemes.reduce((acc, s) => {
        const match = /^方案(\d+)$/.exec(s.name)
        return match ? Math.max(acc, Number(match[1])) : acc
      }, 0)
      const scheme: AllocationScheme = {
        id: uid('s'),
        name: `方案${maxNum + 1}`,
        createdAt: new Date().toISOString(),
        // 剩余模式的实际算法是带人均上限的贪心装填，如实记为 greedy
        strategy: this.allowSurplus ? 'greedy' : strategy,
        assignment,
        poolUnits
      }
      this.schemes.push(scheme)
      if (this.schemes.length > SCHEME_LIMIT) this.schemes.shift()
      this.activeSchemeId = scheme.id
    },

    /**
     * 手动调整：把一件物资移动到另一人；toPersonId 传 null 表示移出分配（未分配池）。
     * unitId 必须是当前存在的拆分件，防止幽灵引用在方案里继续存活。
     */
    moveUnit(unitId: string, toPersonId: string | null): void {
      const scheme = this.activeScheme
      if (!scheme || !unitId) return
      // 件必须当前存在，防止幽灵引用在方案里继续存活
      if (!this.unitMap.has(unitId)) return
      if (toPersonId === null) {
        // 取消分配（拖回未分配池）：仅当该件当前确实在分配中才有意义
        if (scheme.assignment[unitId] === undefined) return
        this.pushHistory()
        delete scheme.assignment[unitId]
        const pool = new Set(scheme.poolUnits ?? [])
        pool.add(unitId)
        scheme.poolUnits = [...pool]
        scheme.strategy = 'manual'
        return
      }
      if (!this.people.some((p) => p.id === toPersonId)) return
      // from 为 undefined 表示该件来自未分配池，允许直接分配给某人
      const from = scheme.assignment[unitId]
      if (from === toPersonId) return
      this.pushHistory()
      scheme.assignment[unitId] = toPersonId
      if (scheme.poolUnits?.length) {
        scheme.poolUnits = scheme.poolUnits.filter((id) => id !== unitId)
      }
      scheme.strategy = 'manual'
    },

    clearActiveScheme(): void {
      const scheme = this.activeScheme
      if (!scheme) return
      this.pushHistory()
      scheme.assignment = {}
      // 清空后全部件都明确位于未分配池，避免刚清空就提示「方案失效」
      scheme.poolUnits = this.units.map((u) => u.unitId)
      scheme.lockedUnits = undefined
      scheme.strategy = 'manual'
    },

    /** 锁定 / 解锁一件物资：锁定件在「重新优化」时保持归属不变 */
    toggleUnitLock(unitId: string): void {
      const scheme = this.activeScheme
      if (!scheme || !this.unitMap.has(unitId)) return
      this.pushHistory()
      const locked = new Set(scheme.lockedUnits ?? [])
      if (locked.has(unitId)) locked.delete(unitId)
      else locked.add(unitId)
      scheme.lockedUnits = locked.size ? [...locked] : undefined
    },

    /**
     * 在当前方案上重新优化：保留锁定件的归属，
     * 其余件通过局部搜索继续缩小差距（不新建方案）。
     * 返回是否真的发生了改进，供界面给出准确反馈。
     */
    reoptimizeCurrent(): boolean {
      const scheme = this.activeScheme
      if (!scheme) return false
      const ids = this.people.filter((p) => p.active !== false).map((p) => p.id)
      if (ids.length < 2) throw new Error('参与分配的人员不足 2 人，无法优化')
      const units = this.units
      // 「允许剩余」模式必须继续遵守人均上限，不能借重新优化把某人推过上限
      const cap = this.allowSurplus
        ? units.reduce((acc, u) => acc + u.price, 0) / ids.length
        : undefined
      const result = optimizeAssignment(scheme.assignment, units, ids, {
        maxPasses: this.optimizeMaxPasses,
        locked: new Set(scheme.lockedUnits ?? []),
        cap
      })
      if (!result.improved) return false
      this.pushHistory()
      scheme.assignment = result.assignment
      return true
    },

    /** 解锁当前方案的全部锁定件 */
    unlockAllUnits(): void {
      const scheme = this.activeScheme
      if (!scheme?.lockedUnits?.length) return
      this.pushHistory()
      scheme.lockedUnits = undefined
    },

    switchScheme(id: string): void {
      if (id === this.activeSchemeId || !this.schemes.some((s) => s.id === id)) return
      this.pushHistory()
      this.activeSchemeId = id
    },

    deleteScheme(id: string): void {
      const idx = this.schemes.findIndex((s) => s.id === id)
      if (idx === -1) return
      this.pushHistory()
      this.schemes.splice(idx, 1)
      if (this.activeSchemeId === id) {
        this.activeSchemeId = this.schemes.length ? this.schemes[this.schemes.length - 1].id : null
      }
    },

    renameScheme(id: string, name: string): void {
      const s = this.schemes.find((x) => x.id === id)
      const trimmed = name.trim()
      if (!s || !trimmed || s.name === trimmed) return
      this.pushHistory()
      s.name = trimmed
    },

    /* ---------- 设置 ---------- */

    /** 更新分配 / 打印偏好（会话级，不进入撤销历史、不随项目保存） */
    setAlgoPrefs(patch: {
      allowSurplus?: boolean
      optimizeMaxPasses?: number
      randomRestarts?: number
      randomSeed?: number | null
      printPageNumbers?: boolean
    }): void {
      if (patch.allowSurplus !== undefined) this.allowSurplus = patch.allowSurplus
      if (patch.optimizeMaxPasses !== undefined && Number.isFinite(patch.optimizeMaxPasses)) {
        this.optimizeMaxPasses = Math.min(500, Math.max(1, Math.floor(patch.optimizeMaxPasses)))
      }
      if (patch.randomRestarts !== undefined && Number.isFinite(patch.randomRestarts)) {
        this.randomRestarts = Math.min(100, Math.max(0, Math.floor(patch.randomRestarts)))
      }
      if (patch.randomSeed !== undefined) {
        this.randomSeed =
          patch.randomSeed !== null && Number.isFinite(patch.randomSeed)
            ? Math.min(0xffffffff, Math.max(1, Math.floor(patch.randomSeed)))
            : null
      }
      if (patch.printPageNumbers !== undefined) this.printPageNumbers = patch.printPageNumbers
    },

    updateSettings(patch: {
      title?: string
      issuer?: string
      remark?: string
      currency?: string
    }): void {
      const nextTitle =
        patch.title !== undefined ? clipText(patch.title.trim(), MAX_TITLE) || DEFAULT_TITLE : this.title
      const nextIssuer =
        patch.issuer !== undefined ? clipText(patch.issuer.trim(), MAX_TITLE) : this.issuer
      const nextRemark = patch.remark !== undefined ? clipText(patch.remark, MAX_REMARK) : this.remark
      let nextCurrency = this.currency
      if (patch.currency !== undefined) {
        const c = clipText(patch.currency.trim(), MAX_CURRENCY)
        if (c) nextCurrency = c
      }
      if (
        nextTitle === this.title &&
        nextIssuer === this.issuer &&
        nextRemark === this.remark &&
        nextCurrency === this.currency
      ) {
        return
      }
      this.pushHistory()
      this.title = nextTitle
      this.issuer = nextIssuer
      this.remark = nextRemark
      this.currency = nextCurrency
    },

    /* ---------- 导入前置校验 ---------- */

    /** 当前物资拆分后总件数是否超过上限（用于导入前提示） */
    wouldExceedUnitLimit(addCount = 0): boolean {
      const total = this.unitCount + addCount
      return total > MAX_UNITS
    }
  }
})
