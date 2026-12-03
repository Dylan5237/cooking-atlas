import type {ActionHandler} from '../router'
import './session'
import './recipes'
import './bootstrap'

// 业务动作在各自的文件里实现，并在本文件导入以完成注册。
// 约定：每个动作先 requireOpenid / ensureUser，再按需 requireMember / requireOwner。

export const registeredActions: Record<string, ActionHandler> = {}
