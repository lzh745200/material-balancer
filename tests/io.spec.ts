import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as XLSX from 'xlsx'
import * as iconv from 'iconv-lite'
import {
  decodeBuffer,
  isExcelBuffer,
  isOle2Buffer,
  isZipBuffer,
  parseMaterialRows,
  parseMaterialsCsv,
  parseMaterialsXlsx,
  parsePeople,
  parsePeopleXlsx
} from '../src/main/services/parse'
import { validateProject, validateProjectDetailed } from '../src/shared/validate'
import { MAX_UNITS } from '../src/shared/types'
import { buildTemplateWorkbook } from '../src/main/services/template'
import { atomicWriteFileSync } from '../src/main/services/atomic'
import { buildPersonRows } from '../src/renderer/src/print/rows'
import { buildPrintHtml, planPrint } from '../src/renderer/src/print/buildPrintHtml'
import { buildDetailCsv } from '../src/renderer/src/utils/csvExport'
import { buildXlsxWorkbook } from '../src/renderer/src/utils/xlsxExport'

describe('decodeBuffer 编码识别', () => {
  it('识别 UTF-8 BOM', () => {
    expect(decodeBuffer(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('笔记本', 'utf-8')]))).toBe('笔记本')
  })
  it('GBK 内容自动转码（Excel 中文版默认导出编码）', () => {
    const gbk = iconv.encode('物资名称,单价\n钢笔,3.5', 'gb18030')
    expect(decodeBuffer(gbk)).toBe('物资名称,单价\n钢笔,3.5')
  })
})

describe('parseMaterialsCsv', () => {
  it('带表头的 CSV：名称,单价,数量', () => {
    const { materials, skipped } = parseMaterialsCsv('名称,单价,数量\n笔记本,5.5,2\n钢笔,3')
    expect(skipped).toBe(0)
    expect(materials).toHaveLength(2)
    expect(materials[0]).toMatchObject({ name: '笔记本', price: 5.5, quantity: 2 })
    expect(materials[1]).toMatchObject({ name: '钢笔', price: 3, quantity: 1 })
  })

  it('无表头 CSV、名称含逗号引号、金额带货币符号', () => {
    const { materials } = parseMaterialsCsv('"笔记本，A4",¥5,1\n钢笔,3,')
    expect(materials[0]).toMatchObject({ name: '笔记本，A4', price: 5, quantity: 1 })
    expect(materials[1]).toMatchObject({ name: '钢笔', price: 3, quantity: 1 })
  })

  it('跳过无效行（空名称 / 价格非正数）并计数', () => {
    const { materials, skipped } = parseMaterialsCsv('名称,单价,数量\n,5,1\n好本子,0,1\n好笔子,abc,1\n valid,2,2')
    expect(materials).toHaveLength(1)
    expect(materials[0]).toMatchObject({ name: 'valid', price: 2, quantity: 2 })
    expect(skipped).toBe(3)
  })

  it('数量非法时回退为 1', () => {
    const { materials } = parseMaterialsCsv('名称,单价,数量\n本子,2,0\n笔,3,x')
    expect(materials.map((m) => m.quantity)).toEqual([1, 1])
  })

  it('全角数字与全角逗号也能解析（中文输入法常见）', () => {
    const { materials, skipped } = parseMaterialsCsv('名称,单价,数量\n笔记本，Ａ４,１２.５,２')
    expect(skipped).toBe(0)
    expect(materials[0]).toMatchObject({ name: '笔记本，Ａ４', price: 12.5, quantity: 2 })
  })

  it('单价列优先于金额列（金额是总额含义）', () => {
    const { materials } = parseMaterialsCsv('名称,金额,单价\n本子,100,5')
    expect(materials[0].price).toBe(5)
  })

  it('无关键词表头时首行计入 skipped，不静默丢弃', () => {
    // 首行名称非空但价格不可解析，且无任何表头关键词 → 疑似表头，计入 skipped
    const { materials, skipped } = parseMaterialsCsv('好本子,,1\n好笔子,3,1')
    expect(materials).toHaveLength(1)
    expect(materials[0]).toMatchObject({ name: '好笔子', price: 3 })
    expect(skipped).toBe(1)
  })

  it('无表头文件首行物资名含"物品/物资"等词但价格为数字时不被误当表头（回归：办公用品被丢行）', () => {
    const { materials, skipped } = parseMaterialsCsv('办公用品,5,10\n签字笔,3,20')
    expect(skipped).toBe(0)
    expect(materials).toHaveLength(2)
    expect(materials[0]).toMatchObject({ name: '办公用品', price: 5, quantity: 10 })
  })

  it('数量列带单位时提取前导整数（回归："10箱"被静默当作 1 件）', () => {
    const { materials } = parseMaterialsCsv('名称,单价,数量\n矿泉水,2,10箱\n签字笔,3,5个\n本子,4,abc')
    expect(materials.map((m) => m.quantity)).toEqual([10, 5, 1])
  })

  it('表头只有数量没有单价列时给出警告（回归：数量列被当成单价静默导入）', () => {
    const { warnings } = parseMaterialsCsv('名称,数量\n本子,10')
    expect(warnings.join('|')).toContain('未找到「单价/价格」列')
  })

  it('正常表头不产生列探测警告', () => {
    const { warnings } = parseMaterialsCsv('名称,单价,数量\n本子,5,10')
    expect(warnings).toEqual([])
  })

  it('解析器错误与列探测警告同时保留，不互相覆盖', () => {
    // 引号未闭合（解析器错误）+ 表头缺单价列（列探测警告）
    const { warnings } = parseMaterialsCsv('名称,数量\n"未闭合,10')
    expect(warnings.length).toBeGreaterThanOrEqual(2)
    expect(warnings.join('|')).toContain('未找到「单价/价格」列')
  })
})

describe('parseMaterialsXlsx', () => {
  it('解析 Excel 第一张表', () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['物资名称', '单价', '数量'],
      ['笔记本', 5, 2],
      ['钢笔', 3.5, 1]
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const { materials } = parseMaterialsXlsx(buffer)
    expect(materials).toHaveLength(2)
    expect(materials[0]).toMatchObject({ name: '笔记本', price: 5, quantity: 2 })
  })

  it('首部整行空白不破坏列探测', () => {
    const rows = [['', '', ''], ['名称', '单价', '数量'], ['笔记本', 5, 2]]
    const { materials, skipped } = parseMaterialRows(rows)
    expect(skipped).toBe(0)
    expect(materials[0]).toMatchObject({ name: '笔记本', price: 5 })
  })

  it('第一个 sheet 无数据时自动尝试后续 sheet', () => {
    const cover = XLSX.utils.aoa_to_sheet([['说明'], ['这是一个封面页']])
    const data = XLSX.utils.aoa_to_sheet([
      ['物资名称', '单价'],
      ['笔记本', 5]
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, cover, '封面')
    XLSX.utils.book_append_sheet(wb, data, '数据')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const { materials } = parseMaterialsXlsx(buffer)
    expect(materials).toHaveLength(1)
    expect(materials[0]).toMatchObject({ name: '笔记本', price: 5 })
  })

  it('isZipBuffer 识别 xlsx 魔数（PK）', () => {
    expect(isZipBuffer(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]))).toBe(true)
    expect(isZipBuffer(Buffer.from('名称,单价', 'utf-8'))).toBe(false)
  })

  it('isExcelBuffer 同时识别 .xlsx(ZIP) 与 .xls(OLE2)（回归：.xls 被当 CSV 解析成乱码）', () => {
    const ole2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1])
    expect(isOle2Buffer(ole2)).toBe(true)
    expect(isExcelBuffer(ole2)).toBe(true)
    expect(isExcelBuffer(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true)
    expect(isExcelBuffer(Buffer.from('名称,单价', 'utf-8'))).toBe(false)
  })

  it('人员名单 xlsx：取第一列并跳过表头', () => {
    const ws = XLSX.utils.aoa_to_sheet([['姓名'], ['张三'], ['李四']])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, '人员名单')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    expect(parsePeopleXlsx(buffer).names).toEqual(['张三', '李四'])
  })

  it('人员名单 xlsx：前导空行后的"姓名"表头仍被跳过（回归：表头变成幽灵人员）', () => {
    const ws = XLSX.utils.aoa_to_sheet([[''], ['姓名'], ['张三'], ['李四']])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, '人员名单')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    expect(parsePeopleXlsx(buffer).names).toEqual(['张三', '李四'])
  })

  it('导入模板包含物资表与人员名单两个 sheet', () => {
    const wb = XLSX.read(buildTemplateWorkbook(), { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['物资表', '人员名单'])
  })
})

describe('parsePeople', () => {
  it('每行一个姓名，去空行与重复', () => {
    expect(parsePeople('张三\n李四\n\n  王五  \n张三\n').names).toEqual(['张三', '李四', '王五'])
  })
  it('兼容 CSV 取第一列', () => {
    expect(parsePeople('张三,男\n李四,女').names).toEqual(['张三', '李四'])
  })
  it('首列表头（姓名/Name）被跳过而不是导入为人员', () => {
    expect(parsePeople('姓名\n张三\n李四').names).toEqual(['张三', '李四'])
    expect(parsePeople('Name\nAlice\nBob').names).toEqual(['Alice', 'Bob'])
  })
  it('引号未闭合时阻止导入并报告格式问题，不把多行合并成一人', () => {
    const result = parsePeople('"张三\n李四')
    expect(result.names).toEqual([])
    expect(result.warnings.length).toBeGreaterThan(0)
  })
})

describe('atomicWriteFileSync 原子写', () => {
  it('覆盖已有文件后内容完整，二进制字节不损坏，且不遗留临时文件', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-atomic-'))
    try {
      const textFile = path.join(dir, 'project.mproj')
      atomicWriteFileSync(textFile, '旧内容')
      atomicWriteFileSync(textFile, '新内容')
      expect(fs.readFileSync(textFile, 'utf-8')).toBe('新内容')

      const binFile = path.join(dir, 'out.bin')
      const bytes = Uint8Array.from([0, 1, 2, 255])
      atomicWriteFileSync(binFile, bytes)
      expect([...fs.readFileSync(binFile)]).toEqual([...bytes])
      expect(fs.readdirSync(dir).some((f) => f.endsWith('.tmp'))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('validateProject 项目校验', () => {
  it('接受合法项目并保留有效字段', () => {
    const project = validateProject({
      version: 1,
      title: '测试',
      remark: '',
      currency: '¥',
      materials: [{ id: 'm1', name: '本子', price: 5, quantity: 2 }],
      people: [{ id: 'p1', name: '张三' }],
      schemes: [],
      activeSchemeId: null
    })
    expect(project).not.toBeNull()
    expect(project!.materials).toHaveLength(1)
  })

  it('assignment 为 null 的方案被剔除而不是崩溃（回归：typeof null === "object"）', () => {
    const project = validateProject({
      materials: [{ id: 'm1', name: '本子', price: 5, quantity: 1 }],
      people: [{ id: 'p1', name: '张三' }],
      schemes: [
        { id: 's1', name: '坏方案', createdAt: '', strategy: 'greedy', assignment: null },
        { id: 's2', name: '好方案', createdAt: '', strategy: 'greedy', assignment: { 'm1#1': 'p1' } }
      ],
      activeSchemeId: 's1'
    })
    expect(project).not.toBeNull()
    expect(project!.schemes.map((s) => s.id)).toEqual(['s2'])
    // 悬空的 activeSchemeId 回退为 null
    expect(project!.activeSchemeId).toBeNull()
  })

  it('非法物资（负价 / 缺名）与幽灵 assignment 指向被剔除', () => {
    const project = validateProject({
      materials: [
        { id: 'm1', name: '正常', price: 5, quantity: 2.9 },
        { id: 'm2', name: '', price: 3, quantity: 1 },
        { id: 'm3', name: '负价', price: -1, quantity: 1 }
      ],
      people: [{ id: 'p1', name: '张三' }],
      schemes: [
        { id: 's1', name: '方案', createdAt: '', strategy: 'greedy', assignment: { 'm1#1': 'p1', 'm1#2': 'ghost', 'm9#1': 'p1' } }
      ],
      activeSchemeId: null
    })
    expect(project!.materials.map((m) => m.id)).toEqual(['m1'])
    expect(project!.materials[0].quantity).toBe(2) // 2.9 向下取整
    expect(project!.schemes[0].assignment).toEqual({ 'm1#1': 'p1' })
  })

  it('根本不是对象时返回 null', () => {
    expect(validateProject(null)).toBeNull()
    expect(validateProject('str')).toBeNull()
    expect(validateProject({})).toBeNull()
    expect(validateProject({ materials: [], people: 'x' })).toBeNull()
  })

  it('超大 quantity 被钳制到 MAX_UNITS，校验不耗尽内存（回归：畸形文件 OOM 崩溃）', () => {
    const start = Date.now()
    const project = validateProject({
      materials: [{ id: 'm1', name: '巨量', price: 1, quantity: 1e9 }],
      people: [{ id: 'p1', name: '张三' }],
      schemes: [{ id: 's1', name: '方案', createdAt: '', strategy: 'greedy', assignment: { 'm1#1': 'p1' } }],
      activeSchemeId: 's1'
    })
    expect(Date.now() - start).toBeLessThan(2000)
    expect(project!.materials[0].quantity).toBe(MAX_UNITS)
    // 钳制后 m1#1 仍是合法件，assignment 保留
    expect(project!.schemes[0].assignment).toEqual({ 'm1#1': 'p1' })
  })

  it('多项物资累加超过总件数上限时拒绝整个项目（回归：载入后静默截断、无法生成方案）', () => {
    const project = validateProject({
      materials: [
        { id: 'm1', name: '甲', price: 1, quantity: 4000 },
        { id: 'm2', name: '乙', price: 1, quantity: 4000 }
      ],
      people: [{ id: 'p1', name: '张三' }],
      schemes: [],
      activeSchemeId: null
    })
    expect(project).toBeNull()
    // 刚好等于上限仍可通过
    expect(
      validateProject({
        materials: [
          { id: 'm1', name: '甲', price: 1, quantity: 2500 },
          { id: 'm2', name: '乙', price: 1, quantity: 2500 }
        ],
        people: [{ id: 'p1', name: '张三' }],
        schemes: [],
        activeSchemeId: null
      })
    ).not.toBeNull()
  })

  it('validateProjectDetailed 给出可展示的失败原因', () => {
    expect(validateProjectDetailed(null)).toEqual({
      ok: false,
      reason: '文件内容不是有效的项目对象'
    })
    expect(validateProjectDetailed({ materials: [] })).toEqual({
      ok: false,
      reason: '项目文件缺少物资清单或人员名单'
    })
    // 单项 quantity 会被钳制到 MAX_UNITS，因此必须多项累加才会超限
    const overLimit = validateProjectDetailed({
      materials: [
        { id: 'm1', name: '甲', price: 1, quantity: 3000 },
        { id: 'm2', name: '乙', price: 1, quantity: 3000 }
      ],
      people: [],
      schemes: []
    })
    expect(overLimit.ok).toBe(false)
    expect(overLimit.ok === false && overLimit.reason).toContain('物资总件数')
  })

  it('人员和方案超过应用上限时拒绝整个项目，而不是静默截断数据', () => {
    const validBase = {
      materials: [],
      activeSchemeId: null
    }
    expect(
      validateProject({
        ...validBase,
        people: Array.from({ length: 201 }, (_, i) => ({ id: `p${i}`, name: `人员${i}` })),
        schemes: []
      })
    ).toBeNull()
    expect(
      validateProject({
        ...validBase,
        people: [],
        schemes: Array.from({ length: 31 }, (_, i) => ({
          id: `s${i}`,
          name: `方案${i}`,
          createdAt: '',
          strategy: 'greedy',
          assignment: {}
        }))
      })
    ).toBeNull()
  })

  it('重复的方案 id 被去重，避免当前方案与历史操作指向多条记录', () => {
    const project = validateProject({
      materials: [{ id: 'm1', name: '本子', price: 5, quantity: 1 }],
      people: [{ id: 'p1', name: '张三' }],
      schemes: [
        { id: 's1', name: '首个方案', createdAt: '', strategy: 'greedy', assignment: { 'm1#1': 'p1' } },
        { id: 's1', name: '重复方案', createdAt: '', strategy: 'greedy', assignment: {} }
      ],
      activeSchemeId: 's1'
    })
    expect(project!.schemes).toHaveLength(1)
    expect(project!.schemes[0].name).toBe('首个方案')
  })

  it('重复的物资 / 人员 id 被去重（保留首个有效者）', () => {
    const project = validateProject({
      materials: [
        { id: 'm1', name: '本子', price: 5, quantity: 1 },
        { id: 'm1', name: '重复本子', price: 9, quantity: 1 }
      ],
      people: [
        { id: 'p1', name: '张三' },
        { id: 'p1', name: '冒名张三' }
      ],
      schemes: [],
      activeSchemeId: null
    })
    expect(project!.materials).toHaveLength(1)
    expect(project!.materials[0].name).toBe('本子')
    expect(project!.people).toHaveLength(1)
    expect(project!.people[0].name).toBe('张三')
  })
})

describe('buildPersonRows / buildPrintHtml / buildDetailCsv（A4 横向发放表）', () => {
  const rows = buildPersonRows(
    [
      { id: 'p1', name: '张三' },
      { id: 'p2', name: '李<四>' }
    ],
    [
      { unitId: 'm1#1', materialId: 'm1', name: '笔记本', price: 5 },
      { unitId: 'm1#2', materialId: 'm1', name: '笔记本', price: 5 },
      { unitId: 'm2#1', materialId: 'm2', name: '钢笔', price: 3 },
      { unitId: 'm3#1', materialId: 'm3', name: '橡皮', price: 1 }
    ],
    { 'm1#1': 'p1', 'm1#2': 'p1', 'm2#1': 'p2', 'm3#1': 'p2' }
  )
  const baseInput = {
    title: '物资分配领取表',
    issuer: '某某单位工会',
    remark: '',
    currency: '¥',
    rows,
    generatedAt: '2026-12-17 21:40'
  }

  it('同一人的同种物资合并数量，金额与合计正确', () => {
    expect(rows[0].items).toEqual([{ name: '笔记本', price: 5, quantity: 2, subtotal: 10 }])
    expect(rows[0].total).toBe(10)
    expect(rows[1].items).toEqual([
      { name: '钢笔', price: 3, quantity: 1, subtotal: 3 },
      { name: '橡皮', price: 1, quantity: 1, subtotal: 1 }
    ])
    expect(rows[1].total).toBe(4)
  })

  it('每项物资必须有有效单价：非法单价抛出具名错误而不是导出缺单价的表格', () => {
    expect(() =>
      buildPersonRows(
        [{ id: 'p1', name: '张三' }],
        [{ unitId: 'm1#1', materialId: 'm1', name: '问题物资', price: 0 }],
        { 'm1#1': 'p1' }
      )
    ).toThrow(/缺少有效单价/)
    expect(() =>
      buildPersonRows(
        [{ id: 'p1', name: '张三' }],
        [{ unitId: 'm1#1', materialId: 'm1', name: '问题物资', price: Number.NaN }],
        { 'm1#1': 'p1' }
      )
    ).toThrow(/缺少有效单价/)
  })

  it('打印 HTML：A4 横向、页面设置、边框、两级表头与重复表头规则', () => {
    const html = buildPrintHtml(baseInput)
    // 页面设置：A4 横向 + 页边距；保留字体注入与页码覆盖标记
    expect(html).toContain('@page { size: A4 landscape; margin: 10mm 12mm; }')
    expect(html).toContain('<!--FONT_INJECT-->')
    expect(html).toContain('<!--PDF_PAGE_OVERRIDE-->')
    // 标题 + 制表单位居左、制表时间居右
    expect(html).toContain('<h1>物资分配领取表</h1>')
    expect(html).toContain('<div class="meta">')
    expect(html).toContain('<span class="issuer">制表单位：某某单位工会</span>')
    expect(html).toContain('<span class="time">制表时间：2026-12-17 21:40</span>')
    expect(html.indexOf('制表单位：')).toBeLessThan(html.indexOf('制表时间：'))
    // 左侧固定列：序号 / 姓名（纵向合并两行表头）
    expect(html).toContain('<th rowspan="2">序号</th><th rowspan="2">姓名</th>')
    // 右侧两级表头：分组 + 子列，字段层级清晰
    expect(html).toContain('<th colspan="5" class="th-group">物资及单价 / 合计</th>')
    expect(html).toContain('<th colspan="2" class="th-group">签领及备注</th>')
    expect(html).toContain(
      '<th>物资名称</th><th>单价</th><th>数量</th><th>金额<span class="sub">单价 × 数量</span></th><th>合计<span class="sub">每人</span></th><th>签领</th><th>备注</th>'
    )
    // 表头顺序：序号 → 姓名 → 物资分组 → 签领分组
    expect(html.indexOf('序号')).toBeLessThan(html.indexOf('物资及单价 / 合计'))
    expect(html.indexOf('物资及单价 / 合计')).toBeLessThan(html.indexOf('签领及备注'))
    // 九列宽度固定，合计 100%
    expect(html).toContain('col.col-idx { width: 4%; }')
    expect(html).toContain('col.col-item { width: 24%; }')
    expect(html).toContain('col.col-total { width: 11%; }')
    // 全边框 + 列宽固定 + 表头每页重复 + 人员块不跨页
    expect(html).toContain('border-collapse: collapse')
    expect(html).toContain('border: 1px solid #222')
    expect(html).toContain('table-layout: fixed')
    expect(html).toContain('thead { display: table-header-group; }')
    expect(html).toContain('tbody.person-block { break-inside: avoid; page-break-inside: avoid; }')
    // 金额两位小数、数量独立成列、每人合计、总计行
    expect(html).toContain('¥5.00')
    expect(html).toContain('¥10.00')
    expect(html).toContain('<td class="c">2</td>')
    expect(html).toContain('<td class="total-cell" rowspan="1">¥10.00</td>')
    expect(html).toContain('合计（2 人 / 4 件）')
    expect(html).toContain('¥14.00')
    // HTML 转义
    expect(html).not.toContain('李<四>')
    expect(html).toContain('李&lt;四&gt;')
  })

  it('打印 HTML：密度自适应，内容少用 normal，临界内容压到 ultra 单页，超量改 dense 多页', () => {
    const small = buildPrintHtml(baseInput)
    expect(small).toMatch(
      /<body class="d-normal" data-density="normal" data-single-page="true" data-density-mode="single" data-font-pt="8\.6">/
    )

    const mkUnits = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        unitId: `m${i + 1}#1`,
        materialId: `m${i + 1}`,
        name: `物${i + 1}`,
        price: 1
      }))
    const onePerson = (units: ReturnType<typeof mkUnits>) =>
      buildPersonRows([{ id: 'p1', name: '张三' }], units, {
        ...Object.fromEntries(units.map((u) => [u.unitId, 'p1']))
      })

    // 40 行：normal/compact/dense 都放不下一页，但压到 ultra 可完整放进一页
    const fit40 = buildPrintHtml({ ...baseInput, rows: onePerson(mkUnits(40)) })
    expect(fit40).toMatch(/<body class="d-ultra" data-density="ultra" data-single-page="true"/)
    // 80 行：四档都放不进一页 → 多页输出使用可读的 dense，而不是 ultra 超小字号
    const many80 = buildPrintHtml({ ...baseInput, rows: onePerson(mkUnits(80)) })
    expect(many80).toMatch(/<body class="d-dense" data-density="dense" data-single-page="false"/)
  })

  it('优先可读模式：字号不低于约 7.5pt，放不下时用 compact 走多页', () => {
    const mkUnits = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        unitId: `m${i + 1}#1`,
        materialId: `m${i + 1}`,
        name: `物${i + 1}`,
        price: 1
      }))
    const onePerson = (units: ReturnType<typeof mkUnits>) =>
      buildPersonRows([{ id: 'p1', name: '张三' }], units, {
        ...Object.fromEntries(units.map((u) => [u.unitId, 'p1']))
      })

    // 少量数据：正常单页，字号 8.6pt
    const small = planPrint(rows, '¥', false, 'readable')
    expect(small.density).toBe('normal')
    expect(small.fontPt).toBeGreaterThanOrEqual(7.5)
    expect(small.singlePage).toBe(true)

    // 40 行：优先单页会压到 ultra（6.4pt），优先可读绝不使用低于 7.5pt 的档位
    const rows40 = onePerson(mkUnits(40))
    const single40 = planPrint(rows40, '¥', false, 'single')
    expect(single40.density).toBe('ultra')
    expect(single40.fontPt).toBeLessThan(7.5)
    const readable40 = planPrint(rows40, '¥', false, 'readable')
    expect(readable40.fontPt).toBeGreaterThanOrEqual(7.5)
    expect(['normal', 'compact']).toContain(readable40.density)
    expect(readable40.singlePage).toBe(false)
    expect(readable40.estimatedPages).toBeGreaterThanOrEqual(2)

    // HTML 同样遵守优先可读：使用 compact 多页，不出现 ultra
    const html = buildPrintHtml({ ...baseInput, rows: rows40, densityMode: 'readable' })
    expect(html).toMatch(/<body class="d-compact" data-density="compact" data-single-page="false" data-density-mode="readable"/)
    expect(html).not.toContain('data-density="ultra"')
  })

  it('planPrint：少量数据单页；临界量压到 ultra 单页；超大量判定多页并给出估算页数', () => {
    const small = planPrint(rows, '¥', false)
    expect(small.density).toBe('normal')
    expect(small.singlePage).toBe(true)
    expect(small.estimatedPages).toBe(1)
    expect(small.bodyRows).toBe(3)

    const units40 = Array.from({ length: 40 }, (_, i) => ({
      unitId: `m${i + 1}#1`,
      materialId: `m${i + 1}`,
      name: `物${i + 1}`,
      price: 1
    }))
    const fit40 = planPrint(
      buildPersonRows([{ id: 'p1', name: '张三' }], units40, {
        ...Object.fromEntries(units40.map((u) => [u.unitId, 'p1']))
      }),
      '¥',
      false
    )
    expect(fit40.density).toBe('ultra')
    expect(fit40.singlePage).toBe(true)

    const units = Array.from({ length: 300 }, (_, i) => ({
      unitId: `m${i + 1}#1`,
      materialId: `m${i + 1}`,
      name: `物资${i + 1}`,
      price: 1
    }))
    const huge = planPrint(
      buildPersonRows([{ id: 'p1', name: '张三' }], units, {
        ...Object.fromEntries(units.map((u) => [u.unitId, 'p1']))
      }),
      '¥',
      true
    )
    expect(huge.density).toBe('dense')
    expect(huge.singlePage).toBe(false)
    expect(huge.estimatedPages).toBeGreaterThan(1)
    // 估算高度必须超过可用高度（否则不应判定多页）
    expect(huge.estimatedBodyMm).toBeGreaterThan(huge.availableBodyMm)
  })

  it('同一人多种物资时姓名纵向合并、只出现一次（杜绝姓名重复）', () => {
    const html = buildPrintHtml(baseInput)
    // 李四（转义后）有 2 项物资：姓名单元格 rowspan=2，且姓名文本只出现一次
    const name = '李&lt;四&gt;'
    expect((html.match(new RegExp(name, 'g')) ?? []).length).toBe(1)
    expect(html).toContain(`<td class="c name-cell" rowspan="2">${name}</td>`)
    // 张三只有 1 项物资：rowspan=1，同样只出现一次
    expect((html.match(/>张三</g) ?? []).length).toBe(1)
    expect(html).toContain('<td class="c name-cell" rowspan="1">张三</td>')
    // 第二行不再出现序号/姓名/合计/签领/备注等纵向合并单元格
    const liRow2 = html.split('<tbody class="person-block">')[2].split('</tr>')[1]
    expect(liRow2).not.toContain('name-cell')
    expect(liRow2).not.toContain('idx-cell')
    expect(liRow2).not.toContain('total-cell')
    expect(liRow2).not.toContain('class="sign"')
    // 序号列按人员顺序递增
    expect(html).toContain('<td class="idx-cell" rowspan="1">1</td>')
    expect(html).toContain('<td class="idx-cell" rowspan="2">2</td>')
  })

  it('打印 HTML：自定义币种/标题/备注/制表单位全部转义；制表单位留空输出手写横线', () => {
    const html = buildPrintHtml({
      ...baseInput,
      title: '<b>T</b>',
      issuer: '',
      remark: '备注<script>',
      currency: '<b>'
    })
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;b&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('<span class="blank-line"></span>')
    expect(html).toContain('备注：备注&lt;script&gt;')
  })

  it('无分配物资人员打印为占位行；签名脚注不被分页拆断', () => {
    const empty = buildPersonRows(
      [
        { id: 'p1', name: '张三' },
        { id: 'p2', name: '李四' }
      ],
      [{ unitId: 'm1#1', materialId: 'm1', name: '笔记本', price: 5 }],
      { 'm1#1': 'p1' }
    )
    expect(empty[1].items).toHaveLength(0)
    const html = buildPrintHtml({ ...baseInput, rows: empty })
    expect(html).toContain('（无分配物资）')
    expect(html).toContain('.foot')
    expect(html).toContain('break-inside: avoid')
    expect(html).toContain('合计（2 人 / 1 件）')
    // 无物资人员：合计列如实显示 0，不留空
    expect(html).toContain('<td class="total-cell">¥0.00</td>')
  })

  it('小块人员整块不跨页；超过 14 行的大块自动分块并标注（续），每块姓名仍只出现一次', () => {
    const small = buildPrintHtml({
      ...baseInput,
      rows: buildPersonRows(
        [{ id: 'p1', name: '张三' }],
        [{ unitId: 'm1#1', materialId: 'm1', name: '本子', price: 5 }],
        { 'm1#1': 'p1' }
      )
    })
    expect(small).toContain('<tbody class="person-block">')
    expect(small).toContain('rowspan="1"')

    const units = Array.from({ length: 15 }, (_, i) => ({
      unitId: `m${i + 1}#1`,
      materialId: `m${i + 1}`,
      name: `物${i + 1}`,
      price: 1
    }))
    const assignment = Object.fromEntries(units.map((u) => [u.unitId, 'p1']))
    const large = buildPrintHtml({
      ...baseInput,
      rows: buildPersonRows([{ id: 'p1', name: '张三' }], units, assignment)
    })
    // 15 行拆成 14 + 1 两块，块内 rowspan 不跨页，第二块姓名标注（续）
    expect((large.match(/<tbody class="person-block">/g) ?? []).length).toBe(2)
    expect(large).toContain('<td class="c name-cell" rowspan="14">张三</td>')
    expect(large).toContain('<td class="c name-cell" rowspan="1">张三（续）</td>')
    // 续块不重复个人合计（避免同一金额出现两次造成误读）
    expect(large).toContain('<td class="total-cell" rowspan="1">—</td>')
    expect((large.match(/张三/g) ?? []).length).toBe(2)
  })

  it('长物资名称导致行高变大时按估算高度提前分块，避免 rowspan 块超过一页被截断', () => {
    const longName = '超长物资名称'.repeat(34).slice(0, 200)
    const units = Array.from({ length: 10 }, (_, i) => ({
      unitId: `m${i + 1}#1`,
      materialId: `m${i + 1}`,
      name: `${longName}${i + 1}`.slice(0, 200),
      price: 10
    }))
    const assignment = Object.fromEntries(units.map((u) => [u.unitId, 'p1']))
    const html = buildPrintHtml({
      ...baseInput,
      rows: buildPersonRows([{ id: 'p1', name: '张三' }], units, assignment)
    })
    // 10 行未超过 14 行上限，但 200 字长名称让每行约 9 行高，单页装不下必须按高度拆块
    const blocks = html.split('<tbody class="person-block">').length - 1
    expect(blocks).toBeGreaterThan(1)
    // 每个块的 rowspan 行数都小于 10，块内不跨页
    const spans = [...html.matchAll(/<td class="c name-cell" rowspan="(\d+)">/g)].map((m) => Number(m[1]))
    expect(spans.reduce((a, b) => a + b, 0)).toBe(10)
    expect(Math.max(...spans)).toBeLessThan(10)
    expect((html.match(/<td class="total-cell" rowspan="\d+">—<\/td>/g) ?? []).length).toBe(blocks - 1)
  })

  it('CSV 明细：九列表头与发放表一致，序号/姓名/合计只写在首行，含合计行', () => {
    const csv = buildDetailCsv(rows)
    const lines = csv.trim().split('\r\n')
    expect(lines[0]).toBe('序号,姓名,物资名称,单价,数量,金额,合计,签领,备注')
    expect(lines[1]).toBe('1,张三,笔记本,5,2,10,10,,')
    expect(lines[2]).toBe('2,李<四>,钢笔,3,1,3,4,,')
    expect(lines[3]).toBe(',,橡皮,1,1,1,,,')
    expect(lines[lines.length - 1]).toBe('合计（2 人 / 4 件）,,,,,,14,,')
    expect(csv.includes('"张三"')).toBe(false)
  })

  it('CSV 公式注入被转义（含前导空白的 = 开头名称按文本处理）', () => {
    const risky = buildPersonRows(
      [{ id: 'p1', name: '张三' }],
      [{ unitId: 'm1#1', materialId: 'm1', name: '  =HYPERLINK("http://x","点我")', price: 1 }],
      { 'm1#1': 'p1' }
    )
    const csv = buildDetailCsv(risky)
    expect(csv).toContain(`'  =HYPERLINK`)
  })

  it('CSV 含逗号/引号的姓名与物资名正确加引号', () => {
    const tricky = buildPersonRows(
      [{ id: 'p1', name: '张,三' }],
      [{ unitId: 'm1#1', materialId: 'm1', name: '笔记本"A4"', price: 1 }],
      { 'm1#1': 'p1' }
    )
    const csv = buildDetailCsv(tricky)
    expect(csv).toContain('1,"张,三","笔记本""A4""",1,1,1,1,,')
  })

  it('XLSX 合计金额按两位小数归一，避免浮点尾差', () => {
    const decimalRows = buildPersonRows(
      [
        { id: 'p1', name: '张三' },
        { id: 'p2', name: '李四' }
      ],
      [
        { unitId: 'm1#1', materialId: 'm1', name: 'A', price: 0.1 },
        { unitId: 'm2#1', materialId: 'm2', name: 'B', price: 0.2 }
      ],
      { 'm1#1': 'p1', 'm2#1': 'p2' }
    )
    const wb = XLSX.read(buildXlsxWorkbook(decimalRows, 'T', '¥'), { type: 'buffer' })
    const summary = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['按人汇总'], { header: 1 })
    expect(summary[3]).toEqual(['', '合计', 2, 0.3])
  })

  it('XLSX 导出：分配明细九列、姓名等纵向合并，按人汇总数值正确', () => {
    const xlsxRows = buildPersonRows(
      [
        { id: 'p1', name: '张三' },
        { id: 'p2', name: '李四' }
      ],
      [
        { unitId: 'm1#1', materialId: 'm1', name: '笔记本', price: 5 },
        { unitId: 'm1#2', materialId: 'm1', name: '笔记本', price: 5 },
        { unitId: 'm2#1', materialId: 'm2', name: '钢笔', price: 3 }
      ],
      { 'm1#1': 'p1', 'm1#2': 'p1', 'm2#1': 'p2' }
    )
    const wb = XLSX.read(buildXlsxWorkbook(xlsxRows, 'T', '¥'), { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['分配明细', '按人汇总'])
    const detail = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['分配明细'], { header: 1 })
    expect(detail[0]).toEqual(['序号', '姓名', '物资名称', '单价', '数量', '金额', '合计', '签领', '备注'])
    expect(detail[1]).toEqual([1, '张三', '笔记本', 5, 2, 10, 10, '', ''])
    expect(detail[2]).toEqual([2, '李四', '钢笔', 3, 1, 3, 3, '', ''])
    expect(detail[3]).toEqual(['合计（2 人 / 3 件）', '', '', '', '', '', 13, '', ''])
    expect(wb.Sheets['分配明细']['!merges'] ?? []).toHaveLength(0)

    // 同一人 2 项物资时序号/姓名/合计/签领/备注纵向合并
    const twoItems = buildPersonRows(
      [{ id: 'p1', name: '张三' }],
      [
        { unitId: 'm1#1', materialId: 'm1', name: '笔记本', price: 5 },
        { unitId: 'm2#1', materialId: 'm2', name: '钢笔', price: 3 }
      ],
      { 'm1#1': 'p1', 'm2#1': 'p1' }
    )
    const wb2 = XLSX.read(buildXlsxWorkbook(twoItems, 'T', '¥'), { type: 'buffer' })
    const merges2 = wb2.Sheets['分配明细']['!merges'] ?? []
    expect(merges2).toHaveLength(5)
    expect(merges2).toContainEqual({ s: { r: 1, c: 1 }, e: { r: 2, c: 1 } })
    expect(merges2).toContainEqual({ s: { r: 1, c: 6 }, e: { r: 2, c: 6 } })
    const detail2 = XLSX.utils.sheet_to_json<unknown[]>(wb2.Sheets['分配明细'], { header: 1 })
    expect(detail2[1][0]).toBe(1)
    expect(detail2[1][1]).toBe('张三')
    expect(detail2[2][1]).toBe('')
    expect(detail2[1][6]).toBe(8)
    expect(detail2[2][6]).toBe('')
    const summary = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['按人汇总'], { header: 1 })
    expect(summary).toHaveLength(4)
    expect(summary[1]).toEqual([1, '张三', 2, 10])
    expect(summary[3]).toEqual(['', '合计', 3, 13])
  })

  it('XLSX 导出：以 = 开头的姓名/物资名保持字符串类型，不被当作公式执行', () => {
    const risky = buildPersonRows(
      [{ id: 'p1', name: '=HYPERLINK("http://x","点")' }],
      [{ unitId: 'm1#1', materialId: 'm1', name: '=1+1', price: 1 }],
      { 'm1#1': 'p1' }
    )
    const wb = XLSX.read(buildXlsxWorkbook(risky, 'T', '¥'), { type: 'buffer' })
    const detail = wb.Sheets['分配明细']
    // 列：A 序号、B 姓名、C 物资名称、D 单价、E 数量、F 金额、G 合计、H 签领、I 备注
    expect(detail.B2.t).toBe('s')
    expect(detail.C2.t).toBe('s')
    expect(detail.B2.v).toBe('=HYPERLINK("http://x","点")')
    expect(detail.C2.v).toBe('=1+1')
  })
})

describe('解析与校验加固（回归：超大单价 / 数量溢出 / 封面页误当人员 / 超大工作表）', () => {
  it('识别 UTF-16 BE BOM', () => {
    const body = iconv.encode('名称,单价\n笔,3', 'utf-16-be')
    const buf = Buffer.concat([Buffer.from([0xfe, 0xff]), body])
    expect(decodeBuffer(buf)).toBe('名称,单价\n笔,3')
  })

  it('单价归一化到两位小数，拒绝超大值与舍入为零的值（避免合计溢出后保存丢物资）', () => {
    const { materials, skipped } = parseMaterialsCsv(
      '名称,单价,数量\n本子,12.345,3\n巨款,1e308,1\n微粒,0.004,1\n上限,99999999,1\n越界,100000000,1'
    )
    expect(materials.map((m) => [m.name, m.price])).toEqual([
      ['本子', 12.35],
      ['上限', 99999999]
    ])
    expect(skipped).toBe(3)
  })

  it('单行数量超过总件数上限时跳过并给出提示，不影响其余行', () => {
    const r = parseMaterialsCsv('名称,单价,数量\n正常,2,3\n超量,2,5001')
    expect(r.materials.map((m) => m.name)).toEqual(['正常'])
    expect(r.skipped).toBe(1)
    expect(r.warnings.join('|')).toContain('数量超过上限')
  })

  it('超长物资名称被截断并提示', () => {
    const r = parseMaterialsCsv(`名称,单价,数量\n${'长'.repeat(260)},2,1`)
    expect(r.materials[0].name).toHaveLength(200)
    expect(r.warnings.join('|')).toContain('已截断')
  })

  it('「人员名单」表头也被跳过，不会变成幽灵人员', () => {
    expect(parsePeople('人员名单\n张三\n李四').names).toEqual(['张三', '李四'])
  })

  it('人员名单 xlsx：优先选择带表头/名称匹配的工作表，不把封面说明当人员', () => {
    const cover = XLSX.utils.aoa_to_sheet([['使用说明'], ['请填写人员名单']])
    const people = XLSX.utils.aoa_to_sheet([['姓名'], ['张三'], ['李四']])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, cover, '封面')
    XLSX.utils.book_append_sheet(wb, people, '人员名单')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    expect(parsePeopleXlsx(buffer)).toEqual({ names: ['张三', '李四'], warnings: [] })
  })

  it('人员名单 xlsx：无表头时优先名称匹配的工作表', () => {
    const cover = XLSX.utils.aoa_to_sheet([['说明文字']])
    const people = XLSX.utils.aoa_to_sheet([['张三'], ['李四']])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, cover, '封面')
    XLSX.utils.book_append_sheet(wb, people, '人员名单')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    expect(parsePeopleXlsx(buffer).names).toEqual(['张三', '李四'])
  })

  it('超过行数上限的工作表被跳过并提示，其余工作表仍可正常解析', () => {
    const rows: unknown[][] = [['名称', '单价', '数量']]
    for (let i = 0; i < 20001; i++) rows.push([`物${i}`, 1, 1])
    const big = XLSX.utils.aoa_to_sheet(rows)
    const small = XLSX.utils.aoa_to_sheet([
      ['名称', '单价', '数量'],
      ['正常', 2, 1]
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, big, '大表')
    XLSX.utils.book_append_sheet(wb, small, '数据')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const res = parseMaterialsXlsx(buffer)
    expect(res.materials.map((m) => m.name)).toEqual(['正常'])
    expect(res.warnings.join('|')).toContain('行数超过上限')
  })

  it('超过列数上限的工作表被跳过并提示', () => {
    const wide = XLSX.utils.aoa_to_sheet([Array.from({ length: 65 }, (_, i) => `c${i}`)])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, wide, '宽表')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const res = parseMaterialsXlsx(buffer)
    expect(res.materials).toHaveLength(0)
    expect(res.warnings.join('|')).toContain('列数超过上限')
  })

  it('validateProject 清洗文本、归一化价格、按姓名去重人员并限制长度', () => {
    const project = validateProject({
      title: '  T  ' + 'x'.repeat(200),
      issuer: '  某某单位  ',
      remark: 'r'.repeat(600),
      currency: ' ¥\n ',
      materials: [
        { id: 'm1', name: '  本子  ', price: 12.345, quantity: 1 },
        { id: 'm2', name: '超贵', price: 100_000_000, quantity: 1 }
      ],
      people: [
        { id: 'p1', name: ' 张三 ' },
        { id: 'p2', name: '张三' },
        { id: 'p3', name: '李四' }
      ],
      schemes: [],
      activeSchemeId: null
    })!
    expect(project.materials).toHaveLength(1)
    expect(project.materials[0]).toMatchObject({ name: '本子', price: 12.35 })
    expect(project.people.map((p) => p.id)).toEqual(['p1', 'p3'])
    expect(project.people[0].name).toBe('张三')
    expect(project.issuer).toBe('某某单位')
    expect(project.title).toHaveLength(100)
    expect(project.remark).toHaveLength(500)
    expect(project.currency).toBe('¥')
    // 旧项目文件没有 issuer 字段时归一化为空串（打印为手写横线）
    expect(
      validateProject({ materials: [], people: [], schemes: [], activeSchemeId: null })!.issuer
    ).toBe('')
  })

  it('方案 poolUnits 校验：剔除幽灵引用与已分配件，空数组保留、缺省保持缺省', () => {
    const project = validateProject({
      materials: [{ id: 'm1', name: 'A', price: 5, quantity: 3 }],
      people: [{ id: 'p1', name: '张三' }],
      schemes: [
        {
          id: 's1',
          name: '新方案',
          createdAt: '',
          strategy: 'greedy',
          assignment: { 'm1#1': 'p1' },
          poolUnits: ['m1#1', 'm1#2', 'm1#2', 'ghost#1']
        },
        {
          id: 's2',
          name: '空池',
          createdAt: '',
          strategy: 'greedy',
          assignment: { 'm1#1': 'p1' },
          poolUnits: []
        },
        { id: 's3', name: '旧方案', createdAt: '', strategy: 'greedy', assignment: { 'm1#1': 'p1' } }
      ],
      activeSchemeId: 's1'
    })!
    expect(project.schemes[0].poolUnits).toEqual(['m1#2'])
    expect(project.schemes[1].poolUnits).toEqual([])
    expect(project.schemes[2].poolUnits).toBeUndefined()
  })
})
