import type { AllocationScheme, Person, ProjectFile, Strategy } from './types'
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
} from './types'
import { clipText, normalizeName, round2 } from './util'

/**
 * 项目文件运行时校验与归一化（纯函数，主进程与渲染层共用）。
 * 打开外部文件 / 旧版本 / 手工编辑的草稿时防御性处理：
 * - 字段缺失给默认值，文本去首尾空白并限制长度
 * - 非法物资 / 人员 / 方案剔除（而不是让渲染层崩在 undefined 上）
 * - 人员按姓名去重（与 store「同名人员会被拦截」的不变量保持一致）
 * - assignment 逐条校验，null 与指向不存在人员的值一律剔除
 * - poolUnits 与 assignment 互补，幽灵引用剔除
 */

export const DEFAULT_TITLE = '物资分配领取表'

/** 拆分件数口径（与 expandUnits 一致）：数量取整、至少 1 件，且钳制到 MAX_UNITS 防止畸形文件耗尽内存 */
export function quantityUnits(quantity: unknown): number {
  const n = Math.floor(Number(quantity))
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.min(n, MAX_UNITS)
}

const VALID_STRATEGIES: readonly Strategy[] = ['greedy', 'optimized', 'random', 'manual']
/** 货币符号里不应出现控制字符（换行/制表符会破坏打印表头） */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g

/** 校验结论：失败时给出可直接展示给用户的原因，而不是笼统的「格式不正确」 */
export type ProjectValidationResult =
  | { ok: true; project: ProjectFile }
  | { ok: false; reason: string }

/**
 * 与 validateProject 同一套规则，但失败时返回可读原因。
 * 打开文件 / 恢复草稿时使用，让用户知道该改什么（超限、缺字段等）。
 */
export function validateProjectDetailed(raw: unknown): ProjectValidationResult {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, reason: '文件内容不是有效的项目对象' }
  }
  const o = raw as Record<string, unknown>
  if (!Array.isArray(o.materials) || !Array.isArray(o.people)) {
    return { ok: false, reason: '项目文件缺少物资清单或人员名单' }
  }
  if (o.materials.length > MAX_UNITS) {
    return { ok: false, reason: `物资条目超过上限（${MAX_UNITS} 种）` }
  }
  if (o.people.length > MAX_PEOPLE) {
    return { ok: false, reason: `人员数量超过上限（${MAX_PEOPLE} 人）` }
  }
  if (Array.isArray(o.schemes) && o.schemes.length > MAX_SCHEMES) {
    return { ok: false, reason: `方案数量超过上限（${MAX_SCHEMES} 个）` }
  }

  const seenMaterialIds = new Set<string>()
  const materials = (o.materials as unknown[]).flatMap((m): MaterialLike[] => {
    if (typeof m !== 'object' || m === null) return []
    const x = m as Record<string, unknown>
    if (typeof x.id !== 'string' || !x.id) return []
    if (seenMaterialIds.has(x.id)) return []
    const name = typeof x.name === 'string' ? clipText(normalizeName(x.name), MAX_MATERIAL_NAME) : ''
    if (!name) return []
    // 与 store / 导入解析保持同一口径：两位小数、有限、正数且不超过上限
    const price = round2(Number(x.price))
    if (!Number.isFinite(price) || price <= 0 || price > MAX_PRICE) return []
    seenMaterialIds.add(x.id)
    return [{ id: x.id, name, price, quantity: quantityUnits(x.quantity) }]
  })
  const seenPersonIds = new Set<string>()
  const seenPersonNames = new Set<string>()
  const people = (o.people as unknown[]).flatMap((p): Person[] => {
    if (typeof p !== 'object' || p === null) return []
    const x = p as Record<string, unknown>
    if (typeof x.id !== 'string' || !x.id || seenPersonIds.has(x.id)) return []
    const name = typeof x.name === 'string' ? clipText(normalizeName(x.name), MAX_PERSON_NAME) : ''
    // 同名人员会让签字表无法区分，store 也会拒绝重名：载入时保留首个
    if (!name || seenPersonNames.has(name)) return []
    seenPersonIds.add(x.id)
    seenPersonNames.add(name)
    return [{ id: x.id, name, active: x.active !== false }]
  })

  const validPersonIds = new Set(people.map((p) => p.id))
  // 总件数上限：单项 quantity 已被钳制，但多项累加仍可能远超 MAX_UNITS。
  // 载入后 units getter 只能截断展示、生成方案会直接抛错、统计与导出口径也会不一致，
  // 因此这里按「超限直接拒绝」处理，让用户得到明确原因而不是一份被悄悄截断的项目。
  const totalUnits = materials.reduce((acc, m) => acc + m.quantity, 0)
  if (totalUnits > MAX_UNITS) {
    return {
      ok: false,
      reason: `物资总件数（${totalUnits} 件）超过上限 ${MAX_UNITS} 件，请减少数量后重试`
    }
  }
  // 合法拆分件 id 集合：materiaId#k（k ≤ 数量），幽灵引用在载入时即剔除。
  // 总件数已在上面校验不超过 MAX_UNITS，这里构建集合不会耗尽内存。
  const validUnitIds = new Set<string>()
  for (const m of materials) {
    for (let k = 1; k <= m.quantity; k++) {
      validUnitIds.add(`${m.id}#${k}`)
    }
  }
  const seenSchemeIds = new Set<string>()
  const schemes = Array.isArray(o.schemes)
    ? (o.schemes as unknown[]).flatMap((s): AllocationScheme[] => {
        if (typeof s !== 'object' || s === null) return []
        const x = s as Record<string, unknown>
        // 注意 typeof null === 'object'，必须显式排除 null
        if (typeof x.id !== 'string' || !x.id || seenSchemeIds.has(x.id)) return []
        if (x.assignment === null || typeof x.assignment !== 'object') return []
        const assignment: Record<string, string> = {}
        // 合法件最多 MAX_UNITS；超过说明文件结构异常，整条方案拒绝而不是部分载入
        const entries = Object.entries(x.assignment as Record<string, unknown>)
        if (entries.length > MAX_UNITS) return []
        for (const [unitId, personId] of entries) {
          if (typeof unitId !== 'string' || !validUnitIds.has(unitId)) continue
          if (typeof personId !== 'string' || !validPersonIds.has(personId)) continue
          assignment[unitId] = personId
        }
        const lockedUnits =
          Array.isArray(x.lockedUnits) && x.lockedUnits.length <= MAX_UNITS
            ? [
                ...new Set(
                  (x.lockedUnits as unknown[]).filter(
                    (u): u is string => typeof u === 'string' && validUnitIds.has(u)
                  )
                )
              ]
            : []
        // poolUnits 的关键语义是「字段存在（哪怕是空数组）」= 新格式方案；
        // 字段缺省 = 旧版方案，失效判定需保守回退。因此合法空数组必须保留为 []。
        let poolUnits: string[] | undefined
        if (Array.isArray(x.poolUnits) && x.poolUnits.length <= MAX_UNITS) {
          const poolSet = new Set<string>()
          for (const u of x.poolUnits as unknown[]) {
            if (typeof u === 'string' && validUnitIds.has(u) && !assignment[u]) poolSet.add(u)
          }
          poolUnits = [...poolSet]
        }
        const schemeName = typeof x.name === 'string' ? clipText(x.name.trim(), MAX_TITLE) : ''
        seenSchemeIds.add(x.id)
        return [
          {
            id: x.id,
            name: schemeName || '未命名方案',
            createdAt: typeof x.createdAt === 'string' ? x.createdAt : new Date(0).toISOString(),
            strategy: VALID_STRATEGIES.includes(x.strategy as Strategy)
              ? (x.strategy as Strategy)
              : 'manual',
            assignment,
            ...(poolUnits !== undefined ? { poolUnits } : {}),
            ...(lockedUnits.length ? { lockedUnits } : {})
          }
        ]
      })
    : []

  const activeSchemeId =
    typeof o.activeSchemeId === 'string' && schemes.some((s) => s.id === o.activeSchemeId)
      ? o.activeSchemeId
      : null

  const title = typeof o.title === 'string' ? clipText(o.title.trim(), MAX_TITLE) : ''
  const issuer = typeof o.issuer === 'string' ? clipText(o.issuer.trim(), MAX_TITLE) : ''
  const currencyRaw =
    typeof o.currency === 'string' ? o.currency.replace(CONTROL_CHARS, '').trim() : ''
  const currency = clipText(currencyRaw, MAX_CURRENCY)

  return {
    ok: true,
    project: {
      version: 1,
      title: title || DEFAULT_TITLE,
      issuer,
      remark: typeof o.remark === 'string' ? clipText(o.remark, MAX_REMARK) : '',
      currency: currency || '¥',
      materials,
      people,
      schemes,
      activeSchemeId
    }
  }
}

/** 兼容既有调用：只关心「是否有效」时使用，失败返回 null */
export function validateProject(raw: unknown): ProjectFile | null {
  const result = validateProjectDetailed(raw)
  return result.ok ? result.project : null
}

interface MaterialLike {
  id: string
  name: string
  price: number
  quantity: number
}
