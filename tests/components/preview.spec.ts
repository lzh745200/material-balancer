// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import ElementPlus from 'element-plus'
import PrintPreviewDialog from '@/components/dialogs/PrintPreviewDialog.vue'
import { useProjectStore } from '@/stores/project'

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

function seedFortyRows(): ReturnType<typeof useProjectStore> {
  const store = useProjectStore()
  for (let i = 0; i < 40; i++) store.addMaterial(`物资${i + 1}`, 1, 1)
  store.addPerson('张三')
  store.generateAllocation('greedy')
  return store
}

describe('PrintPreviewDialog 打印预览', () => {
  it('展示排版摘要与预览 iframe，40 行优先单页时提示极小字号风险', async () => {
    seedFortyRows()

    const wrapper = mountPreview()
    await flushPromises()
    await nextTick()

    const text = wrapper.text()
    expect(text).toContain('单页')
    expect(text).toContain('极紧')
    expect(text).toContain('6.4pt')
    expect(text).toContain('优先可读')
    expect(text).toContain('极小字号')

    const iframe = wrapper.find('iframe.preview-frame')
    expect(iframe.exists()).toBe(true)
    const srcdoc = iframe.attributes('srcdoc') ?? ''
    expect(srcdoc).toContain('data-density="ultra"')
    expect(srcdoc).toContain('data-single-page="true"')
    // 字体注入片段被填入 srcdoc
    expect(srcdoc).toContain('@font-face')
  })

  it('切换为优先可读后实时重排为多页 compact，且不再出现极小字号警告', async () => {
    const store = seedFortyRows()

    const wrapper = mountPreview()
    await flushPromises()
    await nextTick()

    store.setAlgoPrefs({ printDensityMode: 'readable' })
    await nextTick()

    const text = wrapper.text()
    expect(text).toContain('标准')
    expect(text).not.toContain('极小字号')
    expect(text).toContain('超出单页')
    expect(text).toContain('7.9pt')

    const srcdoc = wrapper.find('iframe.preview-frame').attributes('srcdoc') ?? ''
    expect(srcdoc).toContain('data-density="compact"')
    expect(srcdoc).toContain('data-density-mode="readable"')
    expect(srcdoc).toContain('data-single-page="false"')
  })

  it('页码开关与多页自动开启提示', async () => {
    const store = seedFortyRows()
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
