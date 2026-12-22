import * as React from "react"
import { RefreshCwIcon } from "lucide-react"

import { ErrorState, FormSelect, LoadingRows, PaginationBar } from "@/components/design"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useAsync, useClampPage } from "@/hooks/use-async"
import { admin } from "@/lib/api"
import { formatDateTime, formatNumber } from "@/lib/format"

const LOG_LEVELS = [
  { label: "全部级别", value: "all" },
  { label: "debug", value: "debug" },
  { label: "info", value: "info" },
  { label: "warn", value: "warn" },
  { label: "error", value: "error" },
]

const PAGE_SIZE = 100

export function LogsTab() {
  const [level, setLevel] = React.useState("all")
  const [page, setPage] = React.useState(0)
  const logs = useAsync(
    () => admin.logs(level === "all" ? undefined : level, PAGE_SIZE, page * PAGE_SIZE),
    [level, page],
  )
  useClampPage(page, PAGE_SIZE, logs.data?.total, setPage)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <FormSelect
          className="w-36"
          value={level}
          onChange={(v) => {
            setLevel(v)
            setPage(0)
          }}
          options={LOG_LEVELS}
        />
        <Button variant="outline" size="sm" className="h-10 rounded-[10px]" onClick={logs.reload}>
          <RefreshCwIcon className="size-3.5" />
          刷新
        </Button>
        <span className="text-[11.5px] text-[var(--ink-3)]">缓冲 {formatNumber(logs.data?.total_buffered ?? 0)} 条</span>
      </div>

      {logs.initialLoading ? (
        <LoadingRows rows={6} />
      ) : logs.error ? (
        <ErrorState error={logs.error} onRetry={logs.reload} />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
          <ScrollArea className="h-[480px]">
            <div className="divide-y divide-[var(--line)]">
              {logs.data?.items.map((line, i) => (
                <div key={`${line.time}-${i}`} className="flex items-start gap-3 px-3 py-1.5 font-mono text-[10.5px]">
                  <span className="shrink-0 text-[var(--ink-3)]">{formatDateTime(line.time)}</span>
                  <Badge
                    variant={line.level === "error" ? "destructive" : line.level === "warn" ? "outline" : "secondary"}
                    className="h-4 shrink-0 px-1 text-[9.5px] uppercase"
                  >
                    {line.level}
                  </Badge>
                  <span className="min-w-0 break-all text-[var(--ink-2)]">{line.message}</span>
                </div>
              ))}
            </div>
          </ScrollArea>
        </div>
      )}

      {!logs.error && !logs.initialLoading ? (
        <PaginationBar page={page} pageSize={PAGE_SIZE} total={logs.data?.total ?? 0} onPageChange={setPage} />
      ) : null}

      <p className="text-[10.5px] text-[var(--ink-3)]">{logs.data?.note}</p>
    </div>
  )
}
