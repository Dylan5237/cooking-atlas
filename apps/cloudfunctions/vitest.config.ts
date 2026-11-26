import {defineConfig} from 'vitest/config'

// 与 apps/miniprogram 的配置保持一致：缓存目录固定在工作区内，串行执行。
// 本机系统 Temp 存在访问限制，默认临时缓存会让 SSR 转换缓存写入失败、测试静默不被收集。
export default defineConfig({
  cacheDir: './node_modules/.vitest',
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false
  }
})
