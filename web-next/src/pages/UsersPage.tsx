import * as React from "react"
import {
  BoxesIcon,
  BracesIcon,
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  GaugeIcon,
  KeyRoundIcon,
  Loader2Icon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  ShieldIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UserPlusIcon,
  UserRoundIcon,
  UserXIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"

import {
  ConfirmDialog,
  CopyButton,
  EmptyState,
  ErrorState,
  FormInput,
  FormSelect,
  LoadingRows,
  Notice,
  PageHeader,
  PaginationBar,
  StatTile,
  StatusChip,
  Toolbar,
} from "@/components/design"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAsync, useClampPage, useDebounced } from "@/hooks/use-async"
import { useLastNonNull } from "@/hooks/use-last-non-null"
import { useAuth } from "@/lib/auth"
import { buckets as bucketsApi, users as usersApi, type ManagedUser, type Role } from "@/lib/api"
import { formatBytes, formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

const ROLE_OPTIONS = [
  { label: "普通用户", value: "user" },
  { label: "管理员", value: "admin" },
]

const ROLE_FILTERS = [
  { label: "全部角色", value: "all" },
  { label: "管理员", value: "admin" },
  { label: "普通用户", value: "user" },
]

const STATUS_FILTERS = [
  { label: "全部状态", value: "all" },
  { label: "正常", value: "active" },
  { label: "已停用", value: "disabled" },
]

const PAGE_SIZE = 20

type QuotaUnit = "MB" | "GB" | "TB"

const QUOTA_UNIT_OPTIONS = [
  { label: "MB", value: "MB" },
  { label: "GB", value: "GB" },
  { label: "TB", value: "TB" },
]

const QUOTA_UNIT_BYTES: Record<QuotaUnit, number> = {
  MB: 1024 ** 2,
  GB: 1024 ** 3,
  TB: 1024 ** 4,
}

const initials = (name: string) => name.slice(0, 2).toUpperCase()

const hasPolicy = (u: ManagedUser) => u.policy != null

function roleLabel(role: Role) {
  return role === "admin" ? "管理员" : "普通用户"
}

function bytesToQuotaInput(bytes: number | null): { amount: string; unit: QuotaUnit } {
  if (bytes == null) return { amount: "", unit: "GB" }
  const units: QuotaUnit[] = ["TB", "GB", "MB"]
  for (const unit of units) {
    const factor = QUOTA_UNIT_BYTES[unit]
    if (bytes >= factor && bytes % factor === 0) {
      return { amount: String(bytes / factor), unit }
    }
  }
  return { amount: String(Math.round((bytes / QUOTA_UNIT_BYTES.MB) * 100) / 100), unit: "MB" }
}

function parseQuotaInput(amount: string, unit: QuotaUnit): number | null | "invalid" {
  const trimmed = amount.trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n < 0) return "invalid"
  const bytes = Math.round(n * QUOTA_UNIT_BYTES[unit])
  if (!Number.isFinite(bytes) || bytes < 0) return "invalid"
  return bytes
}

type PolicyMode = "visual" | "json"
type PolicyEffect = "Allow" | "Deny"

interface PolicyResourceDraft {
  id: string
  bucket: string
  path: string
}

interface PolicyStatementDraft {
  id: string
  effect: PolicyEffect
  actions: string[]
  customActions: string
  resources: PolicyResourceDraft[]
}

interface PolicyDraft {
  statements: PolicyStatementDraft[]
}

const POLICY_ACTIONS = [
  { value: "s3:ListBucket", label: "列出对象" },
  { value: "s3:GetObject", label: "读取对象" },
  { value: "s3:PutObject", label: "上传对象" },
  { value: "s3:DeleteObject", label: "删除对象" },
  { value: "s3:GetObjectVersion", label: "读取历史版本" },
  { value: "s3:GetObjectTagging", label: "读取标签" },
  { value: "s3:PutObjectTagging", label: "设置标签" },
  { value: "s3:GetObjectAcl", label: "读取 ACL" },
  { value: "s3:PutObjectAcl", label: "设置 ACL" },
]

const KNOWN_POLICY_ACTIONS = new Set(POLICY_ACTIONS.map((a) => a.value))

const POLICY_JSON_EXAMPLE = JSON.stringify(
  {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3:GetObject", "s3:ListBucket"],
        Resource: ["arn:aws:s3:::my-bucket", "arn:aws:s3:::my-bucket/*"],
      },
    ],
  },
  null,
  2,
)

let policyDraftSeq = 0
const nextDraftId = () => `policy-draft-${++policyDraftSeq}`

function newResourceDraft(bucket = "", path = "*"): PolicyResourceDraft {
  return { id: nextDraftId(), bucket, path }
}

function defaultPolicyDraft(): PolicyDraft {
  const bucket = ""
  return {
    statements: [
      {
        id: nextDraftId(),
        effect: "Allow",
        actions: ["s3:GetObject", "s3:ListBucket"],
        customActions: "",
        resources: [newResourceDraft(bucket, "*")],
      },
    ],
  }
}

function parseActionList(value: unknown): string[] {
  if (typeof value === "string") {
    return value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => (typeof item === "string" ? parseActionList(item) : []))
  }
  return []
}

function resourceDraftFromString(value: string): PolicyResourceDraft {
  let raw = value.trim()
  if (raw.startsWith("arn:aws:s3:::")) raw = raw.slice("arn:aws:s3:::".length)
  const slash = raw.indexOf("/")
  if (slash === -1) return { id: nextDraftId(), bucket: raw, path: "" }
  return { id: nextDraftId(), bucket: raw.slice(0, slash), path: raw.slice(slash + 1) }
}

function resourceDraftArn(resource: PolicyResourceDraft): string {
  const bucket = resource.bucket.trim()
  if (!bucket) return ""
  const path = resource.path.trim().replace(/^\/+/, "")
  return path ? `arn:aws:s3:::${bucket}/${path}` : `arn:aws:s3:::${bucket}`
}

function normalizePolicyValue(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function policyToDraft(value: unknown): PolicyDraft | null {
  const parsed = normalizePolicyValue(value)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
  const obj = parsed as Record<string, unknown>
  if (!Array.isArray(obj.Statement) || obj.Statement.length === 0) return null
  const statements: PolicyStatementDraft[] = []
  for (const raw of obj.Statement) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
    const stmt = raw as Record<string, unknown>
    // Condition / Principal / extra fields stay in JSON mode so nothing is lost.
    if (Object.keys(stmt).some((key) => !["Effect", "Action", "Resource"].includes(key))) return null
    if (stmt.Effect !== "Allow" && stmt.Effect !== "Deny") return null
    const actionSource = stmt.Action
    if (
      typeof actionSource !== "string" &&
      (!Array.isArray(actionSource) || actionSource.some((item) => typeof item !== "string"))
    ) {
      return null
    }
    const resourceSource = stmt.Resource
    if (
      typeof resourceSource !== "string" &&
      (!Array.isArray(resourceSource) || resourceSource.some((item) => typeof item !== "string"))
    ) {
      return null
    }
    // Drafts may be incomplete (empty actions/resources) while switching modes.
    const actions = parseActionList(actionSource)
    const resourceStrings = (typeof resourceSource === "string" ? [resourceSource] : resourceSource)
      .map((item) => (item as string).trim())
      .filter(Boolean)
    statements.push({
      id: nextDraftId(),
      effect: stmt.Effect,
      actions: Array.from(new Set(actions.filter((a) => KNOWN_POLICY_ACTIONS.has(a)))),
      customActions: actions.filter((a) => !KNOWN_POLICY_ACTIONS.has(a)).join(", "),
      resources:
        resourceStrings.length > 0
          ? resourceStrings.map(resourceDraftFromString)
          : [newResourceDraft("", "*")],
    })
  }
  return { statements }
}

function statementDraftActions(statement: PolicyStatementDraft): string[] {
  const custom = statement.customActions.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
  return Array.from(new Set([...statement.actions, ...custom]))
}

function statementDraftResources(statement: PolicyStatementDraft): string[] {
  return Array.from(new Set(statement.resources.map(resourceDraftArn).filter(Boolean)))
}

function draftToPolicy(draft: PolicyDraft): Record<string, unknown> {
  return {
    Version: "2012-10-17",
    Statement: draft.statements.map((statement) => ({
      Effect: statement.effect,
      Action: statementDraftActions(statement),
      Resource: statementDraftResources(statement),
    })),
  }
}

function validatePolicyDraft(draft: PolicyDraft): string | null {
  if (draft.statements.length === 0) return "至少保留一条策略规则"
  for (let i = 0; i < draft.statements.length; i++) {
    const statement = draft.statements[i]
    if (statementDraftActions(statement).length === 0) {
      return `规则 ${i + 1} 至少选择一个操作或填写自定义操作`
    }
    if (statement.resources.some((resource) => !resource.bucket.trim())) {
      return `规则 ${i + 1} 请填写资源对应的存储桶名称`
    }
    if (statementDraftResources(statement).length === 0) {
      return `规则 ${i + 1} 至少配置一个资源`
    }
  }
  return null
}

export function UsersPage() {
  const { user: me, isAdmin } = useAuth()
  const [page, setPage] = React.useState(0)
  const [query, setQuery] = React.useState("")
  const search = useDebounced(query.trim(), 300)
  const [roleFilter, setRoleFilter] = React.useState("all")
  const [statusFilter, setStatusFilter] = React.useState("all")

  const { data, error, initialLoading, loading, reload } = useAsync(
    () =>
      usersApi.list(PAGE_SIZE, page * PAGE_SIZE, {
        search: search || undefined,
        role: roleFilter === "all" ? undefined : roleFilter,
        status: statusFilter === "all" ? undefined : statusFilter,
      }),
    [page, search, roleFilter, statusFilter],
    { enabled: isAdmin },
  )
  useClampPage(page, PAGE_SIZE, data?.total, setPage)

  const [createOpen, setCreateOpen] = React.useState(false)
  const [target, setTarget] = React.useState<ManagedUser | null>(null)
  const [policyTarget, setPolicyTarget] = React.useState<ManagedUser | null>(null)
  const [quotaTarget, setQuotaTarget] = React.useState<ManagedUser | null>(null)
  const [resetResult, setResetResult] = React.useState<{ user: ManagedUser; password: string } | null>(null)
  const [deleting, setDeleting] = React.useState(false)
  const [updating, setUpdating] = React.useState<Set<number>>(new Set())
  const resetShown = useLastNonNull(resetResult)
  const targetShown = useLastNonNull(target)

  const items = data?.items ?? []
  const counts = data?.counts ?? { total: 0, admins: 0, users: 0, disabled: 0 }
  const hasFilters = query.trim() !== "" || roleFilter !== "all" || statusFilter !== "all"

  const resetFilters = () => {
    setQuery("")
    setRoleFilter("all")
    setStatusFilter("all")
    setPage(0)
  }

  const setUpdatingFor = (id: number, busy: boolean) =>
    setUpdating((prev) => {
      const next = new Set(prev)
      if (busy) next.add(id)
      else next.delete(id)
      return next
    })

  const updateUser = async (
    u: ManagedUser,
    body: { role?: Role; disabled?: boolean; quota_bytes?: number | null },
    okMsg: string,
  ) => {
    setUpdatingFor(u.id, true)
    try {
      await usersApi.patch(u.id, body)
      toast.success(okMsg)
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "更新失败")
    } finally {
      setUpdatingFor(u.id, false)
    }
  }

  const resetPassword = async (u: ManagedUser) => {
    try {
      const res = await usersApi.resetPassword(u.id)
      setResetResult({ user: u, password: res.password })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "重置失败")
    }
  }

  const remove = async () => {
    if (!target) return
    setDeleting(true)
    try {
      await usersApi.remove(target.id)
      toast.success("用户已删除")
      setTarget(null)
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败")
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="flex flex-col">
      <PageHeader
        eyebrow="访问控制"
        title="用户"
        subtitle="管理可登录控制台与访问 API 的账号，支持角色、启停状态、容量配额与 IAM 策略。"
        actions={
          <>
            <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={reload}>
              <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
              刷新
            </Button>
            <Button size="sm" className="h-9 rounded-[10px]" onClick={() => setCreateOpen(true)}>
              <UserPlusIcon className="size-3.5" />
              新建用户
            </Button>
          </>
        }
      />

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
            <StatTile
              label="用户总数"
              value={initialLoading ? "—" : formatNumber(counts.total)}
              note="全部控制台账号"
              icon={<UsersIcon className="size-3.5" />}
            />
            <StatTile
              label="管理员"
              value={initialLoading ? "—" : formatNumber(counts.admins)}
              note="拥有完整管理权限"
              icon={<ShieldCheckIcon className="size-3.5" />}
              highlight
            />
            <StatTile
              label="普通用户"
              value={initialLoading ? "—" : formatNumber(counts.users)}
              note="仅访问授权资源"
              icon={<UserRoundIcon className="size-3.5" />}
            />
            <StatTile
              label="已停用"
              value={initialLoading ? "—" : formatNumber(counts.disabled)}
              note="暂时禁止登录"
              icon={<UserXIcon className="size-3.5" />}
            />
          </div>

          <Toolbar className="mb-3 p-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <InputGroup className="h-9 w-full sm:w-64">
                <InputGroupAddon>
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  className="h-9 text-[12.5px]"
                  placeholder="搜索用户名…"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setPage(0)
                  }}
                />
                {query ? (
                  <InputGroupAddon align="inline-end">
                    <button
                      type="button"
                      aria-label="清除搜索"
                      className="text-[var(--ink-3)] hover:text-[var(--ink)]"
                      onClick={() => {
                        setQuery("")
                        setPage(0)
                      }}
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>
              <FormSelect
                className="w-[calc(50%-0.25rem)] sm:w-32"
                value={roleFilter}
                onChange={(v) => {
                  setRoleFilter(v)
                  setPage(0)
                }}
                options={ROLE_FILTERS}
              />
              <FormSelect
                className="w-[calc(50%-0.25rem)] sm:w-32"
                value={statusFilter}
                onChange={(v) => {
                  setStatusFilter(v)
                  setPage(0)
                }}
                options={STATUS_FILTERS}
              />
              {hasFilters ? (
                <Button variant="ghost" size="sm" className="h-9 rounded-[10px]" onClick={resetFilters}>
                  <XIcon className="size-3.5" />
                  清除筛选
                </Button>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--ink-3)]">
              <span>
                共 <span className="font-num text-[var(--ink-2)]">{formatNumber(data?.total ?? 0)}</span> 位用户
              </span>
              {loading && !initialLoading ? <Loader2Icon className="size-3 animate-spin text-[var(--brand)]" /> : null}
            </div>
          </Toolbar>

          {initialLoading ? (
            <LoadingRows rows={5} />
          ) : items.length === 0 ? (
            <EmptyState
              icon={<UsersIcon />}
              title={hasFilters ? "没有匹配的用户" : "还没有用户"}
              hint={
                hasFilters
                  ? "调整搜索关键字或筛选条件后再试。"
                  : "创建账号后即可登录控制台，或使用访问密钥访问 API。"
              }
              action={
                hasFilters ? (
                  <Button variant="outline" className="h-9 rounded-[10px]" onClick={resetFilters}>
                    <XIcon className="size-3.5" />
                    清除筛选
                  </Button>
                ) : (
                  <Button className="h-9 rounded-[10px]" onClick={() => setCreateOpen(true)}>
                    <UserPlusIcon className="size-4" />
                    新建用户
                  </Button>
                )
              }
            />
          ) : (
            <>
              {/* 桌面表格 */}
              <div className="hidden overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow-soft)] md:block">
                <Table>
                  <TableHeader>
                    <TableRow className="border-[var(--line)] hover:bg-transparent">
                      <TableHead className="h-9 pl-3 text-[11px] text-[var(--ink-3)]">用户</TableHead>
                      <TableHead className="h-9 w-36 text-[11px] text-[var(--ink-3)]">角色</TableHead>
                      <TableHead className="h-9 w-48 text-[11px] text-[var(--ink-3)]">存储 / 配额</TableHead>
                      <TableHead className="h-9 w-32 text-[11px] text-[var(--ink-3)]">IAM 策略</TableHead>
                      <TableHead className="h-9 w-44 text-[11px] text-[var(--ink-3)]">状态</TableHead>
                      <TableHead className="hidden h-9 w-36 text-[11px] text-[var(--ink-3)] lg:table-cell">创建时间</TableHead>
                      <TableHead className="h-9 w-12" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((u, i) => {
                      const isSelf = u.id === me?.id
                      const busy = updating.has(u.id)
                      const role = u.role
                      const active = !u.disabled
                      return (
                        <TableRow
                          key={u.id}
                          className={cn(
                            "border-[var(--line)] transition-colors hover:bg-[var(--surface-2)]",
                            u.disabled && "opacity-75",
                          )}
                          style={{
                            animation: "vt-fade-up 380ms cubic-bezier(0.16,1,0.3,1) both",
                            animationDelay: `${Math.min(i * 24, 180)}ms`,
                          }}
                        >
                          <TableCell className="max-w-[1px] pl-3">
                            <div className="flex min-w-0 items-center gap-3">
                              <Avatar className="size-9 shrink-0">
                                <AvatarFallback
                                  className={cn(
                                    "text-[11px] font-semibold",
                                    role === "admin"
                                      ? "bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]"
                                      : "bg-[var(--surface-3)] text-[var(--ink-2)]",
                                  )}
                                >
                                  {initials(u.username)}
                                </AvatarFallback>
                              </Avatar>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <p className="truncate text-[12.5px] font-medium text-[var(--ink)]">{u.username}</p>
                                  {isSelf ? (
                                    <StatusChip tone="accent" className="h-4 px-1.5 text-[9.5px]">
                                      当前登录
                                    </StatusChip>
                                  ) : null}
                                </div>
                                <p className="font-num mt-0.5 text-[10px] text-[var(--ink-3)]">ID #{u.id}</p>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <RoleMenu
                              user={u}
                              isSelf={isSelf}
                              busy={busy}
                              onChange={(next) =>
                                void updateUser(
                                  u,
                                  { role: next },
                                  next === "admin" ? "已设为管理员" : "已设为普通用户",
                                )
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <QuotaUsage user={u} onClick={() => setQuotaTarget(u)} />
                          </TableCell>
                          <TableCell>
                            <PolicyChip user={u} onClick={() => setPolicyTarget(u)} />
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2.5">
                              <Switch
                                checked={active}
                                disabled={isSelf || busy}
                                onCheckedChange={(v) =>
                                  void updateUser(
                                    u,
                                    { disabled: !v },
                                    v ? "账号已启用" : "账号已停用",
                                  )
                                }
                                aria-label={`${u.username} 启用状态`}
                              />
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1.5 text-[11px] font-medium",
                                  active
                                    ? "text-[var(--brand-strong)] dark:text-[var(--brand)]"
                                    : "text-[var(--ink-3)]",
                                )}
                              >
                                <span
                                  className={cn(
                                    "size-1.5 rounded-full",
                                    active ? "bg-[var(--brand)]" : "bg-[var(--ink-3)]/50",
                                  )}
                                />
                                {active ? "正常" : "已停用"}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="hidden text-[11.5px] text-[var(--ink-3)] lg:table-cell">
                            {formatDate(u.created_at)}
                          </TableCell>
                          <TableCell>
                            <UserActions
                              user={u}
                              isSelf={isSelf}
                              disabled={busy}
                              onResetPassword={() => void resetPassword(u)}
                              onPolicy={() => setPolicyTarget(u)}
                              onQuota={() => setQuotaTarget(u)}
                              onDelete={() => setTarget(u)}
                            />
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* 移动端卡片列表 */}
              <div className={cn("flex flex-col gap-2.5 md:hidden", loading && "opacity-70")}>
                {items.map((u) => {
                  const isSelf = u.id === me?.id
                  const busy = updating.has(u.id)
                  const active = !u.disabled
                  return (
                    <div key={u.id} className="panel rounded-2xl p-3">
                      <div className="flex items-start gap-2.5">
                        <Avatar className="size-9 shrink-0">
                          <AvatarFallback
                            className={cn(
                              "text-[11px] font-semibold",
                              u.role === "admin"
                                ? "bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]"
                                : "bg-[var(--surface-3)] text-[var(--ink-2)]",
                            )}
                          >
                            {initials(u.username)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <p className="truncate text-[12.5px] font-medium">{u.username}</p>
                            {isSelf ? (
                              <StatusChip tone="accent" className="h-4 px-1.5 text-[9.5px]">
                                当前登录
                              </StatusChip>
                            ) : null}
                          </div>
                          <p className="mt-0.5 text-[10.5px] text-[var(--ink-3)]">
                            {roleLabel(u.role)} · 创建于 {formatDate(u.created_at)}
                          </p>
                        </div>
                        <UserActions
                          user={u}
                          isSelf={isSelf}
                          disabled={busy}
                          onResetPassword={() => void resetPassword(u)}
                          onPolicy={() => setPolicyTarget(u)}
                          onQuota={() => setQuotaTarget(u)}
                          onDelete={() => setTarget(u)}
                        />
                      </div>
                      <div className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-2.5">
                        <div className="mb-1 flex items-center justify-between gap-2">
                          <span className="text-[10px] text-[var(--ink-3)]">存储 / 配额</span>
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-5 rounded-md px-1.5 text-[10px] text-[var(--ink-3)]"
                            onClick={() => setQuotaTarget(u)}
                          >
                            调整
                          </Button>
                        </div>
                        <QuotaUsage user={u} onClick={() => setQuotaTarget(u)} showLabel={false} />
                      </div>
                      <div className="mt-2.5 grid grid-cols-2 gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-2.5">
                        <div className="flex flex-col gap-1.5">
                          <span className="text-[10px] text-[var(--ink-3)]">角色</span>
                          <RoleMenu
                            user={u}
                            isSelf={isSelf}
                            busy={busy}
                            onChange={(next) =>
                              void updateUser(
                                u,
                                { role: next },
                                next === "admin" ? "已设为管理员" : "已设为普通用户",
                              )
                            }
                          />
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <span className="text-[10px] text-[var(--ink-3)]">状态</span>
                          <div className="flex items-center gap-2">
                            <Switch
                              checked={active}
                              disabled={isSelf || busy}
                              onCheckedChange={(v) =>
                                void updateUser(
                                  u,
                                  { disabled: !v },
                                  v ? "账号已启用" : "账号已停用",
                                )
                              }
                              aria-label={`${u.username} 启用状态`}
                            />
                            <span className="text-[11px] text-[var(--ink-2)]">{active ? "正常" : "已停用"}</span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] text-[var(--ink-3)]">存储桶</span>
                          <span className="font-num inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-2)]">
                            <BoxesIcon className="size-3.5 text-[var(--ink-3)]" />
                            {formatNumber(u.bucket_count)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] text-[var(--ink-3)]">IAM 策略</span>
                          <PolicyChip user={u} onClick={() => setPolicyTarget(u)} />
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>

              <PaginationBar page={page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPageChange={setPage} />
            </>
          )}
        </>
      )}

      <CreateUserDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={reload} />
      <PolicyDialog user={policyTarget} onClose={() => setPolicyTarget(null)} onSaved={reload} />
      <QuotaDialog user={quotaTarget} onClose={() => setQuotaTarget(null)} onSaved={reload} />

      <Dialog open={!!resetResult} onOpenChange={(o) => !o && setResetResult(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>密码已重置</DialogTitle>
            <DialogDescription>
              {resetShown?.user.username} 的新密码只显示这一次，请复制并通过安全渠道告知用户。
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input
              readOnly
              value={resetShown?.password ?? ""}
              className="h-9 rounded-[10px] font-mono text-[12px]"
              onFocus={(e) => e.currentTarget.select()}
            />
            <CopyButton value={resetShown?.password ?? ""} variant="outline" size="icon-sm" />
          </div>
          <DialogFooter>
            <Button onClick={() => setResetResult(null)}>
              <CheckIcon className="size-4" />
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`删除用户 ${targetShown?.username ?? ""}？`}
        description={
          targetShown?.bucket_count
            ? `该用户仍拥有 ${targetShown.bucket_count} 个存储桶，需先删除或转移后才能删除账号；删除后其访问密钥与登录会话会一并失效。`
            : "删除后该用户无法登录，其创建的访问密钥与登录会话也会失效，且无法恢复。"
        }
        confirmText="删除"
        destructive
        loading={deleting}
        icon={<Trash2Icon />}
        onConfirm={remove}
      />
    </div>
  )
}

function RoleMenu({
  user,
  isSelf,
  busy,
  onChange,
}: {
  user: ManagedUser
  isSelf: boolean
  busy: boolean
  onChange: (role: Role) => void
}) {
  const isAdmin = user.role === "admin"
  const triggerClass = cn(
    "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]",
    isAdmin
      ? "border-[var(--brand)]/25 bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]"
      : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-2)]",
    !isSelf && !busy && "hover:border-[var(--line-strong)] hover:bg-[var(--surface-3)]",
    (isSelf || busy) && "cursor-default opacity-80",
  )
  if (isSelf) {
    return (
      <span className={triggerClass} title="不能修改当前登录账号的角色">
        {isAdmin ? <ShieldCheckIcon className="size-3.5" /> : <UserRoundIcon className="size-3.5" />}
        {roleLabel(user.role)}
      </span>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={busy}
        render={<button type="button" className={triggerClass} aria-label={`修改 ${user.username} 的角色`} />}
      >
        {isAdmin ? <ShieldCheckIcon className="size-3.5" /> : <UserRoundIcon className="size-3.5" />}
        {roleLabel(user.role)}
        <ChevronDownIcon className="size-3 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-40 rounded-xl">
        <DropdownMenuItem
          className="gap-2 rounded-lg text-[12px]"
          disabled={isAdmin}
          onClick={() => onChange("admin")}
        >
          <ShieldCheckIcon className="size-3.5" />
          设为管理员
          {isAdmin ? <CheckIcon className="ml-auto size-3.5 text-[var(--brand)]" /> : null}
        </DropdownMenuItem>
        <DropdownMenuItem
          className="gap-2 rounded-lg text-[12px]"
          disabled={!isAdmin}
          onClick={() => onChange("user")}
        >
          <UserRoundIcon className="size-3.5" />
          设为普通用户
          {!isAdmin ? <CheckIcon className="ml-auto size-3.5 text-[var(--brand)]" /> : null}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PolicyChip({ user, onClick }: { user: ManagedUser; onClick: () => void }) {
  const configured = hasPolicy(user)
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-full outline-none transition-opacity hover:opacity-80 focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]"
      title={configured ? "点击编辑 IAM 策略" : "点击配置 IAM 策略"}
    >
      <StatusChip tone={configured ? "accent" : "default"} className="gap-1">
        {configured ? <ShieldCheckIcon className="size-3" /> : <ShieldIcon className="size-3" />}
        {configured ? "已配置" : "未配置"}
      </StatusChip>
    </button>
  )
}

function QuotaUsage({
  user,
  onClick,
  showLabel = true,
}: {
  user: ManagedUser
  onClick?: () => void
  showLabel?: boolean
}) {
  const used = user.used_bytes ?? 0
  const quota = user.quota_bytes
  const pct = quota != null ? (quota <= 0 ? 100 : Math.min(100, (used / quota) * 100)) : null
  const near = pct != null && pct >= 90
  const content = (
    <>
      {showLabel ? (
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-num text-[11.5px] font-medium text-[var(--ink)]">{formatBytes(used)}</span>
          <span className="font-num text-[10.5px] text-[var(--ink-3)]">
            / {quota != null ? formatBytes(quota) : "不限"}
          </span>
        </div>
      ) : (
        <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
          <span className="font-num font-medium text-[var(--ink)]">{formatBytes(used)}</span>
          <span className="font-num text-[10.5px] text-[var(--ink-3)]">
            {quota != null ? `配额 ${formatBytes(quota)} · ${pct?.toFixed(0)}%` : "未设上限"}
          </span>
        </div>
      )}
      {quota != null ? (
        <Progress
          value={pct ?? 0}
          className={cn(
            "mt-1.5 [&>[data-slot=progress-track]]:h-1.5 [&>[data-slot=progress-track]]:bg-[var(--surface-3)]",
            near
              ? "[&_[data-slot=progress-indicator]]:bg-[var(--rose)]"
              : "[&_[data-slot=progress-indicator]]:bg-[var(--brand)]",
          )}
        />
      ) : null}
      {showLabel ? (
        <div className="mt-1 flex items-center gap-1 text-[10px] text-[var(--ink-3)]">
          <BoxesIcon className="size-3" />
          {formatNumber(user.bucket_count)} 个存储桶
          {quota != null ? <span>· 已用 {pct?.toFixed(0)}%</span> : null}
        </div>
      ) : null}
    </>
  )
  if (!onClick) return <div className="w-full">{content}</div>
  return (
    <button
      type="button"
      onClick={onClick}
      title="点击调整容量配额"
      className="block w-full rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)]"
    >
      {content}
    </button>
  )
}

function QuotaField({
  amount,
  unit,
  onAmountChange,
  onUnitChange,
  description,
  disabled,
}: {
  amount: string
  unit: QuotaUnit
  onAmountChange: (v: string) => void
  onUnitChange: (v: QuotaUnit) => void
  description?: React.ReactNode
  disabled?: boolean
}) {
  const id = React.useId()
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-[12px] font-medium text-[var(--ink-2)]">
        容量上限
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          min="0"
          step="any"
          disabled={disabled}
          value={amount}
          onChange={(e) => onAmountChange(e.target.value)}
          placeholder="留空表示不限制"
          className="h-10 flex-1 rounded-[10px] text-[12.5px] md:h-9"
        />
        <FormSelect
          className="w-24 shrink-0"
          value={unit}
          onChange={(v) => onUnitChange(v as QuotaUnit)}
          options={QUOTA_UNIT_OPTIONS}
          disabled={disabled}
        />
      </div>
      {description ? <p className="text-[10.5px] leading-4 text-[var(--ink-3)]">{description}</p> : null}
    </div>
  )
}

function QuotaDialog({
  user,
  onClose,
  onSaved,
}: {
  user: ManagedUser | null
  onClose: () => void
  onSaved: () => void
}) {
  const [amount, setAmount] = React.useState("")
  const [unit, setUnit] = React.useState<QuotaUnit>("GB")
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const shown = useLastNonNull(user)

  React.useEffect(() => {
    if (!user) return
    const init = bytesToQuotaInput(user.quota_bytes)
    setAmount(init.amount)
    setUnit(init.unit)
    setError(null)
  }, [user])

  const parsed = parseQuotaInput(amount, unit)
  const belowUsed = user && parsed !== "invalid" && parsed != null && parsed < user.used_bytes

  const save = async () => {
    if (!user) return
    if (parsed === "invalid") {
      setError("容量上限格式不正确，请输入大于等于 0 的数字")
      return
    }
    setSaving(true)
    setError(null)
    try {
      await usersApi.patch(user.id, { quota_bytes: parsed })
      toast.success(parsed == null ? "已取消容量限制" : "容量配额已更新")
      onClose()
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  const used = shown?.used_bytes ?? 0
  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            容量配额
            <span className="font-mono text-[12px] font-normal text-[var(--ink-3)]">{shown?.username}</span>
          </DialogTitle>
          <DialogDescription>
            限制该用户全部存储桶的已用容量总和，超出后新的上传会被拒绝；留空表示不限制。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2.5">
          <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
            <span className="text-[var(--ink-3)]">当前已用</span>
            <span className="font-num font-medium text-[var(--ink)]">{formatBytes(used)}</span>
          </div>
          {shown?.quota_bytes != null ? (
            <div className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className="text-[var(--ink-3)]">当前配额</span>
              <span className="font-num text-[var(--ink-2)]">{formatBytes(shown.quota_bytes)}</span>
            </div>
          ) : null}
        </div>

        <QuotaField
          amount={amount}
          unit={unit}
          onAmountChange={(v) => {
            setAmount(v)
            if (error) setError(null)
          }}
          onUnitChange={setUnit}
          disabled={saving}
          description="容量上限会按所选单位换算为字节保存"
        />
        {belowUsed ? (
          <div className="flex items-start gap-2 rounded-xl border border-[var(--amber)]/25 bg-[var(--amber-soft)] px-3 py-2.5 text-[10.5px] leading-relaxed text-[var(--amber)]">
            <GaugeIcon className="mt-0.5 size-3.5 shrink-0" />
            <span>该上限低于当前已用容量，保存后用户将无法继续上传新对象。</span>
          </div>
        ) : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? "保存中…" : "保存配额"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function UserActions({
  user,
  isSelf,
  disabled,
  onResetPassword,
  onPolicy,
  onQuota,
  onDelete,
}: {
  user: ManagedUser
  isSelf: boolean
  disabled?: boolean
  onResetPassword: () => void
  onPolicy: () => void
  onQuota: () => void
  onDelete: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`${user.username} 的操作`}
            className="rounded-lg text-[var(--ink-3)]"
          />
        }
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 rounded-xl">
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onResetPassword}>
          <KeyRoundIcon className="size-3.5" />
          重置密码
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onPolicy}>
          <ShieldIcon className="size-3.5" />
          IAM 策略
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2 rounded-lg text-[12px]" onClick={onQuota}>
          <GaugeIcon className="size-3.5" />
          容量配额
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          className="gap-2 rounded-lg text-[12px]"
          disabled={isSelf}
          onClick={onDelete}
        >
          <Trash2Icon className="size-3.5" />
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function CreateUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onCreated: () => void
}) {
  const [username, setUsername] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [role, setRole] = React.useState<Role>("user")
  const [quotaAmount, setQuotaAmount] = React.useState("")
  const [quotaUnit, setQuotaUnit] = React.useState<QuotaUnit>("GB")
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (open) {
      setUsername("")
      setPassword("")
      setRole("user")
      setQuotaAmount("")
      setQuotaUnit("GB")
      setError(null)
    }
  }, [open])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(username.trim())) {
      setError("用户名只能包含字母、数字、下划线、连字符和点，最长 64 位")
      return
    }
    if (password.length < 8) {
      setError("密码至少 8 位")
      return
    }
    const quotaBytes = parseQuotaInput(quotaAmount, quotaUnit)
    if (quotaBytes === "invalid") {
      setError("容量上限格式不正确，请输入大于等于 0 的数字")
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await usersApi.create({ username: username.trim(), password, role, quota_bytes: quotaBytes })
      toast.success("用户已创建")
      onOpenChange(false)
      onCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <DialogHeader>
            <DialogTitle>新建用户</DialogTitle>
            <DialogDescription>
              创建后该账号可登录控制台，并可通过访问密钥访问 S3 API。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            <FormInput
              label="用户名"
              value={username}
              onChange={setUsername}
              placeholder="alice"
              required
              autoComplete="off"
              description="仅支持字母、数字、下划线、连字符和点"
            />
            <FormInput
              label="初始密码"
              value={password}
              onChange={setPassword}
              type="password"
              placeholder="至少 8 位"
              required
              autoComplete="new-password"
              description="创建后请通过安全渠道告知用户"
            />
            <FormSelect label="角色" value={role} onChange={(v) => setRole(v as Role)} options={ROLE_OPTIONS} />
            <QuotaField
              amount={quotaAmount}
              unit={quotaUnit}
              onAmountChange={(v) => {
                setQuotaAmount(v)
                if (error) setError(null)
              }}
              onUnitChange={setQuotaUnit}
              disabled={submitting}
              description="限制该用户所有存储桶的总容量，留空表示不限制"
            />
            <div className="flex items-start gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2.5 text-[10.5px] leading-relaxed text-[var(--ink-3)]">
              {role === "admin" ? (
                <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--brand)]" />
              ) : (
                <UserRoundIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--ink-3)]" />
              )}
              <span>
                {role === "admin"
                  ? "管理员拥有全部管理权限，可管理用户、访问密钥、存储桶与系统设置。"
                  : "普通用户仅能访问自己创建的存储桶与对象，并受 IAM 策略约束。"}
              </span>
            </div>
          </div>

          {error ? <Notice tone="danger">{error}</Notice> : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              <UserPlusIcon className="size-4" />
              {submitting ? "创建中…" : "创建用户"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function PolicyStatementEditor({
  statement,
  index,
  canRemove,
  disabled,
  onChange,
  onRemove,
}: {
  statement: PolicyStatementDraft
  index: number
  canRemove: boolean
  disabled: boolean
  onChange: (next: PolicyStatementDraft) => void
  onRemove: () => void
}) {
  const toggleAction = (value: string, checked: boolean) => {
    onChange({
      ...statement,
      actions: checked
        ? Array.from(new Set([...statement.actions, value]))
        : statement.actions.filter((action) => action !== value),
    })
  }
  const updateResource = (id: string, patch: Partial<PolicyResourceDraft>) => {
    onChange({
      ...statement,
      resources: statement.resources.map((resource) =>
        resource.id === id ? { ...resource, ...patch } : resource,
      ),
    })
  }
  const addResource = () => {
    const bucket = statement.resources[statement.resources.length - 1]?.bucket ?? ""
    onChange({ ...statement, resources: [...statement.resources, newResourceDraft(bucket, "*")] })
  }
  const removeResource = (id: string) => {
    if (statement.resources.length <= 1) return
    onChange({ ...statement, resources: statement.resources.filter((resource) => resource.id !== id) })
  }

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface-2)]/55 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold text-[var(--ink)]">规则 {index + 1}</span>
          <ToggleGroup
            value={[statement.effect]}
            onValueChange={(v) => {
              const next = v[0]
              if (next === "Allow" || next === "Deny") onChange({ ...statement, effect: next })
            }}
            variant="outline"
            size="sm"
          >
            <ToggleGroupItem
              value="Allow"
              disabled={disabled}
              className={cn(
                "rounded-lg px-2.5 text-[11px]",
                statement.effect === "Allow" &&
                  "border-[var(--brand)]/30 bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]",
              )}
            >
              允许 Allow
            </ToggleGroupItem>
            <ToggleGroupItem
              value="Deny"
              disabled={disabled}
              className={cn(
                "rounded-lg px-2.5 text-[11px]",
                statement.effect === "Deny" &&
                  "border-[var(--rose)]/30 bg-[var(--rose-soft)] text-[var(--rose)]",
              )}
            >
              拒绝 Deny
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-[var(--ink-3)]"
          disabled={!canRemove || disabled}
          onClick={onRemove}
          aria-label={`删除规则 ${index + 1}`}
        >
          <Trash2Icon className="size-3.5" />
        </Button>
      </div>

      <div className="mt-3 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--ink-2)]">操作权限</span>
          <span className="text-[10px] text-[var(--ink-3)]">勾选常用操作，或在下方补充通配符</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {POLICY_ACTIONS.map((action) => {
            const checked = statement.actions.includes(action.value)
            return (
              <label
                key={action.value}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 transition-colors select-none",
                  checked
                    ? "border-[var(--brand)]/30 bg-[var(--brand-soft)]/55"
                    : "border-[var(--line)] bg-[var(--card)] hover:bg-[var(--surface-3)]",
                  disabled && "pointer-events-none opacity-60",
                )}
              >
                <Checkbox
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={(value) => toggleAction(action.value, !!value)}
                />
                <span className="min-w-0">
                  <span className="block truncate text-[11px] font-medium text-[var(--ink)]">
                    {action.label}
                  </span>
                  <span className="block truncate font-mono text-[9.5px] text-[var(--ink-3)]">
                    {action.value}
                  </span>
                </span>
              </label>
            )
          })}
        </div>
        <Input
          value={statement.customActions}
          disabled={disabled}
          onChange={(e) => onChange({ ...statement, customActions: e.target.value })}
          placeholder="其他操作，逗号分隔，例如 s3:Get* 或 s3:*"
          className="mt-0.5 h-8 rounded-lg font-mono text-[10.5px]"
        />
      </div>

      <div className="mt-3 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--ink-2)]">资源范围</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-6 rounded-md px-1.5 text-[10.5px] text-[var(--ink-3)]"
            disabled={disabled}
            onClick={addResource}
          >
            <PlusIcon className="size-3" />
            添加资源
          </Button>
        </div>
        {statement.resources.map((resource) => {
          const arn = resourceDraftArn(resource)
          return (
            <div
              key={resource.id}
              className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5"
            >
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-[10px] text-[var(--ink-3)]">存储桶</span>
                  <Input
                    list="vaultine-policy-buckets"
                    value={resource.bucket}
                    disabled={disabled}
                    onChange={(e) => updateResource(resource.id, { bucket: e.target.value })}
                    placeholder="选择或输入存储桶"
                    className="h-8 rounded-lg text-[11.5px]"
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-[10px] text-[var(--ink-3)]">对象路径 / 前缀</span>
                  <Input
                    value={resource.path}
                    disabled={disabled}
                    onChange={(e) => updateResource(resource.id, { path: e.target.value })}
                    placeholder="* 表示全部对象；uploads/* 表示前缀"
                    className="h-8 rounded-lg font-mono text-[11px]"
                  />
                </div>
                <div className="flex items-end">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-[var(--ink-3)]"
                    disabled={disabled || statement.resources.length <= 1}
                    onClick={() => removeResource(resource.id)}
                    aria-label="删除资源"
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
              </div>
              {arn ? (
                <p className="mt-1.5 truncate font-mono text-[9.5px] text-[var(--ink-3)]" title={arn}>
                  {arn}
                </p>
              ) : null}
            </div>
          )
        })}
        <p className="text-[10px] leading-4 text-[var(--ink-3)]">
          路径留空仅匹配存储桶本身；<span className="font-mono">*</span> 匹配全部对象；
          <span className="font-mono"> uploads/* </span>仅匹配指定前缀。
        </p>
      </div>
    </div>
  )
}

function PolicyDialog({
  user,
  onClose,
  onSaved,
}: {
  user: ManagedUser | null
  onClose: () => void
  onSaved: () => void
}) {
  const [mode, setMode] = React.useState<PolicyMode>("visual")
  const [text, setText] = React.useState("")
  const [draft, setDraft] = React.useState<PolicyDraft>(() => defaultPolicyDraft())
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [advancedNotice, setAdvancedNotice] = React.useState<string | null>(null)
  const [confirmClear, setConfirmClear] = React.useState(false)
  const shown = useLastNonNull(user)
  const bucketList = useAsync(() => bucketsApi.list(), [], { enabled: !!user })

  React.useEffect(() => {
    if (!user) return
    setError(null)
    setAdvancedNotice(null)
    setConfirmClear(false)
    const normalized = normalizePolicyValue(user.policy)
    if (user.policy == null) {
      setText("")
      setDraft(defaultPolicyDraft())
      setMode("visual")
      return
    }
    setText(
      normalized && typeof normalized === "object"
        ? JSON.stringify(normalized, null, 2)
        : typeof user.policy === "string"
          ? user.policy
          : JSON.stringify(user.policy, null, 2),
    )
    const converted = policyToDraft(normalized)
    if (converted) {
      setDraft(converted)
      setMode("visual")
    } else {
      setDraft(defaultPolicyDraft())
      setMode("json")
      setAdvancedNotice("当前策略包含可视化模式暂不支持的字段（如 Condition、Principal）或结构，已切换到 JSON 模式。")
    }
  }, [user])

  const switchMode = (next: PolicyMode) => {
    if (next === mode) return
    setError(null)
    if (next === "json") {
      setText(JSON.stringify(draftToPolicy(draft), null, 2))
      setMode("json")
      return
    }
    if (!text.trim()) {
      setDraft(defaultPolicyDraft())
      setAdvancedNotice(null)
      setMode("visual")
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      setError("JSON 格式不正确，无法切换到可视化模式")
      return
    }
    const converted = policyToDraft(parsed)
    if (!converted) {
      setError(
        "当前 JSON 包含可视化模式暂不支持的字段（如 Condition、Principal），或缺少 Effect / Action / Resource 字段，请修正后重试。",
      )
      return
    }
    setDraft(converted)
    setAdvancedNotice(null)
    setMode("visual")
  }

  const save = async () => {
    if (!user) return
    let parsed: unknown = null
    if (mode === "json") {
      if (text.trim()) {
        try {
          parsed = JSON.parse(text)
        } catch {
          setError("JSON 格式不正确")
          return
        }
      }
    } else {
      const validation = validatePolicyDraft(draft)
      if (validation) {
        setError(validation)
        return
      }
      parsed = draftToPolicy(draft)
    }
    setSaving(true)
    setError(null)
    try {
      await usersApi.setPolicy(user.id, parsed)
      toast.success(parsed == null ? "IAM 策略已清除" : "IAM 策略已保存")
      onClose()
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  const clearPolicy = async () => {
    if (!user) return
    setSaving(true)
    setError(null)
    try {
      await usersApi.setPolicy(user.id, null)
      toast.success("IAM 策略已清除")
      setConfirmClear(false)
      onClose()
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : "清除失败")
    } finally {
      setSaving(false)
    }
  }

  const bucketNames = Array.from(
    new Set([
      ...(bucketList.data ?? []).map((bucket) => bucket.name),
      ...draft.statements.flatMap((statement) =>
        statement.resources.map((resource) => resource.bucket.trim()).filter(Boolean),
      ),
    ]),
  )

  return (
    <>
      <Dialog open={!!user} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              IAM 策略
              <span className="font-mono text-[12px] font-normal text-[var(--ink-3)]">{shown?.username}</span>
            </DialogTitle>
            <DialogDescription>
              可视化配置该用户的 S3 访问权限，也可以随时切换到 JSON 模式手动编辑；管理员账号不受策略限制。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToggleGroup
              value={[mode]}
              onValueChange={(v) => {
                const next = v[0]
                if (next === "visual" || next === "json") switchMode(next)
              }}
              variant="outline"
              size="sm"
            >
              <ToggleGroupItem value="visual" className="rounded-lg px-2.5 text-[11.5px]">
                <SlidersHorizontalIcon className="size-3.5" />
                可视化
              </ToggleGroupItem>
              <ToggleGroupItem value="json" className="rounded-lg px-2.5 text-[11.5px]">
                <BracesIcon className="size-3.5" />
                JSON
              </ToggleGroupItem>
            </ToggleGroup>
            {shown?.policy != null ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-7 rounded-lg px-2 text-[11px] text-[var(--rose)] hover:bg-[var(--rose-soft)]"
                disabled={saving}
                onClick={() => setConfirmClear(true)}
              >
                <Trash2Icon className="size-3.5" />
                清除策略
              </Button>
            ) : null}
          </div>

          {advancedNotice ? <Notice tone="info">{advancedNotice}</Notice> : null}

          {mode === "visual" ? (
            <div className="flex flex-col gap-2.5">
              <datalist id="vaultine-policy-buckets">
                {bucketNames.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <div className="flex max-h-[min(48vh,430px)] flex-col gap-2.5 overflow-y-auto pr-1">
                {draft.statements.map((statement, index) => (
                  <PolicyStatementEditor
                    key={statement.id}
                    statement={statement}
                    index={index}
                    canRemove={draft.statements.length > 1}
                    disabled={saving}
                    onChange={(next) =>
                      setDraft((prev) => ({
                        ...prev,
                        statements: prev.statements.map((item) =>
                          item.id === statement.id ? next : item,
                        ),
                      }))
                    }
                    onRemove={() =>
                      setDraft((prev) => ({
                        ...prev,
                        statements: prev.statements.filter((item) => item.id !== statement.id),
                      }))
                    }
                  />
                ))}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 self-start rounded-lg text-[11.5px]"
                disabled={saving}
                onClick={() =>
                  setDraft((prev) => {
                    const bucket =
                      prev.statements[prev.statements.length - 1]?.resources[0]?.bucket ?? ""
                    return {
                      ...prev,
                      statements: [
                        ...prev.statements,
                        {
                          id: nextDraftId(),
                          effect: "Allow",
                          actions: ["s3:GetObject"],
                          customActions: "",
                          resources: [newResourceDraft(bucket, "*")],
                        },
                      ],
                    }
                  })
                }
              >
                <PlusIcon className="size-3.5" />
                添加规则
              </Button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-[var(--ink-3)]">
                  JSON 策略文档（留空并保存可清除策略）
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={saving}
                  onClick={() => {
                    setText(POLICY_JSON_EXAMPLE)
                    setError(null)
                  }}
                >
                  填入示例
                </Button>
              </div>
              <Textarea
                value={text}
                onChange={(e) => {
                  setText(e.target.value)
                  if (error) setError(null)
                }}
                placeholder={POLICY_JSON_EXAMPLE}
                className="h-80 resize-none rounded-xl font-mono text-[11px] leading-relaxed"
                spellCheck={false}
              />
            </>
          )}

          {error ? <Notice tone="danger">{error}</Notice> : null}

          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={saving}>
              取消
            </Button>
            <Button onClick={() => void save()} disabled={saving}>
              {saving ? "保存中…" : "保存策略"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={`清除 ${shown?.username ?? ""} 的 IAM 策略？`}
        description="清除后该用户将恢复仅按存储桶归属访问资源，不再受额外策略限制。"
        confirmText="清除策略"
        destructive
        loading={saving}
        icon={<Trash2Icon />}
        onConfirm={clearPolicy}
      />
    </>
  )
}
