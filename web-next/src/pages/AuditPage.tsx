import * as React from "react"
import { DownloadIcon, EyeIcon, RefreshCwIcon, ScrollTextIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { DatePicker } from "@/components/date-picker"
import { EmptyState, ErrorState, FormSelect, LoadingRows, PageHeader, PaginationBar, StatusChip, Toolbar } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useClampPage, useDebounced } from "@/hooks/use-async"
import { admin, type AuditItem } from "@/lib/api"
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
  { value: "settings_update", label: "修改设置" },
  { value: "config_import", label: "导入配置" },
]

export function AuditPage() {
  const [action, setAction] = React.useState("all")
  const [actor, setActor] = React.useState("")
  const [target, setTarget] = React.useState("")
  const [keyword, setKeyword] = React.useState("")
  const [from, setFrom] = React.useState("")
  const [to, setTo] = React.useState("")
  const [page, setPage] = React.useState(0)
  const debouncedActor = useDebounced(actor, 300)
  const debouncedTarget = useDebounced(target, 300)
  const debouncedKeyword = useDebounced(keyword, 300)
  const [detail, setDetail] = React.useState<AuditItem | null>(null)

  const hasFilters =
    action !== "all" ||
    debouncedActor.trim() !== "" ||
    debouncedTarget.trim() !== "" ||
    debouncedKeyword.trim() !== "" ||
    from !== "" ||
    to !== ""

  React.useEffect(() => {
    setPage(0)
  }, [action, debouncedActor, debouncedTarget, debouncedKeyword, from, to])

  const logs = useAsync(
    () =>
      admin.audit({
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        action: action === "all" ? undefined : action,
        actor: debouncedActor.trim() || undefined,
        target: debouncedTarget.trim() || undefined,
        q: debouncedKeyword.trim() || undefined,
        from: from ? `${from}T00:00:00Z` : undefined,
        to: to ? `${to}T23:59:59Z` : undefined,
      }),
    [action, debouncedActor, debouncedTarget, debouncedKeyword, from, to, page],
  )

  const total = logs.data?.total ?? 0
  useClampPage(page, PAGE_SIZE, logs.data?.total, setPage)
  const clearFilters = () => {
    setAction("all")
    setActor("")
    setTarget("")
    setKeyword("")
    setFrom("")
    setTo("")
  }

  return (
    <div className="flex flex-col">
      <PageHeader
        eyebrow="运维"
        title="审计日志"
        subtitle="记录登录、对象操作与管理变更，支持按操作者、目标、关键字与时间范围筛选。"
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
        <div className="flex w-full flex-wrap items-center gap-2">
          <FormSelect
            className="w-full sm:w-40"
            value={action}
            onChange={setAction}
            options={ACTIONS}
          />
          <Input
            value={actor}
            onChange={(e) => setActor(e.target.value)}
            placeholder="操作者"
            className="h-9 w-full rounded-[10px] text-[12px] sm:w-32"
          />
          <Input
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="目标对象（支持模糊）"
            className="h-9 w-full rounded-[10px] font-mono text-[11.5px] sm:w-48"
          />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="关键字（操作者/目标/详情/IP）"
            className="h-9 w-full rounded-[10px] text-[12px] sm:min-w-44 sm:flex-1"
          />
          <div className="flex items-center gap-1.5">
            <DatePicker
              value={from}
              onChange={setFrom}
              ariaLabel="开始日期"
              placeholder="开始日期"
              wrapperClassName="w-[136px]"
              triggerClassName="h-9 text-[11.5px]"
            />
            <span className="text-[11px] text-[var(--ink-3)]">至</span>
            <DatePicker
              value={to}
              onChange={setTo}
              ariaLabel="结束日期"
              placeholder="结束日期"
              wrapperClassName="w-[136px]"
              triggerClassName="h-9 text-[11.5px]"
            />
          </div>
          {hasFilters ? (
            <Button variant="ghost" size="sm" className="h-9 rounded-[10px]" onClick={clearFilters}>
              <XIcon className="size-3.5" />
              清除筛选
            </Button>
          ) : null}
          <span className="ml-auto text-[11.5px] text-[var(--ink-3)]">共 {formatNumber(total)} 条</span>
        </div>
      </Toolbar>

      <div className="mt-4">
        {logs.error ? (
          <ErrorState error={logs.error} onRetry={logs.reload} />
        ) : logs.initialLoading ? (
          <LoadingRows rows={8} />
        ) : (logs.data?.items.length ?? 0) === 0 ? (
          <EmptyState icon={<ScrollTextIcon />} title={hasFilters ? "没有匹配的审计记录" : "没有审计记录"} />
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
                    <TableHead className="h-8 w-10" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {logs.data?.items.map((item) => (
                    <TableRow
                      key={item.id}
                      className="cursor-pointer border-[var(--line)] hover:bg-[var(--surface-2)]"
                      onClick={() => setDetail(item)}
                    >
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
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="查看详情"
                          onClick={(e) => {
                            e.stopPropagation()
                            setDetail(item)
                          }}
                        >
                          <EyeIcon className="size-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <PaginationBar page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
          </>
        )}
      </div>

      <AuditDetailDialog
        item={detail}
        onOpenChange={(o) => !o && setDetail(null)}
      />
    </div>
  )
}

function AuditDetailDialog({
  item,
  onOpenChange,
}: {
  item: AuditItem | null
  onOpenChange: (o: boolean) => void
}) {
  const detail = useAsync(
    () => (item ? admin.auditDetail(item.id) : Promise.resolve(null)),
    [item?.id],
    { enabled: !!item },
  )
  const data = detail.data && item && detail.data.id === item.id ? detail.data : null
  const jsonText = React.useMemo(() => {
    if (!data) return ""
    if (data.detail_json !== undefined && data.detail_json !== null) {
      return JSON.stringify(data.detail_json, null, 2)
    }
    if (!data.detail) return ""
    try {
      return JSON.stringify(JSON.parse(data.detail), null, 2)
    } catch {
      return data.detail
    }
  }, [data])

  return (
    <Dialog open={!!item} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>审计详情</DialogTitle>
          <DialogDescription>#{item?.id ?? ""}</DialogDescription>
        </DialogHeader>
        {item ? (
          <div className="flex flex-col gap-2 text-[12px]">
            <DetailRow label="时间">{formatDateTime(item.created_at)}</DetailRow>
            <DetailRow label="操作者">{item.actor || "—"}</DetailRow>
            <DetailRow label="动作">
              <StatusChip tone={/failed|denied|error/.test(item.action) ? "danger" : "default"}>{item.action}</StatusChip>
            </DetailRow>
            <DetailRow label="目标">
              <span className="font-mono text-[11px] break-all">{item.target || "—"}</span>
            </DetailRow>
            <DetailRow label="来源 IP">
              <span className="font-mono text-[11px]">{item.ip || "—"}</span>
            </DetailRow>
            <div className="mt-1">
              <p className="mb-1.5 text-[11px] text-[var(--ink-3)]">详情内容</p>
              {detail.error && !data ? (
                <p className="text-[11.5px] text-[var(--rose)]">{detail.error.message}</p>
              ) : !data ? (
                <div className="h-24 animate-pulse rounded-xl bg-[var(--surface-3)]" />
              ) : jsonText ? (
                <pre className="max-h-72 overflow-auto rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">
                  {jsonText}
                </pre>
              ) : (
                <p className="text-[11.5px] text-[var(--ink-3)]">无附加详情</p>
              )}
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-[var(--line)] py-1.5 last:border-0">
      <span className="shrink-0 text-[var(--ink-3)]">{label}</span>
      <span className="min-w-0 text-right break-all">{children}</span>
    </div>
  )
}
