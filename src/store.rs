use crate::auth;
use crate::util;
use axum::body::Bytes;
use chrono::{DateTime, Utc};
use futures::{Stream, StreamExt};
use md5::{Digest as _, Md5};
use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::postgres::PgPool;
use sqlx::Row;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub redis: Option<redis::aio::ConnectionManager>,
    pub data_dir: PathBuf,
    pub dist_dir: PathBuf,
    pub master_key: [u8; 32],
    /// Absolute directory where new object blobs are written
    /// (system setting `storage_prefix`, default <data_dir>/objects).
    /// Existing objects keep their recorded storage_path, so changing
    /// it only affects new writes.
    pub storage_prefix: std::sync::Arc<std::sync::RwLock<String>>,
    /// Virtual-host style domain (system setting `virtual_host_domain`,
    /// empty = disabled): Host `{bucket}.<domain>` resolves to that bucket.
    pub virtual_host_domain: std::sync::Arc<std::sync::RwLock<String>>,
    /// Cached active SSE master key (root key). v1 lives in system_settings
    /// `sse_key`; after a rotation the active key is `sse_key_v{n}` (n>=2),
    /// the previous key is kept in `sse_key_old`, and `sse_key_version`
    /// records n. Every generation is retained so DEKs wrapped by older
    /// master keys stay unwrappable.
    /// Envelope encryption: each object blob is encrypted with its own random
    /// data key (DEK); the DEK is wrapped by the master key and stored in
    /// `object_keys`. Master key rotation only re-wraps DEKs.
    pub sse_key: std::sync::Arc<std::sync::RwLock<Option<[u8; 32]>>>,
    pub sse_key_version: std::sync::Arc<std::sync::RwLock<i32>>,
    /// Service mode flags (system_settings read_only_mode / maintenance_mode).
    /// Guards reject data-plane writes (and, in maintenance mode, S3/website/
    /// presigned reads) without hitting the database on every request.
    pub read_only: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub maintenance: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl AppState {
    pub fn storage_prefix(&self) -> String {
        self.storage_prefix.read().unwrap().clone()
    }
    pub fn virtual_host_domain(&self) -> String {
        self.virtual_host_domain.read().unwrap().clone()
    }
}

// ---------- in-memory log ring buffer / request counter / uptime ----------
// Logs are memory-only (cap 2000 lines, lost on restart) and exposed to
// admins via GET /api/admin/logs; durable history lives in audit_log.
pub struct LogLine {
    pub time: DateTime<Utc>,
    pub level: String,
    pub message: String,
}
fn log_buffer() -> &'static std::sync::Mutex<std::collections::VecDeque<LogLine>> {
    static BUF: std::sync::OnceLock<
        std::sync::Mutex<std::collections::VecDeque<LogLine>>,
    > = std::sync::OnceLock::new();
    BUF.get_or_init(|| std::sync::Mutex::new(std::collections::VecDeque::new()))
}
fn log_file() -> &'static std::sync::Mutex<Option<(PathBuf, std::fs::File)>> {
    static FILE: std::sync::OnceLock<std::sync::Mutex<Option<(PathBuf, std::fs::File)>>> =
        std::sync::OnceLock::new();
    FILE.get_or_init(|| std::sync::Mutex::new(None))
}

pub fn init_log_file(path: &Path) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        *log_file().lock().unwrap() = Some((path.to_path_buf(), file));
    }
}

pub fn log_file_path() -> Option<String> {
    log_file().lock().unwrap().as_ref().map(|(p, _)| p.display().to_string())
}

fn log_level_rank(level: &str) -> u8 {
    match level {
        "debug" => 10,
        "info" => 20,
        "warn" => 30,
        "error" => 40,
        _ => 20,
    }
}

pub fn log_level_enabled(level: &str) -> bool {
    static MIN: std::sync::OnceLock<u8> = std::sync::OnceLock::new();
    let min = *MIN.get_or_init(|| {
        let raw = std::env::var("LOG_LEVEL").unwrap_or_else(|_| "debug".to_string());
        log_level_rank(raw.trim().to_ascii_lowercase().as_str())
    });
    log_level_rank(level) >= min
}

fn log_json_enabled() -> bool {
    static JSON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *JSON.get_or_init(|| {
        std::env::var("LOG_FORMAT")
            .map(|v| v.trim().eq_ignore_ascii_case("json"))
            .unwrap_or(false)
    })
}

pub fn log_line(level: &str, message: impl Into<String>) {
    let level = level.to_ascii_lowercase();
    if !log_level_enabled(&level) {
        return;
    }
    let now = Utc::now();
    let message = message.into();
    {
        let mut buf = log_buffer().lock().unwrap();
        if buf.len() >= 2000 {
            buf.pop_front();
        }
        buf.push_back(LogLine {
            time: now,
            level: level.clone(),
            message: message.clone(),
        });
    }
    let line = if log_json_enabled() {
        serde_json::json!({
            "time": util::iso8601(now),
            "level": level,
            "message": message,
        })
        .to_string()
    } else {
        format!("{} {:<5} {}", util::iso8601(now), level.to_uppercase(), message)
    };
    use std::io::Write as _;
    let mut guard = log_file().lock().unwrap();
    if let Some((path, file)) = guard.as_mut() {
        let _ = writeln!(file, "{}", line);
        let _ = file.flush();
        if file.metadata().map(|m| m.len() > 10 * 1024 * 1024).unwrap_or(false) {
            let path = path.clone();
            *guard = None;
            let rotated = PathBuf::from(format!("{}.1", path.display()));
            let _ = std::fs::rename(&path, &rotated);
            if let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
                *guard = Some((path, f));
            }
        }
    }
}
/// Snapshot of the in-memory log buffer, newest page first for pagination:
/// `offset` counts matching lines back from the newest line; `limit` caps
/// the page size. Returns (items oldest->newest within the page, matching
/// total, total lines in buffer).
pub fn log_snapshot_page(
    level: Option<&str>,
    limit: usize,
    offset: usize,
) -> (Vec<(DateTime<Utc>, String, String)>, usize, usize) {
    let buf = log_buffer().lock().unwrap();
    let total_buffered = buf.len();
    let matching: Vec<_> = buf
        .iter()
        .filter(|l| level.map(|lv| l.level == lv).unwrap_or(true))
        .map(|l| (l.time, l.level.clone(), l.message.clone()))
        .collect();
    let total = matching.len();
    let end = total.saturating_sub(offset);
    let start = end.saturating_sub(limit);
    let items = matching[start..end].to_vec();
    (items, total, total_buffered)
}

static REQUEST_COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static REQUEST_ERRORS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static REQUEST_DURATION_US: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static REQUEST_DURATION_COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Clone, Default)]
struct MinuteBucket {
    minute: i64,
    requests: u64,
    errors: u64,
    client_errors: u64,
    duration_us: u64,
    max_us: u64,
}

fn minute_buckets() -> &'static std::sync::Mutex<std::collections::VecDeque<MinuteBucket>> {
    static BUCKETS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::VecDeque<MinuteBucket>>,
    > = std::sync::OnceLock::new();
    BUCKETS.get_or_init(|| std::sync::Mutex::new(std::collections::VecDeque::new()))
}

pub fn record_request(duration: std::time::Duration, status: u16) {
    use std::sync::atomic::Ordering::Relaxed;
    REQUEST_COUNT.fetch_add(1, Relaxed);
    REQUEST_DURATION_COUNT.fetch_add(1, Relaxed);
    let us = duration.as_micros() as u64;
    REQUEST_DURATION_US.fetch_add(us, Relaxed);
    if status >= 500 {
        REQUEST_ERRORS.fetch_add(1, Relaxed);
    }
    let minute = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64 / 60)
        .unwrap_or(0);
    let mut buckets = minute_buckets().lock().unwrap();
    match buckets.back_mut() {
        Some(last) if last.minute == minute => {}
        Some(last) if last.minute > minute => {
            // Clock moved backwards; fold into the newest bucket.
            let last = buckets.back_mut().unwrap();
            last.requests += 1;
            last.duration_us += us;
            last.max_us = last.max_us.max(us);
            if status >= 500 {
                last.errors += 1;
            } else if status >= 400 {
                last.client_errors += 1;
            }
            return;
        }
        _ => {
            buckets.push_back(MinuteBucket { minute, ..Default::default() });
            while buckets.len() > 360 {
                buckets.pop_front();
            }
        }
    }
    let last = buckets.back_mut().unwrap();
    last.requests += 1;
    last.duration_us += us;
    last.max_us = last.max_us.max(us);
    if status >= 500 {
        last.errors += 1;
    } else if status >= 400 {
        last.client_errors += 1;
    }
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct RequestPoint {
    /// Unix timestamp (seconds) of the start of the minute bucket.
    pub ts: i64,
    pub requests: u64,
    pub errors: u64,
    pub client_errors: u64,
    pub avg_ms: f64,
    pub max_ms: f64,
}

/// Minute-granularity request series ending at the current minute, with
/// empty minutes zero-filled (oldest -> newest).
pub fn request_series(minutes: i64) -> Vec<RequestPoint> {
    let minutes = minutes.clamp(1, 360);
    let now_minute = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64 / 60)
        .unwrap_or(0);
    let start = now_minute - (minutes - 1);
    let buckets = minute_buckets().lock().unwrap();
    let mut out: Vec<RequestPoint> = Vec::with_capacity(minutes as usize);
    for m in start..=now_minute {
        let b = buckets.iter().find(|b| b.minute == m);
        let (requests, errors, client_errors, duration_us, max_us) = match b {
            Some(b) => (b.requests, b.errors, b.client_errors, b.duration_us, b.max_us),
            None => (0, 0, 0, 0, 0),
        };
        out.push(RequestPoint {
            ts: m * 60,
            requests,
            errors,
            client_errors,
            avg_ms: if requests > 0 {
                (duration_us as f64 / requests as f64) / 1000.0
            } else {
                0.0
            },
            max_ms: max_us as f64 / 1000.0,
        });
    }
    out
}
pub fn request_count() -> u64 {
    REQUEST_COUNT.load(std::sync::atomic::Ordering::Relaxed)
}
pub fn request_error_count() -> u64 {
    REQUEST_ERRORS.load(std::sync::atomic::Ordering::Relaxed)
}
pub fn request_duration() -> (u64, u64) {
    (
        REQUEST_DURATION_US.load(std::sync::atomic::Ordering::Relaxed),
        REQUEST_DURATION_COUNT.load(std::sync::atomic::Ordering::Relaxed),
    )
}

fn start_instant() -> &'static std::time::Instant {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now)
}
pub fn uptime_secs() -> u64 {
    start_instant().elapsed().as_secs()
}
pub fn touch_start_time() {
    let _ = start_instant();
}

/// (actor, ip) for audit logging, keyed by tokio task id. Set by the auth
/// middleware / S3 handler around the request future; audit() reads it
/// synchronously before spawning the insert. (tokio task_local scope
/// futures are !Send, which axum handlers cannot be.)
fn audit_map() -> &'static std::sync::Mutex<std::collections::HashMap<tokio::task::Id, (String, String)>> {
    static MAP: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<tokio::task::Id, (String, String)>>,
    > = std::sync::OnceLock::new();
    MAP.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

pub async fn with_audit_ctx<F: std::future::Future>(actor: String, ip: String, fut: F) -> F::Output {
    let id = tokio::task::try_id();
    if let Some(id) = id {
        audit_map().lock().unwrap().insert(id, (actor, ip));
    }
    let out = fut.await;
    if let Some(id) = id {
        audit_map().lock().unwrap().remove(&id);
    }
    out
}

pub fn audit_actor_ip() -> (String, String) {
    tokio::task::try_id()
        .and_then(|id| audit_map().lock().unwrap().get(&id).cloned())
        .unwrap_or_else(|| ("system".to_string(), String::new()))
}

/// Record a completed backup / external-backup / verify run in backup_runs
/// (history shown in the console maintenance tab).
pub async fn record_backup_run(
    state: &AppState,
    kind: &str,
    status: &str,
    summary: &Value,
    error: &str,
) {
    let (actor, _) = audit_actor_ip();
    let _ = sqlx::query(
        "INSERT INTO backup_runs(kind,status,summary,error,created_by,finished_at) \
         VALUES($1,$2,$3,$4,$5,now())",
    )
    .bind(kind)
    .bind(status)
    .bind(summary)
    .bind(error)
    .bind(actor)
    .execute(&state.db)
    .await;
}

/// Validate a storage prefix: absolute path, safe segments only,
/// at least two segments deep (never the filesystem root itself).
pub fn valid_storage_prefix(p: &str) -> bool {
    p.len() <= 256
        && p.starts_with('/')
        && !p.ends_with('/')
        && p.split('/').filter(|seg| !seg.is_empty()).count() >= 2
        && p[1..].split('/').all(|seg| {
            !seg.is_empty()
                && seg != "."
                && seg != ".."
                && seg.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        })
}

#[derive(Clone, Debug)]
pub struct UserInfo {
    pub id: i32,
    pub username: String,
    pub role: String, // admin | user
    pub disabled: bool,
    /// IAM-style user policy (admin_users.policy); None = unrestricted
    /// (beyond ownership). Admins are never restricted by it.
    pub policy: Option<Value>,
}

impl UserInfo {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
}

/// An access key plus its owning user and permission scope (S3 principal).
#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct KeyInfo {
    pub id: i32,
    pub access_key: String,
    pub user_id: Option<i32>,
    pub username: String,
    pub role: String,
    pub disabled: bool,
    pub permission: String, // full | readonly | readwrite
    /// None = all buckets; Some(list) = only these (readonly/readwrite only).
    pub buckets: Option<Vec<String>>,
    /// IAM-style policy of the owning user (admin_users.policy).
    pub policy: Option<Value>,
    pub expires_at: Option<DateTime<Utc>>,
    pub ip_allowlist: Option<String>,
}

impl KeyInfo {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
    pub fn is_readonly(&self) -> bool {
        self.permission == "readonly"
    }
    /// Optional source-IP allowlist (comma-separated IPs/CIDRs).
    pub fn ip_allowed(&self, ip: Option<std::net::IpAddr>) -> bool {
        let Some(list) = self.ip_allowlist.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
            return true;
        };
        let Some(ip) = ip else {
            return false;
        };
        list.split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .any(|cidr| ip_in_cidr(ip, cidr))
    }
    /// Bucket-scope restriction from the key itself (full keys ignore it).
    pub fn bucket_allowed(&self, bucket: &str) -> bool {
        if self.permission == "full" {
            return true;
        }
        match &self.buckets {
            None => true,
            Some(list) => list.iter().any(|b| b == bucket),
        }
    }
}

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct BucketInfo {
    pub name: String,
    pub owner_id: Option<i32>,
    pub owner_name: String,
    pub versioning: String, // disabled | enabled | suspended
    pub policy: Option<Value>,
    pub lifecycle: Option<Value>,
    pub created_at: DateTime<Utc>,
    pub quota_bytes: Option<i64>,
    pub quota_objects: Option<i64>,
    pub cors: Option<Value>,
    pub website: Option<Value>,
    pub object_lock_days: Option<i32>,
    pub encryption: bool,
    pub replication: Option<Value>,
    pub notification: Option<Value>,
    pub inventory: Option<Value>,
    pub logging: Option<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ObjectMeta {
    pub bucket: String,
    pub key: String,
    pub size: i64,
    pub etag: String,
    pub content_type: String,
    pub metadata: Value,
    pub storage_path: String,
    pub updated_at: DateTime<Utc>,
    #[serde(default)]
    pub version_id: Option<String>,
    #[serde(default)]
    pub is_delete_marker: bool,
    #[serde(default)]
    pub is_latest: bool,
    #[serde(default)]
    pub tags: Value,
    #[serde(default)]
    pub retain_until: Option<DateTime<Utc>>,
    #[serde(default)]
    pub legal_hold: bool,
    #[serde(default)]
    pub encrypted: bool,
    #[serde(default = "default_storage_class")]
    pub storage_class: String,
    #[serde(default)]
    pub restore_until: Option<DateTime<Utc>>,
    #[serde(default = "default_acl")]
    pub acl: String,
    /// SSE key generation this blob was encrypted with (1 = legacy key).
    #[serde(default = "default_enc_key_version")]
    pub enc_key_version: i32,
    #[serde(default)]
    pub replicated_at: Option<DateTime<Utc>>,
}

pub fn default_storage_class() -> String { "STANDARD".to_string() }
pub fn default_acl() -> String { "private".to_string() }

/// Archived storage classes require a restore window before reads.
pub fn is_archived_storage_class(sc: &str) -> bool {
    matches!(
        sc.trim().to_ascii_uppercase().as_str(),
        "GLACIER" | "GLACIER_IR" | "DEEP_ARCHIVE"
    )
}

/// Ordered storage tiers used by lifecycle transitions: transitions only
/// move objects to a "colder" tier, never back to a warmer one.
pub fn storage_class_rank(sc: &str) -> i32 {
    match sc.trim().to_ascii_uppercase().as_str() {
        "STANDARD" => 0,
        "STANDARD_IA" => 1,
        "ONEZONE_IA" => 2,
        "GLACIER_IR" => 3,
        "GLACIER" => 4,
        "DEEP_ARCHIVE" => 5,
        _ => 0,
    }
}

pub fn normalize_storage_class(raw: &str) -> Option<String> {
    let sc = raw.trim().to_ascii_uppercase();
    match sc.as_str() {
        "STANDARD" | "STANDARD_IA" | "ONEZONE_IA" | "GLACIER_IR" | "GLACIER" | "DEEP_ARCHIVE" => {
            Some(sc)
        }
        _ => None,
    }
}
pub fn default_enc_key_version() -> i32 { 1 }

impl ObjectMeta {
    /// GLACIER object that has not been restored (or whose restore window
    /// expired): data-plane reads are refused with InvalidObjectState.
    pub fn is_glacier_locked(&self) -> bool {
        is_archived_storage_class(&self.storage_class)
            && self.restore_until.map(|t| t <= Utc::now()).unwrap_or(true)
    }
    pub fn is_locked(&self) -> bool {
        !self.is_delete_marker
            && (self.legal_hold
                || self.retain_until.map(|t| t > Utc::now()).unwrap_or(false))
    }
}

#[derive(Clone, Debug)]
pub struct DeleteOutcome {
    /// A live object existed before the delete.
    pub existed: bool,
    pub version_id: Option<String>,
    pub delete_marker: bool,
}

fn meta_from_row(r: &sqlx::postgres::PgRow) -> ObjectMeta {
    ObjectMeta {
        bucket: r.get("bucket"),
        key: r.get("key"),
        size: r.get("size"),
        etag: r.get("etag"),
        content_type: r.get("content_type"),
        metadata: r.get("metadata"),
        storage_path: r.get("storage_path"),
        updated_at: r.get("updated_at"),
        version_id: r.try_get("version_id").ok().flatten(),
        is_delete_marker: r.try_get("is_delete_marker").unwrap_or(false),
        is_latest: false,
        tags: r.try_get("tags").ok().flatten().unwrap_or_else(|| json!({})),
        retain_until: r.try_get("retain_until").ok().flatten(),
        legal_hold: r.try_get("legal_hold").unwrap_or(false),
        encrypted: r.try_get("encrypted").unwrap_or(false),
        storage_class: r.try_get::<Option<String>, _>("storage_class").ok().flatten()
            .filter(|v| !v.is_empty()).unwrap_or_else(|| "STANDARD".to_string()),
        restore_until: r.try_get("restore_until").ok().flatten(),
        acl: r.try_get::<Option<String>, _>("acl").ok().flatten()
            .filter(|v| !v.is_empty()).unwrap_or_else(|| "private".to_string()),
        enc_key_version: r.try_get::<Option<i32>, _>("enc_key_version").ok().flatten().unwrap_or(1),
        replicated_at: r.try_get("replicated_at").ok().flatten(),
    }
}

const OBJECT_COLS: &str =
    "bucket,key,size,etag,content_type,metadata,storage_path,updated_at,version_id,is_delete_marker,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at";
const VERSION_COLS: &str =
    "bucket,key,size,etag,content_type,metadata,storage_path,created_at AS updated_at,version_id,is_delete_marker,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at";

impl AppState {
    pub fn object_abs_path(&self, storage_path: &str) -> PathBuf {
        self.data_dir.join(storage_path)
    }
    pub fn tmp_dir(&self) -> PathBuf {
        self.data_dir.join("tmp")
    }
    pub fn upload_tmp_dir(&self, upload_id: &str) -> PathBuf {
        // upload_id is server-generated (uuid / hex), safe as a path segment.
        self.data_dir.join("tmp").join("uploads").join(upload_id)
    }

    // ---- Redis cache (best-effort; any failure degrades to direct PG) ----
    // v2 scope note: only object metadata is cached (keyed by bucket+key,
    // invalidated on every mutation of that key). Sessions, stats and bucket
    // lists are read from PG directly so role/disabled/ownership/policy
    // changes take effect immediately.
    pub async fn cache_get(&self, key: &str) -> Option<String> {
        let mut conn = self.redis.clone()?;
        let fut = async move { conn.get::<_, Option<String>>(key).await.ok().flatten() };
        tokio::time::timeout(Duration::from_millis(300), fut).await.ok().flatten()
    }
    pub async fn cache_set(&self, key: &str, value: &str, ttl_secs: u64) {
        if let Some(mut conn) = self.redis.clone() {
            let key = key.to_string();
            let value = value.to_string();
            let fut = async move {
                let _: Result<(), _> = conn.set_ex(&key, &value, ttl_secs).await;
            };
            let _ = tokio::time::timeout(Duration::from_millis(300), fut).await;
        }
    }
    pub async fn cache_del(&self, keys: &[String]) {
        if let Some(mut conn) = self.redis.clone() {
            if keys.is_empty() {
                return;
            }
            let keys: Vec<String> = keys.to_vec();
            let fut = async move {
                let _: Result<(), _> = conn.del(&keys).await;
            };
            let _ = tokio::time::timeout(Duration::from_millis(300), fut).await;
        }
    }
    pub fn obj_cache_key(bucket: &str, key: &str) -> String {
        format!("obj:{}:{}", bucket, key)
    }
    /// Kept for call-site compatibility; aggregate caches were removed in v2
    /// (per-user scoping made them unsafe). Still clears legacy keys.
    pub async fn invalidate_aggregates(&self) {
        self.cache_del(&["stats".to_string(), "buckets:all".to_string()]).await;
    }
    pub async fn invalidate_object(&self, bucket: &str, key: &str) {
        self.cache_del(&[Self::obj_cache_key(bucket, key)]).await;
    }

    // ---- users / buckets ----
    pub async fn get_user(&self, id: i32) -> Result<Option<UserInfo>, sqlx::Error> {
        let row = sqlx::query("SELECT id,username,role,disabled,policy FROM admin_users WHERE id=$1")
            .bind(id)
            .fetch_optional(&self.db)
            .await?;
        Ok(row.map(|r| UserInfo {
            id: r.get("id"),
            username: r.get("username"),
            role: r.get("role"),
            disabled: r.get("disabled"),
            policy: r.try_get("policy").ok().flatten(),
        }))
    }

    pub async fn bucket_exists(&self, name: &str) -> Result<bool, sqlx::Error> {
        let row = sqlx::query("SELECT 1 FROM buckets WHERE name=$1")
            .bind(name)
            .fetch_optional(&self.db)
            .await?;
        Ok(row.is_some())
    }

    pub async fn get_bucket(&self, name: &str) -> Result<Option<BucketInfo>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT b.name,b.owner_id,coalesce(u.username,'') AS owner_name,b.versioning, \
                    b.policy,b.lifecycle,b.created_at,b.quota_bytes,b.quota_objects,b.cors, \
                    b.website,b.object_lock_days,b.encryption,b.replication,b.notification,b.inventory,b.logging \
             FROM buckets b LEFT JOIN admin_users u ON u.id=b.owner_id WHERE b.name=$1",
        )
        .bind(name)
        .fetch_optional(&self.db)
        .await?;
        Ok(row.map(|r| BucketInfo {
            name: r.get("name"),
            owner_id: r.get("owner_id"),
            owner_name: r.get("owner_name"),
            versioning: r.get("versioning"),
            policy: r.get("policy"),
            lifecycle: r.get("lifecycle"),
            created_at: r.get("created_at"),
            quota_bytes: r.try_get("quota_bytes").ok().flatten(),
            quota_objects: r.try_get("quota_objects").ok().flatten(),
            cors: r.try_get("cors").ok().flatten(),
            website: r.try_get("website").ok().flatten(),
            object_lock_days: r.try_get("object_lock_days").ok().flatten(),
            encryption: r.try_get("encryption").unwrap_or(false),
            replication: r.try_get("replication").ok().flatten(),
            notification: r.try_get("notification").ok().flatten(),
            inventory: r.try_get("inventory").ok().flatten(),
            logging: r.try_get("logging").ok().flatten(),
        }))
    }

    /// Set versioning status (enabled|suspended). Enabling/suspending first
    /// backfills a "null" version row for every pre-versioning object so its
    /// current content survives later overwrites/deletes.
    pub async fn set_versioning(&self, bucket: &str, status: &str) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO object_versions(bucket,key,version_id,size,etag,content_type,metadata,storage_path,is_delete_marker,created_at,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at) \
             SELECT bucket,key,'null',size,etag,content_type,metadata,storage_path,false,updated_at,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at \
             FROM objects WHERE bucket=$1 AND version_id IS NULL AND NOT is_delete_marker \
             ON CONFLICT(bucket,key,version_id) DO NOTHING",
        )
        .bind(bucket)
        .execute(&self.db)
        .await?;
        sqlx::query(
            "UPDATE objects SET version_id='null' WHERE bucket=$1 AND version_id IS NULL AND NOT is_delete_marker",
        )
        .bind(bucket)
        .execute(&self.db)
        .await?;
        sqlx::query("UPDATE buckets SET versioning=$1 WHERE name=$2")
            .bind(status)
            .bind(bucket)
            .execute(&self.db)
            .await?;
        self.invalidate_aggregates().await;
        Ok(())
    }

    // ---- object metadata ----
    /// Latest live object (delete markers read as absent). Cached.
    pub async fn get_object_meta(
        &self,
        bucket: &str,
        key: &str,
    ) -> Result<Option<ObjectMeta>, sqlx::Error> {
        let cache_key = Self::obj_cache_key(bucket, key);
        if let Some(cached) = self.cache_get(&cache_key).await {
            if let Ok(meta) = serde_json::from_str::<ObjectMeta>(&cached) {
                if !meta.is_delete_marker {
                    return Ok(Some(meta));
                }
            }
        }
        let row = self.get_object_row(bucket, key).await?;
        match row {
            Some(m) if !m.is_delete_marker => {
                if let Ok(s) = serde_json::to_string(&m) {
                    self.cache_set(&cache_key, &s, 60).await;
                }
                Ok(Some(m))
            }
            _ => Ok(None),
        }
    }

    /// Raw latest-pointer row, including delete markers. Not cached.
    pub async fn get_object_row(
        &self,
        bucket: &str,
        key: &str,
    ) -> Result<Option<ObjectMeta>, sqlx::Error> {
        let row = sqlx::query(&format!(
            "SELECT {} FROM objects WHERE bucket=$1 AND key=$2",
            OBJECT_COLS
        ))
        .bind(bucket)
        .bind(key)
        .fetch_optional(&self.db)
        .await?;
        Ok(row.as_ref().map(meta_from_row))
    }

    /// A specific version (delete markers included, flagged). version_id
    /// "null" also matches a pre-versioning pointer row with no version row.
    pub async fn get_object_version(
        &self,
        bucket: &str,
        key: &str,
        version_id: &str,
    ) -> Result<Option<ObjectMeta>, sqlx::Error> {
        let row = sqlx::query(
            &format!("SELECT {} FROM object_versions WHERE bucket=$1 AND key=$2 AND version_id=$3", VERSION_COLS),
        )
        .bind(bucket)
        .bind(key)
        .bind(version_id)
        .fetch_optional(&self.db)
        .await?;
        if let Some(r) = row {
            let mut m = meta_from_row(&r);
            if let Some(ptr) = self.get_object_row(bucket, key).await? {
                m.is_latest = ptr.version_id.as_deref() == Some(version_id)
                    || (ptr.version_id.is_none() && version_id == "null");
            }
            return Ok(Some(m));
        }
        if version_id == "null" {
            if let Some(mut ptr) = self.get_object_row(bucket, key).await? {
                if ptr.version_id.is_none() {
                    ptr.version_id = Some("null".to_string());
                    ptr.is_latest = true;
                    return Ok(Some(ptr));
                }
            }
        }
        Ok(None)
    }

    /// All versions in a bucket (optionally one key), ordered key ASC then
    /// newest version first. Pre-versioning objects appear as a synthesized
    /// "null" version. is_latest is set on each entry.
    pub async fn list_versions(
        &self,
        bucket: &str,
        key: Option<&str>,
    ) -> Result<Vec<ObjectMeta>, sqlx::Error> {
        let rows = sqlx::query(
            &format!("SELECT {},id FROM object_versions WHERE bucket=$1 AND ($2::text IS NULL OR key=$2) ORDER BY key ASC, id DESC", VERSION_COLS),
        )
        .bind(bucket)
        .bind(key)
        .fetch_all(&self.db)
        .await?;
        let ptrs = sqlx::query(&format!(
            "SELECT {} FROM objects WHERE bucket=$1 AND ($2::text IS NULL OR key=$2)",
            OBJECT_COLS
        ))
        .bind(bucket)
        .bind(key)
        .fetch_all(&self.db)
        .await?;
        let mut ptr_map: std::collections::HashMap<String, Option<String>> = Default::default();
        let mut synth: Vec<ObjectMeta> = Vec::new();
        for r in &ptrs {
            let m = meta_from_row(r);
            ptr_map.insert(m.key.clone(), m.version_id.clone());
            if m.version_id.is_none() && !m.is_delete_marker {
                let mut s = m.clone();
                s.version_id = Some("null".to_string());
                s.is_latest = true;
                synth.push(s);
            }
        }
        let mut out: Vec<ObjectMeta> = Vec::new();
        for r in &rows {
            let mut m = meta_from_row(r);
            let vid = m.version_id.clone().unwrap_or_default();
            m.is_latest = match ptr_map.get(&m.key) {
                Some(Some(pv)) => *pv == vid,
                Some(None) => vid == "null",
                None => false,
            };
            out.push(m);
        }
        // Synthesized null versions are the oldest for their key: append
        // after real version rows (stable sort by key keeps that order),
        // unless a real "null" row already covers the key.
        for s in synth {
            if !out.iter().any(|e| e.key == s.key && e.version_id.as_deref() == Some("null")) {
                out.push(s);
            }
        }
        out.sort_by(|a, b| a.key.cmp(&b.key));
        Ok(out)
    }

    async fn upsert_pointer(&self, m: &ObjectMeta) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO objects(bucket,key,size,etag,content_type,metadata,storage_path,version_id,is_delete_marker,created_at,updated_at,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at) \
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) \
             ON CONFLICT(bucket,key) DO UPDATE SET size=EXCLUDED.size, etag=EXCLUDED.etag, \
               content_type=EXCLUDED.content_type, metadata=EXCLUDED.metadata, \
               storage_path=EXCLUDED.storage_path, version_id=EXCLUDED.version_id, \
               is_delete_marker=EXCLUDED.is_delete_marker, updated_at=EXCLUDED.updated_at, \
               tags=EXCLUDED.tags, retain_until=EXCLUDED.retain_until, \
               legal_hold=EXCLUDED.legal_hold, encrypted=EXCLUDED.encrypted, \
               storage_class=EXCLUDED.storage_class, restore_until=EXCLUDED.restore_until, acl=EXCLUDED.acl, \
               enc_key_version=EXCLUDED.enc_key_version, replicated_at=EXCLUDED.replicated_at",
        )
        .bind(&m.bucket)
        .bind(&m.key)
        .bind(m.size)
        .bind(&m.etag)
        .bind(&m.content_type)
        .bind(&m.metadata)
        .bind(&m.storage_path)
        .bind(&m.version_id)
        .bind(m.is_delete_marker)
        .bind(m.updated_at)
        .bind(&m.tags)
        .bind(m.retain_until)
        .bind(m.legal_hold)
        .bind(m.encrypted)
        .bind(&m.storage_class)
        .bind(m.restore_until)
        .bind(&m.acl)
        .bind(m.enc_key_version)
        .bind(m.replicated_at)
        .execute(&self.db)
        .await?;
        Ok(())
    }

    /// Remove a blob file if no pointer/version row references it any more.
    pub async fn maybe_delete_file(&self, storage_path: &str) {
        if storage_path.is_empty() {
            return;
        }
        let refs: i64 = sqlx::query(
            "SELECT (SELECT count(*) FROM objects WHERE storage_path=$1) + \
                    (SELECT count(*) FROM object_versions WHERE storage_path=$1) AS c",
        )
        .bind(storage_path)
        .fetch_one(&self.db)
        .await
        .map(|r| r.get("c"))
        .unwrap_or(1);
        if refs == 0 {
            let _ = tokio::fs::remove_file(self.object_abs_path(storage_path)).await;
            let _ = sqlx::query("DELETE FROM object_keys WHERE storage_path=$1")
                .bind(storage_path)
                .execute(&self.db)
                .await;
        }
    }

    /// Move a fully-written temp file into place and record it as the latest
    /// object, honoring the bucket's versioning mode:
    /// - enabled: new uuid version row, previous versions kept;
    /// - suspended: overwrites the "null" version, other versions kept;
    /// - disabled: plain overwrite, replaced file removed.
    pub async fn finalize_object(
        &self,
        bucket: &str,
        key: &str,
        tmp_path: &Path,
        size: i64,
        etag: &str,
        content_type: &str,
        metadata: &Value,
    ) -> anyhow::Result<ObjectMeta> {
        self.finalize_object_ex(bucket, key, tmp_path, size, etag, content_type, metadata, &FinalizeOpts::default())
            .await
    }

    pub async fn finalize_object_ex(
        &self,
        bucket: &str,
        key: &str,
        tmp_path: &Path,
        size: i64,
        etag: &str,
        content_type: &str,
        metadata: &Value,
        opts: &FinalizeOpts,
    ) -> anyhow::Result<ObjectMeta> {
        let bucket_info = self.get_bucket(bucket).await?;
        let versioning = bucket_info
            .as_ref()
            .map(|b| b.versioning.clone())
            .unwrap_or_else(|| "disabled".to_string());
        let old = self.get_object_row(bucket, key).await?;
        // Object lock: a locked current version cannot be overwritten.
        if let Some(old) = &old {
            if old.is_locked() {
                let _ = tokio::fs::remove_file(tmp_path).await;
                anyhow::bail!("object locked: {} is under retention/legal hold", key);
            }
        }
        // Quota: projected live usage after this write.
        if let Some(b) = &bucket_info {
            if b.quota_bytes.is_some() || b.quota_objects.is_some() {
                let row = sqlx::query(
                    "SELECT coalesce(sum(size),0)::bigint AS bytes, count(*) AS n FROM objects \
                     WHERE bucket=$1 AND NOT is_delete_marker AND key<>$2",
                )
                .bind(bucket).bind(key)
                .fetch_one(&self.db).await?;
                let cur_bytes: i64 = row.get("bytes");
                let cur_n: i64 = row.get("n");
                if let Some(q) = b.quota_bytes {
                    if cur_bytes + size > q {
                        let _ = tokio::fs::remove_file(tmp_path).await;
                        anyhow::bail!("quota exceeded: bucket {} byte quota {} would be exceeded", bucket, q);
                    }
                }
                if let Some(q) = b.quota_objects {
                    if cur_n + 1 > q {
                        let _ = tokio::fs::remove_file(tmp_path).await;
                        anyhow::bail!("quota exceeded: bucket {} object quota {} would be exceeded", bucket, q);
                    }
                }
            }
            // Per-user storage quota across all buckets owned by the owner.
            if let Some(owner_id) = b.owner_id {
                let owner_quota: Option<i64> = sqlx::query_scalar(
                    "SELECT quota_bytes FROM admin_users WHERE id=$1",
                )
                .bind(owner_id)
                .fetch_optional(&self.db)
                .await?
                .flatten();
                if let Some(q) = owner_quota {
                    let row = sqlx::query(
                        "SELECT coalesce(sum(o.size),0)::bigint AS bytes \
                         FROM objects o JOIN buckets b ON b.name=o.bucket \
                         WHERE b.owner_id=$1 AND NOT o.is_delete_marker \
                           AND NOT (o.bucket=$2 AND o.key=$3)",
                    )
                    .bind(owner_id)
                    .bind(bucket)
                    .bind(key)
                    .fetch_one(&self.db)
                    .await?;
                    let cur_bytes: i64 = row.get("bytes");
                    if cur_bytes + size > q {
                        let _ = tokio::fs::remove_file(tmp_path).await;
                        anyhow::bail!(
                            "quota exceeded: user storage quota {} bytes would be exceeded",
                            q
                        );
                    }
                }
            }
        }
        // SSE (envelope encryption): each object gets its own random data key
        // (DEK). The blob is encrypted with the DEK, and the DEK is wrapped by
        // the active SSE master key and persisted in `object_keys`. Rotating
        // the master key then only re-wraps DEKs and never rewrites blobs.
        let encrypt = bucket_info.as_ref().map(|b| b.encryption).unwrap_or(false);
        let mut enc_key_version = 1i32;
        let mut wrapped_dek: Option<String> = None;
        let enc_tmp;
        let tmp_path = if encrypt {
            let (enc, wrapped, ver) = self.encrypt_file_with_new_dek(tmp_path).await?;
            let _ = tokio::fs::remove_file(tmp_path).await;
            enc_tmp = enc;
            enc_key_version = ver;
            wrapped_dek = Some(wrapped);
            &enc_tmp
        } else {
            tmp_path
        };
        let tags = opts.tags.clone().unwrap_or_else(|| json!({}));
        let retain_until = opts.retain_until.or_else(|| {
            bucket_info
                .as_ref()
                .and_then(|b| b.object_lock_days)
                .filter(|d| *d > 0)
                .map(|d| Utc::now() + chrono::Duration::days(d as i64))
        });
        let legal_hold = opts.legal_hold.unwrap_or(false);
        let storage_class = opts.storage_class.clone()
            .filter(|v| !v.is_empty())
            .map(|v| v.to_ascii_uppercase())
            .unwrap_or_else(|| "STANDARD".to_string());
        let acl = opts.acl.clone()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "private".to_string());
        let restore_until = opts.restore_until;

        // Preserve a pre-versioning object as the null version first.
        if versioning != "disabled" {
            if let Some(old) = &old {
                if old.version_id.is_none() && !old.is_delete_marker {
                    sqlx::query(
                        "INSERT INTO object_versions(bucket,key,version_id,size,etag,content_type,metadata,storage_path,is_delete_marker,created_at,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at) \
                         VALUES($1,$2,'null',$3,$4,$5,$6,$7,false,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) \
                         ON CONFLICT(bucket,key,version_id) DO NOTHING",
                    )
                    .bind(bucket)
                    .bind(key)
                    .bind(old.size)
                    .bind(&old.etag)
                    .bind(&old.content_type)
                    .bind(&old.metadata)
                    .bind(&old.storage_path)
                    .bind(old.updated_at)
                    .bind(&old.tags)
                    .bind(old.retain_until)
                    .bind(old.legal_hold)
                    .bind(old.encrypted)
                    .bind(&old.storage_class)
                    .bind(old.restore_until)
                    .bind(&old.acl)
                    .bind(old.enc_key_version)
                    .bind(old.replicated_at)
                    .execute(&self.db)
                    .await?;
                }
            }
        }

        let rel = format!("{}/{}/{}.blob", self.storage_prefix(), bucket, uuid::Uuid::new_v4());
        let abs = self.data_dir.join(&rel);
        if let Some(parent) = abs.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        if tokio::fs::rename(tmp_path, &abs).await.is_err() {
            tokio::fs::copy(tmp_path, &abs).await?;
            let _ = tokio::fs::remove_file(tmp_path).await;
        }
        if let Some(wrapped) = &wrapped_dek {
            // Store the wrapped DEK before the metadata rows reference the blob.
            self.save_object_key(&rel, wrapped, enc_key_version).await?;
        }

        let now = Utc::now();
        let mut meta = ObjectMeta {
            bucket: bucket.to_string(),
            key: key.to_string(),
            size,
            etag: etag.to_string(),
            content_type: content_type.to_string(),
            metadata: metadata.clone(),
            storage_path: rel.clone(),
            updated_at: now,
            version_id: None,
            is_delete_marker: false,
            is_latest: true,
            tags: tags.clone(),
            retain_until,
            legal_hold,
            encrypted: encrypt,
            storage_class: storage_class.clone(),
            restore_until,
            acl: acl.clone(),
            enc_key_version,
            replicated_at: None,
        };

        match versioning.as_str() {
            "enabled" => {
                let vid = uuid::Uuid::new_v4().to_string();
                sqlx::query(
                    "INSERT INTO object_versions(bucket,key,version_id,size,etag,content_type,metadata,storage_path,is_delete_marker,created_at,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version) \
                     VALUES($1,$2,$3,$4,$5,$6,$7,$8,false,now(),$9,$10,$11,$12,$13,$14,$15,$16)",
                )
                .bind(bucket).bind(key).bind(&vid).bind(size).bind(etag)
                .bind(content_type).bind(metadata).bind(&rel)
                .bind(&tags).bind(retain_until).bind(legal_hold).bind(encrypt)
                .bind(&storage_class).bind(restore_until).bind(&acl).bind(enc_key_version)
                .execute(&self.db).await?;
                meta.version_id = Some(vid);
                self.upsert_pointer(&meta).await?;
            }
            "suspended" => {
                let old_null_path: Option<String> = sqlx::query(
                    "SELECT storage_path FROM object_versions WHERE bucket=$1 AND key=$2 AND version_id='null'",
                )
                .bind(bucket).bind(key)
                .fetch_optional(&self.db).await?
                .map(|r| r.get("storage_path"));
                sqlx::query(
                    "INSERT INTO object_versions(bucket,key,version_id,size,etag,content_type,metadata,storage_path,is_delete_marker,created_at,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at) \
                     VALUES($1,$2,'null',$3,$4,$5,$6,$7,false,now(),$8,$9,$10,$11,$12,$13,$14,$15,NULL) \
                     ON CONFLICT(bucket,key,version_id) DO UPDATE SET size=EXCLUDED.size,etag=EXCLUDED.etag, \
                       content_type=EXCLUDED.content_type,metadata=EXCLUDED.metadata, \
                       storage_path=EXCLUDED.storage_path,is_delete_marker=false,created_at=now(), \
                       tags=EXCLUDED.tags,retain_until=EXCLUDED.retain_until, \
                       legal_hold=EXCLUDED.legal_hold,encrypted=EXCLUDED.encrypted, \
                       storage_class=EXCLUDED.storage_class,restore_until=EXCLUDED.restore_until,acl=EXCLUDED.acl, \
                       enc_key_version=EXCLUDED.enc_key_version,replicated_at=NULL",
                )
                .bind(bucket).bind(key).bind(size).bind(etag)
                .bind(content_type).bind(metadata).bind(&rel)
                .bind(&tags).bind(retain_until).bind(legal_hold).bind(encrypt)
                .bind(&storage_class).bind(restore_until).bind(&acl).bind(enc_key_version)
                .execute(&self.db).await?;
                meta.version_id = Some("null".to_string());
                self.upsert_pointer(&meta).await?;
                if let Some(p) = old_null_path {
                    if p != rel {
                        self.maybe_delete_file(&p).await;
                    }
                }
            }
            _ => {
                self.upsert_pointer(&meta).await?;
                if let Some(old) = old {
                    if old.storage_path != rel {
                        self.maybe_delete_file(&old.storage_path).await;
                    }
                }
            }
        }
        self.invalidate_object(bucket, key).await;
        log_line("info", format!("put {}/{} size={} etag={}", bucket, key, size, etag));
        if !opts.from_replication {
            self.after_put_hooks(bucket, &meta).await;
        }
        Ok(meta)
    }

    /// Delete the current object honoring versioning: enabled/suspended
    /// create a delete marker (suspended: null-version marker replacing any
    /// null version); disabled removes row+file (and any stray versions).
    pub async fn delete_object(&self, bucket: &str, key: &str) -> anyhow::Result<DeleteOutcome> {
        let versioning = self
            .get_bucket(bucket)
            .await?
            .map(|b| b.versioning)
            .unwrap_or_else(|| "disabled".to_string());
        let old = self.get_object_row(bucket, key).await?;
        let existed = old.as_ref().map(|m| !m.is_delete_marker).unwrap_or(false);
        if let Some(old) = &old {
            if old.is_locked() {
                anyhow::bail!("object locked: {} is under retention/legal hold", key);
            }
        }

        let outcome = match versioning.as_str() {
            "enabled" => {
                if let Some(old) = &old {
                    if old.is_delete_marker {
                        DeleteOutcome { existed: false, version_id: old.version_id.clone(), delete_marker: true }
                    } else {
                        let vid = uuid::Uuid::new_v4().to_string();
                        self.insert_marker(bucket, key, &vid).await?;
                        DeleteOutcome { existed, version_id: Some(vid), delete_marker: true }
                    }
                } else {
                    // AWS creates a delete marker even for a missing key.
                    let vid = uuid::Uuid::new_v4().to_string();
                    self.insert_marker(bucket, key, &vid).await?;
                    DeleteOutcome { existed: false, version_id: Some(vid), delete_marker: true }
                }
            }
            "suspended" => {
                if let Some(old) = &old {
                    if old.is_delete_marker && old.version_id.as_deref() == Some("null") {
                        DeleteOutcome { existed: false, version_id: Some("null".into()), delete_marker: true }
                    } else {
                        self.insert_null_marker(bucket, key).await?;
                        DeleteOutcome { existed, version_id: Some("null".into()), delete_marker: true }
                    }
                } else {
                    self.insert_null_marker(bucket, key).await?;
                    DeleteOutcome { existed: false, version_id: Some("null".into()), delete_marker: true }
                }
            }
            _ => {
                self.purge_object(bucket, key).await?;
                DeleteOutcome { existed, version_id: None, delete_marker: false }
            }
        };
        self.invalidate_object(bucket, key).await;
        if existed {
            log_line("info", format!("delete {}/{}", bucket, key));
            self.notify_event(bucket, "delete", key, 0, "").await;
            self.replication_delete_hook(bucket, key).await;
        }
        Ok(outcome)
    }

    /// Replication delete_sync: when the bucket's replication config has
    /// delete_sync=true, deleting a live source object asynchronously
    /// deletes the same key in the target bucket (same prefix filter as
    /// put replication). Only fires when a live object existed, so
    /// A->B / B->A config loops terminate on the delete marker.
    fn replication_delete_hook<'a>(
        &'a self,
        bucket: &'a str,
        key: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
        Box::pin(async move { self.replication_delete_hook_inner(bucket, key).await })
    }

    async fn replication_delete_hook_inner(&self, bucket: &str, key: &str) {
        let Ok(Some(info)) = self.get_bucket(bucket).await else { return };
        let Some(cfg) = info.replication else { return };
        if cfg.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
            return;
        }
        if cfg.get("delete_sync").and_then(|v| v.as_bool()) != Some(true) {
            return;
        }
        let target = cfg.get("target_bucket").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let prefix = cfg.get("prefix").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if target.is_empty() || target == bucket || !key.starts_with(&prefix) {
            return;
        }
        let state = self.clone();
        let (src, key) = (bucket.to_string(), key.to_string());
        tokio::spawn(async move {
            // Boxed: delete_object -> hook -> delete_object recursion.
            match Box::pin(state.delete_object(&target, &key)).await {
                Ok(_) => log_line("info", format!("replication delete_sync {}/{} -> {}", src, key, target)),
                Err(e) => log_line("warn", format!("replication delete_sync {}/{} -> {} failed: {}", src, key, target, e)),
            }
        });
    }

    async fn insert_marker(&self, bucket: &str, key: &str, vid: &str) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO object_versions(bucket,key,version_id,size,etag,content_type,metadata,storage_path,is_delete_marker,created_at) \
             VALUES($1,$2,$3,0,'','application/octet-stream','{}'::jsonb,'',true,now())",
        )
        .bind(bucket).bind(key).bind(vid)
        .execute(&self.db).await?;
        let marker = ObjectMeta {
            bucket: bucket.to_string(), key: key.to_string(), size: 0,
            etag: String::new(), content_type: "application/octet-stream".to_string(),
            metadata: json!({}), storage_path: String::new(), updated_at: Utc::now(),
            version_id: Some(vid.to_string()), is_delete_marker: true, is_latest: true,
            tags: json!({}), retain_until: None, legal_hold: false, encrypted: false,
            storage_class: "STANDARD".to_string(), restore_until: None, acl: "private".to_string(),
            enc_key_version: 1, replicated_at: None,
        };
        self.upsert_pointer(&marker).await
    }

    async fn insert_null_marker(&self, bucket: &str, key: &str) -> anyhow::Result<()> {
        let old_null_path: Option<String> = sqlx::query(
            "SELECT storage_path FROM object_versions WHERE bucket=$1 AND key=$2 AND version_id='null'",
        )
        .bind(bucket).bind(key)
        .fetch_optional(&self.db).await?
        .map(|r| r.get("storage_path"));
        sqlx::query(
            "INSERT INTO object_versions(bucket,key,version_id,size,etag,content_type,metadata,storage_path,is_delete_marker,created_at) \
             VALUES($1,$2,'null',0,'','application/octet-stream','{}'::jsonb,'',true,now()) \
             ON CONFLICT(bucket,key,version_id) DO UPDATE SET size=0,etag='',storage_path='', \
               is_delete_marker=true,created_at=now()",
        )
        .bind(bucket).bind(key)
        .execute(&self.db).await?;
        let marker = ObjectMeta {
            bucket: bucket.to_string(), key: key.to_string(), size: 0,
            etag: String::new(), content_type: "application/octet-stream".to_string(),
            metadata: json!({}), storage_path: String::new(), updated_at: Utc::now(),
            version_id: Some("null".to_string()), is_delete_marker: true, is_latest: true,
            tags: json!({}), retain_until: None, legal_hold: false, encrypted: false,
            storage_class: "STANDARD".to_string(), restore_until: None, acl: "private".to_string(),
            enc_key_version: 1, replicated_at: None,
        };
        self.upsert_pointer(&marker).await?;
        if let Some(p) = old_null_path {
            self.maybe_delete_file(&p).await;
        }
        Ok(())
    }

    /// Permanently delete one version. If it was the latest, the pointer
    /// falls back to the next-newest version (which may be a delete marker)
    /// or disappears when no versions remain.
    pub async fn delete_version(&self, bucket: &str, key: &str, version_id: &str) -> anyhow::Result<bool> {
        let row = sqlx::query(
            "SELECT storage_path, retain_until, legal_hold, is_delete_marker FROM object_versions WHERE bucket=$1 AND key=$2 AND version_id=$3",
        )
        .bind(bucket).bind(key).bind(version_id)
        .fetch_optional(&self.db).await?;
        if let Some(r) = &row {
            let retain: Option<DateTime<Utc>> = r.try_get("retain_until").ok().flatten();
            let hold: bool = r.try_get("legal_hold").unwrap_or(false);
            let marker: bool = r.try_get("is_delete_marker").unwrap_or(false);
            if !marker && (hold || retain.map(|t| t > Utc::now()).unwrap_or(false)) {
                anyhow::bail!("object locked: version {} of {} is under retention/legal hold", version_id, key);
            }
        }
        let Some(row) = row else {
            // Pre-versioning object addressed as version "null".
            if version_id == "null" {
                if let Some(ptr) = self.get_object_row(bucket, key).await? {
                    if ptr.is_locked() {
                        anyhow::bail!("object locked: {} is under retention/legal hold", key);
                    }
                    if ptr.version_id.is_none() {
                        sqlx::query("DELETE FROM objects WHERE bucket=$1 AND key=$2")
                            .bind(bucket).bind(key).execute(&self.db).await?;
                        self.maybe_delete_file(&ptr.storage_path).await;
                        self.invalidate_object(bucket, key).await;
                        return Ok(true);
                    }
                }
            }
            return Ok(false);
        };
        let path: String = row.get("storage_path");
        sqlx::query("DELETE FROM object_versions WHERE bucket=$1 AND key=$2 AND version_id=$3")
            .bind(bucket).bind(key).bind(version_id)
            .execute(&self.db).await?;

        if let Some(ptr) = self.get_object_row(bucket, key).await? {
            let was_latest = ptr.version_id.as_deref() == Some(version_id)
                || (ptr.version_id.is_none() && version_id == "null");
            if was_latest {
                let next = sqlx::query(
                    &format!("SELECT {} FROM object_versions WHERE bucket=$1 AND key=$2 ORDER BY id DESC LIMIT 1", VERSION_COLS),
                )
                .bind(bucket).bind(key)
                .fetch_optional(&self.db).await?;
                match next {
                    Some(r) => {
                        let m = meta_from_row(&r);
                        self.upsert_pointer(&m).await?;
                    }
                    None => {
                        sqlx::query("DELETE FROM objects WHERE bucket=$1 AND key=$2")
                            .bind(bucket).bind(key).execute(&self.db).await?;
                    }
                }
            }
        }
        self.maybe_delete_file(&path).await;
        self.invalidate_object(bucket, key).await;
        Ok(true)
    }

    /// Permanently remove an object: pointer, all versions, all files.
    pub async fn purge_object(&self, bucket: &str, key: &str) -> anyhow::Result<bool> {
        let mut paths: Vec<String> = Vec::new();
        if let Some(ptr) = self.get_object_row(bucket, key).await? {
            if ptr.is_locked() {
                anyhow::bail!("object locked: {} is under retention/legal hold", key);
            }
            if !ptr.storage_path.is_empty() {
                paths.push(ptr.storage_path.clone());
            }
        }
        let rows = sqlx::query(
            "SELECT storage_path, retain_until, legal_hold, is_delete_marker FROM object_versions WHERE bucket=$1 AND key=$2",
        )
        .bind(bucket).bind(key).fetch_all(&self.db).await?;
        for r in &rows {
            let retain: Option<DateTime<Utc>> = r.try_get("retain_until").ok().flatten();
            let hold: bool = r.try_get("legal_hold").unwrap_or(false);
            let marker: bool = r.try_get("is_delete_marker").unwrap_or(false);
            if !marker && (hold || retain.map(|t| t > Utc::now()).unwrap_or(false)) {
                anyhow::bail!("object locked: {} is under retention/legal hold", key);
            }
        }
        for r in rows {
            let p: String = r.get("storage_path");
            if !p.is_empty() && !paths.contains(&p) {
                paths.push(p);
            }
        }
        let res = sqlx::query("DELETE FROM objects WHERE bucket=$1 AND key=$2")
            .bind(bucket).bind(key).execute(&self.db).await?;
        sqlx::query("DELETE FROM object_versions WHERE bucket=$1 AND key=$2")
            .bind(bucket).bind(key).execute(&self.db).await?;
        for p in &paths {
            self.maybe_delete_file(p).await;
        }
        self.invalidate_object(bucket, key).await;
        Ok(res.rows_affected() > 0)
    }

    /// Restore a version as the current object (copied through finalize, so
    /// enabled buckets gain a new version; suspended overwrites null).
    /// Ok(None) = version not found; Err = version is a delete marker.
    pub async fn restore_version(&self, bucket: &str, key: &str, version_id: &str) -> anyhow::Result<Option<ObjectMeta>> {
        let Some(ver) = self.get_object_version(bucket, key, version_id).await? else {
            return Ok(None);
        };
        if ver.is_delete_marker {
            anyhow::bail!("cannot restore a delete marker");
        }
        let (tmp, size, md5) = self.copy_object_to_temp(&ver).await?;
        let opts = FinalizeOpts {
            tags: Some(ver.tags.clone()),
            storage_class: Some(ver.storage_class.clone()),
            restore_until: ver.restore_until,
            acl: Some(ver.acl.clone()),
            ..Default::default()
        };
        let meta = self
            .finalize_object_ex(bucket, key, &tmp, size, &md5, &ver.content_type, &ver.metadata, &opts)
            .await?;
        Ok(Some(meta))
    }

    /// Rename one key (pointer + all version rows). Destination is purged
    /// permanently first (overwrite semantics).
    pub async fn move_object_key(&self, bucket: &str, from: &str, to: &str) -> anyhow::Result<()> {
        self.purge_object(bucket, to).await?;
        sqlx::query("UPDATE object_versions SET key=$1 WHERE bucket=$2 AND key=$3")
            .bind(to).bind(bucket).bind(from).execute(&self.db).await?;
        sqlx::query("UPDATE objects SET key=$1, updated_at=now() WHERE bucket=$2 AND key=$3")
            .bind(to).bind(bucket).bind(from).execute(&self.db).await?;
        self.invalidate_object(bucket, from).await;
        self.invalidate_object(bucket, to).await;
        Ok(())
    }

    /// Recursively delete live objects under a prefix (version semantics per
    /// object). Returns the number of live objects deleted.
    pub async fn delete_prefix(&self, bucket: &str, prefix: &str) -> anyhow::Result<i64> {
        let rows = sqlx::query(
            "SELECT key FROM objects WHERE bucket=$1 AND key LIKE $2 ESCAPE '\\' AND NOT is_delete_marker ORDER BY key",
        )
        .bind(bucket)
        .bind(format!("{}%", util::like_escape(prefix)))
        .fetch_all(&self.db).await?;
        let mut deleted = 0i64;
        for r in rows {
            let key: String = r.get("key");
            // Locked objects are skipped, not fatal to the whole folder.
            if let Ok(out) = self.delete_object(bucket, &key).await {
                if out.existed {
                    deleted += 1;
                }
            }
        }
        Ok(deleted)
    }

    /// Rename a folder prefix: pointer + version rows of every key under
    /// `from` move to `to`. Caller checks destination collisions. Returns
    /// the number of keys moved (including delete-marker keys).
    pub async fn rename_prefix(&self, bucket: &str, from: &str, to: &str) -> anyhow::Result<i64> {
        let rows = sqlx::query(
            "SELECT key FROM objects WHERE bucket=$1 AND key LIKE $2 ESCAPE '\\' ORDER BY key",
        )
        .bind(bucket)
        .bind(format!("{}%", util::like_escape(from)))
        .fetch_all(&self.db).await?;
        let keys: Vec<String> = rows.iter().map(|r| r.get("key")).collect();
        // substring(key from N) is 1-based; keep everything after `from`.
        let start = (from.chars().count() + 1) as i32;
        sqlx::query(
            "UPDATE object_versions SET key=$1 || substring(key from $2) \
             WHERE bucket=$3 AND key LIKE $4 ESCAPE '\\'",
        )
        .bind(to).bind(start).bind(bucket)
        .bind(format!("{}%", util::like_escape(from)))
        .execute(&self.db).await?;
        sqlx::query(
            "UPDATE objects SET key=$1 || substring(key from $2), updated_at=now() \
             WHERE bucket=$3 AND key LIKE $4 ESCAPE '\\'",
        )
        .bind(to).bind(start).bind(bucket)
        .bind(format!("{}%", util::like_escape(from)))
        .execute(&self.db).await?;
        for k in &keys {
            self.invalidate_object(bucket, k).await;
            self.invalidate_object(bucket, &format!("{}{}", to, &k[from.len()..])).await;
        }
        Ok(keys.len() as i64)
    }

    pub async fn abort_upload(&self, upload_id: &str) {
        let _ = sqlx::query("DELETE FROM multipart_uploads WHERE upload_id=$1")
            .bind(upload_id).execute(&self.db).await;
        let _ = tokio::fs::remove_dir_all(self.upload_tmp_dir(upload_id)).await;
    }

    /// One lifecycle round: per-bucket rules (object expiration, noncurrent
    /// version expiration, abort incomplete multipart) plus the global
    /// MULTIPART_TTL_DAYS cleanup. Returns
    /// (expired_objects, aborted_multipart, expired_versions).
    pub async fn run_lifecycle(&self) -> anyhow::Result<(i64, i64, i64, i64)> {
        let mut expired_objects = 0i64;
        let mut aborted = 0i64;
        let mut expired_versions = 0i64;
        let mut transitioned = 0i64;

        let buckets = sqlx::query(
            "SELECT name, lifecycle FROM buckets WHERE lifecycle IS NOT NULL",
        )
        .fetch_all(&self.db).await?;
        for b in &buckets {
            let name: String = b.get("name");
            let lifecycle: Option<Value> = b.get("lifecycle");
            let Some(lifecycle) = lifecycle else { continue };
            for rule in parse_lifecycle_rules(&lifecycle) {
                let like = format!("{}%", util::like_escape(&rule.prefix));
                if rule.abort_multipart_days > 0.0 {
                    let rows = sqlx::query(
                        "SELECT upload_id FROM multipart_uploads WHERE bucket=$1 AND key LIKE $2 ESCAPE '\\' \
                         AND created_at < now() - make_interval(secs => $3)",
                    )
                    .bind(&name).bind(&like).bind(rule.abort_multipart_days * 86400.0)
                    .fetch_all(&self.db).await?;
                    for r in rows {
                        self.abort_upload(&r.get::<String, _>("upload_id")).await;
                        aborted += 1;
                    }
                }
                // Object expiration: expire_days (age) and expire_date
                // (calendar date, 00:00 UTC) may coexist; either trigger
                // expires the object, and a key matched by both is deleted
                // (and counted) only once. A reached expire_date expires
                // every matching live object regardless of age, including
                // objects uploaded after that date.
                let date_reached = rule
                    .expire_date
                    .as_deref()
                    .and_then(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
                    .map(|d| Utc::now().date_naive() >= d)
                    .unwrap_or(false);
                if rule.expire_days > 0.0 || date_reached {
                    let tag_filter: Option<Value> = match (&rule.tag_key, &rule.tag_value) {
                        (Some(k), Some(v)) => Some(json!({k: v})),
                        (Some(k), None) => Some(json!({k: ""})),
                        _ => None,
                    };
                    let mut keys: Vec<String> = Vec::new();
                    if date_reached {
                        let rows = sqlx::query(
                            "SELECT key FROM objects WHERE bucket=$1 AND key LIKE $2 ESCAPE '\\' \
                             AND NOT is_delete_marker AND ($3::jsonb IS NULL OR tags @> $3) ORDER BY key",
                        )
                        .bind(&name).bind(&like).bind(&tag_filter)
                        .fetch_all(&self.db).await?;
                        keys.extend(rows.iter().map(|r| r.get::<String, _>("key")));
                    }
                    if rule.expire_days > 0.0 {
                        let rows = sqlx::query(
                            "SELECT key FROM objects WHERE bucket=$1 AND key LIKE $2 ESCAPE '\\' \
                             AND NOT is_delete_marker AND updated_at < now() - make_interval(secs => $3) \
                             AND ($4::jsonb IS NULL OR tags @> $4)",
                        )
                        .bind(&name).bind(&like).bind(rule.expire_days * 86400.0).bind(&tag_filter)
                        .fetch_all(&self.db).await?;
                        for r in rows {
                            let key: String = r.get("key");
                            if !keys.contains(&key) {
                                keys.push(key);
                            }
                        }
                    }
                    for key in keys {
                        // Locked objects survive lifecycle expiration.
                        if let Ok(out) = self.delete_object(&name, &key).await {
                            if out.existed {
                                expired_objects += 1;
                            }
                        }
                    }
                }
                if !rule.transitions.is_empty() {
                    // Storage-class tiering (expiration above already ran,
                    // so expired objects are markers/gone and excluded).
                    // Objects only move to a colder tier, never back.
                    let tag_filter: Option<Value> = match (&rule.tag_key, &rule.tag_value) {
                        (Some(k), Some(v)) => Some(json!({k: v})),
                        (Some(k), None) => Some(json!({k: ""})),
                        _ => None,
                    };
                    let min_days = rule
                        .transitions
                        .iter()
                        .map(|t| t.days)
                        .fold(f64::INFINITY, f64::min);
                    let rows = sqlx::query(
                        "SELECT key, storage_class, updated_at FROM objects \
                         WHERE bucket=$1 AND key LIKE $2 ESCAPE '\\' \
                         AND NOT is_delete_marker \
                         AND updated_at < now() - make_interval(secs => $3) \
                         AND ($4::jsonb IS NULL OR tags @> $4) ORDER BY key",
                    )
                    .bind(&name)
                    .bind(&like)
                    .bind(min_days * 86400.0)
                    .bind(&tag_filter)
                    .fetch_all(&self.db)
                    .await?;
                    let now = Utc::now();
                    for r in rows {
                        let key: String = r.get("key");
                        let current = r
                            .try_get::<Option<String>, _>("storage_class")
                            .ok()
                            .flatten()
                            .unwrap_or_else(|| "STANDARD".to_string());
                        let current_rank = storage_class_rank(&current);
                        let updated_at: DateTime<Utc> = r.get("updated_at");
                        let age_secs = (now - updated_at).num_seconds() as f64;
                        let target = rule
                            .transitions
                            .iter()
                            .filter(|t| {
                                storage_class_rank(&t.storage_class) > current_rank
                                    && age_secs >= t.days * 86400.0
                            })
                            .max_by(|a, b| {
                                storage_class_rank(&a.storage_class)
                                    .cmp(&storage_class_rank(&b.storage_class))
                                    .then(
                                        a.days
                                            .partial_cmp(&b.days)
                                            .unwrap_or(std::cmp::Ordering::Equal),
                                    )
                            })
                            .map(|t| t.storage_class.clone());
                        let Some(target) = target else { continue };
                        if target.eq_ignore_ascii_case(&current) {
                            continue;
                        }
                        let _ = sqlx::query(
                            "UPDATE objects SET storage_class=$3 WHERE bucket=$1 AND key=$2",
                        )
                        .bind(&name)
                        .bind(&key)
                        .bind(&target)
                        .execute(&self.db)
                        .await;
                        let _ = sqlx::query(
                            "UPDATE object_versions SET storage_class=$3 WHERE bucket=$1 AND key=$2 \
                             AND version_id=(SELECT version_id FROM objects WHERE bucket=$1 AND key=$2)",
                        )
                        .bind(&name)
                        .bind(&key)
                        .bind(&target)
                        .execute(&self.db)
                        .await;
                        self.invalidate_object(&name, &key).await;
                        transitioned += 1;
                    }
                }
                if rule.noncurrent_expire_days > 0.0 {
                    let rows = sqlx::query(
                        "SELECT v.key, v.version_id FROM object_versions v \
                         LEFT JOIN objects o ON o.bucket=v.bucket AND o.key=v.key \
                         WHERE v.bucket=$1 AND v.key LIKE $2 ESCAPE '\\' \
                           AND v.created_at < now() - make_interval(secs => $3) \
                           AND (o.key IS NULL OR (o.version_id IS DISTINCT FROM v.version_id \
                                AND NOT (o.version_id IS NULL AND v.version_id='null'))) \
                         ORDER BY v.id ASC",
                    )
                    .bind(&name).bind(&like).bind(rule.noncurrent_expire_days * 86400.0)
                    .fetch_all(&self.db).await?;
                    for r in rows {
                        let key: String = r.get("key");
                        let vid: String = r.get("version_id");
                        if let Ok(true) = self.delete_version(&name, &key, &vid).await {
                            expired_versions += 1;
                        }
                    }
                }
            }
        }

        // Global incomplete-multipart TTL.
        let ttl_days: f64 = std::env::var("MULTIPART_TTL_DAYS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(7.0);
        if ttl_days > 0.0 {
            let rows = sqlx::query(
                "SELECT upload_id FROM multipart_uploads \
                 WHERE created_at < now() - make_interval(secs => $1)",
            )
            .bind(ttl_days * 86400.0)
            .fetch_all(&self.db).await?;
            for r in rows {
                self.abort_upload(&r.get::<String, _>("upload_id")).await;
                aborted += 1;
            }
        }
        self.invalidate_aggregates().await;
        Ok((expired_objects, aborted, expired_versions, transitioned))
    }
}

// ---------- bucket policy ----------

#[derive(Debug, PartialEq)]
pub enum PolicyDecision {
    Deny,
    Allow,
    None,
}

/// Glob match where `*` matches any sequence (including `/`).
pub fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star, mut mark) = (usize::MAX, 0usize);
    while ti < t.len() {
        if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = pi;
            mark = ti;
            pi += 1;
        } else if star != usize::MAX {
            pi = star + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Glob match for StringLike: `*` matches any sequence, `?` any single char.
pub fn glob_match_like(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    // DP over (pattern pos, text pos); usernames/patterns are short.
    let mut dp = vec![vec![false; t.len() + 1]; p.len() + 1];
    dp[0][0] = true;
    for i in 1..=p.len() {
        if p[i - 1] == '*' {
            dp[i][0] = dp[i - 1][0];
        }
    }
    for i in 1..=p.len() {
        for j in 1..=t.len() {
            dp[i][j] = match p[i - 1] {
                '*' => dp[i - 1][j] || dp[i][j - 1],
                '?' => dp[i - 1][j - 1],
                c => c == t[j - 1] && dp[i - 1][j - 1],
            };
        }
    }
    dp[p.len()][t.len()]
}

/// Request context that bucket-policy Condition blocks are evaluated
/// against. `username` is None for anonymous requests (aws:username is
/// then absent, so StringEquals/StringLike never match — not even "*").
/// `source_ip` is the TCP peer address (aws:SourceIp); forwarded headers
/// are only honoured when the operator opts in via TRUST_PROXY_HEADERS
/// (see s3.rs), so a directly-exposed server cannot be spoofed through
/// X-Forwarded-For. `secure_transport` is aws:SecureTransport.
#[derive(Clone, Debug, Default)]
pub struct PolicyContext {
    pub username: Option<String>,
    pub source_ip: Option<std::net::IpAddr>,
    pub secure_transport: bool,
    /// aws:Referer (Referer header); None = header absent.
    pub referer: Option<String>,
    /// aws:UserAgent (User-Agent header); None = header absent.
    pub user_agent: Option<String>,
    /// s3:prefix (ListObjects prefix param); None = not a list request /
    /// not supplied by the caller.
    pub prefix: Option<String>,
    /// s3:delimiter (ListObjects delimiter param); None = not supplied.
    pub delimiter: Option<String>,
}

/// Normalize an IP for comparison: IPv4-mapped IPv6 (::ffff:a.b.c.d)
/// compares as the IPv4 address, so a dual-stack listener peer matches
/// IPv4 CIDRs in policies.
pub fn normalize_ip(ip: std::net::IpAddr) -> std::net::IpAddr {
    match ip {
        std::net::IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => std::net::IpAddr::V4(v4),
            None => ip,
        },
        v4 => v4,
    }
}

/// Parse a policy IP value: a single IP or CIDR (v4 or v6). Returns
/// (network address as integer bits, prefix length, address bits).
fn parse_ip_or_cidr(s: &str) -> Result<(u128, u32, u32), String> {
    let (addr_s, prefix) = match s.split_once('/') {
        Some((a, p)) => {
            let prefix: u32 = p
                .trim()
                .parse()
                .map_err(|_| format!("invalid CIDR prefix in \"{}\"", s))?;
            (a.trim(), Some(prefix))
        }
        None => (s.trim(), None),
    };
    let ip: std::net::IpAddr = addr_s
        .parse()
        .map_err(|_| format!("invalid IP address or CIDR \"{}\"", s))?;
    let (bits, width): (u128, u32) = match normalize_ip(ip) {
        std::net::IpAddr::V4(v4) => (u32::from(v4) as u128, 32),
        std::net::IpAddr::V6(v6) => (u128::from(v6), 128),
    };
    let prefix = prefix.unwrap_or(width);
    if prefix > width {
        return Err(format!(
            "CIDR prefix /{} out of range for \"{}\" (max /{})",
            prefix, s, width
        ));
    }
    Ok((bits, prefix, width))
}

pub(crate) fn valid_ip_or_cidr(s: &str) -> bool {
    parse_ip_or_cidr(s).is_ok()
}

pub(crate) fn ip_in_cidr(ip: std::net::IpAddr, cidr: &str) -> bool {
    let Ok((net, prefix, width)) = parse_ip_or_cidr(cidr) else {
        return false;
    };
    let (bits, ip_width): (u128, u32) = match normalize_ip(ip) {
        std::net::IpAddr::V4(v4) => (u32::from(v4) as u128, 32),
        std::net::IpAddr::V6(v6) => (u128::from(v6), 128),
    };
    if ip_width != width {
        return false; // v4 peer never matches a v6 range and vice versa
    }
    if prefix == 0 {
        return true;
    }
    let shift = width - prefix;
    (bits >> shift) == (net >> shift)
}

/// Canonical condition operator (case-insensitive input), or None if the
/// operator is not supported.
fn condition_operator(name: &str) -> Option<&'static str> {
    match name.to_ascii_lowercase().as_str() {
        "stringequals" => Some("StringEquals"),
        "stringlike" => Some("StringLike"),
        "ipaddress" => Some("IpAddress"),
        "notipaddress" => Some("NotIpAddress"),
        "bool" => Some("Bool"),
        _ => None,
    }
}

/// Condition keys each operator supports here.
fn condition_keys_for(operator: &str) -> &'static [&'static str] {
    match operator {
        "StringEquals" | "StringLike" => &[
            "aws:username",
            "aws:Referer",
            "aws:UserAgent",
            "s3:prefix",
            "s3:delimiter",
        ],
        "IpAddress" | "NotIpAddress" => &["aws:SourceIp"],
        _ => &["aws:SecureTransport"],
    }
}

const SUPPORTED_CONDITIONS: &str = "supported Condition operators: \
    StringEquals/StringLike (aws:username, aws:Referer, aws:UserAgent, \
    s3:prefix, s3:delimiter), IpAddress/NotIpAddress \
    (aws:SourceIp, CIDR or single IP), Bool (aws:SecureTransport)";

/// Validate one statement's Condition block. Anything unsupported is a
/// hard error naming what is not supported — never silently ignored,
/// which would widen an Allow (or narrow a Deny).
fn validate_condition(stmt_idx: usize, cond: &Value) -> Result<(), String> {
    let ops = cond.as_object().ok_or_else(|| {
        format!(
            "Statement[{}].Condition must be an object {{operator: {{key: value}}}}; {}",
            stmt_idx, SUPPORTED_CONDITIONS
        )
    })?;
    if ops.is_empty() {
        return Err(format!(
            "Statement[{}].Condition must not be empty; {}",
            stmt_idx, SUPPORTED_CONDITIONS
        ));
    }
    for (op_name, keys) in ops {
        let operator = condition_operator(op_name).ok_or_else(|| {
            format!(
                "Statement[{}].Condition operator \"{}\" is not supported; {}",
                stmt_idx, op_name, SUPPORTED_CONDITIONS
            )
        })?;
        let keys = keys.as_object().ok_or_else(|| {
            format!(
                "Statement[{}].Condition.{} must be an object {{key: value}}",
                stmt_idx, op_name
            )
        })?;
        if keys.is_empty() {
            return Err(format!(
                "Statement[{}].Condition.{} must not be empty",
                stmt_idx, op_name
            ));
        }
        let want_keys = condition_keys_for(operator);
        for (key, value) in keys {
            if !want_keys.iter().any(|k| key.eq_ignore_ascii_case(k)) {
                return Err(format!(
                    "Statement[{}].Condition.{} key \"{}\" is not supported (supported for {}: {})",
                    stmt_idx, op_name, key, operator, want_keys.join(", ")
                ));
            }
            validate_condition_value(stmt_idx, operator, key, value)?;
        }
    }
    Ok(())
}

fn validate_condition_value(
    stmt_idx: usize,
    operator: &str,
    key: &str,
    value: &Value,
) -> Result<(), String> {
    let where_ = format!("Statement[{}].Condition.{}.{}", stmt_idx, operator, key);
    let items: Vec<&Value> = match value {
        Value::Array(items) => {
            if items.is_empty() {
                return Err(format!("{} must not be an empty array", where_));
            }
            items.iter().collect()
        }
        single => vec![single],
    };
    for item in items {
        match operator {
            "Bool" => match item {
                Value::Bool(_) => {}
                Value::String(s) if s.eq_ignore_ascii_case("true") || s.eq_ignore_ascii_case("false") => {}
                _ => {
                    return Err(format!(
                        "{} value must be \"true\" or \"false\" (string or boolean), got {}",
                        where_, item
                    ))
                }
            },
            "IpAddress" | "NotIpAddress" => {
                let s = item.as_str().ok_or_else(|| {
                    format!("{} value must be a CIDR/IP string, got {}", where_, item)
                })?;
                parse_ip_or_cidr(s)
                    .map_err(|e| format!("{}: {}", where_, e))?;
            }
            _ => {
                // StringEquals / StringLike. s3:prefix / s3:delimiter may
                // legitimately be "" (no prefix / no delimiter).
                let allow_empty = key.eq_ignore_ascii_case("s3:prefix")
                    || key.eq_ignore_ascii_case("s3:delimiter");
                match item.as_str() {
                    Some(s) if !s.is_empty() || allow_empty => {}
                    _ => {
                        return Err(format!(
                            "{} value must be a {}string, got {}",
                            where_,
                            if allow_empty { "" } else { "non-empty " },
                            item
                        ))
                    }
                }
            }
        }
    }
    Ok(())
}

/// Evaluate a Condition block: multiple operators / keys are AND, multiple
/// values for one key are OR (NotIpAddress: the peer must be outside every
/// listed range). A missing context value (anonymous username, unknown
/// peer IP) makes that operator false — fail-closed for Allow. Policies
/// are validated on save, so an unparseable stored Condition (e.g. written
/// before validation existed) also evaluates to false rather than being
/// ignored.
fn condition_matches(cond: &Value, ctx: &PolicyContext) -> bool {
    let Some(ops) = cond.as_object() else { return false };
    if ops.is_empty() {
        return false;
    }
    for (op_name, keys) in ops {
        let Some(operator) = condition_operator(op_name) else { return false };
        let Some(keys) = keys.as_object() else { return false };
        if keys.is_empty() {
            return false;
        }
        for (key, value) in keys {
            if !condition_keys_for(operator)
                .iter()
                .any(|k| key.eq_ignore_ascii_case(k))
            {
                return false;
            }
            let items: Vec<&Value> = match value {
                Value::Array(items) => items.iter().collect(),
                single => vec![single],
            };
            if items.is_empty() {
                return false;
            }
            // String condition keys resolve against different context
            // fields; a missing field (None) never matches, not even "*".
            let string_ctx: Option<&str> = match key.to_ascii_lowercase().as_str() {
                "aws:username" => ctx.username.as_deref(),
                "aws:referer" => ctx.referer.as_deref(),
                "aws:useragent" => ctx.user_agent.as_deref(),
                "s3:prefix" => ctx.prefix.as_deref(),
                "s3:delimiter" => ctx.delimiter.as_deref(),
                _ => None,
            };
            let matched = match operator {
                "StringEquals" => match string_ctx {
                    Some(actual) => items.iter().any(|v| v.as_str() == Some(actual)),
                    None => false,
                },
                "StringLike" => match string_ctx {
                    Some(actual) => items
                        .iter()
                        .any(|v| v.as_str().map(|p| glob_match_like(p, actual)).unwrap_or(false)),
                    None => false,
                },
                "IpAddress" => match ctx.source_ip {
                    Some(ip) => items
                        .iter()
                        .any(|v| v.as_str().map(|c| ip_in_cidr(ip, c)).unwrap_or(false)),
                    None => false,
                },
                "NotIpAddress" => match ctx.source_ip {
                    Some(ip) => items
                        .iter()
                        .all(|v| v.as_str().map(|c| !ip_in_cidr(ip, c)).unwrap_or(false)),
                    None => false,
                },
                // Bool / aws:SecureTransport
                _ => items.iter().any(|v| {
                    let want = match v {
                        Value::Bool(b) => Some(*b),
                        Value::String(s) if s.eq_ignore_ascii_case("true") => Some(true),
                        Value::String(s) if s.eq_ignore_ascii_case("false") => Some(false),
                        _ => None,
                    };
                    want == Some(ctx.secure_transport)
                }),
            };
            if !matched {
                return false;
            }
        }
    }
    true
}

fn string_or_array(v: &Value) -> Option<Vec<String>> {
    match v {
        Value::String(s) => Some(vec![s.clone()]),
        Value::Array(items) => {
            let mut out = Vec::new();
            for i in items {
                out.push(i.as_str()?.to_string());
            }
            Some(out)
        }
        _ => None,
    }
}

/// Structural validation of a bucket policy document. Condition blocks
/// are supported for StringEquals/StringLike (aws:username, aws:Referer,
/// aws:UserAgent, s3:prefix, s3:delimiter),
/// IpAddress/NotIpAddress (aws:SourceIp) and Bool (aws:SecureTransport);
/// any other operator/key/value is rejected rather than silently ignored
/// (which would widen the grant).
pub fn validate_policy(v: &Value) -> Result<(), String> {
    validate_policy_inner(v, true)
}

/// IAM user policy: same document shape as a bucket policy but Principal
/// is optional (the policy is attached to the user, so it is implied).
pub fn validate_user_policy(v: &Value) -> Result<(), String> {
    validate_policy_inner(v, false)
}

fn validate_policy_inner(v: &Value, require_principal: bool) -> Result<(), String> {
    let obj = v.as_object().ok_or("policy must be a JSON object")?;
    let statements = obj
        .get("Statement")
        .and_then(|s| s.as_array())
        .ok_or("policy.Statement must be an array")?;
    if statements.is_empty() {
        return Err("policy.Statement must not be empty".to_string());
    }
    for (i, stmt) in statements.iter().enumerate() {
        let s = stmt
            .as_object()
            .ok_or_else(|| format!("Statement[{}] must be an object", i))?;
        match s.get("Effect").and_then(|e| e.as_str()) {
            Some("Allow") | Some("Deny") => {}
            _ => return Err(format!("Statement[{}].Effect must be Allow or Deny", i)),
        }
        if let Some(cond) = s.get("Condition") {
            validate_condition(i, cond)?;
        }
        // Principal: "*" | username | {"AWS": "*" | username | [..]}
        match s.get("Principal") {
            Some(Value::String(_)) => {}
            Some(Value::Object(p)) => match p.get("AWS") {
                Some(v) if string_or_array(v).is_some() => {}
                _ => return Err(format!("Statement[{}].Principal.AWS must be a string or string array", i)),
            },
            None if !require_principal => {}
            _ => return Err(format!("Statement[{}].Principal is required (string or {{\"AWS\": ...}})", i)),
        }
        for field in ["Action", "Resource"] {
            match s.get(field) {
                Some(v) => {
                    let items = string_or_array(v)
                        .ok_or_else(|| format!("Statement[{}].{} must be a string or string array", i, field))?;
                    if items.is_empty() || items.iter().any(|x| x.is_empty()) {
                        return Err(format!("Statement[{}].{} must not be empty", i, field));
                    }
                }
                None => return Err(format!("Statement[{}].{} is required", i, field)),
            }
        }
    }
    Ok(())
}

fn principal_matches(principal: &Value, who: Option<&str>) -> bool {
    let candidates: Vec<String> = match principal {
        Value::String(s) => vec![s.clone()],
        Value::Object(p) => p
            .get("AWS")
            .and_then(string_or_array)
            .unwrap_or_default(),
        _ => vec![],
    };
    candidates.iter().any(|c| {
        if c == "*" {
            return true;
        }
        // Accept a bare username or an IAM-style arn ...:user/<name>.
        let name = c.rsplit(":user/").next().unwrap_or(c);
        who.map(|w| w == name).unwrap_or(false)
    })
}

/// Evaluate a bucket policy against the request context (username is None
/// for anonymous requests). Deny wins over Allow. Action matching is
/// case-insensitive with `*` wildcards (s3:*, s3:Get*, *). Resource
/// patterns are glob-matched against arn:aws:s3:::bucket[/key] and the
/// plain bucket[/key] forms. A statement with a Condition only applies
/// when the condition matches the context.
pub fn policy_decision(
    policy: Option<&Value>,
    ctx: &PolicyContext,
    action: &str,
    bucket: &str,
    key: Option<&str>,
) -> PolicyDecision {
    let who = ctx.username.as_deref();
    let Some(policy) = policy else { return PolicyDecision::None };
    let Some(statements) = policy.get("Statement").and_then(|s| s.as_array()) else {
        return PolicyDecision::None;
    };
    let candidates: Vec<String> = match key {
        Some(k) => vec![
            format!("arn:aws:s3:::{}/{}", bucket, k),
            format!("{}/{}", bucket, k),
        ],
        None => vec![
            format!("arn:aws:s3:::{}", bucket),
            format!("arn:aws:s3:::{}/", bucket),
            bucket.to_string(),
            format!("{}/", bucket),
        ],
    };
    let action_l = action.to_ascii_lowercase();
    let mut allowed = false;
    for stmt in statements {
        let effect = stmt.get("Effect").and_then(|e| e.as_str()).unwrap_or("");
        let Some(principal) = stmt.get("Principal") else { continue };
        if !principal_matches(principal, who) {
            continue;
        }
        let actions = stmt.get("Action").and_then(string_or_array).unwrap_or_default();
        if !actions
            .iter()
            .any(|a| glob_match(&a.to_ascii_lowercase(), &action_l))
        {
            continue;
        }
        let resources = stmt.get("Resource").and_then(string_or_array).unwrap_or_default();
        if !resources
            .iter()
            .any(|r| candidates.iter().any(|c| glob_match(r, c)))
        {
            continue;
        }
        if let Some(cond) = stmt.get("Condition") {
            if !condition_matches(cond, ctx) {
                continue;
            }
        }
        if effect == "Deny" {
            return PolicyDecision::Deny;
        }
        if effect == "Allow" {
            allowed = true;
        }
    }
    if allowed {
        PolicyDecision::Allow
    } else {
        PolicyDecision::None
    }
}

/// Evaluate an IAM user policy for one action/resource. Deny wins;
/// Allow only on an explicit matching Allow statement; anything else is
/// None, which callers treat as implicit deny when a policy exists.
/// Action matching is case-insensitive with `*`/`?` wildcards; Resource
/// patterns glob-match arn:aws:s3:::bucket[/key] and bucket[/key] forms.
pub fn user_policy_decision(
    policy: Option<&Value>,
    action: &str,
    bucket: &str,
    key: Option<&str>,
) -> PolicyDecision {
    let Some(policy) = policy else { return PolicyDecision::None };
    let Some(statements) = policy.get("Statement").and_then(|s| s.as_array()) else {
        return PolicyDecision::None;
    };
    let candidates: Vec<String> = match key {
        Some(k) => vec![
            format!("arn:aws:s3:::{}/{}", bucket, k),
            format!("{}/{}", bucket, k),
            // Bucket-level grant also covers its objects when the action
            // is object-level? No: keep strict, but arn:...:bucket/*
            // patterns already match the first candidate.
        ],
        None => vec![
            format!("arn:aws:s3:::{}/", bucket).trim_end_matches('/').to_string(),
            format!("arn:aws:s3:::{}/", bucket),
            bucket.to_string(),
            format!("{}/", bucket),
        ],
    };
    let action_l = action.to_ascii_lowercase();
    let mut allowed = false;
    for stmt in statements {
        let effect = stmt.get("Effect").and_then(|e| e.as_str()).unwrap_or("");
        let actions = stmt.get("Action").and_then(string_or_array).unwrap_or_default();
        if !actions.iter().any(|a| glob_match_like(&a.to_ascii_lowercase(), &action_l)) {
            continue;
        }
        let resources = stmt.get("Resource").and_then(string_or_array).unwrap_or_default();
        // For bucket-level actions also accept arn:aws:s3:::bucket/*
        // style grants as covering the bucket itself (common authoring).
        let bucket_star = format!("arn:aws:s3:::{}/", bucket) + "*";
        let resource_ok = resources.iter().any(|r| {
            candidates.iter().any(|c| glob_match_like(r, c))
                || (key.is_none() && glob_match_like(r, &bucket_star))
        });
        if !resource_ok {
            continue;
        }
        if effect == "Deny" {
            return PolicyDecision::Deny;
        }
        if effect == "Allow" {
            allowed = true;
        }
    }
    if allowed { PolicyDecision::Allow } else { PolicyDecision::None }
}

// ---------- lifecycle rules ----------

/// One lifecycle storage-class transition: after `days` objects move to
/// `storage_class`. Multiple transitions in one rule form a tiering ladder
/// (e.g. 30d -> STANDARD_IA, 90d -> GLACIER).
#[derive(Clone, Debug)]
pub struct TransitionRule {
    pub days: f64,
    pub storage_class: String,
}

#[derive(Clone, Debug)]
pub struct LifecycleRule {
    pub id: String,
    pub prefix: String,
    pub expire_days: f64,
    /// Calendar expiration date, normalized "YYYY-MM-DD" (UTC). When the
    /// date is reached (00:00 UTC) matching objects expire, regardless of
    /// age. May coexist with expire_days; either trigger expires.
    pub expire_date: Option<String>,
    pub abort_multipart_days: f64,
    pub noncurrent_expire_days: f64,
    /// Legacy single transition: age after which live objects transition to
    /// GLACIER. Kept for API compatibility (`transition_days` in JSON/XML).
    pub transition_days: f64,
    /// Full transitions list (may contain several tiers). Always kept in
    /// sync with transition_days when parsed from JSON/XML.
    pub transitions: Vec<TransitionRule>,
    pub tag_key: Option<String>,
    pub tag_value: Option<String>,
}

/// Normalize an expiration date input to "YYYY-MM-DD". Accepts a plain
/// date (YYYY-MM-DD) or an ISO 8601 date-time; a date-time must fall on
/// UTC midnight (the S3 Expiration/Date rule — boto3 sends e.g.
/// "2027-01-01T00:00:00.000Z"). A naive date-time is read as UTC.
pub fn normalize_expire_date(raw: &str) -> Result<String, String> {
    let s = raw.trim();
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Ok(d.format("%Y-%m-%d").to_string());
    }
    // RFC 3339 / ISO 8601 with offset or Z.
    let utc = if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        dt.with_timezone(&Utc)
    } else if let Ok(naive) =
        chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f")
    {
        chrono::DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc)
    } else {
        return Err(format!(
            "expire_date \"{}\" is not a valid date (use YYYY-MM-DD or an ISO 8601 date-time at UTC midnight)",
            raw
        ));
    };
    if utc.time() != chrono::NaiveTime::default() {
        return Err(format!(
            "expire_date \"{}\" must be at UTC midnight (00:00:00Z), like S3 Expiration/Date",
            raw
        ));
    }
    Ok(utc.format("%Y-%m-%d").to_string())
}

fn days_value(v: f64) -> Value {
    if v.fract() == 0.0 && v.abs() < 9e15 {
        json!(v as i64)
    } else {
        json!(v)
    }
}

impl LifecycleRule {
    pub fn to_json(&self) -> Value {
        let transitions: Vec<Value> = self
            .transitions
            .iter()
            .map(|t| json!({"days": days_value(t.days), "storage_class": t.storage_class}))
            .collect();
        json!({
            "id": self.id,
            "prefix": self.prefix,
            "expire_days": days_value(self.expire_days),
            "expire_date": self.expire_date,
            "abort_multipart_days": days_value(self.abort_multipart_days),
            "noncurrent_expire_days": days_value(self.noncurrent_expire_days),
            "transition_days": days_value(self.transition_days),
            "transitions": transitions,
            "tag_key": self.tag_key,
            "tag_value": self.tag_value,
        })
    }
}

fn parse_transitions_field(r: &Value) -> Vec<TransitionRule> {
    let mut out: Vec<TransitionRule> = Vec::new();
    if let Some(items) = r.get("transitions").and_then(|x| x.as_array()) {
        for t in items {
            let days = t.get("days").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let Some(class) = t.get("storage_class").and_then(|x| x.as_str()) else { continue };
            let Some(class) = normalize_storage_class(class) else { continue };
            if days > 0.0 && !out.iter().any(|e| e.storage_class == class && e.days == days) {
                out.push(TransitionRule { days, storage_class: class });
            }
        }
    }
    let legacy = r.get("transition_days").and_then(|x| x.as_f64()).unwrap_or(0.0);
    if legacy > 0.0 && !out.iter().any(|e| e.storage_class == "GLACIER") {
        out.push(TransitionRule { days: legacy, storage_class: "GLACIER".to_string() });
    }
    out.sort_by(|a, b| a.days.partial_cmp(&b.days).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// Tolerant parse of stored rules JSON (array of rule objects).
pub fn parse_lifecycle_rules(v: &Value) -> Vec<LifecycleRule> {
    let Some(items) = v.as_array() else { return vec![] };
    items
        .iter()
        .map(|r| {
            let transitions = parse_transitions_field(r);
            let glacier_days = transitions
                .iter()
                .find(|t| t.storage_class == "GLACIER")
                .map(|t| t.days)
                .or_else(|| r.get("transition_days").and_then(|x| x.as_f64()))
                .unwrap_or(0.0);
            LifecycleRule {
                id: r.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                prefix: r.get("prefix").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                expire_days: r.get("expire_days").and_then(|x| x.as_f64()).unwrap_or(0.0),
                // Old stored rules have no expire_date; an unparseable stored
                // value is dropped rather than expiring anything.
                expire_date: r
                    .get("expire_date")
                    .and_then(|x| x.as_str())
                    .and_then(|s| normalize_expire_date(s).ok()),
                abort_multipart_days: r
                    .get("abort_multipart_days")
                    .and_then(|x| x.as_f64())
                    .unwrap_or(0.0),
                noncurrent_expire_days: r
                    .get("noncurrent_expire_days")
                    .and_then(|x| x.as_f64())
                    .unwrap_or(0.0),
                transition_days: glacier_days,
                transitions,
                tag_key: r.get("tag_key").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string()),
                tag_value: r.get("tag_value").and_then(|x| x.as_str()).map(|s| s.to_string()),
            }
        })
        .collect()
}

/// Validate + normalize a rules array from REST input. Day fields accept
/// numbers >= 0 (fractions allowed; 0/absent disables that action).
/// expire_date accepts YYYY-MM-DD or an ISO 8601 date-time at UTC midnight
/// (null/absent/empty disables it) and may coexist with expire_days.
pub fn validate_lifecycle_rules(v: &Value) -> Result<Vec<LifecycleRule>, String> {
    let items = v.as_array().ok_or("rules must be an array")?;
    let mut out = Vec::new();
    for (i, r) in items.iter().enumerate() {
        let obj = r.as_object().ok_or_else(|| format!("rules[{}] must be an object", i))?;
        let days = |field: &str| -> Result<f64, String> {
            match obj.get(field) {
                None | Some(Value::Null) => Ok(0.0),
                Some(x) => {
                    let d = x
                        .as_f64()
                        .ok_or_else(|| format!("rules[{}].{} must be a number", i, field))?;
                    if d < 0.0 {
                        return Err(format!("rules[{}].{} must be >= 0", i, field));
                    }
                    Ok(d)
                }
            }
        };
        let prefix = match obj.get("prefix") {
            None | Some(Value::Null) => String::new(),
            Some(x) => x
                .as_str()
                .ok_or_else(|| format!("rules[{}].prefix must be a string", i))?
                .to_string(),
        };
        let id = match obj.get("id") {
            None | Some(Value::Null) => format!("rule-{}", i + 1),
            Some(x) => {
                let s = x
                    .as_str()
                    .ok_or_else(|| format!("rules[{}].id must be a string", i))?;
                if s.is_empty() {
                    format!("rule-{}", i + 1)
                } else {
                    s.to_string()
                }
            }
        };
        let expire_date = match obj.get("expire_date") {
            None | Some(Value::Null) => None,
            Some(x) => {
                let s = x
                    .as_str()
                    .ok_or_else(|| format!("rules[{}].expire_date must be a string date", i))?;
                if s.trim().is_empty() {
                    None
                } else {
                    Some(
                        normalize_expire_date(s)
                            .map_err(|e| format!("rules[{}].{}", i, e))?,
                    )
                }
            }
        };
        let tag_key = match obj.get("tag_key") {
            None | Some(Value::Null) => None,
            Some(x) => x.as_str().filter(|s| !s.trim().is_empty()).map(|s| s.trim().to_string()),
        };
        let tag_value = match obj.get("tag_value") {
            None | Some(Value::Null) => None,
            Some(x) => Some(x.as_str().ok_or_else(|| format!("rules[{}].tag_value must be a string", i))?.to_string()),
        };
        let mut transitions: Vec<TransitionRule> = Vec::new();
        match obj.get("transitions") {
            None | Some(Value::Null) => {}
            Some(Value::Array(items)) => {
                for (j, t) in items.iter().enumerate() {
                    let tobj = t.as_object().ok_or_else(|| {
                        format!("rules[{}].transitions[{}] must be an object", i, j)
                    })?;
                    let d = tobj
                        .get("days")
                        .and_then(|x| x.as_f64())
                        .ok_or_else(|| format!("rules[{}].transitions[{}].days must be a number", i, j))?;
                    if d <= 0.0 {
                        return Err(format!("rules[{}].transitions[{}].days must be > 0", i, j));
                    }
                    let raw_class = tobj
                        .get("storage_class")
                        .and_then(|x| x.as_str())
                        .ok_or_else(|| {
                            format!("rules[{}].transitions[{}].storage_class must be a string", i, j)
                        })?;
                    let class = normalize_storage_class(raw_class).ok_or_else(|| {
                        format!(
                            "rules[{}].transitions[{}].storage_class {} is not supported",
                            i, j, raw_class
                        )
                    })?;
                    if class == "STANDARD" {
                        return Err(format!(
                            "rules[{}].transitions[{}] cannot transition to STANDARD",
                            i, j
                        ));
                    }
                    transitions.push(TransitionRule { days: d, storage_class: class });
                }
            }
            Some(_) => return Err(format!("rules[{}].transitions must be an array", i)),
        }
        let transition_days = days("transition_days")?;
        if transition_days > 0.0 && !transitions.iter().any(|t| t.storage_class == "GLACIER") {
            transitions.push(TransitionRule { days: transition_days, storage_class: "GLACIER".to_string() });
        }
        transitions.sort_by(|a, b| a.days.partial_cmp(&b.days).unwrap_or(std::cmp::Ordering::Equal));
        let glacier_days = transitions
            .iter()
            .find(|t| t.storage_class == "GLACIER")
            .map(|t| t.days)
            .unwrap_or(transition_days);
        out.push(LifecycleRule {
            id,
            prefix,
            expire_days: days("expire_days")?,
            expire_date,
            abort_multipart_days: days("abort_multipart_days")?,
            noncurrent_expire_days: days("noncurrent_expire_days")?,
            transition_days: glacier_days,
            transitions,
            tag_key,
            tag_value,
        });
    }
    Ok(out)
}


/// Stream a request body to a temp file under DATA_DIR/tmp, hashing MD5 and
/// counting bytes. Never holds the whole body in memory.
pub async fn stream_to_temp<S, E>(
    state: &AppState,
    mut stream: S,
) -> anyhow::Result<(PathBuf, i64, String)>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
    E: std::fmt::Display,
{
    tokio::fs::create_dir_all(state.tmp_dir()).await?;
    let path = state.tmp_dir().join(format!("put-{}.tmp", util::random_hex(16)));
    let mut file = tokio::fs::File::create(&path).await?;
    let mut hasher = Md5::new();
    let mut size: i64 = 0;
    let mut limiter = RateLimiter::new(state.upload_rate_bps().await);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| anyhow::anyhow!("body stream error: {}", e))?;
        hasher.update(&chunk);
        size += chunk.len() as i64;
        file.write_all(&chunk).await?;
        limiter.wait(chunk.len()).await;
    }
    file.flush().await?;
    drop(file);
    Ok((path, size, hex::encode(hasher.finalize())))
}

/// Assemble multipart part files (in order) into one temp file, streaming.
/// ETag follows S3: md5(concat of binary part-md5s) + "-" + part count.
pub async fn assemble_parts(
    state: &AppState,
    part_paths: &[PathBuf],
    part_etags: &[String],
) -> anyhow::Result<(PathBuf, i64, String)> {
    tokio::fs::create_dir_all(state.tmp_dir()).await?;
    let path = state.tmp_dir().join(format!("assemble-{}.tmp", util::random_hex(16)));
    let mut out = tokio::fs::File::create(&path).await?;
    let mut size: i64 = 0;
    for p in part_paths {
        let mut f = tokio::fs::File::open(p).await?;
        size += tokio::io::copy(&mut f, &mut out).await? as i64;
    }
    out.flush().await?;
    drop(out);
    let mut concat: Vec<u8> = Vec::new();
    for e in part_etags {
        let clean = e.trim_matches('"');
        if let Ok(bin) = hex::decode(clean) {
            concat.extend_from_slice(&bin);
        }
    }
    let etag = format!("{}-{}", hex::encode(Md5::digest(&concat)), part_paths.len());
    Ok((path, size, etag))
}

/// Like stream_to_temp, but decodes `aws-chunked` content-encoding
/// (STREAMING-AWS4-HMAC-SHA256-PAYLOAD) used by aws-cli / some SDKs for
/// large uploads: "<hex-size>;chunk-signature=...\r\n<data>\r\n" frames
/// terminated by a 0-size chunk + trailers. Chunk signatures are not
/// re-verified (the outer SigV4 signature already authenticated the request).
pub async fn stream_to_temp_aws_chunked<S, E>(
    state: &AppState,
    mut stream: S,
) -> anyhow::Result<(PathBuf, i64, String)>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
    E: std::fmt::Display,
{
    tokio::fs::create_dir_all(state.tmp_dir()).await?;
    let path = state.tmp_dir().join(format!("put-{}.tmp", util::random_hex(16)));
    let mut file = tokio::fs::File::create(&path).await?;
    let mut hasher = Md5::new();
    let mut size: i64 = 0;
    let mut buf: Vec<u8> = Vec::new();
    let mut eof = false;
    let mut limiter = RateLimiter::new(state.upload_rate_bps().await);

    // Fill buf until `pred` holds or EOF. Returns false on EOF.
    macro_rules! fill_until {
        ($pred:expr) => {{
            let mut ok = $pred(&buf);
            while !ok && !eof {
                match stream.next().await {
                    Some(Ok(chunk)) => buf.extend_from_slice(&chunk),
                    Some(Err(e)) => {
                        return Err(anyhow::anyhow!("body stream error: {}", e));
                    }
                    None => eof = true,
                }
                ok = $pred(&buf);
            }
            ok
        }};
    }

    loop {
        // Chunk-size line.
        if !fill_until!(|b: &Vec<u8>| b.windows(2).any(|w| w == b"\r\n")) {
            break; // EOF without terminator: accept what we have
        }
        let line_end = buf.windows(2).position(|w| w == b"\r\n").unwrap();
        let line = String::from_utf8_lossy(&buf[..line_end]).into_owned();
        buf.drain(..line_end + 2);
        let size_str = line.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(size_str, 16)
            .map_err(|_| anyhow::anyhow!("invalid aws-chunked size line: {}", line))?;
        if chunk_size == 0 {
            break; // trailers (checksums) ignored
        }
        // Chunk data + trailing CRLF.
        fill_until!(|b: &Vec<u8>| b.len() >= chunk_size + 2);
        if buf.len() < chunk_size {
            return Err(anyhow::anyhow!("truncated aws-chunked body"));
        }
        let data: Vec<u8> = buf.drain(..chunk_size).collect();
        hasher.update(&data);
        size += data.len() as i64;
        file.write_all(&data).await?;
        limiter.wait(data.len()).await;
        if buf.len() >= 2 && &buf[..2] == b"\r\n" {
            buf.drain(..2);
        }
    }
    file.flush().await?;
    drop(file);
    Ok((path, size, hex::encode(hasher.finalize())))
}

/// True when the request body uses aws-chunked streaming encoding.
pub fn is_aws_chunked(headers: &axum::http::HeaderMap) -> bool {
    let enc = headers
        .get("content-encoding")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let sha = headers
        .get("x-amz-content-sha256")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    enc.contains("aws-chunked") || sha.starts_with("STREAMING-")
}

// ---------- v3 features: quota/lock hooks, SSE, audit, webhook,
// replication, usage snapshots, zip streaming, CORS helpers ----------

#[derive(Clone, Default)]
pub struct FinalizeOpts {
    pub tags: Option<Value>,
    pub retain_until: Option<DateTime<Utc>>,
    pub legal_hold: Option<bool>,
    pub from_replication: bool,
    pub storage_class: Option<String>,
    pub restore_until: Option<DateTime<Utc>>,
    pub acl: Option<String>,
}

const SSE_MAGIC: &[u8; 8] = b"OSENC001";
const SSE_CHUNK: usize = 1024 * 1024;

impl AppState {
    pub async fn get_setting(&self, key: &str) -> Option<String> {
        sqlx::query_scalar::<_, String>("SELECT value FROM system_settings WHERE key=$1")
            .bind(key)
            .fetch_optional(&self.db)
            .await
            .ok()
            .flatten()
    }

    pub async fn set_setting(&self, key: &str, value: &str) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO system_settings(key,value) VALUES($1,$2) \
             ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
        )
        .bind(key)
        .bind(value)
        .execute(&self.db)
        .await?;
        Ok(())
    }

    pub fn sse_active_version(&self) -> i32 {
        (*self.sse_key_version.read().unwrap()).max(1)
    }

    fn parse_sse_key_hex(v: &str) -> Option<[u8; 32]> {
        let bytes = hex::decode(v.trim()).ok()?;
        if bytes.len() != 32 {
            return None;
        }
        let mut k = [0u8; 32];
        k.copy_from_slice(&bytes);
        Some(k)
    }

    /// Key for one generation: v1 = `sse_key` (fallback `sse_key_old`
    /// when v1 is no longer active and the legacy row was cleared),
    /// v>=2 = `sse_key_v{n}`. Retained after rotation so blobs that have
    /// not been re-encrypted yet stay readable.
    pub async fn sse_key_for_version(&self, version: i32) -> Option<[u8; 32]> {
        if version == self.sse_active_version() {
            if let Some(k) = *self.sse_key.read().unwrap() {
                return Some(k);
            }
        }
        if version <= 1 {
            if let Some(k) = self.get_setting("sse_key").await.as_deref().and_then(Self::parse_sse_key_hex) {
                return Some(k);
            }
            return self.get_setting("sse_key_old").await.as_deref().and_then(Self::parse_sse_key_hex);
        }
        self.get_setting(&format!("sse_key_v{}", version))
            .await
            .as_deref()
            .and_then(Self::parse_sse_key_hex)
    }

    /// Active SSE master key + generation. v1 is generated once and
    /// persisted in system_settings `sse_key`; after POST
    /// /api/admin/sse/rotate the active key is `sse_key_v{n}` and new
    /// writes wrap their per-object DEK with it immediately, while
    /// existing DEKs are unwrapped with the generation recorded on their
    /// `object_keys` row.
    pub async fn ensure_sse_key_versioned(&self) -> anyhow::Result<([u8; 32], i32)> {
        let version = self.sse_active_version();
        {
            let cached = *self.sse_key.read().unwrap();
            if let Some(k) = cached {
                return Ok((k, version));
            }
        }
        if version > 1 {
            if let Some(k) = self.sse_key_for_version(version).await {
                *self.sse_key.write().unwrap() = Some(k);
                return Ok((k, version));
            }
            anyhow::bail!("active SSE key v{} is missing from system_settings", version);
        }
        if let Some(existing) = self.get_setting("sse_key").await {
            if let Some(k) = Self::parse_sse_key_hex(&existing) {
                *self.sse_key.write().unwrap() = Some(k);
                return Ok((k, 1));
            }
        }
        let candidate = util::random_hex(32);
        // Insert-if-absent so concurrent first writes converge on one key.
        let _ = sqlx::query(
            "INSERT INTO system_settings(key,value) VALUES('sse_key',$1) ON CONFLICT(key) DO NOTHING",
        )
        .bind(&candidate)
        .execute(&self.db)
        .await;
        let stored = self
            .get_setting("sse_key")
            .await
            .ok_or_else(|| anyhow::anyhow!("failed to persist SSE key"))?;
        let k = Self::parse_sse_key_hex(&stored)
            .ok_or_else(|| anyhow::anyhow!("stored SSE key has wrong length"))?;
        *self.sse_key.write().unwrap() = Some(k);
        Ok((k, 1))
    }

    pub async fn ensure_sse_key(&self) -> anyhow::Result<[u8; 32]> {
        Ok(self.ensure_sse_key_versioned().await?.0)
    }

    // ---------- envelope encryption: DEK wrap / unwrap ----------

    /// Wrap a per-object data key (DEK) with the SSE master key.
    /// Output layout (hex): nonce(12) || AES-256-GCM(master, DEK)(48).
    pub fn wrap_dek_with(master: &[u8; 32], dek: &[u8; 32]) -> anyhow::Result<String> {
        use aes_gcm::aead::{Aead, KeyInit};
        let nonce: [u8; 12] = rand::random();
        let ct = {
            let cipher = aes_gcm::Aes256Gcm::new(aes_gcm::Key::<aes_gcm::Aes256Gcm>::from_slice(master));
            cipher
                .encrypt(aes_gcm::Nonce::from_slice(&nonce), dek.as_ref())
                .map_err(|_| anyhow::anyhow!("SSE key wrap failed"))?
        };
        let mut out = Vec::with_capacity(12 + ct.len());
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        Ok(hex::encode(out))
    }

    /// Unwrap a DEK stored in `object_keys.wrapped_key` with the master key
    /// generation that wrapped it.
    pub fn unwrap_dek_with(master: &[u8; 32], wrapped_hex: &str) -> anyhow::Result<[u8; 32]> {
        use aes_gcm::aead::{Aead, KeyInit};
        let bytes = hex::decode(wrapped_hex.trim())
            .map_err(|_| anyhow::anyhow!("corrupt wrapped key (bad hex)"))?;
        anyhow::ensure!(bytes.len() == 12 + 32 + 16, "corrupt wrapped key (bad length)");
        let (nonce, ct) = bytes.split_at(12);
        let pt = {
            let cipher = aes_gcm::Aes256Gcm::new(aes_gcm::Key::<aes_gcm::Aes256Gcm>::from_slice(master));
            cipher
                .decrypt(aes_gcm::Nonce::from_slice(nonce), ct)
                .map_err(|_| anyhow::anyhow!("SSE key unwrap failed (wrong master key or corrupt DEK)"))?
        };
        anyhow::ensure!(pt.len() == 32, "corrupt wrapped key (bad DEK length)");
        let mut dek = [0u8; 32];
        dek.copy_from_slice(&pt);
        Ok(dek)
    }

    /// Persist (or update) the wrapped DEK for one blob.
    pub async fn save_object_key(
        &self,
        storage_path: &str,
        wrapped_key: &str,
        wrap_version: i32,
    ) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO object_keys(storage_path,wrapped_key,wrap_version) VALUES($1,$2,$3) \
             ON CONFLICT(storage_path) DO UPDATE SET wrapped_key=EXCLUDED.wrapped_key, \
             wrap_version=EXCLUDED.wrap_version, updated_at=now()",
        )
        .bind(storage_path)
        .bind(wrapped_key)
        .bind(wrap_version)
        .execute(&self.db)
        .await?;
        Ok(())
    }

    /// Content-encryption key for an encrypted blob.
    /// - Envelope blobs: unwrap the DEK from `object_keys` with the master key
    ///   generation recorded there.
    /// - Legacy blobs (written before envelope encryption, no `object_keys`
    ///   row): the content was encrypted directly with the master key of
    ///   `legacy_version`, so that master key *is* the content key.
    pub async fn object_content_key(&self, storage_path: &str, legacy_version: i32) -> Option<[u8; 32]> {
        let row = sqlx::query("SELECT wrapped_key, wrap_version FROM object_keys WHERE storage_path=$1")
            .bind(storage_path)
            .fetch_optional(&self.db)
            .await
            .ok()
            .flatten();
        if let Some(r) = row {
            let wrapped: String = r.get("wrapped_key");
            let ver: i32 = r.try_get("wrap_version").unwrap_or(1);
            let master = self.sse_key_for_version(ver).await?;
            return match Self::unwrap_dek_with(&master, &wrapped) {
                Ok(dek) => Some(dek),
                Err(e) => {
                    log_line(
                        "error",
                        format!("SSE unwrap failed for {} (master v{}): {}", storage_path, ver, e),
                    );
                    None
                }
            };
        }
        self.sse_key_for_version(legacy_version).await
    }

    /// Envelope-encrypt a plaintext temp file: generate a fresh random data
    /// key (DEK), encrypt the file with it, and wrap the DEK with the active
    /// SSE master key. Returns `(encrypted temp path, wrapped DEK, master key
    /// version)`. The wrapped DEK must be stored via `save_object_key` against
    /// the blob's final storage_path.
    pub async fn encrypt_file_with_new_dek(&self, src: &Path) -> anyhow::Result<(PathBuf, String, i32)> {
        let (master, master_ver) = self.ensure_sse_key_versioned().await?;
        let dek: [u8; 32] = rand::random();
        let enc = self.encrypt_file_to_temp_with_key(src, &dek).await?;
        match Self::wrap_dek_with(&master, &dek) {
            Ok(wrapped) => Ok((enc, wrapped, master_ver)),
            Err(e) => {
                let _ = tokio::fs::remove_file(&enc).await;
                Err(e)
            }
        }
    }

    /// Encrypt a plaintext temp file into a new temp file with an explicit
    /// content key:
    /// magic(8) || nonce_prefix(8) || per 1MiB chunk: u32be ct_len || ct.
    /// Chunk nonce = nonce_prefix || u32be counter.
    pub async fn encrypt_file_to_temp_with_key(
        &self,
        src: &Path,
        key: &[u8; 32],
    ) -> anyhow::Result<PathBuf> {
        use aes_gcm::aead::{Aead, KeyInit};
        use tokio::io::AsyncReadExt;
        let key = *key;
        tokio::fs::create_dir_all(self.tmp_dir()).await?;
        let path = self.tmp_dir().join(format!("enc-{}.tmp", util::random_hex(16)));
        let mut input = tokio::fs::File::open(src).await?;
        let mut out = tokio::fs::File::create(&path).await?;
        let nonce_prefix: [u8; 8] = rand::random();
        out.write_all(SSE_MAGIC).await?;
        out.write_all(&nonce_prefix).await?;
        let mut counter: u32 = 0;
        let mut buf = vec![0u8; SSE_CHUNK];
        loop {
            let mut filled = 0usize;
            while filled < SSE_CHUNK {
                let n = input.read(&mut buf[filled..]).await?;
                if n == 0 {
                    break;
                }
                filled += n;
            }
            if filled == 0 {
                break;
            }
            let mut nonce = [0u8; 12];
            nonce[..8].copy_from_slice(&nonce_prefix);
            nonce[8..].copy_from_slice(&counter.to_be_bytes());
            // Cipher created/dropped synchronously so the future stays Send.
            let ct = {
                let cipher = aes_gcm::Aes256Gcm::new(
                    aes_gcm::Key::<aes_gcm::Aes256Gcm>::from_slice(&key),
                );
                cipher
                    .encrypt(aes_gcm::Nonce::from_slice(&nonce), &buf[..filled])
                    .map_err(|_| anyhow::anyhow!("SSE encrypt failed"))?
            };
            out.write_all(&(ct.len() as u32).to_be_bytes()).await?;
            out.write_all(&ct).await?;
            counter += 1;
            if filled < SSE_CHUNK {
                break;
            }
        }
        out.flush().await?;
        Ok(path)
    }

    /// Decrypt an encrypted blob file to a plaintext temp file with an
    /// explicit key (SSE rotation / integrity verification).
    pub async fn decrypt_file_to_temp(
        &self,
        src: &Path,
        key: &[u8; 32],
    ) -> anyhow::Result<PathBuf> {
        use aes_gcm::aead::{Aead, KeyInit};
        use tokio::io::AsyncReadExt;
        tokio::fs::create_dir_all(self.tmp_dir()).await?;
        let path = self.tmp_dir().join(format!("dec-{}.tmp", util::random_hex(16)));
        let mut input = tokio::fs::File::open(src).await?;
        let mut header = [0u8; 16];
        input.read_exact(&mut header).await?;
        anyhow::ensure!(&header[..8] == SSE_MAGIC, "corrupt encrypted blob (bad magic)");
        let nonce_prefix: [u8; 8] = header[8..16].try_into().unwrap();
        let mut out = tokio::fs::File::create(&path).await?;
        let mut counter: u32 = 0;
        loop {
            let mut len_buf = [0u8; 4];
            match input.read_exact(&mut len_buf).await {
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
                Err(e) => return Err(e.into()),
            }
            let ct_len = u32::from_be_bytes(len_buf) as usize;
            anyhow::ensure!(ct_len <= SSE_CHUNK + 16, "corrupt encrypted blob (chunk too large)");
            let mut ct = vec![0u8; ct_len];
            input.read_exact(&mut ct).await?;
            let mut nonce = [0u8; 12];
            nonce[..8].copy_from_slice(&nonce_prefix);
            nonce[8..].copy_from_slice(&counter.to_be_bytes());
            counter += 1;
            let pt = {
                let cipher = aes_gcm::Aes256Gcm::new(
                    aes_gcm::Key::<aes_gcm::Aes256Gcm>::from_slice(key),
                );
                cipher
                    .decrypt(aes_gcm::Nonce::from_slice(&nonce), ct.as_ref())
                    .map_err(|_| anyhow::anyhow!("SSE decrypt failed (wrong key or corrupt blob)"))?
            };
            out.write_all(&pt).await?;
        }
        out.flush().await?;
        Ok(path)
    }

    /// Plaintext byte stream for an object (decrypting when needed),
    /// optionally restricted to an inclusive byte range.
    pub async fn object_body_stream(
        &self,
        meta: &ObjectMeta,
        range: Option<(i64, i64)>,
    ) -> anyhow::Result<std::pin::Pin<Box<dyn Stream<Item = Result<Bytes, std::io::Error>> + Send>>> {
        use tokio::io::{AsyncReadExt, AsyncSeekExt};
        let (start, end) = range.unwrap_or((0, meta.size - 1));
        if meta.size == 0 || end < start {
            return Ok(Box::pin(futures::stream::empty()));
        }
        let mut file = tokio::fs::File::open(self.object_abs_path(&meta.storage_path)).await?;
        if !meta.encrypted {
            file.seek(std::io::SeekFrom::Start(start as u64)).await?;
            let len = (end - start + 1) as u64;
            return Ok(Box::pin(tokio_util::io::ReaderStream::new(file.take(len))));
        }
        // Encrypted: verify header, seek to the chunk containing `start`.
        let mut header = [0u8; 16];
        file.read_exact(&mut header).await?;
        anyhow::ensure!(&header[..8] == SSE_MAGIC, "corrupt encrypted blob (bad magic)");
        let nonce_prefix: [u8; 8] = header[8..16].try_into().unwrap();
        let key = self
            .object_content_key(&meta.storage_path, meta.enc_key_version)
            .await
            .ok_or_else(|| anyhow::anyhow!("SSE key for blob {} is missing", meta.storage_path))?;
        let first_chunk = (start as usize) / SSE_CHUNK;
        // Each full chunk on disk: 4-byte len + chunk + 16-byte tag.
        let chunk_disk = (4 + SSE_CHUNK + 16) as u64;
        file.seek(std::io::SeekFrom::Start(16 + first_chunk as u64 * chunk_disk)).await?;
        struct St {
            file: tokio::fs::File,
            key: [u8; 32],
            nonce_prefix: [u8; 8],
            counter: u32,
            skip: usize,
            remaining: i64,
            done: bool,
        }
        let st = St {
            file,
            key,
            nonce_prefix,
            counter: first_chunk as u32,
            skip: (start as usize) % SSE_CHUNK,
            remaining: end - start + 1,
            done: false,
        };
        let stream = futures::stream::unfold(st, |mut st| async move {
            use aes_gcm::aead::{Aead, KeyInit};
            use tokio::io::AsyncReadExt;
            if st.done || st.remaining <= 0 {
                return None;
            }
            let mut len_buf = [0u8; 4];
            if st.file.read_exact(&mut len_buf).await.is_err() {
                st.done = true;
                return Some((Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "truncated encrypted blob")), st));
            }
            let ct_len = u32::from_be_bytes(len_buf) as usize;
            let mut ct = vec![0u8; ct_len];
            if st.file.read_exact(&mut ct).await.is_err() {
                st.done = true;
                return Some((Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "truncated encrypted blob")), st));
            }
            let cipher = aes_gcm::Aes256Gcm::new(aes_gcm::Key::<aes_gcm::Aes256Gcm>::from_slice(&st.key));
            let mut nonce = [0u8; 12];
            nonce[..8].copy_from_slice(&st.nonce_prefix);
            nonce[8..].copy_from_slice(&st.counter.to_be_bytes());
            st.counter += 1;
            match cipher.decrypt(aes_gcm::Nonce::from_slice(&nonce), ct.as_ref()) {
                Ok(mut pt) => {
                    if st.skip > 0 {
                        let skip = st.skip.min(pt.len());
                        pt.drain(..skip);
                        st.skip = 0;
                    }
                    if (pt.len() as i64) > st.remaining {
                        pt.truncate(st.remaining as usize);
                    }
                    st.remaining -= pt.len() as i64;
                    if pt.is_empty() {
                        return None;
                    }
                    Some((Ok(Bytes::from(pt)), st))
                }
                Err(_) => {
                    st.done = true;
                    Some((Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "SSE decrypt failed")), st))
                }
            }
        });
        Ok(Box::pin(stream))
    }

    /// Copy an object's plaintext to a fresh temp file (decrypt-aware).
    pub async fn copy_object_to_temp(&self, meta: &ObjectMeta) -> anyhow::Result<(PathBuf, i64, String)> {
        tokio::fs::create_dir_all(self.tmp_dir()).await?;
        let path = self.tmp_dir().join(format!("copy-{}.tmp", util::random_hex(16)));
        let mut out = tokio::fs::File::create(&path).await?;
        let mut hasher = Md5::new();
        let mut size: i64 = 0;
        let mut stream = self.object_body_stream(meta, None).await?;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            hasher.update(&chunk);
            size += chunk.len() as i64;
            out.write_all(&chunk).await?;
        }
        out.flush().await?;
        Ok((path, size, hex::encode(hasher.finalize())))
    }

    /// Audit log insert (fire-and-forget; never blocks the operation).
    pub fn audit(&self, action: &str, target: &str, detail: &str) {
        log_line("info", format!("audit {} {} {}", action, target, detail).trim_end().to_string());
        let (actor, ip) = audit_actor_ip();
        let db = self.db.clone();
        let (action, target, detail) = (action.to_string(), target.to_string(), detail.to_string());
        tokio::spawn(async move {
            let _ = sqlx::query(
                "INSERT INTO audit_log(actor,action,target,ip,detail) VALUES($1,$2,$3,$4,$5)",
            )
            .bind(&actor)
            .bind(&action)
            .bind(&target)
            .bind(&ip)
            .bind(&detail)
            .execute(&db)
            .await;
        });
    }

    /// One webhook delivery attempt. Ok = 2xx. When `secret` is set the
    /// exact JSON body is signed with HMAC-SHA256 and sent as
    /// `X-Vaultine-Signature: sha256=<hex>` (+ `X-Vaultine-Timestamp`).
    pub async fn deliver_notification_signed(
        url: &str,
        payload: &Value,
        secret: Option<&str>,
    ) -> Result<(), String> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| format!("webhook client error: {}", e))?;
        let body = serde_json::to_vec(payload).map_err(|e| format!("payload encode: {}", e))?;
        let mut req = client
            .post(url)
            .header("content-type", "application/json")
            .body(body.clone());
        if let Some(secret) = secret.filter(|s| !s.is_empty()) {
            use hmac::Mac;
            use sha2::Sha256;
            let mut mac = hmac::Hmac::<Sha256>::new_from_slice(secret.as_bytes())
                .map_err(|e| format!("webhook signature key: {}", e))?;
            mac.update(&body);
            let sig = hex::encode(mac.finalize().into_bytes());
            let ts = Utc::now().timestamp().to_string();
            req = req
                .header("x-vaultine-signature", format!("sha256={}", sig))
                .header("x-vaultine-timestamp", ts);
        }
        match req.send().await {
            Ok(resp) if resp.status().is_success() => Ok(()),
            Ok(resp) => Err(format!("webhook {} -> HTTP {}", url, resp.status())),
            Err(e) => Err(format!("webhook {} failed: {}", url, e)),
        }
    }

    /// Decrypt a webhook signing secret stored under `secret_encrypted`
    /// inside a notification config object.
    pub fn decrypt_webhook_secret(&self, cfg: &Value) -> Option<String> {
        let enc = cfg
            .get("secret_encrypted")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())?;
        auth::decrypt_secret(&self.master_key, enc)
    }

    /// Publish a notification payload to a Redis channel (for `redis`
    /// notification targets). Returns Err when Redis is not configured.
    pub async fn deliver_notification_redis(&self, channel: &str, payload: &Value) -> Result<(), String> {
        let Some(redis) = &self.redis else {
            return Err("redis notification target requires REDIS_URL".to_string());
        };
        let mut conn = redis.clone();
        let body = serde_json::to_string(payload).map_err(|e| format!("payload encode: {}", e))?;
        let _: i64 = redis::AsyncCommands::publish(&mut conn, channel, body)
            .await
            .map_err(|e| format!("redis publish {} failed: {}", channel, e))?;
        Ok(())
    }

    /// Backoff before retry attempt `attempts` (1-based failure count):
    /// 60s, 120s, 240s, 480s ... capped at 1h. Max 5 attempts total
    /// (initial try counts as attempt 1 when it lands in the queue).
    pub fn notification_backoff_secs(attempts: i32) -> i64 {
        (60i64 << attempts.saturating_sub(1).clamp(0, 6)).min(3600)
    }

    /// Webhook notification for put/delete (async). Config may carry
    /// prefix/suffix key filters. A failed first attempt is queued in
    /// notification_queue and retried with exponential backoff (max 5
    /// attempts) by the background worker in extra.rs.
    pub async fn notify_event(&self, bucket: &str, event: &str, key: &str, size: i64, etag: &str) {
        let Ok(Some(info)) = self.get_bucket(bucket).await else { return };
        let Some(cfg) = info.notification else { return };
        let target_type = cfg
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("webhook")
            .to_ascii_lowercase();
        let url = cfg.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let channel = cfg
            .get("channel")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if (target_type == "webhook" || target_type == "http") && url.is_empty() {
            return;
        }
        if target_type == "redis" && channel.is_empty() {
            return;
        }
        let events: Vec<String> = cfg
            .get("events")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|e| e.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_else(|| vec!["put".to_string(), "delete".to_string()]);
        // Accept control-plane short names ("put"/"delete"), S3 event names
        // ("s3:ObjectCreated:*", "ObjectRemoved:Delete") and wildcards.
        let matches_event = |pattern: &str| -> bool {
            let p = pattern.trim().to_ascii_lowercase();
            if p.is_empty() || p == "*" || p == "s3:*" || p == "all" {
                return true;
            }
            match event {
                "put" => {
                    p == "put"
                        || p == "objectcreated"
                        || p.starts_with("s3:objectcreated")
                        || p.contains("objectcreated")
                }
                "delete" => {
                    p == "delete"
                        || p == "objectremoved"
                        || p.starts_with("s3:objectremoved")
                        || p.contains("objectremoved")
                }
                other => p == other,
            }
        };
        if !events.iter().any(|e| matches_event(e)) {
            return;
        }
        let prefix = cfg.get("prefix").and_then(|v| v.as_str()).unwrap_or("");
        let suffix = cfg.get("suffix").and_then(|v| v.as_str()).unwrap_or("");
        if !key.starts_with(prefix) || !key.ends_with(suffix) {
            return;
        }
        let payload = json!({
            "event": event, "bucket": bucket, "key": key,
            "size": size, "etag": etag, "time": util::iso8601(Utc::now()),
        });
        let state = self.clone();
        let (bucket, event, key) = (bucket.to_string(), event.to_string(), key.to_string());
        if target_type == "log" {
            log_line(
                "info",
                format!(
                    "notification log {} {}/{} size={} etag={}",
                    event, bucket, key, size, etag
                ),
            );
            return;
        }
        if target_type == "redis" {
            tokio::spawn(async move {
                if let Err(e) = state.deliver_notification_redis(&channel, &payload).await {
                    log_line(
                        "warn",
                        format!("notification redis {} {}/{} failed: {}", event, bucket, key, e),
                    );
                }
            });
            return;
        }
        let secret_stored = cfg
            .get("secret_encrypted")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let secret = state.decrypt_webhook_secret(&cfg);
        tokio::spawn(async move {
            if let Err(e) =
                Self::deliver_notification_signed(&url, &payload, secret.as_deref()).await
            {
                log_line("warn", format!("notification {} {}/{} failed, queued for retry: {}", event, bucket, key, e));
                let next = Utc::now() + chrono::Duration::seconds(Self::notification_backoff_secs(1));
                let _ = sqlx::query(
                    "INSERT INTO notification_queue(bucket,key,event,url,payload,attempts,next_retry_at,status,last_error,secret_encrypted) \
                     VALUES($1,$2,$3,$4,$5,1,$6,'pending',$7,$8)",
                )
                .bind(&bucket).bind(&key).bind(&event).bind(&url).bind(&payload)
                .bind(next).bind(&e).bind(&secret_stored)
                .execute(&state.db)
                .await;
            }
        });
    }

    /// Append one S3 server-access-log line as an object under the target
    /// bucket/prefix. Uses from_replication so logging never triggers
    /// notification/replication loops. Failures are logged and swallowed.
    pub async fn write_access_log_object(&self, target_bucket: &str, prefix: &str, line: &str) {
        if target_bucket.is_empty() || !self.bucket_exists(target_bucket).await.unwrap_or(false) {
            return;
        }
        let bytes = line.as_bytes();
        let md5 = hex::encode(Md5::digest(bytes));
        let tmp = self.tmp_dir().join(format!("accesslog-{}.tmp", util::random_hex(12)));
        if let Err(e) = tokio::fs::create_dir_all(self.tmp_dir()).await {
            log_line("warn", format!("access log tmp dir failed: {}", e));
            return;
        }
        if let Err(e) = tokio::fs::write(&tmp, bytes).await {
            log_line("warn", format!("access log write failed: {}", e));
            return;
        }
        let ts = Utc::now().format("%Y%m%d-%H%M%S");
        let key = format!(
            "{}{}-{}.json",
            prefix.trim_start_matches('/'),
            ts,
            util::random_hex(4)
        );
        let opts = FinalizeOpts { from_replication: true, ..Default::default() };
        if let Err(e) = self
            .finalize_object_ex(
                target_bucket,
                &key,
                &tmp,
                bytes.len() as i64,
                &md5,
                "application/x-ndjson",
                &json!({}),
                &opts,
            )
            .await
        {
            let _ = tokio::fs::remove_file(&tmp).await;
            log_line("warn", format!("access log object write failed: {}", e));
        }
    }

    /// Post-write hooks: webhook + replication to the target bucket.
    /// Boxed return breaks the finalize -> replication -> finalize
    /// recursive async type (which otherwise is !Send / infinite).
    pub fn after_put_hooks<'a>(
        &'a self,
        bucket: &'a str,
        meta: &'a ObjectMeta,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
        Box::pin(async move { self.after_put_hooks_inner(bucket, meta).await })
    }

    async fn after_put_hooks_inner(&self, bucket: &str, meta: &ObjectMeta) {
        self.notify_event(bucket, "put", &meta.key, meta.size, &meta.etag).await;
        let Ok(Some(info)) = self.get_bucket(bucket).await else { return };
        let Some(cfg) = info.replication else { return };
        if cfg.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
            return;
        }
        let target = cfg.get("target_bucket").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let prefix = cfg.get("prefix").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if target.is_empty() || target == bucket || !meta.key.starts_with(&prefix) {
            return;
        }
        let state = self.clone();
        let meta = meta.clone();
        let src_bucket = bucket.to_string();
        tokio::spawn(async move {
            let result = async {
                anyhow::ensure!(
                    state.bucket_exists(&target).await?,
                    "replication target bucket {} does not exist",
                    target
                );
                let (tmp, size, md5) = state.copy_object_to_temp(&meta).await?;
                let opts = FinalizeOpts {
                    tags: Some(meta.tags.clone()),
                    from_replication: true,
                    storage_class: Some(meta.storage_class.clone()),
                    restore_until: meta.restore_until,
                    acl: Some(meta.acl.clone()),
                    ..Default::default()
                };
                // Boxed: breaks the finalize -> replication -> finalize
                // recursive async type.
                Box::pin(state.finalize_object_ex(
                    &target, &meta.key, &tmp, size, &md5, &meta.content_type, &meta.metadata, &opts,
                ))
                .await?;
                // Mark the source version replicated (etag guard so a
                // newer overwrite in the meantime is not mislabelled).
                let _ = sqlx::query(
                    "UPDATE objects SET replicated_at=now() WHERE bucket=$1 AND key=$2 AND etag=$3 AND NOT is_delete_marker",
                )
                .bind(&src_bucket).bind(&meta.key).bind(&meta.etag)
                .execute(&state.db).await;
                if let Some(vid) = &meta.version_id {
                    let _ = sqlx::query(
                        "UPDATE object_versions SET replicated_at=now() WHERE bucket=$1 AND key=$2 AND version_id=$3",
                    )
                    .bind(&src_bucket).bind(&meta.key).bind(vid)
                    .execute(&state.db).await;
                }
                state.invalidate_object(&src_bucket, &meta.key).await;
                log_line("info", format!("replicated {}/{} -> {}", src_bucket, meta.key, target));
                Ok::<(), anyhow::Error>(())
            }
            .await;
            if let Err(e) = result {
                log_line("warn", format!("replication {}/{} -> {} failed: {}", src_bucket, meta.key, target, e));
                eprintln!("replication {}/{} -> {} failed: {}", src_bucket, meta.key, target, e);
            }
        });
    }

    pub async fn take_usage_snapshot(&self) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO usage_snapshots(total_bytes,objects,buckets) SELECT \
               coalesce((SELECT sum(size) FROM objects WHERE NOT is_delete_marker),0), \
               (SELECT count(*) FROM objects WHERE NOT is_delete_marker), \
               (SELECT count(*) FROM buckets)",
        )
        .execute(&self.db)
        .await?;
        // Per-bucket breakdown for /api/stats/history?bucket= and lens.
        let _ = sqlx::query(
            "INSERT INTO usage_bucket_snapshots(bucket,total_bytes,objects) \
             SELECT b.name, coalesce(sum(o.size),0)::bigint, count(o.key) \
             FROM buckets b LEFT JOIN objects o ON o.bucket=b.name AND NOT o.is_delete_marker \
             GROUP BY b.name",
        )
        .execute(&self.db)
        .await;
        Ok(())
    }
}

/// Parse an x-amz-tagging header value ("k1=v1&k2=v2") into a JSON object.
pub fn parse_tagging_header(raw: &str) -> Value {
    let mut map = serde_json::Map::new();
    for pair in raw.split('&').filter(|s| !s.is_empty()) {
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        map.insert(util::percent_decode(k, true), json!(util::percent_decode(v, true)));
    }
    Value::Object(map)
}

/// Find the CORS rule matching an Origin (+ optional preflight method).
/// Returns (allow_origin_value, rule) when matched.
pub fn cors_match<'a>(cors: Option<&'a Value>, origin: &str, method: Option<&str>) -> Option<(String, &'a Value)> {
    let rules = cors?.as_array()?;
    for rule in rules {
        let origins: Vec<&str> = rule
            .get("allowed_origins")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|o| o.as_str()).collect())
            .unwrap_or_default();
        let origin_ok = origins.iter().any(|o| *o == "*" || *o == origin);
        if !origin_ok {
            continue;
        }
        if let Some(m) = method {
            let methods: Vec<&str> = rule
                .get("allowed_methods")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|o| o.as_str()).collect())
                .unwrap_or_default();
            if !methods.iter().any(|x| x.eq_ignore_ascii_case(m)) {
                continue;
            }
        }
        let allow = if origins.iter().any(|o| *o == "*") {
            "*".to_string()
        } else {
            origin.to_string()
        };
        return Some((allow, rule));
    }
    None
}

pub fn crc32(data: &[u8], mut crc: u32) -> u32 {
    const TABLE: [u32; 256] = {
        let mut table = [0u32; 256];
        let mut i = 0;
        while i < 256 {
            let mut c = i as u32;
            let mut k = 0;
            while k < 8 {
                c = if c & 1 != 0 { 0xEDB88320 ^ (c >> 1) } else { c >> 1 };
                k += 1;
            }
            table[i] = c;
            i += 1;
        }
        table
    };
    crc = !crc;
    for &b in data {
        crc = TABLE[((crc ^ b as u32) & 0xff) as usize] ^ (crc >> 8);
    }
    !crc
}


// ---------- v4: rate limiting, ZIP64, S3 Select, disk usage ----------

impl AppState {
    pub async fn setting_f64(&self, key: &str, default: f64) -> f64 {
        self.get_setting(key).await
            .and_then(|v| v.trim().parse::<f64>().ok())
            .unwrap_or(default)
    }
    pub async fn setting_i64(&self, key: &str, default: i64) -> i64 {
        self.get_setting(key).await
            .and_then(|v| v.trim().parse::<i64>().ok())
            .unwrap_or(default)
    }
    /// Upload cap in bytes/sec (setting upload_rate_mbps, MiB/s; 0 = off).
    pub async fn upload_rate_bps(&self) -> f64 {
        let mbps = self.setting_f64("upload_rate_mbps", 0.0).await;
        if mbps > 0.0 { mbps * 1024.0 * 1024.0 } else { 0.0 }
    }
    pub async fn download_rate_bps(&self) -> f64 {
        let mbps = self.setting_f64("download_rate_mbps", 0.0).await;
        if mbps > 0.0 { mbps * 1024.0 * 1024.0 } else { 0.0 }
    }
}

/// Per-connection token-bucket style limiter: bytes are accounted against
/// elapsed time since the first byte; the caller sleeps when ahead.
pub struct RateLimiter {
    rate_bps: f64,
    start: Option<std::time::Instant>,
    bytes: u64,
}

impl RateLimiter {
    pub fn new(rate_bps: f64) -> Self {
        RateLimiter { rate_bps, start: None, bytes: 0 }
    }
    pub async fn wait(&mut self, n: usize) {
        if self.rate_bps <= 0.0 || n == 0 {
            return;
        }
        let start = *self.start.get_or_insert_with(std::time::Instant::now);
        self.bytes += n as u64;
        let target = Duration::from_secs_f64(self.bytes as f64 / self.rate_bps);
        let elapsed = start.elapsed();
        if target > elapsed {
            tokio::time::sleep(target - elapsed).await;
        }
    }
}

pub type ByteStream =
    std::pin::Pin<Box<dyn Stream<Item = Result<Bytes, std::io::Error>> + Send>>;

/// Wrap a download stream with the configured per-connection rate cap,
/// splitting large chunks so pacing stays smooth.
pub async fn throttled_download_stream(state: &AppState, stream: ByteStream) -> ByteStream {
    let rate = state.download_rate_bps().await;
    if rate <= 0.0 {
        return stream;
    }
    struct St {
        stream: ByteStream,
        queue: std::collections::VecDeque<Bytes>,
        limiter: RateLimiter,
        done: bool,
    }
    let st = St { stream, queue: Default::default(), limiter: RateLimiter::new(rate), done: false };
    Box::pin(futures::stream::unfold(st, |mut st| async move {
        loop {
            if let Some(piece) = st.queue.pop_front() {
                st.limiter.wait(piece.len()).await;
                return Some((Ok(piece), st));
            }
            if st.done {
                return None;
            }
            match st.stream.next().await {
                Some(Ok(bytes)) => {
                    let mut offset = 0;
                    while offset < bytes.len() {
                        let end = (offset + 64 * 1024).min(bytes.len());
                        st.queue.push_back(bytes.slice(offset..end));
                        offset = end;
                    }
                    if bytes.is_empty() {
                        continue;
                    }
                }
                Some(Err(e)) => {
                    st.done = true;
                    return Some((Err(e), st));
                }
                None => {
                    return None;
                }
            }
        }
    }))
}

/// (total_bytes, avail_bytes, free_bytes) of the volume holding `path`.
#[cfg(unix)]
fn volume_space(path: &Path) -> Option<(u64, u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) } != 0 {
        return None;
    }
    let block = stat.f_frsize as u64;
    Some((
        stat.f_blocks as u64 * block,
        stat.f_bavail as u64 * block,
        stat.f_bfree as u64 * block,
    ))
}

/// (total_bytes, avail_bytes, free_bytes) of the volume holding `path`.
#[cfg(windows)]
fn volume_space(path: &Path) -> Option<(u64, u64, u64)> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            lpDirectoryName: *const u16,
            lpFreeBytesAvailableToCaller: *mut u64,
            lpTotalNumberOfBytes: *mut u64,
            lpTotalNumberOfFreeBytes: *mut u64,
        ) -> i32;
    }

    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    wide.push(0);
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
    if ok == 0 {
        None
    } else {
        Some((total, avail, free))
    }
}

/// (total_bytes, free_bytes) of the volume holding `path`;
/// free is the space available to unprivileged users.
pub fn disk_total_free(path: &Path) -> Option<(u64, u64)> {
    let (total, avail, _) = volume_space(path)?;
    Some((total, avail))
}

/// Filesystem usage of the volume holding `path`.
/// Returns (used_percent, used_bytes, total_bytes).
pub fn disk_usage(path: &Path) -> Option<(f64, u64, u64)> {
    let (total, avail, free) = volume_space(path)?;
    if total == 0 {
        return None;
    }
    let used = total.saturating_sub(free);
    // Percent like df: used / (used + available).
    let denom = used + avail;
    let pct = if denom > 0 { used as f64 * 100.0 / denom as f64 } else { 0.0 };
    Some((pct, used, total))
}

// ---------- ZIP (store method, data descriptors, ZIP64 when needed) ----------

pub enum ZipEntryData {
    Object(ObjectMeta),
    Bytes(Vec<u8>),
}

impl ZipEntryData {
    fn size(&self) -> u64 {
        match self {
            ZipEntryData::Object(m) => m.size.max(0) as u64,
            ZipEntryData::Bytes(b) => b.len() as u64,
        }
    }
}

const ZIP64_LIMIT: u64 = 0xFFFF_FFF0;

async fn write_zip<W: tokio::io::AsyncWrite + Unpin>(
    state: &AppState,
    entries: &[(String, ZipEntryData)],
    writer: &mut W,
) -> std::io::Result<()> {
    let mut central: Vec<u8> = Vec::new();
    let mut offset: u64 = 0;
    for (name, data) in entries {
        let name = name.replace('\\', "/");
        let name = name.trim_start_matches('/').replace("../", "");
        let name_bytes = name.as_bytes();
        let local_offset = offset;
        let size = data.size();
        let zip64 = size >= ZIP64_LIMIT || local_offset >= ZIP64_LIMIT;
        let version: u16 = if zip64 { 45 } else { 20 };
        let mut header = Vec::with_capacity(30 + name_bytes.len() + 20);
        header.extend_from_slice(&0x04034b50u32.to_le_bytes());
        header.extend_from_slice(&version.to_le_bytes());
        header.extend_from_slice(&0x0808u16.to_le_bytes()); // UTF-8 + data descriptor
        header.extend_from_slice(&0u16.to_le_bytes()); // store
        header.extend_from_slice(&0u16.to_le_bytes()); // time
        header.extend_from_slice(&0x21u16.to_le_bytes()); // date 1980-01-01
        header.extend_from_slice(&0u32.to_le_bytes()); // crc (descriptor)
        if zip64 {
            header.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
            header.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
        } else {
            header.extend_from_slice(&0u32.to_le_bytes());
            header.extend_from_slice(&0u32.to_le_bytes());
        }
        header.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        if zip64 {
            // ZIP64 extra: uncompressed size, compressed size.
            header.extend_from_slice(&20u16.to_le_bytes());
            header.extend_from_slice(&0x0001u16.to_le_bytes());
            header.extend_from_slice(&16u16.to_le_bytes());
            header.extend_from_slice(&size.to_le_bytes());
            header.extend_from_slice(&size.to_le_bytes());
        } else {
            header.extend_from_slice(&0u16.to_le_bytes());
        }
        header.extend_from_slice(name_bytes);
        writer.write_all(&header).await?;
        offset += header.len() as u64;

        let mut crc: u32 = 0;
        let mut written: u64 = 0;
        match data {
            ZipEntryData::Bytes(bytes) => {
                crc = crc32(bytes, crc);
                written = bytes.len() as u64;
                writer.write_all(bytes).await?;
            }
            ZipEntryData::Object(meta) => match state.object_body_stream(meta, None).await {
                Ok(mut stream) => {
                    while let Some(chunk) = stream.next().await {
                        match chunk {
                            Ok(bytes) => {
                                crc = crc32(&bytes, crc);
                                written += bytes.len() as u64;
                                writer.write_all(&bytes).await?;
                            }
                            Err(_) => break,
                        }
                    }
                }
                Err(e) => eprintln!("zip: cannot read {}/{}: {}", meta.bucket, meta.key, e),
            },
        }
        offset += written;

        let mut desc = Vec::with_capacity(24);
        desc.extend_from_slice(&0x08074b50u32.to_le_bytes());
        desc.extend_from_slice(&crc.to_le_bytes());
        if zip64 || written >= ZIP64_LIMIT {
            desc.extend_from_slice(&written.to_le_bytes());
            desc.extend_from_slice(&written.to_le_bytes());
        } else {
            desc.extend_from_slice(&(written as u32).to_le_bytes());
            desc.extend_from_slice(&(written as u32).to_le_bytes());
        }
        writer.write_all(&desc).await?;
        offset += desc.len() as u64;

        // Central directory entry; ZIP64 extra carries, in order, the
        // fields saturated to 0xFFFFFFFF (uncompressed, compressed, offset).
        let need_size64 = written >= ZIP64_LIMIT;
        let need_offset64 = local_offset >= ZIP64_LIMIT;
        let cen_zip64 = need_size64 || need_offset64;
        let mut extra: Vec<u8> = Vec::new();
        if cen_zip64 {
            let mut body: Vec<u8> = Vec::new();
            if need_size64 {
                body.extend_from_slice(&written.to_le_bytes());
                body.extend_from_slice(&written.to_le_bytes());
            }
            if need_offset64 {
                body.extend_from_slice(&local_offset.to_le_bytes());
            }
            extra.extend_from_slice(&0x0001u16.to_le_bytes());
            extra.extend_from_slice(&(body.len() as u16).to_le_bytes());
            extra.extend_from_slice(&body);
        }
        let mut cen = Vec::with_capacity(46 + name_bytes.len() + extra.len());
        cen.extend_from_slice(&0x02014b50u32.to_le_bytes());
        cen.extend_from_slice(&(if cen_zip64 { 45u16 } else { 20u16 }).to_le_bytes());
        cen.extend_from_slice(&(if cen_zip64 { 45u16 } else { 20u16 }).to_le_bytes());
        cen.extend_from_slice(&0x0808u16.to_le_bytes());
        cen.extend_from_slice(&0u16.to_le_bytes());
        cen.extend_from_slice(&0u16.to_le_bytes());
        cen.extend_from_slice(&0x21u16.to_le_bytes());
        cen.extend_from_slice(&crc.to_le_bytes());
        if need_size64 {
            cen.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
            cen.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
        } else {
            cen.extend_from_slice(&(written as u32).to_le_bytes());
            cen.extend_from_slice(&(written as u32).to_le_bytes());
        }
        cen.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        cen.extend_from_slice(&(extra.len() as u16).to_le_bytes());
        cen.extend_from_slice(&0u16.to_le_bytes()); // comment
        cen.extend_from_slice(&0u16.to_le_bytes()); // disk
        cen.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        cen.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        if need_offset64 {
            cen.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
        } else {
            cen.extend_from_slice(&(local_offset as u32).to_le_bytes());
        }
        cen.extend_from_slice(name_bytes);
        cen.extend_from_slice(&extra);
        central.extend_from_slice(&cen);
    }
    let central_offset = offset;
    writer.write_all(&central).await?;
    let count = entries.len() as u64;
    let central_size = central.len() as u64;
    let need_zip64_eocd =
        count >= 0xFFFF || central_size >= ZIP64_LIMIT || central_offset >= ZIP64_LIMIT;
    if need_zip64_eocd {
        let zip64_eocd_offset = central_offset + central_size;
        let mut z = Vec::with_capacity(56);
        z.extend_from_slice(&0x06064b50u32.to_le_bytes());
        z.extend_from_slice(&44u64.to_le_bytes()); // size of record after this field
        z.extend_from_slice(&45u16.to_le_bytes()); // version made by
        z.extend_from_slice(&45u16.to_le_bytes()); // version needed
        z.extend_from_slice(&0u32.to_le_bytes()); // disk
        z.extend_from_slice(&0u32.to_le_bytes()); // central disk
        z.extend_from_slice(&count.to_le_bytes());
        z.extend_from_slice(&count.to_le_bytes());
        z.extend_from_slice(&central_size.to_le_bytes());
        z.extend_from_slice(&central_offset.to_le_bytes());
        writer.write_all(&z).await?;
        let mut loc = Vec::with_capacity(20);
        loc.extend_from_slice(&0x07064b50u32.to_le_bytes());
        loc.extend_from_slice(&0u32.to_le_bytes());
        loc.extend_from_slice(&zip64_eocd_offset.to_le_bytes());
        loc.extend_from_slice(&1u32.to_le_bytes()); // total disks
        writer.write_all(&loc).await?;
    }
    let mut end = Vec::with_capacity(22);
    end.extend_from_slice(&0x06054b50u32.to_le_bytes());
    end.extend_from_slice(&0u16.to_le_bytes());
    end.extend_from_slice(&0u16.to_le_bytes());
    let sat16 = |v: u64| if v >= 0xFFFF { 0xFFFFu16 } else { v as u16 };
    let sat32 = |v: u64| if v >= ZIP64_LIMIT { 0xFFFF_FFFFu32 } else { v as u32 };
    end.extend_from_slice(&sat16(count).to_le_bytes());
    end.extend_from_slice(&sat16(count).to_le_bytes());
    end.extend_from_slice(&sat32(central_size).to_le_bytes());
    end.extend_from_slice(&sat32(central_offset).to_le_bytes());
    end.extend_from_slice(&0u16.to_le_bytes());
    writer.write_all(&end).await?;
    writer.flush().await?;
    Ok(())
}

/// Stream a zip archive of object entries through a duplex pipe.
pub fn zip_stream(
    state: AppState,
    entries: Vec<(String, ObjectMeta)>,
) -> ByteStream {
    let entries: Vec<(String, ZipEntryData)> =
        entries.into_iter().map(|(n, m)| (n, ZipEntryData::Object(m))).collect();
    zip_stream_mixed(state, entries)
}

pub fn zip_stream_mixed(state: AppState, entries: Vec<(String, ZipEntryData)>) -> ByteStream {
    let (mut writer, reader) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        let _ = write_zip(&state, &entries, &mut writer).await;
        let _ = writer.shutdown().await;
    });
    Box::pin(tokio_util::io::ReaderStream::new(reader))
}

/// Write a zip archive to a temp file; returns (path, size, md5 hex).
pub async fn zip_to_temp(
    state: &AppState,
    entries: Vec<(String, ZipEntryData)>,
) -> anyhow::Result<(PathBuf, i64, String)> {
    tokio::fs::create_dir_all(state.tmp_dir()).await?;
    let path = state.tmp_dir().join(format!("zip-{}.tmp", util::random_hex(16)));
    {
        let mut file = tokio::fs::File::create(&path).await?;
        write_zip(state, &entries, &mut file).await?;
    }
    // Hash the finished file for the object ETag.
    use tokio::io::AsyncReadExt;
    let mut file = tokio::fs::File::open(&path).await?;
    let mut hasher = Md5::new();
    let mut size: i64 = 0;
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as i64;
    }
    Ok((path, size, hex::encode(hasher.finalize())))
}

// ---------- S3 Select (SQL over CSV / TSV / JSON / NDJSON, gzip) ----------

pub struct SelectResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub truncated: bool,
}

/// Input options for S3 Select: delimiter override, header mode and format
/// hint ("auto" | "csv" | "tsv" | "json" | "ndjson").
#[derive(Clone, Debug, Default)]
pub struct SelectOptions {
    pub delimiter: Option<char>,
    pub header: Option<bool>,
    pub format: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
enum SqlTok {
    Ident(String),
    Str(String),
    Num(f64),
    Star,
    Comma,
    LParen,
    RParen,
    Op(String),
}

fn sql_tokenize(sql: &str) -> Result<Vec<SqlTok>, String> {
    let chars: Vec<char> = sql.chars().collect();
    let mut i = 0;
    let mut out = Vec::new();
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() || c == ';' {
            i += 1;
        } else if c == '*' {
            out.push(SqlTok::Star);
            i += 1;
        } else if c == ',' {
            out.push(SqlTok::Comma);
            i += 1;
        } else if c == '(' {
            out.push(SqlTok::LParen);
            i += 1;
        } else if c == ')' {
            out.push(SqlTok::RParen);
            i += 1;
        } else if c == '\'' {
            let mut s = String::new();
            i += 1;
            loop {
                if i >= chars.len() {
                    return Err("unterminated string literal".to_string());
                }
                if chars[i] == '\'' {
                    if i + 1 < chars.len() && chars[i + 1] == '\'' {
                        s.push('\'');
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    s.push(chars[i]);
                    i += 1;
                }
            }
            out.push(SqlTok::Str(s));
        } else if c == '"' || c == '`' {
            let quote = c;
            let mut s = String::new();
            i += 1;
            while i < chars.len() && chars[i] != quote {
                s.push(chars[i]);
                i += 1;
            }
            if i >= chars.len() {
                return Err("unterminated quoted identifier".to_string());
            }
            i += 1;
            out.push(SqlTok::Ident(s));
        } else if c == '=' {
            out.push(SqlTok::Op("=".to_string()));
            i += 1;
        } else if c == '!' && i + 1 < chars.len() && chars[i + 1] == '=' {
            out.push(SqlTok::Op("!=".to_string()));
            i += 2;
        } else if c == '<' && i + 1 < chars.len() && chars[i + 1] == '>' {
            out.push(SqlTok::Op("!=".to_string()));
            i += 2;
        } else if (c == '>' || c == '<') && i + 1 < chars.len() && chars[i + 1] == '=' {
            out.push(SqlTok::Op(format!("{}=", c)));
            i += 2;
        } else if c == '>' || c == '<' {
            out.push(SqlTok::Op(c.to_string()));
            i += 1;
        } else if c.is_ascii_digit()
            || (c == '-' && i + 1 < chars.len() && chars[i + 1].is_ascii_digit())
            || (c == '.' && i + 1 < chars.len() && chars[i + 1].is_ascii_digit())
        {
            let start = i;
            if chars[i] == '-' {
                i += 1;
            }
            while i < chars.len()
                && (chars[i].is_ascii_digit()
                    || chars[i] == '.'
                    || chars[i] == 'e'
                    || chars[i] == 'E'
                    || ((chars[i] == '-' || chars[i] == '+')
                        && i > start
                        && (chars[i - 1] == 'e' || chars[i - 1] == 'E')))
            {
                i += 1;
            }
            let raw: String = chars[start..i].iter().collect();
            let n: f64 = raw.parse().map_err(|_| format!("invalid number {}", raw))?;
            out.push(SqlTok::Num(n));
        } else if c.is_alphanumeric() || c == '_' || c == '$' {
            let start = i;
            while i < chars.len()
                && (chars[i].is_alphanumeric() || matches!(chars[i], '_' | '.' | '$' | '-'))
            {
                i += 1;
            }
            out.push(SqlTok::Ident(chars[start..i].iter().collect()));
        } else {
            return Err(format!("unexpected character '{}' in SQL", c));
        }
    }
    Ok(out)
}

#[derive(Clone, Debug)]
enum Expr {
    Star,
    Column(String),
    Literal(Value),
    Func(String, Vec<Expr>),
}

#[derive(Clone, Debug)]
struct SelectItem {
    expr: Expr,
    alias: Option<String>,
}

#[derive(Clone, Debug)]
struct OrderItem {
    expr: Expr,
    desc: bool,
}

#[derive(Clone, Debug)]
enum Cond {
    Or(Box<Cond>, Box<Cond>),
    And(Box<Cond>, Box<Cond>),
    Not(Box<Cond>),
    Compare { left: Expr, op: String, right: Expr },
    Between { expr: Expr, low: Expr, high: Expr, negated: bool },
    In { expr: Expr, list: Vec<Expr>, negated: bool },
    IsNull { expr: Expr, negated: bool },
}

fn is_agg_func(name: &str) -> bool {
    matches!(
        name.to_ascii_uppercase().as_str(),
        "COUNT" | "SUM" | "AVG" | "MIN" | "MAX"
    )
}

fn expr_has_aggregate(e: &Expr) -> bool {
    match e {
        Expr::Func(name, args) => {
            is_agg_func(name) || args.iter().any(expr_has_aggregate)
        }
        _ => false,
    }
}

fn strip_table_qualifier(name: &str) -> String {
    name.rsplit('.').next().unwrap_or(name).to_string()
}

struct SqlParser {
    toks: Vec<SqlTok>,
    pos: usize,
}

impl SqlParser {
    fn new(sql: &str) -> Result<Self, String> {
        Ok(SqlParser {
            toks: sql_tokenize(sql)?,
            pos: 0,
        })
    }
    fn peek(&self) -> Option<SqlTok> {
        self.toks.get(self.pos).cloned()
    }
    fn peek_at(&self, n: usize) -> Option<SqlTok> {
        self.toks.get(self.pos + n).cloned()
    }
    fn peek_kw(&self, kw: &str) -> bool {
        matches!(self.peek(), Some(SqlTok::Ident(s)) if s.eq_ignore_ascii_case(kw))
    }
    fn eat_kw(&mut self, kw: &str) -> bool {
        if self.peek_kw(kw) {
            self.pos += 1;
            true
        } else {
            false
        }
    }
    fn expect_kw(&mut self, kw: &str) -> Result<(), String> {
        if self.eat_kw(kw) {
            Ok(())
        } else {
            Err(format!("expected {} in SQL", kw))
        }
    }
    fn expect_ident(&mut self, what: &str) -> Result<String, String> {
        match self.peek() {
            Some(SqlTok::Ident(s)) => {
                self.pos += 1;
                Ok(s)
            }
            _ => Err(format!("expected {} in SQL", what)),
        }
    }
    fn parse_number(&mut self, what: &str) -> Result<f64, String> {
        match self.peek() {
            Some(SqlTok::Num(n)) => {
                self.pos += 1;
                Ok(n)
            }
            _ => Err(format!("expected {} in SQL", what)),
        }
    }
    fn is_clause_kw(s: &str) -> bool {
        matches!(
            s.to_ascii_uppercase().as_str(),
            "FROM"
                | "WHERE"
                | "GROUP"
                | "ORDER"
                | "LIMIT"
                | "OFFSET"
                | "AND"
                | "OR"
                | "HAVING"
                | "ASC"
                | "DESC"
        )
    }
    fn parse_alias(&mut self) -> Result<Option<String>, String> {
        if self.eat_kw("AS") {
            let alias = self.expect_ident("alias")?;
            return Ok(Some(alias));
        }
        if let Some(SqlTok::Ident(s)) = self.peek() {
            if !Self::is_clause_kw(&s) {
                self.pos += 1;
                return Ok(Some(s));
            }
        }
        Ok(None)
    }
    fn parse_expr(&mut self) -> Result<Expr, String> {
        match self.peek() {
            Some(SqlTok::Star) => {
                self.pos += 1;
                Ok(Expr::Star)
            }
            Some(SqlTok::Str(s)) => {
                self.pos += 1;
                Ok(Expr::Literal(json!(s)))
            }
            Some(SqlTok::Num(n)) => {
                self.pos += 1;
                Ok(Expr::Literal(json!(n)))
            }
            Some(SqlTok::LParen) => {
                self.pos += 1;
                let e = self.parse_expr()?;
                match self.peek() {
                    Some(SqlTok::RParen) => {
                        self.pos += 1;
                        Ok(e)
                    }
                    _ => Err("expected ')' in SQL".to_string()),
                }
            }
            Some(SqlTok::Ident(name)) => {
                self.pos += 1;
                if name.eq_ignore_ascii_case("true") {
                    return Ok(Expr::Literal(json!(true)));
                }
                if name.eq_ignore_ascii_case("false") {
                    return Ok(Expr::Literal(json!(false)));
                }
                if name.eq_ignore_ascii_case("null") {
                    return Ok(Expr::Literal(Value::Null));
                }
                if self.peek() == Some(SqlTok::LParen) {
                    self.pos += 1;
                    let mut args = Vec::new();
                    if self.peek() != Some(SqlTok::RParen) {
                        loop {
                            args.push(self.parse_expr()?);
                            match self.peek() {
                                Some(SqlTok::Comma) => {
                                    self.pos += 1;
                                }
                                Some(SqlTok::RParen) => break,
                                _ => return Err("expected ',' or ')' in function call".to_string()),
                            }
                        }
                    }
                    match self.peek() {
                        Some(SqlTok::RParen) => {
                            self.pos += 1;
                        }
                        _ => return Err("expected ')' after function arguments".to_string()),
                    }
                    let upper = name.to_ascii_uppercase();
                    if is_agg_func(&upper) && args.len() > 1 {
                        return Err(format!("{} takes one argument", upper));
                    }
                    return Ok(Expr::Func(upper, args));
                }
                Ok(Expr::Column(strip_table_qualifier(&name)))
            }
            _ => Err("expected column or literal in SQL".to_string()),
        }
    }
    fn parse_cond(&mut self) -> Result<Cond, String> {
        self.parse_or()
    }
    fn parse_or(&mut self) -> Result<Cond, String> {
        let mut left = self.parse_and()?;
        while self.eat_kw("OR") {
            let right = self.parse_and()?;
            left = Cond::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }
    fn parse_and(&mut self) -> Result<Cond, String> {
        let mut left = self.parse_not()?;
        while self.eat_kw("AND") {
            let right = self.parse_not()?;
            left = Cond::And(Box::new(left), Box::new(right));
        }
        Ok(left)
    }
    fn parse_not(&mut self) -> Result<Cond, String> {
        if self.eat_kw("NOT") {
            let inner = self.parse_not()?;
            return Ok(Cond::Not(Box::new(inner)));
        }
        if self.peek() == Some(SqlTok::LParen) {
            let save = self.pos;
            self.pos += 1;
            if let Ok(c) = self.parse_or() {
                if self.peek() == Some(SqlTok::RParen) {
                    self.pos += 1;
                    return Ok(c);
                }
            }
            self.pos = save;
        }
        self.parse_predicate()
    }
    fn parse_predicate(&mut self) -> Result<Cond, String> {
        let left = self.parse_expr()?;
        if self.eat_kw("IS") {
            let negated = self.eat_kw("NOT");
            self.expect_kw("NULL")?;
            return Ok(Cond::IsNull { expr: left, negated });
        }
        let mut negated = false;
        if self.peek_kw("NOT") {
            if let Some(SqlTok::Ident(next)) = self.peek_at(1) {
                if matches!(
                    next.to_ascii_uppercase().as_str(),
                    "IN" | "BETWEEN" | "LIKE" | "ILIKE"
                ) {
                    self.pos += 1;
                    negated = true;
                }
            }
        }
        if self.eat_kw("IN") {
            if self.peek() != Some(SqlTok::LParen) {
                return Err("expected '(' after IN".to_string());
            }
            self.pos += 1;
            let mut list = Vec::new();
            if self.peek() != Some(SqlTok::RParen) {
                loop {
                    list.push(self.parse_expr()?);
                    match self.peek() {
                        Some(SqlTok::Comma) => {
                            self.pos += 1;
                        }
                        Some(SqlTok::RParen) => break,
                        _ => return Err("expected ',' or ')' in IN list".to_string()),
                    }
                }
            }
            match self.peek() {
                Some(SqlTok::RParen) => {
                    self.pos += 1;
                }
                _ => return Err("expected ')' after IN list".to_string()),
            }
            return Ok(Cond::In { expr: left, list, negated });
        }
        if self.eat_kw("BETWEEN") {
            let low = self.parse_expr()?;
            self.expect_kw("AND")?;
            let high = self.parse_expr()?;
            return Ok(Cond::Between { expr: left, low, high, negated });
        }
        if self.eat_kw("LIKE") {
            let right = self.parse_expr()?;
            let c = Cond::Compare { left, op: "LIKE".to_string(), right };
            return Ok(if negated { Cond::Not(Box::new(c)) } else { c });
        }
        if self.eat_kw("ILIKE") {
            let right = self.parse_expr()?;
            let c = Cond::Compare { left, op: "ILIKE".to_string(), right };
            return Ok(if negated { Cond::Not(Box::new(c)) } else { c });
        }
        let op = match self.peek() {
            Some(SqlTok::Op(o)) => {
                self.pos += 1;
                o
            }
            Some(SqlTok::Ident(s)) if s.eq_ignore_ascii_case("LIKE") => {
                self.pos += 1;
                "LIKE".to_string()
            }
            _ => return Err("expected operator (= != > < >= <= LIKE IN BETWEEN IS) in WHERE".to_string()),
        };
        let right = self.parse_expr()?;
        Ok(Cond::Compare { left, op, right })
    }
}

fn parse_csv_delim(text: &str, delim: char) -> Vec<Vec<String>> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut chars = text.chars().peekable();
    let mut in_quotes = false;
    let mut field_started = false;
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else if c == '"' && !field_started {
            in_quotes = true;
            field_started = true;
        } else if c == delim {
            row.push(std::mem::take(&mut field));
            field_started = false;
        } else if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut field));
            field_started = false;
            rows.push(std::mem::take(&mut row));
        } else if c == '\n' {
            row.push(std::mem::take(&mut field));
            field_started = false;
            rows.push(std::mem::take(&mut row));
        } else {
            field.push(c);
            field_started = true;
        }
    }
    if field_started || !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows.into_iter()
        .filter(|r| !(r.len() == 1 && r[0].is_empty()))
        .collect()
}

fn like_match(pattern: &str, text: &str, case_insensitive: bool) -> bool {
    let pattern = if case_insensitive { pattern.to_lowercase() } else { pattern.to_string() };
    let text = if case_insensitive { text.to_lowercase() } else { text.to_string() };
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let mut dp = vec![vec![false; t.len() + 1]; p.len() + 1];
    dp[0][0] = true;
    for i in 1..=p.len() {
        if p[i - 1] == '%' {
            dp[i][0] = dp[i - 1][0];
        }
    }
    for i in 1..=p.len() {
        for j in 1..=t.len() {
            dp[i][j] = match p[i - 1] {
                '%' => dp[i - 1][j] || dp[i][j - 1],
                '_' => dp[i - 1][j - 1],
                c => c == t[j - 1] && dp[i - 1][j - 1],
            };
        }
    }
    dp[p.len()][t.len()]
}

fn value_as_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

fn value_as_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn sql_cmp(a: &Value, b: &Value) -> std::cmp::Ordering {
    match (value_as_f64(a), value_as_f64(b)) {
        (Some(x), Some(y)) => x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal),
        _ => value_as_string(a).cmp(&value_as_string(b)),
    }
}

fn compare_op(left: &Value, right: &Value, op: &str) -> bool {
    if op == "LIKE" || op == "ILIKE" {
        return like_match(&value_as_string(right), &value_as_string(left), op == "ILIKE");
    }
    if left.is_null() || right.is_null() {
        return false;
    }
    let ord = sql_cmp(left, right);
    use std::cmp::Ordering::*;
    match op {
        "=" => ord == Equal,
        "!=" | "<>" => ord != Equal,
        ">" => ord == Greater,
        "<" => ord == Less,
        ">=" => ord != Less,
        "<=" => ord != Greater,
        _ => false,
    }
}

fn col_index(columns: &[String], name: &str) -> Result<usize, String> {
    if let Some(i) = columns.iter().position(|c| c == name) {
        return Ok(i);
    }
    if let Some(i) = columns.iter().position(|c| c.eq_ignore_ascii_case(name)) {
        return Ok(i);
    }
    // Delimited files without headers: accept both `_N` and `column_N`.
    let stripped = name
        .strip_prefix("column_")
        .or_else(|| name.strip_prefix("_"));
    if let Some(rest) = stripped {
        if let Ok(n) = rest.parse::<usize>() {
            if n >= 1 && n <= columns.len() {
                return Ok(n - 1);
            }
        }
    }
    Err(format!("unknown column: {}", name))
}

fn eval_agg(name: &str, args: &[Expr], columns: &[String], group: &[&Vec<Value>]) -> Result<Value, String> {
    let upper = name.to_ascii_uppercase();
    let is_star = matches!(args.first(), Some(Expr::Star));
    if upper == "COUNT" && (args.is_empty() || is_star) {
        return Ok(json!(group.len() as i64));
    }
    let Some(arg) = args.first() else {
        return Err(format!("{} requires an argument", upper));
    };
    if upper == "COUNT" {
        let mut n = 0i64;
        for row in group {
            let v = eval_expr(arg, columns, row, None)?;
            if !v.is_null() {
                n += 1;
            }
        }
        return Ok(json!(n));
    }
    let mut nums: Vec<f64> = Vec::new();
    let mut vals: Vec<Value> = Vec::new();
    for row in group {
        let v = eval_expr(arg, columns, row, None)?;
        if v.is_null() {
            continue;
        }
        if matches!(upper.as_str(), "SUM" | "AVG") {
            if let Some(n) = value_as_f64(&v) {
                nums.push(n);
            }
        } else {
            vals.push(v);
        }
    }
    match upper.as_str() {
        "SUM" => {
            if nums.is_empty() {
                Ok(Value::Null)
            } else {
                let sum: f64 = nums.iter().sum();
                if sum.fract() == 0.0 && sum.abs() < 9e15 {
                    Ok(json!(sum as i64))
                } else {
                    Ok(json!(sum))
                }
            }
        }
        "AVG" => {
            if nums.is_empty() {
                Ok(Value::Null)
            } else {
                Ok(json!(nums.iter().sum::<f64>() / nums.len() as f64))
            }
        }
        "MIN" => Ok(vals
            .into_iter()
            .min_by(|a, b| sql_cmp(a, b))
            .unwrap_or(Value::Null)),
        "MAX" => Ok(vals
            .into_iter()
            .max_by(|a, b| sql_cmp(a, b))
            .unwrap_or(Value::Null)),
        _ => Err(format!("unknown aggregate {}", name)),
    }
}

fn eval_expr(
    expr: &Expr,
    columns: &[String],
    record: &[Value],
    group: Option<&[&Vec<Value>]>,
) -> Result<Value, String> {
    match expr {
        Expr::Star => Err("'*' is only valid in SELECT * or COUNT(*)".to_string()),
        Expr::Column(name) => {
            if record.is_empty() && group.is_some() {
                return Ok(Value::Null);
            }
            let idx = col_index(columns, name)?;
            Ok(record.get(idx).cloned().unwrap_or(Value::Null))
        }
        Expr::Literal(v) => Ok(v.clone()),
        Expr::Func(name, args) => {
            if is_agg_func(name) {
                let Some(group) = group else {
                    return Err(format!(
                        "aggregate {} is only allowed in SELECT with grouping",
                        name
                    ));
                };
                eval_agg(name, args, columns, group)
            } else {
                let mut vals = Vec::with_capacity(args.len());
                for a in args {
                    vals.push(eval_expr(a, columns, record, group)?);
                }
                match name.to_ascii_uppercase().as_str() {
                    "LOWER" => {
                        if vals.len() != 1 {
                            return Err("LOWER takes one argument".to_string());
                        }
                        if vals[0].is_null() {
                            Ok(Value::Null)
                        } else {
                            Ok(json!(value_as_string(&vals[0]).to_lowercase()))
                        }
                    }
                    "UPPER" => {
                        if vals.len() != 1 {
                            return Err("UPPER takes one argument".to_string());
                        }
                        if vals[0].is_null() {
                            Ok(Value::Null)
                        } else {
                            Ok(json!(value_as_string(&vals[0]).to_uppercase()))
                        }
                    }
                    "TRIM" => {
                        if vals.len() != 1 {
                            return Err("TRIM takes one argument".to_string());
                        }
                        if vals[0].is_null() {
                            Ok(Value::Null)
                        } else {
                            Ok(json!(value_as_string(&vals[0]).trim()))
                        }
                    }
                    "LENGTH" => {
                        if vals.len() != 1 {
                            return Err("LENGTH takes one argument".to_string());
                        }
                        if vals[0].is_null() {
                            Ok(Value::Null)
                        } else {
                            Ok(json!(value_as_string(&vals[0]).chars().count() as i64))
                        }
                    }
                    "COALESCE" => Ok(vals.into_iter().find(|v| !v.is_null()).unwrap_or(Value::Null)),
                    "CONCAT" => Ok(json!(vals
                        .iter()
                        .filter(|v| !v.is_null())
                        .map(value_as_string)
                        .collect::<String>())),
                    "ABS" => {
                        if vals.len() != 1 {
                            return Err("ABS takes one argument".to_string());
                        }
                        match value_as_f64(&vals[0]) {
                            Some(n) => Ok(json!(n.abs())),
                            None => Ok(Value::Null),
                        }
                    }
                    other => Err(format!("unknown function {}", other)),
                }
            }
        }
    }
}

fn eval_cond(
    cond: &Cond,
    columns: &[String],
    record: &[Value],
    group: Option<&[&Vec<Value>]>,
) -> Result<bool, String> {
    match cond {
        Cond::Or(a, b) => {
            Ok(eval_cond(a, columns, record, group)? || eval_cond(b, columns, record, group)?)
        }
        Cond::And(a, b) => {
            Ok(eval_cond(a, columns, record, group)? && eval_cond(b, columns, record, group)?)
        }
        Cond::Not(a) => Ok(!eval_cond(a, columns, record, group)?),
        Cond::Compare { left, op, right } => {
            let l = eval_expr(left, columns, record, group)?;
            let r = eval_expr(right, columns, record, group)?;
            Ok(compare_op(&l, &r, op))
        }
        Cond::Between { expr, low, high, negated } => {
            let v = eval_expr(expr, columns, record, group)?;
            let lo = eval_expr(low, columns, record, group)?;
            let hi = eval_expr(high, columns, record, group)?;
            let matched = !v.is_null()
                && !lo.is_null()
                && !hi.is_null()
                && compare_op(&v, &lo, ">=")
                && compare_op(&v, &hi, "<=");
            Ok(if *negated { !matched } else { matched })
        }
        Cond::In { expr, list, negated } => {
            let v = eval_expr(expr, columns, record, group)?;
            let mut matched = false;
            if !v.is_null() {
                for item in list {
                    let lit = eval_expr(item, columns, record, group)?;
                    if compare_op(&v, &lit, "=") {
                        matched = true;
                        break;
                    }
                }
            }
            Ok(if *negated { !matched } else { matched })
        }
        Cond::IsNull { expr, negated } => {
            let v = eval_expr(expr, columns, record, group)?;
            Ok(if *negated { !v.is_null() } else { v.is_null() })
        }
    }
}

fn load_select_rows(
    data: &[u8],
    key: &str,
    content_type: &str,
    opts: &SelectOptions,
) -> Result<(Vec<String>, Vec<Vec<Value>>), String> {
    // Transparent gzip input (object body compressed as .gz).
    let (owned, key_hint): (Vec<u8>, String) = if data.len() >= 2 && data[0] == 0x1f && data[1] == 0x8b {
        let mut dec = flate2::read::GzDecoder::new(data);
        let mut out = Vec::new();
        dec.read_to_end(&mut out)
            .map_err(|e| format!("gzip decode failed: {}", e))?;
        let k = key
            .strip_suffix(".gz")
            .or_else(|| key.strip_suffix(".GZ"))
            .unwrap_or(key)
            .to_string();
        (out, k)
    } else {
        (data.to_vec(), key.to_string())
    };
    let text = String::from_utf8_lossy(&owned).into_owned();
    let lower_key = key_hint.to_ascii_lowercase();
    let ct = content_type.to_ascii_lowercase();
    let format = opts
        .format
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let trimmed = text.trim_start();
    let is_json = match format.as_str() {
        "json" | "ndjson" | "jsonl" => true,
        "csv" | "tsv" => false,
        _ => {
            lower_key.ends_with(".json")
                || lower_key.ends_with(".ndjson")
                || lower_key.ends_with(".jsonl")
                || ct.contains("json")
                || trimmed.starts_with('[')
                || trimmed.starts_with('{')
        }
    };
    if is_json {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Ok((vec![], vec![]));
        }
        let objects: Vec<Value> = if trimmed.starts_with('[') {
            match serde_json::from_str::<Value>(trimmed) {
                Ok(Value::Array(items)) => items,
                Ok(_) => return Err("JSON object is not an array".to_string()),
                Err(e) => return Err(format!("invalid JSON: {}", e)),
            }
        } else {
            let mut out = Vec::new();
            for line in trimmed.lines().filter(|l| !l.trim().is_empty()) {
                out.push(
                    serde_json::from_str::<Value>(line)
                        .map_err(|e| format!("invalid NDJSON line: {}", e))?,
                );
            }
            out
        };
        let mut cols: Vec<String> = Vec::new();
        for obj in &objects {
            if let Some(map) = obj.as_object() {
                for k in map.keys() {
                    if !cols.contains(k) {
                        cols.push(k.clone());
                    }
                }
            }
        }
        if cols.is_empty() && !objects.is_empty() {
            return Err("JSON rows must be objects".to_string());
        }
        let records = objects
            .iter()
            .map(|obj| {
                cols.iter()
                    .map(|c| obj.get(c).cloned().unwrap_or(Value::Null))
                    .collect::<Vec<_>>()
            })
            .collect();
        return Ok((cols, records));
    }
    let delim = if let Some(d) = opts.delimiter {
        d
    } else if format == "tsv"
        || lower_key.ends_with(".tsv")
        || lower_key.ends_with(".tab")
        || ct.contains("tab-separated")
    {
        '\t'
    } else {
        ','
    };
    let mut rows = parse_csv_delim(&text, delim);
    if rows.is_empty() {
        return Ok((vec![], vec![]));
    }
    let header = opts.header.unwrap_or(true);
    let columns: Vec<String> = if header {
        rows.remove(0)
    } else {
        let width = rows.iter().map(|r| r.len()).max().unwrap_or(0);
        (1..=width).map(|i| format!("_{}", i)).collect()
    };
    let records: Vec<Vec<Value>> = rows
        .into_iter()
        .map(|r| {
            (0..columns.len())
                .map(|i| match r.get(i) {
                    Some(s) if !s.is_empty() => json!(s.clone()),
                    _ => Value::Null,
                })
                .collect()
        })
        .collect();
    Ok((columns, records))
}

/// Execute SQL over an object body:
/// SELECT [DISTINCT] expr [AS alias], ... | *
/// FROM s3object [alias]
/// [WHERE cond] [GROUP BY col, ...]
/// [ORDER BY expr [ASC|DESC], ...] [LIMIT n [OFFSET m]]
/// Supports AND/OR/NOT/parentheses, comparison operators, [NOT] IN,
/// [NOT] BETWEEN, [NOT] LIKE/ILIKE, IS [NOT] NULL, aggregates
/// COUNT/SUM/AVG/MIN/MAX, scalar LOWER/UPPER/TRIM/LENGTH/COALESCE/CONCAT/ABS.
/// Formats: CSV, TSV, JSON array, NDJSON, gzip-compressed inputs; at most
/// 1000 rows are returned and `truncated` flags further matches.
pub fn execute_select_with(
    data: &[u8],
    key: &str,
    content_type: &str,
    sql: &str,
    opts: &SelectOptions,
) -> Result<SelectResult, String> {
    let mut p = SqlParser::new(sql)?;
    p.expect_kw("SELECT")?;
    let distinct = p.eat_kw("DISTINCT");
    let mut items: Vec<SelectItem> = Vec::new();
    loop {
        let expr = p.parse_expr()?;
        let alias = p.parse_alias()?;
        items.push(SelectItem { expr, alias });
        if p.peek() == Some(SqlTok::Comma) {
            p.pos += 1;
            continue;
        }
        break;
    }
    p.expect_kw("FROM")?;
    let from = p.expect_ident("table name")?;
    if !from.eq_ignore_ascii_case("s3object") {
        return Err("FROM must be s3object".to_string());
    }
    if let Some(SqlTok::Ident(a)) = p.peek() {
        if !SqlParser::is_clause_kw(&a) {
            p.pos += 1; // table alias
        }
    }
    let where_cond = if p.eat_kw("WHERE") {
        Some(p.parse_cond()?)
    } else {
        None
    };
    let mut group_by: Vec<Expr> = Vec::new();
    if p.eat_kw("GROUP") {
        p.expect_kw("BY")?;
        loop {
            group_by.push(p.parse_expr()?);
            if p.peek() == Some(SqlTok::Comma) {
                p.pos += 1;
                continue;
            }
            break;
        }
    }
    let mut order_by: Vec<OrderItem> = Vec::new();
    if p.eat_kw("ORDER") {
        p.expect_kw("BY")?;
        loop {
            let expr = p.parse_expr()?;
            let desc = if p.eat_kw("DESC") {
                true
            } else {
                p.eat_kw("ASC");
                false
            };
            order_by.push(OrderItem { expr, desc });
            if p.peek() == Some(SqlTok::Comma) {
                p.pos += 1;
                continue;
            }
            break;
        }
    }
    let mut limit: usize = 1000;
    let mut offset: usize = 0;
    if p.eat_kw("LIMIT") {
        let n = p.parse_number("LIMIT")?;
        if n < 0.0 {
            return Err("LIMIT must be a non-negative number".to_string());
        }
        limit = (n as usize).min(1000);
        if p.eat_kw("OFFSET") {
            let o = p.parse_number("OFFSET")?;
            if o < 0.0 {
                return Err("OFFSET must be a non-negative number".to_string());
            }
            offset = o as usize;
        }
    } else if p.eat_kw("OFFSET") {
        let o = p.parse_number("OFFSET")?;
        if o < 0.0 {
            return Err("OFFSET must be a non-negative number".to_string());
        }
        offset = o as usize;
    }
    if p.pos != p.toks.len() {
        return Err("unsupported trailing SQL".to_string());
    }

    let (columns, records) = load_select_rows(data, key, content_type, opts)?;

    // Expand `*` select items into explicit columns now that input columns
    // are known.
    let mut expanded: Vec<(Expr, Option<String>)> = Vec::new();
    for item in &items {
        if matches!(item.expr, Expr::Star) {
            for c in &columns {
                expanded.push((Expr::Column(c.clone()), Some(c.clone())));
            }
        } else {
            expanded.push((item.expr.clone(), item.alias.clone()));
        }
    }
    if expanded.is_empty() {
        return Ok(SelectResult { columns: vec![], rows: vec![], truncated: false });
    }
    let out_columns: Vec<String> = expanded
        .iter()
        .enumerate()
        .map(|(i, (expr, alias))| match alias {
            Some(a) => a.clone(),
            None => match expr {
                Expr::Column(c) => c.clone(),
                Expr::Func(name, _) => {
                    if is_agg_func(name) {
                        name.to_ascii_lowercase()
                    } else {
                        name.to_ascii_lowercase()
                    }
                }
                Expr::Literal(_) => format!("_{}", i + 1),
                Expr::Star => format!("_{}", i + 1),
            },
        })
        .collect();

    // WHERE filtering.
    let mut filtered: Vec<Vec<Value>> = Vec::new();
    for rec in records {
        if let Some(cond) = &where_cond {
            if !eval_cond(cond, &columns, &rec, None)? {
                continue;
            }
        }
        filtered.push(rec);
    }

    let grouped_mode = !group_by.is_empty()
        || expanded.iter().any(|(e, _)| expr_has_aggregate(e))
        || order_by.iter().any(|o| expr_has_aggregate(&o.expr));

    // Build row contexts: each context is (first record / empty, group rows).
    let mut contexts: Vec<(Vec<Value>, Vec<&Vec<Value>>)> = Vec::new();
    if grouped_mode {
        if group_by.is_empty() {
            let group: Vec<&Vec<Value>> = filtered.iter().collect();
            let first = filtered.first().cloned().unwrap_or_default();
            contexts.push((first, group));
        } else {
            let mut keys: Vec<String> = Vec::new();
            let mut groups: Vec<(Vec<Value>, Vec<&Vec<Value>>)> = Vec::new();
            for rec in &filtered {
                let mut key_vals: Vec<Value> = Vec::with_capacity(group_by.len());
                for g in &group_by {
                    key_vals.push(eval_expr(g, &columns, rec, None)?);
                }
                let key = serde_json::to_string(&key_vals).unwrap_or_default();
                if let Some(pos) = keys.iter().position(|k| k == &key) {
                    groups[pos].1.push(rec);
                } else {
                    keys.push(key);
                    groups.push((rec.clone(), vec![rec]));
                }
            }
            contexts = groups;
        }
    } else {
        for rec in &filtered {
            contexts.push((rec.clone(), vec![rec]));
        }
    }

    // Project + order keys + DISTINCT.
    let empty_row: Vec<Value> = Vec::new();
    let mut out_rows: Vec<(Vec<Value>, Vec<Value>)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (record, group) in &contexts {
        let group_opt: Option<&[&Vec<Value>]> = if grouped_mode { Some(group.as_slice()) } else { None };
        let rec_ref: &[Value] = if record.is_empty() { &empty_row } else { record };
        let mut values: Vec<Value> = Vec::with_capacity(expanded.len());
        for (expr, _) in &expanded {
            values.push(eval_expr(expr, &columns, rec_ref, group_opt)?);
        }
        if distinct {
            let key = serde_json::to_string(&values).unwrap_or_default();
            if !seen.insert(key) {
                continue;
            }
        }
        let mut order_vals: Vec<Value> = Vec::with_capacity(order_by.len());
        for o in &order_by {
            if let Expr::Column(name) = &o.expr {
                if let Some(idx) = out_columns
                    .iter()
                    .position(|c| c == name)
                    .or_else(|| out_columns.iter().position(|c| c.eq_ignore_ascii_case(name)))
                {
                    order_vals.push(values.get(idx).cloned().unwrap_or(Value::Null));
                    continue;
                }
            }
            order_vals.push(eval_expr(&o.expr, &columns, rec_ref, group_opt)?);
        }
        out_rows.push((values, order_vals));
    }

    if !order_by.is_empty() {
        out_rows.sort_by(|a, b| {
            for (i, o) in order_by.iter().enumerate() {
                let av = a.1.get(i).cloned().unwrap_or(Value::Null);
                let bv = b.1.get(i).cloned().unwrap_or(Value::Null);
                let ord = match (av.is_null(), bv.is_null()) {
                    (true, true) => std::cmp::Ordering::Equal,
                    (true, false) => std::cmp::Ordering::Greater,
                    (false, true) => std::cmp::Ordering::Less,
                    _ => sql_cmp(&av, &bv),
                };
                let ord = if o.desc { ord.reverse() } else { ord };
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            std::cmp::Ordering::Equal
        });
    }

    let total = out_rows.len();
    let truncated = total > offset.saturating_add(limit);
    let rows: Vec<Vec<Value>> = out_rows
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(v, _)| v)
        .collect();
    Ok(SelectResult { columns: out_columns, rows, truncated })
}

/// CSV field escaping (RFC 4180 style).
pub fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}
