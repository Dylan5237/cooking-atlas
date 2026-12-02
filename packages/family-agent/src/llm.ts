import type {LlmChatRequest, LlmChatResponse, LlmClient, LlmMessage, LlmToolCall, LlmUsage} from './index'

/**
 * OpenAI 兼容 Chat Completions 客户端（千问 DashScope 兼容模式）。
 * 只用 fetch，无第三方依赖；429/5xx 做指数退避，401/400 直接报错。
 */
export type OpenAiCompatibleOptions = {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs?: number
  maxRetries?: number
  retryBaseMs?: number
  fetchImpl?: typeof fetch
  log?: (message: string) => void
  /** 每次 HTTP 尝试前取得结算函数。扣减与结算失败时停止调用。 */
  beforeAttempt?: (body: string, maxTokens: number | undefined) => (usage?: LlmUsage) => void
}

function chatEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/$/, '')
  if (!base) throw new Error('OPENAI_BASE_URL 为空')
  const versioned = /\/v\d+$/.test(base) ? base : base + '/v1'
  return versioned + '/chat/completions'
}

function normalizeContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(part => typeof part === 'string' ? part : (part && typeof part === 'object' && typeof (part as any).text === 'string' ? (part as any).text : ''))
      .join('')
  }
  return ''
}

function normalizeToolCalls(raw: unknown): LlmToolCall[] {
  if (!Array.isArray(raw)) return []
  return raw.map((call: any, index: number) => ({
    id: String(call?.id || `call_${index}`),
    type: 'function' as const,
    function: {
      name: String(call?.function?.name || ''),
      arguments: typeof call?.function?.arguments === 'string' ? call.function.arguments : JSON.stringify(call?.function?.arguments ?? {}),
    },
  })).filter(call => call.function.name)
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function createOpenAiCompatibleClient(opts: OpenAiCompatibleOptions): LlmClient {
  const endpoint = chatEndpoint(opts.baseUrl)
  const timeoutMs = opts.timeoutMs ?? 120_000
  const maxRetries = opts.maxRetries ?? 3
  const retryBaseMs = opts.retryBaseMs ?? 2000
  const fetchImpl = opts.fetchImpl || fetch
  const log = opts.log || (() => {})

  return {
    model: opts.model,
    async chat(req: LlmChatRequest): Promise<LlmChatResponse> {
      const body: Record<string, unknown> = {
        model: req.model || opts.model,
        messages: req.messages,
        temperature: req.temperature ?? 0.2,
        stream: false,
      }
      if (req.maxTokens) body.max_tokens = req.maxTokens
      if (req.tools && req.tools.length) {
        body.tools = req.tools
        body.tool_choice = 'auto'
      }
      const serializedBody = JSON.stringify(body)
      let lastError: Error | null = null
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const settle = opts.beforeAttempt?.(serializedBody, req.maxTokens)
        let usage: LlmUsage | undefined
        let delay: number
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + opts.apiKey,
            },
            body: serializedBody,
            signal: controller.signal,
            redirect: settle ? 'error' : undefined,
          })
          const text = await response.text()
          if (!response.ok) {
            const retryable = response.status === 429 || response.status >= 500
            const error = new Error(`模型接口 HTTP ${response.status}：${text.slice(0, 500)}`)
            if (!retryable || attempt === maxRetries) throw error
            const retryAfter = Number(response.headers.get('retry-after'))
            delay = Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(30_000, retryAfter * 1000)
              : retryBaseMs * Math.pow(2, attempt)
            log(`模型接口 ${response.status}，${delay}ms 后重试（${attempt + 1}/${maxRetries}）`)
          } else {
            let data: any
            try {
              data = JSON.parse(text)
            } catch {
              throw new Error('模型接口返回非 JSON：' + text.slice(0, 300))
            }
            const choice = data?.choices?.[0]
            if (!choice?.message) throw new Error('模型接口返回缺少 choices[0].message：' + text.slice(0, 300))
            const message: LlmMessage = {
              role: 'assistant',
              content: normalizeContent(choice.message.content),
              tool_calls: normalizeToolCalls(choice.message.tool_calls),
            }
            if (!message.tool_calls?.length) delete message.tool_calls
            usage = data.usage
              ? {
                prompt_tokens: data.usage.prompt_tokens,
                completion_tokens: data.usage.completion_tokens,
                total_tokens: data.usage.total_tokens,
              }
              : undefined
            return {message, usage, model: data.model || opts.model, finishReason: choice.finish_reason}
          }
        } catch (error) {
          const normalized = error instanceof Error ? error : new Error(String(error))
          lastError = normalized
          const retryable = normalized.name === 'AbortError' || /fetch failed|network|ECONN|ETIMEDOUT|HTTP 429|HTTP 5\d\d/i.test(normalized.message)
          if (!retryable || attempt === maxRetries) throw normalized
          delay = retryBaseMs * Math.pow(2, attempt)
          log(`模型调用异常：${normalized.message}，${delay}ms 后重试（${attempt + 1}/${maxRetries}）`)
        } finally {
          clearTimeout(timer)
          settle?.(usage)
        }
        await sleep(delay)
      }
      throw lastError || new Error('模型调用失败')
    },
  }
}
