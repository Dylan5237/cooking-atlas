import {compileFamilyMemory, stableFactId} from '@cooking-atlas/family-memory'
import type {FamilyFactInput, FoodEvent} from '@cooking-atlas/family-memory'
import {demoFamilyProfile, demoRecipes} from './demo'

export function demoMemoryFixture(now = new Date()) {
  const {spaceId, restrictions, defaultServings} = demoFamilyProfile
  const timestamp = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString()
  const facts: FamilyFactInput[] = [
    ...restrictions.map(({memberName, ingredient, type, severity}) => ({
      subject: `member:${memberName}` as const, predicate: type as 'allergy' | 'avoid', object: ingredient,
      severity: severity as 'strict',
    })),
    {subject: 'family', predicate: 'time_budget', object: '工作日 30 分钟'},
    {subject: 'family', predicate: 'portion', object: String(defaultServings)},
    {subject: 'family', predicate: 'likes', object: '清蒸鲈鱼'},
  ].map((fact: Pick<FamilyFactInput, 'subject' | 'predicate' | 'object' | 'severity'>) => ({
    ...fact, spaceId, id: stableFactId(spaceId, fact.subject, fact.predicate, fact.object),
    source: 'profile', confirmedByUser: true, lastSeenAt: timestamp(26), lastConfirmedAt: timestamp(26),
  }))
  const events: FoodEvent[] = [[28, 'r03'], [23, 'r06'], [18, 'r01'], [14, 'r07'],
    [10, 'r10'], [5, 'r06'], [3, 'r12'], [1, 'r02']].map(([daysAgo, recipeId], index) => ({
    id: `demo-cook-${index}`, spaceId, type: 'cook', source: 'app', occurredAt: timestamp(Number(daysAgo)),
    payload: {recipeId, recipeTitle: demoRecipes.find(recipe => recipe.id === recipeId)?.title},
  }))
  events.push({
    id: 'demo-milk', spaceId, type: 'note', source: 'voice', occurredAt: timestamp(6),
    payload: {suggestedRestriction: {memberName: '小满', ingredient: '牛奶', type: 'allergy'}},
  }, {
    id: 'demo-rating', spaceId, type: 'rating', source: 'app', occurredAt: timestamp(5),
    payload: {recipeId: 'r06', recipeTitle: '清蒸鲈鱼', score: 5},
  })
  return {events, facts}
}

export function compileDemoMemory({events, facts}: ReturnType<typeof demoMemoryFixture>, now = new Date()) {
  const {spaceId, pantry} = demoFamilyProfile
  const portion = facts.find(fact => fact.subject === 'family' && fact.predicate === 'portion' && fact.status !== 'retracted')
  return compileFamilyMemory({spaceId, events, facts, now, profile: {defaultServings: Number(portion?.object) || undefined, pantry}})
}
