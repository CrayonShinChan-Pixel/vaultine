import * as React from "react"
import { KeyRoundIcon, RefreshCwIcon } from "lucide-react"
import { toast } from "sonner"

import { CopyButton, ErrorState, LoadingRows, Notice, Panel, StatusChip } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { useAsync, useInterval } from "@/hooks/use-async"
import { admin } from "@/lib/api"
import { formatNumber, formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"

export function EncryptionTab() {
  const sse = useAsync(() => admin.sseStatus(), [])
  const [busy, setBusy] = React.useState(false)
  const [keyInfo, setKeyInfo] = React.useState<{ key_hex: string; key_version: number; warning: string } | null>(null)
  useInterval(() => sse.reload(), sse.data?.rotating ? 800 : null)

  const rotate = async () => {
    setBusy(true)
    const id = toast.loading("正在轮换主密钥…")
    try {
      await admin.sseRotate()
      toast.success("轮换已开始", { id })
      sse.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "轮换失败", { id })
    } finally {
      setBusy(false)
    }
  }

  const exportKey = async () => {
    try {
      setKeyInfo(await admin.sseExportKey())
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "导出失败")
    }
  }

  if (sse.initialLoading) return <LoadingRows rows={3} />
  if (sse.error) return <ErrorState error={sse.error} onRetry={sse.reload} />
  const s = sse.data
  if (!s) return null

  const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0

  return (
    <Panel
      title="SSE 主密钥"
      icon={<KeyRoundIcon className="size-3.5" />}
      extra={<StatusChip tone={s.has_key ? "success" : "default"}>{s.has_key ? `主密钥 v${s.key_version}` : "未启用"}</StatusChip>}
    >
      <div className="flex flex-col gap-3">
        <p className="text-[11.5px] leading-5 text-[var(--ink-3)]">
          包络加密：每个对象使用独立数据密钥（DEK），主密钥只负责包裹 DEK；轮换不会重写对象文件。
        </p>

        {s.rotating ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between text-[12px]">
              <span className="text-[var(--ink-3)]">正在重新包裹数据密钥</span>
              <span className="font-num">
                {formatNumber(s.done)} / {formatNumber(s.total)} · {pct}%
              </span>
            </div>
            <Progress
              value={pct}
              className="[&>[data-slot=progress-track]]:h-1.5 [&>[data-slot=progress-track]]:bg-[var(--surface-3)] [&_[data-slot=progress-indicator]]:bg-[var(--brand)]"
            />
          </div>
        ) : (
          <p className="text-[12px] text-[var(--ink-3)]">
            {s.finished_at ? `上次轮换完成于 ${formatRelative(s.finished_at)}` : "尚未轮换过主密钥"}
            {s.errors > 0 ? ` · ${s.errors} 个数据密钥处理失败` : ""}
          </p>
        )}

        {s.last_error ? <Notice tone="danger">{s.last_error}</Notice> : null}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="rounded-[10px]" onClick={() => void rotate()} disabled={busy || s.rotating || !s.has_key}>
            <RefreshCwIcon className={cn("size-3.5", s.rotating && "animate-spin")} />
            轮换主密钥
          </Button>
          <Button size="sm" variant="outline" className="rounded-[10px]" onClick={() => void exportKey()} disabled={!s.has_key}>
            <KeyRoundIcon className="size-3.5" />
            导出当前主密钥
          </Button>
        </div>

        {keyInfo ? (
          <div className="flex flex-col gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3">
            <p className="text-[10.5px] text-[var(--ink-3)]">版本 {keyInfo.key_version}</p>
            <div className="flex items-center gap-2">
              <Input readOnly value={keyInfo.key_hex} className="h-9 rounded-[10px] font-mono text-[11px]" />
              <CopyButton value={keyInfo.key_hex} variant="outline" size="icon-sm" />
            </div>
            <Notice tone="danger">{keyInfo.warning}</Notice>
          </div>
        ) : null}
      </div>
    </Panel>
  )
}
