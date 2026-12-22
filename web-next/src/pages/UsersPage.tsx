import * as React from "react"
import { CheckIcon, EllipsisIcon, KeyRoundIcon, PlusIcon, RefreshCwIcon, ShieldIcon, Trash2Icon, UserPlusIcon, UsersIcon } from "lucide-react"
import { toast } from "sonner"

import {
  ConfirmDialog,
  CopyButton,
  EmptyState,
  ErrorState,
  FormInput,
  FormSelect,
  LoadingRows,
  Notice,
  PageHeader,
  PaginationBar,
} from "@/components/design"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { useAsync, useClampPage } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { useAuth } from "@/lib/auth"
import { users as usersApi, type ManagedUser, type Role } from "@/lib/api"
import { formatDate } from "@/lib/format"

const ROLE_OPTIONS = [
  { label: "管理员", value: "admin" },
  { label: "普通用户", value: "user" },
]

const PAGE_SIZE = 20

export function UsersPage() {
  const { user: me, isAdmin } = useAuth()
  const [page, setPage] = React.useState(0)
  const { data, error, initialLoading, reload } = useAsync(
    () => usersApi.list(PAGE_SIZE, page * PAGE_SIZE),
    [page],
    { enabled: isAdmin },
  )
  const [createOpen, setCreateOpen] = React.useState(false)
  const [target, setTarget] = React.useState<ManagedUser | null>(null)
  const [policyTarget, setPolicyTarget] = React.useState<ManagedUser | null>(null)
  const [resetResult, setResetResult] = React.useState<{ user: ManagedUser; password: string } | null>(null)
  const [deleting, setDeleting] = React.useState(false)
  const resetShown = useLastNonNull(resetResult)
  const targetShown = useLastNonNull(target)
  useClampPage(page, PAGE_SIZE, data?.total, setPage)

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
    <div className="flex flex-col">
      <PageHeader
        eyebrow="访问控制"
        title="用户"
        subtitle="管理可登录控制台与访问 API 的账号，支持角色、禁用与 IAM 策略。"
        actions={
          <>
            <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
            <Button size="sm" className="h-9 rounded-[10px]" onClick={() => setCreateOpen(true)}>
              <UserPlusIcon className="size-3.5" />
              新建用户
            </Button>
          </>
        }
      />

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : initialLoading ? (
        <LoadingRows rows={4} />
      ) : (data?.items.length ?? 0) === 0 ? (
        <EmptyState icon={<UsersIcon />} title="还没有用户" />
      ) : (
        <>
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
          <Table>
            <TableHeader>
              <TableRow className="border-[var(--line)] hover:bg-transparent">
                <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">用户</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] sm:table-cell">角色</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] md:table-cell">存储桶</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] lg:table-cell">创建时间</TableHead>
                <TableHead className="h-8 text-[11px] text-[var(--ink-3)]">状态</TableHead>
                <TableHead className="h-8 w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.items.map((u) => (
                <TableRow key={u.id} className="border-[var(--line)] hover:bg-[var(--surface-2)]">
                  <TableCell className="max-w-[1px] pl-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Avatar className="size-7 shrink-0">
                        <AvatarFallback className="bg-[var(--brand-soft)] text-[10px] font-medium text-[var(--brand)]">
                          {u.username.slice(0, 2).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="truncate text-[12.5px] font-medium">{u.username}</p>
                        {u.id === me?.id ? <p className="text-[10px] text-[var(--ink-3)]">当前登录</p> : null}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <FormSelect
                      className="w-28"
                      value={u.role}
                      onChange={(v) => void patch(u, { role: v as Role })}
                      options={ROLE_OPTIONS}
                      disabled={u.id === me?.id}
                    />
                  </TableCell>
                  <TableCell className="font-num hidden text-[12px] md:table-cell">{u.bucket_count}</TableCell>
                  <TableCell className="hidden text-[11px] text-[var(--ink-3)] lg:table-cell">{formatDate(u.created_at)}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={!u.disabled}
                        disabled={u.id === me?.id}
                        onCheckedChange={(v) => void patch(u, { disabled: !v })}
                        aria-label="启用账号"
                      />
                      <span className="hidden text-[10.5px] text-[var(--ink-3)] sm:inline">
                        {u.disabled ? "已停用" : "正常"}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={<Button variant="ghost" size="icon-sm" aria-label="用户操作" className="rounded-lg text-[var(--ink-3)]" />}
                      >
                        <EllipsisIcon className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44 rounded-xl">
                        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => void resetPassword(u)}>
                          <KeyRoundIcon className="size-3.5" />
                          重置密码
                        </DropdownMenuItem>
                        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => setPolicyTarget(u)}>
                          <ShieldIcon className="size-3.5" />
                          IAM 策略
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          className="gap-2 rounded-lg text-[12px]"
                          disabled={u.id === me?.id}
                          onClick={() => setTarget(u)}
                        >
                          <Trash2Icon className="size-3.5" />
                          删除
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <PaginationBar page={page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPageChange={setPage} />
        </>
      )}

      <CreateUserDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={reload} />
      <PolicyDialog user={policyTarget} onClose={() => setPolicyTarget(null)} onSaved={reload} />

      <Dialog open={!!resetResult} onOpenChange={(o) => !o && setResetResult(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>密码已重置</DialogTitle>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input readOnly value={resetShown?.password ?? ""} className="h-9 rounded-[10px] font-mono text-[12px]" />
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
        description="删除后该用户无法登录，其创建的访问密钥也会失效。"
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
        <form onSubmit={submit} className="flex flex-col gap-3">
          <DialogHeader>
            <DialogTitle>新建用户</DialogTitle>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            <FormInput label="用户名" value={username} onChange={setUsername} placeholder="alice" required />
            <FormInput
              label="初始密码"
              value={password}
              onChange={setPassword}
              type="password"
              placeholder="至少 8 位"
              required
            />
            <FormSelect label="角色" value={role} onChange={(v) => setRole(v as Role)} options={ROLE_OPTIONS} />
          </div>

          {error ? <Notice tone="danger">{error}</Notice> : null}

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
          className="h-72 resize-none rounded-xl font-mono text-[11px] leading-relaxed"
          spellCheck={false}
        />
        {error ? <p className="text-[11.5px] text-[var(--rose)]">{error}</p> : null}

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
