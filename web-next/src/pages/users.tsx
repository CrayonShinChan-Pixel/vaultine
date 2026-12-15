import * as React from "react"
import { toast } from "sonner"
import { CheckIcon, EllipsisIcon, KeyRoundIcon, PlusIcon, RefreshCwIcon, ShieldIcon, Trash2Icon, UserPlusIcon, UsersIcon } from "lucide-react"
import { ConfirmDialog } from "@/components/common/confirm"
import { CopyButton } from "@/components/common/copy-button"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { useAuth } from "@/context/auth"
import { useAsync } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { users as usersApi, type ManagedUser, type Role } from "@/lib/api"
import { formatDate } from "@/lib/format"

const ROLE_ITEMS = [
  { label: "管理员", value: "admin" },
  { label: "普通用户", value: "user" },
]

export function UsersPage() {
  const { user: me, isAdmin } = useAuth()
  const { data, error, initialLoading, reload } = useAsync(() => usersApi.list(), [], { enabled: isAdmin })
  const [createOpen, setCreateOpen] = React.useState(false)
  const [target, setTarget] = React.useState<ManagedUser | null>(null)
  const [policyTarget, setPolicyTarget] = React.useState<ManagedUser | null>(null)
  const [resetResult, setResetResult] = React.useState<{ user: ManagedUser; password: string } | null>(null)
  const [deleting, setDeleting] = React.useState(false)
  const resetShown = useLastNonNull(resetResult)
  const targetShown = useLastNonNull(target)

  if (!isAdmin) {
    return <EmptyBlock icon={<ShieldIcon />} title="需要管理员权限" />
  }

  const patch = async (u: ManagedUser, body: { role?: Role; disabled?: boolean }) => {
    try {
      await usersApi.patch(u.id, body)
      toast.success("已更新")
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "更新失败")
    }
  }

  const resetPassword = async (u: ManagedUser) => {
    try {
      const res = await usersApi.resetPassword(u.id)
      setResetResult({ user: u, password: res.password })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "重置失败")
    }
  }

  const remove = async () => {
    if (!target) return
    setDeleting(true)
    try {
      await usersApi.remove(target.id)
      toast.success("用户已删除")
      setTarget(null)
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败")
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="访问控制"
        title="用户"
        description="管理可登录控制台与访问 API 的账号"
        icon={<UsersIcon className="size-5" />}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <UserPlusIcon className="size-3.5" />
              新建用户
            </Button>
          </>
        }
      />

      {error ? (
        <ErrorBlock error={error} onRetry={reload} />
      ) : initialLoading ? (
        <LoadingRows rows={4} />
      ) : (data?.length ?? 0) === 0 ? (
        <EmptyBlock icon={<UsersIcon />} title="还没有用户" />
      ) : (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>用户</TableHead>
                <TableHead className="hidden sm:table-cell">角色</TableHead>
                <TableHead className="hidden md:table-cell">存储桶</TableHead>
                <TableHead className="hidden lg:table-cell">创建时间</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.map((u, i) => (
                <motion.tr
                  key={u.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, delay: Math.min(i * 0.04, 0.3), ease: [0.16, 1, 0.3, 1] }}
                  className="border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50"
                >
                  <TableCell className="max-w-[1px]">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Avatar size="sm" className="shrink-0">
                        <AvatarFallback className="bg-brand-soft text-[11px] font-medium text-brand">
                          {u.username.slice(0, 2).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="truncate font-medium">{u.username}</p>
                        {u.id === me?.id ? <p className="text-[11px] text-muted-foreground">当前登录</p> : null}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Select
                      items={ROLE_ITEMS}
                      value={u.role}
                      onValueChange={(v) => void patch(u, { role: v as Role })}
                      disabled={u.id === me?.id}
                    >
                      <SelectTrigger size="sm" className="w-28">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="admin">管理员</SelectItem>
                        <SelectItem value="user">普通用户</SelectItem>
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell className="hidden tabular-nums md:table-cell">{u.bucket_count}</TableCell>
                  <TableCell className="hidden text-muted-foreground lg:table-cell">{formatDate(u.created_at)}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={!u.disabled}
                        disabled={u.id === me?.id}
                        onCheckedChange={(v) => void patch(u, { disabled: !v })}
                        aria-label="启用账号"
                      />
                      <span className="hidden text-xs text-muted-foreground sm:inline">
                        {u.disabled ? "已停用" : "正常"}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="用户操作" />}>
                        <EllipsisIcon className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44">
                        <DropdownMenuItem onClick={() => void resetPassword(u)}>
                          <KeyRoundIcon />
                          重置密码
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setPolicyTarget(u)}>
                          <ShieldIcon />
                          IAM 策略
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={u.id === me?.id}
                          onClick={() => setTarget(u)}
                        >
                          <Trash2Icon />
                          删除
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </motion.tr>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <CreateUserDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={reload} />

      <PolicyDialog user={policyTarget} onClose={() => setPolicyTarget(null)} onSaved={reload} />

      <Dialog open={!!resetResult} onOpenChange={(o) => !o && setResetResult(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>密码已重置</DialogTitle>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input readOnly value={resetShown?.password ?? ""} className="font-mono text-sm" />
            <CopyButton value={resetShown?.password ?? ""} variant="outline" size="icon-sm" />
          </div>
          <DialogFooter>
            <Button onClick={() => setResetResult(null)}>
              <CheckIcon className="size-4" />
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`删除用户 ${targetShown?.username ?? ""}？`}
       
        confirmText="删除"
        destructive
        loading={deleting}
        icon={<Trash2Icon />}
        onConfirm={remove}
      />
    </div>
  )
}

function CreateUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onCreated: () => void
}) {
  const [username, setUsername] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [role, setRole] = React.useState<Role>("user")
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (open) {
      setUsername("")
      setPassword("")
      setRole("user")
      setError(null)
    }
  }, [open])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(username.trim())) {
      setError("用户名只能包含字母、数字、下划线、连字符和点，最长 64 位")
      return
    }
    if (password.length < 8) {
      setError("密码至少 8 位")
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await usersApi.create({ username: username.trim(), password, role })
      toast.success("用户已创建")
      onOpenChange(false)
      onCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>新建用户</DialogTitle>
          </DialogHeader>

          <FieldGroup className="gap-4">
            <Field data-invalid={!!error}>
              <FieldLabel htmlFor="new-username">用户名</FieldLabel>
              <Input
                id="new-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="alice"
                autoFocus
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-password">初始密码</FieldLabel>
              <Input
                id="new-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 8 位"
              />
            </Field>
            <Field>
              <FieldLabel>角色</FieldLabel>
              <Select items={ROLE_ITEMS} value={role} onValueChange={(v) => setRole(v as Role)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="user">普通用户</SelectItem>
                  <SelectItem value="admin">管理员</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              <PlusIcon className="size-4" />
              {submitting ? "创建中…" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function PolicyDialog({
  user,
  onClose,
  onSaved,
}: {
  user: ManagedUser | null
  onClose: () => void
  onSaved: () => void
}) {
  const [text, setText] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const shown = useLastNonNull(user)

  React.useEffect(() => {
    if (!user) return
    const p = user.policy
    setText(p ? (typeof p === "string" ? p : JSON.stringify(p, null, 2)) : "")
    setError(null)
  }, [user])

  const save = async () => {
    if (!user) return
    let parsed: unknown = null
    if (text.trim()) {
      try {
        parsed = JSON.parse(text)
      } catch {
        setError("JSON 格式不正确")
        return
      }
    }
    setSaving(true)
    try {
      await usersApi.setPolicy(user.id, parsed)
      toast.success("IAM 策略已保存")
      onClose()
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>IAM 策略 · {shown?.username}</DialogTitle>
        </DialogHeader>

        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={`{\n  "Version": "2012-10-17",\n  "Statement": [\n    {\n      "Effect": "Allow",\n      "Action": ["s3:GetObject", "s3:ListBucket"],\n      "Resource": ["arn:aws:s3:::my-bucket", "arn:aws:s3:::my-bucket/*"]\n    }\n  ]\n}`}
          className="h-72 resize-none font-mono text-xs leading-relaxed"
          spellCheck={false}
        />
        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? "保存中…" : "保存策略"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
