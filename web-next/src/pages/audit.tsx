import * as React from "react"
import { toast } from "sonner"
import { DownloadIcon, RefreshCwIcon, ScrollTextIcon } from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from "@/components/ui/pagination"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAuth } from "@/context/auth"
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
  const { isAdmin } = useAuth()
  const [action, setAction] = React.useState("all")
  const [page, setPage] = React.useState(0)

  const logs = useAsync(
    () => admin.audit({ limit: PAGE_SIZE, offset: page * PAGE_SIZE, action: action === "all" ? undefined : action }),
    [action, page],
    { enabled: isAdmin },
  )

  if (!isAdmin) {
    return <EmptyBlock icon={<ScrollTextIcon />} title="需要管理员权限" />
  }

  const total = logs.data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="运维"
        title="审计日志"
        description="记录登录、对象操作与管理变更"
        icon={<ScrollTextIcon className="size-5" />}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={logs.reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
            <Button
              variant="outline"
              size="sm"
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
          </>
        }
      />

      <div className="flex items-center gap-2">
        <Select
          items={ACTIONS.map((a) => ({ label: a.label, value: a.value }))}
          value={action}
          onValueChange={(v) => {
            setAction(v as string)
            setPage(0)
          }}
        >
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACTIONS.map((a) => (
              <SelectItem key={a.value} value={a.value}>
                {a.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">共 {formatNumber(total)} 条</span>
      </div>

      {logs.error ? (
        <ErrorBlock error={logs.error} onRetry={logs.reload} />
      ) : logs.initialLoading ? (
        <LoadingRows rows={8} />
      ) : (logs.data?.items.length ?? 0) === 0 ? (
        <EmptyBlock icon={<ScrollTextIcon />} title="没有审计记录" />
      ) : (
        <>
          <Card className="overflow-hidden border-border/70 p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="hidden w-44 sm:table-cell">时间</TableHead>
                  <TableHead className="hidden w-32 md:table-cell">操作者</TableHead>
                  <TableHead className="w-28">动作</TableHead>
                  <TableHead>目标</TableHead>
                  <TableHead className="hidden w-36 xl:table-cell">来源 IP</TableHead>
                  <TableHead className="hidden lg:table-cell">详情</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.data?.items.map((item, i) => (
                  <motion.tr
                    key={item.id}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.35, delay: Math.min(i * 0.02, 0.25), ease: [0.16, 1, 0.3, 1] }}
                    className="border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50"
                  >
                    <TableCell className="hidden text-muted-foreground tabular-nums sm:table-cell">{formatDateTime(item.created_at)}</TableCell>
                    <TableCell className="hidden font-medium md:table-cell">{item.actor}</TableCell>
                    <TableCell>
                      <Badge variant={/failed|denied|error/.test(item.action) ? "destructive" : "secondary"}>
                        {item.action}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-[1px] truncate font-mono text-xs">{item.target || "—"}</TableCell>
                    <TableCell className="hidden font-mono text-xs text-muted-foreground xl:table-cell">
                      {item.ip || "—"}
                    </TableCell>
                    <TableCell className="hidden max-w-[240px] truncate text-muted-foreground lg:table-cell">
                      {item.detail || "—"}
                    </TableCell>
                  </motion.tr>
                ))}
              </TableBody>
            </Table>
          </Card>

          {pageCount > 1 ? (
            <Pagination>
              <PaginationContent>
                <PaginationItem>
                  <PaginationPrevious
                    href="#/audit"
                    onClick={(e) => {
                      e.preventDefault()
                      setPage((p) => Math.max(0, p - 1))
                    }}
                    aria-disabled={page === 0}
                    className={page === 0 ? "pointer-events-none opacity-50" : ""}
                  />
                </PaginationItem>
                {Array.from({ length: Math.min(5, pageCount) }).map((_, i) => {
                  const start = Math.max(0, Math.min(page - 2, pageCount - 5))
                  const p = start + i
                  if (p >= pageCount) return null
                  return (
                    <PaginationItem key={p}>
                      <PaginationLink
                        href="#/audit"
                        isActive={p === page}
                        onClick={(e) => {
                          e.preventDefault()
                          setPage(p)
                        }}
                      >
                        {p + 1}
                      </PaginationLink>
                    </PaginationItem>
                  )
                })}
                <PaginationItem>
                  <PaginationNext
                    href="#/audit"
                    onClick={(e) => {
                      e.preventDefault()
                      setPage((p) => Math.min(pageCount - 1, p + 1))
                    }}
                    aria-disabled={page >= pageCount - 1}
                    className={page >= pageCount - 1 ? "pointer-events-none opacity-50" : ""}
                  />
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          ) : null}
        </>
      )}
    </div>
  )
}
