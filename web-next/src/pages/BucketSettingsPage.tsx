import * as React from "react"
import { toast } from "sonner"
import {
  ActivityIcon,
  ArrowLeftIcon,
  BoxesIcon,
  CircleCheckIcon,
  ClockIcon,
  DownloadIcon,
  FileSpreadsheetIcon,
  GitBranchIcon,
  GlobeIcon,
  HardDriveIcon,
  InfoIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  Settings2Icon,
  ShieldCheckIcon,
  ShieldIcon,
  Trash2Icon,
} from "lucide-react"
import { useNavigate, useParams } from "react-router-dom"

import {
  EmptyState,
  ErrorState,
  FormInput,
  FormSelect,
  LoadingRows,
  PageHeader,
  PaginationBar,
  Panel,
  SectionTitle,
  selectContentClass,
  selectItemClass,
  selectTriggerClass,
} from "@/components/design"
import { DatePicker } from "@/components/date-picker"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useAsync } from "@/hooks/use-async"
import { buckets as bucketApi, type BucketConfig, type LifecycleRule, type LifecycleTransition } from "@/lib/api"
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

const BUCKET_TABS = [
  { value: "config", label: "基础", icon: Settings2Icon },
  { value: "versioning", label: "版本控制", icon: GitBranchIcon },
  { value: "policy", label: "访问策略", icon: ShieldIcon },
  { value: "lifecycle", label: "生命周期", icon: ClockIcon },
  { value: "advanced", label: "高级", icon: GlobeIcon },
]

export function BucketSettingsPage() {
  const { bucket = "" } = useParams()
  const navigate = useNavigate()
  const [tab, setTab] = React.useState("config")
  const activeTab = BUCKET_TABS.find((item) => item.value === tab) ?? BUCKET_TABS[0]
  const ActiveTabIcon = activeTab.icon

  return (
    <div className="animate-fade-up flex flex-col">
      <PageHeader
        eyebrow="存储桶"
        title={`${bucket} · 设置`}
        subtitle="配置访问策略、生命周期、容量配额与数据保护能力。"
        actions={
          <Button
            variant="outline"
            size="sm"
            className="h-9 rounded-[10px] bg-[var(--card)]/80"
            onClick={() => navigate(`/buckets/${encodeURIComponent(bucket)}`)}
          >
            <ArrowLeftIcon className="size-3.5" />
            返回对象
          </Button>
        }
      />

      <div className="mb-3.5 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="sm:hidden">
          <Select
            items={BUCKET_TABS.map((item) => ({ value: item.value, label: item.label }))}
            value={tab}
            onValueChange={(next) => {
              if (typeof next === "string") setTab(next)
            }}
          >
            <SelectTrigger
              className={cn(
                selectTriggerClass,
                "h-10 w-full border-[var(--brand)]/25 bg-[var(--brand-soft)]/75 text-[var(--brand-strong)] shadow-[var(--shadow-soft)] hover:border-[var(--brand)]/40 hover:bg-[var(--brand-soft)] dark:border-[var(--brand)]/20 dark:bg-[var(--brand-soft)]/55 dark:text-[var(--brand)] [&_svg]:text-current",
              )}
            >
              <span className="flex min-w-0 items-center gap-2 text-[12px] font-medium">
                <ActiveTabIcon className="size-3.5 shrink-0" />
                <SelectValue placeholder="选择设置分类" />
              </span>
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false} sideOffset={6} className={selectContentClass}>
              {BUCKET_TABS.map((item) => {
                const Icon = item.icon
                return (
                  <SelectItem key={item.value} value={item.value} className={selectItemClass}>
                    <span className="flex items-center gap-2">
                      <Icon className="size-3.5 text-[var(--ink-3)]" />
                      {item.label}
                    </span>
                  </SelectItem>
                )
              })}
            </SelectContent>
          </Select>
        </div>
        <ButtonGroup className="hidden h-10 items-center overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)]/80 shadow-[var(--shadow-soft)] backdrop-blur-md sm:flex">
          {BUCKET_TABS.map((item) => {
            const Icon = item.icon
            const active = tab === item.value
            return (
              <Button
                key={item.value}
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={active}
                onClick={() => setTab(item.value)}
                className={cn(
                  "h-full gap-1.5 rounded-none border-0 px-3.5 text-[11.5px] font-medium shadow-none transition-colors",
                  active
                    ? "bg-[var(--brand-soft)] text-[var(--brand-strong)] hover:bg-[var(--brand-soft)] dark:text-[var(--brand)]"
                    : "text-[var(--ink-3)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]",
                )}
              >
                <Icon className="size-3.5" />
                {item.label}
              </Button>
            )
          })}
        </ButtonGroup>
      </div>

      <div key={tab} className="animate-fade-up">
        {tab === "config" ? <ConfigTab bucket={bucket} /> : null}
        {tab === "versioning" ? <VersioningTab bucket={bucket} /> : null}
        {tab === "policy" ? <PolicyTab bucket={bucket} /> : null}
        {tab === "lifecycle" ? <LifecycleTab bucket={bucket} /> : null}
        {tab === "advanced" ? <AdvancedTab bucket={bucket} /> : null}
      </div>
    </div>
  )
}

/* ───────────────────────── 基础：配额 / 加密 / 对象锁 ───────────────────────── */

function toOptionalNumber(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return null
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num <= 0) return null
  return Math.floor(num)
}

function UsageMetric({
  icon,
  label,
  value,
  limit,
  percent,
  hint,
}: {
  icon: React.ReactNode
  label: string
  value: string
  limit: string
  percent: number | null
  hint: string
}) {
  const progressClass =
    percent == null
      ? ""
      : percent >= 100
        ? "[&>[data-slot=progress-track]]:h-1.5 [&>[data-slot=progress-track]]:bg-[var(--rose-soft)] [&_[data-slot=progress-indicator]]:bg-[var(--rose)]"
        : percent >= 85
          ? "[&>[data-slot=progress-track]]:h-1.5 [&>[data-slot=progress-track]]:bg-[var(--amber-soft)] [&_[data-slot=progress-indicator]]:bg-[var(--amber)]"
          : "[&>[data-slot=progress-track]]:h-1.5 [&>[data-slot=progress-track]]:bg-[var(--surface-3)] [&_[data-slot=progress-indicator]]:bg-[var(--brand)]"
  const percentClass =
    percent == null
      ? ""
      : percent >= 100
        ? "text-[var(--rose)]"
        : percent >= 85
          ? "text-[var(--amber)]"
          : "text-[var(--brand-strong)] dark:text-[var(--brand)]"

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface-2)]/80 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]">
            {icon}
          </span>
          <div className="min-w-0">
            <p className="text-[11.5px] font-medium text-[var(--ink-2)]">{label}</p>
            <p className="mt-0.5 text-[10.5px] text-[var(--ink-3)]">{hint}</p>
          </div>
        </div>
        {percent != null ? (
          <span className={`font-num shrink-0 text-[11px] font-semibold ${percentClass}`}>
            {Math.min(percent, 999.9).toFixed(1)}%
          </span>
        ) : null}
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="font-num text-[22px] font-semibold leading-none tracking-[-0.04em] text-[var(--ink)]">
          {value}
        </span>
        <span className="font-num text-[10.5px] text-[var(--ink-3)]">{limit}</span>
      </div>
      {percent != null ? <Progress value={Math.min(100, percent)} className={`mt-2.5 ${progressClass}`} /> : null}
    </div>
  )
}

function ConfigTab({ bucket }: { bucket: string }) {
  const cfg = useAsync(() => bucketApi.config(bucket), [bucket])
  const [form, setForm] = React.useState<BucketConfig | null>(null)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    if (cfg.data) setForm(cfg.data)
  }, [cfg.data])

  const dirty = React.useMemo(() => {
    if (!form || !cfg.data) return false
    return (
      form.quota_bytes !== cfg.data.quota_bytes ||
      form.quota_objects !== cfg.data.quota_objects ||
      form.object_lock_days !== cfg.data.object_lock_days ||
      form.encryption !== cfg.data.encryption
    )
  }, [form, cfg.data])

  const save = async () => {
    if (!form) return
    setSaving(true)
    try {
      await bucketApi.setConfig(bucket, {
        quota_bytes: form.quota_bytes ? Number(form.quota_bytes) : null,
        quota_objects: form.quota_objects ? Number(form.quota_objects) : null,
        object_lock_days: form.object_lock_days ? Number(form.object_lock_days) : null,
        encryption: form.encryption,
      })
      toast.success("配置已保存")
      cfg.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  const reset = () => {
    if (cfg.data) setForm(cfg.data)
  }

  if (cfg.error) return <ErrorState error={cfg.error} onRetry={cfg.reload} />
  if (cfg.initialLoading || !form) return <LoadingRows rows={5} />

  const usedPct = form.quota_bytes ? Math.min(100, (form.used_bytes / form.quota_bytes) * 100) : null
  const objPct = form.quota_objects ? Math.min(100, (form.used_objects / form.quota_objects) * 100) : null

  return (
    <div className="grid items-start gap-3.5 xl:grid-cols-[minmax(0,0.86fr)_minmax(0,1.45fr)]">
      <Panel
        title="用量概览"
        icon={<ActivityIcon className="size-3.5" />}
        extra={<Badge variant="secondary" className="font-normal">实时统计</Badge>}
      >
        <div className="flex h-full flex-col gap-3">
          <div className="flex flex-col gap-2.5">
            <UsageMetric
              icon={<HardDriveIcon className="size-4" />}
              label="存储空间"
              value={formatBytes(form.used_bytes)}
              limit={form.quota_bytes ? `/ ${formatBytes(form.quota_bytes)}` : "/ 不限"}
              percent={usedPct}
              hint={usedPct != null ? "当前已用容量占比" : "未设置容量配额"}
            />
            <UsageMetric
              icon={<BoxesIcon className="size-4" />}
              label="对象数量"
              value={formatNumber(form.used_objects)}
              limit={form.quota_objects ? `/ ${formatNumber(form.quota_objects)}` : "/ 不限"}
              percent={objPct}
              hint={objPct != null ? "当前对象数占比" : "未设置对象数配额"}
            />
          </div>

          <Separator />

          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)]/70 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--ink-3)]">
                <ShieldCheckIcon className="size-3.5" />
                服务端加密
              </div>
              <p className="mt-1.5 text-[12px] font-medium text-[var(--ink)]">
                {form.encryption ? "已开启 SSE" : "未开启"}
              </p>
              <p className="mt-0.5 text-[10px] leading-4 text-[var(--ink-3)]">
                {form.encryption ? "新写入对象自动加密存储" : "对象按明文方式存储"}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)]/70 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--ink-3)]">
                <LockIcon className="size-3.5" />
                对象锁
              </div>
              <p className="mt-1.5 text-[12px] font-medium text-[var(--ink)]">
                {form.object_lock_days ? `默认 ${form.object_lock_days} 天` : "未启用"}
              </p>
              <p className="mt-0.5 text-[10px] leading-4 text-[var(--ink-3)]">
                {form.object_lock_days ? "保留期内不可删除或覆盖" : "写入后可自由删除或覆盖"}
              </p>
            </div>
          </div>

          <p className="mt-auto flex items-start gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)]/60 px-3 py-2 text-[10.5px] leading-4 text-[var(--ink-3)]">
            <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
            达到容量或对象数配额后，新的写入请求会被拒绝；可在右侧调整限制或留空取消限制。
          </p>
        </div>
      </Panel>

      <Panel
        title="配额与保护"
        icon={<LockIcon className="size-3.5" />}
        extra={
          dirty ? (
            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-medium text-[var(--amber)]">
              <span className="size-1.5 rounded-full bg-[var(--amber)]" />
              有未保存修改
            </span>
          ) : (
            <span className="text-[10.5px] text-[var(--ink-3)]">保存后立即生效</span>
          )
        }
      >
        <div className="flex flex-col gap-4">
          <section className="flex flex-col gap-3">
            <div>
              <h3 className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--ink)]">容量与数量限制</h3>
              <p className="mt-0.5 text-[10.5px] leading-4 text-[var(--ink-3)]">
                留空表示不限制；限额达到后新的上传与写入请求会被拒绝。
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormInput
                label="容量配额"
                value={form.quota_bytes == null ? "" : String(form.quota_bytes)}
                onChange={(v) => setForm({ ...form, quota_bytes: toOptionalNumber(v) })}
                type="number"
                min="0"
                placeholder="不限"
                description={form.quota_bytes ? `约 ${formatBytes(form.quota_bytes)}` : "留空表示不限容量"}
              />
              <FormInput
                label="对象数配额"
                value={form.quota_objects == null ? "" : String(form.quota_objects)}
                onChange={(v) => setForm({ ...form, quota_objects: toOptionalNumber(v) })}
                type="number"
                min="0"
                placeholder="不限"
                description={
                  form.quota_objects ? `最多 ${formatNumber(form.quota_objects)} 个对象` : "留空表示不限数量"
                }
              />
            </div>
          </section>

          <Separator />

          <section className="flex flex-col gap-3">
            <div>
              <h3 className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--ink)]">对象锁保护</h3>
              <p className="mt-0.5 text-[10.5px] leading-4 text-[var(--ink-3)]">
                为新写入的对象设置默认保留时间，保留期内不可删除或覆盖。
              </p>
            </div>
            <FormInput
              label="对象锁默认保留天数"
              value={form.object_lock_days == null ? "" : String(form.object_lock_days)}
              onChange={(v) => setForm({ ...form, object_lock_days: toOptionalNumber(v) })}
              type="number"
              min="0"
              placeholder="不启用"
              description="留空表示默认不启用对象锁。"
            />
          </section>

          <Separator />

          <section>
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--line)] bg-[var(--surface-2)]/80 p-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]">
                  <ShieldCheckIcon className="size-4" />
                </span>
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink)]">
                    服务端加密（SSE）
                    {form.encryption ? (
                      <span className="rounded-full bg-[var(--brand-soft)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--brand-strong)] dark:text-[var(--brand)]">
                        已开启
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-[10.5px] leading-4 text-[var(--ink-3)]">
                    开启后新写入对象由服务端自动加密存储，读取时透明解密。
                  </p>
                </div>
              </div>
              <Switch checked={form.encryption} onCheckedChange={(v) => setForm({ ...form, encryption: v })} />
            </div>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
            <p className="text-[10.5px] text-[var(--ink-3)]">
              {dirty ? "当前有未保存的更改" : "配置已与服务器同步"}
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-9 rounded-[10px]"
                disabled={saving || !dirty}
                onClick={reset}
              >
                <RotateCcwIcon className="size-3.5" />
                重置
              </Button>
              <Button size="sm" className="h-9 rounded-[10px] px-3.5" disabled={saving || !dirty} onClick={() => void save()}>
                <SaveIcon className="size-3.5" />
                {saving ? "保存中…" : "保存更改"}
              </Button>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  )
}

/* ───────────────────────── 版本控制 ───────────────────────── */

function VersioningTab({ bucket }: { bucket: string }) {
  const state = useAsync(() => bucketApi.versioning(bucket), [bucket])
  const [busy, setBusy] = React.useState(false)

  const set = async (status: "enabled" | "suspended") => {
    setBusy(true)
    try {
      await bucketApi.setVersioning(bucket, status)
      toast.success(status === "enabled" ? "版本控制已开启" : "版本控制已暂停")
      state.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败")
    } finally {
      setBusy(false)
    }
  }

  const current = state.data?.status ?? "disabled"
  const enabled = current === "enabled"
  const suspended = current === "suspended"

  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />

  return (
    <div className="grid items-start gap-3.5 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)]">
      <Panel
        title="版本控制"
        icon={<GitBranchIcon className="size-3.5" />}
        extra={
          <Badge variant={enabled ? "default" : "secondary"}>
            {enabled ? "已开启" : suspended ? "已暂停" : "未开启"}
          </Badge>
        }
      >
        {state.initialLoading ? (
          <LoadingRows rows={2} className="border-0 shadow-none" />
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-4 rounded-2xl border border-[var(--line)] bg-[var(--surface-2)]/80 p-3.5">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand-strong)] dark:text-[var(--brand)]">
                  <GitBranchIcon className="size-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[12.5px] font-medium text-[var(--ink)]">
                    {enabled ? "版本控制运行中" : suspended ? "版本控制已暂停" : "尚未开启版本控制"}
                  </p>
                  <p className="mt-1 text-[11.5px] leading-5 text-[var(--ink-3)]">
                    {enabled
                      ? "每次写入都会生成新的历史版本，当前版本与历史版本均可独立管理。"
                      : suspended
                        ? "新写入不再产生新版本；已有历史版本仍会保留，可随时重新开启。"
                        : "开启后可为对象保留写入历史，支持恢复或删除历史版本。"}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => void set("enabled")} disabled={busy || enabled}>
                <GitBranchIcon className="size-4" />
                开启版本控制
              </Button>
              <Button variant="outline" onClick={() => void set("suspended")} disabled={busy || !enabled}>
                暂停版本控制
              </Button>
            </div>
          </div>
        )}
      </Panel>

      <Panel title="版本控制说明" icon={<InfoIcon className="size-3.5" />}>
        <div className="flex flex-col gap-3">
          {[
            {
              title: "写入自动留存历史",
              text: "覆盖或删除对象时，旧版本会作为历史版本保留，可随时恢复。",
            },
            {
              title: "暂停后保留已有版本",
              text: "暂停只影响后续写入，已生成的历史版本不会丢失。",
            },
            {
              title: "可配合生命周期清理",
              text: "可在「生命周期」中设置历史版本过期天数，自动清理旧版本。",
            },
          ].map((item) => (
            <div key={item.title} className="flex items-start gap-2.5">
              <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-[var(--brand)]" />
              <div className="min-w-0">
                <p className="text-[11.5px] font-medium text-[var(--ink-2)]">{item.title}</p>
                <p className="mt-0.5 text-[10.5px] leading-4 text-[var(--ink-3)]">{item.text}</p>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  )
}

/* ───────────────────────── 访问策略 ───────────────────────── */

const POLICY_TEMPLATE = `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": "*",
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::BUCKET/*"]
    }
  ]
}`

function PolicyTab({ bucket }: { bucket: string }) {
  const policy = useAsync(() => bucketApi.policy(bucket), [bucket])
  const [text, setText] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    const p = policy.data?.policy
    setText(p ? JSON.stringify(p, null, 2) : "")
  }, [policy.data])

  const save = async () => {
    setError(null)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      setError("JSON 格式不正确")
      return
    }
    setSaving(true)
    try {
      await bucketApi.setPolicy(bucket, parsed)
      toast.success("策略已保存")
      policy.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    setSaving(true)
    try {
      await bucketApi.deletePolicy(bucket)
      toast.success("策略已删除")
      policy.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败")
    } finally {
      setSaving(false)
    }
  }

  if (policy.error) return <ErrorState error={policy.error} onRetry={policy.reload} />

  return (
    <Panel
      title="桶策略"
      icon={<ShieldIcon className="size-3.5" />}
      extra={
        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            className="h-7 rounded-lg"
            onClick={() => setText(POLICY_TEMPLATE.replace("BUCKET", bucket))}
            disabled={saving}
          >
            填入模板
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="h-7 rounded-lg text-[var(--rose)] hover:text-[var(--rose)]"
            onClick={() => void remove()}
            disabled={saving || !policy.data?.policy}
          >
            <Trash2Icon className="size-3.5" />
            删除策略
          </Button>
        </div>
      }
    >
      {policy.initialLoading ? (
        <div className="h-72 animate-pulse rounded-2xl bg-[var(--surface-3)]" />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-start gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-2)]/70 px-3 py-2 text-[10.5px] leading-4 text-[var(--ink-3)]">
            <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
            <span>
              使用 S3 Bucket Policy JSON 控制匿名或指定主体的访问权限；保存后会立即对该存储桶生效。
            </span>
          </div>
          <Textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              if (error) setError(null)
            }}
            placeholder={POLICY_TEMPLATE.replace("BUCKET", bucket)}
            className="min-h-[360px] resize-y rounded-2xl border-[var(--line)] bg-[var(--surface-2)]/70 p-3.5 font-mono text-[11.5px] leading-relaxed focus-visible:border-[var(--brand)]"
            spellCheck={false}
          />
          {error ? (
            <p className="rounded-lg bg-[var(--rose-soft)] px-2.5 py-1.5 text-[11px] text-[var(--rose)]">{error}</p>
          ) : null}
          <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
            <p className="text-[10.5px] text-[var(--ink-3)]">
              {policy.data?.policy ? "已应用自定义桶策略" : "当前未设置自定义桶策略"}
            </p>
            <Button size="sm" className="h-9 rounded-[10px] px-3.5" onClick={() => void save()} disabled={saving || !text.trim()}>
              <SaveIcon className="size-3.5" />
              {saving ? "保存中…" : "保存策略"}
            </Button>
          </div>
        </div>
      )}
    </Panel>
  )
}

/* ───────────────────────── 生命周期 ───────────────────────── */

const TRANSITION_CLASSES = [
  { value: "STANDARD_IA", label: "标准不频繁访问（STANDARD_IA）" },
  { value: "ONEZONE_IA", label: "单区不频繁访问（ONEZONE_IA）" },
  { value: "GLACIER_IR", label: "归档即时检索（GLACIER_IR）" },
  { value: "GLACIER", label: "归档（GLACIER）" },
  { value: "DEEP_ARCHIVE", label: "深度归档（DEEP_ARCHIVE）" },
]

function normalizeTransitions(rule: LifecycleRule): LifecycleTransition[] {
  if (rule.transitions && rule.transitions.length > 0) return rule.transitions
  if (rule.transition_days && rule.transition_days > 0) {
    return [{ days: Number(rule.transition_days), storage_class: "GLACIER" }]
  }
  return []
}

const EMPTY_RULE: LifecycleRule = {
  prefix: "",
  expire_days: 0,
  expire_date: null,
  abort_multipart_days: 0,
  noncurrent_expire_days: 0,
  transition_days: 0,
  transitions: [],
  tag_key: null,
  tag_value: null,
}

function LifecycleTab({ bucket }: { bucket: string }) {
  const lc = useAsync(() => bucketApi.lifecycle(bucket), [bucket])
  const [rules, setRules] = React.useState<LifecycleRule[]>([])
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    setRules(
      (lc.data?.rules ?? []).map((r) => ({
        ...r,
        transitions: normalizeTransitions(r),
      })),
    )
  }, [lc.data])

  const update = (i: number, patch: Partial<LifecycleRule>) =>
    setRules((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  const updateTransition = (i: number, ti: number, patch: Partial<LifecycleTransition>) =>
    setRules((prev) =>
      prev.map((r, j) =>
        j === i
          ? {
              ...r,
              transitions: (r.transitions ?? []).map((t, tj) => (tj === ti ? { ...t, ...patch } : t)),
            }
          : r,
      ),
    )

  const addTransition = (i: number) =>
    setRules((prev) =>
      prev.map((r, j) =>
        j === i
          ? { ...r, transitions: [...(r.transitions ?? []), { days: 30, storage_class: "GLACIER" }] }
          : r,
      ),
    )

  const removeTransition = (i: number, ti: number) =>
    setRules((prev) =>
      prev.map((r, j) =>
        j === i ? { ...r, transitions: (r.transitions ?? []).filter((_, tj) => tj !== ti) } : r,
      ),
    )

  const save = async () => {
    setSaving(true)
    try {
      await bucketApi.setLifecycle(
        bucket,
        rules.map((r) => {
          const transitions = (r.transitions ?? [])
            .map((t) => ({ days: Number(t.days) || 0, storage_class: t.storage_class }))
            .filter((t) => t.days > 0)
          const glacier = transitions.find((t) => t.storage_class === "GLACIER")
          return {
            ...r,
            expire_days: Number(r.expire_days) || 0,
            abort_multipart_days: Number(r.abort_multipart_days) || 0,
            noncurrent_expire_days: Number(r.noncurrent_expire_days) || 0,
            transition_days: glacier?.days ?? 0,
            transitions,
            expire_date: r.expire_date || null,
          }
        }),
      )
      toast.success("生命周期规则已保存")
      lc.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  if (lc.initialLoading) return <LoadingRows rows={3} />
  if (lc.error) return <ErrorState error={lc.error} onRetry={lc.reload} />

  return (
    <div className="flex flex-col gap-3.5">
      <SectionTitle
        title="生命周期规则"
        description="后台按小时自动执行过期清理、历史版本清理、分片清理与存储层级转换。"
        actions={
          <Button size="sm" variant="outline" className="h-9 rounded-[10px]" onClick={() => setRules((p) => [...p, { ...EMPTY_RULE }])}>
            <PlusIcon className="size-3.5" />
            添加规则
          </Button>
        }
      />

      {rules.length === 0 ? (
        <EmptyState
          title="还没有生命周期规则"
          hint="添加一条规则后，后台会按小时自动执行过期清理、版本清理与存储层级转换。"
          icon={<ClockIcon className="size-4" />}
          action={
            <Button size="sm" variant="outline" className="h-9 rounded-[10px]" onClick={() => setRules([{ ...EMPTY_RULE }])}>
              <PlusIcon className="size-3.5" />
              添加第一条规则
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          {rules.map((rule, i) => (
            <Panel
              key={rule.id ?? i}
              title={`规则 ${i + 1}${rule.prefix ? ` · ${rule.prefix}` : ""}`}
              icon={<ClockIcon className="size-3.5" />}
              extra={
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-7 rounded-lg text-[var(--rose)] hover:text-[var(--rose)]"
                  onClick={() => setRules((p) => p.filter((_, j) => j !== i))}
                >
                  <Trash2Icon className="size-3.5" />
                  移除
                </Button>
              }
            >
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <FormInput
                  label="前缀"
                  value={rule.prefix}
                  onChange={(v) => update(i, { prefix: v })}
                  placeholder="留空 = 整个桶"
                  className="font-mono text-xs"
                />
                <FormInput
                  label="过期天数"
                  value={rule.expire_days ? String(rule.expire_days) : ""}
                  onChange={(v) => update(i, { expire_days: Number(v) || 0 })}
                  type="number"
                  placeholder="不启用"
                />
                <DatePicker
                  label="过期日期（UTC）"
                  value={rule.expire_date ?? ""}
                  onChange={(v) => update(i, { expire_date: v || null })}
                  placeholder="不启用"
                />
                <FormInput
                  label="未完成分片清理（天）"
                  value={rule.abort_multipart_days ? String(rule.abort_multipart_days) : ""}
                  onChange={(v) => update(i, { abort_multipart_days: Number(v) || 0 })}
                  type="number"
                  placeholder="不启用"
                />
                <FormInput
                  label="历史版本过期（天）"
                  value={rule.noncurrent_expire_days ? String(rule.noncurrent_expire_days) : ""}
                  onChange={(v) => update(i, { noncurrent_expire_days: Number(v) || 0 })}
                  type="number"
                  placeholder="不启用"
                />
                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-[var(--ink-2)]">标签匹配（键 / 值）</span>
                  <div className="flex gap-2">
                    <Input
                      value={rule.tag_key ?? ""}
                      placeholder="键"
                      onChange={(e) => update(i, { tag_key: e.target.value || null })}
                      className="h-10 min-w-0 flex-1 rounded-[10px] font-mono text-xs md:h-9"
                    />
                    <Input
                      value={rule.tag_value ?? ""}
                      placeholder="值"
                      onChange={(e) => update(i, { tag_value: e.target.value || null })}
                      className="h-10 min-w-0 flex-1 rounded-[10px] font-mono text-xs md:h-9"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-3.5 rounded-2xl border border-[var(--line)] bg-[var(--surface-2)]/70 p-3.5">
                <div className="mb-2.5 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-[12px] font-medium text-[var(--ink-2)]">存储层级转换</p>
                    <p className="mt-0.5 text-[10.5px] leading-4 text-[var(--ink-3)]">
                      对象达到设定天数后按顺序转为更冷层级（只升级不降级），可配置多级转换。
                    </p>
                  </div>
                  <Button size="xs" variant="outline" className="h-7 rounded-lg" onClick={() => addTransition(i)}>
                    <PlusIcon className="size-3" />
                    添加转换层级
                  </Button>
                </div>
                {(rule.transitions ?? []).length === 0 ? (
                  <p className="rounded-lg border border-dashed border-[var(--line)] px-2.5 py-2 text-[11px] text-[var(--ink-3)]">
                    未配置存储层级转换
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {(rule.transitions ?? []).map((t, ti) => (
                      <div key={ti} className="grid gap-2 sm:grid-cols-[1fr_140px_auto] sm:items-end">
                        <FormSelect
                          label="目标存储类"
                          value={t.storage_class}
                          onChange={(v) => updateTransition(i, ti, { storage_class: v })}
                          options={TRANSITION_CLASSES}
                        />
                        <FormInput
                          label="天数"
                          value={t.days ? String(t.days) : ""}
                          onChange={(v) => updateTransition(i, ti, { days: Number(v) || 0 })}
                          type="number"
                          min="1"
                          placeholder="30"
                        />
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="移除转换层级"
                          className="mb-0.5 text-[var(--rose)] hover:text-[var(--rose)]"
                          onClick={() => removeTransition(i, ti)}
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Panel>
          ))}
        </div>
      )}

      <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--line)] bg-[var(--card)]/90 px-3.5 py-2.5 shadow-[var(--shadow-lift)] backdrop-blur-md">
        <p className="text-[11px] text-[var(--ink-3)]">
          {rules.length > 0 ? `共 ${rules.length} 条规则 · 保存后按小时自动执行` : "暂无规则，添加后可保存"}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-9 rounded-[10px]" onClick={() => lc.reload()}>
            <RefreshCwIcon className="size-3.5" />
            重新载入
          </Button>
          <Button size="sm" className="h-9 rounded-[10px] px-3.5" onClick={() => void save()} disabled={saving}>
            <SaveIcon className="size-3.5" />
            {saving ? "保存中…" : "保存规则"}
          </Button>
        </div>
      </div>
    </div>
  )
}

/* ───────────────────────── 高级 ───────────────────────── */

const MULTIPART_PAGE_SIZE = 10

function AdvancedTab({ bucket }: { bucket: string }) {
  const cfg = useAsync(() => bucketApi.config(bucket), [bucket])
  const [uploadPage, setUploadPage] = React.useState(0)
  const uploads = useAsync(
    () => bucketApi.multipartUploads(bucket, MULTIPART_PAGE_SIZE, uploadPage * MULTIPART_PAGE_SIZE),
    [bucket, uploadPage],
  )
  const [form, setForm] = React.useState<BucketConfig | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [notificationSecret, setNotificationSecret] = React.useState("")
  const [restoreConflict, setRestoreConflict] = React.useState<"skip" | "overwrite">("skip")
  const [restoreSource, setRestoreSource] = React.useState({ bucket: "", key: "" })
  const restoreInput = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    if (cfg.data) setForm(cfg.data)
  }, [cfg.data])

  if (cfg.error) return <ErrorState error={cfg.error} onRetry={cfg.reload} />
  if (cfg.initialLoading || !form) return <LoadingRows rows={5} />

  const save = async (patch: Partial<BucketConfig>) => {
    setSaving(true)
    try {
      await bucketApi.setConfig(bucket, patch)
      toast.success("配置已保存")
      cfg.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  const website = form.website ?? {}
  const replication = form.replication ?? {}
  const notification = form.notification ?? {}
  const notificationType = notification.type ?? "webhook"
  const inventory = form.inventory ?? {}
  const logging = form.logging ?? {}

  const saveNotification = async () => {
    setSaving(true)
    try {
      const body: Record<string, unknown> = {
        type: notificationType,
        events: notification.events ?? [],
        prefix: notification.prefix ?? "",
        suffix: notification.suffix ?? "",
      }
      if (notificationType === "webhook") {
        body.url = notification.url ?? ""
        if (notificationSecret) body.secret = notificationSecret
      } else if (notificationType === "redis") {
        body.channel = notification.channel ?? ""
      }
      await bucketApi.setConfig(bucket, {
        notification: body as unknown as BucketConfig["notification"],
      })
      setNotificationSecret("")
      toast.success("配置已保存")
      cfg.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionTitle title="站点与事件" description="静态网站、跨桶复制、事件通知、访问日志与清单导出。" />
      <div className="grid gap-3.5 lg:grid-cols-2">
        <Panel title="静态网站" icon={<GlobeIcon className="size-3.5" />}>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] px-3 py-2.5">
              <span className="text-[12px] font-medium text-[var(--ink-2)]">启用</span>
              <Switch
                checked={!!website.enabled}
                onCheckedChange={(v) => setForm({ ...form, website: { ...website, enabled: v } })}
              />
            </div>
            <FormInput
              label="首页文档"
              value={website.index ?? ""}
              onChange={(v) => setForm({ ...form, website: { ...website, index: v } })}
              placeholder="index.html"
              className="font-mono text-xs"
            />
            <FormInput
              label="错误文档"
              value={website.error ?? ""}
              onChange={(v) => setForm({ ...form, website: { ...website, error: v } })}
              placeholder="404.html"
              className="font-mono text-xs"
            />
            <Button size="sm" className="self-start" disabled={saving} onClick={() => void save({ website: form.website })}>
              保存
            </Button>
          </div>
        </Panel>

        <Panel title="跨桶复制" icon={<GitBranchIcon className="size-3.5" />}>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] px-3 py-2.5">
              <span className="text-[12px] font-medium text-[var(--ink-2)]">启用</span>
              <Switch
                checked={!!replication.enabled}
                onCheckedChange={(v) => setForm({ ...form, replication: { ...replication, enabled: v } })}
              />
            </div>
            <FormInput
              label="目标桶"
              value={replication.target_bucket ?? ""}
              onChange={(v) => setForm({ ...form, replication: { ...replication, target_bucket: v } })}
              placeholder="backup-bucket"
              className="font-mono text-xs"
            />
            <FormInput
              label="目标前缀"
              value={replication.prefix ?? ""}
              onChange={(v) => setForm({ ...form, replication: { ...replication, prefix: v } })}
              placeholder="replica/"
              className="font-mono text-xs"
            />
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] px-3 py-2.5">
              <span className="text-[12px] font-medium text-[var(--ink-2)]">同步删除</span>
              <Switch
                checked={!!replication.delete_sync}
                onCheckedChange={(v) => setForm({ ...form, replication: { ...replication, delete_sync: v } })}
              />
            </div>
            <Button size="sm" className="self-start" disabled={saving} onClick={() => void save({ replication: form.replication })}>
              保存
            </Button>
          </div>
        </Panel>

        <Panel title="事件通知" icon={<BellIcon className="size-3.5" />}>
          <div className="flex flex-col gap-3">
            <FormSelect
              label="目标类型"
              value={notificationType}
              onChange={(v) =>
                setForm({ ...form, notification: { ...notification, type: v as "webhook" | "redis" | "log" } })
              }
              options={[
                { value: "webhook", label: "Webhook（HTTP POST，支持签名）" },
                { value: "redis", label: "Redis Pub/Sub 频道" },
                { value: "log", label: "写入服务日志" },
              ]}
            />
            {notificationType === "webhook" ? (
              <>
                <FormInput
                  label="Webhook 地址"
                  value={notification.url ?? ""}
                  onChange={(v) => setForm({ ...form, notification: { ...notification, url: v } })}
                  placeholder="https://example.com/hook"
                  className="font-mono text-xs"
                />
                <FormInput
                  label="签名密钥（可选）"
                  value={notificationSecret}
                  onChange={setNotificationSecret}
                  type="password"
                  placeholder={notification.has_secret ? "已配置，留空则不修改" : "未配置（不签名）"}
                />
                <p className="-mt-1 text-[10.5px] leading-5 text-[var(--ink-3)]">
                  设置后请求头附带 X-Vaultine-Signature: sha256=&lt;HMAC-SHA256(secret, body)&gt;。
                </p>
              </>
            ) : notificationType === "redis" ? (
              <>
                <FormInput
                  label="Redis Channel"
                  value={notification.channel ?? ""}
                  onChange={(v) => setForm({ ...form, notification: { ...notification, channel: v } })}
                  placeholder="vaultine:events"
                  className="font-mono text-xs"
                />
                <p className="-mt-1 text-[10.5px] leading-5 text-[var(--ink-3)]">
                  事件 JSON 会通过 Redis PUBLISH 发布到该频道，需要服务端配置 REDIS_URL。
                </p>
              </>
            ) : (
              <p className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-[11px] leading-5 text-[var(--ink-3)]">
                事件会写入服务日志（logs/app.log 与控制台日志面板），适合本地调试与审计留痕。
              </p>
            )}
            <FormInput
              label="事件（逗号分隔）"
              value={(notification.events ?? []).join(",")}
              onChange={(v) =>
                setForm({
                  ...form,
                  notification: {
                    ...notification,
                    events: v
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  },
                })
              }
              placeholder="put,delete 或 ObjectCreated,ObjectRemoved"
              className="font-mono text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <FormInput
                label="前缀过滤"
                value={notification.prefix ?? ""}
                onChange={(v) => setForm({ ...form, notification: { ...notification, prefix: v } })}
                className="font-mono text-xs"
              />
              <FormInput
                label="后缀过滤"
                value={notification.suffix ?? ""}
                onChange={(v) => setForm({ ...form, notification: { ...notification, suffix: v } })}
                className="font-mono text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={saving} onClick={() => void saveNotification()}>
                保存
              </Button>
              {form.notification ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-[var(--rose)] hover:text-[var(--rose)]"
                  disabled={saving}
                  onClick={() => {
                    setNotificationSecret("")
                    void save({ notification: null })
                  }}
                >
                  清除通知配置
                </Button>
              ) : null}
            </div>
          </div>
        </Panel>

        <Panel title="服务端访问日志" icon={<FileSpreadsheetIcon className="size-3.5" />}>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] px-3 py-2.5">
              <span className="text-[12px] font-medium text-[var(--ink-2)]">启用 S3 访问日志</span>
              <Switch
                checked={!!logging.enabled}
                onCheckedChange={(v) => setForm({ ...form, logging: { ...logging, enabled: v } })}
              />
            </div>
            <FormInput
              label="目标桶"
              value={logging.target_bucket ?? ""}
              onChange={(v) => setForm({ ...form, logging: { ...logging, target_bucket: v } })}
              placeholder="logging-bucket"
              className="font-mono text-xs"
            />
            <FormInput
              label="目标前缀"
              value={logging.target_prefix ?? ""}
              onChange={(v) => setForm({ ...form, logging: { ...logging, target_prefix: v } })}
              placeholder="logs/"
              className="font-mono text-xs"
            />
            <p className="text-[10.5px] leading-5 text-[var(--ink-3)]">
              每个发往本桶的 S3 请求会以 JSON 行写入目标桶（含来源 IP、请求方法、资源、状态码与耗时），可通过 S3 的 Bucket Logging 接口或控制台管理。
            </p>
            <Button
              size="sm"
              className="self-start"
              disabled={saving}
              onClick={() =>
                void save({
                  logging: logging.enabled
                    ? {
                        enabled: true,
                        target_bucket: logging.target_bucket ?? "",
                        target_prefix: logging.target_prefix ?? "",
                      }
                    : null,
                })
              }
            >
              保存
            </Button>
          </div>
        </Panel>

        <Panel title="Inventory 清单" icon={<FileSpreadsheetIcon className="size-3.5" />}>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] px-3 py-2.5">
              <span className="text-[12px] font-medium text-[var(--ink-2)]">启用</span>
              <Switch
                checked={!!inventory.enabled}
                onCheckedChange={(v) => setForm({ ...form, inventory: { ...inventory, enabled: v } })}
              />
            </div>
            <FormInput
              label="目标桶"
              value={inventory.target_bucket ?? ""}
              onChange={(v) => setForm({ ...form, inventory: { ...inventory, target_bucket: v } })}
              className="font-mono text-xs"
            />
            <FormInput
              label="目标前缀"
              value={inventory.prefix ?? ""}
              onChange={(v) => setForm({ ...form, inventory: { ...inventory, prefix: v } })}
              placeholder="inventory/"
              className="font-mono text-xs"
            />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={saving} onClick={() => void save({ inventory: form.inventory })}>
                保存
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void bucketApi
                    .runInventory(bucket)
                    .then(() => toast.success("清单已生成"))
                    .catch((e) => toast.error(e.message))
                }
              >
                <FileSpreadsheetIcon className="size-3.5" />
                立即生成
              </Button>
            </div>
          </div>
        </Panel>
      </div>

      <SectionTitle title="备份与恢复" description="导出整桶备份、从 ZIP 恢复，以及处理未完成的分片上传。" />

      <Panel title="备份与恢复" icon={<DownloadIcon className="size-3.5" />}>
        <div className="flex flex-col gap-3">
          <Button
            variant="outline"
            className="self-start"
            onClick={() =>
              void bucketApi
                .backup(bucket)
                .then(() => toast.success("备份已开始下载"))
                .catch((e) => toast.error(e.message))
            }
          >
            <DownloadIcon className="size-4" />
            下载整桶备份
          </Button>
          <Separator />
          <div className="flex flex-col gap-3">
            <p className="text-[12px] font-medium text-[var(--ink-2)]">从 ZIP 恢复</p>
            <div className="flex flex-wrap items-end gap-2">
              <FormSelect
                className="w-40"
                label="冲突处理"
                value={restoreConflict}
                onChange={(v) => setRestoreConflict(v as "skip" | "overwrite")}
                options={[
                  { label: "冲突跳过", value: "skip" },
                  { label: "冲突覆盖", value: "overwrite" },
                ]}
              />
              <input
                ref={restoreInput}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  const id = toast.loading("正在恢复 ZIP…")
                  void bucketApi
                    .restoreZip(bucket, file, restoreConflict)
                    .then((r) => {
                      toast.success(`已恢复 ${r.restored} 个对象，跳过 ${r.skipped} 个`, { id })
                      if (restoreInput.current) restoreInput.current.value = ""
                    })
                    .catch((err) => toast.error(err instanceof Error ? err.message : "恢复失败", { id }))
                }}
              />
              <Button variant="outline" size="sm" className="h-10 rounded-[10px]" onClick={() => restoreInput.current?.click()}>
                上传 ZIP 恢复
              </Button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <FormInput
                label="源桶"
                className="w-40 font-mono text-xs"
                value={restoreSource.bucket}
                onChange={(v) => setRestoreSource({ ...restoreSource, bucket: v })}
                placeholder="source-bucket"
              />
              <FormInput
                label="源 ZIP 对象 key"
                className="min-w-48 flex-1 font-mono text-xs"
                value={restoreSource.key}
                onChange={(v) => setRestoreSource({ ...restoreSource, key: v })}
                placeholder="backups/data.zip"
              />
              <Button
                variant="outline"
                size="sm"
                className="h-10 rounded-[10px]"
                disabled={!restoreSource.bucket || !restoreSource.key}
                onClick={() => {
                  const id = toast.loading("正在从对象恢复…")
                  void bucketApi
                    .restoreFromObject(bucket, {
                      source_bucket: restoreSource.bucket,
                      source_key: restoreSource.key,
                      conflict: restoreConflict,
                    })
                    .then((r) => toast.success(`已恢复 ${r.restored} 个对象，跳过 ${r.skipped} 个`, { id }))
                    .catch((err) => toast.error(err instanceof Error ? err.message : "恢复失败", { id }))
                }}
              >
                从桶内 ZIP 对象恢复
              </Button>
            </div>
          </div>
          <Separator />
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-medium text-[var(--ink-2)]">未完成的分片上传</p>
              <Button variant="ghost" size="xs" onClick={uploads.reload}>
                刷新
              </Button>
            </div>
            {(uploads.data?.items.length ?? 0) === 0 ? (
              <p className="text-[12px] text-[var(--ink-3)]">没有未完成的分片上传</p>
            ) : (
              <>
                {uploads.data?.items.map((u) => (
                  <div
                    key={u.upload_id}
                    className="flex items-center gap-2 rounded-xl border border-[var(--line)] p-2 text-[11.5px]"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{u.key}</span>
                    <span className="text-[10.5px] text-[var(--ink-3)]">{formatDateTime(u.created_at)}</span>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-[var(--rose)] hover:text-[var(--rose)]"
                      onClick={() =>
                        void bucketApi
                          .abortMultipart(bucket, u.upload_id)
                          .then(() => {
                            toast.success("已放弃分片上传")
                            uploads.reload()
                          })
                          .catch((e) => toast.error(e.message))
                      }
                    >
                      放弃
                    </Button>
                  </div>
                ))}
                <PaginationBar
                  page={uploadPage}
                  pageSize={MULTIPART_PAGE_SIZE}
                  total={uploads.data?.total ?? 0}
                  onPageChange={setUploadPage}
                  className="mt-1"
                />
              </>
            )}
          </div>
        </div>
      </Panel>

      <CorsCard bucket={bucket} cors={form.cors ?? []} onSaved={() => cfg.reload()} />
    </div>
  )
}

function BellIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className}>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function CorsCard({ bucket, cors, onSaved }: { bucket: string; cors: BucketConfig["cors"]; onSaved: () => void }) {
  const [text, setText] = React.useState("")
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    setText(cors && cors.length > 0 ? JSON.stringify(cors, null, 2) : "")
  }, [cors])

  const save = async () => {
    setSaving(true)
    try {
      const parsed = text.trim() ? JSON.parse(text) : null
      await bucketApi.setConfig(bucket, { cors: parsed })
      toast.success("CORS 已保存")
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败（请检查 JSON 格式）")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Panel title="CORS 规则" icon={<GlobeIcon className="size-3.5" />}>
      <div className="flex flex-col gap-3">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={`[\n  {\n    "allowed_origins": ["https://example.com"],\n    "allowed_methods": ["GET", "PUT"],\n    "allowed_headers": ["*"],\n    "max_age_secs": 3600\n  }\n]`}
          className="h-56 resize-none rounded-xl font-mono text-[11px] leading-relaxed"
          spellCheck={false}
        />
        <Button className="self-start" onClick={() => void save()} disabled={saving}>
          <SaveIcon className="size-4" />
          保存 CORS
        </Button>
      </div>
    </Panel>
  )
}
