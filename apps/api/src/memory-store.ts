import type {FamilyFact as FactRow, FamilyMembership, Prisma, PrismaClient} from '@prisma/client'
import type {FastifyRequest} from 'fastify'
import {compileFamilyMemory, memoryFactKey} from '@cooking-atlas/family-memory'
import type {FamilyFactInput, FoodEvent, PantryItem} from '@cooking-atlas/family-memory'
import {z} from 'zod'

export type FamilyRouteAccess = {
  prisma: PrismaClient
  user: (request: FastifyRequest) => {id: string}
  member: (spaceId: string, userId: string) => Promise<FamilyMembership>
  owner: (spaceId: string, userId: string) => Promise<FamilyMembership>
}

export const id = z.string().trim().min(1).max(128)
export const space = z.object({spaceId: id})

export function fail(statusCode: number, code: string): never {
  throw Object.assign(new Error(code), {statusCode})
}

export function isPrismaError(error: unknown, code: string) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

export async function audit(db: Prisma.TransactionClient, spaceId: string, actorId: string, action: string,
  detail: Prisma.InputJsonObject, factId?: string) {
  await db.memoryAuditLog.create({data: {spaceId, actorId, action, detail, factId}})
}

export function isHard(predicate: string) {
  return predicate === 'allergy' || predicate === 'avoid'
}

export function restrictionSuggestion<T extends FoodEvent['payload']>(type: string, payload: T): T {
  // Only the audited fact routes can confirm or retract a hard constraint.
  return type === 'restriction_change' ? {...payload, confirmedByUser: false, confirmed: false} : payload
}

function compilerFact(row: FactRow): FamilyFactInput {
  return {
    ...row,
    confidence: !row.confirmedByUser && (row.predicate === 'likes' || row.predicate === 'dislikes')
      ? Math.min(row.confidence, 0.5) : row.confidence,
    subject: row.subject as FamilyFactInput['subject'],
    predicate: row.predicate as FamilyFactInput['predicate'],
    visibility: row.visibility as FamilyFactInput['visibility'],
    status: row.status as FamilyFactInput['status'],
    source: row.source as FamilyFactInput['source'],
    severity: (row.severity ?? undefined) as FamilyFactInput['severity'],
    evidenceEventIds: row.evidenceEventIds as string[],
    lastSeenAt: row.lastSeenAt.toISOString(),
    lastConfirmedAt: row.lastConfirmedAt?.toISOString(),
    expiresAt: row.expiresAt?.toISOString(),
  }
}

export async function readFamilyMemory(db: Prisma.TransactionClient, spaceId: string, includeCookOnly: boolean, now = new Date()) {
  const [eventRows, factRows, pantryRows] = await Promise.all([
    db.foodEvent.findMany({where: {spaceId}}),
    db.familyFact.findMany({where: {spaceId, ...(!includeCookOnly && {visibility: 'family'})}}),
    db.pantryItem.findMany({where: {spaceId, status: 'available'}}),
  ])
  const facts = factRows.map(compilerFact)
  const events: FoodEvent[] = eventRows.map(row => ({
    id: row.id, spaceId: row.spaceId, actorId: row.actorId ?? undefined,
    type: row.type as FoodEvent['type'], source: row.source as FoodEvent['source'],
    occurredAt: row.occurredAt.toISOString(), confidence: row.confidence ?? undefined,
    payload: restrictionSuggestion(row.type, row.payload as FoodEvent['payload']),
  }))
  const pantry: PantryItem[] = pantryRows.map(row => ({
    name: row.name, quantity: row.quantity, unit: row.unit, confidence: row.confidence,
    source: row.source as PantryItem['source'], expiresAt: row.expiresAt?.toISOString(),
  }))
  const defaultServings = facts
    .filter(fact => fact.confirmedByUser && fact.status === 'active' && fact.subject === 'family' && fact.predicate === 'portion')
    .filter(fact => !fact.expiresAt || Date.parse(fact.expiresAt) >= now.valueOf())
    .sort((a, b) => (b.lastConfirmedAt ?? '').localeCompare(a.lastConfirmedAt ?? '') || (a.id ?? '').localeCompare(b.id ?? ''))
    .map(fact => Number(fact.object))
    .find(value => Number.isInteger(value) && value >= 1 && value <= 50)

  // Hide suggestions whose evidence predates the owner's decision.
  const resolved = new Map(facts.filter(fact => fact.confirmedByUser && isHard(fact.predicate)).map(fact => [
    memoryFactKey(fact), Date.parse(fact.lastSeenAt ?? ''),
  ]))
  const {brief, recentRecipeFrequency} = compileFamilyMemory({spaceId, events, facts, pantry, profile: {defaultServings}, now})
  brief.pendingConfirmations = brief.pendingConfirmations.filter(pending => {
    const key = memoryFactKey({spaceId, subject: pending.subject, predicate: pending.restrictionType, object: pending.ingredient})
    const settledAt = resolved.get(key)
    return settledAt === undefined || events.some(event => pending.evidenceEventIds.includes(event.id) && Date.parse(event.occurredAt) > settledAt)
  })
  return {brief, recentRecipeFrequency}
}

export async function readMemoryBrief(db: Prisma.TransactionClient, spaceId: string, includeCookOnly: boolean) {
  return (await readFamilyMemory(db, spaceId, includeCookOnly)).brief
}
