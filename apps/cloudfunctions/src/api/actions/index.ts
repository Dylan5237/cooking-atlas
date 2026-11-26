import type {ActionHandler} from '../router'

// 业务动作在各自的文件里实现并在这里注册。
// 约定：每个动作先 requireOpenid / ensureUser，再按需 requireMember / requireOwner。

export const registeredActions: Record<string, ActionHandler> = {}
