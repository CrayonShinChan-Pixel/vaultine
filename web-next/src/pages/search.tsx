import * as React from "react"
import { ArrowUpRightIcon, FilterIcon, RotateCcwIcon, SearchIcon } from "lucide-react"
import { FileIconBadge } from "@/components/common/file-icon"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from "@/components/ui/pagination"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useDebounced } from "@/hooks/use-async"
import { buckets as bucketApi, search as searchApi, type SearchQuery } from "@/lib/api"
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format"
import { useRouter } from "@/lib/router"

const PAGE_SIZE = 20

export function SearchPage() {
  const { navigate } = useRouter()
  const bucketList = useAsync(() => bucketApi.list(), [])

  const [q, setQ] = React.useState("")
  const [bucket, setBucket] = React.useState("all")
  const [ext, setExt] = React.useState("")
  const [tagKey, setTagKey] = React.useState("")
  const [tagValue, setTagValue] = React.useState("")
  const [minSize, setMinSize] = React.useState("")
  const [maxSize, setMaxSize] = React.useState("")
  const [from, setFrom] = React.useState("")
  const [to, setTo] = React.useState("")
  const [page, setPage] = React.useState(0)
  const [advanced, setAdvanced] = React.useState(false)

  const debouncedQ = useDebounced(q, 350)

  const query = React.useMemo<SearchQuery>(
    () => ({
      q: debouncedQ.trim() || undefined,
      bucket: bucket === "all" ? undefined : bucket,
      ext: ext.trim() || undefined,
      tag_key: tagKey.trim() || undefined,
      tag_value: tagValue.trim() || undefined,
      min_size: minSize ? Number(minSize) : undefined,
      max_size: maxSize ? Number(maxSize) : undefined,
      from: from ? `${from}T00:00:00Z` : undefined,
      to: to ? `${to}T23:59:59Z` : undefined,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    }),
    [debouncedQ, bucket, ext, tagKey, tagValue, minSize, maxSize, from, to, page],
  )

  const hasFilter =
    !!query.q || !!query.bucket || !!query.ext || !!query.tag_key || !!query.min_size || !!query.max_size || !!query.from || !!query.to

  const results = useAsync(() => searchApi.objects(query), [JSON.stringify(query)], { enabled: hasFilter })

  const total = results.data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const reset = () => {
    setQ("")
    setBucket("all")
    setExt("")
    setTagKey("")
    setTagValue("")
    setMinSize("")
    setMaxSize("")
    setFrom("")
    setTo("")
    setPage(0)
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="存储"
        title="搜索"
        description="按名称、类型与存储桶检索对象"
        icon={<SearchIcon className="size-5" />}
      />

      <Card className="border-border/70">
        <CardContent className="flex flex-col gap-4 pt-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <InputGroup className="flex-1">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                placeholder="对象键名关键字…"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value)
                  setPage(0)
                }}
                autoFocus
              />
            </InputGroup>
            <Collapsible open={advanced} onOpenChange={setAdvanced} className="sm:w-auto">
              <CollapsibleTrigger
                render={
                  <Button variant="outline" className="w-full sm:w-auto">
                    <FilterIcon className="size-3.5" />
                    高级筛选
                  </Button>
                }
              />
            </Collapsible>
            {hasFilter ? (
              <Button variant="ghost" onClick={reset}>
                <RotateCcwIcon className="size-3.5" />
                重置
              </Button>
            ) : null}
          </div>

          <Collapsible open={advanced} onOpenChange={setAdvanced}>
            <CollapsibleContent>
              <div className="grid gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-4">
                <Field>
                  <FieldLabel>存储桶</FieldLabel>
                  <Select
                    items={[
                      { label: "全部存储桶", value: "all" },
                      ...(bucketList.data ?? []).map((b) => ({ label: b.name, value: b.name })),
                    ]}
                    value={bucket}
                    onValueChange={(v) => {
                      setBucket(v as string)
                      setPage(0)
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="全部" />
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
                </Field>

                <Field>
                  <FieldLabel>扩展名</FieldLabel>
                  <Input
                    value={ext}
                    onChange={(e) => {
                      setExt(e.target.value)
                      setPage(0)
                    }}
                    placeholder="png"
                    className="font-mono text-xs"
                  />
                </Field>

                <Field>
                  <FieldLabel>标签键</FieldLabel>
                  <Input
                    value={tagKey}
                    onChange={(e) => {
                      setTagKey(e.target.value)
                      setPage(0)
                    }}
                    className="font-mono text-xs"
                  />
                </Field>

                <Field>
                  <FieldLabel>标签值</FieldLabel>
                  <Input
                    value={tagValue}
                    onChange={(e) => {
                      setTagValue(e.target.value)
                      setPage(0)
                    }}
                    className="font-mono text-xs"
                  />
                </Field>

                <Field>
                  <FieldLabel>最小大小（字节）</FieldLabel>
                  <Input
                    type="number"
                    min={0}
                    value={minSize}
                    onChange={(e) => {
                      setMinSize(e.target.value)
                      setPage(0)
                    }}
                    className="tabular-nums"
                  />
                </Field>

                <Field>
                  <FieldLabel>最大大小（字节）</FieldLabel>
                  <Input
                    type="number"
                    min={0}
                    value={maxSize}
                    onChange={(e) => {
                      setMaxSize(e.target.value)
                      setPage(0)
                    }}
                    className="tabular-nums"
                  />
                </Field>

                <Field>
                  <FieldLabel>起始日期</FieldLabel>
                  <Input
                    type="date"
                    value={from}
                    onChange={(e) => {
                      setFrom(e.target.value)
                      setPage(0)
                    }}
                  />
                </Field>

                <Field>
                  <FieldLabel>结束日期</FieldLabel>
                  <Input
                    type="date"
                    value={to}
                    onChange={(e) => {
                      setTo(e.target.value)
                      setPage(0)
                    }}
                  />
                </Field>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </CardContent>
      </Card>

      {!hasFilter ? (
        <EmptyBlock
          icon={<SearchIcon />}
          title="输入条件开始搜索"
         
        />
      ) : results.error ? (
        <ErrorBlock error={results.error} onRetry={results.reload} />
      ) : results.initialLoading ? (
        <LoadingRows rows={6} />
      ) : (results.data?.items.length ?? 0) === 0 ? (
        <EmptyBlock icon={<SearchIcon />} title="没有匹配的对象" />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            共 {formatNumber(total)} 个结果 · 第 {page + 1} / {pageCount} 页
          </p>
          <Card className="overflow-hidden border-border/70 p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>对象</TableHead>
                  <TableHead className="hidden md:table-cell">存储桶</TableHead>
                  <TableHead className="hidden w-28 text-right sm:table-cell">大小</TableHead>
                  <TableHead className="hidden w-44 lg:table-cell">修改时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.data?.items.map((item, i) => (
                  <motion.tr
                    key={`${item.bucket}/${item.key}`}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay: Math.min(i * 0.03, 0.25), ease: [0.16, 1, 0.3, 1] }}
                    onClick={() =>
                      navigate(
                        `/buckets/${encodeURIComponent(item.bucket)}?key=${encodeURIComponent(item.key)}`,
                      )
                    }
                    className="group cursor-pointer border-b border-border/60 transition-colors last:border-0 hover:bg-muted/50"
                  >
                    <TableCell className="max-w-[1px]">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <FileIconBadge name={item.key} contentType={item.content_type} size="sm" className="shrink-0" />
                        <div className="min-w-0">
                          <p className="flex items-center gap-1 truncate text-sm">
                            <span className="truncate">{item.key}</span>
                            <ArrowUpRightIcon className="size-3 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-60" />
                          </p>
                          {item.tags && Object.keys(item.tags).length > 0 ? (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {Object.entries(item.tags)
                                .slice(0, 3)
                                .map(([k, v]) => (
                                  <Badge key={k} variant="outline" className="h-4 px-1 font-mono text-[10px]">
                                    {k}={v}
                                  </Badge>
                                ))}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs md:table-cell">{item.bucket}</TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">
                      {formatBytes(item.size)}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">
                      {formatDateTime(item.last_modified)}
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
                    href="#/search"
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
                        href="#/search"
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
                    href="#/search"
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
