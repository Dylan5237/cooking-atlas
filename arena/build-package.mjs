/**
 * 组装参赛交付物：
 *   .arena-out/agent/        -> agent.zip 内容
 *   .arena-out/product/      -> product.zip 内容（agent.zip + 4 项材料）
 *
 * 用法：node arena/build-package.mjs [--skip-materials | --prepare-source]
 */
import {cp, mkdir, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {dirname, join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import AdmZip from 'adm-zip'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outRoot = join(root, '.arena-out')
const agentDir = join(outRoot, 'agent')
const productDir = join(outRoot, 'product')
const mpDir = join(agentDir, 'miniprogram')
const skipMaterials = process.argv.includes('--skip-materials')
const sourceLock = join(root, 'arena', 'miniprogram-source', 'package-lock.json')

const REQUIRED_AGENT_FILES = [
  'agent.json', 'agent.js', 'package.json', 'data/demo-recipes.json', 'data/demo-profile.json', 'data/demo-request.json',
  'miniprogram/mini.project.json', 'miniprogram/app.json', 'miniprogram/source/package.json', 'miniprogram/source/package-lock.json',
]
const FORBIDDEN_PATTERNS = [
  /sk-[A-Za-z0-9]{16,}/, /DASHSCOPE_API_KEY\s*=\s*[^\s#]+/, /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/,
  /qr\.alipay\.com\/s4x/i, /mobilecodec\.alipay\.com\/show\.htm/i,
  /202100\d{10}/, // 拦截这一号段的支付宝 AppID，避免把参赛标识写进源码。
]

async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink()) throw new Error('发现符号链接：' + relative(root, path))
    if (entry.isDirectory()) out.push(...await walk(path))
    else out.push(path)
  }
  return out
}

async function copyDir(from, to, filter = () => true) {
  await cp(from, to, {recursive: true, filter: src => filter(src)})
}

async function prepareMiniprogramSource(source, requireLock) {
  await mkdir(source, {recursive: true})
  const app = join(root, 'apps', 'miniprogram')
  for (const name of ['src', 'config', 'babel.config.js', 'tsconfig.json', 'project.config.json', 'project.alipay.json']) {
    await cp(join(app, name), join(source, name), {recursive: true})
  }
  await mkdir(join(source, 'vendor'), {recursive: true})
  for (const pkg of ['shared', 'meal-engine', 'shopping-engine']) {
    const workspace = join(root, 'packages', pkg)
    const vendor = join(source, 'vendor', pkg)
    await copyDir(join(workspace, 'src'), join(vendor, 'src'))
    const manifest = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'))
    if (manifest.dependencies?.['@cooking-atlas/shared']) {
      manifest.dependencies['@cooking-atlas/shared'] = 'file:../shared'
    }
    delete manifest.scripts
    delete manifest.devDependencies
    await writeFile(join(vendor, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  }

  // npm 按随包 vendor 安装业务引擎，Taro 的编译配置会读取其源码。
  const pkg = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'))
  // 随包工程用于构建，仓库测试与测试依赖留在原工作区。
  delete pkg.scripts.test
  delete pkg.devDependencies.vitest
  for (const key of Object.keys(pkg.dependencies || {})) {
    if (key.startsWith('@cooking-atlas/')) pkg.dependencies[key] = 'file:vendor/' + key.split('/')[1]
  }
  await writeFile(join(source, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  if (requireLock) {
    if (!existsSync(sourceLock)) {
      throw new Error('缺少 arena/miniprogram-source/package-lock.json，请先生成独立源码锁文件')
    }
    const lock = JSON.parse(await readFile(sourceLock, 'utf8'))
    const lockedPackage = lock.packages?.['']
    for (const group of ['dependencies', 'devDependencies']) {
      if (!isDeepStrictEqual(lockedPackage?.[group], pkg[group])) {
        throw new Error('独立小程序源码的锁文件与依赖声明不一致，请更新 arena/miniprogram-source/package-lock.json')
      }
    }
  }
  if (existsSync(sourceLock)) await cp(sourceLock, join(source, 'package-lock.json'))

  await writeFile(join(source, '.env.example'), [
    '# 替换为已在支付宝小程序后台配置的 HTTPS 请求域名',
    'TARO_APP_AGENT_API_URL=https://your-demo-host.example.com',
    '',
  ].join('\n'), 'utf8')
  await writeFile(join(source, 'README.md'), [
    '# 料理图鉴 · 支付宝小程序源码（Taro + React + TypeScript）',
    '',
    '本目录包含独立的 npm 锁文件与 `vendor/` 业务引擎源码。使用 Node.js 22 或 24。',
    '',
    '如需使用「一句话配餐」，先复制 `.env.example` 为 `.env`，将 `TARO_APP_AGENT_API_URL`',
    '改为已在支付宝小程序后台配置的 HTTPS 请求域名。也可在运行构建命令前设置同名环境变量。',
    '留空时仍可浏览样例菜谱、手动配餐和生成采购清单。构建总是使用随包的样例家庭数据。',
    '',
    '```text',
    'npm ci',
    'npm run build:alipay',
    '```',
    '',
    '在支付宝开发者工具中导入新生成的 `dist-alipay/`，关联自己的支付宝小程序 AppID。',
    '修改请求域名后，请再次构建，再导入新的产物。',
    '',
  ].join('\n'), 'utf8')
}

async function prepareMiniprogram() {
  const dist = join(root, 'apps', 'miniprogram', 'dist-alipay')
  if (!existsSync(join(dist, 'app.json'))) {
    throw new Error('缺少支付宝构建产物：先运行 npm --workspace @cooking-atlas/miniprogram run build:alipay')
  }
  await rm(mpDir, {recursive: true, force: true})
  await copyDir(dist, mpDir)
  await prepareMiniprogramSource(join(mpDir, 'source'), true)

  // 小程序必要的后端源码 + 可直接运行的演示服务（不包含任何密钥）
  const server = join(mpDir, 'server')
  await mkdir(server, {recursive: true})
  await cp(join(outRoot, 'demo-server', 'server.js'), join(server, 'server.js'))
  await cp(join(outRoot, 'demo-server', 'Dockerfile'), join(server, 'Dockerfile'))
  await copyDir(join(outRoot, 'demo-server', 'data'), join(server, 'data'))
  await copyDir(join(outRoot, 'demo-server', 'h5'), join(server, 'h5'))
  await mkdir(join(server, 'src'), {recursive: true})
  await cp(join(root, 'arena', 'demo-server', 'server.ts'), join(server, 'src', 'server.ts'))
  await writeFile(join(server, 'README.md'), [
    '# 演示后端（H5 静态页 + /api/agent）',
    '',
    '与独立检测入口共用 `packages/family-agent` 的配餐工具链；只依赖 Node.js 22，无需数据库。',
    '',
    '```bash',
    'docker build -t cooking-atlas-arena-demo .',
    'docker run -d --name cooking-atlas-arena-demo -p 127.0.0.1:8091:8091 \\',
    '  -e DASHSCOPE_API_KEY \\',
    '  -e OPENAI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1 \\',
    '  -e AGENT_MODEL=qwen-plus cooking-atlas-arena-demo',
    '```',
    '',
    '密钥只放在运行环境变量中，不进入代码包。`h5/` 是体验版静态文件，`data/` 是参赛样例家庭数据。',
    '',
  ].join('\n'), 'utf8')

  await writeFile(join(mpDir, 'README.md'), [
    '# 吃什么呢 · 料理图鉴 / Cooking Atlas',
    '',
    '- 根目录：已构建的支付宝小程序（`mini.project.json`、`app.json`、`app.acss`、`pages/`），可直接用支付宝开发者工具打开。',
    '- `source/`：完整 Taro + React + TypeScript 源码、npm 锁文件及随包业务引擎。',
    '- `server/`：一句话配餐所需的演示后端（可独立 Docker 运行，密钥只从环境变量读取）。',
    '',
    '## 体验与发布状态',
    '',
    '支付宝小程序「吃什么呢」体验版 0.1.5 已上传并通过手机支付宝真机体验确认，未办理正式提审与上架。',
    '可直接用支付宝开发者工具打开本目录。预构建工程使用 https://cooking.hithot.com.cn，只加载样例家庭数据，端上不含模型密钥。',
    '如需重编，在 `source/` 按 README 配置 HTTPS 请求域名并构建，在开发者工具中关联自己的 AppID。',
    '评审体验权限、体验码获取方式及浏览器辅助入口见 `product.zip` 根目录的 `link.md`。',
    '',
    '## 智能体调用链',
    '',
    '「今日点菜」通过 `POST {TARO_APP_AGENT_API_URL}/api/agent` 获取候选菜单，模型可调用档案、检索和配餐工具。',
    '用户在「确认这桌菜单」调整人份与主食后，小程序按确认快照生成买菜清单。',
    '小程序端不持有模型密钥。',
    '',
  ].join('\n'), 'utf8')
}

async function writeAgentReadme() {
  await writeFile(join(agentDir, 'README.md'), [
    '# 料理图鉴 · 独立功能检测入口',
    '',
    '```bash',
    'node agent.js --version',
    'node agent.js --prompt "请执行一次完整的家庭配餐业务处理流程"',
    '```',
    '',
    '环境变量：`DASHSCOPE_API_KEY`（必填，评测环境注入）、`OPENAI_BASE_URL`（默认 DashScope 兼容模式）、',
    '`AGENT_MODEL`（默认 qwen-plus）、`AGENT_LOG_DIR`（日志目录）。',
    '',
    '执行内容：读取 `data/` 中的样例家庭与 14 道菜谱 → 千问模型通过工具调用完成',
    '「理解需求 → 检索菜谱 → 本地配餐 → 确认菜单 → 生成采购清单」→ 写 `result.json` 与 `agent.log`。',
    '自动检测模式按 --prompt 指示完成确认，不等待人工输入，不触发真实下单/支付。',
    '',
    '`agent.js` 为 esbuild 单文件打包，无外部运行依赖；`miniprogram/` 是完整支付宝小程序工程。',
    '',
  ].join('\n'), 'utf8')
}

async function scanSecrets(files) {
  for (const file of files) {
    if (/\.(png|jpg|jpeg|webp|gif|ico|woff2?|ttf|zip|mp4|pdf)$/i.test(file)) continue
    const text = await readFile(file, 'utf8')
    if (FORBIDDEN_PATTERNS.some(pattern => pattern.test(text))) {
      throw new Error(`交付物包含疑似密钥或受限支付宝标识：${relative(outRoot, file)}`)
    }
  }
}

async function zipDir(src, dest) {
  const zip = new AdmZip()
  const files = await walk(src)
  for (const file of files) {
    const entry = relative(src, file).split(sep).join('/')
    zip.addFile(entry, await readFile(file))
  }
  zip.writeZip(dest)
}

async function sha256(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex')
}

async function main() {
  if (process.argv.includes('--prepare-source')) {
    const source = join(outRoot, 'miniprogram-source')
    await prepareMiniprogramSource(source, false)
    console.log('独立小程序源码已生成：' + source)
    return
  }
  if (!existsSync(join(agentDir, 'agent.js'))) throw new Error('缺少 agent.js：先运行 node arena/build-agent.mjs')
  await prepareMiniprogram()
  await writeAgentReadme()

  for (const required of REQUIRED_AGENT_FILES) {
    if (!existsSync(join(agentDir, required))) throw new Error('agent 包缺少文件：' + required)
  }
  const files = await walk(agentDir)
  await scanSecrets(files)
  if (files.some(f => f.includes('node_modules'))) throw new Error('agent 包不应包含 node_modules')
  const agentBytes = (await Promise.all(files.map(f => stat(f).then(s => s.size)))).reduce((a, b) => a + b, 0)
  if (agentBytes > 100 * 1024 * 1024) throw new Error('agent 目录超过 100MB')

  await rm(productDir, {recursive: true, force: true})
  await mkdir(productDir, {recursive: true})
  await zipDir(agentDir, join(productDir, 'agent.zip'))

  if (!skipMaterials) {
    const materials = ['link.md', 'description.pdf', 'demo.mp4']
    for (const name of materials) {
      const from = join(root, 'arena', 'materials', name)
      if (!existsSync(from)) throw new Error('缺少作品材料：arena/materials/' + name)
      await cp(from, join(productDir, name))
    }
    const cover = ['cover.png', 'cover.jpg', 'cover.jpeg'].map(n => join(root, 'arena', 'materials', n)).find(p => existsSync(p))
    if (!cover) throw new Error('缺少作品封面：arena/materials/cover.png|jpg|jpeg')
    await cp(cover, join(productDir, cover.split(/[\\/]/).pop()))
  } else {
    console.warn('已跳过作品材料（--skip-materials），仅生成结构草稿')
  }

  const productFiles = await walk(productDir)
  await scanSecrets(productFiles)
  const productBytes = (await Promise.all(productFiles.map(f => stat(f).then(s => s.size)))).reduce((a, b) => a + b, 0)
  if (productBytes > 200 * 1024 * 1024) throw new Error('product 目录超过 200MB')
  await zipDir(productDir, join(outRoot, 'product.zip'))

  const agentZip = join(productDir, 'agent.zip')
  const productZip = join(outRoot, 'product.zip')
  const agentZipSize = (await stat(agentZip)).size
  const productZipSize = (await stat(productZip)).size
  if (agentZipSize > 100 * 1024 * 1024) throw new Error('agent.zip 超过 100MB')
  if (productZipSize > 200 * 1024 * 1024) throw new Error('product.zip 超过 200MB')

  const report = [
    '料理图鉴 · 参赛交付构建报告',
    `生成时间：${new Date().toISOString()}`,
    `agent.zip：${(agentZipSize / 1024 / 1024).toFixed(2)} MB  sha256=${await sha256(agentZip)}`,
    `product.zip：${(productZipSize / 1024 / 1024).toFixed(2)} MB  sha256=${await sha256(productZip)}`,
    `agent 目录文件数：${files.length}`,
    `product 目录文件数：${productFiles.length}`,
    '',
    'agent 根目录文件：',
    ...files.filter(f => relative(agentDir, f).split(/[\\/]/).length === 1).map(f => '  ' + relative(agentDir, f)),
    '',
  ].join('\n')
  await writeFile(join(outRoot, 'build-report.txt'), report, 'utf8')
  console.log(report)
  console.log('product.zip: ' + productZip)
}
main().catch(error => {
  console.error(error)
  process.exit(1)
})
