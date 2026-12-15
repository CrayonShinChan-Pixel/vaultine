import * as React from "react"
import { toast } from "sonner"
import { ArrowLeftIcon, ChevronRightIcon, CopyIcon, DownloadIcon, EllipsisIcon, EyeIcon, FileUpIcon, FolderOpenIcon, FolderPlusIcon, InfoIcon, LayoutGridIcon, ListIcon, PencilIcon, RefreshCwIcon, SearchIcon, Settings2Icon, Share2Icon, SnowflakeIcon, Trash2Icon, UploadIcon, XIcon } from "lucide-react"
import { ConfirmDialog } from "@/components/common/confirm"
import { FileIconBadge, FolderIconBadge } from "@/components/common/file-icon"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { ObjectInspector, TextEditorDialog } from "@/components/bucket/object-inspector"
import { ObjectPreview } from "@/components/bucket/object-preview"
import { KeyDialog, NewFolderDialog, ShareDialog } from "@/components/bucket/object-dialogs"
import { AnimatePresence, Stagger, StaggerItem, motion } from "@/components/motion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useUploadCompleted, useUploads } from "@/context/uploads"
import { useAsync, useDebounced } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { abandonResumeUpload, buckets as bucketApi, isArchivedClass, isRestored, listResumeUploads, type ResumeRecord, type FolderItem, type ObjectItem } from "@/lib/api"
import { basename, formatBytes, formatRelative, prefixSegments } from "@/lib/format"
import { useRouter } from "@/lib/router"
import { cn } from "@/lib/utils"

type PendingOp =
  | { type: "rename"; key: string; isFolder: boolean }
  | { type: "move"; key: string; isFolder: boolean }
  | { type: "copy"; key: string; isFolder: boolean }

export function BucketDetailPage({ bucket }: { bucket: string }) {
  const { route, navigate } = useRouter()
  const { enqueue } = useUploads()

  const prefix = route.query.get("prefix") ?? ""
  const [search, setSearch] = React.useState("")
  const debouncedSearch = useDebounced(search, 300)
  const searching = debouncedSearch.trim().length > 0
  const [view, setView] = React.useState<"list" | "grid">("list")

  const listing = useAsync(
    () => bucketApi.objects(bucket, searching ? "" : prefix, searching ? debouncedSearch.trim() : ""),
    [bucket, prefix, searching, debouncedSearch],
  )
  const meta = useAsync(() => bucketApi.list(), [])
  const info = React.useMemo(() => meta.data?.find((b) => b.name === bucket), [meta.data, bucket])

  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const [inspectKey, setInspectKey] = React.useState<string | null>(null)
  const [previewKey, setPreviewKey] = React.useState<string | null>(null)
  const [shareKey, setShareKey] = React.useState<string | null>(null)
  const [editKey, setEditKey] = React.useState<string | null>(null)
  const [pending, setPending] = React.useState<PendingOp | null>(null)
  const [folderDialog, setFolderDialog] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<{ key: string; isFolder: boolean } | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)
  // 弹层退场动画期间保留最后一次的目标，避免内容被立刻清空而闪烁
  const inspectShown = useLastNonNull(inspectKey)
  const previewShown = useLastNonNull(previewKey)
  const shareShown = useLastNonNull(shareKey)
  const editShown = useLastNonNull(editKey)
  const pendingShown = useLastNonNull(pending)
  const deleteShown = useLastNonNull(deleteTarget)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const [resumable, setResumable] = React.useState<ResumeRecord[]>([])

  // 上传完成后刷新列表
  useUploadCompleted(bucket, () => listing.reload())

  // 断点续传记录
  const refreshResumable = React.useCallback(() => {
    setResumable(listResumeUploads().filter((r) => r.bucket === bucket))
  }, [bucket])
  React.useEffect(refreshResumable, [refreshResumable])

  // 从搜索结果跳转过来时直接打开详情
  React.useEffect(() => {
    const key = route.query.get("key")
    if (key) setInspectKey(key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 切换目录时清空选择
  React.useEffect(() => setSelected(new Set()), [prefix, debouncedSearch])

  const folders = listing.data?.folders ?? []
  const objects = listing.data?.objects ?? []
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

  const upload = (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return
    enqueue(bucket, searching ? "" : prefix, files)
    toast.success(`已加入上传队列（${files.length} 个文件）`)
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
      toast.success(`已删除 ${res.deleted.length} 个对象`)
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
      className="flex flex-col gap-5"
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragging) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        upload(e.dataTransfer.files)
      }}
    >
      <PageHeader
        eyebrow="存储桶"
        title={bucket}
        description={info ? `${info.object_count} 个对象 · ${formatBytes(info.total_bytes)}` : undefined}
        icon={<FolderOpenIcon className="size-5" />}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => navigate("/buckets")}>
              <ArrowLeftIcon className="size-3.5" />
              返回
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate(`/buckets/${encodeURIComponent(bucket)}/settings`)}
            >
              <Settings2Icon className="size-3.5" />
              设置
            </Button>
            <Button size="sm" onClick={() => fileInput.current?.click()}>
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

      {/* 路径 + 搜索 */}
      <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-card sm:flex-row sm:items-center">
        <nav aria-label="路径" className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden">
          <button
            type="button"
            onClick={() => openFolder("")}
            className={cn(
              "shrink-0 rounded-md px-1.5 py-1 text-sm outline-none transition-colors",
              prefix === "" ? "font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {bucket}
          </button>
          {pathSegments.map((seg, i) => {
            const last = i === pathSegments.length - 1
            return (
              <React.Fragment key={seg.prefix}>
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
                <button
                  type="button"
                  onClick={() => openFolder(seg.prefix)}
                  className={cn(
                    "max-w-[180px] shrink-0 truncate rounded-md px-1.5 py-1 text-sm outline-none transition-colors",
                    last ? "font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {seg.label}
                </button>
              </React.Fragment>
            )
          })}
        </nav>

        <div className="flex items-center gap-2">
          <InputGroup className="w-full sm:w-64">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              placeholder="在本桶内搜索对象…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search ? (
              <InputGroupAddon align="inline-end">
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="text-muted-foreground hover:text-foreground"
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
            onClick={() => setFolderDialog(true)}
            aria-label="新建文件夹"
            title="新建文件夹"
            disabled={searching}
          >
            <FolderPlusIcon className="size-4" />
          </Button>
          <Button variant="outline" size="icon-sm" onClick={() => listing.reload()} aria-label="刷新" title="刷新">
            <RefreshCwIcon className={cn("size-4", listing.loading && "animate-spin")} />
          </Button>
          <ToggleGroup
            value={[view]}
            onValueChange={(v) => v.length > 0 && setView(v[0] as "list" | "grid")}
            variant="outline"
            size="sm"
            className="hidden sm:flex"
          >
            <ToggleGroupItem value="list" aria-label="列表视图">
              <ListIcon className="size-4" />
            </ToggleGroupItem>
            <ToggleGroupItem value="grid" aria-label="网格视图">
              <LayoutGridIcon className="size-4" />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {/* 断点续传提示 */}
      <AnimatePresence initial={false}>
        {resumable.length > 0 ? (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="flex flex-col gap-2 rounded-xl border border-brand/25 bg-brand-soft/40 p-3"
          >
            <p className="text-sm font-medium">有 {resumable.length} 个未完成的上传</p>
            {resumable.map((rec) => (
              <div key={rec.upload_id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {rec.key} · {formatBytes(rec.fileSize)}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const input = document.createElement("input")
                    input.type = "file"
                    input.onchange = () => {
                      if (input.files?.[0]) enqueue(bucket, "", [input.files[0]], rec)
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

      {/* 列表 */}
      {listing.error ? (
        <ErrorBlock error={listing.error} onRetry={listing.reload} />
      ) : listing.initialLoading ? (
        <LoadingRows rows={8} />
      ) : folders.length === 0 && objects.length === 0 ? (
        <EmptyBlock
          icon={<FileUpIcon />}
          title={searching ? "没有匹配的对象" : "这个目录是空的"}
          action={
            searching ? (
              <Button variant="outline" onClick={() => setSearch("")}>
                清除搜索
              </Button>
            ) : (
              <Button onClick={() => fileInput.current?.click()}>
                <UploadIcon className="size-4" />
                上传文件
              </Button>
            )
          }
        />
      ) : view === "list" ? (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-9">
                  <Checkbox
                    checked={allSelected}
                    onCheckedChange={(c) =>
                      setSelected(c ? new Set(objects.map((o) => o.key)) : new Set())
                    }
                    aria-label="全选"
                  />
                </TableHead>
                <TableHead>名称</TableHead>
                <TableHead className="hidden w-28 text-right sm:table-cell">大小</TableHead>
                <TableHead className="hidden w-40 md:table-cell">修改时间</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {!searching
                ? folders.map((folder, i) => (
                    <motion.tr
                      key={folder.prefix}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.4, delay: Math.min(i * 0.03, 0.25), ease: [0.16, 1, 0.3, 1] }}
                      className="group border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50"
                    >
                      <TableCell />
                      <TableCell>
                        <FolderRow
                          bucket={bucket}
                          folder={folder}
                          onOpen={() => openFolder(folder.prefix)}
                          onAction={(type) => setPending({ type, key: folder.prefix, isFolder: true })}
                          onDelete={() => setDeleteTarget({ key: folder.prefix, isFolder: true })}
                        />
                      </TableCell>
                      <TableCell className="hidden text-right text-muted-foreground sm:table-cell">—</TableCell>
                      <TableCell className="hidden text-muted-foreground md:table-cell">文件夹</TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <FolderActions
                          bucket={bucket}
                          folder={folder}
                          onOpen={() => openFolder(folder.prefix)}
                          onAction={(type) => setPending({ type, key: folder.prefix, isFolder: true })}
                          onDelete={() => setDeleteTarget({ key: folder.prefix, isFolder: true })}
                        />
                      </TableCell>
                    </motion.tr>
                  ))
                : null}

              {objects.map((obj, i) => (
                <motion.tr
                  key={obj.key}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: 0.4,
                    delay: Math.min((folders.length + i) * 0.03, 0.3),
                    ease: [0.16, 1, 0.3, 1],
                  }}
                  className={cn(
                    "group border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50",
                    selected.has(obj.key) && "bg-brand-soft/30",
                  )}
                >
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={selected.has(obj.key)}
                      onCheckedChange={() => toggle(obj.key)}
                      aria-label={`选择 ${obj.name}`}
                    />
                  </TableCell>
                  <TableCell>
                    <ObjectRow
                      obj={obj}
                      bucket={bucket}
                      onOpen={() => setInspectKey(obj.key)}
                      onPreview={() => setPreviewKey(obj.key)}
                      onShare={() => setShareKey(obj.key)}
                      onAction={(type) => setPending({ type, key: obj.key, isFolder: false })}
                      onDelete={() => setDeleteTarget({ key: obj.key, isFolder: false })}
                    />
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">
                    {formatBytes(obj.size)}
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell" title={obj.last_modified}>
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
                </motion.tr>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : (
        <Stagger className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" stagger={0.035}>
          {!searching
            ? folders.map((folder) => (
                <StaggerItem key={folder.prefix}>
                  <button
                    type="button"
                    onClick={() => openFolder(folder.prefix)}
                    className="group flex w-full items-center gap-3 rounded-xl border border-border/70 bg-card p-3 text-left outline-none transition-all duration-300 hover:-translate-y-0.5 hover:shadow-soft focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <FolderIconBadge />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{folder.name}</p>
                      <p className="text-xs text-muted-foreground">文件夹</p>
                    </div>
                    <ChevronRightIcon className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </button>
                </StaggerItem>
              ))
            : null}
          {objects.map((obj) => (
            <StaggerItem key={obj.key}>
              <div
                className={cn(
                  "group relative flex flex-col gap-2 rounded-xl border border-border/70 bg-card p-3 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-soft",
                  selected.has(obj.key) && "border-brand/40 bg-brand-soft/30",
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
                    <FileIconBadge name={obj.name} contentType={obj.content_type} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{basename(obj.key)}</p>
                      <p className="truncate text-xs text-muted-foreground">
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
                  <Badge variant="outline" className="w-fit gap-1">
                    <SnowflakeIcon className="size-3" />
                    {isRestored(obj) ? "已解冻" : "归档"}
                  </Badge>
                ) : null}
              </div>
            </StaggerItem>
          ))}
        </Stagger>
      )}

      {/* 批量操作条 */}
      <AnimatePresence>
        {selected.size > 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            className="fixed inset-x-0 bottom-20 z-30 mx-auto w-fit lg:bottom-8"
          >
            <div className="glass flex items-center gap-2 rounded-full border border-border/80 px-3 py-2 shadow-float">
              <span className="pl-1 text-sm font-medium tabular-nums">{selected.size} 项</span>
              <ButtonGroup>
                <Button size="sm" variant="ghost" onClick={() => void handleBatchDownload()}>
                  <DownloadIcon className="size-3.5" />
                  打包下载
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setBatchDeleteOpen(true)}>
                  <Trash2Icon className="size-3.5" />
                  删除
                </Button>
              </ButtonGroup>
              <Button size="icon-sm" variant="ghost" onClick={() => setSelected(new Set())} aria-label="取消选择">
                <XIcon className="size-4" />
              </Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* 拖拽上传遮罩 */}
      <AnimatePresence>
        {dragging ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-background/70 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.92, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              transition={{ type: "spring", stiffness: 360, damping: 28 }}
              className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-brand/50 bg-card px-10 py-12 shadow-float"
            >
              <span className="grid size-14 place-items-center rounded-2xl bg-brand-soft text-brand">
                <UploadIcon className="size-6" />
              </span>
              <p className="font-heading text-base font-medium">松开即可上传</p>
              <p className="text-sm text-muted-foreground">
                将上传到 {bucket}/{prefix}
              </p>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* 对话框 */}
      <ObjectInspector
        bucket={bucket}
        objectKey={inspectShown ?? null}
        open={!!inspectKey}
        onOpenChange={(o) => !o && setInspectKey(null)}
        onChanged={() => listing.reload()}
        onShare={(k) => setShareKey(k)}
        onPreview={(k) => setPreviewKey(k)}
        onEdit={(k) => setEditKey(k)}
      />

      <ObjectPreview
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
        bucket={bucket}
        objectKey={editShown ?? null}
        open={!!editKey}
        onOpenChange={(o) => !o && setEditKey(null)}
        onSaved={() => listing.reload()}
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
        title={
          pendingShown?.type === "rename" ? "重命名" : pendingShown?.type === "move" ? "移动到" : "复制到"
        }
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
    </div>
  )
}

function FolderRow({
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
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <button
            type="button"
            onClick={onOpen}
            className="flex w-full min-w-0 items-center gap-2.5 text-left outline-none"
          />
        }
      >
        <FolderIconBadge size="sm" />
        <span className="truncate text-sm font-medium">{folder.name}</span>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-44">
        <ContextMenuItem onClick={onOpen}>
          <FolderOpenIcon />
          打开
        </ContextMenuItem>
        <ContextMenuItem onClick={() => void download()}>
          <DownloadIcon />
          下载为 ZIP
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => onAction("rename")}>
          <PencilIcon />
          重命名
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onAction("move")}>
          <FileUpIcon />
          移动到…
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onAction("copy")}>
          <CopyIcon />
          复制到…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={onDelete}>
          <Trash2Icon />
          删除
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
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
        render={<Button variant="ghost" size="icon-sm" aria-label={`${folder.name} 的操作`} className="shrink-0" />}
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={onOpen}>
          <FolderOpenIcon />
          打开
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void download()}>
          <DownloadIcon />
          下载为 ZIP
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onAction("rename")}>
          <PencilIcon />
          重命名
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAction("move")}>
          <FileUpIcon />
          移动到…
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAction("copy")}>
          <CopyIcon />
          复制到…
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

function ObjectRow({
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
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <button type="button" onClick={onOpen} className="flex w-full min-w-0 items-center gap-2.5 text-left outline-none" />
        }
      >
        <FileIconBadge name={obj.name} contentType={obj.content_type} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm">{obj.name}</span>
            {isArchivedClass(obj.storage_class) ? (
              <Badge variant="outline" className="h-4 gap-1 px-1 text-[10px]">
                <SnowflakeIcon className="size-2.5" />
                {isRestored(obj) ? "已解冻" : "归档"}
              </Badge>
            ) : null}
          </span>
          <span className="block truncate text-[11px] text-muted-foreground sm:hidden">
            {formatBytes(obj.size)} · {formatRelative(obj.last_modified)}
          </span>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-44">
        <ContextMenuItem onClick={onPreview}>
          <EyeIcon />
          预览
        </ContextMenuItem>
        <ContextMenuItem
          disabled={archived}
          onClick={() => void bucketApi.download(bucket, obj.key).catch((e) => toast.error(e.message))}
        >
          <DownloadIcon />
          下载
        </ContextMenuItem>
        <ContextMenuItem onClick={onShare}>
          <Share2Icon />
          分享链接
        </ContextMenuItem>
        <ContextMenuItem onClick={onOpen}>
          <InfoIcon />
          详情
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => onAction("rename")}>
          <PencilIcon />
          重命名
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onAction("move")}>
          <FileUpIcon />
          移动到…
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onAction("copy")}>
          <CopyIcon />
          复制到…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={onDelete}>
          <Trash2Icon />
          删除
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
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
        render={<Button variant="ghost" size="icon-sm" aria-label={`${obj.name} 的操作`} className="shrink-0" />}
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={onPreview}>
          <EyeIcon />
          预览
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={archived}
          onClick={() => void bucketApi.download(bucket, obj.key).catch((e) => toast.error(e.message))}
        >
          <DownloadIcon />
          下载
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onShare}>
          <Share2Icon />
          分享链接
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onOpen}>
          <InfoIcon />
          详情
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onAction("rename")}>
          <PencilIcon />
          重命名
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAction("move")}>
          <FileUpIcon />
          移动到…
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAction("copy")}>
          <CopyIcon />
          复制到…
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
