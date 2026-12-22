import { motion } from "motion/react"
import { useEffect } from "react"
import { Bell, LogOut, Moon, Search, Sun, Upload } from "lucide-react"
import { useLocation, useNavigate } from "react-router-dom"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useAuth } from "@/lib/auth"
import { useThemeMode } from "@/lib/theme"
import { useUploads } from "@/context/uploads"
import { pageMeta } from "./nav"
import { BrandMark } from "@/components/Brand"

export function Topbar({
  onOpenCommand,
  onOpenUploads,
}: {
  onOpenCommand: () => void
  onOpenUploads: () => void
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const { theme, toggle } = useThemeMode()
  const { activeCount } = useUploads()
  const meta = pageMeta(location.pathname)

  useEffect(() => {
    document.title = `${meta.title} · Vaultine`
  }, [meta.title])

  return (
    <header className="mobile-topbar relative z-10 flex shrink-0 items-center gap-2 border-b border-[var(--line)] bg-[color-mix(in_srgb,var(--paper)_88%,transparent)] px-3 backdrop-blur-xl md:gap-3 md:px-5">
      <button
        type="button"
        onClick={() => navigate("/")}
        className="flex shrink-0 items-center rounded-[10px] outline-none focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)] md:hidden"
      >
        <BrandMark size={28} />
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <motion.h1
            key={meta.title}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28 }}
            className="truncate font-display text-[15px] leading-5 font-semibold tracking-[-0.025em] text-[var(--ink)] md:text-[16px]"
          >
            {meta.title}
          </motion.h1>
          <span className="hidden truncate text-[11px] text-[var(--ink-3)] lg:block">{meta.eyebrow}</span>
        </div>
      </div>

      {activeCount > 0 ? (
        <button
          type="button"
          onClick={onOpenUploads}
          className="hidden h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)]/75 px-2.5 text-[11px] font-medium text-[var(--ink-2)] transition-colors hover:border-[var(--line-strong)] sm:flex"
        >
          <Upload className="size-3.5 animate-pulse text-[var(--brand)]" />
          {activeCount} 个上传中
        </button>
      ) : null}

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-label="搜索或跳转"
              className="hidden h-8 w-8 shrink-0 place-items-center rounded-lg text-[var(--ink-2)] transition-colors hover:bg-[var(--surface)] md:grid"
              type="button"
              onClick={onOpenCommand}
            />
          }
        >
          <Search className="h-[16px] w-[16px]" />
        </TooltipTrigger>
        <TooltipContent>搜索或跳转（⌘K）</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-label="切换主题"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[var(--line)] bg-[var(--surface)]/75 text-[var(--ink-2)] shadow-[0_1px_0_rgba(255,255,255,0.4)_inset] transition-all hover:border-[var(--line-strong)] active:scale-95 md:border-transparent md:bg-transparent md:shadow-none md:hover:border-[var(--line)] md:hover:bg-[var(--surface)]"
              type="button"
              onClick={toggle}
            />
          }
        >
          {theme === "light" ? <Moon className="h-[16px] w-[16px]" /> : <Sun className="h-[16px] w-[16px]" />}
        </TooltipTrigger>
        <TooltipContent>{theme === "light" ? "切换到深色模式" : "切换到浅色模式"}</TooltipContent>
      </Tooltip>

      {user?.role === "admin" ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                aria-label="审计日志"
                className="hidden h-8 w-8 shrink-0 place-items-center rounded-lg text-[var(--ink-2)] transition-colors hover:bg-[var(--surface)] md:grid"
                type="button"
                onClick={() => navigate("/audit")}
              />
            }
          >
            <Bell className="h-[16px] w-[16px]" />
          </TooltipTrigger>
          <TooltipContent>查看审计日志</TooltipContent>
        </Tooltip>
      ) : null}

      <div className="hidden h-5 w-px bg-[var(--line)] md:block" />

      <DropdownMenu>
        <DropdownMenuTrigger className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-left transition-colors outline-none hover:bg-[var(--surface)] focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]">
          <span className="grid h-6 w-6 place-items-center rounded-full bg-[var(--brand-soft)] text-[10px] font-semibold text-[var(--brand-strong)] dark:text-[var(--brand)]">
            {(user?.username || "A").slice(0, 1).toUpperCase()}
          </span>
          <span className="hidden max-w-[140px] truncate text-[12px] font-medium text-[var(--ink)] lg:inline">
            {user?.username}
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[200px] rounded-xl">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="px-2 py-1.5">
              <div className="flex flex-col">
                <span className="text-[12.5px] font-medium text-[var(--ink)]">{user?.username || "管理员"}</span>
                <span className="text-[10.5px] font-normal text-[var(--ink-3)]">
                  {user?.role === "admin" ? "管理员账号" : "普通用户"}
                </span>
              </div>
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="cursor-pointer gap-2 rounded-lg px-2 py-1.5 text-[12px]" onClick={onOpenCommand}>
            <Search className="size-3.5 text-[var(--ink-3)]" />
            搜索或跳转
          </DropdownMenuItem>
          <DropdownMenuItem
            className="cursor-pointer gap-2 rounded-lg px-2 py-1.5 text-[12px]"
            onClick={() => navigate("/account")}
          >
            <span className="grid size-3.5 place-items-center rounded-full border border-current text-[9px]">V</span>
            账户设置
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            className="cursor-pointer gap-2 rounded-lg px-2 py-1.5 text-[12px]"
            onClick={() => {
              void logout().finally(() => navigate("/login"))
            }}
          >
            <LogOut className="size-3.5" />
            退出登录
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  )
}
