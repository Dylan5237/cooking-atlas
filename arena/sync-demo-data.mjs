/**
 * 将参赛样例数据同步到小程序演示态，保证「智能体看到的家庭」与「用户看到的图鉴」一致。
 * 用法：node arena/sync-demo-data.mjs [--check]
 */
import {readFile, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dataDir = join(root, 'arena', 'agent', 'data')
const target = join(root, 'apps', 'miniprogram', 'src', 'state', 'demoData.ts')

const recipes = JSON.parse(await readFile(join(dataDir, 'demo-recipes.json'), 'utf8'))
const profile = JSON.parse(await readFile(join(dataDir, 'demo-profile.json'), 'utf8'))

for (const recipe of recipes) {
  delete recipe.coverKey
}

const output = `// 由 arena/sync-demo-data.mjs 生成，请勿手改；修改请改 arena/agent/data/*.json 后重新生成。
// 参赛样例数据，不含任何真实家庭数据。
import type {Recipe} from '@cooking-atlas/shared'

export const demoRecipeSeeds: Recipe[] = ${JSON.stringify(recipes, null, 2)}

export const demoFamilyProfile = ${JSON.stringify(profile, null, 2)}

export const demoSampleCoverIds: string[] = ['r04', 'r05']
`

if (process.argv.includes('--check')) {
  let current = ''
  try {
    current = await readFile(target, 'utf8')
  } catch {
    // 文件不存在视为不一致
  }
  if (current !== output) {
    console.error('demoData.ts 与 arena 样例数据不一致，请运行 node arena/sync-demo-data.mjs')
    process.exit(1)
  }
  console.log('demoData.ts 与 arena 样例数据一致')
} else {
  await writeFile(target, output, 'utf8')
  console.log('已生成 ' + target)
}
