<template>
  <el-dialog v-model="visible" title="表格与显示设置" width="520px" :close-on-click-modal="false">
    <el-form label-width="90px">
      <el-form-item label="表格标题">
        <el-input v-model="form.title" maxlength="50" show-word-limit placeholder="默认：物资分配领取表" />
      </el-form-item>
      <el-form-item label="制表单位">
        <el-input
          v-model="form.issuer"
          maxlength="50"
          show-word-limit
          placeholder="显示在发放表左上方（留空则打印为手写横线）"
        />
      </el-form-item>
      <el-form-item label="备注">
        <el-input
          v-model="form.remark"
          type="textarea"
          :rows="2"
          maxlength="100"
          show-word-limit
          placeholder="将显示在表格标题下方（可选）"
        />
      </el-form-item>
      <el-form-item label="货币符号">
        <el-select v-model="form.currency" filterable allow-create style="width: 120px">
          <el-option v-for="c in CURRENCIES" :key="c" :label="c" :value="c" />
        </el-select>
      </el-form-item>

      <el-divider content-position="left">分配与打印偏好（会话级，不随项目保存）</el-divider>
      <el-form-item label="允许剩余">
        <div class="hint-line">
          <el-switch v-model="form.allowSurplus" />
          <span class="hint">每人不超过上限，装不下的件留作未分配池（使用贪心装填）</span>
        </div>
      </el-form-item>
      <el-form-item label="每人上限">
        <div class="hint-line">
          <el-input-number
            v-model="form.surplusCap"
            :min="0.01"
            :max="99999999"
            :controls="false"
            :disabled="!form.allowSurplus"
            placeholder="留空 = 人均价值"
            style="width: 160px"
          />
          <span class="hint">「允许剩余」时每人的总价值上限（留空按人均价值）</span>
        </div>
      </el-form-item>
      <el-form-item label="PDF 页码">
        <div class="hint-line">
          <el-switch v-model="form.printPageNumbers" />
          <span class="hint">导出 PDF 时在页脚附加「第 X 页 / 共 Y 页」（多页时自动开启）</span>
        </div>
      </el-form-item>
      <el-form-item label="排版偏好">
        <div class="hint-line">
          <el-radio-group v-model="form.printDensityMode">
            <el-radio value="single">优先单页</el-radio>
            <el-radio value="readable">优先可读</el-radio>
          </el-radio-group>
        </div>
        <div class="hint block-hint">
          优先单页：自动在 9pt / 8.3pt / 7.5pt 三档中尽量放入一页；优先可读：单页只用 9pt / 8.3pt，放不下自动按 8.3pt 分页、重复表头并附页码。
        </div>
      </el-form-item>
      <el-form-item label="优化轮数">
        <div class="hint-line">
          <el-input-number v-model="form.optimizeMaxPasses" :min="1" :max="500" :step="10" />
          <span class="hint">「贪心 + 优化」的局部搜索轮数上限</span>
        </div>
      </el-form-item>
      <el-form-item label="优化目标">
        <div class="hint-line">
          <el-select v-model="form.optimizeObjective" style="width: 190px">
            <el-option label="最小化最大差值（默认）" value="range" />
            <el-option label="最小化方差（更均匀）" value="std" />
          </el-select>
          <span class="hint">适用于「贪心 + 优化」与「重新优化」</span>
        </div>
      </el-form-item>
      <el-form-item label="随机重启">
        <div class="hint-line">
          <el-input-number v-model="form.randomRestarts" :min="0" :max="100" :step="4" />
          <span class="hint">随机模式的重启次数，越多越均衡也越慢</span>
        </div>
      </el-form-item>
      <el-form-item label="随机种子">
        <div class="hint-line">
          <el-input-number
            v-model="form.randomSeed"
            :min="1"
            :max="4294967295"
            :controls="false"
            placeholder="留空则每次随机"
            style="width: 160px"
          />
          <span class="hint">固定种子可复现同一结果</span>
        </div>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import type { OptimizeObjective, PrintDensityMode } from '@shared/types'
import { useProjectStore, DEFAULT_TITLE } from '@/stores/project'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>()

const store = useProjectStore()
const CURRENCIES = ['¥', '$', '€', '£']

const form = reactive({
  title: DEFAULT_TITLE,
  issuer: '',
  remark: '',
  currency: '¥',
  allowSurplus: false,
  surplusCap: undefined as number | undefined,
  printPageNumbers: true,
  printDensityMode: 'single' as PrintDensityMode,
  optimizeMaxPasses: 100,
  optimizeObjective: 'range' as OptimizeObjective,
  randomRestarts: 24,
  randomSeed: undefined as number | undefined
})

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      form.title = store.title
      form.issuer = store.issuer
      form.remark = store.remark
      form.currency = store.currency
      form.allowSurplus = store.allowSurplus
      form.surplusCap = store.surplusCap ?? undefined
      form.printPageNumbers = store.printPageNumbers
      form.printDensityMode = store.printDensityMode
      form.optimizeMaxPasses = store.optimizeMaxPasses
      form.optimizeObjective = store.optimizeObjective
      form.randomRestarts = store.randomRestarts
      form.randomSeed = store.randomSeed ?? undefined
    }
  },
  { immediate: true }
)

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

function save(): void {
  store.updateSettings({
    title: form.title,
    issuer: form.issuer,
    remark: form.remark,
    currency: form.currency
  })
  store.setAlgoPrefs({
    allowSurplus: form.allowSurplus,
    surplusCap: form.surplusCap ?? null,
    printPageNumbers: form.printPageNumbers,
    printDensityMode: form.printDensityMode,
    optimizeMaxPasses: form.optimizeMaxPasses,
    optimizeObjective: form.optimizeObjective,
    randomRestarts: form.randomRestarts,
    randomSeed: form.randomSeed ?? null
  })
  emit('update:modelValue', false)
}
</script>

<style scoped>
.hint-line {
  display: flex;
  align-items: center;
  gap: 10px;
}
.hint {
  font-size: 12px;
  color: #909399;
}
.block-hint {
  margin-top: 4px;
  line-height: 1.5;
}
</style>
