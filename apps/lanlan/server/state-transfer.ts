import { brotliCompress, constants, gzip } from 'node:zlib'
import type { State } from '../contract'
import type { AssetEncoding } from './static-assets'

/** 低于该字节数的 State 直接返回原文，避免小文档压缩开销。 */
export const STATE_COMPRESS_MIN_BYTES = 32 * 1024

type InviteBearingState = Pick<State, 'members' | 'invite'>

/**
 * 仅两位成员已绑定且实际 State 中 invite 为 null（无有效邀请码）时可压缩。
 * 判定使用服务端已构造的 State 字段，不检查序列化文本。
 */
export function isCompressibleState(state: InviteBearingState): boolean {
  return state.invite === null && Array.isArray(state.members) && state.members.length === 2
}

/** 使用异步 zlib 低压缩级别编码 State 原文，不缓存结果。 */
export function compressStateBody(raw: Buffer, encoding: AssetEncoding): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const done = (err: Error | null, result?: Buffer) => {
      if (err) reject(err)
      else resolve(result as Buffer)
    }
    if (encoding === 'br') {
      brotliCompress(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } }, done)
    } else {
      gzip(raw, { level: 1 }, done)
    }
  })
}
