import {describe, expect, it, vi} from 'vitest'
import {BizError, fail, ok} from '../src/envelope'
import {belongsToSpace, filePathOf} from '../src/files'
import {ensureUser, rateLimit, requireMember, requireOpenid, requireOwner} from '../src/guard'
import {COLLECTIONS} from '../src/db/collections'
import {handleEvent, registerAction} from '../src/api/router'
import {makeCtx} from './helpers'

describe('信封', () => {
  it('成功与失败的形状固定', () => {
    expect(ok({a: 1})).toEqual({ok: true, data: {a: 1}})
    expect(fail('X')).toEqual({ok: false, code: 'X'})
    expect(fail('X', '说明', {field: 'a'})).toEqual({ok: false, code: 'X', message: '说明', details: {field: 'a'}})
  })
})

describe('fileID 与空间归属', () => {
  it('解析路径', () => {
    expect(filePathOf('cloud://env.bucket/spaces/s1/a.jpg')).toBe('spaces/s1/a.jpg')
    expect(filePathOf('https://example.com/a.jpg')).toBeNull()
    expect(filePathOf('cloud://env.bucket')).toBeNull()
  })

  it('只认本空间前缀', () => {
    expect(belongsToSpace('cloud://e.b/spaces/s1/a.jpg', 's1')).toBe(true)
    expect(belongsToSpace('cloud://e.b/spaces/s2/a.jpg', 's1')).toBe(false)
    expect(belongsToSpace('cloud://e.b/spaces/s10/a.jpg', 's1')).toBe(false)
    expect(belongsToSpace('not-a-file-id', 's1')).toBe(false)
  })
})

describe('身份与用户', () => {
  it('没有 openid 时拒绝', () => {
    const {ctx} = makeCtx('')
    expect(() => requireOpenid(ctx)).toThrowError(BizError)
  })

  it('首次调用创建用户，再次调用复用同一记录', async () => {
    const {ctx} = makeCtx('openid-x')
    const first = await ensureUser(ctx)
    const second = await ensureUser(ctx)
    expect(first._id).toBe(second._id)
    expect(ctx.db.dump(COLLECTIONS.users)).toHaveLength(1)
    expect(ctx.db.dump(COLLECTIONS.users)[0].openid).toBe('openid-x')
  })

  it('并发首次调用：唯一索引冲突后重新读取同一条', async () => {
    const {ctx} = makeCtx('openid-y')
    const inserted = ctx.db.seed(COLLECTIONS.users, [{openid: 'openid-y', createdAt: new Date()}])[0]
    const user = await ensureUser(ctx)
    expect(user._id).toBe(inserted._id)
    expect(ctx.db.dump(COLLECTIONS.users)).toHaveLength(1)
  })
})

describe('成员与角色', () => {
  const spaceId = 'space-1'

  it('非成员被拒', async () => {
    const {ctx} = makeCtx('openid-a')
    await expect(requireMember(ctx, spaceId, 'user-a')).rejects.toMatchObject({code: 'SPACE_FORBIDDEN'})
  })

  it('停用的成员关系被拒', async () => {
    const {ctx} = makeCtx('openid-a')
    ctx.db.seed(COLLECTIONS.memberships, [{_id: `${spaceId}_user-a`, spaceId, userId: 'user-a', role: 'member', status: 'left'}])
    await expect(requireMember(ctx, spaceId, 'user-a')).rejects.toMatchObject({code: 'SPACE_FORBIDDEN'})
  })

  it('成员通过，非 owner 的 owner 操作被拒', async () => {
    const {ctx} = makeCtx('openid-a')
    ctx.db.seed(COLLECTIONS.memberships, [{_id: `${spaceId}_user-a`, spaceId, userId: 'user-a', role: 'member', status: 'active'}])
    const membership = await requireMember(ctx, spaceId, 'user-a')
    expect(membership.role).toBe('member')
    await expect(requireOwner(ctx, spaceId, 'user-a')).rejects.toMatchObject({code: 'OWNER_REQUIRED'})
  })

  it('owner 通过', async () => {
    const {ctx} = makeCtx('openid-a')
    ctx.db.seed(COLLECTIONS.memberships, [{_id: `${spaceId}_user-a`, spaceId, userId: 'user-a', role: 'owner', status: 'active'}])
    await expect(requireOwner(ctx, spaceId, 'user-a')).resolves.toMatchObject({role: 'owner'})
  })
})

describe('限流', () => {
  it('超过阈值拒绝，窗口过后恢复', async () => {
    const {ctx, setNow} = makeCtx('openid-r')
    await rateLimit(ctx, 'join', 2, 60_000)
    await rateLimit(ctx, 'join', 2, 60_000)
    await expect(rateLimit(ctx, 'join', 2, 60_000)).rejects.toMatchObject({code: 'RATE_LIMITED'})
    setNow(new Date('2026-11-26T08:02:00.000Z'))
    await expect(rateLimit(ctx, 'join', 2, 60_000)).resolves.toBeUndefined()
  })
})

describe('动作分发', () => {
  it('未知动作', async () => {
    const {ctx} = makeCtx()
    const result = await handleEvent(ctx, {action: 'nope'})
    expect(result).toMatchObject({ok: false, code: 'INVALID_INPUT'})
  })

  it('业务错误转成信封', async () => {
    const {ctx} = makeCtx()
    registerAction('__test_biz', async () => {
      throw new BizError('OWNER_REQUIRED', '仅掌勺者可操作')
    })
    const result = await handleEvent(ctx, {action: '__test_biz'})
    expect(result).toEqual({ok: false, code: 'OWNER_REQUIRED', message: '仅掌勺者可操作'})
  })

  it('意外异常只返回 INTERNAL_ERROR', async () => {
    const {ctx} = makeCtx()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    registerAction('__test_boom', async () => {
      throw new Error('boom')
    })
    const result = await handleEvent(ctx, {action: '__test_boom'})
    expect(result).toEqual({ok: false, code: 'INTERNAL_ERROR'})
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('成功时数据按信封返回', async () => {
    const {ctx} = makeCtx()
    registerAction('__test_ok', async () => ({hello: 'world'}))
    const result = await handleEvent(ctx, {action: '__test_ok'})
    expect(result).toEqual({ok: true, data: {hello: 'world'}})
  })
})
