import * as React from "react"
import { motion } from "motion/react"
import {
  ActivityIcon,
  ArrowUpRightIcon,
  BoxesIcon,
  CheckIcon,
  DatabaseIcon,
  KeyRoundIcon,
  RefreshCwIcon,
  ScrollTextIcon,
  UploadIcon,
} from "lucide-react"
import { useNavigate } from "react-router-dom"
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from "recharts"

import { EmptyState, ErrorState, LoadingRows, Panel, StatusChip } from "@/components/design"
import { Reveal, RingGauge } from "@/components/visuals"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAuth } from "@/lib/auth"
import { useAsync, useInterval } from "@/hooks/use-async"
import { admin, stats as statsApi, type UsagePoint } from "@/lib/api"
import { formatBytes, formatDateTime, formatNumber, formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"

const RANGES = [
  { value: "7", label: "7 天" },
  { value: "30", label: "30 天" },
  { value: "90", label: "90 天" },
]

function greeting() {
  const hour = new Date().getHours()
  if (hour < 6) return "夜深了"
  if (hour < 12) return "早上好"
  if (hour < 18) return "下午好"
  return "晚上好"
}

function todayLine() {
  return new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" })
}

export function OverviewPage() {
  const navigate = useNavigate()
  const { user, isAdmin } = useAuth()
  const [days, setDays] = React.useState("30")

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

  useInterval(() => {
    if (document.hidden) return
    summary.reload()
    lens.reload()
  }, 15_000)

  const refreshAll = () => {
    summary.reload()
    history.reload()
    lens.reload()
    audit.reload()
  }

  const s = summary.data
  const used = s?.total_bytes ?? 0
  const quota = s?.quota_bytes ?? null
  const hasQuota = quota != null
  const quotaPct = quota != null ? (quota <= 0 ? 100 : Math.min(100, (used / quota) * 100)) : 0
  const remaining = quota != null ? Math.max(0, quota - used) : null
  const nearQuota = hasQuota && quotaPct >= 90
  const quotaFull = hasQuota && quotaPct >= 100
  const spaceLabel = !hasQuota ? "未设上限" : quotaFull ? "配额已用尽" : nearQuota ? "接近配额" : "空间充足"
  const spaceTone: "ok" | "warn" | "danger" = quotaFull ? "danger" : nearQuota ? "warn" : "ok"
  const refreshing = summary.loading || history.loading || lens.loading
  const statusChips: { label: string; tone: "ok" | "warn" | "danger" | "muted" }[] = [
    { label: user?.role === "admin" ? "管理员账号" : "普通用户", tone: "muted" },
    {
      label: hasQuota ? `配额已用 ${quotaPct.toFixed(0)}%` : "未设置容量上限",
      tone: hasQuota ? spaceTone : "ok",
    },
    { label: `存储桶 ${s?.buckets ?? 0} 个`, tone: "muted" },
  ]

  return (
    <div className="relative overflow-x-hidden">
      <div className="pointer-events-none absolute -top-40 -right-40 h-[420px] w-[420px] rounded-full bg-[var(--brand)]/[0.045] blur-[90px] dark:bg-emerald-400/[0.06]" />

      <Reveal className="relative mb-4">
        <div className="mb-1 flex items-center gap-1.5 text-[10.5px] font-medium tracking-[0.12em] text-[var(--ink-3)] uppercase">
          <span className="size-1 rounded-full bg-[var(--brand)]" />
          {todayLine()}
        </div>
        <h2 className="font-display text-[21px] leading-[1.15] font-semibold tracking-[-0.035em] text-[var(--ink)] sm:text-[25px]">
          {greeting()}，<span className="text-[var(--ink-3)]">一切尽在掌握。</span>
        </h2>
        <p className="mt-1.5 max-w-xl text-[11.5px] leading-5 text-[var(--ink-3)]">
          你的账号共有 <span className="font-medium text-[var(--ink)]">{s?.buckets ?? 0}</span> 个存储桶、
          <span className="font-medium text-[var(--ink)]">{formatNumber(s?.objects ?? 0)}</span> 个对象，
          已使用 <span className="font-medium text-[var(--ink)]">{formatBytes(used)}</span> 存储空间
          {hasQuota ? (
            <>
              （配额 <span className="font-medium text-[var(--ink)]">{formatBytes(quota)}</span>）
            </>
          ) : null}
          。
        </p>
      </Reveal>

      {summary.error ? (
        <div className="mb-3">
          <ErrorState error={summary.error} onRetry={summary.reload} />
        </div>
      ) : (
        <Reveal className="relative mb-3 overflow-hidden rounded-[22px] border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]">
          <div className="grid gap-px bg-[var(--line)] sm:grid-cols-2 xl:grid-cols-[1.22fr_1fr_1fr_1.18fr]">
            <div
              className="relative flex flex-col justify-between gap-4 p-4 sm:p-5"
              style={{
                background:
                  "linear-gradient(180deg, color-mix(in srgb, var(--brand-soft) 72%, var(--card)), var(--card))",
              }}
            >
              <div>
                <p className="text-[11px] font-medium text-[var(--ink-3)]">个人空间</p>
                <div className="mt-2.5 flex items-center gap-2.5">
                  <span
                    className={cn(
                      "size-3 shrink-0 rounded-full ring-4",
                      spaceTone === "danger"
                        ? "bg-[var(--rose)] ring-[var(--rose)]/15"
                        : spaceTone === "warn"
                          ? "bg-[var(--amber)] ring-[var(--amber)]/15"
                          : "bg-[var(--brand)] ring-[var(--brand)]/15",
                    )}
                  />
                  <p
                    className={cn(
                      "font-display text-[22px] leading-none font-semibold tracking-[-0.03em]",
                      spaceTone === "danger"
                        ? "text-[var(--rose)]"
                        : spaceTone === "warn"
                          ? "text-[var(--amber)]"
                          : "text-[var(--brand-strong)] dark:text-[var(--brand)]",
                    )}
                  >
                    {spaceLabel}
                  </p>
                </div>
                <p className="mt-2.5 text-[11.5px] leading-5 text-[var(--ink-3)]">
                  个人存储用量与配额每 15 秒自动同步
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {statusChips.map((chip) => (
                  <span
                    key={chip.label}
                    className={cn(
                      "inline-flex h-6 items-center gap-1 rounded-full px-2 text-[10.5px] font-medium",
                      chip.tone === "ok" && "bg-[var(--card)]/65 text-[var(--ink-2)] ring-1 ring-[var(--line)]",
                      chip.tone === "warn" && "bg-[var(--amber-soft)] text-[var(--amber)]",
                      chip.tone === "danger" && "bg-[var(--rose-soft)] text-[var(--rose)]",
                      chip.tone === "muted" && "bg-[var(--surface-2)]/80 text-[var(--ink-3)] ring-1 ring-[var(--line)]",
                    )}
                  >
                    {chip.tone === "ok" ? (
                      <CheckIcon className="size-3 text-[var(--brand)]" />
                    ) : (
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          chip.tone === "danger"
                            ? "bg-[var(--rose)]"
                            : chip.tone === "warn"
                              ? "bg-[var(--amber)]"
                              : "bg-[var(--ink-3)]/60",
                        )}
                      />
                    )}
                    {chip.label}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3 bg-[var(--card)] p-4 sm:p-5">
              <p className="text-[11px] font-medium text-[var(--ink-3)]">存储空间</p>
              <div className="flex flex-1 items-center gap-4">
                <div className="shrink-0">
                  <RingGauge
                    value={quotaPct}
                    size={78}
                    stroke={7}
                    color={quotaFull ? "var(--rose)" : nearQuota ? "var(--amber)" : "var(--brand)"}
                    track="var(--surface-3)"
                  />
                </div>
                <div className="min-w-0">
                  <p className="font-num text-[22px] leading-none font-semibold tracking-[-0.035em] text-[var(--ink)]">
                    {summary.initialLoading ? "—" : formatBytes(used)}
                  </p>
                  <p className="mt-1.5 text-[11px] leading-4 text-[var(--ink-3)]">
                    {hasQuota
                      ? `已用 ${quotaPct.toFixed(1)}% · 配额 ${formatBytes(quota)}`
                      : "未设置容量上限"}
                  </p>
                  <p className="mt-0.5 text-[10.5px] text-[var(--ink-3)]">
                    {hasQuota
                      ? `剩余 ${formatBytes(remaining ?? 0)} · ${formatNumber(s?.objects ?? 0)} 个对象`
                      : `个人对象存储 · ${formatNumber(s?.objects ?? 0)} 个对象`}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2 bg-[var(--card)] p-4 sm:p-5">
              <p className="text-[11px] font-medium text-[var(--ink-3)]">访问与对象</p>
              <p className="font-num text-[26px] leading-none font-semibold tracking-[-0.04em] text-[var(--ink)]">
                {summary.initialLoading ? "—" : formatNumber(s?.objects ?? 0)}
              </p>
              <p className="text-[10.5px] text-[var(--ink-3)]">存储对象</p>
              <div className="mt-auto flex flex-wrap gap-1.5 pt-2">
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--sky-soft)] px-2 py-1 text-[10.5px] font-semibold text-[var(--sky)]">
                  存储桶
                  <span className="font-num">{formatNumber(s?.buckets ?? 0)}</span>
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--brand-soft)] px-2 py-1 text-[10.5px] font-semibold text-[var(--brand-strong)] dark:text-[var(--brand)]">
                  访问密钥
                  <span className="font-num">{formatNumber(s?.access_keys ?? 0)}</span>
                </span>
                <span className="inline-flex items-center rounded-md bg-[var(--amber-soft)] px-2 py-1 text-[10.5px] font-semibold text-[var(--amber)]">
                  S3
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-2 bg-[var(--card)] p-4 sm:p-5">
              <p className="text-[11px] font-medium text-[var(--ink-3)]">个人配额</p>
              <p className="font-num text-[22px] leading-none font-semibold tracking-[-0.035em] text-[var(--ink)]">
                {summary.initialLoading ? "—" : hasQuota ? formatBytes(quota) : "不限"}
              </p>
              <p className="text-[10.5px] text-[var(--ink-3)]">容量上限</p>
              <div className="mt-auto flex flex-col gap-2">
                <Progress
                  value={quotaPct}
                  className={cn(
                    "[&>[data-slot=progress-track]]:h-1.5 [&>[data-slot=progress-track]]:bg-[var(--surface-3)]",
                    quotaFull
                      ? "[&_[data-slot=progress-indicator]]:bg-[var(--rose)]"
                      : nearQuota
                        ? "[&_[data-slot=progress-indicator]]:bg-[var(--amber)]"
                        : "[&_[data-slot=progress-indicator]]:bg-[var(--brand)]",
                  )}
                />
                <div className="flex flex-col gap-0.5 text-[10.5px] leading-4 text-[var(--ink-3)]">
                  <span>已使用 {formatBytes(used)}</span>
                  <span>
                    {hasQuota
                      ? `剩余 ${formatBytes(remaining ?? 0)}`
                      : isAdmin
                        ? "可在用户管理中设置个人配额"
                        : "如需调整配额，请联系管理员"}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] bg-[var(--card)] p-3 sm:px-4">
            <ConsolePill
              icon={<UploadIcon className="size-4" />}
              label="上传对象"
              onClick={() => navigate("/buckets")}
            />
            <ConsolePill
              icon={<BoxesIcon className="size-4" />}
              label="存储桶"
              count={s?.buckets ?? 0}
              badgeTone="sky"
              onClick={() => navigate("/buckets")}
            />
            <ConsolePill
              icon={<KeyRoundIcon className="size-4" />}
              label="访问密钥"
              count={s?.access_keys ?? 0}
              badgeTone="brand"
              onClick={() => navigate("/keys")}
            />
            <ConsolePill
              icon={<RefreshCwIcon className={cn("size-4", refreshing && "animate-spin")} />}
              label="刷新数据"
              active={refreshing}
              onClick={refreshAll}
            />
            {isAdmin ? (
              <ConsolePill
                icon={<ScrollTextIcon className="size-4" />}
                label="审计日志"
                onClick={() => navigate("/audit")}
              />
            ) : null}
          </div>
        </Reveal>
      )}

      <div className="mb-3 grid grid-cols-1 gap-3 xl:grid-cols-12">
        <Panel
          className="xl:col-span-8"
          icon={<ActivityIcon className="size-3.5" />}
          title="用量趋势"
          extra={
            <ToggleGroup
              value={[days]}
              onValueChange={(v) => v.length > 0 && setDays(v[0])}
              variant="outline"
              size="sm"
            >
              {RANGES.map((r) => (
                <ToggleGroupItem key={r.value} value={r.value} className="rounded-lg px-2.5 text-[11.5px]">
                  {r.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        >
          {history.error ? (
            <ErrorState error={history.error} onRetry={history.reload} className="border-0 py-8" />
          ) : history.initialLoading ? (
            <div className="h-[210px] animate-pulse rounded-xl bg-[var(--surface-3)] sm:h-[240px]" />
          ) : points.length === 0 ? (
            <div className="grid h-[210px] place-items-center text-[11.5px] text-[var(--ink-3)] sm:h-[240px]">
              暂无快照数据，稍后会自动采集
            </div>
          ) : (
            <div className="h-[210px] w-full pt-1 sm:h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={points} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="overviewStorageFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--brand)" stopOpacity={0.26} />
                      <stop offset="100%" stopColor="var(--brand)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="3 5" />
                  <XAxis
                    dataKey="date"
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: "var(--ink-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
                    minTickGap={26}
                    tickMargin={10}
                  />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    width={58}
                    tick={{ fill: "var(--ink-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
                    tickFormatter={(v: number) => formatBytes(v, 0)}
                  />
                  <RTooltip
                    cursor={{ stroke: "var(--line-strong)" }}
                    content={({ active, payload, label }) => {
                      if (!active || !payload?.length) return null
                      const p = payload[0].payload as { total_bytes: number; objects: number }
                      return (
                        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5 shadow-[var(--shadow-lift)]">
                          <div className="font-num mb-1.5 text-[10.5px] text-[var(--ink-3)]">{label}</div>
                          <div className="flex items-center gap-2 text-[12px]">
                            <span className="size-2 rounded-[3px] bg-[var(--brand)]" />
                            <span className="text-[var(--ink-3)]">存储用量</span>
                            <span className="font-num ml-auto pl-4 font-medium text-[var(--ink)]">
                              {formatBytes(p.total_bytes)}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--ink-3)]">
                            <span className="ml-4">对象数</span>
                            <span className="font-num ml-auto pl-4">{formatNumber(p.objects)}</span>
                          </div>
                        </div>
                      )
                    }}
                  />
                  <Area
                    dataKey="total_bytes"
                    type="monotone"
                    stroke="var(--brand)"
                    strokeWidth={2}
                    fill="url(#overviewStorageFill)"
                    animationDuration={800}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel className="xl:col-span-4" icon={<BoxesIcon className="size-3.5" />} title="存储桶用量">
          {lens.initialLoading ? (
            <LoadingRows rows={4} className="border-0 shadow-none" />
          ) : lens.error ? (
            <ErrorState error={lens.error} onRetry={lens.reload} className="border-0 py-6 shadow-none" />
          ) : (lens.data?.by_bucket.length ?? 0) === 0 ? (
            <EmptyState title="还没有任何对象" hint="创建存储桶并上传对象后，用量排行会显示在这里。" />
          ) : (
            <div className="flex flex-col gap-3.5">
              {(lens.data?.by_bucket ?? []).slice(0, 6).map((b, i) => {
                const total = lens.data?.total_bytes || 1
                const pct = Math.max(1, Math.round((b.bytes / total) * 100))
                return (
                  <motion.button
                    key={b.bucket}
                    type="button"
                    onClick={() => navigate(`/buckets/${encodeURIComponent(b.bucket ?? "")}`)}
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.4, delay: i * 0.04, ease: [0.16, 1, 0.3, 1] }}
                    className="group block w-full text-left outline-none"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px]">
                        <span className="truncate font-medium text-[var(--ink)]">{b.bucket}</span>
                        <ArrowUpRightIcon className="size-3 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-60" />
                      </span>
                      <span className="font-num shrink-0 text-[10.5px] text-[var(--ink-3)]">
                        {formatBytes(b.bytes)} · {pct}%
                      </span>
                    </div>
                    <Progress
                      value={pct}
                      className="mt-2 [&>[data-slot=progress-track]]:h-1.5 [&>[data-slot=progress-track]]:bg-[var(--surface-3)] [&_[data-slot=progress-indicator]]:bg-[var(--brand)]"
                    />
                  </motion.button>
                )
              })}
            </div>
          )}
          <div className="mt-4 border-t border-[var(--line)] pt-3">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-between text-[11.5px] text-[var(--ink-3)]"
              onClick={() => navigate("/buckets")}
            >
              管理全部存储桶
              <ArrowUpRightIcon className="size-3.5" />
            </Button>
          </div>
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 xl:grid-cols-12">
        <BreakdownPanel
          className={isAdmin ? "xl:col-span-4" : "xl:col-span-6"}
          title="前缀分布"
          subtitle="按路径前缀聚合的空间占用"
          rows={(lens.data?.by_prefix ?? []).map((r) => ({
            label: r.prefix || "（根目录）",
            bytes: r.bytes,
            objects: r.objects,
          }))}
          loading={lens.initialLoading}
        />
        <BreakdownPanel
          className={isAdmin ? "xl:col-span-4" : "xl:col-span-6"}
          title="类型分布"
          subtitle="按文件扩展名聚合的空间占用"
          rows={(lens.data?.by_ext ?? []).map((r) => ({
            label: r.ext || "（无扩展名）",
            bytes: r.bytes,
            objects: r.objects,
          }))}
          loading={lens.initialLoading}
        />

        {isAdmin ? (
          <Panel
            className="lg:col-span-2 xl:col-span-4"
            icon={<ActivityIcon className="size-3.5" />}
            title="最近活动"
            extra={
              <Button variant="ghost" size="sm" className="h-7 rounded-lg text-[11px] text-[var(--ink-3)]" onClick={() => navigate("/audit")}>
                全部
                <ArrowUpRightIcon className="size-3" />
              </Button>
            }
          >
            {audit.initialLoading ? (
              <LoadingRows rows={4} className="border-0 shadow-none" />
            ) : audit.error ? (
              <ErrorState error={audit.error} onRetry={audit.reload} className="border-0 py-6 shadow-none" />
            ) : (audit.data?.items.length ?? 0) === 0 ? (
              <EmptyState title="暂无审计记录" />
            ) : (
              <div className="flex flex-col divide-y divide-[var(--line)]">
                {audit.data?.items.map((item, i) => (
                  <motion.div
                    key={item.id}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.35, delay: i * 0.04 }}
                    className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <span
                      className={cn(
                        "grid size-8 shrink-0 place-items-center rounded-lg",
                        /delete|remove|purge|revoke/.test(item.action)
                          ? "bg-[var(--rose-soft)] text-[var(--rose)]"
                          : /login|auth/.test(item.action)
                            ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                            : "bg-[var(--surface-3)] text-[var(--ink-3)]",
                      )}
                    >
                      <ActivityIcon className="size-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px]">
                        <span className="font-medium text-[var(--ink)]">{item.actor}</span>
                        <span className="mx-1.5 text-[var(--ink-3)]">·</span>
                        <span className="text-[var(--ink-3)]">{item.action}</span>
                      </p>
                      <p className="truncate text-[10.5px] text-[var(--ink-3)]">{item.target || item.detail || "—"}</p>
                    </div>
                    <span
                      className="shrink-0 text-[10.5px] whitespace-nowrap text-[var(--ink-3)]"
                      title={formatDateTime(item.created_at)}
                    >
                      {formatRelative(item.created_at)}
                    </span>
                  </motion.div>
                ))}
              </div>
            )}
          </Panel>
        ) : null}
      </div>
    </div>
  )
}

function ConsolePill({
  icon,
  label,
  count,
  badgeTone = "default",
  active = false,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  count?: number
  badgeTone?: "brand" | "sky" | "amber" | "default"
  active?: boolean
  onClick: () => void
}) {
  const badgeClass = {
    brand: "bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]",
    sky: "bg-[var(--sky-soft)] text-[var(--sky)]",
    amber: "bg-[var(--amber-soft)] text-[var(--amber)]",
    default: "bg-[var(--surface-3)] text-[var(--ink-2)]",
  }[badgeTone]

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-9 items-center gap-2 rounded-full border px-3 text-[11.5px] font-medium transition-all outline-none focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)] active:scale-[0.98]",
        active
          ? "border-[var(--brand)]/30 bg-[var(--brand-soft)]/65 text-[var(--ink)]"
          : "border-[var(--line)] bg-[var(--surface-2)]/70 text-[var(--ink-2)] hover:border-[var(--line-strong)] hover:bg-[var(--surface-3)]",
      )}
    >
      <span className={cn(active ? "text-[var(--brand-strong)] dark:text-[var(--brand)]" : "text-[var(--ink-3)]")}>
        {icon}
      </span>
      {label}
      {count != null ? (
        <span
          className={cn(
            "font-num grid h-5 min-w-5 place-items-center rounded-full px-1 text-[10px] font-semibold",
            badgeClass,
          )}
        >
          {formatNumber(count)}
        </span>
      ) : null}
    </button>
  )
}

function BreakdownPanel({
  className,
  title,
  subtitle,
  rows,
  loading,
}: {
  className?: string
  title: string
  subtitle: string
  rows: { label: string; bytes: number; objects: number }[]
  loading: boolean
}) {
  const top = rows.slice(0, 8)
  const max = top[0]?.bytes || 1

  return (
    <Panel
      className={className}
      icon={<DatabaseIcon className="size-3.5" />}
      title={title}
      extra={<StatusChip className="hidden sm:inline-flex">{subtitle}</StatusChip>}
    >
      {loading ? (
        <LoadingRows rows={4} className="border-0 shadow-none" />
      ) : top.length === 0 ? (
        <EmptyState title="暂无数据" />
      ) : (
        <div className="flex flex-col gap-3">
          {top.map((row, i) => {
            const pct = Math.max(2, Math.round((row.bytes / max) * 100))
            return (
              <motion.div
                key={`${row.label}-${i}`}
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.4, delay: i * 0.04, ease: [0.16, 1, 0.3, 1] }}
                className="flex flex-col gap-1.5"
              >
                <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                  <span className="truncate font-mono text-[11px] text-[var(--ink-2)]">{row.label}</span>
                  <span className="font-num shrink-0 text-[10.5px] text-[var(--ink-3)]">
                    {formatBytes(row.bytes)} · {formatNumber(row.objects)} 个
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-3)]">
                  <motion.div
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: 0.8, delay: 0.1 + i * 0.04, ease: [0.16, 1, 0.3, 1] }}
                    style={{ width: `${pct}%`, transformOrigin: "left" }}
                    className="h-full rounded-full bg-[var(--brand)]/80"
                  />
                </div>
              </motion.div>
            )
          })}
        </div>
      )}
    </Panel>
  )
}
