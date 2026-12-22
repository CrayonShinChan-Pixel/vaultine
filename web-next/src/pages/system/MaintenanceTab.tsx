import * as React from "react"
import { DownloadIcon, FileJsonIcon, HistoryIcon, PlayIcon, RefreshCwIcon, ShieldCheckIcon, UploadIcon } from "lucide-react"
import { toast } from "sonner"

import { ConfirmDialog, ErrorState, PaginationBar, Panel, StatusChip } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { useAsync } from "@/hooks/use-async"
import { admin, type BackupVerifyResult } from "@/lib/api"
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

const PAGE_SIZE = 20
const RUNS_PAGE_SIZE = 10

type ImportResult = Awaited<ReturnType<typeof admin.importConfig>>

export function MaintenanceTab() {
  const settings = useAsync(() => admin.settings(), [])
  const integrity = useAsync(() => admin.integrity(), [])
  const [alertsPage, setAlertsPage] = React.useState(0)
  const [manifestPage, setManifestPage] = React.useState(0)
  const [runsPage, setRunsPage] = React.useState(0)
  const alerts = useAsync(
    () => admin.alertsHistory(PAGE_SIZE, alertsPage * PAGE_SIZE),
    [alertsPage],
  )
  const manifest = useAsync(
    () => admin.externalManifest(PAGE_SIZE, manifestPage * PAGE_SIZE),
    [manifestPage],
  )
  const runs = useAsync(
    () => admin.backupRuns(RUNS_PAGE_SIZE, runsPage * RUNS_PAGE_SIZE),
    [runsPage],
  )
  const [busy, setBusy] = React.useState<string | null>(null)
  const [cleanOrphans, setCleanOrphans] = React.useState(false)
  const [verifyResult, setVerifyResult] = React.useState<BackupVerifyResult | null>(null)
  const [pendingMode, setPendingMode] = React.useState<{ key: "read_only_mode" | "maintenance_mode"; value: boolean } | null>(null)
  const importInput = React.useRef<HTMLInputElement>(null)
  const [importCandidate, setImportCandidate] = React.useState<unknown | null>(null)
  const [importFileName, setImportFileName] = React.useState("")
  const [importPreview, setImportPreview] = React.useState<ImportResult | null>(null)
  const [importBusy, setImportBusy] = React.useState(false)

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key)
    const id = toast.loading("正在执行…")
    try {
      await fn()
      toast.success(ok, { id })
      integrity.reload()
      alerts.reload()
      manifest.reload()
      runs.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "执行失败", { id })
    } finally {
      setBusy(null)
    }
  }

  const restoreExternal = async (bucket: string, key: string) => {
    setBusy(`restore-${bucket}-${key}`)
    const id = toast.loading("正在从外部备份恢复…")
    try {
      await admin.restoreExternal(bucket, key)
      toast.success("已从外部备份恢复", { id })
      manifest.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "恢复失败", { id })
    } finally {
      setBusy(null)
    }
  }

  const verifyLatest = async () => {
    setBusy("verify")
    const id = toast.loading("正在校验最新备份…")
    try {
      const result = await admin.verifyBackup()
      setVerifyResult(result)
      if (result.ok) {
        toast.success(
          `备份校验通过（${result.entries} 个条目，${result.backup_buckets} 个桶配置${result.drift.length > 0 ? `，${result.drift.length} 项配置漂移` : ""}）`,
          { id },
        )
      } else {
        toast.warning(`备份校验发现问题：${result.errors[0] ?? "未知错误"}`, { id })
      }
      runs.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "校验失败", { id })
    } finally {
      setBusy(null)
    }
  }

  const onImportFile = async (file: File | undefined) => {
    if (!file) return
    setImportFileName(file.name)
    try {
      const parsed = JSON.parse(await file.text())
      setImportCandidate(parsed)
      setImportBusy(true)
      const preview = await admin.importConfig(parsed, true)
      setImportPreview(preview)
    } catch (e) {
      setImportCandidate(null)
      setImportPreview(null)
      toast.error(e instanceof Error ? e.message : "无法解析配置文件")
    } finally {
      setImportBusy(false)
    }
  }

  const confirmImport = async () => {
    if (!importCandidate) return
    setImportBusy(true)
    try {
      const res = await admin.importConfig(importCandidate, false)
      toast.success(
        `导入完成：应用 ${res.settings_applied} 项设置，创建 ${res.buckets_created} 个桶，更新 ${res.buckets_updated} 个桶`,
      )
      setImportCandidate(null)
      setImportPreview(null)
      setImportFileName("")
      if (importInput.current) importInput.current.value = ""
      settings.reload()
      runs.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "导入失败")
    } finally {
      setImportBusy(false)
    }
  }

  const saveMode = async () => {
    if (!pendingMode) return
    setBusy("mode")
    try {
      await admin.saveSettings({ [pendingMode.key]: pendingMode.value })
      toast.success(
        pendingMode.key === "read_only_mode"
          ? pendingMode.value
            ? "已开启只读模式"
            : "已关闭只读模式"
          : pendingMode.value
            ? "已开启维护模式"
            : "已关闭维护模式",
      )
      setPendingMode(null)
      settings.reload()
      integrity.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setBusy(null)
    }
  }

  const report = integrity.data?.report
  const readOnly = settings.data?.read_only_mode ?? false
  const maintenance = settings.data?.maintenance_mode ?? false

  const actions = [
    {
      key: "lifecycle",
      title: "运行生命周期",
      desc: "立即执行一轮过期对象、分片、历史版本清理与存储层级转换",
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
      key: "external_backup",
      title: "立即外部备份",
      desc: "按外部备份设置把有变化的对象增量上传到外部 S3",
      fn: () => admin.runExternalBackup(),
      ok: "外部备份已完成",
    },
    {
      key: "alerts",
      title: "检查告警",
      desc: "检查磁盘与桶配额是否超过阈值并触发 Webhook",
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
    <div className="flex flex-col gap-3">
      <Panel title="服务模式" icon={<ShieldCheckIcon className="size-3.5" />}>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--line)] p-3">
            <div>
              <p className="text-[12.5px] font-medium text-[var(--ink)]">只读模式</p>
              <p className="mt-1 text-[11px] leading-5 text-[var(--ink-3)]">
                禁止所有数据面写入（S3 上传/删除、REST 修改等），读取与控制台管理仍可用。
              </p>
              {readOnly ? <StatusChip tone="warning" className="mt-2">已开启</StatusChip> : null}
            </div>
            <Switch
              checked={readOnly}
              disabled={busy !== null || settings.initialLoading}
              onCheckedChange={(v) => {
                if (v) setPendingMode({ key: "read_only_mode", value: true })
                else setPendingMode({ key: "read_only_mode", value: false })
              }}
            />
          </div>
          <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--line)] p-3">
            <div>
              <p className="text-[12.5px] font-medium text-[var(--ink)]">维护模式</p>
              <p className="mt-1 text-[11px] leading-5 text-[var(--ink-3)]">
                暂停整个 S3 数据面（含读请求与静态网站/分享访问），并禁止 REST 写入；控制台与健康检查保持可用。
              </p>
              {maintenance ? <StatusChip tone="danger" className="mt-2">已开启</StatusChip> : null}
            </div>
            <Switch
              checked={maintenance}
              disabled={busy !== null || settings.initialLoading}
              onCheckedChange={(v) => {
                if (v) setPendingMode({ key: "maintenance_mode", value: true })
                else setPendingMode({ key: "maintenance_mode", value: false })
              }}
            />
          </div>
        </div>
      </Panel>

      <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
        {actions.map((a) => (
          <div key={a.key} className="panel flex items-start justify-between gap-3 rounded-2xl p-3.5">
            <div>
              <p className="text-[12.5px] font-medium text-[var(--ink)]">{a.title}</p>
              <p className="mt-1 text-[11px] leading-5 text-[var(--ink-3)]">{a.desc}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 shrink-0 rounded-[10px]"
              disabled={busy !== null}
              onClick={() => void run(a.key, a.fn, a.ok)}
            >
              <PlayIcon className="size-3.5" />
              执行
            </Button>
          </div>
        ))}
      </div>

      <Panel
        title="备份校验与恢复演练"
        icon={<ShieldCheckIcon className="size-3.5" />}
        extra={
          <Button
            variant="outline"
            size="sm"
            className="h-8 rounded-[10px]"
            disabled={busy !== null}
            onClick={() => void verifyLatest()}
          >
            <ShieldCheckIcon className="size-3.5" />
            校验最新备份
          </Button>
        }
      >
        <p className="text-[11px] leading-5 text-[var(--ink-3)]">
          校验最新本地备份归档的 ZIP 完整性、config.json 可解析性，并与当前桶配置做恢复演练对比（不会修改线上配置）。
        </p>
        {verifyResult ? (
          <div className="mt-3 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip tone={verifyResult.ok ? "success" : "danger"}>
                {verifyResult.ok ? "校验通过" : "校验失败"}
              </StatusChip>
              <span className="font-mono text-[11px] text-[var(--ink-3)]">
                {verifyResult.bucket}/{verifyResult.key}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <Metric label="归档条目" value={verifyResult.entries} />
              <Metric label="解压后大小" value={`${formatBytes(verifyResult.total_uncompressed_bytes)}`} />
              <Metric label="桶配置数量" value={verifyResult.backup_buckets} />
              <Metric label="配置漂移" value={verifyResult.drift.length + verifyResult.missing_buckets.length} warn />
            </div>
            {verifyResult.missing_buckets.length > 0 ? (
              <p className="text-[11px] text-[var(--amber)]">
                备份中存在但当前已删除的桶：{verifyResult.missing_buckets.join("、")}
              </p>
            ) : null}
            {verifyResult.drift.length > 0 ? (
              <div className="flex flex-col gap-1 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-2.5">
                <p className="text-[11px] font-medium text-[var(--ink-2)]">恢复演练配置差异（备份值 vs 当前值）</p>
                {verifyResult.drift.slice(0, 8).map((d, i) => (
                  <p key={i} className="text-[10.5px] text-[var(--ink-3)]">
                    {d.bucket} · {d.field}：{JSON.stringify(d.backup)} → {JSON.stringify(d.current)}
                  </p>
                ))}
                {verifyResult.drift.length > 8 ? (
                  <p className="text-[10.5px] text-[var(--ink-3)]">还有 {verifyResult.drift.length - 8} 项差异…</p>
                ) : null}
              </div>
            ) : null}
            {verifyResult.errors.length > 0 ? (
              <div className="flex flex-col gap-1 rounded-xl border border-[var(--rose)]/25 bg-[var(--rose-soft)]/40 p-2.5">
                {verifyResult.errors.map((err, i) => (
                  <p key={i} className="text-[11px] break-all text-[var(--rose)]">
                    {err}
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </Panel>

      <Panel title="完整性巡检" icon={<ShieldCheckIcon className="size-3.5" />}>
        <div className="flex flex-col gap-3">
          {report ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Metric label="检查对象" value={report.checked ?? 0} />
              <Metric label="缺失" value={report.missing_count ?? report.missing ?? 0} warn />
              <Metric label="大小不符" value={report.size_mismatch_count ?? report.size_mismatch ?? 0} warn />
              <Metric label="ETag 不符" value={report.etag_mismatch_count ?? report.etag_mismatch ?? 0} warn />
            </div>
          ) : (
            <p className="text-[12px] text-[var(--ink-3)]">还没有巡检报告</p>
          )}

          {integrity.data?.last_run_at ? (
            <p className="text-[10.5px] text-[var(--ink-3)]">
              上次巡检：{formatDateTime(integrity.data.last_run_at * 1000)}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-[var(--ink-2)]">清理孤儿文件</span>
              <Switch checked={cleanOrphans} onCheckedChange={setCleanOrphans} />
            </div>
            <Button
              size="sm"
              className="rounded-[10px]"
              disabled={busy !== null}
              onClick={() => void run("integrity", () => admin.runIntegrity(cleanOrphans), "巡检完成")}
            >
              <ShieldCheckIcon className="size-4" />
              立即巡检
            </Button>
          </div>
        </div>
      </Panel>

      <Panel
        title="备份任务历史"
        icon={<HistoryIcon className="size-3.5" />}
        extra={
          <Button variant="ghost" size="sm" className="h-8 rounded-[10px]" onClick={runs.reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      >
        <div className="flex flex-col gap-2">
          {runs.initialLoading ? (
            <p className="text-[12px] text-[var(--ink-3)]">加载中…</p>
          ) : runs.error ? (
            <ErrorState error={runs.error} onRetry={runs.reload} className="border-0 py-6 shadow-none" />
          ) : (runs.data?.items.length ?? 0) === 0 ? (
            <p className="text-[12px] text-[var(--ink-3)]">还没有备份或校验记录</p>
          ) : (
            <>
              {runs.data?.items.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] p-2.5 text-[12px]">
                  <StatusChip
                    tone={r.status === "ok" ? "success" : r.status === "failed" ? "danger" : "warning"}
                  >
                    {r.kind === "local_backup" ? "本地备份" : r.kind === "external_backup" ? "外部备份" : r.kind === "verify" ? "校验" : r.kind}
                  </StatusChip>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11.5px]">
                      {r.error
                        ? r.error
                        : r.kind === "verify"
                          ? `ok=${(r.summary as { ok?: boolean } | null)?.ok ?? false} · entries=${(r.summary as { entries?: number } | null)?.entries ?? 0}`
                          : r.summary && typeof r.summary === "object"
                            ? Object.entries(r.summary as Record<string, unknown>)
                                .filter(([k, v]) => ["key", "uploaded", "skipped", "total", "deleted_old"].includes(k) && v !== null)
                                .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
                                .join(" · ")
                            : "—"}
                    </p>
                    <p className="text-[10.5px] text-[var(--ink-3)]">
                      {formatDateTime(r.finished_at ?? r.created_at)} · {r.created_by || "system"}
                    </p>
                  </div>
                </div>
              ))}
              <PaginationBar
                page={runsPage}
                pageSize={RUNS_PAGE_SIZE}
                total={runs.data?.total ?? 0}
                onPageChange={setRunsPage}
                className="mt-1"
              />
            </>
          )}
        </div>
      </Panel>

      <Panel
        title="告警历史"
        extra={
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 rounded-[10px]"
              disabled={busy !== null}
              onClick={() => void run("alert_test", () => admin.testAlert(), "测试告警已发送")}
            >
              测试 Webhook
            </Button>
            <Button variant="ghost" size="sm" className="h-8 rounded-[10px]" onClick={alerts.reload}>
              <RefreshCwIcon className="size-3.5" />
              刷新
            </Button>
          </div>
        }
      >
        <p className="mb-3 text-[10.5px] text-[var(--ink-3)]">
          最近触发的磁盘/配额告警事件（阈值、Webhook 地址与签名密钥在 系统 → 设置 中配置）
        </p>
        <div className="flex flex-col gap-2">
          {alerts.initialLoading ? (
            <p className="text-[12px] text-[var(--ink-3)]">加载中…</p>
          ) : alerts.error ? (
            <ErrorState error={alerts.error} onRetry={alerts.reload} className="border-0 py-6 shadow-none" />
          ) : (alerts.data?.items.length ?? 0) === 0 ? (
            <p className="text-[12px] text-[var(--ink-3)]">暂无告警记录</p>
          ) : (
            <>
              {alerts.data?.items.map((ev) => (
                <div key={ev.id} className="flex items-start gap-3 rounded-xl border border-[var(--line)] p-2.5 text-[12px]">
                  <StatusChip tone={ev.kind === "disk" ? "danger" : "default"}>{ev.kind}</StatusChip>
                  <div className="min-w-0 flex-1">
                    <p className="break-words">{ev.message}</p>
                    <p className="mt-0.5 text-[10.5px] text-[var(--ink-3)]">{formatDateTime(ev.created_at)}</p>
                  </div>
                </div>
              ))}
              <PaginationBar
                page={alertsPage}
                pageSize={PAGE_SIZE}
                total={alerts.data?.total ?? 0}
                onPageChange={setAlertsPage}
                className="mt-1"
              />
            </>
          )}
        </div>
      </Panel>

      <Panel
        title="外部备份目录"
        extra={
          <Button variant="ghost" size="sm" className="h-8 rounded-[10px]" onClick={manifest.reload}>
            <RefreshCwIcon className="size-3.5" />
            刷新
          </Button>
        }
      >
        <p className="mb-3 text-[10.5px] text-[var(--ink-3)]">已备份到外部 S3 的对象，可按需恢复到本地原桶</p>
        <div className="flex flex-col gap-2">
          {manifest.initialLoading ? (
            <p className="text-[12px] text-[var(--ink-3)]">加载中…</p>
          ) : manifest.error ? (
            <ErrorState error={manifest.error} onRetry={manifest.reload} className="border-0 py-6 shadow-none" />
          ) : (manifest.data?.items.length ?? 0) === 0 ? (
            <p className="text-[12px] text-[var(--ink-3)]">还没有外部备份记录</p>
          ) : (
            <>
              {manifest.data?.items.map((item) => (
                <div
                  key={`${item.bucket}/${item.key}`}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] p-2.5 text-[12px]"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-[11px]">
                      {item.bucket}/{item.key}
                    </p>
                    <p className="text-[10.5px] text-[var(--ink-3)]">
                      {formatBytes(item.size)} · {formatDateTime(item.backed_at)}
                    </p>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void restoreExternal(item.bucket, item.key)}
                  >
                    恢复
                  </Button>
                </div>
              ))}
              <PaginationBar
                page={manifestPage}
                pageSize={PAGE_SIZE}
                total={manifest.data?.total ?? 0}
                onPageChange={setManifestPage}
                className="mt-1"
              />
            </>
          )}
        </div>
      </Panel>

      <Panel title="配置导出 / 导入" icon={<FileJsonIcon className="size-3.5" />}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="h-9 rounded-[10px]"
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
            <input
              ref={importInput}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => void onImportFile(e.target.files?.[0])}
            />
            <Button
              variant="outline"
              className="h-9 rounded-[10px]"
              disabled={importBusy || busy !== null}
              onClick={() => importInput.current?.click()}
            >
              <UploadIcon className="size-4" />
              选择配置文件导入
            </Button>
            <span className="text-[10.5px] text-[var(--ink-3)]">
              导入仅恢复系统设置与桶配置，不会覆盖用户密码、访问密钥或对象数据。
            </span>
          </div>

          {importCandidate && importPreview ? (
            <div className="animate-fade-up flex flex-col gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip tone="accent">导入预览</StatusChip>
                <span className="font-mono text-[11px] text-[var(--ink-3)]">{importFileName}</span>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <Metric label="将应用设置" value={importPreview.settings_applied} />
                <Metric label="将创建存储桶" value={importPreview.buckets_created} />
                <Metric label="将更新存储桶" value={importPreview.buckets_updated} />
              </div>
              {importPreview.warnings.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {importPreview.warnings.slice(0, 6).map((w, i) => (
                    <p key={i} className="text-[10.5px] text-[var(--amber)]">
                      {w}
                    </p>
                  ))}
                </div>
              ) : null}
              {importPreview.errors.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {importPreview.errors.slice(0, 6).map((err, i) => (
                    <p key={i} className="text-[10.5px] break-all text-[var(--rose)]">
                      {JSON.stringify(err)}
                    </p>
                  ))}
                </div>
              ) : null}
              {importPreview.ignored_fields.length > 0 ? (
                <p className="text-[10.5px] text-[var(--ink-3)]">
                  忽略字段：{importPreview.ignored_fields.join("、")}
                </p>
              ) : null}
              <div className="flex gap-2">
                <Button size="sm" disabled={importBusy} onClick={() => void confirmImport()}>
                  {importBusy ? "导入中…" : "确认导入"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={importBusy}
                  onClick={() => {
                    setImportCandidate(null)
                    setImportPreview(null)
                    setImportFileName("")
                    if (importInput.current) importInput.current.value = ""
                  }}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </Panel>

      <ConfirmDialog
        open={!!pendingMode}
        onOpenChange={(o) => !o && setPendingMode(null)}
        title={
          pendingMode?.key === "read_only_mode"
            ? pendingMode.value
              ? "开启只读模式？"
              : "关闭只读模式？"
            : pendingMode?.value
              ? "开启维护模式？"
              : "关闭维护模式？"
        }
        description={
          pendingMode?.key === "read_only_mode"
            ? pendingMode.value
              ? "开启后所有数据面写入会被拒绝（返回 503），读取不受影响。"
              : "关闭后恢复正常的写入操作。"
            : pendingMode?.value
              ? "开启后 S3 数据面（含读取、网站与分享链接）及 REST 写入都会被拒绝，控制台管理与健康检查保持可用。"
              : "关闭后恢复正常的 S3 与 REST 服务。"
        }
        confirmText={pendingMode?.value ? "开启" : "关闭"}
        destructive={pendingMode?.value}
        loading={busy === "mode"}
        onConfirm={saveMode}
      />
    </div>
  )
}

function Metric({ label, value, warn }: { label: string; value: number | string; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-[var(--surface-2)] p-3">
      <p className="text-[10.5px] text-[var(--ink-3)]">{label}</p>
      <p className={cn("font-num mt-1 text-[17px] font-semibold", warn && typeof value === "number" && value > 0 && "text-[var(--rose)]")}>
        {typeof value === "number" ? formatNumber(value) : value}
      </p>
    </div>
  )
}
