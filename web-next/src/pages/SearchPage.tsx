import * as React from "react"
import {
  ArrowUpRightIcon,
  FilterIcon,
  Loader2Icon,
  RotateCcwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react"
import { useNavigate } from "react-router-dom"

import { DatePicker } from "@/components/date-picker"
import {
  EmptyState,
  ErrorState,
  FileIconBadge,
  FormInput,
  FormSelect,
  LoadingRows,
  PaginationBar,
  Panel,
} from "@/components/design"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useClampPage, useDebounced } from "@/hooks/use-async"
import { buckets as bucketApi, search as searchApi, type SearchItem, type SearchQuery } from "@/lib/api"
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format"

const PAGE_SIZE = 20

interface Filters {
  bucket: string
  ext: string
  tagKey: string
  tagValue: string
  minSize: string
  maxSize: string
  from: string
  to: string
}

const EMPTY_FILTERS: Filters = {
  bucket: "all",
  ext: "",
  tagKey: "",
  tagValue: "",
  minSize: "",
  maxSize: "",
  from: "",
  to: "",
}

function daysAgo(days: number): string {
  const date = new Date(Date.now() - days * 86400_000)
  return date.toISOString().slice(0, 10)
}

export function SearchPage() {
  const navigate = useNavigate()
  const bucketList = useAsync(() => bucketApi.list(), [])

  const [q, setQ] = React.useState("")
  const [filters, setFilters] = React.useState<Filters>(EMPTY_FILTERS)
  const [page, setPage] = React.useState(0)
  const [mobileFiltersOpen, setMobileFiltersOpen] = React.useState(false)

  const debouncedQ = useDebounced(q, 350)

  const updateFilters = (patch: Partial<Filters>) => {
    setFilters((prev) => ({ ...prev, ...patch }))
    setPage(0)
  }

  const query = React.useMemo<SearchQuery>(
    () => ({
      q: debouncedQ.trim() || undefined,
      bucket: filters.bucket === "all" ? undefined : filters.bucket,
      ext: filters.ext.trim() || undefined,
      tag_key: filters.tagKey.trim() || undefined,
      tag_value: filters.tagValue.trim() || undefined,
      min_size: filters.minSize ? Number(filters.minSize) : undefined,
      max_size: filters.maxSize ? Number(filters.maxSize) : undefined,
      from: filters.from ? `${filters.from}T00:00:00Z` : undefined,
      to: filters.to ? `${filters.to}T23:59:59Z` : undefined,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    }),
    [debouncedQ, filters, page],
  )

  const hasFilter = !!(
    query.q ||
    query.bucket ||
    query.ext ||
    query.tag_key ||
    query.min_size ||
    query.max_size ||
    query.from ||
    query.to
  )

  const advancedFilterCount = [
    filters.bucket !== "all",
    !!filters.ext.trim(),
    !!filters.tagKey.trim() || !!filters.tagValue.trim(),
    !!filters.minSize || !!filters.maxSize,
    !!filters.from || !!filters.to,
  ].filter(Boolean).length

  const activeChips: { key: string; label: string; onClear: () => void }[] = []
  if (filters.bucket !== "all") {
    activeChips.push({
      key: "bucket",
      label: `桶：${filters.bucket}`,
      onClear: () => updateFilters({ bucket: "all" }),
    })
  }
  if (filters.ext.trim()) {
    activeChips.push({
      key: "ext",
      label: `类型：.${filters.ext.trim().replace(/^\./, "")}`,
      onClear: () => updateFilters({ ext: "" }),
    })
  }
  if (filters.tagKey.trim() || filters.tagValue.trim()) {
    activeChips.push({
      key: "tag",
      label: `标签：${filters.tagKey.trim() || "*"}=${filters.tagValue.trim() || "*"}`,
      onClear: () => updateFilters({ tagKey: "", tagValue: "" }),
    })
  }
  if (filters.minSize || filters.maxSize) {
    const min = filters.minSize ? formatBytes(Number(filters.minSize)) : "0 B"
    const max = filters.maxSize ? formatBytes(Number(filters.maxSize)) : "不限"
    activeChips.push({
      key: "size",
      label: `大小：${min} ~ ${max}`,
      onClear: () => updateFilters({ minSize: "", maxSize: "" }),
    })
  }
  if (filters.from || filters.to) {
    activeChips.push({
      key: "date",
      label: `时间：${filters.from || "最早"} ~ ${filters.to || "最新"}`,
      onClear: () => updateFilters({ from: "", to: "" }),
    })
  }

  const results = useAsync(() => searchApi.objects(query), [JSON.stringify(query)], { enabled: hasFilter })

  const total = results.data?.total ?? 0
  const items = results.data?.items ?? []
  useClampPage(page, PAGE_SIZE, results.data?.total, setPage)

  const reset = () => {
    setQ("")
    setFilters(EMPTY_FILTERS)
    setPage(0)
  }

  const filterForm = (
    <FilterFields
      filters={filters}
      buckets={bucketList.data ?? []}
      onChange={updateFilters}
    />
  )

  return (
    <div className="flex flex-col gap-3">
      {/* 搜索主卡片 */}
      <div className="panel relative overflow-hidden rounded-2xl p-2.5 sm:p-3.5">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(620px_180px_at_8%_0%,color-mix(in_oklch,var(--brand)_10%,transparent),transparent_70%)]"
        />
        <div className="relative flex flex-col gap-2">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <InputGroup className="h-11 flex-1 rounded-xl border-[var(--line-strong)] bg-[var(--surface-2)] focus-within:border-[var(--brand)] focus-within:ring-3 focus-within:ring-[var(--brand-ring)]">
              <InputGroupAddon>
                <SearchIcon className="text-[var(--brand)]" />
              </InputGroupAddon>
              <InputGroupInput
                autoFocus
                className="h-11 text-[13px]"
                placeholder="搜索对象键名，例如 logs/2026/app.log…"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value)
                  setPage(0)
                }}
              />
              {q ? (
                <InputGroupAddon align="inline-end">
                  <button
                    type="button"
                    aria-label="清除关键字"
                    className="grid size-6 place-items-center rounded-md text-[var(--ink-3)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--ink)]"
                    onClick={() => {
                      setQ("")
                      setPage(0)
                    }}
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                className="h-11 flex-1 rounded-[10px] lg:hidden"
                onClick={() => setMobileFiltersOpen(true)}
              >
                <SlidersHorizontalIcon className="size-3.5" />
                筛选条件
                {advancedFilterCount > 0 ? (
                  <span className="grid size-4 place-items-center rounded-full bg-[var(--brand)] text-[9px] font-semibold text-white">
                    {advancedFilterCount}
                  </span>
                ) : null}
              </Button>
              {hasFilter ? (
                <Button
                  variant="ghost"
                  className="h-11 rounded-[10px] text-[var(--ink-3)] lg:h-9"
                  onClick={reset}
                >
                  <RotateCcwIcon className="size-3.5" />
                  重置
                </Button>
              ) : null}
            </div>
          </div>

          {activeChips.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-3)]">
              {activeChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={chip.onClear}
                  className="group inline-flex h-6 items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--surface-2)] px-2 text-[10.5px] text-[var(--ink-2)] transition-colors hover:border-[var(--brand)]/30 hover:bg-[var(--brand-soft)]"
                >
                  <span className="max-w-[220px] truncate">{chip.label}</span>
                  <XIcon className="size-2.5 text-[var(--ink-3)] group-hover:text-[var(--brand-strong)]" />
                </button>
              ))}
            </div>
          ) : (
            <span className="hidden text-[11px] text-[var(--ink-3)] sm:block">
              支持按桶、扩展名、标签、大小与修改时间组合筛选
            </span>
          )}
        </div>
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-[238px_minmax(0,1fr)] xl:grid-cols-[260px_minmax(0,1fr)]">
        {/* 桌面筛选侧栏 */}
        <Panel
          className="sticky top-3 hidden lg:flex"
          title="筛选条件"
          icon={<FilterIcon className="size-3.5" />}
          extra={
            activeChips.length > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 rounded-md px-1.5 text-[10.5px] text-[var(--ink-3)]"
                onClick={() => updateFilters(EMPTY_FILTERS)}
              >
                重置
              </Button>
            ) : null
          }
        >
          {filterForm}
        </Panel>

        {/* 结果区 */}
        <section className="flex min-w-0 flex-col gap-2">
          <div className="flex min-h-7 flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-3)]">
              {hasFilter ? (
                <>
                  <span>找到</span>
                  <span className="font-num text-[13px] font-semibold text-[var(--ink)]">{formatNumber(total)}</span>
                  <span>个对象</span>
                  {results.loading ? <Loader2Icon className="size-3 animate-spin text-[var(--brand)]" /> : null}
                </>
              ) : (
                <span>对象搜索</span>
              )}
            </div>
          </div>

          {!hasFilter ? (
            <SearchIntro
              buckets={bucketList.data?.length ?? 0}
              onQuick={(patch, keyword) => {
                if (keyword !== undefined) setQ(keyword)
                updateFilters(patch)
              }}
            />
          ) : results.error ? (
            <ErrorState error={results.error} onRetry={results.reload} />
          ) : results.initialLoading ? (
            <LoadingRows rows={6} />
          ) : items.length === 0 ? (
            <EmptyState
              icon={<SearchIcon />}
              title="没有匹配的对象"
              hint="尝试减少筛选条件，或更换关键字后再试。"
              action={
                <Button variant="outline" className="h-8 rounded-[10px]" onClick={reset}>
                  <RotateCcwIcon className="size-3.5" />
                  重置条件
                </Button>
              }
            />
          ) : (
            <>
              {/* 桌面表格 */}
              <div className="hidden overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)] md:block">
                <Table>
                  <TableHeader>
                    <TableRow className="border-[var(--line)] hover:bg-transparent">
                      <TableHead className="h-8 pl-3 text-[11px] text-[var(--ink-3)]">对象</TableHead>
                      <TableHead className="hidden h-8 text-[11px] text-[var(--ink-3)] lg:table-cell">存储桶</TableHead>
                      <TableHead className="h-8 w-24 text-right text-[11px] text-[var(--ink-3)]">大小</TableHead>
                      <TableHead className="hidden h-8 w-40 text-[11px] text-[var(--ink-3)] xl:table-cell">修改时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => (
                      <SearchRow
                        key={`${item.bucket}/${item.key}`}
                        item={item}
                        onOpen={() =>
                          navigate(
                            `/buckets/${encodeURIComponent(item.bucket)}?key=${encodeURIComponent(item.key)}`,
                          )
                        }
                      />
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* 移动端卡片列表 */}
              <div className="flex flex-col gap-2 md:hidden">
                {items.map((item) => (
                  <SearchCard
                    key={`${item.bucket}/${item.key}`}
                    item={item}
                    onOpen={() =>
                      navigate(`/buckets/${encodeURIComponent(item.bucket)}?key=${encodeURIComponent(item.key)}`)
                    }
                  />
                ))}
              </div>

              <PaginationBar page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
            </>
          )}
        </section>
      </div>

      {/* 移动端筛选抽屉 */}
      <Sheet open={mobileFiltersOpen} onOpenChange={setMobileFiltersOpen}>
        <SheetContent
          side="bottom"
          className="max-h-[86dvh] gap-0 overflow-hidden rounded-t-3xl border-t border-[var(--line)] bg-[var(--card)] p-0"
        >
          <SheetHeader className="border-b border-[var(--line)] px-4 py-3">
            <SheetTitle className="font-display text-[15px] font-semibold tracking-[-0.015em]">
              筛选条件
            </SheetTitle>
            <SheetDescription className="text-[11px] text-[var(--ink-3)]">
              选择存储桶、类型、标签、大小或修改时间范围。
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{filterForm}</div>
          <div className="flex items-center gap-2 border-t border-[var(--line)] px-4 py-3">
            <Button
              variant="outline"
              className="h-9 flex-1 rounded-[10px]"
              onClick={() => updateFilters(EMPTY_FILTERS)}
            >
              <RotateCcwIcon className="size-3.5" />
              重置
            </Button>
            <Button className="h-9 flex-1 rounded-[10px]" onClick={() => setMobileFiltersOpen(false)}>
              查看结果
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

function FilterFields({
  filters,
  buckets,
  onChange,
}: {
  filters: Filters
  buckets: { name: string }[]
  onChange: (patch: Partial<Filters>) => void
}) {
  return (
    <div className="flex flex-col gap-3">
      <FormSelect
        label="存储桶"
        value={filters.bucket}
        onChange={(v) => onChange({ bucket: v })}
        options={[
          { label: "全部存储桶", value: "all" },
          ...buckets.map((b) => ({ label: b.name, value: b.name })),
        ]}
      />
      <FormInput
        label="扩展名"
        value={filters.ext}
        onChange={(v) => onChange({ ext: v })}
        placeholder="png、json、zip…"
        className="font-mono text-xs"
      />
      <div className="grid grid-cols-2 gap-2">
        <FormInput
          label="标签键"
          value={filters.tagKey}
          onChange={(v) => onChange({ tagKey: v })}
          placeholder="key"
          className="font-mono text-xs"
        />
        <FormInput
          label="标签值"
          value={filters.tagValue}
          onChange={(v) => onChange({ tagValue: v })}
          placeholder="value"
          className="font-mono text-xs"
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <FormInput
          label="最小大小"
          value={filters.minSize}
          onChange={(v) => onChange({ minSize: v })}
          type="number"
          placeholder="字节"
        />
        <FormInput
          label="最大大小"
          value={filters.maxSize}
          onChange={(v) => onChange({ maxSize: v })}
          type="number"
          placeholder="字节"
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <DatePicker
          label="起始日期"
          value={filters.from}
          onChange={(v) => onChange({ from: v })}
          placeholder="不限"
        />
        <DatePicker
          label="结束日期"
          value={filters.to}
          onChange={(v) => onChange({ to: v })}
          placeholder="不限"
        />
      </div>
    </div>
  )
}

function SearchRow({ item, onOpen }: { item: SearchItem; onOpen: () => void }) {
  return (
    <TableRow
      onClick={onOpen}
      className="group cursor-pointer border-[var(--line)] transition-colors hover:bg-[var(--surface-2)]"
    >
      <TableCell className="max-w-[1px] pl-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <FileIconBadge name={item.key} contentType={item.content_type} size="sm" className="shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1 truncate text-[12.5px]">
              <span className="truncate">{item.key}</span>
              <ArrowUpRightIcon className="size-3 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-60" />
            </p>
            <div className="mt-1 flex items-center gap-1.5 lg:hidden">
              <span className="rounded bg-[var(--surface-2)] px-1 py-0.5 font-mono text-[10px] text-[var(--ink-3)]">
                {item.bucket}
              </span>
              {item.tags && Object.keys(item.tags).length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {Object.entries(item.tags)
                    .slice(0, 3)
                    .map(([k, v]) => (
                      <Badge key={k} variant="outline" className="h-4 px-1 font-mono text-[9.5px]">
                        {k}={v}
                      </Badge>
                    ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <span className="rounded-md bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-2)]">
          {item.bucket}
        </span>
      </TableCell>
      <TableCell className="font-num text-right text-[11.5px]">{formatBytes(item.size)}</TableCell>
      <TableCell className="hidden text-[11px] text-[var(--ink-3)] xl:table-cell">
        {formatDateTime(item.last_modified)}
      </TableCell>
    </TableRow>
  )
}

function SearchCard({ item, onOpen }: { item: SearchItem; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="panel group flex w-full items-start gap-2.5 rounded-2xl p-2.5 text-left transition-shadow active:scale-[0.995]"
    >
      <FileIconBadge name={item.key} contentType={item.content_type} size="sm" className="shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-1">
          <p className="line-clamp-2 min-w-0 flex-1 text-[12px] leading-4.5 font-medium break-all text-[var(--ink)]">
            {item.key}
          </p>
          <ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--ink-3)] opacity-60 transition-transform group-hover:translate-x-0.5" />
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px] text-[var(--ink-3)]">
          <span className="rounded bg-[var(--surface-2)] px-1 py-0.5 font-mono text-[var(--ink-2)]">
            {item.bucket}
          </span>
          <span className="font-num">{formatBytes(item.size)}</span>
          <span>·</span>
          <span>{formatDateTime(item.last_modified)}</span>
        </div>
        {item.tags && Object.keys(item.tags).length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {Object.entries(item.tags)
              .slice(0, 3)
              .map(([k, v]) => (
                <Badge key={k} variant="outline" className="h-4 px-1 font-mono text-[9px]">
                  {k}={v}
                </Badge>
              ))}
          </div>
        ) : null}
      </div>
    </button>
  )
}

function SearchIntro({
  buckets,
  onQuick,
}: {
  buckets: number
  onQuick: (patch: Partial<Filters>, keyword?: string) => void
}) {
  const suggestions = [
    { label: "PNG 图片", patch: { ext: "png" } },
    { label: "JSON 文件", patch: { ext: "json" } },
    { label: "ZIP 压缩包", patch: { ext: "zip" } },
    { label: "最近 7 天", patch: { from: daysAgo(7) } },
  ]
  return (
    <div className="panel flex flex-col items-center justify-center rounded-2xl px-4 py-10 text-center sm:py-14">
      <span className="dot-grid grid size-12 place-items-center rounded-2xl border border-[var(--line)] bg-[var(--surface-2)] text-[var(--brand)]">
        <SearchIcon className="size-5" />
      </span>
      <p className="mt-3 font-display text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink)]">
        搜索全站对象
      </p>
      <p className="mt-1 max-w-md text-[11.5px] leading-5 text-[var(--ink-3)]">
        输入对象键名关键字，或在左侧按{ buckets > 0 ? ` ${buckets} 个存储桶、` : " "}类型、标签、大小与修改时间组合筛选。
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-1.5">
        {suggestions.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => onQuick(s.patch)}
            className="inline-flex h-7 items-center rounded-full border border-[var(--line)] bg-[var(--surface-2)] px-2.5 text-[11px] text-[var(--ink-2)] transition-colors hover:border-[var(--brand)]/30 hover:bg-[var(--brand-soft)] hover:text-[var(--brand-strong)]"
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
  )
}
