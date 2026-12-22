import * as React from "react"
import { toast } from "sonner"
import { Link2Icon, Loader2Icon } from "lucide-react"

import { CopyButton, FormInput, FormSelect } from "@/components/design"
import { QrCode } from "@/components/qr-code"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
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
  const [password, setPassword] = React.useState("")
  const [note, setNote] = React.useState("")
  const [maxDownloads, setMaxDownloads] = React.useState("")
  const [url, setUrl] = React.useState<string | null>(null)
  const [expiresAt, setExpiresAt] = React.useState<number | null>(null)
  const [loading, setLoading] = React.useState(false)

  React.useEffect(() => {
    if (open) {
      setUrl(null)
      setExpiresAt(null)
      setPassword("")
      setNote("")
      setMaxDownloads("")
    }
  }, [open, objectKey])

  const generate = async () => {
    if (!objectKey) return
    setLoading(true)
    try {
      const max = maxDownloads.trim() ? Number(maxDownloads) : undefined
      if (max !== undefined && (!Number.isFinite(max) || max < 1)) {
        toast.error("下载次数限制必须为正整数")
        return
      }
      const res = await bucketApi.presign(bucket, objectKey, Number(expires), {
        password: password.trim() ? password : undefined,
        max_downloads: max,
        note: note.trim() || undefined,
      })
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

        <div className="flex flex-col gap-3">
          <FormSelect label="有效期" value={expires} onChange={setExpires} options={EXPIRY} />
          <FormInput label="备注名称（可选）" value={note} onChange={setNote} placeholder="例如：给客户的合同附件" />
          <div className="grid gap-3 sm:grid-cols-2">
            <FormInput
              label="访问密码（可选）"
              value={password}
              onChange={setPassword}
              type="password"
              placeholder="留空则无需密码"
            />
            <FormInput
              label="下载次数限制（可选）"
              value={maxDownloads}
              onChange={setMaxDownloads}
              type="number"
              min="1"
              placeholder="不限"
            />
          </div>
        </div>

        {url ? (
          <div className="animate-fade-up flex flex-col gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3">
            <div className="flex flex-col gap-2">
              <p className="text-[10.5px] text-[var(--ink-3)]">
                有效期至 {expiresAt ? formatDateTime(expiresAt * 1000) : "—"}
                {password.trim() ? " · 已设置访问密码" : ""}
                {maxDownloads.trim() ? ` · 最多下载 ${maxDownloads} 次` : ""}
              </p>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={url}
                  className="h-9 rounded-[10px] font-mono text-[11px]"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <CopyButton value={url} variant="outline" size="sm" label="复制链接" />
              </div>
            </div>
            <div className="flex items-center gap-3">
              <QrCode value={url} size={112} className="shrink-0 border border-[var(--line)]" />
              <p className="text-[10.5px] leading-5 text-[var(--ink-3)]">
                扫描二维码即可访问分享链接。设置了访问密码时，请将密码单独告知访问者；密码已包含在当前链接中。
              </p>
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

          <FormInput
            label={label}
            value={value}
            onChange={setValue}
            placeholder={placeholder}
            required
            className="font-mono text-xs"
          />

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
        if (!clean) throw new Error("请输入文件夹名称")
        await onSubmit(clean)
      }}
    />
  )
}
