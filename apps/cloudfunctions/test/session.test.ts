import {describe, expect, it} from 'vitest'
import '../src/api/actions'
import {handleEvent} from '../src/api/router'
import {COLLECTIONS} from '../src/db/collections'
import {makeCtx, type CtxHandle} from './helpers'

interface SessionData {
  user: {id: string; displayName: string | null}
  spaces: Array<{id: string; name: string; ownerId: string; role: string}>
  activeSpaceId: string
  inviteCode?: string
}

type Envelope<T> = {ok: boolean; data?: T; code?: string; message?: string}

async function call<T>(ctx: CtxHandle['ctx'], action: string, payload: Record<string, unknown> = {}): Promise<Envelope<T>> {
  return (await handleEvent(ctx, {action, ...payload})) as unknown as Envelope<T>
}

describe('会话', () => {
  it('首次打开：建用户、建空间、成为 owner，并返回邀请码', async () => {
    const {ctx} = makeCtx('openid-owner')
    const res = await call<SessionData>(ctx, 'session')
    expect(res.ok).toBe(true)
    const data = res.data!
    expect(data.spaces).toHaveLength(1)
    expect(data.spaces[0]).toMatchObject({name: '我们的餐桌', role: 'owner'})
    expect(data.user.displayName).toBeNull()
    expect(data.inviteCode).toMatch(/^[0-9A-F]{10}$/)
    expect(ctx.db.dump(COLLECTIONS.users)).toHaveLength(1)
    expect(ctx.db.dump(COLLECTIONS.spaces)).toHaveLength(1)
    expect(ctx.db.dump(COLLECTIONS.memberships)).toHaveLength(1)
    expect(ctx.db.dump(COLLECTIONS.memberships)[0]).toMatchObject({role: 'owner', status: 'active'})
  })

  it('再次打开复用同一空间与用户，不重复创建', async () => {
    const {ctx} = makeCtx('openid-owner')
    const first = (await call<SessionData>(ctx, 'session')).data!
    const second = (await call<SessionData>(ctx, 'session')).data!
    expect(second.activeSpaceId).toBe(first.activeSpaceId)
    expect(second.spaces).toHaveLength(1)
    expect(ctx.db.dump(COLLECTIONS.spaces)).toHaveLength(1)
    expect(ctx.db.dump(COLLECTIONS.users)).toHaveLength(1)
  })

  it('沿用客户端记忆的激活空间；不属于自己的空间 ID 被忽略', async () => {
    const {ctx} = makeCtx('openid-owner')
    const first = (await call<SessionData>(ctx, 'session')).data!
    const remembered = await call<SessionData>(ctx, 'session', {activeSpaceId: first.activeSpaceId})
    expect(remembered.data!.activeSpaceId).toBe(first.activeSpaceId)
    const bogus = await call<SessionData>(ctx, 'session', {activeSpaceId: 'sp_not_mine'})
    expect(bogus.data!.activeSpaceId).toBe(first.activeSpaceId)
  })

  it('两个用户各自自动建空间，互不可见', async () => {
    const ownerA = makeCtx('openid-a')
    const ownerB = makeCtx('openid-b', {db: ownerA.ctx.db})
    const a = (await call<SessionData>(ownerA.ctx, 'session')).data!
    const b = (await call<SessionData>(ownerB.ctx, 'session')).data!
    expect(a.activeSpaceId).not.toBe(b.activeSpaceId)
    const aAgain = (await call<SessionData>(ownerA.ctx, 'session')).data!
    expect(aAgain.spaces).toHaveLength(1)
    expect(aAgain.spaces[0].id).toBe(a.activeSpaceId)
  })
})

describe('加入空间', () => {
  it('凭邀请码加入后成为 member，session 不再返回邀请码', async () => {
    const owner = makeCtx('openid-owner')
    const ownerSession = (await call<SessionData>(owner.ctx, 'session')).data!
    const member = makeCtx('openid-member', {db: owner.ctx.db})
    const join = await call<{id: string; name: string}>(member.ctx, 'joinSpace', {
      inviteCode: ownerSession.inviteCode!.toLowerCase()
    })
    expect(join.ok).toBe(true)
    expect(join.data!.id).toBe(ownerSession.activeSpaceId)

    const memberSession = (await call<SessionData>(member.ctx, 'session')).data!
    expect(memberSession.spaces).toHaveLength(1)
    expect(memberSession.spaces[0]).toMatchObject({id: ownerSession.activeSpaceId, role: 'member'})
    expect(memberSession.inviteCode).toBeUndefined()
  })

  it('重复加入幂等，不产生重复成员', async () => {
    const owner = makeCtx('openid-owner')
    const ownerSession = (await call<SessionData>(owner.ctx, 'session')).data!
    const member = makeCtx('openid-member', {db: owner.ctx.db})
    await call(member.ctx, 'joinSpace', {inviteCode: ownerSession.inviteCode})
    await call(member.ctx, 'joinSpace', {inviteCode: ownerSession.inviteCode})
    const memberships = owner.ctx.db
      .dump(COLLECTIONS.memberships)
      .filter(doc => doc.spaceId === ownerSession.activeSpaceId)
    expect(memberships).toHaveLength(2)
  })

  it('错误邀请码统一返回 INVITE_NOT_FOUND', async () => {
    const owner = makeCtx('openid-owner')
    await call(owner.ctx, 'session')
    const outsider = makeCtx('openid-outsider', {db: owner.ctx.db})
    const res = await call(outsider.ctx, 'joinSpace', {inviteCode: 'ZZZZZZZZZZ'})
    expect(res).toMatchObject({ok: false, code: 'INVITE_NOT_FOUND'})
  })

  it('邀请码尝试超过阈值后拒绝', async () => {
    const owner = makeCtx('openid-owner')
    await call(owner.ctx, 'session')
    const outsider = makeCtx('openid-outsider', {db: owner.ctx.db})
    for (let i = 0; i < 5; i += 1) {
      const res = await call(outsider.ctx, 'joinSpace', {inviteCode: 'ZZZZZZZZZZ'})
      expect(res.code).toBe('INVITE_NOT_FOUND')
    }
    const blocked = await call(outsider.ctx, 'joinSpace', {inviteCode: 'ZZZZZZZZZZ'})
    expect(blocked).toMatchObject({ok: false, code: 'RATE_LIMITED'})
  })
})

describe('邀请码权限', () => {
  it('owner 可取回邀请码', async () => {
    const owner = makeCtx('openid-owner')
    const session = (await call<SessionData>(owner.ctx, 'session')).data!
    const res = await call<{inviteCode: string}>(owner.ctx, 'inviteCode', {spaceId: session.activeSpaceId})
    expect(res.ok).toBe(true)
    expect(res.data!.inviteCode).toBe(session.inviteCode)
  })

  it('member 取邀请码被拒', async () => {
    const owner = makeCtx('openid-owner')
    const session = (await call<SessionData>(owner.ctx, 'session')).data!
    const member = makeCtx('openid-member', {db: owner.ctx.db})
    await call(member.ctx, 'joinSpace', {inviteCode: session.inviteCode})
    const res = await call(member.ctx, 'inviteCode', {spaceId: session.activeSpaceId})
    expect(res).toMatchObject({ok: false, code: 'OWNER_REQUIRED'})
  })

  it('非成员取邀请码被拒', async () => {
    const owner = makeCtx('openid-owner')
    const session = (await call<SessionData>(owner.ctx, 'session')).data!
    const outsider = makeCtx('openid-outsider', {db: owner.ctx.db})
    await call(outsider.ctx, 'session')
    const res = await call(outsider.ctx, 'inviteCode', {spaceId: session.activeSpaceId})
    expect(res).toMatchObject({ok: false, code: 'SPACE_FORBIDDEN'})
  })
})
