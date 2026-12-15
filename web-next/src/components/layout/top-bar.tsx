import * as React from "react"
import { ChevronRightIcon, MoonIcon, SearchIcon, SunIcon, UploadIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { useTheme } from "@/components/theme-provider"
import { useUploads } from "@/context/uploads"
import { useRouter } from "@/lib/router"
import { cn } from "@/lib/utils"
import { BrandMark } from "./brand"
import { breadcrumbs } from "./nav"

export function TopBar({
  onOpenCommand,
  onOpenUploads,
}: {
  onOpenCommand: () => void
  onOpenUploads: () => void
}) {
  const { route, navigate } = useRouter()
  const { resolvedTheme, setTheme } = useTheme()
  const { activeCount } = useUploads()
  const trail = React.useMemo(() => breadcrumbs(route.path, route.segments), [route.path, route.segments])

  return (
    <header className="glass z-30 shrink-0 border-b border-border/60">
      <div className="flex h-14 items-center gap-3 px-4 sm:px-6 md:px-8">
        {/* 移动端品牌 */}
        <button
          type="button"
          onClick={() => navigate("/")}
          className="flex items-center gap-2 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:hidden"
        >
          <BrandMark size={24} />
          <span className="font-heading text-[15px] font-semibold tracking-tight">Vaultine</span>
        </button>

        {/* 桌面端面包屑 */}
        <nav aria-label="面包屑" className="hidden min-w-0 items-center gap-1 md:flex">
          {trail.map((crumb, i) => {
            const last = i === trail.length - 1
            return (
              <React.Fragment key={crumb.to}>
                {i > 0 ? <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/50" /> : null}
                <button
                  type="button"
                  onClick={() => navigate(crumb.to)}
                  disabled={last}
                  className={cn(
                    "max-w-[220px] truncate rounded-md px-1.5 py-1 text-[13px] outline-none transition-colors",
                    last
                      ? "font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
                  )}
                >
                  {crumb.label}
                </button>
              </React.Fragment>
            )
          })}
        </nav>

        <div className="ml-auto flex items-center gap-1.5">
          {activeCount > 0 ? (
            <Button variant="ghost" size="sm" onClick={onOpenUploads} className="gap-1.5">
              <UploadIcon className="size-3.5 animate-pulse text-brand" />
              <span className="text-xs">{activeCount} 个上传中</span>
            </Button>
          ) : null}

          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onOpenCommand}
            aria-label="打开命令面板"
            className="md:hidden"
          >
            <SearchIcon className="size-4" />
          </Button>

          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            aria-label="切换主题"
            className="relative"
          >
            <SunIcon className="size-4 scale-100 rotate-0 transition-transform duration-500 dark:scale-0 dark:-rotate-90" />
            <MoonIcon className="absolute size-4 scale-0 rotate-90 transition-transform duration-500 dark:scale-100 dark:rotate-0" />
          </Button>

          <button
            type="button"
            onClick={onOpenCommand}
            className="hidden items-center gap-2 rounded-[10px] border border-border/70 bg-card/70 px-2.5 py-1.5 text-xs text-muted-foreground outline-none transition-colors hover:border-border hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 md:flex"
          >
            <SearchIcon className="size-3.5" />
            <span>搜索或跳转</span>
            <Kbd className="h-4 px-1 text-[10px]">⌘K</Kbd>
          </button>
        </div>
      </div>
    </header>
  )
}
