import * as React from "react"
import { toast } from "sonner"
import { DownloadIcon, FileIcon, Loader2Icon } from "lucide-react"
import { FileIconBadge } from "@/components/common/file-icon"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { buckets as bucketApi } from "@/lib/api"
import { formatBytes } from "@/lib/format"

type PreviewKind = "image" | "video" | "audio" | "pdf" | "text" | "none"

function kindOf(contentType: string): PreviewKind {
  if (contentType.startsWith("image/")) return "image"
  if (contentType.startsWith("video/")) return "video"
  if (contentType.startsWith("audio/")) return "audio"
  if (contentType === "application/pdf") return "pdf"
  if (/^(text\/|application\/(json|xml|javascript|x-yaml))/.test(contentType)) return "text"
  return "none"
}

/** 对象预览对话框：图片 / 视频 / 音频 / PDF / 文本。 */
export function ObjectPreview({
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
  const [url, setUrl] = React.useState<string | null>(null)
  const [text, setText] = React.useState<string | null>(null)
  const [contentType, setContentType] = React.useState("")
  const [size, setSize] = React.useState(0)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  // 图片/视频的 object URL：只在替换或卸载时回收，关闭弹层时保留到退场动画结束，
  // 否则图片会在淡出途中变成裂图（看起来闪一下）。
  const objectUrlRef = React.useRef<string | null>(null)

  const releaseObjectUrl = React.useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current)
      objectUrlRef.current = null
    }
  }, [])

  React.useEffect(() => releaseObjectUrl, [releaseObjectUrl])

  React.useEffect(() => {
    if (!open || !objectKey) return
    let alive = true
    setLoading(true)
    setError(null)
    setText(null)
    releaseObjectUrl()
    setUrl(null)

    ;(async () => {
      try {
        const meta = await bucketApi.object(bucket, objectKey)
        if (!alive) return
        setContentType(meta.content_type || "application/octet-stream")
        setSize(meta.size)
        const kind = kindOf(meta.content_type || "")
        if (kind === "none") {
          setLoading(false)
          return
        }
        if (kind === "text") {
          const c = await bucketApi.content(bucket, objectKey)
          if (!alive) return
          setText(c.content)
        } else {
          const blob = await bucketApi.previewBlob(bucket, objectKey)
          if (!alive) return
          objectUrlRef.current = URL.createObjectURL(blob)
          setUrl(objectUrlRef.current)
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "预览失败")
      } finally {
        if (alive) setLoading(false)
      }
    })()

    return () => {
      alive = false
    }
  }, [bucket, objectKey, open, releaseObjectUrl])

  const kind = kindOf(contentType)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <div className="flex items-center gap-3 pr-8">
            <FileIconBadge name={objectKey ?? ""} contentType={contentType} />
            <div className="min-w-0">
              <DialogTitle className="break-all">{objectKey}</DialogTitle>
              <DialogDescription>
                {contentType} · {formatBytes(size)}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="flex min-h-[320px] max-h-[64vh] items-center justify-center overflow-hidden rounded-xl bg-muted/40">
          {loading ? (
            <div className="flex flex-col items-center gap-3 text-muted-foreground">
              <Loader2Icon className="size-6 animate-spin" />
              <span className="text-sm">正在载入预览…</span>
            </div>
          ) : error ? (
            <p className="px-6 text-center text-sm text-destructive">{error}</p>
          ) : kind === "image" && url ? (
            <img src={url} alt={objectKey ?? ""} className="max-h-[64vh] w-auto object-contain" />
          ) : kind === "video" && url ? (
            <video src={url} controls className="max-h-[64vh] w-full" />
          ) : kind === "audio" && url ? (
            <audio src={url} controls className="w-4/5" />
          ) : kind === "pdf" && url ? (
            <iframe src={url} title={objectKey ?? "pdf"} className="h-[64vh] w-full" />
          ) : kind === "text" && text != null ? (
            <ScrollArea className="h-[64vh] w-full">
              <pre className="p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">{text}</pre>
            </ScrollArea>
          ) : (
            <div className="flex flex-col items-center gap-3 py-12 text-muted-foreground">
              <FileIcon className="size-10 opacity-40" />
              <p className="text-sm">该类型不支持在线预览</p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {objectKey ? (
            <Button
              onClick={() =>
                void bucketApi.download(bucket, objectKey).catch((e) => toast.error(e.message))
              }
            >
              <DownloadIcon className="size-4" />
              下载
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
