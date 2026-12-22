import { motion } from "motion/react"
import { Ellipsis, LogOutIcon, MonitorIcon, MoonIcon, SunIcon, UserCircleIcon } from "lucide-react"
import { useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { cn } from "@/lib/utils"
import { Drawer, DrawerClose, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Separator } from "@/components/ui/separator"
import { SlidingPill } from "@/components/motion"
import { useThemeMode } from "@/lib/theme"
import { useAuth } from "@/lib/auth"
import { BOTTOM_NAV, isActive, visibleGroups } from "./nav"

export function MobileNav() {
  const location = useLocation()
  const navigate = useNavigate()
  const [moreOpen, setMoreOpen] = useState(false)

  return (
    <>
      <nav className="mobile-safe relative z-30 flex shrink-0 items-stretch gap-0.5 border-t border-[var(--line)] bg-[color-mix(in_srgb,var(--surface)_92%,transparent)] px-1.5 pt-1 backdrop-blur-xl md:hidden">
        {BOTTOM_NAV.map((item) => {
          const active = isActive(item, location.pathname)
          const Icon = item.icon
          return (
            <button
              key={item.to}
              onClick={() => navigate(item.to)}
              className={cn(
                "relative flex flex-1 flex-col items-center gap-0.5 rounded-xl px-1 py-1 text-[10px] font-medium transition-colors",
                active
                  ? "text-[var(--brand-strong)] dark:text-[var(--brand)]"
                  : "text-[var(--ink-3)] active:text-[var(--ink)]",
              )}
              type="button"
            >
              <span className="relative flex h-6 w-11 items-center justify-center">
                {active ? (
                  <SlidingPill layoutId="admin-mobile-nav-pill" className="absolute inset-0 rounded-full bg-[var(--brand-soft)]" />
                ) : null}
                <Icon className="relative z-10 h-[18px] w-[18px]" strokeWidth={active ? 2.2 : 1.8} />
              </span>
              {item.title}
            </button>
          )
        })}
        <button
          onClick={() => setMoreOpen(true)}
          className="relative flex flex-1 flex-col items-center gap-0.5 rounded-xl px-1 py-1 text-[10px] font-medium text-[var(--ink-3)]"
          type="button"
        >
          <span className="relative flex h-6 w-11 items-center justify-center">
            <Ellipsis className="relative z-10 h-[18px] w-[18px]" strokeWidth={1.8} />
          </span>
          更多
        </button>
      </nav>

      <MoreDrawer open={moreOpen} onOpenChange={setMoreOpen} />
    </>
  )
}

function MoreDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, isAdmin, logout } = useAuth()
  const { theme, setTheme } = useThemeMode()
  const groups = useMemo(() => visibleGroups(isAdmin), [isAdmin])

  const go = (to: string) => {
    onOpenChange(false)
    window.setTimeout(() => navigate(to), 160)
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} swipeDirection="down" showSwipeHandle>
      <DrawerContent className="max-h-[86dvh] rounded-t-3xl border-t border-[var(--line)] bg-[var(--card)] p-0">
        <DrawerHeader className="px-4 pt-2.5 pb-1.5">
          <DrawerTitle className="font-display text-[15px] font-semibold tracking-[-0.015em]">导航</DrawerTitle>
        </DrawerHeader>
        <div className="flex-1 overflow-y-auto px-4 pb-2">
          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <div key={group.label} className="flex flex-col gap-1">
                <p className="px-1 text-[10px] font-medium tracking-[0.14em] text-[var(--ink-3)] uppercase">{group.label}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {group.items.map((item, i) => {
                    const active = isActive(item, location.pathname)
                    const Icon = item.icon
                    return (
                      <motion.button
                        key={item.to}
                        type="button"
                        onClick={() => go(item.to)}
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: i * 0.025, duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
                        className={cn(
                          "flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-[12px] outline-none transition-colors",
                          active
                            ? "border-[var(--brand)]/30 bg-[var(--brand-soft)] text-[var(--ink)]"
                            : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-2)]",
                        )}
                      >
                        <Icon className={cn("size-4 shrink-0", active ? "text-[var(--brand)]" : "")} />
                        <span className="truncate">{item.title}</span>
                      </motion.button>
                    )
                  })}
                </div>
              </div>
            ))}

            <Separator />

            <div className="flex flex-col gap-2">
              <p className="px-1 text-[10px] font-medium tracking-[0.14em] text-[var(--ink-3)] uppercase">外观</p>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { key: "light", label: "浅色", icon: SunIcon },
                    { key: "dark", label: "深色", icon: MoonIcon },
                    { key: "system", label: "系统", icon: MonitorIcon },
                  ] as const
                ).map(({ key, label, icon: Icon }) => {
                  const active = key === "light" ? theme === "light" : key === "dark" ? theme === "dark" : false
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTheme(key === "dark" ? "dark" : "light")}
                      className={cn(
                        "flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11.5px] outline-none transition-colors",
                        active
                          ? "border-[var(--brand)]/30 bg-[var(--brand-soft)] text-[var(--ink)]"
                          : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-3)]",
                      )}
                    >
                      <Icon className={cn("size-4", active ? "text-[var(--brand)]" : "")} />
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        </div>

        <DrawerFooter className="border-t border-[var(--line)] px-4 pt-2.5 pb-4">
          <div className="flex items-center gap-3">
            <span className="grid size-8 place-items-center rounded-full bg-[var(--brand-soft)] text-[11px] font-semibold text-[var(--brand-strong)]">
              {user?.username?.slice(0, 1).toUpperCase() ?? "A"}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] font-medium text-[var(--ink)]">{user?.username}</p>
              <p className="truncate text-[10.5px] text-[var(--ink-3)]">{isAdmin ? "管理员" : "普通用户"}</p>
            </div>
            <button
              type="button"
              onClick={() => go("/account")}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[11.5px] font-medium text-[var(--ink-2)]"
            >
              <UserCircleIcon className="size-3.5" />
              账户
            </button>
            <DrawerClose
              render={
                <button
                  type="button"
                  aria-label="退出登录"
                  className="grid size-8 place-items-center rounded-lg text-[var(--ink-3)] transition-colors hover:bg-[var(--surface-3)]"
                  onClick={() => {
                    onOpenChange(false)
                    void logout()
                    navigate("/login")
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
