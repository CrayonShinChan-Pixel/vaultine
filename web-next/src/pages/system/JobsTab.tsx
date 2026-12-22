import * as React from "react"
import { BellIcon, ClockIcon, RefreshCwIcon, RotateCcwIcon, XCircleIcon } from "lucide-react"
import { toast } from "sonner"

import { EmptyState, ErrorState, FormSelect, LoadingRows, PaginationBar, SectionTitle, StatusChip } from "@/components/design"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useInterval } from "@/hooks/use-async"
import { admin, batchJobs, type BatchJob } from "@/lib/api"
import { formatNumber, formatRelative } from "@/lib/format"

const BATCH_TERMINAL = new Set(["completed", "completed_with_errors", "failed", "error", "cancelled"])

const QUEUE_STATUS = [
  { label: "全部", value: "all" },
  { label: "待重试", value: "pending" },
  { label: "失败", value: "failed" },
  { label: "已完成", value: "done" },
]

function jobStatusLabel(status: string): string {
  switch (status) {
    case "running":
      return "运行中"
    case "completed":
      return "已完成"
    case "completed_with_errors":
      return "部分失败"
    case "failed":
    case "error":
      return "失败"
    case "cancelled":
      return "已取消"
    default:
      return status
  }
}

function firstBatchError(job: BatchJob): string {
  if (!Array.isArray(job.errors) || job.errors.length === 0) return ""
  const first = job.errors[0] as { key?: string; error?: string } | string
  if (typeof first === "string") return first
  return `${first?.key ? `${first.key}: ` : ""}${first?.error ?? JSON.stringify(first)}`
}

const JOBS_PAGE_SIZE = 10
const QUEUE_PAGE_SIZE = 10

export function JobsTab() {
  const [jobsPage, setJobsPage] = React.useState(0)
  const [queueStatus, setQueueStatus] = React.useState("all")
  const [queuePage, setQueuePage] = React.useState(0)
  const jobs = useAsync(
    () => batchJobs.list(JOBS_PAGE_SIZE, jobsPage * JOBS_PAGE_SIZE),
    [jobsPage],
  )
  const queue = useAsync(
    () =>
      admin.notificationQueue(
        queueStatus === "all" ? undefined : queueStatus,
        QUEUE_PAGE_SIZE,
        queuePage * QUEUE_PAGE_SIZE,
      ),
    [queueStatus, queuePage],
  )
  const stats = useAsync(() => admin.notificationStats(), [])
  const hasActive = (jobs.data?.items ?? []).some((j) => !BATCH_TERMINAL.has(j.status))
  const hasPending = (queue.data?.items ?? []).some((i) => i.status === "pending")
  useInterval(() => jobs.reload(), hasActive ? 1200 : null)
  useInterval(() => {
    queue.reload()
    stats.reload()
  }, hasPending || hasActive ? 3000 : null)

  React.useEffect(() => {
    stats.reload()
  }, [queueStatus, queuePage]) // eslint-disable-line react-hooks/exhaustive-deps

  const cancelJob = async (job: BatchJob) => {
    try {
      await batchJobs.cancel(job.id)
      toast.success("批量任务已取消")
      jobs.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "取消失败")
    }
  }

  const retryJob = async (job: BatchJob) => {
    try {
      const res = await batchJobs.retry(job.id)
      toast.success(`已创建重试任务 #${res.id}`)
      jobs.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "重试失败")
    }
  }

  const s = stats.data

  return (
    <div className="flex flex-col gap-6">
      <SectionTitle
        title="批量任务"
        description="复制、移动、重命名、标签与解冻任务；进度实时刷新，可取消或重试失败任务。"
        actions={
          <Button variant="ghost" size="sm" className="h-8 rounded-[10px]" onClick={jobs.reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      />
      {jobs.initialLoading ? (
        <LoadingRows rows={3} />
      ) : jobs.error ? (
        <ErrorState error={jobs.error} onRetry={jobs.reload} />
      ) : (jobs.data?.items.length ?? 0) === 0 ? (
        <EmptyState icon={<ClockIcon />} title="还没有批量任务" />
      ) : (
        <>
          <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
            <Table>
              <TableHeader>
                <TableRow className="border-[var(--line)] hover:bg-transparent">
                  <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">类型</TableHead>
                  <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] md:table-cell">桶</TableHead>
                  <TableHead className="h-8 w-28 text-[11px] text-[var(--ink-3)]">状态</TableHead>
                  <TableHead className="h-8 w-44 text-[11px] text-[var(--ink-3)]">进度</TableHead>
                  <TableHead className="hidden h-8 w-36 text-[11px] text-[var(--ink-3)] lg:table-cell">创建</TableHead>
                  <TableHead className="h-8 w-28 text-right text-[11px] text-[var(--ink-3)]">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {jobs.data?.items.map((job) => {
                  const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0
                  const terminal = BATCH_TERMINAL.has(job.status)
                  const canRetry =
                    job.status === "failed" ||
                    job.status === "error" ||
                    job.status === "cancelled" ||
                    job.status === "completed_with_errors"
                  return (
                    <TableRow key={job.id} className="border-[var(--line)]">
                      <TableCell className="pl-3">
                        <span className="text-[12px] font-medium">{job.kind}</span>
                        {job.error_count > 0 ? (
                          <Badge variant="destructive" className="ml-2 text-[10px]">
                            {job.error_count} 失败
                          </Badge>
                        ) : null}
                        {job.error_count > 0 ? (
                          <p
                            className="mt-1 max-w-[280px] truncate text-[10.5px] text-[var(--rose)]"
                            title={JSON.stringify(job.errors, null, 2)}
                          >
                            {firstBatchError(job)}
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden font-mono text-[11px] text-[var(--ink-3)] md:table-cell">{job.bucket}</TableCell>
                      <TableCell>
                        <StatusChip
                          tone={
                            job.status === "completed"
                              ? "success"
                              : job.status === "completed_with_errors" ||
                                  job.status === "failed" ||
                                  job.status === "error" ||
                                  job.status === "cancelled"
                                ? "danger"
                                : "default"
                          }
                        >
                          {jobStatusLabel(job.status)}
                        </StatusChip>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          <Progress
                            value={pct}
                            className="[&>[data-slot=progress-track]]:h-1 [&>[data-slot=progress-track]]:bg-[var(--surface-3)] [&_[data-slot=progress-indicator]]:bg-[var(--brand)]"
                          />
                          <span className="font-num text-[10.5px] text-[var(--ink-3)]">
                            {formatNumber(job.done)} / {formatNumber(job.total)} · {pct}%
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="hidden text-[11px] text-[var(--ink-3)] lg:table-cell">
                        {formatRelative(job.created_at)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          {!terminal ? (
                            <Button
                              size="xs"
                              variant="ghost"
                              className="text-[var(--rose)] hover:text-[var(--rose)]"
                              onClick={() => void cancelJob(job)}
                            >
                              <XCircleIcon className="size-3" />
                              取消
                            </Button>
                          ) : canRetry ? (
                            <Button size="xs" variant="ghost" onClick={() => void retryJob(job)}>
                              <RotateCcwIcon className="size-3" />
                              重试
                            </Button>
                          ) : (
                            <span className="text-[10.5px] text-[var(--ink-3)]">—</span>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          <PaginationBar
            page={jobsPage}
            pageSize={JOBS_PAGE_SIZE}
            total={jobs.data?.total ?? 0}
            onPageChange={setJobsPage}
          />
        </>
      )}

      <SectionTitle
        title="通知重试队列"
        description="Webhook 通知失败后的自动重试队列（指数退避，最多 5 次）与投递统计。"
        actions={
          <div className="flex items-center gap-2">
            {s ? (
              <div className="hidden items-center gap-1.5 sm:flex">
                <StatusChip tone="default">待重试 {formatNumber(s.pending)}</StatusChip>
                <StatusChip tone="success">成功 {formatNumber(s.done)}</StatusChip>
                <StatusChip tone={s.failed > 0 ? "danger" : "default"}>失败 {formatNumber(s.failed)}</StatusChip>
                <StatusChip tone={s.failure_rate > 0 ? "warning" : "default"}>
                  失败率 {s.failure_rate.toFixed(1)}%
                </StatusChip>
              </div>
            ) : null}
            <FormSelect
              className="w-32"
              value={queueStatus}
              onChange={(v) => {
                setQueueStatus(v)
                setQueuePage(0)
              }}
              options={QUEUE_STATUS}
            />
          </div>
        }
      />

      {s && s.recent_failures.length > 0 ? (
        <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3">
          <p className="text-[11px] font-medium text-[var(--ink-2)]">最近失败 / 重试记录</p>
          {s.recent_failures.slice(0, 3).map((f) => (
            <p key={f.id} className="truncate text-[10.5px] text-[var(--ink-3)]">
              #{f.id} {f.event} {f.bucket}/{f.key} · 尝试 {f.attempts} 次 · {f.last_error || f.url}
            </p>
          ))}
        </div>
      ) : null}

      {queue.initialLoading ? (
        <LoadingRows rows={3} />
      ) : queue.error ? (
        <ErrorState error={queue.error} onRetry={queue.reload} />
      ) : (queue.data?.items.length ?? 0) === 0 ? (
        <EmptyState icon={<BellIcon />} title="队列为空" />
      ) : (
        <>
          <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
            <Table>
              <TableHeader>
                <TableRow className="border-[var(--line)] hover:bg-transparent">
                  <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">事件</TableHead>
                  <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] lg:table-cell">目标</TableHead>
                  <TableHead className="h-8 w-24 text-[11px] text-[var(--ink-3)]">尝试</TableHead>
                  <TableHead className="h-8 w-28 text-[11px] text-[var(--ink-3)]">状态</TableHead>
                  <TableHead className="h-8 w-24 text-right text-[11px] text-[var(--ink-3)]">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {queue.data?.items.map((item) => (
                  <TableRow key={item.id} className="border-[var(--line)]">
                    <TableCell className="pl-3">
                      <p className="text-[12px]">{item.event}</p>
                      <p className="max-w-[260px] truncate text-[10px] text-[var(--ink-3)]">{item.last_error || item.url}</p>
                    </TableCell>
                    <TableCell className="hidden max-w-[220px] truncate font-mono text-[11px] text-[var(--ink-3)] lg:table-cell">
                      {item.bucket}/{item.key}
                    </TableCell>
                    <TableCell className="font-num text-[12px]">{item.attempts}</TableCell>
                    <TableCell>
                      <StatusChip tone={item.status === "done" ? "success" : item.status === "failed" ? "danger" : "default"}>
                        {item.status}
                      </StatusChip>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={item.status === "done"}
                        onClick={() =>
                          void admin
                            .retryNotification(item.id)
                            .then(() => {
                              toast.success("已重试")
                              queue.reload()
                              stats.reload()
                            })
                            .catch((e) => toast.error(e.message))
                        }
                      >
                        重试
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <PaginationBar
            page={queuePage}
            pageSize={QUEUE_PAGE_SIZE}
            total={queue.data?.total ?? 0}
            onPageChange={setQueuePage}
          />
        </>
      )}
    </div>
  )
}
