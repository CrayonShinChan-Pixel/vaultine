/**
 * 认证上下文：token 持久化、当前用户、登录/登出、401 自动登出、OIDC 回调处理。
 */
import * as React from "react"
import { auth, getToken, setToken, UNAUTHORIZED_EVENT, type User } from "@/lib/api"

interface AuthValue {
  user: User | null
  ready: boolean
  isAdmin: boolean
  login: (username: string, password: string, totpCode?: string) => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}

const AuthContext = React.createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = React.useState<User | null>(null)
  const [ready, setReady] = React.useState(false)

  const refresh = React.useCallback(async () => {
    if (!getToken()) {
      setUser(null)
      setReady(true)
      return
    }
    try {
      setUser(await auth.me())
    } catch {
      setToken(null)
      setUser(null)
    } finally {
      setReady(true)
    }
  }, [])

  // 首次挂载：处理 OIDC 回调 hash，再拉取当前用户
  React.useEffect(() => {
    const hash = window.location.hash
    const m = /[#&]oidc_token=([^&]+)/.exec(hash)
    const err = /[#&]oidc_error=([^&]+)/.exec(hash)
    if (m) {
      setToken(decodeURIComponent(m[1]))
      window.history.replaceState(null, "", window.location.pathname + "#/")
    } else if (err) {
      sessionStorage.setItem("vaultine.oidc-error", decodeURIComponent(err[1]))
      window.history.replaceState(null, "", window.location.pathname + "#/")
    } else {
      void refresh()
      return
    }
    // 等路由监听器注册完成后再通知（子组件 effect 先于父组件执行）
    window.setTimeout(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"))
      void refresh()
    }, 0)
  }, [refresh])

  React.useEffect(() => {
    const onUnauthorized = () => {
      setToken(null)
      setUser(null)
    }
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
  }, [])

  const login = React.useCallback(async (username: string, password: string, totpCode?: string) => {
    const res = await auth.login(username, password, totpCode)
    setToken(res.token)
    setUser(res.user)
  }, [])

  const logout = React.useCallback(async () => {
    try {
      await auth.logout()
    } catch {
      /* 忽略：本地状态无论如何都要清空 */
    }
    setToken(null)
    setUser(null)
  }, [])

  const value = React.useMemo<AuthValue>(
    () => ({ user, ready, isAdmin: user?.role === "admin", login, logout, refresh }),
    [user, ready, login, logout, refresh],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const ctx = React.useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used within AuthProvider")
  return ctx
}
