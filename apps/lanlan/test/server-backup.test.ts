import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type * as NodeSqlite from 'node:sqlite'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import sharp from 'sharp'
import { buildApp } from '../server/app'
import { openDatabase, schemaVersion, SCHEMA_VERSION } from '../server/db'
import { createBackup, parseBackupArgs, startupBackup, verifyBackupFile } from '../server/backup'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof NodeSqlite
const tsxCli = path.join(path.dirname(nodeRequire.resolve('tsx/package.json')), 'dist', 'cli.mjs')
const backupScript = fileURLToPath(new URL('../server/backup.ts', import.meta.url))

vi.mock('../server/modules', () => ({
  applyCommand(store: any, _actor: any, input: any) {
    if (input.type === 'pantry') {
      store.pantry = input.items
      return
    }
    throw Object.assign(new Error('不支持的操作'), { statusCode: 400, code: 'UNKNOWN_COMMAND' })
  },
  aiCapabilities: () => ({ text: false, vision: false }),
  assist: async () => ({ source: 'local', message: '本地建议' }),
}))

const apps: FastifyInstance[] = []
const tempDirs: string[] = []

function tempDir(prefix = 'lanlan-backup-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function openApp(dbPath?: string) {
  const dir = dbPath ? undefined : tempDir()
  const file = dbPath || path.join(dir!, 'lanlan.sqlite')
  const app = await buildApp({ dbPath: file })
  apps.push(app)
  return { app, dbPath: file }
}

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie']
  const line = Array.isArray(raw) ? raw[0] : raw
  if (!line) throw new Error('missing set-cookie')
  return line.split(';')[0]
}

function postJson(app: FastifyInstance, url: string, payload: unknown, cookie?: string) {
  return app.inject({
    method: 'POST',
    url,
    payload: payload as any,
    headers: {
      'content-type': 'application/json',
      'x-lanlan': '1',
      ...(cookie ? { cookie } : {}),
    },
  })
}

async function uploadImage(app: FastifyInstance, cookie: string, bytes: Buffer) {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), 'a.jpg')
  const request = new Request('http://localhost/lanlan-api/photo', { method: 'POST', body: form })
  const payload = Buffer.from(await request.arrayBuffer())
  return app.inject({
    method: 'POST',
    url: '/lanlan-api/photo',
    payload,
    headers: {
      'content-type': request.headers.get('content-type') || 'multipart/form-data',
      'x-lanlan': '1',
      cookie,
    },
  })
}

function listTempFiles(dir: string): string[] {
  return fs.readdirSync(dir).filter((name) => name.includes('.tmp-'))
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop()!
    try {
      await app.close()
    } catch {
      // ignore
    }
  }
})

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('SQLite 版本迁移', () => {
  it('新库迁移到当前版本并建好分表；重开幂等；版本过新明确拒绝', () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'nested', 'migrate.sqlite')
    const db = openDatabase(dbPath)
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(1)
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>
    ).map((row) => row.name)
    expect(tables).toEqual(expect.arrayContaining(['restaurants', 'users', 'sessions', 'idempotency', 'photos']))
    const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }
    expect(fk.foreign_keys).toBe(1)
    const journal = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
    expect(journal.journal_mode.toLowerCase()).toBe('wal')
    db.close()

    // 重新打开不会重复迁移或破坏数据
    const db2 = openDatabase(dbPath)
    expect(schemaVersion(db2)).toBe(SCHEMA_VERSION)
    db2.prepare("INSERT INTO restaurants (id, revision, doc, created_at, updated_at) VALUES ('r1', 0, '{}', 'x', 'x')").run()
    db2.close()
    const db3 = openDatabase(dbPath)
    expect((db3.prepare("SELECT COUNT(*) AS n FROM restaurants WHERE id = 'r1'").get() as { n: number }).n).toBe(1)
    db3.close()

    const newer = new DatabaseSync(dbPath)
    newer.exec('PRAGMA user_version = 999')
    newer.close()
    expect(() => openDatabase(dbPath)).toThrow(/高于当前程序支持/)
    const check = new DatabaseSync(dbPath, { readOnly: true })
    expect(schemaVersion(check)).toBe(999)
    check.close()
  })
})

describe('一致性备份与完整性校验', () => {
  it('运行中（WAL）在线备份包含已提交数据与照片 BLOB，备份可独立打开', async () => {
    const { app, dbPath } = await openApp()
    const create = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_backup',
      password: 'password123',
    })
    expect(create.statusCode).toBe(200)
    const chef = create.json()
    const cookie = cookieOf(create)
    const join = await postJson(app, '/lanlan-api/auth', {
      action: 'join',
      username: 'taster_backup',
      password: 'password123',
      code: chef.invite.code,
    })
    expect(join.statusCode).toBe(200)
    const cmd = await postJson(
      app,
      '/lanlan-api/command',
      { requestId: 'bk-1', revision: 1, command: { type: 'pantry', items: ['酱油', '鸡蛋'] } },
      cookie,
    )
    expect(cmd.statusCode).toBe(200)
    const image = await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: 20, g: 90, b: 180 } } })
      .jpeg()
      .toBuffer()
    const up = await uploadImage(app, cookie, image)
    expect(up.statusCode).toBe(200)
    const photoId = up.json().id

    const outDir = tempDir()
    const target = path.join(outDir, 'full-backup.sqlite')
    const result = await createBackup(dbPath, target)
    expect(result.target).toBe(path.resolve(target))
    expect(fs.existsSync(target)).toBe(true)
    expect(listTempFiles(outDir)).toEqual([])
    verifyBackupFile(target)

    const backupDb = new DatabaseSync(target, { readOnly: true })
    const integrity = backupDb.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>
    expect(integrity).toEqual([{ integrity_check: 'ok' }])
    expect(schemaVersion(backupDb)).toBe(SCHEMA_VERSION)
    const users = backupDb.prepare('SELECT username FROM users ORDER BY username').all() as Array<{ username: string }>
    expect(users.map((u) => u.username)).toEqual(['chef_backup', 'taster_backup'])
    const restaurant = backupDb.prepare('SELECT revision, doc FROM restaurants WHERE id = ?').get(chef.id) as {
      revision: number
      doc: string
    }
    expect(restaurant.revision).toBe(2)
    expect(JSON.parse(restaurant.doc).pantry).toEqual(['酱油', '鸡蛋'])
    const photo = backupDb.prepare('SELECT length(bytes) AS b, length(thumb) AS t FROM photos WHERE id = ?').get(photoId) as {
      b: number
      t: number
    }
    expect(photo.b).toBeGreaterThan(0)
    expect(photo.t).toBeGreaterThan(0)
    backupDb.close()

    // 备份后原库继续变化，已生成的备份保持快照不变
    const cmd2 = await postJson(
      app,
      '/lanlan-api/command',
      { requestId: 'bk-2', revision: 2, command: { type: 'pantry', items: ['后来加的'] } },
      cookie,
    )
    expect(cmd2.statusCode).toBe(200)
    const snapshot = new DatabaseSync(target, { readOnly: true })
    const snapshotDoc = JSON.parse(
      (snapshot.prepare('SELECT doc FROM restaurants WHERE id = ?').get(chef.id) as { doc: string }).doc,
    )
    snapshot.close()
    expect(snapshotDoc.pantry).toEqual(['酱油', '鸡蛋'])

    // 备份文件可以独立启动服务（不依赖原 WAL）
    const restoredApp = await openApp(target)
    const login = await postJson(restoredApp.app, '/lanlan-api/auth', {
      action: 'login',
      username: 'chef_backup',
      password: 'password123',
    })
    expect(login.statusCode).toBe(200)
    expect(login.json().pantry).toEqual(['酱油', '鸡蛋'])
    expect(login.json().revision).toBe(2)
  })

  it('目标已存在时拒绝覆盖，原文件内容不变；失败不留半成品', async () => {
    const { app, dbPath } = await openApp()
    const create = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_noclobber',
      password: 'password123',
    })
    expect(create.statusCode).toBe(200)

    const outDir = tempDir()
    const existing = path.join(outDir, 'existing.sqlite')
    fs.writeFileSync(existing, 'ORIGINAL_CONTENT_DO_NOT_TOUCH')
    await expect(createBackup(dbPath, existing)).rejects.toThrow(/拒绝覆盖/)
    expect(fs.readFileSync(existing, 'utf8')).toBe('ORIGINAL_CONTENT_DO_NOT_TOUCH')
    expect(listTempFiles(outDir)).toEqual([])

    await expect(createBackup(dbPath, dbPath)).rejects.toThrow(/不能与源数据库相同/)
    await expect(createBackup(path.join(outDir, 'missing.sqlite'), path.join(outDir, 'out.sqlite'))).rejects.toThrow(
      /源数据库不存在/,
    )
    expect(fs.existsSync(path.join(outDir, 'out.sqlite'))).toBe(false)

    const corrupt = path.join(outDir, 'corrupt.sqlite')
    fs.writeFileSync(corrupt, 'this is definitely not a sqlite database'.repeat(20))
    const corruptTarget = path.join(outDir, 'corrupt-backup.sqlite')
    await expect(createBackup(corrupt, corruptTarget)).rejects.toThrow()
    expect(fs.existsSync(corruptTarget)).toBe(false)
    expect(listTempFiles(outDir)).toEqual([])
  })

  it('CLI 生成并校验备份；目标已存在时失败退出且不覆盖', async () => {
    const { app, dbPath } = await openApp()
    const create = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_cli',
      password: 'password123',
    })
    expect(create.statusCode).toBe(200)

    const outDir = tempDir()
    const target = path.join(outDir, 'cli-backup.sqlite')
    const ok = spawnSync(process.execPath, [tsxCli, backupScript, '--db', dbPath, target], {
      encoding: 'utf8',
      timeout: 60000,
    })
    expect(ok.status).toBe(0)
    expect(ok.stdout).toContain('完整性校验')
    expect(fs.existsSync(target)).toBe(true)
    verifyBackupFile(target)
    const check = new DatabaseSync(target, { readOnly: true })
    const row = check.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }
    check.close()
    expect(row.n).toBe(1)

    const before = fs.readFileSync(target)
    const again = spawnSync(process.execPath, [tsxCli, backupScript, '--db', dbPath, target], {
      encoding: 'utf8',
      timeout: 60000,
    })
    expect(again.status).toBe(1)
    expect(again.stderr).toContain('拒绝覆盖')
    expect(fs.readFileSync(target).equals(before)).toBe(true)

    const help = spawnSync(process.execPath, [tsxCli, backupScript, '--help'], {
      encoding: 'utf8',
      timeout: 60000,
    })
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('用法')
  })

  it('CLI 参数解析支持 --db/--out 与双位置参数，缺少目标报错', () => {
    expect(parseBackupArgs(['--db', 'a.sqlite', '--out', 'b.sqlite'])).toEqual({
      source: 'a.sqlite',
      target: 'b.sqlite',
      help: false,
    })
    expect(parseBackupArgs(['a.sqlite', 'b.sqlite'])).toEqual({
      source: 'a.sqlite',
      target: 'b.sqlite',
      help: false,
    })
    expect(parseBackupArgs(['--db', 'a.sqlite', 'b.sqlite'])).toEqual({
      source: 'a.sqlite',
      target: 'b.sqlite',
      help: false,
    })
    expect(() => parseBackupArgs([])).toThrow(/缺少备份目标/)
    expect(() => parseBackupArgs(['--unknown', 'x'])).toThrow(/未知参数/)
    expect(parseBackupArgs(['--help']).help).toBe(true)
  })
})

describe('启动备份', () => {
  it.each([
    ['', 'restaurant.sqlite', 'LANLAN_SETUP_CODE'],
    ['too-short', 'restaurant.sqlite', 'LANLAN_SETUP_CODE'],
    ['test-only-setup-code', ':memory:', 'LANLAN_DB'],
  ])('对外服务的开店码或数据库配置无效时，拒绝在备份或建库前启动 %#', (code, file, field) => {
    const dir = tempDir()
    const start = fileURLToPath(new URL('../server/start.ts', import.meta.url))
    const result = spawnSync(process.execPath, ['--import', 'tsx', start], {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        LANLAN_HOST: '127.0.0.1', LANLAN_PORT: '0', LANLAN_SECURE_COOKIE: 'true',
        LANLAN_SETUP_CODE: code, LANLAN_DB: file === ':memory:' ? file : path.join(dir, file),
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(field)
    if (code) expect(result.stderr).not.toContain(code)
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('已有数据库启动前生成带时间戳备份，同名自动避让且不覆盖；空库/缺失库跳过', async () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'startup.sqlite')
    const db = openDatabase(dbPath)
    db.prepare("INSERT INTO restaurants (id, revision, doc, created_at, updated_at) VALUES ('r_start', 0, '{}', 'x', 'x')").run()
    db.close()
    const backupDir = path.join(dir, 'backups')
    const now = new Date('2026-12-16T08:00:00.000Z')

    const first = await startupBackup(dbPath, backupDir, now)
    expect(first).toBe(path.join(backupDir, 'lanlan-20261216-080000.sqlite'))
    expect(fs.existsSync(first!)).toBe(true)
    verifyBackupFile(first!)
    const firstBytes = fs.readFileSync(first!)

    const second = await startupBackup(dbPath, backupDir, now)
    expect(second).toBe(path.join(backupDir, 'lanlan-20261216-080000-1.sqlite'))
    expect(fs.existsSync(second!)).toBe(true)
    expect(fs.readFileSync(first!).equals(firstBytes)).toBe(true)
    verifyBackupFile(second!)

    expect(await startupBackup(path.join(dir, 'missing.sqlite'), backupDir, now)).toBeUndefined()
    expect(await startupBackup(':memory:', backupDir, now)).toBeUndefined()
    const emptyFile = path.join(dir, 'empty.sqlite')
    fs.writeFileSync(emptyFile, '')
    expect(await startupBackup(emptyFile, backupDir, now)).toBeUndefined()
    expect(fs.existsSync(path.join(dir, 'missing.sqlite'))).toBe(false)
  })
})
