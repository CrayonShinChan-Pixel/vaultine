import * as React from "react"
import { LogOutIcon, MoonIcon, MonitorIcon, MoreHorizontalIcon, SunIcon, UserCircleIcon } from "lucide-react"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerClose, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Separator } from "@/components/ui/separator"
import { SlidingPill, motion } from "@/components/motion"
import { useTheme } from "@/components/theme-provider"
import { useAuth } from "@/context/auth"
import { useRouter } from "@/lib/router"
import { cn } from "@/lib/utils"
import { BOTTOM_NAV, isActive, visibleGroups } from "./nav"

/** 移动端底部导航栏：主入口 + 「更多」抽屉。 */
export function BottomNav() {
  const { route, navigate } = useRouter()
  const [moreOpen, setMoreOpen] = React.useState(false)

  return (
    <>
      <nav
        aria-label="主导航"
        className="fixed inset-x-0 bottom-0 z-40 px-3 md:hidden"
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 12px)" }}
      >
        <div className="glass mx-auto grid h-14 max-w-md grid-cols-5 rounded-2xl border border-border/70 px-1.5 shadow-float">
          {BOTTOM_NAV.map((item) => {
              const active = isActive(item, route.path)
              const Icon = item.icon
              return (
                <button
                  key={item.to}
                  type="button"
                  onClick={() => navigate(item.to)}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "group relative flex flex-col items-center justify-center gap-0.5 rounded-xl outline-none",
                    "focus-visible:ring-3 focus-visible:ring-ring/50",
                  )}
                >
                  <span className="relative grid h-7 w-12 place-items-center">
                    {active ? (
                      <SlidingPill
                        layoutId="bottom-nav-active"
                        className="absolute inset-0 rounded-full bg-brand-soft"
                      />
                    ) : null}
                    <motion.span
                      animate={{ scale: active ? 1.05 : 1, y: active ? -1 : 0 }}
                      transition={{ type: "spring", stiffness: 520, damping: 34 }}
                      className={cn(
                        "relative transition-colors",
                        active ? "text-brand" : "text-muted-foreground group-hover:text-foreground",
                      )}
                    >
                      <Icon className="size-[18px]" />
                    </motion.span>
                  </span>
                  <span
                    className={cn(
                      "text-[10.5px] leading-none transition-colors",
                      active ? "font-medium text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {item.title}
                  </span>
                </button>
              )
            })}

            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-expanded={moreOpen}
              className="group relative flex flex-col items-center justify-center gap-0.5 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <span className="relative grid h-7 w-12 place-items-center">
                <span className="text-muted-foreground transition-colors group-hover:text-foreground">
                  <MoreHorizontalIcon className="size-[18px]" />
                </span>
              </span>
              <span className="text-[10.5px] leading-none text-muted-foreground">更多</span>
            </button>
        </div>
      </nav>

      <MoreDrawer open={moreOpen} onOpenChange={setMoreOpen} />
    </>
  )
}

function MoreDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { route, navigate } = useRouter()
  const { user, isAdmin, logout } = useAuth()
  const { theme, setTheme } = useTheme()
  const groups = React.useMemo(() => visibleGroups(isAdmin), [isAdmin])

  const go = (to: string) => {
    onOpenChange(false)
    // 等待抽屉收起动画结束再跳转，避免闪烁
    window.setTimeout(() => navigate(to), 180)
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} swipeDirection="down">
      <DrawerContent className="max-h-[86dvh]">
        <DrawerHeader className="pb-2">
          <DrawerTitle>导航</DrawerTitle>
        </DrawerHeader>

        <div className="flex-1 overflow-y-auto px-4 pb-2">
          <div className="flex flex-col gap-4">
            {groups.map((group) => (
              <div key={group.label} className="flex flex-col gap-1">
                <p className="px-1 text-[11px] font-medium tracking-wide text-muted-foreground/80">{group.label}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {group.items.map((item, i) => {
                    const active = isActive(item, route.path)
                    const Icon = item.icon
                    return (
                      <motion.button
                        key={item.to}
                        type="button"
                        onClick={() => go(item.to)}
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: i * 0.03, duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                        className={cn(
                          "flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-sm outline-none transition-colors",
                          active
                            ? "border-brand/30 bg-brand-soft text-foreground"
                            : "border-border/70 bg-card text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Icon className={cn("size-4 shrink-0", active ? "text-brand" : "")} />
                        <span className="truncate">{item.title}</span>
                      </motion.button>
                    )
                  })}
                </div>
              </div>
            ))}

            <Separator />

            <div className="flex flex-col gap-2">
              <p className="px-1 text-[11px] font-medium tracking-wide text-muted-foreground/80">外观</p>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { key: "light", label: "浅色", icon: SunIcon },
                    { key: "dark", label: "深色", icon: MoonIcon },
                    { key: "system", label: "系统", icon: MonitorIcon },
                  ] as const
                ).map(({ key, label, icon: Icon }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTheme(key)}
                    className={cn(
                      "flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-sm outline-none transition-colors",
                      theme === key
                        ? "border-brand/30 bg-brand-soft text-foreground"
                        : "border-border/70 bg-card text-muted-foreground",
                    )}
                  >
                    <Icon className={cn("size-4", theme === key ? "text-brand" : "")} />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <DrawerFooter className="border-t border-border/70 pt-3">
          <div className="flex items-center gap-3">
            <Avatar size="sm">
              <AvatarFallback className="bg-brand-soft text-[11px] font-medium text-brand">
                {user?.username?.slice(0, 2).toUpperCase() ?? "??"}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{user?.username}</p>
              <p className="truncate text-[11px] text-muted-foreground">{isAdmin ? "管理员" : "普通用户"}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => go("/account")}>
              <UserCircleIcon className="size-3.5" />
              账户
            </Button>
            <DrawerClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="退出登录"
                  onClick={() => {
                    onOpenChange(false)
                    void logout()
                  }}
                />
              }
            >
              <LogOutIcon className="size-4" />
            </DrawerClose>
          </div>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
