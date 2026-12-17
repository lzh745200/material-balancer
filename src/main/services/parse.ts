import * as iconv from 'iconv-lite'
import Papa from 'papaparse'
import * as XLSX from 'xlsx'
import { randomUUID } from 'crypto'
import type { Material } from '@shared/types'
import {
  MAX_MATERIAL_NAME,
  MAX_PERSON_NAME,
  MAX_PRICE,
  MAX_UNITS
} from '@shared/types'
import { clipText, normalizeName, round2 } from '@shared/util'

/**
 * 导入文件解析（纯函数，主进程与测试共用）。
 * 兼容：带表头 / 无表头、Excel 导出的 GBK 编码 CSV、名称含逗号引号、全角数字。
 */

/**
 * 工作表规模上限：25MB 的压缩 xlsx 解压后可能有数十万行（zip bomb 式膨胀），
 * 在主进程里全量展开会直接卡死甚至 OOM。超出上限的工作表直接跳过并给出提示。
 */
const MAX_SHEET_ROWS = 20_000
const MAX_SHEET_COLS = 64

export interface ParseMaterialsResult {
  materials: Material[]
  skipped: number
  /** 解析器报告的问题（如 CSV 引号格式错误），供界面提示 */
  warnings: string[]
}

/** 解码文件字节：识别 UTF-8 BOM / UTF-16 LE BOM / UTF-16 BE BOM / UTF-8 / GB18030 */
export function decodeBuffer(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf-8')
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return iconv.decode(buffer.subarray(2), 'utf-16-le')
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return iconv.decode(buffer.subarray(2), 'utf-16-be')
  }
  const asUtf8 = buffer.toString('utf-8')
  // 出现替换符说明大概率是 GBK 等本地编码（Excel 中文版默认导出 GBK）
  if (!asUtf8.includes('\uFFFD')) return asUtf8
  return iconv.decode(buffer, 'gb18030')
}

const HEADER_NAME = /名称|品名|物资|物品|name/i
/** 单价列优先匹配明确的「单价/价格」，避免「金额」（总额含义）抢先 */
const HEADER_PRICE_STRICT = /单价|价格|price/i
const HEADER_PRICE_LOOSE = /金额|amount/i
const HEADER_QTY = /数量|件数|qty|quantity/i
const PEOPLE_HEADER = /^(姓名|名字|人员|员工|名单|人员名单|员工姓名|name|member|full ?name)s?$/i

interface ColumnMap {
  name: number
  price: number
  qty: number
}

/** 探测表头列位置；不是表头时返回默认列位置（0/1/2） */
function detectColumns(firstRow: unknown[]): ColumnMap {
  const cells = firstRow.map((c) => String(c ?? '').trim())
  const hasText = cells.some((c) => c.length > 0)
  if (!hasText) return { name: 0, price: 1, qty: 2 }
  const name = cells.findIndex((c) => HEADER_NAME.test(c))
  let price = cells.findIndex((c) => HEADER_PRICE_STRICT.test(c))
  if (price === -1) price = cells.findIndex((c) => HEADER_PRICE_LOOSE.test(c))
  if (name === -1 || price === -1) return { name: 0, price: 1, qty: 2 }
  return { name, price, qty: cells.findIndex((c) => HEADER_QTY.test(c)) }
}

/** 数字归一化：全角数字/逗号/句点转半角，再去掉货币符号、千分位与空白 */
function toNumber(cell: unknown): number {
  const s = String(cell ?? '')
    .replace(/[\uFF10-\uFF19\uFF0C\uFF0E\uFF05]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0xfee0)
    )
    .replace(/[¥$€£￥,%\s]/g, '')
  const n = Number(s)
  return Number.isFinite(n) ? n : NaN
}

/** 取开头的整数（全角数字先转半角）：数量列带单位（"10箱"/"5个"）时提取件数 */
function leadingInteger(cell: unknown): number {
  const s = String(cell ?? '')
    .replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .trim()
  const m = /^\d+/.exec(s)
  return m ? Number(m[0]) : NaN
}

/** 把二维行数组解析为物资列表（CSV 与 XLSX 共用） */
export function parseMaterialRows(rows: unknown[][]): ParseMaterialsResult {
  const materials: Material[] = []
  const warnings: string[] = []
  let skipped = 0

  // 跳过首部整行空白（Excel 粘贴 / 导出常见），否则列探测会被空行带偏
  const first = rows.findIndex(
    (row) => Array.isArray(row) && row.some((c) => String(c ?? '').trim() !== '')
  )
  if (first === -1) return { materials, skipped, warnings }

  const cols = detectColumns(rows[first])
  const nameCell = String(rows[first][cols.name] ?? '').trim()
  // 表头行的价格列必为文字（单价/价格），数据行的价格列是数字；
  // 仅凭名称含「物品/物资/name」等词不足以判定表头（如首条物资名「办公用品」）
  const priceIsNumeric = !Number.isNaN(toNumber(rows[first][cols.price]))
  const keywordHeader =
    !priceIsNumeric &&
    (HEADER_NAME.test(nameCell) || HEADER_PRICE_STRICT.test(nameCell) || HEADER_QTY.test(nameCell))
  // 名称非空且价格列不可解析 → 疑似表头
  const ambiguousHeader = nameCell !== '' && !priceIsNumeric
  const startRow = keywordHeader || ambiguousHeader ? first + 1 : first
  // 首行被当表头但没命中任何关键词时无法区分「表头」与「首条数据」，
  // 计入 skipped，保证行数守恒、不静默丢行
  if (startRow !== first && !keywordHeader) skipped++
  // 表头有「数量」却没有「单价/价格」时，列探测会回退到默认位置，
  // 数量列会被当成单价导入 —— 这类静默错值必须显式提醒用户核对
  if (startRow !== first) {
    const headerCells = (rows[first] as unknown[]).map((c) => String(c ?? '').trim())
    const hasPriceHeader = headerCells.some(
      (c) => HEADER_PRICE_STRICT.test(c) || HEADER_PRICE_LOOSE.test(c)
    )
    const hasQtyHeader = headerCells.some((c) => HEADER_QTY.test(c))
    if (!hasPriceHeader && hasQtyHeader) {
      warnings.push('未找到「单价/价格」列，已按默认列顺序解析，请核对单价是否正确')
    }
  }

  let nameClipped = false
  let qtyOverflow = false
  for (let i = startRow; i < rows.length; i++) {
    const row = rows[i]
    const rawName = normalizeName(String(row[cols.name] ?? ''))
    const name = clipText(rawName, MAX_MATERIAL_NAME)
    if (!name) {
      skipped++
      continue
    }
    if (rawName.length > MAX_MATERIAL_NAME && Array.from(rawName).length > MAX_MATERIAL_NAME) {
      nameClipped = true
    }
    // 单价统一四舍五入到两位小数并限制上限：未归一化的超大/超精度数值
    // 会在合计溢出成 Infinity（JSON 落盘变 null，重新打开即丢物资）
    const price = round2(toNumber(row[cols.price]))
    if (!Number.isFinite(price) || price <= 0 || price > MAX_PRICE) {
      skipped++
      continue
    }
    const rawQty = row[cols.qty] === undefined || cols.qty === -1 ? '' : String(row[cols.qty]).trim()
    let quantity = 1
    if (rawQty !== '') {
      let q = Math.floor(toNumber(rawQty))
      // 带单位的数量（"10箱"）toNumber 得 NaN，回退取开头整数，避免静默按 1 件处理
      if (!Number.isFinite(q) || q < 1) q = leadingInteger(rawQty)
      if (Number.isFinite(q) && q > MAX_UNITS) {
        // 单条物资就超过总件数上限，永远无法导入：跳过并明确提示，而不是让整批导入失败
        skipped++
        qtyOverflow = true
        continue
      }
      quantity = Number.isFinite(q) && q >= 1 ? q : 1
    }
    materials.push({ id: `imp-${randomUUID()}`, name, price, quantity })
  }
  if (nameClipped) warnings.push(`部分物资名称超过 ${MAX_MATERIAL_NAME} 字，已截断`)
  if (qtyOverflow) warnings.push(`部分行数量超过上限（${MAX_UNITS} 件），已跳过`)
  return { materials, skipped, warnings }
}

export function parseMaterialsCsv(text: string): ParseMaterialsResult {
  const parsed = Papa.parse<unknown[]>(text.replace(/^\uFEFF/, ''), {
    skipEmptyLines: 'greedy'
  })
  const result = parseMaterialRows(parsed.data)
  // PapaParse 的容错错误（引号不闭合等）不再静默吞掉；
  // 与列探测产生的提示合并，避免互相覆盖导致提示丢失
  const messages = [...new Set(parsed.errors.map((e) => String(e.message ?? '')).filter(Boolean))]
  if (messages.length) result.warnings = [...new Set([...result.warnings, ...messages])]
  return result
}

/** xlsx 是 zip 容器：按魔数识别（防止改扩展名后走错解析器） */
export function isZipBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && [3, 5, 7].includes(buffer[2])
  )
}

/** 旧版 .xls 是 OLE2 复合文档（魔数 D0 CF 11 E0），SheetJS 的 XLSX.read 同样能解析（BIFF） */
export function isOle2Buffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0
  )
}

/** 是否应按 Excel 解析（.xlsx 走 ZIP，.xls 走 OLE2）；否则按文本/CSV 解码 */
export function isExcelBuffer(buffer: Buffer): boolean {
  return isZipBuffer(buffer) || isOle2Buffer(buffer)
}

/**
 * 读取工作簿：用 sheetRows 限制实际解析的行数（防止超大表把主进程内存打满），
 * 原始范围仍可从 !fullref 读到，用于判断工作表是否超限。
 */
function readWorkbook(buffer: Buffer): XLSX.WorkBook {
  return XLSX.read(buffer, { type: 'buffer', sheetRows: MAX_SHEET_ROWS + 1 })
}

/** 工作表是否超过行列上限（含被 sheetRows 截断的情况）；返回原因或 null */
function sheetTooLarge(sheet: XLSX.WorkSheet): 'rows' | 'cols' | null {
  const fullRef = (sheet['!fullref'] as string | undefined) ?? sheet['!ref']
  if (!fullRef) return null
  let full: XLSX.Range
  try {
    full = XLSX.utils.decode_range(fullRef)
  } catch {
    return null
  }
  if (full.e.r - full.s.r + 1 > MAX_SHEET_ROWS) return 'rows'
  if (full.e.c - full.s.c + 1 > MAX_SHEET_COLS) return 'cols'
  // 解析范围比原始范围短 = 被 sheetRows 截断（数据从中间行开始时 sheetRows 不按范围起点计）
  if (sheet['!ref']) {
    try {
      const parsed = XLSX.utils.decode_range(sheet['!ref'])
      if (parsed.e.r < full.e.r) return 'rows'
    } catch {
      // 忽略无法解析的范围
    }
  }
  return null
}

function sheetLimitWarning(sheetName: string, reason: 'rows' | 'cols'): string {
  return reason === 'rows'
    ? `工作表「${sheetName}」行数超过上限（${MAX_SHEET_ROWS} 行），已跳过`
    : `工作表「${sheetName}」列数超过上限（${MAX_SHEET_COLS} 列），已跳过`
}

export function parseMaterialsXlsx(buffer: Buffer): ParseMaterialsResult {
  const wb = readWorkbook(buffer)
  // 第一个 sheet 可能是说明页：取第一个能解析出数据的表
  let fallback: ParseMaterialsResult | null = null
  const skippedWarnings: string[] = []
  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName]
    if (!sheet) continue
    const tooLarge = sheetTooLarge(sheet)
    if (tooLarge) {
      skippedWarnings.push(sheetLimitWarning(sheetName, tooLarge))
      continue
    }
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
    const result = parseMaterialRows(rows)
    if (result.materials.length > 0) {
      if (skippedWarnings.length) {
        result.warnings = [...new Set([...skippedWarnings, ...result.warnings])]
      }
      return result
    }
    if (!fallback) fallback = result
  }
  if (fallback) {
    if (skippedWarnings.length) {
      fallback.warnings = [...new Set([...skippedWarnings, ...fallback.warnings])]
    }
    return fallback
  }
  return { materials: [], skipped: 0, warnings: skippedWarnings }
}

export interface ParsePeopleResult {
  names: string[]
  warnings: string[]
}

/**
 * 人员名单解析：每行一个姓名；兼容 CSV（取第一列）。
 * 自动去除空行、首尾空白与重复姓名；首列表头（姓名/Name 等）自动跳过。
 * 引号未闭合等结构错误会阻止导入，避免把多行合并成一个错误姓名。
 */
export function parsePeople(text: string): ParsePeopleResult {
  const parsed = Papa.parse<unknown[]>(text.replace(/^\uFEFF/, ''), {
    skipEmptyLines: 'greedy'
  })
  const warnings = [
    ...new Set(
      parsed.errors
        .filter((e) => e.type === 'Quotes')
        .map((e) => String(e.message ?? ''))
        .filter(Boolean)
    )
  ]
  if (warnings.length) return { names: [], warnings }
  return {
    names: namesFromFirstColumn(parsed.data.map((row) => String(row?.[0] ?? ''))),
    warnings: []
  }
}

/**
 * 人员名单 XLSX：取第一列。优先选择首格为「姓名/Name」表头的工作表，
 * 其次选择名称含「人员/名单/姓名」的工作表，最后才回落到第一个有数据的表——
 * 避免把说明页（封面）里的文字误当成人员导入。
 */
export function parsePeopleXlsx(buffer: Buffer): ParsePeopleResult {
  const wb = readWorkbook(buffer)
  const warnings: string[] = []
  let headerMatch: string[] | null = null
  let nameMatch: string[] | null = null
  let firstNonEmpty: string[] | null = null
  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName]
    if (!sheet) continue
    const tooLarge = sheetTooLarge(sheet)
    if (tooLarge) {
      warnings.push(sheetLimitWarning(sheetName, tooLarge))
      continue
    }
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
    const cells = rows.map((row) => String(row?.[0] ?? ''))
    const firstCell = cells.find((c) => c.trim() !== '')
    const names = namesFromFirstColumn(cells)
    if (!names.length) continue
    if (firstCell && PEOPLE_HEADER.test(firstCell.trim())) {
      headerMatch = names
      break
    }
    if (/人员|名单|姓名|people|name/i.test(sheetName)) {
      if (!nameMatch) nameMatch = names
    } else if (!firstNonEmpty) {
      firstNonEmpty = names
    }
  }
  const chosen = headerMatch ?? nameMatch ?? firstNonEmpty
  return { names: chosen ?? [], warnings }
}

function namesFromFirstColumn(cells: string[]): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  let headerChecked = false
  for (const raw of cells) {
    const name = clipText(normalizeName(raw), MAX_PERSON_NAME)
    if (!name) continue
    // 对首个非空单元格判定表头（XLSX 可能有前导空行，不能只看下标 0）
    if (!headerChecked) {
      headerChecked = true
      if (PEOPLE_HEADER.test(name)) continue
    }
    if (seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  return names
}
