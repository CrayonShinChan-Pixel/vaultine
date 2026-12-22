import * as React from "react"
import { Link2Icon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { ConfirmDialog, CopyButton, EmptyState, ErrorState, LoadingRows, PageHeader, PaginationBar, StatusChip } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync } from "@/hooks/use-async"
import { shares as sharesApi, type PresignedLink } from "@/lib/api"
import { formatDateTime, formatRelative } from "@/lib/format"

const PAGE_SIZE = 20

export function SharesPage() {
  const [page, setPage] = React.useState(0)
  const { data, error, initialLoading, reload } = useAsync(
    () => sharesApi.list({ limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
    [page],
  )
  const [target, setTarget] = React.useState<PresignedLink | null>(null)
  const [busy, setBusy] = React.useState(false)

  const revoke = async () => {
    if (!target) return
    setBusy(true)
    try {
      await sharesApi.revoke(target.id)
      toast.success("链接已吊销")
      setTarget(null)
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "吊销失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col">
      <PageHeader
        eyebrow="存储"
        title="分享链接"
        subtitle="已创建的预签名分享链接与有效期管理。"
        actions={
          <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      />

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : initialLoading ? (
        <LoadingRows rows={4} />
      ) : (data?.items.length ?? 0) === 0 ? (
        <EmptyState icon={<Link2Icon />} title="还没有分享链接" hint="在对象详情或操作菜单中创建预签名分享链接。" />
      ) : (
        <>
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
          <Table>
            <TableHeader>
              <TableRow className="border-[var(--line)] hover:bg-transparent">
                <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">对象</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] lg:table-cell">创建者</TableHead>
                <TableHead className="hidden h-8 w-40 text-[11px] text-[var(--ink-3)] sm:table-cell">有效期</TableHead>
                <TableHead className="h-8 w-24 text-[11px] text-[var(--ink-3)]">状态</TableHead>
                <TableHead className="h-8 w-28 text-right text-[11px] text-[var(--ink-3)]">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.items.map((link) => {
                const expired = new Date(link.expires_at).getTime() < Date.now()
                const absolute = new URL(link.url, window.location.origin).toString()
                return (
                  <TableRow key={link.id} className="border-[var(--line)] hover:bg-[var(--surface-2)]">
                    <TableCell className="max-w-[1px] pl-3">
                      <p className="truncate text-[12.5px]">
                        <span className="font-mono text-[11px] text-[var(--ink-3)]">{link.bucket}/</span>
                        {link.key}
                      </p>
                      <p className="truncate text-[10.5px] text-[var(--ink-3)]">创建于 {formatRelative(link.created_at)}</p>
                    </TableCell>
                    <TableCell className="hidden text-[12px] text-[var(--ink-2)] lg:table-cell">{link.created_by}</TableCell>
                    <TableCell className="hidden text-[11.5px] text-[var(--ink-3)] sm:table-cell" title={formatDateTime(link.expires_at)}>
                      {formatRelative(link.expires_at)}
                    </TableCell>
                    <TableCell>
                      {link.revoked ? (
                        <StatusChip tone="danger">已吊销</StatusChip>
                      ) : expired ? (
                        <StatusChip>已过期</StatusChip>
                      ) : (
                        <StatusChip tone="success">有效</StatusChip>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <CopyButton value={absolute} size="icon-sm" variant="ghost" label="复制链接" />
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={link.revoked}
                          onClick={() => setTarget(link)}
                          aria-label="吊销"
                          className="text-[var(--ink-3)] hover:text-[var(--rose)]"
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
        <PaginationBar page={page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPageChange={setPage} />
        </>
      )}

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title="吊销分享链接？"
        description="吊销后该链接立即失效，无法恢复。"
        confirmText="吊销"
        destructive
        loading={busy}
        icon={<Trash2Icon />}
        onConfirm={revoke}
      />
    </div>
  )
}
