<template>
  <el-dialog
    v-model="visible"
    title="打印预览"
    width="920px"
    top="4vh"
    :close-on-click-modal="false"
    class="preview-dialog"
  >
    <div class="preview-bar">
      <div class="preview-summary">
        <el-tag size="small" :type="plan.singlePage ? 'success' : 'warning'">
          {{ plan.singlePage ? '单页' : `约 ${plan.estimatedPages} 页` }}
        </el-tag>
        <span class="summary-text">
          排版：{{ PRINT_DENSITY_LABELS[plan.density] }} · 字号约 {{ plan.fontPt }}pt · 表体
          {{ plan.bodyRows }} 行
        </span>
      </div>
      <div class="preview-controls">
        <el-radio-group :model-value="store.printDensityMode" size="small" @change="onModeChange">
          <el-radio-button value="single">优先单页</el-radio-button>
          <el-radio-button value="readable">优先可读</el-radio-button>
        </el-radio-group>
        <span class="page-hint">
          <el-switch
            :model-value="store.printPageNumbers"
            size="small"
            @change="onPageNumbersChange"
          />
          页码：{{ effectivePageNumbers ? '开' : '关' }}{{ !plan.singlePage && !store.printPageNumbers ? '（多页自动开启）' : '' }}
        </span>
      </div>
    </div>

    <el-alert
      v-if="!plan.singlePage"
      type="info"
      :closable="false"
      show-icon
      :title="`内容超出单页，将以约 ${plan.fontPt}pt 字号输出约 ${plan.estimatedPages} 页；第 2 页起自动重复表头并附页码。`"
      class="preview-alert"
    />
    <el-alert
      v-else-if="plan.density === 'dense'"
      type="info"
      :closable="false"
      show-icon
      :title="`当前以紧凑字号（约 ${plan.fontPt}pt）完整放入一页 A4 横向；如需更宽松字号可切换「优先可读」分页输出。`"
      class="preview-alert"
    />

    <div class="preview-viewport">
      <div class="preview-scaler" :style="{ width: `${CONTENT_WIDTH_PX * SCALE}px`, height: `${VIEWPORT_HEIGHT}px` }">
        <iframe
          class="preview-frame"
          title="发放表打印预览"
          sandbox="allow-same-origin"
          :srcdoc="previewHtml"
          :style="{ width: `${CONTENT_WIDTH_PX}px`, height: `${FRAME_HEIGHT_PX}px`, transform: `scale(${SCALE})` }"
        />
      </div>
    </div>
    <div class="preview-note">
      预览按 A4 横向内容宽度（273mm）排版，实际分页与页码以导出的 PDF / 打印结果为准。
    </div>

    <template #footer>
      <el-button @click="visible = false">关闭</el-button>
      <el-button @click="emit('print')">打印</el-button>
      <el-button type="primary" @click="emit('export-pdf')">导出 PDF</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { PrintDensityMode } from '@shared/types'
import { useProjectStore } from '@/stores/project'
import { buildPersonRows } from '@/print/rows'
import {
  buildPrintHtml,
  planPrint,
  PRINT_DENSITY_LABELS
} from '@/print/buildPrintHtml'
import { formatDateTime } from '@/utils/format'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'export-pdf'): void
  (e: 'print'): void
}>()

const store = useProjectStore()
const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

/** A4 横向去掉左右各 12mm 边距后的内容宽度（273mm ≈ 1032px @96dpi） */
const CONTENT_WIDTH_PX = Math.round(((297 - 24) / 25.4) * 96)
/** 预览缩放比例与视口高度（保证 920px 弹窗内完整容纳宽度） */
const SCALE = 0.84
const VIEWPORT_HEIGHT = 500
const FRAME_HEIGHT_PX = Math.round(VIEWPORT_HEIGHT / SCALE)

const fontCss = ref('')
const generatedAt = ref('')

const rows = computed(() => {
  const scheme = store.activeScheme
  if (!scheme) return []
  return buildPersonRows(
    store.people.filter((p) => p.active !== false),
    store.units,
    scheme.assignment
  )
})

const hasRemark = computed(() => store.remark.trim().length > 0)

const plan = computed(() =>
  planPrint(rows.value, store.currency, hasRemark.value, store.printDensityMode)
)

/** 与导出 PDF 一致：多页时即使关闭页码也会自动附加 */
const effectivePageNumbers = computed(() => store.printPageNumbers || !plan.value.singlePage)

const previewHtml = computed(() => {
  if (!store.activeScheme) return ''
  return buildPrintHtml({
    title: store.title,
    issuer: store.issuer,
    remark: store.remark,
    currency: store.currency,
    rows: rows.value,
    generatedAt: generatedAt.value,
    densityMode: store.printDensityMode
  })
    .replace('<!--FONT_INJECT-->', () => fontCss.value)
    .replace('<!--PDF_PAGE_OVERRIDE-->', '')
})

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) return
    generatedAt.value = formatDateTime(new Date())
    if (fontCss.value) return
    try {
      fontCss.value = (await window.api.printFontCss?.()) ?? ''
    } catch {
      fontCss.value = ''
    }
  },
  { immediate: true }
)

function onModeChange(value: string | number | boolean | undefined): void {
  const mode: PrintDensityMode = value === 'readable' ? 'readable' : 'single'
  store.setAlgoPrefs({ printDensityMode: mode })
}

function onPageNumbersChange(value: string | number | boolean): void {
  store.setAlgoPrefs({ printPageNumbers: value === true })
}
</script>

<style scoped>
.preview-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.preview-summary {
  display: flex;
  align-items: center;
  gap: 8px;
}
.summary-text {
  font-size: 12px;
  color: #606266;
}
.preview-controls {
  display: flex;
  align-items: center;
  gap: 10px;
}
.page-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #909399;
}
.preview-alert {
  margin-bottom: 8px;
}
.preview-viewport {
  background: #e9edf2;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  padding: 10px;
  display: flex;
  justify-content: center;
  overflow: hidden;
}
.preview-scaler {
  overflow: hidden;
  background: #fff;
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.12);
}
.preview-frame {
  border: 0;
  display: block;
  transform-origin: top left;
  background: #fff;
}
.preview-note {
  margin-top: 6px;
  font-size: 12px;
  color: #909399;
}
</style>
