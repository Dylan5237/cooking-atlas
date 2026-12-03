import {build} from 'esbuild'
import {mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

// 把 apps/cloudfunctions/src 下的入口打包成可部署的云函数目录。
// 产物放在 apps/miniprogram/cloudfunctions/：project.config.json 的 cloudfunctionRoot
// 相对于小程序项目根，必须在它里面才能被开发者工具识别；miniprogramRoot 是 dist/，
// 所以产物不会被打进小程序包。
// wx-server-sdk 不打包，写进函数的 package.json，由云端安装。

const here = dirname(fileURLToPath(import.meta.url))
const outRoot = resolve(here, '../miniprogram/cloudfunctions')

const entries = {
  'atlas-api': 'src/api/index.ts',
  'atlas-upload': 'src/upload/index.ts',
  'atlas-ai': 'src/ai/index.ts'
}

// 探针只在联调前验证环境时用，验证完连同源码一起删掉。
if (process.argv.includes('--with-probe')) entries['atlas-probe'] = 'src/probe/index.ts'

const functionPackage = (name) => ({
  name,
  version: '1.0.0',
  private: true,
  main: 'index.js',
  dependencies: {'wx-server-sdk': '^4.0.2'}
})

for (const [name, entry] of Object.entries(entries)) {
  const outDir = join(outRoot, name)
  rmSync(outDir, {recursive: true, force: true})
  mkdirSync(outDir, {recursive: true})
  await build({
    entryPoints: [join(here, entry)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node16',
    external: ['wx-server-sdk'],
    outfile: join(outDir, 'index.js'),
    logLevel: 'info'
  })
  writeFileSync(join(outDir, 'package.json'), JSON.stringify(functionPackage(name), null, 2) + '\n')
}
