import * as React from "react"
import { toast } from "sonner"
import { CheckIcon, DownloadIcon, FileTextIcon, HistoryIcon, InfoIcon, LockIcon, PencilIcon, PlusIcon, RotateCcwIcon, Share2Icon, ShieldIcon, SnowflakeIcon, TagIcon, Trash2Icon, XIcon } from "lucide-react"
import { CopyButton } from "@/components/common/copy-button"
import { FileIconBadge } from "@/components/common/file-icon"
import { LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { useAsync } from "@/hooks/use-async"
import { buckets as bucketApi, isArchivedClass, isRestored, storageClassLabel, type ObjectDetail, type ObjectVersion } from "@/lib/api"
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
  open,
  onOpenChange,
  onChanged,
  onShare,
  onPreview,
  onEdit,
}: {
  bucket: string
  objectKey: string | null
  open: boolean
  onOpenChange: (o: boolean) => void
  onChanged: () => void
  onShare: (key: string) => void
  onPreview: (key: string) => void
  onEdit: (key: string) => void
}) {
  const detail = useAsync(
    () => (objectKey ? bucketApi.object(bucket, objectKey) : Promise.resolve(null)),
    [bucket, objectKey],
    { enabled: !!objectKey && open },
  )
  // 切换对象时 useAsync 会保留上一个对象的数据直到新请求返回，这里按 key 过滤，避免短暂显示旧对象
  const obj = detail.data && detail.data.key === objectKey ? (detail.data as ObjectDetail) : null

  const isTextLike = obj ? /^(text\/|application\/(json|xml|javascript|x-yaml))/.test(obj.content_type) : false
  const archived = obj ? isArchivedClass(obj.storage_class) : false
  const restored = obj ? isRestored(obj) : false

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
        <SheetHeader className="border-b border-border/70 pb-3">
          <div className="flex items-start gap-3 pr-8">
            {obj ? <FileIconBadge name={obj.key} contentType={obj.content_type} size="lg" /> : null}
            <div className="min-w-0 flex-1">
              <SheetTitle className="break-all">{obj?.key ?? objectKey ?? "对象"}</SheetTitle>
              <SheetDescription className="mt-1 flex flex-wrap items-center gap-2">
                {obj ? (
                  <>
                    <span>{formatBytes(obj.size)}</span>
                    <span>·</span>
                    <span>{obj.content_type || "application/octet-stream"}</span>
                    {archived ? (
                      <Badge variant={restored ? "secondary" : "outline"} className="gap-1">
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
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <ButtonGroup>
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
              </ButtonGroup>
              {isTextLike ? (
                <Button size="sm" variant="ghost" onClick={() => onEdit(obj.key)}>
                  <PencilIcon className="size-3.5" />
                  在线编辑
                </Button>
              ) : null}
            </div>
          ) : null}
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {detail.error ? (
            <p className="py-10 text-center text-sm text-destructive">{detail.error.message}</p>
          ) : detail.initialLoading || !obj ? (
            <LoadingRows rows={5} className="pt-4" />
          ) : (
            <Tabs defaultValue="overview" className="gap-4 pt-3">
              <TabsList className="w-full gap-0.5 [&>[data-slot=tabs-trigger]]:gap-1 [&>[data-slot=tabs-trigger]]:px-1 [&>[data-slot=tabs-trigger]]:text-[13px]">
                <TabsTrigger value="overview">
                  <InfoIcon className="size-3.5" />
                  概览
                </TabsTrigger>
                <TabsTrigger value="tags">
                  <TagIcon className="size-3.5" />
                  标签
                </TabsTrigger>
                <TabsTrigger value="versions">
                  <HistoryIcon className="size-3.5" />
                  版本
                </TabsTrigger>
                <TabsTrigger value="access">
                  <ShieldIcon className="size-3.5" />
                  权限
                </TabsTrigger>
                <TabsTrigger value="storage">
                  <SnowflakeIcon className="size-3.5" />
                  存储
                </TabsTrigger>
              </TabsList>

              <TabsContent value="overview">
                <OverviewTab bucket={bucket} obj={obj} />
              </TabsContent>

              <TabsContent value="tags">
                <TagsTab bucket={bucket} obj={obj} onChanged={() => detail.reload()} />
              </TabsContent>

              <TabsContent value="versions">
                <VersionsTab bucket={bucket} obj={obj} onChanged={onChanged} />
              </TabsContent>

              <TabsContent value="access">
                <AccessTab bucket={bucket} obj={obj} onChanged={() => detail.reload()} />
              </TabsContent>

              <TabsContent value="storage">
                <StorageTab bucket={bucket} obj={obj} onChanged={() => detail.reload()} />
              </TabsContent>
            </Tabs>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-all text-right">{children}</span>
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
        <span className="font-mono text-xs">{obj.key}</span>
      </Row>
      <Row label="大小">{formatBytes(obj.size)}</Row>
      <Row label="类型">{obj.content_type || "—"}</Row>
      <Row label="ETag">
        <span className="font-mono text-xs">{formatEtag(obj.etag)}</span>
        <CopyButton value={obj.etag} className="ml-1 inline-flex align-middle" size="icon-xs" />
      </Row>
      <Row label="最后修改">{formatDateTime(obj.last_modified)}</Row>
      <Row label="存储级别">{storageClassLabel(obj.storage_class)}</Row>
      <Row label="加密">{obj.encrypted ? "SSE（AES-256-GCM）" : "未加密"}</Row>
      <Row label="ACL">{obj.acl ?? "private"}</Row>
      {obj.version_id ? (
        <Row label="版本 ID">
          <span className="font-mono text-xs">{obj.version_id.slice(0, 16)}…</span>
        </Row>
      ) : null}
      {obj.restore_until ? <Row label="解冻至">{formatDateTime(obj.restore_until)}</Row> : null}
      {obj.retain_until ? <Row label="保留至">{formatDateTime(obj.retain_until)}</Row> : null}
      {obj.legal_hold ? <Row label="法律保全">已开启</Row> : null}

      {obj.metadata && Object.keys(obj.metadata).length > 0 ? (
        <>
          <Separator className="my-2" />
          <p className="mb-1 text-xs font-medium text-muted-foreground">自定义元数据</p>
          {Object.entries(obj.metadata).map(([k, v]) => (
            <Row key={k} label={<span className="font-mono text-xs">{k}</span>}>
              <span className="font-mono text-xs">{v}</span>
            </Row>
          ))}
        </>
      ) : null}

      {exif.data ? (
        <>
          <Separator className="my-2" />
          <p className="mb-1 text-xs font-medium text-muted-foreground">图片信息</p>
          <Row label="尺寸">
            {exif.data.width ?? "?"} × {exif.data.height ?? "?"}
          </Row>
          {exif.data.format ? <Row label="格式">{exif.data.format}</Row> : null}
          {exif.data.exif
            ? Object.entries(exif.data.exif)
                .slice(0, 12)
                .map(([k, v]) => (
                  <Row key={k} label={<span className="font-mono text-xs">{k}</span>}>
                    <span className="font-mono text-xs">{String(v)}</span>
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
        <motion.div
          key={i}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: i * 0.03 }}
          className="flex items-center gap-2"
        >
          <Input
            value={tag.key}
            placeholder="键"
            className="w-2/5 font-mono text-xs"
            onChange={(e) => setTags((prev) => prev.map((t, j) => (j === i ? { ...t, key: e.target.value } : t)))}
          />
          <Input
            value={tag.value}
            placeholder="值"
            className="flex-1 font-mono text-xs"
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
        </motion.div>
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

function VersionsTab({ bucket, obj, onChanged }: { bucket: string; obj: ObjectDetail; onChanged: () => void }) {
  const versions = useAsync(() => bucketApi.versions(bucket, obj.key), [bucket, obj.key])
  const [busy, setBusy] = React.useState<string | null>(null)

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

  if (versions.initialLoading) return <LoadingRows rows={3} />
  if (versions.error) return <p className="py-6 text-center text-sm text-destructive">{versions.error.message}</p>

  const list = Array.isArray(versions.data) ? versions.data : []
  if (list.length === 0) {
    return <p className="py-8 text-center text-sm text-muted-foreground">该对象没有历史版本（版本控制未开启）</p>
  }

  return (
    <div className="flex flex-col gap-2">
      {list.map((v: ObjectVersion, i) => (
        <motion.div
          key={v.version_id ?? i}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: i * 0.03 }}
          className={cn(
            "flex items-center gap-3 rounded-xl border border-border/70 p-3",
            v.is_latest && "border-brand/30 bg-brand-soft/40",
          )}
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate font-mono text-xs">{(v.version_id ?? "—").slice(0, 12)}…</span>
              {v.is_latest ? <Badge variant="secondary">当前</Badge> : null}
              {v.is_delete_marker ? <Badge variant="destructive">删除标记</Badge> : null}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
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
        </motion.div>
      ))}
    </div>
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
    setAcl(value)
    try {
      await bucketApi.setAcl(bucket, obj.key, value)
      toast.success("ACL 已更新")
      onChanged()
    } catch (e) {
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
    <div className="flex flex-col gap-5">
      <Field>
        <FieldLabel>访问控制列表（ACL）</FieldLabel>
        <Select
          items={ACL_OPTIONS.map((o) => ({ label: o.label, value: o.value }))}
          value={acl}
          onValueChange={(v) => void saveAcl(v as string)}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACL_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Separator />

      <div className="flex flex-col gap-3">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <LockIcon className="size-3.5 text-muted-foreground" />
          对象锁
        </p>
        <Field orientation="horizontal">
          <FieldLabel htmlFor="legal-hold">法律保全</FieldLabel>
          <Switch id="legal-hold" checked={legalHold} onCheckedChange={setLegalHold} />
        </Field>
        <Field>
          <FieldLabel htmlFor="retain-until">保留到期日（UTC）</FieldLabel>
          <Input
            id="retain-until"
            type="date"
            value={retainUntil}
            onChange={(e) => setRetainUntil(e.target.value)}
          />
        </Field>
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
    setCls(value)
    setBusy(true)
    try {
      await bucketApi.storageClass(bucket, obj.key, value)
      toast.success("存储级别已更新")
      onChanged()
    } catch (e) {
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
    <div className="flex flex-col gap-5">
      <Field>
        <FieldLabel>存储级别</FieldLabel>
        <Select
          items={[
            { label: "标准（STANDARD）", value: "STANDARD" },
            { label: "归档（GLACIER）", value: "GLACIER" },
          ]}
          value={cls}
          onValueChange={(v) => void changeClass(v as string)}
          disabled={busy}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="STANDARD">标准（STANDARD）</SelectItem>
            <SelectItem value="GLACIER">归档（GLACIER）</SelectItem>
          </SelectContent>
        </Select>
      </Field>

      {archived ? (
        <div className="flex flex-col gap-3 rounded-xl border border-border/70 p-3">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <SnowflakeIcon className="size-4 text-muted-foreground" />
            解冻
          </p>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={1}
              max={3650}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              className="w-24"
            />
            <span className="text-sm text-muted-foreground">天内可读</span>
            <Button size="sm" className="ml-auto" onClick={() => void restore()} disabled={busy}>
              {busy ? "提交中…" : "解冻"}
            </Button>
          </div>
          {obj.restore_until ? (
            <p className="text-xs text-muted-foreground">当前解冻有效期至 {formatDateTime(obj.restore_until)}</p>
          ) : null}
        </div>
      ) : null}

      <Separator />

      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">复制状态</p>
        {replication.initialLoading ? (
          <p className="text-sm text-muted-foreground">加载中…</p>
        ) : replication.error ? (
          <p className="text-sm text-muted-foreground">未配置复制或无法获取状态</p>
        ) : replication.data?.replicated ? (
          <div className="flex flex-col gap-1 text-sm">
            <span className="flex items-center gap-1.5 text-success">
              <CheckIcon className="size-3.5" />
              已复制到 {replication.data.target_bucket ?? "目标桶"}
            </span>
            <span className="text-xs text-muted-foreground">{formatDateTime(replication.data.replicated_at)}</span>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">尚未复制</p>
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

  React.useEffect(() => {
    if (content.data) setText(content.data.content)
  }, [content.data])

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
            {content.data ? `${formatNumber(content.data.size)} 字节 · ${content.data.content_type}` : "读取中…"}
          </DialogDescription>
        </DialogHeader>

        {content.error ? (
          <p className="py-8 text-center text-sm text-destructive">{content.error.message}</p>
        ) : content.initialLoading ? (
          <div className="h-64 animate-shimmer rounded-lg bg-muted/40" />
        ) : (
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-[52vh] resize-none font-mono text-xs leading-relaxed"
            spellCheck={false}
          />
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={() => void save()} disabled={saving || content.initialLoading}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
