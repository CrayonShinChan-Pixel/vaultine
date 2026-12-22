use crate::auth;
use crate::store::{self, AppState, BucketInfo, UserInfo};
use crate::util;
use axum::body::Body;
use axum::extract::{Extension, FromRequest, Multipart, Path, Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use std::collections::BTreeMap;

pub fn ok(data: Value) -> Response {
    Json(json!({"code": 0, "message": "ok", "data": data})).into_response()
}
pub fn err(status: StatusCode, message: &str) -> Response {
    (
        status,
        Json(json!({"code": status.as_u16(), "message": message, "data": null})),
    )
        .into_response()
}
pub(crate) fn db_err(e: sqlx::Error) -> Response {
    err(StatusCode::INTERNAL_SERVER_ERROR, &format!("database error: {}", e))
}
pub(crate) fn any_err(e: anyhow::Error) -> Response {
    let msg = format!("{}", e);
    if msg.starts_with("quota exceeded") || msg.starts_with("object locked")
        || msg.starts_with("InvalidObjectState") {
        err(StatusCode::FORBIDDEN, &msg)
    } else {
        err(StatusCode::INTERNAL_SERVER_ERROR, &msg)
    }
}

fn bearer(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string())
}

/// Bucket authorization for REST: admin sees all; a user only their own
/// buckets. Non-owner access returns 404 (same as a missing bucket) so
/// other users' bucket names cannot be probed.
pub(crate) async fn authorize_bucket(
    state: &AppState,
    user: &UserInfo,
    name: &str,
) -> Result<BucketInfo, Response> {
    match state.get_bucket(name).await {
        Ok(Some(b)) => {
            if user.is_admin() || b.owner_id == Some(user.id) {
                Ok(b)
            } else {
                Err(err(StatusCode::NOT_FOUND, "bucket not found"))
            }
        }
        Ok(None) => Err(err(StatusCode::NOT_FOUND, "bucket not found")),
        Err(e) => Err(db_err(e)),
    }
}

pub(crate) fn require_admin(user: &UserInfo) -> Result<(), Response> {
    if user.is_admin() {
        Ok(())
    } else {
        Err(err(StatusCode::FORBIDDEN, "admin role required"))
    }
}

/// IAM user-policy check (REST): admins and users without a policy are
/// unrestricted (ownership still applies); with a policy, an explicit
/// Deny or the absence of a matching Allow (implicit deny) refuses.
fn policy_allows(user: &UserInfo, action: &str, bucket: &str, key: Option<&str>) -> bool {
    if user.is_admin() || user.policy.is_none() {
        return true;
    }
    store::user_policy_decision(user.policy.as_ref(), action, bucket, key)
        == store::PolicyDecision::Allow
}

pub(crate) fn check_iam(user: &UserInfo, action: &str, bucket: &str, key: Option<&str>) -> Result<(), Response> {
    if policy_allows(user, action, bucket, key) {
        Ok(())
    } else {
        Err(err(
            StatusCode::FORBIDDEN,
            &format!("Access Denied by IAM user policy: {} on {}", action, bucket),
        ))
    }
}

pub(crate) async fn authorize_bucket_action(
    state: &AppState,
    user: &UserInfo,
    name: &str,
    action: &str,
    key: Option<&str>,
) -> Result<BucketInfo, Response> {
    let info = authorize_bucket(state, user, name).await?;
    check_iam(user, action, name, key)?;
    Ok(info)
}

pub(crate) fn glacier_err(meta: &store::ObjectMeta) -> Response {
    err(
        StatusCode::FORBIDDEN,
        &format!(
            "InvalidObjectState: object {} is in GLACIER storage class and has not been restored",
            meta.key
        ),
    )
}

// ---------- auth ----------

#[derive(Deserialize)]
pub struct LoginReq {
    username: String,
    password: String,
    totp_code: Option<String>,
}

pub async fn login(
    State(state): State<AppState>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<LoginReq>,
) -> Response {
    let ip = store::normalize_ip(peer.ip()).to_string();
    let attempt_key = format!("{}|{}", req.username, ip);
    // Lockout: 5 consecutive failures (same account+IP) lock for 15 minutes.
    if let Ok(Some(row)) = sqlx::query(
        "SELECT locked_until FROM login_attempts WHERE key=$1 AND locked_until > now()",
    )
    .bind(&attempt_key)
    .fetch_optional(&state.db)
    .await
    {
        let until: chrono::DateTime<chrono::Utc> = row.get("locked_until");
        return err(
            StatusCode::TOO_MANY_REQUESTS,
            &format!("too many failed attempts, locked until {}", util::iso8601(until)),
        );
    }
    async fn record_failure(state: &AppState, key: &str) {
        let _ = sqlx::query(
            "INSERT INTO login_attempts(key,fails,locked_until,updated_at) VALUES($1,1,NULL,now()) \
             ON CONFLICT(key) DO UPDATE SET \
               fails = CASE WHEN login_attempts.locked_until IS NOT NULL AND login_attempts.locked_until <= now() THEN 1 ELSE login_attempts.fails + 1 END, \
               locked_until = CASE WHEN (CASE WHEN login_attempts.locked_until IS NOT NULL AND login_attempts.locked_until <= now() THEN 1 ELSE login_attempts.fails + 1 END) >= 5 THEN now() + interval '15 minutes' ELSE NULL END, \
               updated_at = now()",
        )
        .bind(key)
        .execute(&state.db)
        .await;
    }
    let row = sqlx::query("SELECT id, username, password_hash, role, disabled, totp_secret, totp_enabled, totp_last_step, totp_recovery_codes FROM admin_users WHERE username=$1")
        .bind(&req.username)
        .fetch_optional(&state.db)
        .await;
    let row = match row {
        Ok(Some(r)) => r,
        Ok(None) => {
            if let Some(resp) =
                ldap_login_flow(&state, &ip, &headers, &req.username, &req.password).await
            {
                return resp;
            }
            record_failure(&state, &attempt_key).await;
            let (u, i) = (req.username.clone(), ip.clone());
            store::with_audit_ctx(u.clone(), i, async { state.audit("login_failed", &u, "unknown user"); }).await;
            return err(StatusCode::UNAUTHORIZED, "invalid username or password");
        }
        Err(e) => return db_err(e),
    };
    let hash: String = row.get("password_hash");
    if !util::verify_password(&req.password, &hash) {
        if let Some(resp) =
            ldap_login_flow(&state, &ip, &headers, &req.username, &req.password).await
        {
            return resp;
        }
        record_failure(&state, &attempt_key).await;
        let (u, i) = (req.username.clone(), ip.clone());
        store::with_audit_ctx(u.clone(), i, async { state.audit("login_failed", &u, "bad password"); }).await;
        return err(StatusCode::UNAUTHORIZED, "invalid username or password");
    }
    if row.get::<bool, _>("disabled") {
        return err(StatusCode::FORBIDDEN, "account is disabled");
    }
    if row.get::<bool, _>("totp_enabled") {
        let secret: Option<String> = row.get("totp_secret");
        let last_step: Option<i64> = row.try_get("totp_last_step").ok().flatten();
        let mut code_ok = false;
        if let (Some(secret), Some(code)) = (&secret, &req.totp_code) {
            if let Some(step) = auth::totp_verify_step(secret, code, last_step) {
                code_ok = true;
                let uid: i32 = row.get("id");
                let _ = sqlx::query("UPDATE admin_users SET totp_last_step=$1 WHERE id=$2")
                    .bind(step)
                    .bind(uid)
                    .execute(&state.db)
                    .await;
            }
        }
        if !code_ok {
            if let Some(code) = req.totp_code.as_deref() {
                let uid: i32 = row.get("id");
                let list: Vec<String> = row
                    .try_get::<Option<Value>, _>("totp_recovery_codes")
                    .ok()
                    .flatten()
                    .and_then(|v| {
                        v.as_array().map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.as_str().map(str::to_string))
                                .collect()
                        })
                    })
                    .unwrap_or_default();
                let digest = recovery_code_hash(code);
                if let Some(idx) = list.iter().position(|h| h == &digest) {
                    let mut remaining = list.clone();
                    remaining.remove(idx);
                    let _ = sqlx::query(
                        "UPDATE admin_users SET totp_recovery_codes=$1 WHERE id=$2",
                    )
                    .bind(json!(remaining))
                    .bind(uid)
                    .execute(&state.db)
                    .await;
                    code_ok = true;
                }
            }
        }
        if !code_ok {
            if req.totp_code.is_some() {
                record_failure(&state, &attempt_key).await;
            }
            return err(StatusCode::UNAUTHORIZED, "totp_required: two-factor code required or invalid");
        }
    }
    let _ = sqlx::query("DELETE FROM login_attempts WHERE key=$1")
        .bind(&attempt_key)
        .execute(&state.db)
        .await;
    let user_id: i32 = row.get("id");
    let username: String = row.get("username");
    let role: String = row.get("role");
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    match auth::create_session_ctx(&state, user_id, &ip, user_agent).await {
        Ok(token) => {
            let (u, i) = (username.clone(), ip);
            store::with_audit_ctx(u.clone(), i, async { state.audit("login", &u, ""); }).await;
            ok(json!({"token": token, "user": {"id": user_id, "username": username, "role": role}}))
        }
        Err(e) => any_err(e),
    }
}

fn ldap_escape_filter(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        match c {
            '\\' => out.push_str("\\5c"),
            '*' => out.push_str("\\2a"),
            '(' => out.push_str("\\28"),
            ')' => out.push_str("\\29"),
            '\0' => out.push_str("\\00"),
            _ => out.push(c),
        }
    }
    out
}

async fn ldap_login_flow(
    state: &AppState,
    ip: &str,
    headers: &HeaderMap,
    username: &str,
    password: &str,
) -> Option<Response> {
    if username.is_empty() || password.is_empty() {
        return None;
    }
    let url = state.get_setting("ldap_url").await.unwrap_or_default();
    if url.trim().is_empty() {
        return None;
    }
    let base_dn = state.get_setting("ldap_base_dn").await.unwrap_or_default();
    let bind_dn = state.get_setting("ldap_bind_dn").await.unwrap_or_default();
    let stored_pw = state.get_setting("ldap_bind_password").await.unwrap_or_default();
    let bind_pw = if stored_pw.is_empty() {
        String::new()
    } else {
        auth::decrypt_secret(&state.master_key, &stored_pw).unwrap_or(stored_pw)
    };
    let attr = state
        .get_setting("ldap_user_attr")
        .await
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| "uid".to_string());
    let filter = format!("({}={})", attr.trim(), ldap_escape_filter(username));
    let url = url.trim().to_string();
    let lookup = tokio::time::timeout(std::time::Duration::from_secs(6), async {
        use ldap3::{LdapConnAsync, Scope, SearchEntry};
        let (conn, mut ldap) = LdapConnAsync::new(&url).await.map_err(|e| format!("{}", e))?;
        ldap3::drive!(conn);
        let _ = ldap.simple_bind(&bind_dn, &bind_pw).await.map_err(|e| format!("{}", e))?.success();
        let (rs, _res) = ldap
            .search(&base_dn, Scope::Subtree, &filter, vec!["dn", "mail", "cn"])
            .await
            .map_err(|e| format!("{}", e))?
            .success()
            .map_err(|e| format!("{}", e))?;
        let entries: Vec<SearchEntry> = rs.into_iter().map(SearchEntry::construct).collect();
        let Some(entry) = entries.into_iter().next() else {
            let _ = ldap.unbind().await;
            return Ok::<Option<(String, Option<String>)>, String>(None);
        };
        let mail = entry.attrs.get("mail").and_then(|v| v.first()).cloned();
        let dn = entry.dn.clone();
        let bind_res = ldap.simple_bind(&dn, password).await.map_err(|e| format!("{}", e))?;
        let ok = bind_res.success().is_ok();
        let _ = ldap.unbind().await;
        if ok {
            Ok(Some((dn, mail)))
        } else {
            Ok(None)
        }
    })
    .await;
    let Ok(Ok(Some((dn, mail)))) = lookup else {
        return None;
    };
    // Link by LDAP DN, or create a local user on first login.
    let existing = sqlx::query("SELECT id,username,role,disabled FROM admin_users WHERE ldap_dn=$1")
        .bind(&dn)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
    let (user_id, local_name, role) = if let Some(r) = existing {
        if r.get::<bool, _>("disabled") {
            return None;
        }
        if let Some(mail) = &mail {
            let _ = sqlx::query("UPDATE admin_users SET ldap_mail=$1 WHERE id=$2")
                .bind(mail)
                .bind(r.get::<i32, _>("id"))
                .execute(&state.db)
                .await;
        }
        (
            r.get::<i32, _>("id"),
            r.get::<String, _>("username"),
            r.get::<String, _>("role"),
        )
    } else {
        let mut base: String = username
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        base = base.trim_matches(|c| c == '.' || c == '_').to_string();
        if base.is_empty() {
            base = format!("ldap_{}", &util::random_hex(4));
        }
        base.truncate(56);
        let hash = util::hash_password(&util::random_password());
        let mut created: Option<(i32, String, String)> = None;
        for attempt in 0..100 {
            let candidate = if attempt == 0 {
                base.clone()
            } else {
                format!("{}_{}", base, attempt + 1)
            };
            match sqlx::query(
                "INSERT INTO admin_users(username,password_hash,role,ldap_dn,ldap_mail) \
                 VALUES($1,$2,'user',$3,$4) RETURNING id",
            )
            .bind(&candidate)
            .bind(&hash)
            .bind(&dn)
            .bind(&mail)
            .fetch_one(&state.db)
            .await
            {
                Ok(r) => {
                    created = Some((r.get::<i32, _>("id"), candidate, "user".to_string()));
                    break;
                }
                Err(sqlx::Error::Database(db)) if db.code().as_deref() == Some("23505") => {
                    continue;
                }
                Err(_) => return None,
            }
        }
        let Some(v) = created else { return None };
        v
    };
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    match auth::create_session_ctx(state, user_id, ip, ua).await {
        Ok(token) => {
            let (u, i) = (local_name.clone(), ip.to_string());
            store::with_audit_ctx(u.clone(), i, async { state.audit("login_ldap", &u, ""); }).await;
            Some(ok(json!({
                "token": token,
                "user": {"id": user_id, "username": local_name, "role": role}
            })))
        }
        Err(e) => Some(any_err(e)),
    }
}

pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Some(token) = bearer(&headers) {
        auth::delete_session(&state, &token).await;
    }
    ok(json!({}))
}

pub async fn list_sessions(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<PageQuery>,
    headers: HeaderMap,
) -> Response {
    let current = bearer(&headers).unwrap_or_default();
    let limit = q.limit.map(|l| l.clamp(1, 200));
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM sessions WHERE user_id=$1 AND expires_at > now()",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return db_err(e),
    };
    match sqlx::query(
        "SELECT md5(token) AS id, created_at, expires_at, ip, user_agent, (token=$2) AS current \
         FROM sessions WHERE user_id=$1 AND expires_at > now() ORDER BY created_at DESC \
         LIMIT $3 OFFSET $4",
    )
    .bind(user.id)
    .bind(&current)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => {
            let items: Vec<Value> = rows
                .iter()
                .map(|r| {
                    json!({
                        "id": r.get::<String,_>("id"),
                        "created_at": util::iso8601(r.get("created_at")),
                        "expires_at": util::iso8601(r.get("expires_at")),
                        "ip": r.get::<String,_>("ip"),
                        "user_agent": r.get::<String,_>("user_agent"),
                        "current": r.get::<bool,_>("current"),
                    })
                })
                .collect();
            match limit {
                Some(limit) => ok(json!({
                    "items": items,
                    "total": total,
                    "limit": limit,
                    "offset": offset,
                })),
                None => ok(Value::Array(items)),
            }
        }
        Err(e) => db_err(e),
    }
}

pub async fn revoke_session(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<String>,
) -> Response {
    match sqlx::query("DELETE FROM sessions WHERE md5(token)=$1 AND user_id=$2")
        .bind(&id)
        .bind(user.id)
        .execute(&state.db)
        .await
    {
        Ok(r) if r.rows_affected() > 0 => {
            state.audit("session_revoke", &id, "");
            ok(json!({}))
        }
        Ok(_) => err(StatusCode::NOT_FOUND, "session not found"),
        Err(e) => db_err(e),
    }
}

fn recovery_code_hash(code: &str) -> String {
    use sha2::{Digest as _, Sha256};
    let normalized: String = code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_uppercase();
    hex::encode(Sha256::digest(normalized.as_bytes()))
}

fn generate_recovery_codes() -> (Vec<String>, Vec<String>) {
    use rand::RngCore;
    const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut codes = Vec::new();
    let mut hashes = Vec::new();
    for _ in 0..8 {
        let mut raw = [0u8; 10];
        rand::thread_rng().fill_bytes(&mut raw);
        let chars: Vec<char> = raw
            .iter()
            .map(|b| CHARS[(*b as usize) % CHARS.len()] as char)
            .collect();
        let code = format!(
            "{}-{}",
            chars[..5].iter().collect::<String>(),
            chars[5..].iter().collect::<String>()
        );
        hashes.push(recovery_code_hash(&code));
        codes.push(code);
    }
    (codes, hashes)
}

pub async fn me(State(state): State<AppState>, Extension(user): Extension<UserInfo>) -> Response {
    let totp_enabled: bool = sqlx::query_scalar("SELECT totp_enabled FROM admin_users WHERE id=$1")
        .bind(user.id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .unwrap_or(false);
    ok(json!({"id": user.id, "username": user.username, "role": user.role, "totp_enabled": totp_enabled}))
}

#[derive(Deserialize)]
pub struct ChangePasswordReq {
    old_password: String,
    new_password: String,
}

pub async fn change_password(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    headers: HeaderMap,
    Json(req): Json<ChangePasswordReq>,
) -> Response {
    if req.new_password.len() < 6 {
        return err(StatusCode::BAD_REQUEST, "new password must be at least 6 characters");
    }
    let row = sqlx::query("SELECT password_hash FROM admin_users WHERE id=$1")
        .bind(user.id)
        .fetch_optional(&state.db)
        .await;
    let hash: String = match row {
        Ok(Some(r)) => r.get("password_hash"),
        Ok(None) => return err(StatusCode::UNAUTHORIZED, "user not found"),
        Err(e) => return db_err(e),
    };
    if !util::verify_password(&req.old_password, &hash) {
        return err(StatusCode::BAD_REQUEST, "old password is incorrect");
    }
    let new_hash = util::hash_password(&req.new_password);
    if let Err(e) = sqlx::query("UPDATE admin_users SET password_hash=$1 WHERE id=$2")
        .bind(&new_hash)
        .bind(user.id)
        .execute(&state.db)
        .await
    {
        return db_err(e);
    }
    // Invalidate other sessions (keep the current one).
    state.audit("change_password", &user.username, "");
    let current = bearer(&headers).unwrap_or_default();
    let _ = sqlx::query("DELETE FROM sessions WHERE user_id=$1 AND token<>$2")
        .bind(user.id)
        .bind(&current)
        .execute(&state.db)
        .await;
    ok(json!({}))
}

// ---------- stats / buckets ----------

pub async fn stats(State(state): State<AppState>, Extension(user): Extension<UserInfo>) -> Response {
    // Always scoped to the signed-in user's own buckets, objects and keys.
    let row = sqlx::query(
        "SELECT (SELECT count(*) FROM buckets WHERE owner_id=$1) AS buckets, \
                (SELECT count(*) FROM objects o JOIN buckets b ON b.name=o.bucket \
                  WHERE b.owner_id=$1 AND NOT o.is_delete_marker) AS objects, \
                (SELECT coalesce(sum(o.size),0)::bigint FROM objects o JOIN buckets b ON b.name=o.bucket \
                  WHERE b.owner_id=$1 AND NOT o.is_delete_marker) AS total_bytes, \
                (SELECT count(*) FROM access_keys WHERE user_id=$1) AS access_keys, \
                (SELECT quota_bytes FROM admin_users WHERE id=$1) AS quota_bytes",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await;
    match row {
        Ok(r) => ok(json!({
            "buckets": r.get::<i64,_>("buckets"),
            "objects": r.get::<i64,_>("objects"),
            "total_bytes": r.get::<i64,_>("total_bytes"),
            "access_keys": r.get::<i64,_>("access_keys"),
            "quota_bytes": r.try_get::<Option<i64>,_>("quota_bytes").ok().flatten(),
        })),
        Err(e) => db_err(e),
    }
}

#[derive(Deserialize)]
pub struct ListBucketsQuery {
    limit: Option<i64>,
    offset: Option<i64>,
    search: Option<String>,
}

pub async fn list_buckets(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<ListBucketsQuery>,
) -> Response {
    let rows = sqlx::query(
        "SELECT b.name, b.created_at, b.versioning, coalesce(u.username,'') AS owner, \
                b.quota_bytes, b.quota_objects, b.encryption, \
                count(o.key) AS object_count, coalesce(sum(o.size),0)::bigint AS total_bytes \
         FROM buckets b \
         LEFT JOIN admin_users u ON u.id=b.owner_id \
         LEFT JOIN objects o ON o.bucket=b.name AND NOT o.is_delete_marker \
         WHERE $1 OR b.owner_id=$2 \
         GROUP BY b.name, b.created_at, b.versioning, u.username, b.quota_bytes, b.quota_objects, b.encryption ORDER BY b.name",
    )
    .bind(user.is_admin())
    .bind(user.id)
    .fetch_all(&state.db)
    .await;
    match rows {
        Ok(rows) => {
            let needle = q.search.unwrap_or_default().trim().to_lowercase();
            let items: Vec<Value> = rows
                .iter()
                .filter(|r| policy_allows(&user, "s3:ListBucket", &r.get::<String, _>("name"), None))
                .filter(|r| {
                    if needle.is_empty() {
                        return true;
                    }
                    let name = r.get::<String, _>("name").to_lowercase();
                    let owner = r.get::<String, _>("owner").to_lowercase();
                    name.contains(&needle) || owner.contains(&needle)
                })
                .map(|r| {
                    json!({
                        "name": r.get::<String,_>("name"),
                        "created_at": util::iso8601(r.get("created_at")),
                        "object_count": r.get::<i64,_>("object_count"),
                        "total_bytes": r.get::<i64,_>("total_bytes"),
                        "owner": r.get::<String,_>("owner"),
                        "versioning": r.get::<String,_>("versioning"),
                        "quota_bytes": r.try_get::<Option<i64>,_>("quota_bytes").ok().flatten(),
                        "quota_objects": r.try_get::<Option<i64>,_>("quota_objects").ok().flatten(),
                        "encryption": r.try_get::<bool,_>("encryption").unwrap_or(false),
                    })
                })
                .collect();
            let total = items.len() as i64;
            match q.limit {
                Some(limit) => {
                    let limit = limit.clamp(1, 200) as usize;
                    let offset = q.offset.unwrap_or(0).max(0) as usize;
                    let page: Vec<Value> = items.into_iter().skip(offset).take(limit).collect();
                    ok(json!({
                        "items": page,
                        "total": total,
                        "limit": limit,
                        "offset": offset,
                    }))
                }
                None => ok(Value::Array(items)),
            }
        }
        Err(e) => db_err(e),
    }
}

#[derive(Deserialize)]
pub struct CreateBucketReq {
    name: String,
}

pub async fn create_bucket(State(state): State<AppState>, Extension(user): Extension<UserInfo>, Json(req): Json<CreateBucketReq>) -> Response {
    if let Err(resp) = check_iam(&user, "s3:CreateBucket", &req.name, None) {
        return resp;
    }
    if !util::valid_bucket_name(&req.name) || req.name == "metrics" {
        return err(
            StatusCode::BAD_REQUEST,
            "invalid bucket name: 3-63 chars, lowercase letters/digits/hyphen/dot, start/end alphanumeric (api/assets/health/metrics are reserved)",
        );
    }
    match sqlx::query("INSERT INTO buckets(name,owner_id) VALUES($1,$2)")
        .bind(&req.name)
        .bind(user.id)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.invalidate_aggregates().await;
            state.audit("bucket_create", &req.name, "");
            ok(json!({"name": req.name}))
        }
        Err(sqlx::Error::Database(db)) if db.code().as_deref() == Some("23505") => {
            err(StatusCode::CONFLICT, "bucket already exists")
        }
        Err(e) => db_err(e),
    }
}

pub async fn delete_bucket(State(state): State<AppState>, Extension(user): Extension<UserInfo>, Path(name): Path<String>) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:DeleteBucket", None).await {
        return resp;
    }
    let count: i64 = match sqlx::query(
        "SELECT (SELECT count(*) FROM objects WHERE bucket=$1) + \
                (SELECT count(*) FROM object_versions WHERE bucket=$1) AS c",
    )
        .bind(&name)
        .fetch_one(&state.db)
        .await
    {
        Ok(r) => r.get("c"),
        Err(e) => return db_err(e),
    };
    if count > 0 {
        return err(StatusCode::CONFLICT, "bucket is not empty");
    }
    // Clean pending multipart uploads for this bucket.
    if let Ok(rows) = sqlx::query("SELECT upload_id FROM multipart_uploads WHERE bucket=$1")
        .bind(&name)
        .fetch_all(&state.db)
        .await
    {
        for r in rows {
            let id: String = r.get("upload_id");
            let _ = tokio::fs::remove_dir_all(state.upload_tmp_dir(&id)).await;
        }
    }
    let _ = sqlx::query("DELETE FROM multipart_uploads WHERE bucket=$1")
        .bind(&name)
        .execute(&state.db)
        .await;
    match sqlx::query("DELETE FROM buckets WHERE name=$1")
        .bind(&name)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.audit("bucket_delete", &name, "");
            let _ = tokio::fs::remove_dir_all(std::path::Path::new(&state.storage_prefix()).join(&name)).await;
        let _ = tokio::fs::remove_dir_all(state.data_dir.join("objects").join(&name)).await;
            state.invalidate_aggregates().await;
            ok(json!({}))
        }
        Err(e) => db_err(e),
    }
}

// ---------- objects ----------

#[derive(Deserialize)]
pub struct ListObjectsQuery {
    prefix: Option<String>,
    search: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn list_objects(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<ListObjectsQuery>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:ListBucket", None).await {
        return resp;
    }
    let prefix = q.prefix.unwrap_or_default();
    let search = q.search.unwrap_or_default();
    let rows = if !search.is_empty() {
        sqlx::query(
            "SELECT key,size,etag,content_type,updated_at,storage_class,restore_until,acl FROM objects \
             WHERE bucket=$1 AND NOT is_delete_marker AND key ILIKE $2 ESCAPE '\\' ORDER BY key",
        )
        .bind(&name)
        .bind(format!("%{}%", util::like_escape(&search)))
        .fetch_all(&state.db)
        .await
    } else {
        sqlx::query(
            "SELECT key,size,etag,content_type,updated_at,storage_class,restore_until,acl FROM objects \
             WHERE bucket=$1 AND NOT is_delete_marker AND key LIKE $2 ESCAPE '\\' ORDER BY key",
        )
        .bind(&name)
        .bind(format!("{}%", util::like_escape(&prefix)))
        .fetch_all(&state.db)
        .await
    };
    let rows = match rows {
        Ok(r) => r,
        Err(e) => return db_err(e),
    };
    let mut folders: BTreeMap<String, Value> = BTreeMap::new();
    let mut objects: Vec<Value> = Vec::new();
    for r in &rows {
        let key: String = r.get("key");
        if search.is_empty() {
            let rest = &key[prefix.len()..];
            if rest.is_empty() {
                continue; // the folder placeholder itself
            }
            if let Some(idx) = rest.find('/') {
                let folder_name = &rest[..idx];
                let folder_prefix = format!("{}{}/", prefix, folder_name);
                folders.entry(folder_prefix.clone()).or_insert_with(|| {
                    json!({"name": folder_name, "prefix": folder_prefix})
                });
                continue;
            }
        }
        let obj_name = key.rsplit('/').next().unwrap_or(&key).to_string();
        objects.push(json!({
            "key": key,
            "name": obj_name,
            "size": r.get::<i64,_>("size"),
            "etag": r.get::<String,_>("etag"),
            "content_type": r.get::<String,_>("content_type"),
            "last_modified": util::iso8601(r.get("updated_at")),
            "storage_class": r.try_get::<Option<String>,_>("storage_class").ok().flatten().unwrap_or_else(|| "STANDARD".to_string()),
            "restore_until": r.try_get::<Option<chrono::DateTime<chrono::Utc>>,_>("restore_until").ok().flatten().map(util::iso8601),
            "acl": r.try_get::<Option<String>,_>("acl").ok().flatten().unwrap_or_else(|| "private".to_string()),
        }));
    }
    let folder_values = folders.into_values().collect::<Vec<_>>();
    let folder_count = folder_values.len();
    let object_count = objects.len();
    let total = (folder_count + object_count) as i64;
    match q.limit {
        Some(limit) => {
            let limit = limit.clamp(1, 200) as usize;
            let offset = q.offset.unwrap_or(0).max(0) as usize;
            let page_folders = if offset < folder_count {
                folder_values[offset..folder_count.min(offset + limit)].to_vec()
            } else {
                Vec::new()
            };
            let remaining = limit.saturating_sub(page_folders.len());
            let obj_skip = offset.saturating_sub(folder_count);
            let page_objects = if remaining > 0 && obj_skip < object_count {
                objects[obj_skip..object_count.min(obj_skip + remaining)].to_vec()
            } else {
                Vec::new()
            };
            ok(json!({
                "prefix": prefix,
                "folders": page_folders,
                "objects": page_objects,
                "total": total,
                "folder_count": folder_count,
                "object_count": object_count,
                "limit": limit,
                "offset": offset,
            }))
        }
        None => ok(json!({
            "prefix": prefix,
            "folders": folder_values,
            "objects": objects,
        })),
    }
}

#[derive(Deserialize)]
pub struct FolderReq {
    prefix: String,
}

pub async fn create_folder(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<FolderReq>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:PutObject", Some(&format!("{}/", req.prefix.trim_matches('/')))).await {
        return resp;
    }
    let mut prefix = req.prefix.trim_start_matches('/').to_string();
    if prefix.is_empty() {
        return err(StatusCode::BAD_REQUEST, "prefix is required");
    }
    if !prefix.ends_with('/') {
        prefix.push('/');
    }
    match state.get_object_meta(&name, &prefix).await {
        Ok(Some(_)) => return ok(json!({})), // already exists, keep it
        Ok(None) => {}
        Err(e) => return db_err(e),
    }
    let empty = futures::stream::empty::<Result<axum::body::Bytes, std::io::Error>>();
    let (tmp, size, etag) = match store::stream_to_temp(&state, empty).await {
        Ok(v) => v,
        Err(e) => return any_err(e),
    };
    match state
        .finalize_object(&name, &prefix, &tmp, size, &etag, "application/x-directory", &json!({}))
        .await
    {
        Ok(_) => {
            state.audit("folder_create", &format!("{}/{}", name, prefix), "");
            ok(json!({}))
        }
        Err(e) => any_err(e),
    }
}

#[derive(Deserialize)]
pub struct KeyQuery {
    key: Option<String>,
    version_id: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn object_info(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
) -> Response {
    let Some(key) = q.key.filter(|k| !k.is_empty()) else {
        return err(StatusCode::BAD_REQUEST, "key is required");
    };
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:GetObject", Some(&key)).await {
        return resp;
    }
    match state.get_object_meta(&name, &key).await {
        Ok(Some(m)) => ok(json!({
            "key": m.key, "size": m.size, "etag": m.etag,
            "content_type": m.content_type,
            "last_modified": util::iso8601(m.updated_at),
            "metadata": m.metadata,
            "version_id": m.version_id,
            "tags": m.tags,
            "retain_until": m.retain_until.map(util::iso8601),
            "legal_hold": m.legal_hold,
            "encrypted": m.encrypted,
            "storage_class": m.storage_class,
            "restore_until": m.restore_until.map(util::iso8601),
            "acl": m.acl,
        })),
        Ok(None) => err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => db_err(e),
    }
}

pub fn parse_range_header(value: &str, size: i64) -> Option<(i64, i64)> {
    let spec = value.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        let suffix: i64 = end_s.parse().ok()?;
        if suffix <= 0 || size == 0 {
            return None;
        }
        Some(((size - suffix).max(0), size - 1))
    } else {
        let start: i64 = start_s.parse().ok()?;
        if start >= size {
            return None;
        }
        let end: i64 = if end_s.is_empty() {
            size - 1
        } else {
            end_s.parse::<i64>().ok()?.min(size - 1)
        };
        if end < start {
            return None;
        }
        Some((start, end))
    }
}

/// Stream an object inline or as attachment, honoring Range (decrypt-aware).
pub async fn serve_object(
    state: &AppState,
    meta: &store::ObjectMeta,
    headers: &HeaderMap,
    inline: bool,
) -> Response {
    if meta.is_glacier_locked() {
        return glacier_err(meta);
    }
    let filename = meta.key.rsplit('/').next().unwrap_or(&meta.key);
    let disposition = format!(
        "{}; filename*=UTF-8''{}",
        if inline { "inline" } else { "attachment" },
        util::aws_uri_encode(filename, true)
    );
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_range_header(v, meta.size));
    if headers.contains_key(header::RANGE) && range.is_none() && meta.size > 0 {
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{}", meta.size))
            .body(Body::empty())
            .unwrap();
    }
    let stream = match state.object_body_stream(meta, range).await {
        Ok(s) => store::throttled_download_stream(state, s).await,
        Err(e) => return any_err(e),
    };
    let (status, len) = match range {
        Some((a, b)) => (StatusCode::PARTIAL_CONTENT, b - a + 1),
        None => (StatusCode::OK, meta.size),
    };
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, &meta.content_type)
        .header(header::CONTENT_LENGTH, len)
        .header(header::CONTENT_DISPOSITION, disposition)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ETAG, format!("\"{}\"", meta.etag));
    if let Some((a, b)) = range {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", a, b, meta.size));
    }
    builder.body(Body::from_stream(stream)).unwrap()
}

pub async fn download(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
    headers: HeaderMap,
) -> Response {
    let Some(key) = q.key.filter(|k| !k.is_empty()) else {
        return err(StatusCode::BAD_REQUEST, "key is required");
    };
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:GetObject", Some(&key)).await {
        return resp;
    }
    let meta = match &q.version_id {
        Some(vid) => match state.get_object_version(&name, &key, vid).await {
            Ok(Some(m)) if !m.is_delete_marker => m,
            Ok(_) => return err(StatusCode::NOT_FOUND, "object version not found"),
            Err(e) => return db_err(e),
        },
        None => match state.get_object_meta(&name, &key).await {
            Ok(Some(m)) => m,
            Ok(None) => return err(StatusCode::NOT_FOUND, "object not found"),
            Err(e) => return db_err(e),
        },
    };
    serve_object(&state, &meta, &headers, false).await
}

pub async fn upload(State(state): State<AppState>, Extension(user): Extension<UserInfo>, Path(name): Path<String>, req: Request) -> Response {
    if let Err(resp) = authorize_bucket(&state, &user, &name).await {
        return resp;
    }
    let query_key = req
        .uri()
        .query()
        .and_then(|q| {
            q.split('&').find_map(|pair| {
                pair.split_once('=').and_then(|(k, v)| {
                    if k == "key" {
                        Some(util::percent_decode(v, true))
                    } else {
                        None
                    }
                })
            })
        })
        .filter(|k| !k.is_empty());
    let content_type_header = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let (key, content_type, tmp, size, etag) = if content_type_header.starts_with("multipart/form-data") {
        let mut multipart = match Multipart::from_request(req, &state).await {
            Ok(m) => m,
            Err(e) => return err(StatusCode::BAD_REQUEST, &format!("multipart: {}", e)),
        };
        let mut found = None;
        loop {
            match multipart.next_field().await {
                Ok(Some(field)) => {
                    if field.name() == Some("file") {
                        let filename = field.file_name().map(|s| s.to_string());
                        let ct = field
                            .content_type()
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| "application/octet-stream".to_string());
                        let stream = futures::stream::try_unfold(field, |mut f| async move {
                            match f.chunk().await {
                                Ok(Some(bytes)) => Ok(Some((bytes, f))),
                                Ok(None) => Ok(None),
                                Err(e) => Err(e),
                            }
                        });
                        match store::stream_to_temp(&state, Box::pin(stream)).await {
                            Ok((tmp, size, etag)) => {
                                found = Some((filename, ct, tmp, size, etag));
                                break;
                            }
                            Err(e) => return any_err(e),
                        }
                    }
                }
                Ok(None) => break,
                Err(e) => return err(StatusCode::BAD_REQUEST, &format!("multipart: {}", e)),
            }
        }
        match found {
            Some((filename, ct, tmp, size, etag)) => {
                let key = query_key.or(filename).unwrap_or_default();
                (key, ct, tmp, size, etag)
            }
            None => return err(StatusCode::BAD_REQUEST, "multipart field 'file' is required"),
        }
    } else {
        let ct = if content_type_header.is_empty() {
            "application/octet-stream".to_string()
        } else {
            content_type_header.clone()
        };
        let stream = req.into_body().into_data_stream();
        match store::stream_to_temp(&state, stream).await {
            Ok((tmp, size, etag)) => (query_key.unwrap_or_default(), ct, tmp, size, etag),
            Err(e) => return any_err(e),
        }
    };

    if key.is_empty() {
        let _ = tokio::fs::remove_file(&tmp).await;
        return err(StatusCode::BAD_REQUEST, "key is required (query ?key= or multipart filename)");
    }
    if let Err(resp) = check_iam(&user, "s3:PutObject", &name, Some(&key)) {
        let _ = tokio::fs::remove_file(&tmp).await;
        return resp;
    }
    match state.finalize_object(&name, &key, &tmp, size, &etag, &content_type, &json!({})).await {
        Ok(m) => {
            state.audit("object_put", &format!("{}/{}", name, m.key), &format!("{} bytes", m.size));
            ok(json!({"key": m.key, "size": m.size, "etag": m.etag}))
        }
        Err(e) => any_err(e),
    }
}

pub async fn delete_object(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
) -> Response {
    let Some(key) = q.key.filter(|k| !k.is_empty()) else {
        return err(StatusCode::BAD_REQUEST, "key is required");
    };
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:DeleteObject", Some(&key)).await {
        return resp;
    }
    match state.delete_object(&name, &key).await {
        Ok(out) if out.existed => {
            state.audit("object_delete", &format!("{}/{}", name, key), "");
            ok(json!({}))
        }
        Ok(_) => err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => any_err(e),
    }
}

#[derive(Deserialize)]
pub struct MoveCopyReq {
    from: String,
    to: String,
}

pub async fn move_object(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<MoveCopyReq>,
) -> Response {
    if req.from.is_empty() || req.to.is_empty() {
        return err(StatusCode::BAD_REQUEST, "from and to are required");
    }
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:DeleteObject", Some(&req.from)).await {
        return resp;
    }
    if let Err(resp) = check_iam(&user, "s3:PutObject", &name, Some(&req.to)) {
        return resp;
    }
    if req.from == req.to {
        return ok(json!({}));
    }
    match state.get_object_meta(&name, &req.from).await {
        Ok(Some(_)) => {}
        Ok(None) => return err(StatusCode::NOT_FOUND, "source object not found"),
        Err(e) => return db_err(e),
    }
    // Pointer + all version rows move; an existing destination (including
    // its versions) is purged permanently first.
    match state.move_object_key(&name, &req.from, &req.to).await {
        Ok(()) => {
            state.audit("object_move", &format!("{}/{}", name, req.from), &req.to);
            ok(json!({}))
        }
        Err(e) => any_err(e),
    }
}

pub async fn copy_object(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<MoveCopyReq>,
) -> Response {
    if req.from.is_empty() || req.to.is_empty() {
        return err(StatusCode::BAD_REQUEST, "from and to are required");
    }
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:GetObject", Some(&req.from)).await {
        return resp;
    }
    if let Err(resp) = check_iam(&user, "s3:PutObject", &name, Some(&req.to)) {
        return resp;
    }
    let meta = match state.get_object_meta(&name, &req.from).await {
        Ok(Some(m)) => m,
        Ok(None) => return err(StatusCode::NOT_FOUND, "source object not found"),
        Err(e) => return db_err(e),
    };
    if meta.is_glacier_locked() {
        return glacier_err(&meta);
    }
    let (tmp, size, md5) = match state.copy_object_to_temp(&meta).await {
        Ok(v) => v,
        Err(e) => return any_err(e),
    };
    let opts = store::FinalizeOpts {
        tags: Some(meta.tags.clone()),
        storage_class: Some(meta.storage_class.clone()),
        restore_until: meta.restore_until,
        acl: Some(meta.acl.clone()),
        ..Default::default()
    };
    match state
        .finalize_object_ex(&name, &req.to, &tmp, size, &md5, &meta.content_type, &meta.metadata, &opts)
        .await
    {
        Ok(_) => {
            state.audit("object_copy", &format!("{}/{}", name, req.from), &req.to);
            ok(json!({}))
        }
        Err(e) => any_err(e),
    }
}

// ---------- REST multipart ----------

#[derive(Deserialize)]
pub struct MultipartInitReq {
    key: String,
    content_type: Option<String>,
    storage_class: Option<String>,
    acl: Option<String>,
}

pub async fn multipart_init(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<MultipartInitReq>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:PutObject", Some(&req.key)).await {
        return resp;
    }
    if req.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    let storage_class = match req.storage_class.as_deref() {
        None => "STANDARD".to_string(),
        Some(v) if v.eq_ignore_ascii_case("STANDARD") => "STANDARD".to_string(),
        Some(v) if v.eq_ignore_ascii_case("GLACIER") => "GLACIER".to_string(),
        Some(_) => return err(StatusCode::BAD_REQUEST, "storage_class must be STANDARD or GLACIER"),
    };
    let acl = match req.acl.as_deref() {
        None => "private".to_string(),
        Some(v @ ("private" | "public-read" | "public-read-write")) => v.to_string(),
        Some(_) => return err(StatusCode::BAD_REQUEST, "acl must be private, public-read or public-read-write"),
    };
    let upload_id = uuid::Uuid::new_v4().to_string();
    let ct = req.content_type.unwrap_or_else(|| "application/octet-stream".to_string());
    match sqlx::query(
        "INSERT INTO multipart_uploads(upload_id,bucket,key,content_type,metadata,user_id,storage_class,acl) VALUES($1,$2,$3,$4,'{}',$5,$6,$7)",
    )
    .bind(&upload_id)
    .bind(&name)
    .bind(&req.key)
    .bind(&ct)
    .bind(user.id)
    .bind(&storage_class)
    .bind(&acl)
    .execute(&state.db)
    .await
    {
        Ok(_) => ok(json!({"upload_id": upload_id})),
        Err(e) => db_err(e),
    }
}

async fn get_upload(
    state: &AppState,
    bucket: &str,
    upload_id: &str,
) -> Result<Option<(String, String, Value, String, String)>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT key, content_type, metadata, storage_class, acl FROM multipart_uploads WHERE upload_id=$1 AND bucket=$2",
    )
    .bind(upload_id)
    .bind(bucket)
    .fetch_optional(&state.db)
    .await?;
    Ok(row.map(|r| (
        r.get("key"),
        r.get("content_type"),
        r.get("metadata"),
        r.try_get::<Option<String>, _>("storage_class").ok().flatten().unwrap_or_else(|| "STANDARD".to_string()),
        r.try_get::<Option<String>, _>("acl").ok().flatten().unwrap_or_else(|| "private".to_string()),
    )))
}

pub async fn multipart_put_part(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path((name, upload_id, part_number)): Path<(String, String, i32)>,
    req: Request,
) -> Response {
    if !(1..=10000).contains(&part_number) {
        return err(StatusCode::BAD_REQUEST, "part number must be 1-10000");
    }
    if let Err(resp) = authorize_bucket(&state, &user, &name).await {
        return resp;
    }
    match get_upload(&state, &name, &upload_id).await {
        Ok(Some((key, _, _, _, _))) => {
            if let Err(resp) = check_iam(&user, "s3:PutObject", &name, Some(&key)) {
                return resp;
            }
        }
        Ok(None) => return err(StatusCode::NOT_FOUND, "upload not found"),
        Err(e) => return db_err(e),
    }
    let stream = req.into_body().into_data_stream();
    let (tmp, size, etag) = match store::stream_to_temp(&state, stream).await {
        Ok(v) => v,
        Err(e) => return any_err(e),
    };
    let dir = state.upload_tmp_dir(&upload_id);
    if let Err(e) = tokio::fs::create_dir_all(&dir).await {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &format!("mkdir: {}", e));
    }
    let part_path = dir.join(format!("{}.part", part_number));
    if tokio::fs::rename(&tmp, &part_path).await.is_err() {
        if let Err(e) = tokio::fs::copy(&tmp, &part_path).await {
            return err(StatusCode::INTERNAL_SERVER_ERROR, &format!("store part: {}", e));
        }
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    let rel = format!("tmp/uploads/{}/{}.part", upload_id, part_number);
    match sqlx::query(
        "INSERT INTO multipart_parts(upload_id,part_number,etag,size,storage_path) VALUES($1,$2,$3,$4,$5) \
         ON CONFLICT(upload_id,part_number) DO UPDATE SET etag=EXCLUDED.etag,size=EXCLUDED.size,storage_path=EXCLUDED.storage_path",
    )
    .bind(&upload_id)
    .bind(part_number)
    .bind(&etag)
    .bind(size)
    .bind(&rel)
    .execute(&state.db)
    .await
    {
        Ok(_) => ok(json!({"part_number": part_number, "etag": etag, "size": size})),
        Err(e) => db_err(e),
    }
}

pub async fn multipart_list_parts(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path((name, upload_id)): Path<(String, String)>,
) -> Response {
    if let Err(resp) = authorize_bucket(&state, &user, &name).await {
        return resp;
    }
    match get_upload(&state, &name, &upload_id).await {
        Ok(Some((key, _, _, _, _))) => {
            if let Err(resp) = check_iam(&user, "s3:GetObject", &name, Some(&key)) {
                return resp;
            }
        }
        Ok(None) => return err(StatusCode::NOT_FOUND, "upload not found"),
        Err(e) => return db_err(e),
    }
    match sqlx::query(
        "SELECT part_number,etag,size FROM multipart_parts WHERE upload_id=$1 ORDER BY part_number",
    )
    .bind(&upload_id)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(Value::Array(
            rows.iter()
                .map(|r| {
                    json!({
                        "part_number": r.get::<i32,_>("part_number"),
                        "etag": r.get::<String,_>("etag"),
                        "size": r.get::<i64,_>("size"),
                    })
                })
                .collect(),
        )),
        Err(e) => db_err(e),
    }
}

pub async fn multipart_complete(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path((name, upload_id)): Path<(String, String)>,
) -> Response {
    if let Err(resp) = authorize_bucket(&state, &user, &name).await {
        return resp;
    }
    let (key, content_type, metadata, storage_class, acl) = match get_upload(&state, &name, &upload_id).await {
        Ok(Some(v)) => v,
        Ok(None) => return err(StatusCode::NOT_FOUND, "upload not found"),
        Err(e) => return db_err(e),
    };
    let rows = match sqlx::query(
        "SELECT part_number,etag,storage_path FROM multipart_parts WHERE upload_id=$1 ORDER BY part_number",
    )
    .bind(&upload_id)
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(e) => return db_err(e),
    };
    if rows.is_empty() {
        return err(StatusCode::BAD_REQUEST, "no parts uploaded");
    }
    let part_paths: Vec<_> = rows
        .iter()
        .map(|r| state.data_dir.join(r.get::<String, _>("storage_path")))
        .collect();
    let part_etags: Vec<String> = rows.iter().map(|r| r.get("etag")).collect();
    let (tmp, size, etag) = match store::assemble_parts(&state, &part_paths, &part_etags).await {
        Ok(v) => v,
        Err(e) => return any_err(e),
    };
    if let Err(resp) = check_iam(&user, "s3:PutObject", &name, Some(&key)) {
        let _ = tokio::fs::remove_file(&tmp).await;
        return resp;
    }
    let opts = store::FinalizeOpts {
        storage_class: Some(storage_class),
        acl: Some(acl),
        ..Default::default()
    };
    let result = state
        .finalize_object_ex(&name, &key, &tmp, size, &etag, &content_type, &metadata, &opts)
        .await;
    let _ = sqlx::query("DELETE FROM multipart_uploads WHERE upload_id=$1")
        .bind(&upload_id)
        .execute(&state.db)
        .await;
    let _ = tokio::fs::remove_dir_all(state.upload_tmp_dir(&upload_id)).await;
    match result {
        Ok(m) => {
            state.audit("object_put", &format!("{}/{}", name, m.key), "multipart");
            ok(json!({"key": m.key, "size": m.size, "etag": m.etag}))
        }
        Err(e) => any_err(e),
    }
}

pub async fn multipart_abort(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path((name, upload_id)): Path<(String, String)>,
) -> Response {
    if let Err(resp) = authorize_bucket(&state, &user, &name).await {
        return resp;
    }
    match get_upload(&state, &name, &upload_id).await {
        Ok(Some((key, _, _, _, _))) => {
            if let Err(resp) = check_iam(&user, "s3:AbortMultipartUpload", &name, Some(&key)) {
                return resp;
            }
        }
        Ok(None) => return err(StatusCode::NOT_FOUND, "upload not found"),
        Err(e) => return db_err(e),
    }
    let _ = sqlx::query("DELETE FROM multipart_uploads WHERE upload_id=$1")
        .bind(&upload_id)
        .execute(&state.db)
        .await;
    let _ = tokio::fs::remove_dir_all(state.upload_tmp_dir(&upload_id)).await;
    ok(json!({}))
}

// ---------- access keys ----------

pub async fn list_access_keys(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<PageQuery>,
) -> Response {
    let limit = q.limit.map(|l| l.clamp(1, 200));
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM access_keys WHERE $1 OR user_id=$2",
    )
    .bind(user.is_admin())
    .bind(user.id)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return db_err(e),
    };
    match sqlx::query(
        "SELECT k.id,k.access_key,k.description,k.created_at,k.last_used_at,k.permission,k.buckets, \
                k.expires_at,k.ip_allowlist,k.request_count, coalesce(u.username,'') AS owner \
         FROM access_keys k LEFT JOIN admin_users u ON u.id=k.user_id \
         WHERE $1 OR k.user_id=$2 ORDER BY k.id LIMIT $3 OFFSET $4",
    )
    .bind(user.is_admin())
    .bind(user.id)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => {
            let items: Vec<Value> = rows
                .iter()
                .map(|r| {
                    let last: Option<chrono::DateTime<chrono::Utc>> = r.get("last_used_at");
                    let expires: Option<chrono::DateTime<chrono::Utc>> = r.get("expires_at");
                    let buckets: Option<Value> = r.get("buckets");
                    json!({
                        "id": r.get::<i32,_>("id"),
                        "access_key": r.get::<String,_>("access_key"),
                        "description": r.get::<String,_>("description"),
                        "created_at": util::iso8601(r.get("created_at")),
                        "last_used_at": last.map(util::iso8601),
                        "expires_at": expires.map(util::iso8601),
                        "ip_allowlist": r.try_get::<Option<String>,_>("ip_allowlist").ok().flatten(),
                        "request_count": r.get::<i64,_>("request_count"),
                        "permission": r.get::<String,_>("permission"),
                        "buckets": buckets,
                        "owner": r.get::<String,_>("owner"),
                    })
                })
                .collect();
            match limit {
                Some(limit) => ok(json!({
                    "items": items,
                    "total": total,
                    "limit": limit,
                    "offset": offset,
                })),
                None => ok(Value::Array(items)),
            }
        }
        Err(e) => db_err(e),
    }
}

#[derive(Deserialize)]
pub struct CreateAccessKeyReq {
    description: Option<String>,
    permission: Option<String>,
    buckets: Option<Value>,
    expires_at: Option<String>,
    ip_allowlist: Option<String>,
}

fn generate_key_secret() -> String {
    const SECRET_CHARS: &[u8] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/+";
    use rand::RngCore;
    let mut buf = [0u8; 40];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter().map(|b| SECRET_CHARS[(*b as usize) % SECRET_CHARS.len()] as char).collect()
}

pub async fn create_access_key(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<CreateAccessKeyReq>,
) -> Response {
    let permission = req.permission.unwrap_or_else(|| "full".to_string());
    if !["full", "readonly", "readwrite"].contains(&permission.as_str()) {
        return err(StatusCode::BAD_REQUEST, "permission must be full, readonly or readwrite");
    }
    // buckets scope: null = all buckets; only meaningful for readonly/readwrite.
    let buckets_json: Option<Value> = if permission == "full" {
        None
    } else {
        match req.buckets {
            None | Some(Value::Null) => None,
            Some(Value::Array(items)) => {
                let mut names: Vec<String> = Vec::new();
                for item in &items {
                    let Some(name) = item.as_str() else {
                        return err(StatusCode::BAD_REQUEST, "buckets must be an array of bucket names");
                    };
                    // Bucket must exist and belong to the creator (admin: any).
                    match state.get_bucket(name).await {
                        Ok(Some(b)) => {
                            if !user.is_admin() && b.owner_id != Some(user.id) {
                                return err(
                                    StatusCode::BAD_REQUEST,
                                    &format!("bucket {} does not belong to you", name),
                                );
                            }
                        }
                        Ok(None) => {
                            return err(StatusCode::BAD_REQUEST, &format!("bucket {} does not exist", name))
                        }
                        Err(e) => return db_err(e),
                    }
                    names.push(name.to_string());
                }
                Some(json!(names))
            }
            Some(_) => return err(StatusCode::BAD_REQUEST, "buckets must be an array of bucket names or null"),
        }
    };
    const AK_CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let gen = |len: usize, chars: &[u8]| -> String {
        use rand::RngCore;
        let mut buf = vec![0u8; len];
        rand::thread_rng().fill_bytes(&mut buf);
        buf.iter().map(|b| chars[(*b as usize) % chars.len()] as char).collect()
    };
    let expires_at = match req.expires_at.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(raw) => match chrono::DateTime::parse_from_rfc3339(raw) {
            Ok(dt) => {
                let dt = dt.with_timezone(&chrono::Utc);
                if dt <= chrono::Utc::now() {
                    return err(StatusCode::BAD_REQUEST, "expires_at must be in the future");
                }
                Some(dt)
            }
            Err(_) => return err(StatusCode::BAD_REQUEST, "expires_at must be RFC3339 or empty"),
        },
    };
    let ip_allowlist = req
        .ip_allowlist
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.split(',')
                .map(str::trim)
                .filter(|x| !x.is_empty())
                .collect::<Vec<_>>()
                .join(",")
        })
        .filter(|s| !s.is_empty());
    if let Some(list) = &ip_allowlist {
        for item in list.split(',') {
            if !store::valid_ip_or_cidr(item) {
                return err(
                    StatusCode::BAD_REQUEST,
                    &format!("invalid ip_allowlist entry: {}", item),
                );
            }
        }
    }
    let access_key = gen(20, AK_CHARS);
    let secret_key = generate_key_secret();
    let encrypted = auth::encrypt_secret(&state.master_key, &secret_key);
    let description = req.description.unwrap_or_default();
    match sqlx::query(
        "INSERT INTO access_keys(access_key,secret_encrypted,description,user_id,permission,buckets,expires_at,ip_allowlist) \
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    )
    .bind(&access_key)
    .bind(&encrypted)
    .bind(&description)
    .bind(user.id)
    .bind(&permission)
    .bind(&buckets_json)
    .bind(expires_at)
    .bind(&ip_allowlist)
    .fetch_one(&state.db)
    .await
    {
        Ok(r) => {
            state.invalidate_aggregates().await;
            state.audit("access_key_create", &access_key, &permission);
            ok(json!({
                "id": r.get::<i32,_>("id"),
                "access_key": access_key,
                "secret_key": secret_key,
            }))
        }
        Err(e) => db_err(e),
    }
}

pub async fn rotate_access_key(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i32>,
) -> Response {
    let secret_key = generate_key_secret();
    let encrypted = auth::encrypt_secret(&state.master_key, &secret_key);
    match sqlx::query("UPDATE access_keys SET secret_encrypted=$1 WHERE id=$2 AND ($3 OR user_id=$4)")
        .bind(&encrypted)
        .bind(id)
        .bind(user.is_admin())
        .bind(user.id)
        .execute(&state.db)
        .await
    {
        Ok(r) if r.rows_affected() > 0 => {
            state.audit("access_key_rotate", &id.to_string(), "");
            ok(json!({ "id": id, "secret_key": secret_key }))
        }
        Ok(_) => err(StatusCode::NOT_FOUND, "access key not found"),
        Err(e) => db_err(e),
    }
}

pub async fn delete_access_key(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i32>,
) -> Response {
    match sqlx::query("DELETE FROM access_keys WHERE id=$1 AND ($2 OR user_id=$3)")
        .bind(id)
        .bind(user.is_admin())
        .bind(user.id)
        .execute(&state.db)
        .await
    {
        Ok(r) if r.rows_affected() > 0 => {
            state.invalidate_aggregates().await;
            state.audit("access_key_delete", &id.to_string(), "");
            ok(json!({}))
        }
        Ok(_) => err(StatusCode::NOT_FOUND, "access key not found"),
        Err(e) => db_err(e),
    }
}

// ---------- user management (admin only) ----------

#[derive(Deserialize)]
pub struct UsersQuery {
    limit: Option<i64>,
    offset: Option<i64>,
    search: Option<String>,
    role: Option<String>,
    status: Option<String>,
}

pub async fn list_users(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<UsersQuery>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let limit = q.limit.map(|l| l.clamp(1, 200));
    let offset = q.offset.unwrap_or(0).max(0);
    let search = q
        .search
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{}%", util::like_escape(&s)));
    let role = q
        .role
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s == "admin" || s == "user");
    let status = q
        .status
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s == "active" || s == "disabled");
    let filter = "($1::text IS NULL OR u.username ILIKE $1 ESCAPE '\\') \
         AND ($2::text IS NULL OR u.role=$2) \
         AND ($3::text IS NULL OR ($3='disabled' AND u.disabled) OR ($3='active' AND NOT u.disabled))";
    let total: i64 = match sqlx::query_scalar(&format!(
        "SELECT count(*) FROM admin_users u WHERE {}",
        filter
    ))
    .bind(&search)
    .bind(&role)
    .bind(&status)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return db_err(e),
    };
    let counts = match sqlx::query(
        "SELECT count(*)::bigint AS total, \
                count(*) FILTER (WHERE role='admin')::bigint AS admins, \
                count(*) FILTER (WHERE role<>'admin')::bigint AS users, \
                count(*) FILTER (WHERE disabled)::bigint AS disabled \
         FROM admin_users",
    )
    .fetch_one(&state.db)
    .await
    {
        Ok(r) => json!({
            "total": r.get::<i64, _>("total"),
            "admins": r.get::<i64, _>("admins"),
            "users": r.get::<i64, _>("users"),
            "disabled": r.get::<i64, _>("disabled"),
        }),
        Err(e) => return db_err(e),
    };
    match sqlx::query(&format!(
        "SELECT u.id,u.username,u.role,u.disabled,u.created_at,u.policy,u.quota_bytes, \
                (SELECT count(*) FROM buckets b WHERE b.owner_id=u.id) AS bucket_count, \
                (SELECT coalesce(sum(o.size),0)::bigint FROM objects o JOIN buckets b ON b.name=o.bucket \
                  WHERE b.owner_id=u.id AND NOT o.is_delete_marker) AS used_bytes \
         FROM admin_users u WHERE {} ORDER BY u.id LIMIT $4 OFFSET $5",
        filter
    ))
    .bind(&search)
    .bind(&role)
    .bind(&status)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => {
            let items: Vec<Value> = rows
                .iter()
                .map(|r| {
                    json!({
                        "id": r.get::<i32,_>("id"),
                        "username": r.get::<String,_>("username"),
                        "role": r.get::<String,_>("role"),
                        "disabled": r.get::<bool,_>("disabled"),
                        "bucket_count": r.get::<i64,_>("bucket_count"),
                        "used_bytes": r.get::<i64,_>("used_bytes"),
                        "quota_bytes": r.try_get::<Option<i64>,_>("quota_bytes").ok().flatten(),
                        "policy": r.try_get::<Option<Value>,_>("policy").ok().flatten(),
                        "created_at": util::iso8601(r.get("created_at")),
                    })
                })
                .collect();
            match limit {
                Some(limit) => ok(json!({
                    "items": items,
                    "total": total,
                    "limit": limit,
                    "offset": offset,
                    "counts": counts,
                })),
                None => ok(Value::Array(items)),
            }
        }
        Err(e) => db_err(e),
    }
}

#[derive(Deserialize)]
pub struct CreateUserReq {
    username: String,
    password: String,
    role: Option<String>,
    quota_bytes: Option<i64>,
}

fn valid_username(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

pub async fn create_user(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<CreateUserReq>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    if !valid_username(&req.username) {
        return err(StatusCode::BAD_REQUEST, "invalid username: letters/digits/_-. up to 64 chars");
    }
    if req.password.len() < 6 {
        return err(StatusCode::BAD_REQUEST, "password must be at least 6 characters");
    }
    let role = req.role.unwrap_or_else(|| "user".to_string());
    if !["admin", "user"].contains(&role.as_str()) {
        return err(StatusCode::BAD_REQUEST, "role must be admin or user");
    }
    if req.quota_bytes.map(|q| q < 0).unwrap_or(false) {
        return err(StatusCode::BAD_REQUEST, "quota_bytes must be >= 0 or null");
    }
    let hash = util::hash_password(&req.password);
    match sqlx::query(
        "INSERT INTO admin_users(username,password_hash,role,quota_bytes) VALUES($1,$2,$3,$4) RETURNING id",
    )
    .bind(&req.username)
    .bind(&hash)
    .bind(&role)
    .bind(req.quota_bytes)
    .fetch_one(&state.db)
    .await
    {
        Ok(r) => {
            state.audit("user_create", &req.username, &role);
            ok(json!({
                "id": r.get::<i32,_>("id"),
                "username": req.username,
                "role": role,
                "quota_bytes": req.quota_bytes,
            }))
        }
        Err(sqlx::Error::Database(db)) if db.code().as_deref() == Some("23505") => {
            err(StatusCode::CONFLICT, "username already exists")
        }
        Err(e) => db_err(e),
    }
}

#[derive(Deserialize)]
pub struct PatchUserReq {
    role: Option<String>,
    disabled: Option<bool>,
    #[serde(default, deserialize_with = "double_option")]
    quota_bytes: Option<Option<i64>>,
}

pub async fn patch_user(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i32>,
    Json(req): Json<PatchUserReq>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    if let Some(role) = &req.role {
        if !["admin", "user"].contains(&role.as_str()) {
            return err(StatusCode::BAD_REQUEST, "role must be admin or user");
        }
    }
    if let Some(Some(q)) = req.quota_bytes {
        if q < 0 {
            return err(StatusCode::BAD_REQUEST, "quota_bytes must be >= 0 or null");
        }
    }
    let target = match state.get_user(id).await {
        Ok(Some(u)) => u,
        Ok(None) => return err(StatusCode::NOT_FOUND, "user not found"),
        Err(e) => return db_err(e),
    };
    let demoting = target.is_admin() && req.role.as_deref() == Some("user");
    let disabling = req.disabled == Some(true) && !target.disabled;
    if disabling && id == user.id {
        return err(StatusCode::BAD_REQUEST, "cannot disable yourself");
    }
    if (demoting || disabling) && target.is_admin() {
        // Never leave the system without an enabled admin.
        let others: i64 = match sqlx::query(
            "SELECT count(*) AS c FROM admin_users WHERE role='admin' AND NOT disabled AND id<>$1",
        )
        .bind(id)
        .fetch_one(&state.db)
        .await
        {
            Ok(r) => r.get("c"),
            Err(e) => return db_err(e),
        };
        if others == 0 {
            return err(StatusCode::CONFLICT, "cannot demote or disable the last admin");
        }
    }
    if let Some(role) = &req.role {
        if let Err(e) = sqlx::query("UPDATE admin_users SET role=$1 WHERE id=$2")
            .bind(role)
            .bind(id)
            .execute(&state.db)
            .await
        {
            return db_err(e);
        }
    }
    if let Some(disabled) = req.disabled {
        if let Err(e) = sqlx::query("UPDATE admin_users SET disabled=$1 WHERE id=$2")
            .bind(disabled)
            .bind(id)
            .execute(&state.db)
            .await
        {
            return db_err(e);
        }
        if disabled {
            // Existing sessions die immediately.
            let _ = sqlx::query("DELETE FROM sessions WHERE user_id=$1")
                .bind(id)
                .execute(&state.db)
                .await;
        }
    }
    if let Some(quota) = req.quota_bytes {
        if let Err(e) = sqlx::query("UPDATE admin_users SET quota_bytes=$1 WHERE id=$2")
            .bind(quota)
            .bind(id)
            .execute(&state.db)
            .await
        {
            return db_err(e);
        }
    }
    state.audit(
        "user_patch",
        &target.username,
        &format!(
            "role={:?} disabled={:?} quota_bytes={:?}",
            req.role, req.disabled, req.quota_bytes
        ),
    );
    ok(json!({}))
}

#[derive(Deserialize)]
pub struct ResetPasswordReq {
    new_password: Option<String>,
}

pub async fn reset_user_password(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i32>,
    body: Option<Json<ResetPasswordReq>>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let target_name = match state.get_user(id).await {
        Ok(Some(u)) => u.username,
        Ok(None) => return err(StatusCode::NOT_FOUND, "user not found"),
        Err(e) => return db_err(e),
    };
    let password = match body.and_then(|Json(b)| b.new_password).filter(|p| !p.is_empty()) {
        Some(p) => {
            if p.len() < 6 {
                return err(StatusCode::BAD_REQUEST, "password must be at least 6 characters");
            }
            p
        }
        None => util::random_password(),
    };
    let hash = util::hash_password(&password);
    if let Err(e) = sqlx::query("UPDATE admin_users SET password_hash=$1 WHERE id=$2")
        .bind(&hash)
        .bind(id)
        .execute(&state.db)
        .await
    {
        return db_err(e);
    }
    let _ = sqlx::query("DELETE FROM sessions WHERE user_id=$1")
        .bind(id)
        .execute(&state.db)
        .await;
    state.audit("user_reset_password", &target_name, "");
    ok(json!({"password": password}))
}

pub async fn delete_user(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i32>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    if id == user.id {
        return err(StatusCode::BAD_REQUEST, "cannot delete yourself");
    }
    let target = match state.get_user(id).await {
        Ok(Some(u)) => u,
        Ok(None) => return err(StatusCode::NOT_FOUND, "user not found"),
        Err(e) => return db_err(e),
    };
    if target.is_admin() {
        let others: i64 = match sqlx::query(
            "SELECT count(*) AS c FROM admin_users WHERE role='admin' AND id<>$1",
        )
        .bind(id)
        .fetch_one(&state.db)
        .await
        {
            Ok(r) => r.get("c"),
            Err(e) => return db_err(e),
        };
        if others == 0 {
            return err(StatusCode::CONFLICT, "cannot delete the last admin");
        }
    }
    let buckets: i64 = match sqlx::query("SELECT count(*) AS c FROM buckets WHERE owner_id=$1")
        .bind(id)
        .fetch_one(&state.db)
        .await
    {
        Ok(r) => r.get("c"),
        Err(e) => return db_err(e),
    };
    if buckets > 0 {
        return err(StatusCode::CONFLICT, "user still owns buckets");
    }
    // Sessions and access keys cascade; multipart uploads keep user_id NULL.
    match sqlx::query("DELETE FROM admin_users WHERE id=$1")
        .bind(id)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.audit("user_delete", &target.username, "");
            ok(json!({}))
        }
        Err(e) => db_err(e),
    }
}

// ---------- bucket versioning / policy / lifecycle (REST) ----------

pub async fn get_versioning(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
) -> Response {
    match authorize_bucket(&state, &user, &name).await {
        Ok(b) => ok(json!({"status": b.versioning})),
        Err(resp) => resp,
    }
}

#[derive(Deserialize)]
pub struct VersioningReq {
    status: String,
}

pub async fn put_versioning(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<VersioningReq>,
) -> Response {
    let bucket = match authorize_bucket_action(&state, &user, &name, "s3:PutBucketVersioning", None).await {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    match req.status.as_str() {
        "enabled" | "suspended" => match state.set_versioning(&name, &req.status).await {
            Ok(()) => {
                state.audit("bucket_versioning_put", &name, &req.status);
                ok(json!({}))
            }
            Err(e) => any_err(e),
        },
        // Versioning can never be turned back off once enabled (S3 rule);
        // accepting "disabled" as a no-op only while it is still disabled.
        "disabled" if bucket.versioning == "disabled" => ok(json!({})),
        _ => err(
            StatusCode::BAD_REQUEST,
            "status must be enabled or suspended (versioning cannot be disabled once enabled)",
        ),
    }
}

pub async fn get_policy(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
) -> Response {
    match authorize_bucket(&state, &user, &name).await {
        Ok(b) => ok(json!({"policy": b.policy})),
        Err(resp) => resp,
    }
}

#[derive(Deserialize)]
pub struct PolicyReq {
    policy: Value,
}

pub async fn put_policy(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<PolicyReq>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:PutBucketPolicy", None).await {
        return resp;
    }
    if let Err(msg) = store::validate_policy(&req.policy) {
        return err(StatusCode::BAD_REQUEST, &format!("invalid policy: {}", msg));
    }
    match sqlx::query("UPDATE buckets SET policy=$1 WHERE name=$2")
        .bind(&req.policy)
        .bind(&name)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.audit("bucket_policy_put", &name, "");
            ok(json!({}))
        }
        Err(e) => db_err(e),
    }
}

pub async fn delete_policy(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:DeleteBucketPolicy", None).await {
        return resp;
    }
    match sqlx::query("UPDATE buckets SET policy=NULL WHERE name=$1")
        .bind(&name)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.audit("bucket_policy_delete", &name, "");
            ok(json!({}))
        }
        Err(e) => db_err(e),
    }
}

pub async fn get_lifecycle(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
) -> Response {
    match authorize_bucket(&state, &user, &name).await {
        Ok(b) => {
            let rules: Vec<Value> = b
                .lifecycle
                .as_ref()
                .map(|v| {
                    store::parse_lifecycle_rules(v)
                        .iter()
                        .map(|r| r.to_json())
                        .collect()
                })
                .unwrap_or_default();
            ok(json!({"rules": rules}))
        }
        Err(resp) => resp,
    }
}

#[derive(Deserialize)]
pub struct LifecycleReq {
    rules: Value,
}

pub async fn put_lifecycle(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<LifecycleReq>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:PutLifecycleConfiguration", None).await {
        return resp;
    }
    let rules = match store::validate_lifecycle_rules(&req.rules) {
        Ok(r) => r,
        Err(msg) => return err(StatusCode::BAD_REQUEST, &format!("invalid lifecycle rules: {}", msg)),
    };
    let stored = if rules.is_empty() {
        None
    } else {
        Some(Value::Array(rules.iter().map(|r| r.to_json()).collect()))
    };
    match sqlx::query("UPDATE buckets SET lifecycle=$1 WHERE name=$2")
        .bind(&stored)
        .bind(&name)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.audit("bucket_lifecycle_put", &name, "");
            ok(json!({}))
        }
        Err(e) => db_err(e),
    }
}

pub async fn delete_lifecycle(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:PutLifecycleConfiguration", None).await {
        return resp;
    }
    match sqlx::query("UPDATE buckets SET lifecycle=NULL WHERE name=$1")
        .bind(&name)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.audit("bucket_lifecycle_delete", &name, "");
            ok(json!({}))
        }
        Err(e) => db_err(e),
    }
}

pub async fn run_lifecycle(State(state): State<AppState>, Extension(user): Extension<UserInfo>) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    match state.run_lifecycle().await {
        Ok((expired_objects, aborted_multipart, expired_versions, transitioned_objects)) => ok(json!({
            "expired_objects": expired_objects,
            "aborted_multipart": aborted_multipart,
            "expired_versions": expired_versions,
            "transitioned_objects": transitioned_objects,
        })),
        Err(e) => any_err(e),
    }
}

// ---------- object versions (REST) ----------

pub async fn list_versions(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:ListBucketVersions", None).await {
        return resp;
    }
    let key = q.key.filter(|k| !k.is_empty());
    match state.list_versions(&name, key.as_deref()).await {
        Ok(versions) => {
            let items: Vec<Value> = versions
                .iter()
                .map(|v| {
                    json!({
                        "key": v.key,
                        "version_id": v.version_id,
                        "size": v.size,
                        "etag": v.etag,
                        "last_modified": util::iso8601(v.updated_at),
                        "is_latest": v.is_latest,
                        "is_delete_marker": v.is_delete_marker,
                        "storage_class": v.storage_class,
                        "restore_until": v.restore_until.map(util::iso8601),
                        "acl": v.acl,
                    })
                })
                .collect();
            // Paginated shape only when limit is given; plain array otherwise.
            match q.limit {
                Some(limit) => {
                    let limit = limit.clamp(1, 200) as usize;
                    let offset = q.offset.unwrap_or(0).max(0) as usize;
                    let total = items.len();
                    let page: Vec<Value> =
                        items.into_iter().skip(offset).take(limit).collect();
                    ok(json!({ "items": page, "total": total, "limit": limit, "offset": offset }))
                }
                None => ok(Value::Array(items)),
            }
        }
        Err(e) => db_err(e),
    }
}

#[derive(Deserialize)]
pub struct RestoreVersionReq {
    key: String,
    version_id: String,
}

pub async fn restore_version(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<RestoreVersionReq>,
) -> Response {
    if req.key.is_empty() || req.version_id.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key and version_id are required");
    }
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:PutObject", Some(&req.key)).await {
        return resp;
    }
    match state.restore_version(&name, &req.key, &req.version_id).await {
        Ok(Some(m)) => {
            state.audit("object_version_restore", &format!("{}/{}", name, req.key), &req.version_id);
            ok(json!({"key": m.key, "size": m.size, "etag": m.etag}))
        }
        Ok(None) => err(StatusCode::NOT_FOUND, "object version not found"),
        Err(e) => err(StatusCode::BAD_REQUEST, &format!("{}", e)),
    }
}

#[derive(Deserialize)]
pub struct BatchRestoreVersionItem {
    key: String,
    version_id: String,
}

#[derive(Deserialize)]
pub struct BatchRestoreVersionsReq {
    items: Vec<BatchRestoreVersionItem>,
}

pub async fn batch_restore_versions(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<BatchRestoreVersionsReq>,
) -> Response {
    if req.items.is_empty() || req.items.len() > 1000 {
        return err(StatusCode::BAD_REQUEST, "items must contain 1-1000 entries");
    }
    if req.items.iter().any(|i| i.key.is_empty() || i.version_id.is_empty()) {
        return err(StatusCode::BAD_REQUEST, "items require key and version_id");
    }
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:PutObject", None).await
    {
        return resp;
    }
    let mut restored = 0i64;
    let _ = &user;
    let mut errors: Vec<Value> = Vec::new();
    for item in &req.items {
        if let Err(resp) =
            authorize_bucket_action(&state, &user, &name, "s3:PutObject", Some(&item.key)).await
        {
            let _ = resp;
            if errors.len() < 100 {
                errors.push(json!({"key": item.key, "version_id": item.version_id, "error": "access denied"}));
            }
            continue;
        }
        match state.restore_version(&name, &item.key, &item.version_id).await {
            Ok(Some(m)) => {
                restored += 1;
                let _ = m;
            }
            Ok(None) => {
                if errors.len() < 100 {
                    errors.push(json!({"key": item.key, "version_id": item.version_id, "error": "object version not found"}));
                }
            }
            Err(e) => {
                if errors.len() < 100 {
                    errors.push(json!({"key": item.key, "version_id": item.version_id, "error": format!("{}", e)}));
                }
            }
        }
    }
    state.audit(
        "object_version_batch_restore",
        &name,
        &format!("{} restored, {} errors", restored, errors.len()),
    );
    ok(json!({"restored": restored, "errors": errors, "total": req.items.len()}))
}

#[derive(Deserialize)]
pub struct CompareVersionsQuery {
    key: String,
    v1: String,
    v2: String,
}

fn version_summary(m: &store::ObjectMeta) -> Value {
    json!({
        "key": m.key,
        "version_id": m.version_id,
        "size": m.size,
        "etag": m.etag,
        "content_type": m.content_type,
        "last_modified": util::iso8601(m.updated_at),
        "is_latest": m.is_latest,
        "is_delete_marker": m.is_delete_marker,
        "storage_class": m.storage_class,
        "restore_until": m.restore_until.map(util::iso8601),
        "acl": m.acl,
        "tags": m.tags,
        "metadata": m.metadata,
        "legal_hold": m.legal_hold,
        "retain_until": m.retain_until.map(util::iso8601),
    })
}

fn simple_line_diff(a: &str, b: &str) -> (Vec<Value>, bool) {
    let la: Vec<&str> = a.lines().collect();
    let lb: Vec<&str> = b.lines().collect();
    if la.len() > 1200 || lb.len() > 1200 || la.len().saturating_mul(lb.len()) > 1_200_000 {
        return (
            vec![json!({"op": "info", "text": "files too large for line-by-line diff; showing summary only"})],
            true,
        );
    }
    let n = la.len();
    let m = lb.len();
    let mut lcs = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            lcs[i][j] = if la[i] == lb[j] {
                lcs[i + 1][j + 1] + 1
            } else {
                lcs[i + 1][j].max(lcs[i][j + 1])
            };
        }
    }
    let mut out: Vec<Value> = Vec::new();
    let (mut i, mut j) = (0usize, 0usize);
    let mut truncated = false;
    while i < n || j < m {
        if out.len() >= 3000 {
            truncated = true;
            break;
        }
        if i < n && j < m && la[i] == lb[j] {
            out.push(json!({"op": "same", "line_a": i + 1, "line_b": j + 1, "text": la[i]}));
            i += 1;
            j += 1;
        } else if j < m && (i >= n || lcs[i][j + 1] >= lcs[i + 1][j]) {
            out.push(json!({"op": "add", "line_b": j + 1, "text": lb[j]}));
            j += 1;
        } else {
            out.push(json!({"op": "del", "line_a": i + 1, "text": la[i]}));
            i += 1;
        }
    }
    (out, truncated)
}

pub async fn compare_versions(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<CompareVersionsQuery>,
) -> Response {
    if q.key.is_empty() || q.v1.is_empty() || q.v2.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key, v1 and v2 are required");
    }
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:GetObject", Some(&q.key)).await
    {
        return resp;
    }
    let m1 = match state.get_object_version(&name, &q.key, &q.v1).await {
        Ok(Some(m)) => m,
        Ok(None) => return err(StatusCode::NOT_FOUND, "version v1 not found"),
        Err(e) => return db_err(e),
    };
    let m2 = match state.get_object_version(&name, &q.key, &q.v2).await {
        Ok(Some(m)) => m,
        Ok(None) => return err(StatusCode::NOT_FOUND, "version v2 not found"),
        Err(e) => return db_err(e),
    };
    let mut changes: Vec<Value> = Vec::new();
    let fields: Vec<(&str, Value, Value)> = vec![
        ("size", json!(m1.size), json!(m2.size)),
        ("etag", json!(m1.etag), json!(m2.etag)),
        ("content_type", json!(m1.content_type), json!(m2.content_type)),
        ("storage_class", json!(m1.storage_class), json!(m2.storage_class)),
        ("acl", json!(m1.acl), json!(m2.acl)),
        ("tags", m1.tags.clone(), m2.tags.clone()),
        ("metadata", m1.metadata.clone(), m2.metadata.clone()),
        ("legal_hold", json!(m1.legal_hold), json!(m2.legal_hold)),
        (
            "retain_until",
            json!(m1.retain_until.map(util::iso8601)),
            json!(m2.retain_until.map(util::iso8601)),
        ),
        ("is_delete_marker", json!(m1.is_delete_marker), json!(m2.is_delete_marker)),
    ];
    for (field, left, right) in fields {
        if left != right {
            changes.push(json!({"field": field, "left": left, "right": right}));
        }
    }
    const MAX_DIFF_BYTES: i64 = 1024 * 1024;
    let content = if m1.is_delete_marker || m2.is_delete_marker {
        json!({
            "comparable": false,
            "same": false,
            "text": false,
            "reason": "delete marker has no content",
            "diff": [],
            "diff_truncated": false,
        })
    } else if m1.is_glacier_locked() || m2.is_glacier_locked() {
        json!({
            "comparable": false,
            "same": false,
            "text": false,
            "reason": "one version is archived and not restored",
            "diff": [],
            "diff_truncated": false,
        })
    } else if m1.size > MAX_DIFF_BYTES || m2.size > MAX_DIFF_BYTES {
        let same = m1.size == m2.size && m1.etag == m2.etag;
        json!({
            "comparable": false,
            "same": same,
            "text": false,
            "reason": "version content too large to diff (max 1MB); compare ETag/size",
            "diff": [],
            "diff_truncated": false,
        })
    } else {
        let b1 = match read_object_bytes(&state, &m1).await {
            Ok(b) => b,
            Err(e) => return any_err(e),
        };
        let b2 = match read_object_bytes(&state, &m2).await {
            Ok(b) => b,
            Err(e) => return any_err(e),
        };
        let same = b1 == b2;
        let is_text = |b: &[u8]| -> bool {
            !b.contains(&0) && std::str::from_utf8(b).is_ok()
        };
        if is_text(&b1) && is_text(&b2) {
            let s1 = String::from_utf8_lossy(&b1);
            let s2 = String::from_utf8_lossy(&b2);
            if same {
                json!({
                    "comparable": true,
                    "same": true,
                    "text": true,
                    "reason": null,
                    "diff": [],
                    "diff_truncated": false,
                })
            } else {
                let (diff, truncated) = simple_line_diff(&s1, &s2);
                json!({
                    "comparable": true,
                    "same": false,
                    "text": true,
                    "reason": null,
                    "diff": diff,
                    "diff_truncated": truncated,
                })
            }
        } else {
            json!({
                "comparable": true,
                "same": same,
                "text": false,
                "reason": "binary content differs",
                "diff": [],
                "diff_truncated": false,
            })
        }
    };
    state.audit(
        "object_version_compare",
        &format!("{}/{}", name, q.key),
        &format!("{} vs {}", q.v1, q.v2),
    );
    ok(json!({
        "key": q.key,
        "v1": version_summary(&m1),
        "v2": version_summary(&m2),
        "changes": changes,
        "content": content,
    }))
}

pub async fn delete_version(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
) -> Response {
    let (Some(key), Some(version_id)) = (
        q.key.filter(|k| !k.is_empty()),
        q.version_id.filter(|v| !v.is_empty()),
    ) else {
        return err(StatusCode::BAD_REQUEST, "key and version_id are required");
    };
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:DeleteObjectVersion", Some(&key)).await {
        return resp;
    }
    match state.delete_version(&name, &key, &version_id).await {
        Ok(true) => {
            state.audit("object_version_delete", &format!("{}/{}", name, key), &version_id);
            ok(json!({}))
        }
        Ok(false) => err(StatusCode::NOT_FOUND, "object version not found"),
        Err(e) => any_err(e),
    }
}

// ---------- folder delete / rename (REST) ----------

fn normalize_prefix(raw: &str) -> Option<String> {
    let mut p = raw.trim_start_matches('/').to_string();
    if p.is_empty() {
        return None;
    }
    if !p.ends_with('/') {
        p.push('/');
    }
    Some(p)
}

#[derive(Deserialize)]
pub struct FolderQuery {
    prefix: Option<String>,
}

pub async fn delete_folder(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<FolderQuery>,
) -> Response {
    let Some(prefix) = q.prefix.as_deref().and_then(normalize_prefix) else {
        return err(
            StatusCode::BAD_REQUEST,
            "prefix is required and must not be empty (refusing to delete the whole bucket)",
        );
    };
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:DeleteObject", Some(&prefix)).await {
        return resp;
    }
    match state.delete_prefix(&name, &prefix).await {
        Ok(deleted) => {
            state.audit("folder_delete", &format!("{}/{}", name, prefix), &format!("{} objects", deleted));
            ok(json!({"deleted": deleted}))
        }
        Err(e) => any_err(e),
    }
}

#[derive(Deserialize)]
pub struct RenameFolderReq {
    from: String,
    to: String,
}

pub async fn rename_folder(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<RenameFolderReq>,
) -> Response {
    let (Some(from), Some(to)) = (normalize_prefix(&req.from), normalize_prefix(&req.to)) else {
        return err(StatusCode::BAD_REQUEST, "from and to prefixes are required and must not be empty");
    };
    if from == to {
        return err(StatusCode::BAD_REQUEST, "from and to are the same");
    }
    if to.starts_with(&from) {
        return err(StatusCode::BAD_REQUEST, "cannot rename a folder into itself");
    }
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:DeleteObject", Some(&from)).await {
        return resp;
    }
    if let Err(resp) = check_iam(&user, "s3:PutObject", &name, Some(&to)) {
        return resp;
    }
    // Refuse to overwrite existing destination keys.
    let collisions: i64 = match sqlx::query(
        "SELECT count(*) AS c FROM objects WHERE bucket=$1 AND key LIKE $2 ESCAPE '\\'",
    )
    .bind(&name)
    .bind(format!("{}%", util::like_escape(&to)))
    .fetch_one(&state.db)
    .await
    {
        Ok(r) => r.get("c"),
        Err(e) => return db_err(e),
    };
    if collisions > 0 {
        return err(StatusCode::CONFLICT, "destination folder already contains objects");
    }
    match state.rename_prefix(&name, &from, &to).await {
        Ok(moved) => {
            state.audit("folder_rename", &format!("{}/{}", name, from), &to);
            ok(json!({"moved": moved}))
        }
        Err(e) => any_err(e),
    }
}


// ---------- system settings ----------

async fn multipart_part_size_mb(state: &AppState) -> i64 {
    sqlx::query_scalar::<_, String>(
        "SELECT value FROM system_settings WHERE key='multipart_part_size_mb'",
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
    .and_then(|v| v.parse::<i64>().ok())
    .filter(|v| (1..=1024).contains(v))
    .unwrap_or(8)
}

pub async fn settings_json(state: &AppState) -> Value {
    let oidc_secret = state.get_setting("oidc_client_secret").await.unwrap_or_default();
    let ldap_password = state.get_setting("ldap_bind_password").await.unwrap_or_default();
    json!({
        "storage_prefix": state.storage_prefix(),
        "multipart_part_size_mb": multipart_part_size_mb(state).await,
        "virtual_host_domain": state.virtual_host_domain(),
        "backup_interval_hours": state.setting_i64("backup_interval_hours", 0).await,
        "backup_target_bucket": state.get_setting("backup_target_bucket").await.unwrap_or_default(),
        "backup_keep": state.setting_i64("backup_keep", 7).await,
        "alert_webhook_url": state.get_setting("alert_webhook_url").await.unwrap_or_default(),
        "alert_webhook_has_secret": !state.get_setting("alert_webhook_secret").await.unwrap_or_default().is_empty(),
        "alert_disk_pct": state.setting_f64("alert_disk_pct", 90.0).await,
        "alert_quota_pct": state.setting_f64("alert_quota_pct", 90.0).await,
        "read_only_mode": state.read_only.load(std::sync::atomic::Ordering::Relaxed),
        "maintenance_mode": state.maintenance.load(std::sync::atomic::Ordering::Relaxed),
        "oidc_issuer": state.get_setting("oidc_issuer").await.unwrap_or_default(),
        "oidc_client_id": state.get_setting("oidc_client_id").await.unwrap_or_default(),
        "oidc_has_secret": !oidc_secret.is_empty(),
        "oidc_redirect_uri": state.get_setting("oidc_redirect_uri").await.unwrap_or_default(),
        "oidc_admin_group": state.get_setting("oidc_admin_group").await.unwrap_or_default(),
        "ldap_url": state.get_setting("ldap_url").await.unwrap_or_default(),
        "ldap_base_dn": state.get_setting("ldap_base_dn").await.unwrap_or_default(),
        "ldap_bind_dn": state.get_setting("ldap_bind_dn").await.unwrap_or_default(),
        "ldap_has_password": !ldap_password.is_empty(),
        "ldap_user_attr": state.get_setting("ldap_user_attr").await.filter(|v| !v.is_empty()).unwrap_or_else(|| "uid".to_string()),
        "audit_retention_days": state.setting_i64("audit_retention_days", 0).await,
        "upload_rate_mbps": state.setting_f64("upload_rate_mbps", 0.0).await,
        "download_rate_mbps": state.setting_f64("download_rate_mbps", 0.0).await,
        "recycle_retention_days": state.setting_i64("recycle_retention_days", 0).await,
        "integrity_interval_hours": state.setting_i64("integrity_interval_hours", 0).await,
        "external_backup_endpoint": state.get_setting("external_backup_endpoint").await.unwrap_or_default(),
        "external_backup_bucket": state.get_setting("external_backup_bucket").await.unwrap_or_default(),
        "external_backup_access_key": state.get_setting("external_backup_access_key").await.unwrap_or_default(),
        "external_backup_has_secret": !state.get_setting("external_backup_secret").await.unwrap_or_default().is_empty(),
        "external_backup_prefix": state.get_setting("external_backup_prefix").await.unwrap_or_default(),
        "external_backup_region": state.get_setting("external_backup_region").await.filter(|v| !v.is_empty()).unwrap_or_else(|| "us-east-1".to_string()),
        "external_backup_interval_hours": state.setting_i64("external_backup_interval_hours", 0).await,
    })
}

pub async fn get_settings(State(state): State<AppState>) -> Response {
    ok(settings_json(&state).await)
}

#[derive(Deserialize)]
pub struct SettingsReq {
    storage_prefix: Option<String>,
    multipart_part_size_mb: Option<i64>,
    virtual_host_domain: Option<String>,
    backup_interval_hours: Option<i64>,
    backup_target_bucket: Option<String>,
    backup_keep: Option<i64>,
    alert_webhook_url: Option<String>,
    alert_webhook_secret: Option<String>,
    alert_disk_pct: Option<f64>,
    alert_quota_pct: Option<f64>,
    read_only_mode: Option<bool>,
    maintenance_mode: Option<bool>,
    oidc_issuer: Option<String>,
    oidc_client_id: Option<String>,
    oidc_client_secret: Option<String>,
    oidc_redirect_uri: Option<String>,
    oidc_admin_group: Option<String>,
    ldap_url: Option<String>,
    ldap_base_dn: Option<String>,
    ldap_bind_dn: Option<String>,
    ldap_bind_password: Option<String>,
    ldap_user_attr: Option<String>,
    audit_retention_days: Option<i64>,
    upload_rate_mbps: Option<f64>,
    download_rate_mbps: Option<f64>,
    recycle_retention_days: Option<i64>,
    integrity_interval_hours: Option<i64>,
    external_backup_endpoint: Option<String>,
    external_backup_bucket: Option<String>,
    external_backup_access_key: Option<String>,
    external_backup_secret: Option<String>,
    external_backup_prefix: Option<String>,
    external_backup_region: Option<String>,
    external_backup_interval_hours: Option<i64>,
}

pub async fn put_settings(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<SettingsReq>,
) -> Response {
    if let Err(r) = require_admin(&user) {
        return r;
    }
    if let Some(raw) = &req.storage_prefix {
        let prefix = raw.trim().trim_end_matches('/').to_string();
        if !store::valid_storage_prefix(&prefix) {
            return err(
                StatusCode::BAD_REQUEST,
                "storage_prefix must be an absolute path like /data/obj",
            );
        }
        if let Err(e) = tokio::fs::create_dir_all(&prefix).await {
            return any_err(e.into());
        }
        if let Err(e) = state.set_setting("storage_prefix", &prefix).await {
            return db_err(e);
        }
        *state.storage_prefix.write().unwrap() = prefix;
    }
    if let Some(mb) = req.multipart_part_size_mb {
        if !(1..=1024).contains(&mb) {
            return err(
                StatusCode::BAD_REQUEST,
                "multipart_part_size_mb must be between 1 and 1024",
            );
        }
        if let Err(e) = state.set_setting("multipart_part_size_mb", &mb.to_string()).await {
            return db_err(e);
        }
    }
    if let Some(domain) = &req.virtual_host_domain {
        let domain = domain.trim().trim_start_matches('.').trim_end_matches('.').to_ascii_lowercase();
        let valid = domain.is_empty()
            || (domain.len() <= 253
                && domain.contains('.')
                && domain.split('.').all(|seg| {
                    !seg.is_empty() && seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                }));
        if !valid {
            return err(StatusCode::BAD_REQUEST, "virtual_host_domain must be a domain like s3.example.com or empty");
        }
        if let Err(e) = state.set_setting("virtual_host_domain", &domain).await {
            return db_err(e);
        }
        *state.virtual_host_domain.write().unwrap() = domain;
    }
    // v4 settings: absent = unchanged; empty string clears string fields.
    macro_rules! set_num {
        ($field:expr, $key:expr, $min:expr, $max:expr) => {
            if let Some(v) = $field {
                if !($min..=$max).contains(&v) {
                    return err(StatusCode::BAD_REQUEST, concat!($key, " out of range"));
                }
                if let Err(e) = state.set_setting($key, &v.to_string()).await {
                    return db_err(e);
                }
            }
        };
    }
    set_num!(req.backup_interval_hours, "backup_interval_hours", 0, 8760);
    set_num!(req.backup_keep, "backup_keep", 0, 1000);
    set_num!(req.alert_disk_pct, "alert_disk_pct", 0.0, 100.0);
    set_num!(req.alert_quota_pct, "alert_quota_pct", 0.0, 100.0);
    set_num!(req.upload_rate_mbps, "upload_rate_mbps", 0.0, 100000.0);
    set_num!(req.download_rate_mbps, "download_rate_mbps", 0.0, 100000.0);
    set_num!(req.recycle_retention_days, "recycle_retention_days", 0, 3650);
    set_num!(req.integrity_interval_hours, "integrity_interval_hours", 0, 8760);
    set_num!(req.external_backup_interval_hours, "external_backup_interval_hours", 0, 8760);
    set_num!(req.audit_retention_days, "audit_retention_days", 0, 3650);
    if let Some(group) = &req.oidc_admin_group {
        if let Err(e) = state.set_setting("oidc_admin_group", group.trim()).await {
            return db_err(e);
        }
    }
    if let Some(url) = &req.ldap_url {
        let url = url.trim().to_string();
        if !url.is_empty() && !(url.starts_with("ldap://") || url.starts_with("ldaps://")) {
            return err(StatusCode::BAD_REQUEST, "ldap_url must start with ldap:// or ldaps:// or be empty");
        }
        if let Err(e) = state.set_setting("ldap_url", &url).await {
            return db_err(e);
        }
    }
    for (value, key) in [
        (&req.ldap_base_dn, "ldap_base_dn"),
        (&req.ldap_bind_dn, "ldap_bind_dn"),
        (&req.ldap_user_attr, "ldap_user_attr"),
    ] {
        if let Some(v) = value {
            let v = v.trim().to_string();
            if let Err(e) = state.set_setting(key, &v).await {
                return db_err(e);
            }
        }
    }
    if let Some(secret) = &req.ldap_bind_password {
        let stored = if secret.is_empty() {
            String::new()
        } else {
            auth::encrypt_secret(&state.master_key, secret)
        };
        if let Err(e) = state.set_setting("ldap_bind_password", &stored).await {
            return db_err(e);
        }
    }
    if let Some(endpoint) = &req.external_backup_endpoint {
        let endpoint = endpoint.trim().trim_end_matches('/').to_string();
        if !endpoint.is_empty() && !(endpoint.starts_with("http://") || endpoint.starts_with("https://")) {
            return err(StatusCode::BAD_REQUEST, "external_backup_endpoint must start with http:// or https:// or be empty");
        }
        if let Err(e) = state.set_setting("external_backup_endpoint", &endpoint).await {
            return db_err(e);
        }
    }
    if let Some(bucket) = &req.external_backup_bucket {
        let bucket = bucket.trim().to_string();
        if !bucket.is_empty() && !util::valid_bucket_name(&bucket) {
            return err(StatusCode::BAD_REQUEST, "external_backup_bucket must be a valid bucket name or empty");
        }
        if let Err(e) = state.set_setting("external_backup_bucket", &bucket).await {
            return db_err(e);
        }
    }
    for (value, key) in [
        (&req.external_backup_access_key, "external_backup_access_key"),
        (&req.external_backup_prefix, "external_backup_prefix"),
        (&req.external_backup_region, "external_backup_region"),
    ] {
        if let Some(v) = value {
            let v = v.trim().trim_start_matches('/').to_string();
            if key == "external_backup_prefix" && v.contains("..") {
                return err(StatusCode::BAD_REQUEST, "external_backup_prefix must not contain ..");
            }
            if let Err(e) = state.set_setting(key, &v).await {
                return db_err(e);
            }
        }
    }
    if let Some(secret) = &req.external_backup_secret {
        // Encrypted with the master key; empty clears. Never echoed back
        // (settings only report external_backup_has_secret).
        let stored = if secret.is_empty() {
            String::new()
        } else {
            auth::encrypt_secret(&state.master_key, secret)
        };
        if let Err(e) = state.set_setting("external_backup_secret", &stored).await {
            return db_err(e);
        }
    }
    if let Some(bucket) = &req.backup_target_bucket {
        let bucket = bucket.trim().to_string();
        if !bucket.is_empty() && !util::valid_bucket_name(&bucket) {
            return err(StatusCode::BAD_REQUEST, "backup_target_bucket must be a valid bucket name or empty");
        }
        if let Err(e) = state.set_setting("backup_target_bucket", &bucket).await {
            return db_err(e);
        }
    }
    if let Some(url) = &req.alert_webhook_url {
        let url = url.trim().to_string();
        if !url.is_empty() && !(url.starts_with("http://") || url.starts_with("https://")) {
            return err(StatusCode::BAD_REQUEST, "alert_webhook_url must start with http:// or https:// or be empty");
        }
        if let Err(e) = state.set_setting("alert_webhook_url", &url).await {
            return db_err(e);
        }
    }
    if let Some(secret) = &req.alert_webhook_secret {
        // Stored encrypted with the master key; empty clears it. Never echoed.
        let stored = if secret.is_empty() {
            String::new()
        } else {
            auth::encrypt_secret(&state.master_key, secret)
        };
        if let Err(e) = state.set_setting("alert_webhook_secret", &stored).await {
            return db_err(e);
        }
    }
    if let Some(v) = req.read_only_mode {
        state
            .read_only
            .store(v, std::sync::atomic::Ordering::Relaxed);
        if let Err(e) = state.set_setting("read_only_mode", if v { "1" } else { "0" }).await {
            return db_err(e);
        }
        state.audit("setting_read_only_mode", "system", if v { "on" } else { "off" });
    }
    if let Some(v) = req.maintenance_mode {
        state
            .maintenance
            .store(v, std::sync::atomic::Ordering::Relaxed);
        if let Err(e) = state.set_setting("maintenance_mode", if v { "1" } else { "0" }).await {
            return db_err(e);
        }
        state.audit("setting_maintenance_mode", "system", if v { "on" } else { "off" });
    }
    for (value, key) in [
        (&req.oidc_issuer, "oidc_issuer"),
        (&req.oidc_client_id, "oidc_client_id"),
        (&req.oidc_redirect_uri, "oidc_redirect_uri"),
    ] {
        if let Some(v) = value {
            let v = v.trim().to_string();
            if (key == "oidc_issuer" || key == "oidc_redirect_uri")
                && !v.is_empty()
                && !(v.starts_with("http://") || v.starts_with("https://"))
            {
                return err(StatusCode::BAD_REQUEST, &format!("{} must start with http:// or https:// or be empty", key));
            }
            if let Err(e) = state.set_setting(key, &v).await {
                return db_err(e);
            }
        }
    }
    if let Some(secret) = &req.oidc_client_secret {
        // Stored encrypted with the master key; empty clears it. The
        // plaintext is never returned by GET (oidc_has_secret only).
        let stored = if secret.is_empty() {
            String::new()
        } else {
            auth::encrypt_secret(&state.master_key, secret)
        };
        if let Err(e) = state.set_setting("oidc_client_secret", &stored).await {
            return db_err(e);
        }
    }
    state.audit("settings_update", "system", "");
    ok(settings_json(&state).await)
}


// ---------- v3 features (REST) ----------

pub async fn preview(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
    headers: HeaderMap,
) -> Response {
    let Some(key) = q.key.filter(|k| !k.is_empty()) else {
        return err(StatusCode::BAD_REQUEST, "key is required");
    };
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:GetObject", Some(&key)).await {
        return resp;
    }
    match state.get_object_meta(&name, &key).await {
        Ok(Some(m)) => serve_object(&state, &m, &headers, true).await,
        Ok(None) => err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => db_err(e),
    }
}

#[derive(Deserialize)]
pub struct BatchKeysReq {
    keys: Vec<String>,
}

pub async fn batch_delete(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<BatchKeysReq>,
) -> Response {
    if let Err(resp) = authorize_bucket(&state, &user, &name).await {
        return resp;
    }
    if req.keys.is_empty() || req.keys.len() > 1000 {
        return err(StatusCode::BAD_REQUEST, "keys must contain 1-1000 entries");
    }
    let mut deleted: Vec<String> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();
    for key in &req.keys {
        if !policy_allows(&user, "s3:DeleteObject", &name, Some(key)) {
            errors.push(json!({"key": key, "error": "Access Denied by IAM user policy"}));
            continue;
        }
        match state.delete_object(&name, key).await {
            Ok(out) if out.existed => deleted.push(key.clone()),
            Ok(_) => errors.push(json!({"key": key, "error": "object not found"})),
            Err(e) => errors.push(json!({"key": key, "error": format!("{}", e)})),
        }
    }
    state.audit("object_batch_delete", &name, &format!("{} deleted, {} errors", deleted.len(), errors.len()));
    ok(json!({"deleted": deleted, "errors": errors}))
}

async fn zip_response(
    state: &AppState,
    bucket: &str,
    keys: &[String],
    filename: &str,
) -> Response {
    let named: Vec<(String, String)> =
        keys.iter().map(|k| (k.clone(), k.clone())).collect();
    zip_response_named(state, bucket, &named, filename).await
}

/// named: (zip entry name, object key). Folder placeholders and
/// GLACIER-locked objects are skipped.
async fn zip_response_named(
    state: &AppState,
    bucket: &str,
    named: &[(String, String)],
    filename: &str,
) -> Response {
    let mut entries: Vec<(String, store::ObjectMeta)> = Vec::new();
    for (entry_name, key) in named {
        if let Ok(Some(m)) = state.get_object_meta(bucket, key).await {
            if !(m.key.ends_with('/') && m.size == 0) && !m.is_glacier_locked() {
                entries.push((entry_name.clone(), m));
            }
        }
    }
    let stream = store::throttled_download_stream(
        state,
        store::zip_stream(state.clone(), entries),
    )
    .await;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename*=UTF-8''{}", util::aws_uri_encode(filename, true)),
        )
        .body(Body::from_stream(stream))
        .unwrap()
}

pub async fn batch_download(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<BatchKeysReq>,
) -> Response {
    if let Err(resp) = authorize_bucket(&state, &user, &name).await {
        return resp;
    }
    if req.keys.is_empty() || req.keys.len() > 1000 {
        return err(StatusCode::BAD_REQUEST, "keys must contain 1-1000 entries");
    }
    for key in &req.keys {
        if let Err(resp) = check_iam(&user, "s3:GetObject", &name, Some(key)) {
            return resp;
        }
    }
    zip_response(&state, &name, &req.keys, &format!("{}-objects.zip", name)).await
}

pub async fn bucket_backup(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
) -> Response {
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:ListBucket", None).await {
        return resp;
    }
    let rows = sqlx::query(
        "SELECT key FROM objects WHERE bucket=$1 AND NOT is_delete_marker ORDER BY key",
    )
    .bind(&name)
    .fetch_all(&state.db)
    .await;
    let keys: Vec<String> = match rows {
        Ok(rows) => rows.iter().map(|r| r.get("key")).collect(),
        Err(e) => return db_err(e),
    };
    state.audit("bucket_backup", &name, &format!("{} objects", keys.len()));
    zip_response(&state, &name, &keys, &format!("{}-backup.zip", name)).await
}

// ----- presigned GET links (HMAC-signed, no access key needed) -----

fn presign_signature(state: &AppState, bucket: &str, key: &str, exp: i64) -> String {
    use hmac::Mac;
    let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(&state.master_key)
        .expect("hmac key");
    mac.update(format!("presign\n{}\n{}\n{}", bucket, key, exp).as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

#[derive(Deserialize)]
pub struct PresignReq {
    key: String,
    expires_secs: Option<i64>,
    password: Option<String>,
    max_downloads: Option<i64>,
    note: Option<String>,
}

pub async fn presign(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<PresignReq>,
) -> Response {
    if req.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:GetObject", Some(&req.key)).await {
        return resp;
    }
    match state.get_object_meta(&name, &req.key).await {
        Ok(Some(_)) => {}
        Ok(None) => return err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => return db_err(e),
    }
    if let Some(max) = req.max_downloads {
        if max < 1 || max > 1_000_000 {
            return err(StatusCode::BAD_REQUEST, "max_downloads must be between 1 and 1000000");
        }
    }
    let password = req.password.unwrap_or_default();
    if password.len() > 200 {
        return err(StatusCode::BAD_REQUEST, "password too long (max 200 chars)");
    }
    let note = req.note.unwrap_or_default().trim().to_string();
    if note.chars().count() > 200 {
        return err(StatusCode::BAD_REQUEST, "note too long (max 200 chars)");
    }
    let password_hash = if password.is_empty() {
        String::new()
    } else {
        util::hash_password(&password)
    };
    let expires = req.expires_secs.unwrap_or(3600).clamp(60, 7 * 24 * 3600);
    let exp = chrono::Utc::now().timestamp() + expires;
    let expires_at = chrono::DateTime::<chrono::Utc>::from_timestamp(exp, 0)
        .unwrap_or_else(chrono::Utc::now);
    let link_id: i64 = match sqlx::query_scalar(
        "INSERT INTO presigned_links(bucket,key,expires_at,created_by,password_hash,max_downloads,note) \
         VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    )
    .bind(&name)
    .bind(&req.key)
    .bind(expires_at)
    .bind(&user.username)
    .bind(&password_hash)
    .bind(req.max_downloads)
    .bind(&note)
    .fetch_one(&state.db)
    .await
    {
        Ok(id) => id,
        Err(e) => return db_err(e),
    };
    let sig = presign_signature(&state, &name, &req.key, exp);
    let encoded_key = req
        .key
        .split('/')
        .map(|seg| util::aws_uri_encode(seg, true))
        .collect::<Vec<_>>()
        .join("/");
    let mut url = format!(
        "/presigned/{}/{}?exp={}&sig={}&lid={}",
        name, encoded_key, exp, sig, link_id
    );
    if !password.is_empty() {
        url.push_str(&format!("&pwd={}", util::aws_uri_encode(&password, true)));
    }
    state.audit(
        "presign_create",
        &format!("{}/{}", name, req.key),
        &format!(
            "{}s password={} max_downloads={:?}",
            expires,
            !password.is_empty(),
            req.max_downloads
        ),
    );
    ok(json!({
        "url": url,
        "expires_at": exp,
        "expires_secs": expires,
        "id": link_id,
        "has_password": !password.is_empty(),
        "max_downloads": req.max_downloads,
        "note": note,
    }))
}

#[derive(Deserialize)]
pub struct PresignedQuery {
    exp: Option<i64>,
    sig: Option<String>,
    lid: Option<i64>,
    pwd: Option<String>,
}

fn presigned_password_page(
    bucket: &str,
    key: &str,
    exp: i64,
    sig: &str,
    lid: Option<i64>,
    error: Option<&str>,
) -> Response {
    let lid_input = lid
        .map(|l| format!("<input type=\"hidden\" name=\"lid\" value=\"{}\">", l))
        .unwrap_or_default();
    let err_html = error
        .map(|e| format!("<p class=\"err\">{}</p>", util::xml_escape(e)))
        .unwrap_or_default();
    let html = format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <title>需要访问密码</title><style>\
         *{{box-sizing:border-box}}body{{margin:0;min-height:100vh;display:grid;place-items:center;\
         background:#f6f7f9;color:#111827;font-family:system-ui,-apple-system,\"Segoe UI\",sans-serif}}\
         .card{{width:min(92vw,380px);padding:26px;border:1px solid #e5e7eb;border-radius:16px;background:#fff;\
         box-shadow:0 12px 30px rgba(15,23,42,.08)}}h1{{margin:0 0 6px;font-size:17px}}\
         .muted{{margin:0 0 16px;color:#6b7280;font-size:12.5px;word-break:break-all}}\
         .err{{margin:0 0 12px;padding:8px 10px;border-radius:8px;background:#fef2f2;color:#b91c1c;font-size:12.5px}}\
         input[type=password]{{width:100%;height:40px;padding:0 12px;border:1px solid #d1d5db;border-radius:10px;\
         font-size:14px;outline:none}}input[type=password]:focus{{border-color:#111827}}\
         button{{margin-top:12px;width:100%;height:40px;border:0;border-radius:10px;background:#111827;color:#fff;\
         font-size:13.5px;font-weight:600;cursor:pointer}}button:hover{{background:#1f2937}}\
         </style></head><body><div class=\"card\"><h1>受保护的分享链接</h1>\
         <p class=\"muted\">{}/{}</p>{}<form method=\"get\">\
         <input type=\"hidden\" name=\"exp\" value=\"{}\">\
         <input type=\"hidden\" name=\"sig\" value=\"{}\">{}\
         <input type=\"password\" name=\"pwd\" placeholder=\"请输入访问密码\" autofocus required>\
         <button type=\"submit\">访问文件</button></form></div></body></html>",
        util::xml_escape(bucket),
        util::xml_escape(key),
        err_html,
        exp,
        util::xml_escape(sig),
        lid_input
    );
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(html))
        .unwrap()
}

pub async fn presigned_serve(
    State(state): State<AppState>,
    Path((bucket, key)): Path<(String, String)>,
    Query(q): Query<PresignedQuery>,
    headers: HeaderMap,
) -> Response {
    let (Some(exp), Some(sig)) = (q.exp, q.sig) else {
        return err(StatusCode::FORBIDDEN, "missing exp/sig");
    };
    if exp < chrono::Utc::now().timestamp() {
        return err(StatusCode::FORBIDDEN, "presigned link expired");
    }
    let expected = presign_signature(&state, &bucket, &key, exp);
    if !util::constant_time_eq(expected.as_bytes(), sig.as_bytes()) {
        return err(StatusCode::FORBIDDEN, "invalid signature");
    }
    // Links issued after v4 carry lid and are checked against the DB so
    // they can be revoked; legacy links without lid stay signature-only.
    let mut counted_link: Option<i64> = None;
    if let Some(lid) = q.lid {
        let row = sqlx::query(
            "SELECT revoked, expires_at, password_hash, max_downloads, download_count \
             FROM presigned_links WHERE id=$1 AND bucket=$2 AND key=$3",
        )
        .bind(lid)
        .bind(&bucket)
        .bind(&key)
        .fetch_optional(&state.db)
        .await;
        match row {
            Ok(Some(r)) => {
                let revoked: bool = r.get("revoked");
                let expires_at: chrono::DateTime<chrono::Utc> = r.get("expires_at");
                if revoked {
                    return err(StatusCode::FORBIDDEN, "presigned link has been revoked");
                }
                if expires_at <= chrono::Utc::now() {
                    return err(StatusCode::FORBIDDEN, "presigned link expired");
                }
                let password_hash: String = r.try_get("password_hash").unwrap_or_default();
                if !password_hash.is_empty() {
                    let supplied = q.pwd.clone().unwrap_or_default();
                    let wants_html = headers
                        .get(header::ACCEPT)
                        .and_then(|v| v.to_str().ok())
                        .map(|v| v.contains("text/html"))
                        .unwrap_or(false);
                    if supplied.is_empty() {
                        if wants_html {
                            return presigned_password_page(&bucket, &key, exp, &sig, Some(lid), None);
                        }
                        return err(StatusCode::FORBIDDEN, "share password required (append ?pwd=...)");
                    }
                    if !util::verify_password(&supplied, &password_hash) {
                        if wants_html {
                            return presigned_password_page(
                                &bucket,
                                &key,
                                exp,
                                &sig,
                                Some(lid),
                                Some("密码不正确，请重试"),
                            );
                        }
                        return err(StatusCode::FORBIDDEN, "invalid share password");
                    }
                }
                let max_downloads: Option<i64> = r.try_get("max_downloads").ok().flatten();
                let download_count: i64 = r.try_get("download_count").unwrap_or(0);
                if let Some(max) = max_downloads {
                    if download_count >= max {
                        return err(StatusCode::FORBIDDEN, "share download limit reached");
                    }
                }
                counted_link = Some(lid);
            }
            Ok(None) => return err(StatusCode::FORBIDDEN, "presigned link not found"),
            Err(e) => return db_err(e),
        }
    }
    match state.get_object_meta(&bucket, &key).await {
        Ok(Some(m)) => {
            if let Some(lid) = counted_link {
                let _ = sqlx::query(
                    "UPDATE presigned_links SET download_count=download_count+1, last_download_at=now() WHERE id=$1",
                )
                .bind(lid)
                .execute(&state.db)
                .await;
            }
            serve_object(&state, &m, &headers, true).await
        }
        Ok(None) => err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => db_err(e),
    }
}

// ----- static website hosting (public) -----

pub async fn website_serve(
    State(state): State<AppState>,
    Path(params): Path<std::collections::HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let bucket = params.get("bucket").cloned().unwrap_or_default();
    let path = params.get("path").cloned().unwrap_or_default();
    let info = match state.get_bucket(&bucket).await {
        Ok(Some(b)) => b,
        _ => return err(StatusCode::NOT_FOUND, "not found"),
    };
    let Some(site) = info.website.clone() else {
        return err(StatusCode::NOT_FOUND, "website hosting is not enabled for this bucket");
    };
    if site.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
        return err(StatusCode::NOT_FOUND, "website hosting is not enabled for this bucket");
    }
    let index = site.get("index").and_then(|v| v.as_str()).unwrap_or("index.html").to_string();
    let error_doc = site.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let mut key = path.trim_start_matches('/').to_string();
    if key.is_empty() || key.ends_with('/') {
        key = format!("{}{}", key, index);
    }
    match state.get_object_meta(&bucket, &key).await {
        Ok(Some(m)) => {
            let mut resp = serve_object(&state, &m, &headers, true).await;
            apply_cors_headers(&info, &headers, &mut resp);
            resp
        }
        _ => {
            // Directory without trailing slash: try <path>/<index>.
            if !path.is_empty() && !path.ends_with('/') {
                let alt = format!("{}/{}", key, index);
                if let Ok(Some(m)) = state.get_object_meta(&bucket, &alt).await {
                    let mut resp = serve_object(&state, &m, &headers, true).await;
                    apply_cors_headers(&info, &headers, &mut resp);
                    return resp;
                }
            }
            if !error_doc.is_empty() {
                if let Ok(Some(m)) = state.get_object_meta(&bucket, &error_doc).await {
                    let mut resp = serve_object(&state, &m, &headers, true).await;
                    *resp.status_mut() = StatusCode::NOT_FOUND;
                    return resp;
                }
            }
            err(StatusCode::NOT_FOUND, "not found")
        }
    }
}

pub fn apply_cors_headers(info: &BucketInfo, req_headers: &HeaderMap, resp: &mut Response) {
    let Some(origin) = req_headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        return;
    };
    if let Some((allow, rule)) = store::cors_match(info.cors.as_ref(), origin, None) {
        let h = resp.headers_mut();
        if let Ok(v) = allow.parse() {
            h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, v);
        }
        h.insert(header::VARY, "Origin".parse().unwrap());
        if let Some(expose) = rule.get("expose_headers").and_then(|v| v.as_array()) {
            let joined = expose.iter().filter_map(|e| e.as_str()).collect::<Vec<_>>().join(", ");
            if !joined.is_empty() {
                if let Ok(v) = joined.parse() {
                    h.insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, v);
                }
            }
        }
    }
}

// ----- object tags -----

#[derive(Deserialize)]
pub struct TagsReq {
    key: String,
    tags: Value,
}

fn validate_tags(tags: &Value) -> Result<Value, String> {
    let obj = tags.as_object().ok_or("tags must be an object of string values")?;
    if obj.len() > 10 {
        return Err("at most 10 tags per object".to_string());
    }
    let mut map = serde_json::Map::new();
    for (k, v) in obj {
        if k.is_empty() || k.len() > 128 {
            return Err("tag key must be 1-128 chars".to_string());
        }
        let v = v.as_str().ok_or("tag values must be strings")?;
        if v.len() > 256 {
            return Err("tag value must be at most 256 chars".to_string());
        }
        map.insert(k.clone(), json!(v));
    }
    Ok(Value::Object(map))
}

pub async fn get_tags(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
) -> Response {
    let Some(key) = q.key.filter(|k| !k.is_empty()) else {
        return err(StatusCode::BAD_REQUEST, "key is required");
    };
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:GetObjectTagging", Some(&key)).await {
        return resp;
    }
    let meta = match &q.version_id {
        Some(vid) => state.get_object_version(&name, &key, vid).await,
        None => state.get_object_meta(&name, &key).await,
    };
    match meta {
        Ok(Some(m)) => ok(json!({"key": key, "tags": m.tags})),
        Ok(None) => err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => db_err(e),
    }
}

pub async fn put_tags(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<TagsReq>,
) -> Response {
    if req.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:PutObjectTagging", Some(&req.key)).await {
        return resp;
    }
    let tags = match validate_tags(&req.tags) {
        Ok(t) => t,
        Err(msg) => return err(StatusCode::BAD_REQUEST, &msg),
    };
    match state.get_object_row(&name, &req.key).await {
        Ok(Some(m)) if !m.is_delete_marker => {}
        Ok(_) => return err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => return db_err(e),
    }
    if let Err(e) = sqlx::query("UPDATE objects SET tags=$1 WHERE bucket=$2 AND key=$3")
        .bind(&tags).bind(&name).bind(&req.key).execute(&state.db).await
    {
        return db_err(e);
    }
    let _ = sqlx::query(
        "UPDATE object_versions SET tags=$1 WHERE bucket=$2 AND key=$3 \
         AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
    )
    .bind(&tags).bind(&name).bind(&req.key).execute(&state.db).await;
    state.invalidate_object(&name, &req.key).await;
    state.audit("object_tags_put", &format!("{}/{}", name, req.key), "");
    ok(json!({"key": req.key, "tags": tags}))
}

pub async fn delete_tags(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
) -> Response {
    let Some(key) = q.key.filter(|k| !k.is_empty()) else {
        return err(StatusCode::BAD_REQUEST, "key is required");
    };
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:DeleteObjectTagging", Some(&key)).await {
        return resp;
    }
    if let Err(e) = sqlx::query("UPDATE objects SET tags='{}'::jsonb WHERE bucket=$1 AND key=$2")
        .bind(&name).bind(&key).execute(&state.db).await
    {
        return db_err(e);
    }
    state.invalidate_object(&name, &key).await;
    state.audit("object_tags_delete", &format!("{}/{}", name, key), "");
    ok(json!({}))
}

// ----- bucket config (quota/cors/website/lock/encryption/replication/notification) -----

pub async fn get_bucket_config(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
) -> Response {
    let b = match authorize_bucket(&state, &user, &name).await {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let usage = sqlx::query(
        "SELECT coalesce(sum(size),0)::bigint AS bytes, count(*) AS n FROM objects \
         WHERE bucket=$1 AND NOT is_delete_marker",
    )
    .bind(&name)
    .fetch_one(&state.db)
    .await;
    let (used_bytes, used_objects) = match usage {
        Ok(r) => (r.get::<i64, _>("bytes"), r.get::<i64, _>("n")),
        Err(_) => (0, 0),
    };
    ok(json!({
        "quota_bytes": b.quota_bytes,
        "quota_objects": b.quota_objects,
        "used_bytes": used_bytes,
        "used_objects": used_objects,
        "cors": b.cors,
        "website": b.website,
        "object_lock_days": b.object_lock_days,
        "encryption": b.encryption,
        "replication": b.replication,
        "notification": sanitize_notification_output(b.notification),
        "inventory": b.inventory,
        "logging": b.logging,
    }))
}

/// Strip the encrypted webhook secret from a bucket notification config
/// before returning it to the console; expose `has_secret` instead.
pub fn sanitize_notification_output(cfg: Option<Value>) -> Value {
    match cfg {
        Some(Value::Object(mut map)) => {
            let has_secret = map
                .remove("secret_encrypted")
                .and_then(|v| v.as_str().map(|s| !s.is_empty()))
                .unwrap_or(false);
            map.insert("has_secret".to_string(), json!(has_secret));
            Value::Object(map)
        }
        Some(other) => other,
        None => Value::Null,
    }
}


/// Distinguish "field absent" (None) from "field: null" (Some(None)).
fn double_option<'de, D, T>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    Ok(Some(Option::deserialize(de)?))
}

#[derive(Deserialize)]
pub struct BucketConfigReq {
    #[serde(default, deserialize_with = "double_option")]
    quota_bytes: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double_option")]
    quota_objects: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double_option")]
    cors: Option<Option<Value>>,
    #[serde(default, deserialize_with = "double_option")]
    website: Option<Option<Value>>,
    #[serde(default, deserialize_with = "double_option")]
    object_lock_days: Option<Option<i32>>,
    encryption: Option<bool>,
    #[serde(default, deserialize_with = "double_option")]
    replication: Option<Option<Value>>,
    #[serde(default, deserialize_with = "double_option")]
    notification: Option<Option<Value>>,
    #[serde(default, deserialize_with = "double_option")]
    inventory: Option<Option<Value>>,
    #[serde(default, deserialize_with = "double_option")]
    logging: Option<Option<Value>>,
}

async fn validate_notification_config(
    state: &AppState,
    bucket: &str,
    n: &Value,
) -> Result<Value, String> {
    let obj = n.as_object().ok_or("notification must be an object or null")?;
    let target_type = obj
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("webhook")
        .trim()
        .to_ascii_lowercase();
    let target_type = match target_type.as_str() {
        "" | "webhook" | "http" | "https" => "webhook".to_string(),
        "redis" => "redis".to_string(),
        "log" => "log".to_string(),
        other => return Err(format!("notification.type {} is not supported (webhook, redis, log)", other)),
    };
    let mut out = serde_json::Map::new();
    out.insert("type".to_string(), json!(target_type));
    if target_type == "webhook" {
        let url = obj.get("url").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err("notification.url must start with http:// or https://".to_string());
        }
        out.insert("url".to_string(), json!(url));
    } else if target_type == "redis" {
        let channel = obj.get("channel").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if channel.is_empty() {
            return Err("notification.channel is required for redis targets".to_string());
        }
        out.insert("channel".to_string(), json!(channel));
    }
    let events = match obj.get("events") {
        None | Some(Value::Null) => json!(["put", "delete"]),
        Some(Value::Array(items)) => {
            let mut list: Vec<String> = Vec::new();
            for x in items {
                let s = x.as_str().ok_or("notification.events must contain strings")?;
                if !s.trim().is_empty() {
                    list.push(s.trim().to_string());
                }
            }
            if list.is_empty() {
                json!(["put", "delete"])
            } else {
                json!(list)
            }
        }
        Some(_) => return Err("notification.events must be an array".to_string()),
    };
    out.insert("events".to_string(), events);
    for field in ["prefix", "suffix"] {
        let v = match obj.get(field) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(_) => return Err(format!("notification.{} must be a string", field)),
        };
        out.insert(field.to_string(), json!(v));
    }
    if target_type == "webhook" {
        let existing_secret = sqlx::query_scalar::<_, Option<Value>>(
            "SELECT notification FROM buckets WHERE name=$1",
        )
        .bind(bucket)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .flatten()
        .and_then(|v| v.get("secret_encrypted").and_then(|s| s.as_str()).map(|s| s.to_string()))
        .unwrap_or_default();
        let secret_encrypted = match obj.get("secret") {
            None | Some(Value::Null) => existing_secret,
            Some(Value::String(s)) if s.is_empty() => String::new(),
            Some(Value::String(s)) => auth::encrypt_secret(&state.master_key, s),
            Some(_) => return Err("notification.secret must be a string".to_string()),
        };
        if !secret_encrypted.is_empty() {
            out.insert("secret_encrypted".to_string(), json!(secret_encrypted));
        }
    }
    Ok(Value::Object(out))
}

fn validate_cors(v: &Value) -> Result<Value, String> {
    let rules = v.as_array().ok_or("cors must be an array of rules")?;
    let mut out = Vec::new();
    for (i, r) in rules.iter().enumerate() {
        let str_list = |field: &str| -> Result<Vec<String>, String> {
            match r.get(field) {
                None | Some(Value::Null) => Ok(vec![]),
                Some(Value::Array(items)) => items
                    .iter()
                    .map(|x| x.as_str().map(|s| s.to_string()).ok_or_else(|| format!("cors[{}].{} must be strings", i, field)))
                    .collect(),
                _ => Err(format!("cors[{}].{} must be an array", i, field)),
            }
        };
        let origins = str_list("allowed_origins")?;
        let methods = str_list("allowed_methods")?;
        if origins.is_empty() || methods.is_empty() {
            return Err(format!("cors[{}] needs allowed_origins and allowed_methods", i));
        }
        out.push(json!({
            "allowed_origins": origins,
            "allowed_methods": methods.iter().map(|m| m.to_ascii_uppercase()).collect::<Vec<_>>(),
            "allowed_headers": str_list("allowed_headers")?,
            "expose_headers": str_list("expose_headers")?,
            "max_age_secs": r.get("max_age_secs").and_then(|x| x.as_i64()).unwrap_or(3600).clamp(0, 86400),
        }));
    }
    Ok(Value::Array(out))
}

pub async fn put_bucket_config(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<BucketConfigReq>,
) -> Response {
    if let Err(resp) = authorize_bucket(&state, &user, &name).await {
        return resp;
    }
    // Each field: absent = unchanged, null = clear, value = set.
    if let Some(q) = req.quota_bytes {
        if q.map(|v| v < 0).unwrap_or(false) {
            return err(StatusCode::BAD_REQUEST, "quota_bytes must be >= 0 or null");
        }
        if let Err(e) = sqlx::query("UPDATE buckets SET quota_bytes=$1 WHERE name=$2")
            .bind(q).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(q) = req.quota_objects {
        if q.map(|v| v < 0).unwrap_or(false) {
            return err(StatusCode::BAD_REQUEST, "quota_objects must be >= 0 or null");
        }
        if let Err(e) = sqlx::query("UPDATE buckets SET quota_objects=$1 WHERE name=$2")
            .bind(q).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(cors) = req.cors {
        let stored = match cors {
            None => None,
            Some(v) => match validate_cors(&v) {
                Ok(rules) if rules.as_array().map(|a| a.is_empty()).unwrap_or(true) => None,
                Ok(rules) => Some(rules),
                Err(msg) => return err(StatusCode::BAD_REQUEST, &msg),
            },
        };
        if let Err(e) = sqlx::query("UPDATE buckets SET cors=$1 WHERE name=$2")
            .bind(&stored).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(website) = req.website {
        if let Some(w) = &website {
            let index = w.get("index").and_then(|v| v.as_str()).unwrap_or("");
            if index.is_empty() || index.contains("..") {
                return err(StatusCode::BAD_REQUEST, "website.index is required");
            }
        }
        if let Err(e) = sqlx::query("UPDATE buckets SET website=$1 WHERE name=$2")
            .bind(&website).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(days) = req.object_lock_days {
        if days.map(|d| !(0..=36500).contains(&d)).unwrap_or(false) {
            return err(StatusCode::BAD_REQUEST, "object_lock_days must be 0-36500 or null");
        }
        let stored = days.filter(|d| *d > 0);
        if let Err(e) = sqlx::query("UPDATE buckets SET object_lock_days=$1 WHERE name=$2")
            .bind(stored).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(enc) = req.encryption {
        if enc {
            // Make sure the SSE key exists before any encrypted write.
            if let Err(e) = state.ensure_sse_key().await {
                return any_err(e);
            }
        }
        if let Err(e) = sqlx::query("UPDATE buckets SET encryption=$1 WHERE name=$2")
            .bind(enc).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(rep) = req.replication {
        if let Some(r) = &rep {
            if let Some(ds) = r.get("delete_sync") {
                if !ds.is_boolean() {
                    return err(StatusCode::BAD_REQUEST, "replication.delete_sync must be a boolean");
                }
            }
            let target = r.get("target_bucket").and_then(|v| v.as_str()).unwrap_or("");
            if target.is_empty() || target == name {
                return err(StatusCode::BAD_REQUEST, "replication.target_bucket must be another bucket");
            }
            match state.get_bucket(target).await {
                Ok(Some(tb)) => {
                    if !user.is_admin() && tb.owner_id != Some(user.id) {
                        return err(StatusCode::BAD_REQUEST, "replication target bucket does not belong to you");
                    }
                }
                Ok(None) => return err(StatusCode::BAD_REQUEST, "replication target bucket does not exist"),
                Err(e) => return db_err(e),
            }
        }
        if let Err(e) = sqlx::query("UPDATE buckets SET replication=$1 WHERE name=$2")
            .bind(&rep).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(inv) = req.inventory {
        if let Some(cfg) = &inv {
            let enabled = cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            let target = cfg.get("target_bucket").and_then(|v| v.as_str()).unwrap_or("");
            let prefix = cfg.get("prefix").and_then(|v| v.as_str()).unwrap_or("");
            if prefix.contains("..") {
                return err(StatusCode::BAD_REQUEST, "inventory.prefix must not contain ..");
            }
            if enabled && target.is_empty() {
                return err(StatusCode::BAD_REQUEST, "inventory.target_bucket is required when enabled");
            }
            if !target.is_empty() {
                match state.get_bucket(target).await {
                    Ok(Some(tb)) => {
                        if !user.is_admin() && tb.owner_id != Some(user.id) {
                            return err(StatusCode::BAD_REQUEST, "inventory target bucket does not belong to you");
                        }
                    }
                    Ok(None) => return err(StatusCode::BAD_REQUEST, "inventory target bucket does not exist"),
                    Err(e) => return db_err(e),
                }
            }
        }
        if let Err(e) = sqlx::query("UPDATE buckets SET inventory=$1 WHERE name=$2")
            .bind(&inv).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(notif) = req.notification {
        let stored = match notif {
            None => None,
            Some(n) => match validate_notification_config(&state, &name, &n).await {
                Ok(v) => Some(v),
                Err(msg) => return err(StatusCode::BAD_REQUEST, &msg),
            },
        };
        if let Err(e) = sqlx::query("UPDATE buckets SET notification=$1 WHERE name=$2")
            .bind(&stored).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    if let Some(logging) = req.logging {
        let stored = match logging {
            None => None,
            Some(cfg) => {
                let enabled = cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
                let target = cfg.get("target_bucket").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                let prefix = cfg.get("target_prefix").and_then(|v| v.as_str()).unwrap_or("").trim().trim_start_matches('/').to_string();
                if prefix.contains("..") {
                    return err(StatusCode::BAD_REQUEST, "logging.target_prefix must not contain ..");
                }
                if enabled {
                    if target.is_empty() {
                        return err(StatusCode::BAD_REQUEST, "logging.target_bucket is required when enabled");
                    }
                    match state.get_bucket(&target).await {
                        Ok(Some(tb)) => {
                            if !user.is_admin() && tb.owner_id != Some(user.id) {
                                return err(StatusCode::BAD_REQUEST, "logging target bucket does not belong to you");
                            }
                        }
                        Ok(None) => return err(StatusCode::BAD_REQUEST, "logging target bucket does not exist"),
                        Err(e) => return db_err(e),
                    }
                }
                if enabled {
                    Some(json!({"enabled": true, "target_bucket": target, "target_prefix": prefix}))
                } else {
                    None
                }
            }
        };
        if let Err(e) = sqlx::query("UPDATE buckets SET logging=$1 WHERE name=$2")
            .bind(&stored).bind(&name).execute(&state.db).await { return db_err(e); }
    }
    state.audit("bucket_config_update", &name, "");
    get_bucket_config(State(state), Extension(user), Path(name)).await
}

#[derive(Deserialize)]
pub struct ObjectLockReq {
    key: String,
    #[serde(default, deserialize_with = "double_option")]
    retain_until: Option<Option<String>>,
    legal_hold: Option<bool>,
}

pub async fn put_object_lock(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<ObjectLockReq>,
) -> Response {
    if req.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    if let Err(resp) = authorize_bucket_action(&state, &user, &name, "s3:PutObjectRetention", Some(&req.key)).await {
        return resp;
    }
    let meta = match state.get_object_row(&name, &req.key).await {
        Ok(Some(m)) if !m.is_delete_marker => m,
        Ok(_) => return err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => return db_err(e),
    };
    // Retention can only be extended while locked; legal hold can be
    // toggled by the owner (governance-style, not compliance mode).
    if let Some(retain) = &req.retain_until {
        let parsed: Option<chrono::DateTime<chrono::Utc>> = match retain {
            None => None,
            Some(raw) => match chrono::DateTime::parse_from_rfc3339(raw) {
                Ok(dt) => Some(dt.with_timezone(&chrono::Utc)),
                Err(_) => return err(StatusCode::BAD_REQUEST, "retain_until must be RFC3339 or null"),
            },
        };
        if meta.is_locked() {
            let extends = match (meta.retain_until, parsed) {
                (Some(cur), Some(new)) => new >= cur,
                _ => false,
            };
            if !extends && req.legal_hold != Some(false) {
                return err(StatusCode::FORBIDDEN, "object locked: retention can only be extended while locked");
            }
            if !extends && meta.retain_until.map(|t| t > chrono::Utc::now()).unwrap_or(false) {
                return err(StatusCode::FORBIDDEN, "object locked: retention can only be extended while locked");
            }
        }
        if let Err(e) = sqlx::query("UPDATE objects SET retain_until=$1 WHERE bucket=$2 AND key=$3")
            .bind(parsed).bind(&name).bind(&req.key).execute(&state.db).await { return db_err(e); }
        let _ = sqlx::query(
            "UPDATE object_versions SET retain_until=$1 WHERE bucket=$2 AND key=$3 \
             AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
        )
        .bind(parsed).bind(&name).bind(&req.key).execute(&state.db).await;
    }
    if let Some(hold) = req.legal_hold {
        if let Err(e) = sqlx::query("UPDATE objects SET legal_hold=$1 WHERE bucket=$2 AND key=$3")
            .bind(hold).bind(&name).bind(&req.key).execute(&state.db).await { return db_err(e); }
        let _ = sqlx::query(
            "UPDATE object_versions SET legal_hold=$1 WHERE bucket=$2 AND key=$3 \
             AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
        )
        .bind(hold).bind(&name).bind(&req.key).execute(&state.db).await;
    }
    state.invalidate_object(&name, &req.key).await;
    state.audit("object_lock_update", &format!("{}/{}", name, req.key), "");
    ok(json!({}))
}

// ----- audit / export / usage history -----

#[derive(Deserialize)]
pub struct AuditQuery {
    limit: Option<i64>,
    offset: Option<i64>,
    action: Option<String>,
    actor: Option<String>,
    target: Option<String>,
    q: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

pub async fn list_audit(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<AuditQuery>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let action = q.action.filter(|a| !a.is_empty());
    let actor = q.actor.filter(|a| !a.is_empty());
    let target = q.target.filter(|a| !a.is_empty());
    let keyword = q.q.filter(|a| !a.trim().is_empty()).map(|s| format!("%{}%", util::like_escape(s.trim())));
    let from = match q.from.as_deref().filter(|s| !s.is_empty()) {
        Some(raw) => match parse_time_param(raw) {
            Some(t) => Some(t),
            None => return err(StatusCode::BAD_REQUEST, "from must be RFC3339 or YYYY-MM-DD"),
        },
        None => None,
    };
    let to = match q.to.as_deref().filter(|s| !s.is_empty()) {
        Some(raw) => match parse_time_param(raw) {
            Some(t) => Some(t),
            None => return err(StatusCode::BAD_REQUEST, "to must be RFC3339 or YYYY-MM-DD"),
        },
        None => None,
    };
    let filter = "($1::text IS NULL OR action=$1) \
         AND ($2::text IS NULL OR actor ILIKE $2 ESCAPE '\\') \
         AND ($3::text IS NULL OR target ILIKE $3 ESCAPE '\\') \
         AND ($4::text IS NULL OR actor ILIKE $4 ESCAPE '\\' OR target ILIKE $4 ESCAPE '\\' \
              OR detail ILIKE $4 ESCAPE '\\' OR ip ILIKE $4 ESCAPE '\\') \
         AND ($5::timestamptz IS NULL OR created_at >= $5) \
         AND ($6::timestamptz IS NULL OR created_at <= $6)";
    let total: i64 = sqlx::query_scalar(&format!(
        "SELECT count(*) FROM audit_log WHERE {}",
        filter
    ))
    .bind(&action)
    .bind(&actor)
    .bind(&target)
    .bind(&keyword)
    .bind(from)
    .bind(to)
    .fetch_one(&state.db)
    .await
    .unwrap_or(0);
    match sqlx::query(&format!(
        "SELECT id,actor,action,target,ip,detail,created_at FROM audit_log \
         WHERE {} ORDER BY id DESC LIMIT $7 OFFSET $8",
        filter
    ))
    .bind(&action)
    .bind(&actor)
    .bind(&target)
    .bind(&keyword)
    .bind(from)
    .bind(to)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(json!({
            "total": total, "limit": limit, "offset": offset,
            "items": rows.iter().map(|r| json!({
                "id": r.get::<i64,_>("id"),
                "actor": r.get::<String,_>("actor"),
                "action": r.get::<String,_>("action"),
                "target": r.get::<String,_>("target"),
                "ip": r.get::<String,_>("ip"),
                "detail": r.get::<String,_>("detail"),
                "created_at": util::iso8601(r.get("created_at")),
            })).collect::<Vec<_>>(),
        })),
        Err(e) => db_err(e),
    }
}

pub async fn audit_detail(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i64>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    match sqlx::query(
        "SELECT id,actor,action,target,ip,detail,created_at FROM audit_log WHERE id=$1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await
    {
        Ok(Some(r)) => {
            let detail: String = r.get("detail");
            let detail_json: Option<Value> = serde_json::from_str(&detail).ok();
            ok(json!({
                "id": r.get::<i64,_>("id"),
                "actor": r.get::<String,_>("actor"),
                "action": r.get::<String,_>("action"),
                "target": r.get::<String,_>("target"),
                "ip": r.get::<String,_>("ip"),
                "detail": detail,
                "detail_json": detail_json,
                "created_at": util::iso8601(r.get("created_at")),
            }))
        }
        Ok(None) => err(StatusCode::NOT_FOUND, "audit entry not found"),
        Err(e) => db_err(e),
    }
}

pub async fn export_config(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let buckets = sqlx::query(
        "SELECT b.name,b.versioning,b.policy,b.lifecycle,b.quota_bytes,b.quota_objects,b.cors, \
                b.website,b.object_lock_days,b.encryption,b.replication,b.notification,b.inventory,b.logging, \
                coalesce(u.username,'') AS owner, b.created_at \
         FROM buckets b LEFT JOIN admin_users u ON u.id=b.owner_id ORDER BY b.name",
    )
    .fetch_all(&state.db)
    .await;
    let buckets = match buckets {
        Ok(rows) => rows.iter().map(|r| json!({
            "name": r.get::<String,_>("name"),
            "owner": r.get::<String,_>("owner"),
            "versioning": r.get::<String,_>("versioning"),
            "policy": r.try_get::<Option<Value>,_>("policy").ok().flatten(),
            "lifecycle": r.try_get::<Option<Value>,_>("lifecycle").ok().flatten(),
            "quota_bytes": r.try_get::<Option<i64>,_>("quota_bytes").ok().flatten(),
            "quota_objects": r.try_get::<Option<i64>,_>("quota_objects").ok().flatten(),
            "cors": r.try_get::<Option<Value>,_>("cors").ok().flatten(),
            "website": r.try_get::<Option<Value>,_>("website").ok().flatten(),
            "object_lock_days": r.try_get::<Option<i32>,_>("object_lock_days").ok().flatten(),
            "encryption": r.try_get::<bool,_>("encryption").unwrap_or(false),
            "replication": r.try_get::<Option<Value>,_>("replication").ok().flatten(),
            "notification": sanitize_notification_output(r.try_get::<Option<Value>,_>("notification").ok().flatten()),
            "inventory": r.try_get::<Option<Value>,_>("inventory").ok().flatten(),
            "logging": r.try_get::<Option<Value>,_>("logging").ok().flatten(),
            "created_at": util::iso8601(r.get("created_at")),
        })).collect::<Vec<_>>(),
        Err(e) => return db_err(e),
    };
    let users = sqlx::query("SELECT username,role,disabled,totp_enabled,created_at,policy FROM admin_users ORDER BY id")
        .fetch_all(&state.db).await
        .map(|rows| rows.iter().map(|r| json!({
            "username": r.get::<String,_>("username"),
            "role": r.get::<String,_>("role"),
            "disabled": r.get::<bool,_>("disabled"),
            "totp_enabled": r.get::<bool,_>("totp_enabled"),
            "policy": r.try_get::<Option<Value>,_>("policy").ok().flatten(),
            "created_at": util::iso8601(r.get("created_at")),
        })).collect::<Vec<_>>())
        .unwrap_or_default();
    let keys = sqlx::query(
        "SELECT k.access_key,k.description,k.permission,k.buckets,coalesce(u.username,'') AS owner,k.created_at \
         FROM access_keys k LEFT JOIN admin_users u ON u.id=k.user_id ORDER BY k.id",
    )
    .fetch_all(&state.db).await
        .map(|rows| rows.iter().map(|r| json!({
            "access_key": r.get::<String,_>("access_key"),
            "description": r.get::<String,_>("description"),
            "permission": r.get::<String,_>("permission"),
            "buckets": r.try_get::<Option<Value>,_>("buckets").ok().flatten(),
            "owner": r.get::<String,_>("owner"),
            "created_at": util::iso8601(r.get("created_at")),
        })).collect::<Vec<_>>())
        .unwrap_or_default();
    state.audit("config_export", "system", "");
    let body = json!({
        "exported_at": util::iso8601(chrono::Utc::now()),
        "settings": settings_json(&state).await,
        "buckets": buckets,
        "users": users,
        "access_keys": keys,
    });
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CONTENT_DISPOSITION, "attachment; filename=\"object-store-config.json\"")
        .body(Body::from(body.to_string()))
        .unwrap()
}

pub async fn import_config(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(body): Json<Value>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let dry_run = body.get("dry_run").and_then(|v| v.as_bool()).unwrap_or(false);
    let cfg = body.get("config").unwrap_or(&body);
    if !cfg.is_object() || (cfg.get("settings").is_none() && cfg.get("buckets").is_none()) {
        return err(
            StatusCode::BAD_REQUEST,
            "import body must be an exported config JSON with settings/buckets",
        );
    }
    let mut settings_applied = 0i64;
    let mut buckets_created = 0i64;
    let mut buckets_updated = 0i64;
    let mut warnings: Vec<String> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();
    let ignored_fields = vec![
        "storage_prefix",
        "read_only_mode",
        "maintenance_mode",
        "oidc_has_secret",
        "ldap_has_password",
        "external_backup_has_secret",
        "alert_webhook_has_secret",
    ];

    if let Some(settings) = cfg.get("settings").and_then(|v| v.as_object()) {
        let mut apply: Vec<(String, String)> = Vec::new();
        let num_ranges: Vec<(&str, f64, f64)> = vec![
            ("backup_interval_hours", 0.0, 8760.0),
            ("backup_keep", 0.0, 1000.0),
            ("alert_disk_pct", 0.0, 100.0),
            ("alert_quota_pct", 0.0, 100.0),
            ("upload_rate_mbps", 0.0, 100000.0),
            ("download_rate_mbps", 0.0, 100000.0),
            ("recycle_retention_days", 0.0, 3650.0),
            ("integrity_interval_hours", 0.0, 8760.0),
            ("external_backup_interval_hours", 0.0, 8760.0),
            ("audit_retention_days", 0.0, 3650.0),
            ("multipart_part_size_mb", 1.0, 1024.0),
        ];
        for (key, min, max) in num_ranges {
            if let Some(v) = settings.get(key) {
                match v.as_f64() {
                    Some(n) if n >= min && n <= max => {
                        let stored = if key == "backup_keep"
                            || key == "recycle_retention_days"
                            || key == "integrity_interval_hours"
                            || key == "external_backup_interval_hours"
                            || key == "audit_retention_days"
                            || key == "backup_interval_hours"
                            || key == "multipart_part_size_mb"
                        {
                            format!("{}", n as i64)
                        } else {
                            format!("{}", n)
                        };
                        apply.push((key.to_string(), stored));
                        settings_applied += 1;
                    }
                    _ => warnings.push(format!("settings.{} out of range or invalid; skipped", key)),
                }
            }
        }
        let string_fields = [
            "backup_target_bucket",
            "alert_webhook_url",
            "oidc_issuer",
            "oidc_client_id",
            "oidc_redirect_uri",
            "oidc_admin_group",
            "ldap_url",
            "ldap_base_dn",
            "ldap_bind_dn",
            "ldap_user_attr",
            "external_backup_endpoint",
            "external_backup_bucket",
            "external_backup_access_key",
            "external_backup_prefix",
            "external_backup_region",
            "virtual_host_domain",
        ];
        for key in string_fields {
            if let Some(v) = settings.get(key) {
                let Some(s) = v.as_str() else {
                    warnings.push(format!("settings.{} is not a string; skipped", key));
                    continue;
                };
                let s = s.trim();
                let lower = s.to_ascii_lowercase();
                let mut bad = false;
                match key {
                    "backup_target_bucket" | "external_backup_bucket" => {
                        if !s.is_empty() && !util::valid_bucket_name(s) {
                            bad = true;
                        }
                    }
                    "alert_webhook_url" => {
                        if !s.is_empty()
                            && !(lower.starts_with("http://") || lower.starts_with("https://"))
                        {
                            bad = true;
                        }
                    }
                    "oidc_issuer" | "oidc_redirect_uri" | "external_backup_endpoint" => {
                        if !s.is_empty()
                            && !(lower.starts_with("http://") || lower.starts_with("https://"))
                        {
                            bad = true;
                        }
                    }
                    "ldap_url" => {
                        if !s.is_empty()
                            && !(lower.starts_with("ldap://") || lower.starts_with("ldaps://"))
                        {
                            bad = true;
                        }
                    }
                    "external_backup_prefix" => {
                        if s.contains("..") {
                            bad = true;
                        }
                    }
                    "virtual_host_domain" => {
                        let d = s.trim_start_matches('.').trim_end_matches('.');
                        if !d.is_empty()
                            && !(d.contains('.')
                                && d.split('.').all(|seg| {
                                    !seg.is_empty()
                                        && seg.chars().all(|c| {
                                            c.is_ascii_alphanumeric() || c == '-'
                                        })
                                }))
                        {
                            bad = true;
                        }
                    }
                    _ => {}
                }
                if bad {
                    warnings.push(format!("settings.{} invalid; skipped", key));
                    continue;
                }
                let cleaned = if key == "external_backup_prefix" || key == "external_backup_endpoint" {
                    s.trim_end_matches('/').trim_start_matches('/').to_string()
                } else if key == "virtual_host_domain" {
                    s.trim_start_matches('.').trim_end_matches('.').to_ascii_lowercase()
                } else {
                    s.to_string()
                };
                if key == "virtual_host_domain" {
                    if !dry_run {
                        if let Err(e) = state.set_setting(key, &cleaned).await {
                            return db_err(e);
                        }
                        *state.virtual_host_domain.write().unwrap() = cleaned;
                    }
                } else {
                    apply.push((key.to_string(), cleaned));
                }
                settings_applied += 1;
            }
        }
        if !dry_run {
            for (key, value) in &apply {
                if let Err(e) = state.set_setting(key, value).await {
                    return db_err(e);
                }
            }
        }
    }

    if let Some(buckets) = cfg.get("buckets").and_then(|v| v.as_array()) {
        let mut seen: Vec<String> = Vec::new();
        for (idx, b) in buckets.iter().enumerate() {
            let Some(name) = b.get("name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else {
                errors.push(json!({"index": idx, "error": "bucket name is required"}));
                continue;
            };
            if !util::valid_bucket_name(name) {
                errors.push(json!({"bucket": name, "error": "invalid bucket name"}));
                continue;
            }
            if seen.contains(&name.to_string()) {
                errors.push(json!({"bucket": name, "error": "duplicate bucket entry"}));
                continue;
            }
            seen.push(name.to_string());
            let existing = match state.get_bucket(name).await {
                Ok(v) => v,
                Err(e) => {
                    errors.push(json!({"bucket": name, "error": format!("{}", e)}));
                    continue;
                }
            };
            let mut owner_id: Option<i32> = match b.get("owner").and_then(|v| v.as_str()) {
                Some(owner) if !owner.is_empty() => sqlx::query_scalar::<_, i32>(
                    "SELECT id FROM admin_users WHERE username=$1",
                )
                .bind(owner)
                .fetch_optional(&state.db)
                .await
                .ok()
                .flatten(),
                _ => existing.as_ref().and_then(|e| e.owner_id),
            };
            if owner_id.is_none() && existing.is_none() && !dry_run {
                owner_id = Some(user.id);
            }
            let existing_versioning = existing
                .as_ref()
                .map(|e| e.versioning.clone())
                .unwrap_or_else(|| "disabled".to_string());
            let versioning = b
                .get("versioning")
                .and_then(|v| v.as_str())
                .filter(|v| *v == "enabled" || *v == "suspended")
                .map(|v| v.to_string())
                .unwrap_or(existing_versioning);
            let quota_bytes = b.get("quota_bytes").and_then(|v| v.as_i64());
            let quota_objects = b.get("quota_objects").and_then(|v| v.as_i64());
            let object_lock_days = b
                .get("object_lock_days")
                .and_then(|v| v.as_i64())
                .filter(|d| (1..=36500).contains(d))
                .map(|d| d as i32);
            let encryption = b.get("encryption").and_then(|v| v.as_bool()).unwrap_or(false);
            let null_if_null = |key: &str| -> Option<Value> {
                match b.get(key) {
                    Some(v) if !v.is_null() => Some(v.clone()),
                    _ => None,
                }
            };
            let notification = null_if_null("notification").and_then(|mut n| {
                if let Some(obj) = n.as_object_mut() {
                    obj.remove("secret_encrypted");
                    obj.remove("has_secret");
                }
                if n.get("type").and_then(|v| v.as_str()) == Some("webhook")
                    && n.get("url").and_then(|v| v.as_str()).unwrap_or("").is_empty()
                {
                    None
                } else {
                    Some(n)
                }
            });
            let lifecycle_clean: Option<Value> = match b.get("lifecycle").filter(|v| !v.is_null()) {
                Some(lc) => match store::validate_lifecycle_rules(lc) {
                    Ok(rules) if !rules.is_empty() => {
                        Some(Value::Array(rules.iter().map(|r| r.to_json()).collect()))
                    }
                    Ok(_) => None,
                    Err(msg) => {
                        warnings.push(format!(
                            "buckets.{} lifecycle invalid ({}); skipped",
                            name, msg
                        ));
                        None
                    }
                },
                None => None,
            };
            if b.get("notification")
                .and_then(|n| n.get("has_secret"))
                .and_then(|v| v.as_bool())
                == Some(true)
            {
                warnings.push(format!(
                    "buckets.{} notification webhook signing secret is never exported; re-enter it after import",
                    name
                ));
            }
            if !dry_run {
                if existing.is_none() {
                    if let Err(e) = sqlx::query(
                        "INSERT INTO buckets(name,owner_id) VALUES($1,$2) ON CONFLICT(name) DO NOTHING",
                    )
                    .bind(name)
                    .bind(owner_id)
                    .execute(&state.db)
                    .await
                    {
                        errors.push(json!({"bucket": name, "error": format!("{}", e)}));
                        continue;
                    }
                }
                if encryption {
                    if let Err(e) = state.ensure_sse_key().await {
                        errors.push(json!({"bucket": name, "error": format!("{}", e)}));
                        continue;
                    }
                }
                if let Err(e) = sqlx::query(
                    "UPDATE buckets SET owner_id=coalesce($2,owner_id), versioning=$3, policy=$4, \
                        lifecycle=$5, quota_bytes=$6, quota_objects=$7, cors=$8, website=$9, \
                        object_lock_days=$10, encryption=$11, replication=$12, notification=$13, \
                        inventory=$14, logging=$15 WHERE name=$1",
                )
                .bind(name)
                .bind(owner_id)
                .bind(&versioning)
                .bind(null_if_null("policy"))
                .bind(lifecycle_clean)
                .bind(quota_bytes)
                .bind(quota_objects)
                .bind(null_if_null("cors"))
                .bind(null_if_null("website"))
                .bind(object_lock_days)
                .bind(encryption)
                .bind(null_if_null("replication"))
                .bind(&notification)
                .bind(null_if_null("inventory"))
                .bind(null_if_null("logging"))
                .execute(&state.db)
                .await
                {
                    errors.push(json!({"bucket": name, "error": format!("{}", e)}));
                    continue;
                }
            }
            if existing.is_some() {
                buckets_updated += 1;
            } else {
                buckets_created += 1;
            }
        }
    }
    if cfg.get("users").is_some() {
        warnings.push("users are not modified by config import (passwords are never exported)".to_string());
    }
    if cfg.get("access_keys").is_some() {
        warnings.push("access keys are not modified by config import (secrets are never exported)".to_string());
    }
    let summary = json!({
        "dry_run": dry_run,
        "settings_applied": settings_applied,
        "buckets_created": buckets_created,
        "buckets_updated": buckets_updated,
        "warnings": warnings,
        "errors": errors,
        "ignored_fields": ignored_fields,
    });
    state.audit(
        "config_import",
        "system",
        &format!(
            "dry_run={} settings={} created={} updated={} errors={}",
            dry_run,
            settings_applied,
            buckets_created,
            buckets_updated,
            summary["errors"].as_array().map(|a| a.len()).unwrap_or(0)
        ),
    );
    ok(summary)
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    days: Option<i64>,
    bucket: Option<String>,
}

pub async fn stats_history(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<HistoryQuery>,
) -> Response {
    let days = q.days.unwrap_or(30).clamp(1, 365) as i32;
    if let Some(bucket) = q.bucket.filter(|b| !b.is_empty()) {
        if let Err(resp) = authorize_bucket(&state, &user, &bucket).await {
            return resp;
        }
        // First view before the hourly snapshot has covered this bucket:
        // take one now so the series is not empty.
        let existing: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM usage_bucket_snapshots WHERE bucket=$1",
        )
        .bind(&bucket)
        .fetch_one(&state.db)
        .await
        .unwrap_or(0);
        if existing == 0 {
            let _ = state.take_usage_snapshot().await;
        }
        return match sqlx::query(
            "SELECT total_bytes,objects,created_at FROM usage_bucket_snapshots \
             WHERE bucket=$1 AND created_at > now() - make_interval(days => $2::int) \
             ORDER BY created_at ASC",
        )
        .bind(&bucket)
        .bind(days)
        .fetch_all(&state.db)
        .await
        {
            Ok(rows) => ok(Value::Array(rows.iter().map(|r| json!({
                "bucket": bucket,
                "total_bytes": r.get::<i64,_>("total_bytes"),
                "objects": r.get::<i64,_>("objects"),
                "buckets": 1,
                "created_at": util::iso8601(r.get("created_at")),
            })).collect())),
            Err(e) => db_err(e),
        };
    }
    // Aggregate snapshots of the signed-in user's own buckets.
    match sqlx::query(
        "SELECT coalesce(sum(s.total_bytes),0)::bigint AS total_bytes, \
                coalesce(sum(s.objects),0)::bigint AS objects, \
                count(DISTINCT s.bucket) AS buckets, s.created_at \
         FROM usage_bucket_snapshots s JOIN buckets b ON b.name=s.bucket \
         WHERE b.owner_id=$1 AND s.created_at > now() - make_interval(days => $2::int) \
         GROUP BY s.created_at ORDER BY s.created_at ASC",
    )
    .bind(user.id)
    .bind(days)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(Value::Array(rows.iter().map(|r| json!({
            "total_bytes": r.get::<i64,_>("total_bytes"),
            "objects": r.get::<i64,_>("objects"),
            "buckets": r.get::<i64,_>("buckets"),
            "created_at": util::iso8601(r.get("created_at")),
        })).collect())),
        Err(e) => db_err(e),
    }
}

// ----- TOTP management -----

pub async fn totp_status(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    let enabled: bool = sqlx::query_scalar("SELECT totp_enabled FROM admin_users WHERE id=$1")
        .bind(user.id).fetch_optional(&state.db).await.ok().flatten().unwrap_or(false);
    ok(json!({"enabled": enabled}))
}

pub async fn totp_setup(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    let enabled: bool = sqlx::query_scalar("SELECT totp_enabled FROM admin_users WHERE id=$1")
        .bind(user.id).fetch_optional(&state.db).await.ok().flatten().unwrap_or(false);
    if enabled {
        return err(StatusCode::CONFLICT, "totp is already enabled; disable it first");
    }
    let secret = auth::new_totp_secret();
    if let Err(e) = sqlx::query("UPDATE admin_users SET totp_secret=$1, totp_enabled=false WHERE id=$2")
        .bind(&secret).bind(user.id).execute(&state.db).await
    {
        return db_err(e);
    }
    ok(json!({
        "secret": secret,
        "otpauth_url": format!(
            "otpauth://totp/ObjectStore:{}?secret={}&issuer=ObjectStore&digits=6&period=30",
            util::aws_uri_encode(&user.username, true), secret
        ),
    }))
}

#[derive(Deserialize)]
pub struct TotpCodeReq {
    code: String,
}

pub async fn totp_enable(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<TotpCodeReq>,
) -> Response {
    let secret: Option<String> = sqlx::query_scalar("SELECT totp_secret FROM admin_users WHERE id=$1")
        .bind(user.id).fetch_optional(&state.db).await.ok().flatten();
    let Some(secret) = secret else {
        return err(StatusCode::BAD_REQUEST, "run totp setup first");
    };
    if !auth::totp_verify(&secret, &req.code) {
        return err(StatusCode::BAD_REQUEST, "invalid totp code");
    }
    let (codes, hashes) = generate_recovery_codes();
    let now_step = chrono::Utc::now().timestamp().div_euclid(30);
    if let Err(e) = sqlx::query(
        "UPDATE admin_users SET totp_enabled=true, totp_recovery_codes=$1, totp_last_step=$2 WHERE id=$3",
    )
    .bind(json!(hashes))
    .bind(now_step)
    .bind(user.id)
    .execute(&state.db)
    .await
    {
        return db_err(e);
    }
    state.audit("totp_enable", &user.username, "");
    ok(json!({"enabled": true, "recovery_codes": codes}))
}

#[derive(Deserialize)]
pub struct TotpRecoveryReq {
    password: String,
    code: String,
}

pub async fn totp_regenerate_recovery_codes(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<TotpRecoveryReq>,
) -> Response {
    let row = sqlx::query(
        "SELECT password_hash, totp_secret, totp_enabled, totp_last_step FROM admin_users WHERE id=$1",
    )
    .bind(user.id)
    .fetch_optional(&state.db)
    .await;
    let row = match row {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "user not found"),
        Err(e) => return db_err(e),
    };
    if !util::verify_password(&req.password, &row.get::<String, _>("password_hash")) {
        return err(StatusCode::BAD_REQUEST, "password is incorrect");
    }
    if !row.get::<bool, _>("totp_enabled") {
        return err(StatusCode::BAD_REQUEST, "totp is not enabled");
    }
    let secret: Option<String> = row.get("totp_secret");
    let last_step: Option<i64> = row.try_get("totp_last_step").ok().flatten();
    let Some(secret) = secret else {
        return err(StatusCode::BAD_REQUEST, "totp secret is missing");
    };
    let Some(step) = auth::totp_verify_step(&secret, &req.code, last_step) else {
        return err(StatusCode::BAD_REQUEST, "invalid totp code");
    };
    let (codes, hashes) = generate_recovery_codes();
    if let Err(e) = sqlx::query(
        "UPDATE admin_users SET totp_recovery_codes=$1, totp_last_step=$2 WHERE id=$3",
    )
    .bind(json!(hashes))
    .bind(step)
    .bind(user.id)
    .execute(&state.db)
    .await
    {
        return db_err(e);
    }
    state.audit("totp_recovery_regenerate", &user.username, "");
    ok(json!({ "recovery_codes": codes }))
}

#[derive(Deserialize)]
pub struct TotpDisableReq {
    password: String,
    code: Option<String>,
}

pub async fn totp_disable(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<TotpDisableReq>,
) -> Response {
    let row = sqlx::query("SELECT password_hash, totp_secret, totp_enabled, totp_last_step FROM admin_users WHERE id=$1")
        .bind(user.id).fetch_optional(&state.db).await;
    let row = match row {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "user not found"),
        Err(e) => return db_err(e),
    };
    if !util::verify_password(&req.password, &row.get::<String, _>("password_hash")) {
        return err(StatusCode::BAD_REQUEST, "password is incorrect");
    }
    if row.get::<bool, _>("totp_enabled") {
        let secret: Option<String> = row.get("totp_secret");
        let last_step: Option<i64> = row.try_get("totp_last_step").ok().flatten();
        let ok_code = match (&secret, &req.code) {
            (Some(s), Some(c)) => auth::totp_verify_step(s, c, last_step).is_some(),
            _ => false,
        };
        if !ok_code {
            return err(StatusCode::BAD_REQUEST, "valid totp code is required to disable");
        }
    }
    if let Err(e) = sqlx::query(
        "UPDATE admin_users SET totp_enabled=false, totp_secret=NULL, totp_recovery_codes=NULL, totp_last_step=NULL WHERE id=$1",
    )
    .bind(user.id).execute(&state.db).await
    {
        return db_err(e);
    }
    state.audit("totp_disable", &user.username, "");
    ok(json!({"enabled": false}))
}


// ---------- v4 features (REST) ----------

/// Bucket names the user may list under their IAM policy (None = no
/// policy restriction, i.e. admin or policy-less user).
async fn iam_allowed_buckets(state: &AppState, user: &UserInfo) -> Option<Vec<String>> {
    if user.is_admin() || user.policy.is_none() {
        return None;
    }
    let rows = sqlx::query("SELECT name FROM buckets WHERE owner_id=$1 ORDER BY name")
        .bind(user.id)
        .fetch_all(&state.db)
        .await
        .unwrap_or_default();
    Some(
        rows.iter()
            .map(|r| r.get::<String, _>("name"))
            .filter(|b| policy_allows(user, "s3:ListBucket", b, None))
            .collect(),
    )
}

// ----- 1. advanced search -----

#[derive(Deserialize)]
pub struct SearchQuery {
    bucket: Option<String>,
    q: Option<String>,
    tag_key: Option<String>,
    tag_value: Option<String>,
    min_size: Option<i64>,
    max_size: Option<i64>,
    from: Option<String>,
    to: Option<String>,
    ext: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

fn parse_time_param(raw: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(raw) {
        return Some(dt.with_timezone(&chrono::Utc));
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        return Some(chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(
            d.and_hms_opt(0, 0, 0)?,
            chrono::Utc,
        ));
    }
    None
}

pub async fn search_objects(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<SearchQuery>,
) -> Response {
    let bucket = q.bucket.clone().filter(|b| !b.is_empty());
    if let Some(b) = &bucket {
        if let Err(resp) =
            authorize_bucket_action(&state, &user, b, "s3:ListBucket", None).await
        {
            return resp;
        }
    }
    let from = match &q.from {
        Some(raw) if !raw.is_empty() => match parse_time_param(raw) {
            Some(t) => Some(t),
            None => return err(StatusCode::BAD_REQUEST, "from must be RFC3339 or YYYY-MM-DD"),
        },
        _ => None,
    };
    let to = match &q.to {
        Some(raw) if !raw.is_empty() => match parse_time_param(raw) {
            Some(t) => Some(t),
            None => return err(StatusCode::BAD_REQUEST, "to must be RFC3339 or YYYY-MM-DD"),
        },
        _ => None,
    };
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let allowed = iam_allowed_buckets(&state, &user).await;

    let build = |select: &str| {
        let mut qb = sqlx::QueryBuilder::<sqlx::Postgres>::new(select);
        qb.push(" FROM objects o JOIN buckets b ON b.name=o.bucket WHERE NOT o.is_delete_marker");
        qb.push(" AND (");
        qb.push_bind(user.is_admin());
        qb.push(" OR b.owner_id=");
        qb.push_bind(user.id);
        qb.push(")");
        if let Some(b) = &bucket {
            qb.push(" AND o.bucket=");
            qb.push_bind(b.clone());
        }
        if let Some(list) = &allowed {
            qb.push(" AND o.bucket = ANY(");
            qb.push_bind(list.clone());
            qb.push(")");
        }
        if let Some(text) = q.q.clone().filter(|v| !v.is_empty()) {
            qb.push(" AND o.key ILIKE ");
            qb.push_bind(format!("%{}%", util::like_escape(&text)));
            qb.push(" ESCAPE '\\'");
        }
        match (&q.tag_key, &q.tag_value) {
            (Some(k), Some(v)) if !k.is_empty() => {
                qb.push(" AND o.tags @> ");
                qb.push_bind(json!({ k.clone(): v.clone() }));
            }
            (Some(k), None) if !k.is_empty() => {
                qb.push(" AND o.tags ? ");
                qb.push_bind(k.clone());
            }
            (None, Some(v)) => {
                qb.push(" AND EXISTS (SELECT 1 FROM jsonb_each_text(o.tags) e WHERE e.value=");
                qb.push_bind(v.clone());
                qb.push(")");
            }
            _ => {}
        }
        if let Some(min) = q.min_size {
            qb.push(" AND o.size >= ");
            qb.push_bind(min);
        }
        if let Some(max) = q.max_size {
            qb.push(" AND o.size <= ");
            qb.push_bind(max);
        }
        if let Some(t) = from {
            qb.push(" AND o.updated_at >= ");
            qb.push_bind(t);
        }
        if let Some(t) = to {
            qb.push(" AND o.updated_at <= ");
            qb.push_bind(t);
        }
        if let Some(ext) = q.ext.clone().filter(|v| !v.is_empty()) {
            let ext = ext.trim_start_matches('.');
            qb.push(" AND o.key ILIKE ");
            qb.push_bind(format!("%.{}", util::like_escape(ext)));
            qb.push(" ESCAPE '\\'");
        }
        qb
    };

    let total: i64 = match build("SELECT count(*)").build_query_scalar().fetch_one(&state.db).await {
        Ok(v) => v,
        Err(e) => return db_err(e),
    };
    let mut qb = build(
        "SELECT o.bucket,o.key,o.size,o.etag,o.content_type,o.updated_at,o.tags,o.storage_class",
    );
    qb.push(" ORDER BY o.bucket, o.key LIMIT ");
    qb.push_bind(limit);
    qb.push(" OFFSET ");
    qb.push_bind(offset);
    match qb.build().fetch_all(&state.db).await {
        Ok(rows) => ok(json!({
            "items": rows.iter().map(|r| json!({
                "bucket": r.get::<String,_>("bucket"),
                "key": r.get::<String,_>("key"),
                "size": r.get::<i64,_>("size"),
                "etag": r.get::<String,_>("etag"),
                "content_type": r.get::<String,_>("content_type"),
                "last_modified": util::iso8601(r.get("updated_at")),
                "tags": r.try_get::<Value,_>("tags").unwrap_or_else(|_| json!({})),
                "storage_class": r.try_get::<Option<String>,_>("storage_class").ok().flatten()
                    .unwrap_or_else(|| "STANDARD".to_string()),
            })).collect::<Vec<_>>(),
            "total": total,
            "limit": limit,
            "offset": offset,
        })),
        Err(e) => db_err(e),
    }
}

// ----- 2. recycle bin -----

#[derive(Deserialize)]
pub struct RecycleQuery {
    bucket: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn list_recycle(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<RecycleQuery>,
) -> Response {
    let bucket = q.bucket.filter(|b| !b.is_empty());
    if let Some(b) = &bucket {
        if let Err(resp) = authorize_bucket(&state, &user, b).await {
            return resp;
        }
    }
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let allowed = iam_allowed_buckets(&state, &user).await;
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM objects o JOIN buckets b ON b.name=o.bucket \
         WHERE o.is_delete_marker AND ($1 OR b.owner_id=$2) \
           AND ($3::text IS NULL OR o.bucket=$3) \
           AND ($4::text[] IS NULL OR o.bucket = ANY($4))",
    )
    .bind(user.is_admin())
    .bind(user.id)
    .bind(&bucket)
    .bind(&allowed)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return db_err(e),
    };
    match sqlx::query(
        "SELECT o.bucket,o.key,o.version_id,o.updated_at, \
                coalesce((SELECT v.size FROM object_versions v \
                          WHERE v.bucket=o.bucket AND v.key=o.key AND NOT v.is_delete_marker \
                          ORDER BY v.id DESC LIMIT 1), 0)::bigint AS size \
         FROM objects o JOIN buckets b ON b.name=o.bucket \
         WHERE o.is_delete_marker AND ($1 OR b.owner_id=$2) \
           AND ($3::text IS NULL OR o.bucket=$3) \
           AND ($4::text[] IS NULL OR o.bucket = ANY($4)) \
         ORDER BY o.updated_at DESC, o.bucket, o.key LIMIT $5 OFFSET $6",
    )
    .bind(user.is_admin())
    .bind(user.id)
    .bind(&bucket)
    .bind(&allowed)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(json!({
            "items": rows.iter().map(|r| json!({
                "bucket": r.get::<String,_>("bucket"),
                "key": r.get::<String,_>("key"),
                "version_id": r.try_get::<Option<String>,_>("version_id").ok().flatten(),
                "deleted_at": util::iso8601(r.get("updated_at")),
                "size": r.get::<i64,_>("size"),
            })).collect::<Vec<_>>(),
            "total": total,
            "limit": limit,
            "offset": offset,
        })),
        Err(e) => db_err(e),
    }
}

#[derive(Deserialize)]
pub struct RecycleItemRef {
    bucket: String,
    key: String,
}

#[derive(Deserialize)]
pub struct RecycleReq {
    bucket: Option<String>,
    key: Option<String>,
    items: Option<Vec<RecycleItemRef>>,
}

impl RecycleReq {
    fn into_items(self) -> Result<Vec<RecycleItemRef>, String> {
        if let Some(items) = self.items {
            if items.is_empty() || items.len() > 1000 {
                return Err("items must contain 1-1000 entries".to_string());
            }
            if items.iter().any(|i| i.bucket.is_empty() || i.key.is_empty()) {
                return Err("items entries require bucket and key".to_string());
            }
            return Ok(items);
        }
        let bucket = self.bucket.unwrap_or_default();
        let key = self.key.unwrap_or_default();
        if key.is_empty() || bucket.is_empty() {
            return Err("key is required".to_string());
        }
        Ok(vec![RecycleItemRef { bucket, key }])
    }
}

async fn restore_recycle_one(
    state: &AppState,
    user: &UserInfo,
    bucket: &str,
    key: &str,
) -> Result<(), (StatusCode, String)> {
    if authorize_bucket_action(state, user, bucket, "s3:PutObject", Some(key))
        .await
        .is_err()
    {
        return Err((StatusCode::FORBIDDEN, "access denied".to_string()));
    }
    let ptr = match state.get_object_row(bucket, key).await {
        Ok(Some(m)) if m.is_delete_marker => m,
        Ok(Some(_)) => {
            return Err((
                StatusCode::NOT_FOUND,
                "deleted object not found in recycle bin".to_string(),
            ))
        }
        Ok(None) => {
            return Err((
                StatusCode::NOT_FOUND,
                "deleted object not found in recycle bin".to_string(),
            ))
        }
        Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, format!("{}", e))),
    };
    let has_live: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM object_versions WHERE bucket=$1 AND key=$2 AND NOT is_delete_marker)",
    )
    .bind(bucket)
    .bind(key)
    .fetch_one(&state.db)
    .await
    .unwrap_or(false);
    if !has_live {
        return Err((StatusCode::NOT_FOUND, "no previous version to restore".to_string()));
    }
    let result = match &ptr.version_id {
        Some(vid) => state.delete_version(bucket, key, vid).await.map(|_| ()),
        None => sqlx::query("DELETE FROM objects WHERE bucket=$1 AND key=$2")
            .bind(bucket)
            .bind(key)
            .execute(&state.db)
            .await
            .map(|_| ())
            .map_err(|e| anyhow::anyhow!("{}", e)),
    };
    match result {
        Ok(()) => {
            state.invalidate_object(bucket, key).await;
            state.audit("recycle_restore", &format!("{}/{}", bucket, key), "");
            Ok(())
        }
        Err(e) => Err((StatusCode::BAD_REQUEST, format!("{}", e))),
    }
}

async fn purge_recycle_one(
    state: &AppState,
    user: &UserInfo,
    bucket: &str,
    key: &str,
) -> Result<(), (StatusCode, String)> {
    if authorize_bucket_action(state, user, bucket, "s3:DeleteObject", Some(key))
        .await
        .is_err()
    {
        return Err((StatusCode::FORBIDDEN, "access denied".to_string()));
    }
    match state.get_object_row(bucket, key).await {
        Ok(Some(m)) if m.is_delete_marker => {}
        Ok(Some(_)) => {
            return Err((
                StatusCode::CONFLICT,
                "object is not deleted; delete it before purging".to_string(),
            ))
        }
        Ok(None) => {
            return Err((
                StatusCode::NOT_FOUND,
                "deleted object not found in recycle bin".to_string(),
            ))
        }
        Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, format!("{}", e))),
    }
    match state.purge_object(bucket, key).await {
        Ok(_) => {
            state.audit("recycle_purge", &format!("{}/{}", bucket, key), "");
            Ok(())
        }
        Err(e) => Err((StatusCode::BAD_REQUEST, format!("{}", e))),
    }
}

pub async fn restore_recycle(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<RecycleReq>,
) -> Response {
    let batch = req.items.is_some();
    let items = match req.into_items() {
        Ok(i) => i,
        Err(msg) => return err(StatusCode::BAD_REQUEST, &msg),
    };
    if !batch {
        let item = &items[0];
        return match restore_recycle_one(&state, &user, &item.bucket, &item.key).await {
            Ok(()) => ok(json!({})),
            Err((status, msg)) => err(status, &msg),
        };
    }
    let mut restored = 0i64;
    let mut errors: Vec<Value> = Vec::new();
    for item in &items {
        match restore_recycle_one(&state, &user, &item.bucket, &item.key).await {
            Ok(()) => restored += 1,
            Err((_, msg)) => {
                if errors.len() < 100 {
                    errors.push(json!({"bucket": item.bucket, "key": item.key, "error": msg}));
                }
            }
        }
    }
    state.audit(
        "recycle_batch_restore",
        "recycle",
        &format!("{} restored, {} errors", restored, errors.len()),
    );
    ok(json!({"restored": restored, "errors": errors}))
}

pub async fn purge_recycle(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<RecycleReq>,
) -> Response {
    let batch = req.items.is_some();
    let items = match req.into_items() {
        Ok(i) => i,
        Err(msg) => return err(StatusCode::BAD_REQUEST, &msg),
    };
    if !batch {
        let item = &items[0];
        return match purge_recycle_one(&state, &user, &item.bucket, &item.key).await {
            Ok(()) => ok(json!({})),
            Err((status, msg)) => err(status, &msg),
        };
    }
    let mut purged = 0i64;
    let mut errors: Vec<Value> = Vec::new();
    for item in &items {
        match purge_recycle_one(&state, &user, &item.bucket, &item.key).await {
            Ok(()) => purged += 1,
            Err((_, msg)) => {
                if errors.len() < 100 {
                    errors.push(json!({"bucket": item.bucket, "key": item.key, "error": msg}));
                }
            }
        }
    }
    state.audit(
        "recycle_batch_purge",
        "recycle",
        &format!("{} purged, {} errors", purged, errors.len()),
    );
    ok(json!({"purged": purged, "errors": errors}))
}

#[derive(Deserialize, Default)]
pub struct EmptyRecycleReq {
    #[serde(default)]
    bucket: Option<String>,
}

pub async fn empty_recycle(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<EmptyRecycleReq>,
) -> Response {
    let bucket_filter = req.bucket.filter(|b| !b.is_empty());
    let allowed = iam_allowed_buckets(&state, &user).await;
    let rows = match sqlx::query(
        "SELECT o.bucket,o.key FROM objects o JOIN buckets b ON b.name=o.bucket \
         WHERE o.is_delete_marker AND ($1 OR b.owner_id=$2) \
           AND ($3::text IS NULL OR o.bucket=$3) \
           AND ($4::text[] IS NULL OR o.bucket = ANY($4)) \
         ORDER BY o.bucket, o.key",
    )
    .bind(user.is_admin())
    .bind(user.id)
    .bind(&bucket_filter)
    .bind(&allowed)
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(e) => return db_err(e),
    };
    let total = rows.len() as i64;
    let mut purged = 0i64;
    let mut errors: Vec<Value> = Vec::new();
    for r in rows {
        let bucket: String = r.get("bucket");
        let key: String = r.get("key");
        if !user.is_admin() && !policy_allows(&user, "s3:DeleteObject", &bucket, Some(&key)) {
            if errors.len() < 100 {
                errors.push(json!({"bucket": bucket, "key": key, "error": "Access Denied by IAM user policy"}));
            }
            continue;
        }
        match state.purge_object(&bucket, &key).await {
            Ok(_) => purged += 1,
            Err(e) => {
                if errors.len() < 100 {
                    errors.push(json!({"bucket": bucket, "key": key, "error": format!("{}", e)}));
                }
            }
        }
    }
    state.audit(
        "recycle_empty",
        "recycle",
        &format!("{} purged, {} errors", purged, errors.len()),
    );
    ok(json!({"purged": purged, "total": total, "errors": errors}))
}

// ----- 3. presigned link management -----

fn presigned_url(state: &AppState, bucket: &str, key: &str, exp: i64, lid: i64) -> String {
    let sig = presign_signature(state, bucket, key, exp);
    let encoded_key = key
        .split('/')
        .map(|seg| util::aws_uri_encode(seg, true))
        .collect::<Vec<_>>()
        .join("/");
    format!("/presigned/{}/{}?exp={}&sig={}&lid={}", bucket, encoded_key, exp, sig, lid)
}

#[derive(Deserialize)]
pub struct PageQuery {
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn list_presigned_links(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<PageQuery>,
) -> Response {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM presigned_links WHERE $1 OR created_by=$2",
    )
    .bind(user.is_admin())
    .bind(&user.username)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return db_err(e),
    };
    match sqlx::query(
        "SELECT id,bucket,key,expires_at,created_by,revoked,created_at,password_hash, \
                max_downloads,download_count,note,last_download_at \
         FROM presigned_links \
         WHERE $1 OR created_by=$2 ORDER BY id DESC LIMIT $3 OFFSET $4",
    )
    .bind(user.is_admin())
    .bind(&user.username)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(json!({
            "items": rows.iter().map(|r| {
                let id: i64 = r.get("id");
                let bucket: String = r.get("bucket");
                let key: String = r.get("key");
                let expires_at: chrono::DateTime<chrono::Utc> = r.get("expires_at");
                let password_hash: String = r.try_get("password_hash").unwrap_or_default();
                json!({
                    "id": id,
                    "bucket": bucket,
                    "key": key,
                    "expires_at": util::iso8601(expires_at),
                    "created_by": r.get::<String,_>("created_by"),
                    "revoked": r.get::<bool,_>("revoked"),
                    "created_at": util::iso8601(r.get("created_at")),
                    "url": presigned_url(&state, &bucket, &key, expires_at.timestamp(), id),
                    "has_password": !password_hash.is_empty(),
                    "max_downloads": r.try_get::<Option<i64>,_>("max_downloads").ok().flatten(),
                    "download_count": r.try_get::<i64,_>("download_count").unwrap_or(0),
                    "note": r.try_get::<String,_>("note").unwrap_or_default(),
                    "last_download_at": r.try_get::<Option<chrono::DateTime<chrono::Utc>>,_>("last_download_at").ok().flatten().map(util::iso8601),
                })
            }).collect::<Vec<_>>(),
            "total": total,
            "limit": limit,
            "offset": offset,
        })),
        Err(e) => db_err(e),
    }
}

pub async fn revoke_presigned_link(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i64>,
) -> Response {
    match sqlx::query(
        "UPDATE presigned_links SET revoked=true WHERE id=$1 AND ($2 OR created_by=$3)",
    )
    .bind(id)
    .bind(user.is_admin())
    .bind(&user.username)
    .execute(&state.db)
    .await
    {
        Ok(res) if res.rows_affected() > 0 => {
            state.audit("presign_revoke", &format!("link {}", id), "");
            ok(json!({}))
        }
        Ok(_) => err(StatusCode::NOT_FOUND, "presigned link not found"),
        Err(e) => db_err(e),
    }
}

// ----- 4. folder download / move / copy -----

#[derive(Deserialize)]
pub struct FolderDownloadReq {
    prefix: Option<String>,
}

pub async fn folder_download(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<FolderDownloadReq>,
) -> Response {
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:ListBucket", None).await
    {
        return resp;
    }
    let raw = req.prefix.unwrap_or_default();
    let mut prefix = raw.trim_start_matches('/').to_string();
    if !prefix.is_empty() && !prefix.ends_with('/') {
        prefix.push('/');
    }
    let rows = match sqlx::query(
        "SELECT key FROM objects WHERE bucket=$1 AND NOT is_delete_marker \
         AND key LIKE $2 ESCAPE '\\' ORDER BY key",
    )
    .bind(&name)
    .bind(format!("{}%", util::like_escape(&prefix)))
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(e) => return db_err(e),
    };
    let named: Vec<(String, String)> = rows
        .iter()
        .map(|r| r.get::<String, _>("key"))
        .filter(|k| policy_allows(&user, "s3:GetObject", &name, Some(k)))
        .map(|k| {
            let entry = k[prefix.len()..].to_string();
            (entry, k)
        })
        .filter(|(entry, _)| !entry.is_empty())
        .collect();
    let folder_name = prefix.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    let filename = if folder_name.is_empty() {
        format!("{}-objects.zip", name)
    } else {
        format!("{}.zip", folder_name)
    };
    state.audit(
        "folder_download",
        &format!("{}/{}", name, prefix),
        &format!("{} objects", named.len()),
    );
    zip_response_named(&state, &name, &named, &filename).await
}

#[derive(Deserialize)]
pub struct FolderMoveCopyReq {
    from: String,
    to: String,
    overwrite: Option<bool>,
}

async fn folder_move_copy(
    state: &AppState,
    user: &UserInfo,
    name: &str,
    req: &FolderMoveCopyReq,
    is_move: bool,
) -> Response {
    let (Some(from), Some(to)) = (normalize_prefix(&req.from), normalize_prefix(&req.to)) else {
        return err(
            StatusCode::BAD_REQUEST,
            "from and to prefixes are required and must not be empty",
        );
    };
    if from == to {
        return err(StatusCode::BAD_REQUEST, "from and to are the same");
    }
    if to.starts_with(&from) {
        return err(StatusCode::BAD_REQUEST, "cannot move/copy a folder into itself");
    }
    if let Err(resp) = authorize_bucket(state, user, name).await {
        return resp;
    }
    let overwrite = req.overwrite.unwrap_or(false);
    let rows = match sqlx::query(
        "SELECT key FROM objects WHERE bucket=$1 AND NOT is_delete_marker \
         AND key LIKE $2 ESCAPE '\\' ORDER BY key",
    )
    .bind(name)
    .bind(format!("{}%", util::like_escape(&from)))
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(e) => return db_err(e),
    };
    let keys: Vec<String> = rows.iter().map(|r| r.get("key")).collect();
    let mut done = 0i64;
    let mut skipped = 0i64;
    let mut errors: Vec<Value> = Vec::new();
    for key in &keys {
        let dest = format!("{}{}", to, &key[from.len()..]);
        let action = if is_move { "s3:DeleteObject" } else { "s3:GetObject" };
        if !policy_allows(user, action, name, Some(key))
            || !policy_allows(user, "s3:PutObject", name, Some(&dest))
        {
            errors.push(json!({"key": key, "error": "Access Denied by IAM user policy"}));
            continue;
        }
        match state.get_object_row(name, &dest).await {
            Ok(Some(existing)) if !existing.is_delete_marker && !overwrite => {
                skipped += 1;
                continue;
            }
            Ok(_) => {}
            Err(e) => {
                errors.push(json!({"key": key, "error": format!("{}", e)}));
                continue;
            }
        }
        let result: anyhow::Result<()> = async {
            if is_move {
                let meta = state
                    .get_object_meta(name, key)
                    .await?
                    .ok_or_else(|| anyhow::anyhow!("source object not found"))?;
                if meta.is_locked() {
                    anyhow::bail!("object locked: {} is under retention/legal hold", key);
                }
                state.move_object_key(name, key, &dest).await
            } else {
                let meta = state
                    .get_object_meta(name, key)
                    .await?
                    .ok_or_else(|| anyhow::anyhow!("source object not found"))?;
                if meta.is_glacier_locked() {
                    anyhow::bail!(
                        "InvalidObjectState: object {} is in GLACIER and has not been restored",
                        key
                    );
                }
                let (tmp, size, md5) = state.copy_object_to_temp(&meta).await?;
                let opts = store::FinalizeOpts {
                    tags: Some(meta.tags.clone()),
                    storage_class: Some(meta.storage_class.clone()),
                    restore_until: meta.restore_until,
                    acl: Some(meta.acl.clone()),
                    ..Default::default()
                };
                state
                    .finalize_object_ex(
                        name,
                        &dest,
                        &tmp,
                        size,
                        &md5,
                        &meta.content_type,
                        &meta.metadata,
                        &opts,
                    )
                    .await?;
                Ok(())
            }
        }
        .await;
        match result {
            Ok(()) => done += 1,
            Err(e) => errors.push(json!({"key": key, "error": format!("{}", e)})),
        }
    }
    state.audit(
        if is_move { "folder_move" } else { "folder_copy" },
        &format!("{}/{}", name, from),
        &format!("to {} done={} skipped={} errors={}", to, done, skipped, errors.len()),
    );
    ok(json!({"done": done, "skipped": skipped, "errors": errors}))
}

pub async fn folder_move(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<FolderMoveCopyReq>,
) -> Response {
    folder_move_copy(&state, &user, &name, &req, true).await
}

pub async fn folder_copy(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<FolderMoveCopyReq>,
) -> Response {
    folder_move_copy(&state, &user, &name, &req, false).await
}

// ----- 5. list incomplete multipart uploads -----

pub async fn list_multipart_uploads(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<PageQuery>,
) -> Response {
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:ListBucket", None).await
    {
        return resp;
    }
    let limit = q.limit.map(|l| l.clamp(1, 200));
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM multipart_uploads WHERE bucket=$1",
    )
    .bind(&name)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return db_err(e),
    };
    match sqlx::query(
        "SELECT upload_id,key,created_at FROM multipart_uploads WHERE bucket=$1 \
         ORDER BY created_at DESC LIMIT $2 OFFSET $3",
    )
    .bind(&name)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => {
            let items: Vec<Value> = rows
                .iter()
                .map(|r| {
                    json!({
                        "upload_id": r.get::<String,_>("upload_id"),
                        "key": r.get::<String,_>("key"),
                        "created_at": util::iso8601(r.get("created_at")),
                    })
                })
                .collect();
            match limit {
                Some(limit) => ok(json!({
                    "items": items,
                    "total": total,
                    "limit": limit,
                    "offset": offset,
                })),
                None => ok(Value::Array(items)),
            }
        }
        Err(e) => db_err(e),
    }
}


// ----- 6. whole-bucket migration -----

#[derive(Deserialize)]
pub struct MigrateReq {
    source: String,
    target: String,
    include_versions: Option<bool>,
}

fn migration_job_json(r: &sqlx::postgres::PgRow) -> Value {
    json!({
        "id": r.get::<i64,_>("id"),
        "source": r.get::<String,_>("source"),
        "target": r.get::<String,_>("target"),
        "include_versions": r.get::<bool,_>("include_versions"),
        "status": r.get::<String,_>("status"),
        "total": r.get::<i64,_>("total"),
        "done": r.get::<i64,_>("done"),
        "errors": r.try_get::<Value,_>("errors").unwrap_or_else(|_| json!([])),
        "created_by": r.get::<String,_>("created_by"),
        "created_at": util::iso8601(r.get("created_at")),
        "finished_at": r.try_get::<Option<chrono::DateTime<chrono::Utc>>,_>("finished_at")
            .ok().flatten().map(util::iso8601),
    })
}

pub async fn create_migration(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<MigrateReq>,
) -> Response {
    if req.source.is_empty() || req.target.is_empty() {
        return err(StatusCode::BAD_REQUEST, "source and target are required");
    }
    if req.source == req.target {
        return err(StatusCode::BAD_REQUEST, "source and target must differ");
    }
    if !util::valid_bucket_name(&req.target) {
        return err(StatusCode::BAD_REQUEST, "invalid target bucket name");
    }
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &req.source, "s3:ListBucket", None).await
    {
        return resp;
    }
    // Target: must be owned (or admin) when it exists; created for the
    // requester when it does not.
    match state.get_bucket(&req.target).await {
        Ok(Some(b)) => {
            if !user.is_admin() && b.owner_id != Some(user.id) {
                return err(StatusCode::NOT_FOUND, "bucket not found");
            }
        }
        Ok(None) => {
            if let Err(resp) = check_iam(&user, "s3:CreateBucket", &req.target, None) {
                return resp;
            }
            if let Err(e) = sqlx::query("INSERT INTO buckets(name,owner_id) VALUES($1,$2)")
                .bind(&req.target)
                .bind(user.id)
                .execute(&state.db)
                .await
            {
                return db_err(e);
            }
        }
        Err(e) => return db_err(e),
    }
    if let Err(resp) = check_iam(&user, "s3:PutObject", &req.target, Some("*")) {
        return resp;
    }
    let include_versions = req.include_versions.unwrap_or(false);
    let job_id: i64 = match sqlx::query_scalar(
        "INSERT INTO migration_jobs(source,target,include_versions,created_by) VALUES($1,$2,$3,$4) RETURNING id",
    )
    .bind(&req.source)
    .bind(&req.target)
    .bind(include_versions)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await
    {
        Ok(id) => id,
        Err(e) => return db_err(e),
    };
    state.audit(
        "migration_create",
        &format!("{} -> {}", req.source, req.target),
        &format!("job {} include_versions={}", job_id, include_versions),
    );
    let bg = state.clone();
    let (source, target) = (req.source.clone(), req.target.clone());
    tokio::spawn(async move {
        run_migration(bg, job_id, source, target, include_versions).await;
    });
    ok(json!({"job_id": job_id}))
}

pub async fn get_migration(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i64>,
) -> Response {
    match sqlx::query("SELECT * FROM migration_jobs WHERE id=$1 AND ($2 OR created_by=$3)")
        .bind(id)
        .bind(user.is_admin())
        .bind(&user.username)
        .fetch_optional(&state.db)
        .await
    {
        Ok(Some(r)) => ok(migration_job_json(&r)),
        Ok(None) => err(StatusCode::NOT_FOUND, "migration job not found"),
        Err(e) => db_err(e),
    }
}

pub async fn list_migrations(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<PageQuery>,
) -> Response {
    let limit = q.limit.unwrap_or(20).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM migration_jobs WHERE $1 OR created_by=$2",
    )
    .bind(user.is_admin())
    .bind(&user.username)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return db_err(e),
    };
    match sqlx::query(
        "SELECT * FROM migration_jobs WHERE $1 OR created_by=$2 ORDER BY id DESC LIMIT $3 OFFSET $4",
    )
    .bind(user.is_admin())
    .bind(&user.username)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(json!({
            "items": rows.iter().map(migration_job_json).collect::<Vec<_>>(),
            "total": total,
            "limit": limit,
            "offset": offset,
        })),
        Err(e) => db_err(e),
    }
}

async fn migration_progress(state: &AppState, job_id: i64, done: i64, errors: &[Value]) {
    let _ = sqlx::query("UPDATE migration_jobs SET done=$1, errors=$2 WHERE id=$3")
        .bind(done)
        .bind(json!(errors))
        .bind(job_id)
        .execute(&state.db)
        .await;
}

async fn upsert_pointer_sql(state: &AppState, m: &store::ObjectMeta) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO objects(bucket,key,size,etag,content_type,metadata,storage_path,version_id,is_delete_marker,created_at,updated_at,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at) \
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) \
         ON CONFLICT(bucket,key) DO UPDATE SET size=EXCLUDED.size,etag=EXCLUDED.etag, \
           content_type=EXCLUDED.content_type,metadata=EXCLUDED.metadata, \
           storage_path=EXCLUDED.storage_path,version_id=EXCLUDED.version_id, \
           is_delete_marker=EXCLUDED.is_delete_marker,updated_at=EXCLUDED.updated_at, \
           tags=EXCLUDED.tags,retain_until=EXCLUDED.retain_until,legal_hold=EXCLUDED.legal_hold, \
           encrypted=EXCLUDED.encrypted,storage_class=EXCLUDED.storage_class, \
           restore_until=EXCLUDED.restore_until,acl=EXCLUDED.acl, \
           enc_key_version=EXCLUDED.enc_key_version,replicated_at=EXCLUDED.replicated_at",
    )
    .bind(&m.bucket).bind(&m.key).bind(m.size).bind(&m.etag).bind(&m.content_type)
    .bind(&m.metadata).bind(&m.storage_path).bind(&m.version_id).bind(m.is_delete_marker)
    .bind(m.updated_at).bind(&m.tags).bind(m.retain_until).bind(m.legal_hold)
    .bind(m.encrypted).bind(&m.storage_class).bind(m.restore_until).bind(&m.acl)
    .bind(m.enc_key_version).bind(m.replicated_at)
    .execute(&state.db)
    .await?;
    Ok(())
}

async fn run_migration(
    state: AppState,
    job_id: i64,
    source: String,
    target: String,
    include_versions: bool,
) {
    let mut errors: Vec<Value> = Vec::new();
    let mut done: i64 = 0;
    let outcome: anyhow::Result<()> = async {
        if !include_versions {
            let rows = sqlx::query(
                "SELECT key FROM objects WHERE bucket=$1 AND NOT is_delete_marker ORDER BY key",
            )
            .bind(&source)
            .fetch_all(&state.db)
            .await?;
            let _ = sqlx::query("UPDATE migration_jobs SET total=$1 WHERE id=$2")
                .bind(rows.len() as i64)
                .bind(job_id)
                .execute(&state.db)
                .await;
            for r in &rows {
                let key: String = r.get("key");
                let result: anyhow::Result<()> = async {
                    let meta = state
                        .get_object_meta(&source, &key)
                        .await?
                        .ok_or_else(|| anyhow::anyhow!("source object vanished"))?;
                    let (tmp, size, md5) = state.copy_object_to_temp(&meta).await?;
                    let opts = store::FinalizeOpts {
                        tags: Some(meta.tags.clone()),
                        storage_class: Some(meta.storage_class.clone()),
                        restore_until: meta.restore_until,
                        acl: Some(meta.acl.clone()),
                        from_replication: true,
                        ..Default::default()
                    };
                    state
                        .finalize_object_ex(
                            &target, &key, &tmp, size, &md5, &meta.content_type,
                            &meta.metadata, &opts,
                        )
                        .await?;
                    Ok(())
                }
                .await;
                match result {
                    Ok(()) => done += 1,
                    Err(e) => {
                        if errors.len() < 100 {
                            errors.push(json!({"key": key, "error": format!("{}", e)}));
                        }
                    }
                }
                migration_progress(&state, job_id, done, &errors).await;
            }
            return Ok(());
        }

        // include_versions: preserve version_id/tags/storage_class/acl by
        // writing version rows directly into the target.
        if let Ok(Some(info)) = state.get_bucket(&target).await {
            if info.versioning != "enabled" {
                let _ = state.set_versioning(&target, "enabled").await;
            }
        }
        let target_encrypt = state
            .get_bucket(&target)
            .await
            .ok()
            .flatten()
            .map(|b| b.encryption)
            .unwrap_or(false);
        // Current pointers (to know which version is latest per key).
        let ptr_rows = sqlx::query(
            "SELECT key,version_id,is_delete_marker FROM objects WHERE bucket=$1",
        )
        .bind(&source)
        .fetch_all(&state.db)
        .await?;
        let mut latest: std::collections::HashMap<String, Option<String>> = Default::default();
        for r in &ptr_rows {
            latest.insert(r.get("key"), r.try_get("version_id").ok().flatten());
        }
        // Synthesized "null" versions for pre-versioning live objects.
        let synth_rows = sqlx::query(
            "SELECT bucket,key,size,etag,content_type,metadata,storage_path,updated_at,version_id,is_delete_marker,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at \
             FROM objects WHERE bucket=$1 AND version_id IS NULL AND NOT is_delete_marker ORDER BY key",
        )
        .bind(&source)
        .fetch_all(&state.db)
        .await?;
        let version_rows = sqlx::query(
            "SELECT bucket,key,size,etag,content_type,metadata,storage_path,created_at AS updated_at,version_id,is_delete_marker,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at \
             FROM object_versions WHERE bucket=$1 ORDER BY id ASC",
        )
        .bind(&source)
        .fetch_all(&state.db)
        .await?;
        let total = (synth_rows.len() + version_rows.len()) as i64;
        let _ = sqlx::query("UPDATE migration_jobs SET total=$1 WHERE id=$2")
            .bind(total)
            .bind(job_id)
            .execute(&state.db)
            .await;

        let mut items: Vec<store::ObjectMeta> = Vec::new();
        for r in synth_rows.iter().chain(version_rows.iter()) {
            let mut m = store::ObjectMeta {
                bucket: source.clone(),
                key: r.get("key"),
                size: r.get("size"),
                etag: r.get("etag"),
                content_type: r.get("content_type"),
                metadata: r.get("metadata"),
                storage_path: r.get("storage_path"),
                updated_at: r.get("updated_at"),
                version_id: r.try_get::<Option<String>, _>("version_id").ok().flatten(),
                is_delete_marker: r.try_get("is_delete_marker").unwrap_or(false),
                is_latest: false,
                tags: r.try_get("tags").ok().flatten().unwrap_or_else(|| json!({})),
                retain_until: r.try_get("retain_until").ok().flatten(),
                legal_hold: r.try_get("legal_hold").unwrap_or(false),
                encrypted: r.try_get("encrypted").unwrap_or(false),
                storage_class: r.try_get::<Option<String>, _>("storage_class").ok().flatten()
                    .unwrap_or_else(|| "STANDARD".to_string()),
                restore_until: r.try_get("restore_until").ok().flatten(),
                acl: r.try_get::<Option<String>, _>("acl").ok().flatten()
                    .unwrap_or_else(|| "private".to_string()),
                enc_key_version: r.try_get::<Option<i32>, _>("enc_key_version").ok().flatten().unwrap_or(1),
                replicated_at: r.try_get("replicated_at").ok().flatten(),
            };
            if m.version_id.is_none() {
                m.version_id = Some("null".to_string());
            }
            items.push(m);
        }

        for meta in &items {
            let key = meta.key.clone();
            let vid = meta.version_id.clone().unwrap_or_else(|| "null".to_string());
            let is_latest = match latest.get(&key) {
                Some(Some(pv)) => *pv == vid,
                Some(None) => vid == "null",
                None => false,
            };
            let result: anyhow::Result<()> = async {
                let mut new_meta = meta.clone();
                new_meta.bucket = target.clone();
                if meta.is_delete_marker {
                    new_meta.size = 0;
                    new_meta.etag = String::new();
                    new_meta.storage_path = String::new();
                    new_meta.encrypted = false;
                } else {
                    let (tmp, _size, _md5) = state.copy_object_to_temp(meta).await?;
                    let mut wrapped_dek: Option<String> = None;
                    let mut wrap_version = 1i32;
                    let tmp = if target_encrypt {
                        let (enc, wrapped, ver) = state.encrypt_file_with_new_dek(&tmp).await?;
                        let _ = tokio::fs::remove_file(&tmp).await;
                        wrapped_dek = Some(wrapped);
                        wrap_version = ver;
                        enc
                    } else {
                        tmp
                    };
                    let rel = format!(
                        "{}/{}/{}.blob",
                        state.storage_prefix(),
                        target,
                        uuid::Uuid::new_v4()
                    );
                    let abs = state.data_dir.join(&rel);
                    if let Some(parent) = abs.parent() {
                        tokio::fs::create_dir_all(parent).await?;
                    }
                    if tokio::fs::rename(&tmp, &abs).await.is_err() {
                        tokio::fs::copy(&tmp, &abs).await?;
                        let _ = tokio::fs::remove_file(&tmp).await;
                    }
                    if let Some(wrapped) = &wrapped_dek {
                        state.save_object_key(&rel, wrapped, wrap_version).await?;
                    }
                    new_meta.storage_path = rel;
                    new_meta.encrypted = target_encrypt;
                    new_meta.enc_key_version = if target_encrypt { wrap_version } else { 1 };
                    new_meta.replicated_at = None;
                }
                let old_path: Option<String> = sqlx::query_scalar(
                    "SELECT storage_path FROM object_versions WHERE bucket=$1 AND key=$2 AND version_id=$3",
                )
                .bind(&target).bind(&key).bind(&vid)
                .fetch_optional(&state.db)
                .await
                .ok()
                .flatten();
                sqlx::query(
                    "INSERT INTO object_versions(bucket,key,version_id,size,etag,content_type,metadata,storage_path,is_delete_marker,created_at,tags,retain_until,legal_hold,encrypted,storage_class,restore_until,acl,enc_key_version,replicated_at) \
                     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) \
                     ON CONFLICT(bucket,key,version_id) DO UPDATE SET size=EXCLUDED.size,etag=EXCLUDED.etag, \
                       content_type=EXCLUDED.content_type,metadata=EXCLUDED.metadata, \
                       storage_path=EXCLUDED.storage_path,is_delete_marker=EXCLUDED.is_delete_marker, \
                       created_at=EXCLUDED.created_at,tags=EXCLUDED.tags,retain_until=EXCLUDED.retain_until, \
                       legal_hold=EXCLUDED.legal_hold,encrypted=EXCLUDED.encrypted, \
                       storage_class=EXCLUDED.storage_class,restore_until=EXCLUDED.restore_until,acl=EXCLUDED.acl, \
                       enc_key_version=EXCLUDED.enc_key_version,replicated_at=EXCLUDED.replicated_at",
                )
                .bind(&target).bind(&key).bind(&vid).bind(new_meta.size).bind(&new_meta.etag)
                .bind(&new_meta.content_type).bind(&new_meta.metadata).bind(&new_meta.storage_path)
                .bind(new_meta.is_delete_marker).bind(new_meta.updated_at).bind(&new_meta.tags)
                .bind(new_meta.retain_until).bind(new_meta.legal_hold).bind(new_meta.encrypted)
                .bind(&new_meta.storage_class).bind(new_meta.restore_until).bind(&new_meta.acl)
                .bind(new_meta.enc_key_version).bind(new_meta.replicated_at)
                .execute(&state.db)
                .await?;
                if is_latest {
                    upsert_pointer_sql(&state, &new_meta).await?;
                }
                if let Some(p) = old_path {
                    if p != new_meta.storage_path {
                        state.maybe_delete_file(&p).await;
                    }
                }
                state.invalidate_object(&target, &key).await;
                Ok(())
            }
            .await;
            match result {
                Ok(()) => done += 1,
                Err(e) => {
                    if errors.len() < 100 {
                        errors.push(json!({"key": key, "version_id": vid, "error": format!("{}", e)}));
                    }
                }
            }
            migration_progress(&state, job_id, done, &errors).await;
        }
        Ok(())
    }
    .await;
    let status = match &outcome {
        Ok(()) => "completed",
        Err(e) => {
            errors.push(json!({"error": format!("{}", e)}));
            "failed"
        }
    };
    let _ = sqlx::query(
        "UPDATE migration_jobs SET status=$1, done=$2, errors=$3, finished_at=now() WHERE id=$4",
    )
    .bind(status)
    .bind(done)
    .bind(json!(errors))
    .bind(job_id)
    .execute(&state.db)
    .await;
}

// ----- 10. IAM user policy -----

#[derive(Deserialize)]
pub struct UserPolicyReq {
    policy: Option<Value>,
}

pub async fn put_user_policy(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i32>,
    Json(req): Json<UserPolicyReq>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let target = match state.get_user(id).await {
        Ok(Some(u)) => u,
        Ok(None) => return err(StatusCode::NOT_FOUND, "user not found"),
        Err(e) => return db_err(e),
    };
    let stored: Option<Value> = match &req.policy {
        None | Some(Value::Null) => None,
        Some(policy) => {
            if let Err(msg) = store::validate_user_policy(policy) {
                return err(StatusCode::BAD_REQUEST, &format!("invalid policy: {}", msg));
            }
            Some(policy.clone())
        }
    };
    match sqlx::query("UPDATE admin_users SET policy=$1 WHERE id=$2")
        .bind(&stored)
        .bind(id)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.audit(
                "user_policy_put",
                &target.username,
                if stored.is_some() { "policy set" } else { "policy cleared" },
            );
            ok(json!({"id": id, "policy": stored}))
        }
        Err(e) => db_err(e),
    }
}

// ----- 9. storage class / restore -----

#[derive(Deserialize)]
pub struct StorageClassReq {
    key: String,
    storage_class: String,
}

pub async fn put_storage_class(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<StorageClassReq>,
) -> Response {
    if req.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    let class = match store::normalize_storage_class(&req.storage_class) {
        Some(c) => c,
        None => {
            return err(
                StatusCode::BAD_REQUEST,
                "storage_class must be STANDARD, STANDARD_IA, ONEZONE_IA, GLACIER_IR, GLACIER or DEEP_ARCHIVE",
            )
        }
    };
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:PutObject", Some(&req.key)).await
    {
        return resp;
    }
    match state.get_object_row(&name, &req.key).await {
        Ok(Some(m)) if !m.is_delete_marker => {}
        Ok(_) => return err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => return db_err(e),
    }
    let clear_restore = !store::is_archived_storage_class(&class);
    if let Err(e) = sqlx::query(
        "UPDATE objects SET storage_class=$1, restore_until=CASE WHEN $2 THEN NULL ELSE restore_until END \
         WHERE bucket=$3 AND key=$4",
    )
    .bind(&class).bind(clear_restore).bind(&name).bind(&req.key)
    .execute(&state.db)
    .await
    {
        return db_err(e);
    }
    let _ = sqlx::query(
        "UPDATE object_versions SET storage_class=$1, restore_until=CASE WHEN $2 THEN NULL ELSE restore_until END \
         WHERE bucket=$3 AND key=$4 AND version_id=(SELECT version_id FROM objects WHERE bucket=$3 AND key=$4)",
    )
    .bind(&class).bind(clear_restore).bind(&name).bind(&req.key)
    .execute(&state.db)
    .await;
    state.invalidate_object(&name, &req.key).await;
    state.audit("object_storage_class_put", &format!("{}/{}", name, req.key), &class);
    ok(json!({"key": req.key, "storage_class": class}))
}

#[derive(Deserialize)]
pub struct RestoreReq {
    key: String,
    days: i64,
}

pub async fn restore_object(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<RestoreReq>,
) -> Response {
    if req.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    if !(1..=3650).contains(&req.days) {
        return err(StatusCode::BAD_REQUEST, "days must be between 1 and 3650");
    }
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:RestoreObject", Some(&req.key)).await
    {
        return resp;
    }
    match state.get_object_row(&name, &req.key).await {
        Ok(Some(m)) if !m.is_delete_marker => {}
        Ok(_) => return err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => return db_err(e),
    }
    let until = chrono::Utc::now() + chrono::Duration::days(req.days);
    if let Err(e) = sqlx::query("UPDATE objects SET restore_until=$1 WHERE bucket=$2 AND key=$3")
        .bind(until).bind(&name).bind(&req.key).execute(&state.db).await
    {
        return db_err(e);
    }
    let _ = sqlx::query(
        "UPDATE object_versions SET restore_until=$1 WHERE bucket=$2 AND key=$3 \
         AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
    )
    .bind(until).bind(&name).bind(&req.key).execute(&state.db).await;
    state.invalidate_object(&name, &req.key).await;
    state.audit(
        "object_restore",
        &format!("{}/{}", name, req.key),
        &format!("{} days", req.days),
    );
    ok(json!({"key": req.key, "restore_until": util::iso8601(until)}))
}

// ----- 11. object ACL -----

pub async fn get_object_acl(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
) -> Response {
    let Some(key) = q.key.filter(|k| !k.is_empty()) else {
        return err(StatusCode::BAD_REQUEST, "key is required");
    };
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:GetObjectAcl", Some(&key)).await
    {
        return resp;
    }
    match state.get_object_row(&name, &key).await {
        Ok(Some(m)) if !m.is_delete_marker => ok(json!({"key": key, "acl": m.acl})),
        Ok(_) => err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => db_err(e),
    }
}

pub async fn put_object_acl(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyQuery>,
    Json(body): Json<Value>,
) -> Response {
    let key = q
        .key
        .filter(|k| !k.is_empty())
        .or_else(|| body.get("key").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_default();
    if key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    let acl = body.get("acl").and_then(|v| v.as_str()).unwrap_or("");
    if !["private", "public-read", "public-read-write"].contains(&acl) {
        return err(
            StatusCode::BAD_REQUEST,
            "acl must be private, public-read or public-read-write",
        );
    }
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:PutObjectAcl", Some(&key)).await
    {
        return resp;
    }
    match state.get_object_row(&name, &key).await {
        Ok(Some(m)) if !m.is_delete_marker => {}
        Ok(_) => return err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => return db_err(e),
    }
    if let Err(e) = sqlx::query("UPDATE objects SET acl=$1 WHERE bucket=$2 AND key=$3")
        .bind(acl).bind(&name).bind(&key).execute(&state.db).await
    {
        return db_err(e);
    }
    let _ = sqlx::query(
        "UPDATE object_versions SET acl=$1 WHERE bucket=$2 AND key=$3 \
         AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
    )
    .bind(acl).bind(&name).bind(&key).execute(&state.db).await;
    state.invalidate_object(&name, &key).await;
    state.audit("object_acl_put", &format!("{}/{}", name, key), acl);
    ok(json!({"key": key, "acl": acl}))
}

// ----- 12. inventory -----

pub async fn generate_inventory(state: &AppState, bucket: &str) -> Result<Value, String> {
    let info = state
        .get_bucket(bucket)
        .await
        .map_err(|e| format!("{}", e))?
        .ok_or_else(|| "bucket not found".to_string())?;
    let cfg = info
        .inventory
        .clone()
        .ok_or_else(|| "inventory is not configured for this bucket".to_string())?;
    let target = cfg
        .get("target_bucket")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if target.is_empty() {
        return Err("inventory.target_bucket is required".to_string());
    }
    if !state.bucket_exists(&target).await.unwrap_or(false) {
        return Err(format!("inventory target bucket {} does not exist", target));
    }
    let mut prefix = cfg
        .get("prefix")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim_start_matches('/')
        .to_string();
    if !prefix.is_empty() && !prefix.ends_with('/') {
        prefix.push('/');
    }
    let rows = sqlx::query(
        "SELECT key,size,etag,updated_at,storage_class FROM objects \
         WHERE bucket=$1 AND NOT is_delete_marker ORDER BY key",
    )
    .bind(bucket)
    .fetch_all(&state.db)
    .await
    .map_err(|e| format!("{}", e))?;
    let mut csv = String::from("bucket,key,size,etag,last_modified,storage_class\n");
    for r in &rows {
        csv.push_str(&format!(
            "{},{},{},{},{},{}\n",
            store::csv_escape(bucket),
            store::csv_escape(&r.get::<String, _>("key")),
            r.get::<i64, _>("size"),
            store::csv_escape(&r.get::<String, _>("etag")),
            util::iso8601(r.get("updated_at")),
            r.try_get::<Option<String>, _>("storage_class")
                .ok()
                .flatten()
                .unwrap_or_else(|| "STANDARD".to_string()),
        ));
    }
    let date = chrono::Utc::now().format("%Y-%m-%d");
    let key = format!("{}inventory-{}.csv", prefix, date);
    let bytes = csv.into_bytes();
    let size = bytes.len() as i64;
    let etag = {
        use md5::Digest as _;
        hex::encode(md5::Md5::digest(&bytes))
    };
    tokio::fs::create_dir_all(state.tmp_dir())
        .await
        .map_err(|e| format!("{}", e))?;
    let tmp = state.tmp_dir().join(format!("inventory-{}.tmp", util::random_hex(16)));
    tokio::fs::write(&tmp, &bytes).await.map_err(|e| format!("{}", e))?;
    let opts = store::FinalizeOpts { from_replication: true, ..Default::default() };
    state
        .finalize_object_ex(&target, &key, &tmp, size, &etag, "text/csv", &json!({}), &opts)
        .await
        .map_err(|e| format!("{}", e))?;
    Ok(json!({
        "bucket": target,
        "key": key,
        "objects": rows.len(),
        "size": size,
    }))
}

pub async fn run_inventory(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
) -> Response {
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:ListBucket", None).await
    {
        return resp;
    }
    match generate_inventory(&state, &name).await {
        Ok(v) => {
            state.audit("inventory_run", &name, &format!("{}", v));
            ok(v)
        }
        Err(msg) => err(StatusCode::BAD_REQUEST, &msg),
    }
}

/// Hourly: for every inventory-enabled bucket, generate today's report
/// if the target object does not exist yet.
pub async fn run_inventory_due(state: &AppState) {
    let rows = match sqlx::query(
        "SELECT name, inventory FROM buckets WHERE inventory IS NOT NULL",
    )
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(_) => return,
    };
    let date = chrono::Utc::now().format("%Y-%m-%d").to_string();
    for r in &rows {
        let name: String = r.get("name");
        let cfg: Option<Value> = r.get("inventory");
        let Some(cfg) = cfg else { continue };
        if cfg.get("enabled").and_then(|v| v.as_bool()) != Some(true) {
            continue;
        }
        let target = cfg.get("target_bucket").and_then(|v| v.as_str()).unwrap_or("");
        let mut prefix = cfg
            .get("prefix")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim_start_matches('/')
            .to_string();
        if !prefix.is_empty() && !prefix.ends_with('/') {
            prefix.push('/');
        }
        let key = format!("{}inventory-{}.csv", prefix, date);
        let exists = state
            .get_object_meta(target, &key)
            .await
            .map(|m| m.is_some())
            .unwrap_or(false);
        if !exists {
            if let Err(e) = generate_inventory(state, &name).await {
                eprintln!("inventory for {} failed: {}", name, e);
            }
        }
    }
}

// ----- 8. S3 Select (REST) -----

#[derive(Deserialize)]
pub struct SelectReq {
    key: String,
    sql: String,
    delimiter: Option<String>,
    header: Option<bool>,
    format: Option<String>,
}

pub async fn select_object(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<SelectReq>,
) -> Response {
    if req.key.is_empty() || req.sql.trim().is_empty() {
        return err(StatusCode::BAD_REQUEST, "key and sql are required");
    }
    if let Err(resp) =
        authorize_bucket_action(&state, &user, &name, "s3:GetObject", Some(&req.key)).await
    {
        return resp;
    }
    let meta = match state.get_object_meta(&name, &req.key).await {
        Ok(Some(m)) => m,
        Ok(None) => return err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => return db_err(e),
    };
    if meta.is_glacier_locked() {
        return glacier_err(&meta);
    }
    if meta.size > 64 * 1024 * 1024 {
        return err(StatusCode::BAD_REQUEST, "object too large for select (max 64MB)");
    }
    let data = match read_object_bytes(&state, &meta).await {
        Ok(d) => d,
        Err(e) => return any_err(e),
    };
    let delimiter = req.delimiter.as_deref().and_then(|s| match s {
        "\\t" => Some('\t'),
        "\\n" => Some('\n'),
        _ => s.chars().next(),
    });
    let opts = store::SelectOptions {
        delimiter,
        header: req.header,
        format: req.format.clone(),
    };
    match store::execute_select_with(&data, &meta.key, &meta.content_type, &req.sql, &opts) {
        Ok(result) => {
            state.audit(
                "object_select",
                &format!("{}/{}", name, req.key),
                &format!("{} rows", result.rows.len()),
            );
            ok(json!({
                "columns": result.columns,
                "rows": result.rows,
                "row_count": result.rows.len(),
                "truncated": result.truncated,
            }))
        }
        Err(msg) => err(StatusCode::BAD_REQUEST, &msg),
    }
}

pub async fn read_object_bytes(
    state: &AppState,
    meta: &store::ObjectMeta,
) -> anyhow::Result<Vec<u8>> {
    use futures::StreamExt as _;
    let mut stream = state.object_body_stream(meta, None).await?;
    let mut out: Vec<u8> = Vec::with_capacity(meta.size.max(0) as usize);
    while let Some(chunk) = stream.next().await {
        out.extend_from_slice(&chunk?);
    }
    Ok(out)
}

// ----- 13. Storage Lens -----

#[derive(Deserialize)]
pub struct LensQuery {
    bucket: Option<String>,
}

pub async fn stats_lens(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<LensQuery>,
) -> Response {
    let bucket = q.bucket.filter(|b| !b.is_empty());
    if let Some(b) = &bucket {
        if let Err(resp) = authorize_bucket(&state, &user, b).await {
            return resp;
        }
    }
    let allowed = iam_allowed_buckets(&state, &user).await;
    let scope = "FROM objects o JOIN buckets b ON b.name=o.bucket \
                 WHERE NOT o.is_delete_marker AND b.owner_id=$1 \
                   AND ($2::text IS NULL OR o.bucket=$2) \
                   AND ($3::text[] IS NULL OR o.bucket = ANY($3))";
    let totals = sqlx::query(&format!(
        "SELECT coalesce(sum(o.size),0)::bigint AS bytes, count(*) AS objects {}",
        scope
    ))
    .bind(user.id).bind(&bucket).bind(&allowed)
    .fetch_one(&state.db)
    .await;
    let (total_bytes, total_objects) = match totals {
        Ok(r) => (r.get::<i64, _>("bytes"), r.get::<i64, _>("objects")),
        Err(e) => return db_err(e),
    };
    let by_bucket = sqlx::query(&format!(
        "SELECT o.bucket AS grp, coalesce(sum(o.size),0)::bigint AS bytes, count(*) AS objects {} \
         GROUP BY o.bucket ORDER BY bytes DESC",
        scope
    ))
    .bind(user.id).bind(&bucket).bind(&allowed)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    let by_prefix = sqlx::query(&format!(
        "SELECT CASE WHEN position('/' IN o.key) > 0 \
                     THEN split_part(o.key,'/',1) || '/' ELSE '' END AS grp, \
                coalesce(sum(o.size),0)::bigint AS bytes, count(*) AS objects {} \
         GROUP BY grp ORDER BY bytes DESC LIMIT 20",
        scope
    ))
    .bind(user.id).bind(&bucket).bind(&allowed)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    let by_ext = sqlx::query(&format!(
        "SELECT CASE WHEN o.key ~ '\\.[^/.]+$' \
                     THEN lower(substring(o.key FROM '\\.([^/.]+)$')) ELSE '' END AS grp, \
                coalesce(sum(o.size),0)::bigint AS bytes, count(*) AS objects {} \
         GROUP BY grp ORDER BY bytes DESC",
        scope
    ))
    .bind(user.id).bind(&bucket).bind(&allowed)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    ok(json!({
        "total_bytes": total_bytes,
        "total_objects": total_objects,
        "by_bucket": by_bucket.iter().map(|r| json!({
            "bucket": r.get::<String,_>("grp"),
            "bytes": r.get::<i64,_>("bytes"),
            "objects": r.get::<i64,_>("objects"),
        })).collect::<Vec<_>>(),
        "by_prefix": by_prefix.iter().map(|r| json!({
            "prefix": r.get::<String,_>("grp"),
            "bytes": r.get::<i64,_>("bytes"),
            "objects": r.get::<i64,_>("objects"),
        })).collect::<Vec<_>>(),
        "by_ext": by_ext.iter().map(|r| json!({
            "ext": r.get::<String,_>("grp"),
            "bytes": r.get::<i64,_>("bytes"),
            "objects": r.get::<i64,_>("objects"),
        })).collect::<Vec<_>>(),
    }))
}


// ----- 14. automatic backup -----

pub async fn do_backup(state: &AppState) -> Result<Value, String> {
    let target = state
        .get_setting("backup_target_bucket")
        .await
        .unwrap_or_default();
    if target.is_empty() {
        return Err("backup_target_bucket is not configured".to_string());
    }
    if !state.bucket_exists(&target).await.unwrap_or(false) {
        return Err(format!("backup target bucket {} does not exist", target));
    }
    // Config export (same content as /api/admin/export, no secrets).
    let buckets = sqlx::query(
        "SELECT b.name,b.versioning,b.policy,b.lifecycle,b.quota_bytes,b.quota_objects,b.cors, \
                b.website,b.object_lock_days,b.encryption,b.replication,b.notification,b.inventory,b.logging, \
                coalesce(u.username,'') AS owner, b.created_at \
         FROM buckets b LEFT JOIN admin_users u ON u.id=b.owner_id ORDER BY b.name",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| format!("{}", e))?;
    let bucket_names: Vec<String> = buckets.iter().map(|r| r.get("name")).collect();
    let config = json!({
        "exported_at": util::iso8601(chrono::Utc::now()),
        "settings": settings_json(state).await,
        "buckets": buckets.iter().map(|r| json!({
            "name": r.get::<String,_>("name"),
            "owner": r.get::<String,_>("owner"),
            "versioning": r.get::<String,_>("versioning"),
            "policy": r.try_get::<Option<Value>,_>("policy").ok().flatten(),
            "lifecycle": r.try_get::<Option<Value>,_>("lifecycle").ok().flatten(),
            "quota_bytes": r.try_get::<Option<i64>,_>("quota_bytes").ok().flatten(),
            "quota_objects": r.try_get::<Option<i64>,_>("quota_objects").ok().flatten(),
            "cors": r.try_get::<Option<Value>,_>("cors").ok().flatten(),
            "website": r.try_get::<Option<Value>,_>("website").ok().flatten(),
            "object_lock_days": r.try_get::<Option<i32>,_>("object_lock_days").ok().flatten(),
            "encryption": r.try_get::<bool,_>("encryption").unwrap_or(false),
            "replication": r.try_get::<Option<Value>,_>("replication").ok().flatten(),
            "notification": sanitize_notification_output(r.try_get::<Option<Value>,_>("notification").ok().flatten()),
            "inventory": r.try_get::<Option<Value>,_>("inventory").ok().flatten(),
            "logging": r.try_get::<Option<Value>,_>("logging").ok().flatten(),
            "created_at": util::iso8601(r.get("created_at")),
        })).collect::<Vec<_>>(),
        "users": sqlx::query("SELECT username,role,disabled,totp_enabled,created_at,policy FROM admin_users ORDER BY id")
            .fetch_all(&state.db).await
            .map(|rows| rows.iter().map(|r| json!({
                "username": r.get::<String,_>("username"),
                "role": r.get::<String,_>("role"),
                "disabled": r.get::<bool,_>("disabled"),
                "totp_enabled": r.get::<bool,_>("totp_enabled"),
                "policy": r.try_get::<Option<Value>,_>("policy").ok().flatten(),
                "created_at": util::iso8601(r.get("created_at")),
            })).collect::<Vec<_>>())
            .unwrap_or_default(),
    });
    let mut entries: Vec<(String, store::ZipEntryData)> = vec![(
        "config.json".to_string(),
        store::ZipEntryData::Bytes(
            serde_json::to_string_pretty(&config).unwrap_or_default().into_bytes(),
        ),
    )];
    for name in &bucket_names {
        let rows = sqlx::query(
            "SELECT key,size,etag,content_type,updated_at,storage_class,acl FROM objects \
             WHERE bucket=$1 AND NOT is_delete_marker ORDER BY key",
        )
        .bind(name)
        .fetch_all(&state.db)
        .await
        .map_err(|e| format!("{}", e))?;
        let mut csv =
            String::from("bucket,key,size,etag,content_type,last_modified,storage_class,acl\n");
        for r in &rows {
            csv.push_str(&format!(
                "{},{},{},{},{},{},{},{}\n",
                store::csv_escape(name),
                store::csv_escape(&r.get::<String, _>("key")),
                r.get::<i64, _>("size"),
                store::csv_escape(&r.get::<String, _>("etag")),
                store::csv_escape(&r.get::<String, _>("content_type")),
                util::iso8601(r.get("updated_at")),
                r.try_get::<Option<String>, _>("storage_class")
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| "STANDARD".to_string()),
                r.try_get::<Option<String>, _>("acl")
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| "private".to_string()),
            ));
        }
        entries.push((
            format!("buckets/{}.csv", name),
            store::ZipEntryData::Bytes(csv.into_bytes()),
        ));
    }
    let (tmp, size, etag) = store::zip_to_temp(state, entries)
        .await
        .map_err(|e| format!("{}", e))?;
    let ts = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let key = format!("backups/backup-{}.zip", ts);
    let opts = store::FinalizeOpts { from_replication: true, ..Default::default() };
    state
        .finalize_object_ex(&target, &key, &tmp, size, &etag, "application/zip", &json!({}), &opts)
        .await
        .map_err(|e| format!("{}", e))?;
    // Retention: keep the newest backup_keep archives (0 = keep all).
    let keep = state.setting_i64("backup_keep", 7).await;
    let mut deleted_old = 0i64;
    if keep > 0 {
        let old = sqlx::query(
            "SELECT key FROM objects WHERE bucket=$1 AND NOT is_delete_marker \
             AND key LIKE 'backups/backup-%' ORDER BY key DESC",
        )
        .bind(&target)
        .fetch_all(&state.db)
        .await
        .unwrap_or_default();
        for r in old.iter().skip(keep as usize) {
            let old_key: String = r.get("key");
            if state.purge_object(&target, &old_key).await.is_ok() {
                deleted_old += 1;
            }
        }
    }
    let _ = state
        .set_setting("last_backup_at", &chrono::Utc::now().timestamp().to_string())
        .await;
    Ok(json!({
        "bucket": target,
        "key": key,
        "size": size,
        "deleted_old": deleted_old,
    }))
}

pub async fn run_backup(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    match do_backup(&state).await {
        Ok(v) => {
            store::record_backup_run(&state, "local_backup", "ok", &v, "").await;
            state.audit("backup_run", "system", &format!("{}", v));
            ok(v)
        }
        Err(msg) => {
            store::record_backup_run(&state, "local_backup", "failed", &json!({}), &msg).await;
            err(StatusCode::BAD_REQUEST, &msg)
        }
    }
}

/// Hourly check: run the scheduled backup when the interval has elapsed
/// since the last successful backup (system_settings last_backup_at).
pub async fn run_backup_due(state: &AppState) {
    let interval = state.setting_i64("backup_interval_hours", 0).await;
    if interval <= 0 {
        return;
    }
    let target = state.get_setting("backup_target_bucket").await.unwrap_or_default();
    if target.is_empty() {
        return;
    }
    let last = state.setting_i64("last_backup_at", 0).await;
    if chrono::Utc::now().timestamp() - last < interval * 3600 {
        return;
    }
    match do_backup(state).await {
        Ok(v) => {
            store::record_backup_run(state, "local_backup", "ok", &v, "").await;
            eprintln!("scheduled backup done: {}", v);
        }
        Err(e) => {
            store::record_backup_run(state, "local_backup", "failed", &json!({}), &e).await;
            eprintln!("scheduled backup failed: {}", e);
        }
    }
}

// ----- 15. alerts -----

pub async fn check_alerts(state: &AppState) -> Value {
    let alert_secret_stored = state
        .get_setting("alert_webhook_secret")
        .await
        .unwrap_or_default();
    let alert_secret = if alert_secret_stored.is_empty() {
        None
    } else {
        auth::decrypt_secret(&state.master_key, &alert_secret_stored)
    };
    let disk = store::disk_usage(&state.data_dir)
        .or_else(|| store::disk_usage(std::path::Path::new(&state.storage_prefix())));
    let disk_pct = disk.map(|(pct, _, _)| (pct * 10.0).round() / 10.0);
    let mut alerts: Vec<Value> = Vec::new();
    let disk_threshold = state.setting_f64("alert_disk_pct", 90.0).await;
    if let (Some(pct), Some((_, used, total))) = (disk_pct, disk) {
        if disk_threshold > 0.0 && pct >= disk_threshold {
            alerts.push(json!({
                "type": "disk",
                "message": format!("disk usage {:.1}% exceeds threshold {:.1}%", pct, disk_threshold),
                "disk_pct": pct,
                "used_bytes": used,
                "total_bytes": total,
            }));
        }
    }
    let quota_threshold = state.setting_f64("alert_quota_pct", 90.0).await;
    if quota_threshold > 0.0 {
        let rows = sqlx::query(
            "SELECT b.name, b.quota_bytes, coalesce(sum(o.size),0)::bigint AS used \
             FROM buckets b LEFT JOIN objects o ON o.bucket=b.name AND NOT o.is_delete_marker \
             WHERE b.quota_bytes IS NOT NULL AND b.quota_bytes > 0 GROUP BY b.name, b.quota_bytes",
        )
        .fetch_all(&state.db)
        .await
        .unwrap_or_default();
        for r in &rows {
            let quota: i64 = r.try_get::<Option<i64>, _>("quota_bytes").ok().flatten().unwrap_or(0);
            let used: i64 = r.get("used");
            if quota <= 0 {
                continue;
            }
            let pct = used as f64 * 100.0 / quota as f64;
            if pct >= quota_threshold {
                alerts.push(json!({
                    "type": "quota",
                    "bucket": r.get::<String,_>("name"),
                    "message": format!(
                        "bucket {} quota usage {:.1}% exceeds threshold {:.1}%",
                        r.get::<String,_>("name"), pct, quota_threshold
                    ),
                    "quota_pct": (pct * 10.0).round() / 10.0,
                    "used_bytes": used,
                    "quota_bytes": quota,
                }));
            }
        }
    }
    // Webhook delivery with per-type(+bucket) 6-hour dedup.
    let webhook = state.get_setting("alert_webhook_url").await.unwrap_or_default();
    if !webhook.is_empty() && !alerts.is_empty() {
        let now = chrono::Utc::now().timestamp();
        for alert in alerts.iter_mut() {
            let kind = alert.get("type").and_then(|v| v.as_str()).unwrap_or("alert");
            let bucket = alert.get("bucket").and_then(|v| v.as_str()).unwrap_or("");
            let dedup_key = if bucket.is_empty() {
                format!("alert_sent_{}", kind)
            } else {
                format!("alert_sent_{}_{}", kind, bucket)
            };
            let last = state.setting_i64(&dedup_key, 0).await;
            if now - last < 6 * 3600 {
                alert["notified"] = json!(false);
                continue;
            }
            let payload = json!({
                "type": kind,
                "message": alert.get("message").cloned().unwrap_or(Value::Null),
                "bucket": alert.get("bucket").cloned().unwrap_or(Value::Null),
                "disk_pct": alert.get("disk_pct").cloned().unwrap_or(Value::Null),
                "quota_pct": alert.get("quota_pct").cloned().unwrap_or(Value::Null),
                "time": util::iso8601(chrono::Utc::now()),
            });
            let sent = AppState::deliver_notification_signed(
                &webhook,
                &payload,
                alert_secret.as_deref(),
            )
            .await;
            match sent {
                Ok(()) => {
                    let _ = state.set_setting(&dedup_key, &now.to_string()).await;
                    alert["notified"] = json!(true);
                }
                Err(e) => {
                    eprintln!("alert webhook failed: {}", e);
                    alert["notified"] = json!(false);
                }
            }
        }
    }
    for alert in &alerts {
        let kind = alert.get("type").and_then(|v| v.as_str()).unwrap_or("alert");
        let bucket = alert.get("bucket").and_then(|v| v.as_str()).unwrap_or("");
        let message = alert.get("message").and_then(|v| v.as_str()).unwrap_or("");
        let _ = sqlx::query(
            "INSERT INTO alert_events(kind,bucket,message,payload) VALUES($1,$2,$3,$4)",
        )
        .bind(kind)
        .bind(bucket)
        .bind(message)
        .bind(alert)
        .execute(&state.db)
        .await;
    }
    json!({
        "disk_pct": disk_pct,
        "alerts": alerts,
    })
}

pub async fn export_audit_json(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let rows = match sqlx::query(
        "SELECT id,actor,action,target,ip,detail,created_at FROM audit_log ORDER BY id DESC LIMIT 10000",
    )
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(e) => return db_err(e),
    };
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": r.get::<i64,_>("id"),
                "actor": r.get::<String,_>("actor"),
                "action": r.get::<String,_>("action"),
                "target": r.get::<String,_>("target"),
                "ip": r.get::<String,_>("ip"),
                "detail": r.get::<String,_>("detail"),
                "created_at": util::iso8601(r.get("created_at")),
            })
        })
        .collect();
    state.audit("audit_export_json", "system", "");
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CONTENT_DISPOSITION, "attachment; filename=\"audit-log.json\"")
        .body(Body::from(json!({"exported_at": util::iso8601(chrono::Utc::now()), "items": items}).to_string()))
        .unwrap()
}

pub async fn check_alerts_handler(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let result = check_alerts(&state).await;
    state.audit("alerts_check", "system", &format!("{}", result));
    ok(result)
}

// ----- 16. OIDC login -----
// Authorization-code flow with state + nonce. The id_token is verified
// against the provider's JWKS (RS256/RS384/RS512, ES256/ES384), including
// iss/aud/exp/nonce/sub checks; identity is then read from the provider's
// userinfo endpoint (whose sub must match the id_token). LDAP is not
// implemented.

fn oidc_discovery_cache(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, (Value, i64)>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, (Value, i64)>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

async fn oidc_discovery(issuer: &str) -> Result<Value, String> {
    let issuer = issuer.trim().trim_end_matches('/').to_string();
    let now = chrono::Utc::now().timestamp();
    if let Some((doc, fetched)) = oidc_discovery_cache().lock().unwrap().get(&issuer).cloned() {
        if now - fetched < 3600 {
            return Ok(doc);
        }
    }
    let url = if issuer.contains("/.well-known/") {
        issuer.clone()
    } else {
        format!("{}/.well-known/openid-configuration", issuer)
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("{}", e))?;
    let doc: Value = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("OIDC discovery failed: {}", e))?
        .error_for_status()
        .map_err(|e| format!("OIDC discovery failed: {}", e))?
        .json()
        .await
        .map_err(|e| format!("OIDC discovery document is not JSON: {}", e))?;
    oidc_discovery_cache()
        .lock()
        .unwrap()
        .insert(issuer, (doc.clone(), now));
    Ok(doc)
}

fn oidc_jwks_cache(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, (Value, i64)>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, (Value, i64)>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

async fn oidc_jwks(jwks_uri: &str, force_refresh: bool) -> Result<Value, String> {
    let now = chrono::Utc::now().timestamp();
    if !force_refresh {
        if let Some((doc, fetched)) = oidc_jwks_cache().lock().unwrap().get(jwks_uri).cloned() {
            if now - fetched < 3600 {
                return Ok(doc);
            }
        }
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("{}", e))?;
    let doc: Value = client
        .get(jwks_uri)
        .send()
        .await
        .map_err(|e| format!("OIDC JWKS fetch failed: {}", e))?
        .error_for_status()
        .map_err(|e| format!("OIDC JWKS fetch failed: {}", e))?
        .json()
        .await
        .map_err(|e| format!("OIDC JWKS is not JSON: {}", e))?;
    if !doc.get("keys").and_then(|v| v.as_array()).is_some() {
        return Err("OIDC JWKS document has no keys array".to_string());
    }
    oidc_jwks_cache()
        .lock()
        .unwrap()
        .insert(jwks_uri.to_string(), (doc.clone(), now));
    Ok(doc)
}

fn b64url_decode(input: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(input.trim_end_matches('='))
        .map_err(|e| format!("invalid base64url in JWT: {}", e))
}

fn ecdsa_raw_to_der(raw: &[u8], half: usize) -> Option<Vec<u8>> {
    if raw.len() != half * 2 {
        return None;
    }
    fn der_int(bytes: &[u8]) -> Vec<u8> {
        let mut start = 0;
        while start + 1 < bytes.len() && bytes[start] == 0 {
            start += 1;
        }
        let trimmed = &bytes[start..];
        let mut out = Vec::with_capacity(trimmed.len() + 3);
        out.push(0x02);
        if trimmed.first().map(|b| b & 0x80 != 0).unwrap_or(false) {
            out.push((trimmed.len() + 1) as u8);
            out.push(0x00);
        } else {
            out.push(trimmed.len() as u8);
        }
        out.extend_from_slice(trimmed);
        out
    }
    let r = der_int(&raw[..half]);
    let s = der_int(&raw[half..]);
    let mut out = Vec::with_capacity(r.len() + s.len() + 2);
    out.push(0x30);
    out.push((r.len() + s.len()) as u8);
    out.extend_from_slice(&r);
    out.extend_from_slice(&s);
    Some(out)
}

fn oidc_verify_jwk(
    key: &Value,
    alg: &str,
    signing_input: &[u8],
    signature: &[u8],
) -> Result<bool, String> {
    let kty = key.get("kty").and_then(|v| v.as_str()).unwrap_or("");
    match alg {
        "RS256" | "RS384" | "RS512" => {
            if kty != "RSA" {
                return Ok(false);
            }
            let Some(n) = key.get("n").and_then(|v| v.as_str()) else {
                return Ok(false);
            };
            let Some(e) = key.get("e").and_then(|v| v.as_str()) else {
                return Ok(false);
            };
            let n = b64url_decode(n)?;
            let e = b64url_decode(e)?;
            let components = ring::signature::RsaPublicKeyComponents {
                n: n.as_slice(),
                e: e.as_slice(),
            };
            let params: &'static ring::signature::RsaParameters = match alg {
                "RS256" => &ring::signature::RSA_PKCS1_2048_8192_SHA256,
                "RS384" => &ring::signature::RSA_PKCS1_2048_8192_SHA384,
                _ => &ring::signature::RSA_PKCS1_2048_8192_SHA512,
            };
            Ok(components.verify(params, signing_input, signature).is_ok())
        }
        "ES256" | "ES384" => {
            if kty != "EC" {
                return Ok(false);
            }
            let crv = key.get("crv").and_then(|v| v.as_str()).unwrap_or("");
            let (expected_crv, half, algorithm): (
                &str,
                usize,
                &'static ring::signature::EcdsaVerificationAlgorithm,
            ) = match alg {
                "ES256" => ("P-256", 32, &ring::signature::ECDSA_P256_SHA256_ASN1),
                _ => ("P-384", 48, &ring::signature::ECDSA_P384_SHA384_ASN1),
            };
            if crv != expected_crv {
                return Ok(false);
            }
            let Some(x) = key.get("x").and_then(|v| v.as_str()) else {
                return Ok(false);
            };
            let Some(y) = key.get("y").and_then(|v| v.as_str()) else {
                return Ok(false);
            };
            let (x, y) = (b64url_decode(x)?, b64url_decode(y)?);
            if x.len() != half || y.len() != half {
                return Ok(false);
            }
            let mut point = Vec::with_capacity(1 + half * 2);
            point.push(0x04);
            point.extend_from_slice(&x);
            point.extend_from_slice(&y);
            let Some(der) = ecdsa_raw_to_der(signature, half) else {
                return Ok(false);
            };
            let public_key = ring::signature::UnparsedPublicKey::new(algorithm, point);
            Ok(public_key.verify(signing_input, &der).is_ok())
        }
        _ => Err(format!("unsupported OIDC id_token alg: {}", alg)),
    }
}

fn oidc_verify_id_token(
    id_token: &str,
    jwks: &Value,
    issuer: &str,
    client_id: &str,
    nonce: Option<&str>,
) -> Result<Value, String> {
    let parts: Vec<&str> = id_token.split('.').collect();
    if parts.len() != 3 {
        return Err("id_token is not a three-part JWT".to_string());
    }
    let header: Value = serde_json::from_slice(&b64url_decode(parts[0])?)
        .map_err(|e| format!("id_token header is not JSON: {}", e))?;
    let payload: Value = serde_json::from_slice(&b64url_decode(parts[1])?)
        .map_err(|e| format!("id_token payload is not JSON: {}", e))?;
    let alg = header
        .get("alg")
        .and_then(|v| v.as_str())
        .ok_or("id_token header has no alg")?;
    if alg.eq_ignore_ascii_case("none") {
        return Err("id_token alg=none is not allowed".to_string());
    }
    let kid = header.get("kid").and_then(|v| v.as_str());
    let keys = jwks
        .get("keys")
        .and_then(|v| v.as_array())
        .ok_or("OIDC JWKS has no keys array")?;
    let signature = b64url_decode(parts[2])?;
    let signing_input = format!("{}.{}", parts[0], parts[1]);
    let candidates: Vec<&Value> = keys
        .iter()
        .filter(|k| match kid {
            Some(kid) => k.get("kid").and_then(|v| v.as_str()) == Some(kid),
            None => true,
        })
        .filter(|k| k.get("use").and_then(|v| v.as_str()) != Some("enc"))
        .collect();
    if candidates.is_empty() {
        return Err("no matching JWK for id_token kid".to_string());
    }
    let mut verified = false;
    for key in candidates {
        if oidc_verify_jwk(key, alg, signing_input.as_bytes(), &signature)? {
            verified = true;
            break;
        }
    }
    if !verified {
        return Err("id_token signature verification failed".to_string());
    }
    let now = chrono::Utc::now().timestamp();
    let exp = payload
        .get("exp")
        .and_then(|v| v.as_i64())
        .ok_or("id_token missing exp")?;
    if now > exp + 60 {
        return Err("id_token is expired".to_string());
    }
    if let Some(nbf) = payload.get("nbf").and_then(|v| v.as_i64()) {
        if now + 60 < nbf {
            return Err("id_token is not valid yet".to_string());
        }
    }
    let token_issuer = payload
        .get("iss")
        .and_then(|v| v.as_str())
        .ok_or("id_token missing iss")?;
    if token_issuer.trim_end_matches('/') != issuer.trim().trim_end_matches('/') {
        return Err("id_token issuer mismatch".to_string());
    }
    let aud_ok = match payload.get("aud") {
        Some(Value::String(aud)) => aud == client_id,
        Some(Value::Array(items)) => items.iter().any(|a| a.as_str() == Some(client_id)),
        _ => false,
    };
    if !aud_ok {
        return Err("id_token audience mismatch".to_string());
    }
    if let Some(expected_nonce) = nonce {
        let got_nonce = payload.get("nonce").and_then(|v| v.as_str()).unwrap_or("");
        if got_nonce != expected_nonce {
            return Err("id_token nonce mismatch".to_string());
        }
    }
    if payload
        .get("sub")
        .and_then(|v| v.as_str())
        .map(|s| s.is_empty())
        .unwrap_or(true)
    {
        return Err("id_token missing sub".to_string());
    }
    Ok(payload)
}

async fn oidc_settings(state: &AppState) -> (String, String, String, String) {
    let issuer = state.get_setting("oidc_issuer").await.unwrap_or_default();
    let client_id = state.get_setting("oidc_client_id").await.unwrap_or_default();
    let stored_secret = state.get_setting("oidc_client_secret").await.unwrap_or_default();
    let secret = if stored_secret.is_empty() {
        String::new()
    } else {
        auth::decrypt_secret(&state.master_key, &stored_secret)
            .unwrap_or(stored_secret)
    };
    let redirect_uri = state.get_setting("oidc_redirect_uri").await.unwrap_or_default();
    (issuer, client_id, secret, redirect_uri)
}

fn oidc_enabled(issuer: &str, client_id: &str, redirect_uri: &str) -> bool {
    !issuer.is_empty() && !client_id.is_empty() && !redirect_uri.is_empty()
}

fn redirect_to(location: &str) -> Response {
    Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, location)
        .body(Body::empty())
        .unwrap()
}

pub async fn oidc_config(State(state): State<AppState>) -> Response {
    let (issuer, client_id, _secret, redirect_uri) = oidc_settings(&state).await;
    ok(json!({"enabled": oidc_enabled(&issuer, &client_id, &redirect_uri)}))
}

pub async fn oidc_logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Some(token) = bearer(&headers) {
        auth::delete_session(&state, &token).await;
    }
    let (issuer, client_id, _secret, redirect_uri) = oidc_settings(&state).await;
    if oidc_enabled(&issuer, &client_id, &redirect_uri) {
        if let Ok(doc) = oidc_discovery(&issuer).await {
            if let Some(end) = doc.get("end_session_endpoint").and_then(|v| v.as_str()) {
                let sep = if end.contains('?') { "&" } else { "?" };
                return redirect_to(&format!(
                    "{}{}client_id={}&post_logout_redirect_uri={}",
                    end,
                    sep,
                    util::aws_uri_encode(&client_id, true),
                    util::aws_uri_encode("/", true)
                ));
            }
        }
    }
    redirect_to("/")
}

pub async fn oidc_login(State(state): State<AppState>) -> Response {
    let (issuer, client_id, _secret, redirect_uri) = oidc_settings(&state).await;
    if !oidc_enabled(&issuer, &client_id, &redirect_uri) {
        return redirect_to(&format!(
            "/#oidc_error={}",
            util::aws_uri_encode("OIDC is not configured", true)
        ));
    }
    let doc = match oidc_discovery(&issuer).await {
        Ok(d) => d,
        Err(msg) => {
            return redirect_to(&format!(
                "/#oidc_error={}",
                util::aws_uri_encode(&msg, true)
            ))
        }
    };
    let Some(auth_endpoint) = doc.get("authorization_endpoint").and_then(|v| v.as_str()) else {
        return redirect_to(&format!(
            "/#oidc_error={}",
            util::aws_uri_encode("OIDC discovery has no authorization_endpoint", true)
        ));
    };
    let oidc_state = util::random_hex(32);
    let oidc_nonce = util::random_hex(32);
    let code_verifier = util::random_hex(48);
    let code_challenge = {
        use base64::Engine as _;
        use sha2::{Digest as _, Sha256};
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(Sha256::digest(code_verifier.as_bytes()))
    };
    let _ = sqlx::query("DELETE FROM oidc_states WHERE created_at < now() - interval '1 hour'")
        .execute(&state.db)
        .await;
    if let Err(e) = sqlx::query(
        "INSERT INTO oidc_states(state,nonce,code_verifier) VALUES($1,$2,$3)",
    )
    .bind(&oidc_state)
    .bind(&oidc_nonce)
    .bind(&code_verifier)
    .execute(&state.db)
    .await
    {
        return redirect_to(&format!(
            "/#oidc_error={}",
            util::aws_uri_encode(&format!("database error: {}", e), true)
        ));
    }
    let sep = if auth_endpoint.contains('?') { "&" } else { "?" };
    let location = format!(
        "{}{}response_type=code&client_id={}&redirect_uri={}&scope={}&state={}&nonce={}&code_challenge={}&code_challenge_method=S256",
        auth_endpoint,
        sep,
        util::aws_uri_encode(&client_id, true),
        util::aws_uri_encode(&redirect_uri, true),
        util::aws_uri_encode("openid profile email", true),
        oidc_state,
        oidc_nonce,
        util::aws_uri_encode(&code_challenge, true),
    );
    redirect_to(&location)
}

#[derive(Deserialize)]
pub struct OidcCallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

pub async fn oidc_callback(
    State(state): State<AppState>,
    Query(q): Query<OidcCallbackQuery>,
) -> Response {
    match oidc_callback_inner(&state, &q).await {
        Ok(token) => redirect_to(&format!("/#oidc_token={}", token)),
        Err(msg) => redirect_to(&format!(
            "/#oidc_error={}",
            util::aws_uri_encode(&msg, true)
        )),
    }
}

async fn oidc_callback_inner(
    state: &AppState,
    q: &OidcCallbackQuery,
) -> Result<String, String> {
    if let Some(error) = &q.error {
        return Err(format!("OIDC provider error: {}", error));
    }
    let code = q.code.clone().filter(|c| !c.is_empty()).ok_or("missing code")?;
    let oidc_state = q.state.clone().filter(|s| !s.is_empty()).ok_or("missing state")?;
    let row = sqlx::query("SELECT created_at, nonce, code_verifier FROM oidc_states WHERE state=$1")
        .bind(&oidc_state)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| format!("{}", e))?;
    let _ = sqlx::query("DELETE FROM oidc_states WHERE state=$1")
        .bind(&oidc_state)
        .execute(&state.db)
        .await;
    let Some(row) = row else {
        return Err("invalid or expired OIDC state".to_string());
    };
    let created_at: chrono::DateTime<chrono::Utc> = row.get("created_at");
    if chrono::Utc::now() - created_at > chrono::Duration::minutes(10) {
        return Err("OIDC state expired".to_string());
    }
    let stored_nonce: Option<String> = row.try_get("nonce").ok().flatten();
    let code_verifier: Option<String> = row.try_get("code_verifier").ok().flatten();
    let (issuer, client_id, secret, redirect_uri) = oidc_settings(state).await;
    if !oidc_enabled(&issuer, &client_id, &redirect_uri) {
        return Err("OIDC is not configured".to_string());
    }
    let doc = oidc_discovery(&issuer).await?;
    let token_endpoint = doc
        .get("token_endpoint")
        .and_then(|v| v.as_str())
        .ok_or("OIDC discovery has no token_endpoint")?;
    let userinfo_endpoint = doc
        .get("userinfo_endpoint")
        .and_then(|v| v.as_str())
        .ok_or("OIDC discovery has no userinfo_endpoint")?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("{}", e))?;
    let mut form = format!(
        "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}",
        util::aws_uri_encode(&code, true),
        util::aws_uri_encode(&redirect_uri, true),
        util::aws_uri_encode(&client_id, true),
    );
    if !secret.is_empty() {
        form.push_str(&format!("&client_secret={}", util::aws_uri_encode(&secret, true)));
    }
    if let Some(verifier) = &code_verifier {
        form.push_str(&format!("&code_verifier={}", util::aws_uri_encode(verifier, true)));
    }
    let token_doc: Value = client
        .post(token_endpoint)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::ACCEPT, "application/json")
        .body(form)
        .send()
        .await
        .map_err(|e| format!("OIDC token exchange failed: {}", e))?
        .error_for_status()
        .map_err(|e| format!("OIDC token exchange failed: {}", e))?
        .json()
        .await
        .map_err(|e| format!("OIDC token response is not JSON: {}", e))?;
    let access_token = token_doc
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or("OIDC token response has no access_token")?;
    let id_token = token_doc
        .get("id_token")
        .and_then(|v| v.as_str())
        .filter(|t| !t.is_empty())
        .ok_or("OIDC token response has no id_token")?;
    let jwks_uri = doc
        .get("jwks_uri")
        .and_then(|v| v.as_str())
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        .ok_or("OIDC discovery has no usable jwks_uri")?;
    let jwks = oidc_jwks(jwks_uri, false).await?;
    let claims = match oidc_verify_id_token(
        id_token,
        &jwks,
        &issuer,
        &client_id,
        stored_nonce.as_deref(),
    ) {
        Ok(claims) => claims,
        Err(_) => {
            // Signing keys may have rotated since the JWKS was cached.
            let fresh = oidc_jwks(jwks_uri, true).await?;
            oidc_verify_id_token(id_token, &fresh, &issuer, &client_id, stored_nonce.as_deref())
                .map_err(|e| format!("OIDC id_token rejected: {}", e))?
        }
    };
    let userinfo: Value = client
        .get(userinfo_endpoint)
        .header(header::AUTHORIZATION, format!("Bearer {}", access_token))
        .send()
        .await
        .map_err(|e| format!("OIDC userinfo failed: {}", e))?
        .error_for_status()
        .map_err(|e| format!("OIDC userinfo failed: {}", e))?
        .json()
        .await
        .map_err(|e| format!("OIDC userinfo is not JSON: {}", e))?;
    let sub = userinfo
        .get("sub")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or("OIDC userinfo has no sub")?
        .to_string();
    if claims.get("sub").and_then(|v| v.as_str()) != Some(sub.as_str()) {
        return Err("OIDC userinfo sub does not match id_token sub".to_string());
    }
    let admin_group = state
        .get_setting("oidc_admin_group")
        .await
        .unwrap_or_default();
    let in_admin_group = if admin_group.trim().is_empty() {
        false
    } else {
        let mut values: Vec<&str> = Vec::new();
        for key in ["groups", "roles"] {
            match claims.get(key) {
                Some(Value::String(s)) => values.push(s.as_str()),
                Some(Value::Array(items)) => {
                    values.extend(items.iter().filter_map(|v| v.as_str()));
                }
                _ => {}
            }
        }
        values.iter().any(|v| *v == admin_group.trim())
    };
    let mapped_role = if in_admin_group { "admin" } else { "user" };

    // Returning OIDC user?
    let existing = sqlx::query(
        "SELECT id,username,disabled,role FROM admin_users WHERE oidc_sub=$1",
    )
    .bind(&sub)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| format!("{}", e))?;
    let (user_id, username) = if let Some(r) = existing {
        if r.get::<bool, _>("disabled") {
            return Err("account is disabled".to_string());
        }
        let uid: i32 = r.get("id");
        let current_role: String = r.get("role");
        if !admin_group.trim().is_empty() && current_role != mapped_role {
            let can_demote = if mapped_role == "user" {
                sqlx::query_scalar::<_, i64>(
                    "SELECT count(*) FROM admin_users WHERE role='admin' AND NOT disabled AND id<>$1",
                )
                .bind(uid)
                .fetch_one(&state.db)
                .await
                .unwrap_or(0)
                    > 0
            } else {
                true
            };
            if can_demote {
                let _ = sqlx::query("UPDATE admin_users SET role=$1 WHERE id=$2")
                    .bind(mapped_role)
                    .bind(uid)
                    .execute(&state.db)
                    .await;
            }
        }
        (uid, r.get::<String, _>("username"))
    } else {
        // First login: auto-create a plain user with a random password.
        let preferred = userinfo
            .get("preferred_username")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| {
                userinfo
                    .get("email")
                    .and_then(|v| v.as_str())
                    .and_then(|e| e.split('@').next())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| format!("oidc_{}", &util::random_hex(4)));
        let mut base: String = preferred
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        base = base.trim_matches(|c| c == '.' || c == '_').to_string();
        if base.is_empty() {
            base = format!("oidc_{}", &util::random_hex(4));
        }
        base.truncate(56);
        let hash = util::hash_password(&util::random_password());
        let mut created: Option<(i32, String)> = None;
        for attempt in 0..100 {
            let candidate = if attempt == 0 {
                base.clone()
            } else {
                format!("{}_{}", base, attempt + 1)
            };
            match sqlx::query(
                "INSERT INTO admin_users(username,password_hash,role,oidc_sub) VALUES($1,$2,$3,$4) RETURNING id",
            )
            .bind(&candidate)
            .bind(&hash)
            .bind(mapped_role)
            .bind(&sub)
            .fetch_one(&state.db)
            .await
            {
                Ok(r) => {
                    created = Some((r.get::<i32, _>("id"), candidate));
                    break;
                }
                Err(sqlx::Error::Database(db)) if db.code().as_deref() == Some("23505") => {
                    continue;
                }
                Err(e) => return Err(format!("{}", e)),
            }
        }
        created.ok_or("could not allocate a username for the OIDC user")?
    };
    let token = auth::create_session(state, user_id)
        .await
        .map_err(|e| format!("{}", e))?;
    store::with_audit_ctx(username.clone(), String::new(), async {
        state.audit("login_oidc", &username, "");
    })
    .await;
    Ok(token)
}

// ----- 17. audit CSV export -----

pub async fn export_audit_csv(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(resp) = require_admin(&user) {
        return resp;
    }
    let rows = match sqlx::query(
        "SELECT id,actor,action,target,ip,detail,created_at FROM ( \
           SELECT * FROM audit_log ORDER BY id DESC LIMIT 10000 \
         ) recent ORDER BY id ASC",
    )
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(e) => return db_err(e),
    };
    let mut csv = String::from("id,actor,action,target,ip,detail,created_at\n");
    for r in &rows {
        csv.push_str(&format!(
            "{},{},{},{},{},{},{}\n",
            r.get::<i64, _>("id"),
            store::csv_escape(&r.get::<String, _>("actor")),
            store::csv_escape(&r.get::<String, _>("action")),
            store::csv_escape(&r.get::<String, _>("target")),
            store::csv_escape(&r.get::<String, _>("ip")),
            store::csv_escape(&r.get::<String, _>("detail")),
            util::iso8601(r.get("created_at")),
        ));
    }
    state.audit("audit_export", "system", &format!("{} rows", rows.len()));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"audit.csv\"",
        )
        .body(Body::from(csv))
        .unwrap()
}


// ---------- OpenAPI ----------

/// Hand-maintained OpenAPI 3.x document for the REST API, embedded as a
/// static JSON string. Keep in sync with the routes in main.rs and the
/// handlers above; verify.sh asserts the key paths are present.
const OPENAPI_JSON: &str = r##"{
  "openapi": "3.0.3",
  "info": {
    "title": "ObjectStore REST API",
    "version": "2.0.0",
    "description": "REST 接口统一返回 {code,message,data}，code=0 成功；除登录与健康检查外均需 Authorization: Bearer <token>。角色：admin 看全部，user 只能访问自己的桶与 Access Key，越权访问桶返回 404。S3 兼容接口（path-style SigV4）不在本文档范围。"
  },
  "servers": [
    {
      "url": "/"
    }
  ],
  "security": [
    {
      "bearerAuth": []
    }
  ],
  "tags": [
    {
      "name": "认证"
    },
    {
      "name": "系统"
    },
    {
      "name": "统计"
    },
    {
      "name": "桶"
    },
    {
      "name": "对象"
    },
    {
      "name": "分片"
    },
    {
      "name": "版本"
    },
    {
      "name": "策略"
    },
    {
      "name": "生命周期"
    },
    {
      "name": "Access Key"
    },
    {
      "name": "用户"
    }
  ],
  "paths": {
    "/health": {
      "get": {
        "summary": "健康检查",
        "responses": {
          "200": {
            "description": "成功（不套信封）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "健康状态",
                  "properties": {
                    "status": {
                      "type": "string",
                      "description": "服务状态，ok 表示正常"
                    }
                  }
                },
                "example": {
                  "status": "ok"
                }
              }
            }
          }
        },
        "security": [],
        "tags": [
          "系统"
        ]
      }
    },
    "/api/auth/login": {
      "post": {
        "summary": "登录",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "登录结果",
                      "properties": {
                        "token": {
                          "type": "string",
                          "description": "登录令牌，后续请求放 Authorization: Bearer <token>"
                        },
                        "user": {
                          "type": "object",
                          "description": "用户信息",
                          "properties": {
                            "id": {
                              "type": "integer",
                              "description": "唯一编号"
                            },
                            "username": {
                              "type": "string",
                              "description": "用户名"
                            },
                            "role": {
                              "type": "string",
                              "description": "角色：admin 管理员 / user 普通用户"
                            }
                          }
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "token": "string",
                    "user": {
                      "id": null,
                      "username": "admin",
                      "role": "user"
                    }
                  }
                }
              }
            }
          },
          "401": {
            "description": "用户名或密码错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "用户名或密码错误",
                  "data": null
                }
              }
            }
          },
          "403": {
            "description": "账号已停用",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 403,
                  "message": "账号已停用",
                  "data": null
                }
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "username": {
                    "type": "string",
                    "description": "用户名"
                  },
                  "password": {
                    "type": "string",
                    "description": "密码"
                  },
                  "totp_code": {
                    "type": "string",
                    "description": "两步验证码（账号启用 TOTP 时必填；缺失返回 totp_required）"
                  }
                },
                "required": [
                  "username",
                  "password"
                ]
              },
              "example": {
                "username": "admin",
                "password": "your-password"
              }
            }
          }
        },
        "security": [],
        "tags": [
          "认证"
        ],
        "description": "同账号+IP 连续失败 5 次锁定 15 分钟（429）。"
      }
    },
    "/api/auth/logout": {
      "post": {
        "summary": "登出",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "认证"
        ],
        "description": "失效当前 session"
      }
    },
    "/api/auth/me": {
      "get": {
        "summary": "当前用户",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "用户信息",
                      "properties": {
                        "id": {
                          "type": "integer",
                          "description": "唯一编号"
                        },
                        "username": {
                          "type": "string",
                          "description": "用户名"
                        },
                        "role": {
                          "type": "string",
                          "description": "角色：admin 管理员 / user 普通用户"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "id": 1,
                    "username": "admin",
                    "role": "user"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "认证"
        ]
      }
    },
    "/api/auth/change-password": {
      "post": {
        "summary": "修改密码",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "old_password": {
                    "type": "string",
                    "description": "旧密码"
                  },
                  "new_password": {
                    "type": "string",
                    "minLength": 6,
                    "description": "新密码（至少 6 位；重置时不传则自动生成）"
                  }
                },
                "required": [
                  "old_password",
                  "new_password"
                ]
              },
              "example": {
                "old_password": "old-password",
                "new_password": "new-password-123"
              }
            }
          }
        },
        "tags": [
          "认证"
        ],
        "description": "修改自己的密码，其它 session 失效"
      }
    },
    "/api/openapi.json": {
      "get": {
        "summary": "OpenAPI 文档",
        "responses": {
          "200": {
            "description": "OpenAPI 3.x JSON 文档（不套信封）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "OpenAPI 文档",
                  "properties": {
                    "openapi": {
                      "type": "string",
                      "description": "OpenAPI 版本"
                    },
                    "info": {
                      "type": "object",
                      "description": "文档信息",
                      "properties": {}
                    },
                    "paths": {
                      "type": "object",
                      "description": "全部接口路径定义",
                      "properties": {}
                    }
                  }
                },
                "example": {
                  "openapi": "3.0.3",
                  "info": {
                    "title": "ObjectStore REST API",
                    "version": "2.0.0"
                  },
                  "paths": {}
                }
              }
            }
          },
          "401": {
            "description": "未登录",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "系统"
        ]
      }
    },
    "/api/stats": {
      "get": {
        "summary": "个人统计",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "统计数据",
                      "properties": {
                        "buckets": {
                          "type": "integer",
                          "description": "桶数量"
                        },
                        "objects": {
                          "type": "integer",
                          "description": "对象总数"
                        },
                        "total_bytes": {
                          "type": "integer",
                          "description": "总容量（字节）"
                        },
                        "access_keys": {
                          "type": "integer",
                          "description": "Access Key 数量"
                        },
                        "quota_bytes": {
                          "type": ["integer", "null"],
                          "description": "个人容量配额（字节，null 表示不限制）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "buckets": [
                      "my-bucket"
                    ],
                    "objects": 1,
                    "total_bytes": 1,
                    "access_keys": 1,
                    "quota_bytes": null
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "统计"
        ],
        "description": "user 只统计自己的，admin 全部"
      }
    },
    "/api/buckets": {
      "get": {
        "summary": "桶列表",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "array",
                      "description": "桶列表",
                      "items": {
                        "type": "object",
                        "description": "桶条目",
                        "properties": {
                          "name": {
                            "type": "string",
                            "description": "桶名"
                          },
                          "created_at": {
                            "type": "string",
                            "description": "创建时间（ISO 8601）"
                          },
                          "object_count": {
                            "type": "integer",
                            "description": "桶内对象数量"
                          },
                          "total_bytes": {
                            "type": "integer",
                            "description": "总容量（字节）"
                          },
                          "owner": {
                            "type": "string",
                            "description": "所属用户名"
                          },
                          "versioning": {
                            "type": "string",
                            "description": "版本控制状态：disabled 未开启 / enabled 已开启 / suspended 已暂停"
                          }
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": [
                    {
                      "name": "my-bucket",
                      "created_at": null,
                      "object_count": null,
                      "total_bytes": null,
                      "owner": null,
                      "versioning": null
                    }
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "桶"
        ],
        "description": "user 只看自己的"
      },
      "post": {
        "summary": "创建桶",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "创建结果",
                      "properties": {
                        "name": {
                          "type": "string",
                          "description": "新建桶名"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "name": "my-bucket"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "409": {
            "description": "桶已存在",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 409,
                  "message": "桶已存在",
                  "data": null
                }
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "name": {
                    "type": "string",
                    "description": "名称"
                  }
                },
                "required": [
                  "name"
                ]
              },
              "example": {
                "name": "my-bucket"
              }
            }
          }
        },
        "tags": [
          "桶"
        ],
        "description": "归属当前用户"
      }
    },
    "/api/buckets/{name}": {
      "delete": {
        "summary": "删除桶",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          },
          "409": {
            "description": "桶非空",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 409,
                  "message": "桶非空",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "tags": [
          "桶"
        ],
        "description": "仅空桶可删，有对象/版本/删除标记时 409"
      }
    },
    "/api/buckets/{name}/objects": {
      "get": {
        "summary": "列对象",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "列对象结果",
                      "properties": {
                        "prefix": {
                          "type": "string",
                          "description": "当前目录前缀"
                        },
                        "folders": {
                          "type": "array",
                          "description": "下一层文件夹列表",
                          "items": {
                            "type": "object",
                            "description": "文件夹条目",
                            "properties": {
                              "name": {
                                "type": "string",
                                "description": "文件夹名"
                              },
                              "prefix": {
                                "type": "string",
                                "description": "文件夹完整前缀"
                              }
                            }
                          }
                        },
                        "objects": {
                          "type": "array",
                          "description": "当前层对象列表",
                          "items": {
                            "type": "object",
                            "description": "对象条目",
                            "properties": {
                              "key": {
                                "type": "string",
                                "description": "对象 key（完整路径）"
                              },
                              "name": {
                                "type": "string",
                                "description": "对象名（key 最后一段）"
                              },
                              "size": {
                                "type": "integer",
                                "description": "大小（字节）"
                              },
                              "etag": {
                                "type": "string",
                                "description": "对象 ETag（内容 MD5）"
                              },
                              "content_type": {
                                "type": "string",
                                "description": "内容类型（MIME）"
                              },
                              "last_modified": {
                                "type": "string",
                                "description": "最后修改时间（ISO 8601）"
                              }
                            }
                          }
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "prefix": "dir/",
                    "folders": [
                      {
                        "name": "my-bucket",
                        "prefix": "dir/"
                      }
                    ],
                    "objects": [
                      {
                        "key": "dir/file.txt",
                        "name": "my-bucket",
                        "size": null,
                        "etag": null,
                        "content_type": "text/plain",
                        "last_modified": null
                      }
                    ]
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "prefix",
            "in": "query",
            "required": false,
            "description": "目录前缀",
            "schema": {
              "type": "string",
              "description": "目录前缀"
            }
          },
          {
            "name": "search",
            "in": "query",
            "required": false,
            "description": "key 模糊搜索",
            "schema": {
              "type": "string",
              "description": "key 模糊搜索"
            }
          }
        ],
        "tags": [
          "对象"
        ],
        "description": "search 非空时跨目录模糊匹配"
      }
    },
    "/api/buckets/{name}/folders": {
      "post": {
        "summary": "新建文件夹",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "prefix": {
                    "type": "string",
                    "description": "目录前缀（对象 key 前缀）"
                  }
                },
                "required": [
                  "prefix"
                ]
              },
              "example": {
                "prefix": "dir/"
              }
            }
          }
        },
        "tags": [
          "对象"
        ],
        "description": "建占位对象"
      }
    },
    "/api/buckets/{name}/object": {
      "get": {
        "summary": "对象信息",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "对象信息",
                      "properties": {
                        "key": {
                          "type": "string",
                          "description": "对象 key（完整路径）"
                        },
                        "size": {
                          "type": "integer",
                          "description": "大小（字节）"
                        },
                        "etag": {
                          "type": "string",
                          "description": "对象 ETag（内容 MD5）"
                        },
                        "content_type": {
                          "type": "string",
                          "description": "内容类型（MIME）"
                        },
                        "last_modified": {
                          "type": "string",
                          "description": "最后修改时间（ISO 8601）"
                        },
                        "metadata": {
                          "type": "object",
                          "description": "对象自定义元数据（键值对）",
                          "properties": {}
                        },
                        "version_id": {
                          "type": "string",
                          "description": "版本 id（null 表示版本控制开启前的版本）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "key": "dir/file.txt",
                    "size": 1,
                    "etag": "string",
                    "content_type": "text/plain",
                    "last_modified": "string",
                    "metadata": "string",
                    "version_id": "v-123456"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "key",
            "in": "query",
            "required": true,
            "description": "对象 key",
            "schema": {
              "type": "string",
              "description": "对象 key"
            }
          }
        ],
        "tags": [
          "对象"
        ]
      },
      "delete": {
        "summary": "删除对象",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "key",
            "in": "query",
            "required": true,
            "description": "对象 key",
            "schema": {
              "type": "string",
              "description": "对象 key"
            }
          }
        ],
        "tags": [
          "对象"
        ],
        "description": "版本桶产生 delete marker"
      }
    },
    "/api/buckets/{name}/download": {
      "get": {
        "summary": "下载对象",
        "responses": {
          "200": {
            "description": "文件流（Content-Disposition: attachment，非 JSON）",
            "content": {
              "application/octet-stream": {
                "schema": {
                  "type": "string",
                  "format": "binary",
                  "description": "文件二进制内容"
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "key",
            "in": "query",
            "required": true,
            "description": "对象 key",
            "schema": {
              "type": "string",
              "description": "对象 key"
            }
          },
          {
            "name": "version_id",
            "in": "query",
            "required": false,
            "description": "版本 id（null 表示版本控制开启前的版本）",
            "schema": {
              "type": "string",
              "description": "版本 id（null 表示版本控制开启前的版本）"
            }
          }
        ],
        "tags": [
          "对象"
        ],
        "description": "文件流（attachment），可带 version_id 下载指定版本"
      }
    },
    "/api/buckets/{name}/upload": {
      "post": {
        "summary": "上传对象",
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "key",
            "in": "query",
            "required": false,
            "description": "对象 key（raw 上传必填；multipart 缺省用文件名）",
            "schema": {
              "type": "string",
              "description": "对象 key（raw 上传必填；multipart 缺省用文件名）"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "multipart/form-data": {
              "schema": {
                "type": "object",
                "properties": {
                  "file": {
                    "type": "string",
                    "format": "binary",
                    "description": "要上传的文件"
                  }
                },
                "required": [
                  "file"
                ]
              }
            },
            "application/octet-stream": {
              "schema": {
                "type": "string",
                "format": "binary",
                "description": "文件二进制内容（raw body）"
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "对象结果",
                      "properties": {
                        "key": {
                          "type": "string",
                          "description": "对象 key（完整路径）"
                        },
                        "size": {
                          "type": "integer",
                          "description": "大小（字节）"
                        },
                        "etag": {
                          "type": "string",
                          "description": "对象 ETag（内容 MD5）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "key": "dir/file.txt",
                    "size": 1,
                    "etag": "string"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "对象"
        ],
        "description": "multipart/form-data 的 file 字段，或 raw body + ?key="
      }
    },
    "/api/buckets/{name}/move": {
      "post": {
        "summary": "移动对象",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "from": {
                    "type": "string",
                    "description": "源对象 key / 源文件夹前缀"
                  },
                  "to": {
                    "type": "string",
                    "description": "目标对象 key / 目标文件夹前缀"
                  }
                },
                "required": [
                  "from",
                  "to"
                ]
              },
              "example": {
                "from": "dir/old.txt",
                "to": "dir/new.txt"
              }
            }
          }
        },
        "tags": [
          "对象"
        ],
        "description": "版本行一并迁移；目标已存在则先永久清除目标含其版本"
      }
    },
    "/api/buckets/{name}/copy": {
      "post": {
        "summary": "复制对象",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "from": {
                    "type": "string",
                    "description": "源对象 key / 源文件夹前缀"
                  },
                  "to": {
                    "type": "string",
                    "description": "目标对象 key / 目标文件夹前缀"
                  }
                },
                "required": [
                  "from",
                  "to"
                ]
              },
              "example": {
                "from": "dir/old.txt",
                "to": "dir/new.txt"
              }
            }
          }
        },
        "tags": [
          "对象"
        ],
        "description": "目标桶内产生新版本，语义同上传"
      }
    },
    "/api/buckets/{name}/folder": {
      "delete": {
        "summary": "删除文件夹",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "删除结果",
                      "properties": {
                        "deleted": {
                          "type": "integer",
                          "description": "实际删除的对象数量"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "deleted": 1
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "prefix",
            "in": "query",
            "required": true,
            "description": "文件夹前缀（自动补尾 /）",
            "schema": {
              "type": "string",
              "description": "文件夹前缀（自动补尾 /）"
            }
          }
        ],
        "tags": [
          "对象"
        ],
        "description": "递归删除 prefix 下全部对象；prefix 为空拒绝（防删全桶）"
      }
    },
    "/api/buckets/{name}/folder/rename": {
      "post": {
        "summary": "文件夹重命名",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "重命名结果",
                      "properties": {
                        "moved": {
                          "type": "integer",
                          "description": "实际迁移的对象数量"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "moved": 1
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          },
          "409": {
            "description": "目标文件夹已有对象",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 409,
                  "message": "目标文件夹已有对象",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "from": {
                    "type": "string",
                    "description": "源对象 key / 源文件夹前缀"
                  },
                  "to": {
                    "type": "string",
                    "description": "目标对象 key / 目标文件夹前缀"
                  }
                },
                "required": [
                  "from",
                  "to"
                ]
              },
              "example": {
                "from": "dir/old.txt",
                "to": "dir/new.txt"
              }
            }
          }
        },
        "tags": [
          "对象"
        ],
        "description": "prefix 下全部对象（含版本行）迁移；目标已有对象 409"
      }
    },
    "/api/buckets/{name}/multipart/init": {
      "post": {
        "summary": "分片上传初始化",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "初始化结果",
                      "properties": {
                        "upload_id": {
                          "type": "string",
                          "description": "分片上传 id（初始化接口返回）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "upload_id": "string"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "key": {
                    "type": "string",
                    "description": "对象 key（完整路径）"
                  },
                  "content_type": {
                    "type": "string",
                    "description": "内容类型（MIME）"
                  }
                },
                "required": [
                  "key"
                ]
              },
              "example": {
                "key": "dir/file.txt",
                "content_type": "text/plain"
              }
            }
          }
        },
        "tags": [
          "分片"
        ]
      }
    },
    "/api/buckets/{name}/multipart/{upload_id}/parts/{n}": {
      "put": {
        "summary": "上传分片",
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "upload_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string",
              "description": "分片上传 id（初始化接口返回）"
            },
            "description": "分片上传 id（初始化接口返回）"
          },
          {
            "name": "n",
            "in": "path",
            "required": true,
            "description": "分片号 1-10000",
            "schema": {
              "type": "integer",
              "description": "分片号 1-10000"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/octet-stream": {
              "schema": {
                "type": "string",
                "format": "binary",
                "description": "文件二进制内容（raw body）"
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "分片结果",
                      "properties": {
                        "part_number": {
                          "type": "integer",
                          "description": "分片号"
                        },
                        "etag": {
                          "type": "string",
                          "description": "该分片的 ETag"
                        },
                        "size": {
                          "type": "integer",
                          "description": "该分片大小（字节）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "part_number": 1,
                    "etag": "string",
                    "size": 1
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "分片"
        ],
        "description": "raw body"
      }
    },
    "/api/buckets/{name}/multipart/{upload_id}/parts": {
      "get": {
        "summary": "已传分片列表",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "array",
                      "description": "已上传分片列表",
                      "items": {
                        "type": "object",
                        "description": "分片条目",
                        "properties": {
                          "part_number": {
                            "type": "integer",
                            "description": "分片号"
                          },
                          "etag": {
                            "type": "string",
                            "description": "该分片的 ETag"
                          },
                          "size": {
                            "type": "integer",
                            "description": "该分片大小（字节）"
                          }
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": [
                    {
                      "part_number": null,
                      "etag": null,
                      "size": null
                    }
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "upload_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string",
              "description": "分片上传 id（初始化接口返回）"
            },
            "description": "分片上传 id（初始化接口返回）"
          }
        ],
        "tags": [
          "分片"
        ]
      }
    },
    "/api/buckets/{name}/multipart/{upload_id}/complete": {
      "post": {
        "summary": "完成分片上传",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "对象结果",
                      "properties": {
                        "key": {
                          "type": "string",
                          "description": "对象 key（完整路径）"
                        },
                        "size": {
                          "type": "integer",
                          "description": "大小（字节）"
                        },
                        "etag": {
                          "type": "string",
                          "description": "对象 ETag（内容 MD5）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "key": "dir/file.txt",
                    "size": 1,
                    "etag": "string"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "upload_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string",
              "description": "分片上传 id（初始化接口返回）"
            },
            "description": "分片上传 id（初始化接口返回）"
          }
        ],
        "tags": [
          "分片"
        ]
      }
    },
    "/api/buckets/{name}/multipart/{upload_id}": {
      "delete": {
        "summary": "中止分片上传",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "upload_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string",
              "description": "分片上传 id（初始化接口返回）"
            },
            "description": "分片上传 id（初始化接口返回）"
          }
        ],
        "tags": [
          "分片"
        ]
      }
    },
    "/api/buckets/{name}/versioning": {
      "get": {
        "summary": "版本控制状态",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "版本控制状态",
                      "properties": {
                        "status": {
                          "type": "string",
                          "description": "版本控制状态：disabled / enabled / suspended"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "status": "enabled"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "tags": [
          "版本"
        ]
      },
      "put": {
        "summary": "设置版本控制",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "enum": [
                      "enabled",
                      "suspended"
                    ],
                    "description": "状态值"
                  }
                },
                "required": [
                  "status"
                ]
              },
              "example": {
                "status": "enabled"
              }
            }
          }
        },
        "tags": [
          "版本"
        ],
        "description": "开启后不可关闭；disabled 仅在未开启时为 no-op"
      }
    },
    "/api/buckets/{name}/versions": {
      "get": {
        "summary": "版本列表",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "array",
                      "description": "版本列表",
                      "items": {
                        "type": "object",
                        "description": "版本条目",
                        "properties": {
                          "key": {
                            "type": "string",
                            "description": "对象 key（完整路径）"
                          },
                          "version_id": {
                            "type": "string",
                            "description": "版本 id（null 表示版本控制开启前的版本）"
                          },
                          "size": {
                            "type": "integer",
                            "description": "大小（字节）"
                          },
                          "etag": {
                            "type": "string",
                            "description": "对象 ETag（内容 MD5）"
                          },
                          "last_modified": {
                            "type": "string",
                            "description": "最后修改时间（ISO 8601）"
                          },
                          "is_latest": {
                            "type": "boolean",
                            "description": "是否为当前最新版本"
                          },
                          "is_delete_marker": {
                            "type": "boolean",
                            "description": "是否为删除标记"
                          }
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": [
                    {
                      "key": "dir/file.txt",
                      "version_id": "v-123456",
                      "size": null,
                      "etag": null,
                      "last_modified": null,
                      "is_latest": null,
                      "is_delete_marker": null
                    }
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "key",
            "in": "query",
            "required": false,
            "description": "只看该 key 的版本",
            "schema": {
              "type": "string",
              "description": "只看该 key 的版本"
            }
          },
          {
            "name": "limit",
            "in": "query",
            "required": false,
            "schema": {
              "type": "integer",
              "minimum": 1,
              "maximum": 200
            },
            "description": "分页大小；传了 limit 时返回 {items,total,limit,offset}，不传返回全部数组"
          },
          {
            "name": "offset",
            "in": "query",
            "required": false,
            "schema": {
              "type": "integer",
              "minimum": 0
            },
            "description": "分页偏移，默认 0"
          }
        ],
        "tags": [
          "版本"
        ],
        "description": "可按 key 过滤"
      },
      "delete": {
        "summary": "删除单个版本",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          },
          {
            "name": "key",
            "in": "query",
            "required": true,
            "description": "对象 key",
            "schema": {
              "type": "string",
              "description": "对象 key"
            }
          },
          {
            "name": "version_id",
            "in": "query",
            "required": true,
            "description": "版本 id",
            "schema": {
              "type": "string",
              "description": "版本 id"
            }
          }
        ],
        "tags": [
          "版本"
        ],
        "description": "删 latest 时指针回退到次新版本"
      }
    },
    "/api/buckets/{name}/versions/restore": {
      "post": {
        "summary": "恢复版本",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "对象结果",
                      "properties": {
                        "key": {
                          "type": "string",
                          "description": "对象 key（完整路径）"
                        },
                        "size": {
                          "type": "integer",
                          "description": "大小（字节）"
                        },
                        "etag": {
                          "type": "string",
                          "description": "对象 ETag（内容 MD5）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "key": "dir/file.txt",
                    "size": 1,
                    "etag": "string"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "key": {
                    "type": "string",
                    "description": "对象 key（完整路径）"
                  },
                  "version_id": {
                    "type": "string",
                    "description": "版本 id（null 表示版本控制开启前的版本）"
                  }
                },
                "required": [
                  "key",
                  "version_id"
                ]
              },
              "example": {
                "key": "dir/file.txt",
                "version_id": "v-123456"
              }
            }
          }
        },
        "tags": [
          "版本"
        ]
      }
    },
    "/api/buckets/{name}/policy": {
      "get": {
        "summary": "桶策略",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "桶策略结果",
                      "properties": {
                        "policy": {
                          "type": "object",
                          "description": "桶策略",
                          "properties": {
                            "Version": {
                              "type": "string",
                              "description": "策略版本，固定 \"2012-10-17\""
                            },
                            "Statement": {
                              "type": "array",
                              "description": "策略语句数组",
                              "items": {
                                "type": "object",
                                "description": "策略语句",
                                "properties": {
                                  "Effect": {
                                    "type": "string",
                                    "description": "效果：Allow 允许 / Deny 拒绝（Deny 优先）"
                                  },
                                  "Principal": {
                                    "type": "string",
                                    "description": "主体：\"*\" 任何人，或用户名，或 {\"AWS\":\"*\"}"
                                  },
                                  "Action": {
                                    "type": "string",
                                    "description": "动作，如 s3:GetObject、s3:*（也可为字符串数组）"
                                  },
                                  "Resource": {
                                    "type": "string",
                                    "description": "资源，如 arn:aws:s3:::桶名/*（也可为字符串数组）"
                                  },
                                  "Condition": {
                                    "type": "object",
                                    "description": "条件（可选）：{运算符:{键:值或数组}}，支持 StringEquals/StringLike(aws:username)、IpAddress/NotIpAddress(aws:SourceIp，CIDR 或单 IP，v4/v6)、Bool(aws:SecureTransport，\"true\"/\"false\")；多运算符/多键 AND、同键多值 OR；不支持的运算符/键/值保存时 400。SourceIp 默认取连接 IP（忽略 X-Forwarded-For），SecureTransport 默认只认 https scheme，仅当服务端设 TRUST_PROXY_HEADERS=1 时才信任转发头"
                                  }
                                }
                              }
                            }
                          },
                          "nullable": true
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "policy": {
                      "Version": null,
                      "Statement": []
                    }
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "tags": [
          "策略"
        ],
        "description": "Statement 可带 Condition（StringEquals/StringLike aws:username、IpAddress/NotIpAddress aws:SourceIp、Bool aws:SecureTransport）"
      },
      "put": {
        "summary": "设置桶策略",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "policy": {
                    "type": "object",
                    "description": "桶策略",
                    "properties": {
                      "Version": {
                        "type": "string",
                        "description": "策略版本，固定 \"2012-10-17\""
                      },
                      "Statement": {
                        "type": "array",
                        "description": "策略语句数组",
                        "items": {
                          "type": "object",
                          "description": "策略语句",
                          "properties": {
                            "Effect": {
                              "type": "string",
                              "description": "效果：Allow 允许 / Deny 拒绝（Deny 优先）"
                            },
                            "Principal": {
                              "type": "string",
                              "description": "主体：\"*\" 任何人，或用户名，或 {\"AWS\":\"*\"}"
                            },
                            "Action": {
                              "type": "string",
                              "description": "动作，如 s3:GetObject、s3:*（也可为字符串数组）"
                            },
                            "Resource": {
                              "type": "string",
                              "description": "资源，如 arn:aws:s3:::桶名/*（也可为字符串数组）"
                            },
                            "Condition": {
                              "type": "object",
                              "description": "条件（可选）：{运算符:{键:值或数组}}，支持 StringEquals/StringLike(aws:username)、IpAddress/NotIpAddress(aws:SourceIp，CIDR 或单 IP，v4/v6)、Bool(aws:SecureTransport，\"true\"/\"false\")；多运算符/多键 AND、同键多值 OR；不支持的运算符/键/值保存时 400。SourceIp 默认取连接 IP（忽略 X-Forwarded-For），SecureTransport 默认只认 https scheme，仅当服务端设 TRUST_PROXY_HEADERS=1 时才信任转发头"
                            }
                          }
                        }
                      }
                    }
                  }
                },
                "required": [
                  "policy"
                ]
              },
              "example": {
                "policy": {
                  "Version": "2012-10-17",
                  "Statement": [
                    {
                      "Effect": "Allow",
                      "Principal": "*",
                      "Action": "s3:GetObject",
                      "Resource": "arn:aws:s3:::my-bucket/*",
                      "Condition": {
                        "IpAddress": {
                          "aws:SourceIp": [
                            "203.0.113.0/24"
                          ]
                        }
                      }
                    }
                  ]
                }
              }
            }
          }
        },
        "tags": [
          "策略"
        ],
        "description": "设置桶策略（JSON 结构非法或 Condition 不支持的运算符/键/值 400，错误信息写明不支持什么）。Statement: Effect Allow/Deny（Deny 优先）、Principal * 或用户名或 {AWS:...}、Action 如 s3:GetObject/s3:*/ *、Resource arn:aws:s3:::bucket[/prefix*]、Condition 可选 {运算符:{键:值或数组}}：StringEquals/StringLike(aws:username，匿名无用户名故不匹配)、IpAddress/NotIpAddress(aws:SourceIp，CIDR v4/v6 或单 IP)、Bool(aws:SecureTransport，\"true\"/\"false\")；多运算符/多键 AND、同键多值 OR（NotIpAddress 为不在任一网段）。SourceIp 默认取 TCP 连接 IP、忽略 X-Forwarded-For，SecureTransport 默认只认 https scheme；仅服务端环境变量 TRUST_PROXY_HEADERS=1（且只能经可信反代访问）时才信任 X-Forwarded-For/X-Forwarded-Proto"
      },
      "delete": {
        "summary": "删除桶策略",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "tags": [
          "策略"
        ],
        "description": "恢复私有"
      }
    },
    "/api/buckets/{name}/lifecycle": {
      "get": {
        "summary": "生命周期规则",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "生命周期结果",
                      "properties": {
                        "rules": {
                          "type": "array",
                          "description": "生命周期规则数组",
                          "items": {
                            "type": "object",
                            "description": "生命周期规则",
                            "properties": {
                              "id": {
                                "type": "string",
                                "description": "规则 id（可空，服务端补齐）"
                              },
                              "prefix": {
                                "type": "string",
                                "description": "适用前缀（空=全桶）"
                              },
                              "expire_days": {
                                "type": "integer",
                                "description": "对象过期天数（0 或缺省=不启用）"
                              },
                              "expire_date": {
                                "type": "string",
                                "nullable": true,
                                "description": "对象过期日期 YYYY-MM-DD（也可传 ISO8601 日期时间，须为 UTC 午夜，服务端归一为日期）；到达该日期 00:00 UTC 后匹配对象过期删除（与对象年龄无关，此后新上传的匹配对象也会在下一轮被删）；与 expire_days 可并存、任一触发；null/缺省/空=不启用。S3 侧对应 Expiration/Date"
                              },
                              "abort_multipart_days": {
                                "type": "integer",
                                "description": "未完成分片中止天数（0 或缺省=不启用）"
                              },
                              "noncurrent_expire_days": {
                                "type": "integer",
                                "description": "旧版本过期天数（0 或缺省=不启用）"
                              }
                            }
                          }
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "rules": [
                      {
                        "id": null,
                        "prefix": "dir/",
                        "expire_days": null,
                        "expire_date": "2027-01-01",
                        "abort_multipart_days": null,
                        "noncurrent_expire_days": null
                      }
                    ]
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "tags": [
          "生命周期"
        ]
      },
      "put": {
        "summary": "设置生命周期",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "rules": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "description": "生命周期规则",
                      "properties": {
                        "id": {
                          "type": "string",
                          "description": "规则 id（可空，服务端补齐）"
                        },
                        "prefix": {
                          "type": "string",
                          "description": "适用前缀（空=全桶）"
                        },
                        "expire_days": {
                          "type": "integer",
                          "description": "对象过期天数（0 或缺省=不启用）"
                        },
                        "expire_date": {
                          "type": "string",
                          "nullable": true,
                          "description": "对象过期日期 YYYY-MM-DD（也可传 ISO8601 日期时间，须为 UTC 午夜，服务端归一为日期）；到达该日期 00:00 UTC 后匹配对象过期删除（与对象年龄无关，此后新上传的匹配对象也会在下一轮被删）；与 expire_days 可并存、任一触发；null/缺省/空=不启用。S3 侧对应 Expiration/Date"
                        },
                        "abort_multipart_days": {
                          "type": "integer",
                          "description": "未完成分片中止天数（0 或缺省=不启用）"
                        },
                        "noncurrent_expire_days": {
                          "type": "integer",
                          "description": "旧版本过期天数（0 或缺省=不启用）"
                        },
                        "tag_key": {
                          "type": "string",
                          "description": "标签过滤键（可选，与前缀同时匹配才过期）"
                        },
                        "tag_value": {
                          "type": "string",
                          "description": "标签过滤值"
                        }
                      }
                    },
                    "description": "生命周期规则数组"
                  }
                },
                "required": [
                  "rules"
                ]
              },
              "example": {
                "rules": [
                  {
                    "id": "expire-30d",
                    "prefix": "tmp/",
                    "expire_days": 30,
                    "expire_date": "2027-01-01",
                    "abort_multipart_days": 7,
                    "noncurrent_expire_days": 90
                  }
                ]
              }
            }
          }
        },
        "tags": [
          "生命周期"
        ],
        "description": "设置生命周期规则（天数字段 0/缺省=不启用该项，prefix 空=全桶；空数组=清除）。expire_date：YYYY-MM-DD 或 ISO8601 日期时间（须 UTC 午夜），到达该日期 00:00 UTC 后匹配对象过期删除，与 expire_days 可并存任一触发；格式非法 400。旧规则无 expire_date 兼容（视为不启用）"
      },
      "delete": {
        "summary": "删除生命周期",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "description": "桶名",
            "schema": {
              "type": "string",
              "description": "桶名"
            }
          }
        ],
        "tags": [
          "生命周期"
        ]
      }
    },
    "/api/admin/lifecycle/run": {
      "post": {
        "summary": "手动运行生命周期",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "本轮清理计数",
                      "properties": {
                        "expired_objects": {
                          "type": "integer",
                          "description": "本轮过期删除的对象数"
                        },
                        "aborted_multipart": {
                          "type": "integer",
                          "description": "本轮中止的未完成分片上传数"
                        },
                        "expired_versions": {
                          "type": "integer",
                          "description": "本轮过期删除的旧版本数"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "expired_objects": 1,
                    "aborted_multipart": 1,
                    "expired_versions": 1
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "403": {
            "description": "需要 admin",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 403,
                  "message": "需要 admin",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "生命周期"
        ],
        "description": "仅 admin；含 expire_days 与 expire_date 两种对象过期"
      }
    },
    "/api/access-keys": {
      "get": {
        "summary": "Access Key 列表",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "array",
                      "description": "Access Key 列表",
                      "items": {
                        "type": "object",
                        "description": "Access Key 条目",
                        "properties": {
                          "id": {
                            "type": "integer",
                            "description": "唯一编号"
                          },
                          "access_key": {
                            "type": "string",
                            "description": "Access Key（公开标识）"
                          },
                          "description": {
                            "type": "string",
                            "description": "备注说明"
                          },
                          "created_at": {
                            "type": "string",
                            "description": "创建时间（ISO 8601）"
                          },
                          "last_used_at": {
                            "type": "string",
                            "description": "最后使用时间（ISO 8601，未使用为 null）"
                          },
                          "permission": {
                            "type": "string",
                            "description": "权限：full 全权限 / readonly 只读 / readwrite 读写"
                          },
                          "buckets": {
                            "type": "array",
                            "description": "可访问桶名数组（null=全部）",
                            "items": {
                              "type": "string"
                            },
                            "nullable": true
                          },
                          "owner": {
                            "type": "string",
                            "description": "所属用户名"
                          }
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": [
                    {
                      "id": null,
                      "access_key": null,
                      "description": "给备份程序用",
                      "created_at": null,
                      "last_used_at": null,
                      "permission": "readonly",
                      "buckets": [
                        "my-bucket"
                      ],
                      "owner": null
                    }
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "Access Key"
        ],
        "description": "user 只看自己的，admin 全部"
      },
      "post": {
        "summary": "创建 Access Key",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "创建结果",
                      "properties": {
                        "id": {
                          "type": "integer",
                          "description": "唯一编号"
                        },
                        "access_key": {
                          "type": "string",
                          "description": "Access Key（公开标识）"
                        },
                        "secret_key": {
                          "type": "string",
                          "description": "Secret Key（只显示一次，请妥善保存）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "id": 1,
                    "access_key": "string",
                    "secret_key": "string"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "description": {
                    "type": "string",
                    "description": "备注说明"
                  },
                  "permission": {
                    "type": "string",
                    "enum": [
                      "full",
                      "readonly",
                      "readwrite"
                    ],
                    "description": "权限：full 全权限 / readonly 只读 / readwrite 读写"
                  },
                  "buckets": {
                    "type": [
                      "array",
                      "null"
                    ],
                    "items": {
                      "type": "string"
                    },
                    "description": "可访问桶名数组（null=全部；仅 readonly/readwrite 有意义）"
                  }
                }
              },
              "example": {
                "description": "给备份程序用",
                "permission": "readonly",
                "buckets": [
                  "my-bucket"
                ]
              }
            }
          }
        },
        "tags": [
          "Access Key"
        ],
        "description": "secret 只显示一次。permission: full|readonly|readwrite；buckets 为 null=全部（仅 readonly/readwrite 有意义，full 忽略；桶须存在且归属创建者，admin 可指定任意桶）"
      }
    },
    "/api/access-keys/{id}": {
      "delete": {
        "summary": "删除 Access Key",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "key 不存在或不属于你",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "key 不存在或不属于你",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "integer",
              "description": "唯一编号"
            },
            "description": "唯一编号"
          }
        ],
        "tags": [
          "Access Key"
        ],
        "description": "自己的或 admin"
      }
    },
    "/api/users": {
      "get": {
        "summary": "用户列表",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "array",
                      "description": "用户列表",
                      "items": {
                        "type": "object",
                        "description": "用户条目",
                        "properties": {
                          "id": {
                            "type": "integer",
                            "description": "唯一编号"
                          },
                          "username": {
                            "type": "string",
                            "description": "用户名"
                          },
                          "role": {
                            "type": "string",
                            "description": "角色：admin 管理员 / user 普通用户"
                          },
                          "disabled": {
                            "type": "boolean",
                            "description": "是否停用（true 停用，停用后不能登录且现有 session 失效）"
                          },
                          "bucket_count": {
                            "type": "integer",
                            "description": "拥有的桶数量"
                          },
                          "created_at": {
                            "type": "string",
                            "description": "创建时间（ISO 8601）"
                          }
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": [
                    {
                      "id": null,
                      "username": "admin",
                      "role": "user",
                      "disabled": false,
                      "bucket_count": null,
                      "created_at": null
                    }
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "403": {
            "description": "需要 admin",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 403,
                  "message": "需要 admin",
                  "data": null
                }
              }
            }
          }
        },
        "tags": [
          "用户"
        ],
        "description": "仅 admin"
      },
      "post": {
        "summary": "创建用户",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "创建结果",
                      "properties": {
                        "id": {
                          "type": "integer",
                          "description": "唯一编号"
                        },
                        "username": {
                          "type": "string",
                          "description": "用户名"
                        },
                        "role": {
                          "type": "string",
                          "description": "角色：admin 管理员 / user 普通用户"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "id": 1,
                    "username": "admin",
                    "role": "user"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "403": {
            "description": "需要 admin",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 403,
                  "message": "需要 admin",
                  "data": null
                }
              }
            }
          },
          "409": {
            "description": "用户名已存在",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 409,
                  "message": "用户名已存在",
                  "data": null
                }
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "username": {
                    "type": "string",
                    "description": "用户名"
                  },
                  "password": {
                    "type": "string",
                    "description": "密码"
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "admin",
                      "user"
                    ],
                    "description": "角色：admin 管理员 / user 普通用户"
                  }
                },
                "required": [
                  "username",
                  "password"
                ]
              },
              "example": {
                "username": "admin",
                "password": "your-password",
                "role": "user"
              }
            }
          }
        },
        "tags": [
          "用户"
        ],
        "description": "仅 admin"
      }
    },
    "/api/users/{id}": {
      "patch": {
        "summary": "修改用户",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "403": {
            "description": "需要 admin",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 403,
                  "message": "需要 admin",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "用户不存在",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "用户不存在",
                  "data": null
                }
              }
            }
          },
          "409": {
            "description": "最后一个 admin",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 409,
                  "message": "最后一个 admin",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "integer",
              "description": "唯一编号"
            },
            "description": "唯一编号"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "role": {
                    "type": "string",
                    "enum": [
                      "admin",
                      "user"
                    ],
                    "description": "角色：admin 管理员 / user 普通用户"
                  },
                  "disabled": {
                    "type": "boolean",
                    "description": "是否停用（true 停用，停用后不能登录且现有 session 失效）"
                  }
                }
              },
              "example": {
                "role": "user",
                "disabled": false
              }
            }
          }
        },
        "tags": [
          "用户"
        ],
        "description": "仅 admin；不能停用自己、不能降级/停用最后一个 admin；停用后 session 立即失效"
      },
      "delete": {
        "summary": "删除用户",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象（无业务字段）",
                      "properties": {}
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {}
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "403": {
            "description": "需要 admin",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 403,
                  "message": "需要 admin",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "用户不存在",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "用户不存在",
                  "data": null
                }
              }
            }
          },
          "409": {
            "description": "拥有桶或最后一个 admin",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 409,
                  "message": "拥有桶或最后一个 admin",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "integer",
              "description": "唯一编号"
            },
            "description": "唯一编号"
          }
        ],
        "tags": [
          "用户"
        ],
        "description": "仅 admin；不能删自己/最后一个 admin；拥有桶时 409"
      }
    },
    "/api/users/{id}/reset-password": {
      "post": {
        "summary": "重置用户密码",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "重置结果",
                      "properties": {
                        "password": {
                          "type": "string",
                          "description": "新密码（只返回一次）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "password": "your-password"
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "403": {
            "description": "需要 admin",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 403,
                  "message": "需要 admin",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "用户不存在",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "用户不存在",
                  "data": null
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "integer",
              "description": "唯一编号"
            },
            "description": "唯一编号"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "new_password": {
                    "type": "string",
                    "description": "新密码（至少 6 位；重置时不传则自动生成）"
                  }
                }
              },
              "example": {
                "new_password": "new-password-123"
              }
            }
          }
        },
        "tags": [
          "用户"
        ],
        "description": "仅 admin；不传 new_password 则生成，password 只返回一次"
      }
    },
    "/api/admin/settings": {
      "get": {
        "summary": "系统设置",
        "tags": [
          "系统"
        ],
        "security": [
          {
            "bearerAuth": []
          }
        ],
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "storage_prefix": {
                          "type": "string",
                          "description": "存储前缀绝对路径，新对象写入 <前缀>/<桶名>/"
                        },
                        "multipart_part_size_mb": {
                          "type": "integer",
                          "description": "分片大小（MB），大于该大小的文件走分片上传"
                        },
                        "virtual_host_domain": {
                          "type": "string",
                          "description": "virtual-host 域名，如 s3.example.com，空=禁用"
                        }
                      },
                      "required": [
                        "storage_prefix",
                        "multipart_part_size_mb"
                      ]
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          }
        }
      },
      "put": {
        "summary": "修改系统设置",
        "description": "仅 admin；修改只影响新上传对象，已有对象按原路径读取。另支持字段：recycle_retention_days 回收站保留天数（0=不清理）、integrity_interval_hours 定时巡检间隔、external_backup_endpoint/bucket/access_key/secret（加密存、不回显，只报 external_backup_has_secret）/prefix/region/interval_hours 外部增量备份；字段缺省=不变，空字符串清字符串字段",
        "tags": [
          "系统"
        ],
        "security": [
          {
            "bearerAuth": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "storage_prefix": {
                    "type": "string",
                    "description": "存储前缀绝对路径，如 /data/obj；每段 [A-Za-z0-9._-]，不能含 .."
                  },
                  "multipart_part_size_mb": {
                    "type": "integer",
                    "description": "分片大小（MB），1–1024，默认 8"
                  },
                  "virtual_host_domain": {
                    "type": "string",
                    "description": "virtual-host 域名，空字符串禁用"
                  }
                }
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "storage_prefix": {
                          "type": "string",
                          "description": "存储前缀绝对路径，新对象写入 <前缀>/<桶名>/"
                        },
                        "multipart_part_size_mb": {
                          "type": "integer",
                          "description": "分片大小（MB），大于该大小的文件走分片上传"
                        },
                        "virtual_host_domain": {
                          "type": "string",
                          "description": "virtual-host 域名，如 s3.example.com，空=禁用"
                        }
                      },
                      "required": [
                        "storage_prefix",
                        "multipart_part_size_mb"
                      ]
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          },
          "400": {
            "description": "前缀路径非法"
          },
          "403": {
            "description": "非 admin"
          }
        }
      }
    },
    "/api/buckets/{name}/preview": {
      "get": {
        "summary": "预览对象（inline）",
        "tags": [
          "对象"
        ],
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          },
          {
            "name": "key",
            "in": "query",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "对象 key"
          }
        ],
        "responses": {
          "200": {
            "description": "文件流（Content-Disposition: inline，支持 Range；图片/PDF/文本/音视频可直接预览）",
            "content": {
              "application/octet-stream": {
                "schema": {
                  "type": "string",
                  "format": "binary",
                  "description": "文件二进制内容"
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/buckets/{name}/batch-delete": {
      "post": {
        "summary": "批量删除对象",
        "tags": [
          "对象"
        ],
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "keys": {
                    "type": "array",
                    "items": {
                      "type": "string",
                      "description": "对象 key"
                    },
                    "description": "1–1000 个 key"
                  }
                },
                "required": [
                  "keys"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "deleted": {
                          "type": "array",
                          "items": {
                            "type": "string",
                            "description": "已删除的 key"
                          },
                          "description": "删除成功的 key"
                        },
                        "errors": {
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "key": {
                                "type": "string",
                                "description": "key"
                              },
                              "error": {
                                "type": "string",
                                "description": "失败原因，如对象锁定"
                              }
                            }
                          },
                          "description": "失败明细"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "deleted": [
                      "a.txt"
                    ],
                    "errors": []
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/buckets/{name}/batch-download": {
      "post": {
        "summary": "批量下载打包 zip",
        "tags": [
          "对象"
        ],
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "keys": {
                    "type": "array",
                    "items": {
                      "type": "string",
                      "description": "对象 key"
                    },
                    "description": "1–1000 个 key"
                  }
                },
                "required": [
                  "keys"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "zip 文件流（store 方式流式打包，条目名为对象 key）",
            "content": {
              "application/octet-stream": {
                "schema": {
                  "type": "string",
                  "format": "binary",
                  "description": "文件二进制内容"
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/buckets/{name}/backup": {
      "get": {
        "summary": "整桶备份 zip 下载",
        "tags": [
          "桶"
        ],
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          }
        ],
        "responses": {
          "200": {
            "description": "zip 文件流（桶内全部当前对象）",
            "content": {
              "application/octet-stream": {
                "schema": {
                  "type": "string",
                  "format": "binary",
                  "description": "文件二进制内容"
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/buckets/{name}/presign": {
      "post": {
        "summary": "生成预签名下载链接",
        "tags": [
          "对象"
        ],
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "key": {
                    "type": "string",
                    "description": "对象 key"
                  },
                  "expires_secs": {
                    "type": "integer",
                    "description": "有效秒数，默认 3600，范围 60–604800"
                  }
                },
                "required": [
                  "key"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "url": {
                          "type": "string",
                          "description": "相对路径，拼上站点 origin 即完整链接；有效期内免登录 GET"
                        },
                        "expires_at": {
                          "type": "integer",
                          "description": "过期 Unix 秒"
                        },
                        "expires_secs": {
                          "type": "integer",
                          "description": "实际有效秒数（60–604800）"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "url": "/presigned/my-bucket/a.txt?exp=1760000000&sig=…",
                    "expires_at": 1760000000,
                    "expires_secs": 3600
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/buckets/{name}/tags": {
      "get": {
        "summary": "读取对象标签",
        "tags": [
          "对象"
        ],
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          },
          {
            "name": "key",
            "in": "query",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "对象 key"
          },
          {
            "name": "version_id",
            "in": "query",
            "required": false,
            "schema": {
              "type": "string"
            },
            "description": "版本 ID，可空"
          }
        ],
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "key": {
                          "type": "string",
                          "description": "对象 key"
                        },
                        "tags": {
                          "description": "对象标签键值对",
                          "type": "object",
                          "properties": {},
                          "required": "标签键值对，最多 10 个"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "key": "a.txt",
                    "tags": {
                      "env": "prod"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      },
      "put": {
        "summary": "设置对象标签",
        "tags": [
          "对象"
        ],
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "key": {
                    "type": "string",
                    "description": "对象 key"
                  },
                  "tags": {
                    "description": "对象标签键值对",
                    "type": "object",
                    "properties": {},
                    "required": "标签键值对，最多 10 个，键 ≤128 字符、值 ≤256 字符"
                  }
                },
                "required": [
                  "key",
                  "tags"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "key": {
                          "type": "string",
                          "description": "对象 key"
                        },
                        "tags": {
                          "description": "对象标签键值对",
                          "type": "object",
                          "properties": {},
                          "required": "标签键值对，最多 10 个"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "key": "a.txt",
                    "tags": {
                      "env": "prod"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      },
      "delete": {
        "summary": "删除对象标签",
        "tags": [
          "对象"
        ],
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          },
          {
            "name": "key",
            "in": "query",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "对象 key"
          }
        ],
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/buckets/{name}/config": {
      "get": {
        "summary": "读取桶高级配置",
        "tags": [
          "桶"
        ],
        "description": "配额/CORS/静态网站/对象锁/加密/复制/Webhook 与当前用量。",
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          }
        ],
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "quota_bytes": {
                          "type": "integer",
                          "description": "容量配额字节，null=不限"
                        },
                        "quota_objects": {
                          "type": "integer",
                          "description": "对象数配额，null=不限"
                        },
                        "used_bytes": {
                          "type": "integer",
                          "description": "当前用量字节"
                        },
                        "used_objects": {
                          "type": "integer",
                          "description": "当前对象数"
                        },
                        "cors": {
                          "description": "CORS 规则数组（可为 null）",
                          "type": "object",
                          "properties": {},
                          "required": "CORS 规则数组或 null"
                        },
                        "website": {
                          "description": "静态网站配置（enabled/index/error）",
                          "type": "object",
                          "properties": {},
                          "required": "静态网站配置或 null"
                        },
                        "object_lock_days": {
                          "type": "integer",
                          "description": "默认保留天数，null=未启用"
                        },
                        "encryption": {
                          "type": "boolean",
                          "description": "桶加密 SSE 是否开启"
                        },
                        "replication": {
                          "description": "跨桶复制配置（enabled/target_bucket/prefix/delete_sync）",
                          "type": "object",
                          "properties": {},
                          "required": "复制规则或 null"
                        },
                        "notification": {
                          "description": "Webhook 通知配置（url/events/prefix/suffix）",
                          "type": "object",
                          "properties": {},
                          "required": "Webhook 配置或 null"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      },
      "put": {
        "summary": "更新桶高级配置",
        "tags": [
          "桶"
        ],
        "description": "部分更新：字段缺省=不变，null=清空。quota_bytes/quota_objects 配额；cors 规则数组；website {enabled,index,error}；object_lock_days 默认保留天数；encryption 桶加密开关（仅影响新写入）；replication {enabled,target_bucket,prefix,delete_sync}；notification {url,events:[put,delete],prefix,suffix}（失败入重试队列）。",
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "quota_bytes": {
                    "type": "integer",
                    "description": "容量配额字节，null 清空"
                  },
                  "quota_objects": {
                    "type": "integer",
                    "description": "对象数配额，null 清空"
                  },
                  "cors": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {}
                    },
                    "description": "CORS 规则数组，null 清空"
                  },
                  "website": {
                    "description": "静态网站配置（enabled/index/error）",
                    "type": "object",
                    "properties": {},
                    "required": "静态网站配置，null 清空"
                  },
                  "object_lock_days": {
                    "type": "integer",
                    "description": "默认保留天数，null/0 清空"
                  },
                  "encryption": {
                    "type": "boolean",
                    "description": "桶加密开关"
                  },
                  "replication": {
                    "description": "跨桶复制配置（enabled/target_bucket/prefix/delete_sync）",
                    "type": "object",
                    "properties": {},
                    "required": "复制规则，null 清空"
                  },
                  "notification": {
                    "description": "Webhook 通知配置（url/events/prefix/suffix）",
                    "type": "object",
                    "properties": {},
                    "required": "Webhook 配置，null 清空"
                  }
                }
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "quota_bytes": {
                          "type": "integer",
                          "description": "容量配额字节，null=不限"
                        },
                        "quota_objects": {
                          "type": "integer",
                          "description": "对象数配额，null=不限"
                        },
                        "used_bytes": {
                          "type": "integer",
                          "description": "当前用量字节"
                        },
                        "used_objects": {
                          "type": "integer",
                          "description": "当前对象数"
                        },
                        "cors": {
                          "description": "CORS 规则数组（可为 null）",
                          "type": "object",
                          "properties": {},
                          "required": "CORS 规则数组或 null"
                        },
                        "website": {
                          "description": "静态网站配置（enabled/index/error）",
                          "type": "object",
                          "properties": {},
                          "required": "静态网站配置或 null"
                        },
                        "object_lock_days": {
                          "type": "integer",
                          "description": "默认保留天数，null=未启用"
                        },
                        "encryption": {
                          "type": "boolean",
                          "description": "桶加密 SSE 是否开启"
                        },
                        "replication": {
                          "description": "跨桶复制配置（enabled/target_bucket/prefix/delete_sync）",
                          "type": "object",
                          "properties": {},
                          "required": "复制规则或 null"
                        },
                        "notification": {
                          "description": "Webhook 通知配置（url/events/prefix/suffix）",
                          "type": "object",
                          "properties": {},
                          "required": "Webhook 配置或 null"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/buckets/{name}/object-lock": {
      "put": {
        "summary": "设置对象保留/法律保全",
        "tags": [
          "对象"
        ],
        "description": "retain_until 可为 RFC3339 或 null；锁定期间保留期只能延长。legal_hold 为布尔。",
        "parameters": [
          {
            "name": "name",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "桶名"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "key": {
                    "type": "string",
                    "description": "对象 key"
                  },
                  "retain_until": {
                    "type": "string",
                    "description": "保留到期时间 RFC3339，null 清空"
                  },
                  "legal_hold": {
                    "type": "boolean",
                    "description": "法律保全开关"
                  }
                },
                "required": [
                  "key"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "object",
                      "description": "空对象"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/admin/audit": {
      "get": {
        "summary": "审计日志（管理员）",
        "tags": [
          "系统"
        ],
        "parameters": [
          {
            "name": "limit",
            "in": "query",
            "required": false,
            "schema": {
              "type": "integer"
            },
            "description": "每页条数，默认 50，最大 200"
          },
          {
            "name": "offset",
            "in": "query",
            "required": false,
            "schema": {
              "type": "integer"
            },
            "description": "偏移，默认 0"
          },
          {
            "name": "action",
            "in": "query",
            "required": false,
            "schema": {
              "type": "string"
            },
            "description": "按动作过滤，如 login/object_put"
          }
        ],
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "total": {
                          "type": "integer",
                          "description": "总条数"
                        },
                        "limit": {
                          "type": "integer",
                          "description": "每页条数"
                        },
                        "offset": {
                          "type": "integer",
                          "description": "偏移"
                        },
                        "items": {
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "type": "integer",
                                "description": "ID"
                              },
                              "actor": {
                                "type": "string",
                                "description": "操作者"
                              },
                              "action": {
                                "type": "string",
                                "description": "动作"
                              },
                              "target": {
                                "type": "string",
                                "description": "目标"
                              },
                              "ip": {
                                "type": "string",
                                "description": "来源 IP"
                              },
                              "detail": {
                                "type": "string",
                                "description": "详情"
                              },
                              "created_at": {
                                "type": "string",
                                "description": "时间"
                              }
                            }
                          },
                          "description": "日志条目，最新在前"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/admin/export": {
      "get": {
        "summary": "导出配置 JSON（管理员）",
        "tags": [
          "系统"
        ],
        "responses": {
          "200": {
            "description": "JSON 文件（桶/策略/生命周期/用户/密钥清单，不含密码哈希与 secret）",
            "content": {
              "application/octet-stream": {
                "schema": {
                  "type": "string",
                  "format": "binary",
                  "description": "文件二进制内容"
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/stats/history": {
      "get": {
        "summary": "用量趋势快照",
        "tags": [
          "统计"
        ],
        "parameters": [
          {
            "name": "days",
            "in": "query",
            "required": false,
            "schema": {
              "type": "integer"
            },
            "description": "回溯天数，默认 30，最大 365"
          }
        ],
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "total_bytes": {
                            "type": "integer",
                            "description": "总字节"
                          },
                          "objects": {
                            "type": "integer",
                            "description": "对象数"
                          },
                          "buckets": {
                            "type": "integer",
                            "description": "桶数"
                          },
                          "created_at": {
                            "type": "string",
                            "description": "快照时间"
                          }
                        }
                      },
                      "description": "每小时一条快照，时间升序"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/auth/totp": {
      "get": {
        "summary": "查询两步验证状态",
        "tags": [
          "认证"
        ],
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "enabled": {
                          "type": "boolean",
                          "description": "是否已启用 TOTP"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "enabled": false
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/auth/totp/setup": {
      "post": {
        "summary": "生成 TOTP 密钥",
        "tags": [
          "认证"
        ],
        "description": "生成待绑定密钥（尚未启用），再用验证码调用 enable 确认。",
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "secret": {
                          "type": "string",
                          "description": "Base32 密钥，手动录入验证器"
                        },
                        "otpauth_url": {
                          "type": "string",
                          "description": "otpauth:// 链接，可生成二维码"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/auth/totp/enable": {
      "post": {
        "summary": "启用两步验证",
        "tags": [
          "认证"
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "code": {
                    "type": "string",
                    "description": "验证器 6 位验证码"
                  }
                },
                "required": [
                  "code"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "enabled": {
                          "type": "boolean",
                          "description": "已启用"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "enabled": true
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/auth/totp/disable": {
      "post": {
        "summary": "停用两步验证",
        "tags": [
          "认证"
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "password": {
                    "type": "string",
                    "description": "登录密码"
                  },
                  "code": {
                    "type": "string",
                    "description": "当前 TOTP 验证码（已启用时必填）"
                  }
                },
                "required": [
                  "password"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "成功",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "description": "统一信封中的 data 字段，具体字段随接口而定",
                      "type": "object",
                      "properties": {
                        "enabled": {
                          "type": "boolean",
                          "description": "已停用"
                        }
                      }
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 0,
                  "message": "ok",
                  "data": {
                    "enabled": false
                  }
                }
              }
            }
          },
          "400": {
            "description": "参数错误",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 400,
                  "message": "参数错误",
                  "data": null
                }
              }
            }
          },
          "401": {
            "description": "未登录或 session 失效",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 401,
                  "message": "未登录或 session 失效",
                  "data": null
                }
              }
            }
          },
          "404": {
            "description": "桶/对象不存在或无权访问（越权与不存在同为 404）",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "统一返回信封",
                  "properties": {
                    "code": {
                      "type": "integer",
                      "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
                    },
                    "message": {
                      "type": "string",
                      "description": "提示信息，成功为 ok，失败为错误说明"
                    },
                    "data": {
                      "type": "null",
                      "description": "失败时固定为 null"
                    }
                  },
                  "required": [
                    "code",
                    "message",
                    "data"
                  ]
                },
                "example": {
                  "code": 404,
                  "message": "桶/对象不存在或无权访问（越权与不存在同为 404）",
                  "data": null
                }
              }
            }
          }
        }
      }
    },
    "/api/search": {
          "get": {
                "summary": "高级搜索对象（bucket 可选，普通用户只搜自己桶，排除删除标记；返回 items/total/limit/offset，items 含 bucket/key/size/etag/content_type/last_modified/tags/storage_class）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "bucket",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "限定桶"
                      },
                      {
                            "name": "q",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "key 模糊匹配"
                      },
                      {
                            "name": "tag_key",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "标签键"
                      },
                      {
                            "name": "tag_value",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "标签值"
                      },
                      {
                            "name": "min_size",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "integer"
                            },
                            "description": "最小字节"
                      },
                      {
                            "name": "max_size",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "integer"
                            },
                            "description": "最大字节"
                      },
                      {
                            "name": "from",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "起始时间 RFC3339 或 YYYY-MM-DD"
                      },
                      {
                            "name": "to",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "结束时间"
                      },
                      {
                            "name": "ext",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "扩展名，如 pdf"
                      },
                      {
                            "name": "limit",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "integer"
                            },
                            "description": "每页条数 1-200"
                      },
                      {
                            "name": "offset",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "integer"
                            },
                            "description": "偏移"
                      }
                ]
          }
    },
    "/api/recycle": {
          "get": {
                "summary": "回收站列表（删除标记当前指针；items 含 bucket/key/version_id/deleted_at/size）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "bucket",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "限定桶"
                      },
                      {
                            "name": "limit",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "integer"
                            },
                            "description": "每页条数"
                      },
                      {
                            "name": "offset",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "integer"
                            },
                            "description": "偏移"
                      }
                ]
          }
    },
    "/api/recycle/restore": {
          "post": {
                "summary": "从回收站恢复对象（移除删除标记，上一版本重新可见）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{bucket,key}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/recycle/purge": {
          "post": {
                "summary": "彻底删除回收站对象全部版本与 blob（对象锁定时 403）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{bucket,key}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/presigned-links": {
          "get": {
                "summary": "分享链接列表（普通用户只看自己创建的，admin 全部；items 含 id/bucket/key/expires_at/created_by/revoked/created_at/url）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "limit",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "integer"
                            },
                            "description": "每页条数"
                      },
                      {
                            "name": "offset",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "integer"
                            },
                            "description": "偏移"
                      }
                ]
          }
    },
    "/api/presigned-links/{id}": {
          "delete": {
                "summary": "吊销分享链接",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "id",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "链接 id"
                      }
                ]
          }
    },
    "/api/buckets/{name}/folder/download": {
          "post": {
                "summary": "下载整个文件夹为 ZIP 流（支持 ZIP64，条目名为相对路径，跳过归档未解冻对象）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      }
                ],
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{prefix}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/buckets/{name}/folder/move": {
          "post": {
                "summary": "递归移动文件夹（目标存在且 overwrite=false 时跳过；返回 done/skipped/errors）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      }
                ],
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{from,to,overwrite}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/buckets/{name}/folder/copy": {
          "post": {
                "summary": "递归复制文件夹（保留标签/存储级别/ACL；返回 done/skipped/errors）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      }
                ],
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{from,to,overwrite}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/buckets/{name}/multipart": {
          "get": {
                "summary": "列出未完成的分片上传（upload_id/key/created_at，供断点续传）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      }
                ]
          }
    },
    "/api/admin/migrate": {
          "get": {
                "summary": "最近 20 个整桶迁移任务（items）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                }
          },
          "post": {
                "summary": "创建整桶迁移任务（异步复制 live 对象，include_versions 时保留 version_id/tags/storage_class/acl；目标桶不存在则创建归属请求者；返回 job_id）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{source,target,include_versions}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/admin/migrate/{id}": {
          "get": {
                "summary": "迁移任务详情（status/total/done/errors/created_by/created_at/finished_at）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "id",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "任务 id"
                      }
                ]
          }
    },
    "/api/users/{id}/policy": {
          "put": {
                "summary": "设置/清除用户 IAM 策略（仅 admin；policy 为策略文档或 null；非 admin 用户按 Action/Resource 评估，显式 Deny 优先、无 Allow 隐式拒绝）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "id",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "用户 id"
                      }
                ],
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{policy: object|null}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/buckets/{name}/storage-class": {
          "put": {
                "summary": "设置对象存储级别 STANDARD/GLACIER（GLACIER 未解冻时下载/预览/预签名/S3 GET 返回 403 InvalidObjectState）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      }
                ],
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{key,storage_class}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/buckets/{name}/restore": {
          "post": {
                "summary": "解冻归档对象（restore_until=now+days）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      }
                ],
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{key,days}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/buckets/{name}/acl": {
          "get": {
                "summary": "查询对象 ACL（private/public-read/public-read-write）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      },
                      {
                            "name": "key",
                            "in": "query",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "对象 key"
                      }
                ]
          },
          "put": {
                "summary": "设置对象 ACL（key 可放 query 或 body）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      },
                      {
                            "name": "key",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "对象 key"
                      }
                ],
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{key,acl}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/buckets/{name}/inventory/run": {
          "post": {
                "summary": "立即生成 Inventory CSV 写入目标桶 {prefix}inventory-{date}.csv（配置见桶 config 的 inventory）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      }
                ]
          }
    },
    "/api/buckets/{name}/select": {
          "post": {
                "summary": "S3 Select 基础查询 CSV/JSON：SELECT col|* FROM s3object [WHERE col op literal [AND ...]] [LIMIT n]，op 支持 = != > < >= <= LIKE，上限 1000 行，返回 columns/rows/row_count/truncated",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "name",
                            "in": "path",
                            "required": true,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "桶名"
                      }
                ],
                "requestBody": {
                      "required": true,
                      "content": {
                            "application/json": {
                                  "schema": {
                                        "type": "object",
                                        "description": "{key,sql}"
                                  }
                            }
                      }
                }
          }
    },
    "/api/stats/lens": {
          "get": {
                "summary": "Storage Lens 用量拆分（total_bytes/total_objects/by_bucket/by_prefix 一级前缀 Top20/by_ext；普通用户只统计自己桶）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "bucket",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "限定桶"
                      }
                ]
          }
    },
    "/api/admin/backup/run": {
          "post": {
                "summary": "立即备份（配置 JSON + 各桶对象清单 CSV 打包 zip 存入 backup_target_bucket 的 backups/backup-{ts}.zip，按 backup_keep 清理；仅 admin）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                }
          }
    },
    "/api/admin/alerts/check": {
          "post": {
                "summary": "立即检查磁盘与桶配额告警（超阈值发 webhook，同类型 6 小时不重复；返回 disk_pct/alerts；仅 admin）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                }
          }
    },
    "/api/admin/audit/export.csv": {
          "get": {
                "summary": "导出审计日志 CSV（最多 10000 行，附件下载；仅 admin）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                }
          }
    },
    "/api/auth/oidc/config": {
          "get": {
                "summary": "OIDC 是否启用（公开接口，返回 enabled）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                }
          }
    },
    "/api/auth/oidc/login": {
          "get": {
                "summary": "OIDC 登录跳转（302 到 IdP 授权端点，state 服务端保存）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                }
          }
    },
    "/api/auth/oidc/callback": {
          "get": {
                "summary": "OIDC 回调（换 token + userinfo 取 sub/email，首次自动建普通用户，302 到 /#oidc_token= 或 /#oidc_error=）",
                "responses": {
                      "200": {
                            "description": "成功，data 结构见 summary/接口契约"
                      },
                      "400": {
                            "description": "参数错误"
                      },
                      "401": {
                            "description": "未登录或 session 失效"
                      },
                      "403": {
                            "description": "无权限（IAM 策略/对象锁/归档未解冻等）"
                      },
                      "404": {
                            "description": "不存在或无权访问"
                      }
                },
                "parameters": [
                      {
                            "name": "code",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "授权码"
                      },
                      {
                            "name": "state",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "state"
                      },
                      {
                            "name": "error",
                            "in": "query",
                            "required": false,
                            "schema": {
                                  "type": "string"
                            },
                            "description": "IdP 错误"
                      }
                ]
          }
    },
      "/api/buckets/{name}/thumbnail": {
        "get": {
          "summary": "图片缩略图",
          "description": "按宽度等比缩小（不放大），PNG 源输出 PNG、其余输出 JPEG；按 etag+宽度缓存到 data_dir/thumbs。源图上限 64MB。直接返回图片字节（不套信封）。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "桶名"
            },
            {
              "name": "key",
              "in": "query",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "对象 key"
            },
            {
              "name": "w",
              "in": "query",
              "required": false,
              "schema": {
                "type": "integer"
              },
              "description": "目标宽度 px，默认 320，范围 16-2048"
            }
          ],
          "responses": {
            "200": {
              "description": "图片字节"
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            },
            "413": {
              "description": "源图超过 64MB"
            }
          },
          "tags": [
            "对象"
          ]
        }
      },
      "/api/buckets/{name}/image-transform": {
        "post": {
          "summary": "图片变换（裁剪/压缩/缩放）",
          "description": "op=crop 需 x/y/width/height；resize 需 width 和/或 height（只给一个等比）；compress 可选 width 下采样+quality 重编码。output_key 缺省为原名加 _transformed 后缀，overwrite=true 时覆盖原对象；目标已存在且未 overwrite 返回 409。保持源格式（GIF 等转 PNG），经 finalize 写入（版本/加密/复制钩子照常）。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "桶名"
            }
          ],
          "requestBody": {
            "required": true,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "key": {
                      "type": "string",
                      "description": "源对象 key"
                    },
                    "op": {
                      "type": "string",
                      "description": "crop|compress|resize"
                    },
                    "x": {
                      "type": "integer",
                      "description": "裁剪左上角 x"
                    },
                    "y": {
                      "type": "integer",
                      "description": "裁剪左上角 y"
                    },
                    "width": {
                      "type": "integer",
                      "description": "目标/裁剪宽度"
                    },
                    "height": {
                      "type": "integer",
                      "description": "目标/裁剪高度"
                    },
                    "quality": {
                      "type": "integer",
                      "description": "JPEG 质量 1-100，compress 默认 70、其余默认 85"
                    },
                    "output_key": {
                      "type": "string",
                      "description": "输出 key，缺省自动生成"
                    },
                    "overwrite": {
                      "type": "boolean",
                      "description": "是否覆盖已有输出对象"
                    }
                  },
                  "required": [
                    "key",
                    "op"
                  ]
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "key": {
                            "description": "输出 key"
                          },
                          "etag": {
                            "description": "新对象 ETag"
                          },
                          "size": {
                            "description": "字节数"
                          },
                          "width": {
                            "description": "输出宽"
                          },
                          "height": {
                            "description": "输出高"
                          },
                          "content_type": {
                            "description": "输出类型"
                          },
                          "version_id": {
                            "description": "版本 ID"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            },
            "409": {
              "description": "输出已存在"
            },
            "413": {
              "description": "源图超过 64MB"
            }
          },
          "tags": [
            "对象"
          ]
        }
      },
      "/api/buckets/{name}/exif": {
        "get": {
          "summary": "图片 EXIF 与元信息",
          "description": "返回格式/尺寸/大小与 EXIF 字段表（kamadak-exif 解析）；无 EXIF 或解析失败时 exif 为空对象，尺寸格式照常返回。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "桶名"
            },
            {
              "name": "key",
              "in": "query",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "对象 key"
            }
          ],
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "key": {
                            "description": "对象 key"
                          },
                          "format": {
                            "description": "图片格式"
                          },
                          "width": {
                            "description": "宽"
                          },
                          "height": {
                            "description": "高"
                          },
                          "size": {
                            "description": "字节数"
                          },
                          "content_type": {
                            "description": "类型"
                          },
                          "exif": {
                            "description": "EXIF 字段名到值的映射"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "对象"
          ]
        }
      },
      "/api/buckets/{name}/content": {
        "get": {
          "summary": "在线编辑：读取文本内容",
          "description": "上限 2MB，超限 413；非 UTF-8 返回 415。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "桶名"
            },
            {
              "name": "key",
              "in": "query",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "对象 key"
            }
          ],
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "content": {
                            "description": "文本内容"
                          },
                          "size": {
                            "description": "字节数"
                          },
                          "etag": {
                            "description": "ETag"
                          },
                          "content_type": {
                            "description": "类型"
                          },
                          "version_id": {
                            "description": "版本 ID"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            },
            "413": {
              "description": "超过 2MB"
            },
            "415": {
              "description": "非 UTF-8 文本"
            }
          },
          "tags": [
            "对象"
          ]
        },
        "put": {
          "summary": "在线编辑：保存文本内容",
          "description": "上限 2MB；经 finalize 保存产生新版本，保留原 content_type/metadata/tags/存储级别/ACL；对象不存在时新建 text/plain。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "桶名"
            },
            {
              "name": "key",
              "in": "query",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "对象 key"
            }
          ],
          "requestBody": {
            "required": true,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "content": {
                      "type": "string",
                      "description": "完整文本内容"
                    }
                  },
                  "required": [
                    "content"
                  ]
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "key": {
                            "description": "对象 key"
                          },
                          "size": {
                            "description": "字节数"
                          },
                          "etag": {
                            "description": "新 ETag"
                          },
                          "version_id": {
                            "description": "新版本 ID"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            },
            "413": {
              "description": "超过 2MB"
            }
          },
          "tags": [
            "对象"
          ]
        }
      },
      "/api/admin/recycle/cleanup": {
        "post": {
          "summary": "手动清理过期回收站（仅 admin）",
          "description": "按系统设置 recycle_retention_days（0=不清理）彻底删除过期删除标记及其全部版本与 blob；对象锁保护的跳过。后台每小时自动执行。",
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "cleaned": {
                            "description": "清理数量"
                          },
                          "retention_days": {
                            "description": "当前保留天数"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/integrity": {
        "get": {
          "summary": "最近一次巡检报告（仅 admin）",
          "description": "report 为最近报告（未跑过为 null），含 interval_hours 与 last_run_at。",
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "report": {
                            "description": "巡检报告"
                          },
                          "interval_hours": {
                            "description": "定时巡检间隔小时（0=关）"
                          },
                          "last_run_at": {
                            "description": "上次运行 unix 时间"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/integrity/run": {
        "post": {
          "summary": "立即巡检（仅 admin，同步执行）",
          "description": "校验 objects+object_versions 的 blob 存在/大小/ETag（加密对象解密后重算 ETag，分片 ETag 跳过）；孤儿为 storage_prefix 下无 DB 引用且超过 1 小时的文件，clean_orphans=true 才删除。报告同时存为最近报告；定时由 integrity_interval_hours 控制（只报告不删孤儿）。",
          "requestBody": {
            "required": true,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "clean_orphans": {
                      "type": "boolean",
                      "description": "是否删除孤儿文件，默认 false"
                    }
                  }
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "checked": {
                            "description": "检查的 blob 数"
                          },
                          "missing": {
                            "description": "缺失列表"
                          },
                          "missing_count": {
                            "description": "缺失数"
                          },
                          "size_mismatch": {
                            "description": "大小不符列表"
                          },
                          "size_mismatch_count": {
                            "description": "大小不符数"
                          },
                          "etag_mismatch": {
                            "description": "ETag 不符列表"
                          },
                          "etag_mismatch_count": {
                            "description": "ETag 不符数"
                          },
                          "orphans": {
                            "description": "孤儿文件路径（最多 200）"
                          },
                          "orphans_count": {
                            "description": "孤儿总数"
                          },
                          "orphans_cleaned": {
                            "description": "已删除孤儿数"
                          },
                          "duration_ms": {
                            "description": "耗时毫秒"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/backup/external/run": {
        "post": {
          "summary": "外部增量备份立即运行（仅 admin）",
          "description": "按 external_backup_* 设置把全部 live 对象 SigV4 PUT（path-style）到外部 S3，清单表 external_backup_manifest 比对 etag+size 只传变化对象，目标 key 为 {prefix}/{源桶}/{key}；后台按 external_backup_interval_hours 定时。未配置返回 400。",
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "uploaded": {
                            "description": "上传数"
                          },
                          "skipped": {
                            "description": "未变化跳过数"
                          },
                          "errors": {
                            "description": "失败列表"
                          },
                          "total": {
                            "description": "对象总数"
                          },
                          "endpoint": {
                            "description": "目标端点"
                          },
                          "bucket": {
                            "description": "目标桶"
                          },
                          "prefix": {
                            "description": "目标前缀"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/buckets/{name}/restore-zip": {
        "post": {
          "summary": "上传 zip 还原到桶",
          "description": "multipart 字段 file（zip，上限 512MB）与 conflict=skip|overwrite（默认 skip）。自研 central directory 解析，支持 store+deflate，校验 CRC；目录/不安全路径跳过，ZIP64 不支持。逐文件经 finalize 写入。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "桶名"
            }
          ],
          "requestBody": {
            "required": true,
            "content": {
              "multipart/form-data": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "file": {
                      "type": "string",
                      "format": "binary",
                      "description": "zip 文件"
                    },
                    "conflict": {
                      "type": "string",
                      "description": "skip（默认）或 overwrite"
                    }
                  },
                  "required": [
                    "file"
                  ]
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "restored": {
                            "description": "还原数"
                          },
                          "skipped": {
                            "description": "跳过数"
                          },
                          "errors": {
                            "description": "失败列表"
                          },
                          "total": {
                            "description": "条目总数"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            },
            "413": {
              "description": "zip 超过 512MB"
            }
          },
          "tags": [
            "对象"
          ]
        }
      },
      "/api/buckets/{name}/restore-from-object": {
        "post": {
          "summary": "从已有 zip 对象还原到桶",
          "description": "source_bucket/source_key 指向已有 zip 对象，其余同 restore-zip。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "桶名"
            }
          ],
          "requestBody": {
            "required": true,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "source_bucket": {
                      "type": "string",
                      "description": "zip 所在桶"
                    },
                    "source_key": {
                      "type": "string",
                      "description": "zip 对象 key"
                    },
                    "conflict": {
                      "type": "string",
                      "description": "skip（默认）或 overwrite"
                    }
                  },
                  "required": [
                    "source_bucket",
                    "source_key"
                  ]
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "restored": {
                            "description": "还原数"
                          },
                          "skipped": {
                            "description": "跳过数"
                          },
                          "errors": {
                            "description": "失败列表"
                          },
                          "total": {
                            "description": "条目总数"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "对象"
          ]
        }
      },
      "/api/admin/sse/rotate": {
        "post": {
          "summary": "SSE 主密钥轮换（仅 admin）",
          "description": "包络加密模式：生成新的 SSE 主密钥存 sse_key_v{n}、旧密钥保留（历代密钥均保留），新写入立即用新主密钥包裹数据密钥（DEK）；后台只把已有对象的 DEK 用新主密钥重新包裹（更新 object_keys 与 enc_key_version），不重写、不移动对象 blob 文件，很快完成；旧格式（无 object_keys 行）的加密 blob 就地升级为包络格式，同样不动文件。进行中重复调用返回 409。进度查 /api/admin/sse/status。",
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "rotating": {
                            "description": "是否轮换中"
                          },
                          "from_version": {
                            "description": "旧密钥版本"
                          },
                          "to_version": {
                            "description": "新密钥版本"
                          },
                          "total": {
                            "description": "待重加密 blob 数"
                          },
                          "done": {
                            "description": "已完成数"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            },
            "409": {
              "description": "轮换已在进行"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/sse/status": {
        "get": {
          "summary": "SSE 主密钥轮换状态（仅 admin）",
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "rotating": {
                            "description": "是否轮换中"
                          },
                          "done": {
                            "description": "已重新包裹的数据密钥数"
                          },
                          "total": {
                            "description": "总数"
                          },
                          "errors": {
                            "description": "失败数"
                          },
                          "has_key": {
                            "description": "是否存在当前密钥"
                          },
                          "key_version": {
                            "description": "当前密钥版本"
                          },
                          "last_error": {
                            "description": "最近错误"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/sse/export-key": {
        "get": {
          "summary": "导出当前 SSE 主密钥（仅 admin）",
          "description": "返回当前 SSE 主密钥（根密钥）hex 与警告字段；操作记审计与日志。拿到主密钥配合数据库中的包裹 DEK 与存储文件即可解密全部加密对象，仅限离线备份。",
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "key_hex": {
                            "description": "密钥 hex"
                          },
                          "key_version": {
                            "description": "密钥版本"
                          },
                          "warning": {
                            "description": "安全警告"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/batch-jobs": {
        "get": {
          "summary": "批量任务列表",
          "description": "admin 看全部，普通用户只看自己创建的。",
          "parameters": [
            {
              "name": "limit",
              "in": "query",
              "required": false,
              "schema": {
                "type": "integer"
              },
              "description": "条数，默认 50，上限 200"
            }
          ],
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "items": {
                            "description": "任务列表"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "对象"
          ]
        },
        "post": {
          "summary": "创建批量任务（异步）",
          "description": "kind=copy（target_bucket 缺省同桶，目标 key=target_prefix+原 key）|tag（tags 合并到现有标签）|restore（restore_days 开 GLACIER 还原窗口，默认 7 天）。keys 上限 10000，进度查 GET /api/batch-jobs/{id}。",
          "requestBody": {
            "required": true,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "kind": {
                      "type": "string",
                      "description": "copy|tag|restore"
                    },
                    "bucket": {
                      "type": "string",
                      "description": "源桶"
                    },
                    "keys": {
                      "type": "array",
                      "items": {
                        "type": "string"
                      },
                      "description": "对象 key 数组"
                    },
                    "target_bucket": {
                      "type": "string",
                      "description": "copy 目标桶，缺省同桶"
                    },
                    "target_prefix": {
                      "type": "string",
                      "description": "copy 目标前缀"
                    },
                    "tags": {
                      "type": "object",
                      "description": "tag 任务要合并的标签"
                    },
                    "restore_days": {
                      "type": "integer",
                      "description": "restore 还原窗口天数"
                    }
                  },
                  "required": [
                    "kind",
                    "bucket",
                    "keys"
                  ]
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "id": {
                            "description": "任务 ID"
                          },
                          "kind": {
                            "description": "类型"
                          },
                          "status": {
                            "description": "running"
                          },
                          "total": {
                            "description": "总数"
                          },
                          "done": {
                            "description": "已完成"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "对象"
          ]
        }
      },
      "/api/batch-jobs/{id}": {
        "get": {
          "summary": "批量任务详情",
          "parameters": [
            {
              "name": "id",
              "in": "path",
              "required": true,
              "schema": {
                "type": "integer"
              },
              "description": "任务 ID"
            }
          ],
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "id": {
                            "description": "任务 ID"
                          },
                          "kind": {
                            "description": "类型"
                          },
                          "bucket": {
                            "description": "源桶"
                          },
                          "params": {
                            "description": "任务参数"
                          },
                          "status": {
                            "description": "running|completed|completed_with_errors"
                          },
                          "total": {
                            "description": "总数"
                          },
                          "done": {
                            "description": "已完成"
                          },
                          "errors": {
                            "description": "失败列表"
                          },
                          "error_count": {
                            "description": "失败数"
                          },
                          "created_by": {
                            "description": "创建者"
                          },
                          "created_at": {
                            "description": "创建时间"
                          },
                          "finished_at": {
                            "description": "完成时间"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "对象"
          ]
        }
      },
      "/api/buckets/{name}/replication-status": {
        "get": {
          "summary": "对象复制状态",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "桶名"
            },
            {
              "name": "key",
              "in": "query",
              "required": true,
              "schema": {
                "type": "string"
              },
              "description": "对象 key"
            }
          ],
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "replicated": {
                            "description": "是否已复制成功"
                          },
                          "replicated_at": {
                            "description": "复制成功时间"
                          },
                          "target_bucket": {
                            "description": "复制目标桶"
                          },
                          "delete_sync": {
                            "description": "是否开启删除同步"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "桶"
          ]
        }
      },
      "/api/admin/notification-queue": {
        "get": {
          "summary": "通知重试队列（仅 admin）",
          "description": "Webhook 首次投递失败入队，后台指数退避重试（60s 起翻倍，上限 1h），最多 5 次后 status=failed。通知配置支持 prefix/suffix key 过滤。",
          "parameters": [
            {
              "name": "status",
              "in": "query",
              "required": false,
              "schema": {
                "type": "string"
              },
              "description": "pending|done|failed 过滤"
            },
            {
              "name": "limit",
              "in": "query",
              "required": false,
              "schema": {
                "type": "integer"
              },
              "description": "条数，默认 100，上限 500"
            }
          ],
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "items": {
                            "description": "队列条目列表"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/notification-queue/{id}/retry": {
        "post": {
          "summary": "立即重试一条通知（仅 admin）",
          "description": "failed 条目重试会重置 5 次预算。返回更新后的条目。",
          "parameters": [
            {
              "name": "id",
              "in": "path",
              "required": true,
              "schema": {
                "type": "integer"
              },
              "description": "队列条目 ID"
            }
          ],
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "id": {
                            "description": "条目 ID"
                          },
                          "status": {
                            "description": "pending|done|failed"
                          },
                          "attempts": {
                            "description": "已尝试次数"
                          },
                          "next_retry_at": {
                            "description": "下次重试时间"
                          },
                          "last_error": {
                            "description": "最近错误"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/health-detail": {
        "get": {
          "summary": "健康详情（仅 admin）",
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "pg": {
                            "description": "PostgreSQL 是否可用"
                          },
                          "pg_latency_ms": {
                            "description": "PG 延迟毫秒"
                          },
                          "redis": {
                            "description": "Redis 是否可用"
                          },
                          "redis_configured": {
                            "description": "是否配置 Redis"
                          },
                          "disk_total": {
                            "description": "磁盘总字节"
                          },
                          "disk_free": {
                            "description": "磁盘可用字节"
                          },
                          "disk_pct": {
                            "description": "磁盘使用百分比"
                          },
                          "version": {
                            "description": "版本号"
                          },
                          "uptime_secs": {
                            "description": "运行秒数"
                          },
                          "buckets": {
                            "description": "桶数"
                          },
                          "objects": {
                            "description": "live 对象数"
                          },
                          "total_bytes": {
                            "description": "live 总字节"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/logs": {
        "get": {
          "summary": "内存日志（仅 admin）",
          "description": "内存环形缓冲上限 2000 条，重启丢失；持久历史见审计日志。",
          "parameters": [
            {
              "name": "level",
              "in": "query",
              "required": false,
              "schema": {
                "type": "string"
              },
              "description": "debug|info|warn|error 过滤"
            },
            {
              "name": "limit",
              "in": "query",
              "required": false,
              "schema": {
                "type": "integer"
              },
              "description": "条数，默认 200，上限 2000"
            }
          ],
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "items": {
                            "description": "日志行（time/level/message）"
                          },
                          "total_buffered": {
                            "description": "缓冲总条数"
                          },
                          "note": {
                            "description": "说明"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/update-check": {
        "get": {
          "summary": "检查更新（仅 admin，只查不更新）",
          "description": "查 GitHub repos/nana-2503/vaultine 最新提交；失败时返回 error 字段（仍 200）。构建未注入 VAULTINE_GIT_SHA 时 update_available=false 并在 note 说明。",
          "responses": {
            "200": {
              "description": "成功",
              "content": {
                "application/json": {
                  "schema": {
                    "type": "object",
                    "description": "统一返回信封",
                    "properties": {
                      "code": {
                        "type": "integer",
                        "description": "状态码，0 成功"
                      },
                      "message": {
                        "type": "string",
                        "description": "提示信息"
                      },
                      "data": {
                        "type": "object",
                        "description": "业务数据",
                        "properties": {
                          "current_version": {
                            "description": "当前版本"
                          },
                          "latest_sha": {
                            "description": "最新提交 SHA"
                          },
                          "latest_date": {
                            "description": "最新提交时间"
                          },
                          "html_url": {
                            "description": "提交页面"
                          },
                          "update_available": {
                            "description": "是否有更新"
                          },
                          "error": {
                            "description": "失败原因（成功时无此字段）"
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "无权限"
            },
            "404": {
              "description": "不存在或无权访问"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/metrics/overview": {
        "get": {
          "summary": "请求监控概览",
          "description": "返回最近 N 分钟请求量、5xx/4xx 错误数与平均/最大延迟时间序列，以及最近 5 分钟窗口的 QPS、错误率、平均延迟和进程累计统计（管理员）。",
          "parameters": [
            {
              "name": "minutes",
              "in": "query",
              "required": false,
              "description": "回溯分钟数，默认 60，范围 5-360"
            }
          ],
          "responses": {
            "200": {
              "description": "成功信封，data 含 series/qps/error_rate/avg_latency_ms/requests_total 等"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "需要管理员"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/audit/{id}": {
        "get": {
          "summary": "审计日志详情",
          "description": "按 id 返回单条审计记录；detail 若为 JSON 会在 detail_json 中结构化返回。",
          "parameters": [
            {
              "name": "id",
              "in": "path",
              "required": true,
              "description": "审计日志 ID"
            }
          ],
          "responses": {
            "200": {
              "description": "成功信封"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "需要管理员"
            },
            "404": {
              "description": "记录不存在"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/import": {
        "post": {
          "summary": "导入配置（恢复/演练）",
          "description": "从导出的配置 JSON 恢复系统设置与存储桶配置；支持 dry_run 预览。不会修改用户密码、访问密钥或对象数据，storage_prefix 与服务模式字段会被忽略。",
          "requestBody": {
            "required": true,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "description": "导出配置 JSON，可附加 dry_run 布尔字段"
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功信封，data 含 settings_applied/buckets_created/buckets_updated/warnings/errors"
            },
            "400": {
              "description": "配置格式错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "需要管理员"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/backup/runs": {
        "get": {
          "summary": "备份任务历史",
          "description": "分页列出本地备份、外部备份与备份校验（恢复演练）记录。",
          "parameters": [
            {
              "name": "limit",
              "in": "query",
              "required": false
            },
            {
              "name": "offset",
              "in": "query",
              "required": false
            },
            {
              "name": "kind",
              "in": "query",
              "required": false,
              "description": "local_backup / external_backup / verify"
            }
          ],
          "responses": {
            "200": {
              "description": "分页信封"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "需要管理员"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/backup/verify": {
        "post": {
          "summary": "备份校验与恢复演练",
          "description": "校验最新（或指定）本地备份 ZIP 的完整性与 config.json，并与当前桶配置对比输出漂移（不修改线上配置），结果写入备份历史。",
          "requestBody": {
            "required": false,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "source": {
                      "type": "string",
                      "description": "固定 local"
                    },
                    "bucket": {
                      "type": "string",
                      "description": "指定备份所在存储桶，缺省使用 backup_target_bucket"
                    },
                    "key": {
                      "type": "string",
                      "description": "指定备份归档对象 key，缺省使用最新 backups/backup-*.zip"
                    }
                  }
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功信封，data 含 ok/entries/config_ok/drift/missing_buckets/errors"
            },
            "400": {
              "description": "参数或未找到归档"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "需要管理员"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/admin/notifications/stats": {
        "get": {
          "summary": "通知投递统计",
          "description": "返回通知重试队列的 pending/done/failed 数量、失败率、平均尝试次数与最近失败记录。",
          "responses": {
            "200": {
              "description": "成功信封"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "403": {
              "description": "需要管理员"
            }
          },
          "tags": [
            "系统"
          ]
        }
      },
      "/api/batch-jobs/{id}/cancel": {
        "post": {
          "summary": "取消批量任务",
          "description": "协作式取消正在执行或排队的批量任务；任务会在当前对象处理完成后停止并标记 cancelled。已结束任务返回 409。",
          "parameters": [
            {
              "name": "id",
              "in": "path",
              "required": true,
              "description": "批量任务 ID"
            }
          ],
          "responses": {
            "200": {
              "description": "成功信封，返回更新后的任务"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "404": {
              "description": "任务不存在"
            },
            "409": {
              "description": "任务已结束"
            }
          },
          "tags": [
            "批量任务"
          ]
        }
      },
      "/api/batch-jobs/{id}/retry": {
        "post": {
          "summary": "重试批量任务",
          "description": "以原任务参数创建一个新的批量任务（适用于 failed / completed_with_errors / cancelled），返回新任务 id。",
          "parameters": [
            {
              "name": "id",
              "in": "path",
              "required": true,
              "description": "批量任务 ID"
            }
          ],
          "responses": {
            "200": {
              "description": "成功信封，返回新任务信息"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "404": {
              "description": "任务不存在"
            },
            "409": {
              "description": "任务仍在运行"
            }
          },
          "tags": [
            "批量任务"
          ]
        }
      },
      "/api/recycle/empty": {
        "post": {
          "summary": "清空回收站",
          "description": "彻底删除当前用户有权管理的回收站对象（可选 body.bucket 限定存储桶）。",
          "requestBody": {
            "required": false,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "bucket": {
                      "type": "string",
                      "description": "仅清空指定存储桶的回收站，缺省清空全部有权限的桶"
                    }
                  }
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功信封，data 含 purged/total/errors"
            },
            "401": {
              "description": "未登录或 session 失效"
            }
          },
          "tags": [
            "存储"
          ]
        }
      },
      "/api/buckets/{name}/versions/batch-restore": {
        "post": {
          "summary": "批量恢复历史版本",
          "description": "将多个对象版本批量恢复为当前对象（每个恢复会按版本控制语义写入新版本）。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "description": "存储桶名"
            }
          ],
          "requestBody": {
            "required": true,
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "items": {
                      "type": "array",
                      "description": "待恢复的版本列表（1-1000 项）",
                      "items": {
                        "type": "object",
                        "properties": {
                          "key": {
                            "type": "string",
                            "description": "对象 key"
                          },
                          "version_id": {
                            "type": "string",
                            "description": "要恢复的历史版本 ID"
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          "responses": {
            "200": {
              "description": "成功信封，data 含 restored/errors/total"
            },
            "400": {
              "description": "参数错误"
            },
            "401": {
              "description": "未登录或 session 失效"
            }
          },
          "tags": [
            "存储"
          ]
        }
      },
      "/api/buckets/{name}/versions/compare": {
        "get": {
          "summary": "对比两个历史版本",
          "description": "返回两个版本的元数据差异与内容差异（文本版本输出行级 diff，二进制/超大/未解冻版本仅返回摘要）。",
          "parameters": [
            {
              "name": "name",
              "in": "path",
              "required": true,
              "description": "存储桶名"
            },
            {
              "name": "key",
              "in": "query",
              "required": true
            },
            {
              "name": "v1",
              "in": "query",
              "required": true
            },
            {
              "name": "v2",
              "in": "query",
              "required": true
            }
          ],
          "responses": {
            "200": {
              "description": "成功信封，data 含 v1/v2/changes/content"
            },
            "401": {
              "description": "未登录或 session 失效"
            },
            "404": {
              "description": "版本不存在"
            }
          },
          "tags": [
            "存储"
          ]
        }
      },
      "/metrics": {
        "get": {
          "summary": "Prometheus 指标（公开）",
          "description": "vaultine_buckets/objects/total_bytes gauge、vaultine_requests_total counter、uptime 与 db_up。文本格式，不套信封，无需登录。",
          "security": [],
          "responses": {
            "200": {
              "description": "Prometheus 文本指标"
            }
          },
          "tags": [
            "系统"
          ]
        }
      }
  },
  "components": {
    "securitySchemes": {
      "bearerAuth": {
        "type": "http",
        "scheme": "bearer",
        "description": "POST /api/auth/login 返回的 token"
      }
    },
    "schemas": {
      "Envelope": {
        "type": "object",
        "properties": {
          "code": {
            "type": "integer",
            "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
          },
          "message": {
            "type": "string",
            "description": "提示信息，成功为 ok，失败为错误说明"
          },
          "data": {
            "description": "业务数据，结构见出参表；失败时为 null"
          }
        },
        "required": [
          "code",
          "message",
          "data"
        ]
      },
      "ErrorEnvelope": {
        "type": "object",
        "properties": {
          "code": {
            "type": "integer",
            "description": "状态码，0 成功，非 0 为错误码（同 HTTP 状态）"
          },
          "message": {
            "type": "string",
            "description": "提示信息，成功为 ok，失败为错误说明"
          },
          "data": {
            "type": "null",
            "description": "业务数据，结构见出参表；失败时为 null"
          }
        },
        "required": [
          "code",
          "message",
          "data"
        ]
      }
    }
  }
}"##;

pub async fn openapi() -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        OPENAPI_JSON,
    )
        .into_response()
}
