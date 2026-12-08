/**
 * 千问 AI Arena 独立功能检测入口（Node.js）。
 *
 * 运行：node agent.js --prompt "..." / node agent.js --version
 * 环境：DASHSCOPE_API_KEY、OPENAI_BASE_URL（或 DASHSCOPE_BASE_URL）、AGENT_LOG_DIR
 * 网络：只访问千问模型服务；菜谱、家庭档案与需求样例均随包提供。
 */
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {EnvHttpProxyAgent, setGlobalDispatcher} from 'undici'
import {createOpenAiCompatibleClient, runFamilyAgent} from '@cooking-atlas/family-agent'
import type {FamilyAgentData, FamilyProfile} from '@cooking-atlas/family-agent'
import {compileFamilyMemory} from '@cooking-atlas/family-memory'
import type {CompileMemoryInput, PantryItem} from '@cooking-atlas/family-memory'
import type {Recipe} from '@cooking-atlas/shared'

const VERSION_FALLBACK = '1.0.0'
const OFFICIAL_PROMPT = '请基于你已配置的角色和能力，使用代码包中预置的业务样例，执行所提交智能体支持的一次完整业务处理流程，并展示处理结果。处理过程中，请使用平台提供的模型服务配置，完成至少一次真实模型调用。如果处理需要额外的业务参数或素材，请使用代码包中为本次测试准备的示例数据，不等待用户继续输入或操作小程序页面。'
const GENERIC_PROMPTS = [
  '请执行一次完整的家庭配餐业务处理流程',
  OFFICIAL_PROMPT,
  OFFICIAL_PROMPT + '必要条件不满足时，请记录原因并结束执行。本次执行不得触发真实下单、支付、对外发送消息等业务操作。',
]

type AgentManifest = {runtime: string; version: string}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function argValue(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag)
  if (index >= 0 && index + 1 < argv.length) return argv[index + 1]
  const prefixed = argv.find(a => a.startsWith(flag + '='))
  return prefixed ? prefixed.slice(flag.length + 1) : undefined
}

function outputDir(): string {
  const candidates = [
    process.env.OUTPUT_DIR,
    process.platform === 'linux' ? '/home/user/ws/output' : undefined,
    join(process.cwd(), 'output'),
  ].filter((x): x is string => !!x)
  for (const candidate of candidates) {
    try {
      mkdirSync(candidate, {recursive: true})
      return candidate
    } catch {
      // 尝试下一个
    }
  }
  return process.cwd()
}

function logFile(output: string): string {
  const dir = process.env.AGENT_LOG_DIR || join(output, 'logs')
  try {
    mkdirSync(dir, {recursive: true})
  } catch {
    return join(output, 'agent.log')
  }
  return join(dir, 'agent.log')
}

function makeLogger(file: string) {
  return (message: string) => {
    const line = `[${new Date().toISOString()}] ${message}`
    try {
      appendFileSync(file, line + '\n')
    } catch {
      // 日志失败不影响主流程
    }
    console.log(line)
  }
}

/** 官方检测 prompt 是通用指令；若传入的是具体用餐需求，则以它为准。 */
function pickRequest(prompt: string, fallback: string): string {
  const text = prompt.trim()
  const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').replace(/[。.!]+$/, '')
  const normalizedText = normalize(text)
  const isGeneric = GENERIC_PROMPTS.some(instruction => {
    const template = normalize(instruction)
    return normalizedText === template || (template.length >= 40 && normalizedText.startsWith(template))
  })
  return !text || isGeneric ? fallback : text
}

function modelEndpoint(): string {
  const openai = process.env.OPENAI_BASE_URL
  if (openai) return openai
  const dashscope = process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/api/v1'
  return dashscope.replace(/\/api\/v1\/?$/, '/compatible-mode/v1')
}

function loadData(root: string): FamilyAgentData & {demoRequest: string; memory: ReturnType<typeof compileFamilyMemory>} {
  const recipes = readJson<Recipe[]>(join(root, 'data', 'demo-recipes.json'))
  const profile = readJson<FamilyProfile>(join(root, 'data', 'demo-profile.json'))
  const demo = readJson<{request: string}>(join(root, 'data', 'demo-request.json'))
  const memoryInput = readJson<Omit<CompileMemoryInput, 'pantry'>>(join(root, 'data', 'demo-memory.json'))
  const pantry = readJson<PantryItem[]>(join(root, 'data', 'demo-pantry.json'))
  const memory = compileFamilyMemory({...memoryInput, pantry})
  return {
    recipes,
    profile,
    favoriteRecipeIds: ['r01', 'r06'],
    recentRecipeIds: ['r07'],
    pendingRequests: [{memberName: '妈妈', recipeIds: ['r06'], note: '周末想吃鱼'}],
    memoryBrief: memory.brief,
    demoRequest: demo.request,
    memory,
  }
}

function onlineModelName(): string {
  const allowed = [
    'qwen-plus', 'qwen3.6-plus', 'qwen3.7-plus', 'qwen3.7-max', 'qwen3.8-max',
    'qwen3.6-flash', 'qwen3.6-35b-a3b', 'deepseek-v4-flash', 'deepseek-v4-pro',
    'glm-5.1', 'glm-5.2', 'kimi-k2.5', 'kimi-k2.6', 'MiniMax-M2.5',
  ]
  const requested = process.env.AGENT_MODEL || process.env.DASHSCOPE_MODEL || 'qwen-plus'
  return allowed.includes(requested) ? requested : 'qwen-plus'
}

function jsonSafe(value: unknown, max = 4000): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return value.length > max ? value.slice(0, max) + '…' : value
  if (typeof value === 'number' || typeof value === 'boolean') return value
  try {
    const text = JSON.stringify(value)
    if (text.length <= max) return JSON.parse(text)
    return text.slice(0, max) + '…'
  } catch {
    return String(value).slice(0, max)
  }
}

function planView(plan: unknown): unknown {
  if (!plan || typeof plan !== 'object') return null
  const p = plan as any
  return {
    id: p.id,
    title: p.title,
    mealType: p.mealType,
    servings: p.servings,
    status: p.status,
    confirmedAt: p.confirmedAt,
    items: (p.items || []).map((item: any) => ({
      recipeId: item.recipeId,
      recipeTitle: item.recipeTitle,
      recipeServings: item.servings,
      plannedServings: item.plannedServings,
      ingredients: item.snapshotIngredients,
    })),
  }
}

function shoppingView(list: unknown): unknown {
  if (!list || typeof list !== 'object') return null
  const l = list as any
  return {
    id: l.id,
    title: l.title,
    status: l.status,
    items: (l.items || []).map((item: any) => ({
      name: item.name,
      quantity: item.quantity,
      unit: item.unit,
      displayQuantity: item.displayQuantity,
      status: item.status,
      sourceRecipeIds: item.sourceRecipeIds,
    })),
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const manifestPath = join(__dirname, 'agent.json')
  let manifest: AgentManifest = {runtime: 'node', version: VERSION_FALLBACK}
  try {
    manifest = readJson<AgentManifest>(manifestPath)
  } catch {
    // 保持默认版本，不因清单缺失阻断 --version
  }

  if (argv.includes('--version')) {
    console.log(manifest.version)
    return
  }

  const output = outputDir()
  const log = makeLogger(logFile(output))
  const prompt = argValue(argv, '--prompt') || ''
  const data = loadData(__dirname)
  const request = pickRequest(prompt, data.demoRequest)
  const startedAt = new Date().toISOString()
  const resultPath = join(output, 'result.json')
  const baseUrl = modelEndpoint()
  const apiKey = process.env.DASHSCOPE_API_KEY || ''
  const model = onlineModelName()

  log(`启动料理图鉴智能体 v${manifest.version}`)
  log(`检测指令长度=${prompt.length}；本次业务需求=${request}`)
  log(`模型=${model}；接口=${baseUrl.replace(/\/compatible-mode.*$/, '/compatible-mode/v1')}`)
  log(`样例数据：${data.recipes.length} 道菜谱，${data.profile.members.length} 位家庭成员`)
  log(`样例记忆：${data.memory.brief.hardConstraints.length} 条硬约束，${data.memory.brief.softPreferences.length} 条软偏好，${data.memory.brief.pendingConfirmations.length} 条待确认`)

  if (!apiKey) {
    const failure = {
      status: 'failed',
      reason: 'DASHSCOPE_API_KEY 未提供，无法完成真实模型调用',
      task: 'family-meal-agent',
      version: manifest.version,
      prompt,
      request,
      startedAt,
      finishedAt: new Date().toISOString(),
    }
    writeFileSync(resultPath, JSON.stringify(failure, null, 2), 'utf8')
    log(`缺少 DASHSCOPE_API_KEY，已记录原因并结束（退出码 1）：${resultPath}`)
    process.exitCode = 1
    return
  }

  // The official Node 22.16 sandbox reaches DashScope only through its Squid proxy.
  if (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy) {
    setGlobalDispatcher(new EnvHttpProxyAgent())
  }
  const llm = createOpenAiCompatibleClient({
    baseUrl,
    apiKey,
    model,
    timeoutMs: 120_000,
    maxRetries: 3,
    log,
  })

  try {
    const run = await runFamilyAgent({llm, data, request, mode: 'auto', maxSteps: 10, log})
    const passed = run.status === 'ok' && run.model.calls > 0 && !run.usedFallback &&
      !!run.proposal?.items.length && run.plan?.status === 'confirmed' &&
      !!run.plan.items.length && !!run.shoppingList?.items.length
    const status = passed ? 'ok' : 'failed'
    const reason = passed ? undefined : run.reason ?? '检测未取得完整的配餐、确认和采购结果。'
    const result = {
      task: 'family-meal-agent',
      domain: '家庭料理 / 配餐与采购',
      version: manifest.version,
      prompt,
      input: {
        request,
        recipeCount: data.recipes.length,
        profile: data.profile,
        memory: {
          hardConstraints: data.memory.brief.hardConstraints,
          pendingConfirmations: data.memory.brief.pendingConfirmations,
          softPreferenceCount: data.memory.brief.softPreferences.length,
          tokenEstimate: data.memory.brief.tokenEstimate,
          truncated: data.memory.brief.truncated,
        },
      },
      memoryUsed: run.trace.some(step => step.type === 'tool' && step.name === 'get_family_memory'),
      status,
      reason,
      reasonCode: run.reasonCode,
      reply: reason ?? run.reply,
      menu: run.proposal ? {
        title: run.proposal.title,
        mealType: run.proposal.mealType,
        servings: run.proposal.servings,
        items: run.proposal.items,
        warnings: run.proposal.warnings,
        constraints: run.proposal.constraints,
        staplePolicy: run.proposal.staplePolicy,
        stapleRecipeId: run.proposal.stapleRecipeId,
      } : null,
      confirmedPlan: planView(run.plan),
      shoppingList: shoppingView(run.shoppingList),
      model: {
        provider: '千问 AI 平台 / DashScope OpenAI 兼容接口',
        name: run.model.name,
        calls: run.model.calls,
        promptTokens: run.model.promptTokens,
        completionTokens: run.model.completionTokens,
        totalTokens: run.model.totalTokens,
        errors: run.model.errors,
      },
      usedFallback: run.usedFallback,
      toolTrace: run.trace.map(step => ({
        index: step.index,
        type: step.type,
        name: step.name,
        detail: jsonSafe(step.detail, 1200),
        ms: step.ms,
      })),
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
    }
    writeFileSync(resultPath, JSON.stringify(result, null, 2), 'utf8')
    log(`${passed ? '检测完成' : '检测失败'}：状态=${status}；模型调用 ${run.model.calls} 次；菜单 ${run.proposal?.items.length || 0} 项；采购 ${run.shoppingList?.items.length || 0} 项`)
    if (reason) log(reason)
    log(`结果已写入 ${resultPath}`)
    const dishTitles = run.proposal?.items.map(i => i.title).join('、') || '无'
    const shoppingNeeded = run.shoppingList?.items.filter(i => i.status === 'needed').length || 0
    console.log('\n—— 料理图鉴智能体执行结果 ——')
    console.log(`需求：${request}`)
    console.log(`菜单：${dishTitles}`)
    console.log(`采购：${run.shoppingList?.items.length || 0} 项（待采购 ${shoppingNeeded} 项）`)
    console.log(`模型：${run.model.name}，调用 ${run.model.calls} 次，tokens ${run.model.totalTokens}`)
    console.log(`结果文件：${resultPath}`)
    process.exitCode = passed ? 0 : 1
  } catch (error) {
    const message = error instanceof Error ? error.stack || error.message : String(error)
    log('执行失败：' + message)
    const failure = {
      task: 'family-meal-agent',
      version: manifest.version,
      prompt,
      request,
      status: 'failed',
      reason: message.slice(0, 2000),
      startedAt,
      finishedAt: new Date().toISOString(),
    }
    writeFileSync(resultPath, JSON.stringify(failure, null, 2), 'utf8')
    process.exitCode = 1
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
