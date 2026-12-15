import * as React from "react"
import { cn } from "@/lib/utils"

/** 品牌标识：圆角方块 + 渐变描边的「V」形存储标记。 */
export function BrandMark({ className, size = 26 }: { className?: string; size?: number }) {
  // 每个实例使用独立的渐变 id，避免多个 BrandMark 同时挂载时互相覆盖。
  const gradientId = `vt-brand-${React.useId().replace(/:/g, "")}`
  return (
    <span
      className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-lg", className)}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg viewBox="0 0 32 32" className="size-full">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="oklch(0.62 0.19 282)" />
            <stop offset="100%" stopColor="oklch(0.5 0.17 262)" />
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
