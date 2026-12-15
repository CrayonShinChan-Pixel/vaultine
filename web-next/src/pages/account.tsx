import * as React from "react"
import { toast } from "sonner"
import { KeyRoundIcon, LogOutIcon, MonitorIcon, MoonIcon, ShieldCheckIcon, SunIcon, UserCircleIcon } from "lucide-react"
import { CopyButton } from "@/components/common/copy-button"
import { PageHeader } from "@/components/common/page-header"
import { motion } from "@/components/motion"
import { useTheme } from "@/components/theme-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp"
import { useAuth } from "@/context/auth"
import { useAsync } from "@/hooks/use-async"
import { auth as authApi } from "@/lib/api"

export function AccountPage() {
  const { user, isAdmin, logout } = useAuth()
  const { theme, setTheme } = useTheme()
  const totp = useAsync(() => authApi.totpStatus(), [])

  const [oldPwd, setOldPwd] = React.useState("")
  const [newPwd, setNewPwd] = React.useState("")
  const [confirmPwd, setConfirmPwd] = React.useState("")
  const [saving, setSaving] = React.useState(false)

  const [setup, setSetup] = React.useState<{ secret: string; otpauth_url: string } | null>(null)
  const [code, setCode] = React.useState("")
  const [disablePwd, setDisablePwd] = React.useState("")
  const [disableCode, setDisableCode] = React.useState("")

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (newPwd.length < 8) {
      toast.error("新密码至少 8 位")
      return
    }
    if (newPwd !== confirmPwd) {
      toast.error("两次输入的新密码不一致")
      return
    }
    setSaving(true)
    try {
      await authApi.changePassword(oldPwd, newPwd)
      toast.success("密码已修改")
      setOldPwd("")
      setNewPwd("")
      setConfirmPwd("")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "修改失败")
    } finally {
      setSaving(false)
    }
  }

  const startSetup = async () => {
    try {
      setSetup(await authApi.totpSetup())
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "生成失败")
    }
  }

  const enable = async () => {
    try {
      await authApi.totpEnable(code)
      toast.success("两步验证已开启")
      setSetup(null)
      setCode("")
      totp.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "验证失败")
    }
  }

  const disable = async () => {
    try {
      await authApi.totpDisable(disablePwd, disableCode)
      toast.success("两步验证已关闭")
      setDisablePwd("")
      setDisableCode("")
      totp.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "关闭失败")
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="账号"
        title="账户"
        description="查看账号信息、修改密码与两步验证"
        icon={<UserCircleIcon className="size-5" />}
      />

      {/* 资料卡 */}
      <Card className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(620px_220px_at_0%_0%,color-mix(in_oklch,var(--brand)_14%,transparent),transparent_70%)]"
        />
        <CardContent className="relative flex flex-col gap-5 pt-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <span className="grid size-16 shrink-0 place-items-center rounded-2xl bg-brand-soft font-heading text-xl font-semibold text-brand ring-1 ring-brand/15">
              {user?.username?.slice(0, 2).toUpperCase()}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate font-heading text-xl font-semibold tracking-tight">{user?.username}</p>
                <Badge variant={isAdmin ? "default" : "secondary"}>{isAdmin ? "管理员" : "普通用户"}</Badge>
              </div>
              <p className="mt-1 text-[13px] text-muted-foreground">当前已登录，可在这里管理安全与外观偏好。</p>
            </div>
          </div>
          <Button variant="outline" onClick={() => void logout()} className="self-start sm:self-auto">
            <LogOutIcon className="size-4" />
            退出登录
          </Button>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-5">
        <Card className="md:col-span-3">
          <CardHeader>
            <CardTitle>修改密码</CardTitle>
            <CardDescription>新密码至少 8 位；修改后当前会话保持登录。</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={changePassword} className="flex flex-col gap-4">
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor="old-pwd">当前密码</FieldLabel>
                  <Input
                    id="old-pwd"
                    type="password"
                    autoComplete="current-password"
                    value={oldPwd}
                    onChange={(e) => setOldPwd(e.target.value)}
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="new-pwd">新密码</FieldLabel>
                    <Input
                      id="new-pwd"
                      type="password"
                      autoComplete="new-password"
                      value={newPwd}
                      onChange={(e) => setNewPwd(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="confirm-pwd">确认新密码</FieldLabel>
                    <Input
                      id="confirm-pwd"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPwd}
                      onChange={(e) => setConfirmPwd(e.target.value)}
                    />
                  </Field>
                </div>
              </FieldGroup>
              <Button type="submit" className="self-start" disabled={saving || !oldPwd || !newPwd}>
                <KeyRoundIcon className="size-4" />
                {saving ? "提交中…" : "修改密码"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>外观</CardTitle>
            <CardDescription>选择控制台的显示主题。</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { key: "light", label: "浅色", icon: SunIcon },
                  { key: "dark", label: "深色", icon: MoonIcon },
                  { key: "system", label: "系统", icon: MonitorIcon },
                ] as const
              ).map(({ key, label, icon: Icon }) => (
                <motion.button
                  key={key}
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={() => setTheme(key)}
                  className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-3 py-3 text-[13px] outline-none transition-colors ${
                    theme === key
                      ? "border-brand/30 bg-brand-soft text-foreground"
                      : "border-border/70 bg-card text-muted-foreground hover:border-border hover:text-foreground"
                  }`}
                >
                  <Icon className={`size-4 ${theme === key ? "text-brand" : ""}`} />
                  {label}
                </motion.button>
              ))}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              「系统」会跟随设备的外观设置自动切换浅色或深色。
            </p>
          </CardContent>
        </Card>

        <Card className="md:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">
                <ShieldCheckIcon className="size-4 text-brand" />
                两步验证（TOTP）
              </CardTitle>
              <CardDescription>登录时额外要求输入验证器生成的 6 位动态码。</CardDescription>
            </div>
            <Badge variant={totp.data?.enabled ? "default" : "outline"} className="shrink-0">
              {totp.data?.enabled ? "已开启" : "未开启"}
            </Badge>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {totp.data?.enabled ? (
              <div className="flex flex-col gap-3">
                <div className="grid gap-3 sm:grid-cols-2 lg:max-w-xl">
                  <Field>
                    <FieldLabel>当前密码</FieldLabel>
                    <Input
                      type="password"
                      value={disablePwd}
                      onChange={(e) => setDisablePwd(e.target.value)}
                      placeholder="用于确认身份"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>动态码</FieldLabel>
                    <Input
                      value={disableCode}
                      onChange={(e) => setDisableCode(e.target.value)}
                      placeholder="6 位数字"
                      inputMode="numeric"
                      maxLength={6}
                    />
                  </Field>
                </div>
                <Button
                  variant="outline"
                  className="self-start"
                  disabled={!disablePwd || disableCode.length < 6}
                  onClick={() => void disable()}
                >
                  关闭两步验证
                </Button>
              </div>
            ) : setup ? (
              <div className="flex flex-col gap-4 lg:max-w-2xl">
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">密钥</span>
                  <div className="flex items-center gap-2">
                    <Input readOnly value={setup.secret} className="font-mono text-xs" />
                    <CopyButton value={setup.secret} variant="outline" size="icon-sm" />
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">otpauth 链接</span>
                  <div className="flex items-center gap-2">
                    <Input readOnly value={setup.otpauth_url} className="font-mono text-[11px]" />
                    <CopyButton value={setup.otpauth_url} variant="outline" size="icon-sm" />
                  </div>
                </div>

                <div className="flex flex-col items-start gap-3">
                  <span className="text-sm font-medium">输入验证器显示的 6 位动态码</span>
                  <InputOTP maxLength={6} value={code} onChange={setCode}>
                    <InputOTPGroup>
                      {Array.from({ length: 6 }).map((_, i) => (
                        <InputOTPSlot key={i} index={i} className="size-10 text-base" />
                      ))}
                    </InputOTPGroup>
                  </InputOTP>
                  <div className="flex gap-2">
                    <Button onClick={() => void enable()} disabled={code.length < 6}>
                      验证并开启
                    </Button>
                    <Button variant="ghost" onClick={() => setSetup(null)}>
                      取消
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <Button className="self-start" onClick={() => void startSetup()}>
                <ShieldCheckIcon className="size-4" />
                开启两步验证
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
