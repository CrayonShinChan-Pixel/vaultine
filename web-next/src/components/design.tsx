import * as React from "react"
import {
  AlertTriangleIcon,
  ArchiveIcon,
  AudioLinesIcon,
  BracesIcon,
  CheckIcon,
  CircleCheckIcon,
  CopyIcon,
  FileCodeIcon,
  FileIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FilmIcon,
  FolderIcon,
  ImageIcon,
  InfoIcon,
  PresentationIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { copyToClipboard, extname, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

export const cardClass =
  "gap-0 rounded-2xl border border-[var(--line)] bg-[var(--card)] py-0 shadow-[var(--shadow-soft)] ring-0"

export const modalClass =
  "gap-3.5 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 text-[12px] text-[var(--ink)] shadow-[var(--shadow-lift)] sm:max-w-[540px]"

export const modalFooterClass =
  "mt-1 flex flex-col-reverse gap-2 border-t border-[var(--line)] pt-3.5 sm:flex-row sm:justify-end"

export const selectTriggerClass =
  "h-10 w-full min-w-0 items-center justify-between rounded-[10px] border border-[var(--line)] bg-[var(--surface-2)] px-2.5 text-[12.5px] text-[var(--ink)] shadow-none transition-[border-color,box-shadow,background-color] outline-none hover:border-[var(--line-strong)] focus-visible:border-[var(--brand)] focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)] data-placeholder:text-[var(--ink-3)] data-[size=default]:h-10 md:h-9 md:data-[size=default]:h-9"

export const selectContentClass =
  "max-h-[min(300px,var(--available-height))] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1 shadow-[var(--shadow-lift)] ring-0"

export const selectItemClass =
  "rounded-lg px-2.5 py-2 pr-8 text-[12.5px] text-[var(--ink)] focus:bg-[var(--surface-3)] focus:text-[var(--ink)] data-selected:bg-[var(--brand-soft)] data-selected:font-medium data-selected:text-[var(--brand-strong)] dark:data-selected:text-[var(--brand)]"

/* ------------------------------------------------------------------ */
/*  PageHeader / SectionTitle                                          */
/* ------------------------------------------------------------------ */

export function PageHeader({
  title,
  subtitle,
  actions,
  eyebrow,
}: {
  title: React.ReactNode
  subtitle?: React.ReactNode
  actions?: React.ReactNode
  eyebrow?: React.ReactNode
}) {
  React.useEffect(() => {
    if (typeof title === "string") {
      document.title = `${title} · Vaultine`
    }
  }, [title])

  // 顶栏已展示页面标题与眉题；页头只保留说明与操作区，避免重复信息。
  void eyebrow
  if (!subtitle && !actions) return null

  return (
    <header className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      {subtitle ? (
        <p className="max-w-[780px] text-[11.5px] leading-5 text-[var(--ink-3)]">{subtitle}</p>
      ) : (
        <span />
      )}
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div> : null}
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
    <div className={cn("flex flex-wrap items-end justify-between gap-3", className)}>
      <div className="min-w-0">
        <h2 className="font-display text-[13px] font-semibold tracking-[-0.015em] text-[var(--ink)]">{title}</h2>
        {description ? <p className="mt-0.5 text-[11px] leading-4.5 text-[var(--ink-3)]">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Panel / StatTile                                                   */
/* ------------------------------------------------------------------ */

export function Panel({
  title,
  icon,
  extra,
  children,
  className,
}: {
  title?: React.ReactNode
  icon?: React.ReactNode
  extra?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <Card className={cn(cardClass, "flex flex-col p-3.5", className)}>
      {title ? (
        <div className="flex items-center justify-between gap-2.5 border-b border-[var(--line)] pb-2.5">
          <div className="flex min-w-0 items-center gap-2">
            {icon ? (
              <span className="grid size-6 shrink-0 place-items-center rounded-md bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]">
                {icon}
              </span>
            ) : null}
            <h2 className="truncate text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--ink)]">{title}</h2>
          </div>
          {extra}
        </div>
      ) : null}
      <div className={cn("min-h-0 flex-1", title && "pt-2.5")}>{children}</div>
    </Card>
  )
}

export function StatTile({
  label,
  value,
  note,
  icon,
  highlight,
}: {
  label: React.ReactNode
  value: React.ReactNode
  note?: React.ReactNode
  icon?: React.ReactNode
  highlight?: boolean
}) {
  return (
    <div className="panel group relative overflow-hidden rounded-2xl p-3 transition-shadow duration-300 hover:shadow-[var(--shadow-lift)] sm:p-3.5">
      <div className="flex items-start justify-between gap-2">
        <span className="pt-0.5 text-[11px] font-medium text-[var(--ink-3)]">{label}</span>
        {icon ? (
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-strong)] transition-transform duration-300 group-hover:scale-105 dark:text-[var(--brand)]">
            {icon}
          </span>
        ) : null}
      </div>
      <div
        className={cn(
          "font-num mt-1.5 text-[21px] leading-none font-semibold tracking-[-0.04em] sm:text-[22px]",
          highlight ? "text-[var(--brand-strong)] dark:text-[var(--brand)]" : "text-[var(--ink)]",
        )}
      >
        {value}
      </div>
      {note ? <div className="mt-1.5 truncate text-[10.5px] text-[var(--ink-3)]">{note}</div> : null}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Status / Notice / Empty                                            */
/* ------------------------------------------------------------------ */

export type Tone = "success" | "warning" | "danger" | "accent" | "default"

const toneClass: Record<Tone, string> = {
  success: "bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]",
  accent: "bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]",
  warning: "bg-[var(--amber-soft)] text-[var(--amber)]",
  danger: "bg-[var(--rose-soft)] text-[var(--rose)]",
  default: "bg-[var(--surface-3)] text-[var(--ink-3)]",
}

export function StatusChip({
  tone = "default",
  children,
  className,
}: {
  tone?: Tone
  children: React.ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        "inline-flex h-5 w-fit shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap",
        toneClass[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}

export function Notice({
  tone = "success",
  children,
  onClose,
}: {
  tone?: "success" | "danger" | "info"
  children: React.ReactNode
  onClose?: () => void
}) {
  const config = {
    success: {
      style: "border-[var(--brand)]/25 bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]",
      icon: <CircleCheckIcon className="size-4 shrink-0" />,
    },
    danger: {
      style: "border-[var(--rose)]/25 bg-[var(--rose-soft)] text-[var(--rose)]",
      icon: <TriangleAlertIcon className="size-4 shrink-0" />,
    },
    info: {
      style: "border-[var(--brand)]/20 bg-[var(--brand-soft)]/60 text-[var(--ink)]",
      icon: <InfoIcon className="size-4 shrink-0 text-[var(--brand)]" />,
    },
  }[tone]

  return (
    <div
      className={cn("flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[12px]", config.style)}
      role="status"
    >
      <span className="flex min-w-0 items-start gap-2 break-words whitespace-pre-wrap">
        <span className="mt-0.5">{config.icon}</span>
        <span>{children}</span>
      </span>
      {onClose ? (
        <button
          aria-label="关闭提示"
          className="shrink-0 text-[11px] opacity-70 transition-opacity hover:opacity-100"
          type="button"
          onClick={onClose}
        >
          关闭
        </button>
      ) : null}
    </div>
  )
}

export function EmptyState({
  title,
  hint,
  action,
  icon,
}: {
  title: React.ReactNode
  hint?: React.ReactNode
  action?: React.ReactNode
  icon?: React.ReactNode
}) {
  return (
    <Empty className="border border-[var(--line)] bg-[var(--card)]/70 py-9 shadow-[var(--shadow-soft)] sm:py-10">
      <EmptyHeader>
        {icon ? (
          <EmptyMedia
            variant="icon"
            className="dot-grid mb-1 size-12 rounded-2xl border border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-3)] [&_svg:not([class*='size-'])]:size-5"
          >
            {icon}
          </EmptyMedia>
        ) : null}
        <EmptyTitle className="text-[14px] font-medium text-[var(--ink)]">{title}</EmptyTitle>
        {hint ? <EmptyDescription className="max-w-[420px] text-[11.5px]">{hint}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent className="flex-row flex-wrap justify-center gap-2">{action}</EmptyContent> : null}
    </Empty>
  )
}

export function ErrorState({ error, onRetry, className }: { error: Error | string; onRetry?: () => void; className?: string }) {
  const message = typeof error === "string" ? error : error.message
  return (
    <Empty className={cn("border border-[var(--line)] bg-[var(--card)]/70 py-10", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon" className="mb-1 size-11 rounded-2xl bg-[var(--rose-soft)] text-[var(--rose)]">
          <AlertTriangleIcon className="size-5" />
        </EmptyMedia>
        <EmptyTitle className="text-[14px] text-[var(--ink)]">加载失败</EmptyTitle>
        <EmptyDescription className="max-w-md break-words text-[11.5px]">{message}</EmptyDescription>
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onRetry} className="rounded-[10px]">
            <RefreshCwIcon className="size-3.5" />
            重试
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  )
}

export function LoadingBlock({ label = "加载中…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-9 text-[11.5px] text-[var(--ink-3)]">
      <span className="size-4 animate-spin rounded-full border-2 border-[var(--line-strong)] border-t-[var(--brand)]" />
      {label}
    </div>
  )
}

export function LoadingRows({ rows = 5, className }: { rows?: number; className?: string }) {
  return (
    <div
      className={cn("overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)]", className)}
      aria-busy="true"
    >
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-2.5 border-b border-[var(--line)] px-3 py-2.5 last:border-0">
          <Skeleton className="size-7 shrink-0 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/5 rounded" />
            <Skeleton className="h-3 w-1/4 rounded" />
          </div>
          <Skeleton className="h-3.5 w-16 shrink-0 rounded" />
        </div>
      ))}
    </div>
  )
}

export function LoadingCards({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <div className={cn("grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4", className)} aria-busy="true">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="panel space-y-2.5 rounded-2xl p-3.5">
          <Skeleton className="h-3.5 w-20 rounded" />
          <Skeleton className="h-7 w-28 rounded" />
          <Skeleton className="h-3 w-16 rounded" />
        </div>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  CopyButton / ConfirmDialog                                         */
/* ------------------------------------------------------------------ */

export function CopyButton({
  value,
  label,
  size = "sm",
  variant = "ghost",
  className,
}: {
  value: string
  label?: string
  size?: "icon-xs" | "icon-sm" | "sm"
  variant?: "ghost" | "outline" | "secondary"
  className?: string
}) {
  const [copied, setCopied] = React.useState(false)

  const handle = async () => {
    try {
      await copyToClipboard(value)
      setCopied(true)
      toast.success(label ? `${label}已复制` : "已复制")
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("复制失败")
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant={variant}
            size={size}
            onClick={() => void handle()}
            className={cn("shrink-0 rounded-[10px]", className)}
            aria-label={label ?? "复制"}
          />
        }
      >
        {copied ? <CheckIcon className="size-3.5 text-[var(--brand)]" /> : <CopyIcon className="size-3.5" />}
        {size === "sm" ? <span className="text-[11.5px]">{copied ? "已复制" : (label ?? "复制")}</span> : null}
      </TooltipTrigger>
      <TooltipContent>{copied ? "已复制" : (label ?? "复制")}</TooltipContent>
    </Tooltip>
  )
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmText = "确认",
  cancelText = "取消",
  destructive = false,
  loading = false,
  icon,
  onConfirm,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  confirmText?: string
  cancelText?: string
  destructive?: boolean
  loading?: boolean
  icon?: React.ReactNode
  onConfirm: () => void | Promise<void>
  children?: React.ReactNode
}) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => (!loading ? onOpenChange(o) : undefined)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          {icon ? (
            <AlertDialogMedia className={cn(destructive && "bg-destructive/10 text-destructive")}>{icon}</AlertDialogMedia>
          ) : null}
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading}>{cancelText}</AlertDialogCancel>
          <AlertDialogAction
            disabled={loading}
            className={cn(destructive && "bg-destructive text-white hover:bg-destructive/90")}
            onClick={(e) => {
              e.preventDefault()
              void onConfirm()
            }}
          >
            {loading ? <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
            {confirmText}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/* ------------------------------------------------------------------ */
/*  Form helpers                                                       */
/* ------------------------------------------------------------------ */

export function FormInput({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  description,
  required,
  disabled,
  step,
  min,
  max,
  autoComplete,
  className,
}: {
  label: React.ReactNode
  value: string
  onChange: (value: string) => void
  type?: string
  placeholder?: string
  description?: React.ReactNode
  required?: boolean
  disabled?: boolean
  step?: string
  min?: string
  max?: string
  autoComplete?: string
  className?: string
}) {
  const id = React.useId()
  return (
    <div className="flex w-full flex-col gap-1.5">
      <Label htmlFor={id} className="text-[12px] font-medium text-[var(--ink-2)]">
        {label}
        {required ? <span className="ml-0.5 text-[var(--rose)]">*</span> : null}
      </Label>
      <Input
        id={id}
        disabled={disabled}
        max={max}
        min={min}
        step={step}
        required={required}
        type={type}
        value={value}
        autoComplete={autoComplete}
        placeholder={placeholder}
        className={cn("h-10 rounded-[10px] text-[12.5px] md:h-9", className)}
        onChange={(event) => onChange(event.target.value)}
      />
      {description ? <p className="text-[10.5px] leading-4 text-[var(--ink-3)]">{description}</p> : null}
    </div>
  )
}

export function FormSelect({
  label,
  value,
  onChange,
  options,
  className = "w-full",
  placeholder = "请选择",
  disabled,
}: {
  label?: React.ReactNode
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  className?: string
  placeholder?: string
  disabled?: boolean
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label ? <Label className="text-[12px] font-medium text-[var(--ink-2)]">{label}</Label> : null}
      <Select
        disabled={disabled || options.length === 0}
        items={options}
        value={value}
        onValueChange={(next) => onChange(next == null ? "" : String(next))}
      >
        <SelectTrigger
          className={cn(
            selectTriggerClass,
            "[&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:flex-1",
          )}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} sideOffset={6} className={selectContentClass}>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} className={selectItemClass}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function PaginationBar({
  page,
  pageSize,
  total,
  onPageChange,
  className,
}: {
  /** 0-based current page */
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
  className?: string
}) {
  if (total <= 0) return null
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const current = Math.min(Math.max(0, page), totalPages - 1)
  const pages: (number | "ellipsis")[] = []
  if (totalPages <= 7) {
    for (let i = 0; i < totalPages; i++) pages.push(i)
  } else {
    pages.push(0)
    if (current > 2) pages.push("ellipsis")
    for (let i = Math.max(1, current - 1); i <= Math.min(totalPages - 2, current + 1); i++) pages.push(i)
    if (current < totalPages - 3) pages.push("ellipsis")
    pages.push(totalPages - 1)
  }

  return (
    <div
      className={cn(
        "mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-3)]",
        className,
      )}
    >
      <span>
        共 <span className="font-num text-[var(--ink-2)]">{formatNumber(total)}</span> 条 · 第{" "}
        <span className="font-num text-[var(--ink-2)]">
          {current + 1} / {totalPages}
        </span>{" "}
        页
      </span>
      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          className="h-7 rounded-[10px] px-2 text-[11px]"
          disabled={current <= 0}
          onClick={() => onPageChange(Math.max(0, current - 1))}
        >
          上一页
        </Button>
        {pages.map((p, idx) =>
          p === "ellipsis" ? (
            <span key={`e-${idx}`} className="px-1 text-[var(--ink-3)]">
              …
            </span>
          ) : (
            <Button
              key={p}
              variant={p === current ? "default" : "outline"}
              size="sm"
              className="h-7 min-w-7 rounded-[10px] px-2 text-[11px]"
              onClick={() => onPageChange(p)}
            >
              {p + 1}
            </Button>
          ),
        )}
        <Button
          variant="outline"
          size="sm"
          className="h-7 rounded-[10px] px-2 text-[11px]"
          disabled={current >= totalPages - 1}
          onClick={() => onPageChange(Math.min(totalPages - 1, current + 1))}
        >
          下一页
        </Button>
      </div>
    </div>
  )
}

export function Toolbar({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex flex-row flex-wrap items-center gap-2 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-2.5 shadow-[var(--shadow-soft)] md:p-3",
        className,
      )}
    >
      {children}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  File icons                                                         */
/* ------------------------------------------------------------------ */

export type FileKind = "image" | "video" | "audio" | "pdf" | "text" | "code" | "sheet" | "slides" | "archive" | "json" | "file"

export function fileKind(name: string, contentType?: string): FileKind {
  const ext = extname(name)
  const ct = (contentType ?? "").toLowerCase()
  if (ct.startsWith("image/")) return "image"
  if (ct.startsWith("video/")) return "video"
  if (ct.startsWith("audio/")) return "audio"
  if (ct === "application/pdf" || ext === "pdf") return "pdf"
  if (ct === "application/json" || ext === "json") return "json"
  if (["csv", "xls", "xlsx", "tsv", "parquet"].includes(ext)) return "sheet"
  if (["ppt", "pptx", "key"].includes(ext)) return "slides"
  if (["zip", "tar", "gz", "bz2", "7z", "rar", "tgz"].includes(ext)) return "archive"
  if (["js", "ts", "tsx", "jsx", "py", "go", "rs", "java", "c", "cpp", "h", "sh", "rb", "php", "sql"].includes(ext)) {
    return "code"
  }
  if (ct.startsWith("text/") || ["txt", "md", "log", "yaml", "yml", "toml", "ini", "xml", "html", "css"].includes(ext)) {
    return "text"
  }
  return "file"
}

const FILE_ICONS: Record<FileKind, typeof FileIcon> = {
  image: ImageIcon,
  video: FilmIcon,
  audio: AudioLinesIcon,
  pdf: FileTextIcon,
  text: FileTextIcon,
  code: FileCodeIcon,
  sheet: FileSpreadsheetIcon,
  slides: PresentationIcon,
  archive: ArchiveIcon,
  json: BracesIcon,
  file: FileIcon,
}

const FILE_TINTS: Record<FileKind, string> = {
  image: "text-[oklch(0.62_0.16_150)] bg-[oklch(0.62_0.16_150/0.12)]",
  video: "text-[oklch(0.62_0.18_15)] bg-[oklch(0.62_0.18_15/0.12)]",
  audio: "text-[oklch(0.66_0.13_195)] bg-[oklch(0.66_0.13_195/0.12)]",
  pdf: "text-[oklch(0.6_0.2_25)] bg-[oklch(0.6_0.2_25/0.12)]",
  text: "text-muted-foreground bg-muted",
  code: "text-[oklch(0.58_0.16_282)] bg-[oklch(0.58_0.16_282/0.12)]",
  sheet: "text-[oklch(0.6_0.15_150)] bg-[oklch(0.6_0.15_150/0.12)]",
  slides: "text-[oklch(0.68_0.15_60)] bg-[oklch(0.68_0.15_60/0.12)]",
  archive: "text-[oklch(0.66_0.14_78)] bg-[oklch(0.66_0.14_78/0.12)]",
  json: "text-[oklch(0.62_0.14_240)] bg-[oklch(0.62_0.14_240/0.12)]",
  file: "text-muted-foreground bg-muted",
}

export function FileIconBadge({
  name,
  contentType,
  size = "md",
  className,
}: {
  name: string
  contentType?: string
  size?: "sm" | "md" | "lg"
  className?: string
}) {
  const kind = fileKind(name, contentType)
  const Icon = FILE_ICONS[kind]
  const dims = size === "sm" ? "size-7 rounded-md" : size === "lg" ? "size-11 rounded-xl" : "size-9 rounded-lg"
  const iconSize = size === "sm" ? "size-3.5" : size === "lg" ? "size-5" : "size-4"
  return (
    <span className={cn("grid shrink-0 place-items-center", dims, FILE_TINTS[kind], className)}>
      <Icon className={iconSize} />
    </span>
  )
}

export function FolderIconBadge({ size = "md", className }: { size?: "sm" | "md" | "lg"; className?: string }) {
  const dims = size === "sm" ? "size-7 rounded-md" : size === "lg" ? "size-11 rounded-xl" : "size-9 rounded-lg"
  const iconSize = size === "sm" ? "size-3.5" : size === "lg" ? "size-5" : "size-4"
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center bg-[oklch(0.66_0.14_78/0.14)] text-[oklch(0.66_0.14_78)]",
        dims,
        className,
      )}
    >
      <FolderIcon className={iconSize} />
    </span>
  )
}
