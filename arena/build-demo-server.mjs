/**
 * 构建公开演示服务：dist/demo-server/（server.js + 样例数据 + H5 构建 + Dockerfile）
 */
import {build} from 'esbuild'
import {cp, mkdir, rm} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const out = join(root, '.arena-out', 'demo-server')

async function main() {
  const h5 = join(root, 'apps', 'miniprogram', 'dist-h5')
  if (!existsSync(join(h5, 'index.html'))) {
    throw new Error('缺少 H5 构建产物：先运行 npm --workspace @cooking-atlas/miniprogram run build:h5:arena')
  }
  await rm(out, {recursive: true, force: true})
  await mkdir(out, {recursive: true})
  await build({
    entryPoints: [join(root, 'arena', 'demo-server', 'server.ts')],
    outfile: join(out, 'server.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'info',
  })
  await cp(join(root, 'arena', 'agent', 'data'), join(out, 'data'), {recursive: true})
  await cp(h5, join(out, 'h5'), {recursive: true})
  await cp(join(root, 'arena', 'demo-server', 'Dockerfile'), join(out, 'Dockerfile'))
  console.log('演示服务已生成：' + out)
}
main().catch(error => {
  console.error(error)
  process.exit(1)
})
