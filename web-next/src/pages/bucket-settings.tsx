import * as React from "react"
import { toast } from "sonner"
import { ArrowLeftIcon, ClockIcon, DownloadIcon, FileSpreadsheetIcon, GitBranchIcon, GlobeIcon, LockIcon, PlusIcon, RefreshCwIcon, SaveIcon, Settings2Icon, ShieldIcon, Trash2Icon } from "lucide-react"
import { PageHeader, SectionTitle } from "@/components/common/page-header"
import { LoadingRows } from "@/components/common/states"
import { motion } from "@/components/motion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { useAsync } from "@/hooks/use-async"
import { buckets as bucketApi, type BucketConfig, type LifecycleRule } from "@/lib/api"
import { formatBytes, formatNumber } from "@/lib/format"
import { useRouter } from "@/lib/router"

export function BucketSettingsPage({ bucket }: { bucket: string }) {
  const { navigate } = useRouter()

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="存储桶"
        title={`${bucket} · 设置`}
        description="配置存储桶的访问策略、生命周期与配额"
        icon={<Settings2Icon className="size-5" />}
        actions={
          <Button variant="outline" size="sm" onClick={() => navigate(`/buckets/${encodeURIComponent(bucket)}`)}>
            <ArrowLeftIcon className="size-3.5" />
            返回对象
          </Button>
        }
      />

      <Tabs defaultValue="config" className="gap-5">
        <TabsList className="w-full justify-start max-sm:h-auto max-sm:flex-wrap max-sm:gap-y-0.5 max-sm:overflow-visible sm:no-scrollbar sm:overflow-x-auto sm:overflow-y-hidden sm:w-fit [&>[data-slot=tabs-trigger]]:flex-none">
          <TabsTrigger value="config">
            <Settings2Icon className="size-3.5" />
            基础
          </TabsTrigger>
          <TabsTrigger value="versioning">
            <GitBranchIcon className="size-3.5" />
            版本控制
          </TabsTrigger>
          <TabsTrigger value="policy">
            <ShieldIcon className="size-3.5" />
            访问策略
          </TabsTrigger>
          <TabsTrigger value="lifecycle">
            <ClockIcon className="size-3.5" />
            生命周期
          </TabsTrigger>
          <TabsTrigger value="advanced">
            <GlobeIcon className="size-3.5" />
            高级
          </TabsTrigger>
        </TabsList>

        <TabsContent value="config">
          <ConfigTab bucket={bucket} />
        </TabsContent>
        <TabsContent value="versioning">
          <VersioningTab bucket={bucket} />
        </TabsContent>
        <TabsContent value="policy">
          <PolicyTab bucket={bucket} />
        </TabsContent>
        <TabsContent value="lifecycle">
          <LifecycleTab bucket={bucket} />
        </TabsContent>
        <TabsContent value="advanced">
          <AdvancedTab bucket={bucket} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

/* ───────────────────────── 基础：配额 / 加密 / 对象锁 ───────────────────────── */

function ConfigTab({ bucket }: { bucket: string }) {
  const cfg = useAsync(() => bucketApi.config(bucket), [bucket])
  const [form, setForm] = React.useState<BucketConfig | null>(null)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    if (cfg.data) setForm(cfg.data)
  }, [cfg.data])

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

  if (cfg.initialLoading || !form) return <LoadingRows rows={5} />
  if (cfg.error) return <p className="text-sm text-destructive">{cfg.error.message}</p>

  const usedPct = form.quota_bytes ? Math.min(100, (form.used_bytes / form.quota_bytes) * 100) : null
  const objPct = form.quota_objects ? Math.min(100, (form.used_objects / form.quota_objects) * 100) : null

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="border-border/70">
        <CardHeader>
          <CardTitle>用量</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-muted-foreground">存储空间</span>
              <span className="tabular-nums">
                {formatBytes(form.used_bytes)}
                {form.quota_bytes ? ` / ${formatBytes(form.quota_bytes)}` : ""}
              </span>
            </div>
            {usedPct != null ? <Progress value={usedPct} className="[&>[data-slot=progress-track]]:h-1.5" /> : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-muted-foreground">对象数量</span>
              <span className="tabular-nums">
                {formatNumber(form.used_objects)}
                {form.quota_objects ? ` / ${formatNumber(form.quota_objects)}` : ""}
              </span>
            </div>
            {objPct != null ? <Progress value={objPct} className="[&>[data-slot=progress-track]]:h-1.5" /> : null}
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/70">
        <CardHeader>
          <CardTitle>配额与保护</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="quota-bytes">容量配额（字节）</FieldLabel>
              <Input
                id="quota-bytes"
                type="number"
                min={0}
                value={form.quota_bytes ?? ""}
                onChange={(e) => setForm({ ...form, quota_bytes: e.target.value ? Number(e.target.value) : null })}
                placeholder="不限"
                className="tabular-nums"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="quota-objects">对象数配额</FieldLabel>
              <Input
                id="quota-objects"
                type="number"
                min={0}
                value={form.quota_objects ?? ""}
                onChange={(e) => setForm({ ...form, quota_objects: e.target.value ? Number(e.target.value) : null })}
                placeholder="不限"
                className="tabular-nums"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="lock-days">对象锁默认保留天数</FieldLabel>
              <Input
                id="lock-days"
                type="number"
                min={0}
                value={form.object_lock_days ?? ""}
                onChange={(e) =>
                  setForm({ ...form, object_lock_days: e.target.value ? Number(e.target.value) : null })
                }
                placeholder="不启用"
                className="tabular-nums"
              />
            </Field>

            <Field orientation="horizontal">
              <FieldLabel htmlFor="encryption" className="flex items-center gap-1.5">
                <LockIcon className="size-3.5 text-muted-foreground" />
                服务端加密（SSE）
              </FieldLabel>
              <Switch
                id="encryption"
                checked={form.encryption}
                onCheckedChange={(v) => setForm({ ...form, encryption: v })}
              />
            </Field>

            <Button onClick={() => void save()} disabled={saving} className="self-start">
              <SaveIcon className="size-4" />
              {saving ? "保存中…" : "保存"}
            </Button>
          </FieldGroup>
        </CardContent>
      </Card>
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

  return (
    <Card className="border-border/70">
      <CardHeader>
        <CardTitle>版本控制</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {state.initialLoading ? (
          <LoadingRows rows={2} />
        ) : (
          <>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">当前状态</span>
              <Badge variant={current === "enabled" ? "default" : "secondary"}>
                {current === "enabled" ? "已开启" : current === "suspended" ? "已暂停" : "未开启"}
              </Badge>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void set("enabled")} disabled={busy || current === "enabled"}>
                开启版本控制
              </Button>
              <Button
                variant="outline"
                onClick={() => void set("suspended")}
                disabled={busy || current !== "enabled"}
              >
                暂停
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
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

  return (
    <Card className="border-border/70">
      <CardHeader>
        <CardTitle>桶策略</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {policy.initialLoading ? (
          <div className="h-64 animate-shimmer rounded-lg bg-muted/40" />
        ) : (
          <>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={POLICY_TEMPLATE.replace("BUCKET", bucket)}
              className="h-[340px] resize-none font-mono text-xs leading-relaxed"
              spellCheck={false}
            />
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void save()} disabled={saving || !text.trim()}>
                <SaveIcon className="size-4" />
                保存策略
              </Button>
              <Button
                variant="outline"
                onClick={() => setText(POLICY_TEMPLATE.replace("BUCKET", bucket))}
                disabled={saving}
              >
                填入模板
              </Button>
              <Button variant="ghost" onClick={() => void remove()} disabled={saving || !policy.data?.policy}>
                <Trash2Icon className="size-4" />
                删除策略
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/* ───────────────────────── 生命周期 ───────────────────────── */

const EMPTY_RULE: LifecycleRule = {
  prefix: "",
  expire_days: 0,
  expire_date: null,
  abort_multipart_days: 0,
  noncurrent_expire_days: 0,
  tag_key: null,
  tag_value: null,
}

function LifecycleTab({ bucket }: { bucket: string }) {
  const lc = useAsync(() => bucketApi.lifecycle(bucket), [bucket])
  const [rules, setRules] = React.useState<LifecycleRule[]>([])
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    setRules(lc.data?.rules ?? [])
  }, [lc.data])

  const update = (i: number, patch: Partial<LifecycleRule>) =>
    setRules((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  const save = async () => {
    setSaving(true)
    try {
      await bucketApi.setLifecycle(
        bucket,
        rules.map((r) => ({
          ...r,
          expire_days: Number(r.expire_days) || 0,
          abort_multipart_days: Number(r.abort_multipart_days) || 0,
          noncurrent_expire_days: Number(r.noncurrent_expire_days) || 0,
          expire_date: r.expire_date || null,
        })),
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

  return (
    <div className="flex flex-col gap-4">
      <SectionTitle
        title="生命周期规则"
       
        actions={
          <Button size="sm" variant="outline" onClick={() => setRules((p) => [...p, { ...EMPTY_RULE }])}>
            <PlusIcon className="size-3.5" />
            添加规则
          </Button>
        }
      />

      {rules.length === 0 ? (
        <Card className="border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground">
          还没有规则。添加一条规则后，后台会按小时自动执行。
        </Card>
      ) : (
        rules.map((rule, i) => (
          <motion.div
            key={rule.id ?? i}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, delay: i * 0.04 }}
          >
            <Card className="border-border/70">
              <CardContent className="grid gap-4 pt-4 sm:grid-cols-2 xl:grid-cols-3">
                <Field>
                  <FieldLabel>前缀</FieldLabel>
                  <Input
                    value={rule.prefix}
                    placeholder="留空 = 整个桶"
                    className="font-mono text-xs"
                    onChange={(e) => update(i, { prefix: e.target.value })}
                  />
                </Field>
                <Field>
                  <FieldLabel>过期天数</FieldLabel>
                  <Input
                    type="number"
                    min={0}
                    value={rule.expire_days || ""}
                    placeholder="不启用"
                    onChange={(e) => update(i, { expire_days: Number(e.target.value) })}
                  />
                </Field>
                <Field>
                  <FieldLabel>过期日期（UTC）</FieldLabel>
                  <Input
                    type="date"
                    value={rule.expire_date ?? ""}
                    onChange={(e) => update(i, { expire_date: e.target.value || null })}
                  />
                </Field>
                <Field>
                  <FieldLabel>未完成分片清理（天）</FieldLabel>
                  <Input
                    type="number"
                    min={0}
                    value={rule.abort_multipart_days || ""}
                    placeholder="不启用"
                    onChange={(e) => update(i, { abort_multipart_days: Number(e.target.value) })}
                  />
                </Field>
                <Field>
                  <FieldLabel>历史版本过期（天）</FieldLabel>
                  <Input
                    type="number"
                    min={0}
                    value={rule.noncurrent_expire_days || ""}
                    placeholder="不启用"
                    onChange={(e) => update(i, { noncurrent_expire_days: Number(e.target.value) })}
                  />
                </Field>
                <Field>
                  <FieldLabel>标签匹配（键 / 值）</FieldLabel>
                  <div className="flex gap-2">
                    <Input
                      value={rule.tag_key ?? ""}
                      placeholder="键"
                      className="font-mono text-xs"
                      onChange={(e) => update(i, { tag_key: e.target.value || null })}
                    />
                    <Input
                      value={rule.tag_value ?? ""}
                      placeholder="值"
                      className="font-mono text-xs"
                      onChange={(e) => update(i, { tag_value: e.target.value || null })}
                    />
                  </div>
                </Field>
                <div className="sm:col-span-2 xl:col-span-3">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setRules((p) => p.filter((_, j) => j !== i))}
                  >
                    <Trash2Icon className="size-3.5" />
                    移除此规则
                  </Button>
                </div>
              </CardContent>
            </Card>
          </motion.div>
        ))
      )}

      <div className="flex gap-2">
        <Button onClick={() => void save()} disabled={saving}>
          <SaveIcon className="size-4" />
          {saving ? "保存中…" : "保存规则"}
        </Button>
        <Button variant="outline" onClick={() => lc.reload()}>
          <RefreshCwIcon className="size-4" />
          重新载入
        </Button>
      </div>
    </div>
  )
}

/* ───────────────────────── 高级：网站 / 复制 / 通知 / 清单 ───────────────────────── */

function AdvancedTab({ bucket }: { bucket: string }) {
  const cfg = useAsync(() => bucketApi.config(bucket), [bucket])
  const [form, setForm] = React.useState<BucketConfig | null>(null)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    if (cfg.data) setForm(cfg.data)
  }, [cfg.data])

  if (cfg.initialLoading || !form) return <LoadingRows rows={5} />
  if (cfg.error) return <p className="text-sm text-destructive">{cfg.error.message}</p>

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
  const inventory = form.inventory ?? {}

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {/* 静态网站 */}
        <Card className="border-border/70">
          <CardHeader>
            <CardTitle>静态网站</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Field orientation="horizontal">
              <FieldLabel htmlFor="web-enabled">启用</FieldLabel>
              <Switch
                id="web-enabled"
                checked={!!website.enabled}
                onCheckedChange={(v) => setForm({ ...form, website: { ...website, enabled: v } })}
              />
            </Field>
            <Field>
              <FieldLabel>首页文档</FieldLabel>
              <Input
                value={website.index ?? ""}
                placeholder="index.html"
                className="font-mono text-xs"
                onChange={(e) => setForm({ ...form, website: { ...website, index: e.target.value } })}
              />
            </Field>
            <Field>
              <FieldLabel>错误文档</FieldLabel>
              <Input
                value={website.error ?? ""}
                placeholder="404.html"
                className="font-mono text-xs"
                onChange={(e) => setForm({ ...form, website: { ...website, error: e.target.value } })}
              />
            </Field>
            <Button size="sm" className="self-start" disabled={saving} onClick={() => void save({ website: form.website })}>
              保存
            </Button>
          </CardContent>
        </Card>

        {/* 跨桶复制 */}
        <Card className="border-border/70">
          <CardHeader>
            <CardTitle>跨桶复制</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Field orientation="horizontal">
              <FieldLabel htmlFor="rep-enabled">启用</FieldLabel>
              <Switch
                id="rep-enabled"
                checked={!!replication.enabled}
                onCheckedChange={(v) => setForm({ ...form, replication: { ...replication, enabled: v } })}
              />
            </Field>
            <Field>
              <FieldLabel>目标桶</FieldLabel>
              <Input
                value={replication.target_bucket ?? ""}
                placeholder="backup-bucket"
                className="font-mono text-xs"
                onChange={(e) => setForm({ ...form, replication: { ...replication, target_bucket: e.target.value } })}
              />
            </Field>
            <Field>
              <FieldLabel>目标前缀</FieldLabel>
              <Input
                value={replication.prefix ?? ""}
                placeholder="replica/"
                className="font-mono text-xs"
                onChange={(e) => setForm({ ...form, replication: { ...replication, prefix: e.target.value } })}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldLabel htmlFor="rep-del">同步删除</FieldLabel>
              <Switch
                id="rep-del"
                checked={!!replication.delete_sync}
                onCheckedChange={(v) => setForm({ ...form, replication: { ...replication, delete_sync: v } })}
              />
            </Field>
            <Button
              size="sm"
              className="self-start"
              disabled={saving}
              onClick={() => void save({ replication: form.replication })}
            >
              保存
            </Button>
          </CardContent>
        </Card>

        {/* 事件通知 */}
        <Card className="border-border/70">
          <CardHeader>
            <CardTitle>事件通知</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Field>
              <FieldLabel>Webhook 地址</FieldLabel>
              <Input
                value={notification.url ?? ""}
                placeholder="https://example.com/hook"
                className="font-mono text-xs"
                onChange={(e) => setForm({ ...form, notification: { ...notification, url: e.target.value } })}
              />
            </Field>
            <Field>
              <FieldLabel>事件（逗号分隔）</FieldLabel>
              <Input
                value={(notification.events ?? []).join(",")}
                placeholder="ObjectCreated,ObjectRemoved"
                className="font-mono text-xs"
                onChange={(e) =>
                  setForm({
                    ...form,
                    notification: {
                      ...notification,
                      events: e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    },
                  })
                }
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field>
                <FieldLabel>前缀过滤</FieldLabel>
                <Input
                  value={notification.prefix ?? ""}
                  className="font-mono text-xs"
                  onChange={(e) => setForm({ ...form, notification: { ...notification, prefix: e.target.value } })}
                />
              </Field>
              <Field>
                <FieldLabel>后缀过滤</FieldLabel>
                <Input
                  value={notification.suffix ?? ""}
                  className="font-mono text-xs"
                  onChange={(e) => setForm({ ...form, notification: { ...notification, suffix: e.target.value } })}
                />
              </Field>
            </div>
            <Button
              size="sm"
              className="self-start"
              disabled={saving}
              onClick={() => void save({ notification: form.notification })}
            >
              保存
            </Button>
          </CardContent>
        </Card>

        {/* Inventory 清单 */}
        <Card className="border-border/70">
          <CardHeader>
            <CardTitle>Inventory 清单</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Field orientation="horizontal">
              <FieldLabel htmlFor="inv-enabled">启用</FieldLabel>
              <Switch
                id="inv-enabled"
                checked={!!inventory.enabled}
                onCheckedChange={(v) => setForm({ ...form, inventory: { ...inventory, enabled: v } })}
              />
            </Field>
            <Field>
              <FieldLabel>目标桶</FieldLabel>
              <Input
                value={inventory.target_bucket ?? ""}
                className="font-mono text-xs"
                onChange={(e) => setForm({ ...form, inventory: { ...inventory, target_bucket: e.target.value } })}
              />
            </Field>
            <Field>
              <FieldLabel>目标前缀</FieldLabel>
              <Input
                value={inventory.prefix ?? ""}
                placeholder="inventory/"
                className="font-mono text-xs"
                onChange={(e) => setForm({ ...form, inventory: { ...inventory, prefix: e.target.value } })}
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                className="self-start"
                disabled={saving}
                onClick={() => void save({ inventory: form.inventory })}
              >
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
          </CardContent>
        </Card>
      </div>

      <Separator />

      <Card className="border-border/70">
        <CardHeader>
          <CardTitle>备份</CardTitle>
        </CardHeader>
        <CardContent>
          <Button
            variant="outline"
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
        </CardContent>
      </Card>

      {/* CORS */}
      <CorsCard bucket={bucket} cors={form.cors ?? []} onSaved={() => cfg.reload()} />
    </div>
  )
}

function CorsCard({
  bucket,
  cors,
  onSaved,
}: {
  bucket: string
  cors: BucketConfig["cors"]
  onSaved: () => void
}) {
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
    <Card className="border-border/70">
      <CardHeader>
        <CardTitle>CORS 规则</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={`[\n  {\n    "allowed_origins": ["https://example.com"],\n    "allowed_methods": ["GET", "PUT"],\n    "allowed_headers": ["*"],\n    "max_age_secs": 3600\n  }\n]`}
          className="h-56 resize-none font-mono text-xs leading-relaxed"
          spellCheck={false}
        />
        <Button className="self-start" onClick={() => void save()} disabled={saving}>
          <SaveIcon className="size-4" />
          保存 CORS
        </Button>
      </CardContent>
    </Card>
  )
}
