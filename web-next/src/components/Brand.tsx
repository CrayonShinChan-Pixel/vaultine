import * as React from "react"
import { cn } from "@/lib/utils"

/** 品牌标识：绿色渐变方块 + V 形存储标记。 */
export function BrandMark({ className, size = 26 }: { className?: string; size?: number }) {
  const gradientId = `vt-brand-${React.useId().replace(/:/g, "")}`
  return (
    <span
      className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-[10px]", className)}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg viewBox="0 0 32 32" className="size-full">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#3ad59c" />
            <stop offset="55%" stopColor="#0d8a68" />
            <stop offset="100%" stopColor="#0a5544" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="9" fill={`url(#${gradientId})`} />
        <path
          d="M9.5 10.5 16 22l6.5-11.5"
          fill="none"
          stroke="white"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="16" cy="10.2" r="1.7" fill="white" fillOpacity="0.9" />
      </svg>
    </span>
  )
}

export function Brand({ compact = false, inverse = false }: { compact?: boolean; inverse?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark size={compact ? 26 : 30} />
      <span
        className={cn(
          "font-display font-semibold tracking-[-0.025em]",
          inverse ? "text-[#f3f1ea]" : "text-[var(--ink)]",
          compact ? "text-[16px]" : "text-[18px]",
        )}
      >
        Vaultine
      </span>
    </div>
  )
}
