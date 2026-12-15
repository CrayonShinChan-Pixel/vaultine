import * as React from "react"
import {
  ArrowRightIcon,
  KeyRoundIcon,
  LockIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UserIcon,
  ZapIcon,
} from "lucide-react"
import { toast } from "sonner"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { BrandMark } from "@/components/layout/brand"
import { AnimatePresence, EASE_OUT, motion, SPRING_SOFT } from "@/components/motion"
import { useAuth } from "@/context/auth"
import { ApiError, auth as authApi } from "@/lib/api"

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
  const { login } = useAuth()
  const [username, setUsername] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [totp, setTotp] = React.useState("")
  const [step, setStep] = React.useState<"credentials" | "totp">("credentials")
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [oidcEnabled, setOidcEnabled] = React.useState(false)

  React.useEffect(() => {
    authApi
      .oidcConfig()
      .then((c) => setOidcEnabled(!!c.enabled))
      .catch(() => setOidcEnabled(false))
    const oidcError = sessionStorage.getItem("vaultine.oidc-error")
    if (oidcError) {
      sessionStorage.removeItem("vaultine.oidc-error")
      setError(`单点登录失败：${oidcError}`)
    }
  }, [])

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!username.trim() || !password) {
      setError("请输入用户名和密码")
      return
    }
    setLoading(true)
    setError(null)
    try {
      await login(username.trim(), password, step === "totp" ? totp : undefined)
      toast.success("欢迎回来")
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes("totp_required")) {
        setStep("totp")
        setError(null)
      } else if (err instanceof ApiError && err.status === 429) {
        setError(msg)
      } else {
        setError(msg)
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="grid min-h-svh bg-background lg:grid-cols-[1.02fr_1fr]">
      {/* 品牌展示面板（桌面端） */}
      <aside className="relative hidden overflow-hidden bg-[oklch(0.17_0.018_278)] text-white lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="absolute -top-32 -left-24 size-[520px] rounded-full bg-brand/30 blur-[120px]" />
          <div className="absolute -right-24 bottom-[-10%] size-[440px] rounded-full bg-[oklch(0.66_0.13_195/0.22)] blur-[120px]" />
          <div className="absolute inset-0 opacity-[0.07] [background-image:linear-gradient(to_right,white_1px,transparent_1px),linear-gradient(to_bottom,white_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(ellipse_at_center,black_35%,transparent_78%)]" />
        </div>

        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: EASE_OUT }}
          className="relative flex items-center gap-2.5"
        >
          <BrandMark size={30} />
          <span className="font-heading text-[17px] font-semibold tracking-tight">Vaultine</span>
          <span className="ml-1 rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] tracking-wide text-white/60">
            OBJECT STORAGE
          </span>
        </motion.div>

        <div className="relative flex max-w-[440px] flex-col gap-8">
          <div className="space-y-4">
            <motion.h2
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.08, ease: EASE_OUT }}
              className="font-heading text-[34px] leading-[1.15] font-semibold tracking-tight text-balance"
            >
              把对象存储，
              <br />
              收进一个优雅的控制台。
            </motion.h2>
            <motion.p
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.16, ease: EASE_OUT }}
              className="text-[15px] leading-relaxed text-white/55"
            >
              存储桶、对象、访问密钥与审计日志，统一在一处管理。
            </motion.p>
          </div>

          <ul className="flex flex-col gap-5">
            {HIGHLIGHTS.map((item, i) => {
              const Icon = item.icon
              return (
                <motion.li
                  key={item.title}
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ ...SPRING_SOFT, delay: 0.24 + i * 0.08 }}
                  className="flex items-start gap-3.5"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-white/6 text-white/85 ring-1 ring-white/10">
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0 pt-0.5">
                    <p className="text-sm font-medium text-white/90">{item.title}</p>
                    <p className="mt-0.5 text-[13px] leading-relaxed text-white/45">{item.description}</p>
                  </div>
                </motion.li>
              )
            })}
          </ul>
        </div>

        <p className="relative text-xs text-white/35">© Vaultine · 自托管对象存储控制台</p>
      </aside>

      {/* 登录表单 */}
      <div className="page-wash relative flex min-h-svh flex-col items-center justify-center px-5 py-10 lg:min-h-0">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: EASE_OUT }}
          className="relative w-full max-w-[400px]"
        >
          <div className="mb-8 flex flex-col items-center gap-2.5 lg:hidden">
            <BrandMark size={38} />
            <span className="font-heading text-lg font-semibold tracking-tight">Vaultine</span>
          </div>

          <div className="mb-6 hidden flex-col gap-1.5 lg:flex">
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-brand-soft px-2.5 py-1 text-[11px] font-medium text-brand">
              <SparklesIcon className="size-3" />
              控制台
            </span>
            <h1 className="font-heading text-[26px] leading-tight font-semibold tracking-tight">
              {step === "totp" ? "两步验证" : "欢迎回来"}
            </h1>
            <p className="text-sm text-muted-foreground">
              {step === "totp" ? "请输入身份验证器中的 6 位验证码。" : "登录以管理你的存储桶、对象与访问密钥。"}
            </p>
          </div>

          <Card className="border-border/70 shadow-float lg:border-border/70">
            <CardContent>
              <div className="mb-5 flex flex-col gap-1 lg:hidden">
                <h1 className="font-heading text-xl font-semibold tracking-tight">
                  {step === "totp" ? "两步验证" : "登录控制台"}
                </h1>
                <p className="text-sm text-muted-foreground">
                  {step === "totp" ? "请输入身份验证器中的 6 位验证码。" : "使用管理员或已创建的用户账号登录。"}
                </p>
              </div>

              <AnimatePresence mode="wait" initial={false}>
                {step === "credentials" ? (
                  <motion.form
                    key="credentials"
                    initial={{ opacity: 0, x: -12 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 12 }}
                    transition={{ duration: 0.28, ease: EASE_OUT }}
                    onSubmit={submit}
                    className="flex flex-col gap-4"
                  >
                    <FieldGroup className="gap-4">
                      <Field>
                        <FieldLabel htmlFor="username">用户名</FieldLabel>
                        <InputGroup>
                          <InputGroupAddon>
                            <UserIcon />
                          </InputGroupAddon>
                          <InputGroupInput
                            id="username"
                            autoComplete="username"
                            placeholder="admin"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            autoFocus
                          />
                        </InputGroup>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="password">密码</FieldLabel>
                        <InputGroup>
                          <InputGroupAddon>
                            <LockIcon />
                          </InputGroupAddon>
                          <InputGroupInput
                            id="password"
                            type="password"
                            autoComplete="current-password"
                            placeholder="••••••••"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                          />
                        </InputGroup>
                      </Field>
                    </FieldGroup>

                    {error ? (
                      <Alert variant="destructive" className="animate-fade-up">
                        <AlertDescription>{error}</AlertDescription>
                      </Alert>
                    ) : null}

                    <Button type="submit" size="lg" disabled={loading} className="mt-1 w-full">
                      {loading ? <Spinner className="size-4" /> : null}
                      登录
                      <ArrowRightIcon className="size-4 transition-transform duration-300 group-hover/button:translate-x-0.5" />
                    </Button>
                  </motion.form>
                ) : (
                  <motion.form
                    key="totp"
                    initial={{ opacity: 0, x: 12 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -12 }}
                    transition={{ duration: 0.28, ease: EASE_OUT }}
                    onSubmit={submit}
                    className="flex flex-col gap-4"
                  >
                    <div className="flex flex-col items-center gap-3 py-2">
                      <span className="grid size-11 place-items-center rounded-xl bg-brand-soft text-brand ring-1 ring-brand/10">
                        <ShieldCheckIcon className="size-5" />
                      </span>
                      <InputOTP maxLength={6} value={totp} onChange={setTotp} autoFocus>
                        <InputOTPGroup>
                          {Array.from({ length: 6 }).map((_, i) => (
                            <InputOTPSlot key={i} index={i} className="size-10 text-base" />
                          ))}
                        </InputOTPGroup>
                      </InputOTP>
                    </div>

                    {error ? (
                      <Alert variant="destructive">
                        <AlertDescription>{error}</AlertDescription>
                      </Alert>
                    ) : null}

                    <Button type="submit" size="lg" disabled={loading || totp.length < 6} className="w-full">
                      {loading ? <Spinner className="size-4" /> : null}
                      验证并登录
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setStep("credentials")
                        setTotp("")
                        setError(null)
                      }}
                    >
                      返回上一步
                    </Button>
                  </motion.form>
                )}
              </AnimatePresence>

              {oidcEnabled ? (
                <>
                  <div className="my-4 flex items-center gap-3">
                    <Separator className="flex-1" />
                    <span className="text-xs text-muted-foreground">或</span>
                    <Separator className="flex-1" />
                  </div>
                  <Button
                    variant="outline"
                    size="lg"
                    className="w-full"
                    onClick={() => {
                      window.location.href = "/api/auth/oidc/login"
                    }}
                  >
                    <KeyRoundIcon className="size-4" />
                    使用单点登录
                  </Button>
                </>
              ) : null}
            </CardContent>
          </Card>

          <p className="mt-6 text-center text-xs text-muted-foreground/80 lg:hidden">
            Vaultine · 自托管对象存储控制台
          </p>
        </motion.div>
      </div>
    </div>
  )
}
