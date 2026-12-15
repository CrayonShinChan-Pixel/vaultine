import * as React from "react"
import { toast } from "sonner"
import { RefreshCwIcon, RotateCcwIcon, Trash2Icon } from "lucide-react"
import { ConfirmDialog } from "@/components/common/confirm"
import { FileIconBadge } from "@/components/common/file-icon"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Card } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { buckets as bucketApi, recycle as recycleApi, type RecycleItem } from "@/lib/api"
import { formatBytes, formatDateTime, formatRelative } from "@/lib/format"

export function RecyclePage() {
  const bucketList = useAsync(() => bucketApi.list(), [])
  const [bucket, setBucket] = React.useState("all")
  const list = useAsync(
    () => recycleApi.list({ bucket: bucket === "all" ? undefined : bucket, limit: 100 }),
    [bucket],
  )
  const [target, setTarget] = React.useState<{ item: RecycleItem; purge: boolean } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const targetShown = useLastNonNull(target)

  const act = async () => {
    if (!target) return
    setBusy(true)
    try {
      if (target.purge) {
        await recycleApi.purge(target.item.bucket, target.item.key)
        toast.success("已彻底删除")
      } else {
        await recycleApi.restore(target.item.bucket, target.item.key)
        toast.success("已恢复")
      }
      setTarget(null)
      list.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="存储"
        title="回收站"
        description="已删除但尚未彻底清除的对象"
        icon={<Trash2Icon className="size-5" />}
        actions={
          <Button variant="outline" size="sm" onClick={list.reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      />

      <div className="flex items-center gap-2">
        <Select
          items={[
            { label: "全部存储桶", value: "all" },
            ...(bucketList.data ?? []).map((b) => ({ label: b.name, value: b.name })),
          ]}
          value={bucket}
          onValueChange={(v) => setBucket(v as string)}
        >
          <SelectTrigger className="w-56">
            <SelectValue placeholder="全部存储桶" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部存储桶</SelectItem>
            {bucketList.data?.map((b) => (
              <SelectItem key={b.name} value={b.name}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {list.error ? (
        <ErrorBlock error={list.error} onRetry={list.reload} />
      ) : list.initialLoading ? (
        <LoadingRows rows={5} />
      ) : (list.data?.items.length ?? 0) === 0 ? (
        <EmptyBlock icon={<Trash2Icon />} title="回收站是空的" />
      ) : (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>对象</TableHead>
                <TableHead className="hidden md:table-cell">存储桶</TableHead>
                <TableHead className="hidden w-28 text-right sm:table-cell">大小</TableHead>
                <TableHead className="hidden w-40 lg:table-cell">删除时间</TableHead>
                <TableHead className="w-40 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data?.items.map((item, i) => (
                <motion.tr
                  key={`${item.bucket}/${item.key}/${item.version_id ?? ""}`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, delay: Math.min(i * 0.03, 0.25), ease: [0.16, 1, 0.3, 1] }}
                  className="border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50"
                >
                  <TableCell className="max-w-[1px]">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileIconBadge name={item.key} size="sm" className="shrink-0" />
                      <span className="truncate text-sm">{item.key}</span>
                    </div>
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs md:table-cell">{item.bucket}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">
                    {formatBytes(item.size)}
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground lg:table-cell" title={formatDateTime(item.deleted_at)}>
                    {formatRelative(item.deleted_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <ButtonGroup className="ml-auto">
                      <Button size="xs" variant="outline" onClick={() => setTarget({ item, purge: false })}>
                        <RotateCcwIcon className="size-3" />
                        恢复
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setTarget({ item, purge: true })}
                      >
                        <Trash2Icon className="size-3" />
                        彻底删除
                      </Button>
                    </ButtonGroup>
                  </TableCell>
                </motion.tr>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={targetShown?.purge ? "彻底删除？" : "恢复对象？"}
        description={targetShown ? `${targetShown.item.bucket}/${targetShown.item.key}` : undefined}
        confirmText={targetShown?.purge ? "彻底删除" : "恢复"}
        destructive={targetShown?.purge}
        loading={busy}
        icon={targetShown?.purge ? <Trash2Icon /> : <RotateCcwIcon />}
        onConfirm={act}
      />
    </div>
  )
}
