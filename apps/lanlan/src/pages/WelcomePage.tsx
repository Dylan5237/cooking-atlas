import { useEffect, useState } from 'react'
import type { AuthInput } from '../../contract'
import { ApiError } from '../lib/api'
import { extractInviteCode } from '../lib/domainView'
import { clearAllMenuViewStates } from '../lib/menuViewState'
import { useApp } from '../state/AppContext'
import '../styles/editorial.css'
import '../styles/menu-ux.css'
import '../styles/welcome-guide.css'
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
const DEFAULT_CHEF_NAME = '森几'
const DEFAULT_TASTER_NAME = '晓兰'

export function WelcomePage({ onSuccess }: Props) {
  const { setupRequired, registrationClosed, authNotice, loginOrJoin, pushToast } = useApp()
  const [mode, setMode] = useState<WelcomeMode>(authNotice ? 'login' : 'landing')

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [restaurant, setRestaurant] = useState('兰兰餐厅')
  const [setupCode, setSetupCode] = useState('')
  const [inviteInput, setInviteInput] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    clearAllMenuViewStates()
  }, [])

  useEffect(() => {
    if (registrationClosed && mode === 'create') {
      setMode('login')
    }
  }, [registrationClosed, mode])

  function switchMode(next: WelcomeMode) {
    if (registrationClosed && next === 'create') return
    setMode(next)
    setError(null)
    if (!nameTouched) {
      if (next === 'create') setName(DEFAULT_CHEF_NAME)
      else if (next === 'join') setName(DEFAULT_TASTER_NAME)
    }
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
      if (registrationClosed) {
        setMode('login')
        setError('当前小馆已不开放新开餐厅，请使用已有账号登录或凭邀请码入座')
        return
      }
      if (setupRequired && !setupCode.trim()) {
        setError('开店码为必填项：请在管理电脑的单独交付目录双击 open.cmd，等助手复制开店码并打开网站后，回到这里粘贴')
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
      clearAllMenuViewStates()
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

  const displayTitle =
    !registrationClosed && mode === 'create' && restaurant.trim() ? restaurant.trim() : '兰兰餐厅'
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
              {registrationClosed ? (
                <>
                  <button
                    type="button"
                    className="welcome-action-btn primary"
                    onClick={() => switchMode('login')}
                  >
                    <span>已有账号登录</span>
                    <span className="welcome-action-sub">直接进店</span>
                  </button>
                  <button
                    type="button"
                    className="welcome-action-btn secondary"
                    onClick={() => switchMode('join')}
                  >
                    <span>凭邀请码入座</span>
                    <span className="welcome-action-sub">首次受邀</span>
                  </button>
                  <p className="welcome-closed-note">
                    小馆已备好席位，暂不开放新开餐厅。已有账号请直接登录；首次受邀可凭邀请码入座。
                  </p>
                </>
              ) : (
                <>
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
                    已有账号登录
                  </button>
                  {setupRequired ? (
                    <section className="wl-guide-card wl-guide-landing" aria-label="首次开店指引">
                      <h2 className="wl-guide-head">首次开店需要开店码</h2>
                      <p className="wl-guide-copy">
                        主厨首次开店，请在管理电脑找到单独交付目录里的{' '}
                        <code className="wl-guide-code">open.cmd</code> 并双击运行：开店助手会自动复制开店码并打开网站，在打开的页面点「开一家餐厅」粘贴即可。
                      </p>
                      <p className="wl-guide-foot">
                        开好后用同一账号即可在手机选「已有账号登录」；第二位成员请用主厨在小馆设置分享的邀请码入座。
                      </p>
                    </section>
                  ) : (
                    <p className="welcome-closed-note">
                      主厨先点「开一家餐厅」挂牌营业，开好后在小馆设置分享邀请码，第二位即可凭邀请码入座。
                    </p>
                  )}
                </>
              )}
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate>
              <div
                className={`tab-underline-bar welcome-mode-bar ${registrationClosed ? 'two-modes' : ''}`}
                role="tablist"
                aria-label="入店方式"
              >
                {registrationClosed ? (
                  <>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'login'}
                      className={`tab-underline-item ${mode === 'login' ? 'active' : ''}`}
                      onClick={() => switchMode('login')}
                    >
                      已有账号登录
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
                  </>
                ) : (
                  <>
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
                      已有账号登录
                    </button>
                  </>
                )}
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
                  <p className="field-guide">
                    由主厨在小馆设置中分享的一次性邀请码，24 小时内有效，第二位成员凭此入座。
                  </p>
                </div>
              )}

              {!registrationClosed && mode === 'create' && (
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
                        <span>
                          开店码
                          <span className="field-required" aria-hidden="true">*</span>
                        </span>
                        <span className="field-hint">必填</span>
                      </label>
                      <input
                        id="wl-setup"
                        className="input mono"
                        type="text"
                        required
                        aria-required="true"
                        aria-describedby="wl-setup-guide"
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder="粘贴由 open.cmd 复制的开店码"
                        value={setupCode}
                        onChange={e => setSetupCode(e.target.value)}
                      />
                      <div id="wl-setup-guide" className="wl-guide-card">
                        <p className="wl-guide-head">如何拿到开店码</p>
                        <ol className="wl-guide-steps">
                          <li className="wl-guide-step">
                            <span className="wl-guide-num" aria-hidden="true">01</span>
                            <span>
                              在管理电脑打开单独交付目录，双击{' '}
                              <code className="wl-guide-code">open.cmd</code>，开店助手会自动复制开店码并打开网站。
                            </span>
                          </li>
                          <li className="wl-guide-step">
                            <span className="wl-guide-num" aria-hidden="true">02</span>
                            <span>
                              在打开的页面点「开一家餐厅」，把开店码粘贴到上方输入框，再设好主厨账号和口令。
                            </span>
                          </li>
                          <li className="wl-guide-step">
                            <span className="wl-guide-num" aria-hidden="true">03</span>
                            <span>
                              开店完成后，用同一账号在手机选「已有账号登录」即可日常使用；第二位成员请用主厨分享的邀请码入座。
                            </span>
                          </li>
                        </ol>
                        <p className="wl-guide-foot">
                          粘贴完成后建议清理剪贴板历史；开店码仅首次建店使用一次。
                        </p>
                      </div>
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
                  placeholder={mode === 'login' ? '输入登录账号' : '设置 3–32 位账号'}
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

              {((!registrationClosed && mode === 'create') || mode === 'join') && (
                <div className="field">
                  <label className="field-label" htmlFor="wl-name">
                    <span>怎么称呼你</span>
                    <span className="field-hint">
                      可选，默认{mode === 'create' ? DEFAULT_CHEF_NAME : DEFAULT_TASTER_NAME}
                    </span>
                  </label>
                  <input
                    id="wl-name"
                    className="input"
                    type="text"
                    maxLength={30}
                    placeholder={mode === 'create' ? DEFAULT_CHEF_NAME : DEFAULT_TASTER_NAME}
                    value={name}
                    onChange={e => {
                      const val = e.target.value
                      setName(val)
                      const trimmed = val.trim()
                      const modeDefault =
                        mode === 'create' ? DEFAULT_CHEF_NAME : DEFAULT_TASTER_NAME
                      setNameTouched(trimmed.length > 0 && trimmed !== modeDefault)
                    }}
                  />
                </div>
              )}

              {mode === 'login' && (
                <p className="welcome-mode-note">
                  已有账号直接登录即可，无需再填邀请码。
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
