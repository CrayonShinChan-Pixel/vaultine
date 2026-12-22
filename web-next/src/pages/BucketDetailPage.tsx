import * as React from "react"
import { toast } from "sonner"
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  EyeIcon,
  FileUpIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  InfoIcon,
  LayoutGridIcon,
  ListIcon,
  PencilIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  Share2Icon,
  SnowflakeIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react"
import { useNavigate, useParams, useSearchParams } from "react-router-dom"

import { ConfirmDialog, EmptyState, ErrorState, FileIconBadge, FolderIconBadge, FormInput, LoadingRows, PageHeader, PaginationBar } from "@/components/design"
import { AnimatePresence, motion } from "motion/react"
import { ObjectInspector, TextEditorDialog } from "@/components/bucket/object-inspector"
import { ObjectPreview } from "@/components/bucket/object-preview"
import { KeyDialog, NewFolderDialog, ShareDialog } from "@/components/bucket/object-dialogs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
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
import { useUploadCompleted, useUploads, type UploadInput } from "@/context/uploads"
import { useAsync, useClampPage, useDebounced } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import {
  abandonResumeUpload,
  batchJobs,
  buckets as bucketApi,
  isArchivedClass,
  isRestored,
  listResumeUploads,
  type FolderItem,
  type ObjectItem,
  type ResumeRecord,
} from "@/lib/api"
import { basename, formatBytes, formatRelative, prefixSegments } from "@/lib/format"
import { cn } from "@/lib/utils"

type PendingOp =
  | { type: "rename"; key: string; isFolder: boolean }
  | { type: "move"; key: string; isFolder: boolean }
  | { type: "copy"; key: string; isFolder: boolean }

type BatchKind = "copy" | "tag" | "restore" | "move" | "rename"

const PAGE_SIZE = 30

interface DroppedTree {
  files: UploadInput[]
  emptyDirs: string[]
}

async function readAllDirEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = []
  for (let i = 0; i < 200; i += 1) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])))
    if (batch.length === 0) break
    all.push(...batch)
  }
  return all
}

async function collectDroppedEntry(entry: FileSystemEntry, parentPath: string, out: DroppedTree): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File | null>((resolve) =>
      (entry as FileSystemFileEntry).file(resolve, () => resolve(null)),
    )
    if (!file) return
    out.files.push({ file, relativePath: parentPath ? `${parentPath}/${file.name}` : file.name })
  } else if (entry.isDirectory) {
    const dirPath = parentPath ? `${parentPath}/${entry.name}` : entry.name
    const children = await readAllDirEntries((entry as FileSystemDirectoryEntry).createReader())
    if (children.length === 0) {
      out.emptyDirs.push(dirPath)
      return
    }
    for (const child of children) {
      await collectDroppedEntry(child, dirPath, out)
    }
  }
}

export function BucketDetailPage() {
  const { bucket = "" } = useParams()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { enqueue } = useUploads()

  const prefix = params.get("prefix") ?? ""
  const [search, setSearch] = React.useState("")
  const debouncedSearch = useDebounced(search, 300)
  const searching = debouncedSearch.trim().length > 0
  const [view, setView] = React.useState<"list" | "grid">("list")
  const [page, setPage] = React.useState(0)

  const listing = useAsync(
    () =>
      bucketApi.objects(
        bucket,
        searching ? "" : prefix,
        searching ? debouncedSearch.trim() : "",
        PAGE_SIZE,
        page * PAGE_SIZE,
      ),
    [bucket, prefix, searching, debouncedSearch, page],
  )
  const meta = useAsync(() => bucketApi.list(), [])
  const info = React.useMemo(() => meta.data?.find((b) => b.name === bucket), [meta.data, bucket])

  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const [inspectKey, setInspectKey] = React.useState<string | null>(params.get("key"))
  const [inspectNonce, setInspectNonce] = React.useState(0)
  const [previewKey, setPreviewKey] = React.useState<string | null>(null)
  const [shareKey, setShareKey] = React.useState<string | null>(null)
  const [editKey, setEditKey] = React.useState<string | null>(null)
  const [pending, setPending] = React.useState<PendingOp | null>(null)
  const [folderDialog, setFolderDialog] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<{ key: string; isFolder: boolean } | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)
  const [batchKind, setBatchKind] = React.useState<BatchKind | null>(null)
  const [batchField1, setBatchField1] = React.useState("")
  const [batchField2, setBatchField2] = React.useState("")
  const inspectShown = useLastNonNull(inspectKey)
  const previewShown = useLastNonNull(previewKey)
  const shareShown = useLastNonNull(shareKey)
  const editShown = useLastNonNull(editKey)
  const pendingShown = useLastNonNull(pending)
  const deleteShown = useLastNonNull(deleteTarget)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const folderInput = React.useRef<HTMLInputElement>(null)
  const [resumable, setResumable] = React.useState<ResumeRecord[]>([])

  React.useEffect(() => {
    folderInput.current?.setAttribute("webkitdirectory", "")
    folderInput.current?.setAttribute("directory", "")
  }, [])

  const refreshResumable = React.useCallback(() => {
    setResumable(listResumeUploads().filter((r) => r.bucket === bucket))
  }, [bucket])
  React.useEffect(() => refreshResumable(), [refreshResumable])
  useUploadCompleted(bucket, () => {
    listing.reload()
    refreshResumable()
  })

  React.useEffect(() => {
    setSelected(new Set())
    setPage(0)
  }, [bucket, prefix, debouncedSearch])

  React.useEffect(() => {
    setInspectKey(params.get("key"))
  }, [bucket, params])

  const folders = listing.data?.folders ?? []
  const objects = listing.data?.objects ?? []
  const totalCount = listing.data?.total ?? folders.length + objects.length
  useClampPage(page, PAGE_SIZE, listing.data ? totalCount : undefined, setPage)
  const allSelected = objects.length > 0 && objects.every((o) => selected.has(o.key))

  const toggle = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const openFolder = (p: string) => {
    navigate(`/buckets/${encodeURIComponent(bucket)}?prefix=${encodeURIComponent(p)}`)
  }

  const upload = (files: FileList | File[] | UploadInput[] | null) => {
    if (!files || files.length === 0) return
    enqueue(bucket, prefix, files)
    toast.success(`已加入上传队列（${files.length} 个文件）`)
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const dt = e.dataTransfer
    const entries = Array.from(dt.items ?? [])
      .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
      .filter((entry): entry is FileSystemEntry => !!entry)
    if (entries.length === 0) {
      upload(dt.files)
      return
    }
    const tree: DroppedTree = { files: [], emptyDirs: [] }
    for (const entry of entries) {
      await collectDroppedEntry(entry, "", tree)
    }
    const targetPrefix = prefix
    if (tree.files.length > 0) {
      upload(tree.files)
    }
    if (tree.emptyDirs.length > 0) {
      let created = 0
      for (const dir of tree.emptyDirs) {
        try {
          await bucketApi.createFolder(bucket, `${targetPrefix}${dir}/`)
          created += 1
        } catch {
          // 单个空目录创建失败不影响其它上传
        }
      }
      if (created > 0) {
        toast.success(`已创建 ${created} 个空文件夹`)
        listing.reload()
      }
    }
    if (tree.files.length === 0 && tree.emptyDirs.length === 0) {
      toast.error("没有可上传的文件")
    }
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    try {
      if (deleteTarget.isFolder) {
        const res = await bucketApi.deleteFolder(bucket, deleteTarget.key)
        toast.success(`已删除文件夹（${res.deleted} 个对象）`)
      } else {
        await bucketApi.deleteObject(bucket, deleteTarget.key)
        toast.success("对象已删除")
      }
      setDeleteTarget(null)
      listing.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败")
    } finally {
      setBusy(false)
    }
  }

  const handleBatchDelete = async () => {
    const keys = Array.from(selected)
    if (keys.length === 0) return
    setBusy(true)
    try {
      const res = await bucketApi.batchDelete(bucket, keys)
      if (res.errors.length > 0) {
        toast.warning(`已删除 ${res.deleted.length} 个对象，${res.errors.length} 个失败`)
      } else {
        toast.success(`已删除 ${res.deleted.length} 个对象`)
      }
      setBatchDeleteOpen(false)
      setSelected(new Set())
      listing.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "批量删除失败")
    } finally {
      setBusy(false)
    }
  }

  const handleBatchDownload = async () => {
    const keys = Array.from(selected)
    if (keys.length === 0) return
    const id = toast.loading("正在打包下载…")
    try {
      await bucketApi.batchDownload(bucket, keys)
      toast.success("已开始下载", { id })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "下载失败", { id })
    }
  }

  const openBatch = (kind: BatchKind) => {
    setBatchField1("")
    setBatchField2("")
    setBatchKind(kind)
  }

  const submitBatch = async () => {
    if (!batchKind) return
    const keys = Array.from(selected)
    if (keys.length === 0) return
    setBusy(true)
    try {
      if (batchKind === "copy") {
        await batchJobs.create({
          kind: "copy",
          bucket,
          keys,
          target_bucket: batchField1.trim() || bucket,
          target_prefix: batchField2.trim() || undefined,
        })
      } else if (batchKind === "move") {
        const raw = batchField1.trim()
        if (!raw) throw new Error("请输入目标前缀")
        await batchJobs.create({
          kind: "move",
          bucket,
          keys,
          target_prefix: raw.endsWith("/") ? raw : `${raw}/`,
        })
      } else if (batchKind === "rename") {
        if (!batchField1) throw new Error("请输入要查找的文本")
        await batchJobs.create({
          kind: "rename",
          bucket,
          keys,
          rename_find: batchField1,
          rename_replace: batchField2,
        })
      } else if (batchKind === "tag") {
        if (!batchField1.trim()) throw new Error("请输入标签键")
        await batchJobs.create({ kind: "tag", bucket, keys, tags: { [batchField1.trim()]: batchField2 } })
      } else {
        await batchJobs.create({ kind: "restore", bucket, keys, restore_days: Number(batchField1) || 7 })
      }
      toast.success("批量任务已创建，可在 系统 → 任务 查看进度")
      setBatchKind(null)
      setSelected(new Set())
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "创建失败")
    } finally {
      setBusy(false)
    }
  }

  const submitKeyOp = async (value: string) => {
    if (!pending) return
    if (pending.isFolder) {
      const from = pending.key
      const to = value.endsWith("/") ? value : `${value}/`
      if (pending.type === "rename") {
        const res = await bucketApi.renameFolder(bucket, from, to)
        toast.success(`已重命名（移动 ${res.moved} 个对象）`)
      } else if (pending.type === "move") {
        const res = await bucketApi.folderMove(bucket, from, to)
        toast.success(`已移动 ${res.done} 个对象`)
      } else {
        const res = await bucketApi.folderCopy(bucket, from, to)
        toast.success(`已复制 ${res.done} 个对象`)
      }
    } else {
      if (pending.type === "rename" || pending.type === "move") {
        await bucketApi.move(bucket, pending.key, value)
        toast.success(pending.type === "rename" ? "已重命名" : "已移动")
      } else {
        await bucketApi.copy(bucket, pending.key, value)
        toast.success("已复制")
      }
    }
    setPending(null)
    listing.reload()
  }

  const pathSegments = prefixSegments(prefix)

  return (
    <div
      className="flex flex-col"
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragging) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={(e) => {
        void handleDrop(e)
      }}
    >
      <PageHeader
        eyebrow="存储桶"
        title={bucket}
        subtitle={info ? `${info.object_count} 个对象 · ${formatBytes(info.total_bytes)}` : "对象浏览、上传与批量操作。"}
        actions={
          <>
            <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={() => navigate("/buckets")}>
              <ArrowLeftIcon className="size-3.5" />
              返回
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9 rounded-[10px]"
              onClick={() => navigate(`/buckets/${encodeURIComponent(bucket)}/settings`)}
            >
              <Settings2Icon className="size-3.5" />
              设置
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9 rounded-[10px]"
              onClick={() => folderInput.current?.click()}
              title="选择文件夹并保留目录结构上传"
            >
              <FolderOpenIcon className="size-3.5" />
              上传文件夹
            </Button>
            <Button size="sm" className="h-9 rounded-[10px]" onClick={() => fileInput.current?.click()}>
              <UploadIcon className="size-3.5" />
              上传
            </Button>
          </>
        }
      />

      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          upload(e.target.files)
          e.currentTarget.value = ""
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          upload(e.target.files)
          e.currentTarget.value = ""
        }}
      />

      <div className="flex flex-col gap-2 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-2.5 shadow-[var(--shadow-soft)] sm:flex-row sm:items-center">
        <nav aria-label="路径" className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden">
          <button
            type="button"
            onClick={() => openFolder("")}
            className={cn(
              "shrink-0 rounded-md px-1.5 py-1 text-[12.5px] outline-none transition-colors",
              prefix === "" ? "font-medium text-[var(--ink)]" : "text-[var(--ink-3)] hover:bg-[var(--surface-3)] hover:text-[var(--ink)]",
            )}
          >
            {bucket}
          </button>
          {pathSegments.map((seg, i) => {
            const last = i === pathSegments.length - 1
            return (
              <React.Fragment key={seg.prefix}>
                <ChevronRightIcon className="size-3.5 shrink-0 text-[var(--ink-3)]/60" />
                <button
                  type="button"
                  onClick={() => openFolder(seg.prefix)}
                  className={cn(
                    "max-w-[180px] shrink-0 truncate rounded-md px-1.5 py-1 text-[12.5px] outline-none transition-colors",
                    last ? "font-medium text-[var(--ink)]" : "text-[var(--ink-3)] hover:bg-[var(--surface-3)] hover:text-[var(--ink)]",
                  )}
                >
                  {seg.label}
                </button>
              </React.Fragment>
            )
          })}
        </nav>

        <div className="flex items-center gap-1.5">
          <InputGroup className="h-9 w-full sm:w-56">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              className="h-9 text-[12px]"
              placeholder="在本桶内搜索对象…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search ? (
              <InputGroupAddon align="inline-end">
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="text-[var(--ink-3)] hover:text-[var(--ink)]"
                  aria-label="清除搜索"
                >
                  <XIcon className="size-3.5" />
                </button>
              </InputGroupAddon>
            ) : null}
          </InputGroup>

          <Button
            variant="outline"
            size="icon-sm"
            className="h-9 w-9 rounded-[10px]"
            onClick={() => setFolderDialog(true)}
            aria-label="新建文件夹"
            title="新建文件夹"
            disabled={searching}
          >
            <FolderPlusIcon className="size-3.5" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            className="h-9 w-9 rounded-[10px]"
            onClick={() => listing.reload()}
            aria-label="刷新"
            title="刷新"
          >
            <RefreshCwIcon className={cn("size-4", listing.loading && "animate-spin")} />
          </Button>
          <ToggleGroup
            value={[view]}
            onValueChange={(v) => v.length > 0 && setView(v[0] as "list" | "grid")}
            variant="outline"
            size="sm"
            className="hidden rounded-[10px] sm:flex"
          >
            <ToggleGroupItem value="list" aria-label="列表视图" className="px-2">
              <ListIcon className="size-4" />
            </ToggleGroupItem>
            <ToggleGroupItem value="grid" aria-label="网格视图" className="px-2">
              <LayoutGridIcon className="size-4" />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {resumable.length > 0 ? (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="mt-2.5 flex flex-col gap-2 rounded-2xl border border-[var(--brand)]/25 bg-[var(--brand-soft)]/40 p-2.5"
          >
            <p className="text-[12px] font-medium text-[var(--ink)]">有 {resumable.length} 个未完成的上传</p>
            {resumable.map((rec) => (
              <div key={rec.upload_id} className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="min-w-0 flex-1 truncate text-[var(--ink-3)]">
                  {rec.key} · {formatBytes(rec.fileSize)}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const input = document.createElement("input")
                    input.type = "file"
                    input.onchange = () => {
                      const file = input.files?.[0]
                      if (!file) return
                      if (file.name !== rec.fileName || file.size !== rec.fileSize) {
                        toast.error("请选择与原上传同名的同一文件")
                        return
                      }
                      enqueue(bucket, "", [file], rec)
                      setResumable((prev) => prev.filter((r) => r.upload_id !== rec.upload_id))
                    }
                    input.click()
                  }}
                >
                  选择同一文件继续
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    void abandonResumeUpload(rec)
                      .then(() => {
                        toast.success("已放弃该上传")
                        refreshResumable()
                      })
                      .catch((e) => toast.error(e.message))
                  }}
                >
                  放弃
                </Button>
              </div>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="mt-3">
        {listing.error ? (
          <ErrorState error={listing.error} onRetry={listing.reload} />
        ) : listing.initialLoading ? (
          <LoadingRows rows={8} />
        ) : folders.length === 0 && objects.length === 0 ? (
          <EmptyState
            icon={<FileUpIcon />}
            title={searching ? "没有匹配的对象" : "这个目录是空的"}
            hint={searching ? "调整搜索关键字后再试。" : "拖拽文件到页面，或点击上传按钮开始使用。"}
            action={
              searching ? (
                <Button variant="outline" className="h-9 rounded-[10px]" onClick={() => setSearch("")}>
                  清除搜索
                </Button>
              ) : (
                <Button className="h-9 rounded-[10px]" onClick={() => fileInput.current?.click()}>
                  <UploadIcon className="size-4" />
                  上传文件
                </Button>
              )
            }
          />
        ) : view === "list" ? (
          <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
            <Table>
              <TableHeader>
                <TableRow className="border-[var(--line)] hover:bg-transparent">
                  <TableHead className="h-8 w-9 pl-3">
                    <Checkbox
                      checked={allSelected}
                      onCheckedChange={(c) => setSelected(c ? new Set(objects.map((o) => o.key)) : new Set())}
                      aria-label="全选"
                    />
                  </TableHead>
                  <TableHead className="h-8 text-[11px] text-[var(--ink-3)]">名称</TableHead>
                  <TableHead className="hidden h-8 w-28 text-right text-[11px] text-[var(--ink-3)] sm:table-cell">大小</TableHead>
                  <TableHead className="hidden h-8 w-40 text-[11px] text-[var(--ink-3)] md:table-cell">修改时间</TableHead>
                  <TableHead className="h-8 w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {!searching
                  ? folders.map((folder, i) => (
                      <TableRow
                        key={folder.prefix}
                        className="group border-[var(--line)] transition-colors hover:bg-[var(--surface-2)]"
                        style={{ animation: "vt-fade-up 420ms cubic-bezier(0.16,1,0.3,1) both", animationDelay: `${Math.min(i * 25, 200)}ms` }}
                      >
                        <TableCell />
                        <TableCell>
                          <FolderRow folder={folder} onOpen={() => openFolder(folder.prefix)} />
                        </TableCell>
                        <TableCell className="hidden text-right text-[11.5px] text-[var(--ink-3)] sm:table-cell">—</TableCell>
                        <TableCell className="hidden text-[11.5px] text-[var(--ink-3)] md:table-cell">文件夹</TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <FolderActions
                            bucket={bucket}
                            folder={folder}
                            onOpen={() => openFolder(folder.prefix)}
                            onAction={(type) => setPending({ type, key: folder.prefix, isFolder: true })}
                            onDelete={() => setDeleteTarget({ key: folder.prefix, isFolder: true })}
                          />
                        </TableCell>
                      </TableRow>
                    ))
                  : null}

                {objects.map((obj, i) => (
                  <TableRow
                    key={obj.key}
                    className={cn(
                      "group border-[var(--line)] transition-colors hover:bg-[var(--surface-2)]",
                      selected.has(obj.key) && "bg-[var(--brand-soft)]/30",
                    )}
                    style={{
                      animation: "vt-fade-up 420ms cubic-bezier(0.16,1,0.3,1) both",
                      animationDelay: `${Math.min((folders.length + i) * 25, 220)}ms`,
                    }}
                  >
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.has(obj.key)}
                        onCheckedChange={() => toggle(obj.key)}
                        aria-label={`选择 ${obj.name}`}
                      />
                    </TableCell>
                    <TableCell>
                      <ObjectRow obj={obj} bucket={bucket} onOpen={() => setInspectKey(obj.key)} />
                    </TableCell>
                    <TableCell className="font-num hidden text-right text-[11.5px] sm:table-cell">
                      {formatBytes(obj.size)}
                    </TableCell>
                    <TableCell className="hidden text-[11.5px] text-[var(--ink-3)] md:table-cell" title={obj.last_modified}>
                      {formatRelative(obj.last_modified)}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <ObjectActions
                        obj={obj}
                        bucket={bucket}
                        onOpen={() => setInspectKey(obj.key)}
                        onPreview={() => setPreviewKey(obj.key)}
                        onShare={() => setShareKey(obj.key)}
                        onAction={(type) => setPending({ type, key: obj.key, isFolder: false })}
                        onDelete={() => setDeleteTarget({ key: obj.key, isFolder: false })}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3 xl:grid-cols-4">
            {!searching
              ? folders.map((folder) => (
                  <div
                    key={folder.prefix}
                    className="group panel flex w-full items-center gap-2 rounded-2xl p-3 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[var(--shadow-lift)]"
                  >
                    <button
                      type="button"
                      onClick={() => openFolder(folder.prefix)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]"
                    >
                      <FolderIconBadge />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-medium">{folder.name}</span>
                        <span className="block text-[10.5px] text-[var(--ink-3)]">文件夹</span>
                      </span>
                      <ChevronRightIcon className="size-4 shrink-0 text-[var(--ink-3)] transition-transform group-hover:translate-x-0.5" />
                    </button>
                    <FolderActions
                      bucket={bucket}
                      folder={folder}
                      onOpen={() => openFolder(folder.prefix)}
                      onAction={(type) => setPending({ type, key: folder.prefix, isFolder: true })}
                      onDelete={() => setDeleteTarget({ key: folder.prefix, isFolder: true })}
                    />
                  </div>
                ))
              : null}
            {objects.map((obj) => (
              <div
                key={obj.key}
                className={cn(
                  "group panel relative flex flex-col gap-2 rounded-2xl p-2.5 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[var(--shadow-lift)]",
                  selected.has(obj.key) && "border-[var(--brand)]/40 bg-[var(--brand-soft)]/30",
                )}
              >
                <div className="flex items-start gap-2.5">
                  <Checkbox
                    checked={selected.has(obj.key)}
                    onCheckedChange={() => toggle(obj.key)}
                    aria-label={`选择 ${obj.name}`}
                    className="mt-1"
                  />
                  <button
                    type="button"
                    onClick={() => setInspectKey(obj.key)}
                    className="flex min-w-0 flex-1 items-start gap-2.5 text-left outline-none"
                  >
                    <ObjectThumb bucket={bucket} obj={obj} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-medium">{basename(obj.key)}</p>
                      <p className="truncate text-[10.5px] text-[var(--ink-3)]">
                        {formatBytes(obj.size)} · {formatRelative(obj.last_modified)}
                      </p>
                    </div>
                  </button>
                  <ObjectActions
                    obj={obj}
                    bucket={bucket}
                    onOpen={() => setInspectKey(obj.key)}
                    onPreview={() => setPreviewKey(obj.key)}
                    onShare={() => setShareKey(obj.key)}
                    onAction={(type) => setPending({ type, key: obj.key, isFolder: false })}
                    onDelete={() => setDeleteTarget({ key: obj.key, isFolder: false })}
                  />
                </div>
                {isArchivedClass(obj.storage_class) ? (
                  <Badge variant="outline" className="w-fit gap-1 text-[10px]">
                    <SnowflakeIcon className="size-3" />
                    {isRestored(obj) ? "已解冻" : "归档"}
                  </Badge>
                ) : null}
              </div>
            ))}
          </div>
        )}
        {!listing.error && !listing.initialLoading && (folders.length > 0 || objects.length > 0) ? (
          <PaginationBar page={page} pageSize={PAGE_SIZE} total={totalCount} onPageChange={setPage} />
        ) : null}
      </div>

      <AnimatePresence>
        {selected.size > 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            className="fixed inset-x-0 bottom-20 z-30 mx-auto w-fit lg:bottom-8"
          >
            <div className="glass flex max-w-[94vw] items-center gap-1 overflow-x-auto rounded-full border border-[var(--line)] px-3 py-2 shadow-[var(--shadow-lift)]">
              <span className="font-num shrink-0 pl-1 text-[12px] font-medium">{selected.size} 项</span>
              <div className="flex items-center gap-0.5">
                <Button size="sm" variant="ghost" className="rounded-lg" onClick={() => void handleBatchDownload()}>
                  <DownloadIcon className="size-3.5" />
                  打包下载
                </Button>
                <Button size="sm" variant="ghost" className="rounded-lg" onClick={() => openBatch("copy")}>
                  <CopyIcon className="size-3.5" />
                  复制
                </Button>
                <Button size="sm" variant="ghost" className="rounded-lg" onClick={() => openBatch("move")}>
                  <FileUpIcon className="size-3.5" />
                  移动
                </Button>
                <Button size="sm" variant="ghost" className="rounded-lg" onClick={() => openBatch("rename")}>
                  <PencilIcon className="size-3.5" />
                  重命名
                </Button>
                <Button size="sm" variant="ghost" className="rounded-lg" onClick={() => openBatch("tag")}>
                  标签
                </Button>
                <Button size="sm" variant="ghost" className="rounded-lg" onClick={() => openBatch("restore")}>
                  <SnowflakeIcon className="size-3.5" />
                  解冻
                </Button>
                <Button size="sm" variant="ghost" className="rounded-lg text-[var(--rose)]" onClick={() => setBatchDeleteOpen(true)}>
                  <Trash2Icon className="size-3.5" />
                  删除
                </Button>
              </div>
              <Button size="icon-sm" variant="ghost" className="shrink-0 rounded-full" onClick={() => setSelected(new Set())} aria-label="取消选择">
                <XIcon className="size-4" />
              </Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {dragging ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-[var(--paper)]/70 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.92, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              transition={{ type: "spring", stiffness: 360, damping: 28 }}
              className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-[var(--brand)]/50 bg-[var(--card)] px-10 py-12 shadow-[var(--shadow-lift)]"
            >
              <span className="grid size-14 place-items-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]">
                <UploadIcon className="size-6" />
              </span>
              <p className="font-display text-[15px] font-medium">松开即可上传</p>
              <p className="text-[12px] text-[var(--ink-3)]">
                将上传到 {bucket}/{prefix}
              </p>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <ObjectInspector
        bucket={bucket}
        objectKey={inspectShown ?? null}
        refreshNonce={inspectNonce}
        open={!!inspectKey}
        onOpenChange={(o) => !o && setInspectKey(null)}
        onChanged={() => listing.reload()}
        onShare={(k) => setShareKey(k)}
        onPreview={(k) => setPreviewKey(k)}
        onEdit={(k) => setEditKey(k)}
      />

      <ObjectPreview
        key={previewShown ?? "none"}
        bucket={bucket}
        objectKey={previewShown ?? null}
        open={!!previewKey}
        onOpenChange={(o) => !o && setPreviewKey(null)}
      />

      <ShareDialog
        bucket={bucket}
        objectKey={shareShown ?? null}
        open={!!shareKey}
        onOpenChange={(o) => !o && setShareKey(null)}
      />

      <TextEditorDialog
        key={editShown ?? "none"}
        bucket={bucket}
        objectKey={editShown ?? null}
        open={!!editKey}
        onOpenChange={(o) => !o && setEditKey(null)}
        onSaved={() => {
          listing.reload()
          setInspectNonce((n) => n + 1)
        }}
      />

      <NewFolderDialog
        open={folderDialog}
        onOpenChange={setFolderDialog}
        onSubmit={async (name) => {
          await bucketApi.createFolder(bucket, `${prefix}${name}/`)
          toast.success("文件夹已创建")
          listing.reload()
        }}
      />

      <KeyDialog
        open={!!pending}
        onOpenChange={(o) => !o && setPending(null)}
        title={pendingShown?.type === "rename" ? "重命名" : pendingShown?.type === "move" ? "移动到" : "复制到"}
        description={pendingShown?.key}
        initialValue={pendingShown?.key ?? ""}
        submitText={pendingShown?.type === "rename" ? "重命名" : pendingShown?.type === "move" ? "移动" : "复制"}
        onSubmit={submitKeyOp}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={deleteShown?.isFolder ? "删除文件夹？" : "删除对象？"}
        description={deleteShown?.key}
        confirmText="删除"
        destructive
        loading={busy}
        icon={<Trash2Icon />}
        onConfirm={handleDelete}
      />

      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={`删除选中的 ${selected.size} 个对象？`}
        confirmText="删除"
        destructive
        loading={busy}
        icon={<Trash2Icon />}
        onConfirm={handleBatchDelete}
      />

      <Dialog open={!!batchKind} onOpenChange={(o) => !o && setBatchKind(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {batchKind === "copy"
                ? "批量复制"
                : batchKind === "move"
                  ? "批量移动"
                  : batchKind === "rename"
                    ? "批量重命名"
                    : batchKind === "tag"
                      ? "批量打标签"
                      : "批量解冻"}
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            {batchKind === "copy" ? (
              <>
                <FormInput label="目标桶" value={batchField1} onChange={setBatchField1} placeholder="留空 = 当前桶" />
                <FormInput label="目标前缀" value={batchField2} onChange={setBatchField2} placeholder="可选" />
              </>
            ) : batchKind === "move" ? (
              <FormInput
                label="目标前缀（保留原对象路径）"
                value={batchField1}
                onChange={setBatchField1}
                placeholder="archive/"
                className="font-mono text-xs"
              />
            ) : batchKind === "rename" ? (
              <>
                <FormInput
                  label="查找文件名中的文本"
                  value={batchField1}
                  onChange={setBatchField1}
                  placeholder="old"
                  className="font-mono text-xs"
                />
                <FormInput
                  label="替换为（留空 = 删除）"
                  value={batchField2}
                  onChange={setBatchField2}
                  placeholder="new"
                  className="font-mono text-xs"
                />
              </>
            ) : batchKind === "tag" ? (
              <>
                <FormInput label="标签键" value={batchField1} onChange={setBatchField1} />
                <FormInput label="标签值" value={batchField2} onChange={setBatchField2} />
              </>
            ) : (
              <FormInput label="解冻天数" value={batchField1} onChange={setBatchField1} type="number" placeholder="默认 7" />
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBatchKind(null)}>
              取消
            </Button>
            <Button onClick={() => void submitBatch()} disabled={busy}>
              创建任务（{selected.size} 个对象）
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function FolderRow({ folder, onOpen }: { folder: FolderItem; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full min-w-0 items-center gap-2.5 text-left outline-none">
      <FolderIconBadge size="sm" />
      <span className="truncate text-[12.5px] font-medium">{folder.name}</span>
    </button>
  )
}

function FolderActions({
  bucket,
  folder,
  onOpen,
  onAction,
  onDelete,
}: {
  bucket: string
  folder: FolderItem
  onOpen: () => void
  onAction: (type: "rename" | "move" | "copy") => void
  onDelete: () => void
}) {
  const download = async () => {
    const id = toast.loading("正在打包文件夹…")
    try {
      await bucketApi.folderDownload(bucket, folder.prefix)
      toast.success("已开始下载", { id })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "下载失败", { id })
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={`${folder.name} 的操作`} className="shrink-0 rounded-lg text-[var(--ink-3)]" />}
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 rounded-xl">
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onOpen}>
          <FolderOpenIcon className="size-3.5" />
          打开
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => void download()}>
          <DownloadIcon className="size-3.5" />
          下载为 ZIP
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => onAction("rename")}>
          <PencilIcon className="size-3.5" />
          重命名
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => onAction("move")}>
          <FileUpIcon className="size-3.5" />
          移动到…
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => onAction("copy")}>
          <CopyIcon className="size-3.5" />
          复制到…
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

function ObjectThumb({ bucket, obj }: { bucket: string; obj: ObjectItem }) {
  const [url, setUrl] = React.useState<string | null>(null)
  const isImage = obj.content_type.startsWith("image/")
  React.useEffect(() => {
    if (!isImage) return
    let alive = true
    let objectUrl: string | null = null
    bucketApi
      .thumbnailBlob(bucket, obj.key, 96)
      .then((blob) => {
        if (!alive) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => {})
    return () => {
      alive = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [bucket, obj.key, isImage])
  if (url) {
    return <img src={url} alt="" className="size-9 shrink-0 rounded-lg object-cover" />
  }
  return <FileIconBadge name={obj.name} contentType={obj.content_type} size="sm" />
}

function ObjectRow({ obj, bucket, onOpen }: { obj: ObjectItem; bucket: string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full min-w-0 items-center gap-2.5 text-left outline-none">
      <ObjectThumb bucket={bucket} obj={obj} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[12.5px] text-[var(--ink)]">{obj.name}</span>
          {isArchivedClass(obj.storage_class) ? (
            <Badge variant="outline" className="h-4 gap-1 px-1 text-[9.5px]">
              <SnowflakeIcon className="size-2.5" />
              {isRestored(obj) ? "已解冻" : "归档"}
            </Badge>
          ) : null}
        </span>
        <span className="block truncate text-[10.5px] text-[var(--ink-3)] sm:hidden">
          {formatBytes(obj.size)} · {formatRelative(obj.last_modified)}
        </span>
      </span>
    </button>
  )
}

function ObjectActions({
  obj,
  bucket,
  onOpen,
  onPreview,
  onShare,
  onAction,
  onDelete,
}: {
  obj: ObjectItem
  bucket: string
  onOpen: () => void
  onPreview: () => void
  onShare: () => void
  onAction: (type: "rename" | "move" | "copy") => void
  onDelete: () => void
}) {
  const archived = isArchivedClass(obj.storage_class) && !isRestored(obj)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={`${obj.name} 的操作`} className="shrink-0 rounded-lg text-[var(--ink-3)]" />}
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 rounded-xl">
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onPreview}>
          <EyeIcon className="size-3.5" />
          预览
        </DropdownMenuItem>
        <DropdownMenuItem
          className="gap-2 rounded-lg text-[12px]"
          disabled={archived}
          onClick={() => void bucketApi.download(bucket, obj.key).catch((e) => toast.error(e.message))}
        >
          <DownloadIcon className="size-3.5" />
          下载
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onShare}>
          <Share2Icon className="size-3.5" />
          分享链接
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onOpen}>
          <InfoIcon className="size-3.5" />
          详情
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => onAction("rename")}>
          <PencilIcon className="size-3.5" />
          重命名
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => onAction("move")}>
          <FileUpIcon className="size-3.5" />
          移动到…
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => onAction("copy")}>
          <CopyIcon className="size-3.5" />
          复制到…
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
