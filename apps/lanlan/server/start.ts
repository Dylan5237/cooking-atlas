import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app'
import { defaultBackupDirectory, defaultDatabasePath, startupBackup } from './backup'

function parseBooleanFlag(value: string | undefined): boolean {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on'
}

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dbPath = defaultDatabasePath()
const host = process.env.LANLAN_HOST?.trim() || '127.0.0.1'
const rawPort = process.env.LANLAN_PORT?.trim() || '4318'
const port = Number(rawPort)
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`LANLAN_PORT 配置无效: ${rawPort}`)
  process.exit(1)
}
const setupCode = process.env.LANLAN_SETUP_CODE?.trim() || undefined
const secureCookie = parseBooleanFlag(process.env.LANLAN_SECURE_COOKIE)
const distDir = path.join(appDir, 'dist')

// 安装脚本固定启用安全 Cookie。配置丢失时不能悄悄退回本地多店测试模式。
if (secureCookie || !['127.0.0.1', '::1', 'localhost'].includes(host)) {
  if (!setupCode || setupCode.length < 16) {
    console.error('对外服务需要至少 16 位随机开店码 LANLAN_SETUP_CODE，已停止启动。')
    process.exit(1)
  }
  if (dbPath === ':memory:') {
    console.error('对外服务必须使用持久化 LANLAN_DB，已停止启动。')
    process.exit(1)
  }
}

if (dbPath !== ':memory:') {
  try {
    const backup = await startupBackup(dbPath, defaultBackupDirectory(dbPath))
    if (backup) console.log(`启动备份已生成: ${backup}`)
  } catch (err) {
    console.error(`启动备份失败，已停止启动: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}

const app = await buildApp({
  dbPath,
  setupCode,
  secureCookie,
  distDir,
  singleRestaurant: setupCode !== undefined,
})

let closing = false
const shutdown = async () => {
  if (closing) return
  closing = true
  try {
    await app.close()
    process.exit(0)
  } catch (err) {
    console.error(`关闭服务失败: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

try {
  const address = await app.listen({ host, port })
  console.log(`兰兰餐厅服务已启动: ${address}`)
} catch (err) {
  console.error(`服务启动失败: ${err instanceof Error ? err.message : String(err)}`)
  await app.close().catch(() => undefined)
  process.exit(1)
}
