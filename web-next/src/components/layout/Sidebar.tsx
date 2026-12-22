import { motion } from "motion/react"
import { Cpu, LogOutIcon, MonitorIcon, MoonIcon, SunIcon } from "lucide-react"
import { useLocation, useNavigate } from "react-router-dom"
import { cn } from "@/lib/utils"
import { useAuth } from "@/lib/auth"
import { useThemeMode } from "@/lib/theme"
import { AnimatedNumber, StatusDot } from "@/components/visuals"
import { BrandMark } from "@/components/Brand"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { isActive, visibleGroups } from "./nav"

export function Sidebar({
  summary,
}: {
  summary?: { buckets: number; objects: number; total_bytes: number; keys: number } | null
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, isAdmin, logout } = useAuth()
  const { theme, setTheme } = useThemeMode()
  const groups = visibleGroups(isAdmin)

  return (
    <aside className="relative z-20 hidden h-full w-[220px] shrink-0 flex-col overflow-hidden bg-[var(--sidebar)] text-[var(--sidebar-ink)] md:flex">
      <div className="pointer-events-none absolute -top-24 -left-24 h-64 w-64 rounded-full bg-emerald-400/10 blur-3xl" />
      <div className="pointer-events-none absolute -right-16 -bottom-32 h-64 w-64 rounded-full bg-sky-400/[0.07] blur-3xl" />
      <div className="pointer-events-none absolute inset-y-0 right-0 w-px bg-[var(--sidebar-line)]" />

      <div className="relative flex items-center gap-2.5 px-4 pt-4 pb-3">
        <button
          type="button"
          onClick={() => navigate("/")}
          className="flex min-w-0 items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]"
        >
          <div className="relative">
            <BrandMark size={32} />
            <span className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--sidebar)] bg-emerald-400" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-display text-[16px] leading-none font-semibold tracking-[-0.02em]">Vaultine</div>
            <div className="mt-1.5 text-[8.5px] font-medium tracking-[0.2em] text-[var(--sidebar-muted)] uppercase">
              Object Storage
            </div>
          </div>
        </button>
      </div>

      <nav className="relative mt-4 flex-1 overflow-y-auto px-3 pb-2">
        {groups.map((group, gi) => (
          <div key={group.label} className={cn(gi > 0 && "mt-4")}>
            <div className="px-2 pb-1.5 text-[9.5px] font-medium tracking-[0.16em] text-[var(--sidebar-faint)] uppercase">
              {group.label}
            </div>
            <div className="flex flex-col gap-0.5">
              {group.items.map((item) => {
                const active = isActive(item, location.pathname)
                const Icon = item.icon
                return (
                  <button
                    key={item.to}
                    onClick={() => navigate(item.to)}
                    className={cn(
                      "group relative flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] font-medium transition-colors duration-200",
                      active
                        ? "text-[var(--sidebar-active-ink)]"
                        : "text-[var(--sidebar-muted)] hover:text-[var(--sidebar-ink)]",
                    )}
                    type="button"
                  >
                    {active ? (
                      <motion.span
                        layoutId="admin-nav-active-pill"
                        className="absolute inset-0 rounded-lg bg-[var(--sidebar-active-bg)] shadow-[var(--shadow-soft)]"
                        transition={{ type: "spring", stiffness: 520, damping: 42, mass: 0.7 }}
                      />
                    ) : null}
                    {!active ? (
                      <span className="absolute inset-0 rounded-lg opacity-0 transition-opacity duration-200 group-hover:bg-[var(--sidebar-hover)] group-hover:opacity-100" />
                    ) : null}
                    <Icon
                      className={cn(
                        "relative z-10 h-4 w-4 transition-colors",
                        active
                          ? "text-[var(--sidebar-active-icon)]"
                          : "text-[var(--sidebar-icon)] group-hover:text-[var(--sidebar-ink)]",
                      )}
                      strokeWidth={active ? 2.1 : 1.8}
                    />
                    <span className="relative z-10 flex-1">{item.title}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="px-3">
        <div className="relative overflow-hidden rounded-xl border border-[var(--sidebar-card-border)] bg-[var(--sidebar-card-bg)] p-3">
          <div className="pointer-events-none absolute -top-10 -right-8 h-24 w-24 rounded-full bg-emerald-400/[0.12] blur-2xl" />
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[9.5px] font-medium tracking-[0.14em] text-[var(--sidebar-muted)] uppercase">
              <Cpu className="h-3 w-3" />
              存储状态
            </div>
            <StatusDot tone="brand" pulse size={6} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="font-num text-[12px] font-medium text-[var(--sidebar-ink)]">
              <AnimatedNumber value={summary?.buckets ?? 0} />
            </span>
            <span className="text-[10px] text-[var(--sidebar-muted)]">个存储桶</span>
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-2.5">
            <MiniStat label="对象" value={summary?.objects ?? 0} tone="var(--brand)" />
            <MiniStat label="访问密钥" value={summary?.keys ?? 0} tone="var(--sky)" />
          </div>
        </div>
      </div>

      <div className="mt-2.5 flex items-center gap-2 border-t border-[var(--sidebar-line)] px-3.5 py-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#3ad59c] via-[#2ca885] to-[#1c6f65] text-[11px] font-semibold text-[#07130f]">
          {(user?.username || "A").slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11.5px] font-medium text-[var(--sidebar-ink)]">{user?.username || "管理员"}</div>
          <div className="mt-0.5 truncate text-[10px] text-[var(--sidebar-muted)]">
            {isAdmin ? "管理员账号" : "普通用户"}
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--sidebar-muted)] transition-colors outline-none hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-ink)] focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]"
                aria-label="账户菜单"
              />
            }
          >
            <span className="text-[10px] font-semibold tracking-tight">•••</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" sideOffset={8} className="min-w-[170px] rounded-xl">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-[10px] text-[var(--ink-3)]">外观</DropdownMenuLabel>
              <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => setTheme("light")}>
                <SunIcon className="size-3.5" />
                浅色
                {theme === "light" ? <span className="ml-auto size-1.5 rounded-full bg-[var(--brand)]" /> : null}
              </DropdownMenuItem>
              <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => setTheme("dark")}>
                <MoonIcon className="size-3.5" />
                深色
                {theme === "dark" ? <span className="ml-auto size-1.5 rounded-full bg-[var(--brand)]" /> : null}
              </DropdownMenuItem>
              <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={() => navigate("/account")}>
                <MonitorIcon className="size-3.5" />
                账户设置
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              className="gap-2 rounded-lg text-[12px]"
              onClick={() => {
                void logout().finally(() => navigate("/login"))
              }}
            >
              <LogOutIcon className="size-3.5" />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </aside>
  )
}

function MiniStat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-[9px] font-medium tracking-[0.08em] text-[var(--sidebar-muted)]">{label}</span>
        <span className="font-num text-[11px] font-medium text-[var(--sidebar-ink)]">
          <AnimatedNumber value={value} />
        </span>
      </div>
      <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-[var(--sidebar-track)]">
        <motion.div
          className="h-full w-full rounded-full opacity-80"
          style={{ background: tone }}
          initial={{ scaleX: 0, transformOrigin: "left" }}
          animate={{ scaleX: 1 }}
          transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
        />
      </div>
    </div>
  )
}
