import * as path from 'path'
import { defineConfig } from '@tarojs/cli'

// 工作区和独立源码包里的业务引擎直接提供 TypeScript 源码。
const sharedSources = [
  path.resolve(__dirname, '../../../packages'),
  path.resolve(__dirname, '../vendor'),
]
const agentApiUrl = process.env.TARO_APP_AGENT_API_URL?.trim() || ''
// Windows 下 webpack 的 resource 路径可能使用大写盘符，而 path.resolve 保留当前工作目录的盘符大小写；
// 用归一化后的前缀匹配，避免构建结果依赖从哪个盘符大小写的 shell 启动。
const sharedSourceMatchers = sharedSources.map(dir => {
  const prefix = dir.replace(/\\/g, '/').toLowerCase()
  return (filename: string) => filename.replace(/\\/g, '/').toLowerCase().startsWith(prefix)
})

if (process.env.TARO_ENV === 'alipay' && agentApiUrl &&
    (!URL.canParse(agentApiUrl) || new URL(agentApiUrl).protocol !== 'https:')) {
  throw new Error('支付宝小程序的 TARO_APP_AGENT_API_URL 必须是完整的 HTTPS 地址')
}

export default defineConfig({
  projectName: 'cooking-atlas',
  date: '2026-11-16',
  designWidth: 750,
  deviceRatio: { 640: 2.34 / 2, 750: 1, 828: 1.81 / 2 },
  sourceRoot: 'src',
  // 支付宝构建输出到独立目录，避免覆盖微信产物；未显式指定时保持原行为（dist）。
  outputRoot: process.env.TARO_OUTPUT_ROOT || 'dist',
  // Taro 先读 .env，再加载此配置。即使没有 .env，也替换浏览器和小程序中的环境变量引用。
  defineConstants: {
    'process.env.TARO_APP_DEMO_MODE': JSON.stringify(process.env.TARO_APP_DEMO_MODE || 'false'),
    'process.env.TARO_APP_AGENT_API_URL': JSON.stringify(agentApiUrl),
    'process.env.TARO_APP_API_BASE_URL': JSON.stringify(process.env.TARO_APP_API_BASE_URL?.trim() || ''),
  },
  framework: 'react',
  compiler: { type: 'webpack5', prebundle: { enable: false } },
  // 静默 sass @import 弃用提示（Dart Sass 2.x 写法迁移前不阻塞构建）
  sassLoaderOption: { sassOptions: { silenceDeprecations: ['import'] } },
  h5: {
    publicPath: '/',
    staticDirectory: 'static',
    router: { mode: 'hash' },
    esnextModules: ['@cooking-atlas'],
    devServer: { port: 10086, client: { overlay: { errors: true, warnings: false } } },
    compile: { include: sharedSourceMatchers },
  },
  mini: {
    postcss: { pxtransform: { enable: true } },
    compile: { include: sharedSourceMatchers },
  }
})
