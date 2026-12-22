/**
 * 认证上下文：token 持久化、当前用户、登录/登出、401 自动登出、OIDC 回调处理。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"
import type { ReactNode } from "react"

import { auth, getToken, setToken, UNAUTHORIZED_EVENT, type User } from "./api"

interface AuthValue {
  user: User | null
  ready: boolean
  isAdmin: boolean
  login: (username: string, password: string, totpCode?: string) => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

/** 在应用挂载前消费 `/ #oidc_token=...` / `/#oidc_error=...` 回调，再交给 HashRouter。 */
export function consumeOidcRedirect() {
  const hash = window.location.hash
  if (!hash || hash.startsWith("#/")) return
  const tokenMatch = /(?:^#|&)oidc_token=([^&]+)/.exec(hash)
  const errorMatch = /(?:^#|&)oidc_error=([^&]+)/.exec(hash)
  const token = tokenMatch ? decodeURIComponent(tokenMatch[1]) : null
  const error = errorMatch ? decodeURIComponent(errorMatch[1]) : null
  if (!token && !error) return
  if (token) setToken(token)
  if (error) {
    try {
      sessionStorage.setItem("vaultine.oidc-error", error)
    } catch {
      // ignore storage errors
    }
  }
  window.history.replaceState(null, "", `${window.location.pathname}#/`)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)

  const refresh = useCallback(async () => {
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

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const onUnauthorized = () => {
      setToken(null)
      setUser(null)
    }
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
  }, [])

  const login = useCallback(async (username: string, password: string, totpCode?: string) => {
    const res = await auth.login(username, password, totpCode)
    setToken(res.token)
    setUser(res.user)
  }, [])

  const logout = useCallback(async () => {
    try {
      await auth.logout()
    } catch {
      // 忽略：本地状态无论如何都要清空
    }
    setToken(null)
    setUser(null)
  }, [])

  const value = useMemo<AuthValue>(
    () => ({ user, ready, isAdmin: user?.role === "admin", login, logout, refresh }),
    [user, ready, login, logout, refresh],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used within AuthProvider")
  return ctx
}
