export type ApiStatusCode = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500

/** 可安全返回给客户端的错误：message 为可直接展示的中文。 */
export class HttpError extends Error {
  statusCode: ApiStatusCode
  code: string

  constructor(statusCode: ApiStatusCode, code: string, message: string) {
    super(message)
    this.name = 'HttpError'
    this.statusCode = statusCode
    this.code = code
  }
}

const MODULE_ERROR_STATUSES = new Set([400, 403, 404, 409])

/** 领域/AI 模块按约定抛 { statusCode, code, message }；其他异常保持原样交给 500 兜底。 */
export function translateModuleError(err: unknown): unknown {
  if (err instanceof HttpError) return err
  if (err && typeof err === 'object') {
    const candidate = err as { statusCode?: unknown; code?: unknown; message?: unknown }
    if (
      typeof candidate.statusCode === 'number' &&
      MODULE_ERROR_STATUSES.has(candidate.statusCode) &&
      typeof candidate.message === 'string' &&
      candidate.message.trim().length > 0
    ) {
      const code =
        typeof candidate.code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(candidate.code)
          ? candidate.code
          : 'REQUEST_FAILED'
      return new HttpError(candidate.statusCode as 400 | 403 | 404 | 409, code, candidate.message)
    }
  }
  return err
}
