/** 云函数的统一返回信封。业务错误一律返回，不 throw。 */
export type Ok<T> = {ok: true; data: T}
export type Err = {ok: false; code: string; message?: string; details?: unknown}
export type Envelope<T = unknown> = Ok<T> | Err

export function ok<T>(data: T): Ok<T> {
  return {ok: true, data}
}

export function fail(code: string, message?: string, details?: unknown): Err {
  const result: Err = {ok: false, code}
  if (message) result.message = message
  if (details !== undefined) result.details = details
  return result
}

/** 业务错误。在动作内部抛出，由路由统一转成信封。 */
export class BizError extends Error {
  constructor(readonly code: string, message?: string, readonly details?: unknown) {
    super(message ?? code)
    this.name = 'BizError'
  }
}
