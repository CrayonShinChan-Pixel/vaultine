import * as React from "react"
import { RefreshCwIcon, RotateCcwIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { ConfirmDialog, EmptyState, ErrorState, FileIconBadge, FormSelect, LoadingRows, PageHeader, PaginationBar } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { buckets as bucketApi, recycle as recycleApi, type RecycleItem } from "@/lib/api"
import { formatBytes, formatDateTime, formatRelative } from "@/lib/format"

const PAGE_SIZE = 20

export function RecyclePage() {
  const bucketList = useAsync(() => bucketApi.list(), [])
  const [bucket, setBucket] = React.useState("all")
  const [page, setPage] = React.useState(0)
  const list = useAsync(
    () =>
      recycleApi.list({
        bucket: bucket === "all" ? undefined : bucket,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }),
    [bucket, page],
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
    <div className="flex flex-col">
      <PageHeader
        eyebrow="存储"
        title="回收站"
        subtitle="已删除但尚未彻底清除的对象，可恢复或彻底删除。"
        actions={
          <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={list.reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      />

      <div className="mb-4 flex items-center gap-2">
        <FormSelect
          className="w-56"
          value={bucket}
          onChange={(v) => {
            setBucket(v)
            setPage(0)
          }}
          options={[
            { label: "全部存储桶", value: "all" },
            ...(bucketList.data ?? []).map((b) => ({ label: b.name, value: b.name })),
          ]}
        />
      </div>

      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : list.initialLoading ? (
        <LoadingRows rows={5} />
      ) : (list.data?.items.length ?? 0) === 0 ? (
        <EmptyState icon={<Trash2Icon />} title="回收站是空的" hint="删除对象后会出现在这里，可在保留期内恢复。" />
      ) : (
        <>
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
          <Table>
            <TableHeader>
              <TableRow className="border-[var(--line)] hover:bg-transparent">
                <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">对象</TableHead>
                <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] md:table-cell">存储桶</TableHead>
                <TableHead className="hidden h-8 w-28 text-right text-[11px] text-[var(--ink-3)] sm:table-cell">大小</TableHead>
                <TableHead className="hidden h-8 w-40 text-[11px] text-[var(--ink-3)] lg:table-cell">删除时间</TableHead>
                <TableHead className="h-8 w-44 text-right text-[11px] text-[var(--ink-3)]">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data?.items.map((item) => (
                <TableRow key={`${item.bucket}/${item.key}/${item.version_id ?? ""}`} className="border-[var(--line)] hover:bg-[var(--surface-2)]">
                  <TableCell className="max-w-[1px] pl-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileIconBadge name={item.key} size="sm" className="shrink-0" />
                      <span className="truncate text-[12.5px]">{item.key}</span>
                    </div>
                  </TableCell>
                  <TableCell className="hidden font-mono text-[11px] text-[var(--ink-3)] md:table-cell">{item.bucket}</TableCell>
                  <TableCell className="font-num hidden text-right text-[11.5px] sm:table-cell">{formatBytes(item.size)}</TableCell>
                  <TableCell className="hidden text-[11px] text-[var(--ink-3)] lg:table-cell" title={formatDateTime(item.deleted_at)}>
                    {formatRelative(item.deleted_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button size="xs" variant="outline" onClick={() => setTarget({ item, purge: false })}>
                        <RotateCcwIcon className="size-3" />
                        恢复
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-[var(--rose)] hover:text-[var(--rose)]"
                        onClick={() => setTarget({ item, purge: true })}
                      >
                        <Trash2Icon className="size-3" />
                        彻底删除
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <PaginationBar
          page={page}
          pageSize={PAGE_SIZE}
          total={list.data?.total ?? 0}
          onPageChange={setPage}
        />
        </>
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
