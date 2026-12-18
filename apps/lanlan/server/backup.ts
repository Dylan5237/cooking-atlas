import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import type * as NodeSqlite from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync, backup: sqliteBackup } = nodeRequire('node:sqlite') as typeof NodeSqlite
type DatabaseSync = NodeSqlite.DatabaseSync

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function defaultDatabasePath(): string {
  const envDb = process.env.LANLAN_DB?.trim()
  return envDb || path.join(APP_DIR, '.data', 'lanlan.sqlite')
}

export function defaultBackupDirectory(dbPath: string): string {
  const envDir = process.env.LANLAN_BACKUP_DIR?.trim()
  if (envDir) return path.resolve(envDir)
  if (path.resolve(dbPath) === path.join(APP_DIR, '.data', 'lanlan.sqlite')) {
    return path.join(APP_DIR, '.backups')
  }
  return path.join(path.dirname(path.resolve(dbPath)), 'backups')
}

function assertTargetAbsent(target: string): void {
  try {
    fs.lstatSync(target)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
  throw new Error(`备份目标已存在，拒绝覆盖: ${target}`)
}

/** 对备份文件执行 SQLite 完整性校验与外键校验。 */
export function verifyBackupFile(filePath: string): void {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(filePath, { readOnly: true })
    const integrity = db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>
    if (integrity.length === 0 || !integrity.every((row) => row.integrity_check === 'ok')) {
      throw new Error('备份完整性校验失败')
    }
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    if (fk.length > 0) throw new Error('备份外键校验失败')
  } catch (err) {
    if (err instanceof Error && (err.message === '备份完整性校验失败' || err.message === '备份外键校验失败')) {
      throw err
    }
    throw new Error('备份完整性校验失败')
  } finally {
    if (db) {
      try {
        db.close()
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 一致性在线备份：SQLite backup API 生成临时文件 -> 完整性校验 -> 无覆盖发布到目标。
 * 目标文件已存在时直接失败，不覆盖、不修改原文件。
 */
export async function createBackup(sourceDbPath: string, targetPath: string): Promise<{ target: string }> {
  if (!sourceDbPath || !sourceDbPath.trim()) throw new Error('源数据库路径不能为空')
  if (!targetPath || !targetPath.trim()) throw new Error('备份目标路径不能为空')
  if (sourceDbPath === ':memory:') throw new Error('内存数据库不能备份')

  const source = path.resolve(sourceDbPath)
  const target = path.resolve(targetPath)
  if (source === target) throw new Error('备份目标不能与源数据库相同')

  let sourceStat: fs.Stats
  try {
    sourceStat = fs.statSync(source)
  } catch {
    throw new Error(`源数据库不存在: ${source}`)
  }
  if (!sourceStat.isFile()) throw new Error(`源数据库不是文件: ${source}`)

  assertTargetAbsent(target)
  const targetDir = path.dirname(target)
  fs.mkdirSync(targetDir, { recursive: true })

  const temp = path.join(targetDir, `.${path.basename(target)}.tmp-${randomBytes(6).toString('hex')}`)
  let sourceDb: DatabaseSync | undefined
  try {
    sourceDb = new DatabaseSync(source)
    sourceDb.exec('PRAGMA busy_timeout = 5000')
    await sqliteBackup(sourceDb, temp)
    sourceDb.close()
    sourceDb = undefined

    // 备份文件继承源库的 WAL 页头；收拢为单文件回滚日志模式，避免留下 -wal/-shm 侧车文件。
    const normalizeDb = new DatabaseSync(temp)
    try {
      normalizeDb.exec('PRAGMA busy_timeout = 5000')
      normalizeDb.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      normalizeDb.exec('PRAGMA journal_mode = DELETE')
    } finally {
      normalizeDb.close()
    }

    verifyBackupFile(temp)

    // 用硬链接原子落位：目标已存在时 link 会失败，不会覆盖已有文件。
    try {
      fs.linkSync(temp, target)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EEXIST') throw new Error(`备份目标已存在，拒绝覆盖: ${target}`)
      if (code === 'EPERM' || code === 'EXDEV' || code === 'ENOTSUP' || code === 'EINVAL' || code === 'ENOSYS') {
        try {
          fs.copyFileSync(temp, target, fs.constants.COPYFILE_EXCL)
        } catch (copyErr) {
          if ((copyErr as NodeJS.ErrnoException).code === 'EEXIST') {
            throw new Error(`备份目标已存在，拒绝覆盖: ${target}`)
          }
          throw copyErr
        }
      } else {
        throw err
      }
    }
    return { target }
  } finally {
    if (sourceDb) {
      try {
        sourceDb.close()
      } catch {
        // ignore
      }
    }
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try {
        fs.rmSync(`${temp}${suffix}`, { force: true })
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

function assertTargetAbsentSafely(target: string): boolean {
  try {
    fs.lstatSync(target)
    return true
  } catch {
    return false
  }
}

function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
}

/** 启动前为已有数据库生成带时间戳的一致性备份，文件名自动避免覆盖。 */
export async function startupBackup(dbPath: string, backupDir: string, now = new Date()): Promise<string | undefined> {
  if (!dbPath || dbPath === ':memory:') return undefined
  const source = path.resolve(dbPath)
  let stat: fs.Stats
  try {
    stat = fs.statSync(source)
  } catch {
    return undefined
  }
  if (!stat.isFile() || stat.size === 0) return undefined

  fs.mkdirSync(backupDir, { recursive: true })
  const stamp = utcStamp(now)
  let attempt = 0
  let target = path.join(backupDir, `lanlan-${stamp}.sqlite`)
  while (true) {
    if (!assertTargetAbsentSafely(target)) {
      const result = await createBackup(source, target)
      return result.target
    }
    attempt += 1
    target = path.join(backupDir, `lanlan-${stamp}-${attempt}.sqlite`)
    if (attempt > 1000) throw new Error('无法生成不重复的启动备份文件名')
  }
}

const USAGE = `用法: tsx server/backup.ts [--db <源数据库>] --out <备份目标>
或:   tsx server/backup.ts <源数据库> <备份目标>
或:   tsx server/backup.ts --db <源数据库> <备份目标>
说明: 基于本机统一默认路径时 --db 可省略（LANLAN_DB 或 apps/lanlan/.data/lanlan.sqlite）；目标文件必须不存在。`

export function parseBackupArgs(argv: string[]): { source: string; target: string; help: boolean } {
  let source: string | undefined
  let target: string | undefined
  const positionals: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') return { source: '', target: '', help: true }
    if (arg === '--db' || arg === '--from') {
      const value = argv[i + 1]
      if (!value) throw new Error(`${arg} 缺少参数`)
      source = value
      i += 1
      continue
    }
    if (arg === '--out' || arg === '-o' || arg === '--to') {
      const value = argv[i + 1]
      if (!value) throw new Error(`${arg} 缺少参数`)
      target = value
      i += 1
      continue
    }
    if (arg.startsWith('--')) throw new Error(`未知参数: ${arg}`)
    positionals.push(arg)
  }

  if (!source && positionals.length === 2) {
    source = positionals[0]
    target = positionals[1]
  } else if (!source && positionals.length === 1) {
    target = positionals[0]
  } else if (source && positionals.length === 1 && !target) {
    target = positionals[0]
  } else if (positionals.length > 0) {
    throw new Error('参数过多，请查看 --help')
  }

  if (!source) source = defaultDatabasePath()
  if (!target) throw new Error('缺少备份目标路径')
  return { source, target, help: false }
}

export async function runBackupCli(argv: string[]): Promise<number> {
  try {
    const args = parseBackupArgs(argv)
    if (args.help) {
      console.log(USAGE)
      return 0
    }
    const result = await createBackup(args.source, args.target)
    console.log(`备份已生成并通过完整性校验: ${result.target}`)
    return 0
  } catch (err) {
    console.error(`备份失败: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}

function isEntrypoint(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const a = fs.realpathSync(path.resolve(entry))
    const b = fs.realpathSync(fileURLToPath(import.meta.url))
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  } catch {
    return false
  }
}

if (isEntrypoint()) {
  process.exitCode = await runBackupCli(process.argv.slice(2))
}
