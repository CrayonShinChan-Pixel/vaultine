import * as React from "react"
import { AlertTriangleIcon, GaugeIcon, RefreshCwIcon, TimerIcon } from "lucide-react"
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from "recharts"

import { ErrorState, LoadingRows, Panel, StatTile } from "@/components/design"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAsync, useInterval } from "@/hooks/use-async"
import { admin, type MetricsPoint } from "@/lib/api"
import { formatDuration, formatNumber } from "@/lib/format"

const RANGES = [
  { value: "30", label: "30 分钟" },
  { value: "60", label: "60 分钟" },
  { value: "180", label: "3 小时" },
]

function formatMs(v: number): string {
  if (!Number.isFinite(v)) return "0 ms"
  if (v >= 1000) return `${(v / 1000).toFixed(2)} s`
  return `${v.toFixed(v < 10 ? 2 : 1)} ms`
}

function timeLabel(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
}

export function MonitorTab() {
  const [minutes, setMinutes] = React.useState("60")
  const overview = useAsync(() => admin.metricsOverview(Number(minutes)), [minutes])
  useInterval(() => overview.reload(), 5000)

  if (overview.initialLoading) return <LoadingRows rows={6} />
  if (overview.error) return <ErrorState error={overview.error} onRetry={overview.reload} />
  const m = overview.data
  if (!m) return null

  const points = m.series.map((p: MetricsPoint) => ({
    time: timeLabel(p.ts),
    requests: p.requests,
    errors: p.errors,
    client_errors: p.client_errors,
    avg_ms: Number(p.avg_ms.toFixed(2)),
    max_ms: Number(p.max_ms.toFixed(2)),
    error_rate: p.requests > 0 ? (p.errors * 100) / p.requests : 0,
  }))

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11.5px] text-[var(--ink-3)]">
          最近 5 分钟窗口统计与分钟级趋势（每 5 秒自动刷新，数据来源为进程内请求计数与公开的 /metrics）
        </p>
        <div className="flex items-center gap-2">
          <ToggleGroup
            value={[minutes]}
            onValueChange={(v) => v.length > 0 && setMinutes(v[0])}
            variant="outline"
            size="sm"
          >
            {RANGES.map((r) => (
              <ToggleGroupItem key={r.value} value={r.value} className="px-2.5 text-[11.5px]">
                {r.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Button
            variant="outline"
            size="sm"
            className="h-8 rounded-[10px]"
            onClick={overview.reload}
            disabled={overview.loading}
          >
            <RefreshCwIcon className={overview.loading ? "size-3.5 animate-spin" : "size-3.5"} />
            刷新
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        <StatTile
          label="QPS（最近 5 分钟）"
          value={m.qps.toFixed(2)}
          note={`${formatNumber(m.requests_5m)} 次请求 / ${m.window_minutes} 分钟`}
          icon={<GaugeIcon className="size-3.5" />}
          highlight
        />
        <StatTile
          label="错误率（5xx）"
          value={`${m.error_rate.toFixed(2)}%`}
          note={`${formatNumber(m.errors_5m)} 次服务端错误`}
          icon={<AlertTriangleIcon className="size-3.5" />}
        />
        <StatTile
          label="平均延迟"
          value={formatMs(m.avg_latency_ms)}
          note={`客户端错误率 ${m.client_error_rate.toFixed(2)}%`}
          icon={<TimerIcon className="size-3.5" />}
        />
        <StatTile
          label="运行时长"
          value={formatDuration(m.uptime_secs)}
          note={`累计 ${formatNumber(m.requests_total)} 次请求 · ${formatNumber(m.errors_total)} 次 5xx`}
          icon={<GaugeIcon className="size-3.5" />}
        />
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        <Panel
          title="请求量与错误趋势"
          icon={<GaugeIcon className="size-3.5" />}
          extra={
            <span className="font-num text-[10.5px] text-[var(--ink-3)]">
              峰值 {formatNumber(Math.max(0, ...points.map((p) => p.requests)))} 次/分钟
            </span>
          }
        >
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={points} margin={{ top: 10, right: 8, left: -14, bottom: 0 }}>
                <defs>
                  <linearGradient id="monitorReqFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--brand)" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="var(--brand)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="monitorErrFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--rose)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--rose)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="3 5" />
                <XAxis
                  dataKey="time"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "var(--ink-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
                  minTickGap={28}
                  tickMargin={10}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  width={46}
                  allowDecimals={false}
                  tick={{ fill: "var(--ink-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
                />
                <RTooltip
                  cursor={{ stroke: "var(--line-strong)" }}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null
                    const p = payload[0].payload as { requests: number; errors: number; client_errors: number; error_rate: number }
                    return (
                      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5 shadow-[var(--shadow-lift)]">
                        <div className="font-num mb-1.5 text-[10.5px] text-[var(--ink-3)]">{label}</div>
                        <div className="flex items-center gap-2 text-[12px]">
                          <span className="size-2 rounded-[3px] bg-[var(--brand)]" />
                          <span className="text-[var(--ink-3)]">请求数</span>
                          <span className="font-num ml-auto pl-4 font-medium text-[var(--ink)]">{formatNumber(p.requests)}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--ink-3)]">
                          <span className="size-2 rounded-[3px] bg-[var(--rose)]" />
                          <span>5xx / 4xx</span>
                          <span className="font-num ml-auto pl-4 text-[var(--ink-2)]">
                            {p.errors} / {p.client_errors}
                          </span>
                        </div>
                      </div>
                    )
                  }}
                />
                <Area
                  dataKey="requests"
                  type="monotone"
                  stroke="var(--brand)"
                  strokeWidth={2}
                  fill="url(#monitorReqFill)"
                  animationDuration={500}
                />
                <Area
                  dataKey="errors"
                  type="monotone"
                  stroke="var(--rose)"
                  strokeWidth={1.5}
                  fill="url(#monitorErrFill)"
                  animationDuration={500}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>

        <Panel
          title="请求延迟趋势"
          icon={<TimerIcon className="size-3.5" />}
          extra={
            <span className="font-num text-[10.5px] text-[var(--ink-3)]">
              5 分钟峰值 {formatMs(m.max_latency_ms)} · 历史均值 {formatMs(m.avg_latency_ms_all)}
            </span>
          }
        >
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={points} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                <defs>
                  <linearGradient id="monitorLatencyFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--brand)" stopOpacity={0.24} />
                    <stop offset="100%" stopColor="var(--brand)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="3 5" />
                <XAxis
                  dataKey="time"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "var(--ink-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
                  minTickGap={28}
                  tickMargin={10}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  width={52}
                  tick={{ fill: "var(--ink-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
                  tickFormatter={(v: number) => `${v}ms`}
                />
                <RTooltip
                  cursor={{ stroke: "var(--line-strong)" }}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null
                    const p = payload[0].payload as { avg_ms: number; max_ms: number }
                    return (
                      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5 shadow-[var(--shadow-lift)]">
                        <div className="font-num mb-1.5 text-[10.5px] text-[var(--ink-3)]">{label}</div>
                        <div className="flex items-center gap-2 text-[12px]">
                          <span className="size-2 rounded-[3px] bg-[var(--brand)]" />
                          <span className="text-[var(--ink-3)]">平均延迟</span>
                          <span className="font-num ml-auto pl-4 font-medium text-[var(--ink)]">{formatMs(p.avg_ms)}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--ink-3)]">
                          <span className="size-2 rounded-[3px] bg-[var(--amber)]" />
                          <span>最大延迟</span>
                          <span className="font-num ml-auto pl-4 text-[var(--ink-2)]">{formatMs(p.max_ms)}</span>
                        </div>
                      </div>
                    )
                  }}
                />
                <Area
                  dataKey="max_ms"
                  type="monotone"
                  stroke="var(--amber)"
                  strokeWidth={1.2}
                  fill="transparent"
                  animationDuration={500}
                />
                <Area
                  dataKey="avg_ms"
                  type="monotone"
                  stroke="var(--brand)"
                  strokeWidth={2}
                  fill="url(#monitorLatencyFill)"
                  animationDuration={500}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>
      </div>
    </div>
  )
}
