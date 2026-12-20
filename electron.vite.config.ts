import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

/**
 * 生产构建收紧 CSP：去掉开发期 Vite HMR 才需要的 ws:/wss: 连接权限。
 * 应用完全离线，生产页面不需要任何 WebSocket 连接。
 */
const strictProdCsp = () => ({
  name: 'strict-prod-csp',
  apply: 'build' as const,
  transformIndexHtml(html: string): string {
    return html.replace(/(connect-src 'self' file:) ws: wss:/, '$1')
  }
})

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['papaparse', 'xlsx', 'iconv-lite'] })],
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts') }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') }
      }
    }
  },
  renderer: {
    plugins: [vue(), strictProdCsp()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@': resolve('src/renderer/src')
      }
    },
    // 分配算法 Worker 以 ES Module 形式输出，配合 new Worker(new URL(...), { type: 'module' })
    worker: {
      format: 'es'
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') }
      }
    }
  }
})
