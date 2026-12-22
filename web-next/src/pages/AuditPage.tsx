import * as React from "react"
import { DownloadIcon, RefreshCwIcon, ScrollTextIcon } from "lucide-react"
import { toast } from "sonner"

import { EmptyState, ErrorState, FormSelect, LoadingRows, PageHeader, StatusChip, Toolbar } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync } from "@/hooks/use-async"
import { admin } from "@/lib/api"
import { formatDateTime, formatNumber } from "@/lib/format"

const PAGE_SIZE = 25

const ACTIONS = [
  { value: "all", label: "全部操作" },
  { value: "login", label: "登录" },
  { value: "login_failed", label: "登录失败" },
  { value: "upload", label: "上传" },
  { value: "delete", label: "删除" },
  { value: "presign_create", label: "创建分享" },
  { value: "bucket_create", label: "创建桶" },
  { value: "bucket_delete", label: "删除桶" },
]

export function AuditPage() {
  const [action, setAction] = React.useState("all")
  const [page, setPage] = React.useState(0)

  const logs = useAsync(
    () => admin.audit({ limit: PAGE_SIZE, offset: page * PAGE_SIZE, action: action === "all" ? undefined : action }),
    [action, page],
  )

  const total = logs.data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="flex flex-col">
      <PageHeader
        eyebrow="运维"
        title="审计日志"
        subtitle="记录登录、对象操作与管理变更，按时间倒序展示。"
        actions={
          <>
            <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={logs.reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9 rounded-[10px]"
              onClick={() =>
                void admin
                  .auditExportCsv()
                  .then(() => toast.success("已开始导出"))
                  .catch((e) => toast.error(e.message))
              }
            >
              <DownloadIcon className="size-3.5" />
              导出 CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9 rounded-[10px]"
              onClick={() =>
                void admin
                  .auditExportJson()
                  .then(() => toast.success("已开始导出"))
                  .catch((e) => toast.error(e.message))
              }
            >
              <DownloadIcon className="size-3.5" />
              导出 JSON
            </Button>
          </>
        }
      />

      <Toolbar>
        <FormSelect
          className="w-full sm:w-48"
          value={action}
          onChange={(v) => {
            setAction(v)
            setPage(0)
          }}
          options={ACTIONS}
        />
        <span className="text-[11.5px] text-[var(--ink-3)]">共 {formatNumber(total)} 条</span>
      </Toolbar>

      <div className="mt-4">
        {logs.error ? (
          <ErrorState error={logs.error} onRetry={logs.reload} />
        ) : logs.initialLoading ? (
          <LoadingRows rows={8} />
        ) : (logs.data?.items.length ?? 0) === 0 ? (
          <EmptyState icon={<ScrollTextIcon />} title="没有审计记录" />
        ) : (
          <>
            <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
              <Table>
                <TableHeader>
                  <TableRow className="border-[var(--line)] hover:bg-transparent">
                    <TableHead className="hidden h-8 w-44 pl-3 text-[11px] text-[var(--ink-3)] sm:table-cell">时间</TableHead>
                    <TableHead className="hidden h-8 w-32 text-[11px] text-[var(--ink-3)] md:table-cell">操作者</TableHead>
                    <TableHead className="h-8 w-28 pl-3 text-[11px] text-[var(--ink-3)] sm:pl-3">动作</TableHead>
                    <TableHead className="h-8 text-[11px] text-[var(--ink-3)]">目标</TableHead>
                    <TableHead className="hidden h-8 w-36 text-[11px] text-[var(--ink-3)] xl:table-cell">来源 IP</TableHead>
                    <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] lg:table-cell">详情</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {logs.data?.items.map((item) => (
                    <TableRow key={item.id} className="border-[var(--line)] hover:bg-[var(--surface-2)]">
                      <TableCell className="font-num hidden text-[10.5px] text-[var(--ink-3)] sm:table-cell">
                        {formatDateTime(item.created_at)}
                      </TableCell>
                      <TableCell className="hidden text-[12px] font-medium md:table-cell">{item.actor}</TableCell>
                      <TableCell className="pl-3 sm:pl-3">
                        <StatusChip tone={/failed|denied|error/.test(item.action) ? "danger" : "default"}>
                          {item.action}
                        </StatusChip>
                      </TableCell>
                      <TableCell className="max-w-[1px] truncate font-mono text-[11px]">{item.target || "—"}</TableCell>
                      <TableCell className="hidden font-mono text-[10.5px] text-[var(--ink-3)] xl:table-cell">
                        {item.ip || "—"}
                      </TableCell>
                      <TableCell className="hidden max-w-[240px] truncate text-[11px] text-[var(--ink-3)] lg:table-cell">
                        {item.detail || "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {pageCount > 1 ? (
              <div className="mt-4 flex items-center justify-between gap-3 text-[11.5px] text-[var(--ink-3)]">
                <span>
                  第 {page + 1} / {pageCount} 页
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-[10px]"
                    disabled={page === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                  >
                    上一页
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-[10px]"
                    disabled={page >= pageCount - 1}
                    onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
