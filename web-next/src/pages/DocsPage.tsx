import * as React from "react"
import { BookOpenIcon, ChevronRightIcon, RefreshCwIcon, SearchIcon } from "lucide-react"

import { EmptyState, ErrorState, LoadingRows, PageHeader, PaginationBar, StatusChip } from "@/components/design"
import { AnimatePresence, motion } from "motion/react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAsync, useDebounced } from "@/hooks/use-async"
import { docs } from "@/lib/api"
import { cn } from "@/lib/utils"

interface OpParam {
  name: string
  in: string
  required?: boolean
  description?: string
  schema?: { type?: string; enum?: string[]; default?: unknown }
}

interface Operation {
  method: string
  path: string
  summary?: string
  tags?: string[]
  parameters?: OpParam[]
  requestSchema?: Schema | null
  responseSchema?: Schema | null
}

interface Schema {
  type?: string
  properties?: Record<string, Schema>
  items?: Schema
  enum?: string[]
  description?: string
  $ref?: string
}

const METHOD_TONE: Record<string, "success" | "accent" | "warning" | "danger" | "default"> = {
  get: "success",
  post: "accent",
  put: "warning",
  patch: "accent",
  delete: "danger",
}

const PAGE_SIZE = 20

export function DocsPage() {
  const spec = useAsync(() => docs.openapi(), [])
  const [query, setQuery] = React.useState("")
  const debounced = useDebounced(query, 200)
  const [page, setPage] = React.useState(0)
  const [openKey, setOpenKey] = React.useState<string | null>(null)

  React.useEffect(() => {
    setPage(0)
  }, [debounced])

  const operations = React.useMemo<Operation[]>(() => {
    const d = spec.data as
      | { paths?: Record<string, Record<string, Record<string, unknown>>>; components?: { schemas?: Record<string, Schema> } }
      | undefined
    if (!d?.paths) return []
    const schemas = d.components?.schemas ?? {}
    const resolve = (s: Schema | undefined): Schema | null => {
      if (!s) return null
      if (s.$ref) return schemas[s.$ref.split("/").pop() ?? ""] ?? null
      return s
    }
    const out: Operation[] = []
    for (const [path, methods] of Object.entries(d.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        const o = op as {
          summary?: string
          tags?: string[]
          parameters?: OpParam[]
          requestBody?: { content?: { "application/json"?: { schema?: Schema } } }
          responses?: Record<string, { content?: { "application/json"?: { schema?: Schema } } }>
        }
        const bodySchema = resolve(o.requestBody?.content?.["application/json"]?.schema)
        const respSchema = resolve(
          Object.entries(o.responses ?? {}).find(([code]) => code.startsWith("2"))?.[1]?.content?.["application/json"]?.schema,
        )
        out.push({
          method: method.toUpperCase(),
          path,
          summary: o.summary,
          tags: o.tags,
          parameters: o.parameters,
          requestSchema: bodySchema,
          responseSchema: resolve(respSchema?.properties?.data) ?? respSchema,
        })
      }
    }
    return out
  }, [spec.data])

  const filtered = React.useMemo(() => {
    const q = debounced.trim().toLowerCase()
    if (!q) return operations
    return operations.filter(
      (o) =>
        o.path.toLowerCase().includes(q) ||
        (o.summary ?? "").toLowerCase().includes(q) ||
        (o.tags ?? []).some((t) => t.toLowerCase().includes(q)),
    )
  }, [operations, debounced])

  const grouped = React.useMemo(() => {
    const map = new Map<string, Operation[]>()
    const start = page * PAGE_SIZE
    for (const op of filtered.slice(start, start + PAGE_SIZE)) {
      const tag = op.tags?.[0] ?? "其他"
      const arr = map.get(tag) ?? []
      arr.push(op)
      map.set(tag, arr)
    }
    return Array.from(map.entries())
  }, [filtered, page])

  return (
    <div className="flex flex-col">
      <PageHeader
        eyebrow="开发"
        title="接口文档"
        subtitle="REST API 与 S3 兼容接口参考，数据来自后端 OpenAPI 规范。"
        actions={
          <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={spec.reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      />

      <InputGroup className="mb-4 h-10 sm:max-w-md">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          className="h-10 text-[13px]"
          placeholder="搜索路径、摘要或分组…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </InputGroup>

      {spec.error ? (
        <ErrorState error={spec.error} onRetry={spec.reload} />
      ) : spec.initialLoading ? (
        <LoadingRows rows={8} />
      ) : grouped.length === 0 ? (
        <EmptyState icon={<BookOpenIcon />} title="没有匹配的接口" />
      ) : (
        <div className="flex flex-col gap-6">
          {grouped.map(([tag, ops], gi) => (
            <motion.section
              key={tag}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.42, delay: gi * 0.04, ease: [0.16, 1, 0.3, 1] }}
              className="flex flex-col gap-2"
            >
              <h2 className="flex items-center gap-2 font-display text-[13px] font-semibold tracking-tight">
                {tag}
                <span className="font-num rounded-full bg-[var(--surface-3)] px-1.5 py-0.5 text-[10px] leading-none font-medium text-[var(--ink-3)]">
                  {ops.length}
                </span>
              </h2>

              <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
                {ops.map((op) => {
                  const key = `${op.method} ${op.path}`
                  const open = openKey === key
                  return (
                    <Collapsible key={key} open={open} onOpenChange={(o) => setOpenKey(o ? key : null)} className="border-b border-[var(--line)] last:border-0">
                      <CollapsibleTrigger
                        render={
                          <button
                            type="button"
                            className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left outline-none transition-colors hover:bg-[var(--surface-2)] focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]"
                          />
                        }
                      >
                        <span className="w-14 shrink-0 text-center">
                          <StatusChip tone={METHOD_TONE[op.method.toLowerCase()] ?? "default"}>{op.method}</StatusChip>
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-mono text-[11.5px] text-[var(--ink)]">{op.path}</span>
                          {op.summary ? (
                            <span className="block truncate text-[11px] text-[var(--ink-3)]">{op.summary}</span>
                          ) : null}
                        </span>
                        <ChevronRightIcon
                          className={cn(
                            "size-4 shrink-0 text-[var(--ink-3)] transition-transform duration-300",
                            open && "rotate-90",
                          )}
                        />
                      </CollapsibleTrigger>

                      <CollapsibleContent>
                        <AnimatePresence initial={false}>
                          {open ? (
                            <motion.div
                              initial={{ opacity: 0, y: -4 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0 }}
                              transition={{ duration: 0.22 }}
                              className="flex flex-col gap-3 bg-[var(--surface-2)] px-3.5 py-3"
                            >
                              {op.parameters && op.parameters.length > 0 ? (
                                <div className="flex flex-col gap-1.5">
                                  <p className="text-[10.5px] font-medium text-[var(--ink-3)]">参数</p>
                                  <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)]">
                                    <Table>
                                      <TableHeader>
                                        <TableRow className="border-[var(--line)] hover:bg-transparent">
                                          <TableHead className="h-9 w-40 text-[10.5px]">名称</TableHead>
                                          <TableHead className="h-9 w-20 text-[10.5px]">位置</TableHead>
                                          <TableHead className="h-9 w-28 text-[10.5px]">类型</TableHead>
                                          <TableHead className="h-9 text-[10.5px]">说明</TableHead>
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody>
                                        {op.parameters.map((p) => (
                                          <TableRow key={`${p.in}-${p.name}`} className="border-[var(--line)]">
                                            <TableCell className="font-mono text-[11px]">
                                              {p.name}
                                              {p.required ? <span className="text-[var(--rose)]"> *</span> : null}
                                            </TableCell>
                                            <TableCell className="text-[10.5px] text-[var(--ink-3)]">{p.in}</TableCell>
                                            <TableCell className="text-[10.5px] text-[var(--ink-3)]">
                                              {p.schema?.type ?? "—"}
                                              {p.schema?.enum ? ` (${p.schema.enum.join(" | ")})` : ""}
                                            </TableCell>
                                            <TableCell className="text-[10.5px] text-[var(--ink-3)]">
                                              {p.description ?? "—"}
                                            </TableCell>
                                          </TableRow>
                                        ))}
                                      </TableBody>
                                    </Table>
                                  </div>
                                </div>
                              ) : null}

                              {op.requestSchema ? <SchemaBlock title="请求体" schema={op.requestSchema} /> : null}
                              {op.responseSchema ? <SchemaBlock title="响应 data" schema={op.responseSchema} /> : null}
                              {!op.parameters?.length && !op.requestSchema && !op.responseSchema ? (
                                <p className="text-[10.5px] text-[var(--ink-3)]">该接口无需参数。</p>
                              ) : null}
                            </motion.div>
                          ) : null}
                        </AnimatePresence>
                      </CollapsibleContent>
                    </Collapsible>
                  )
                })}
              </div>
            </motion.section>
          ))}
          <PaginationBar
            page={page}
            pageSize={PAGE_SIZE}
            total={filtered.length}
            onPageChange={setPage}
          />
        </div>
      )}
    </div>
  )
}

function SchemaBlock({ title, schema }: { title: string; schema: Schema }) {
  const rows = flatten(schema)
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[10.5px] font-medium text-[var(--ink-3)]">{title}</p>
      <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)]">
        <Table>
          <TableHeader>
            <TableRow className="border-[var(--line)] hover:bg-transparent">
              <TableHead className="h-9 text-[10.5px]">字段</TableHead>
              <TableHead className="h-9 w-40 text-[10.5px]">类型</TableHead>
              <TableHead className="hidden h-9 text-[10.5px] sm:table-cell">说明</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.name} className="border-[var(--line)]">
                <TableCell className="font-mono text-[11px]">{r.name}</TableCell>
                <TableCell className="text-[10.5px] text-[var(--ink-3)]">{r.type}</TableCell>
                <TableCell className="hidden text-[10.5px] text-[var(--ink-3)] sm:table-cell">{r.description || "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

function flatten(schema: Schema, prefix = "", depth = 0): { name: string; type: string; description?: string }[] {
  if (depth > 3) return []
  if (schema.type === "array") {
    const item = schema.items
    if (item?.properties) return flatten(item, `${prefix}[]`, depth + 1)
    return [{ name: prefix || "items", type: `array<${item?.type ?? "object"}>` }]
  }
  if (!schema.properties) {
    return prefix ? [{ name: prefix, type: schema.type ?? "object", description: schema.description }] : []
  }
  const out: { name: string; type: string; description?: string }[] = []
  for (const [key, value] of Object.entries(schema.properties)) {
    const name = prefix ? `${prefix}.${key}` : key
    if (value.type === "array") {
      if (value.items?.properties) out.push(...flatten(value, `${name}[]`, depth + 1))
      else out.push({ name, type: `array<${value.items?.type ?? "object"}>`, description: value.description })
    } else if (value.type === "object" && value.properties) {
      out.push(...flatten(value, name, depth + 1))
    } else {
      out.push({
        name,
        type: (value.type ?? "object") + (value.enum ? ` (${value.enum.join(" | ")})` : ""),
        description: value.description,
      })
    }
  }
  return out
}
