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
  /** 额外判定：命中时视为激活 */
  match?: (segments: string[]) => boolean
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

/** 移动端底部导航的前四项 + 「更多」。 */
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

/** 由路径推导面包屑。 */
export function breadcrumbs(path: string, segments: string[]): { label: string; to: string }[] {
  if (path === "/" || segments.length === 0) return [{ label: "概览", to: "/" }]
  const trail: { label: string; to: string }[] = [{ label: "概览", to: "/" }]
  let acc = ""
  const labels: Record<string, string> = {
    buckets: "存储桶",
    search: "搜索",
    recycle: "回收站",
    shares: "分享链接",
    keys: "访问密钥",
    users: "用户",
    audit: "审计日志",
    system: "系统",
    docs: "接口文档",
    account: "账户",
  }
  segments.forEach((seg, i) => {
    acc += `/${encodeURIComponent(seg)}`
    trail.push({ label: labels[seg] ?? seg, to: acc })
    if (i === 0 && seg === "buckets" && segments[1]) {
      // 桶名直接展示
    }
  })
  return trail
}
