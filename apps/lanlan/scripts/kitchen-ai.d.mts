import type { Server } from 'node:http'

export type KitchenAiOptions = {
  linkKey: string
  localKey: string
  upstreamUrl?: string
  timeoutMs?: number
  maxBodyBytes?: number
  maxResponseBytes?: number
  maxConcurrent?: number
  maxRequestsPerWindow?: number
  windowMs?: number
}

export type StartKitchenAiOptions = KitchenAiOptions & { port?: number }

export type EntryConfig = {
  linkKey: string
  localKey: string
}

export type RunningKitchenAi = {
  server: Server
  host: string
  port: number
  url: string
  close: () => Promise<void>
}

export const HOST: '127.0.0.1'
export const PORT: 44319
export const UPSTREAM_URL: 'http://127.0.0.1:3425/v1/chat/completions'
export const MODEL: 'auto/deepseek-flash'
export const DRAFT_SYSTEM_PREFIX: string
export const RECOMMEND_SYSTEM_PREFIX: string

export function readEntryConfig(env?: Record<string, string | undefined>): EntryConfig
export function createKitchenAiServer(options: KitchenAiOptions): Server
export function startKitchenAiServer(options: StartKitchenAiOptions): Promise<RunningKitchenAi>
