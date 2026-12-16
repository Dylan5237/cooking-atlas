import { useEffect, useState } from 'react'
import { ApiError, exportRestaurantJson } from '../lib/api'
import { formatCountdown } from '../lib/date'
import { isChef } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { MemberAvatar } from '../components/MemberAvatar'
import { PhotoUploader } from '../components/PhotoUploader'
import {
  ChevronLeftIcon,
  CopyIcon,
  DownloadIcon,
  LogoutIcon,
  RefreshIcon,
} from '../components/Icons'

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

type Props = {
  onBack: () => void
}

const HOURS_PRESETS = ['主厨下班后', '今晚营业', '周末全天', '今日休市']

export function SettingsPage({ onBack }: Props) {
  const {
    state,
    executeCommand,
    isCommandBusy,
    signOut,
    setPantryOpen,
    pushToast,
  } = useApp()

  const [myName, setMyName] = useState('')
  const [myAvatar, setMyAvatar] = useState<string | null>(null)
  const [avatarUploading, setAvatarUploading] = useState(false)

  const [restName, setRestName] = useState('')
  const [restHours, setRestHours] = useState('')

  const [nowTick, setNowTick] = useState(() => Date.now())
  const [resetInviteOpen, setResetInviteOpen] = useState(false)
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null)

  useEffect(() => {
    if (!state) return
    setMyName(state.me.name)
    setMyAvatar(state.me.avatar)
    setRestName(state.name)
    setRestHours(state.hours)
  }, [state?.me.name, state?.me.avatar, state?.name, state?.hours])

  useEffect(() => {
    if (!state?.invite) return
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [Boolean(state?.invite)])

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault()
      setInstallEvent(e as BeforeInstallPromptEvent)
    }
    window.addEventListener('beforeinstallprompt', onPrompt)
    return () => window.removeEventListener('beforeinstallprompt', onPrompt)
  }, [])

  if (!state) return null

  const chef = isChef(state)
  const isWeChat = typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent)
  const isIos = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent)

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault()
    if (avatarUploading) {
      pushToast({ kind: 'info', text: '头像正在上传，请稍候再保存' })
      return
    }
    const clean = myName.trim()
    if (!clean) {
      pushToast({ kind: 'error', text: '昵称不能为空' })
      return
    }
    await executeCommand(
      { type: 'profile', name: clean, avatar: myAvatar },
      { lockKey: 'profile', successText: '已保存个人昵称与头像' },
    )
  }

  async function handleSaveRestaurant(e: React.FormEvent) {
    e.preventDefault()
    const name = restName.trim()
    const hours = restHours.trim()
    if (!name || !hours) {
      pushToast({ kind: 'error', text: '餐厅名称与营业时间均不能为空' })
      return
    }
    await executeCommand(
      { type: 'restaurant', name, hours },
      { lockKey: 'restaurant', successText: '已更新餐厅招牌与营业时间' },
    )
  }

  async function handleResetInvite() {
    const res = await executeCommand(
      { type: 'invite' },
      { lockKey: 'invite', successText: '已生成新的限时邀请码' },
    )
    if (res.ok) setResetInviteOpen(false)
  }

  async function copyInvite(code: string) {
    const text = `${state?.name ?? '兰兰餐厅'}开张啦，凭邀请码 ${code} 入座点菜：${window.location.origin}/welcome`
    try {
      await navigator.clipboard.writeText(text)
      pushToast({ kind: 'success', text: '已复制邀请码与微信邀请话术' })
    } catch {
      pushToast({ kind: 'info', text: `请长按复制邀请码：${code}` })
    }
  }

  async function handleExport() {
    if (exporting) return
    setExporting(true)
    try {
      await exportRestaurantJson(state?.name ?? 'lanlan')
      pushToast({ kind: 'success', text: '已下载餐厅脱敏 JSON 备份' })
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '导出失败，请稍后重试'
      pushToast({ kind: 'error', text: msg })
    } finally {
      setExporting(false)
    }
  }

  async function handleInstallPwa() {
    if (!installEvent) return
    await installEvent.prompt()
    const choice = await installEvent.userChoice
    if (choice.outcome === 'accepted') setInstallEvent(null)
  }

  return (
    <div>
      <header className="page-topbar">
        <div className="topbar-row">
          <button type="button" className="btn btn-ghost" style={{ paddingLeft: 2 }} onClick={onBack}>
            <ChevronLeftIcon size={19} />
            <span>返回</span>
          </button>
          <h1 className="topbar-title">小馆档案与设置</h1>
          <div style={{ width: 52 }} />
        </div>
      </header>

      <section className="page-section" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* 我的个人资料（双方都可改） */}
        <form className="paper-block" onSubmit={handleSaveProfile}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <h2 className="serif" style={{ margin: 0, fontSize: 18 }}>
              我的资料
            </h2>
            <span className="tag">{chef ? '主厨' : '首席品鉴官'}</span>
          </div>

          <div className="field">
            <span className="field-label">
              <span>头像照片</span>
              <span className="field-hint">可随时更换或移除</span>
            </span>
            <PhotoUploader
              value={myAvatar}
              onChange={setMyAvatar}
              emptyText="上传一张我的头像"
              compact
              onUploadingChange={setAvatarUploading}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="set-my-name">
              <span>显示昵称 *</span>
              <span className="field-hint tabular">{myName.length}/30</span>
            </label>
            <input
              id="set-my-name"
              className="input"
              type="text"
              maxLength={30}
              value={myName}
              onChange={e => setMyName(e.target.value)}
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={isCommandBusy('profile') || avatarUploading}
          >
            {isCommandBusy('profile') ? '保存中…' : '保存我的资料'}
          </button>
        </form>

        {/* 餐厅信息（仅主厨可改，品鉴官只读） */}
        <form className="paper-block" onSubmit={handleSaveRestaurant}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <h2 className="serif" style={{ margin: 0, fontSize: 18 }}>
              餐厅招牌与营业时间
            </h2>
            {!chef && <span className="tag">主厨管理</span>}
          </div>

          {chef ? (
            <>
              <div className="field">
                <label className="field-label" htmlFor="set-rest-name">
                  <span>餐厅名称 *</span>
                  <span className="field-hint tabular">{restName.length}/40</span>
                </label>
                <input
                  id="set-rest-name"
                  className="input"
                  type="text"
                  maxLength={40}
                  value={restName}
                  onChange={e => setRestName(e.target.value)}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="set-rest-hours">
                  <span>营业时间 / 今日状态 *</span>
                  <span className="field-hint tabular">{restHours.length}/80</span>
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                  {HOURS_PRESETS.map(preset => (
                    <button
                      key={preset}
                      type="button"
                      className={`cat-chip ${restHours === preset ? 'active' : ''}`}
                      style={{ border: '1px solid var(--line-hairline)' }}
                      onClick={() => setRestHours(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  id="set-rest-hours"
                  className="input"
                  type="text"
                  maxLength={80}
                  value={restHours}
                  onChange={e => setRestHours(e.target.value)}
                />
              </div>

              <button
                type="submit"
                className="btn btn-primary btn-block"
                disabled={isCommandBusy('restaurant')}
              >
                {isCommandBusy('restaurant') ? '更新中…' : '保存餐厅信息'}
              </button>
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
              <div>
                <span style={{ color: 'var(--ink-tertiary)' }}>餐厅名称：</span>
                <strong>{state.name}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--ink-tertiary)' }}>营业时间：</span>
                <strong>{state.hours}</strong>
              </div>
            </div>
          )}
        </form>

        {/* 两位成员与限时邀请码 */}
        <div className="paper-block">
          <h2 className="serif" style={{ margin: '0 0 12px', fontSize: 18 }}>
            双人席位与邀请码
          </h2>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {state.members.map(member => (
              <div
                key={member.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 0',
                  borderBottom: '1px solid var(--line-hairline)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <MemberAvatar person={member} size={36} />
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      {member.name}
                      {member.id === state.me.id ? '（我）' : ''}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      {member.role === 'chef' ? '主厨' : '首席品鉴官'}
                    </div>
                  </div>
                </div>
                <span className="tag tag-olive">在席</span>
              </div>
            ))}
          </div>

          {state.members.length >= 2 ? (
            <div style={{ marginTop: 12, fontSize: 13, lineHeight: 1.55, color: 'var(--ink-secondary)' }}>
              两位成员均已入座，本店暂不支持第三人加入。换手机时在欢迎页选「已有账号登录」，用原账号与口令登录即可继续使用。
            </div>
          ) : chef ? (
            <div style={{ marginTop: 14 }}>
              {state.invite ? (
                <div className="notice notice-accent-bar">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span className="mono" style={{ fontSize: 20, fontWeight: 700, color: 'var(--accent-ink)' }}>
                      {state.invite.code}
                    </span>
                    <span className="tabular" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                      {formatCountdown(state.invite.expiresAt, nowTick)}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn-compact btn-primary"
                      onClick={() => void copyInvite(state.invite!.code)}
                    >
                      <CopyIcon size={14} />
                      <span>复制邀请话术</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-compact btn-secondary"
                      disabled={isCommandBusy('invite')}
                      onClick={() => setResetInviteOpen(true)}
                    >
                      <RefreshIcon size={14} />
                      <span>重置新码</span>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  disabled={isCommandBusy('invite')}
                  onClick={() => void handleResetInvite()}
                >
                  生成限时邀请码
                </button>
              )}
            </div>
          ) : null}
        </div>

        {/* 家里常备食材入口 */}
        <div className="paper-block">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <h2 className="serif" style={{ margin: 0, fontSize: 18 }}>
                家里常备食材
              </h2>
              <div className="tabular" style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--ink-secondary)', marginTop: 4 }}>
                当前已记 {state.pantry.length} 项，仅作备料参考，不会自动排除采购项；每顿买菜仍需按家里实际情况手动勾选「家已有」或「买到了」。
              </div>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setPantryOpen(true)}
            >
              管理
            </button>
          </div>
        </div>

        {/* 换设备登录与添加桌面指南 */}
        <div className="paper-block">
          <h2 className="serif" style={{ margin: '0 0 8px', fontSize: 18 }}>
            换设备登录与添加到桌面
          </h2>
          <p style={{ margin: '0 0 10px', fontSize: 13, lineHeight: 1.55, color: 'var(--ink-secondary)' }}>
            换新手机、换浏览器或添加到桌面后首次打开时，在欢迎页选「已有账号登录」，用你创建时的账号和口令直接登录即可，不要再用邀请码重复入座。
          </p>

          {installEvent ? (
            <div>
              <button
                type="button"
                className="btn btn-secondary btn-block"
                onClick={() => void handleInstallPwa()}
              >
                安装「{state.name}」到手机桌面
              </button>
              <p style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.5, color: 'var(--ink-tertiary)' }}>
                不同机型与浏览器对桌面快捷方式和独立窗口的支持不尽相同；从桌面打开如提示未登录，选「已有账号登录」即可。
              </p>
            </div>
          ) : (
            <div className="notice" style={{ background: 'var(--bg-paper)' }}>
              {isWeChat ? (
                <span>
                  当前在微信内打开：可点右上角「···」尝试「在默认浏览器打开」（或系统浏览器打开），再通过系统浏览器的分享或菜单选择「添加到主屏幕 / 添加到桌面」。不同手机与浏览器对桌面入口和独立窗口的支持不同，不保证所有手机均以独立窗口打开；切到系统浏览器或桌面打开后，如提示未登录请选「已有账号登录」。
                </span>
              ) : isIos ? (
                <span>
                  系统浏览器（Safari）：点击底部分享图标，在菜单中选择「添加到主屏幕」；若当前在微信或其他应用内打开，请先尝试切到系统浏览器再添加。是否支持独立窗口显示因系统与浏览器版本而异；从桌面打开如提示未登录，选「已有账号登录」即可。
                </span>
              ) : (
                <span>
                  系统浏览器：在浏览器菜单中查找「添加到主屏幕」「添加到桌面」或「安装应用」（不同手机名称略有差异；若在微信中打开，可先尝试在系统浏览器中打开再添加）。是否支持独立窗口显示因机型与浏览器而异，并非所有手机都支持。
                </span>
              )}
            </div>
          )}
        </div>

        {/* 导出与退出 */}
        <div className="paper-block" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {chef && (
            <button
              type="button"
              className="btn btn-secondary btn-block"
              disabled={exporting}
              onClick={() => void handleExport()}
            >
              <DownloadIcon size={16} />
              <span>{exporting ? '正在打包导出…' : '导出餐厅数据（JSON）'}</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-danger-outline btn-block"
            onClick={() => setLogoutConfirmOpen(true)}
          >
            <LogoutIcon size={16} />
            <span>退出当前设备登录</span>
          </button>
        </div>
      </section>

      <ConfirmDialog
        open={resetInviteOpen}
        title="重置邀请码？"
        message="生成新邀请码后，旧的邀请码会立刻失效。需要把新码重新发给对方。"
        confirmLabel="确认重置"
        busy={isCommandBusy('invite')}
        onCancel={() => setResetInviteOpen(false)}
        onConfirm={() => void handleResetInvite()}
      />

      <ConfirmDialog
        open={logoutConfirmOpen}
        title="退出当前设备登录？"
        message="退出会清除这台设备上未提交的点单和草稿。已保存的菜谱与日记，重新登录就能看到。"
        confirmLabel="确认退出"
        danger
        onCancel={() => setLogoutConfirmOpen(false)}
        onConfirm={() => {
          setLogoutConfirmOpen(false)
          void signOut()
        }}
      />
    </div>
  )
}
