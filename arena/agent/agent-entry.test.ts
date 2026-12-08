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
const officialPrompt = '请基于你已配置的角色和能力，使用代码包中预置的业务样例，执行所提交智能体支持的一次完整业务处理流程，并展示处理结果。处理过程中，请使用平台提供的模型服务配置，完成至少一次真实模型调用。如果处理需要额外的业务参数或素材，请使用代码包中为本次测试准备的示例数据，不等待用户继续输入或操作小程序页面。'
const fullOfficialPrompt = officialPrompt + '必要条件不满足时，请记录原因并结束执行。本次执行不得触发真实下单、支付、对外发送消息等业务操作。'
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
  it.each([
    ['官网完整指令', fullOfficialPrompt],
    ['官网补充声明', fullOfficialPrompt + '请将执行结果留存备查。'],
  ])('%s 使用随包样例完成配餐、确认和采购', async (_, prompt) => {
    const demo = JSON.parse(readFileSync(join(project, 'arena/agent/data/demo-request.json'), 'utf8'))
    const {exitCode, calls, result} = await runFixture([call('propose_menu', {servings: 4, mealType: 'dinner'})], prompt)
    expect(exitCode).toBe(0)
    expect(calls).toBeGreaterThan(0)
    expect(result).toMatchObject({
      prompt, status: 'ok', input: {request: demo.request}, usedFallback: false,
      confirmedPlan: {status: 'confirmed'},
    })
    expect(result.menu.items.length).toBeGreaterThan(0)
    expect(result.shoppingList.items.length).toBeGreaterThan(0)
    expect(result.input.memory.hardConstraints).toHaveLength(2)
    expect(result.input.memory.pendingConfirmations).toHaveLength(1)
  }, 30_000)

  it('检测入口能读取随包家庭记忆并记录 memoryUsed', async () => {
    const {exitCode, result} = await runFixture([
      call('get_family_memory', {}),
      call('propose_menu', {servings: 4, mealType: 'dinner'}),
    ])
    expect(exitCode).toBe(0)
    expect(result.memoryUsed).toBe(true)
    expect(result.input.memory.hardConstraints).toHaveLength(2)
    expect(result.toolTrace).toEqual(expect.arrayContaining([
      expect.objectContaining({name: 'get_family_memory'}),
    ]))
  }, 30_000)

  it('模型只返回文本时写入带兜底原因的失败结果并返回非零', async () => {
    const {exitCode, calls, result} = await runFixture([assistantText])
    expect(exitCode).toBe(1)
    expect(calls).toBe(1)
    expect(result).toMatchObject({
      status: 'failed',
      input: {request: expect.stringContaining('孩子不能吃辣也不能碰花生')},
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

  it('原样处理具体素食便当请求，按两位成人、二十分钟和不要主食输出', async () => {
    const prompt = '请为两位成人安排一桌清淡的素食便当，二十分钟内完成，不要主食。'
    const {exitCode, result} = await runFixture([
      call('propose_menu', {servings: 4, mealType: 'dinner', maxMinutes: 100, stapleRecipeId: 'r04', mustIncludeRecipeIds: ['r06', 'r04']}),
    ], prompt)
    expect(exitCode).toBe(0)
    expect(result).toMatchObject({status: 'ok', input: {request: prompt}, menu: {
      servings: 2, mealType: 'lunch', staplePolicy: 'none', stapleRecipeId: null,
      constraints: {vegetarian: true, maxMinutes: 20, staplePolicy: 'none'},
    }})
    expect(result.menu.items.every((item: {cookingMinutes: number; role: string}) => item.cookingMinutes <= 20 && item.role !== 'staple')).toBe(true)
    expect(result.confirmedPlan.items.map((item: {recipeId: string}) => item.recipeId)).not.toContain('r06')
    expect(JSON.stringify(result.shoppingList.items)).not.toMatch(/鲈鱼|大米|排骨|牛肉/)
  }, 30_000)

  it('本餐鸡蛋过敏从正式入口一直执行到确认快照和采购', async () => {
    const {exitCode, result} = await runFixture([
      call('propose_menu', {servings: 4, mealType: 'dinner', mustIncludeRecipeIds: ['r01', 'r13']}),
    ], '今晚家里四个人吃饭，孩子鸡蛋过敏')
    expect(exitCode).toBe(0)
    expect(result.menu.constraints.restrictions).toContain('鸡蛋')
    const confirmedIds = result.confirmedPlan.items.map((item: {recipeId: string}) => item.recipeId)
    expect(confirmedIds).not.toContain('r01')
    expect(confirmedIds).not.toContain('r13')
    expect(JSON.stringify(result.confirmedPlan.items)).not.toContain('鸡蛋')
    expect(JSON.stringify(result.shoppingList.items)).not.toMatch(/鸡蛋|花生|辣椒/)
  }, 30_000)
})
