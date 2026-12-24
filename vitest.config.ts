import { resolve } from 'path'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@': resolve(__dirname, 'src/renderer/src')
    }
  },
  test: {
    include: ['tests/**/*.spec.ts'],
    // 使用 worker_threads 池（代码经内存 RPC 传给 worker）。
    // 默认 forks 池会开启 cacheFs 把模块写入临时目录，同一模块二次 fetch 时重写正被其他子进程
    // 读取的文件，在 Windows 上间歇性 EPERM 并导致整份测试文件漏跑（实测失败率约 40%）。
    pool: 'threads'
  }
})
