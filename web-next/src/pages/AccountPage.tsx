import * as React from "react"
import { KeyRoundIcon, LogOutIcon, MonitorIcon, MoonIcon, ShieldCheckIcon, SunIcon, UserCircleIcon } from "lucide-react"
import { toast } from "sonner"

import { CopyButton, FormInput, Notice, PageHeader, PaginationBar, Panel, StatusChip } from "@/components/design"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp"
import { useAsync, useClampPage } from "@/hooks/use-async"
import { auth as authApi } from "@/lib/api"
import { useAuth } from "@/lib/auth"
import { useThemeMode } from "@/lib/theme"
import { formatDateTime } from "@/lib/format"

const SESSION_PAGE_SIZE = 10

export function AccountPage() {
  const { user, isAdmin, logout } = useAuth()
  const { theme, setTheme } = useThemeMode()
  const totp = useAsync(() => authApi.totpStatus(), [])
  const [sessionPage, setSessionPage] = React.useState(0)
  const sessions = useAsync(
    () => authApi.sessions(SESSION_PAGE_SIZE, sessionPage * SESSION_PAGE_SIZE),
    [sessionPage],
  )
  useClampPage(sessionPage, SESSION_PAGE_SIZE, sessions.data?.total, setSessionPage)
  const [oidcEnabled, setOidcEnabled] = React.useState(false)
  const [recoveryCodes, setRecoveryCodes] = React.useState<string[] | null>(null)

  const [oldPwd, setOldPwd] = React.useState("")
  const [newPwd, setNewPwd] = React.useState("")
  const [confirmPwd, setConfirmPwd] = React.useState("")
  const [saving, setSaving] = React.useState(false)

  const [setup, setSetup] = React.useState<{ secret: string; otpauth_url: string } | null>(null)
  const [code, setCode] = React.useState("")
  const [disablePwd, setDisablePwd] = React.useState("")
  const [disableCode, setDisableCode] = React.useState("")

  React.useEffect(() => {
    authApi
      .oidcConfig()
      .then((c) => setOidcEnabled(!!c.enabled))
      .catch(() => setOidcEnabled(false))
  }, [])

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
      const res = await authApi.totpEnable(code)
      toast.success("两步验证已开启")
      setSetup(null)
      setCode("")
      if (res.recovery_codes) setRecoveryCodes(res.recovery_codes)
      totp.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "验证失败")
    }
  }

  const regenerateRecovery = async () => {
    try {
      const res = await authApi.totpRecoveryCodes(disablePwd, disableCode)
      setRecoveryCodes(res.recovery_codes)
      toast.success("恢复码已重新生成")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "生成失败")
    }
  }

  const revokeSession = async (id: string) => {
    try {
      await authApi.revokeSession(id)
      toast.success("会话已撤销")
      sessions.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "撤销失败")
    }
  }

  const disable = async () => {
    try {
      await authApi.totpDisable(disablePwd, disableCode)
      toast.success("两步验证已关闭")
      setDisablePwd("")
      setDisableCode("")
      setRecoveryCodes(null)
      totp.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "关闭失败")
    }
  }

  return (
    <div className="flex flex-col">
      <PageHeader eyebrow="账号" title="账户" subtitle="查看账号信息、修改密码与两步验证。" />

      <div className="panel relative mb-3 overflow-hidden rounded-2xl p-4">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(620px_220px_at_0%_0%,color-mix(in_oklch,var(--brand)_14%,transparent),transparent_70%)]"
        />
        <div className="relative flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[var(--brand-soft)] font-display text-lg font-semibold text-[var(--brand)] ring-1 ring-[var(--brand)]/15">
              {user?.username?.slice(0, 2).toUpperCase()}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate font-display text-[19px] font-semibold tracking-[-0.02em]">{user?.username}</p>
                <Badge variant={isAdmin ? "default" : "secondary"} className="text-[10px]">
                  {isAdmin ? "管理员" : "普通用户"}
                </Badge>
              </div>
              <p className="mt-1 text-[11.5px] text-[var(--ink-3)]">当前已登录，可在这里管理安全与外观偏好。</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {oidcEnabled ? (
              <Button
                variant="outline"
                className="h-9 rounded-[10px]"
                onClick={() => {
                  void logout().then(() => {
                    window.location.href = "/api/auth/oidc/logout"
                  })
                }}
              >
                <KeyRoundIcon className="size-4" />
                单点退出
              </Button>
            ) : null}
            <Button variant="outline" className="h-9 rounded-[10px]" onClick={() => void logout()}>
              <LogOutIcon className="size-4" />
              退出登录
            </Button>
          </div>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-5">
        <Panel className="md:col-span-3" title="修改密码" icon={<KeyRoundIcon className="size-3.5" />}>
          <form onSubmit={changePassword} className="flex flex-col gap-3">
            <p className="text-[11.5px] text-[var(--ink-3)]">新密码至少 8 位；修改后当前会话保持登录。</p>
            <FormInput
              label="当前密码"
              value={oldPwd}
              onChange={setOldPwd}
              type="password"
              autoComplete="current-password"
              required
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <FormInput
                label="新密码"
                value={newPwd}
                onChange={setNewPwd}
                type="password"
                autoComplete="new-password"
                required
              />
              <FormInput
                label="确认新密码"
                value={confirmPwd}
                onChange={setConfirmPwd}
                type="password"
                autoComplete="new-password"
                required
              />
            </div>
            <Button type="submit" className="h-9 self-start rounded-[10px]" disabled={saving || !oldPwd || !newPwd}>
              <KeyRoundIcon className="size-4" />
              {saving ? "提交中…" : "修改密码"}
            </Button>
          </form>
        </Panel>

        <Panel className="md:col-span-2" title="外观" icon={<MonitorIcon className="size-3.5" />}>
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { key: "light", label: "浅色", icon: SunIcon },
                  { key: "dark", label: "深色", icon: MoonIcon },
                ] as const
              ).map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTheme(key)}
                  className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-3 py-3 text-[12px] outline-none transition-colors ${
                    theme === key
                      ? "border-[var(--brand)]/30 bg-[var(--brand-soft)] text-[var(--ink)]"
                      : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-3)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]"
                  }`}
                >
                  <Icon className={`size-4 ${theme === key ? "text-[var(--brand)]" : ""}`} />
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[10.5px] leading-relaxed text-[var(--ink-3)]">
              深色模式会启用动态波浪点阵背景；浅色模式使用冷调雾面玻璃背景。
            </p>
          </div>
        </Panel>

        <Panel
          className="md:col-span-5"
          title="两步验证（TOTP）"
          icon={<ShieldCheckIcon className="size-3.5" />}
          extra={<StatusChip tone={totp.data?.enabled ? "success" : "default"}>{totp.data?.enabled ? "已开启" : "未开启"}</StatusChip>}
        >
          <div className="flex flex-col gap-3">
            <p className="text-[11.5px] text-[var(--ink-3)]">登录时额外要求输入验证器生成的 6 位动态码，支持一次性恢复码登录。</p>
            {totp.data?.enabled ? (
              <div className="flex flex-col gap-3">
                <div className="grid gap-3 sm:grid-cols-2 lg:max-w-xl">
                  <FormInput
                    label="当前密码"
                    value={disablePwd}
                    onChange={setDisablePwd}
                    type="password"
                    placeholder="用于确认身份"
                  />
                  <FormInput
                    label="动态码"
                    value={disableCode}
                    onChange={setDisableCode}
                    placeholder="6 位数字"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    className="h-9 rounded-[10px]"
                    disabled={!disablePwd || disableCode.length < 6}
                    onClick={() => void regenerateRecovery()}
                  >
                    重新生成恢复码
                  </Button>
                  <Button
                    variant="outline"
                    className="h-9 rounded-[10px] text-[var(--rose)] hover:text-[var(--rose)]"
                    disabled={!disablePwd || disableCode.length < 6}
                    onClick={() => void disable()}
                  >
                    关闭两步验证
                  </Button>
                </div>
                {recoveryCodes ? (
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4">
                    <p className="text-[12px] font-medium">恢复码（仅显示一次，请妥善保存）</p>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {recoveryCodes.map((c) => (
                        <code
                          key={c}
                          className="rounded-md border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-center font-mono text-[11px]"
                        >
                          {c}
                        </code>
                      ))}
                    </div>
                    <div className="mt-3">
                      <CopyButton value={recoveryCodes.join("\n")} variant="outline" size="sm" label="复制全部恢复码" />
                    </div>
                  </div>
                ) : null}
              </div>
            ) : setup ? (
              <div className="flex flex-col gap-3 lg:max-w-2xl">
                <div className="flex flex-col gap-1">
                  <span className="text-[10.5px] text-[var(--ink-3)]">密钥</span>
                  <div className="flex items-center gap-2">
                    <Input readOnly value={setup.secret} className="h-9 rounded-[10px] font-mono text-[11px]" />
                    <CopyButton value={setup.secret} variant="outline" size="icon-sm" />
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-[10.5px] text-[var(--ink-3)]">otpauth 链接</span>
                  <div className="flex items-center gap-2">
                    <Input readOnly value={setup.otpauth_url} className="h-9 rounded-[10px] font-mono text-[10px]" />
                    <CopyButton value={setup.otpauth_url} variant="outline" size="icon-sm" />
                  </div>
                </div>
                <div className="flex flex-col items-start gap-3">
                  <span className="text-[12px] font-medium">输入验证器显示的 6 位动态码</span>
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
              <Button className="h-9 self-start rounded-[10px]" onClick={() => void startSetup()}>
                <ShieldCheckIcon className="size-4" />
                开启两步验证
              </Button>
            )}
          </div>
        </Panel>

        <Panel
          className="md:col-span-5"
          title="登录会话"
          icon={<UserCircleIcon className="size-3.5" />}
          extra={
            <Button variant="outline" size="sm" className="h-8 rounded-[10px]" onClick={sessions.reload}>
              刷新
            </Button>
          }
        >
          <div className="flex flex-col gap-2">
            {sessions.initialLoading ? (
              <p className="text-[12px] text-[var(--ink-3)]">加载中…</p>
            ) : sessions.error ? (
              <Notice tone="danger">{sessions.error.message}</Notice>
            ) : (sessions.data?.items.length ?? 0) === 0 ? (
              <p className="text-[12px] text-[var(--ink-3)]">没有有效会话</p>
            ) : (
              <>
                {sessions.data?.items.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] p-3 text-[12px]">
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 truncate">
                        {s.ip || "未知 IP"}
                        {s.current ? (
                          <Badge variant="secondary" className="text-[10px]">
                            当前
                          </Badge>
                        ) : null}
                      </p>
                      <p className="truncate text-[10.5px] text-[var(--ink-3)]">
                        {s.user_agent || "未知客户端"} · 到期 {formatDateTime(s.expires_at)}
                      </p>
                    </div>
                    <Button size="xs" variant="ghost" onClick={() => void revokeSession(s.id)}>
                      撤销
                    </Button>
                  </div>
                ))}
                <PaginationBar
                  page={sessionPage}
                  pageSize={SESSION_PAGE_SIZE}
                  total={sessions.data?.total ?? 0}
                  onPageChange={setSessionPage}
                  className="mt-2"
                />
              </>
            )}
          </div>
        </Panel>
      </div>
    </div>
  )
}
