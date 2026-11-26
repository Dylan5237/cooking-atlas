import {COLLECTIONS} from './db/collections'
import {BizError} from './envelope'
import type {AppCtx, Doc} from './runtime/types'

export type UserRecord = {_id: string; openid: string; displayName?: string | null}
export type Membership = Doc & {spaceId: string; userId: string; role: 'owner' | 'member'; status: string}

/** 身份只有一个来源：运行时的 openid。event 里的任何身份字段都不读。 */
export function requireOpenid(ctx: AppCtx): string {
  if (!ctx.openid) throw new BizError('UNAUTHORIZED', '未登录')
  return ctx.openid
}

export async function findUserByOpenid(ctx: AppCtx, openid: string): Promise<UserRecord | null> {
  const result = await ctx.db.collection(COLLECTIONS.users).where({openid}).limit(1).get()
  const doc = result.data[0]
  return doc ? (doc as unknown as UserRecord) : null
}

/**
 * 按 openid 查或建用户。openid 有唯一索引：并发首次调用时第二个写入会失败，
 * 捕获后重新读取即可。
 */
export async function ensureUser(ctx: AppCtx): Promise<UserRecord> {
  const openid = requireOpenid(ctx)
  const existing = await findUserByOpenid(ctx, openid)
  if (existing) {
    const now = ctx.now()
    await ctx.db
      .collection(COLLECTIONS.users)
      .doc(existing._id)
      .update({data: {lastSeenAt: now}})
      .catch(() => undefined)
    return existing
  }
  const now = ctx.now()
  try {
    const created = await ctx.db.collection(COLLECTIONS.users).add({
      data: {openid, displayName: null, createdAt: now, updatedAt: now, lastSeenAt: now}
    })
    return {_id: created._id, openid, displayName: null}
  } catch (error) {
    const retry = await findUserByOpenid(ctx, openid)
    if (retry) return retry
    throw error
  }
}

export async function requireMember(ctx: AppCtx, spaceId: string, userId: string): Promise<Membership> {
  const id = `${spaceId}_${userId}`
  let doc: Doc | null = null
  try {
    doc = (await ctx.db.collection(COLLECTIONS.memberships).doc(id).get()).data
  } catch {
    doc = null
  }
  if (!doc || doc.status !== 'active') throw new BizError('SPACE_FORBIDDEN', '不是该空间的成员')
  return doc as unknown as Membership
}

export async function requireOwner(ctx: AppCtx, spaceId: string, userId: string): Promise<Membership> {
  const membership = await requireMember(ctx, spaceId, userId)
  if (membership.role !== 'owner') throw new BizError('OWNER_REQUIRED', '仅掌勺者可操作')
  return membership
}

/**
 * 按用户的限流。文档 _id 是 `{openid}:{动作名}`，窗口过期就重置，否则自增后回读比较。
 * 并发请求可能各多放行一次，对防暴力枚举够用；平台侧限频不作为依赖。
 */
export async function rateLimit(ctx: AppCtx, action: string, max: number, windowMs: number): Promise<void> {
  const openid = requireOpenid(ctx)
  const ref = ctx.db.collection(COLLECTIONS.rateLimits).doc(`${openid}:${action}`)
  const now = ctx.now().getTime()
  let current: Doc | null = null
  try {
    current = (await ref.get()).data
  } catch {
    current = null
  }
  const windowStart = current ? Number(current.windowStart) : 0
  if (!current || !Number.isFinite(windowStart) || now - windowStart > windowMs) {
    await ref.set({data: {count: 1, windowStart: now}})
    return
  }
  await ref.update({data: {count: ctx.db.command.inc(1)}})
  const after = (await ref.get()).data
  if (Number(after.count) > max) throw new BizError('RATE_LIMITED', '操作太频繁，请稍后再试')
}
