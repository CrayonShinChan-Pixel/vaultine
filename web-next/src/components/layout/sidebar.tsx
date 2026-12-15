import * as React from "react"
import { CommandIcon, LogOutIcon, MoonIcon, MonitorIcon, SunIcon, UserCircleIcon } from "lucide-react"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Kbd } from "@/components/ui/kbd"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { SlidingPill } from "@/components/motion"
import { useTheme } from "@/components/theme-provider"
import { useAuth } from "@/context/auth"
import { useRouter } from "@/lib/router"
import { cn } from "@/lib/utils"
import { isActive, visibleGroups } from "./nav"
import { BrandMark } from "./brand"

export function Sidebar({ className, onOpenCommand }: { className?: string; onOpenCommand: () => void }) {
  const { route, navigate } = useRouter()
  const { user, isAdmin, logout } = useAuth()
  const { theme, setTheme } = useTheme()
  const groups = React.useMemo(() => visibleGroups(isAdmin), [isAdmin])

  return (
    <aside
      className={cn(
        "relative z-20 hidden h-svh w-[248px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex",
        className,
      )}
    >
      {/* 品牌 */}
      <div className="flex h-14 shrink-0 items-center gap-2.5 px-5">
        <button
          type="button"
          onClick={() => navigate("/")}
          className="group flex items-center gap-2.5 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <BrandMark size={28} />
          <span className="font-heading text-[16px] font-semibold tracking-tight">Vaultine</span>
        </button>
        <span className="ml-auto rounded-full border border-border/70 px-2 py-0.5 text-[10px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
          Console
        </span>
      </div>

      {/* 命令面板入口 */}
      <div className="shrink-0 px-4 pb-3">
        <Button
          variant="outline"
          onClick={onOpenCommand}
          className="h-9 w-full justify-start gap-2 rounded-[10px] border-sidebar-border bg-card/70 px-2.5 text-muted-foreground shadow-none hover:bg-card hover:text-foreground"
        >
          <CommandIcon className="size-3.5" />
          <span className="flex-1 text-left text-[13px] font-normal">搜索或跳转…</span>
          <Kbd className="h-5 px-1.5 text-[10px]">⌘K</Kbd>
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1 px-3">
        <nav className="flex flex-col gap-4 py-1.5">
          {groups.map((group) => (
            <div key={group.label} className="flex flex-col gap-0.5">
              <p className="px-2.5 pb-1 text-[11px] font-medium tracking-[0.12em] text-muted-foreground/70 uppercase">
                {group.label}
              </p>
              {group.items.map((item) => {
                const active = isActive(item, route.path)
                const Icon = item.icon
                return (
                  <button
                    key={item.to}
                    type="button"
                    onClick={() => navigate(item.to)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group relative flex h-8 w-full items-center gap-2.5 rounded-[10px] px-2.5 text-[13.5px] outline-none transition-colors",
                      "focus-visible:ring-3 focus-visible:ring-ring/50",
                      active ? "text-sidebar-foreground" : "text-muted-foreground hover:text-sidebar-foreground",
                    )}
                  >
                    {active ? (
                      <SlidingPill
                        layoutId="sidebar-active"
                        className="absolute inset-0 rounded-[10px] bg-card shadow-[0_1px_2px_oklch(0.2_0.01_275/0.06)] ring-1 ring-border/60"
                      />
                    ) : (
                      <span className="absolute inset-0 rounded-[10px] bg-sidebar-accent/0 transition-colors group-hover:bg-sidebar-accent/70" />
                    )}
                    <Icon
                      className={cn(
                        "relative size-4 shrink-0 transition-transform duration-300 group-hover:scale-105",
                        active ? "text-brand" : "text-muted-foreground group-hover:text-sidebar-foreground",
                      )}
                    />
                    <span className="relative truncate">{item.title}</span>
                    {active ? <span className="relative ml-auto size-1.5 rounded-full bg-brand" /> : null}
                  </button>
                )
              })}
            </div>
          ))}
        </nav>
      </ScrollArea>

      <Separator className="bg-sidebar-border" />

      {/* 用户 */}
      <div className="shrink-0 p-2.5">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            }
          >
            <Avatar size="sm">
              <AvatarFallback className="bg-brand-soft text-[11px] font-medium text-brand">
                {user?.username?.slice(0, 2).toUpperCase() ?? "??"}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{user?.username ?? "未登录"}</p>
              <p className="truncate text-[11px] text-muted-foreground">{isAdmin ? "管理员" : "普通用户"}</p>
            </div>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" sideOffset={8} className="w-52">
            <DropdownMenuLabel className="font-normal text-muted-foreground">外观</DropdownMenuLabel>
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => setTheme("light")}>
                <SunIcon />
                浅色
                {theme === "light" ? <span className="ml-auto size-1.5 rounded-full bg-brand" /> : null}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme("dark")}>
                <MoonIcon />
                深色
                {theme === "dark" ? <span className="ml-auto size-1.5 rounded-full bg-brand" /> : null}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme("system")}>
                <MonitorIcon />
                跟随系统
                {theme === "system" ? <span className="ml-auto size-1.5 rounded-full bg-brand" /> : null}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => navigate("/account")}>
              <UserCircleIcon />
              账户设置
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => void logout()}>
              <LogOutIcon />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </aside>
  )
}
