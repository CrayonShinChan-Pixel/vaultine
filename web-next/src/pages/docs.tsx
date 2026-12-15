import * as React from "react"
import { BookOpenIcon, ChevronRightIcon, RefreshCwIcon, SearchIcon } from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { AnimatePresence, motion } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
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

const METHOD_STYLE: Record<string, string> = {
  get: "bg-[oklch(0.62_0.15_152/0.12)] text-[oklch(0.55_0.15_152)]",
  post: "bg-brand-soft text-brand",
  put: "bg-[oklch(0.72_0.15_75/0.14)] text-[oklch(0.6_0.15_70)]",
  patch: "bg-[oklch(0.66_0.13_195/0.14)] text-[oklch(0.55_0.13_195)]",
  delete: "bg-destructive/10 text-destructive",
}

export function DocsPage() {
  const spec = useAsync(() => docs.openapi(), [])
  const [query, setQuery] = React.useState("")
  const debounced = useDebounced(query, 200)
  const [openKey, setOpenKey] = React.useState<string | null>(null)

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
    for (const op of filtered) {
      const tag = op.tags?.[0] ?? "其他"
      const arr = map.get(tag) ?? []
      arr.push(op)
      map.set(tag, arr)
    }
    return Array.from(map.entries())
  }, [filtered])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="开发"
        title="接口文档"
        description="REST API 与 S3 兼容接口参考"
        icon={<BookOpenIcon className="size-5" />}
        actions={
          <Button variant="outline" size="sm" onClick={spec.reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      />

      <InputGroup className="sm:max-w-md">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput placeholder="搜索路径、摘要或分组…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </InputGroup>

      {spec.error ? (
        <ErrorBlock error={spec.error} onRetry={spec.reload} />
      ) : spec.initialLoading ? (
        <LoadingRows rows={8} />
      ) : grouped.length === 0 ? (
        <EmptyBlock icon={<BookOpenIcon />} title="没有匹配的接口" />
      ) : (
        <div className="flex flex-col gap-6">
          {grouped.map(([tag, ops], gi) => (
            <motion.section
              key={tag}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: gi * 0.05, ease: [0.16, 1, 0.3, 1] }}
              className="flex flex-col gap-2"
            >
              <h2 className="flex items-center gap-2 font-heading text-sm font-semibold tracking-tight">
                {tag}
                <span className="num rounded-full bg-muted px-1.5 py-0.5 text-[11px] leading-none font-medium text-muted-foreground">
                  {ops.length}
                </span>
              </h2>

              <Card className="divide-y divide-border/60 border-border/70 p-0">
                {ops.map((op) => {
                  const key = `${op.method} ${op.path}`
                  const open = openKey === key
                  return (
                    <Collapsible key={key} open={open} onOpenChange={(o) => setOpenKey(o ? key : null)}>
                      <CollapsibleTrigger
                        render={
                          <button
                            type="button"
                            className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                          />
                        }
                      >
                        <span
                          className={cn(
                            "w-14 shrink-0 rounded-md px-1.5 py-0.5 text-center font-mono text-[11px] font-medium uppercase",
                            METHOD_STYLE[op.method.toLowerCase()] ?? "bg-muted text-muted-foreground",
                          )}
                        >
                          {op.method}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-mono text-xs">{op.path}</span>
                          {op.summary ? (
                            <span className="block truncate text-xs text-muted-foreground">{op.summary}</span>
                          ) : null}
                        </span>
                        <ChevronRightIcon
                          className={cn(
                            "size-4 shrink-0 text-muted-foreground transition-transform duration-300",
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
                              transition={{ duration: 0.25 }}
                              className="flex flex-col gap-4 bg-muted/30 px-3.5 py-3"
                            >
                              {op.parameters && op.parameters.length > 0 ? (
                                <div className="flex flex-col gap-1.5">
                                  <p className="text-xs font-medium text-muted-foreground">参数</p>
                                  <div className="overflow-hidden rounded-lg border border-border/70 bg-card">
                                    <Table>
                                      <TableHeader>
                                        <TableRow>
                                          <TableHead className="w-40">名称</TableHead>
                                          <TableHead className="w-20">位置</TableHead>
                                          <TableHead className="w-28">类型</TableHead>
                                          <TableHead>说明</TableHead>
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody>
                                        {op.parameters.map((p) => (
                                          <TableRow key={`${p.in}-${p.name}`}>
                                            <TableCell className="font-mono text-xs">
                                              {p.name}
                                              {p.required ? <span className="text-destructive"> *</span> : null}
                                            </TableCell>
                                            <TableCell className="text-xs text-muted-foreground">{p.in}</TableCell>
                                            <TableCell className="text-xs text-muted-foreground">
                                              {p.schema?.type ?? "—"}
                                              {p.schema?.enum ? ` (${p.schema.enum.join(" | ")})` : ""}
                                            </TableCell>
                                            <TableCell className="text-xs text-muted-foreground">
                                              {p.description ?? "—"}
                                            </TableCell>
                                          </TableRow>
                                        ))}
                                      </TableBody>
                                    </Table>
                                  </div>
                                </div>
                              ) : null}

                              {op.requestSchema ? (
                                <SchemaBlock title="请求体" schema={op.requestSchema} />
                              ) : null}

                              {op.responseSchema ? (
                                <SchemaBlock title="响应 data" schema={op.responseSchema} />
                              ) : null}

                              {!op.parameters?.length && !op.requestSchema && !op.responseSchema ? (
                                <p className="text-xs text-muted-foreground">该接口无需参数。</p>
                              ) : null}
                            </motion.div>
                          ) : null}
                        </AnimatePresence>
                      </CollapsibleContent>
                    </Collapsible>
                  )
                })}
              </Card>
            </motion.section>
          ))}
        </div>
      )}
    </div>
  )
}

function SchemaBlock({ title, schema }: { title: string; schema: Schema }) {
  const rows = flatten(schema)

  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <div className="overflow-hidden rounded-lg border border-border/70 bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>字段</TableHead>
              <TableHead className="w-40">类型</TableHead>
              <TableHead className="hidden sm:table-cell">说明</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.name}>
                <TableCell className="font-mono text-xs">{r.name}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{r.type}</TableCell>
                <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{r.description || "—"}</TableCell>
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
