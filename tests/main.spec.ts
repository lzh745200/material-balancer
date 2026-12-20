import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as XLSX from 'xlsx'
import { dialog } from 'electron'
import { IPC } from '../src/shared/types'

const { invokeHandlers, eventHandlers, state } = vi.hoisted(() => ({
  invokeHandlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  eventHandlers: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  // userData 指向临时目录，避免测试把 recents.json / 草稿写进仓库
  state: { userData: '' }
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      invokeHandlers.set(channel, listener)
    },
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      eventHandlers.set(channel, listener)
    }
  },
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: (name: string) => (name === 'userData' ? state.userData : process.cwd())
  },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  BrowserWindow: { fromWebContents: () => null },
  shell: { showItemInFolder: vi.fn() }
}))

import { registerIpcHandlers } from '../src/main/services/fileIO'

const trustedEvent = { sender: { id: 1, getURL: () => 'file:///app/index.html' } }

let workdir = ''

beforeAll(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-main-spec-'))
  state.userData = path.join(workdir, 'userData')
  fs.mkdirSync(state.userData, { recursive: true })
})

afterAll(() => {
  if (workdir) fs.rmSync(workdir, { recursive: true, force: true })
})

describe('IPC 来源校验', () => {
  it('非可信 WebContents 无法调用特权频道，也无法同步写草稿', () => {
    registerIpcHandlers(() => false)
    const event = {
      sender: { id: 999, getURL: () => 'file:///tmp/untrusted.html' }
    }
    const recents = invokeHandlers.get(IPC.RecentsList)
    expect(recents).toBeTypeOf('function')
    expect(() => recents!(event)).toThrow(/非主窗口/)

    const draftSync = eventHandlers.get(IPC.DraftSaveSync)
    expect(draftSync).toBeTypeOf('function')
    const syncEvent = { ...event, returnValue: undefined as unknown }
    draftSync!(syncEvent, '{}')
    expect(syncEvent.returnValue).toEqual({ ok: false, error: '拒绝来自非主窗口的请求' })
  })
})

describe('按路径打开项目文件', () => {
  const openByPath = async (content: string): Promise<{ error?: string; data?: unknown }> => {
    registerIpcHandlers(() => true)
    const file = path.join(workdir, `p-${Math.random().toString(36).slice(2)}.mproj`)
    fs.writeFileSync(file, content, 'utf-8')
    const handler = invokeHandlers.get(IPC.ProjectOpenPath)
    expect(handler).toBeTypeOf('function')
    return (await handler!(trustedEvent, file)) as { error?: string; data?: unknown }
  }

  it('合法项目可打开并记录到最近列表', async () => {
    const res = await openByPath(
      JSON.stringify({
        version: 1,
        title: '测试项目',
        materials: [{ id: 'm1', name: '本子', price: 5, quantity: 2 }],
        people: [{ id: 'p1', name: '张三' }],
        schemes: [],
        activeSchemeId: null
      })
    )
    expect(res.error).toBeUndefined()
    expect(res.data).toBeTruthy()
    expect(fs.existsSync(path.join(state.userData, 'recents.json'))).toBe(true)
  })

  it('物资总件数超限时拒绝并给出可操作的原因（回归：静默截断导致无法生成方案）', async () => {
    const res = await openByPath(
      JSON.stringify({
        version: 1,
        materials: [
          { id: 'm1', name: '甲', price: 1, quantity: 4000 },
          { id: 'm2', name: '乙', price: 1, quantity: 4000 }
        ],
        people: [{ id: 'p1', name: '张三' }],
        schemes: [],
        activeSchemeId: null
      })
    )
    expect(res.data).toBeUndefined()
    expect(res.error).toContain('超过上限')
    expect(res.error).toContain('物资总件数')
  })

  it('人员超过 200 人时拒绝并说明原因', async () => {
    const res = await openByPath(
      JSON.stringify({
        version: 1,
        materials: [],
        people: Array.from({ length: 201 }, (_, i) => ({ id: `p${i}`, name: `人员${i}` })),
        schemes: [],
        activeSchemeId: null
      })
    )
    expect(res.data).toBeUndefined()
    expect(res.error).toContain('人员数量超过上限')
  })

  it('不是项目结构的 JSON 给出明确原因而不是笼统报错', async () => {
    const res = await openByPath(JSON.stringify({ hello: 'world' }))
    expect(res.data).toBeUndefined()
    expect(res.error).toContain('缺少物资清单或人员名单')
  })

  it('JSON 语法损坏时如实返回解析错误', async () => {
    const res = await openByPath('{ not json')
    expect(res.data).toBeUndefined()
    expect(res.error).toBeTruthy()
  })
})

describe('导出写入路径', () => {
  const call = async (channel: string, args: unknown): Promise<Record<string, unknown>> => {
    registerIpcHandlers(() => true)
    const handler = invokeHandlers.get(channel)
    expect(handler).toBeTypeOf('function')
    return (await handler!(trustedEvent, args)) as Record<string, unknown>
  }

  beforeAll(() => {
    vi.mocked(dialog.showSaveDialog).mockReset()
  })

  it('CSV 导出补 UTF-8 BOM 且内容完整', async () => {
    const file = path.join(workdir, 'detail.csv')
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file })
    const res = await call(IPC.ExportCsv, { content: '姓名,金额\r\n张三,1\r\n', defaultName: 'x.csv' })
    expect(res).toEqual({ canceled: false, path: file })
    const buf = fs.readFileSync(file)
    expect([buf[0], buf[1], buf[2]]).toEqual([0xef, 0xbb, 0xbf])
    expect(buf.subarray(3).toString('utf-8')).toBe('姓名,金额\r\n张三,1\r\n')
  })

  it('内容已带 BOM 时不重复添加', async () => {
    const file = path.join(workdir, 'bom.csv')
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file })
    await call(IPC.ExportCsv, { content: '\uFEFFa,b\r\n', defaultName: 'x.csv' })
    const buf = fs.readFileSync(file)
    expect(buf.subarray(0, 3).toString('utf-8')).not.toBe('\uFEFF\uFEFF')
    expect(buf.length).toBe(3 + Buffer.byteLength('a,b\r\n', 'utf-8'))
  })

  it('取消对话框时不写任何文件', async () => {
    const file = path.join(workdir, 'cancel.csv')
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true } as Electron.SaveDialogReturnValue)
    const res = await call(IPC.ExportCsv, { content: 'a', defaultName: 'x.csv' })
    expect(res).toEqual({ canceled: true })
    expect(fs.existsSync(file)).toBe(false)
  })

  it('XLSX 导出按字节原样落盘且可被重新解析', async () => {
    const file = path.join(workdir, 'out.xlsx')
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['姓名', '总价值'], ['张三', 12.5]]), 'S')
    const data = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer)
    const res = await call(IPC.ExportXlsx, { data, defaultName: 'x.xlsx' })
    expect(res).toEqual({ canceled: false, path: file })
    const back = XLSX.read(fs.readFileSync(file), { type: 'buffer' })
    expect(back.Sheets.S.A2.v).toBe('张三')
  })

  it('模板导出生成含物资表与人员名单的工作簿', async () => {
    const file = path.join(workdir, 'template.xlsx')
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file })
    const res = await call(IPC.ExportTemplate, undefined)
    expect(res).toEqual({ canceled: false, path: file })
    const wb = XLSX.read(fs.readFileSync(file), { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['物资表', '人员名单'])
  })

  it('写入失败时返回错误而不是抛出（目标路径是目录）', async () => {
    const dir = path.join(workdir, 'a-directory')
    fs.mkdirSync(dir, { recursive: true })
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: dir })
    const res = await call(IPC.ExportCsv, { content: 'a', defaultName: 'x.csv' })
    expect(res.canceled).toBe(false)
    expect(typeof res.error).toBe('string')
    expect(fs.statSync(dir).isDirectory()).toBe(true)
  })

  it('项目保存走原子写并保留 .bak 备份', async () => {
    const file = path.join(workdir, 'save.mproj')
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file })
    await call(IPC.ProjectSaveAs, { content: '{"v":1}', defaultName: 'x.mproj' })
    await call(IPC.ProjectSaveAs, { content: '{"v":2}', defaultName: 'x.mproj' })
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"v":2}')
    expect(fs.readFileSync(`${file}.bak`, 'utf-8')).toBe('{"v":1}')
    // 不得遗留临时文件
    expect(fs.readdirSync(workdir).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
})

describe('草稿与最近列表的边界防护', () => {
  it('超大草稿写入被拒绝并返回原因、不落盘；正常草稿可写可读可清', async () => {
    registerIpcHandlers(() => true)
    const save = invokeHandlers.get(IPC.DraftSave)!
    const load = invokeHandlers.get(IPC.DraftLoad)!
    const tooBig = 'x'.repeat(25 * 1024 * 1024 + 1)
    const rejected = (await save(trustedEvent, tooBig)) as { ok: boolean; error?: string }
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain('上限')
    expect(await load(trustedEvent)).toBeNull()

    expect(await save(trustedEvent, '{"version":1}')).toEqual({ ok: true })
    expect(await load(trustedEvent)).toBe('{"version":1}')
    expect(await save(trustedEvent, '')).toEqual({ ok: true })
    expect(await load(trustedEvent)).toBeNull()
  })

  it('最近列表读取过滤非法条目并截断到 10 条', async () => {
    registerIpcHandlers(() => true)
    const file = path.join(state.userData, 'recents.json')
    fs.writeFileSync(
      file,
      JSON.stringify(['', '  ', 123, '/a.mproj', ...Array.from({ length: 15 }, (_, i) => `/f${i}.mproj`)])
    )
    const list = (await invokeHandlers.get(IPC.RecentsList)!(trustedEvent)) as string[]
    expect(list).toHaveLength(10)
    expect(list.every((p) => typeof p === 'string' && p.trim() !== '')).toBe(true)
  })
})

describe('打印预览字体注入片段', () => {
  it('可信窗口可获取内置字体 @font-face 片段，非可信窗口被拒绝', async () => {
    registerIpcHandlers(() => true)
    const css = (await invokeHandlers.get(IPC.PrintFontCss)!(trustedEvent)) as string
    expect(typeof css).toBe('string')
    // 仓库内置了思源黑体，开发环境应返回 @font-face 注入片段
    expect(css).toContain('@font-face')
    expect(css).toContain('NotoSansSC')

    registerIpcHandlers(() => false)
    const untrusted = {
      sender: { id: 999, getURL: () => 'file:///tmp/untrusted.html' }
    }
    expect(() => invokeHandlers.get(IPC.PrintFontCss)!(untrusted)).toThrow(/非主窗口/)
  })
})
