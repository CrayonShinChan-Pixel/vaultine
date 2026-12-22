import * as React from "react"
import { RefreshCwIcon, RotateCcwIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { ConfirmDialog, EmptyState, ErrorState, FileIconBadge, FormSelect, LoadingRows, PageHeader, PaginationBar } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useClampPage } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { buckets as bucketApi, recycle as recycleApi, type RecycleItem } from "@/lib/api"
import { formatBytes, formatDateTime, formatRelative } from "@/lib/format"

const PAGE_SIZE = 20

type RecycleAction =
  | { type: "restore"; item: RecycleItem }
  | { type: "purge"; item: RecycleItem }
  | { type: "batch-restore"; items: RecycleItem[] }
  | { type: "batch-purge"; items: RecycleItem[] }
  | { type: "empty" }

const itemKey = (item: RecycleItem) => `${item.bucket}\u0000${item.key}`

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
  const [action, setAction] = React.useState<RecycleAction | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const actionShown = useLastNonNull(action)
  useClampPage(page, PAGE_SIZE, list.data?.total, setPage)

  React.useEffect(() => {
    setSelected(new Set())
  }, [bucket, page])

  const items = list.data?.items ?? []
  const selectedItems = items.filter((i) => selected.has(itemKey(i)))
  const allSelected = items.length > 0 && items.every((i) => selected.has(itemKey(i)))

  const toggle = (item: RecycleItem) =>
    setSelected((prev) => {
      const next = new Set(prev)
      const k = itemKey(item)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })

  const act = async () => {
    if (!action) return
    setBusy(true)
    try {
      if (action.type === "restore") {
        await recycleApi.restore(action.item.bucket, action.item.key)
        toast.success("已恢复")
      } else if (action.type === "purge") {
        await recycleApi.purge(action.item.bucket, action.item.key)
        toast.success("已彻底删除")
      } else if (action.type === "batch-restore") {
        const res = await recycleApi.batchRestore(action.items.map((i) => ({ bucket: i.bucket, key: i.key })))
        if (res.errors.length > 0) {
          toast.warning(`已恢复 ${res.restored} 个，${res.errors.length} 个失败`)
        } else {
          toast.success(`已恢复 ${res.restored} 个对象`)
        }
      } else if (action.type === "batch-purge") {
        const res = await recycleApi.batchPurge(action.items.map((i) => ({ bucket: i.bucket, key: i.key })))
        if (res.errors.length > 0) {
          toast.warning(`已彻底删除 ${res.purged} 个，${res.errors.length} 个失败`)
        } else {
          toast.success(`已彻底删除 ${res.purged} 个对象`)
        }
      } else {
        const res = await recycleApi.empty(bucket === "all" ? undefined : bucket)
        if (res.errors.length > 0) {
          toast.warning(`已清空 ${res.purged} 个，${res.errors.length} 个失败`)
        } else {
          toast.success(`回收站已清空（${res.purged} 个对象）`)
        }
      }
      setAction(null)
      setSelected(new Set())
      list.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败")
    } finally {
      setBusy(false)
    }
  }

  const dialogCopy = (a: RecycleAction | null) => {
    if (!a) return { title: "", description: undefined as string | undefined, confirmText: "确定", destructive: false }
    if (a.type === "restore") {
      return { title: "恢复对象？", description: `${a.item.bucket}/${a.item.key}`, confirmText: "恢复", destructive: false }
    }
    if (a.type === "purge") {
      return {
        title: "彻底删除？",
        description: `${a.item.bucket}/${a.item.key}`,
        confirmText: "彻底删除",
        destructive: true,
      }
    }
    if (a.type === "batch-restore") {
      return {
        title: `恢复选中的 ${a.items.length} 个对象？`,
        description: "它们会重新出现在原存储桶中。",
        confirmText: "批量恢复",
        destructive: false,
      }
    }
    if (a.type === "batch-purge") {
      return {
        title: `彻底删除选中的 ${a.items.length} 个对象？`,
        description: "彻底删除后无法恢复。",
        confirmText: "批量彻底删除",
        destructive: true,
      }
    }
    return {
      title: "清空回收站？",
      description: bucket === "all" ? "将彻底删除所有存储桶回收站中的对象，无法恢复。" : `将彻底删除 ${bucket} 回收站中的全部对象，无法恢复。`,
      confirmText: "清空回收站",
      destructive: true,
    }
  }
  const copy = dialogCopy(actionShown ?? null)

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

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FormSelect
          className="w-48"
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
        <div className="flex flex-1 flex-wrap items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className="h-9 rounded-[10px]"
            disabled={selectedItems.length === 0 || busy}
            onClick={() => setAction({ type: "batch-restore", items: selectedItems })}
          >
            <RotateCcwIcon className="size-3.5" />
            批量恢复{selectedItems.length > 0 ? `（${selectedItems.length}）` : ""}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-9 rounded-[10px] text-[var(--rose)] hover:text-[var(--rose)]"
            disabled={selectedItems.length === 0 || busy}
            onClick={() => setAction({ type: "batch-purge", items: selectedItems })}
          >
            <Trash2Icon className="size-3.5" />
            批量彻底删除
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-9 rounded-[10px] text-[var(--rose)] hover:text-[var(--rose)]"
            disabled={items.length === 0 || busy}
            onClick={() => setAction({ type: "empty" })}
          >
            清空回收站
          </Button>
        </div>
      </div>

      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : list.initialLoading ? (
        <LoadingRows rows={5} />
      ) : items.length === 0 ? (
        <EmptyState icon={<Trash2Icon />} title="回收站是空的" hint="删除对象后会出现在这里，可在保留期内恢复。" />
      ) : (
        <>
          <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
            <Table>
              <TableHeader>
                <TableRow className="border-[var(--line)] hover:bg-transparent">
                  <TableHead className="h-8 w-9 pl-3">
                    <Checkbox
                      checked={allSelected}
                      onCheckedChange={(c) => setSelected(c ? new Set(items.map(itemKey)) : new Set())}
                      aria-label="全选"
                    />
                  </TableHead>
                  <TableHead className="h-8 text-[11px] text-[var(--ink-3)]">对象</TableHead>
                  <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] md:table-cell">存储桶</TableHead>
                  <TableHead className="hidden h-8 w-28 text-right text-[11px] text-[var(--ink-3)] sm:table-cell">大小</TableHead>
                  <TableHead className="hidden h-8 w-40 text-[11px] text-[var(--ink-3)] lg:table-cell">删除时间</TableHead>
                  <TableHead className="h-8 w-44 text-right text-[11px] text-[var(--ink-3)]">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow
                    key={`${item.bucket}/${item.key}/${item.version_id ?? ""}`}
                    className="border-[var(--line)] hover:bg-[var(--surface-2)]"
                  >
                    <TableCell className="pl-3" onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.has(itemKey(item))}
                        onCheckedChange={() => toggle(item)}
                        aria-label={`选择 ${item.key}`}
                      />
                    </TableCell>
                    <TableCell className="max-w-[1px]">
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
                        <Button size="xs" variant="outline" onClick={() => setAction({ type: "restore", item })}>
                          <RotateCcwIcon className="size-3" />
                          恢复
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          className="text-[var(--rose)] hover:text-[var(--rose)]"
                          onClick={() => setAction({ type: "purge", item })}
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
          <PaginationBar page={page} pageSize={PAGE_SIZE} total={list.data?.total ?? 0} onPageChange={setPage} />
        </>
      )}

      <ConfirmDialog
        open={!!action}
        onOpenChange={(o) => !o && setAction(null)}
        title={copy.title}
        description={copy.description}
        confirmText={copy.confirmText}
        destructive={copy.destructive}
        loading={busy}
        icon={copy.destructive ? <Trash2Icon /> : <RotateCcwIcon />}
        onConfirm={act}
      />
    </div>
  )
}
