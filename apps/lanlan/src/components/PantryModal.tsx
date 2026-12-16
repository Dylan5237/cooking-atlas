import { useEffect, useState } from 'react'
import { useApp } from '../state/AppContext'
import { Drawer } from './Drawer'
import { CloseIcon, PlusIcon } from './Icons'

const COMMON_PANTRY = [
  '盐',
  '白糖',
  '冰糖',
  '生抽',
  '老抽',
  '蚝油',
  '料酒',
  '香醋',
  '食用油',
  '香油',
  '淀粉',
  '葱',
  '姜',
  '蒜',
  '小米辣',
  '花椒',
  '八角',
  '胡椒粉',
  '鸡蛋',
]

type Props = {
  open: boolean
  onClose: () => void
}

export function PantryModal({ open, onClose }: Props) {
  const { state, executeCommand, isCommandBusy } = useApp()
  const [items, setItems] = useState<string[]>([])
  const [draftInput, setDraftInput] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !state) return
    setItems(state.pantry)
    setDraftInput('')
    setError(null)
  }, [open, state])

  if (!state) return null

  const saving = isCommandBusy('pantry')

  function addItem(raw: string) {
    setError(null)
    const clean = raw.trim()
    if (!clean) return
    if (clean.length > 40) {
      setError('单条食材名称不能超过 40 个字')
      return
    }
    if (items.length >= 200) {
      setError('家里食材最多记录 200 项')
      return
    }
    if (!items.includes(clean)) {
      setItems(prev => [...prev, clean])
    }
    setDraftInput('')
  }

  function toggleCommon(name: string) {
    setError(null)
    if (items.includes(name)) {
      setItems(prev => prev.filter(item => item !== name))
    } else if (items.length < 200) {
      setItems(prev => [...prev, name])
    } else {
      setError('家里食材最多记录 200 项')
    }
  }

  async function handleSave() {
    if (saving) return
    setError(null)
    const clean = Array.from(new Set(items.map(i => i.trim()).filter(Boolean)))
    const res = await executeCommand(
      { type: 'pantry', items: clean },
      { lockKey: 'pantry', silentError: true, successText: '已更新家里常备食材' },
    )
    if (res.ok) onClose()
    else setError(res.error.message)
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      busy={saving}
      title="家里常备食材"
      subtitle="确认采购清单时会自动核对这些常备料（双方都能更新）"
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving ? '保存中…' : `保存（${items.length} 项）`}
          </button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor="pantry-add">
          <span>添加食材</span>
          <span className="field-hint tabular">{items.length}/200</span>
        </label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            id="pantry-add"
            className="input input-inline"
            type="text"
            maxLength={40}
            placeholder="例如：黑胡椒、黄油、干香菇"
            value={draftInput}
            onChange={e => setDraftInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addItem(draftInput)
              }
            }}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => addItem(draftInput)}
          >
            <PlusIcon size={16} />
            <span>加入</span>
          </button>
        </div>
      </div>

      <div className="field">
        <span className="field-label">灶台常见备料（轻点勾选）</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {COMMON_PANTRY.map(name => {
            const active = items.includes(name)
            return (
              <button
                key={name}
                type="button"
                className={`cat-chip ${active ? 'active' : ''}`}
                style={{ border: '1px solid var(--line-hairline)' }}
                onClick={() => toggleCommon(name)}
              >
                {name}
              </button>
            )
          })}
        </div>
      </div>

      <hr className="rule-divider" />

      <div className="section-heading">当前已记在家里（{items.length}）</div>
      {items.length === 0 ? (
        <div className="notice">
          <span>还没有记录常备料，点上方常见料或手动添加。</span>
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {items.map(item => (
            <span
              key={item}
              className="tag tag-olive"
              style={{ padding: '4px 6px 4px 10px', gap: 4, fontSize: 13 }}
            >
              <span>{item}</span>
              <button
                type="button"
                aria-label={`移除 ${item}`}
                onClick={() => setItems(prev => prev.filter(x => x !== item))}
                style={{
                  width: 22,
                  height: 22,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <CloseIcon size={12} />
              </button>
            </span>
          ))}
        </div>
      )}

      {error && (
        <div className="notice notice-danger" style={{ marginTop: 14 }}>
          <span>{error}</span>
        </div>
      )}
    </Drawer>
  )
}
