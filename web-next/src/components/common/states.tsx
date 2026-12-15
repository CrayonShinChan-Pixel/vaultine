import * as React from "react"
import { AlertTriangleIcon, RefreshCwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { AnimatedNumber, Stagger, StaggerItem } from "@/components/motion"

/** 列表/表格骨架屏。 */
export function LoadingRows({ rows = 6, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("flex flex-col", className)} aria-busy="true" aria-live="polite">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="flex items-center gap-3 border-b border-border/50 px-1 py-3.5 last:border-0"
          style={{ animationDelay: `${i * 60}ms` }}
        >
          <Skeleton className="size-9 shrink-0 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-3.5 w-16 shrink-0" />
        </div>
      ))}
    </div>
  )
}

export function LoadingCards({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <div className={cn("grid grid-cols-2 gap-3 md:grid-cols-4", className)} aria-busy="true">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="space-y-3 rounded-xl border border-border/70 bg-card p-4 shadow-card"
          style={{ animationDelay: `${i * 60}ms` }}
        >
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-7 w-28" />
          <Skeleton className="h-3 w-16" />
        </div>
      ))}
    </div>
  )
}

export function ErrorBlock({
  error,
  onRetry,
  className,
}: {
  error: Error | string | null
  onRetry?: () => void
  className?: string
}) {
  const message = typeof error === "string" ? error : (error?.message ?? "加载失败")
  return (
    <Empty className={cn("border border-border/70 bg-card/60 py-12", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon" className="size-11 rounded-2xl bg-destructive/10 text-destructive">
          <AlertTriangleIcon className="size-5" />
        </EmptyMedia>
        <EmptyTitle className="text-[15px]">加载失败</EmptyTitle>
        <EmptyDescription className="max-w-md break-words">{message}</EmptyDescription>
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCwIcon className="size-3.5" />
            重试
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  )
}

export function EmptyBlock({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <Empty className={cn("border border-border/70 bg-card/60 py-12", className)}>
      <EmptyHeader>
        {icon ? (
          <EmptyMedia
            variant="icon"
            className="size-12 rounded-2xl bg-gradient-to-br from-brand-soft to-brand-soft/40 text-brand ring-1 ring-brand/10 [&_svg:not([class*='size-'])]:size-5"
          >
            {icon}
          </EmptyMedia>
        ) : null}
        <EmptyTitle className="text-[15px]">{title}</EmptyTitle>
        {description ? <EmptyDescription className="max-w-md">{description}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent className="flex-row flex-wrap justify-center gap-2">{action}</EmptyContent> : null}
    </Empty>
  )
}

const ACCENT_TINT: Record<NonNullable<StatCardProps["accent"]>, string> = {
  brand: "bg-brand-soft text-brand ring-brand/10",
  success: "bg-success-soft text-success ring-success/10",
  warning: "bg-warning-soft text-warning ring-warning/10",
  muted: "bg-muted text-muted-foreground ring-border/60",
}

type StatCardProps = {
  label: React.ReactNode
  value: number
  format?: (n: number) => string
  hint?: React.ReactNode
  icon?: React.ReactNode
  accent?: "brand" | "success" | "warning" | "muted"
  className?: string
}

/** 指标卡片：数值滚动入场。 */
export function StatCard({ label, value, format, hint, icon, accent = "muted", className }: StatCardProps) {
  return (
    <div
      className={cn(
        "group relative overflow-hidden rounded-xl border border-border/70 bg-card p-4 shadow-card card-lift",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
        {icon ? (
          <span
            className={cn(
              "grid size-8 shrink-0 place-items-center rounded-lg ring-1 transition-transform duration-300 group-hover:scale-105",
              ACCENT_TINT[accent],
            )}
          >
            {icon}
          </span>
        ) : null}
      </div>
      <p className="mt-2.5 font-heading text-[24px] leading-none font-semibold tracking-tight num sm:text-[26px]">
        <AnimatedNumber value={value} format={format} />
      </p>
      <div className="mt-2 min-h-4 text-xs text-muted-foreground">{hint}</div>
      <span
        aria-hidden
        className="pointer-events-none absolute -right-10 -bottom-10 size-28 rounded-full bg-brand/8 opacity-0 blur-2xl transition-opacity duration-500 group-hover:opacity-100"
      />
    </div>
  )
}

export function StatCardGrid({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <Stagger className={cn("grid grid-cols-2 gap-3 md:grid-cols-4", className)} stagger={0.06}>
      {React.Children.map(children, (child, i) => (
        <StaggerItem key={i} className="h-full">
          {child}
        </StaggerItem>
      ))}
    </Stagger>
  )
}
