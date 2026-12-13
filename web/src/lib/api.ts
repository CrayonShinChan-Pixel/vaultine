/*
 * REST client — strictly per ~/workspace/object-store/CONTRACT.md.
 * Unified envelope {code,message,data}, code=0 is success.
 * Auth: Authorization: Bearer <token>, token kept in localStorage.
 */

export type Role = 'admin' | 'user';

export interface User {
  id: number;
  username: string;
  /** v2; absent on a v1 backend — treat as non-admin. */
  role?: Role;
}

export interface ManagedUser {
  id: number;
  username: string;
  role: Role;
  disabled: boolean;
  bucket_count: number;
  created_at: string | number;
  /** IAM policy JSON (object or string); null/absent = no policy. */
  policy?: unknown;
}

export type VersioningStatus = 'disabled' | 'enabled' | 'suspended';

export interface LifecycleRule {
  id?: string;
  prefix: string;
  expire_days: number;
  /** Calendar expiration date YYYY-MM-DD (UTC); null/absent = disabled. */
  expire_date?: string | null;
  abort_multipart_days: number;
  noncurrent_expire_days: number;
  tag_key?: string | null;
  tag_value?: string | null;
}

export interface BucketConfig {
  quota_bytes: number | null;
  quota_objects: number | null;
  used_bytes: number;
  used_objects: number;
  cors: CorsRule[] | null;
  website: { enabled?: boolean; index?: string; error?: string } | null;
  object_lock_days: number | null;
  encryption: boolean;
  replication: {
    enabled?: boolean; target_bucket?: string; prefix?: string; delete_sync?: boolean;
  } | null;
  notification: { url?: string; events?: string[]; prefix?: string; suffix?: string } | null;
  inventory?: { enabled?: boolean; target_bucket?: string; prefix?: string } | null;
}

export interface CorsRule {
  allowed_origins: string[];
  allowed_methods: string[];
  allowed_headers?: string[];
  expose_headers?: string[];
  max_age_secs?: number;
}

export interface AuditItem {
  id: number;
  actor: string;
  action: string;
  target: string;
  ip: string;
  detail: string;
  created_at: string;
}

export interface UsagePoint {
  total_bytes: number;
  objects: number;
  buckets: number;
  created_at: string;
}

export interface ObjectVersion {
  version_id: string;
  size: number;
  etag: string;
  last_modified: string | number;
  is_latest: boolean;
  is_delete_marker: boolean;
}

export type KeyPermission = 'full' | 'readonly' | 'readwrite';

export interface Stats {
  buckets: number;
  objects: number;
  total_bytes: number;
  access_keys: number;
}

export interface Bucket {
  name: string;
  created_at: string | number;
  object_count: number;
  total_bytes: number;
  /** v2 additions; absent on a v1 backend. */
  owner?: string;
  versioning?: VersioningStatus;
  quota_bytes?: number | null;
  quota_objects?: number | null;
  encryption?: boolean;
}

export interface FolderItem {
  name: string;
  prefix: string;
}

export interface ObjectItem {
  key: string;
  name: string;
  size: number;
  etag: string;
  content_type: string;
  last_modified: string | number;
  storage_class?: string;
  acl?: string;
  restore_status?: string | null;
  restored_until?: string | number | null;
  restore_expires_at?: string | number | null;
}

export interface ObjectList {
  prefix: string;
  folders: FolderItem[];
  objects: ObjectItem[];
}

export interface ObjectDetail {
  key: string;
  size: number;
  etag: string;
  content_type: string;
  last_modified: string | number;
  metadata: Record<string, string> | null;
  version_id?: string | null;
  tags?: Record<string, string>;
  retain_until?: string | null;
  legal_hold?: boolean;
  encrypted?: boolean;
  storage_class?: string;
  acl?: string;
  restore_status?: string | null;
  restored_until?: string | number | null;
  restore_expires_at?: string | number | null;
}

export interface AccessKey {
  id: number;
  access_key: string;
  description: string;
  created_at: string | number;
  last_used_at: string | number | null;
  /** v2 additions; absent on a v1 backend (= full, all buckets). */
  permission?: KeyPermission;
  buckets?: string[] | null;
  owner?: string;
}

export interface CreatedAccessKey {
  id: number;
  access_key: string;
  secret_key: string;
}

export interface UploadResult {
  key: string;
  size: number;
  etag: string;
}

const TOKEN_KEY = 'os_token';
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) =>
  t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);

export class ApiError extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}

/** Fired when any authenticated call returns 401; App listens and logs out. */
export const UNAUTHORIZED_EVENT = 'os-unauthorized';

function noteStatus(status: number, path: string) {
  if (status === 401 && !path.startsWith('/api/auth/login')) {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  let resp: Response;
  try {
    resp = await fetch(path, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, '网络错误，无法连接服务器');
  }
  const data = await resp.json().catch(() => null);
  noteStatus(resp.status, path);
  if (!resp.ok || !data || data.code !== 0) {
    throw new ApiError(resp.status, data?.message ?? `请求失败 HTTP ${resp.status}`);
  }
  return data.data as T;
}

const enc = encodeURIComponent;
export const bucketPath = (bucket: string) => `/api/buckets/${enc(bucket)}`;

// ---------- upload: small file direct, >8MB multipart with progress ----------

export const MULTIPART_THRESHOLD = 8 * 1024 * 1024;

let partSizeCache: number | null = null;
/** Part size from system settings (MB), cached per page load; default 8MB. */
export async function partSizeBytes(): Promise<number> {
  if (partSizeCache) return partSizeCache;
  try {
    const d = await api<{ multipart_part_size_mb?: number }>('/api/admin/settings');
    const mb = d.multipart_part_size_mb;
    partSizeCache = (mb && mb >= 1 && mb <= 1024 ? mb : 8) * 1024 * 1024;
  } catch {
    partSizeCache = MULTIPART_THRESHOLD;
  }
  return partSizeCache;
}

function xhrJson<T>(
  method: string,
  path: string,
  body: XMLHttpRequestBodyInit,
  contentType: string | null,
  onProgress?: (loaded: number, total: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, path);
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    if (contentType) xhr.setRequestHeader('Content-Type', contentType);
    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded, e.total);
      };
    }
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        noteStatus(xhr.status, path);
        if (xhr.status >= 200 && xhr.status < 300 && data.code === 0) resolve(data.data as T);
        else reject(new ApiError(xhr.status, data.message ?? `上传失败 HTTP ${xhr.status}`));
      } catch {
        reject(new ApiError(xhr.status, `上传失败 HTTP ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, '网络错误，上传失败'));
    xhr.send(body);
  });
}

/** POST /api/buckets/{name}/upload?key=  (multipart/form-data, file field) */
function uploadDirect(
  bucket: string,
  key: string,
  file: File,
  onPct: (pct: number) => void,
): Promise<UploadResult> {
  const form = new FormData();
  form.append('file', file);
  return xhrJson<UploadResult>(
    'POST',
    `${bucketPath(bucket)}/upload?key=${enc(key)}`,
    form,
    null,
    (loaded, total) => onPct(Math.min(100, Math.round((loaded / total) * 100))),
  );
}

/**
 * REST multipart (断点续传 endpoints in the contract):
 *   POST   /api/buckets/{name}/multipart/init {key,content_type} -> {upload_id}
 *   GET    /api/buckets/{name}/multipart/{upload_id}/parts -> uploaded parts
 *   PUT    /api/buckets/{name}/multipart/{upload_id}/parts/{n} (raw body)
 *   POST   /api/buckets/{name}/multipart/{upload_id}/complete -> {key,size,etag}
 *   DELETE /api/buckets/{name}/multipart/{upload_id}  (abort)
 * Parts are sent sequentially; progress is byte-weighted overall.
 *
 * Resume: every multipart upload is recorded in localStorage
 * (`os-resume-uploads`) so an interrupted upload (page close / network
 * drop) can continue later by re-selecting the same file — already
 * uploaded parts are skipped. The record is removed on completion;
 * on failure it is kept (parts are NOT aborted) for resume.
 */

export interface ResumeRecord {
  bucket: string;
  key: string;
  upload_id: string;
  fileName: string;
  fileSize: number;
  partSize: number;
  updatedAt: number;
}

const RESUME_KEY = 'os-resume-uploads';

export function listResumeUploads(): ResumeRecord[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RESUME_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((r): r is ResumeRecord => !!r
      && typeof r.bucket === 'string' && typeof r.key === 'string'
      && typeof r.upload_id === 'string' && typeof r.fileName === 'string'
      && typeof r.fileSize === 'number' && typeof r.partSize === 'number')
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  } catch { return []; }
}

function saveResumeUploads(list: ResumeRecord[]) {
  try { localStorage.setItem(RESUME_KEY, JSON.stringify(list)); } catch { /* quota */ }
}

export function upsertResumeUpload(rec: ResumeRecord) {
  const list = listResumeUploads().filter((r) => r.upload_id !== rec.upload_id);
  saveResumeUploads([rec, ...list].slice(0, 20));
}

export function removeResumeUpload(uploadId: string) {
  saveResumeUploads(listResumeUploads().filter((r) => r.upload_id !== uploadId));
}

/** Give up a resumable upload: abort server-side parts + clear the record. */
export async function abandonResumeUpload(rec: ResumeRecord): Promise<void> {
  try {
    await api(`${bucketPath(rec.bucket)}/multipart/${enc(rec.upload_id)}`, { method: 'DELETE' });
  } finally {
    removeResumeUpload(rec.upload_id);
  }
}

export interface UploadedPart { part_number: number; size?: number; etag?: string }

/** GET multipart parts; tolerates {parts}|{items}|bare array shapes. */
export async function listMultipartParts(bucket: string, uploadId: string): Promise<UploadedPart[]> {
  const d = await api<unknown>(
    `${bucketPath(bucket)}/multipart/${enc(uploadId)}/parts`);
  const arr: unknown[] = Array.isArray(d)
    ? d
    : Array.isArray((d as { parts?: unknown })?.parts)
      ? (d as { parts: unknown[] }).parts
      : Array.isArray((d as { items?: unknown })?.items)
        ? (d as { items: unknown[] }).items
        : [];
  return arr.flatMap((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const n = Number(o.part_number ?? o.partNumber ?? o.number ?? o.n);
    if (!Number.isInteger(n) || n < 1) return [];
    return [{
      part_number: n,
      size: typeof o.size === 'number' ? o.size : undefined,
      etag: typeof o.etag === 'string' ? o.etag : undefined,
    }];
  });
}

export async function uploadMultipart(
  bucket: string,
  key: string,
  file: File,
  onPct: (pct: number) => void,
  opts: { resumeUploadId?: string; partSize?: number } = {},
): Promise<UploadResult> {
  const partSize = opts.partSize ?? await partSizeBytes();
  const partCount = Math.max(1, Math.ceil(file.size / partSize));
  let uploadId = opts.resumeUploadId ?? '';
  const doneParts = new Set<number>();
  if (uploadId) {
    // Resuming: ask the server which parts already landed and skip them.
    try {
      const parts = await listMultipartParts(bucket, uploadId);
      for (const part of parts) {
        if (part.part_number <= partCount) doneParts.add(part.part_number);
      }
    } catch (e) {
      // Upload session already gone server-side: drop the stale record
      // and fall through to a fresh multipart upload of the same file.
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
        removeResumeUpload(uploadId);
        uploadId = '';
      } else throw e;
    }
  }
  if (!uploadId) {
    const init = await api<{ upload_id: string }>(
      `${bucketPath(bucket)}/multipart/init`,
      { method: 'POST', body: { key, content_type: file.type || 'application/octet-stream' } },
    );
    uploadId = init.upload_id;
  }
  const record: ResumeRecord = {
    bucket, key, upload_id: uploadId,
    fileName: file.name, fileSize: file.size, partSize, updatedAt: Date.now(),
  };
  upsertResumeUpload(record);
  const base = `${bucketPath(bucket)}/multipart/${enc(uploadId)}`;
  let sentBefore = 0;
  for (const n of doneParts) {
    sentBefore += Math.min(partSize, file.size - (n - 1) * partSize);
  }
  onPct(Math.min(99, Math.floor((sentBefore / file.size) * 100)));
  try {
    for (let n = 1; n <= partCount; n += 1) {
      if (doneParts.has(n)) continue;
      const start = (n - 1) * partSize;
      const chunk = file.slice(start, Math.min(start + partSize, file.size));
      // eslint-disable-next-line no-await-in-loop -- sequential parts keep progress + server load sane
      await xhrJson(
        'PUT',
        `${base}/parts/${n}`,
        chunk,
        'application/octet-stream',
        (loaded) => onPct(Math.min(99, Math.floor(((sentBefore + loaded) / file.size) * 100))),
      );
      sentBefore += chunk.size;
      onPct(Math.min(99, Math.floor((sentBefore / file.size) * 100)));
      upsertResumeUpload({ ...record, updatedAt: Date.now() });
    }
    const result = await api<UploadResult>(`${base}/complete`, { method: 'POST' });
    removeResumeUpload(uploadId);
    onPct(100);
    return result;
  } catch (e) {
    // Keep server-side parts + local record so the upload can resume;
    // the bucket page banner offers 继续 / 放弃 (abort).
    upsertResumeUpload({ ...record, updatedAt: Date.now() });
    throw e;
  }
}

export async function uploadObject(
  bucket: string,
  key: string,
  file: File,
  onPct: (pct: number) => void,
  opts: { resume?: ResumeRecord } = {},
): Promise<UploadResult> {
  if (opts.resume) {
    return uploadMultipart(bucket, opts.resume.key, file, onPct, {
      resumeUploadId: opts.resume.upload_id, partSize: opts.resume.partSize,
    });
  }
  const partSize = await partSizeBytes();
  if (file.size <= partSize) return uploadDirect(bucket, key, file, onPct);
  // Same bucket+key+file already has an interrupted upload: resume it.
  const prior = listResumeUploads().find((r) => r.bucket === bucket && r.key === key
    && r.fileName === file.name && r.fileSize === file.size);
  return prior
    ? uploadMultipart(bucket, key, file, onPct, {
      resumeUploadId: prior.upload_id, partSize: prior.partSize,
    })
    : uploadMultipart(bucket, key, file, onPct);
}

// ---------- download: GET /api/buckets/{name}/download?key= (file stream) ----------

export async function downloadObject(bucket: string, key: string, versionId?: string): Promise<void> {
  const token = getToken();
  let resp: Response;
  try {
    const qs = versionId ? `&version_id=${enc(versionId)}` : '';
    resp = await fetch(`${bucketPath(bucket)}/download?key=${enc(key)}${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch {
    throw new ApiError(0, '网络错误，下载失败');
  }
  if (!resp.ok) {
    noteStatus(resp.status, '/api/buckets/download');
    const data = await resp.json().catch(() => null);
    throw new ApiError(resp.status, data?.message ?? `下载失败 HTTP ${resp.status}`);
  }
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = key.split('/').filter(Boolean).pop() ?? key;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------- blob helpers (preview / zip / export) ----------

export async function fetchBlob(path: string, opts: { method?: string; body?: unknown } = {}): Promise<Blob> {
  const token = getToken();
  let resp: Response;
  try {
    resp = await fetch(path, {
      method: opts.method ?? 'GET',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, '网络错误，请求失败');
  }
  if (!resp.ok) {
    noteStatus(resp.status, path);
    const data = await resp.json().catch(() => null);
    throw new ApiError(resp.status, data?.message ?? `请求失败 HTTP ${resp.status}`);
  }
  return resp.blob();
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function previewBlob(bucket: string, key: string): Promise<Blob> {
  return fetchBlob(`${bucketPath(bucket)}/preview?key=${enc(key)}`);
}

export async function batchDownloadZip(bucket: string, keys: string[]): Promise<void> {
  const blob = await fetchBlob(`${bucketPath(bucket)}/batch-download`, {
    method: 'POST', body: { keys },
  });
  saveBlob(blob, `${bucket}-objects.zip`);
}

export async function bucketBackupZip(bucket: string): Promise<void> {
  const blob = await fetchBlob(`${bucketPath(bucket)}/backup`);
  saveBlob(blob, `${bucket}-backup.zip`);
}

export async function exportConfigJson(): Promise<void> {
  const blob = await fetchBlob('/api/admin/export');
  saveBlob(blob, 'object-store-config.json');
}

// ---------- batch 2: search / recycle / share links / folder ops / etc ----------

export interface SearchItem {
  bucket: string;
  key: string;
  size: number;
  etag: string;
  content_type: string;
  last_modified: string | number;
  tags?: Record<string, string> | { key: string; value: string }[] | null;
  storage_class?: string;
  restore_status?: string | null;
  restored_until?: string | number | null;
  restore_expires_at?: string | number | null;
}

export interface RecycleItem {
  bucket: string;
  key: string;
  version_id: string;
  deleted_at: string | number;
  size: number;
}

export interface PresignedLink {
  id: number;
  bucket: string;
  key: string;
  expires_at: string | number;
  created_by: string;
  revoked: boolean;
  created_at: string | number;
  url: string;
}

export interface FolderOpResult {
  done: number;
  skipped: number;
  errors: unknown[];
}

export interface MigrateJob {
  id: number | string;
  source: string;
  target: string;
  status: string;
  total: number;
  done: number;
  errors: unknown[] | number;
  created_at: string | number;
  finished_at?: string | number | null;
  include_versions?: boolean;
}

export interface SelectResult {
  columns: string[];
  rows: unknown[][];
  row_count: number;
  truncated: boolean;
}

/** Storage class helpers: STANDARD vs archived (GLACIER / ARCHIVE / DEEP*). */
export const isArchivedClass = (sc?: string | null): boolean =>
  !!sc && /glacier|archive|deep/i.test(sc);

export const storageClassLabel = (sc?: string | null): string => {
  if (!sc) return '标准';
  if (/deep/i.test(sc)) return '深度归档';
  if (isArchivedClass(sc)) return '归档';
  if (/standard/i.test(sc)) return '标准';
  return sc;
};

/** True when an archived object currently has a live restored copy. */
export function isRestored(o: {
  restore_status?: string | null;
  restored_until?: string | number | null;
  restore_expires_at?: string | number | null;
}): boolean {
  const until = o.restored_until ?? o.restore_expires_at;
  if (until != null && until !== '') {
    const t = typeof until === 'number'
      ? (until < 1e12 ? until * 1000 : until)
      : new Date(until).getTime();
    if (Number.isFinite(t)) return t > Date.now();
  }
  return !!o.restore_status && /restored|available|complete|done/i.test(o.restore_status);
}

export async function folderDownloadZip(bucket: string, prefix: string): Promise<void> {
  const blob = await fetchBlob(`${bucketPath(bucket)}/folder/download`, {
    method: 'POST', body: { prefix },
  });
  const name = prefix.replace(/\/+$/, '').split('/').filter(Boolean).pop() ?? bucket;
  saveBlob(blob, `${name}.zip`);
}

export async function auditExportCsv(): Promise<void> {
  const blob = await fetchBlob('/api/admin/audit/export.csv');
  saveBlob(blob, 'audit-log.csv');
}

// ---------- batch 3: thumbnails / image tools / editor / admin ops ----------

export interface ExifResult {
  format?: string;
  width?: number;
  height?: number;
  exif?: Record<string, unknown> | null;
}

export interface ObjectContent {
  content: string;
  size: number;
  etag?: string;
  content_type?: string;
}

export interface ReplicationStatus {
  replicated: boolean;
  replicated_at?: string | number | null;
  target_bucket?: string | null;
}

export interface BatchJob {
  id: number | string;
  kind: string;
  bucket?: string;
  status: string;
  total?: number;
  done?: number;
  errors?: unknown[] | number;
  created_at?: string | number;
  finished_at?: string | number | null;
  message?: string;
}

export interface RestoreResult {
  restored: number;
  skipped: number;
  errors: unknown[] | number;
}

export interface IntegrityReport {
  checked?: number;
  missing?: number;
  size_mismatch?: number;
  etag_mismatch?: number;
  orphans?: string[];
  orphans_cleaned?: number;
  ran_at?: string | number | null;
}

export interface HealthDetail {
  pg?: boolean | string;
  redis?: boolean | string;
  disk_total?: number;
  disk_free?: number;
  disk_pct?: number;
  version?: string;
  uptime_secs?: number;
  buckets?: number;
  objects?: number;
  total_bytes?: number;
}

export interface SseStatus {
  rotating?: boolean;
  done?: number;
  total?: number;
  has_key?: boolean;
}

export interface NotificationQueueItem {
  id: number | string;
  bucket?: string;
  key?: string;
  event?: string;
  url?: string;
  status?: string;
  attempts?: number;
  last_error?: string;
  created_at?: string | number;
  next_retry_at?: string | number | null;
}

export interface LogLine {
  ts: string | number;
  level: string;
  message: string;
}

export interface UpdateCheck {
  current_version?: string;
  latest_sha?: string;
  latest_date?: string;
  html_url?: string;
  update_available?: boolean;
  error?: string;
}

/** GET thumbnail image blob (auth header, so fetch -> objectURL by caller). */
export async function thumbnailBlob(bucket: string, key: string, w = 96): Promise<Blob> {
  return fetchBlob(`${bucketPath(bucket)}/thumbnail?key=${enc(key)}&w=${w}`);
}

/** Multipart POST with the unified envelope (restore-zip). */
export function postForm<T = unknown>(path: string, form: FormData): Promise<T> {
  return xhrJson<T>('POST', path, form, null);
}
