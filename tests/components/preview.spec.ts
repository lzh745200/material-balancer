// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import ElementPlus from 'element-plus'
import PrintPreviewDialog from '@/components/dialogs/PrintPreviewDialog.vue'
import { useProjectStore } from '@/stores/project'
import { buildPersonRows } from '@/print/rows'
import { planPrint } from '@/print/buildPrintHtml'

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: Record<string, unknown> }).api = {
    printFontCss: vi.fn().mockResolvedValue('<style>@font-face{font-family:"NotoSansSC"}</style>')
  }
})

function mountPreview() {
  return mount(PrintPreviewDialog, {
    props: { modelValue: true },
    global: {
      plugins: [ElementPlus],
      stubs: { teleport: true, transition: false }
    }
  })
}

function seedCountRows(count: number): ReturnType<typeof useProjectStore> {
  const store = useProjectStore()
  for (let i = 0; i < count; i++) store.addMaterial(`物资${i + 1}`, 1, 1)
  store.addPerson('张三')
  store.generateAllocation('greedy')
  return store
}

describe('PrintPreviewDialog 打印预览', () => {
  it('展示排版摘要与八列预览 iframe，少量数据以宽松 normal 完整放入单页', async () => {
    seedCountRows(3)

    const wrapper = mountPreview()
    await flushPromises()
    await nextTick()

    const text = wrapper.text()
    expect(text).toContain('单页')
    expect(text).toContain('宽松')
    expect(text).toContain('9pt')
    expect(text).toContain('优先可读')

    const iframe = wrapper.find('iframe.preview-frame')
    expect(iframe.exists()).toBe(true)
    const srcdoc = iframe.attributes('srcdoc') ?? ''
    expect(srcdoc).toContain('data-density="normal"')
    expect(srcdoc).toContain('data-single-page="true"')
    expect(srcdoc).toContain(
      '<th>序号</th><th>姓名</th><th>物资名称</th><th>单价</th><th>数量</th><th>总计</th><th>签领</th><th>备注</th>'
    )
    expect(srcdoc).not.toContain('th-group')
    expect(srcdoc).toContain('@font-face')
  })

  it('切换为优先可读后实时重排为多页 compact，提示重复表头与页码', async () => {
    // 找到一个单页模式会用 dense 压缩到 7.5pt、而优先可读会按 compact 多页输出的规模
    let count = 0
    for (let n = 15; n <= 45; n++) {
      const rows = buildPersonRows(
        [{ id: 'p1', name: '张三' }],
        Array.from({ length: n }, (_, i) => ({ unitId: `m${i}#1`, materialId: `m${i}`, name: `物${i}`, price: 1 })),
        Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}#1`, 'p1']))
      )
      const single = planPrint(rows, '¥', false, 'single')
      const readable = planPrint(rows, '¥', false, 'readable')
      if (single.singlePage && single.density === 'dense' && !readable.singlePage) {
        count = n
        break
      }
    }
    expect(count).toBeGreaterThan(0)
    seedCountRows(count)

    const wrapper = mountPreview()
    await flushPromises()
    await nextTick()
    expect(wrapper.text()).toContain('紧凑')
    expect(wrapper.text()).toContain('7.5pt')
    expect(wrapper.text()).not.toContain('超出单页')

    const store = useProjectStore()
    store.setAlgoPrefs({ printDensityMode: 'readable' })
    await nextTick()

    const text = wrapper.text()
    expect(text).toContain('标准')
    expect(text).toContain('超出单页')
    expect(text).toContain('第 2 页起自动重复表头')
    expect(text).toContain('8.3pt')

    const srcdoc = wrapper.find('iframe.preview-frame').attributes('srcdoc') ?? ''
    expect(srcdoc).toContain('data-density="compact"')
    expect(srcdoc).toContain('data-density-mode="readable"')
    expect(srcdoc).toContain('data-single-page="false"')
  })

  it('页码开关与多页自动开启提示', async () => {
    const store = seedCountRows(60)
    store.setAlgoPrefs({ printDensityMode: 'readable', printPageNumbers: false })
    const wrapper = mountPreview()
    await flushPromises()
    await nextTick()
    expect(wrapper.text()).toContain('多页自动开启')

    store.setAlgoPrefs({ printPageNumbers: true })
    await nextTick()
    expect(wrapper.text()).toContain('页码：开')
    expect(wrapper.text()).not.toContain('多页自动开启')
  })

  it('点击「导出 PDF」/「打印」向外抛出事件', async () => {
    const store = useProjectStore()
    store.addMaterial('笔记本', 5, 2)
    store.addPerson('张三')
    store.generateAllocation('greedy')

    const wrapper = mountPreview()
    await flushPromises()
    const buttons = wrapper.findAll('button')
    const pdfBtn = buttons.find((b) => b.text().includes('导出 PDF'))
    const printBtn = buttons.find((b) => b.text().includes('打印'))
    expect(pdfBtn).toBeTruthy()
    expect(printBtn).toBeTruthy()
    await pdfBtn!.trigger('click')
    await printBtn!.trigger('click')
    expect(wrapper.emitted('export-pdf')).toHaveLength(1)
    expect(wrapper.emitted('print')).toHaveLength(1)
  })
})
