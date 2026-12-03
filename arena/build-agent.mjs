/**
 * 构建独立功能检测代码包：dist/agent/
 * 产物根目录即 agent.zip 的内容：agent.json、agent.js、package.json、data/、miniprogram/
 */
import {build} from 'esbuild'
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outRoot = join(root, '.arena-out')
const agentOut = join(outRoot, 'agent')

async function main() {
  await rm(agentOut, {recursive: true, force: true})
  await mkdir(agentOut, {recursive: true})

  await build({
    entryPoints: [join(root, 'arena', 'agent', 'agent-entry.ts')],
    outfile: join(agentOut, 'agent.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'info',
  })

  await cp(join(root, 'arena', 'agent', 'agent.json'), join(agentOut, 'agent.json'))
  await cp(join(root, 'arena', 'agent', 'package.json'), join(agentOut, 'package.json'))
  await cp(join(root, 'arena', 'agent', 'data'), join(agentOut, 'data'), {recursive: true})
  await cp(join(root, 'arena', 'agent', 'agent-entry.ts'), join(agentOut, 'agent-entry.source.ts'))

  const manifest = JSON.parse(await readFile(join(agentOut, 'agent.json'), 'utf8'))
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error('agent.json version 必须是 x.y.z')
  if (manifest.runtime !== 'node') throw new Error('agent.json runtime 必须是 node')
  const pkg = JSON.parse(await readFile(join(agentOut, 'package.json'), 'utf8'))
  if (pkg.version !== manifest.version) throw new Error('package.json 与 agent.json 版本不一致')

  const stat = await import('node:fs/promises').then(fs => fs.stat(join(agentOut, 'agent.js')))
  console.log(`agent.js 已生成：${(stat.size / 1024).toFixed(1)} KB；版本 ${manifest.version}`)
}
main().catch(error => {
  console.error(error)
  process.exit(1)
})
