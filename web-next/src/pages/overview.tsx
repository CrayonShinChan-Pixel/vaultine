import * as React from "react"
import { ActivityIcon, ArrowUpRightIcon, BoxesIcon, DatabaseIcon, KeyRoundIcon, RefreshCwIcon, ServerIcon } from "lucide-react"
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { Link } from "@/components/common/link"
import { PageHeader } from "@/components/common/page-header"
import { ErrorBlock, LoadingCards, LoadingRows, StatCard, StatCardGrid } from "@/components/common/states"
import { Stagger, StaggerItem, motion } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { Progress } from "@/components/ui/progress"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAuth } from "@/context/auth"
import { useAsync } from "@/hooks/use-async"
import { admin, stats as statsApi, type UsagePoint, type LensGroup } from "@/lib/api"
import { formatBytes, formatDateTime, formatNumber, formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"

const RANGES = [
  { value: "7", label: "7 天" },
  { value: "30", label: "30 天" },
  { value: "90", label: "90 天" },
] as const

const chartConfig = {
  total_bytes: { label: "存储用量", color: "var(--chart-1)" },
  objects: { label: "对象数", color: "var(--chart-2)" },
} satisfies ChartConfig

export function OverviewPage() {
  const { isAdmin } = useAuth()
  const [days, setDays] = React.useState<string>("30")

  const summary = useAsync(() => statsApi.get(), [])
  const history = useAsync(() => statsApi.history(Number(days)), [days])
  const lens = useAsync(() => statsApi.lens(), [])
  const audit = useAsync(() => admin.audit({ limit: 6 }), [], { enabled: isAdmin })

  const points = React.useMemo(
    () =>
      (Array.isArray(history.data) ? history.data : []).map((p: UsagePoint) => ({
        date: new Date(p.created_at).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }),
        total_bytes: p.total_bytes,
        objects: p.objects,
      })),
    [history.data],
  )

  const refreshAll = () => {
    summary.reload()
    history.reload()
    lens.reload()
    audit.reload()
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="工作台"
        title="概览"
        description="存储用量、访问趋势与最近动态一览。"
        actions={
          <Button variant="outline" size="sm" onClick={refreshAll}>
            <RefreshCwIcon className={summary.loading ? "size-3.5 animate-spin" : "size-3.5"} />
            刷新
          </Button>
        }
      />

      {summary.error ? (
        <ErrorBlock error={summary.error} onRetry={summary.reload} />
      ) : summary.initialLoading ? (
        <LoadingCards />
      ) : (
        <StatCardGrid>
          <StatCard
            label="存储桶"
            value={summary.data?.buckets ?? 0}
            format={(n) => formatNumber(Math.round(n))}
            hint="当前账号可见"
            icon={<BoxesIcon className="size-4" />}
            accent="brand"
          />
          <StatCard
            label="对象"
            value={summary.data?.objects ?? 0}
            format={(n) => formatNumber(Math.round(n))}
            hint="分布于全部存储桶"
            icon={<DatabaseIcon className="size-4" />}
            accent="muted"
          />
          <StatCard
            label="存储用量"
            value={summary.data?.total_bytes ?? 0}
            format={(n) => formatBytes(n)}
            hint="已占用的磁盘空间"
            icon={<ServerIcon className="size-4" />}
            accent="success"
          />
          <StatCard
            label="访问密钥"
            value={summary.data?.access_keys ?? 0}
            format={(n) => formatNumber(Math.round(n))}
            hint="用于 S3 客户端访问"
            icon={<KeyRoundIcon className="size-4" />}
            accent="warning"
          />
        </StatCardGrid>
      )}

      <div className="grid gap-4 xl:grid-cols-12">
        {/* 用量趋势 */}
        <Card className="xl:col-span-8">
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <CardTitle>用量趋势</CardTitle>
              <CardDescription>按天采集的存储用量变化</CardDescription>
            </div>
            <ToggleGroup
              value={[days]}
              onValueChange={(v) => v.length > 0 && setDays(v[0])}
              variant="outline"
              size="sm"
            >
              {RANGES.map((r) => (
                <ToggleGroupItem key={r.value} value={r.value}>
                  {r.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </CardHeader>
          <CardContent>
            {history.error ? (
              <ErrorBlock error={history.error} onRetry={history.reload} className="border-0 py-8" />
            ) : history.initialLoading ? (
              <div className="h-[280px] animate-shimmer rounded-xl bg-muted/40" />
            ) : points.length === 0 ? (
              <div className="grid h-[280px] place-items-center text-sm text-muted-foreground">
                暂无快照数据，稍后会自动采集
              </div>
            ) : (
              <ChartContainer config={chartConfig} className="aspect-auto h-[280px] w-full">
                <AreaChart data={points} margin={{ left: 4, right: 18, top: 10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="vt-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--color-total_bytes)" stopOpacity={0.3} />
                      <stop offset="100%" stopColor="var(--color-total_bytes)" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="date" tickLine={false} axisLine={false} tickMargin={10} minTickGap={28} />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    width={58}
                    tickFormatter={(v: number) => formatBytes(v, 0)}
                  />
                  <ChartTooltip
                    cursor={{ stroke: "var(--border)" }}
                    content={<ChartTooltipContent formatter={(v) => formatBytes(Number(v))} />}
                  />
                  <Area
                    dataKey="total_bytes"
                    type="monotone"
                    stroke="var(--color-total_bytes)"
                    strokeWidth={2}
                    fill="url(#vt-fill)"
                    animationDuration={900}
                    animationEasing="ease-out"
                  />
                </AreaChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>

        {/* 桶用量排行 */}
        <Card className="flex flex-col xl:col-span-4">
          <CardHeader>
            <CardTitle>存储桶用量</CardTitle>
            <CardDescription>按占用空间排序的存储桶</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-1">
            {lens.initialLoading ? (
              <LoadingRows rows={4} />
            ) : lens.error ? (
              <ErrorBlock error={lens.error} onRetry={lens.reload} className="border-0 py-6" />
            ) : (lens.data?.by_bucket.length ?? 0) === 0 ? (
              <div className="grid flex-1 place-items-center py-8 text-center text-sm text-muted-foreground">
                还没有任何对象
              </div>
            ) : (
              <Stagger className="flex flex-col gap-1.5" stagger={0.05}>
                {(lens.data?.by_bucket ?? []).slice(0, 6).map((b) => {
                  const total = lens.data?.total_bytes || 1
                  const pct = Math.max(1, Math.round((b.bytes / total) * 100))
                  return (
                    <StaggerItem key={b.bucket}>
                      <Link
                        to={`/buckets/${encodeURIComponent(b.bucket ?? "")}`}
                        className="group block rounded-lg px-2 py-2 outline-none transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5 truncate text-sm">
                            <span className="truncate font-medium">{b.bucket}</span>
                            <ArrowUpRightIcon className="size-3 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-60" />
                          </span>
                          <span className="num shrink-0 text-xs text-muted-foreground">
                            {formatBytes(b.bytes)} · {pct}%
                          </span>
                        </div>
                        <Progress
                          value={pct}
                          className="mt-2 [&>[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-indicator]]:bg-brand"
                        />
                      </Link>
                    </StaggerItem>
                  )
                })}
              </Stagger>
            )}
          </CardContent>
          <div className="mt-auto border-t border-border/60 px-5 py-3">
            <Button
              variant="ghost"
              size="sm"
              nativeButton={false}
              render={<a href="#/buckets" />}
              className="w-full justify-between text-muted-foreground hover:text-foreground"
            >
              管理全部存储桶
              <ArrowUpRightIcon className="size-3.5" />
            </Button>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-12">
        <BreakdownCard
          className={isAdmin ? "xl:col-span-4" : "xl:col-span-6"}
          title="前缀分布"
          rows={lens.data?.by_prefix ?? []}
          labelKey="prefix"
          loading={lens.initialLoading}
          emptyText="暂无数据"
        />
        <BreakdownCard
          className={isAdmin ? "xl:col-span-4" : "xl:col-span-6"}
          title="类型分布"
          rows={lens.data?.by_ext ?? []}
          labelKey="ext"
          loading={lens.initialLoading}
          emptyText="暂无数据"
        />

        {isAdmin ? (
          <Card className="flex h-full flex-col lg:col-span-2 xl:col-span-4">
            <CardHeader className="flex flex-row items-center justify-between gap-3">
              <div className="space-y-1">
                <CardTitle>最近活动</CardTitle>
                <CardDescription>最近的登录与操作记录</CardDescription>
              </div>
              <Button variant="ghost" size="sm" nativeButton={false} render={<a href="#/audit" />}>
                全部
                <ArrowUpRightIcon className="size-3.5" />
              </Button>
            </CardHeader>
            <CardContent className="flex-1">
              {audit.initialLoading ? (
                <LoadingRows rows={4} />
              ) : audit.error ? (
                <ErrorBlock error={audit.error} onRetry={audit.reload} className="border-0 py-6" />
              ) : (audit.data?.items.length ?? 0) === 0 ? (
                <div className="grid h-full place-items-center py-8 text-center text-sm text-muted-foreground">
                  暂无审计记录
                </div>
              ) : (
                <Stagger className="flex flex-col divide-y divide-border/60" stagger={0.04}>
                  {audit.data?.items.map((item) => (
                    <StaggerItem key={item.id}>
                      <div className="flex items-center gap-3 py-2.5">
                        <span
                          className={cn(
                            "grid size-8 shrink-0 place-items-center rounded-lg",
                            /delete|remove|purge|revoke/.test(item.action)
                              ? "bg-destructive/10 text-destructive"
                              : /login|auth/.test(item.action)
                                ? "bg-brand-soft text-brand"
                                : "bg-muted text-muted-foreground",
                          )}
                        >
                          <ActivityIcon className="size-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px]">
                            <span className="font-medium">{item.actor}</span>
                            <span className="mx-1.5 text-muted-foreground">·</span>
                            <span className="text-muted-foreground">{item.action}</span>
                          </p>
                          <p className="truncate text-xs text-muted-foreground">{item.target || item.detail || "—"}</p>
                        </div>
                        <span
                          className="shrink-0 text-xs whitespace-nowrap text-muted-foreground"
                          title={formatDateTime(item.created_at)}
                        >
                          {formatRelative(item.created_at)}
                        </span>
                      </div>
                    </StaggerItem>
                  ))}
                </Stagger>
              )}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  )
}

function BreakdownCard({
  title,
  rows,
  labelKey,
  loading,
  emptyText,
  className,
}: {
  title: string
  rows: LensGroup[]
  labelKey: "prefix" | "ext"
  loading: boolean
  emptyText: string
  className?: string
}) {
  const top = rows.slice(0, 8)
  const max = top[0]?.bytes || 1

  return (
    <Card className={cn("flex h-full flex-col", className)}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {labelKey === "ext" ? "按文件扩展名聚合的空间占用" : "按路径前缀聚合的空间占用"}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        {loading ? (
          <LoadingRows rows={4} />
        ) : top.length === 0 ? (
          <div className="grid h-full place-items-center py-8 text-center text-sm text-muted-foreground">
            {emptyText}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {top.map((row, i) => {
              const label = (row[labelKey] as string) || (labelKey === "ext" ? "（无扩展名）" : "（根目录）")
              const pct = Math.max(2, Math.round((row.bytes / max) * 100))
              return (
                <motion.div
                  key={`${label}-${i}`}
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.45, delay: i * 0.04, ease: [0.16, 1, 0.3, 1] }}
                  className="flex flex-col gap-1.5"
                >
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="truncate font-mono text-xs">{label}</span>
                    <span className="num shrink-0 text-xs text-muted-foreground">
                      {formatBytes(row.bytes)} · {formatNumber(row.objects)} 个
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${pct}%` }}
                      transition={{ duration: 0.9, delay: 0.1 + i * 0.04, ease: [0.16, 1, 0.3, 1] }}
                      className="h-full rounded-full bg-brand/80"
                    />
                  </div>
                </motion.div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
