import * as React from "react"
import { cn } from "@/lib/utils"

/**
 * 页面刊头（masthead）：图标 + 眉题 + 标题 + 描述 + 操作区，
 * 底部以细分隔线收口，统一全站页面的第一屏节奏。
 */
export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
  icon,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  eyebrow?: React.ReactNode
  actions?: React.ReactNode
  icon?: React.ReactNode
  className?: string
}) {
  return (
    <header
      className={cn(
        "flex flex-col gap-4 border-b border-border/60 pb-5 sm:flex-row sm:items-end sm:justify-between sm:gap-6",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-4">
        {icon ? (
          <span className="relative mt-0.5 grid size-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-brand-soft to-brand-soft/30 text-brand ring-1 ring-brand/10 shadow-[inset_0_1px_0_0_oklch(1_0_0/0.6)]">
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          {eyebrow ? (
            <p className="mb-1 text-[11px] font-medium tracking-[0.14em] text-muted-foreground/75 uppercase">
              {eyebrow}
            </p>
          ) : null}
          <h1 className="truncate font-heading text-[23px] leading-tight font-semibold tracking-tight sm:text-[27px]">
            {title}
          </h1>
          {description ? (
            <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-muted-foreground sm:text-sm">
              {description}
            </p>
          ) : null}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}

export function SectionTitle({
  title,
  description,
  actions,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex items-end justify-between gap-3", className)}>
      <div className="min-w-0">
        <h2 className="font-heading text-[15px] font-semibold tracking-tight">{title}</h2>
        {description ? (
          <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  )
}
