/**
 * 轻量数据获取 hook：loading / error / data / reload，带竞态保护与卸载清理。
 */
import * as React from "react"

export interface AsyncState<T> {
  data: T | undefined
  error: Error | null
  loading: boolean
  /** 首次加载中（用于骨架屏） */
  initialLoading: boolean
  reload: () => void
  setData: React.Dispatch<React.SetStateAction<T | undefined>>
}

export function useAsync<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  deps: React.DependencyList,
  opts: { enabled?: boolean } = {},
): AsyncState<T> {
  const enabled = opts.enabled ?? true
  const [data, setData] = React.useState<T | undefined>(undefined)
  const [error, setError] = React.useState<Error | null>(null)
  const [loading, setLoading] = React.useState(enabled)
  const [loadedOnce, setLoadedOnce] = React.useState(false)
  const [tick, setTick] = React.useState(0)
  const fnRef = React.useRef(fn)
  fnRef.current = fn

  React.useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    const ctrl = new AbortController()
    let alive = true
    setLoading(true)
    fnRef
      .current(ctrl.signal)
      .then((res) => {
        if (!alive) return
        setData(res)
        setError(null)
        setLoadedOnce(true)
      })
      .catch((e: unknown) => {
        if (!alive || (e as Error)?.name === "AbortError") return
        setError(e instanceof Error ? e : new Error(String(e)))
        setLoadedOnce(true)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
      ctrl.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, tick])

  const reload = React.useCallback(() => setTick((t) => t + 1), [])

  return { data, error, loading, initialLoading: loading && !loadedOnce, reload, setData }
}

/** 当前页超出总页数时（如删除末页数据后）自动回退到最后一页。 */
export function useClampPage(
  page: number,
  pageSize: number,
  total: number | undefined,
  setPage: (page: number) => void,
) {
  React.useEffect(() => {
    if (total == null) return
    const max = Math.max(0, Math.ceil(total / pageSize) - 1)
    if (page > max) setPage(max)
  }, [page, pageSize, total, setPage])
}

/** 防抖值。 */
export function useDebounced<T>(value: T, delay = 300): T {
  const [v, setV] = React.useState(value)
  React.useEffect(() => {
    const t = window.setTimeout(() => setV(value), delay)
    return () => window.clearTimeout(t)
  }, [value, delay])
  return v
}

/** 定时轮询（ms 为 null 时暂停）。 */
export function useInterval(cb: () => void, ms: number | null) {
  const ref = React.useRef(cb)
  ref.current = cb
  React.useEffect(() => {
    if (ms == null) return
    const id = window.setInterval(() => ref.current(), ms)
    return () => window.clearInterval(id)
  }, [ms])
}

/** 媒体查询。 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = React.useState(() =>
    typeof window !== "undefined" ? window.matchMedia(query).matches : false,
  )
  React.useEffect(() => {
    const mql = window.matchMedia(query)
    const onChange = () => setMatches(mql.matches)
    onChange()
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [query])
  return matches
}
