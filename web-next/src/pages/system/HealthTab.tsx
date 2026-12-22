import { RefreshCwIcon, ServerIcon } from "lucide-react"
import { toast } from "sonner"

import { ErrorState, LoadingRows, Panel, StatusChip } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { useAsync } from "@/hooks/use-async"
import { admin } from "@/lib/api"
import { formatBytes, formatDuration, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

export function HealthTab() {
  const health = useAsync(() => admin.health(), [])
  const update = useAsync(() => admin.updateCheck(), [])

  if (health.initialLoading) return <LoadingRows rows={4} />
  if (health.error) return <ErrorState error={health.error} onRetry={health.reload} />
  const h = health.data
  if (!h) return null

  const diskUsed = h.disk_total - h.disk_free

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        <StatusTile title="PostgreSQL" ok={h.pg} detail={`${h.pg_latency_ms} ms`} hint="主数据库连接延迟" />
        <StatusTile
          title="Redis"
          ok={h.redis}
          skipped={!h.redis_configured}
          detail={h.redis_configured ? "已配置" : "未配置"}
          hint={h.redis_configured ? "缓存加速已启用" : "未设置 REDIS_URL，仅使用 PostgreSQL"}
        />
        <StatusTile title="版本" ok detail={h.version} hint="当前运行版本" />
        <StatusTile title="运行时长" ok detail={formatDuration(h.uptime_secs)} hint="自上次启动以来" />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="磁盘" icon={<ServerIcon className="size-3.5" />}>
          <div className="flex flex-col gap-3">
            <p className="text-[11.5px] text-[var(--ink-3)]">数据目录所在分区的空间占用</p>
            <div className="flex items-baseline justify-between text-[12px]">
              <span className="text-[var(--ink-3)]">已用</span>
              <span className="font-num">
                {formatBytes(diskUsed)} / {formatBytes(h.disk_total)} ·{" "}
                <span className="font-medium text-[var(--ink)]">{h.disk_pct}%</span>
              </span>
            </div>
            <Progress
              value={h.disk_pct}
              className="[&>[data-slot=progress-track]]:h-2 [&>[data-slot=progress-track]]:bg-[var(--surface-3)] [&_[data-slot=progress-indicator]]:bg-[var(--brand)]"
            />
          </div>
        </Panel>

        <Panel title="数据规模" icon={<ServerIcon className="size-3.5" />}>
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
              <p className="text-[10.5px] text-[var(--ink-3)]">存储桶</p>
              <p className="font-num mt-1 text-[17px] font-semibold">{formatNumber(h.buckets)}</p>
            </div>
            <div className="rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
              <p className="text-[10.5px] text-[var(--ink-3)]">对象</p>
              <p className="font-num mt-1 text-[17px] font-semibold">{formatNumber(h.objects)}</p>
            </div>
            <div className="rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
              <p className="text-[10.5px] text-[var(--ink-3)]">用量</p>
              <p className="font-num mt-1 text-[17px] font-semibold">{formatBytes(h.total_bytes)}</p>
            </div>
          </div>
        </Panel>
      </div>

      <Panel
        title="版本更新"
        icon={<RefreshCwIcon className="size-3.5" />}
        extra={
          <Button
            variant="outline"
            size="sm"
            className="h-8 rounded-[10px]"
            onClick={() => {
              update.reload()
              toast.success("正在检查更新")
            }}
            disabled={update.loading}
          >
            <RefreshCwIcon className={cn("size-3.5", update.loading && "animate-spin")} />
            检查更新
          </Button>
        }
      >
        <p className="text-[11.5px] text-[var(--ink-3)]">检查上游仓库是否有新的提交</p>
        <div className="mt-3 text-[12px]">
          {update.loading ? (
            <p className="text-[var(--ink-3)]">正在查询…</p>
          ) : update.error ? (
            <p className="text-[var(--rose)]">{update.error.message}</p>
          ) : update.data?.error ? (
            <p className="text-[var(--ink-3)]">{update.data.error}</p>
          ) : update.data?.update_available ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip tone="accent">有新版本</StatusChip>
              <span className="font-mono text-[11px]">{update.data.latest_sha?.slice(0, 8)}</span>
              {update.data.html_url ? (
                <a href={update.data.html_url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                  查看提交
                </a>
              ) : null}
            </div>
          ) : (
            <p className="text-[var(--ink-3)]">已是最新版本</p>
          )}
        </div>
      </Panel>
    </div>
  )
}

function StatusTile({
  title,
  ok,
  skipped = false,
  detail,
  hint,
}: {
  title: string
  ok: boolean
  skipped?: boolean
  detail: string
  hint?: string
}) {
  return (
    <div className="panel group relative overflow-hidden rounded-2xl p-3 transition-shadow duration-300 hover:shadow-[var(--shadow-lift)] sm:p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="text-[11px] font-medium text-[var(--ink-3)]">{title}</p>
        <StatusChip tone={skipped ? "default" : ok ? "success" : "danger"}>
          <span
            className={cn(
              "size-1.5 rounded-full",
              skipped ? "bg-[var(--ink-3)]" : ok ? "bg-[var(--brand)]" : "bg-[var(--rose)]",
            )}
          />
          {skipped ? "未配置" : ok ? "正常" : "异常"}
        </StatusChip>
      </div>
      <p className="font-num mt-2 text-[18px] leading-none font-semibold tracking-tight sm:text-[20px]">{detail}</p>
      <div className="mt-1.5 min-h-4 truncate text-[10px] text-[var(--ink-3)] sm:text-[10.5px]">{hint}</div>
    </div>
  )
}
