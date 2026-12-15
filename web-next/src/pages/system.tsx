import * as React from "react"
import { toast } from "sonner"
import { ActivityIcon, ArrowRightIcon, BellIcon, ClockIcon, DownloadIcon, KeyRoundIcon, PlayIcon, RefreshCwIcon, SaveIcon, ServerIcon, ShieldCheckIcon, WorkflowIcon } from "lucide-react"
import { CopyButton } from "@/components/common/copy-button"
import { PageHeader, SectionTitle } from "@/components/common/page-header"
import { EmptyBlock, ErrorBlock, LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAuth } from "@/context/auth"
import { useAsync } from "@/hooks/use-async"
import { admin, batchJobs, buckets as bucketApi, migrations, type SystemSettings } from "@/lib/api"
import { formatBytes, formatDateTime, formatDuration, formatNumber, formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"

const LOG_LEVELS = [
  { label: "全部级别", value: "all" },
  { label: "debug", value: "debug" },
  { label: "info", value: "info" },
  { label: "warn", value: "warn" },
  { label: "error", value: "error" },
]

const QUEUE_STATUS = [
  { label: "全部", value: "all" },
  { label: "待重试", value: "pending" },
  { label: "失败", value: "failed" },
  { label: "已完成", value: "done" },
]

export function SystemPage() {
  const { isAdmin } = useAuth()

  if (!isAdmin) {
    return <EmptyBlock icon={<ServerIcon />} title="需要管理员权限" />
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="运维"
        title="系统"
        description="服务健康状态、运行参数与维护工具。"
        icon={<ServerIcon className="size-5" />}
      />

      <Tabs defaultValue="health" className="gap-5">
        <TabsList className="w-full justify-start max-sm:h-auto max-sm:flex-wrap max-sm:gap-y-0.5 max-sm:overflow-visible sm:no-scrollbar sm:overflow-x-auto sm:overflow-y-hidden sm:w-fit [&>[data-slot=tabs-trigger]]:flex-none">
          <TabsTrigger value="health">
            <ActivityIcon className="size-3.5" />
            健康
          </TabsTrigger>
          <TabsTrigger value="settings">
            <ServerIcon className="size-3.5" />
            设置
          </TabsTrigger>
          <TabsTrigger value="maintenance">
            <WorkflowIcon className="size-3.5" />
            维护
          </TabsTrigger>
          <TabsTrigger value="encryption">
            <KeyRoundIcon className="size-3.5" />
            加密
          </TabsTrigger>
          <TabsTrigger value="migrate">
            <ArrowRightIcon className="size-3.5" />
            迁移
          </TabsTrigger>
          <TabsTrigger value="jobs">
            <ClockIcon className="size-3.5" />
            任务
          </TabsTrigger>
          <TabsTrigger value="logs">
            <BellIcon className="size-3.5" />
            日志
          </TabsTrigger>
        </TabsList>

        <TabsContent value="health">
          <HealthTab />
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab />
        </TabsContent>
        <TabsContent value="maintenance">
          <MaintenanceTab />
        </TabsContent>
        <TabsContent value="encryption">
          <EncryptionTab />
        </TabsContent>
        <TabsContent value="migrate">
          <MigrateTab />
        </TabsContent>
        <TabsContent value="jobs">
          <JobsTab />
        </TabsContent>
        <TabsContent value="logs">
          <LogsTab />
        </TabsContent>
      </Tabs>
    </div>
  )
}

/* ───────────────────────── 健康 ───────────────────────── */

function HealthTab() {
  const health = useAsync(() => admin.health(), [])
  const update = useAsync(() => admin.updateCheck(), [])

  if (health.initialLoading) return <LoadingRows rows={4} />
  if (health.error) return <ErrorBlock error={health.error} onRetry={health.reload} />
  const h = health.data
  if (!h) return null

  const diskUsed = h.disk_total - h.disk_free

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatusTile
          title="PostgreSQL"
          ok={h.pg}
          detail={`${h.pg_latency_ms} ms`}
          hint="主数据库连接延迟"
        />
        <StatusTile
          title="Redis"
          ok={h.redis}
          detail={h.redis_configured ? "已配置" : "未配置"}
          hint={h.redis_configured ? "缓存加速已启用" : "未设置 REDIS_URL，仅使用 PostgreSQL"}
        />
        <StatusTile title="版本" ok detail={h.version} hint="当前运行版本" />
        <StatusTile title="运行时长" ok detail={formatDuration(h.uptime_secs)} hint="自上次启动以来" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>磁盘</CardTitle>
            <CardDescription>数据目录所在分区的空间占用</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col justify-center gap-3">
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-muted-foreground">已用</span>
              <span className="num text-[13px]">
                {formatBytes(diskUsed)} / {formatBytes(h.disk_total)} ·{" "}
                <span className="font-medium text-foreground">{h.disk_pct}%</span>
              </span>
            </div>
            <Progress
              value={h.disk_pct}
              className="[&>[data-slot=progress-track]]:h-2 [&_[data-slot=progress-indicator]]:bg-brand"
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>数据规模</CardTitle>
            <CardDescription>当前实例内的存储桶与对象统计</CardDescription>
          </CardHeader>
          <CardContent className="grid flex-1 grid-cols-3 content-center gap-3">
            <div className="rounded-lg bg-muted/50 px-3 py-2.5">
              <p className="text-xs text-muted-foreground">存储桶</p>
              <p className="mt-1 font-heading text-lg font-semibold num">{formatNumber(h.buckets)}</p>
            </div>
            <div className="rounded-lg bg-muted/50 px-3 py-2.5">
              <p className="text-xs text-muted-foreground">对象</p>
              <p className="mt-1 font-heading text-lg font-semibold num">{formatNumber(h.objects)}</p>
            </div>
            <div className="rounded-lg bg-muted/50 px-3 py-2.5">
              <p className="text-xs text-muted-foreground">用量</p>
              <p className="mt-1 font-heading text-lg font-semibold num">{formatBytes(h.total_bytes)}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div className="space-y-1">
            <CardTitle>版本更新</CardTitle>
            <CardDescription>检查上游仓库是否有新的提交</CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={update.reload} disabled={update.loading}>
            <RefreshCwIcon className={cn("size-3.5", update.loading && "animate-spin")} />
            检查更新
          </Button>
        </CardHeader>
        <CardContent>
          {update.loading ? (
            <p className="text-sm text-muted-foreground">正在查询…</p>
          ) : update.error ? (
            <p className="text-sm text-destructive">{update.error.message}</p>
          ) : update.data?.error ? (
            <p className="text-sm text-muted-foreground">{update.data.error}</p>
          ) : update.data?.update_available ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge>有新版本</Badge>
              <span className="font-mono text-xs">{update.data.latest_sha?.slice(0, 8)}</span>
              {update.data.html_url ? (
                <a
                  href={update.data.html_url}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-4"
                >
                  查看提交
                </a>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">已是最新版本</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function StatusTile({ title, ok, detail, hint }: { title: string; ok: boolean; detail: string; hint?: string }) {
  return (
    <div className="group relative overflow-hidden rounded-xl border border-border/70 bg-card p-4 shadow-card card-lift">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] font-medium text-muted-foreground">{title}</p>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium",
            ok ? "bg-success-soft text-success" : "bg-destructive/10 text-destructive",
          )}
        >
          <span className={cn("size-1.5 rounded-full", ok ? "bg-success" : "bg-destructive")} />
          {ok ? "正常" : "异常"}
        </span>
      </div>
      <p className="mt-2.5 font-heading text-[22px] leading-none font-semibold tracking-tight num">{detail}</p>
      <div className="mt-2 min-h-4 text-xs text-muted-foreground">{hint}</div>
    </div>
  )
}

/* ───────────────────────── 设置 ───────────────────────── */

function SettingsTab() {
  const settings = useAsync(() => admin.settings(), [])
  const [form, setForm] = React.useState<SystemSettings | null>(null)
  const [oidcSecret, setOidcSecret] = React.useState("")
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    if (settings.data) setForm(settings.data)
  }, [settings.data])

  if (settings.initialLoading || !form) return <LoadingRows rows={6} />
  if (settings.error) return <ErrorBlock error={settings.error} onRetry={settings.reload} />

  const save = async (patch: Partial<SystemSettings>) => {
    setSaving(true)
    try {
      await admin.saveSettings(patch)
      toast.success("设置已保存")
      settings.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  const num = (v: string) => (v === "" ? 0 : Number(v))

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="border-border/70">
        <CardHeader>
          <CardTitle>存储</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel>存储前缀</FieldLabel>
              <Input
                value={form.storage_prefix}
                onChange={(e) => setForm({ ...form, storage_prefix: e.target.value })}
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel>分片大小（MB）</FieldLabel>
              <Input
                type="number"
                min={1}
                max={1024}
                value={form.multipart_part_size_mb}
                onChange={(e) => setForm({ ...form, multipart_part_size_mb: num(e.target.value) })}
              />
            </Field>
            <Field>
              <FieldLabel>虚拟主机域名</FieldLabel>
              <Input
                value={form.virtual_host_domain}
                onChange={(e) => setForm({ ...form, virtual_host_domain: e.target.value })}
                placeholder="s3.example.com"
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel>上传限速（MB/s，0 = 不限）</FieldLabel>
              <Input
                type="number"
                min={0}
                value={form.upload_rate_mbps}
                onChange={(e) => setForm({ ...form, upload_rate_mbps: num(e.target.value) })}
              />
            </Field>
            <Field>
              <FieldLabel>下载限速（MB/s，0 = 不限）</FieldLabel>
              <Input
                type="number"
                min={0}
                value={form.download_rate_mbps}
                onChange={(e) => setForm({ ...form, download_rate_mbps: num(e.target.value) })}
              />
            </Field>
            <Button className="self-start" disabled={saving} onClick={() => void save({
              storage_prefix: form.storage_prefix,
              multipart_part_size_mb: form.multipart_part_size_mb,
              virtual_host_domain: form.virtual_host_domain,
              upload_rate_mbps: form.upload_rate_mbps,
              download_rate_mbps: form.download_rate_mbps,
            })}>
              <SaveIcon className="size-4" />
              保存
            </Button>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card className="border-border/70">
        <CardHeader>
          <CardTitle>自动备份与告警</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel>备份间隔（小时，0 = 关闭）</FieldLabel>
              <Input
                type="number"
                min={0}
                value={form.backup_interval_hours}
                onChange={(e) => setForm({ ...form, backup_interval_hours: num(e.target.value) })}
              />
            </Field>
            <Field>
              <FieldLabel>备份目标桶</FieldLabel>
              <Input
                value={form.backup_target_bucket}
                onChange={(e) => setForm({ ...form, backup_target_bucket: e.target.value })}
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel>保留份数</FieldLabel>
              <Input
                type="number"
                min={1}
                value={form.backup_keep}
                onChange={(e) => setForm({ ...form, backup_keep: num(e.target.value) })}
              />
            </Field>
            <Field>
              <FieldLabel>告警 Webhook</FieldLabel>
              <Input
                value={form.alert_webhook_url}
                onChange={(e) => setForm({ ...form, alert_webhook_url: e.target.value })}
                className="font-mono text-xs"
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field>
                <FieldLabel>磁盘阈值（%）</FieldLabel>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={form.alert_disk_pct}
                  onChange={(e) => setForm({ ...form, alert_disk_pct: num(e.target.value) })}
                />
              </Field>
              <Field>
                <FieldLabel>配额阈值（%）</FieldLabel>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={form.alert_quota_pct}
                  onChange={(e) => setForm({ ...form, alert_quota_pct: num(e.target.value) })}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel>回收站保留天数（0 = 不自动清理）</FieldLabel>
              <Input
                type="number"
                min={0}
                value={form.recycle_retention_days}
                onChange={(e) => setForm({ ...form, recycle_retention_days: num(e.target.value) })}
              />
            </Field>
            <Field>
              <FieldLabel>巡检间隔（小时，0 = 关闭）</FieldLabel>
              <Input
                type="number"
                min={0}
                value={form.integrity_interval_hours}
                onChange={(e) => setForm({ ...form, integrity_interval_hours: num(e.target.value) })}
              />
            </Field>
            <Button className="self-start" disabled={saving} onClick={() => void save({
              backup_interval_hours: form.backup_interval_hours,
              backup_target_bucket: form.backup_target_bucket,
              backup_keep: form.backup_keep,
              alert_webhook_url: form.alert_webhook_url,
              alert_disk_pct: form.alert_disk_pct,
              alert_quota_pct: form.alert_quota_pct,
              recycle_retention_days: form.recycle_retention_days,
              integrity_interval_hours: form.integrity_interval_hours,
            })}>
              <SaveIcon className="size-4" />
              保存
            </Button>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card className="border-border/70 lg:col-span-2">
        <CardHeader>
          <CardTitle>单点登录（OIDC）</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup className="gap-4 sm:grid sm:grid-cols-2">
            <Field>
              <FieldLabel>Issuer</FieldLabel>
              <Input
                value={form.oidc_issuer}
                onChange={(e) => setForm({ ...form, oidc_issuer: e.target.value })}
                placeholder="https://idp.example.com"
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel>Client ID</FieldLabel>
              <Input
                value={form.oidc_client_id}
                onChange={(e) => setForm({ ...form, oidc_client_id: e.target.value })}
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel>Redirect URI</FieldLabel>
              <Input
                value={form.oidc_redirect_uri}
                onChange={(e) => setForm({ ...form, oidc_redirect_uri: e.target.value })}
                placeholder="https://storage.example.com/api/auth/oidc/callback"
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel>Client Secret</FieldLabel>
              <Input
                type="password"
                placeholder={form.oidc_has_secret ? "已配置，留空则不修改" : "未配置"}
                value={oidcSecret}
                onChange={(e) => setOidcSecret(e.target.value)}
              />
            </Field>
            <Button
              className="self-start sm:col-span-2"
              disabled={saving}
              onClick={() =>
                void save({
                  oidc_issuer: form.oidc_issuer,
                  oidc_client_id: form.oidc_client_id,
                  oidc_redirect_uri: form.oidc_redirect_uri,
                  ...(oidcSecret ? { oidc_client_secret: oidcSecret } : {}),
                })
              }
            >
              <SaveIcon className="size-4" />
              保存
            </Button>
          </FieldGroup>
        </CardContent>
      </Card>
    </div>
  )
}

/* ───────────────────────── 维护 ───────────────────────── */

function MaintenanceTab() {
  const integrity = useAsync(() => admin.integrity(), [])
  const [busy, setBusy] = React.useState<string | null>(null)
  const [cleanOrphans, setCleanOrphans] = React.useState(false)

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key)
    const id = toast.loading("正在执行…")
    try {
      await fn()
      toast.success(ok, { id })
      integrity.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "执行失败", { id })
    } finally {
      setBusy(null)
    }
  }

  const report = integrity.data?.report

  const actions = [
    {
      key: "lifecycle",
      title: "运行生命周期",
      desc: "立即执行一轮过期对象、分片与历史版本清理",
      fn: () => admin.runLifecycle(),
      ok: "生命周期已执行",
    },
    {
      key: "backup",
      title: "立即备份",
      desc: "配置 JSON 与各桶清单打包写入备份桶",
      fn: () => admin.runBackup(),
      ok: "备份已完成",
    },
    {
      key: "alerts",
      title: "检查告警",
      desc: "检查磁盘与桶配额是否超过阈值",
      fn: () => admin.checkAlerts(),
      ok: "告警检查完成",
    },
    {
      key: "recycle",
      title: "清理回收站",
      desc: "删除超过保留期的回收站对象",
      fn: () => admin.recycleCleanup(),
      ok: "回收站已清理",
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {actions.map((a) => (
          <Card key={a.key} className="border-border/70 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{a.title}</p>
                <p className="mt-1 text-sm text-muted-foreground">{a.desc}</p>
              </div>
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run(a.key, a.fn, a.ok)}>
                <PlayIcon className="size-3.5" />
                执行
              </Button>
            </div>
          </Card>
        ))}
      </div>

      <Card className="border-border/70">
        <CardHeader>
          <CardTitle>完整性巡检</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {report ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Metric label="检查对象" value={report.checked ?? 0} />
              <Metric label="缺失" value={report.missing_count ?? report.missing ?? 0} warn />
              <Metric label="大小不符" value={report.size_mismatch_count ?? report.size_mismatch ?? 0} warn />
              <Metric label="ETag 不符" value={report.etag_mismatch_count ?? report.etag_mismatch ?? 0} warn />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">还没有巡检报告</p>
          )}

          {integrity.data?.last_run_at ? (
            <p className="text-xs text-muted-foreground">上次巡检：{formatDateTime(integrity.data.last_run_at * 1000)}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Field orientation="horizontal" className="w-auto">
              <FieldLabel htmlFor="clean-orphans">清理孤儿文件</FieldLabel>
              <Switch id="clean-orphans" checked={cleanOrphans} onCheckedChange={setCleanOrphans} />
            </Field>
            <Button
              size="sm"
              disabled={busy !== null}
              onClick={() => void run("integrity", () => admin.runIntegrity(cleanOrphans), "巡检完成")}
            >
              <ShieldCheckIcon className="size-4" />
              立即巡检
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/70">
        <CardHeader>
          <CardTitle>导出配置</CardTitle>
        </CardHeader>
        <CardContent>
          <Button
            variant="outline"
            onClick={() =>
              void admin
                .exportConfig()
                .then(() => toast.success("已开始下载"))
                .catch((e) => toast.error(e.message))
            }
          >
            <DownloadIcon className="size-4" />
            导出配置
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}

function Metric({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-lg bg-muted/40 p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-lg font-semibold tabular-nums", warn && value > 0 && "text-destructive")}>
        {formatNumber(value)}
      </p>
    </div>
  )
}

/* ───────────────────────── 加密 ───────────────────────── */

function EncryptionTab() {
  const sse = useAsync(() => admin.sseStatus(), [])
  const [busy, setBusy] = React.useState(false)
  const [keyInfo, setKeyInfo] = React.useState<{ key_hex: string; key_version: number; warning: string } | null>(null)

  const rotate = async () => {
    setBusy(true)
    const id = toast.loading("正在轮换主密钥…")
    try {
      await admin.sseRotate()
      toast.success("轮换已开始", { id })
      sse.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "轮换失败", { id })
    } finally {
      setBusy(false)
    }
  }

  const exportKey = async () => {
    try {
      setKeyInfo(await admin.sseExportKey())
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "导出失败")
    }
  }

  if (sse.initialLoading) return <LoadingRows rows={3} />
  if (sse.error) return <ErrorBlock error={sse.error} onRetry={sse.reload} />
  const s = sse.data
  if (!s) return null

  const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div className="space-y-1">
            <CardTitle>SSE 主密钥</CardTitle>
            <CardDescription>
              包络加密：每个对象使用独立数据密钥（DEK），主密钥只负责包裹 DEK；轮换不会重写对象文件。
            </CardDescription>
          </div>
          <Badge variant={s.has_key ? "secondary" : "outline"} className="shrink-0">
            {s.has_key ? `主密钥 v${s.key_version}` : "未启用"}
          </Badge>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {s.rotating ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-muted-foreground">正在重新包裹数据密钥</span>
                <span className="num text-[13px]">
                  {formatNumber(s.done)} / {formatNumber(s.total)} · {pct}%
                </span>
              </div>
              <Progress
                value={pct}
                className="[&>[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-indicator]]:bg-brand"
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {s.finished_at ? `上次轮换完成于 ${formatRelative(s.finished_at)}` : "尚未轮换过主密钥"}
              {s.errors > 0 ? ` · ${s.errors} 个数据密钥处理失败` : ""}
            </p>
          )}

          {s.last_error ? (
            <Alert variant="destructive">
              <AlertDescription>{s.last_error}</AlertDescription>
            </Alert>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void rotate()} disabled={busy || s.rotating || !s.has_key}>
              <RefreshCwIcon className={cn("size-3.5", s.rotating && "animate-spin")} />
              轮换主密钥
            </Button>
            <Button size="sm" variant="outline" onClick={() => void exportKey()} disabled={!s.has_key}>
              <KeyRoundIcon className="size-3.5" />
              导出当前主密钥
            </Button>
          </div>

          {keyInfo ? (
            <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground">版本 {keyInfo.key_version}</p>
              <div className="flex items-center gap-2">
                <Input readOnly value={keyInfo.key_hex} className="font-mono text-xs" />
                <CopyButton value={keyInfo.key_hex} variant="outline" size="icon-sm" />
              </div>
              <Alert variant="destructive">
                <AlertDescription>{keyInfo.warning}</AlertDescription>
              </Alert>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}

/* ───────────────────────── 迁移 ───────────────────────── */

function MigrateTab() {
  const jobs = useAsync(() => migrations.list(), [])
  const bucketList = useAsync(() => bucketApi.list(), [])
  const [source, setSource] = React.useState("")
  const [target, setTarget] = React.useState("")
  const [includeVersions, setIncludeVersions] = React.useState(false)
  const [busy, setBusy] = React.useState(false)

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!source || !target) {
      toast.error("请选择源桶与目标桶")
      return
    }
    setBusy(true)
    try {
      await migrations.create(source, target, includeVersions)
      toast.success("迁移任务已创建")
      jobs.reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="border-border/70">
        <CardHeader>
          <CardTitle>整桶迁移</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel>源桶</FieldLabel>
                <Select
                  items={(bucketList.data ?? []).map((b) => ({ label: b.name, value: b.name }))}
                  value={source}
                  onValueChange={(v) => setSource(v as string)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="选择源桶" />
                  </SelectTrigger>
                  <SelectContent>
                    {bucketList.data?.map((b) => (
                      <SelectItem key={b.name} value={b.name}>
                        {b.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel>目标桶</FieldLabel>
                <Input
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder="target-bucket"
                  className="font-mono text-xs"
                />
              </Field>
            </div>
            <Field orientation="horizontal" className="w-auto">
              <FieldLabel htmlFor="inc-versions">包含历史版本</FieldLabel>
              <Switch id="inc-versions" checked={includeVersions} onCheckedChange={setIncludeVersions} />
            </Field>
            <Button type="submit" className="self-start" disabled={busy}>
              {busy ? "创建中…" : "开始迁移"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <SectionTitle title="迁移任务" />

      {jobs.initialLoading ? (
        <LoadingRows rows={3} />
      ) : jobs.error ? (
        <ErrorBlock error={jobs.error} onRetry={jobs.reload} />
      ) : (jobs.data?.items.length ?? 0) === 0 ? (
        <EmptyBlock icon={<ArrowRightIcon />} title="还没有迁移任务" />
      ) : (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>源 → 目标</TableHead>
                <TableHead className="w-28">状态</TableHead>
                <TableHead className="w-44">进度</TableHead>
                <TableHead className="hidden w-40 lg:table-cell">创建时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.data?.items.map((job) => {
                const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0
                return (
                  <TableRow key={job.id}>
                    <TableCell>
                      <span className="font-mono text-xs">
                        {job.source} → {job.target}
                      </span>
                      {job.include_versions ? (
                        <Badge variant="outline" className="ml-2">
                          含版本
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant={job.status === "done" ? "secondary" : job.status === "error" ? "destructive" : "outline"}>
                        {job.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <Progress value={pct} className="[&>[data-slot=progress-track]]:h-1" />
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {formatNumber(job.done)} / {formatNumber(job.total)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">
                      {formatRelative(job.created_at)}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  )
}

/* ───────────────────────── 任务 ───────────────────────── */

function JobsTab() {
  const jobs = useAsync(() => batchJobs.list(20), [])
  const [queueStatus, setQueueStatus] = React.useState("all")
  const queue = useAsync(
    () => admin.notificationQueue(queueStatus === "all" ? undefined : queueStatus, 100),
    [queueStatus],
  )

  return (
    <div className="flex flex-col gap-6">
      <SectionTitle title="批量任务" />
      {jobs.initialLoading ? (
        <LoadingRows rows={3} />
      ) : (jobs.data?.items.length ?? 0) === 0 ? (
        <EmptyBlock icon={<ClockIcon />} title="还没有批量任务" />
      ) : (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>类型</TableHead>
                <TableHead className="hidden md:table-cell">桶</TableHead>
                <TableHead className="w-28">状态</TableHead>
                <TableHead className="w-44">进度</TableHead>
                <TableHead className="hidden w-36 lg:table-cell">创建</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.data?.items.map((job) => {
                const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0
                return (
                  <TableRow key={job.id}>
                    <TableCell>
                      <span className="font-medium">{job.kind}</span>
                      {job.error_count > 0 ? (
                        <Badge variant="destructive" className="ml-2">
                          {job.error_count} 失败
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs md:table-cell">{job.bucket}</TableCell>
                    <TableCell>
                      <Badge variant={job.status === "done" ? "secondary" : job.status === "error" ? "destructive" : "outline"}>
                        {job.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <Progress value={pct} className="[&>[data-slot=progress-track]]:h-1" />
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {formatNumber(job.done)} / {formatNumber(job.total)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">
                      {formatRelative(job.created_at)}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      <SectionTitle
        title="通知重试队列"
       
        actions={
          <Select items={QUEUE_STATUS} value={queueStatus} onValueChange={(v) => setQueueStatus(v as string)}>
            <SelectTrigger size="sm" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部</SelectItem>
              <SelectItem value="pending">待重试</SelectItem>
              <SelectItem value="failed">失败</SelectItem>
              <SelectItem value="done">已完成</SelectItem>
            </SelectContent>
          </Select>
        }
      />

      {queue.initialLoading ? (
        <LoadingRows rows={3} />
      ) : (queue.data?.items.length ?? 0) === 0 ? (
        <EmptyBlock icon={<BellIcon />} title="队列为空" />
      ) : (
        <Card className="overflow-hidden border-border/70 p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>事件</TableHead>
                <TableHead className="hidden lg:table-cell">目标</TableHead>
                <TableHead className="w-24">尝试</TableHead>
                <TableHead className="w-28">状态</TableHead>
                <TableHead className="w-24 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {queue.data?.items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <p className="text-sm">{item.event}</p>
                    <p className="max-w-[260px] truncate text-[11px] text-muted-foreground">{item.last_error || item.url}</p>
                  </TableCell>
                  <TableCell className="hidden max-w-[220px] truncate font-mono text-xs lg:table-cell">
                    {item.bucket}/{item.key}
                  </TableCell>
                  <TableCell className="tabular-nums">{item.attempts}</TableCell>
                  <TableCell>
                    <Badge variant={item.status === "done" ? "secondary" : item.status === "failed" ? "destructive" : "outline"}>
                      {item.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={item.status === "done"}
                      onClick={() =>
                        void admin
                          .retryNotification(item.id)
                          .then(() => {
                            toast.success("已重试")
                            queue.reload()
                          })
                          .catch((e) => toast.error(e.message))
                      }
                    >
                      重试
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  )
}

/* ───────────────────────── 日志 ───────────────────────── */

function LogsTab() {
  const [level, setLevel] = React.useState("all")
  const logs = useAsync(() => admin.logs(level === "all" ? undefined : level, 300), [level])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Select items={LOG_LEVELS} value={level} onValueChange={(v) => setLevel(v as string)}>
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部级别</SelectItem>
            <SelectItem value="debug">debug</SelectItem>
            <SelectItem value="info">info</SelectItem>
            <SelectItem value="warn">warn</SelectItem>
            <SelectItem value="error">error</SelectItem>
          </SelectContent>
        </Select>
        <Button variant="outline" size="sm" onClick={logs.reload}>
          <RefreshCwIcon className="size-3.5" />
          刷新
        </Button>
        <span className="text-sm text-muted-foreground">缓冲 {formatNumber(logs.data?.total_buffered ?? 0)} 条</span>
      </div>

      {logs.initialLoading ? (
        <LoadingRows rows={6} />
      ) : logs.error ? (
        <ErrorBlock error={logs.error} onRetry={logs.reload} />
      ) : (
        <Card className="border-border/70 p-0">
          <ScrollArea className="h-[480px]">
            <div className="divide-y divide-border/50">
              {logs.data?.items.map((line, i) => (
                <motion.div
                  key={`${line.time}-${i}`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.2, delay: Math.min(i * 0.004, 0.2) }}
                  className="flex items-start gap-3 px-3 py-1.5 font-mono text-xs"
                >
                  <span className="shrink-0 text-muted-foreground">{formatDateTime(line.time)}</span>
                  <Badge
                    variant={line.level === "error" ? "destructive" : line.level === "warn" ? "outline" : "secondary"}
                    className="h-4 shrink-0 px-1 text-[10px] uppercase"
                  >
                    {line.level}
                  </Badge>
                  <span className="min-w-0 break-all">{line.message}</span>
                </motion.div>
              ))}
            </div>
          </ScrollArea>
        </Card>
      )}

      <p className="text-xs text-muted-foreground">{logs.data?.note}</p>
    </div>
  )
}
