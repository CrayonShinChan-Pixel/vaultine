import type { LucideIcon } from "lucide-react"
import {
  BookOpenIcon,
  BoxesIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  Link2Icon,
  ScrollTextIcon,
  SearchIcon,
  ServerIcon,
  Trash2Icon,
  UserCircleIcon,
  UsersIcon,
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
    items: [
      { title: "审计日志", to: "/audit", icon: ScrollTextIcon, admin: true },
      { title: "系统", to: "/system", icon: ServerIcon, admin: true },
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
  if (pathname === "/system") return { title: "系统", eyebrow: "服务健康状态、运行参数与维护工具" }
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
