<template>
  <div class="panel">
    <div class="panel-title">
      物资清单
      <span class="muted">
        {{ store.materials.length }} 种 / {{ store.unitCount }} 件 / {{ money(store.totalValue) }}
      </span>
      <el-input
        v-model="keyword"
        placeholder="搜索物资名称"
        size="small"
        clearable
        class="search"
      />
    </div>

    <div class="editor" :class="{ editing: isEditing }">
      <el-input
        v-model="editor.name"
        type="textarea"
        :autosize="{ minRows: 1, maxRows: 5 }"
        resize="none"
        :maxlength="MAX_MATERIAL_NAME"
        placeholder="物资名称（必填）"
        size="small"
        class="name-input"
        @keydown="onEditorKeydown"
      />
      <div class="editor-row">
        <el-input-number
          v-model="editor.price"
          :min="0.01"
          :max="MAX_PRICE"
          :precision="2"
          :step="1"
          :controls="false"
          size="small"
          placeholder="单价"
          class="price-input"
        />
        <el-input-number
          v-model="editor.quantity"
          :min="1"
          :max="9999"
          :step="1"
          controls-position="right"
          size="small"
          class="qty-input"
        />
        <el-button type="primary" size="small" class="submit-btn" @click="submit">
          {{ isEditing ? '保存' : '添加' }}
        </el-button>
        <el-button v-if="isEditing" size="small" class="cancel-btn" @click="cancelEdit">
          取消
        </el-button>
      </div>
    </div>

    <div class="table-wrap">
      <el-table
        :data="filtered"
        size="small"
        height="100%"
        :row-class-name="rowClassName"
        :empty-text="keyword ? '没有匹配的物资' : '暂无物资，请在上方添加或使用「导入物资」'"
      >
        <el-table-column type="index" label="序号" width="40" align="center" />
        <el-table-column label="物资名称" min-width="140">
          <template #default="{ row }">
            <span class="name-text" :title="row.name">{{ row.name }}</span>
          </template>
        </el-table-column>
        <el-table-column label="单价" width="96" align="right">
          <template #default="{ row }">{{ money(row.price) }}</template>
        </el-table-column>
        <el-table-column label="数量" width="80" align="center">
          <template #default="{ row }">×{{ row.quantity }}</template>
        </el-table-column>
        <el-table-column label="操作" width="128" align="center">
          <template #default="{ row, $index }">
            <el-button link type="primary" size="small" @click="startEdit(row)">编辑</el-button>
            <el-button link type="danger" size="small" @click="remove(row)">删除</el-button>
            <el-button link size="small" :disabled="$index === 0" @click="move(row, -1)">↑</el-button>
            <el-button link size="small" :disabled="$index === filtered.length - 1" @click="move(row, 1)">↓</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { Material } from '@shared/types'
import { MAX_MATERIAL_NAME, MAX_PRICE } from '@shared/types'
import { useProjectStore } from '@/stores/project'
import { formatMoney } from '@/utils/format'

const store = useProjectStore()

/**
 * 新增 / 编辑共用一个全宽编辑区：
 * 物资名称使用自动增高的多行输入，长名称自动换行完整显示（不再被窄列截断）。
 */
const editor = reactive({
  name: '',
  price: undefined as number | undefined,
  quantity: 1
})
const editingId = ref<string | null>(null)
const isEditing = computed(() => editingId.value !== null)

const keyword = ref('')
const filtered = computed(() => {
  const k = keyword.value.trim().toLowerCase()
  if (!k) return store.materials
  return store.materials.filter((m) => m.name.toLowerCase().includes(k))
})

const money = (v: number) => formatMoney(v, store.currency)

function resetEditor(): void {
  editor.name = ''
  editor.price = undefined
  editor.quantity = 1
  editingId.value = null
}

/** 校验编辑区并返回清洗后的值；不合法时给出提示并返回 null */
function readEditor(): { name: string; price: number; quantity: number } | null {
  const trimmed = editor.name.trim()
  if (!trimmed) {
    ElMessage.warning('请填写物资名称')
    return null
  }
  if (!editor.price || editor.price <= 0) {
    ElMessage.warning('单价必须为大于 0 的数字')
    return null
  }
  if (editor.price > MAX_PRICE) {
    ElMessage.warning(`单价不能超过 ${MAX_PRICE}`)
    return null
  }
  return { name: trimmed, price: editor.price, quantity: editor.quantity ?? 1 }
}

function add(): void {
  const data = readEditor()
  if (!data) return
  if (store.materials.some((m) => m.name === data.name)) {
    ElMessage.warning('已存在同名物资，若规格不同建议用名称区分（如「笔记本 A4」「笔记本 B5」）')
  }
  try {
    store.addMaterial(data.name, data.price, data.quantity)
  } catch (err) {
    ElMessage.error((err as Error).message)
    return
  }
  resetEditor()
}

function startEdit(row: Material): void {
  editingId.value = row.id
  editor.name = row.name
  editor.price = row.price
  editor.quantity = row.quantity
}

function saveEdit(): void {
  const id = editingId.value
  if (!id) return
  const data = readEditor()
  if (!data) return
  try {
    store.updateMaterial(id, data)
  } catch (err) {
    ElMessage.error((err as Error).message)
    return
  }
  resetEditor()
}

function cancelEdit(): void {
  resetEditor()
}

function submit(): void {
  if (editingId.value) saveEdit()
  else add()
}

/** Enter 提交（输入法组字中的 Enter 不提交）；Shift+Enter 保留为换行输入 */
function onEditorKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Enter' || e.shiftKey) return
  if (e.isComposing || e.keyCode === 229) return
  e.preventDefault()
  submit()
}

function rowClassName({ row }: { row: Material }): string {
  return row.id === editingId.value ? 'editing-row' : ''
}

function move(row: Material, dir: -1 | 1): void {
  if (!keyword.value.trim()) {
    store.moveMaterial(row.id, dir)
    return
  }
  const index = filtered.value.findIndex((m) => m.id === row.id)
  const target = filtered.value[index + dir]
  if (target) store.moveMaterialTo(row.id, target.id)
}

function remove(row: Material): void {
  if (editingId.value === row.id) resetEditor()
  store.removeMaterial(row.id)
}
</script>

<style scoped>
.panel-title .search {
  width: 150px;
  margin-left: auto;
}
.editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 8px;
  padding: 8px;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  background: #fafbfc;
  transition: border-color 0.15s, background 0.15s;
}
.editor.editing {
  border-color: #409eff;
  background: #f0f7ff;
}
.name-input :deep(.el-textarea__inner) {
  line-height: 1.5;
}
.editor-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.price-input {
  flex: 1 1 0;
  width: auto;
  min-width: 80px;
}
.qty-input {
  width: 92px;
  flex: none;
}
.submit-btn,
.cancel-btn {
  flex: none;
  margin-left: 0;
}
.name-text {
  display: block;
  /* 完整显示长名称：自动换行、不截断、不省略 */
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
  line-height: 1.5;
}
:deep(.el-table__body tr.editing-row > td.el-table__cell) {
  background: #ecf5ff;
}
</style>
