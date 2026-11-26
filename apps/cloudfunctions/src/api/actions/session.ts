import {z} from 'zod'
import {COLLECTIONS} from '../../db/collections'
import {tryGetDoc} from '../../db/read'
import {DEFAULT_SPACE_NAME, createSpaceWithOwner, findSpaceByInviteCode, listUserSpaces} from '../../db/spaces'
import {BizError} from '../../envelope'
import {ensureUser, rateLimit, requireOwner} from '../../guard'
import {parseInput} from '../../validate'
import {registerAction} from '../router'

const sessionInput = z.object({
  activeSpaceId: z.string().min(1).max(64).optional()
})

const joinInput = z.object({
  inviteCode: z.string().min(4).max(32)
})

const inviteCodeInput = z.object({
  spaceId: z.string().min(1).max(64)
})

const JOIN_RATE = {max: 5, windowMs: 60_000}
const INVITE_RATE = {max: 10, windowMs: 60_000}

// 会话编排：识别用户 → 列出空间 → 没有空间时自动建一个 → 返回激活空间与（owner 的）邀请码。
registerAction('session', async (ctx, event) => {
  const input = parseInput(sessionInput, event)
  const user = await ensureUser(ctx)
  let spaces = await listUserSpaces(ctx, user._id)
  let createdInviteCode: string | undefined

  if (!spaces.length) {
    const created = await createSpaceWithOwner(ctx, DEFAULT_SPACE_NAME, user._id)
    createdInviteCode = created.inviteCode
    spaces = [{id: created.id, name: created.name, ownerId: user._id, role: 'owner'}]
  }

  const remembered = input.activeSpaceId ? spaces.find(space => space.id === input.activeSpaceId) : undefined
  const active = remembered ?? spaces[0]

  let inviteCode = createdInviteCode
  if (!inviteCode && active.role === 'owner') {
    const space = await tryGetDoc(ctx, COLLECTIONS.spaces, active.id)
    if (space) inviteCode = String(space.inviteCode)
  }

  return {
    user: {id: user._id, displayName: user.displayName ?? null},
    spaces,
    activeSpaceId: active.id,
    inviteCode
  }
})

registerAction('joinSpace', async (ctx, event) => {
  const input = parseInput(joinInput, event)
  await rateLimit(ctx, 'joinSpace', JOIN_RATE.max, JOIN_RATE.windowMs)
  const user = await ensureUser(ctx)

  const space = await findSpaceByInviteCode(ctx, input.inviteCode.trim().toUpperCase())
  if (!space || space.status !== 'active') throw new BizError('INVITE_NOT_FOUND', '邀请码无效')

  const membershipId = `${space._id}_${user._id}`
  const existing = await tryGetDoc(ctx, COLLECTIONS.memberships, membershipId)
  if (!existing) {
    await ctx.db
      .collection(COLLECTIONS.memberships)
      .doc(membershipId)
      .set({data: {spaceId: space._id, userId: user._id, role: 'member', status: 'active', joinedAt: ctx.now()}})
  } else if (existing.status !== 'active') {
    await ctx.db.collection(COLLECTIONS.memberships).doc(membershipId).update({data: {status: 'active'}})
  }

  return {id: space._id, name: String(space.name)}
})

registerAction('inviteCode', async (ctx, event) => {
  const input = parseInput(inviteCodeInput, event)
  await rateLimit(ctx, 'inviteCode', INVITE_RATE.max, INVITE_RATE.windowMs)
  const user = await ensureUser(ctx)
  await requireOwner(ctx, input.spaceId, user._id)
  const space = await tryGetDoc(ctx, COLLECTIONS.spaces, input.spaceId)
  if (!space) throw new BizError('SPACE_FORBIDDEN', '空间不存在')
  return {inviteCode: String(space.inviteCode)}
})
