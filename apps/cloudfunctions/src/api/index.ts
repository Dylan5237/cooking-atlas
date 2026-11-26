import {fail} from '../envelope'
import {createRuntimeContext} from '../runtime/sdk'
import {handleEvent} from './router'
import './actions'

// atlas-api 入口：只做运行时组装和错误兜底。
// 动作在 actions/ 下注册；业务逻辑不引用 wx-server-sdk。
export async function main(event: unknown) {
  let ctx
  try {
    ctx = createRuntimeContext()
  } catch (error) {
    console.error('runtime init failed', error instanceof Error ? error.message : String(error))
    return fail('INTERNAL_ERROR', '运行时初始化失败')
  }
  return handleEvent(ctx, event)
}
