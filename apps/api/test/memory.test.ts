import {afterAll, beforeAll, expect, it} from 'vitest'
import {memoryFixture} from './memory-fixture.js'

let f: Awaited<ReturnType<typeof memoryFixture>>
const eventPath = '/api/memory/events'
const factPath = '/api/memory/facts'
const briefPath = '/api/memory/brief'
const auditPath = '/api/memory/audit'

beforeAll(async () => { f = await memoryFixture() }, 30000)
afterAll(async () => { await f?.clean() })

it('validates events, isolates feeds and evidence references, and sorts newest first', async () => {
  const make = (spaceId: string, occurredAt: string) => ({spaceId, type: 'note', source: 'manual', occurredAt, payload: {note: '家常菜'}})
  expect((await f.request('GET', `${eventPath}?spaceId=${f.a}`)).status).toBe(401)
  expect((await f.request('POST', eventPath, f.member, make(f.b, '2026-12-01T00:00:00Z'))).status).toBe(403)
  const foreign = await f.request('POST', eventPath, f.owner, make(f.b, '2026-12-01T00:00:00Z'))
  expect(foreign.status).toBe(200)
  const newer = await f.request('POST', eventPath, f.member, {...make(f.a, '2026-12-02T00:00:00Z'), actorId: 'spoofed'})
  const older = await f.request('POST', eventPath, f.member, make(f.a, '2026-12-01T00:00:00Z'))
  expect(newer.body.actorId).toBe(f.memberId)
  expect(older.status).toBe(200)
  const events = await f.request('GET', `${eventPath}?spaceId=${f.a}`, f.member)
  expect(events.body.map((event: {id: string}) => event.id)).toEqual([newer.body.id, older.body.id])
  expect((await f.request('POST', eventPath, f.member, {...make(f.a, 'bad-date'), payload: []})).status).toBe(400)
  expect((await f.request('POST', eventPath, f.member, {...make(f.a, '2026-12-01T00:00:00Z'), payload: {text: '菜'.repeat(6000)}})).status).toBe(413)
  expect((await f.request('POST', factPath, f.member, {spaceId: f.a, subject: 'family', predicate: 'likes', object: '米饭', evidenceEventIds: [foreign.body.id]})).status).toBe(404)
})

it('requires an owner and explicit confirmation to store a hard fact', async () => {
  const fact = {spaceId: f.a, subject: 'family', predicate: 'allergy', object: '花生'}
  expect((await f.request('POST', factPath, f.member, {...fact, confirmedByUser: true})).status).toBe(403)
  expect((await f.request('POST', factPath, f.owner, fact)).status).toBe(400)
  const list = await f.request('GET', `${factPath}?spaceId=${f.a}&predicate=allergy`, f.owner)
  expect(list.body).toEqual([])
})

it('keeps event suggestions pending and audits owner confirmation and retraction with minimal detail', async () => {
  const suggested = await f.request('POST', eventPath, f.member, {
    spaceId: f.a, type: 'restriction_change', source: 'agent',
    payload: {ingredient: '鸡蛋', type: 'avoid', confirmed: true, confirmedByUser: true,
      text: '家庭完整对话样例', imageUrl: 'https://example.invalid/private.jpg'},
  })
  expect(suggested.status).toBe(200)
  expect(suggested.body.payload.confirmedByUser).toBe(false)
  const brief = async () => (await f.request('GET', `${briefPath}?spaceId=${f.a}`, f.member)).body
  expect(await brief()).toMatchObject({hardConstraints: [], pendingConfirmations: [{ingredient: '鸡蛋'}]})

  // An imported unconfirmed fact must not resolve a pending event suggestion.
  const unconfirmed = await f.prisma.familyFact.create({data: {
    spaceId: f.a, subject: 'family', predicate: 'avoid', object: '鸡蛋', confidence: 1,
    source: 'import', lastSeenAt: new Date(), evidenceEventIds: [suggested.body.id],
  }})
  expect(await brief()).toMatchObject({hardConstraints: [], pendingConfirmations: [{ingredient: '鸡蛋'}]})
  await f.prisma.familyFact.delete({where: {id: unconfirmed.id}})

  const fact = await f.request('POST', factPath, f.owner, {
    spaceId: f.a, subject: 'family', predicate: 'avoid', object: '鸡蛋', confirmedByUser: true, evidenceEventIds: [suggested.body.id],
  })
  expect(fact.status, JSON.stringify(fact.body)).toBe(200)
  expect(await brief()).toMatchObject({hardConstraints: [{ingredient: '鸡蛋', predicate: 'avoid'}], pendingConfirmations: []})
  const path = `${factPath}/${fact.body.id}`
  expect((await f.request('PATCH', path, f.owner, {spaceId: f.b, action: 'retract'})).status).toBe(404)
  expect((await f.request('PATCH', path, f.member, {spaceId: f.a, action: 'retract'})).status).toBe(403)
  expect((await f.request('PATCH', path, f.owner, {spaceId: f.a, action: 'retract'})).body.status).toBe('retracted')
  expect(await brief()).toMatchObject({hardConstraints: [], pendingConfirmations: []})
  expect((await f.request('PATCH', path, f.owner, {spaceId: f.a, action: 'confirm'})).status).toBe(400)
  expect((await f.request('PATCH', path, f.owner, {spaceId: f.a, action: 'confirm', confirmedByUser: true})).body.status).toBe('active')
  expect(await brief()).toMatchObject({hardConstraints: [{ingredient: '鸡蛋'}]})
  expect((await f.request('GET', `${auditPath}?spaceId=${f.a}`, f.member)).status).toBe(403)
  const audit = await f.request('GET', `${auditPath}?spaceId=${f.a}`, f.owner)
  expect(audit.body.filter((row: {factId: string}) => row.factId === fact.body.id).map((row: {action: string}) => row.action).sort())
    .toEqual(['fact.confirm', 'fact.create', 'fact.retract'])
  expect(JSON.stringify(audit.body)).not.toMatch(/家庭完整对话样例|https:\/\//)
})

it('shows unconfirmed preferences as low-confidence soft signals and respects cook-only visibility', async () => {
  const soft = await f.request('POST', factPath, f.member, {spaceId: f.a, subject: 'family', predicate: 'likes', object: '土豆'})
  expect(soft.status).toBe(200)
  const brief = async (token: string) => (await f.request('GET', `${briefPath}?spaceId=${f.a}`, token)).body
  const memberBrief = await brief(f.member)
  expect(memberBrief.softPreferences).toMatchObject([{object: '土豆', confidence: 0.5}])
  expect(memberBrief.hardConstraints).not.toContainEqual(expect.objectContaining({ingredient: '土豆'}))
  const patch = (data: object) => f.request('PATCH', `${factPath}/${soft.body.id}`, f.owner, {spaceId: f.a, ...data})
  expect((await patch({action: 'update', visibility: 'cook_only'})).status).toBe(200)
  expect((await brief(f.member)).softPreferences).toEqual([])
  expect((await brief(f.owner)).softPreferences).toMatchObject([{object: '土豆', confidence: 0.5}])
  expect((await patch({action: 'confirm', confirmedByUser: true})).status).toBe(200)
  expect((await brief(f.owner)).softPreferences).toMatchObject([{object: '土豆', confidence: 1}])
  expect((await patch({action: 'update', visibility: 'cook_only', object: '山药'})).status).toBe(200)
  expect((await brief(f.member)).softPreferences).toEqual([])
  expect((await brief(f.owner)).softPreferences).toMatchObject([{object: '山药'}])
  const query = `${factPath}?spaceId=${f.a}&status=active&predicate=likes`
  expect((await f.request('GET', query, f.member)).body).toEqual([])
  expect((await f.request('GET', query, f.owner)).body).toMatchObject([{id: soft.body.id}])
})
