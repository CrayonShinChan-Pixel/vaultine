import * as React from "react"
import { Link2Icon, LockIcon, QrCodeIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { ConfirmDialog, CopyButton, EmptyState, ErrorState, LoadingRows, PageHeader, PaginationBar, StatusChip } from "@/components/design"
import { QrCode } from "@/components/qr-code"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useClampPage } from "@/hooks/use-async"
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
  const [qrTarget, setQrTarget] = React.useState<PresignedLink | null>(null)
  const [busy, setBusy] = React.useState(false)
  useClampPage(page, PAGE_SIZE, data?.total, setPage)
  const qrAbsolute = React.useMemo(
    () => (qrTarget ? new URL(qrTarget.url, window.location.origin).toString() : ""),
    [qrTarget],
  )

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
        subtitle="已创建的预签名分享链接，支持访问密码、下载次数限制、备注与二维码。"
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
                  <TableHead className="hidden h-8 w-36 text-[11px] text-[var(--ink-3)] sm:table-cell">有效期</TableHead>
                  <TableHead className="h-8 w-28 text-[11px] text-[var(--ink-3)]">状态</TableHead>
                  <TableHead className="h-8 w-28 text-right text-[11px] text-[var(--ink-3)]">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.items.map((link) => {
                  const expired = new Date(link.expires_at).getTime() < Date.now()
                  const downloadCount = link.download_count ?? 0
                  const exhausted =
                    link.max_downloads != null && link.max_downloads > 0 && downloadCount >= link.max_downloads
                  const absolute = new URL(link.url, window.location.origin).toString()
                  return (
                    <TableRow key={link.id} className="border-[var(--line)] hover:bg-[var(--surface-2)]">
                      <TableCell className="max-w-[1px] pl-3">
                        <p className="truncate text-[12.5px]">
                          <span className="font-mono text-[11px] text-[var(--ink-3)]">{link.bucket}/</span>
                          {link.key}
                        </p>
                        {link.note ? (
                          <p className="mt-0.5 truncate text-[11px] font-medium text-[var(--ink-2)]">{link.note}</p>
                        ) : null}
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--ink-3)]">
                          <span>创建于 {formatRelative(link.created_at)}</span>
                          <span>· 已下载 {downloadCount}{link.max_downloads != null ? ` / ${link.max_downloads}` : ""} 次</span>
                          {link.has_password ? (
                            <span className="inline-flex items-center gap-0.5 text-[var(--ink-2)]">
                              <LockIcon className="size-2.5" />
                              有密码
                            </span>
                          ) : null}
                        </div>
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
                        ) : exhausted ? (
                          <StatusChip tone="warning">次数已用完</StatusChip>
                        ) : (
                          <StatusChip tone="success">有效</StatusChip>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="查看二维码"
                            disabled={link.revoked}
                            onClick={() => setQrTarget(link)}
                          >
                            <QrCodeIcon className="size-3.5" />
                          </Button>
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

      <Dialog open={!!qrTarget} onOpenChange={(o) => !o && setQrTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>分享二维码</DialogTitle>
            <DialogDescription className="break-all">
              {qrTarget ? `${qrTarget.bucket}/${qrTarget.key}` : ""}
            </DialogDescription>
          </DialogHeader>
          {qrTarget ? (
            <div className="flex flex-col items-center gap-3">
              <QrCode value={qrAbsolute} size={220} className="border border-[var(--line)]" />
              {qrTarget.note ? <p className="text-[12px] font-medium">{qrTarget.note}</p> : null}
              <div className="flex w-full items-center gap-2">
                <Input
                  readOnly
                  value={qrAbsolute}
                  className="h-9 rounded-[10px] font-mono text-[11px]"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <CopyButton value={qrAbsolute} variant="outline" size="sm" label="复制" />
              </div>
              <p className="text-center text-[10.5px] leading-5 text-[var(--ink-3)]">
                有效期至 {formatDateTime(qrTarget.expires_at)} · 已下载 {qrTarget.download_count ?? 0}
                {qrTarget.max_downloads != null ? ` / ${qrTarget.max_downloads}` : ""} 次
                {qrTarget.has_password ? "。该链接设置了访问密码，请将密码单独告知访问者。" : "。"}
              </p>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setQrTarget(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
