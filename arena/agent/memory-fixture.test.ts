import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'
import {compileFamilyMemory} from '@cooking-atlas/family-memory'
import type {CompileMemoryInput, PantryItem} from '@cooking-atlas/family-memory'

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), 'data')
const memoryFixture = JSON.parse(readFileSync(join(fixtureDir, 'demo-memory.json'), 'utf8')) as Omit<CompileMemoryInput, 'pantry'>
const pantryFixture = JSON.parse(readFileSync(join(fixtureDir, 'demo-pantry.json'), 'utf8')) as PantryItem[]

describe('随包家庭记忆样例', () => {
  it('能编译出 4 周记忆，并保持硬约束与待确认的边界', () => {
    const result = compileFamilyMemory({...memoryFixture, pantry: pantryFixture})

    expect(result.brief.hardConstraints).toHaveLength(2)
    expect(result.brief.hardConstraints.map(item => item.ingredient).sort()).toEqual(['花生', '辣椒'])
    expect(result.brief.hardConstraints.some(item => item.ingredient === '牛奶')).toBe(false)
    expect(result.brief.pendingConfirmations).toHaveLength(1)
    expect(result.brief.pendingConfirmations[0]).toMatchObject({memberName: '小满', ingredient: '牛奶', restrictionType: 'allergy'})

    expect(result.brief.softPreferences.some(item => item.object === '莲藕花生排骨汤' && item.predicate === 'dislikes')).toBe(true)
    expect(result.brief.softPreferences.some(item => item.object === '清蒸鲈鱼' && item.predicate === 'likes')).toBe(true)
    expect(result.brief.softPreferences.find(item => item.object === '清蒸鲈鱼')?.evidenceCount).toBeGreaterThanOrEqual(3)

    expect(result.brief.recent.cooked.some(item => item.recipeId === 'r06')).toBe(true)
    expect(result.brief.recent.cooked.some(item => item.recipeId === 'r03')).toBe(false)
    expect(result.brief.recent.leftovers.some(item => item.recipeId === 'r02')).toBe(true)

    expect(result.brief.pantry.some(item => item.name === '青菜' && item.expiringSoon)).toBe(true)
    expect(result.brief.pantry.some(item => item.name === '排骨')).toBe(false)
    expect(result.brief.tokenEstimate).toBeLessThanOrEqual(800)
    expect(result.brief.overBudget).toBe(false)
  })
})
