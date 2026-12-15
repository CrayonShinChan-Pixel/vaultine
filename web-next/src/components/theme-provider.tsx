/**
 * 主题：基于 next-themes（sonner 依赖其 useTheme）。
 */
import { ThemeProvider as NextThemeProvider, useTheme } from "next-themes"
import type * as React from "react"

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemeProvider attribute="class" defaultTheme="system" enableSystem>
      {children}
    </NextThemeProvider>
  )
}

export { useTheme }
