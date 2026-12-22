/**
 * Vaultine REST 客户端。
 * 契约：统一信封 {code,message,data}，code=0 成功；认证 Authorization: Bearer <token>。
 */

export type Role = "admin" | "user"
export type VersioningStatus = "disabled" | "enabled" | "suspended"
export type KeyPermission = "full" | "readonly" | "readwrite"

export interface User {
  id: number
  username: string
  role?: Role
}

export interface ManagedUser {
  id: number
  username: string
  role: Role
  disabled: boolean
  bucket_count: number
  used_bytes: number
  quota_bytes: number | null
  created_at: string
  policy?: unknown
}

export interface UserCounts {
  total: number
  admins: number
  users: number
  disabled: number
}

export interface UserPage extends Paged<ManagedUser> {
  counts: UserCounts
}

export interface Stats {
  buckets: number
  objects: number
  total_bytes: number
  access_keys: number
  quota_bytes: number | null
}

export interface Bucket {
  name: string
  created_at: string
  object_count: number
  total_bytes: number
  owner?: string
  versioning?: VersioningStatus
  quota_bytes?: number | null
  quota_objects?: number | null
  encryption?: boolean
}

export interface FolderItem {
  name: string
  prefix: string
}

export interface ObjectItem {
  key: string
  name: string
  size: number
  etag: string
  content_type: string
  last_modified: string
  storage_class?: string
  restore_until?: string | null
  acl?: string
}

export interface ObjectList {
  prefix: string
  folders: FolderItem[]
  objects: ObjectItem[]
  total?: number
  folder_count?: number
  object_count?: number
  limit?: number
  offset?: number
}

export interface ObjectDetail {
  key: string
  size: number
  etag: string
  content_type: string
  last_modified: string
  metadata: Record<string, string> | null
  version_id?: string | null
  tags?: Record<string, string>
  retain_until?: string | null
  legal_hold?: boolean
  encrypted?: boolean
  storage_class?: string
  restore_until?: string | null
  acl?: string
}

export interface ObjectVersion {
  key?: string
  version_id: string
  size: number
  etag: string
  last_modified: string
  is_latest: boolean
  is_delete_marker: boolean
}

export interface LifecycleTransition {
  days: number
  storage_class: string
}

export interface LifecycleRule {
  id?: string
  prefix: string
  expire_days: number
  expire_date?: string | null
  abort_multipart_days: number
  noncurrent_expire_days: number
  transition_days?: number
  transitions?: LifecycleTransition[]
  tag_key?: string | null
  tag_value?: string | null
}

export interface CorsRule {
  allowed_origins: string[]
  allowed_methods: string[]
  allowed_headers?: string[]
  expose_headers?: string[]
  max_age_secs?: number
}

export interface BucketConfig {
  quota_bytes: number | null
  quota_objects: number | null
  used_bytes: number
  used_objects: number
  cors: CorsRule[] | null
  website: { enabled?: boolean; index?: string; error?: string } | null
  object_lock_days: number | null
  encryption: boolean
  replication: {
    enabled?: boolean
    target_bucket?: string
    prefix?: string
    delete_sync?: boolean
  } | null
  notification: {
    type?: "webhook" | "redis" | "log"
    url?: string
    channel?: string
    events?: string[]
    prefix?: string
    suffix?: string
    has_secret?: boolean
  } | null
  inventory?: { enabled?: boolean; target_bucket?: string; prefix?: string } | null
  logging?: { enabled?: boolean; target_bucket?: string; target_prefix?: string } | null
}

export interface AccessKey {
  id: number
  access_key: string
  description: string
  created_at: string
  last_used_at: string | null
  expires_at?: string | null
  ip_allowlist?: string | null
  request_count?: number
  permission?: KeyPermission
  buckets?: string[] | null
  owner?: string
}

export interface CreatedAccessKey {
  id: number
  access_key: string
  secret_key: string
}

export interface UploadResult {
  key: string
  size: number
  etag: string
}

export interface AuditItem {
  id: number
  actor: string
  action: string
  target: string
  ip: string
  detail: string
  created_at: string
}

export interface Paged<T> {
  items: T[]
  total: number
  limit: number
  offset: number
}

export interface UsagePoint {
  total_bytes: number
  objects: number
  buckets: number
  created_at: string
  bucket?: string
}

export interface LensGroup {
  bucket?: string
  prefix?: string
  ext?: string
  bytes: number
  objects: number
}

export interface Lens {
  total_bytes: number
  total_objects: number
  by_bucket: LensGroup[]
  by_prefix: LensGroup[]
  by_ext: LensGroup[]
}

export interface SearchItem {
  bucket: string
  key: string
  size: number
  etag: string
  content_type: string
  last_modified: string
  tags?: Record<string, string>
  storage_class?: string
}

export interface RecycleItem {
  bucket: string
  key: string
  version_id: string | null
  deleted_at: string
  size: number
}

export interface PresignedLink {
  id: number
  bucket: string
  key: string
  expires_at: string
  created_by: string
  revoked: boolean
  created_at: string
  url: string
  has_password?: boolean
  max_downloads?: number | null
  download_count?: number
  note?: string
  last_download_at?: string | null
}

export interface PresignResult {
  url: string
  expires_at: number
  expires_secs: number
  id: number
  has_password?: boolean
  max_downloads?: number | null
  note?: string
}

export interface LoginSession {
  id: string
  created_at: string
  expires_at: string
  ip: string
  user_agent: string
  current: boolean
}

export interface AlertEvent {
  id: number
  kind: string
  bucket: string
  message: string
  payload?: unknown
  created_at: string
}

export interface ExternalBackupItem {
  bucket: string
  key: string
  etag: string
  size: number
  backed_at: string
}

export interface SelectResult {
  columns: string[]
  rows: unknown[][]
  row_count: number
  truncated: boolean
}

export interface MultipartUpload {
  upload_id: string
  key: string
  created_at: string
}

export interface MigrateJob {
  id: number
  source: string
  target: string
  include_versions?: boolean
  status: string
  total: number
  done: number
  errors: unknown
  created_by?: string
  created_at: string
  finished_at?: string | null
}

export interface BatchJob {
  id: number
  kind: string
  bucket: string
  params?: unknown
  status: string
  total: number
  done: number
  errors: unknown
  error_count: number
  cancel_requested?: boolean
  created_by: string
  created_at: string
  finished_at: string | null
}

export interface VersionCompareResult {
  key: string
  v1: Record<string, unknown>
  v2: Record<string, unknown>
  changes: { field: string; left: unknown; right: unknown }[]
  content: {
    comparable: boolean
    same: boolean
    text: boolean
    reason: string | null
    diff: { op: "same" | "add" | "del" | "info"; line_a?: number; line_b?: number; text: string }[]
    diff_truncated: boolean
  }
}

export interface BackupRun {
  id: number
  kind: string
  status: string
  summary: unknown
  error: string
  created_by: string
  created_at: string
  finished_at: string | null
}

export interface BackupVerifyResult {
  ok: boolean
  source: string
  bucket: string
  key: string
  size: number
  entries: number
  total_uncompressed_bytes: number
  config_ok: boolean
  backup_buckets: number
  buckets_csv_rows: number
  missing_buckets: string[]
  drift: { bucket: string; field: string; backup: unknown; current: unknown }[]
  errors: string[]
  verified_at: string
}

export interface MetricsPoint {
  ts: number
  requests: number
  errors: number
  client_errors: number
  avg_ms: number
  max_ms: number
}

export interface MetricsOverview {
  series: MetricsPoint[]
  minutes: number
  window_minutes: number
  qps: number
  error_rate: number
  client_error_rate: number
  avg_latency_ms: number
  max_latency_ms: number
  requests_5m: number
  errors_5m: number
  client_errors_5m: number
  requests_total: number
  errors_total: number
  avg_latency_ms_all: number
  uptime_secs: number
  generated_at: string
}

export interface NotificationStats {
  pending: number
  done: number
  failed: number
  total: number
  failure_rate: number
  avg_attempts: number
  max_attempts: number
  recent_failures: {
    id: number
    event: string
    bucket: string
    key: string
    url: string
    attempts: number
    last_error: string
    created_at: string
  }[]
}

export interface FolderOpResult {
  done: number
  skipped: number
  errors: unknown[]
}

export interface ObjectContent {
  key: string
  content: string
  size: number
  etag: string
  content_type: string
  version_id?: string | null
}

export interface ExifResult {
  key: string
  format?: string
  width?: number
  height?: number
  size?: number
  content_type?: string
  exif?: Record<string, unknown> | null
}

export interface ReplicationStatus {
  replicated: boolean
  replicated_at?: string | null
  target_bucket?: string | null
  delete_sync?: boolean
}

export interface SystemSettings {
  storage_prefix: string
  multipart_part_size_mb: number
  virtual_host_domain: string
  backup_interval_hours: number
  backup_target_bucket: string
  backup_keep: number
  alert_webhook_url: string
  alert_webhook_has_secret: boolean
  alert_disk_pct: number
  alert_quota_pct: number
  read_only_mode: boolean
  maintenance_mode: boolean
  oidc_issuer: string
  oidc_client_id: string
  oidc_has_secret: boolean
  oidc_redirect_uri: string
  oidc_admin_group: string
  ldap_url: string
  ldap_base_dn: string
  ldap_bind_dn: string
  ldap_has_password: boolean
  ldap_user_attr: string
  audit_retention_days: number
  upload_rate_mbps: number
  download_rate_mbps: number
  recycle_retention_days: number
  integrity_interval_hours: number
  external_backup_endpoint: string
  external_backup_bucket: string
  external_backup_access_key: string
  external_backup_has_secret: boolean
  external_backup_prefix: string
  external_backup_region: string
  external_backup_interval_hours: number
}

export interface HealthDetail {
  pg: boolean
  pg_latency_ms: number
  redis: boolean
  redis_configured: boolean
  disk_total: number
  disk_free: number
  disk_pct: number
  version: string
  uptime_secs: number
  buckets: number
  objects: number
  total_bytes: number
}

export interface IntegrityReport {
  checked?: number
  missing?: number
  missing_count?: number
  size_mismatch?: number
  size_mismatch_count?: number
  etag_mismatch?: number
  etag_mismatch_count?: number
  orphans?: string[]
  orphans_count?: number
  orphans_cleaned?: number
  duration_ms?: number
}

export interface SseStatus {
  rotating: boolean
  done: number
  total: number
  errors: number
  from_version?: number | null
  to_version?: number | null
  started_at?: string | null
  finished_at?: string | null
  last_error?: string | null
  has_key: boolean
  key_version: number
}

export interface NotificationItem {
  id: number
  bucket: string
  key: string
  event: string
  url: string
  payload?: unknown
  attempts: number
  next_retry_at: string
  status: string
  last_error: string
  created_at: string
}

export interface LogLine {
  time: string
  level: string
  message: string
}

export interface UpdateCheck {
  current_version?: string
  latest_sha?: string
  latest_date?: string
  html_url?: string
  update_available?: boolean
  error?: string
}

/* ───────────────────────── 传输层 ───────────────────────── */

const TOKEN_KEY = "vaultine.token"

export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const setToken = (t: string | null) =>
  t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY)

export class ApiError extends Error {
  status: number
  constructor(status: number, msg: string) {
    super(msg)
    this.name = "ApiError"
    this.status = status
  }
}

/** 任何带鉴权的请求返回 401 时派发，App 监听后登出。 */
export const UNAUTHORIZED_EVENT = "vaultine:unauthorized"

function noteStatus(status: number, path: string) {
  if (status === 401 && !path.startsWith("/api/auth/login")) {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT))
  }
}

interface Envelope<T> {
  code: number
  message: string
  data: T
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {}
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  if (opts.body !== undefined) headers["Content-Type"] = "application/json"

  let resp: Response
  try {
    resp = await fetch(path, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    })
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e
    throw new ApiError(0, "网络错误，无法连接服务器")
  }

  const data = (await resp.json().catch(() => null)) as Envelope<T> | null
  noteStatus(resp.status, path)
  if (!resp.ok || !data || data.code !== 0) {
    throw new ApiError(resp.status, data?.message ?? `请求失败（HTTP ${resp.status}）`)
  }
  return data.data
}

const enc = encodeURIComponent
export const bucketPath = (bucket: string) => `/api/buckets/${enc(bucket)}`

function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ""
}

async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getToken()
  let resp: Response
  try {
    resp = await fetch(path, {
      ...init,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    })
  } catch {
    throw new ApiError(0, "网络错误，无法连接服务器")
  }
  return resp
}

export async function fetchBlob(
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<Blob> {
  const resp = await authFetch(path, {
    method: opts.method ?? "GET",
    headers: opts.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  })
  if (!resp.ok) {
    noteStatus(resp.status, path)
    const data = await resp.json().catch(() => null)
    throw new ApiError(resp.status, data?.message ?? `请求失败（HTTP ${resp.status}）`)
  }
  return resp.blob()
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function xhrJson<T>(
  method: string,
  path: string,
  body: XMLHttpRequestBodyInit,
  contentType: string | null,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(method, path)
    const token = getToken()
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`)
    if (contentType) xhr.setRequestHeader("Content-Type", contentType)
    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded, e.total)
      }
    }
    const abort = () => xhr.abort()
    signal?.addEventListener("abort", abort, { once: true })
    const cleanup = () => signal?.removeEventListener("abort", abort)

    xhr.onload = () => {
      cleanup()
      try {
        const data = JSON.parse(xhr.responseText)
        noteStatus(xhr.status, path)
        if (xhr.status >= 200 && xhr.status < 300 && data.code === 0) resolve(data.data as T)
        else reject(new ApiError(xhr.status, data.message ?? `上传失败（HTTP ${xhr.status}）`))
      } catch {
        reject(new ApiError(xhr.status, `上传失败（HTTP ${xhr.status}）`))
      }
    }
    xhr.onerror = () => {
      cleanup()
      reject(new ApiError(0, "网络错误，上传失败"))
    }
    xhr.onabort = () => {
      cleanup()
      reject(new DOMException("aborted", "AbortError"))
    }
    xhr.send(body)
  })
}

/* ───────────────────────── 认证 ───────────────────────── */

export const auth = {
  login: (username: string, password: string, totpCode?: string) =>
    api<{ token: string; user: User }>("/api/auth/login", {
      method: "POST",
      body: { username, password, ...(totpCode ? { totp_code: totpCode } : {}) },
    }),
  logout: () => api<Record<string, never>>("/api/auth/logout", { method: "POST" }),
  me: () => api<User>("/api/auth/me"),
  changePassword: (old_password: string, new_password: string) =>
    api<Record<string, never>>("/api/auth/change-password", {
      method: "POST",
      body: { old_password, new_password },
    }),
  totpStatus: () => api<{ enabled: boolean }>("/api/auth/totp"),
  totpSetup: () => api<{ secret: string; otpauth_url: string }>("/api/auth/totp/setup", { method: "POST" }),
  totpEnable: (code: string) =>
    api<{ enabled: boolean; recovery_codes?: string[] }>("/api/auth/totp/enable", { method: "POST", body: { code } }),
  totpDisable: (password: string, code: string) =>
    api<{ enabled: boolean }>("/api/auth/totp/disable", { method: "POST", body: { password, code } }),
  totpRecoveryCodes: (password: string, code: string) =>
    api<{ recovery_codes: string[] }>("/api/auth/totp/recovery-codes", { method: "POST", body: { password, code } }),
  oidcConfig: () => api<{ enabled: boolean }>("/api/auth/oidc/config"),
  oidcLogout: () => api<Record<string, never>>("/api/auth/oidc/logout"),
  sessions: (limit = 20, offset = 0) =>
    api<Paged<LoginSession>>(`/api/auth/sessions${qs({ limit, offset })}`),
  revokeSession: (id: string) =>
    api<Record<string, never>>(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
}

/* ───────────────────────── 概览 / 统计 ───────────────────────── */

export const stats = {
  get: () => api<Stats>("/api/stats"),
  history: (days = 30, bucket?: string) =>
    api<UsagePoint[]>(`/api/stats/history${qs({ days, bucket })}`),
  lens: (bucket?: string) => api<Lens>(`/api/stats/lens${qs({ bucket })}`),
}

/* ───────────────────────── 存储桶 ───────────────────────── */

export const buckets = {
  list: () => api<Bucket[]>("/api/buckets"),
  page: (limit = 12, offset = 0, search = "") =>
    api<Paged<Bucket>>(`/api/buckets${qs({ limit, offset, search })}`),
  create: (name: string) => api<{ name: string }>("/api/buckets", { method: "POST", body: { name } }),
  remove: (name: string) => api<Record<string, never>>(bucketPath(name), { method: "DELETE" }),

  objects: (name: string, prefix = "", search = "", limit?: number, offset?: number) =>
    api<ObjectList>(`${bucketPath(name)}/objects${qs({ prefix, search, limit, offset })}`),
  createFolder: (name: string, prefix: string) =>
    api<Record<string, never>>(`${bucketPath(name)}/folders`, { method: "POST", body: { prefix } }),
  deleteFolder: (name: string, prefix: string) =>
    api<{ deleted: number }>(`${bucketPath(name)}/folder${qs({ prefix })}`, { method: "DELETE" }),
  renameFolder: (name: string, from: string, to: string) =>
    api<{ moved: number }>(`${bucketPath(name)}/folder/rename`, { method: "POST", body: { from, to } }),
  folderMove: (name: string, from: string, to: string, overwrite = false) =>
    api<FolderOpResult>(`${bucketPath(name)}/folder/move`, { method: "POST", body: { from, to, overwrite } }),
  folderCopy: (name: string, from: string, to: string, overwrite = false) =>
    api<FolderOpResult>(`${bucketPath(name)}/folder/copy`, { method: "POST", body: { from, to, overwrite } }),
  folderDownload: async (name: string, prefix: string) => {
    const blob = await fetchBlob(`${bucketPath(name)}/folder/download`, { method: "POST", body: { prefix } })
    const base = prefix.replace(/\/+$/, "").split("/").filter(Boolean).pop() ?? name
    saveBlob(blob, `${base}.zip`)
  },

  object: (name: string, key: string) => api<ObjectDetail>(`${bucketPath(name)}/object${qs({ key })}`),
  deleteObject: (name: string, key: string) =>
    api<Record<string, never>>(`${bucketPath(name)}/object${qs({ key })}`, { method: "DELETE" }),
  move: (name: string, from: string, to: string) =>
    api<Record<string, never>>(`${bucketPath(name)}/move`, { method: "POST", body: { from, to } }),
  copy: (name: string, from: string, to: string) =>
    api<Record<string, never>>(`${bucketPath(name)}/copy`, { method: "POST", body: { from, to } }),

  batchDelete: (name: string, keys: string[]) =>
    api<{ deleted: string[]; errors: unknown[] }>(`${bucketPath(name)}/batch-delete`, {
      method: "POST",
      body: { keys },
    }),
  batchDownload: async (name: string, keys: string[]) => {
    const blob = await fetchBlob(`${bucketPath(name)}/batch-download`, { method: "POST", body: { keys } })
    saveBlob(blob, `${name}-objects.zip`)
  },
  backup: async (name: string) => {
    const blob = await fetchBlob(`${bucketPath(name)}/backup`)
    saveBlob(blob, `${name}-backup.zip`)
  },

  versioning: (name: string) => api<{ status: VersioningStatus }>(`${bucketPath(name)}/versioning`),
  setVersioning: (name: string, status: "enabled" | "suspended") =>
    api<Record<string, never>>(`${bucketPath(name)}/versioning`, { method: "PUT", body: { status } }),

  policy: (name: string) => api<{ policy: unknown }>(`${bucketPath(name)}/policy`),
  setPolicy: (name: string, policy: unknown) =>
    api<Record<string, never>>(`${bucketPath(name)}/policy`, { method: "PUT", body: { policy } }),
  deletePolicy: (name: string) =>
    api<Record<string, never>>(`${bucketPath(name)}/policy`, { method: "DELETE" }),

  lifecycle: (name: string) => api<{ rules: LifecycleRule[] }>(`${bucketPath(name)}/lifecycle`),
  setLifecycle: (name: string, rules: LifecycleRule[]) =>
    api<Record<string, never>>(`${bucketPath(name)}/lifecycle`, { method: "PUT", body: { rules } }),
  deleteLifecycle: (name: string) =>
    api<Record<string, never>>(`${bucketPath(name)}/lifecycle`, { method: "DELETE" }),

  config: (name: string) => api<BucketConfig>(`${bucketPath(name)}/config`),
  setConfig: (name: string, body: Partial<BucketConfig>) =>
    api<BucketConfig>(`${bucketPath(name)}/config`, { method: "PUT", body }),

  versions: (name: string, key: string, limit = 20, offset = 0) =>
    api<Paged<ObjectVersion>>(`${bucketPath(name)}/versions${qs({ key, limit, offset })}`),
  restoreVersion: (name: string, key: string, version_id: string) =>
    api<UploadResult>(`${bucketPath(name)}/versions/restore`, { method: "POST", body: { key, version_id } }),
  deleteVersion: (name: string, key: string, version_id: string) =>
    api<Record<string, never>>(`${bucketPath(name)}/versions${qs({ key, version_id })}`, { method: "DELETE" }),
  batchRestoreVersions: (name: string, items: { key: string; version_id: string }[]) =>
    api<{ restored: number; errors: unknown[]; total: number }>(`${bucketPath(name)}/versions/batch-restore`, {
      method: "POST",
      body: { items },
    }),
  compareVersions: (name: string, key: string, v1: string, v2: string) =>
    api<VersionCompareResult>(`${bucketPath(name)}/versions/compare${qs({ key, v1, v2 })}`),

  tags: (name: string, key: string) =>
    api<{ key: string; tags: Record<string, string> }>(`${bucketPath(name)}/tags${qs({ key })}`),
  setTags: (name: string, key: string, tags: Record<string, string>) =>
    api<{ key: string; tags: Record<string, string> }>(`${bucketPath(name)}/tags`, {
      method: "PUT",
      body: { key, tags },
    }),

  acl: (name: string, key: string) => api<{ key: string; acl: string }>(`${bucketPath(name)}/acl${qs({ key })}`),
  setAcl: (name: string, key: string, acl: string) =>
    api<unknown>(`${bucketPath(name)}/acl${qs({ key })}`, { method: "PUT", body: { acl } }),

  storageClass: (name: string, key: string, storage_class: string) =>
    api<unknown>(`${bucketPath(name)}/storage-class`, { method: "PUT", body: { key, storage_class } }),
  restoreObject: (name: string, key: string, days: number) =>
    api<unknown>(`${bucketPath(name)}/restore`, { method: "POST", body: { key, days } }),

  objectLock: (name: string, key: string, body: { retain_until?: string | null; legal_hold?: boolean }) =>
    api<unknown>(`${bucketPath(name)}/object-lock`, { method: "PUT", body: { key, ...body } }),

  replicationStatus: (name: string, key: string) =>
    api<ReplicationStatus>(`${bucketPath(name)}/replication-status${qs({ key })}`),

  presign: (
    name: string,
    key: string,
    expires_secs: number,
    opts: { password?: string; max_downloads?: number | null; note?: string } = {},
  ) =>
    api<PresignResult>(`${bucketPath(name)}/presign`, {
      method: "POST",
      body: { key, expires_secs, ...opts },
    }),

  content: (name: string, key: string) =>
    api<ObjectContent>(`${bucketPath(name)}/content${qs({ key })}`),
  saveContent: (name: string, key: string, content: string) =>
    api<{ key: string; size: number; etag: string; version_id?: string | null }>(
      `${bucketPath(name)}/content${qs({ key })}`,
      { method: "PUT", body: { content } },
    ),
  exif: (name: string, key: string) => api<ExifResult>(`${bucketPath(name)}/exif${qs({ key })}`),
  select: (
    name: string,
    key: string,
    sql: string,
    opts: { delimiter?: string; header?: boolean; format?: string } = {},
  ) =>
    api<SelectResult>(`${bucketPath(name)}/select`, {
      method: "POST",
      body: { key, sql, ...opts },
    }),
  runInventory: (name: string) => api<unknown>(`${bucketPath(name)}/inventory/run`, { method: "POST" }),

  multipartUploads: (name: string, limit = 20, offset = 0) =>
    api<Paged<MultipartUpload>>(`${bucketPath(name)}/multipart${qs({ limit, offset })}`),
  abortMultipart: (name: string, uploadId: string) =>
    api<Record<string, never>>(`${bucketPath(name)}/multipart/${encodeURIComponent(uploadId)}`, {
      method: "DELETE",
    }),
  imageTransform: (
    name: string,
    body: {
      key: string
      op: "crop" | "compress" | "resize"
      x?: number
      y?: number
      width?: number
      height?: number
      quality?: number
      output_key?: string
      overwrite?: boolean
    },
  ) =>
    api<{ key: string; etag: string; size: number; width?: number; height?: number }>(
      `${bucketPath(name)}/image-transform`,
      { method: "POST", body },
    ),
  restoreZip: async (name: string, file: File, conflict: "skip" | "overwrite" = "skip") => {
    const form = new FormData()
    form.append("file", file)
    form.append("conflict", conflict)
    return xhrJson<{ restored: number; skipped: number; errors: unknown[]; total: number }>(
      "POST",
      `${bucketPath(name)}/restore-zip`,
      form,
      null,
    )
  },
  restoreFromObject: (
    name: string,
    body: { source_bucket: string; source_key: string; conflict?: "skip" | "overwrite" },
  ) =>
    api<{ restored: number; skipped: number; errors: unknown[]; total: number }>(
      `${bucketPath(name)}/restore-from-object`,
      { method: "POST", body },
    ),

  previewBlob: (name: string, key: string) => fetchBlob(`${bucketPath(name)}/preview${qs({ key })}`),
  thumbnailBlob: (name: string, key: string, w = 96) =>
    fetchBlob(`${bucketPath(name)}/thumbnail${qs({ key, w })}`),
  download: async (name: string, key: string, versionId?: string) => {
    const resp = await authFetch(`${bucketPath(name)}/download${qs({ key, version_id: versionId })}`)
    if (!resp.ok) {
      noteStatus(resp.status, "/api/buckets/download")
      const data = await resp.json().catch(() => null)
      throw new ApiError(resp.status, data?.message ?? `下载失败（HTTP ${resp.status}）`)
    }
    const blob = await resp.blob()
    saveBlob(blob, key.split("/").filter(Boolean).pop() ?? key)
  },
}

/* ───────────────────────── Access Key ───────────────────────── */

export const accessKeys = {
  list: (limit = 20, offset = 0) =>
    api<Paged<AccessKey>>(`/api/access-keys${qs({ limit, offset })}`),
  create: (body: {
    description: string
    permission: KeyPermission
    buckets: string[] | null
    expires_at?: string
    ip_allowlist?: string
  }) => api<CreatedAccessKey>("/api/access-keys", { method: "POST", body }),
  rotate: (id: number) =>
    api<{ id: number; secret_key: string }>(`/api/access-keys/${id}/rotate`, { method: "POST" }),
  remove: (id: number) => api<Record<string, never>>(`/api/access-keys/${id}`, { method: "DELETE" }),
}

/* ───────────────────────── 用户 ───────────────────────── */

export const users = {
  list: (
    limit = 20,
    offset = 0,
    filters: { search?: string; role?: string; status?: string } = {},
  ) => api<UserPage>(`/api/users${qs({ limit, offset, ...filters })}`),
  create: (body: { username: string; password: string; role: Role; quota_bytes?: number | null }) =>
    api<{ id: number; username: string; role: Role; quota_bytes: number | null }>("/api/users", {
      method: "POST",
      body,
    }),
  patch: (id: number, body: { role?: Role; disabled?: boolean; quota_bytes?: number | null }) =>
    api<Record<string, never>>(`/api/users/${id}`, { method: "PATCH", body }),
  resetPassword: (id: number, new_password?: string) =>
    api<{ password: string }>(`/api/users/${id}/reset-password`, {
      method: "POST",
      body: new_password ? { new_password } : {},
    }),
  remove: (id: number) => api<Record<string, never>>(`/api/users/${id}`, { method: "DELETE" }),
  setPolicy: (id: number, policy: unknown) =>
    api<Record<string, never>>(`/api/users/${id}/policy`, { method: "PUT", body: { policy } }),
}

/* ───────────────────────── 搜索 / 回收站 / 分享 ───────────────────────── */

export interface SearchQuery {
  bucket?: string
  q?: string
  tag_key?: string
  tag_value?: string
  min_size?: number
  max_size?: number
  from?: string
  to?: string
  ext?: string
  limit?: number
  offset?: number
}

export const search = {
  objects: (q: SearchQuery) =>
    api<Paged<SearchItem>>(`/api/search${qs(q as Record<string, string | number>)}`),
}

export const recycle = {
  list: (params: { bucket?: string; limit?: number; offset?: number } = {}) =>
    api<Paged<RecycleItem>>(`/api/recycle${qs(params)}`),
  restore: (bucket: string, key: string) =>
    api<unknown>("/api/recycle/restore", { method: "POST", body: { bucket, key } }),
  purge: (bucket: string, key: string) =>
    api<unknown>("/api/recycle/purge", { method: "POST", body: { bucket, key } }),
  batchRestore: (items: { bucket: string; key: string }[]) =>
    api<{ restored: number; errors: { bucket: string; key: string; error: string }[] }>(
      "/api/recycle/restore",
      { method: "POST", body: { items } },
    ),
  batchPurge: (items: { bucket: string; key: string }[]) =>
    api<{ purged: number; errors: { bucket: string; key: string; error: string }[] }>(
      "/api/recycle/purge",
      { method: "POST", body: { items } },
    ),
  empty: (bucket?: string) =>
    api<{ purged: number; total: number; errors: { bucket: string; key: string; error: string }[] }>(
      "/api/recycle/empty",
      { method: "POST", body: bucket ? { bucket } : {} },
    ),
}

export const shares = {
  list: (params: { limit?: number; offset?: number } = {}) =>
    api<Paged<PresignedLink>>(`/api/presigned-links${qs(params)}`),
  revoke: (id: number) => api<Record<string, never>>(`/api/presigned-links/${id}`, { method: "DELETE" }),
}

/* ───────────────────────── 批量任务 / 迁移 ───────────────────────── */

export const batchJobs = {
  list: (limit = 20, offset = 0) =>
    api<Paged<BatchJob>>(`/api/batch-jobs${qs({ limit, offset })}`),
  create: (body: {
    kind: "copy" | "tag" | "restore" | "move" | "rename"
    bucket: string
    keys: string[]
    target_bucket?: string
    target_prefix?: string
    tags?: Record<string, string>
    restore_days?: number
    rename_find?: string
    rename_replace?: string
  }) =>
    api<{ id: number; kind: string; status: string; total: number; done: number }>("/api/batch-jobs", {
      method: "POST",
      body,
    }),
  get: (id: number) => api<BatchJob>(`/api/batch-jobs/${id}`),
  cancel: (id: number) => api<BatchJob>(`/api/batch-jobs/${id}/cancel`, { method: "POST" }),
  retry: (id: number) =>
    api<{ id: number; kind: string; status: string; total: number; done: number }>(
      `/api/batch-jobs/${id}/retry`,
      { method: "POST" },
    ),
}

export const migrations = {
  list: (limit = 20, offset = 0) =>
    api<Paged<MigrateJob>>(`/api/admin/migrate${qs({ limit, offset })}`),
  create: (source: string, target: string, include_versions = false) =>
    api<{ job_id: number }>("/api/admin/migrate", {
      method: "POST",
      body: { source, target, include_versions },
    }),
  get: (id: number) => api<MigrateJob>(`/api/admin/migrate/${id}`),
}

/* ───────────────────────── 管理员 ───────────────────────── */

export const admin = {
  settings: () => api<SystemSettings>("/api/admin/settings"),
  saveSettings: (body: Partial<SystemSettings> & Record<string, unknown>) =>
    api<SystemSettings>("/api/admin/settings", { method: "PUT", body }),

  audit: (
    params: {
      limit?: number
      offset?: number
      action?: string
      actor?: string
      target?: string
      q?: string
      from?: string
      to?: string
    } = {},
  ) => api<Paged<AuditItem>>(`/api/admin/audit${qs(params)}`),
  auditDetail: (id: number) =>
    api<AuditItem & { detail_json?: unknown }>(`/api/admin/audit/${id}`),
  auditExportCsv: async () => {
    const blob = await fetchBlob("/api/admin/audit/export.csv")
    saveBlob(blob, "audit-log.csv")
  },
  auditExportJson: async () => {
    const blob = await fetchBlob("/api/admin/audit/export.json")
    saveBlob(blob, "audit-log.json")
  },
  exportConfig: async () => {
    const blob = await fetchBlob("/api/admin/export")
    saveBlob(blob, "vaultine-config.json")
  },
  importConfig: (config: unknown, dry_run = false) =>
    api<{
      dry_run: boolean
      settings_applied: number
      buckets_created: number
      buckets_updated: number
      warnings: string[]
      errors: unknown[]
      ignored_fields: string[]
    }>("/api/admin/import", { method: "POST", body: { config, dry_run } }),
  metricsOverview: (minutes = 60) =>
    api<MetricsOverview>(`/api/admin/metrics/overview${qs({ minutes })}`),
  backupRuns: (limit = 20, offset = 0, kind?: string) =>
    api<Paged<BackupRun>>(`/api/admin/backup/runs${qs({ limit, offset, kind })}`),
  verifyBackup: (body: { source?: string; bucket?: string; key?: string } = {}) =>
    api<BackupVerifyResult>("/api/admin/backup/verify", { method: "POST", body }),
  notificationStats: () => api<NotificationStats>("/api/admin/notifications/stats"),

  health: () => api<HealthDetail>("/api/admin/health-detail"),
  logs: (level?: string, limit = 100, offset = 0) =>
    api<{
      items: LogLine[]
      total: number
      total_buffered: number
      limit: number
      offset: number
      note: string
    }>(`/api/admin/logs${qs({ level, limit, offset })}`),
  updateCheck: () => api<UpdateCheck>("/api/admin/update-check"),

  runLifecycle: () =>
    api<{ expired_objects: number; aborted_multipart: number; expired_versions: number }>(
      "/api/admin/lifecycle/run",
      { method: "POST" },
    ),
  runBackup: () => api<unknown>("/api/admin/backup/run", { method: "POST" }),
  runExternalBackup: () =>
    api<{
      uploaded: number
      skipped: number
      errors: unknown
      total: number
      endpoint: string
      bucket: string
      prefix: string
    }>("/api/admin/backup/external/run", { method: "POST" }),
  checkAlerts: () => api<{ disk_pct: number; alerts: unknown }>("/api/admin/alerts/check", { method: "POST" }),
  alertsHistory: (limit = 20, offset = 0) =>
    api<Paged<AlertEvent>>(`/api/admin/alerts/history${qs({ limit, offset })}`),
  testAlert: () => api<{ sent: boolean }>("/api/admin/alerts/test", { method: "POST" }),
  externalManifest: (limit = 20, offset = 0) =>
    api<Paged<ExternalBackupItem> & { last_run_at: number; last_report: unknown }>(
      `/api/admin/backup/external/manifest${qs({ limit, offset })}`,
    ),
  restoreExternal: (bucket: string, key: string) =>
    api<{ bucket: string; key: string; size: number; etag: string }>(
      "/api/admin/backup/external/restore",
      { method: "POST", body: { bucket, key } },
    ),

  integrity: () =>
    api<{ report: IntegrityReport | null; interval_hours: number; last_run_at: number }>(
      "/api/admin/integrity",
    ),
  runIntegrity: (clean_orphans = false) =>
    api<IntegrityReport>("/api/admin/integrity/run", { method: "POST", body: { clean_orphans } }),

  sseStatus: () => api<SseStatus>("/api/admin/sse/status"),
  sseRotate: () =>
    api<{ rotating: boolean; from_version: number; to_version: number; total: number; done: number }>(
      "/api/admin/sse/rotate",
      { method: "POST" },
    ),
  sseExportKey: () =>
    api<{ key_hex: string; key_version: number; warning: string }>("/api/admin/sse/export-key"),

  notificationQueue: (status?: string, limit = 20, offset = 0) =>
    api<Paged<NotificationItem>>(`/api/admin/notification-queue${qs({ status, limit, offset })}`),
  retryNotification: (id: number) =>
    api<NotificationItem>(`/api/admin/notification-queue/${id}/retry`, { method: "POST" }),

  recycleCleanup: () =>
    api<{ cleaned: number; retention_days: number }>("/api/admin/recycle/cleanup", { method: "POST" }),
}

export const docs = {
  openapi: async (): Promise<Record<string, unknown>> => {
    const resp = await authFetch("/api/openapi.json")
    if (!resp.ok) {
      noteStatus(resp.status, "/api/openapi.json")
      throw new ApiError(resp.status, `获取接口文档失败（HTTP ${resp.status}）`)
    }
    return (await resp.json()) as Record<string, unknown>
  },
}

/* ───────────────────────── 上传引擎 ───────────────────────── */

export interface ResumeRecord {
  bucket: string
  key: string
  upload_id: string
  fileName: string
  fileSize: number
  partSize: number
  updatedAt: number
}

const RESUME_KEY = "vaultine.resume-uploads"

export function listResumeUploads(): ResumeRecord[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RESUME_KEY) ?? "[]")
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (r): r is ResumeRecord =>
          !!r &&
          typeof r.bucket === "string" &&
          typeof r.key === "string" &&
          typeof r.upload_id === "string" &&
          typeof r.fileName === "string" &&
          typeof r.fileSize === "number" &&
          typeof r.partSize === "number",
      )
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  } catch {
    return []
  }
}

function saveResumeUploads(list: ResumeRecord[]) {
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify(list))
  } catch {
    // 配额满时忽略
  }
}

export function upsertResumeUpload(rec: ResumeRecord) {
  const list = listResumeUploads().filter((r) => r.upload_id !== rec.upload_id)
  saveResumeUploads([rec, ...list].slice(0, 20))
}

export function removeResumeUpload(uploadId: string) {
  saveResumeUploads(listResumeUploads().filter((r) => r.upload_id !== uploadId))
}

export async function abandonResumeUpload(rec: ResumeRecord): Promise<void> {
  try {
    await api(`${bucketPath(rec.bucket)}/multipart/${enc(rec.upload_id)}`, { method: "DELETE" })
  } finally {
    removeResumeUpload(rec.upload_id)
  }
}

export interface UploadedPart {
  part_number: number
  size?: number
  etag?: string
}

export async function listMultipartParts(bucket: string, uploadId: string): Promise<UploadedPart[]> {
  const d = await api<unknown>(`${bucketPath(bucket)}/multipart/${enc(uploadId)}/parts`)
  const arr: unknown[] = Array.isArray(d)
    ? d
    : Array.isArray((d as { parts?: unknown })?.parts)
      ? (d as { parts: unknown[] }).parts
      : Array.isArray((d as { items?: unknown })?.items)
        ? (d as { items: unknown[] }).items
        : []
  return arr.flatMap((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>
    const n = Number(o.part_number ?? o.partNumber ?? o.number ?? o.n)
    if (!Number.isInteger(n) || n < 1) return []
    return [
      {
        part_number: n,
        size: typeof o.size === "number" ? o.size : undefined,
        etag: typeof o.etag === "string" ? o.etag : undefined,
      },
    ]
  })
}

let partSizeCache: number | null = null

/** 分片大小（字节），来自系统设置，默认 8MB。 */
export async function partSizeBytes(): Promise<number> {
  if (partSizeCache) return partSizeCache
  try {
    const d = await api<{ multipart_part_size_mb?: number }>("/api/admin/settings")
    const mb = d.multipart_part_size_mb
    partSizeCache = (mb && mb >= 1 && mb <= 1024 ? mb : 8) * 1024 * 1024
  } catch {
    partSizeCache = 8 * 1024 * 1024
  }
  return partSizeCache
}

function uploadDirect(
  bucket: string,
  key: string,
  file: File,
  onPct: (pct: number) => void,
  signal?: AbortSignal,
): Promise<UploadResult> {
  const form = new FormData()
  form.append("file", file)
  return xhrJson<UploadResult>(
    "POST",
    `${bucketPath(bucket)}/upload?key=${enc(key)}`,
    form,
    null,
    (loaded, total) => onPct(Math.min(100, Math.round((loaded / total) * 100))),
    signal,
  )
}

export async function uploadMultipart(
  bucket: string,
  key: string,
  file: File,
  onPct: (pct: number) => void,
  opts: { resumeUploadId?: string; partSize?: number; signal?: AbortSignal } = {},
): Promise<UploadResult> {
  const partSize = opts.partSize ?? (await partSizeBytes())
  const partCount = Math.max(1, Math.ceil(file.size / partSize))
  let uploadId = opts.resumeUploadId ?? ""
  const doneParts = new Set<number>()

  if (uploadId) {
    try {
      const parts = await listMultipartParts(bucket, uploadId)
      let mismatch = false
      for (const part of parts) {
        const expected = Math.min(partSize, file.size - (part.part_number - 1) * partSize)
        if (
          part.part_number < 1 ||
          part.part_number > partCount ||
          (part.size !== undefined && part.size !== expected)
        ) {
          mismatch = true
          break
        }
        doneParts.add(part.part_number)
      }
      if (mismatch) {
        await api(`${bucketPath(bucket)}/multipart/${enc(uploadId)}`, { method: "DELETE" }).catch(() => {})
        removeResumeUpload(uploadId)
        doneParts.clear()
        uploadId = ""
      }
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
        removeResumeUpload(uploadId)
        uploadId = ""
      } else throw e
    }
  }

  if (!uploadId) {
    const init = await api<{ upload_id: string }>(`${bucketPath(bucket)}/multipart/init`, {
      method: "POST",
      body: { key, content_type: file.type || "application/octet-stream" },
    })
    uploadId = init.upload_id
  }

  const record: ResumeRecord = {
    bucket,
    key,
    upload_id: uploadId,
    fileName: file.name,
    fileSize: file.size,
    partSize,
    updatedAt: Date.now(),
  }
  upsertResumeUpload(record)

  const base = `${bucketPath(bucket)}/multipart/${enc(uploadId)}`
  let sentBefore = 0
  for (const n of doneParts) sentBefore += Math.min(partSize, file.size - (n - 1) * partSize)
  onPct(Math.min(99, Math.floor((sentBefore / file.size) * 100)))

  const queue: number[] = []
  for (let n = 1; n <= partCount; n += 1) if (!doneParts.has(n)) queue.push(n)
  const partLoaded = new Map<number, number>()
  const report = () => {
    let active = 0
    for (const v of partLoaded.values()) active += v
    onPct(Math.min(99, Math.floor(((sentBefore + active) / file.size) * 100)))
  }
  const batchCtrl = new AbortController()
  const onAbort = () => batchCtrl.abort()
  opts.signal?.addEventListener("abort", onAbort, { once: true })
  if (opts.signal?.aborted) batchCtrl.abort()
  let cursor = 0
  let firstError: unknown = null
  const worker = async () => {
    while (true) {
      if (firstError) return
      if (batchCtrl.signal.aborted) {
        firstError = new DOMException("aborted", "AbortError")
        return
      }
      const idx = cursor++
      if (idx >= queue.length) return
      const n = queue[idx]
      const start = (n - 1) * partSize
      const chunk = file.slice(start, Math.min(start + partSize, file.size))
      try {
        await xhrJson(
          "PUT",
          `${base}/parts/${n}`,
          chunk,
          "application/octet-stream",
          (loaded) => {
            partLoaded.set(n, Math.min(loaded, chunk.size))
            report()
          },
          batchCtrl.signal,
        )
        partLoaded.delete(n)
        sentBefore += chunk.size
        report()
        upsertResumeUpload({ ...record, updatedAt: Date.now() })
      } catch (e) {
        firstError = firstError ?? e
        batchCtrl.abort()
        return
      }
    }
  }
  try {
    const concurrency = Math.min(3, Math.max(1, queue.length))
    await Promise.all(Array.from({ length: concurrency }, () => worker()))
    if (firstError) throw firstError
    const result = await api<UploadResult>(`${base}/complete`, { method: "POST" })
    removeResumeUpload(uploadId)
    onPct(100)
    return result
  } catch (e) {
    upsertResumeUpload({ ...record, updatedAt: Date.now() })
    throw e
  } finally {
    opts.signal?.removeEventListener("abort", onAbort)
  }
}

export async function uploadObject(
  bucket: string,
  key: string,
  file: File,
  onPct: (pct: number) => void,
  opts: { resume?: ResumeRecord; signal?: AbortSignal } = {},
): Promise<UploadResult> {
  if (opts.resume) {
    return uploadMultipart(bucket, opts.resume.key, file, onPct, {
      resumeUploadId: opts.resume.upload_id,
      partSize: opts.resume.partSize,
      signal: opts.signal,
    })
  }
  const partSize = await partSizeBytes()
  if (file.size <= partSize) return uploadDirect(bucket, key, file, onPct, opts.signal)
  const prior = listResumeUploads().find(
    (r) => r.bucket === bucket && r.key === key && r.fileName === file.name && r.fileSize === file.size,
  )
  return prior
    ? uploadMultipart(bucket, key, file, onPct, {
        resumeUploadId: prior.upload_id,
        partSize: prior.partSize,
        signal: opts.signal,
      })
    : uploadMultipart(bucket, key, file, onPct, { signal: opts.signal })
}

/* ───────────────────────── 存储级别工具 ───────────────────────── */

export const isArchivedClass = (sc?: string | null): boolean => !!sc && /glacier|archive|deep/i.test(sc)

export const storageClassLabel = (sc?: string | null): string => {
  if (!sc) return "标准"
  if (/deep/i.test(sc)) return "深度归档"
  if (isArchivedClass(sc)) return "归档"
  if (/standard/i.test(sc)) return "标准"
  return sc
}

/** 归档对象当前是否有可读的解冻副本。 */
export function isRestored(o: { restore_until?: string | null }): boolean {
  const until = o.restore_until
  if (!until) return false
  const t = new Date(until).getTime()
  return Number.isFinite(t) && t > Date.now()
}
