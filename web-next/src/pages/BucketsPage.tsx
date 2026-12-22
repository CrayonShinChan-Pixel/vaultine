import { motion } from "motion/react"
import {
  ArrowUpRightIcon,
  BoxesIcon,
  DownloadIcon,
  EllipsisIcon,
  LayoutGridIcon,
  ListIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { ConfirmDialog, EmptyState, ErrorState, FormInput, LoadingCards, LoadingRows, PaginationBar, Toolbar } from "@/components/design"
import { Stagger } from "@/components/visuals"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAsync, useClampPage, useDebounced } from "@/hooks/use-async"
import { buckets as bucketApi, type Bucket } from "@/lib/api"
import { formatBytes, formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

const NAME_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
const PAGE_SIZE = 12

export function BucketsPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState("")
  const debounced = useDebounced(query, 200)
  const [page, setPage] = useState(0)
  const { data, error, initialLoading, loading, reload } = useAsync(
    () => bucketApi.page(PAGE_SIZE, page * PAGE_SIZE, debounced),
    [page, debounced],
  )
  const [view, setView] = useState<"grid" | "list">("grid")
  const [createOpen, setCreateOpen] = useState(params.get("new") === "1")
  const [target, setTarget] = useState<Bucket | null>(null)
  const [deleting, setDeleting] = useState(false)
  useClampPage(page, PAGE_SIZE, data?.total, setPage)

  useEffect(() => {
    if (params.get("new") === "1") {
      setCreateOpen(true)
      params.delete("new")
      setParams(params, { replace: true })
    }
  }, [params, setParams])

  useEffect(() => {
    setPage(0)
  }, [debounced])

  const list = useMemo(() => data?.items ?? [], [data])
  const total = data?.total ?? 0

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
    <div className="flex flex-col">
      <Toolbar className="mb-3 p-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <InputGroup className="h-9 w-full sm:w-72">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              className="h-9 text-[12.5px]"
              placeholder="按名称或所有者筛选…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </InputGroup>
          <div className="hidden items-center gap-2 text-[11px] text-[var(--ink-3)] sm:flex">
            <span>
              共 <span className="font-num text-[var(--ink-2)]">{total}</span> 个存储桶
            </span>
            <span className="h-4 w-px bg-[var(--line)]" />
            <span className="text-[var(--ink-3)]/80">按名称、对象数量与用量一览</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            value={[view]}
            onValueChange={(v) => v.length > 0 && setView(v[0] as "grid" | "list")}
            variant="outline"
            size="sm"
            className="h-9 rounded-[10px] border border-[var(--line)] bg-[var(--surface-2)] p-1"
          >
            <ToggleGroupItem
              value="grid"
              aria-label="网格视图"
              className="h-7 w-8 rounded-md border-0 px-0 aria-pressed:bg-[var(--card)] aria-pressed:shadow-sm"
            >
              <LayoutGridIcon className="size-3.5" />
            </ToggleGroupItem>
            <ToggleGroupItem
              value="list"
              aria-label="列表视图"
              className="h-7 w-8 rounded-md border-0 px-0 aria-pressed:bg-[var(--card)] aria-pressed:shadow-sm"
            >
              <ListIcon className="size-3.5" />
            </ToggleGroupItem>
          </ToggleGroup>
          <div className="hidden h-4 w-px bg-[var(--line)] sm:block" />
          <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={reload}>
            <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
            刷新
          </Button>
          <Button size="sm" className="h-9 rounded-[10px]" onClick={() => setCreateOpen(true)}>
            <PlusIcon className="size-3.5" />
            新建存储桶
          </Button>
        </div>
      </Toolbar>

      <div>
        {error ? (
          <ErrorState error={error} onRetry={reload} />
        ) : initialLoading ? (
          view === "grid" ? <LoadingCards count={6} className="xl:grid-cols-3" /> : <LoadingRows rows={6} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<BoxesIcon />}
            title={query ? "没有匹配的存储桶" : "还没有存储桶"}
            hint={query ? "调整搜索关键字后再试。" : "创建一个存储桶，开始上传与管理对象。"}
            action={
              query ? (
                <Button variant="outline" className="h-9 rounded-[10px]" onClick={() => setQuery("")}>
                  清除筛选
                </Button>
              ) : (
                <Button className="h-9 rounded-[10px]" onClick={() => setCreateOpen(true)}>
                  <PlusIcon className="size-4" />
                  新建存储桶
                </Button>
              )
            }
          />
        ) : view === "grid" ? (
          <Stagger className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3" gap={0.04}>
            {list.map((bucket) => (
              <BucketCard
                key={bucket.name}
                bucket={bucket}
                onOpen={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}`)}
                onSettings={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}/settings`)}
                onDelete={() => setTarget(bucket)}
                onBackup={() => toast.promise(bucketApi.backup(bucket.name), { loading: "正在打包整桶备份…", success: "备份已开始下载", error: (e) => (e instanceof Error ? e.message : "备份失败") })}
              />
            ))}
          </Stagger>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
            <Table>
              <TableHeader>
                <TableRow className="border-[var(--line)] hover:bg-transparent">
                  <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">名称</TableHead>
                  <TableHead className="h-8 text-right text-[11px] text-[var(--ink-3)]">对象</TableHead>
                  <TableHead className="h-8 text-right text-[11px] text-[var(--ink-3)]">用量</TableHead>
                  <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] md:table-cell">所有者</TableHead>
                  <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] lg:table-cell">创建时间</TableHead>
                  <TableHead className="h-8 w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((bucket, i) => (
                  <TableRow
                    key={bucket.name}
                    onClick={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}`)}
                    className="group cursor-pointer border-[var(--line)] transition-colors hover:bg-[var(--surface-2)]"
                    style={{ animation: "vt-fade-up 420ms cubic-bezier(0.16,1,0.3,1) both", animationDelay: `${Math.min(i * 30, 240)}ms` }}
                  >
                    <TableCell className="pl-3">
                      <div className="flex items-center gap-2.5">
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]">
                          <BoxesIcon className="size-4" />
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-[12.5px] font-medium">{bucket.name}</p>
                          {bucket.versioning === "enabled" ? (
                            <span className="text-[10.5px] text-[var(--ink-3)]">版本控制已开启</span>
                          ) : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="font-num text-right text-[12px]">{formatNumber(bucket.object_count)}</TableCell>
                    <TableCell className="font-num text-right text-[12px]">{formatBytes(bucket.total_bytes)}</TableCell>
                    <TableCell className="hidden text-[12px] text-[var(--ink-3)] md:table-cell">{bucket.owner || "—"}</TableCell>
                    <TableCell className="hidden text-[11.5px] text-[var(--ink-3)] lg:table-cell">
                      {formatDate(bucket.created_at)}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <BucketActions
                        bucket={bucket}
                        onOpen={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}`)}
                        onSettings={() => navigate(`/buckets/${encodeURIComponent(bucket.name)}/settings`)}
                        onDelete={() => setTarget(bucket)}
                        onBackup={() => toast.promise(bucketApi.backup(bucket.name), { loading: "正在打包整桶备份…", success: "备份已开始下载", error: (e) => (e instanceof Error ? e.message : "备份失败") })}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {!error && !initialLoading && list.length > 0 ? (
          <PaginationBar page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
        ) : null}
      </div>

      <CreateBucketDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={reload} />

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`删除存储桶 ${target?.name ?? ""}？`}
        description="仅空存储桶可被删除，删除后不可恢复。"
        confirmText="删除"
        destructive
        loading={deleting}
        icon={<Trash2Icon />}
        onConfirm={handleDelete}
      />
    </div>
  )
}

function BucketCard({
  bucket,
  onOpen,
  onSettings,
  onDelete,
  onBackup,
}: {
  bucket: Bucket
  onOpen: () => void
  onSettings: () => void
  onDelete: () => void
  onBackup: () => void
}) {
  const quotaPct =
    bucket.quota_bytes && bucket.quota_bytes > 0 ? Math.min(100, (bucket.total_bytes / bucket.quota_bytes) * 100) : null
  const hasBadges =
    bucket.versioning === "enabled" || bucket.versioning === "suspended" || !!bucket.encryption || !!bucket.quota_bytes

  return (
    <motion.div
      whileHover={{ y: -2 }}
      transition={{ type: "spring", stiffness: 320, damping: 30 }}
      className="panel group relative flex h-full flex-col rounded-2xl p-3.5 transition-shadow hover:shadow-[var(--shadow-lift)]"
    >
      <div className="flex items-start gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-[var(--brand-soft)] to-[var(--brand-soft)]/40 text-[var(--brand)] ring-1 ring-[var(--brand)]/10 transition-transform duration-300 group-hover:scale-105">
          <BoxesIcon className="size-4" />
        </span>
        <button
          type="button"
          onClick={onOpen}
          className="min-w-0 flex-1 text-left outline-none focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]"
        >
          <span className="flex items-center gap-1.5">
            <span className="truncate font-display text-[15px] font-semibold tracking-[-0.015em]">{bucket.name}</span>
            <ArrowUpRightIcon className="size-3.5 shrink-0 opacity-0 transition-all duration-300 group-hover:translate-x-0.5 group-hover:opacity-60" />
          </span>
          <span className="mt-1 block truncate text-[10.5px] text-[var(--ink-3)]">
            {bucket.owner ? `所有者 ${bucket.owner}` : "—"} · {formatDate(bucket.created_at)}
          </span>
        </button>
        <BucketActions bucket={bucket} onOpen={onOpen} onSettings={onSettings} onDelete={onDelete} onBackup={onBackup} />
      </div>

      <div className="mx-0.5 mt-3 grid grid-cols-2 divide-x divide-[var(--line)] rounded-xl bg-[var(--surface-2)] py-2.5">
        <div className="px-3">
          <p className="text-[9.5px] font-medium tracking-wide text-[var(--ink-3)]">对象</p>
          <p className="font-num mt-1 text-[15px] leading-none font-semibold tracking-tight">
            {formatNumber(bucket.object_count)}
          </p>
        </div>
        <div className="px-3">
          <p className="text-[9.5px] font-medium tracking-wide text-[var(--ink-3)]">用量</p>
          <p className="font-num mt-1 text-[15px] leading-none font-semibold tracking-tight">
            {formatBytes(bucket.total_bytes)}
          </p>
        </div>
      </div>

      <div className="mt-auto flex min-h-5 flex-wrap items-center gap-1 px-0.5 pt-2.5">
        {hasBadges ? (
          <>
            {bucket.versioning === "enabled" ? <Badge variant="secondary" className="text-[10px]">版本控制</Badge> : null}
            {bucket.versioning === "suspended" ? <Badge variant="outline" className="text-[10px]">版本已暂停</Badge> : null}
            {bucket.encryption ? (
              <Badge variant="secondary" className="gap-1 text-[10px]">
                <LockIcon className="size-2.5" />
                加密
              </Badge>
            ) : null}
            {bucket.quota_bytes ? (
              <Badge variant="outline" className="font-num text-[10px]">
                配额 {formatBytes(bucket.quota_bytes)}
                {quotaPct != null ? ` · ${quotaPct.toFixed(0)}%` : ""}
              </Badge>
            ) : null}
          </>
        ) : null}
      </div>
    </motion.div>
  )
}

function BucketActions({
  bucket,
  onOpen,
  onSettings,
  onDelete,
  onBackup,
}: {
  bucket: Bucket
  onOpen: () => void
  onSettings: () => void
  onDelete: () => void
  onBackup: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`${bucket.name} 的操作`}
            className="shrink-0 rounded-lg text-[var(--ink-3)]"
          />
        }
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 rounded-xl">
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onOpen}>
          <ArrowUpRightIcon className="size-3.5" />
          打开
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onSettings}>
          <Settings2Icon className="size-3.5" />
          桶设置
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onBackup}>
          <DownloadIcon className="size-3.5" />
          整桶备份
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" className="gap-2 rounded-lg text-[12px]" onClick={onDelete}>
          <Trash2Icon className="size-3.5" />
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
  const [name, setName] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    if (open) {
      setName("")
      setError("")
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
    setError("")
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
        <form onSubmit={submit} className="flex flex-col gap-3">
          <DialogHeader>
            <DialogTitle>新建存储桶</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <FormInput
              label="桶名称"
              value={name}
              onChange={setName}
              placeholder="my-bucket"
              required
              className="font-mono"
              description={error ? undefined : "3–63 位小写字母、数字、点或连字符"}
            />
            {error ? <p className="text-[11.5px] text-[var(--rose)]">{error}</p> : null}
          </div>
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
