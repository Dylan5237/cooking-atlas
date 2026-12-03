import type {z} from 'zod'
import {BizError} from './envelope'

/** 入参校验：失败统一成 INVALID_INPUT，details 带字段路径。 */
export function parseInput<T>(schema: z.ZodType<T>, payload: unknown): T {
  const result = schema.safeParse(payload)
  if (!result.success) {
    const issues = result.error.issues.map(issue => ({path: issue.path.join('.'), message: issue.message}))
    throw new BizError('INVALID_INPUT', '入参不合法', issues)
  }
  return result.data
}
