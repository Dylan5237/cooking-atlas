import celebrationBannerUrl from '../assets/picnic/celebration-banner.webp'
import { ConfirmDialog } from './ConfirmDialog'

export interface CompleteMealDialogProps {
  open: boolean
  busy?: boolean
  title?: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  dishNames?: string[]
  isEarlyCompletion?: boolean
  earlyWarningText?: string
  onClose: () => void
  onConfirm: () => void
}

export function CompleteMealDialog({
  open,
  busy = false,
  title,
  message,
  confirmLabel,
  cancelLabel,
  dishNames = [],
  isEarlyCompletion = false,
  earlyWarningText,
  onClose,
  onConfirm,
}: CompleteMealDialogProps) {
  const count = dishNames.length
  const summary =
    count === 0
      ? ''
      : count <= 3
        ? dishNames.join('、')
        : `${dishNames.slice(0, 3).join('、')} 等 ${count} 道菜`

  return (
    <ConfirmDialog
      open={open}
      title={title ?? '上菜开饭！'}
      busy={busy}
      confirmLabel={confirmLabel ?? '上菜开饭，归档日记'}
      cancelLabel={cancelLabel ?? '还在忙'}
      message={
        <div className="stack-sm">
          <img
            src={celebrationBannerUrl}
            alt="双人碗欢呼开饭"
            className="ll-celebration-img"
            width={400}
            height={140}
          />
          <div>
            {message ??
              `这桌${summary ? `（${summary}）` : ''}完成后将记入双人餐厅日记，两位之后都可以分别按菜评分、写随记和传成品照片。`}
          </div>
          {isEarlyCompletion && (
            <div className="notice notice-amber">
              {earlyWarningText ?? '采购清单还有未勾选食材；如已买齐或备好，可直接上菜开饭。'}
            </div>
          )}
        </div>
      }
      onCancel={onClose}
      onConfirm={onConfirm}
    />
  )
}
