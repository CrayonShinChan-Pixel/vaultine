import * as React from "react"
import { toast } from "sonner"
import { CheckIcon, EllipsisIcon, KeyRoundIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { ConfirmDialog } from "@/components/common/confirm"
import { CopyButton } from "@/components/common/copy-button"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { accessKeys, buckets as bucketApi, type KeyPermission, type CreatedAccessKey, type AccessKey } from "@/lib/api"
import { formatDateTime, formatRelative } from "@/lib/format"

const PERMISSIONS: { value: KeyPermission; label: string; desc: string }[] = [
  { value: "full", label: "完全控制", desc: "所有桶的读写与删除（忽略桶范围）" },
  { value: "readwrite", label: "读写", desc: "可在指定桶内读写" },
  { value: "readonly", label: "只读", desc: "只能读取指定桶" },
]

export function KeysPage() {
  const { data, error, initialLoading, reload } = useAsync(() => accessKeys.list(), [])
  const [createOpen, setCreateOpen] = React.useState(false)
  const [created, setCreated] = React.useState<CreatedAccessKey | null>(null)
  const [target, setTarget] = React.useState<AccessKey | null>(null)
  const [deleting, setDeleting] = React.useState(false)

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
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="访问控制"
        title="访问密钥"
        description="用于 S3 客户端访问的访问密钥对"
        icon={<KeyRoundIcon className="size-5" />}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <PlusIcon className="size-3.5" />
              创建密钥
            </Button>
          </>
        }
      />

      {error ? (
        <ErrorBlock error={error} onRetry={reload} />
      ) : initialLoading ? (
        <LoadingRows rows={4} />
      ) : (data?.length ?? 0) === 0 ? (
        <EmptyBlock
          icon={<KeyRoundIcon />}
          title="还没有访问密钥"
         
          action={
            <Button onClick={() => setCreateOpen(true)}>
              <PlusIcon className="size-4" />
              创建密钥
            </Button>
          }
        />
      ) : (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>描述</TableHead>
                <TableHead className="hidden sm:table-cell">Access Key</TableHead>
                <TableHead className="hidden md:table-cell">权限</TableHead>
                <TableHead className="hidden lg:table-cell">桶范围</TableHead>
                <TableHead className="hidden xl:table-cell">最近使用</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.map((key, i) => (
                <motion.tr
                  key={key.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, delay: Math.min(i * 0.04, 0.3), ease: [0.16, 1, 0.3, 1] }}
                  className="border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50"
                >
                  <TableCell className="max-w-[1px]">
                    <p className="truncate font-medium">{key.description || "未命名密钥"}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {key.owner ? `${key.owner} · ` : ""}创建于 {formatDateTime(key.created_at)}
                    </p>
                    <div className="mt-1 flex min-w-0 items-center gap-1 sm:hidden">
                      <code className="truncate font-mono text-[11px] text-muted-foreground">{key.access_key}</code>
                      <CopyButton value={key.access_key} size="icon-xs" className="shrink-0" />
                    </div>
                  </TableCell>
                  <TableCell className="hidden max-w-[1px] sm:table-cell">
                    <div className="flex min-w-0 items-center gap-1">
                      <code className="truncate font-mono text-xs">{key.access_key}</code>
                      <CopyButton value={key.access_key} size="icon-xs" className="shrink-0" />
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <Badge variant={key.permission === "full" ? "default" : "secondary"}>
                      {PERMISSIONS.find((p) => p.value === (key.permission ?? "full"))?.label ?? key.permission}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    {key.buckets && key.buckets.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {key.buckets.slice(0, 3).map((b) => (
                          <Badge key={b} variant="outline" className="font-mono text-[10px]">
                            {b}
                          </Badge>
                        ))}
                        {key.buckets.length > 3 ? (
                          <Badge variant="outline" className="text-[10px]">
                            +{key.buckets.length - 3}
                          </Badge>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-sm text-muted-foreground">全部</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground xl:table-cell">
                    {key.last_used_at ? formatRelative(key.last_used_at) : "从未使用"}
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={<Button variant="ghost" size="icon-sm" aria-label="密钥操作" />}
                      >
                        <EllipsisIcon className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-36">
                        <DropdownMenuItem variant="destructive" onClick={() => setTarget(key)}>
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
  const [submitting, setSubmitting] = React.useState(false)

  React.useEffect(() => {
    if (open) {
      setDescription("")
      setPermission("full")
      setSelected(new Set())
    }
  }, [open])

  const scoped = permission !== "full"

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSubmitting(true)
    try {
      const res = await accessKeys.create({
        description: description.trim(),
        permission,
        buckets: scoped ? Array.from(selected) : null,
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
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>创建访问密钥</DialogTitle>
          </DialogHeader>

          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="key-desc">描述</FieldLabel>
              <Input
                id="key-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="例如：备份脚本"
                autoFocus
              />
            </Field>

            <Field>
              <FieldLabel>权限</FieldLabel>
              <Select
                items={PERMISSIONS.map((p) => ({ label: p.label, value: p.value }))}
                value={permission}
                onValueChange={(v) => setPermission(v as KeyPermission)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PERMISSIONS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            {scoped ? (
              <Field>
                <FieldLabel>桶范围</FieldLabel>
                <ScrollArea className="max-h-44 rounded-lg border border-border/70 p-1">
                  {bucketList.initialLoading ? (
                    <p className="p-3 text-sm text-muted-foreground">加载中…</p>
                  ) : (bucketList.data?.length ?? 0) === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">还没有存储桶</p>
                  ) : (
                    bucketList.data?.map((b) => (
                      <label
                        key={b.name}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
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
                        <span className="truncate font-mono text-xs">{b.name}</span>
                      </label>
                    ))
                  )}
                </ScrollArea>
              </Field>
            ) : null}
          </FieldGroup>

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
            <span className="text-xs text-muted-foreground">Access Key</span>
            <div className="flex items-center gap-2">
              <Input readOnly value={shown?.access_key ?? ""} className="font-mono text-xs" />
              <CopyButton value={shown?.access_key ?? ""} variant="outline" size="icon-sm" />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Secret Key</span>
            <div className="flex items-center gap-2">
              <Input readOnly value={shown?.secret_key ?? ""} className="font-mono text-xs" />
              <CopyButton value={shown?.secret_key ?? ""} variant="outline" size="icon-sm" />
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-sm">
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
