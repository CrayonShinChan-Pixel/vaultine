import * as React from "react"
import QRCode from "qrcode"
import { cn } from "@/lib/utils"

/** 将文本渲染为二维码（本地生成，不依赖外部服务）。 */
export function QrCode({
  value,
  size = 180,
  className,
}: {
  value: string
  size?: number
  className?: string
}) {
  const [src, setSrc] = React.useState<string | null>(null)

  React.useEffect(() => {
    let alive = true
    setSrc(null)
    QRCode.toDataURL(value, {
      width: size * 2,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#111827", light: "#ffffff" },
    })
      .then((url) => {
        if (alive) setSrc(url)
      })
      .catch(() => {
        if (alive) setSrc(null)
      })
    return () => {
      alive = false
    }
  }, [value, size])

  if (!src) {
    return (
      <div
        className={cn("animate-pulse rounded-lg bg-[var(--surface-3)]", className)}
        style={{ width: size, height: size }}
        aria-hidden="true"
      />
    )
  }
  return (
    <img
      src={src}
      width={size}
      height={size}
      alt="二维码"
      className={cn("rounded-lg bg-white", className)}
      style={{ width: size, height: size }}
    />
  )
}
