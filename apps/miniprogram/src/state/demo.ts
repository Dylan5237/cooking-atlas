import type {Recipe} from '@cooking-atlas/shared'
// 参赛样例数据统一由 arena/agent/data 生成，避免小程序与智能体看到两套菜谱。
import {demoRecipeSeeds, demoFamilyProfile as demoProfileSeed, demoSampleCoverIds as seedSampleCoverIds} from './demoData'
// 示例成品照来源（Unsplash 免费许可，仅演示数据使用，界面带「示例照片」标记）：
//   米饭 photo-1536304993881-ff6e9eefa2a6 / 汤面 photo-1569718212165-3a8278d5f624
import sampleRice from '../assets/sample-rice.jpg'
import sampleNoodles from '../assets/sample-noodles.jpg'

const localCovers: Record<string, string> = {r04: sampleRice, r05: sampleNoodles}

export const demoRecipes: Recipe[] = demoRecipeSeeds.map(recipe =>
  localCovers[recipe.id] ? {...recipe, coverUrl: localCovers[recipe.id]} : recipe)

/** 演示家庭档案：与独立检测入口使用同一份样例数据，非真实家庭。 */
export const demoFamilyProfile = demoProfileSeed

/** 演示数据中使用示例照片的菜谱（界面据此显示「示例照片」标记） */
export const demoSampleCoverIds: string[] = seedSampleCoverIds
