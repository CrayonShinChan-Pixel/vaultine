import type { LucideIcon } from "lucide-react"
import {
  ActivityIcon,
  ArrowRightIcon,
  BellIcon,
  BookOpenIcon,
  BoxesIcon,
  ChartLineIcon,
  ClockIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  Link2Icon,
  ScrollTextIcon,
  SearchIcon,
  ServerIcon,
  Trash2Icon,
  UserCircleIcon,
  UsersIcon,
  WorkflowIcon,
} from "lucide-react"

export interface NavItem {
  title: string
  to: string
  icon: LucideIcon
  admin?: boolean
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "存储",
    items: [
      { title: "概览", to: "/", icon: LayoutDashboardIcon },
      { title: "存储桶", to: "/buckets", icon: BoxesIcon },
      { title: "搜索", to: "/search", icon: SearchIcon },
      { title: "回收站", to: "/recycle", icon: Trash2Icon },
      { title: "分享链接", to: "/shares", icon: Link2Icon },
    ],
  },
  {
    label: "访问控制",
    items: [
      { title: "访问密钥", to: "/keys", icon: KeyRoundIcon },
      { title: "用户", to: "/users", icon: UsersIcon, admin: true },
    ],
  },
  {
    label: "运维",
    items: [{ title: "审计日志", to: "/audit", icon: ScrollTextIcon, admin: true }],
  },
  {
    label: "系统",
    items: [
      { title: "健康", to: "/system/health", icon: ActivityIcon, admin: true },
      { title: "监控", to: "/system/monitor", icon: ChartLineIcon, admin: true },
      { title: "设置", to: "/system/settings", icon: ServerIcon, admin: true },
      { title: "维护", to: "/system/maintenance", icon: WorkflowIcon, admin: true },
      { title: "加密", to: "/system/encryption", icon: KeyRoundIcon, admin: true },
      { title: "迁移", to: "/system/migrate", icon: ArrowRightIcon, admin: true },
      { title: "任务", to: "/system/jobs", icon: ClockIcon, admin: true },
      { title: "日志", to: "/system/logs", icon: BellIcon, admin: true },
    ],
  },
  {
    label: "其他",
    items: [
      { title: "接口文档", to: "/docs", icon: BookOpenIcon },
      { title: "账户", to: "/account", icon: UserCircleIcon },
    ],
  },
]

export const BOTTOM_NAV: NavItem[] = [
  { title: "概览", to: "/", icon: LayoutDashboardIcon },
  { title: "存储桶", to: "/buckets", icon: BoxesIcon },
  { title: "搜索", to: "/search", icon: SearchIcon },
  { title: "分享", to: "/shares", icon: Link2Icon },
]

export function isActive(item: NavItem, path: string): boolean {
  if (item.to === "/") return path === "/"
  return path === item.to || path.startsWith(`${item.to}/`)
}

export function visibleGroups(isAdmin: boolean): NavGroup[] {
  return NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.admin || isAdmin) })).filter(
    (g) => g.items.length > 0,
  )
}

export function flatNav(isAdmin: boolean): NavItem[] {
  return visibleGroups(isAdmin).flatMap((g) => g.items)
}

export function pageMeta(pathname: string): { title: string; eyebrow: string } {
  if (pathname === "/") return { title: "概览", eyebrow: "存储用量、访问趋势与最近动态一览" }
  if (pathname === "/buckets") return { title: "存储桶", eyebrow: "对象存储桶与容量管理" }
  if (pathname === "/search") return { title: "搜索", eyebrow: "按名称、类型与存储桶检索对象" }
  if (pathname === "/recycle") return { title: "回收站", eyebrow: "已删除但尚未彻底清除的对象" }
  if (pathname === "/shares") return { title: "分享链接", eyebrow: "预签名分享链接与有效期管理" }
  if (pathname === "/keys") return { title: "访问密钥", eyebrow: "S3 客户端凭据与权限治理" }
  if (pathname === "/users") return { title: "用户", eyebrow: "控制台账号与 IAM 策略" }
  if (pathname === "/audit") return { title: "审计日志", eyebrow: "登录、对象操作与管理变更" }
  if (pathname === "/system/health") return { title: "健康", eyebrow: "系统 · 服务健康与依赖状态" }
  if (pathname === "/system/monitor") return { title: "监控", eyebrow: "系统 · 请求量、错误率与延迟趋势" }
  if (pathname === "/system/settings") return { title: "设置", eyebrow: "系统 · 存储、备份、告警与认证参数" }
  if (pathname === "/system/maintenance") return { title: "维护", eyebrow: "系统 · 服务模式、巡检、备份与配置恢复" }
  if (pathname === "/system/encryption") return { title: "加密", eyebrow: "系统 · SSE 主密钥状态与轮换" }
  if (pathname === "/system/migrate") return { title: "迁移", eyebrow: "系统 · 跨桶与外部迁移任务" }
  if (pathname === "/system/jobs") return { title: "任务", eyebrow: "系统 · 批量任务与通知重试队列" }
  if (pathname === "/system/logs") return { title: "日志", eyebrow: "系统 · 服务运行日志" }
  if (pathname === "/docs") return { title: "接口文档", eyebrow: "REST API 与 S3 兼容接口参考" }
  if (pathname === "/account") return { title: "账户", eyebrow: "账号信息、密码与两步验证" }
  if (pathname.startsWith("/buckets/")) {
    const segs = pathname.split("/").filter(Boolean)
    const bucketName = decodeURIComponent(segs[1] ?? "")
    if (segs[2] === "settings") {
      return { title: `${bucketName} · 设置`, eyebrow: "访问策略、生命周期、配额与高级配置" }
    }
    return { title: bucketName || "存储桶", eyebrow: "对象浏览、上传与批量操作" }
  }
  return { title: "控制台", eyebrow: "Vaultine 对象存储" }
}
