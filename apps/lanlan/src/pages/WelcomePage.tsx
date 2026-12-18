import { useEffect, useState } from 'react'
import { IonIcon } from '@ionic/react'
import {
  alertCircle,
  happyOutline,
  keyOutline,
  lockClosedOutline,
  personOutline,
  storefrontOutline,
} from 'ionicons/icons'
import type { AuthInput } from '../../contract'
import ginghamPeekUrl from '../assets/picnic/gingham-peek-strip.webp'
import propGarlicUrl from '../assets/picnic/prop-garlic.webp'
import propScallionUrl from '../assets/picnic/prop-scallion.webp'
import twinBowlsBannerUrl from '../assets/picnic/twin-bowls-banner.webp'
import { BistroWelcomeIllustration, LanlanSeal } from '../components/BrandMarks'
import { ChevronLeftIcon } from '../components/Icons'
import { PicnicButton, PicnicTabs } from '../components/PicnicUI'
import { ApiError } from '../lib/api'
import { extractInviteCode } from '../lib/domainView'
import { clearAllMenuViewStates } from '../lib/menuViewState'
import { useApp } from '../state/AppContext'
import '../styles/menu-mobile.css'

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
        setError('请在管理电脑的 lanlan-v1 文件夹双击 open.cmd，再粘贴开店码。')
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

  const welcomeTabs: { key: Exclude<WelcomeMode, 'landing'>; label: string }[] = registrationClosed
    ? [
        { key: 'login', label: '已有账号登录' },
        { key: 'join', label: '邀请码入座' },
      ]
    : [
        { key: 'create', label: '开店（主厨）' },
        { key: 'join', label: '邀请码入座' },
        { key: 'login', label: '已有账号登录' },
      ]

  function bindSetupInputRef(el: HTMLInputElement | null) {
    if (!el) return
    el.required = true
    el.setAttribute('aria-required', 'true')
    el.setAttribute('aria-describedby', 'wl-setup-guide')
    el.spellcheck = false
  }

  return (
    <main className="wm-page lanlan-picnic">
      <div className="wm-shell">
        {isLanding ? (
          <>
            <header className="wm-hero">
              <div className="wm-crest" aria-hidden="true">
                <LanlanSeal size={76} />
              </div>
              <div className="wm-hero-copy">
                <h1 className="wm-title">{displayTitle}</h1>
                <p className="wm-tagline">一家只为你营业的餐厅。</p>
              </div>
              {registrationClosed ? (
                <div className="ll-twin-banner" style={{ width: '100%', marginTop: 8 }}>
                  <img src={twinBowlsBannerUrl} alt="兰兰餐厅双人碗" width={460} height={112} />
                </div>
              ) : (
                <BistroWelcomeIllustration />
              )}
            </header>

            {authNotice && (
              <div className="wm-alert wm-alert-amber">
                <IonIcon icon={alertCircle} className="wm-alert-icon" aria-hidden="true" />
                <span>{authNotice}</span>
              </div>
            )}

            <div className="wm-landing-actions">
              {registrationClosed ? (
                <>
                  <PicnicButton
                    variant="primary"
                    block
                    className="wm-cta-btn is-primary"
                    onClick={() => switchMode('login')}
                  >
                    <span>
                      <span className="wm-cta-lead">已有账号登录</span>
                    </span>
                  </PicnicButton>
                  <PicnicButton
                    variant="subtle"
                    block
                    className="wm-cta-btn is-secondary"
                    onClick={() => switchMode('join')}
                  >
                    <span>
                      <span className="wm-cta-lead">凭邀请码入座</span>
                    </span>
                  </PicnicButton>
                  <p className="wm-closed-note" style={{ textAlign: 'center' }}>
                    小馆已经开张。第一次来，请用主厨分享的邀请码入座。
                  </p>
                </>
              ) : (
                <>
                  <PicnicButton
                    variant="primary"
                    block
                    className="wm-cta-btn is-primary"
                    onClick={() => switchMode('create')}
                  >
                    <span>
                      <span className="wm-cta-lead">开一家餐厅</span>
                    </span>
                  </PicnicButton>
                  <PicnicButton
                    variant="subtle"
                    block
                    className="wm-cta-btn is-secondary"
                    onClick={() => switchMode('join')}
                  >
                    <span>
                      <span className="wm-cta-lead">凭邀请码入座</span>
                    </span>
                  </PicnicButton>
                  <PicnicButton
                    variant="ghost"
                    block
                    className="wm-ghost-btn"
                    onClick={() => switchMode('login')}
                  >
                    已有账号登录
                  </PicnicButton>
                  {setupRequired ? (
                    <section className="wl-guide-card wl-guide-landing" aria-label="首次开店指引">
                      <h2 className="wl-guide-head">首次开店需要开店码</h2>
                      <p className="wl-guide-copy">
                        在管理电脑的 lanlan-v1 交付文件夹双击{' '}
                        <code className="wl-guide-code">open.cmd</code>，开店助手会复制开店码并打开本页。
                      </p>
                      <p className="wl-guide-foot">
                        开店后可直接从菜单邀请条或小馆设置私发邀请码（24 小时内有效、仅用一次，两人入座后不再显示）。
                      </p>
                    </section>
                  ) : (
                    <p className="wm-closed-note" style={{ textAlign: 'center' }}>
                      主厨先点「开一家餐厅」挂牌营业，开好后可直接从菜单邀请条或小馆设置私发邀请码（24 小时内有效、仅用一次，两人入座后不再显示）。
                    </p>
                  )}
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <header className="wm-hero compact">
              <PicnicButton
                variant="ghost"
                size="sm"
                aria-label="返回"
                style={{ paddingLeft: 4, paddingRight: 8, flexShrink: 0 }}
                onClick={() => switchMode('landing')}
              >
                <ChevronLeftIcon size={19} />
              </PicnicButton>
              <div className="wm-hero-copy" style={{ textAlign: 'center' }}>
                <h1 className="wm-title">
                  {mode === 'create' ? '开一家餐厅' : mode === 'join' ? '凭邀请码入座' : '已有账号登录'}
                </h1>
              </div>
              <div style={{ width: 38, flexShrink: 0 }} aria-hidden="true" />
            </header>

            <section className="wm-card" style={{ overflow: 'hidden', paddingTop: 0 }}>
              <div className="ll-peek-strip" style={{ margin: '0 -16px 2px' }}>
                <img src={ginghamPeekUrl} alt="" aria-hidden="true" width={460} height={76} />
              </div>

              {authNotice && (
                <div className="wm-alert wm-alert-amber">
                  <IonIcon icon={alertCircle} className="wm-alert-icon" aria-hidden="true" />
                  <span>{authNotice}</span>
                </div>
              )}

              <form onSubmit={e => void handleSubmit(e)} noValidate className="stack-md">
              <PicnicTabs
                items={welcomeTabs}
                activeKey={mode as Exclude<WelcomeMode, 'landing'>}
                onChange={key => switchMode(key)}
                layoutId="welcome-mode-tab"
                className="wm-mode-tabs"
                tabClassName="wm-mode-tab"
                ariaLabel="入店方式"
              />

              {mode === 'join' && (
                <div className="wm-field">
                  <label className="wm-field-label" htmlFor="wl-invite">
                    <span>限时邀请码</span>
                    <span className="wm-field-hint"> · 可直接粘贴整段微信邀请</span>
                  </label>
                  <div className="wm-input-wrap">
                    <span className="wm-input-icon" aria-hidden="true">
                      <IonIcon icon={keyOutline} />
                    </span>
                    <input
                      id="wl-invite"
                      className="wm-input is-mono"
                      type="text"
                      autoComplete="off"
                      placeholder="输入或粘贴邀请码"
                      value={inviteInput}
                      onChange={e => setInviteInput(extractInviteCode(e.target.value))}
                    />
                  </div>
                  <p className="wm-field-guide muted-copy" style={{ margin: 0 }}>
                    由主厨从菜单邀请条或小馆设置私发，24 小时内有效、仅用一次，两人入座后不再显示。
                  </p>
                </div>
              )}

              {!registrationClosed && mode === 'create' && (
                <>
                  <div className="wm-field">
                    <label className="wm-field-label" htmlFor="wl-rest">
                      <span>餐厅名称</span>
                      <span className="wm-field-hint"> · 随时可在小馆设置更改</span>
                    </label>
                    <div className="wm-input-wrap">
                      <span className="wm-input-icon" aria-hidden="true">
                        <IonIcon icon={storefrontOutline} />
                      </span>
                      <input
                        id="wl-rest"
                        className="wm-input"
                        type="text"
                        maxLength={40}
                        placeholder="兰兰餐厅"
                        value={restaurant}
                        onChange={e => setRestaurant(e.target.value)}
                      />
                    </div>
                  </div>
                  {setupRequired && (
                    <div className="wm-field">
                      <label className="wm-field-label" htmlFor="wl-setup">
                        <span>
                          开店码
                          <span className="wm-field-required" aria-hidden="true"> *</span>
                        </span>
                        <span className="wm-field-hint"> 必填</span>
                      </label>
                      <div className="wm-input-wrap">
                        <span className="wm-input-icon" aria-hidden="true">
                          <IonIcon icon={keyOutline} />
                        </span>
                        <input
                          ref={bindSetupInputRef}
                          id="wl-setup"
                          className="wm-input is-mono"
                          type="text"
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="none"
                          placeholder="粘贴由 open.cmd 复制的开店码"
                          value={setupCode}
                          onChange={e => setSetupCode(e.target.value)}
                        />
                      </div>
                      <div id="wl-setup-guide" className="wl-guide-card">
                        <p className="wl-guide-head" style={{ margin: 0 }}>如何拿到开店码</p>
                        <ol className="wl-guide-steps" style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>
                          <li className="wl-guide-step">
                            <span className="wl-guide-num" aria-hidden="true">01</span>
                            <span>
                              在管理电脑的 lanlan-v1 交付文件夹双击{' '}
                              <code className="wl-guide-code">open.cmd</code>，复制开店码并打开网页。
                            </span>
                          </li>
                          <li className="wl-guide-step">
                            <span className="wl-guide-num" aria-hidden="true">02</span>
                            <span>在上方粘贴开店码，设好账号和口令即可挂牌营业。</span>
                          </li>
                          <li className="wl-guide-step">
                            <span className="wl-guide-num" aria-hidden="true">03</span>
                            <span>
                              开店后可直接从菜单邀请条或小馆设置私发邀请码（24 小时内仅用一次，两人入座后不再显示）。
                            </span>
                          </li>
                        </ol>
                        <p className="wl-guide-foot" style={{ margin: 0 }}>
                          开店码只用一次，用完请清理剪贴板历史。日后登录直接用已有账号。
                        </p>
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="wm-field">
                <label className="wm-field-label" htmlFor="wl-user">
                  <span>账号</span>
                  <span className="wm-field-hint"> · 3–32 位英文/数字/_/-</span>
                </label>
                <div className="wm-input-wrap">
                  <span className="wm-input-icon" aria-hidden="true">
                    <IonIcon icon={personOutline} />
                  </span>
                  <input
                    id="wl-user"
                    className="wm-input"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    placeholder={mode === 'login' ? '输入登录账号' : '设置 3–32 位账号'}
                    value={username}
                    onChange={e => setUsername(e.target.value)}
                  />
                </div>
              </div>

              <div className="wm-field">
                <label className="wm-field-label" htmlFor="wl-pass">
                  <span>口令</span>
                  <span className="wm-field-hint"> · 至少 8 位字符</span>
                </label>
                <div className="wm-input-wrap">
                  <span className="wm-input-icon" aria-hidden="true">
                    <IonIcon icon={lockClosedOutline} />
                  </span>
                  <input
                    id="wl-pass"
                    className="wm-input"
                    type="password"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    placeholder="8–128 位口令"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                  />
                </div>
              </div>

              {((!registrationClosed && mode === 'create') || mode === 'join') && (
                <div className="wm-field">
                  <label className="wm-field-label" htmlFor="wl-name">
                    <span>怎么称呼你</span>
                    <span className="wm-field-hint">
                      {' · '}可选，默认{mode === 'create' ? DEFAULT_CHEF_NAME : DEFAULT_TASTER_NAME}
                    </span>
                  </label>
                  <div className="wm-input-wrap">
                    <span className="wm-input-icon" aria-hidden="true">
                      <IonIcon icon={happyOutline} />
                    </span>
                    <input
                      id="wl-name"
                      className="wm-input"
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
                </div>
              )}

              {mode === 'login' && (
                <p className="wm-mode-note" style={{ margin: 0 }}>
                  已有账号直接登录即可，无需再填邀请码。
                </p>
              )}

              {error && (
                <div className="wm-alert wm-alert-danger" role="alert">
                  <IonIcon icon={alertCircle} className="wm-alert-icon" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <div className="wm-submit-stack">
                <PicnicButton
                  type="submit"
                  variant="primary"
                  block
                  className="wm-submit-btn"
                  loading={submitting}
                  disabled={submitting}
                >
                  {submitting
                    ? '正在进入餐厅…'
                    : mode === 'create'
                      ? '挂牌营业'
                      : mode === 'join'
                        ? '凭码入座'
                        : '登录餐厅'}
                </PicnicButton>
                <PicnicButton
                  variant="ghost"
                  block
                  className="wm-ghost-btn"
                  disabled={submitting}
                  onClick={() => switchMode('landing')}
                >
                  返回上一步
                </PicnicButton>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }} aria-hidden="true">
                <img src={propGarlicUrl} alt="" className="ll-corner-prop" style={{ width: 28, height: 28 }} />
                <img src={propScallionUrl} alt="" className="ll-corner-prop" style={{ width: 28, height: 28 }} />
              </div>
            </form>
            </section>
          </>
        )}
      </div>
    </main>
  )
}
