import type * as React from "react"
import { cn } from "@/lib/utils"

/** hash 路由链接：保留原生锚点行为（新标签页打开、复制链接等）。 */
export function Link({
  to,
  children,
  className,
  ...props
}: React.ComponentProps<"a"> & { to: string }) {
  const href = to.startsWith("#") ? to : `#${to.startsWith("/") ? to : `/${to}`}`
  return (
    <a href={href} className={cn(className)} {...props}>
      {children}
    </a>
  )
}
