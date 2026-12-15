/**
 * 极简 hash 路由。
 * 后端与 S3 path-style 同端口，hash 路由可避免前端路径与桶名冲突。
 */
import * as React from "react"

export interface RouteState {
  /** 完整路径，如 /buckets/my-bucket/settings */
  path: string
  /** 已解码的路径段 */
  segments: string[]
  query: URLSearchParams
}

function parse(hash: string): RouteState {
  const raw = hash.replace(/^#/, "") || "/"
  const [p, q = ""] = raw.split("?")
  const path = p.startsWith("/") ? p : `/${p}`
  return {
    path,
    segments: path.split("/").filter(Boolean).map((s) => decodeURIComponent(s)),
    query: new URLSearchParams(q),
  }
}

interface RouterValue {
  route: RouteState
  navigate: (to: string, opts?: { replace?: boolean }) => void
}

const RouterContext = React.createContext<RouterValue | null>(null)

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const [route, setRoute] = React.useState<RouteState>(() => parse(window.location.hash))

  React.useEffect(() => {
    const onHash = () => setRoute(parse(window.location.hash))
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])

  const navigate = React.useCallback((to: string, opts?: { replace?: boolean }) => {
    const target = to.startsWith("#") ? to : `#${to.startsWith("/") ? to : `/${to}`}`
    if (window.location.hash === target) return
    if (opts?.replace) {
      window.history.replaceState(null, "", target)
      setRoute(parse(target))
    } else {
      window.location.hash = target
    }
  }, [])

  const value = React.useMemo(() => ({ route, navigate }), [route, navigate])

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

export function useRouter(): RouterValue {
  const ctx = React.useContext(RouterContext)
  if (!ctx) throw new Error("useRouter must be used within RouterProvider")
  return ctx
}

/** 当前路由 path 的 key，用于页面切换动画。 */
export function useRouteKey(): string {
  return useRouter().route.path
}

export function buildUrl(path: string, query?: Record<string, string | number | undefined | null>): string {
  if (!query) return path
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `${path}?${s}` : path
}
