import * as React from "react"
import { toast } from "sonner"
import { ArrowUpRightIcon, BoxesIcon, DownloadIcon, EllipsisIcon, LayoutGridIcon, ListIcon, LockIcon, PlusIcon, RefreshCwIcon, SearchIcon, Settings2Icon, Trash2Icon } from "lucide-react"
import { ConfirmDialog } from "@/components/common/confirm"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingCards, LoadingRows } from "@/components/common/states"
import { Stagger, StaggerItem, motion } from "@/components/motion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAsync, useDebounced } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { buckets as bucketApi, type Bucket } from "@/lib/api"
import { formatBytes, formatDate, formatNumber } from "@/lib/format"
import { useRouter } from "@/lib/router"
import { cn } from "@/lib/utils"

const NAME_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/

export function BucketsPage() {
  const { navigate } = useRouter()
  const { data, error, initialLoading, reload } = useAsync(() => bucketApi.list(), [])
  const [query, setQuery] = React.useState("")
  const debounced = useDebounced(query, 200)
  const [view, setView] = React.useState<"grid" | "list">("grid")
  const [createOpen, setCreateOpen] = React.useState(false)
  const [target, setTarget] = React.useState<Bucket | null>(null)
  const [deleting, setDeleting] = React.useState(false)
  const targetShown = useLastNonNull(target)

  const list = React.useMemo(() => {
    const all = data ?? []
    const q = debounced.trim().toLowerCase()
    return q ? all.filter((b) => b.name.toLowerCase().includes(q) || (b.owner ?? "").toLowerCase().includes(q)) : all
  }, [data, debounced])

  const handleDelete = async () => {
    if (!target) return
    setDeleting(true)
    try {
      await bucketApi.remove(target.name)
      toast.success(`已删除存储桶 ${target.name}`)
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
        eyebrow="存储"
        title="存储桶"
        description={data ? `共 ${data.length} 个存储桶` : undefined}
        icon={<BoxesIcon className="size-5" />}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <PlusIcon className="size-3.5" />
              新建存储桶
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="w-full sm:w-72">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            placeholder="按名称或所有者筛选…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </InputGroup>

        <div className="ml-auto">
          <ToggleGroup
            value={[view]}
            onValueChange={(v) => v.length > 0 && setView(v[0] as "grid" | "list")}
            variant="outline"
            size="sm"
          >
            <ToggleGroupItem value="grid" aria-label="网格视图">
              <LayoutGridIcon className="size-4" />
            </ToggleGroupItem>
            <ToggleGroupItem value="list" aria-label="列表视图">
              <ListIcon className="size-4" />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {error ? (
        <ErrorBlock error={error} onRetry={reload} />
      ) : initialLoading ? (
        view === "grid" ? (
          <LoadingCards count={6} />
        ) : (
          <LoadingRows rows={6} />
        )
      ) : list.length === 0 ? (
        <EmptyBlock
          icon={<BoxesIcon />}
          title={query ? "没有匹配的存储桶" : "还没有存储桶"}
          action={
            query ? (
              <Button variant="outline" onClick={() => setQuery("")}>
                清除筛选
              </Button>
            ) : (
              <Button onClick={() => setCreateOpen(true)}>
                <PlusIcon className="size-4" />
                新建存储桶
              </Button>
            )
          }
        />
      ) : view === "grid" ? (
        <Stagger className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" stagger={0.05}>
          {list.map((bucket) => (
            <StaggerItem key={bucket.name}>
              <BucketCard bucket={bucket} onOpen={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}`)} onDelete={() => setTarget(bucket)} />
            </StaggerItem>
          ))}
        </Stagger>
      ) : (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>名称</TableHead>
                <TableHead className="text-right">对象</TableHead>
                <TableHead className="text-right">用量</TableHead>
                <TableHead className="hidden md:table-cell">所有者</TableHead>
                <TableHead className="hidden lg:table-cell">创建时间</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((bucket, i) => (
                <motion.tr
                  key={bucket.name}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, delay: Math.min(i * 0.03, 0.3), ease: [0.16, 1, 0.3, 1] }}
                  onClick={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}`)}
                  className="group cursor-pointer border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50"
                >
                  <TableCell className="font-medium">
                    <div className="flex items-center gap-2.5">
                      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">
                        <BoxesIcon className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate">{bucket.name}</p>
                        <div className="mt-0.5 flex flex-wrap gap-1 md:hidden">
                          {bucket.versioning === "enabled" ? <Badge variant="secondary">版本</Badge> : null}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(bucket.object_count)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatBytes(bucket.total_bytes)}</TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{bucket.owner || "—"}</TableCell>
                  <TableCell className="hidden text-muted-foreground lg:table-cell">{formatDate(bucket.created_at)}</TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <BucketActions
                      bucket={bucket}
                      onOpen={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}`)}
                      onSettings={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}/settings`)}
                      onDelete={() => setTarget(bucket)}
                    />
                  </TableCell>
                </motion.tr>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <CreateBucketDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={reload} />

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`删除存储桶 ${targetShown?.name ?? ""}？`}
        confirmText="删除"
        destructive
        loading={deleting}
        icon={<Trash2Icon />}
        onConfirm={handleDelete}
      />
    </div>
  )
}

function BucketCard({ bucket, onOpen, onDelete }: { bucket: Bucket; onOpen: () => void; onDelete: () => void }) {
  const { navigate } = useRouter()
  const quotaPct =
    bucket.quota_bytes && bucket.quota_bytes > 0 ? Math.min(100, (bucket.total_bytes / bucket.quota_bytes) * 100) : null
  const hasBadges =
    bucket.versioning === "enabled" ||
    bucket.versioning === "suspended" ||
    !!bucket.encryption ||
    !!bucket.quota_bytes

  return (
    <Card className="group relative h-full gap-0 p-0 transition-all duration-300 hover:-translate-y-0.5 hover:border-border hover:shadow-float">
      <div className="flex items-start gap-3 p-5 pb-4">
        <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-brand-soft to-brand-soft/40 text-brand ring-1 ring-brand/10 transition-transform duration-300 group-hover:scale-105">
          <BoxesIcon className="size-5" />
        </span>
        <button
          type="button"
          onClick={onOpen}
          className="min-w-0 flex-1 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="flex items-center gap-1.5">
            <span className="truncate font-heading text-[15px] font-semibold tracking-tight">{bucket.name}</span>
            <ArrowUpRightIcon className="size-3.5 shrink-0 opacity-0 transition-all duration-300 group-hover:translate-x-0.5 group-hover:opacity-60" />
          </span>
          <span className="mt-1 block truncate text-xs text-muted-foreground">
            {bucket.owner ? `所有者 ${bucket.owner}` : "—"} · {formatDate(bucket.created_at)}
          </span>
        </button>
        <BucketActions
          bucket={bucket}
          onOpen={onOpen}
          onSettings={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}/settings`)}
          onDelete={onDelete}
        />
      </div>

      <div className="mx-5 grid grid-cols-2 divide-x divide-border/60 rounded-xl bg-muted/45 py-3">
        <div className="px-4">
          <p className="text-[11px] font-medium tracking-wide text-muted-foreground">对象</p>
          <p className="num mt-1 font-heading text-lg leading-none font-semibold">
            {formatNumber(bucket.object_count)}
          </p>
        </div>
        <div className="px-4">
          <p className="text-[11px] font-medium tracking-wide text-muted-foreground">用量</p>
          <p className="num mt-1 font-heading text-lg leading-none font-semibold">
            {formatBytes(bucket.total_bytes)}
          </p>
        </div>
      </div>

      {hasBadges ? (
        <div className="flex flex-wrap items-center gap-1.5 px-5 pt-4 pb-5">
          {bucket.versioning === "enabled" ? <Badge variant="secondary">版本控制</Badge> : null}
          {bucket.versioning === "suspended" ? <Badge variant="outline">版本已暂停</Badge> : null}
          {bucket.encryption ? (
            <Badge variant="secondary" className="gap-1">
              <LockIcon className="size-3" />
              加密
            </Badge>
          ) : null}
          {bucket.quota_bytes ? (
            <Badge variant="outline" className="num">
              配额 {formatBytes(bucket.quota_bytes)}
              {quotaPct != null ? ` · ${quotaPct.toFixed(0)}%` : ""}
            </Badge>
          ) : null}
        </div>
      ) : (
        <div className="pb-2" />
      )}
    </Card>
  )
}

function BucketActions({
  bucket,
  onOpen,
  onSettings,
  onDelete,
}: {
  bucket: Bucket
  onOpen: () => void
  onSettings: () => void
  onDelete: () => void
}) {
  const [backingUp, setBackingUp] = React.useState(false)

  const backup = async () => {
    setBackingUp(true)
    const toastId = toast.loading("正在打包整桶备份…")
    try {
      await bucketApi.backup(bucket.name)
      toast.success("备份已开始下载", { id: toastId })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "备份失败", { id: toastId })
    } finally {
      setBackingUp(false)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={`${bucket.name} 的操作`} className="shrink-0" />
        }
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={onOpen}>
          <ArrowUpRightIcon />
          打开
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onSettings}>
          <Settings2Icon />
          桶设置
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void backup()} disabled={backingUp}>
          <DownloadIcon />
          整桶备份
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          <Trash2Icon />
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function CreateBucketDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onCreated: () => void
}) {
  const [name, setName] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (open) {
      setName("")
      setError(null)
    }
  }, [open])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!NAME_RE.test(trimmed)) {
      setError("名称需为 3–63 位小写字母、数字、点或连字符，且以字母或数字开头和结尾")
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await bucketApi.create(trimmed)
      toast.success(`已创建存储桶 ${trimmed}`)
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
            <DialogTitle>新建存储桶</DialogTitle>
          </DialogHeader>

          <Field data-invalid={!!error}>
            <FieldLabel htmlFor="bucket-name">桶名称</FieldLabel>
            <Input
              id="bucket-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="my-bucket"
              autoFocus
              aria-invalid={!!error}
              className={cn("font-mono")}
            />
            {error ? <FieldDescription className="text-destructive">{error}</FieldDescription> : null}
          </Field>

          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>取消</DialogClose>
            <Button type="submit" disabled={submitting}>
              {submitting ? "创建中…" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
