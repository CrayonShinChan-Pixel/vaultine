import * as React from "react"
import { DownloadIcon, PlayIcon, RefreshCwIcon, ShieldCheckIcon } from "lucide-react"
import { toast } from "sonner"

import { PaginationBar, Panel, StatusChip } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { useAsync } from "@/hooks/use-async"
import { admin } from "@/lib/api"
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

const PAGE_SIZE = 20

export function MaintenanceTab() {
  const integrity = useAsync(() => admin.integrity(), [])
  const [alertsPage, setAlertsPage] = React.useState(0)
  const [manifestPage, setManifestPage] = React.useState(0)
  const alerts = useAsync(
    () => admin.alertsHistory(PAGE_SIZE, alertsPage * PAGE_SIZE),
    [alertsPage],
  )
  const manifest = useAsync(
    () => admin.externalManifest(PAGE_SIZE, manifestPage * PAGE_SIZE),
    [manifestPage],
  )
  const [busy, setBusy] = React.useState<string | null>(null)
  const [cleanOrphans, setCleanOrphans] = React.useState(false)

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key)
    const id = toast.loading("正在执行…")
    try {
      await fn()
      toast.success(ok, { id })
      integrity.reload()
      alerts.reload()
      manifest.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "执行失败", { id })
    } finally {
      setBusy(null)
    }
  }

  const restoreExternal = async (bucket: string, key: string) => {
    setBusy(`restore-${bucket}-${key}`)
    const id = toast.loading("正在从外部备份恢复…")
    try {
      await admin.restoreExternal(bucket, key)
      toast.success("已从外部备份恢复", { id })
      manifest.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "恢复失败", { id })
    } finally {
      setBusy(null)
    }
  }

  const report = integrity.data?.report

  const actions = [
    {
      key: "lifecycle",
      title: "运行生命周期",
      desc: "立即执行一轮过期对象、分片与历史版本清理",
      fn: () => admin.runLifecycle(),
      ok: "生命周期已执行",
    },
    {
      key: "backup",
      title: "立即备份",
      desc: "配置 JSON 与各桶清单打包写入备份桶",
      fn: () => admin.runBackup(),
      ok: "备份已完成",
    },
    {
      key: "external_backup",
      title: "立即外部备份",
      desc: "按外部备份设置把有变化的对象增量上传到外部 S3",
      fn: () => admin.runExternalBackup(),
      ok: "外部备份已完成",
    },
    {
      key: "alerts",
      title: "检查告警",
      desc: "检查磁盘与桶配额是否超过阈值",
      fn: () => admin.checkAlerts(),
      ok: "告警检查完成",
    },
    {
      key: "recycle",
      title: "清理回收站",
      desc: "删除超过保留期的回收站对象",
      fn: () => admin.recycleCleanup(),
      ok: "回收站已清理",
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
        {actions.map((a) => (
          <div key={a.key} className="panel flex items-start justify-between gap-3 rounded-2xl p-3.5">
            <div>
              <p className="text-[12.5px] font-medium text-[var(--ink)]">{a.title}</p>
              <p className="mt-1 text-[11px] leading-5 text-[var(--ink-3)]">{a.desc}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 shrink-0 rounded-[10px]"
              disabled={busy !== null}
              onClick={() => void run(a.key, a.fn, a.ok)}
            >
              <PlayIcon className="size-3.5" />
              执行
            </Button>
          </div>
        ))}
      </div>

      <Panel title="完整性巡检" icon={<ShieldCheckIcon className="size-3.5" />}>
        <div className="flex flex-col gap-3">
          {report ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Metric label="检查对象" value={report.checked ?? 0} />
              <Metric label="缺失" value={report.missing_count ?? report.missing ?? 0} warn />
              <Metric label="大小不符" value={report.size_mismatch_count ?? report.size_mismatch ?? 0} warn />
              <Metric label="ETag 不符" value={report.etag_mismatch_count ?? report.etag_mismatch ?? 0} warn />
            </div>
          ) : (
            <p className="text-[12px] text-[var(--ink-3)]">还没有巡检报告</p>
          )}

          {integrity.data?.last_run_at ? (
            <p className="text-[10.5px] text-[var(--ink-3)]">
              上次巡检：{formatDateTime(integrity.data.last_run_at * 1000)}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-[var(--ink-2)]">清理孤儿文件</span>
              <Switch checked={cleanOrphans} onCheckedChange={setCleanOrphans} />
            </div>
            <Button
              size="sm"
              className="rounded-[10px]"
              disabled={busy !== null}
              onClick={() => void run("integrity", () => admin.runIntegrity(cleanOrphans), "巡检完成")}
            >
              <ShieldCheckIcon className="size-4" />
              立即巡检
            </Button>
          </div>
        </div>
      </Panel>

      <Panel
        title="告警历史"
        extra={
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 rounded-[10px]"
              disabled={busy !== null}
              onClick={() => void run("alert_test", () => admin.testAlert(), "测试告警已发送")}
            >
              测试 Webhook
            </Button>
            <Button variant="ghost" size="sm" className="h-8 rounded-[10px]" onClick={alerts.reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
          </div>
        }
      >
        <p className="mb-3 text-[10.5px] text-[var(--ink-3)]">最近触发的磁盘/配额告警事件</p>
        <div className="flex flex-col gap-2">
          {alerts.initialLoading ? (
            <p className="text-[12px] text-[var(--ink-3)]">加载中…</p>
          ) : (alerts.data?.items.length ?? 0) === 0 ? (
            <p className="text-[12px] text-[var(--ink-3)]">暂无告警记录</p>
          ) : (
            <>
              {alerts.data?.items.map((ev) => (
                <div key={ev.id} className="flex items-start gap-3 rounded-xl border border-[var(--line)] p-2.5 text-[12px]">
                  <StatusChip tone={ev.kind === "disk" ? "danger" : "default"}>{ev.kind}</StatusChip>
                  <div className="min-w-0 flex-1">
                    <p className="break-words">{ev.message}</p>
                    <p className="mt-0.5 text-[10.5px] text-[var(--ink-3)]">{formatDateTime(ev.created_at)}</p>
                  </div>
                </div>
              ))}
              <PaginationBar
                page={alertsPage}
                pageSize={PAGE_SIZE}
                total={alerts.data?.total ?? 0}
                onPageChange={setAlertsPage}
                className="mt-1"
              />
            </>
          )}
        </div>
      </Panel>

      <Panel
        title="外部备份目录"
        extra={
          <Button variant="ghost" size="sm" className="h-8 rounded-[10px]" onClick={manifest.reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      >
        <p className="mb-3 text-[10.5px] text-[var(--ink-3)]">已备份到外部 S3 的对象，可按需恢复到本地原桶</p>
        <div className="flex flex-col gap-2">
          {manifest.initialLoading ? (
            <p className="text-[12px] text-[var(--ink-3)]">加载中…</p>
          ) : (manifest.data?.items.length ?? 0) === 0 ? (
            <p className="text-[12px] text-[var(--ink-3)]">还没有外部备份记录</p>
          ) : (
            <>
              {manifest.data?.items.map((item) => (
                <div
                  key={`${item.bucket}/${item.key}`}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] p-2.5 text-[12px]"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-[11px]">
                      {item.bucket}/{item.key}
                    </p>
                    <p className="text-[10.5px] text-[var(--ink-3)]">
                      {formatBytes(item.size)} · {formatDateTime(item.backed_at)}
                    </p>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void restoreExternal(item.bucket, item.key)}
                  >
                    恢复
                  </Button>
                </div>
              ))}
              <PaginationBar
                page={manifestPage}
                pageSize={PAGE_SIZE}
                total={manifest.data?.total ?? 0}
                onPageChange={setManifestPage}
                className="mt-1"
              />
            </>
          )}
        </div>
      </Panel>

      <Panel title="导出配置">
        <Button
          variant="outline"
          className="h-9 rounded-[10px]"
          onClick={() =>
            void admin
              .exportConfig()
              .then(() => toast.success("已开始下载"))
              .catch((e) => toast.error(e.message))
          }
        >
          <DownloadIcon className="size-4" />
          导出配置
        </Button>
      </Panel>
    </div>
  )
}

function Metric({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-[var(--surface-2)] p-3">
      <p className="text-[10.5px] text-[var(--ink-3)]">{label}</p>
      <p className={cn("font-num mt-1 text-[17px] font-semibold", warn && value > 0 && "text-[var(--rose)]")}>
        {formatNumber(value)}
      </p>
    </div>
  )
}
