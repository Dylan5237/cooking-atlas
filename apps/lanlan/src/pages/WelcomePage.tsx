import { useState } from 'react'
import type { AuthInput } from '../../contract'
import { ApiError } from '../lib/api'
import { extractInviteCode } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import '../styles/editorial.css'
import {
  BistroWelcomeIllustration,
  EditorialDivider,
  LanlanSeal,
} from '../components/BrandMarks'

type WelcomeMode = 'landing' | 'create' | 'join' | 'login'

type Props = {
  onSuccess: () => void
}

const USERNAME_RE = /^[A-Za-z0-9_-]{3,32}$/

export function WelcomePage({ onSuccess }: Props) {
  const { setupRequired, authNotice, loginOrJoin, pushToast } = useApp()
  const [mode, setMode] = useState<WelcomeMode>(authNotice ? 'login' : 'landing')

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [restaurant, setRestaurant] = useState('兰兰餐厅')
  const [setupCode, setSetupCode] = useState('')
  const [inviteInput, setInviteInput] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function switchMode(next: WelcomeMode) {
    setMode(next)
    setError(null)
    if (next === 'create' && !name.trim()) setName('森几')
    if (next === 'join' && (name.trim() === '' || name.trim() === '森几')) setName('晓兰')
  }

  function validateCredentials(): string | null {
    const cleanUser = username.trim()
    if (!USERNAME_RE.test(cleanUser)) {
      return '账号需为 3–32 位字母、数字、下划线或短横线'
    }
    if (password.length < 8 || password.length > 128) {
      return '口令长度需在 8–128 个字符之间'
    }
    return null
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (submitting) return
    setError(null)

    const credErr = validateCredentials()
    if (credErr) {
      setError(credErr)
      return
    }

    let payload: AuthInput
    if (mode === 'create') {
      if (setupRequired && !setupCode.trim()) {
        setError('当前环境需要填写部署者提供的开店码')
        return
      }
      payload = {
        action: 'create',
        username: username.trim(),
        password,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(restaurant.trim() ? { restaurant: restaurant.trim() } : {}),
        ...(setupRequired ? { setupCode: setupCode.trim() } : {}),
      }
    } else if (mode === 'join') {
      const code = extractInviteCode(inviteInput)
      if (!code) {
        setError('请输入主厨分享的邀请码')
        return
      }
      payload = {
        action: 'join',
        username: username.trim(),
        password,
        ...(name.trim() ? { name: name.trim() } : {}),
        code,
      }
    } else {
      payload = {
        action: 'login',
        username: username.trim(),
        password,
      }
    }

    setSubmitting(true)
    try {
      const nextState = await loginOrJoin(payload)
      if (mode === 'create') {
        pushToast({ kind: 'success', text: `${nextState.name}开张啦` })
      } else if (mode === 'join') {
        pushToast({ kind: 'success', text: `欢迎入座${nextState.name}` })
      } else {
        pushToast({ kind: 'success', text: `欢迎回来，${nextState.me.name}` })
      }
      onSuccess()
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '登录未能完成，请重试'
      setError(msg)
    } finally {
      setSubmitting(false)
    }
  }

  const displayTitle = mode === 'create' && restaurant.trim() ? restaurant.trim() : '兰兰餐厅'
  const isLanding = mode === 'landing'

  return (
    <main className="welcome-shell welcome-editorial">
      <div className="welcome-folio editorial-enter">
        {/* 门面封面区：移动端填表时精简头部，桌面端左页常驻 */}
        <header className={`welcome-cover ${isLanding ? '' : 'compact'}`}>
          <div className="welcome-colophon">私人餐牌 · 料理志</div>
          <div className="welcome-seal-wrap">
            <LanlanSeal name={displayTitle} size={isLanding ? 44 : 36} />
          </div>
          <h1 className="welcome-title">{displayTitle}</h1>
          <p className="welcome-tagline">一家只为你营业的餐厅。</p>

          <div className="welcome-illustration">
            <BistroWelcomeIllustration />
          </div>

          <EditorialDivider compact={!isLanding} />
          <div className="welcome-hours tabular">营业时间 · 主厨下班后</div>
        </header>

        {/* 入店动作与表单区 */}
        <div className="welcome-panel">
          {authNotice && (
            <div className="notice notice-amber" style={{ marginBottom: 16 }}>
              <span>{authNotice}</span>
            </div>
          )}

          {isLanding ? (
            <div className="welcome-actions">
              <button
                type="button"
                className="welcome-action-btn primary"
                onClick={() => switchMode('create')}
              >
                <span>开一家餐厅</span>
                <span className="welcome-action-sub">主厨建店</span>
              </button>
              <button
                type="button"
                className="welcome-action-btn secondary"
                onClick={() => switchMode('join')}
              >
                <span>凭邀请码入座</span>
                <span className="welcome-action-sub">第二位</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-block"
                style={{ marginTop: 2 }}
                onClick={() => switchMode('login')}
              >
                换设备登录 · 已有账号
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate>
              <div className="tab-underline-bar welcome-mode-bar" role="tablist" aria-label="入店方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'create'}
                  className={`tab-underline-item ${mode === 'create' ? 'active' : ''}`}
                  onClick={() => switchMode('create')}
                >
                  开店（主厨）
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'join'}
                  className={`tab-underline-item ${mode === 'join' ? 'active' : ''}`}
                  onClick={() => switchMode('join')}
                >
                  邀请码入座
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  className={`tab-underline-item ${mode === 'login' ? 'active' : ''}`}
                  onClick={() => switchMode('login')}
                >
                  换设备登录
                </button>
              </div>

              {mode === 'join' && (
                <div className="field">
                  <label className="field-label" htmlFor="wl-invite">
                    <span>限时邀请码</span>
                    <span className="field-hint">可直接粘贴整段微信邀请</span>
                  </label>
                  <input
                    id="wl-invite"
                    className="input mono"
                    type="text"
                    autoComplete="off"
                    placeholder="输入或粘贴邀请码"
                    value={inviteInput}
                    onChange={e => setInviteInput(extractInviteCode(e.target.value))}
                  />
                </div>
              )}

              {mode === 'create' && (
                <>
                  <div className="field">
                    <label className="field-label" htmlFor="wl-rest">
                      <span>餐厅名称</span>
                      <span className="field-hint">随时可在小馆设置更改</span>
                    </label>
                    <input
                      id="wl-rest"
                      className="input"
                      type="text"
                      maxLength={40}
                      placeholder="兰兰餐厅"
                      value={restaurant}
                      onChange={e => setRestaurant(e.target.value)}
                    />
                  </div>
                  {setupRequired && (
                    <div className="field">
                      <label className="field-label" htmlFor="wl-setup">
                        <span>开店码</span>
                        <span className="field-hint">由部署环境设置</span>
                      </label>
                      <input
                        id="wl-setup"
                        className="input mono"
                        type="text"
                        autoComplete="off"
                        placeholder="输入开店码"
                        value={setupCode}
                        onChange={e => setSetupCode(e.target.value)}
                      />
                    </div>
                  )}
                </>
              )}

              <div className="field">
                <label className="field-label" htmlFor="wl-user">
                  <span>账号</span>
                  <span className="field-hint">3–32 位英文/数字/_/-</span>
                </label>
                <input
                  id="wl-user"
                  className="input"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  placeholder="例如 senji 或 xiaolan"
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="wl-pass">
                  <span>口令</span>
                  <span className="field-hint">至少 8 位字符</span>
                </label>
                <input
                  id="wl-pass"
                  className="input"
                  type="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  placeholder="8–128 位口令"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                />
              </div>

              {(mode === 'create' || mode === 'join') && (
                <div className="field">
                  <label className="field-label" htmlFor="wl-name">
                    <span>怎么称呼你</span>
                    <span className="field-hint">可选，默认{mode === 'create' ? '森几' : '晓兰'}</span>
                  </label>
                  <input
                    id="wl-name"
                    className="input"
                    type="text"
                    maxLength={30}
                    placeholder={mode === 'create' ? '森几' : '晓兰'}
                    value={name}
                    onChange={e => setName(e.target.value)}
                  />
                </div>
              )}

              {mode === 'login' && (
                <p style={{ margin: '0 0 14px', fontSize: 12, color: 'var(--ink-tertiary)' }}>
                  已有账号直接在这里登录就好，不用再填邀请码。
                </p>
              )}

              {error && (
                <div className="notice notice-danger" role="alert" style={{ marginBottom: 14 }}>
                  <span>{error}</span>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button
                  type="submit"
                  className="btn btn-primary btn-block"
                  disabled={submitting}
                >
                  {submitting
                    ? '正在进入餐厅…'
                    : mode === 'create'
                      ? '挂牌营业'
                      : mode === 'join'
                        ? '凭码入座'
                        : '登录餐厅'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-block"
                  disabled={submitting}
                  onClick={() => switchMode('landing')}
                >
                  返回上一步
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </main>
  )
}
