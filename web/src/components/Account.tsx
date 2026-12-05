import type { ZhihuUser } from '../../../shared/types.ts'

export type AuthState =
  | { kind: 'out' }
  | { kind: 'busy' } // swapping the code Zhihu sent back
  | { kind: 'in'; user: ZhihuUser }
  | { kind: 'failed'; message: string }

/**
 * 知乎登录, small and optional (2026-12-05): the 图鉴 works the same signed out. Shown on the home page and the 图鉴 tab.
 * `authorizeUrl` is absent while the server is still waking up or has login switched off: then signed-out shows nothing.
 */
export function Account({ auth, authorizeUrl, onLogout, onDismiss }: {
  auth: AuthState
  authorizeUrl?: string
  onLogout: () => void
  onDismiss: () => void
}) {
  // _top: when the page runs inside a preview frame, Zhihu's authorize page has to open as the whole page
  const signIn = (label: string) =>
    authorizeUrl ? (
      <a className="account-login" href={authorizeUrl} target="_top" rel="noopener">
        <span className="zhihu-mark" aria-hidden="true">知</span>
        {label}
      </a>
    ) : null

  if (auth.kind === 'busy') return <div className="account" role="status"><span className="muted small">正在用知乎登录……</span></div>
  if (auth.kind === 'in') {
    const { user } = auth
    return (
      <div className="account">
        {user.avatar ? <img className="account-avatar" src={user.avatar} alt="" referrerPolicy="no-referrer" /> : <span className="account-avatar account-avatar-empty">{user.name.slice(0, 1)}</span>}
        <span className="account-name">{user.name}</span>
        <button className="link-btn account-out" onClick={onLogout}>退出</button>
      </div>
    )
  }
  if (auth.kind === 'failed') {
    return (
      <div className="account" role="alert">
        <span className="muted small">{auth.message}</span>
        {signIn('再试一次')}
        <button className="link-btn account-out" onClick={onDismiss}>算了</button>
      </div>
    )
  }
  const link = signIn('用知乎登录')
  return link ? <div className="account">{link}</div> : null
}
