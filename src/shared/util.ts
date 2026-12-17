/**
 * 主进程 / 渲染层 / 测试共用的纯函数小工具。
 * 金额四舍五入与文本截断必须全项目同一口径，避免各处各写一份后漂移。
 */

/** 四舍五入到两位小数（金额口径统一入口） */
export function round2(v: number): number {
  return Math.round(v * 100) / 100
}

/**
 * 按 Unicode 码点截断文本，避免把代理对（emoji 等）截成半个字符。
 * 只有超长时才做 Array.from，避免对超长外部文本做不必要的整串展开。
 */
export function clipText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return Array.from(value.slice(0, maxChars * 2)).slice(0, maxChars).join('')
}

/** 单行名称规范化：去首尾空白，并把换行/制表符折叠为空格（名称列不允许跨行） */
export function normalizeName(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').trim()
}
