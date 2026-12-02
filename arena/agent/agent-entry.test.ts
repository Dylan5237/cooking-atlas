import {execFile} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {createServer} from 'node:http'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import type {LlmMessage} from '@cooking-atlas/family-agent'
import {describe, expect, it} from 'vitest'

const project = fileURLToPath(new URL('../../', import.meta.url))
const runCommand = promisify(execFile)
const officialPrompt = '独立功能检测。请使用代码包中预置的示例数据，通过真实模型调用运行完整业务处理流程，完成家庭用餐需求的处理、菜单确认和采购清单生成。检测过程请自行完成各个步骤，不等待用户交互。'
const assistantText: LlmMessage = {role: 'assistant', content: '菜单和采购清单已生成。'}

function call(name: string, args: Record<string, unknown>): LlmMessage {
  return {role: 'assistant', content: null, tool_calls: [{id: name, function: {name, arguments: JSON.stringify(args)}}]}
}

async function runFixture(messages: LlmMessage[], prompt = officialPrompt) {
  const output = mkdtempSync(join(tmpdir(), 'cooking-atlas-agent-'))
  let calls = 0
  const server = createServer((request, response) => {
    request.on('end', () => {
      const message = messages[calls++] ?? assistantText
      response.writeHead(200, {'content-type': 'application/json'})
      response.end(JSON.stringify({choices: [{message}]}))
    })
    request.resume()
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const {port} = server.address() as AddressInfo
    const localEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:^|_)proxy$/i.test(key)))
    let exitCode = 0
    try {
      await runCommand(process.execPath, ['--import', 'tsx', 'arena/agent/agent-entry.ts', '--prompt', prompt], {
        cwd: project,
        timeout: 25_000,
        env: {
          ...localEnv,
          OUTPUT_DIR: output,
          AGENT_LOG_DIR: join(output, 'logs'),
          DASHSCOPE_API_KEY: 'fixture-key',
          TSX_DISABLE_CACHE: '1',
          OPENAI_BASE_URL: `http://127.0.0.1:${port}/v1`,
          NO_PROXY: '127.0.0.1,localhost',
        },
      })
    } catch (error) {
      const code = (error as {code?: number | string} | null)?.code
      if (typeof code !== 'number') throw error
      exitCode = code
    }
    return {exitCode, calls, result: JSON.parse(readFileSync(join(output, 'result.json'), 'utf8'))}
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(output, {recursive: true, force: true})
  }
}

describe('正式检测入口', () => {
  it('模型只返回文本时写入带兜底原因的失败结果并返回非零', async () => {
    const {exitCode, calls, result} = await runFixture([assistantText])
    expect(exitCode).toBe(1)
    expect(calls).toBe(1)
    expect(result).toMatchObject({
      status: 'failed',
      usedFallback: true,
      reason: expect.stringContaining('本地兜底'),
      confirmedPlan: null,
      shoppingList: null,
    })
    expect(result.reply).toBe(result.reason)
  }, 30_000)

  it('每道菜限制为 1 分钟且没有候选时返回非零', async () => {
    const {exitCode, result} = await runFixture([
      call('propose_menu', {servings: 4, mealType: 'dinner', maxMinutes: 100}),
    ], '今晚吃饭，每道菜不超过 1 分钟')
    expect(exitCode).toBe(1)
    expect(result).toMatchObject({
      status: 'failed',
      usedFallback: false,
      reason: expect.stringContaining('1 分钟'),
      menu: null,
      confirmedPlan: null,
      shoppingList: null,
    })
  }, 30_000)

  it('模型请求确认过敏菜时保留工具失败并返回非零', async () => {
    const {exitCode, result} = await runFixture([
      call('propose_menu', {servings: 4, mealType: 'dinner'}),
      call('confirm_menu', {recipeIds: ['r14']}),
    ])
    expect(exitCode).toBe(1)
    expect(result).toMatchObject({
      status: 'failed',
      usedFallback: false,
      reason: expect.stringContaining('过敏或忌口'),
      confirmedPlan: null,
      shoppingList: null,
      toolTrace: expect.arrayContaining([
        expect.objectContaining({name: 'confirm_menu', detail: expect.stringContaining('失败')}),
      ]),
    })
  }, 30_000)

  it('模型提交有效候选后可以自动确认全部候选并生成采购', async () => {
    const {exitCode, result} = await runFixture([call('propose_menu', {servings: 4, mealType: 'dinner'})])
    expect(exitCode).toBe(0)
    expect(result).toMatchObject({status: 'ok', usedFallback: false, confirmedPlan: {status: 'confirmed'}})
    expect(result.menu.items).toEqual(expect.arrayContaining([expect.objectContaining({recipeId: 'r04'})]))
    expect(result.confirmedPlan.items).toEqual(expect.arrayContaining([expect.objectContaining({recipeId: 'r04'})]))
    expect(result.shoppingList.items).toEqual(expect.arrayContaining([expect.objectContaining({sourceRecipeIds: ['r04']})]))
  }, 30_000)
})
