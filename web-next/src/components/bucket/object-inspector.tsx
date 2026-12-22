import * as React from "react"
import { toast } from "sonner"
import {
  CheckIcon,
  DownloadIcon,
  FileTextIcon,
  GitCompareArrowsIcon,
  HistoryIcon,
  InfoIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Share2Icon,
  ShieldIcon,
  SnowflakeIcon,
  TagIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"

import { DatePicker } from "@/components/date-picker"
import { CopyButton, FileIconBadge, FormInput, FormSelect, LoadingRows, PaginationBar } from "@/components/design"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { useAsync } from "@/hooks/use-async"
import {
  buckets as bucketApi,
  isArchivedClass,
  isRestored,
  storageClassLabel,
  type ObjectDetail,
  type ObjectVersion,
} from "@/lib/api"
import { formatBytes, formatDateTime, formatEtag, formatNumber, formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"

const ACL_OPTIONS = [
  { value: "private", label: "私有（仅所有者）" },
  { value: "public-read", label: "公开读" },
  { value: "public-read-write", label: "公开读写" },
]

/** 对象详情抽屉：概览 / 标签 / 版本 / 权限 / 存储。 */
export function ObjectInspector({
  bucket,
  objectKey,
  refreshNonce = 0,
  open,
  onOpenChange,
  onChanged,
  onShare,
  onPreview,
  onEdit,
}: {
  bucket: string
  objectKey: string | null
  refreshNonce?: number
  open: boolean
  onOpenChange: (o: boolean) => void
  onChanged: () => void
  onShare: (key: string) => void
  onPreview: (key: string) => void
  onEdit: (key: string) => void
}) {
  const detail = useAsync(
    () => (objectKey ? bucketApi.object(bucket, objectKey) : Promise.resolve(null)),
    [bucket, objectKey, refreshNonce],
    { enabled: !!objectKey && open },
  )
  const obj = detail.data && detail.data.key === objectKey ? (detail.data as ObjectDetail) : null
  const refreshAll = () => {
    detail.reload()
    onChanged()
  }

  const isTextLike = obj ? /^(text\/|application\/(json|xml|javascript|x-yaml))/.test(obj.content_type) : false
  const isImage = obj ? obj.content_type.startsWith("image/") : false
  const isQueryable = obj
    ? /^(text\/csv|application\/json|text\/tab-separated-values)/.test(obj.content_type) ||
      /\.(csv|json|tsv)$/i.test(obj.key)
    : false
  const archived = obj ? isArchivedClass(obj.storage_class) : false
  const restored = obj ? isRestored(obj) : false
  const [transformOpen, setTransformOpen] = React.useState(false)
  const [selectOpen, setSelectOpen] = React.useState(false)

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        >
          <SheetHeader className="border-b border-[var(--line)] p-3.5 pb-2.5">
            <div className="flex items-start gap-3 pr-8">
              {obj ? <FileIconBadge name={obj.key} contentType={obj.content_type} size="lg" /> : null}
              <div className="min-w-0 flex-1">
                <SheetTitle className="text-[14px] break-all">{obj?.key ?? objectKey ?? "对象"}</SheetTitle>
                <SheetDescription className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                  {obj ? (
                    <>
                      <span>{formatBytes(obj.size)}</span>
                      <span>·</span>
                      <span>{obj.content_type || "application/octet-stream"}</span>
                      {archived ? (
                        <Badge variant={restored ? "secondary" : "outline"} className="gap-1 text-[10px]">
                          <SnowflakeIcon className="size-3" />
                          {restored ? "已解冻" : "归档未解冻"}
                        </Badge>
                      ) : null}
                    </>
                  ) : (
                    "加载中…"
                  )}
                </SheetDescription>
              </div>
            </div>

            {obj ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-2">
                <Button size="sm" variant="outline" onClick={() => onPreview(obj.key)}>
                  <FileTextIcon className="size-3.5" />
                  预览
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={archived && !restored}
                  onClick={() => void bucketApi.download(bucket, obj.key).catch((e) => toast.error(e.message))}
                >
                  <DownloadIcon className="size-3.5" />
                  下载
                </Button>
                <Button size="sm" variant="outline" onClick={() => onShare(obj.key)}>
                  <Share2Icon className="size-3.5" />
                  分享
                </Button>
                {isTextLike ? (
                  <Button size="sm" variant="ghost" onClick={() => onEdit(obj.key)}>
                    <PencilIcon className="size-3.5" />
                    在线编辑
                  </Button>
                ) : null}
                {isImage ? (
                  <Button size="sm" variant="ghost" onClick={() => setTransformOpen(true)}>
                    <PencilIcon className="size-3.5" />
                    图片处理
                  </Button>
                ) : null}
                {isQueryable ? (
                  <Button size="sm" variant="ghost" onClick={() => setSelectOpen(true)}>
                    <FileTextIcon className="size-3.5" />
                    SQL 查询
                  </Button>
                ) : null}
              </div>
            ) : null}
          </SheetHeader>

          <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-5">
            {detail.error ? (
              <p className="py-10 text-center text-[12px] text-[var(--rose)]">{detail.error.message}</p>
            ) : detail.initialLoading || !obj ? (
              <LoadingRows rows={5} className="mt-4 border-0 shadow-none" />
            ) : (
              <Tabs defaultValue="overview" className="gap-4 pt-3">
                <TabsList className="no-scrollbar max-w-full justify-start overflow-x-auto">
                  <TabsTrigger value="overview">
                    <InfoIcon />
                    概览
                  </TabsTrigger>
                  <TabsTrigger value="tags">
                    <TagIcon />
                    标签
                  </TabsTrigger>
                  <TabsTrigger value="versions">
                    <HistoryIcon />
                    版本
                  </TabsTrigger>
                  <TabsTrigger value="access">
                    <ShieldIcon />
                    权限
                  </TabsTrigger>
                  <TabsTrigger value="storage">
                    <SnowflakeIcon />
                    存储
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="overview">
                  <OverviewTab bucket={bucket} obj={obj} />
                </TabsContent>
                <TabsContent value="tags">
                  <TagsTab bucket={bucket} obj={obj} onChanged={refreshAll} />
                </TabsContent>
                <TabsContent value="versions">
                  <VersionsTab bucket={bucket} obj={obj} onChanged={refreshAll} />
                </TabsContent>
                <TabsContent value="access">
                  <AccessTab bucket={bucket} obj={obj} onChanged={refreshAll} />
                </TabsContent>
                <TabsContent value="storage">
                  <StorageTab bucket={bucket} obj={obj} onChanged={refreshAll} />
                </TabsContent>
              </Tabs>
            )}
          </div>
        </SheetContent>
      </Sheet>
      {objectKey ? (
        <ImageTransformDialog
          key={`transform-${objectKey}`}
          bucket={bucket}
          objectKey={objectKey}
          open={transformOpen}
          onOpenChange={setTransformOpen}
          onDone={refreshAll}
        />
      ) : null}
      {objectKey ? (
        <SelectDialog
          key={`select-${objectKey}`}
          bucket={bucket}
          objectKey={objectKey}
          open={selectOpen}
          onOpenChange={setSelectOpen}
        />
      ) : null}
    </>
  )
}

function ImageTransformDialog({
  bucket,
  objectKey,
  open,
  onOpenChange,
  onDone,
}: {
  bucket: string
  objectKey: string
  open: boolean
  onOpenChange: (o: boolean) => void
  onDone: () => void
}) {
  const [op, setOp] = React.useState<"resize" | "compress" | "crop">("resize")
  const [width, setWidth] = React.useState("")
  const [height, setHeight] = React.useState("")
  const [quality, setQuality] = React.useState("80")
  const [saving, setSaving] = React.useState(false)

  const submit = async () => {
    setSaving(true)
    try {
      const res = await bucketApi.imageTransform(bucket, {
        key: objectKey,
        op,
        width: width ? Number(width) : undefined,
        height: height ? Number(height) : undefined,
        quality: quality ? Number(quality) : undefined,
      })
      toast.success(`已生成 ${res.key}`)
      onOpenChange(false)
      onDone()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "图片处理失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>图片处理</DialogTitle>
          <DialogDescription className="break-all">{objectKey}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <FormSelect
            label="操作"
            value={op}
            onChange={(v) => setOp(v as "resize" | "compress" | "crop")}
            options={[
              { label: "缩放到指定尺寸", value: "resize" },
              { label: "压缩", value: "compress" },
              { label: "裁剪", value: "crop" },
            ]}
          />
          <div className="grid grid-cols-2 gap-3">
            <FormInput label="宽度（px）" value={width} onChange={setWidth} type="number" />
            <FormInput label="高度（px）" value={height} onChange={setHeight} type="number" disabled={op === "compress"} />
          </div>
          {op === "compress" ? (
            <FormInput label="质量（1-100）" value={quality} onChange={setQuality} type="number" />
          ) : null}
          <p className="text-[10.5px] text-[var(--ink-3)]">将生成新对象，原对象保持不变。</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {saving ? "处理中…" : "开始处理"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SelectDialog({
  bucket,
  objectKey,
  open,
  onOpenChange,
}: {
  bucket: string
  objectKey: string
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [sql, setSql] = React.useState(
    "SELECT * FROM s3object WHERE size > 0 ORDER BY size DESC LIMIT 20",
  )
  const [result, setResult] = React.useState<{ columns: string[]; rows: unknown[][]; row_count: number; truncated: boolean } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [running, setRunning] = React.useState(false)
  const run = async () => {
    setRunning(true)
    setError(null)
    try {
      setResult(await bucketApi.select(bucket, objectKey, sql))
    } catch (e) {
      setError(e instanceof Error ? e.message : "查询失败")
    } finally {
      setRunning(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>S3 Select 查询</DialogTitle>
          <DialogDescription className="break-all">{objectKey}</DialogDescription>
        </DialogHeader>
        <Textarea
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          className="h-24 resize-none rounded-[10px] font-mono text-[11px]"
          spellCheck={false}
          placeholder="SELECT * FROM s3object WHERE col = 'x' ORDER BY col LIMIT 20"
        />
        <p className="-mt-1 text-[10.5px] leading-5 text-[var(--ink-3)]">
          支持自动识别 CSV / TSV / JSON / NDJSON（含 .gz 压缩）；SQL 支持 WHERE/AND/OR/NOT、IN、BETWEEN、LIKE/ILIKE、IS NULL、GROUP BY、ORDER BY、LIMIT/OFFSET、DISTINCT 以及 COUNT/SUM/AVG/MIN/MAX 与 LOWER/UPPER/TRIM/LENGTH/COALESCE/CONCAT/ABS。
        </p>
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => void run()} disabled={running || !sql.trim()}>
            {running ? "查询中…" : "执行查询"}
          </Button>
          {error ? <span className="text-[11.5px] text-[var(--rose)]">{error}</span> : null}
        </div>
        {result ? (
          <div className="max-h-64 overflow-auto rounded-xl border border-[var(--line)]">
            <table className="w-full text-[11px]">
              <thead className="bg-[var(--surface-2)] text-left">
                <tr>
                  {result.columns.map((c) => (
                    <th key={c} className="px-2 py-1.5 font-mono font-medium">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, i) => (
                  <tr key={i} className="border-t border-[var(--line)]">
                    {row.map((cell, j) => (
                      <td key={j} className="px-2 py-1.5 font-mono">
                        {typeof cell === "object" ? JSON.stringify(cell) : String(cell ?? "")}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="p-2 text-[10.5px] text-[var(--ink-3)]">
              共 {result.row_count} 行{result.truncated ? "（结果已截断）" : ""}
            </p>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-[var(--line)] py-2 text-[12px] last:border-0">
      <span className="shrink-0 text-[var(--ink-3)]">{label}</span>
      <span className="min-w-0 text-right break-all">{children}</span>
    </div>
  )
}

function OverviewTab({ bucket, obj }: { bucket: string; obj: ObjectDetail }) {
  const exif = useAsync(() => bucketApi.exif(bucket, obj.key), [bucket, obj.key], {
    enabled: obj.content_type.startsWith("image/"),
  })

  return (
    <div className="flex flex-col">
      <Row label="键">
        <span className="font-mono text-[11px]">{obj.key}</span>
      </Row>
      <Row label="大小">{formatBytes(obj.size)}</Row>
      <Row label="类型">{obj.content_type || "—"}</Row>
      <Row label="ETag">
        <span className="font-mono text-[11px]">{formatEtag(obj.etag)}</span>
        <CopyButton value={obj.etag} className="ml-1 inline-flex align-middle" />
      </Row>
      <Row label="最后修改">{formatDateTime(obj.last_modified)}</Row>
      <Row label="存储级别">{storageClassLabel(obj.storage_class)}</Row>
      <Row label="加密">{obj.encrypted ? "SSE（AES-256-GCM）" : "未加密"}</Row>
      <Row label="ACL">{obj.acl ?? "private"}</Row>
      {obj.version_id ? (
        <Row label="版本 ID">
          <span className="font-mono text-[11px]">{obj.version_id.slice(0, 16)}…</span>
        </Row>
      ) : null}
      {obj.restore_until ? <Row label="解冻至">{formatDateTime(obj.restore_until)}</Row> : null}
      {obj.retain_until ? <Row label="保留至">{formatDateTime(obj.retain_until)}</Row> : null}
      {obj.legal_hold ? <Row label="法律保全">已开启</Row> : null}

      {obj.metadata && Object.keys(obj.metadata).length > 0 ? (
        <>
          <Separator className="my-3" />
          <p className="mb-1 text-[10.5px] font-medium text-[var(--ink-3)]">自定义元数据</p>
          {Object.entries(obj.metadata).map(([k, v]) => (
            <Row key={k} label={<span className="font-mono text-[11px]">{k}</span>}>
              <span className="font-mono text-[11px]">{v}</span>
            </Row>
          ))}
        </>
      ) : null}

      {exif.data ? (
        <>
          <Separator className="my-3" />
          <p className="mb-1 text-[10.5px] font-medium text-[var(--ink-3)]">图片信息</p>
          <Row label="尺寸">
            {exif.data.width ?? "?"} × {exif.data.height ?? "?"}
          </Row>
          {exif.data.format ? <Row label="格式">{exif.data.format}</Row> : null}
          {exif.data.exif
            ? Object.entries(exif.data.exif)
                .slice(0, 12)
                .map(([k, v]) => (
                  <Row key={k} label={<span className="font-mono text-[11px]">{k}</span>}>
                    <span className="font-mono text-[11px]">{String(v)}</span>
                  </Row>
                ))
            : null}
        </>
      ) : null}
    </div>
  )
}

function TagsTab({ bucket, obj, onChanged }: { bucket: string; obj: ObjectDetail; onChanged: () => void }) {
  const [tags, setTags] = React.useState<{ key: string; value: string }[]>([])
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    setTags(Object.entries(obj.tags ?? {}).map(([key, value]) => ({ key, value: String(value) })))
  }, [obj])

  const save = async () => {
    const map: Record<string, string> = {}
    for (const t of tags) {
      if (!t.key.trim()) continue
      map[t.key.trim()] = t.value
    }
    setSaving(true)
    try {
      await bucketApi.setTags(bucket, obj.key, map)
      toast.success("标签已保存")
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {tags.map((tag, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input
            value={tag.key}
            placeholder="键"
            className="h-9 w-2/5 rounded-[10px] font-mono text-[11px]"
            onChange={(e) => setTags((prev) => prev.map((t, j) => (j === i ? { ...t, key: e.target.value } : t)))}
          />
          <Input
            value={tag.value}
            placeholder="值"
            className="h-9 flex-1 rounded-[10px] font-mono text-[11px]"
            onChange={(e) => setTags((prev) => prev.map((t, j) => (j === i ? { ...t, value: e.target.value } : t)))}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="移除标签"
            onClick={() => setTags((prev) => prev.filter((_, j) => j !== i))}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      ))}

      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={tags.length >= 10}
          onClick={() => setTags((prev) => [...prev, { key: "", value: "" }])}
        >
          <PlusIcon className="size-3.5" />
          添加标签
        </Button>
        <Button size="sm" onClick={() => void save()} disabled={saving} className="ml-auto">
          {saving ? "保存中…" : "保存"}
        </Button>
      </div>
    </div>
  )
}

const VERSION_PAGE_SIZE = 10

function VersionsTab({ bucket, obj, onChanged }: { bucket: string; obj: ObjectDetail; onChanged: () => void }) {
  const [page, setPage] = React.useState(0)
  const versions = useAsync(
    () => bucketApi.versions(bucket, obj.key, VERSION_PAGE_SIZE, page * VERSION_PAGE_SIZE),
    [bucket, obj.key, page],
  )
  const [busy, setBusy] = React.useState<string | null>(null)
  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const [comparePair, setComparePair] = React.useState<{ v1: ObjectVersion; v2: ObjectVersion } | null>(null)

  React.useEffect(() => {
    setSelected(new Set())
  }, [bucket, obj.key, page])

  const list = versions.data?.items ?? []
  const selectedVersions = list.filter((v) => v.version_id && selected.has(v.version_id) && !v.is_delete_marker)

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(okMsg)
    try {
      await fn()
      toast.success(okMsg)
      versions.reload()
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败")
    } finally {
      setBusy(null)
    }
  }

  const toggle = (vid: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(vid)) next.delete(vid)
      else next.add(vid)
      return next
    })

  const batchRestore = async () => {
    const items = selectedVersions
      .filter((v) => v.version_id)
      .map((v) => ({ key: obj.key, version_id: v.version_id }))
    if (items.length === 0) return
    setBusy("批量恢复")
    try {
      const res = await bucketApi.batchRestoreVersions(bucket, items)
      if (res.errors.length > 0) {
        toast.warning(`已恢复 ${res.restored} 个版本，${res.errors.length} 个失败`)
      } else {
        toast.success(`已恢复 ${res.restored} 个版本为当前对象`)
      }
      setSelected(new Set())
      versions.reload()
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "批量恢复失败")
    } finally {
      setBusy(null)
    }
  }

  if (versions.initialLoading) return <LoadingRows rows={3} className="border-0 shadow-none" />
  if (versions.error) return <p className="py-6 text-center text-[12px] text-[var(--rose)]">{versions.error.message}</p>

  if (list.length === 0) {
    return <p className="py-8 text-center text-[12px] text-[var(--ink-3)]">该对象没有历史版本（版本控制未开启）</p>
  }

  const canCompare = selectedVersions.length === 2

  return (
    <div className="flex flex-col gap-2">
      {selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2">
          <span className="text-[11.5px] text-[var(--ink-2)]">已选择 {selectedVersions.length} 个版本</span>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={busy !== null || selectedVersions.length === 0}
              onClick={() => void batchRestore()}
            >
              <RotateCcwIcon className="size-3" />
              批量恢复
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canCompare}
              title={canCompare ? "对比选中的两个版本" : "请选择恰好两个非删除标记版本"}
              onClick={() => {
                if (selectedVersions.length === 2) {
                  setComparePair({ v1: selectedVersions[0], v2: selectedVersions[1] })
                }
              }}
            >
              <GitCompareArrowsIcon className="size-3" />
              版本对比
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setSelected(new Set())}>
              取消选择
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-[10.5px] text-[var(--ink-3)]">勾选版本可批量恢复，或选择两个版本对比内容与元数据差异。</p>
      )}

      {list.map((v: ObjectVersion, i) => (
        <div
          key={v.version_id ?? i}
          className={cn(
            "flex items-center gap-3 rounded-xl border border-[var(--line)] p-3",
            v.is_latest && "border-[var(--brand)]/30 bg-[var(--brand-soft)]/40",
          )}
        >
          <Checkbox
            checked={!!v.version_id && selected.has(v.version_id)}
            disabled={v.is_delete_marker || !v.version_id}
            onCheckedChange={() => v.version_id && toggle(v.version_id)}
            aria-label={`选择版本 ${v.version_id}`}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate font-mono text-[11px]">{(v.version_id ?? "—").slice(0, 12)}…</span>
              {v.is_latest ? <Badge variant="secondary" className="text-[10px]">当前</Badge> : null}
              {v.is_delete_marker ? <Badge variant="destructive" className="text-[10px]">删除标记</Badge> : null}
            </div>
            <p className="mt-1 text-[10.5px] text-[var(--ink-3)]">
              {formatBytes(v.size)} · {formatRelative(v.last_modified)}
            </p>
          </div>
          {!v.is_delete_marker ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="下载此版本"
              onClick={() => void bucketApi.download(bucket, obj.key, v.version_id).catch((e) => toast.error(e.message))}
            >
              <DownloadIcon className="size-3.5" />
            </Button>
          ) : null}
          {!v.is_latest && !v.is_delete_marker ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="恢复此版本"
              disabled={busy !== null}
              onClick={() => void act(() => bucketApi.restoreVersion(bucket, obj.key, v.version_id), "已恢复为当前版本")}
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="删除此版本"
            disabled={busy !== null}
            onClick={() => void act(() => bucketApi.deleteVersion(bucket, obj.key, v.version_id), "版本已删除")}
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        </div>
      ))}
      <PaginationBar
        page={page}
        pageSize={VERSION_PAGE_SIZE}
        total={versions.data?.total ?? 0}
        onPageChange={setPage}
        className="mt-2"
      />

      <VersionCompareDialog
        bucket={bucket}
        keyName={obj.key}
        pair={comparePair}
        onOpenChange={(o) => !o && setComparePair(null)}
      />
    </div>
  )
}

function VersionCompareDialog({
  bucket,
  keyName,
  pair,
  onOpenChange,
}: {
  bucket: string
  keyName: string
  pair: { v1: ObjectVersion; v2: ObjectVersion } | null
  onOpenChange: (o: boolean) => void
}) {
  const compare = useAsync(
    () =>
      pair
        ? bucketApi.compareVersions(bucket, keyName, pair.v1.version_id, pair.v2.version_id)
        : Promise.resolve(null),
    [bucket, keyName, pair?.v1.version_id, pair?.v2.version_id],
    { enabled: !!pair },
  )
  const data =
    compare.data &&
    pair &&
    String(compare.data.v1.version_id ?? "") === pair.v1.version_id &&
    String(compare.data.v2.version_id ?? "") === pair.v2.version_id
      ? compare.data
      : null
  return (
    <Dialog open={!!pair} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>版本对比</DialogTitle>
          <DialogDescription className="break-all">
            {keyName} · {pair?.v1.version_id.slice(0, 12)}… ↔ {pair?.v2.version_id.slice(0, 12)}…
          </DialogDescription>
        </DialogHeader>
        {compare.error && !data ? (
          <p className="text-[12px] text-[var(--rose)]">{compare.error.message}</p>
        ) : !data ? (
          <div className="h-40 animate-pulse rounded-xl bg-[var(--surface-3)]" />
        ) : (
          <div className="flex max-h-[62vh] flex-col gap-3 overflow-y-auto text-[12px]">
            <div className="grid gap-2">
              <p className="text-[11px] font-medium text-[var(--ink-2)]">元数据差异</p>
              {data.changes.length === 0 ? (
                <p className="text-[11.5px] text-[var(--ink-3)]">元数据完全一致</p>
              ) : (
                <div className="overflow-hidden rounded-xl border border-[var(--line)]">
                  {data.changes.map((c, i) => (
                    <div key={i} className="grid grid-cols-[110px_1fr] gap-2 border-b border-[var(--line)] px-3 py-2 last:border-0">
                      <span className="font-mono text-[11px] text-[var(--ink-3)]">{c.field}</span>
                      <span className="min-w-0 font-mono text-[10.5px] break-all">
                        <span className="text-[var(--rose)]">{JSON.stringify(c.left)}</span>
                        <span className="mx-1.5 text-[var(--ink-3)]">→</span>
                        <span className="text-[var(--brand-strong)] dark:text-[var(--brand)]">{JSON.stringify(c.right)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-[11px] font-medium text-[var(--ink-2)]">内容差异</p>
              {data.content.same ? (
                <p className="text-[11.5px] text-[var(--ink-3)]">两个版本的内容完全一致</p>
              ) : !data.content.comparable ? (
                <p className="text-[11.5px] text-[var(--ink-3)]">
                  {data.content.reason ?? "无法对比内容"}
                </p>
              ) : data.content.text && data.content.diff.length > 0 ? (
                <div className="max-h-72 overflow-auto rounded-xl border border-[var(--line)] bg-[var(--surface-2)] font-mono text-[11px] leading-relaxed">
                  {data.content.diff.map((line, i) => (
                    <div
                      key={i}
                      className={cn(
                        "flex gap-2 px-2.5 py-0.5 whitespace-pre-wrap break-all",
                        line.op === "add" && "bg-[var(--brand-soft)]/60 text-[var(--brand-strong)] dark:text-[var(--brand)]",
                        line.op === "del" && "bg-[var(--rose-soft)]/60 text-[var(--rose)]",
                        line.op === "info" && "text-[var(--ink-3)]",
                      )}
                    >
                      <span className="w-4 shrink-0 select-none text-center text-[var(--ink-3)]">
                        {line.op === "add" ? "+" : line.op === "del" ? "-" : line.op === "same" ? " " : "i"}
                      </span>
                      <span className="min-w-0 flex-1">{line.text}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11.5px] text-[var(--ink-3)]">
                  {data.content.reason ?? "二进制内容不同"}
                </p>
              )}
              {data.content.diff_truncated ? (
                <p className="text-[10.5px] text-[var(--amber)]">差异过大，结果已截断。</p>
              ) : null}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AccessTab({ bucket, obj, onChanged }: { bucket: string; obj: ObjectDetail; onChanged: () => void }) {
  const [acl, setAcl] = React.useState(obj.acl ?? "private")
  const [legalHold, setLegalHold] = React.useState(!!obj.legal_hold)
  const [retainUntil, setRetainUntil] = React.useState(obj.retain_until ? obj.retain_until.slice(0, 10) : "")
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    setAcl(obj.acl ?? "private")
    setLegalHold(!!obj.legal_hold)
    setRetainUntil(obj.retain_until ? obj.retain_until.slice(0, 10) : "")
  }, [obj])

  const saveAcl = async (value: string) => {
    const previous = acl
    setAcl(value)
    try {
      await bucketApi.setAcl(bucket, obj.key, value)
      toast.success("ACL 已更新")
      onChanged()
    } catch (e) {
      setAcl(previous)
      toast.error(e instanceof Error ? e.message : "更新失败")
    }
  }

  const saveLock = async () => {
    setSaving(true)
    try {
      await bucketApi.objectLock(bucket, obj.key, {
        retain_until: retainUntil ? new Date(`${retainUntil}T00:00:00Z`).toISOString() : null,
        legal_hold: legalHold,
      })
      toast.success("对象锁已更新")
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "更新失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <FormSelect label="访问控制列表（ACL）" value={acl} onChange={(v) => void saveAcl(v)} options={ACL_OPTIONS} />

      <Separator />

      <div className="flex flex-col gap-3">
        <p className="flex items-center gap-1.5 text-[12px] font-medium">
          <LockIcon className="size-3.5 text-[var(--ink-3)]" />
          对象锁
        </p>
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] px-3 py-2.5">
          <span className="text-[12px] text-[var(--ink-2)]">法律保全</span>
          <Switch checked={legalHold} onCheckedChange={setLegalHold} />
        </div>
        <DatePicker
          label="保留到期日（UTC）"
          value={retainUntil}
          onChange={setRetainUntil}
          placeholder="不设置"
        />
        <Button size="sm" onClick={() => void saveLock()} disabled={saving} className="self-start">
          {saving ? "保存中…" : "保存对象锁"}
        </Button>
      </div>
    </div>
  )
}

function StorageTab({ bucket, obj, onChanged }: { bucket: string; obj: ObjectDetail; onChanged: () => void }) {
  const [cls, setCls] = React.useState(obj.storage_class ?? "STANDARD")
  const [days, setDays] = React.useState("1")
  const [busy, setBusy] = React.useState(false)
  const replication = useAsync(() => bucketApi.replicationStatus(bucket, obj.key), [bucket, obj.key])

  React.useEffect(() => setCls(obj.storage_class ?? "STANDARD"), [obj])

  const changeClass = async (value: string) => {
    const previous = cls
    setCls(value)
    setBusy(true)
    try {
      await bucketApi.storageClass(bucket, obj.key, value)
      toast.success("存储级别已更新")
      onChanged()
    } catch (e) {
      setCls(previous)
      toast.error(e instanceof Error ? e.message : "更新失败")
    } finally {
      setBusy(false)
    }
  }

  const restore = async () => {
    setBusy(true)
    try {
      await bucketApi.restoreObject(bucket, obj.key, Number(days) || 1)
      toast.success("已提交解冻请求")
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "解冻失败")
    } finally {
      setBusy(false)
    }
  }

  const archived = isArchivedClass(cls)

  return (
    <div className="flex flex-col gap-4">
      <FormSelect
        label="存储级别"
        value={cls}
        onChange={(v) => void changeClass(v)}
        disabled={busy}
        options={[
          { label: "标准（STANDARD）", value: "STANDARD" },
          { label: "标准不频繁访问（STANDARD_IA）", value: "STANDARD_IA" },
          { label: "单区不频繁访问（ONEZONE_IA）", value: "ONEZONE_IA" },
          { label: "归档即时检索（GLACIER_IR）", value: "GLACIER_IR" },
          { label: "归档（GLACIER）", value: "GLACIER" },
          { label: "深度归档（DEEP_ARCHIVE）", value: "DEEP_ARCHIVE" },
        ]}
      />

      {archived ? (
        <div className="flex flex-col gap-3 rounded-xl border border-[var(--line)] p-3">
          <p className="flex items-center gap-1.5 text-[12px] font-medium">
            <SnowflakeIcon className="size-4 text-[var(--ink-3)]" />
            解冻
          </p>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={1}
              max={3650}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              className="h-9 w-24 rounded-[10px]"
            />
            <span className="text-[12px] text-[var(--ink-3)]">天内可读</span>
            <Button size="sm" className="ml-auto" onClick={() => void restore()} disabled={busy}>
              {busy ? "提交中…" : "解冻"}
            </Button>
          </div>
          {obj.restore_until ? (
            <p className="text-[10.5px] text-[var(--ink-3)]">当前解冻有效期至 {formatDateTime(obj.restore_until)}</p>
          ) : null}
        </div>
      ) : null}

      <Separator />

      <div className="flex flex-col gap-2">
        <p className="text-[12px] font-medium">复制状态</p>
        {replication.initialLoading ? (
          <p className="text-[12px] text-[var(--ink-3)]">加载中…</p>
        ) : replication.error ? (
          <p className="text-[12px] text-[var(--ink-3)]">未配置复制或无法获取状态</p>
        ) : replication.data?.replicated ? (
          <div className="flex flex-col gap-1 text-[12px]">
            <span className="flex items-center gap-1.5 text-[var(--brand-strong)] dark:text-[var(--brand)]">
              <CheckIcon className="size-3.5" />
              已复制到 {replication.data.target_bucket ?? "目标桶"}
            </span>
            <span className="text-[10.5px] text-[var(--ink-3)]">{formatDateTime(replication.data.replicated_at)}</span>
          </div>
        ) : (
          <p className="text-[12px] text-[var(--ink-3)]">尚未复制</p>
        )}
      </div>
    </div>
  )
}

/** 在线文本编辑对话框。 */
export function TextEditorDialog({
  bucket,
  objectKey,
  open,
  onOpenChange,
  onSaved,
}: {
  bucket: string
  objectKey: string | null
  open: boolean
  onOpenChange: (o: boolean) => void
  onSaved: () => void
}) {
  const content = useAsync(
    () => (objectKey ? bucketApi.content(bucket, objectKey) : Promise.resolve(null)),
    [bucket, objectKey],
    { enabled: !!objectKey && open },
  )
  const [text, setText] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const current = content.data && content.data.key === objectKey ? content.data : null

  React.useEffect(() => {
    if (current) setText(current.content)
  }, [current])

  const save = async () => {
    if (!objectKey) return
    setSaving(true)
    try {
      await bucketApi.saveContent(bucket, objectKey, text)
      toast.success("已保存")
      onOpenChange(false)
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="break-all">{objectKey}</DialogTitle>
          <DialogDescription>
            {current ? `${formatNumber(current.size)} 字节 · ${current.content_type}` : "读取中…"}
          </DialogDescription>
        </DialogHeader>

        {content.error ? (
          <p className="py-8 text-center text-[12px] text-[var(--rose)]">{content.error.message}</p>
        ) : !current ? (
          <div className="h-64 animate-pulse rounded-xl bg-[var(--surface-3)]" />
        ) : (
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-[52vh] resize-none rounded-xl font-mono text-[11px] leading-relaxed"
            spellCheck={false}
          />
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={() => void save()} disabled={saving || !current}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
