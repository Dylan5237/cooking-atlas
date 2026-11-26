// 云存储 fileID 与空间归属。fileID 形如 cloud://<环境.桶>/<路径>。
// 归属只按路径判断：downloadFile / getTempFileURL 自己会拒绝不存在的 fileID，
// 所以这里不需要校验环境与桶名。

const FILE_ID_PATTERN = /^cloud:\/\/[^/]+\/(.+)$/

export function filePathOf(fileID: string): string | null {
  const match = FILE_ID_PATTERN.exec(fileID)
  return match ? match[1] : null
}

export function belongsToSpace(fileID: string, spaceId: string): boolean {
  const path = filePathOf(fileID)
  return !!path && path.startsWith(`spaces/${spaceId}/`)
}

export function spaceKeyPrefix(spaceId: string): string {
  return `spaces/${spaceId}/`
}
