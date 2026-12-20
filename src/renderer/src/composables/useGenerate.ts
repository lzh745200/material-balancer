import { ElMessage } from 'element-plus'
import type { AutoStrategy } from '@/algorithms'
import { useProjectStore } from '@/stores/project'
import { formatMoney } from '@/utils/format'

/**
 * 生成方案并统一反馈。工具栏与结果面板共用，
 * 避免「生成 + 提示」逻辑在两处漂移（此前超差提示会重复弹两次）。
 * 计算在 Web Worker 中进行（无 Worker 环境自动降级同步），期间界面可显示进度并取消。
 */
export function useGenerate(): {
  generate: (strategy: AutoStrategy) => Promise<boolean>
  cancel: () => void
} {
  const store = useProjectStore()

  const generate = async (strategy: AutoStrategy): Promise<boolean> => {
    let applied: boolean
    try {
      applied = await store.generateAllocationAsync(strategy)
    } catch (err) {
      ElMessage.error((err as Error).message || '生成方案失败')
      return false
    }
    if (!applied) return false
    const stats = store.stats
    if (stats) {
      ElMessage.success(
        `方案已生成：最大差值 ${formatMoney(stats.diff, store.currency)}（平均 ${formatMoney(stats.avg, store.currency)}）`
      )
    }
    if (store.unassignedCount > 0) {
      ElMessage.info(`${store.unassignedCount} 件物资留在未分配池，可拖拽给人员或继续保留`)
    }
    // 超差详情由结果面板的常驻 alert 呈现，这里只提醒一次，不再弹模态框
    if (store.overDiffWarning) {
      ElMessage.warning('价值差仍超过平均价值的 10%，可能存在单件价值过高的物资，建议手动微调。')
    }
    return true
  }

  const cancel = (): void => {
    if (!store.generating) return
    store.cancelGeneration()
    ElMessage.info('已取消计算')
  }

  return { generate, cancel }
}
