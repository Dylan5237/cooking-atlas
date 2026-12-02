/**
 * 组装参赛交付物：
 *   .arena-out/agent/        -> agent.zip 内容
 *   .arena-out/product/      -> product.zip 内容（agent.zip + 4 项材料）
 *
 * 用法：node arena/build-package.mjs [--skip-materials]
 */
import {cp, mkdir, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {dirname, join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import AdmZip from 'adm-zip'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outRoot = join(root, '.arena-out')
const agentDir = join(outRoot, 'agent')
const productDir = join(outRoot, 'product')
const mpDir = join(agentDir, 'miniprogram')
const skipMaterials = process.argv.includes('--skip-materials')

const REQUIRED_AGENT_FILES = ['agent.json', 'agent.js', 'package.json', 'data/demo-recipes.json', 'data/demo-profile.json', 'data/demo-request.json', 'miniprogram/mini.project.json', 'miniprogram/app.json', 'miniprogram/source/package.json']
const FORBIDDEN_PATTERNS = [/sk-[A-Za-z0-9]{16,}/, /DASHSCOPE_API_KEY\s*=\s*[^\s#]+/, /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/]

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

function patchText(text, pairs) {
  let out = text
  for (const [from, to] of pairs) {
    if (!out.includes(from)) throw new Error(`patch 目标不存在：${from}`)
    out = out.split(from).join(to)
  }
  return out
}

async function prepareMiniprogram() {
  await rm(mpDir, {recursive: true, force: true})
  await mkdir(mpDir, {recursive: true})
  const dist = join(root, 'apps', 'miniprogram', 'dist-alipay')
  if (!existsSync(join(dist, 'app.json'))) throw new Error('缺少支付宝构建产物：先运行 npm run build:alipay:arena')
  // 根目录 = 可直接用支付宝开发者工具打开的完整小程序工程（已构建）
  await copyDir(dist, mpDir)

  const source = join(mpDir, 'source')
  await mkdir(source, {recursive: true})
  const app = join(root, 'apps', 'miniprogram')
  for (const name of ['src', 'config', 'babel.config.js', 'tsconfig.json', 'project.config.json', 'project.alipay.json']) {
    await cp(join(app, name), join(source, name), {recursive: true})
  }
  await mkdir(join(source, 'vendor'), {recursive: true})
  for (const pkg of ['shared', 'meal-engine', 'shopping-engine']) {
    await copyDir(join(root, 'packages', pkg, 'src'), join(source, 'vendor', pkg, 'src'))
    await cp(join(root, 'packages', pkg, 'package.json'), join(source, 'vendor', pkg, 'package.json'))
  }

  // Taro 源码包：workspace 依赖改为随包 vendor，编译 include 指向 vendor。
  const pkgPath = join(source, 'package.json')
  const pkg = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'))
  for (const key of Object.keys(pkg.dependencies || {})) {
    if (key.startsWith('@cooking-atlas/')) pkg.dependencies[key] = 'file:vendor/' + key.split('/')[1]
  }
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  for (const engine of ['meal-engine', 'shopping-engine']) {
    const vendorPkgPath = join(source, 'vendor', engine, 'package.json')
    const vendorPkg = JSON.parse(await readFile(vendorPkgPath, 'utf8'))
    if (vendorPkg.dependencies?.['@cooking-atlas/shared']) vendorPkg.dependencies['@cooking-atlas/shared'] = 'file:../shared'
    await writeFile(vendorPkgPath, JSON.stringify(vendorPkg, null, 2) + '\n', 'utf8')
  }
  const configPath = join(source, 'config', 'index.ts')
  const config = await readFile(configPath, 'utf8')
  await writeFile(configPath, patchText(config, [
    ["path.resolve(__dirname, '../../../packages')", "path.resolve(__dirname, '../vendor')"],
    ["path.resolve(__dirname, '../../../node_modules/@cooking-atlas')", "path.resolve(__dirname, '../vendor')"],
  ]), 'utf8')

  await writeFile(join(source, '.env.example'), [
    '# 支付宝小程序构建变量',
    'TARO_APP_DEMO_MODE=true',
    'TARO_APP_AGENT_API_URL=https://your-demo-host.example.com',
    '',
  ].join('\n'), 'utf8')
  await writeFile(join(source, 'README.md'), [
    '# 料理图鉴 · 支付宝小程序源码（Taro + React + TypeScript）',
    '',
    '本目录是独立的 Taro 工程，业务引擎已放在 `vendor/`，不依赖原 monorepo。',
    '',
    '```bash',
    'npm install',
    'npm run build:alipay   # 输出 dist-alipay/',
    '```',
    '',
    '构建前在 `.env` 中设置：',
    '- `TARO_APP_DEMO_MODE=true`：使用随包样例家庭数据，不连接真实家庭数据库。',
    '- `TARO_APP_AGENT_API_URL=https://你的演示服务域名`：一句话配餐的智能体后端。',
    '',
    '支付宝开发者工具打开 `dist-alipay/`（或本包根目录的同名构建产物），',
    '在 `mini.project.json` / 项目设置中填入你自己的支付宝小程序 AppID，',
    '并把演示服务域名加入「小程序 → 开发设置 → 服务器域名」白名单。',
    '',
  ].join('\n'), 'utf8')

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
    '# 料理图鉴 · 支付宝小程序工程',
    '',
    '- 根目录：已构建的支付宝小程序（`mini.project.json`、`app.json`、`app.acss`、`pages/`），可直接用支付宝开发者工具打开。',
    '- `source/`：完整 Taro + React + TypeScript 源码与构建配置，`vendor/` 内含使用的业务引擎。',
    '- `server/`：一句话配餐所需的演示后端（可独立 Docker 运行，密钥只从环境变量读取）。',
    '',
    '## 体验与发布状态',
    '',
    '当前提交为「待发布体验版」：代码与构建产物齐全，尚未使用参赛者支付宝账号上传/提审。',
    '发布步骤：填入自己的 AppID → 支付宝开发者工具导入根目录 → 上传 → 生成体验版二维码 → 提审。',
    '可公网访问的 H5 体验入口见 product.zip 根目录 `link.md`。',
    '',
    '## 智能体调用链',
    '',
    '小程序「点菜」页输入一句话 → `POST {TARO_APP_AGENT_API_URL}/api/agent` → 千问模型工具调用',
    '（检索图鉴 / 读取家庭档案 / 本地配餐引擎 / 用户确认后生成采购清单）。',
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
    if ((await stat(file)).size > 2 * 1024 * 1024) continue
    const text = await readFile(file, 'utf8').catch(() => '')
    for (const pattern of FORBIDDEN_PATTERNS) {
      const match = text.match(pattern)
      if (match) throw new Error(`疑似密钥写入交付物：${relative(agentDir, file)} -> ${match[0].slice(0, 12)}…`)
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
