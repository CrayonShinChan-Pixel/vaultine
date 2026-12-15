import * as React from "react"
import { toast } from "sonner"
import { Link2Icon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { ConfirmDialog } from "@/components/common/confirm"
import { CopyButton } from "@/components/common/copy-button"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync } from "@/hooks/use-async"
import { shares as sharesApi, type PresignedLink } from "@/lib/api"
import { formatDateTime, formatRelative } from "@/lib/format"

export function SharesPage() {
  const { data, error, initialLoading, reload } = useAsync(() => sharesApi.list({ limit: 100 }), [])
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
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="存储"
        title="分享链接"
        description="已创建的预签名分享链接与有效期"
        icon={<Link2Icon className="size-5" />}
        actions={
          <Button variant="outline" size="sm" onClick={reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      />

      {error ? (
        <ErrorBlock error={error} onRetry={reload} />
      ) : initialLoading ? (
        <LoadingRows rows={4} />
      ) : (data?.items.length ?? 0) === 0 ? (
        <EmptyBlock
          icon={<Link2Icon />}
          title="还没有分享链接"
         
        />
      ) : (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>对象</TableHead>
                <TableHead className="hidden lg:table-cell">创建者</TableHead>
                <TableHead className="hidden w-40 sm:table-cell">有效期</TableHead>
                <TableHead className="w-28">状态</TableHead>
                <TableHead className="w-28 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.items.map((link, i) => {
                const expired = new Date(link.expires_at).getTime() < Date.now()
                const absolute = new URL(link.url, window.location.origin).toString()
                return (
                  <motion.tr
                    key={link.id}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay: Math.min(i * 0.03, 0.25), ease: [0.16, 1, 0.3, 1] }}
                    className="border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50"
                  >
                    <TableCell className="max-w-[1px]">
                      <p className="truncate text-sm">
                        <span className="font-mono text-xs text-muted-foreground">{link.bucket}/</span>
                        {link.key}
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">创建于 {formatRelative(link.created_at)}</p>
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">{link.created_by}</TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell" title={formatDateTime(link.expires_at)}>
                      {formatRelative(link.expires_at)}
                    </TableCell>
                    <TableCell>
                      {link.revoked ? (
                        <Badge variant="destructive">已吊销</Badge>
                      ) : expired ? (
                        <Badge variant="outline">已过期</Badge>
                      ) : (
                        <Badge variant="secondary">有效</Badge>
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
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                  </motion.tr>
                )
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title="吊销分享链接？"
       
        confirmText="吊销"
        destructive
        loading={busy}
        icon={<Trash2Icon />}
        onConfirm={revoke}
      />
    </div>
  )
}
