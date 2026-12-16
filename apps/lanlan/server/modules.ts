import type { AiInput, AiResult, Person, Restaurant, State } from '../contract'
import { applyCommand as applyCommandFromDomain } from './domain'
import { aiCapabilities as aiCapabilitiesFromAi, assist as assistFromAi } from './ai'

/**
 * 领域与 AI 模块的静态引入点。运行服务只通过这些约定接口调用它们；
 * 模块交付前，server 测试可在边界上整体替换本文件。
 */
export function applyCommand(
  store: Restaurant,
  actor: Person,
  input: unknown,
  ownsPhoto: (id: string) => boolean,
): void {
  return applyCommandFromDomain(store, actor, input, ownsPhoto)
}

export function aiCapabilities(): State['ai'] {
  return aiCapabilitiesFromAi()
}

export function assist(
  store: Restaurant,
  actor: Person,
  input: AiInput | unknown,
  readPhoto: (id: string) => Buffer | undefined,
): Promise<AiResult> {
  return assistFromAi(store, actor, input, readPhoto)
}
