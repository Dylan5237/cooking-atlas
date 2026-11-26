import {BizError, fail, ok, type Envelope} from '../envelope'
import type {AppCtx} from '../runtime/types'

export type ActionHandler = (ctx: AppCtx, event: Record<string, unknown>) => Promise<unknown>

/** 动作注册表。各业务模块在 actions/ 下注册，避免入口文件变成大杂烩。 */
export const actions: Record<string, ActionHandler> = {}

export function registerAction(name: string, handler: ActionHandler): void {
  actions[name] = handler
}

/**
 * 统一的动作分发。业务错误转成信封返回；意外异常只记动作名和错误消息，
 * 不记 event、身份和请求内容，返回 INTERNAL_ERROR。
 */
export async function handleEvent(ctx: AppCtx, event: unknown): Promise<Envelope> {
  const payload = (event && typeof event === 'object' ? event : {}) as Record<string, unknown>
  const action = typeof payload.action === 'string' ? payload.action : ''
  const handler = actions[action]
  if (!handler) return fail('INVALID_INPUT', '未知操作')
  try {
    return ok(await handler(ctx, payload))
  } catch (error) {
    if (error instanceof BizError) return fail(error.code, error.message, error.details)
    console.error('action failed', {action, message: error instanceof Error ? error.message : String(error)})
    return fail('INTERNAL_ERROR')
  }
}
