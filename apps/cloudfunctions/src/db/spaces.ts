import {randomBytes} from 'node:crypto'
import {COLLECTIONS} from './collections'
import type {AppCtx, Doc} from '../runtime/types'

export type Role = 'owner' | 'member'

export interface SpaceSummary {
  id: string
  name: string
  ownerId: string
  role: Role
}

export const DEFAULT_SPACE_NAME = '我们的餐桌'
const MAX_SPACES_PER_USER = 100

export function generateInviteCode(): string {
  return randomBytes(5).toString('hex').toUpperCase()
}

export function generateSpaceId(): string {
  return `sp_${randomBytes(8).toString('hex')}`
}

/**
 * 建空间并让创建者成为 owner。两步写在一个事务里，只使用 doc() 操作。
 * inviteCode 有唯一索引：撞码时整笔重试，换一个码。
 */
export async function createSpaceWithOwner(
  ctx: AppCtx,
  name: string,
  ownerId: string
): Promise<{id: string; name: string; inviteCode: string}> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const spaceId = generateSpaceId()
    const inviteCode = generateInviteCode()
    const now = ctx.now()
    try {
      await ctx.db.runTransaction(async transaction => {
        await transaction
          .collection(COLLECTIONS.spaces)
          .doc(spaceId)
          .set({data: {name, inviteCode, ownerId, status: 'active', createdAt: now, updatedAt: now}})
        await transaction
          .collection(COLLECTIONS.memberships)
          .doc(`${spaceId}_${ownerId}`)
          .set({data: {spaceId, userId: ownerId, role: 'owner', status: 'active', joinedAt: now}})
      })
      return {id: spaceId, name, inviteCode}
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('CREATE_SPACE_FAILED')
}

export async function findSpaceByInviteCode(ctx: AppCtx, inviteCode: string): Promise<Doc | null> {
  const result = await ctx.db.collection(COLLECTIONS.spaces).where({inviteCode}).limit(1).get()
  return result.data[0] ?? null
}

export async function listUserSpaces(ctx: AppCtx, userId: string): Promise<SpaceSummary[]> {
  const memberships = await ctx.db
    .collection(COLLECTIONS.memberships)
    .where({userId, status: 'active'})
    .limit(MAX_SPACES_PER_USER)
    .get()
  if (!memberships.data.length) return []
  const spaceIds = memberships.data.map(membership => String(membership.spaceId))
  const spaces = await ctx.db
    .collection(COLLECTIONS.spaces)
    .where({_id: ctx.db.command.in(spaceIds)})
    .limit(MAX_SPACES_PER_USER)
    .get()
  const byId = new Map(spaces.data.map(space => [space._id, space]))
  const summaries: SpaceSummary[] = []
  for (const membership of memberships.data) {
    const space = byId.get(String(membership.spaceId))
    if (!space || space.status !== 'active') continue
    summaries.push({
      id: space._id,
      name: String(space.name),
      ownerId: String(space.ownerId),
      role: membership.role === 'owner' ? 'owner' : 'member'
    })
  }
  return summaries
}
