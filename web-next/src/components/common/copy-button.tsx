import * as React from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { copyToClipboard } from "@/lib/format"
import { cn } from "@/lib/utils"

/** 一键复制，带成功态动效。 */
export function CopyButton({
  value,
  label = "复制",
  className,
  size = "icon-sm",
  variant = "ghost",
  onCopied,
}: {
  value: string
  label?: string
  className?: string
  size?: "icon-xs" | "icon-sm" | "sm"
  variant?: "ghost" | "outline" | "secondary"
  onCopied?: () => void
}) {
  const [copied, setCopied] = React.useState(false)

  const handle = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      await copyToClipboard(value)
      setCopied(true)
      onCopied?.()
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      toast.error("复制失败")
    }
  }

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      onClick={handle}
      className={cn("relative", className)}
      aria-label={label}
      title={label}
    >
      <span className={cn("transition-all duration-200", copied ? "scale-0 opacity-0" : "scale-100 opacity-100")}>
        <CopyIcon className="size-3.5" />
      </span>
      <span
        className={cn(
          "absolute inset-0 grid place-items-center transition-all duration-200",
          copied ? "scale-100 opacity-100" : "scale-0 opacity-0",
        )}
      >
        <CheckIcon className="size-3.5 text-success" />
      </span>
      {size === "sm" ? <span>{copied ? "已复制" : label}</span> : null}
    </Button>
  )
}
