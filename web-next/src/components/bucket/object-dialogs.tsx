import * as React from "react"
import { toast } from "sonner"
import { Link2Icon, Loader2Icon } from "lucide-react"
import { CopyButton } from "@/components/common/copy-button"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { buckets as bucketApi } from "@/lib/api"
import { formatDateTime } from "@/lib/format"

const EXPIRY = [
  { value: "3600", label: "1 小时" },
  { value: "21600", label: "6 小时" },
  { value: "86400", label: "1 天" },
  { value: "259200", label: "3 天" },
  { value: "604800", label: "7 天" },
]

/** 生成预签名分享链接。 */
export function ShareDialog({
  bucket,
  objectKey,
  open,
  onOpenChange,
}: {
  bucket: string
  objectKey: string | null
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [expires, setExpires] = React.useState("86400")
  const [url, setUrl] = React.useState<string | null>(null)
  const [expiresAt, setExpiresAt] = React.useState<number | null>(null)
  const [loading, setLoading] = React.useState(false)

  React.useEffect(() => {
    if (open) {
      setUrl(null)
      setExpiresAt(null)
    }
  }, [open, objectKey])

  const generate = async () => {
    if (!objectKey) return
    setLoading(true)
    try {
      const res = await bucketApi.presign(bucket, objectKey, Number(expires))
      const absolute = new URL(res.url, window.location.origin).toString()
      setUrl(absolute)
      setExpiresAt(res.expires_at)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "生成失败")
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>分享对象</DialogTitle>
          <DialogDescription className="break-all">{objectKey}</DialogDescription>
        </DialogHeader>

        <Field>
          <FieldLabel>有效期</FieldLabel>
          <Select
            items={EXPIRY.map((e) => ({ label: e.label, value: e.value }))}
            value={expires}
            onValueChange={(v) => setExpires(v as string)}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EXPIRY.map((e) => (
                <SelectItem key={e.value} value={e.value}>
                  {e.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        {url ? (
          <div className="animate-fade-up flex flex-col gap-2 rounded-xl border border-border/70 bg-muted/40 p-3">
            <p className="text-xs text-muted-foreground">有效期至 {expiresAt ? formatDateTime(expiresAt * 1000) : "—"}</p>
            <div className="flex items-center gap-2">
              <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              <CopyButton value={url} variant="outline" size="sm" label="复制链接" />
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button onClick={() => void generate()} disabled={loading}>
            {loading ? <Loader2Icon className="size-4 animate-spin" /> : <Link2Icon className="size-4" />}
            {url ? "重新生成" : "生成链接"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 通用的「输入目标键」对话框：重命名 / 移动 / 复制。 */
export function KeyDialog({
  open,
  onOpenChange,
  title,
  description,
  label = "目标路径",
  initialValue = "",
  submitText = "确定",
  placeholder,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  title: string
  description?: React.ReactNode
  label?: string
  initialValue?: string
  submitText?: string
  placeholder?: string
  onSubmit: (value: string) => Promise<void>
}) {
  const [value, setValue] = React.useState(initialValue)
  const [submitting, setSubmitting] = React.useState(false)

  React.useEffect(() => {
    if (open) setValue(initialValue)
  }, [open, initialValue])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const v = value.trim()
    if (!v) {
      toast.error("请输入目标路径")
      return
    }
    setSubmitting(true)
    try {
      await onSubmit(v)
      onOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription className="break-all">{description}</DialogDescription> : null}
          </DialogHeader>

          <Field>
            <FieldLabel htmlFor="target-key">{label}</FieldLabel>
            <Input
              id="target-key"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={placeholder}
              autoFocus
              className="font-mono text-xs"
            />
          </Field>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "处理中…" : submitText}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** 新建文件夹。 */
export function NewFolderDialog({
  open,
  onOpenChange,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onSubmit: (name: string) => Promise<void>
}) {
  return (
    <KeyDialog
      open={open}
      onOpenChange={onOpenChange}
      title="新建文件夹"
      label="文件夹名称"
      submitText="创建"
      placeholder="新建文件夹"
      onSubmit={async (name) => {
        const clean = name.replace(/^\/+|\/+$/g, "")
        await onSubmit(clean)
      }}
    />
  )
}
