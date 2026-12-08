import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import type {FamilyRouteAccess} from './memory-store.js'
import {audit, fail, id, isHard, isPrismaError, readMemoryBrief, restrictionSuggestion, space} from './memory-store.js'

const MAX_EVENT_PAYLOAD_BYTES = 16 * 1024
const confidence = z.number().min(0).max(1)
const timestamp = z.iso.datetime({offset: true}).transform(value => new Date(value))
const list = space.extend({limit: z.coerce.number().int().min(1).max(200).default(100)})
const event = space.extend({
  type: z.enum(['request', 'proposal', 'swap', 'confirm', 'shop', 'cook', 'leftover', 'rating', 'restriction_change', 'note']),
  occurredAt: timestamp.optional(),
  payload: z.record(z.string(), z.json()),
  source: z.enum(['app', 'agent', 'photo', 'receipt', 'voice', 'manual']),
  confidence: confidence.optional(),
})
const predicate = z.enum(['likes', 'dislikes', 'allergy', 'avoid', 'prefers', 'time_budget', 'cooks_on', 'portion', 'pantry_staple'])
const status = z.enum(['active', 'retracted'])
const visibility = z.enum(['family', 'cook_only'])
const object = z.string().trim().min(1).max(120)
const fact = space.extend({
  subject: z.string().trim().max(120).regex(/^(family|member:\S.*)$/),
  predicate,
  object,
  confidence: confidence.default(1),
  evidenceEventIds: z.array(id).max(50).default([]),
  expiresAt: timestamp.optional(),
  visibility: visibility.default('family'),
  confirmedByUser: z.boolean().default(false),
  severity: z.enum(['mild', 'strict']).optional(),
  source: z.enum(['event', 'user', 'import', 'profile']).default('user'),
})
const change = z.discriminatedUnion('action', [
  space.extend({action: z.literal('confirm'), confirmedByUser: z.literal(true)}),
  space.extend({action: z.literal('retract')}),
  space.extend({action: z.literal('update'), object: object.optional(), confidence: confidence.optional(),
    visibility: visibility.optional(), expiresAt: timestamp.nullable().optional()}),
])

export function registerMemoryRoutes(api: FastifyInstance, {prisma, user, member, owner}: FamilyRouteAccess) {
  api.post('/api/memory/events', {bodyLimit: 32 * 1024}, async request => {
    const {id: actorId} = user(request)
    const body = event.parse(request.body)
    await member(body.spaceId, actorId)
    const payload = restrictionSuggestion(body.type, body.payload)
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_EVENT_PAYLOAD_BYTES) fail(413, 'EVENT_PAYLOAD_TOO_LARGE')
    return prisma.$transaction(async tx => {
      const created = await tx.foodEvent.create({data: {...body, payload, actorId, occurredAt: body.occurredAt ?? new Date()}})
      await audit(tx, body.spaceId, actorId, 'event.append', {eventId: created.id, type: created.type})
      return created
    })
  })

  api.get('/api/memory/events', async request => {
    const {spaceId, limit} = list.parse(request.query)
    await member(spaceId, user(request).id)
    return prisma.foodEvent.findMany({where: {spaceId}, take: limit, orderBy: [{occurredAt: 'desc'}, {id: 'desc'}]})
  })

  api.get('/api/memory/facts', async request => {
    const {spaceId, limit, status: factStatus, predicate: factPredicate} = list.extend({
      status: status.optional(), predicate: predicate.optional(),
    }).parse(request.query)
    const membership = await member(spaceId, user(request).id)
    return prisma.familyFact.findMany({
      where: {spaceId, status: factStatus, predicate: factPredicate, ...(membership.role !== 'owner' && {visibility: 'family'})},
      take: limit, orderBy: [{lastSeenAt: 'desc'}, {id: 'desc'}],
    })
  })

  api.post('/api/memory/facts', async request => {
    const {id: actorId} = user(request)
    const body = fact.parse(request.body)
    if (isHard(body.predicate)) {
      await owner(body.spaceId, actorId)
      if (!body.confirmedByUser) fail(400, 'HARD_FACT_CONFIRMATION_REQUIRED')
    } else {
      await member(body.spaceId, actorId)
    }
    const evidenceEventIds = [...new Set(body.evidenceEventIds)]
    try {
      return await prisma.$transaction(async tx => {
        if (evidenceEventIds.length) {
          const count = await tx.foodEvent.count({where: {spaceId: body.spaceId, id: {in: evidenceEventIds}}})
          if (count !== evidenceEventIds.length) fail(404, 'EVENT_NOT_FOUND')
        }
        const now = new Date()
        const created = await tx.familyFact.create({data: {
          ...body, evidenceEventIds, lastSeenAt: now, lastConfirmedAt: body.confirmedByUser ? now : undefined,
        }})
        await audit(tx, body.spaceId, actorId, 'fact.create', {predicate: created.predicate, confirmedByUser: created.confirmedByUser}, created.id)
        return created
      })
    } catch (error) {
      if (isPrismaError(error, 'P2002')) fail(409, 'FACT_ALREADY_EXISTS')
      throw error
    }
  })

  api.patch('/api/memory/facts/:id', async request => {
    const {id: actorId} = user(request)
    const params = z.object({id}).parse(request.params)
    const {spaceId, action, ...changes} = change.parse(request.body)
    await owner(spaceId, actorId)
    try {
      return await prisma.$transaction(async tx => {
        const before = await tx.familyFact.findUniqueOrThrow({where: {id: params.id, spaceId}})
        if (action === 'update' && isHard(before.predicate)) fail(400, 'HARD_FACT_EDIT_FORBIDDEN')
        const now = new Date()
        const data = action === 'confirm' ? {status: 'active', confirmedByUser: true, lastConfirmedAt: now}
          : action === 'retract' ? {status: 'retracted'} : changes
        const updated = await tx.familyFact.update({where: {id: before.id, spaceId}, data: {...data, lastSeenAt: now}})
        await audit(tx, spaceId, actorId, `fact.${action}`, {predicate: updated.predicate, status: updated.status}, updated.id)
        return updated
      })
    } catch (error) {
      if (isPrismaError(error, 'P2002')) fail(409, 'FACT_ALREADY_EXISTS')
      throw error
    }
  })

  api.get('/api/memory/brief', async request => {
    const {spaceId} = space.parse(request.query)
    const membership = await member(spaceId, user(request).id)
    return readMemoryBrief(prisma, spaceId, membership.role === 'owner')
  })

  api.get('/api/memory/audit', async request => {
    const {spaceId, limit} = list.parse(request.query)
    await owner(spaceId, user(request).id)
    return prisma.memoryAuditLog.findMany({where: {spaceId}, take: limit, orderBy: [{createdAt: 'desc'}, {id: 'desc'}]})
  })
}
