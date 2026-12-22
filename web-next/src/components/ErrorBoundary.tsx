import { Component, type ErrorInfo, type ReactNode } from "react"

type Props = { children: ReactNode }
type State = { error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Vaultine UI error:", error, info)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--paper)] p-6 text-[var(--ink)]">
        <div className="panel w-full max-w-[460px] rounded-2xl p-6 text-center">
          <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-[var(--rose-soft)] text-[var(--rose)]">
            <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2">
              <path
                d="M12 9v4M12 17h.01M10.3 3.9 2.4 17a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <h1 className="mt-4 font-display text-[18px] font-semibold tracking-[-0.02em]">页面出现了一点问题</h1>
          <p className="mt-2 break-words text-[12px] leading-5 text-[var(--ink-3)]">
            {this.state.error.message || "未知错误"}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <button
              className="h-9 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3.5 text-[12px] font-medium text-[var(--ink)] transition-colors hover:border-[var(--line-strong)]"
              type="button"
              onClick={() => {
                this.setState({ error: null })
                window.location.reload()
              }}
            >
              刷新页面
            </button>
            <button
              className="h-9 rounded-xl bg-[var(--ink)] px-3.5 text-[12px] font-medium text-[var(--paper)]"
              type="button"
              onClick={() => this.setState({ error: null })}
            >
              返回
            </button>
          </div>
        </div>
      </div>
    )
  }
}
