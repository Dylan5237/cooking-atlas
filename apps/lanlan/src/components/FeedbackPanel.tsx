import { useState } from 'react'
import type { Feedback } from '../../contract'
import { useApp } from '../state/AppContext'
import { Drawer } from './Drawer'

type Props = {
  source: Pick<Feedback, 'page' | 'viewport'>
  text: string
  change: (text: string) => void
  close: () => void
}

export default function FeedbackPanel({ source, text, change, close }: Props) {
  const { state, executeCommand } = useApp()
  const [tab, setTab] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [manual, setManual] = useState('')
  const [copied, setCopied] = useState(false)
  if (!state) return null
  const entries = state.feedback || []
  const pending = entries.filter(item => !item.resolved)
  const list = tab === 1 ? pending : entries.filter(item => item.resolved)
  const author = (item: Feedback) => state.members.find(m => m.id === item.by)?.name || '成员'
  const time = (item: Feedback) => new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })

  async function save(item?: Feedback) {
    if (busy || (!item && !text.trim())) return
    setBusy(true)
    setError('')
    try {
      const result = await executeCommand(item
        ? { type: 'resolveFeedback', id: item.id, resolved: !item.resolved }
        : { type: 'feedback', ...source, text: text.trim() },
        { lockKey: 'feedback', silentError: true, successText: item ? undefined : '已记下你的反馈' })
      if (!result.ok) return setError(result.error.message)
      setManual('')
      setCopied(false)
      if (!item) { change(''); close() }
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    const summary = pending.map((item, i) =>
      (i + 1) + '. ' + item.page + ' · ' + item.viewport + ' · ' + time(item) + '\n' + item.text
    ).join('\n\n')
    try {
      await navigator.clipboard.writeText(summary)
      setCopied(true)
    } catch {
      setManual(summary)
    }
  }

  return <Drawer open narrow busy={busy} title="体验反馈" onClose={close} bodyKey={String(tab)}
    footer={tab === 0 && <button type="button" className="btn btn-primary" disabled={busy || !text.trim()}
      onClick={() => save()}>{busy ? '正在提交…' : '提交反馈'}</button>}>
    <div className="fb-body">
      <div className="fb-tabs">
        {['写反馈', '待处理 ' + pending.length, '已处理 ' + (entries.length - pending.length)].map((name, index) =>
          <button key={index} type="button" aria-pressed={tab === index}
            onClick={() => { setTab(index); setError(''); setManual(''); setCopied(false) }}>{name}</button>)}
      </div>
      {error && <div role="alert">{error}</div>}
      {tab === 0 ? <>
        <strong>{source.page}</strong>
        <textarea rows={5} maxLength={500} aria-label="反馈内容" value={text}
          placeholder="比如，这个页面的「录菜」按钮太大了" onChange={e => change(e.target.value)} />
        <small>附上页面和窗口尺寸 {source.viewport} · 店内两人可见</small>
      </> : <>
        {tab === 1 && pending.length > 0 && <button type="button" className="btn" onClick={copy}>
          {copied ? '已复制' : '复制全部待处理反馈'}</button>}
        {manual && <textarea readOnly aria-label="长按复制反馈" rows={4} value={manual} onFocus={e => e.target.select()} />}
        {!list.length && <small>暂无{tab === 1 ? '待处理' : '已处理'}反馈</small>}
        {list.map(item => <article key={item.id}>
          <strong>{item.page}</strong>
          <small>{author(item)} · {time(item)} · {item.viewport}</small>
          <p>{item.text}</p>
          {state.me.role === 'chef' && <button type="button" className="btn btn-sm" onClick={() => save(item)}>
            {item.resolved ? '恢复待处理' : '标为已处理'}</button>}
        </article>)}
      </>}
    </div>
  </Drawer>
}
