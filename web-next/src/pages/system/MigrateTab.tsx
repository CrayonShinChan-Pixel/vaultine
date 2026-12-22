import * as React from "react"
import { ArrowRightIcon } from "lucide-react"
import { toast } from "sonner"

import { EmptyState, ErrorState, FormInput, FormSelect, LoadingRows, PaginationBar, Panel, SectionTitle, StatusChip } from "@/components/design"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useInterval } from "@/hooks/use-async"
import { buckets as bucketApi, migrations } from "@/lib/api"
import { formatNumber, formatRelative } from "@/lib/format"

const MIGRATE_TERMINAL = new Set(["completed", "failed", "error"])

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

const PAGE_SIZE = 10

export function MigrateTab() {
  const [page, setPage] = React.useState(0)
  const jobs = useAsync(() => migrations.list(PAGE_SIZE, page * PAGE_SIZE), [page])
  const bucketList = useAsync(() => bucketApi.list(), [])
  const [source, setSource] = React.useState("")
  const [target, setTarget] = React.useState("")
  const [includeVersions, setIncludeVersions] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const hasActive = (jobs.data?.items ?? []).some((j) => !MIGRATE_TERMINAL.has(j.status))
  useInterval(() => jobs.reload(), hasActive ? 1200 : null)

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!source || !target) {
      toast.error("请选择源桶与目标桶")
      return
    }
    setBusy(true)
    try {
      await migrations.create(source, target, includeVersions)
      toast.success("迁移任务已创建")
      jobs.reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Panel title="整桶迁移">
        <form onSubmit={create} className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <FormSelect
              label="源桶"
              value={source}
              onChange={setSource}
              placeholder="选择源桶"
              options={(bucketList.data ?? []).map((b) => ({ label: b.name, value: b.name }))}
            />
            <FormInput
              label="目标桶"
              value={target}
              onChange={setTarget}
              placeholder="target-bucket"
              className="font-mono text-xs"
            />
          </div>
          <div className="flex items-center gap-2">
            <Switch checked={includeVersions} onCheckedChange={setIncludeVersions} />
            <span className="text-[12px] text-[var(--ink-2)]">包含历史版本</span>
          </div>
          <Button type="submit" className="h-9 self-start rounded-[10px]" disabled={busy}>
            {busy ? "创建中…" : "开始迁移"}
          </Button>
        </form>
      </Panel>

      <SectionTitle title="迁移任务" />
      {jobs.initialLoading ? (
        <LoadingRows rows={3} />
      ) : jobs.error ? (
        <ErrorState error={jobs.error} onRetry={jobs.reload} />
      ) : (jobs.data?.items.length ?? 0) === 0 ? (
        <EmptyState icon={<ArrowRightIcon />} title="还没有迁移任务" />
      ) : (
        <>
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
          <Table>
            <TableHeader>
              <TableRow className="border-[var(--line)] hover:bg-transparent">
                <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">源 → 目标</TableHead>
                <TableHead className="h-8 w-28 text-[11px] text-[var(--ink-3)]">状态</TableHead>
                <TableHead className="h-8 w-44 text-[11px] text-[var(--ink-3)]">进度</TableHead>
                <TableHead className="hidden h-8 w-40 text-[11px] text-[var(--ink-3)] lg:table-cell">创建时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.data?.items.map((job) => {
                const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0
                return (
                  <TableRow key={job.id} className="border-[var(--line)]">
                    <TableCell className="pl-3">
                      <span className="font-mono text-[11px]">
                        {job.source} → {job.target}
                      </span>
                      {job.include_versions ? (
                        <Badge variant="outline" className="ml-2 text-[10px]">
                          含版本
                        </Badge>
                      ) : null}
                    </TableCell>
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
        <PaginationBar page={page} pageSize={PAGE_SIZE} total={jobs.data?.total ?? 0} onPageChange={setPage} />
        </>
      )}
    </div>
  )
}
