import {randomUUID} from 'node:crypto'
import {PrismaClient} from '@prisma/client'
import {expect} from 'vitest'
import type {InjectOptions} from 'fastify'

export async function memoryFixture() {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl || new URL(databaseUrl).host !== '127.0.0.1:55432') throw new Error('Expected the isolated PGlite DATABASE_URL')
  console.info(databaseUrl)
  Object.assign(process.env, {
    AUTH_TEST_MODE: 'true', AUTH_TEST_SECRET: 'local-test-secret-at-least-16', NODE_ENV: 'development',
    JWT_SECRET: 'local-dev-secret-at-least-32-characters', S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_ACCESS_KEY_ID: 'dummy', S3_SECRET_ACCESS_KEY: 'dummy',
  })
  const {app, close} = await import('../src/server.js')
  app.log.level = 'silent'
  const prisma = new PrismaClient()
  const run = randomUUID()
  const spaceIds: string[] = []

  async function request(method: InjectOptions['method'], url: string, token?: string, payload?: InjectOptions['payload']) {
    const result = await app.inject({method, url, headers: token ? {authorization: `Bearer ${token}`} : {}, payload})
    return {status: result.statusCode, body: result.json()}
  }

  async function login(role: string) {
    const result = await request('POST', '/api/auth/test', undefined, {
      openid: `${run}-${role}`, testSecret: process.env.AUTH_TEST_SECRET,
    })
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    return result.body as {token: string; user: {id: string}}
  }

  async function createSpace(token: string, name: string) {
    const result = await request('POST', '/api/spaces', token, {name})
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    spaceIds.push(result.body.id)
    return result.body as {id: string; inviteCode: string}
  }

  async function clean() {
    try {
      await prisma.familySpace.deleteMany({where: {id: {in: spaceIds}}})
      await prisma.user.deleteMany({where: {openid: {in: [`${run}-owner`, `${run}-member`]}}})
    } finally {
      await prisma.$disconnect()
      await close()
    }
  }

  try {
    const {token: owner} = await login('owner')
    const {token: member, user} = await login('member')
    const a = await createSpace(owner, '主家庭')
    const b = await createSpace(owner, '隔离家庭')
    const joined = await request('POST', '/api/spaces/join', member, {inviteCode: a.inviteCode})
    expect(joined.status, JSON.stringify(joined.body)).toBe(200)
    return {request, clean, owner, member, memberId: user.id, a: a.id, b: b.id, prisma}
  } catch (error) {
    await clean()
    throw error
  }
}
