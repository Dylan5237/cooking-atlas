import { useEffect, useState } from 'react'
import { ApiError, exportRestaurantJson } from '../lib/api'
import '../styles/dinner-flow.css'
import { formatCountdown } from '../lib/date'
import { isChef } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { MemberAvatar } from '../components/MemberAvatar'
import { PhotoUploader } from '../components/PhotoUploader'
import { PicnicButton } from '../components/PicnicUI'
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
  const [failedAvatar, setFailedAvatar] = useState<{ value: string | null; message: string } | null>(null)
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
  }, [state?.me.name])

  useEffect(() => {
    if (!state) return
    setRestName(state.name)
    setRestHours(state.hours)
  }, [state?.name, state?.hours])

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

  async function saveAvatar(value: string | null) {
    setFailedAvatar(null)
    const result = await executeCommand(
      { type: 'avatar', avatar: value },
      { lockKey: 'profile', silentError: true, successText: value ? '新头像已保存' : '头像已移除' },
    )
    if (!result.ok) setFailedAvatar({ value, message: result.error.message })
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault()
    if (!state || isCommandBusy('profile')) return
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
      { type: 'profile', name: clean, avatar: state.me.avatar },
      { lockKey: 'profile', successText: '已保存昵称' },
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
          <PicnicButton variant="ghost" style={{ paddingLeft: 4 }} onClick={onBack}>
            <ChevronLeftIcon size={18} />
            <span>返回</span>
          </PicnicButton>
          <h1 className="topbar-title" style={{ flex: 1, textAlign: 'center' }}>
            小馆设置
          </h1>
          <span style={{ width: 64, flexShrink: 0 }} aria-hidden="true" />
        </div>
      </header>

      <section className="page-section" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* 我的个人资料（双方都可改） */}
        <form className="paper-block" onSubmit={handleSaveProfile}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <h2 className="serif" style={{ margin: 0, fontSize: 18 }}>
              我的资料
            </h2>
            <span className="tag tag-accent">{chef ? '主厨' : '首席品鉴官'}</span>
          </div>

          <div className="field">
            <span className="field-label">
              <span>头像照片</span>
              <span className="field-hint">更换或移除后自动保存</span>
            </span>
            <fieldset disabled={isCommandBusy('profile')} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              <PhotoUploader
                value={state.me.avatar}
                purpose="avatar"
                onChange={saveAvatar}
                emptyText="上传一张我的头像"
                compact
                onUploadingChange={setAvatarUploading}
              />
              {failedAvatar && !avatarUploading && (
                <div role="alert">
                  头像未确认保存，{failedAvatar.message}
                  <button type="button" className="btn" onClick={() => saveAvatar(failedAvatar.value)}>重试保存头像</button>
                </div>
              )}
            </fieldset>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="set-my-name">
              <span>显示昵称 *</span>
              <span className="field-hint tabular">{myName.length}/30</span>
            </label>
            <input
              id="set-my-name"
              className="input-box"
              type="text"
              maxLength={30}
              value={myName}
              onChange={e => setMyName(e.target.value)}
            />
          </div>

          <PicnicButton
            type="submit"
            variant="primary"
            block
            disabled={isCommandBusy('profile') || avatarUploading}
          >
            {isCommandBusy('profile') ? '保存中…' : '保存昵称'}
          </PicnicButton>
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
                  className="input-box"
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
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    gap: 8,
                    marginBottom: 8,
                  }}
                  role="group"
                  aria-label="营业时间预设"
                >
                  {HOURS_PRESETS.map(label => {
                    const active = restHours === label
                    return (
                      <button
                        key={label}
                        type="button"
                        aria-pressed={active}
                        className={`df-pill-btn ${active ? 'active' : ''}`}
                        onClick={() => setRestHours(label)}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
                <input
                  id="set-rest-hours"
                  className="input-box"
                  type="text"
                  maxLength={80}
                  value={restHours}
                  onChange={e => setRestHours(e.target.value)}
                />
              </div>

              <PicnicButton
                type="submit"
                variant="primary"
                block
                disabled={isCommandBusy('restaurant')}
              >
                {isCommandBusy('restaurant') ? '更新中…' : '保存餐厅信息'}
              </PicnicButton>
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
              两位都已入座。换手机时用自己的账号登录就好。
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
                    <PicnicButton
                      variant="primary"
                      size="sm"
                      onClick={() => void copyInvite(state.invite!.code)}
                    >
                      <CopyIcon size={14} />
                      <span>复制邀请话术</span>
                    </PicnicButton>
                    <PicnicButton
                      size="sm"
                      disabled={isCommandBusy('invite')}
                      onClick={() => setResetInviteOpen(true)}
                    >
                      <RefreshIcon size={14} />
                      <span>重置新码</span>
                    </PicnicButton>
                  </div>
                </div>
              ) : (
                <PicnicButton
                  block
                  disabled={isCommandBusy('invite')}
                  onClick={() => void handleResetInvite()}
                >
                  生成限时邀请码
                </PicnicButton>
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
                已记 {state.pantry.length} 项，供配餐和买菜时参考。家里还有的，在这顿采购单里勾选「家已有」。
              </div>
            </div>
            <PicnicButton size="sm" onClick={() => setPantryOpen(true)}>
              管理
            </PicnicButton>
          </div>
        </div>

        {/* 换设备登录与添加桌面指南 */}
        <div className="paper-block">
          <h2 className="serif" style={{ margin: '0 0 8px', fontSize: 18 }}>
            换设备登录与添加到桌面
          </h2>
          <p style={{ margin: '0 0 10px', fontSize: 13, lineHeight: 1.55, color: 'var(--ink-secondary)' }}>
            换设备时选「已有账号登录」，用原账号和口令进店。菜单和日记保存在服务器上，使用时需要联网。
          </p>

          {installEvent ? (
            <div>
              <PicnicButton block onClick={() => void handleInstallPwa()}>
                安装「{state.name}」到手机桌面
              </PicnicButton>
              <p style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.5, color: 'var(--ink-tertiary)' }}>
                能否全屏打开取决于手机和浏览器。
              </p>
            </div>
          ) : (
            <div className="notice" style={{ background: 'var(--bg-paper)' }}>
              {isWeChat ? (
                <span>
                  可以试试微信右上角的「···」，选择用系统浏览器打开。再从分享或菜单里找「添加到主屏幕」。
                </span>
              ) : isIos ? (
                <span>
                  在 Safari 的分享菜单里找「添加到主屏幕」。如果没有这一项，可以先将餐厅加入书签。
                </span>
              ) : (
                <span>
                  在浏览器菜单中找「添加到桌面」或「安装应用」。没有这个选项时，也可以保存书签。
                </span>
              )}
            </div>
          )}
        </div>

        {/* 导出与退出 */}
        <div className="paper-block" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {chef && (
            <PicnicButton
              block
              disabled={exporting}
              onClick={() => void handleExport()}
            >
              <DownloadIcon size={16} />
              <span>{exporting ? '正在打包导出…' : '导出餐厅数据（JSON）'}</span>
            </PicnicButton>
          )}
          <PicnicButton
            variant="danger-outline"
            block
            onClick={() => setLogoutConfirmOpen(true)}
          >
            <LogoutIcon size={16} />
            <span>退出当前设备登录</span>
          </PicnicButton>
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
        message="退出会清除本账号在这台设备上的缩略图缓存、未提交的点单和草稿。已保存的菜谱与日记，重新登录就能看到。"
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
