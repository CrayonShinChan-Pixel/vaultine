import * as React from "react"
import { CheckIcon, EllipsisIcon, KeyRoundIcon, PlusIcon, RefreshCwIcon, RotateCcwIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import {
  ConfirmDialog,
  CopyButton,
  EmptyState,
  ErrorState,
  FormInput,
  FormSelect,
  LoadingRows,
  PageHeader,
  PaginationBar,
  StatusChip,
} from "@/components/design"
import { DateTimePicker } from "@/components/date-picker"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useClampPage } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { accessKeys, buckets as bucketApi, type AccessKey, type CreatedAccessKey, type KeyPermission } from "@/lib/api"
import { formatDateTime, formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"

const PERMISSIONS: { value: KeyPermission; label: string; desc: string }[] = [
  { value: "full", label: "完全控制", desc: "所有桶的读写与删除（忽略桶范围）" },
  { value: "readwrite", label: "读写", desc: "可在指定桶内读写" },
  { value: "readonly", label: "只读", desc: "只能读取指定桶" },
]

const PAGE_SIZE = 20

export function KeysPage() {
  const [page, setPage] = React.useState(0)
  const { data, error, initialLoading, reload } = useAsync(
    () => accessKeys.list(PAGE_SIZE, page * PAGE_SIZE),
    [page],
  )
  const [createOpen, setCreateOpen] = React.useState(false)
  const [created, setCreated] = React.useState<CreatedAccessKey | null>(null)
  const [target, setTarget] = React.useState<AccessKey | null>(null)
  const [deleting, setDeleting] = React.useState(false)
  const [rotating, setRotating] = React.useState<number | null>(null)
  useClampPage(page, PAGE_SIZE, data?.total, setPage)

  const rotate = async (key: AccessKey) => {
    setRotating(key.id)
    try {
      const res = await accessKeys.rotate(key.id)
      setCreated({ id: key.id, access_key: key.access_key, secret_key: res.secret_key })
      toast.success("Secret Key 已轮换")
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "轮换失败")
    } finally {
      setRotating(null)
    }
  }

  const remove = async () => {
    if (!target) return
    setDeleting(true)
    try {
      await accessKeys.remove(target.id)
      toast.success("密钥已删除")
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
        title="访问密钥"
        subtitle="用于 S3 客户端访问的访问密钥对，支持权限范围、过期时间与 IP 白名单。"
        actions={
          <>
            <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
            <Button size="sm" className="h-9 rounded-[10px]" onClick={() => setCreateOpen(true)}>
              <PlusIcon className="size-3.5" />
              创建密钥
            </Button>
          </>
        }
      />

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : initialLoading ? (
        <LoadingRows rows={4} />
      ) : (data?.items.length ?? 0) === 0 ? (
        <EmptyState
          icon={<KeyRoundIcon />}
          title="还没有访问密钥"
          hint="创建一对 Access Key / Secret Key，供 S3 客户端或脚本使用。"
          action={
            <Button className="h-9 rounded-[10px]" onClick={() => setCreateOpen(true)}>
              <PlusIcon className="size-4" />
              创建密钥
            </Button>
          }
        />
      ) : (
        <>
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
          <Table>
            <TableHeader>
              <TableRow className="border-[var(--line)] hover:bg-transparent">
                <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">描述</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] sm:table-cell">Access Key</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] md:table-cell">权限</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] lg:table-cell">桶范围</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] xl:table-cell">最近使用</TableHead>
                <TableHead className="h-8 w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.items.map((key) => {
                const expired = !!key.expires_at && new Date(key.expires_at).getTime() <= Date.now()
                return (
                  <TableRow key={key.id} className="border-[var(--line)] hover:bg-[var(--surface-2)]">
                    <TableCell className="max-w-[1px] pl-3">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-[12.5px] font-medium">{key.description || "未命名密钥"}</p>
                        {expired ? <StatusChip tone="danger">已过期</StatusChip> : null}
                      </div>
                      <p className="truncate text-[10.5px] text-[var(--ink-3)]">
                        {key.owner ? `${key.owner} · ` : ""}创建于 {formatDateTime(key.created_at)}
                        {key.expires_at ? ` · 到期 ${formatDateTime(key.expires_at)}` : ""}
                        {key.request_count ? ` · 调用 ${key.request_count} 次` : ""}
                      </p>
                      {key.ip_allowlist ? (
                        <p className="truncate font-mono text-[10px] text-[var(--ink-3)]">IP: {key.ip_allowlist}</p>
                      ) : null}
                      <div className="mt-1 flex min-w-0 items-center gap-1 sm:hidden">
                        <code className="truncate font-mono text-[10.5px] text-[var(--ink-3)]">{key.access_key}</code>
                        <CopyButton value={key.access_key} size="icon-xs" className="shrink-0" />
                      </div>
                    </TableCell>
                    <TableCell className="hidden max-w-[1px] sm:table-cell">
                      <div className="flex min-w-0 items-center gap-1">
                        <code className="truncate font-mono text-[11px]">{key.access_key}</code>
                        <CopyButton value={key.access_key} size="icon-xs" className="shrink-0" />
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Badge variant={key.permission === "full" ? "default" : "secondary"} className="text-[10px]">
                        {PERMISSIONS.find((p) => p.value === (key.permission ?? "full"))?.label ?? key.permission}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      {key.buckets && key.buckets.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {key.buckets.slice(0, 3).map((b) => (
                            <Badge key={b} variant="outline" className="font-mono text-[9.5px]">
                              {b}
                            </Badge>
                          ))}
                          {key.buckets.length > 3 ? (
                            <Badge variant="outline" className="text-[9.5px]">
                              +{key.buckets.length - 3}
                            </Badge>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-[11.5px] text-[var(--ink-3)]">全部</span>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-[11.5px] text-[var(--ink-3)] xl:table-cell">
                      {key.last_used_at ? formatRelative(key.last_used_at) : "从未使用"}
                    </TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={<Button variant="ghost" size="icon-sm" aria-label="密钥操作" className="rounded-lg text-[var(--ink-3)]" />}
                        >
                          <EllipsisIcon className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-40 rounded-xl">
                          <DropdownMenuItem
                            className="gap-2 rounded-lg text-[12px]"
                            disabled={rotating === key.id}
                            onClick={() => void rotate(key)}
                          >
                            <RotateCcwIcon className="size-3.5" />
                            轮换 Secret
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            variant="destructive"
                            className="gap-2 rounded-lg text-[12px]"
                            onClick={() => setTarget(key)}
                          >
                            <Trash2Icon className="size-3.5" />
                            删除
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
        <PaginationBar page={page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPageChange={setPage} />
        </>
      )}

      <CreateKeyDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(res) => {
          setCreated(res)
          reload()
        }}
      />
      <SecretDialog created={created} onClose={() => setCreated(null)} />

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title="删除访问密钥？"
        description={target?.description || target?.access_key}
        confirmText="删除"
        destructive
        loading={deleting}
        icon={<Trash2Icon />}
        onConfirm={remove}
      />
    </div>
  )
}

function CreateKeyDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onCreated: (res: CreatedAccessKey) => void
}) {
  const bucketList = useAsync(() => bucketApi.list(), [], { enabled: open })
  const [description, setDescription] = React.useState("")
  const [permission, setPermission] = React.useState<KeyPermission>("full")
  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const [expiresAt, setExpiresAt] = React.useState("")
  const [ipAllowlist, setIpAllowlist] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)

  React.useEffect(() => {
    if (open) {
      setDescription("")
      setPermission("full")
      setSelected(new Set())
      setExpiresAt("")
      setIpAllowlist("")
    }
  }, [open])

  const scoped = permission !== "full"
  const desc = PERMISSIONS.find((p) => p.value === permission)?.desc

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (scoped && selected.size === 0) {
      toast.error("请至少选择一个存储桶")
      return
    }
    setSubmitting(true)
    try {
      const res = await accessKeys.create({
        description: description.trim(),
        permission,
        buckets: scoped ? Array.from(selected) : null,
        ...(expiresAt ? { expires_at: new Date(expiresAt).toISOString() } : {}),
        ...(ipAllowlist.trim() ? { ip_allowlist: ipAllowlist.trim() } : {}),
      })
      onOpenChange(false)
      onCreated(res)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建失败")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <DialogHeader>
            <DialogTitle>创建访问密钥</DialogTitle>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            <FormInput label="描述" value={description} onChange={setDescription} placeholder="例如：备份脚本" required />
            <FormSelect
              label="权限"
              value={permission}
              onChange={(v) => setPermission(v as KeyPermission)}
              options={PERMISSIONS.map((p) => ({ label: p.label, value: p.value }))}
            />
            {desc ? <p className="-mt-2 text-[10.5px] text-[var(--ink-3)]">{desc}</p> : null}
            <DateTimePicker
              label="过期时间（可选）"
              value={expiresAt}
              onChange={setExpiresAt}
              placeholder="不设置过期时间"
            />
            <FormInput
              label="IP 白名单（可选，逗号分隔 IP/CIDR）"
              value={ipAllowlist}
              onChange={setIpAllowlist}
              placeholder="10.0.0.0/8, 192.168.1.20"
              className="font-mono text-xs"
            />

            {scoped ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] font-medium text-[var(--ink-2)]">桶范围</span>
                <ScrollArea className="max-h-44 rounded-xl border border-[var(--line)] p-1">
                  {bucketList.initialLoading ? (
                    <p className="p-3 text-[11.5px] text-[var(--ink-3)]">加载中…</p>
                  ) : (bucketList.data?.length ?? 0) === 0 ? (
                    <p className="p-3 text-[11.5px] text-[var(--ink-3)]">还没有存储桶</p>
                  ) : (
                    bucketList.data?.map((b) => (
                      <label
                        key={b.name}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[12px] transition-colors hover:bg-[var(--surface-2)]",
                        )}
                      >
                        <Checkbox
                          checked={selected.has(b.name)}
                          onCheckedChange={(c) =>
                            setSelected((prev) => {
                              const next = new Set(prev)
                              if (c) next.add(b.name)
                              else next.delete(b.name)
                              return next
                            })
                          }
                        />
                        <span className="truncate font-mono text-[11px]">{b.name}</span>
                      </label>
                    ))
                  )}
                </ScrollArea>
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "创建中…" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function SecretDialog({ created, onClose }: { created: CreatedAccessKey | null; onClose: () => void }) {
  const [acknowledged, setAcknowledged] = React.useState(false)
  const shown = useLastNonNull(created)

  React.useEffect(() => {
    if (created) setAcknowledged(false)
  }, [created])

  return (
    <Dialog open={!!created} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>密钥已创建</DialogTitle>
          <DialogDescription>Secret Key 仅显示这一次，关闭后无法再次查看。</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-[10.5px] text-[var(--ink-3)]">Access Key</span>
            <div className="flex items-center gap-2">
              <Input readOnly value={shown?.access_key ?? ""} className="h-9 rounded-[10px] font-mono text-[11px]" />
              <CopyButton value={shown?.access_key ?? ""} variant="outline" size="icon-sm" />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[10.5px] text-[var(--ink-3)]">Secret Key</span>
            <div className="flex items-center gap-2">
              <Input readOnly value={shown?.secret_key ?? ""} className="h-9 rounded-[10px] font-mono text-[11px]" />
              <CopyButton value={shown?.secret_key ?? ""} variant="outline" size="icon-sm" />
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-[12px]">
            <Checkbox checked={acknowledged} onCheckedChange={(v) => setAcknowledged(!!v)} />
            我已保存 Secret Key
          </label>
        </div>

        <DialogFooter>
          <Button onClick={onClose} disabled={!acknowledged}>
            <CheckIcon className="size-4" />
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
