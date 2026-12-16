import { Component, type ReactNode } from 'react'

type Props = { children: ReactNode }
type State = { failed: boolean }

export class RenderBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  private openMenu = () => {
    window.history.pushState(null, '', '/menu')
    this.setState({ failed: false })
  }

  private reload = () => {
    window.location.reload()
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="welcome-shell">
        <div className="welcome-card" style={{ textAlign: 'center' }}>
          <h1 className="serif" style={{ margin: '0 0 8px', fontSize: 24, letterSpacing: '0.1em' }}>
            页面出了点问题
          </h1>
          <div className="notice notice-danger" style={{ margin: '14px 0 18px', textAlign: 'left' }}>
            <span>刚才未确认的操作，请先核对是否已生效，再继续。</span>
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={this.openMenu}>
            重新打开菜单
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-block"
            style={{ marginTop: 10 }}
            onClick={this.reload}
          >
            重载当前页
          </button>
        </div>
      </main>
    )
  }
}
