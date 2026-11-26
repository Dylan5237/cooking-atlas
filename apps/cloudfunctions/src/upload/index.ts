import {fail} from '../envelope'
import {createRuntimeContext} from '../runtime/sdk'

// atlas-upload：客户端直传的文件在这里校验并落到正式路径。
// 具体动作在 upload/ 下实现后接入；当前先保留入口，保证构建链路完整。
export async function main() {
  try {
    createRuntimeContext()
  } catch (error) {
    console.error('runtime init failed', error instanceof Error ? error.message : String(error))
    return fail('INTERNAL_ERROR', '运行时初始化失败')
  }
  return fail('INVALID_INPUT', '未知操作')
}
