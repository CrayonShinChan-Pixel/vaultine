import { motion } from "motion/react"
import { useEffect, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import {
  ArrowRightIcon,
  KeyRoundIcon,
  LockIcon,
  MoonIcon,
  ShieldCheckIcon,
  SparklesIcon,
  SunIcon,
  UserIcon,
  ZapIcon,
} from "lucide-react"
import { toast } from "sonner"

import { Brand } from "@/components/Brand"
import { Notice } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { ApiError, auth as authApi } from "@/lib/api"
import { useAuth } from "@/lib/auth"
import { useThemeMode } from "@/lib/theme"

const HIGHLIGHTS = [
  {
    icon: ShieldCheckIcon,
    title: "数据尽在掌握",
    description: "自托管对象存储，支持服务端加密与访问密钥隔离。",
  },
  {
    icon: ZapIcon,
    title: "Rust 驱动",
    description: "S3 兼容接口、分片上传与断点续传，快而稳。",
  },
  {
    icon: KeyRoundIcon,
    title: "精细权限",
    description: "按用户、存储桶与密钥粒度控制访问范围。",
  },
]

export function LoginPage() {
  const { login, user, ready } = useAuth()
  const { theme, toggle } = useThemeMode()
  const navigate = useNavigate()
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [totp, setTotp] = useState("")
  const [step, setStep] = useState<"credentials" | "totp">("credentials")
  const [useRecovery, setUseRecovery] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [oidcEnabled, setOidcEnabled] = useState(false)

  useEffect(() => {
    if (ready && user) {
      navigate("/", { replace: true })
    }
  }, [ready, user, navigate])

  useEffect(() => {
    authApi
      .oidcConfig()
      .then((c) => setOidcEnabled(!!c.enabled))
      .catch(() => setOidcEnabled(false))
    try {
      const oidcError = sessionStorage.getItem("vaultine.oidc-error")
      if (oidcError) {
        sessionStorage.removeItem("vaultine.oidc-error")
        setError(`单点登录失败：${oidcError}`)
      }
    } catch {
      // ignore storage errors
    }
  }, [])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (step === "credentials" && (!username.trim() || !password)) {
      setError("请输入用户名和密码")
      return
    }
    setLoading(true)
    setError("")
    try {
      await login(username.trim(), password, step === "totp" ? totp : undefined)
      toast.success("欢迎回来")
      navigate("/", { replace: true })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes("totp_required")) {
        setStep("totp")
        setTotp("")
        setError(step === "totp" ? "验证码或恢复码不正确，请重试" : "")
      } else if (err instanceof ApiError) {
        setError(msg)
      } else {
        setError("登录失败，请稍后重试")
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative min-h-dvh overflow-hidden bg-[var(--paper)] text-[var(--ink)] lg:grid lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
      <div className="noise-overlay" />
      <button
        aria-label="切换外观"
        className="absolute top-4 right-4 z-20 grid size-9 place-items-center rounded-xl border border-[var(--line)] bg-[var(--surface)]/80 text-[var(--ink-2)] shadow-[var(--shadow-soft)] backdrop-blur transition-all hover:border-[var(--line-strong)] active:scale-95"
        type="button"
        onClick={toggle}
      >
        {theme === "dark" ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
      </button>

      <aside className="relative hidden overflow-hidden bg-[var(--sidebar)] p-12 text-[var(--sidebar-ink)] lg:flex lg:flex-col lg:justify-between xl:p-16">
        <div className="pointer-events-none absolute top-[-12%] -left-24 size-[460px] animate-drift rounded-full bg-emerald-400/[0.14] blur-3xl" />
        <div className="pointer-events-none absolute -right-28 bottom-[-18%] size-[500px] rounded-full bg-sky-400/[0.10] blur-3xl" />
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage:
              "linear-gradient(var(--sidebar-grid) 1px, transparent 1px), linear-gradient(90deg, var(--sidebar-grid) 1px, transparent 1px)",
            backgroundSize: "44px 44px",
          }}
        />

        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="relative"
        >
          <Brand />
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
          className="relative my-10 max-w-[460px]"
        >
          <p className="text-[11px] font-medium tracking-[0.22em] text-[var(--sidebar-muted)] uppercase">
            Self-hosted Object Storage
          </p>
          <h2 className="mt-3 font-display text-[34px] leading-[1.22] font-semibold tracking-[-0.035em]">
            把对象存储，
            <br />
            收进一个优雅的控制台。
          </h2>
          <p className="mt-4 text-[13px] leading-6 text-[var(--sidebar-muted)]">
            存储桶、对象、访问密钥与审计日志，统一在一处管理。兼容 S3 接口，支持分片上传、生命周期与外部备份。
          </p>

          <div className="mt-9 grid grid-cols-2 gap-x-5 gap-y-6">
            {HIGHLIGHTS.map(({ icon: Icon, title, description }, index) => (
              <motion.div
                key={title}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.18 + index * 0.06, ease: [0.16, 1, 0.3, 1] }}
                className="flex items-start gap-3"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-[var(--sidebar-card-border)] bg-[var(--sidebar-card-bg)] text-[var(--brand-strong)] dark:text-[var(--brand)]">
                  <Icon className="size-4" />
                </span>
                <div>
                  <p className="text-[12.5px] font-semibold">{title}</p>
                  <p className="mt-0.5 text-[10.5px] leading-4 text-[var(--sidebar-muted)]">{description}</p>
                </div>
              </motion.div>
            ))}
          </div>
        </motion.div>

        <div className="relative flex flex-wrap items-center gap-3 text-[10.5px] text-[var(--sidebar-muted)]">
          <span className="rounded-full border border-[var(--sidebar-card-border)] px-2.5 py-1">S3 兼容</span>
          <span className="rounded-full border border-[var(--sidebar-card-border)] px-2.5 py-1">PostgreSQL + Redis</span>
          <span className="rounded-full border border-[var(--sidebar-card-border)] px-2.5 py-1">Docker Compose</span>
        </div>
      </aside>

      <main className="relative z-10 flex min-h-dvh items-center justify-center px-4 py-10 lg:min-h-0">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-[400px]"
        >
          <div className="mb-6 flex justify-center lg:hidden">
            <Brand />
          </div>

          <div className="panel rounded-2xl p-5 sm:rounded-3xl sm:p-6 md:p-7">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--brand-soft)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--brand-strong)] dark:text-[var(--brand)]">
              <SparklesIcon className="size-3" />
              Vaultine 控制台
            </span>
            <h1 className="mt-3 font-display text-[24px] font-semibold tracking-[-0.03em] text-[var(--ink)]">
              {step === "totp" ? "两步验证" : "欢迎回来"}
            </h1>
            <p className="mt-1.5 text-[12px] leading-5 text-[var(--ink-3)]">
              {step === "totp"
                ? useRecovery
                  ? "请输入一组一次性恢复码。"
                  : "请输入身份验证器中的 6 位验证码。"
                : "登录以管理你的存储桶、对象与访问密钥。"}
            </p>

            <form className="mt-6 flex flex-col gap-3" onSubmit={submit}>
              {error ? <Notice tone="danger">{error}</Notice> : null}

              {step === "credentials" ? (
                <>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="login-username" className="text-[12px] text-[var(--ink-2)]">
                      账号
                    </Label>
                    <div className="relative">
                      <UserIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--ink-3)]" />
                      <Input
                        required
                        autoFocus
                        id="login-username"
                        autoComplete="username"
                        placeholder="请输入用户名"
                        value={username}
                        className="h-10 rounded-xl pl-9 text-[13px]"
                        onChange={(event) => setUsername(event.target.value)}
                      />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="login-password" className="text-[12px] text-[var(--ink-2)]">
                      密码
                    </Label>
                    <div className="relative">
                      <LockIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--ink-3)]" />
                      <Input
                        required
                        id="login-password"
                        autoComplete="current-password"
                        placeholder="请输入登录密码"
                        type="password"
                        value={password}
                        className="h-10 rounded-xl pl-9 text-[13px]"
                        onChange={(event) => setPassword(event.target.value)}
                      />
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex flex-col items-center gap-3 py-1">
                  <span className="grid size-11 place-items-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] ring-1 ring-[var(--brand)]/10">
                    <ShieldCheckIcon className="size-5" />
                  </span>
                  {useRecovery ? (
                    <Input
                      autoFocus
                      value={totp}
                      onChange={(event) => setTotp(event.target.value.toUpperCase())}
                      placeholder="XXXXX-XXXXX"
                      className="h-10 w-56 rounded-xl text-center font-mono text-sm tracking-wider"
                    />
                  ) : (
                    <InputOTP maxLength={6} value={totp} onChange={setTotp} autoFocus>
                      <InputOTPGroup>
                        {Array.from({ length: 6 }).map((_, i) => (
                          <InputOTPSlot key={i} index={i} className="size-10 text-base" />
                        ))}
                      </InputOTPGroup>
                    </InputOTP>
                  )}
                </div>
              )}

              <Button
                className="mt-1 h-10 w-full gap-2 rounded-xl text-[13px] font-medium"
                disabled={loading || (step === "totp" && (useRecovery ? totp.trim().length < 8 : totp.length < 6))}
                type="submit"
              >
                {loading ? <Spinner className="size-4" /> : null}
                {step === "totp" ? "验证并登录" : "登录"}
                {!loading ? <ArrowRightIcon className="size-4" /> : null}
              </Button>

              {step === "totp" ? (
                <>
                  <button
                    type="button"
                    className="text-[11.5px] text-[var(--ink-3)] transition-colors hover:text-[var(--brand)]"
                    onClick={() => {
                      setUseRecovery((v) => !v)
                      setTotp("")
                      setError("")
                    }}
                  >
                    {useRecovery ? "使用验证器动态码" : "使用恢复码"}
                  </button>
                  <button
                    type="button"
                    className="text-[11.5px] text-[var(--ink-3)] transition-colors hover:text-[var(--brand)]"
                    onClick={() => {
                      setStep("credentials")
                      setTotp("")
                      setError("")
                    }}
                  >
                    返回上一步
                  </button>
                </>
              ) : null}
            </form>

            {oidcEnabled ? (
              <>
                <div className="my-4 flex items-center gap-3">
                  <Separator className="flex-1" />
                  <span className="text-[11px] text-[var(--ink-3)]">或</span>
                  <Separator className="flex-1" />
                </div>
                <Button
                  variant="outline"
                  size="lg"
                  className="h-10 w-full rounded-xl text-[13px]"
                  onClick={() => {
                    window.location.href = "/api/auth/oidc/login"
                  }}
                >
                  <KeyRoundIcon className="size-4" />
                  使用单点登录
                </Button>
              </>
            ) : null}
          </div>

          <p className="mt-6 text-center text-[10.5px] text-[var(--ink-3)]">
            <Link className="text-[var(--ink-3)] no-underline transition-colors hover:text-[var(--brand)]" to="/">
              返回控制台
            </Link>
            <span className="mx-2 opacity-40">·</span>
            Vaultine · 自托管对象存储控制台
          </p>
        </motion.div>
      </main>
    </div>
  )
}
