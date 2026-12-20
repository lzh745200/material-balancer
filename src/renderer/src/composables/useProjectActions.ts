import { ElMessage, ElMessageBox } from 'element-plus'
import type { ImportMaterialsResult, ImportPeopleResult } from '@shared/types'
import { MAX_UNITS } from '@shared/types'
import { useProjectStore } from '@/stores/project'
import { useGenerate } from '@/composables/useGenerate'
import { buildPersonRows } from '@/print/rows'
import { buildPrintHtml, planPrint } from '@/print/buildPrintHtml'
import { buildDetailCsv } from '@/utils/csvExport'
import { buildXlsxWorkbook } from '@/utils/xlsxExport'
import { formatDateTime } from '@/utils/format'

/**
 * 项目级用户动作（新建/打开/保存/导入/导出/打印等）。
 * 工具栏按钮、应用菜单快捷键与拖拽打开共用同一实现，保证行为一致。
 */
export function useProjectActions() {
  const store = useProjectStore()
  const { generate } = useGenerate()

  const projectJson = () => JSON.stringify(store.exportProject())

  function confirmDiscard(message: string): Promise<boolean> {
    if (!store.dirty) return Promise.resolve(true)
    return ElMessageBox.confirm(message, '提示', {
      confirmButtonText: '继续',
      cancelButtonText: '取消',
      type: 'warning'
    })
      .then(() => true)
      .catch(() => false)
  }

  /** 用户已明确丢弃旧项目后，清除可能比新项目更早写入的恢复草稿 */
  async function clearDiscardedDraft(): Promise<void> {
    try {
      const res = await window.api.saveDraft('')
      if (!res?.ok) ElMessage.warning(`旧草稿清理失败：${res?.error || '未知错误'}`)
    } catch (err) {
      ElMessage.warning(`旧草稿清理失败：${(err as Error).message}`)
    }
  }

  async function onNew(): Promise<void> {
    const ok = await confirmDiscard('当前项目尚未保存，新建后将丢弃这些修改。确定继续吗？')
    if (!ok) return
    store.newProject()
    await clearDiscardedDraft()
  }

  async function afterOpen(res: { path?: string; error?: string }): Promise<void> {
    if (res.error) {
      ElMessage.error(res.error || '打开文件失败')
      return
    }
    ElMessage.success(`已打开：${res.path}`)
  }

  async function onOpen(): Promise<void> {
    const ok = await confirmDiscard('当前项目尚未保存，打开其他项目将丢失未保存的修改。确定继续吗？')
    if (!ok) return
    const res = await window.api.openProject()
    if (res.canceled) return
    if (res.error || !res.data) {
      ElMessage.error(res.error || '打开文件失败')
      return
    }
    try {
      store.loadProject(res.data, res.path ?? null)
    } catch (err) {
      ElMessage.error((err as Error).message || '打开文件失败')
      return
    }
    await clearDiscardedDraft()
    await afterOpen(res)
  }

  /** 按路径打开（最近文件 / 拖拽），失败时从最近列表移除 */
  async function onOpenByPath(path: string): Promise<void> {
    const ok = await confirmDiscard('当前项目尚未保存，打开其他项目将丢失未保存的修改。确定继续吗？')
    if (!ok) return
    const res = await window.api.openProjectByPath(path)
    if (res.error || !res.data) {
      ElMessage.error(res.error || `无法打开：${path}`)
      await window.api.removeRecent(path).catch(() => undefined)
      return
    }
    try {
      store.loadProject(res.data, res.path ?? null)
    } catch (err) {
      ElMessage.error((err as Error).message || '打开文件失败')
      return
    }
    await clearDiscardedDraft()
    await afterOpen(res)
  }

  /**
   * 保存回包只对发起保存时的快照负责。若等待磁盘/对话框期间又有编辑，
   * 更新路径但保留 dirty，并保留恢复草稿，不能把新修改误标为已保存。
   */
  async function finishSave(content: string, res: { path?: string; error?: string }): Promise<void> {
    const savedPath = res.path ?? store.filePath
    if (!savedPath) {
      ElMessage.error('保存失败：未获得目标文件路径')
      return
    }
    store.markSaved(savedPath)
    if (projectJson() !== content) {
      store.dirty = true
      ElMessage.warning(`已保存到 ${savedPath}，但保存期间的新修改尚未保存`)
      return
    }
    try {
      const draft = await window.api.saveDraft('')
      if (!draft?.ok) ElMessage.warning(`项目已保存，但恢复草稿清理失败：${draft?.error || '未知错误'}`)
    } catch (err) {
      ElMessage.warning(`项目已保存，但恢复草稿清理失败：${(err as Error).message}`)
    }
    ElMessage.success(`已保存到：${savedPath}`)
  }

  async function onSave(): Promise<void> {
    if (!store.filePath) return onSaveAs()
    const content = projectJson()
    const res = await window.api.saveProjectToPath(store.filePath, content)
    if (res.error) {
      ElMessage.error(`保存失败：${res.error}`)
      return
    }
    await finishSave(content, res)
  }

  async function onSaveAs(): Promise<void> {
    const content = projectJson()
    const res = await window.api.saveProjectAs(content, `${store.defaultFileName}.mproj`)
    if (res.canceled) return
    if (res.error) {
      ElMessage.error(`保存失败：${res.error}`)
      return
    }
    await finishSave(content, res)
  }

  /** 导入结果入 store（对话框与拖拽共用） */
  function applyImportMaterials(res: ImportMaterialsResult): void {
    const warnings = (res.warnings ?? []).slice(0, 3)
    if (res.materials.length === 0) {
      // 没有任何有效数据时同样要展示解析提示（例如整个工作表超限被跳过），
      // 否则用户只看到一句笼统的格式说明，无从定位问题
      for (const w of warnings) ElMessage.warning(`解析提示：${w}`)
      ElMessage.warning(
        `未解析到有效数据${res.skipped > 0 ? `（跳过 ${res.skipped} 行无效数据）` : ''}。CSV 需要「名称,单价,数量」列（有表头或无表头均可），数量列可省略（默认 1）。`
      )
      return
    }
    const addUnits = res.materials.reduce(
      (acc, m) => acc + Math.max(1, Math.floor(m.quantity || 1)),
      0
    )
    if (store.wouldExceedUnitLimit(addUnits)) {
      ElMessage.error(`导入后物资总件数将超过上限（${MAX_UNITS}），请精简后再导入。`)
      return
    }
    try {
      store.addImportedMaterials(res.materials)
    } catch (err) {
      ElMessage.error((err as Error).message)
      return
    }
    ElMessage.success(
      `已导入 ${res.materials.length} 种物资${res.skipped > 0 ? `，跳过 ${res.skipped} 行无效数据` : ''}`
    )
    for (const w of warnings) ElMessage.warning(`解析提示：${w}`)
  }

  function applyImportPeople(res: ImportPeopleResult): void {
    if (res.names.length === 0) {
      for (const w of (res.warnings ?? []).slice(0, 3)) ElMessage.warning(`解析提示：${w}`)
      ElMessage.warning(
        res.warnings?.length
          ? '人员文件解析存在问题，未导入任何姓名。请根据上方提示检查文件格式后重试。'
          : '未解析到有效姓名。请确保文件每行一个姓名。'
      )
      return
    }
    for (const w of (res.warnings ?? []).slice(0, 3)) ElMessage.warning(`解析提示：${w}`)
    const before = store.people.length
    try {
      store.addImportedPeople(res.names)
    } catch (err) {
      ElMessage.error((err as Error).message || '导入人员失败')
      return
    }
    const added = store.people.length - before
    if (added === 0) {
      ElMessage.warning('文件中的姓名均已存在，未新增人员')
      return
    }
    ElMessage.success(`已导入 ${added} 名人员（重复姓名已忽略）`)
  }

  async function onImportMaterials(): Promise<void> {
    const res = await window.api.importMaterials()
    if (res.canceled) return
    if (res.error) {
      ElMessage.error(`导入失败：${res.error}`)
      return
    }
    applyImportMaterials(res)
  }

  async function onImportMaterialsByPath(path: string): Promise<void> {
    const res = await window.api.importMaterialsFromPath(path)
    if (res.error) {
      ElMessage.error(`导入失败：${res.error}`)
      return
    }
    applyImportMaterials(res)
  }

  async function onImportPeople(): Promise<void> {
    const res = await window.api.importPeople()
    if (res.canceled) return
    if (res.error) {
      ElMessage.error(`导入失败：${res.error}`)
      return
    }
    applyImportPeople(res)
  }

  async function onImportPeopleByPath(path: string): Promise<void> {
    const res = await window.api.importPeopleFromPath(path)
    if (res.error) {
      ElMessage.error(`导入失败：${res.error}`)
      return
    }
    applyImportPeople(res)
  }

  function requireScheme(): boolean {
    if (!store.activeScheme) {
      ElMessage.warning('请先点击「生成分配方案」')
      return false
    }
    return true
  }

  /** 分给「已排除（不参与分配）」人员的件数：导出时会被省略，需提前告警 */
  function excludedAssignedCount(): number {
    const scheme = store.activeScheme
    if (!scheme) return 0
    const excluded = new Set(store.people.filter((p) => p.active === false).map((p) => p.id))
    if (!excluded.size) return 0
    return store.units.filter((u) => excluded.has(scheme.assignment[u.unitId])).length
  }

  /** 当前方案 + 参与人员 → 打印/导出行数据（PDF / Excel / CSV 共用同一口径） */
  function buildRows() {
    return buildPersonRows(
      store.people.filter((p) => p.active !== false),
      store.units,
      store.activeScheme!.assignment
    )
  }

  /**
   * 导出/打印前的一致性确认：
   * - 未分配件（池中或指向已删除人员/物资）不会进入表格；
   * - 方案与物资清单不一致（新增/删除物资或数量变化）；
   * - 分给已排除人员的件会被省略。
   * 三者互相独立，必须逐项检查（允许剩余模式下 isStale 为 false 但仍有池中件）。
   */
  async function confirmStale(): Promise<boolean> {
    const unassigned = store.unassignedCount
    const omitted = excludedAssignedCount()
    if (!store.isStale && unassigned === 0 && omitted === 0) return true
    let detail = ''
    if (unassigned > 0) {
      detail = `当前方案还有 ${unassigned} 件物资未分配（在未分配池中，或指向已删除的人员/物资），导出的表格不会包含这些物资。`
    } else if (store.isStale) {
      detail =
        '当前方案与当前物资清单不一致（引用了已不存在的物资件，或有新物资尚未纳入方案），导出内容可能与实际库存不符。'
    }
    if (omitted > 0) {
      detail += `${detail ? ' ' : ''}另有 ${omitted} 件物资分给了已排除（不参与分配）的人员，导出时会被省略。`
    }
    return ElMessageBox.confirm(`${detail}仍要继续导出吗？`, '提示', {
      confirmButtonText: '继续导出',
      cancelButtonText: '取消',
      type: 'warning'
    })
      .then(() => true)
      .catch(() => false)
  }

  function buildHtml(rows = buildRows()): string {
    return buildPrintHtml({
      title: store.title,
      issuer: store.issuer,
      remark: store.remark,
      currency: store.currency,
      rows,
      generatedAt: formatDateTime(new Date()),
      densityMode: store.printDensityMode
    })
  }

  function planRows(rows: ReturnType<typeof buildRows>) {
    return planPrint(
      rows,
      store.currency,
      store.remark.trim().length > 0,
      store.printDensityMode
    )
  }

  async function onExportPdf(): Promise<void> {
    if (!requireScheme()) return
    if (!(await confirmStale())) return
    const rows = buildRows()
    // 内容确实放不进一页时强制附加页码（表头由模板 <thead> 每页自动重复），
    // 避免多页表格出现无页码、难以核对的问题；单页时仍尊重用户设置。
    const plan = planRows(rows)
    const withPageNumbers = store.printPageNumbers || !plan.singlePage
    if (!plan.singlePage && !store.printPageNumbers) {
      ElMessage.info(`内容约 ${plan.estimatedPages} 页，已自动附加页码并逐页重复表头。`)
    }
    if (plan.density === 'ultra') {
      ElMessage.info(
        '为放进单页已自动使用极小字号（约 6.4pt）；可在「打印预览」中切换为「优先可读」。'
      )
    }
    const res = await window.api.exportPdf(
      buildHtml(rows),
      `${store.defaultFileName}.pdf`,
      withPageNumbers
    )
    if (res.canceled) return
    if (res.error) {
      ElMessage.error(`导出 PDF 失败：${res.error}`)
      return
    }
    const path = res.path!
    ElMessageBox.alert(`PDF 已保存到：${path}`, '导出成功', {
      confirmButtonText: '打开所在文件夹',
      cancelButtonText: '关闭',
      distinguishCancelAndClose: true
    })
      .then(() => window.api.revealPath(path))
      .catch(() => undefined)
  }

  async function onExportXlsx(): Promise<void> {
    if (!requireScheme()) return
    if (!(await confirmStale())) return
    const data = buildXlsxWorkbook(buildRows(), store.title, store.currency)
    const res = await window.api.exportXlsx(data, `${store.defaultFileName}.xlsx`)
    if (res.canceled) return
    if (res.error) {
      ElMessage.error(`导出 Excel 失败：${res.error}`)
      return
    }
    ElMessage.success(`Excel 已保存到：${res.path}`)
  }

  async function onDownloadTemplate(): Promise<void> {
    const res = await window.api.exportTemplate()
    if (res.canceled) return
    if (res.error) {
      ElMessage.error(`下载模板失败：${res.error}`)
      return
    }
    ElMessage.success(`模板已保存到：${res.path}`)
  }

  async function onPrint(): Promise<void> {
    if (!requireScheme()) return
    if (!(await confirmStale())) return
    const res = await window.api.printHtml(buildHtml())
    if (res?.error) ElMessage.error(`打印失败：${res.error}`)
  }

  async function onExportCsv(): Promise<void> {
    if (!requireScheme()) return
    if (!(await confirmStale())) return
    const res = await window.api.exportCsv(
      buildDetailCsv(buildRows()),
      `${store.defaultFileName}.csv`
    )
    if (res.canceled) return
    if (res.error) {
      ElMessage.error(`导出 CSV 失败：${res.error}`)
      return
    }
    ElMessage.success(`CSV 已保存到：${res.path}`)
  }

  /**
   * 统一兜底：IPC 被拒绝 / 对话框异常等会以 Promise rejection 形式返回，
   * 若不捕获就是「点了没反应也不报错」。这里统一转成可见的错误提示。
   */
  function guard<A extends unknown[]>(
    fn: (...args: A) => Promise<void>,
    label: string
  ): (...args: A) => Promise<void> {
    return async (...args: A): Promise<void> => {
      try {
        await fn(...args)
      } catch (err) {
        ElMessage.error(`${label}失败：${(err as Error).message || '未知错误'}`)
      }
    }
  }

  return {
    generate,
    onNew: guard(onNew, '新建项目'),
    onOpen: guard(onOpen, '打开项目'),
    onOpenByPath: guard(onOpenByPath, '打开项目'),
    onSave: guard(onSave, '保存项目'),
    onSaveAs: guard(onSaveAs, '保存项目'),
    onImportMaterials: guard(onImportMaterials, '导入物资'),
    onImportMaterialsByPath: guard(onImportMaterialsByPath, '导入物资'),
    onImportPeople: guard(onImportPeople, '导入人员'),
    onImportPeopleByPath: guard(onImportPeopleByPath, '导入人员'),
    onExportPdf: guard(onExportPdf, '导出 PDF'),
    onExportXlsx: guard(onExportXlsx, '导出 Excel'),
    onDownloadTemplate: guard(onDownloadTemplate, '下载模板'),
    onPrint: guard(onPrint, '打印'),
    onExportCsv: guard(onExportCsv, '导出 CSV')
  }
}

export type ProjectActions = ReturnType<typeof useProjectActions>

/** 应用菜单 / 快捷键动作分发（App.vue 挂载时订阅） */
export function dispatchMenuAction(action: string, actions: ProjectActions): void {
  const store = useProjectStore()
  switch (action) {
    case 'new':
      void actions.onNew()
      break
    case 'open':
      void actions.onOpen()
      break
    case 'save':
      void actions.onSave()
      break
    case 'save-as':
      void actions.onSaveAs()
      break
    case 'print':
      void actions.onPrint()
      break
    case 'undo':
      store.undo()
      break
    case 'redo':
      store.redo()
      break
  }
}
