import * as React from "react"
import { SaveIcon } from "lucide-react"
import { toast } from "sonner"

import { ErrorState, FormInput, LoadingRows, Panel } from "@/components/design"
import { Button } from "@/components/ui/button"
import { useAsync } from "@/hooks/use-async"
import { admin, type SystemSettings } from "@/lib/api"

export function SettingsTab() {
  const settings = useAsync(() => admin.settings(), [])
  const [form, setForm] = React.useState<SystemSettings | null>(null)
  const [oidcSecret, setOidcSecret] = React.useState("")
  const [externalSecret, setExternalSecret] = React.useState("")
  const [ldapPassword, setLdapPassword] = React.useState("")
  const [alertSecret, setAlertSecret] = React.useState("")
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    if (settings.data) setForm(settings.data)
  }, [settings.data])

  if (settings.error) return <ErrorState error={settings.error} onRetry={settings.reload} />
  if (settings.initialLoading || !form) return <LoadingRows rows={6} />

  const save = async (patch: Partial<SystemSettings> & Record<string, unknown>) => {
    setSaving(true)
    try {
      await admin.saveSettings(patch)
      toast.success("设置已保存")
      setOidcSecret("")
      setExternalSecret("")
      setLdapPassword("")
      setAlertSecret("")
      settings.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  const num = (v: string) => (v === "" ? 0 : Number(v))

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Panel title="存储">
        <div className="flex flex-col gap-3">
          <FormInput
            label="存储前缀"
            value={form.storage_prefix}
            onChange={(v) => setForm({ ...form, storage_prefix: v })}
            className="font-mono text-xs"
          />
          <FormInput
            label="分片大小（MB）"
            value={String(form.multipart_part_size_mb)}
            onChange={(v) => setForm({ ...form, multipart_part_size_mb: num(v) })}
            type="number"
            min="1"
            max="1024"
          />
          <FormInput
            label="虚拟主机域名"
            value={form.virtual_host_domain}
            onChange={(v) => setForm({ ...form, virtual_host_domain: v })}
            placeholder="s3.example.com"
            className="font-mono text-xs"
          />
          <FormInput
            label="上传限速（MB/s，0 = 不限）"
            value={String(form.upload_rate_mbps)}
            onChange={(v) => setForm({ ...form, upload_rate_mbps: num(v) })}
            type="number"
            min="0"
          />
          <FormInput
            label="下载限速（MB/s，0 = 不限）"
            value={String(form.download_rate_mbps)}
            onChange={(v) => setForm({ ...form, download_rate_mbps: num(v) })}
            type="number"
            min="0"
          />
          <Button
            className="h-9 self-start rounded-[10px]"
            disabled={saving}
            onClick={() =>
              void save({
                storage_prefix: form.storage_prefix,
                multipart_part_size_mb: form.multipart_part_size_mb,
                virtual_host_domain: form.virtual_host_domain,
                upload_rate_mbps: form.upload_rate_mbps,
                download_rate_mbps: form.download_rate_mbps,
              })
            }
          >
            <SaveIcon className="size-4" />
            保存
          </Button>
        </div>
      </Panel>

      <Panel title="备份策略与告警规则">
        <div className="flex flex-col gap-3">
          <FormInput
            label="备份间隔（小时，0 = 关闭）"
            value={String(form.backup_interval_hours)}
            onChange={(v) => setForm({ ...form, backup_interval_hours: num(v) })}
            type="number"
            min="0"
          />
          <FormInput
            label="备份目标桶"
            value={form.backup_target_bucket}
            onChange={(v) => setForm({ ...form, backup_target_bucket: v })}
            className="font-mono text-xs"
          />
          <FormInput
            label="保留份数"
            value={String(form.backup_keep)}
            onChange={(v) => setForm({ ...form, backup_keep: num(v) })}
            type="number"
            min="1"
          />
          <FormInput
            label="告警 Webhook"
            value={form.alert_webhook_url}
            onChange={(v) => setForm({ ...form, alert_webhook_url: v })}
            placeholder="https://example.com/hook"
            className="font-mono text-xs"
          />
          <FormInput
            label="Webhook 签名密钥（可选）"
            value={alertSecret}
            onChange={setAlertSecret}
            type="password"
            placeholder={form.alert_webhook_has_secret ? "已配置，留空则不修改" : "未配置（不签名）"}
          />
          <div className="flex flex-wrap items-center gap-2 text-[10.5px] leading-5 text-[var(--ink-3)]">
            <span>启用后请求头附带 X-Vaultine-Signature: sha256=&lt;HMAC-SHA256(secret, body)&gt; 与 X-Vaultine-Timestamp。</span>
            {form.alert_webhook_has_secret ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={saving}
                onClick={() => void save({ alert_webhook_secret: "" })}
              >
                清除签名密钥
              </Button>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <FormInput
              label="磁盘阈值（%）"
              value={String(form.alert_disk_pct)}
              onChange={(v) => setForm({ ...form, alert_disk_pct: num(v) })}
              type="number"
              min="1"
              max="100"
            />
            <FormInput
              label="配额阈值（%）"
              value={String(form.alert_quota_pct)}
              onChange={(v) => setForm({ ...form, alert_quota_pct: num(v) })}
              type="number"
              min="1"
              max="100"
            />
          </div>
          <FormInput
            label="回收站保留天数（0 = 不自动清理）"
            value={String(form.recycle_retention_days)}
            onChange={(v) => setForm({ ...form, recycle_retention_days: num(v) })}
            type="number"
            min="0"
          />
          <FormInput
            label="巡检间隔（小时，0 = 关闭）"
            value={String(form.integrity_interval_hours)}
            onChange={(v) => setForm({ ...form, integrity_interval_hours: num(v) })}
            type="number"
            min="0"
          />
          <FormInput
            label="审计日志保留天数（0 = 永久保留）"
            value={String(form.audit_retention_days)}
            onChange={(v) => setForm({ ...form, audit_retention_days: num(v) })}
            type="number"
            min="0"
          />
          <Button
            className="h-9 self-start rounded-[10px]"
            disabled={saving}
            onClick={() =>
              void save({
                backup_interval_hours: form.backup_interval_hours,
                backup_target_bucket: form.backup_target_bucket,
                backup_keep: form.backup_keep,
                alert_webhook_url: form.alert_webhook_url,
                alert_disk_pct: form.alert_disk_pct,
                alert_quota_pct: form.alert_quota_pct,
                recycle_retention_days: form.recycle_retention_days,
                integrity_interval_hours: form.integrity_interval_hours,
                audit_retention_days: form.audit_retention_days,
                ...(alertSecret ? { alert_webhook_secret: alertSecret } : {}),
              })
            }
          >
            <SaveIcon className="size-4" />
            保存
          </Button>
        </div>
      </Panel>

      <Panel className="lg:col-span-2" title="外部增量备份（S3 兼容目标）">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormInput
            label="Endpoint"
            value={form.external_backup_endpoint}
            onChange={(v) => setForm({ ...form, external_backup_endpoint: v })}
            placeholder="https://s3.example.com"
            className="font-mono text-xs"
          />
          <FormInput
            label="目标桶"
            value={form.external_backup_bucket}
            onChange={(v) => setForm({ ...form, external_backup_bucket: v })}
            placeholder="backup-bucket"
            className="font-mono text-xs"
          />
          <FormInput
            label="Access Key"
            value={form.external_backup_access_key}
            onChange={(v) => setForm({ ...form, external_backup_access_key: v })}
            className="font-mono text-xs"
          />
          <FormInput
            label="Secret Key"
            value={externalSecret}
            onChange={setExternalSecret}
            type="password"
            placeholder={form.external_backup_has_secret ? "已配置，留空则不修改" : "未配置"}
          />
          <FormInput
            label="目标前缀"
            value={form.external_backup_prefix}
            onChange={(v) => setForm({ ...form, external_backup_prefix: v })}
            placeholder="vaultine-backup"
            className="font-mono text-xs"
          />
          <FormInput
            label="Region"
            value={form.external_backup_region}
            onChange={(v) => setForm({ ...form, external_backup_region: v })}
            placeholder="us-east-1"
            className="font-mono text-xs"
          />
          <FormInput
            label="定时备份间隔（小时，0 = 关闭）"
            value={String(form.external_backup_interval_hours)}
            onChange={(v) => setForm({ ...form, external_backup_interval_hours: num(v) })}
            type="number"
            min="0"
          />
          <div className="flex items-end sm:col-span-2">
            <Button
              className="h-9 self-start rounded-[10px]"
              disabled={saving}
              onClick={() =>
                void save({
                  external_backup_endpoint: form.external_backup_endpoint,
                  external_backup_bucket: form.external_backup_bucket,
                  external_backup_access_key: form.external_backup_access_key,
                  external_backup_prefix: form.external_backup_prefix,
                  external_backup_region: form.external_backup_region,
                  external_backup_interval_hours: form.external_backup_interval_hours,
                  ...(externalSecret ? { external_backup_secret: externalSecret } : {}),
                })
              }
            >
              <SaveIcon className="size-4" />
              保存
            </Button>
          </div>
        </div>
      </Panel>

      <Panel className="lg:col-span-2" title="单点登录（OIDC）">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormInput
            label="Issuer"
            value={form.oidc_issuer}
            onChange={(v) => setForm({ ...form, oidc_issuer: v })}
            placeholder="https://idp.example.com"
            className="font-mono text-xs"
          />
          <FormInput
            label="Client ID"
            value={form.oidc_client_id}
            onChange={(v) => setForm({ ...form, oidc_client_id: v })}
            className="font-mono text-xs"
          />
          <FormInput
            label="Redirect URI"
            value={form.oidc_redirect_uri}
            onChange={(v) => setForm({ ...form, oidc_redirect_uri: v })}
            placeholder="https://storage.example.com/api/auth/oidc/callback"
            className="font-mono text-xs"
          />
          <FormInput
            label="Client Secret"
            value={oidcSecret}
            onChange={setOidcSecret}
            type="password"
            placeholder={form.oidc_has_secret ? "已配置，留空则不修改" : "未配置"}
          />
          <FormInput
            label="管理员组（可选）"
            value={form.oidc_admin_group}
            onChange={(v) => setForm({ ...form, oidc_admin_group: v })}
            placeholder="groups / roles 声明中的组名或角色名"
            className="font-mono text-xs"
          />
          <div className="flex items-end sm:col-span-2">
            <Button
              className="h-9 self-start rounded-[10px]"
              disabled={saving}
              onClick={() =>
                void save({
                  oidc_issuer: form.oidc_issuer,
                  oidc_client_id: form.oidc_client_id,
                  oidc_redirect_uri: form.oidc_redirect_uri,
                  oidc_admin_group: form.oidc_admin_group,
                  ...(oidcSecret ? { oidc_client_secret: oidcSecret } : {}),
                })
              }
            >
              <SaveIcon className="size-4" />
              保存
            </Button>
          </div>
        </div>
      </Panel>

      <Panel className="lg:col-span-2" title="LDAP / Active Directory 登录">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormInput
            label="LDAP URL"
            value={form.ldap_url}
            onChange={(v) => setForm({ ...form, ldap_url: v })}
            placeholder="ldaps://ldap.example.com:636"
            className="font-mono text-xs"
          />
          <FormInput
            label="Base DN"
            value={form.ldap_base_dn}
            onChange={(v) => setForm({ ...form, ldap_base_dn: v })}
            placeholder="dc=example,dc=com"
            className="font-mono text-xs"
          />
          <FormInput
            label="Bind DN（查询账号）"
            value={form.ldap_bind_dn}
            onChange={(v) => setForm({ ...form, ldap_bind_dn: v })}
            placeholder="cn=readonly,dc=example,dc=com"
            className="font-mono text-xs"
          />
          <FormInput
            label="Bind 密码"
            value={ldapPassword}
            onChange={setLdapPassword}
            type="password"
            placeholder={form.ldap_has_password ? "已配置，留空则不修改" : "未配置"}
          />
          <FormInput
            label="用户属性"
            value={form.ldap_user_attr}
            onChange={(v) => setForm({ ...form, ldap_user_attr: v })}
            placeholder="uid"
            className="font-mono text-xs"
          />
          <div className="flex items-end sm:col-span-2">
            <Button
              className="h-9 self-start rounded-[10px]"
              disabled={saving}
              onClick={() =>
                void save({
                  ldap_url: form.ldap_url,
                  ldap_base_dn: form.ldap_base_dn,
                  ldap_bind_dn: form.ldap_bind_dn,
                  ldap_user_attr: form.ldap_user_attr,
                  ...(ldapPassword ? { ldap_bind_password: ldapPassword } : {}),
                })
              }
            >
              <SaveIcon className="size-4" />
              保存
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  )
}
