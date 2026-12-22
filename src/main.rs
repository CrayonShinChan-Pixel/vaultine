mod api;
mod auth;
mod extra;
mod s3;
mod store;
mod util;

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{header, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgPoolOptions;
use std::io::Write;
use std::path::{Component, PathBuf};
use std::time::Duration;
use store::AppState;
use tokio_util::io::ReaderStream;

struct Config {
    host: String,
    port: u16,
    database_url: String,
    redis_url: Option<String>,
    data_dir: PathBuf,
    dist_dir: PathBuf,
    master_key_env: Option<String>,
}

impl Config {
    fn from_env() -> Self {
        Config {
            host: std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string()),
            port: std::env::var("PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(9000),
            database_url: std::env::var("DATABASE_URL").unwrap_or_else(|_| {
                "postgres://objectstore:objectstore@127.0.0.1:5432/objectstore".to_string()
            }),
            redis_url: std::env::var("REDIS_URL").ok().filter(|s| !s.is_empty()),
            data_dir: PathBuf::from(std::env::var("DATA_DIR").unwrap_or_else(|_| "data".to_string())),
            dist_dir: PathBuf::from(
                std::env::var("DIST_DIR").unwrap_or_else(|_| "web-next/dist".to_string()),
            ),
            master_key_env: std::env::var("MASTER_KEY").ok().filter(|s| !s.is_empty()),
        }
    }
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS admin_users(
    id SERIAL PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS buckets(
    name TEXT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS objects(
    bucket TEXT NOT NULL REFERENCES buckets(name) ON DELETE CASCADE,
    key TEXT NOT NULL,
    size BIGINT NOT NULL,
    etag TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    storage_path TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY(bucket, key)
);
CREATE INDEX IF NOT EXISTS idx_objects_bucket_key ON objects(bucket, key);
CREATE TABLE IF NOT EXISTS multipart_uploads(
    upload_id TEXT PRIMARY KEY,
    bucket TEXT NOT NULL,
    key TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS multipart_parts(
    upload_id TEXT NOT NULL REFERENCES multipart_uploads(upload_id) ON DELETE CASCADE,
    part_number INT NOT NULL,
    etag TEXT NOT NULL,
    size BIGINT NOT NULL,
    storage_path TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY(upload_id, part_number)
);
CREATE TABLE IF NOT EXISTS access_keys(
    id SERIAL PRIMARY KEY,
    access_key TEXT UNIQUE NOT NULL,
    secret_encrypted TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS sessions(
    token TEXT PRIMARY KEY,
    user_id INT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ===== v2 migration (idempotent; safe on existing v1 databases) =====
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS owner_id INT REFERENCES admin_users(id);
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS versioning TEXT NOT NULL DEFAULT 'disabled';
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS policy JSONB;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS lifecycle JSONB;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS version_id TEXT;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS is_delete_marker BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS object_versions(
    id BIGSERIAL PRIMARY KEY,
    bucket TEXT NOT NULL REFERENCES buckets(name) ON DELETE CASCADE,
    key TEXT NOT NULL,
    version_id TEXT NOT NULL,
    size BIGINT NOT NULL DEFAULT 0,
    etag TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    storage_path TEXT NOT NULL DEFAULT '',
    is_delete_marker BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(bucket, key, version_id)
);
CREATE INDEX IF NOT EXISTS idx_object_versions_bucket_key ON object_versions(bucket, key, id DESC);
ALTER TABLE access_keys ADD COLUMN IF NOT EXISTS user_id INT REFERENCES admin_users(id) ON DELETE CASCADE;
ALTER TABLE access_keys ADD COLUMN IF NOT EXISTS permission TEXT NOT NULL DEFAULT 'full';
ALTER TABLE access_keys ADD COLUMN IF NOT EXISTS buckets JSONB;
ALTER TABLE multipart_uploads ADD COLUMN IF NOT EXISTS user_id INT REFERENCES admin_users(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS system_settings(
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- ===== v3 migration (idempotent) =====
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS quota_bytes BIGINT;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS quota_objects BIGINT;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS cors JSONB;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS website JSONB;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS object_lock_days INT;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS encryption BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS replication JSONB;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS notification JSONB;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS retain_until TIMESTAMPTZ;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS encrypted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS retain_until TIMESTAMPTZ;
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS encrypted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS audit_log(
    id BIGSERIAL PRIMARY KEY,
    actor TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS usage_snapshots(
    id BIGSERIAL PRIMARY KEY,
    total_bytes BIGINT NOT NULL DEFAULT 0,
    objects BIGINT NOT NULL DEFAULT 0,
    buckets BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS login_attempts(
    key TEXT PRIMARY KEY,
    fails INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ===== v4 migration (idempotent) =====
ALTER TABLE objects ADD COLUMN IF NOT EXISTS storage_class TEXT NOT NULL DEFAULT 'STANDARD';
ALTER TABLE objects ADD COLUMN IF NOT EXISTS restore_until TIMESTAMPTZ;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS acl TEXT NOT NULL DEFAULT 'private';
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS storage_class TEXT NOT NULL DEFAULT 'STANDARD';
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS restore_until TIMESTAMPTZ;
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS acl TEXT NOT NULL DEFAULT 'private';
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS inventory JSONB;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS policy JSONB;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS oidc_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_users_oidc_sub ON admin_users(oidc_sub) WHERE oidc_sub IS NOT NULL;
ALTER TABLE multipart_uploads ADD COLUMN IF NOT EXISTS storage_class TEXT NOT NULL DEFAULT 'STANDARD';
ALTER TABLE multipart_uploads ADD COLUMN IF NOT EXISTS acl TEXT NOT NULL DEFAULT 'private';
CREATE TABLE IF NOT EXISTS presigned_links(
    id BIGSERIAL PRIMARY KEY,
    bucket TEXT NOT NULL,
    key TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    revoked BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_presigned_links_created_by ON presigned_links(created_by, id DESC);
CREATE TABLE IF NOT EXISTS migration_jobs(
    id BIGSERIAL PRIMARY KEY,
    source TEXT NOT NULL,
    target TEXT NOT NULL,
    include_versions BOOLEAN NOT NULL DEFAULT false,
    status TEXT NOT NULL DEFAULT 'running',
    total BIGINT NOT NULL DEFAULT 0,
    done BIGINT NOT NULL DEFAULT 0,
    errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS usage_bucket_snapshots(
    id BIGSERIAL PRIMARY KEY,
    bucket TEXT NOT NULL,
    total_bytes BIGINT NOT NULL DEFAULT 0,
    objects BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_usage_bucket_snapshots ON usage_bucket_snapshots(bucket, created_at);
CREATE TABLE IF NOT EXISTS oidc_states(
    state TEXT PRIMARY KEY,
    nonce TEXT,
    code_verifier TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE oidc_states ADD COLUMN IF NOT EXISTS nonce TEXT;
ALTER TABLE oidc_states ADD COLUMN IF NOT EXISTS code_verifier TEXT;

-- ===== v5 migration (idempotent): image/edit/recycle/integrity/external
-- backup/zip-restore/SSE rotation/batch/replication-status/notification
-- queue/health/logs/update-check/metrics =====
ALTER TABLE objects ADD COLUMN IF NOT EXISTS enc_key_version INT NOT NULL DEFAULT 1;
ALTER TABLE objects ADD COLUMN IF NOT EXISTS replicated_at TIMESTAMPTZ;
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS enc_key_version INT NOT NULL DEFAULT 1;
ALTER TABLE object_versions ADD COLUMN IF NOT EXISTS replicated_at TIMESTAMPTZ;
-- Envelope encryption (SSE): per-object data keys (DEKs) wrapped by the SSE
-- master key. Key rotation only re-wraps DEKs here; blobs are never rewritten.
CREATE TABLE IF NOT EXISTS object_keys(
    storage_path TEXT PRIMARY KEY,
    wrapped_key TEXT NOT NULL,
    wrap_version INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_object_keys_version ON object_keys(wrap_version);
CREATE TABLE IF NOT EXISTS external_backup_manifest(
    bucket TEXT NOT NULL,
    key TEXT NOT NULL,
    etag TEXT NOT NULL,
    size BIGINT NOT NULL,
    backed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY(bucket, key)
);
CREATE TABLE IF NOT EXISTS batch_jobs(
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    bucket TEXT NOT NULL,
    params JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending',
    total BIGINT NOT NULL DEFAULT 0,
    done BIGINT NOT NULL DEFAULT 0,
    errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_batch_jobs_created ON batch_jobs(created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS notification_queue(
    id BIGSERIAL PRIMARY KEY,
    bucket TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL DEFAULT '',
    event TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    attempts INT NOT NULL DEFAULT 0,
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    status TEXT NOT NULL DEFAULT 'pending',
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notification_queue_due ON notification_queue(status, next_retry_at);

-- ===== v6 migration (idempotent): sessions/2FA/access-key governance/
-- LDAP/alerts history/audit retention =====
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS totp_recovery_codes JSONB;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS ldap_dn TEXT;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS ldap_mail TEXT;
ALTER TABLE access_keys ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE access_keys ADD COLUMN IF NOT EXISTS ip_allowlist TEXT;
ALTER TABLE access_keys ADD COLUMN IF NOT EXISTS request_count BIGINT NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS alert_events(
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    bucket TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_alert_events_created ON alert_events(created_at DESC, id DESC);

-- ===== v7 migration (idempotent): share links/password limits, batch cancel,
-- server access logging, backup history, notification signing =====
ALTER TABLE presigned_links ADD COLUMN IF NOT EXISTS password_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE presigned_links ADD COLUMN IF NOT EXISTS max_downloads BIGINT;
ALTER TABLE presigned_links ADD COLUMN IF NOT EXISTS download_count BIGINT NOT NULL DEFAULT 0;
ALTER TABLE presigned_links ADD COLUMN IF NOT EXISTS note TEXT NOT NULL DEFAULT '';
ALTER TABLE presigned_links ADD COLUMN IF NOT EXISTS last_download_at TIMESTAMPTZ;
ALTER TABLE batch_jobs ADD COLUMN IF NOT EXISTS cancel_requested BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE buckets ADD COLUMN IF NOT EXISTS logging JSONB;
ALTER TABLE notification_queue ADD COLUMN IF NOT EXISTS secret_encrypted TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS backup_runs(
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    error TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_backup_runs_created ON backup_runs(created_at DESC, id DESC);

-- ===== v8 migration (idempotent): per-user storage quota =====
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS quota_bytes BIGINT;
"#;

const BACKFILL: &str = r#"
-- v2 backfill: legacy admin account becomes role=admin (only when no admin
-- exists yet, so a later deliberate demotion is not undone on restart);
-- legacy buckets/keys/uploads belong to that admin.
UPDATE admin_users SET role='admin'
 WHERE username='admin'
   AND NOT EXISTS (SELECT 1 FROM admin_users WHERE role='admin');
UPDATE buckets SET owner_id=(SELECT id FROM admin_users WHERE username='admin')
 WHERE owner_id IS NULL;
UPDATE access_keys SET user_id=(SELECT id FROM admin_users WHERE username='admin')
 WHERE user_id IS NULL;
UPDATE multipart_uploads SET user_id=(SELECT id FROM admin_users WHERE username='admin')
 WHERE user_id IS NULL;
"#;

fn load_master_key(config: &Config) -> [u8; 32] {
    let material = if let Some(k) = &config.master_key_env {
        k.clone()
    } else {
        let path = config.data_dir.join(".master_key");
        if let Ok(existing) = std::fs::read_to_string(&path) {
            let existing = existing.trim().to_string();
            if !existing.is_empty() {
                existing
            } else {
                generate_master_key_file(&path)
            }
        } else {
            generate_master_key_file(&path)
        }
    };
    let digest = Sha256::digest(material.as_bytes());
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

fn generate_master_key_file(path: &PathBuf) -> String {
    let material = util::random_hex(32);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if std::fs::write(path, &material).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        eprintln!("generated master key file at {}", path.display());
    }
    material
}

fn print_admin_password(context: &str, password: &str) {
    println!("==================================================");
    println!("ObjectStore admin {} (shown once, save it now)", context);
    println!("ADMIN_USERNAME=admin");
    println!("ADMIN_PASSWORD={}", password);
    println!("==================================================");
    let _ = std::io::stdout().flush();
}

async fn auth_middleware(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Response {
    let token = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string());
    let ip = req
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|c| store::normalize_ip(c.0.ip()).to_string())
        .unwrap_or_default();
    match token {
        Some(token) => match auth::validate_session(&state, &token).await {
            Some(user) => {
                let actor = user.username.clone();
                req.extensions_mut().insert(user);
                store::with_audit_ctx(actor, ip, next.run(req)).await
            }
            None => api::err(StatusCode::UNAUTHORIZED, "unauthorized"),
        },
        None => api::err(StatusCode::UNAUTHORIZED, "unauthorized"),
    }
}

async fn health() -> Response {
    Json(serde_json::json!({"status": "ok"})).into_response()
}

/// Prometheus request metrics (GET /metrics reads them).
async fn count_requests(req: Request, next: Next) -> Response {
    let started = std::time::Instant::now();
    let resp = next.run(req).await;
    store::record_request(started.elapsed(), resp.status().as_u16());
    resp
}

async fn static_file_exists(state: &AppState, url_path: &str) -> bool {
    let rel = if url_path == "/" {
        "index.html"
    } else {
        url_path.trim_start_matches('/')
    };
    let mut candidate = state.dist_dir.clone();
    for comp in PathBuf::from(rel).components() {
        match comp {
            Component::Normal(c) => candidate.push(c),
            _ => return false,
        }
    }
    tokio::fs::metadata(&candidate)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false)
}

/// Read-only / maintenance shutdown guard. Admins keep access to
/// /api/admin/* and /api/auth/* so they can toggle the mode back off; the
/// static console UI and /health stay reachable. In read-only mode every
/// data-plane write is rejected with 503; in maintenance mode the whole S3
/// data plane (including reads) is rejected with a 503 S3 XML error.
async fn service_mode_guard(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    use std::sync::atomic::Ordering;
    let read_only = state.read_only.load(Ordering::Relaxed);
    let maintenance = state.maintenance.load(Ordering::Relaxed);
    if !read_only && !maintenance {
        return next.run(req).await;
    }
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    let safe = matches!(method, Method::GET | Method::HEAD | Method::OPTIONS);
    if path == "/health"
        || path == "/metrics"
        || path.starts_with("/api/auth/")
        || path.starts_with("/api/admin/")
    {
        return next.run(req).await;
    }
    if path.starts_with("/api/") {
        if !safe {
            let msg = if maintenance {
                "service is under maintenance"
            } else {
                "service is in read-only mode"
            };
            return api::err(StatusCode::SERVICE_UNAVAILABLE, msg);
        }
        return next.run(req).await;
    }
    if matches!(method, Method::GET | Method::HEAD)
        && !path.starts_with("/website/")
        && !path.starts_with("/presigned/")
    {
        let accepts_html = req
            .headers()
            .get(header::ACCEPT)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.contains("text/html"))
            .unwrap_or(false);
        if path == "/" || accepts_html || static_file_exists(&state, &path).await {
            return next.run(req).await;
        }
    }
    // S3 Select is a read operation carried over POST: allow it in read-only.
    let is_select_read = method == Method::POST
        && req
            .uri()
            .query()
            .map(|q| {
                q.split('&')
                    .any(|p| p == "select" || p.starts_with("select="))
            })
            .unwrap_or(false);
    let blocked = maintenance || (!safe && !(read_only && is_select_read));
    if blocked {
        let msg = if maintenance {
            "service is under maintenance"
        } else {
            "service is in read-only mode"
        };
        if path.starts_with("/website/") || path.starts_with("/presigned/") {
            return api::err(StatusCode::SERVICE_UNAVAILABLE, msg);
        }
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [("content-type", "application/xml")],
            format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Error><Code>ServiceUnavailable</Code><Message>{}</Message></Error>",
                msg
            ),
        )
            .into_response();
    }
    next.run(req).await
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    store::log_line("info", "shutdown signal received, draining HTTP server");
}

/// Fallback dispatch: /api (unknown) > static files > S3.
/// Root GET / with SigV4 auth is S3 ListBuckets; without auth it is the
/// web UI index. Browser navigations (Accept: text/html) get the SPA,
/// API/S3 clients (no text/html) get S3 semantics incl. 403s.
async fn fallback(State(state): State<AppState>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    if path.starts_with("/api/") || path == "/api" {
        return api::err(StatusCode::NOT_FOUND, "not found");
    }
    // Virtual-host style: {bucket}.<configured domain> is always S3.
    if s3::virtual_host_bucket(&state, req.headers()).is_some() {
        return s3::handle(state, req).await;
    }
    if req.method() == Method::OPTIONS {
        if let Some(resp) = s3::cors_preflight(&state, req.headers().clone(), req.uri().path().to_string()).await {
            return resp;
        }
    }
    if auth::has_s3_auth(req.headers(), req.uri()) {
        return s3::handle(state, req).await;
    }
    if req.method() == Method::GET || req.method() == Method::HEAD {
        if let Some(resp) = serve_static(&state, &path).await {
            return resp;
        }
        // Anonymous S3: /{bucket} or /{bucket}/{key} for an existing bucket
        // is evaluated against the bucket policy, not served the SPA.
        let first = path.trim_start_matches('/').split('/').next().unwrap_or("");
        if !first.is_empty() {
            let decoded = util::percent_decode(first, false);
            if state.bucket_exists(&decoded).await.unwrap_or(false) {
                return s3::handle(state, req).await;
            }
        }
        let wants_html = req
            .headers()
            .get(header::ACCEPT)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.contains("text/html"))
            .unwrap_or(false);
        if wants_html || path == "/" {
            if let Some(resp) = serve_static(&state, "/index.html").await {
                return resp;
            }
        }
    }
    s3::handle(state, req).await
}

async fn serve_static(state: &AppState, url_path: &str) -> Option<Response> {
    let rel = if url_path == "/" { "index.html" } else { url_path.trim_start_matches('/') };
    // Reject traversal: only normal components allowed.
    let mut candidate = state.dist_dir.clone();
    for comp in PathBuf::from(rel).components() {
        match comp {
            Component::Normal(c) => candidate.push(c),
            _ => return None,
        }
    }
    let meta = tokio::fs::metadata(&candidate).await.ok()?;
    if !meta.is_file() {
        return None;
    }
    let file = tokio::fs::File::open(&candidate).await.ok()?;
    let content_type = util::content_type_for_ext(rel);
    let cache = if rel.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    Some(
        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CONTENT_LENGTH, meta.len())
            .header(header::CACHE_CONTROL, cache)
            .body(Body::from_stream(ReaderStream::new(file)))
            .unwrap(),
    )
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("object-store — MinIO-like object storage (REST /api + S3 path-style, one port)");
        println!("Usage: object-store [--reset-admin]");
        println!("Env: HOST PORT DATABASE_URL REDIS_URL DATA_DIR DIST_DIR MASTER_KEY LIFECYCLE_INTERVAL_SECS MULTIPART_TTL_DAYS TRUST_PROXY_HEADERS");
        return;
    }
    let reset_admin = args.iter().any(|a| a == "--reset-admin");
    let config = Config::from_env();

    tokio::fs::create_dir_all(config.data_dir.join("objects"))
        .await
        .expect("create DATA_DIR/objects");
    tokio::fs::create_dir_all(config.data_dir.join("tmp"))
        .await
        .expect("create DATA_DIR/tmp");

    let db = PgPoolOptions::new()
        .max_connections(20)
        .acquire_timeout(Duration::from_secs(10))
        .connect(&config.database_url)
        .await
        .expect("connect PostgreSQL (check DATABASE_URL)");
    sqlx::raw_sql(SCHEMA).execute(&db).await.expect("create tables");

    if reset_admin {
        let password = util::random_password();
        let hash = util::hash_password(&password);
        sqlx::query(
            "INSERT INTO admin_users(username,password_hash,role,disabled) VALUES('admin',$1,'admin',false) \
             ON CONFLICT(username) DO UPDATE SET password_hash=EXCLUDED.password_hash, role='admin', disabled=false",
        )
        .bind(&hash)
        .execute(&db)
        .await
        .expect("reset admin");
        let _ = sqlx::query(
            "DELETE FROM sessions WHERE user_id=(SELECT id FROM admin_users WHERE username='admin')",
        )
        .execute(&db)
        .await;
        let _ = sqlx::raw_sql(BACKFILL).execute(&db).await;
        print_admin_password("password reset", &password);
        return;
    }

    // Seed admin on first start.
    let admin_count: i64 = sqlx::query_scalar("SELECT count(*) FROM admin_users")
        .fetch_one(&db)
        .await
        .expect("count admin_users");
    if admin_count == 0 {
        let password = util::random_password();
        let hash = util::hash_password(&password);
        sqlx::query("INSERT INTO admin_users(username,password_hash,role) VALUES('admin',$1,'admin')")
            .bind(&hash)
            .execute(&db)
            .await
            .expect("seed admin");
        print_admin_password("created", &password);
    }

    // Backfill v2 ownership (covers the case where the admin row was just
    // seeded above while legacy buckets/keys already existed).
    if let Err(e) = sqlx::raw_sql(BACKFILL).execute(&db).await {
        eprintln!("v2 backfill warning: {}", e);
    }

    // Redis is optional: failures degrade to direct PostgreSQL.
    let redis = match &config.redis_url {
        Some(url) => match redis::Client::open(url.as_str()) {
            Ok(client) => {
                match tokio::time::timeout(
                    Duration::from_secs(2),
                    redis::aio::ConnectionManager::new(client),
                )
                .await
                {
                    Ok(Ok(conn)) => {
                        eprintln!("redis connected");
                        Some(conn)
                    }
                    Ok(Err(e)) => {
                        eprintln!("redis unavailable ({}), degrading to PostgreSQL only", e);
                        None
                    }
                    Err(_) => {
                        eprintln!("redis connect timeout, degrading to PostgreSQL only");
                        None
                    }
                }
            }
            Err(e) => {
                eprintln!("invalid REDIS_URL ({}), degrading to PostgreSQL only", e);
                None
            }
        },
        None => None,
    };

    let stored_prefix: Option<String> = sqlx::query_scalar(
        "SELECT value FROM system_settings WHERE key='storage_prefix'",
    )
    .fetch_optional(&db)
    .await
    .ok()
    .flatten();
    // Legacy relative values (e.g. "objects") resolve under data_dir.
    let storage_prefix: String = match stored_prefix {
        Some(v) if store::valid_storage_prefix(&v) => v,
        Some(v) if !v.starts_with('/') && !v.contains("..") => {
            config.data_dir.join(&v).to_string_lossy().to_string()
        }
        _ => config
            .data_dir
            .join("objects")
            .to_string_lossy()
            .to_string(),
    };
    let _ = tokio::fs::create_dir_all(&storage_prefix).await;

    let virtual_host_domain: String = sqlx::query_scalar::<_, String>(
        "SELECT value FROM system_settings WHERE key='virtual_host_domain'",
    )
    .fetch_optional(&db)
    .await
    .ok()
    .flatten()
    .unwrap_or_default();
    // Active SSE key generation: v1 = sse_key, v>=2 = sse_key_v{n}
    // (sse_key_version records n after a rotation).
    let sse_key_version: i32 = sqlx::query_scalar::<_, String>(
        "SELECT value FROM system_settings WHERE key='sse_key_version'",
    )
    .fetch_optional(&db)
    .await
    .ok()
    .flatten()
    .and_then(|v| v.trim().parse::<i32>().ok())
    .filter(|v| *v >= 1)
    .unwrap_or(1);
    let sse_setting_key = if sse_key_version > 1 {
        format!("sse_key_v{}", sse_key_version)
    } else {
        "sse_key".to_string()
    };
    let sse_key: Option<[u8; 32]> = sqlx::query_scalar::<_, String>(
        "SELECT value FROM system_settings WHERE key=$1",
    )
    .bind(&sse_setting_key)
    .fetch_optional(&db)
    .await
    .ok()
    .flatten()
    .and_then(|v| hex::decode(v.trim()).ok())
    .filter(|b| b.len() == 32)
    .map(|b| {
        let mut k = [0u8; 32];
        k.copy_from_slice(&b);
        k
    });

    let log_file = std::env::var("LOG_FILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "logs/app.log".to_string());
    store::init_log_file(std::path::Path::new(&log_file));
    let read_only_mode = sqlx::query_scalar::<_, String>(
        "SELECT value FROM system_settings WHERE key='read_only_mode'",
    )
    .fetch_optional(&db)
    .await
    .ok()
    .flatten()
    .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "on" | "yes"))
    .unwrap_or(false);
    let maintenance_mode = sqlx::query_scalar::<_, String>(
        "SELECT value FROM system_settings WHERE key='maintenance_mode'",
    )
    .fetch_optional(&db)
    .await
    .ok()
    .flatten()
    .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "on" | "yes"))
    .unwrap_or(false);
    let state = AppState {
        db,
        redis,
        data_dir: config.data_dir.clone(),
        dist_dir: config.dist_dir.clone(),
        master_key: load_master_key(&config),
        storage_prefix: std::sync::Arc::new(std::sync::RwLock::new(storage_prefix)),
        virtual_host_domain: std::sync::Arc::new(std::sync::RwLock::new(virtual_host_domain)),
        sse_key: std::sync::Arc::new(std::sync::RwLock::new(sse_key)),
        sse_key_version: std::sync::Arc::new(std::sync::RwLock::new(sse_key_version)),
        read_only: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(read_only_mode)),
        maintenance: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(maintenance_mode)),
    };
    store::touch_start_time();
    store::log_line(
        "info",
        format!(
            "vaultine {} starting (data_dir={}, dist_dir={}, sse_key_version={})",
            env!("CARGO_PKG_VERSION"),
            config.data_dir.display(),
            config.dist_dir.display(),
            sse_key_version
        ),
    );

    // Background lifecycle + incomplete-multipart cleanup.
    {
        let interval_secs: u64 = std::env::var("LIFECYCLE_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|v| *v > 0)
            .unwrap_or(3600);
        let lc_state = state.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(interval_secs)).await;
                match lc_state.run_lifecycle().await {
                    Ok((expired, aborted, versions, transitioned)) => {
                        if expired + aborted + versions + transitioned > 0 {
                            eprintln!(
                                "lifecycle: expired_objects={} aborted_multipart={} expired_versions={} transitioned={}",
                                expired, aborted, versions, transitioned
                            );
                        }
                    }
                    Err(e) => eprintln!("lifecycle run failed: {}", e),
                }
            }
        });
    }

    // Usage snapshots: one at startup, then hourly.
    {
        let snap_state = state.clone();
        tokio::spawn(async move {
            if let Err(e) = snap_state.take_usage_snapshot().await {
                eprintln!("usage snapshot failed: {}", e);
            }
            loop {
                tokio::time::sleep(Duration::from_secs(3600)).await;
                if let Err(e) = snap_state.take_usage_snapshot().await {
                    eprintln!("usage snapshot failed: {}", e);
                }
            }
        });
    }

    // Background: alerts every 10 minutes; inventory + scheduled backup
    // checked hourly (inventory also once at startup for today's report).
    {
        let alert_state = state.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(600)).await;
                let _ = api::check_alerts(&alert_state).await;
            }
        });
        let hourly_state = state.clone();
        tokio::spawn(async move {
            loop {
                api::run_inventory_due(&hourly_state).await;
                api::run_backup_due(&hourly_state).await;
                // Recycle retention + scheduled integrity/external backup.
                extra::hourly_maintenance(&hourly_state).await;
                tokio::time::sleep(Duration::from_secs(3600)).await;
            }
        });
        // Notification webhook retries (exponential backoff, max 5).
        let notif_state = state.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                extra::process_notification_queue(&notif_state).await;
            }
        });
    }

    let protected = Router::new()
        .route("/api/auth/logout", post(api::logout))
        .route("/api/auth/me", get(api::me))
        .route("/api/auth/change-password", post(api::change_password))
        .route("/api/stats", get(api::stats))
        .route("/api/buckets", get(api::list_buckets).post(api::create_bucket))
        .route("/api/buckets/{name}", delete(api::delete_bucket))
        .route("/api/buckets/{name}/objects", get(api::list_objects))
        .route("/api/buckets/{name}/folders", post(api::create_folder))
        .route(
            "/api/buckets/{name}/object",
            get(api::object_info).delete(api::delete_object),
        )
        .route("/api/buckets/{name}/download", get(api::download))
        .route("/api/buckets/{name}/upload", post(api::upload))
        .route("/api/buckets/{name}/move", post(api::move_object))
        .route("/api/buckets/{name}/copy", post(api::copy_object))
        .route("/api/buckets/{name}/multipart/init", post(api::multipart_init))
        .route(
            "/api/buckets/{name}/multipart/{upload_id}/parts/{n}",
            put(api::multipart_put_part),
        )
        .route(
            "/api/buckets/{name}/multipart/{upload_id}/parts",
            get(api::multipart_list_parts),
        )
        .route(
            "/api/buckets/{name}/multipart/{upload_id}/complete",
            post(api::multipart_complete),
        )
        .route(
            "/api/buckets/{name}/multipart/{upload_id}",
            delete(api::multipart_abort),
        )
        .route("/api/openapi.json", get(api::openapi))
        .route("/api/users", get(api::list_users).post(api::create_user))
        .route(
            "/api/users/{id}",
            axum::routing::patch(api::patch_user).delete(api::delete_user),
        )
        .route("/api/users/{id}/reset-password", post(api::reset_user_password))
        .route(
            "/api/buckets/{name}/versioning",
            get(api::get_versioning).put(api::put_versioning),
        )
        .route(
            "/api/buckets/{name}/policy",
            get(api::get_policy).put(api::put_policy).delete(api::delete_policy),
        )
        .route(
            "/api/buckets/{name}/lifecycle",
            get(api::get_lifecycle).put(api::put_lifecycle).delete(api::delete_lifecycle),
        )
        .route(
            "/api/buckets/{name}/versions",
            get(api::list_versions).delete(api::delete_version),
        )
        .route("/api/buckets/{name}/versions/restore", post(api::restore_version))
        .route(
            "/api/buckets/{name}/versions/batch-restore",
            post(api::batch_restore_versions),
        )
        .route("/api/buckets/{name}/versions/compare", get(api::compare_versions))
        .route("/api/buckets/{name}/folder", delete(api::delete_folder))
        .route("/api/buckets/{name}/folder/rename", post(api::rename_folder))
        .route("/api/admin/lifecycle/run", post(api::run_lifecycle))
        .route("/api/admin/settings", get(api::get_settings).put(api::put_settings))
        .route(
            "/api/access-keys",
            get(api::list_access_keys).post(api::create_access_key),
        )
        .route("/api/access-keys/{id}", delete(api::delete_access_key))
        .route("/api/access-keys/{id}/rotate", post(api::rotate_access_key))
        .route("/api/auth/sessions", get(api::list_sessions))
        .route("/api/auth/sessions/{id}", delete(api::revoke_session))
        .route("/api/auth/totp/recovery-codes", post(api::totp_regenerate_recovery_codes))
        .route("/api/admin/alerts/history", get(extra::alerts_history))
        .route("/api/admin/alerts/test", post(extra::alerts_test))
        .route("/api/admin/backup/external/manifest", get(extra::external_backup_manifest))
        .route("/api/admin/backup/external/restore", post(extra::external_backup_restore))
        .route("/api/admin/audit/export.json", get(api::export_audit_json))
        .route("/api/auth/totp", get(api::totp_status))
        .route("/api/auth/totp/setup", post(api::totp_setup))
        .route("/api/auth/totp/enable", post(api::totp_enable))
        .route("/api/auth/totp/disable", post(api::totp_disable))
        .route("/api/stats/history", get(api::stats_history))
        .route("/api/admin/audit", get(api::list_audit))
        .route("/api/admin/audit/{id}", get(api::audit_detail))
        .route("/api/admin/import", post(api::import_config))
        .route("/api/admin/export", get(api::export_config))
        .route("/api/admin/metrics/overview", get(extra::metrics_overview))
        .route("/api/admin/backup/runs", get(extra::backup_runs_list))
        .route("/api/admin/backup/verify", post(extra::backup_verify))
        .route("/api/admin/notifications/stats", get(extra::notification_stats))
        .route("/api/buckets/{name}/preview", get(api::preview))
        .route("/api/buckets/{name}/batch-delete", post(api::batch_delete))
        .route("/api/buckets/{name}/batch-download", post(api::batch_download))
        .route("/api/buckets/{name}/backup", get(api::bucket_backup))
        .route("/api/buckets/{name}/presign", post(api::presign))
        .route(
            "/api/buckets/{name}/tags",
            get(api::get_tags).put(api::put_tags).delete(api::delete_tags),
        )
        .route(
            "/api/buckets/{name}/config",
            get(api::get_bucket_config).put(api::put_bucket_config),
        )
        .route("/api/buckets/{name}/object-lock", put(api::put_object_lock))
        .route("/api/search", get(api::search_objects))
        .route("/api/recycle", get(api::list_recycle))
        .route("/api/recycle/restore", post(api::restore_recycle))
        .route("/api/recycle/purge", post(api::purge_recycle))
        .route("/api/recycle/empty", post(api::empty_recycle))
        .route("/api/presigned-links", get(api::list_presigned_links))
        .route("/api/presigned-links/{id}", delete(api::revoke_presigned_link))
        .route("/api/buckets/{name}/folder/download", post(api::folder_download))
        .route("/api/buckets/{name}/folder/move", post(api::folder_move))
        .route("/api/buckets/{name}/folder/copy", post(api::folder_copy))
        .route("/api/buckets/{name}/multipart", get(api::list_multipart_uploads))
        .route(
            "/api/admin/migrate",
            get(api::list_migrations).post(api::create_migration),
        )
        .route("/api/admin/migrate/{id}", get(api::get_migration))
        .route("/api/users/{id}/policy", put(api::put_user_policy))
        .route("/api/buckets/{name}/storage-class", put(api::put_storage_class))
        .route("/api/buckets/{name}/restore", post(api::restore_object))
        .route(
            "/api/buckets/{name}/acl",
            get(api::get_object_acl).put(api::put_object_acl),
        )
        .route("/api/buckets/{name}/inventory/run", post(api::run_inventory))
        .route("/api/buckets/{name}/select", post(api::select_object))
        .route("/api/stats/lens", get(api::stats_lens))
        .route("/api/admin/backup/run", post(api::run_backup))
        .route("/api/admin/alerts/check", post(api::check_alerts_handler))
        .route("/api/admin/audit/export.csv", get(api::export_audit_csv))
        // v5: image / online edit / recycle / integrity / external backup /
        // zip restore / SSE rotation / batch / replication status /
        // notification queue / health / logs / update check
        .route("/api/buckets/{name}/thumbnail", get(extra::thumbnail))
        .route("/api/buckets/{name}/image-transform", post(extra::image_transform))
        .route("/api/buckets/{name}/exif", get(extra::exif_info))
        .route(
            "/api/buckets/{name}/content",
            get(extra::get_content).put(extra::put_content),
        )
        .route("/api/admin/recycle/cleanup", post(extra::recycle_cleanup_handler))
        .route(
            "/api/admin/integrity",
            get(extra::integrity_last),
        )
        .route("/api/admin/integrity/run", post(extra::integrity_run))
        .route("/api/admin/backup/external/run", post(extra::external_backup_run))
        .route("/api/buckets/{name}/restore-zip", post(extra::restore_zip))
        .route(
            "/api/buckets/{name}/restore-from-object",
            post(extra::restore_from_object),
        )
        .route("/api/admin/sse/rotate", post(extra::sse_rotate))
        .route("/api/admin/sse/status", get(extra::sse_status))
        .route("/api/admin/sse/export-key", get(extra::sse_export_key))
        .route(
            "/api/batch-jobs",
            get(extra::batch_list).post(extra::batch_create),
        )
        .route("/api/batch-jobs/{id}", get(extra::batch_get))
        .route("/api/batch-jobs/{id}/cancel", post(extra::batch_cancel))
        .route("/api/batch-jobs/{id}/retry", post(extra::batch_retry))
        .route(
            "/api/buckets/{name}/replication-status",
            get(extra::replication_status),
        )
        .route(
            "/api/admin/notification-queue",
            get(extra::notification_queue_list),
        )
        .route(
            "/api/admin/notification-queue/{id}/retry",
            post(extra::notification_queue_retry),
        )
        .route("/api/admin/health-detail", get(extra::health_detail))
        .route("/api/admin/logs", get(extra::logs_list))
        .route("/api/admin/update-check", get(extra::update_check))
        .layer(middleware::from_fn_with_state(state.clone(), auth_middleware));

    let app = Router::new()
        .route("/health", get(health))
        .route("/metrics", get(extra::metrics))
        .route("/api/auth/login", post(api::login))
        .route("/api/auth/oidc/config", get(api::oidc_config))
        .route("/api/auth/oidc/login", get(api::oidc_login))
        .route("/api/auth/oidc/callback", get(api::oidc_callback))
        .route("/api/auth/oidc/logout", get(api::oidc_logout))
        .route("/website/{bucket}", get(api::website_serve))
        .route("/website/{bucket}/", get(api::website_serve))
        .route("/website/{bucket}/{*path}", get(api::website_serve))
        .route("/presigned/{bucket}/{*key}", get(api::presigned_serve))
        .merge(protected)
        .fallback(fallback)
        .layer(DefaultBodyLimit::disable())
        .layer(middleware::from_fn(count_requests))
        .layer(middleware::from_fn_with_state(state.clone(), service_mode_guard))
        .with_state(state);

    let addr = format!("{}:{}", config.host, config.port);
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .unwrap_or_else(|e| panic!("bind {}: {}", addr, e));
    store::log_line("info", format!("listening on http://{}", addr));
    println!("object-store listening on http://{} (data_dir={}, dist_dir={})",
        addr, config.data_dir.display(), config.dist_dir.display());
    let _ = std::io::stdout().flush();
    // ConnectInfo gives handlers the TCP peer address, which bucket-policy
    // Condition aws:SourceIp is evaluated against.
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .expect("serve");
    store::log_line("info", "server stopped");
}

