// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import ElementPlus from 'element-plus'
import SettingsDialog from '@/components/dialogs/SettingsDialog.vue'
import { useProjectStore } from '@/stores/project'

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('SettingsDialog 新增偏好项', () => {
  it('展示排版偏好 / 每人上限 / 优化目标，打开时回填并保存到 store', async () => {
    const store = useProjectStore()
    store.setAlgoPrefs({
      allowSurplus: true,
      surplusCap: 25,
      printDensityMode: 'readable',
      optimizeObjective: 'std'
    })
    const wrapper = mount(SettingsDialog, {
      props: { modelValue: true },
      global: {
        plugins: [ElementPlus],
        // el-select 在 happy-dom 下会触发递归更新，这里用占位组件替换（只验证表单回填与保存）
        stubs: { teleport: true, transition: false, ElSelect: true, ElOption: true }
      }
    })
    await nextTick()
    const text = wrapper.text()
    expect(text).toContain('排版偏好')
    expect(text).toContain('优先可读')
    expect(text).toContain('每人上限')
    expect(text).toContain('优化目标')

    const saveBtn = wrapper.findAll('button').find((b) => b.text().includes('保存'))
    expect(saveBtn).toBeTruthy()
    await saveBtn!.trigger('click')
    expect(store.printDensityMode).toBe('readable')
    expect(store.surplusCap).toBe(25)
    expect(store.optimizeObjective).toBe('std')
    expect(store.allowSurplus).toBe(true)
    expect(wrapper.emitted('update:modelValue')?.length).toBeGreaterThan(0)
  })
})
