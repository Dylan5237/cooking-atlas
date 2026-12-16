import { useEffect, useId, useRef, useState } from 'react'
import { ApiError, photoUrl, uploadPhoto } from '../lib/api'
import { CameraIcon, RefreshIcon, TrashIcon } from './Icons'

type Props = {
  value: string | null
  onChange: (photoId: string | null) => void
  label?: string
  emptyText?: string
  compact?: boolean
  onUploadingChange?: (uploading: boolean) => void
}

export function PhotoUploader({
  value,
  onChange,
  label = '实拍照片',
  emptyText = '拍照或从相册选一张图',
  compact = false,
  onUploadingChange,
}: Props) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const previewRef = useRef<string | null>(null)
  const uploadRef = useRef<{ id: number; controller: AbortController } | null>(null)
  const nextUploadIdRef = useRef(0)
  const previousValueRef = useRef(value)
  const onUploadingChangeRef = useRef(onUploadingChange)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastFile, setLastFile] = useState<File | null>(null)

  onUploadingChangeRef.current = onUploadingChange

  useEffect(() => {
    onUploadingChange?.(uploading)
  }, [uploading, onUploadingChange])

  function revokePreview() {
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current)
      previewRef.current = null
    }
  }

  function clearPreview() {
    revokePreview()
    setPreviewUrl(null)
  }

  function showPreview(file: File) {
    revokePreview()
    const objectUrl = URL.createObjectURL(file)
    previewRef.current = objectUrl
    setPreviewUrl(objectUrl)
  }

  function cancelActiveUpload() {
    const active = uploadRef.current
    if (!active) return
    uploadRef.current = null
    active.controller.abort()
  }

  // 卸载后不提交迟到回调，并让父层结束 uploading 状态
  useEffect(() => {
    return () => {
      cancelActiveUpload()
      revokePreview()
      onUploadingChangeRef.current?.(false)
    }
  }, [])

  // 外部已保存照片变化时取消进行中的上传，避免把迟到结果写回新值
  useEffect(() => {
    if (previousValueRef.current === value) return
    previousValueRef.current = value
    cancelActiveUpload()
    revokePreview()
    setPreviewUrl(null)
    setUploading(false)
    setLastFile(null)
    setError(null)
  }, [value])

  async function processFile(file: File) {
    cancelActiveUpload()
    const uploadId = ++nextUploadIdRef.current
    const controller = new AbortController()
    uploadRef.current = { id: uploadId, controller }
    setLastFile(file)
    setError(null)
    showPreview(file)
    setUploading(true)
    try {
      const res = await uploadPhoto(file, controller.signal)
      if (uploadRef.current?.id !== uploadId) return
      uploadRef.current = null
      clearPreview()
      setUploading(false)
      onChange(res.id)
    } catch (err) {
      if (uploadRef.current?.id !== uploadId) return
      uploadRef.current = null
      clearPreview()
      setUploading(false)
      const msg = err instanceof ApiError ? err.message : '图片上传失败，请重试'
      setError(msg)
    }
  }

  function handleSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    void processFile(file)
  }

  function handleClear() {
    cancelActiveUpload()
    clearPreview()
    setUploading(false)
    setLastFile(null)
    setError(null)
    onChange(null)
  }

  const displaySrc = previewUrl || (value ? photoUrl(value) : null)

  return (
    <div>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        tabIndex={-1}
        aria-label={label}
        accept="image/jpeg,image/png,image/webp,image/*"
        className="sr-only"
        onChange={handleSelect}
      />

      {displaySrc ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div
            className={`photo-box ${compact ? 'ratio-4x3' : 'ratio-16x10'}`}
            style={{
              maxHeight: compact ? 160 : 220,
              border: '1px solid var(--line-hairline)',
            }}
          >
            <img src={displaySrc} alt={label} />
            {uploading && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background: 'rgba(35, 29, 24, 0.45)',
                  color: 'var(--ink-inverse)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 13,
                  fontWeight: 500,
                }}
              >
                正在处理并上传图片…
              </div>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="btn btn-compact btn-secondary"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
            >
              <CameraIcon size={15} />
              <span>换一张</span>
            </button>
            <button
              type="button"
              className="btn btn-compact btn-ghost"
              disabled={uploading}
              onClick={handleClear}
            >
              <TrashIcon size={15} />
              <span>移除图片</span>
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading}
          style={{
            width: '100%',
            minHeight: compact ? 84 : 120,
            padding: 16,
            borderRadius: 'var(--radius-media)',
            border: '1px dashed var(--line-strong)',
            background: 'var(--bg-paper)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            color: 'var(--ink-secondary)',
          }}
        >
          <CameraIcon size={22} />
          <span style={{ fontSize: 14, fontWeight: 500 }}>{emptyText}</span>
          <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
            支持 JPEG / PNG / WebP，10 MiB 以内
          </span>
        </button>
      )}

      {error && (
        <div
          className="notice notice-danger"
          style={{
            marginTop: 8,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>{value ? `${error}（原照片仍保留）` : error}</span>
          {lastFile && (
            <button
              type="button"
              className="btn btn-compact btn-secondary"
              disabled={uploading}
              onClick={() => void processFile(lastFile)}
            >
              <RefreshIcon size={14} />
              <span>重试</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
