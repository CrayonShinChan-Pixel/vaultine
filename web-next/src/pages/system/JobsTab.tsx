import * as React from "react"
import { BellIcon, ClockIcon } from "lucide-react"
import { toast } from "sonner"

import { EmptyState, ErrorState, FormSelect, LoadingRows, PaginationBar, SectionTitle, StatusChip } from "@/components/design"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useInterval } from "@/hooks/use-async"
import { admin, batchJobs } from "@/lib/api"
import { formatNumber, formatRelative } from "@/lib/format"

const BATCH_TERMINAL = new Set(["completed", "completed_with_errors", "failed", "error"])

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
    default:
      return status
  }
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
  const hasActive = (jobs.data?.items ?? []).some((j) => !BATCH_TERMINAL.has(j.status))
  useInterval(() => jobs.reload(), hasActive ? 1200 : null)

  return (
    <div className="flex flex-col gap-6">
      <SectionTitle title="批量任务" />
      {jobs.initialLoading ? (
        <LoadingRows rows={3} />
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
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.data?.items.map((job) => {
                const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0
                return (
                  <TableRow key={job.id} className="border-[var(--line)]">
                    <TableCell className="pl-3">
                      <span className="text-[12px] font-medium">{job.kind}</span>
                      {job.error_count > 0 ? (
                        <Badge variant="destructive" className="ml-2 text-[10px]">
                          {job.error_count} 失败
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden font-mono text-[11px] text-[var(--ink-3)] md:table-cell">{job.bucket}</TableCell>
                    <TableCell>
                      <StatusChip
                        tone={
                          job.status === "completed"
                            ? "success"
                            : job.status === "completed_with_errors" || job.status === "failed" || job.status === "error"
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
                          {formatNumber(job.done)} / {formatNumber(job.total)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-[11px] text-[var(--ink-3)] lg:table-cell">
                      {formatRelative(job.created_at)}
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
        actions={
          <FormSelect
            className="w-32"
            value={queueStatus}
            onChange={(v) => {
              setQueueStatus(v)
              setQueuePage(0)
            }}
            options={QUEUE_STATUS}
          />
        }
      />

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
