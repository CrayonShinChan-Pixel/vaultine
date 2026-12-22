use crate::auth::{self, S3Error};
use crate::store::{self, AppState, BucketInfo, KeyInfo, PolicyDecision};
use crate::util;
use axum::body::Body;
use axum::extract::Request;
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use futures::StreamExt;
use serde_json::json;
use sqlx::Row;

const XMLNS: &str = "http://s3.amazonaws.com/doc/2006-03-01/";

fn xml_response(status: StatusCode, body: String) -> Response {
    (status, [("content-type", "application/xml")], body).into_response()
}
fn xml_ok(body: String) -> Response {
    xml_response(StatusCode::OK, body)
}

struct Ctx {
    bucket: Option<String>,
    key: Option<String>,
    query: Vec<(String, String)>,
    /// None = anonymous (unsigned) request, evaluated against bucket policy.
    principal: Option<KeyInfo>,
    /// Peer IP for policy Condition aws:SourceIp (see request_context).
    source_ip: Option<std::net::IpAddr>,
    /// aws:SecureTransport for policy Condition (see request_context).
    secure_transport: bool,
    /// Referer header for policy Condition aws:Referer.
    referer: Option<String>,
    /// User-Agent header for policy Condition aws:UserAgent.
    user_agent: Option<String>,
    /// True for ListObjects/ListObjectsV2/ListObjectVersions, the only
    /// operations where s3:prefix / s3:delimiter conditions apply.
    is_list: bool,
}

impl Ctx {
    fn q(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
    fn has_q(&self, name: &str) -> bool {
        self.query.iter().any(|(k, _)| k == name)
    }
    fn policy_context(&self) -> store::PolicyContext {
        store::PolicyContext {
            username: self.principal.as_ref().map(|p| p.username.clone()),
            source_ip: self.source_ip,
            secure_transport: self.secure_transport,
            referer: self.referer.clone(),
            user_agent: self.user_agent.clone(),
            // Only listing carries s3:prefix / s3:delimiter; on a list
            // request an absent parameter is "" (the value policies
            // match for "list the bucket root"), elsewhere None.
            prefix: self
                .is_list
                .then(|| self.q("prefix").unwrap_or("").to_string()),
            delimiter: self
                .is_list
                .then(|| self.q("delimiter").unwrap_or("").to_string()),
        }
    }
}

/// Whether X-Forwarded-For / X-Forwarded-Proto may be trusted. Default
/// OFF: aws:SourceIp is the TCP peer address and aws:SecureTransport is
/// only true for an https URI scheme, so a directly exposed server cannot
/// be spoofed into a wider policy grant by sending forwarded headers.
/// Set TRUST_PROXY_HEADERS=1 only when this server is reachable solely
/// through a trusted reverse proxy that sets/overwrites those headers
/// (e.g. TLS-terminating Caddy in front of the plain-HTTP port); then the
/// first X-Forwarded-For entry is the source IP and X-Forwarded-Proto
/// https means SecureTransport.
fn trust_proxy_headers() -> bool {
    std::env::var("TRUST_PROXY_HEADERS")
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false)
}

fn request_context(
    parts: &axum::http::request::Parts,
) -> (Option<std::net::IpAddr>, bool) {
    let peer = parts
        .extensions
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|c| store::normalize_ip(c.0.ip()));
    let scheme_https = parts
        .uri
        .scheme()
        .map(|s| s.as_str().eq_ignore_ascii_case("https"))
        .unwrap_or(false);
    if !trust_proxy_headers() {
        return (peer, scheme_https);
    }
    let forwarded_ip = parts
        .headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .and_then(|v| v.trim().parse::<std::net::IpAddr>().ok())
        .map(store::normalize_ip);
    let forwarded_https = parts
        .headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(|v| v.trim().eq_ignore_ascii_case("https"))
        .unwrap_or(false);
    (forwarded_ip.or(peer), scheme_https || forwarded_https)
}

pub fn virtual_host_bucket(state: &AppState, headers: &HeaderMap) -> Option<String> {
    let domain = state.virtual_host_domain();
    if domain.is_empty() {
        return None;
    }
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())?
        .split(':')
        .next()?
        .to_ascii_lowercase();
    let suffix = format!(".{}", domain);
    let bucket = host.strip_suffix(&suffix)?;
    if bucket.is_empty() || bucket.contains('.') {
        return None;
    }
    Some(bucket.to_string())
}

/// CORS preflight for S3 paths (path-style and virtual-host). Returns
/// None when the bucket has no matching CORS rule (caller falls through).
pub async fn cors_preflight(
    state: &AppState,
    headers: HeaderMap,
    uri_path: String,
) -> Option<Response> {
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok())?.to_string();
    let method = headers
        .get(header::ACCESS_CONTROL_REQUEST_METHOD)
        .and_then(|v| v.to_str().ok())?
        .to_string();
    let bucket = match virtual_host_bucket(state, &headers) {
        Some(b) => b,
        None => {
            let first = uri_path.trim_start_matches('/').split('/').next().unwrap_or("");
            if first.is_empty() {
                return None;
            }
            util::percent_decode(first, false)
        }
    };
    let info = state.get_bucket(&bucket).await.ok().flatten()?;
    let (allow, rule) = store::cors_match(info.cors.as_ref(), &origin, Some(&method))?;
    let join = |field: &str| -> String {
        rule.get(field)
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|e| e.as_str()).collect::<Vec<_>>().join(", "))
            .unwrap_or_default()
    };
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, allow)
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, join("allowed_methods"))
        .header(header::VARY, "Origin, Access-Control-Request-Method");
    let allow_headers = join("allowed_headers");
    if !allow_headers.is_empty() {
        builder = builder.header(header::ACCESS_CONTROL_ALLOW_HEADERS, allow_headers);
    }
    let expose = join("expose_headers");
    if !expose.is_empty() {
        builder = builder.header(header::ACCESS_CONTROL_EXPOSE_HEADERS, expose);
    }
    let max_age = rule.get("max_age_secs").and_then(|v| v.as_i64()).unwrap_or(3600);
    builder = builder.header(header::ACCESS_CONTROL_MAX_AGE, max_age.to_string());
    Some(builder.body(Body::empty()).unwrap())
}

fn redact_query(query: &str) -> String {
    query
        .split('&')
        .filter(|s| !s.is_empty())
        .map(|pair| match pair.split_once('=') {
            Some((k, _)) if {
                let kl = k.to_ascii_lowercase();
                matches!(
                    kl.as_str(),
                    "x-amz-signature"
                        | "x-amz-credential"
                        | "x-amz-security-token"
                        | "sig"
                        | "pwd"
                        | "password"
                )
            } => format!("{}=***", k),
            _ => pair.to_string(),
        })
        .collect::<Vec<_>>()
        .join("&")
}

pub async fn handle(state: AppState, req: Request) -> Response {
    let started = std::time::Instant::now();
    let resource = req.uri().path().to_string();
    let method = req.method().to_string();
    let query_log = redact_query(req.uri().query().unwrap_or(""));
    let signed_log = auth::has_s3_auth(req.headers(), req.uri());
    let origin = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()).map(|s| s.to_string());
    let vhost_bucket = virtual_host_bucket(&state, req.headers());
    let path_bucket = req.uri().path().trim_start_matches('/').split('/').next()
        .filter(|s| !s.is_empty()).map(|s| util::percent_decode(s, false));
    let log_bucket = vhost_bucket.clone().or_else(|| path_bucket.clone());
    let cors_bucket = vhost_bucket.or(path_bucket);
    let ip = req
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|c| store::normalize_ip(c.0.ip()).to_string())
        .unwrap_or_default();
    let ip_for_log = ip.clone();
    let mut resp = store::with_audit_ctx("s3".to_string(), ip, async {
            match handle_inner(&state, req).await {
                Ok(resp) => resp,
                Err(e) => e.to_response(&resource),
            }
        })
        .await;
    if let (Some(origin), Some(bucket)) = (origin, cors_bucket) {
        if let Ok(Some(info)) = state.get_bucket(&bucket).await {
            if let Some((allow, rule)) = store::cors_match(info.cors.as_ref(), &origin, None) {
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
    }
    // Server access logging: append one JSON line object to the configured
    // target bucket/prefix after the response is built.
    if let Some(source_bucket) = log_bucket {
        if let Ok(Some(info)) = state.get_bucket(&source_bucket).await {
            if let Some(cfg) = info.logging {
                let enabled = cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
                let target = cfg.get("target_bucket").and_then(|v| v.as_str()).unwrap_or("");
                let prefix = cfg.get("target_prefix").and_then(|v| v.as_str()).unwrap_or("");
                if enabled && !target.is_empty() {
                    let status = resp.status().as_u16();
                    let bytes = resp
                        .headers()
                        .get(header::CONTENT_LENGTH)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(0);
                    let line = json!({
                        "time": util::iso8601(chrono::Utc::now()),
                        "bucket": source_bucket,
                        "remote_ip": ip_for_log,
                        "requester": if signed_log { "signed" } else { "anonymous" },
                        "method": method,
                        "resource": resource,
                        "query": query_log,
                        "status": status,
                        "bytes": bytes,
                        "duration_ms": started.elapsed().as_millis() as u64,
                        "request_id": util::random_hex(8),
                    })
                    .to_string();
                    let st = state.clone();
                    let (target, prefix) = (target.to_string(), prefix.to_string());
                    tokio::spawn(async move {
                        st.write_access_log_object(&target, &prefix, &line).await;
                    });
                }
            }
        }
    }
    resp
}

async fn handle_inner(state: &AppState, req: Request) -> Result<Response, S3Error> {
    let (parts, body) = req.into_parts();
    let method = parts.method.clone();
    let uri = parts.uri.clone();
    let headers = parts.headers.clone();
    let (ctx_ip, _) = request_context(&parts);

    // Signed requests (SigV4/SigV2/presigned) authenticate to a key owner;
    // unsigned requests are anonymous and go through bucket-policy checks.
    let principal = if auth::has_s3_auth(&headers, &uri) {
        let p = auth::verify_sigv4(state, &method, &uri, &headers).await?;
        if !p.ip_allowed(ctx_ip) {
            return Err(S3Error::access_denied("Access Denied: source IP not allowed for this access key"));
        }
        Some(p)
    } else {
        None
    };

    let path = uri.path().trim_start_matches('/');
    let decode_key = |k: &str| {
        k.split('/')
            .map(|seg| util::percent_decode(seg, false))
            .collect::<Vec<_>>()
            .join("/")
    };
    let (bucket, key) = match virtual_host_bucket(state, &headers) {
        Some(b) => {
            if path.is_empty() {
                (Some(b), None)
            } else {
                (Some(b), Some(decode_key(path)))
            }
        }
        None => {
            if path.is_empty() {
                (None, None)
            } else {
                match path.split_once('/') {
                    Some((b, k)) => (Some(util::percent_decode(b, false)), Some(decode_key(k))),
                    None => (Some(util::percent_decode(path, false)), None),
                }
            }
        }
    };
    let query: Vec<(String, String)> = uri
        .query()
        .unwrap_or("")
        .split('&')
        .filter(|s| !s.is_empty())
        .map(|pair| match pair.split_once('=') {
            Some((k, v)) => (util::percent_decode(k, true), util::percent_decode(v, true)),
            None => (util::percent_decode(pair, true), String::new()),
        })
        .collect();
    let (source_ip, secure_transport) = request_context(&parts);
    let header_string = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    let referer = header_string("referer");
    let user_agent = header_string("user-agent");
    // s3:prefix / s3:delimiter are only meaningful on bucket listing;
    // don't let a stray ?prefix= on another operation satisfy them.
    let is_list = bucket.is_some()
        && key.is_none()
        && method == Method::GET
        && !query.iter().any(|(k, _)| {
            matches!(
                k.as_str(),
                "location"
                    | "versioning"
                    | "policy"
                    | "lifecycle"
                    | "cors"
                    | "website"
                    | "object-lock"
                    | "encryption"
                    | "notification"
                    | "logging"
            )
        });
    let ctx = Ctx {
        bucket,
        key,
        query,
        principal,
        source_ip,
        secure_transport,
        referer,
        user_agent,
        is_list,
    };
    let req = Request::from_parts(parts, body);

    match (&ctx.bucket, &ctx.key) {
        (None, _) => match method {
            Method::GET => list_buckets(state, &ctx).await,
            _ => Err(S3Error::new(405, "MethodNotAllowed", "method not allowed")),
        },
        (Some(bucket), None) => match method {
            Method::PUT => {
                if ctx.has_q("versioning") {
                    put_versioning(state, bucket, &ctx, req).await
                } else if ctx.has_q("policy") {
                    put_policy(state, bucket, &ctx, req).await
                } else if ctx.has_q("lifecycle") {
                    put_lifecycle(state, bucket, &ctx, req).await
                } else if ctx.has_q("cors") {
                    put_cors(state, bucket, &ctx, req).await
                } else if ctx.has_q("website") {
                    put_website(state, bucket, &ctx, req).await
                } else if ctx.has_q("object-lock") {
                    put_object_lock_config(state, bucket, &ctx, req).await
                } else if ctx.has_q("encryption") {
                    put_encryption(state, bucket, &ctx, req).await
                } else if ctx.has_q("notification") {
                    put_notification(state, bucket, &ctx, req).await
                } else if ctx.has_q("logging") {
                    put_bucket_logging(state, bucket, &ctx, req).await
                } else {
                    create_bucket(state, bucket, &ctx).await
                }
            }
            Method::DELETE => {
                if ctx.has_q("policy") {
                    delete_policy(state, bucket, &ctx).await
                } else if ctx.has_q("lifecycle") {
                    delete_lifecycle(state, bucket, &ctx).await
                } else if ctx.has_q("cors") {
                    delete_bucket_json(state, bucket, &ctx, "cors").await
                } else if ctx.has_q("website") {
                    delete_bucket_json(state, bucket, &ctx, "website").await
                } else if ctx.has_q("encryption") {
                    authorize_management(state, &ctx, bucket, "s3:PutEncryptionConfiguration", true).await?;
                    sqlx::query("UPDATE buckets SET encryption=false WHERE name=$1")
                        .bind(bucket).execute(&state.db).await?;
                    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
                } else if ctx.has_q("logging") {
                    delete_bucket_json(state, bucket, &ctx, "logging").await
                } else {
                    delete_bucket(state, bucket, &ctx).await
                }
            }
            Method::HEAD => head_bucket(state, bucket, &ctx).await,
            Method::GET => {
                if ctx.has_q("location") {
                    authorize(state, &ctx, bucket, "s3:ListBucket", None, false).await?;
                    Ok(xml_ok(format!(
                        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><LocationConstraint xmlns=\"{}\"></LocationConstraint>",
                        XMLNS
                    )))
                } else if ctx.has_q("versioning") {
                    get_versioning(state, bucket, &ctx).await
                } else if ctx.has_q("policy") {
                    get_policy(state, bucket, &ctx).await
                } else if ctx.has_q("lifecycle") {
                    get_lifecycle(state, bucket, &ctx).await
                } else if ctx.has_q("versions") {
                    list_versions(state, bucket, &ctx).await
                } else if ctx.has_q("cors") {
                    get_cors(state, bucket, &ctx).await
                } else if ctx.has_q("website") {
                    get_website(state, bucket, &ctx).await
                } else if ctx.has_q("object-lock") {
                    get_object_lock_config(state, bucket, &ctx).await
                } else if ctx.has_q("encryption") {
                    get_encryption(state, bucket, &ctx).await
                } else if ctx.has_q("notification") {
                    get_notification(state, bucket, &ctx).await
                } else if ctx.has_q("logging") {
                    get_bucket_logging(state, bucket, &ctx).await
                } else {
                    list_objects(state, bucket, &ctx).await
                }
            }
            Method::POST if ctx.has_q("delete") => delete_objects(state, bucket, &ctx, req).await,
            _ => Err(S3Error::new(405, "MethodNotAllowed", "method not allowed")),
        },
        (Some(bucket), Some(key)) => match method {
            Method::PUT => {
                if ctx.has_q("acl") {
                    put_object_acl(state, bucket, key, &ctx, &headers, req).await
                } else if ctx.has_q("tagging") {
                    put_object_tagging(state, bucket, key, &ctx, req).await
                } else if ctx.has_q("legal-hold") {
                    put_legal_hold(state, bucket, key, &ctx, req).await
                } else if ctx.has_q("retention") {
                    put_retention(state, bucket, key, &ctx, req).await
                } else if ctx.has_q("partNumber") && ctx.has_q("uploadId") {
                    upload_part(state, bucket, key, &ctx, &headers, req).await
                } else if headers.contains_key("x-amz-copy-source") {
                    copy_object(state, bucket, key, &ctx, &headers).await
                } else {
                    put_object(state, bucket, key, &ctx, &headers, req).await
                }
            }
            Method::GET => {
                if ctx.has_q("acl") {
                    get_object_acl(state, bucket, key, &ctx).await
                } else if ctx.has_q("tagging") {
                    get_object_tagging(state, bucket, key, &ctx).await
                } else if ctx.has_q("legal-hold") {
                    get_legal_hold(state, bucket, key, &ctx).await
                } else if ctx.has_q("retention") {
                    get_retention(state, bucket, key, &ctx).await
                } else if ctx.has_q("uploadId") {
                    list_parts(state, bucket, key, &ctx).await
                } else {
                    get_object(state, bucket, key, &ctx, &headers, false).await
                }
            }
            Method::HEAD => get_object(state, bucket, key, &ctx, &headers, true).await,
            Method::DELETE => {
                if ctx.has_q("tagging") {
                    delete_object_tagging(state, bucket, key, &ctx).await
                } else if ctx.has_q("uploadId") {
                    abort_multipart(state, bucket, key, &ctx).await
                } else {
                    delete_object(state, bucket, key, &ctx, &headers).await
                }
            }
            Method::POST => {
                if ctx.has_q("select") {
                    select_object(state, bucket, key, &ctx, req).await
                } else if ctx.has_q("restore") {
                    restore_object(state, bucket, key, &ctx, req).await
                } else if ctx.has_q("uploads") {
                    create_multipart(state, bucket, key, &ctx, &headers).await
                } else if ctx.has_q("uploadId") {
                    complete_multipart(state, bucket, key, &ctx, &headers, req).await
                } else {
                    Err(S3Error::new(400, "InvalidRequest", "unsupported POST operation"))
                }
            }
            _ => Err(S3Error::new(405, "MethodNotAllowed", "method not allowed")),
        },
    }
}

/// IAM user-policy check for a signed S3 principal: admins and users
/// without a policy pass; otherwise a matching Allow is required
/// (explicit Deny and implicit deny both refuse).
fn iam_allows(p: &KeyInfo, action: &str, bucket: &str, key: Option<&str>) -> bool {
    if p.is_admin() || p.policy.is_none() {
        return true;
    }
    store::user_policy_decision(p.policy.as_ref(), action, bucket, key)
        == PolicyDecision::Allow
}

fn check_iam(p: &KeyInfo, action: &str, bucket: &str, key: Option<&str>) -> Result<(), S3Error> {
    if iam_allows(p, action, bucket, key) {
        Ok(())
    } else {
        Err(S3Error::access_denied("Access Denied by IAM user policy"))
    }
}

/// Key-scope checks that apply before ownership/policy: readonly keys cannot
/// write; bucket-scoped keys cannot touch buckets outside their list.
fn check_key_scope(p: &KeyInfo, bucket: &str, write: bool) -> Result<(), S3Error> {
    if write && p.is_readonly() {
        return Err(S3Error::access_denied("Access Denied: read-only access key"));
    }
    if !p.bucket_allowed(bucket) {
        return Err(S3Error::access_denied("Access Denied: bucket not in access key scope"));
    }
    Ok(())
}

/// Data-plane authorization (Get/Put/Delete/List). Signed: key scope, then
/// policy Deny (applies to everyone, owner/admin included), then ownership
/// or policy Allow. Anonymous: policy Allow required.
async fn authorize(
    state: &AppState,
    ctx: &Ctx,
    bucket: &str,
    action: &str,
    key: Option<&str>,
    write: bool,
) -> Result<BucketInfo, S3Error> {
    match &ctx.principal {
        Some(p) => {
            let info = state
                .get_bucket(bucket)
                .await?
                .ok_or_else(|| S3Error::no_such_bucket(bucket))?;
            check_key_scope(p, bucket, write)?;
            let decision = store::policy_decision(
                info.policy.as_ref(),
                &ctx.policy_context(),
                action,
                bucket,
                key,
            );
            if decision == PolicyDecision::Deny {
                return Err(S3Error::access_denied("Access Denied by bucket policy"));
            }
            check_iam(p, action, bucket, key)?;
            if p.is_admin() || info.owner_id == p.user_id && p.user_id.is_some() {
                return Ok(info);
            }
            if decision == PolicyDecision::Allow {
                return Ok(info);
            }
            Err(S3Error::access_denied("Access Denied"))
        }
        None => {
            // Anonymous: do not reveal whether the bucket exists.
            let info = state
                .get_bucket(bucket)
                .await?
                .ok_or_else(|| S3Error::access_denied("Access Denied"))?;
            let decision = store::policy_decision(
                info.policy.as_ref(),
                &ctx.policy_context(),
                action,
                bucket,
                key,
            );
            if decision == PolicyDecision::Deny {
                return Err(S3Error::access_denied("Access Denied by bucket policy"));
            }
            if decision == PolicyDecision::Allow {
                return Ok(info);
            }
            // Object ACL grant for anonymous requests: public-read allows
            // GET/HEAD, public-read-write also PUT/DELETE on that object.
            if let Some(k) = key {
                let acl: Option<String> = sqlx::query_scalar(
                    "SELECT acl FROM objects WHERE bucket=$1 AND key=$2 AND NOT is_delete_marker",
                )
                .bind(bucket)
                .bind(k)
                .fetch_optional(&state.db)
                .await
                .ok()
                .flatten();
                let acl_ok = match (action, acl.as_deref()) {
                    ("s3:GetObject", Some("public-read")) => true,
                    ("s3:GetObject", Some("public-read-write")) => true,
                    ("s3:PutObject", Some("public-read-write")) => true,
                    ("s3:DeleteObject", Some("public-read-write")) => true,
                    _ => false,
                };
                if acl_ok {
                    return Ok(info);
                }
            }
            Err(S3Error::access_denied("Access Denied"))
        }
    }
}

/// Management-plane authorization (versioning/policy/lifecycle/delete
/// bucket): signed owner or admin only. Bucket policy neither grants nor
/// blocks management, so a Deny-everything policy cannot lock the owner out
/// of removing it.
async fn authorize_management(
    state: &AppState,
    ctx: &Ctx,
    bucket: &str,
    action: &str,
    write: bool,
) -> Result<BucketInfo, S3Error> {
    let Some(p) = &ctx.principal else {
        return Err(S3Error::access_denied("Access Denied"));
    };
    let info = state
        .get_bucket(bucket)
        .await?
        .ok_or_else(|| S3Error::no_such_bucket(bucket))?;
    check_key_scope(p, bucket, write)?;
    check_iam(p, action, bucket, None)?;
    if p.is_admin() || (p.user_id.is_some() && info.owner_id == p.user_id) {
        Ok(info)
    } else {
        Err(S3Error::access_denied("Access Denied"))
    }
}

fn check_upload_owner(
    ctx: &Ctx,
    bucket: &BucketInfo,
    upload_user_id: Option<i32>,
) -> Result<(), S3Error> {
    match &ctx.principal {
        Some(p) => {
            if p.is_admin()
                || (p.user_id.is_some() && bucket.owner_id == p.user_id)
                || (p.user_id.is_some() && upload_user_id == p.user_id)
            {
                Ok(())
            } else {
                Err(S3Error::access_denied("Access Denied: not your multipart upload"))
            }
        }
        None => {
            if upload_user_id.is_none() {
                Ok(())
            } else {
                Err(S3Error::access_denied("Access Denied"))
            }
        }
    }
}

async fn read_body(req: Request, limit: usize) -> Result<Vec<u8>, S3Error> {
    let mut stream = req.into_body().into_data_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| S3Error::internal(&format!("body: {}", e)))?;
        if buf.len() + chunk.len() > limit {
            return Err(S3Error::new(400, "EntityTooLarge", "request body too large"));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

fn metadata_from_headers(headers: &HeaderMap) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for (name, value) in headers.iter() {
        if let Some(k) = name.as_str().strip_prefix("x-amz-meta-") {
            if let Ok(v) = value.to_str() {
                map.insert(k.to_string(), json!(v));
            }
        }
    }
    serde_json::Value::Object(map)
}

fn content_type_header(headers: &HeaderMap) -> String {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string()
}

// ---------- buckets ----------

async fn list_buckets(state: &AppState, ctx: &Ctx) -> Result<Response, S3Error> {
    let Some(p) = &ctx.principal else {
        return Err(S3Error::access_denied("Access Denied"));
    };
    let rows = sqlx::query(
        "SELECT name, created_at FROM buckets WHERE $1 OR owner_id=$2 ORDER BY name",
    )
    .bind(p.is_admin())
    .bind(p.user_id)
    .fetch_all(&state.db)
    .await?;
    let mut buckets = String::new();
    for r in &rows {
        let name: String = r.get("name");
        if !p.bucket_allowed(&name) || !iam_allows(p, "s3:ListBucket", &name, None) {
            continue;
        }
        buckets.push_str(&format!(
            "<Bucket><Name>{}</Name><CreationDate>{}</CreationDate></Bucket>",
            util::xml_escape(&name),
            util::iso8601(r.get("created_at"))
        ));
    }
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListAllMyBucketsResult xmlns=\"{ns}\"><Owner><ID>{owner}</ID><DisplayName>{owner}</DisplayName></Owner><Buckets>{buckets}</Buckets></ListAllMyBucketsResult>",
        ns = XMLNS,
        owner = util::xml_escape(&p.username),
        buckets = buckets
    )))
}

async fn create_bucket(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let Some(p) = &ctx.principal else {
        return Err(S3Error::access_denied("Access Denied"));
    };
    check_key_scope(p, bucket, true)?;
    check_iam(p, "s3:CreateBucket", bucket, None)?;
    if !util::valid_bucket_name(bucket) {
        return Err(S3Error::new(400, "InvalidBucketName", "The specified bucket is not valid"));
    }
    if let Some(existing) = state.get_bucket(bucket).await? {
        if p.is_admin() || (p.user_id.is_some() && existing.owner_id == p.user_id) {
            return Err(S3Error::new(409, "BucketAlreadyOwnedByYou", "Your previous request to create the named bucket succeeded and you already own it"));
        }
        return Err(S3Error::new(409, "BucketAlreadyExists", "The requested bucket name is not available"));
    }
    match sqlx::query("INSERT INTO buckets(name,owner_id) VALUES($1,$2)")
        .bind(bucket)
        .bind(p.user_id)
        .execute(&state.db)
        .await
    {
        Ok(_) => {
            state.invalidate_aggregates().await;
            Ok(Response::builder()
                .status(StatusCode::OK)
                .header("location", format!("/{}", bucket))
                .body(Body::empty())
                .unwrap())
        }
        Err(sqlx::Error::Database(db)) if db.code().as_deref() == Some("23505") => Err(
            S3Error::new(409, "BucketAlreadyExists", "The requested bucket name is not available"),
        ),
        Err(e) => Err(e.into()),
    }
}

async fn delete_bucket(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:DeleteBucket", true).await?;
    let count: i64 = sqlx::query(
        "SELECT (SELECT count(*) FROM objects WHERE bucket=$1) + \
                (SELECT count(*) FROM object_versions WHERE bucket=$1) AS c",
    )
        .bind(bucket)
        .fetch_one(&state.db)
        .await?
        .get("c");
    if count > 0 {
        return Err(S3Error::new(409, "BucketNotEmpty", "The bucket you tried to delete is not empty"));
    }
    if let Ok(rows) = sqlx::query("SELECT upload_id FROM multipart_uploads WHERE bucket=$1")
        .bind(bucket)
        .fetch_all(&state.db)
        .await
    {
        for r in rows {
            let id: String = r.get("upload_id");
            let _ = tokio::fs::remove_dir_all(state.upload_tmp_dir(&id)).await;
        }
    }
    let _ = sqlx::query("DELETE FROM multipart_uploads WHERE bucket=$1")
        .bind(bucket)
        .execute(&state.db)
        .await;
    sqlx::query("DELETE FROM buckets WHERE name=$1")
        .bind(bucket)
        .execute(&state.db)
        .await?;
    let _ = tokio::fs::remove_dir_all(std::path::Path::new(&state.storage_prefix()).join(bucket)).await;
    let _ = tokio::fs::remove_dir_all(state.data_dir.join("objects").join(bucket)).await;
    state.invalidate_aggregates().await;
    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
}

async fn head_bucket(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:ListBucket", None, false).await?;
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

// ---------- list objects ----------

async fn list_objects(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:ListBucket", None, false).await?;
    let is_v2 = ctx.q("list-type") == Some("2");
    let prefix = ctx.q("prefix").unwrap_or("").to_string();
    let delimiter = ctx.q("delimiter").unwrap_or("").to_string();
    let max_keys: usize = ctx
        .q("max-keys")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1000)
        .min(1000);
    let start_after: String = if is_v2 {
        match ctx.q("continuation-token") {
            Some(tok) => URL_SAFE_NO_PAD
                .decode(tok)
                .ok()
                .and_then(|b| String::from_utf8(b).ok())
                .unwrap_or_default(),
            None => ctx.q("start-after").unwrap_or("").to_string(),
        }
    } else {
        ctx.q("marker").unwrap_or("").to_string()
    };

    // NOTE: loads matching keys (metadata only) to apply delimiter grouping.
    let rows = sqlx::query(
        "SELECT key,size,etag,updated_at,storage_class FROM objects \
         WHERE bucket=$1 AND NOT is_delete_marker AND key LIKE $2 ESCAPE '\\' AND key>$3 ORDER BY key",
    )
    .bind(bucket)
    .bind(format!("{}%", util::like_escape(&prefix)))
    .bind(&start_after)
    .fetch_all(&state.db)
    .await?;

    let mut contents = String::new();
    let mut common_prefixes: Vec<String> = Vec::new();
    let mut entry_count = 0usize;
    let mut truncated = false;
    let mut last_key = String::new();
    let mut last_identity: Option<String> = None;

    for r in &rows {
        let key: String = r.get("key");
        let rest = &key[prefix.len()..];
        let common = if !delimiter.is_empty() {
            rest.find(&delimiter).map(|idx| format!("{}{}", prefix, &rest[..idx + delimiter.len()]))
        } else {
            None
        };
        let identity = match &common {
            Some(cp) => format!("P:{}", cp),
            None => format!("K:{}", key),
        };
        if Some(&identity) != last_identity.as_ref() {
            if entry_count >= max_keys {
                truncated = true;
                break;
            }
            entry_count += 1;
            last_identity = Some(identity);
            if let Some(cp) = &common {
                common_prefixes.push(cp.clone());
            } else {
                contents.push_str(&format!(
                    "<Contents><Key>{}</Key><LastModified>{}</LastModified><ETag>\"{}\"</ETag><Size>{}</Size><StorageClass>{}</StorageClass></Contents>",
                    util::xml_escape(&key),
                    util::iso8601(r.get("updated_at")),
                    util::xml_escape(&r.get::<String, _>("etag")),
                    r.get::<i64, _>("size"),
                    util::xml_escape(&r.try_get::<Option<String>, _>("storage_class").ok().flatten().unwrap_or_else(|| "STANDARD".to_string()))
                ));
            }
        }
        last_key = key;
    }

    let common_xml: String = common_prefixes
        .iter()
        .map(|cp| format!("<CommonPrefixes><Prefix>{}</Prefix></CommonPrefixes>", util::xml_escape(cp)))
        .collect();

    let body = if is_v2 {
        let next_token = if truncated {
            format!(
                "<NextContinuationToken>{}</NextContinuationToken>",
                URL_SAFE_NO_PAD.encode(last_key.as_bytes())
            )
        } else {
            String::new()
        };
        let cont_token = ctx
            .q("continuation-token")
            .map(|t| format!("<ContinuationToken>{}</ContinuationToken>", util::xml_escape(t)))
            .unwrap_or_default();
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListBucketResult xmlns=\"{ns}\"><Name>{bucket}</Name><Prefix>{prefix}</Prefix>{cont}<KeyCount>{count}</KeyCount><MaxKeys>{max}</MaxKeys><Delimiter>{delim}</Delimiter><IsTruncated>{trunc}</IsTruncated>{contents}{common}{next}</ListBucketResult>",
            ns = XMLNS,
            bucket = util::xml_escape(bucket),
            prefix = util::xml_escape(&prefix),
            cont = cont_token,
            count = entry_count,
            max = max_keys,
            delim = util::xml_escape(&delimiter),
            trunc = truncated,
            contents = contents,
            common = common_xml,
            next = next_token,
        )
    } else {
        let next_marker = if truncated && !delimiter.is_empty() {
            format!("<NextMarker>{}</NextMarker>", util::xml_escape(&last_key))
        } else {
            String::new()
        };
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListBucketResult xmlns=\"{ns}\"><Name>{bucket}</Name><Prefix>{prefix}</Prefix><Marker>{marker}</Marker><MaxKeys>{max}</MaxKeys><Delimiter>{delim}</Delimiter><IsTruncated>{trunc}</IsTruncated>{contents}{common}{next}</ListBucketResult>",
            ns = XMLNS,
            bucket = util::xml_escape(bucket),
            prefix = util::xml_escape(&prefix),
            marker = util::xml_escape(&start_after),
            max = max_keys,
            delim = util::xml_escape(&delimiter),
            trunc = truncated,
            contents = contents,
            common = common_xml,
            next = next_marker,
        )
    };
    Ok(xml_ok(body))
}

// ---------- objects ----------

fn storage_class_header(headers: &HeaderMap) -> Result<Option<String>, S3Error> {
    match headers.get("x-amz-storage-class").and_then(|v| v.to_str().ok()) {
        None => Ok(None),
        Some(v) if v.eq_ignore_ascii_case("STANDARD") => Ok(Some("STANDARD".to_string())),
        Some(v) if v.eq_ignore_ascii_case("GLACIER") => Ok(Some("GLACIER".to_string())),
        Some(v) => Err(S3Error::new(
            400,
            "InvalidStorageClass",
            &format!("storage class {} is not supported (STANDARD or GLACIER)", v),
        )),
    }
}

fn acl_header(headers: &HeaderMap) -> Result<Option<String>, S3Error> {
    match headers.get("x-amz-acl").and_then(|v| v.to_str().ok()) {
        None => Ok(None),
        Some(v @ ("private" | "public-read" | "public-read-write")) => Ok(Some(v.to_string())),
        Some(v) => Err(S3Error::invalid_argument(&format!(
            "x-amz-acl {} is not supported (private, public-read, public-read-write)",
            v
        ))),
    }
}

// ---------- conditional requests ----------
//
// If-Match / If-None-Match / If-Modified-Since / If-Unmodified-Since
// (RFC 9110 §13) on GET/HEAD/PUT/DELETE, destination conditions on
// CopyObject/CompleteMultipartUpload, and x-amz-copy-source-if-* on
// CopyObject/UploadPartCopy. Precedence follows RFC 9110 §13.2.2:
// If-Match (else If-Unmodified-Since), then If-None-Match (else
// If-Modified-Since); a present If-Match makes If-Unmodified-Since be
// ignored and a present If-None-Match makes If-Modified-Since be ignored.

#[derive(Clone, Copy, PartialEq, Eq)]
enum CondMode {
    /// GET/HEAD object: If-None-Match match / not modified => 304.
    Read,
    /// PUT/DELETE/copy destination: failures => 412; If-Modified-Since
    /// is not evaluated (RFC 9110: ignore it for non-GET/HEAD).
    Write,
    /// x-amz-copy-source-if-*: every failure => 412, including
    /// If-Modified-Since / If-None-Match (no 304 for a copy).
    CopySource,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CondOutcome {
    Proceed,
    NotModified,
    Failed,
}

/// All values of a header joined with ", " (a condition may be split
/// across repeated header lines).
fn joined_header(headers: &HeaderMap, name: &str) -> Option<String> {
    let values: Vec<&str> = headers
        .get_all(name)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .collect();
    if values.is_empty() {
        None
    } else {
        Some(values.join(", "))
    }
}

struct ETagList {
    star: bool,
    /// (weak, opaque tag without quotes)
    tags: Vec<(bool, String)>,
}

/// Parse an If-Match / If-None-Match value: `*`, or a comma-separated
/// list of entity tags, each optionally weak (`W/"..."`). Bare unquoted
/// tags are accepted too (some S3 clients send the ETag verbatim
/// without quotes). Commas inside a quoted tag do not split the list.
fn parse_etag_list(raw: &str) -> ETagList {
    let mut out = ETagList { star: false, tags: Vec::new() };
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i] == b',' || bytes[i].is_ascii_whitespace()) {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] == b'*' {
            out.star = true;
            i += 1;
            continue;
        }
        let mut weak = false;
        if raw[i..].starts_with("W/") || raw[i..].starts_with("w/") {
            weak = true;
            i += 2;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
        }
        if i < bytes.len() && bytes[i] == b'"' {
            // Quoted opaque tag; scan to the closing quote.
            let start = i + 1;
            let mut end = start;
            while end < bytes.len() && bytes[end] != b'"' {
                end += 1;
            }
            out.tags.push((weak, raw[start..end].to_string()));
            i = if end < bytes.len() { end + 1 } else { end };
        } else {
            // Bare token up to the next comma/whitespace.
            let start = i;
            while i < bytes.len() && bytes[i] != b',' && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i > start {
                out.tags.push((weak, raw[start..i].to_string()));
            }
        }
    }
    out
}

/// Normalize a stored ETag for comparison: strip a weak prefix and the
/// surrounding quotes if present (stored ETags are bare MD5/multipart
/// digests, but be liberal).
fn normalize_etag(etag: &str) -> &str {
    let e = etag.trim();
    let e = e.strip_prefix("W/").or_else(|| e.strip_prefix("w/")).unwrap_or(e).trim();
    e.strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(e)
}

/// Does an entity-tag condition match the current object? `*` matches
/// any existing object. Strong comparison (If-Match) never matches a
/// weak tag; weak comparison (If-None-Match) ignores weakness. Our
/// ETags are strong, so only the client's tag can be weak.
fn etag_list_matches(list: &ETagList, current: Option<&str>, strong: bool) -> bool {
    let Some(current) = current else { return false };
    if list.star {
        return true;
    }
    let current = normalize_etag(current);
    list.tags
        .iter()
        .any(|(weak, tag)| tag == current && !(strong && *weak))
}

/// Parse an HTTP-date (IMF-fixdate, RFC 850, asctime), plus RFC 2822 /
/// RFC 3339 fallbacks for clients that send ISO timestamps. An
/// unparseable date yields None and the header is ignored (RFC 9110).
fn parse_http_date(raw: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    let raw = raw.trim();
    for fmt in [
        "%a, %d %b %Y %H:%M:%S GMT",
        "%a, %d %b %Y %H:%M:%S %Z",
        "%A, %d-%b-%y %H:%M:%S GMT",
        "%a %b %d %H:%M:%S %Y",
    ] {
        if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(raw, fmt) {
            return Some(chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(
                dt,
                chrono::Utc,
            ));
        }
    }
    // asctime pads single-digit days with a second space.
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed != raw {
        if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(&collapsed, "%a %b %d %H:%M:%S %Y")
        {
            return Some(chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(
                dt,
                chrono::Utc,
            ));
        }
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(raw) {
        return Some(dt.with_timezone(&chrono::Utc));
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(raw) {
        return Some(dt.with_timezone(&chrono::Utc));
    }
    None
}

/// Evaluate the four condition headers (with `prefix`, "" or
/// "x-amz-copy-source-") against the current object, if any. Dates
/// compare at one-second granularity, matching HTTP-date precision.
fn eval_conditions(
    headers: &HeaderMap,
    prefix: &str,
    current: Option<(&str, chrono::DateTime<chrono::Utc>)>,
    mode: CondMode,
) -> CondOutcome {
    let name = |suffix: &str| format!("{}{}", prefix, suffix);
    let etag = current.map(|(e, _)| e);
    let updated = current.map(|(_, t)| t.timestamp());

    // 1. If-Match, else If-Unmodified-Since.
    if let Some(raw) = joined_header(headers, &name("if-match")) {
        if !etag_list_matches(&parse_etag_list(&raw), etag, true) {
            return CondOutcome::Failed;
        }
    } else if let Some(date) = joined_header(headers, &name("if-unmodified-since"))
        .and_then(|v| parse_http_date(&v))
    {
        // Modified after the given time (or no object at all) fails.
        if updated.map(|u| u > date.timestamp()).unwrap_or(true) {
            return CondOutcome::Failed;
        }
    }

    // 2. If-None-Match, else If-Modified-Since.
    if let Some(raw) = joined_header(headers, &name("if-none-match")) {
        if etag_list_matches(&parse_etag_list(&raw), etag, false) {
            return if mode == CondMode::Read {
                CondOutcome::NotModified
            } else {
                CondOutcome::Failed
            };
        }
    } else if mode != CondMode::Write {
        if let Some(date) = joined_header(headers, &name("if-modified-since"))
            .and_then(|v| parse_http_date(&v))
        {
            if let Some(u) = updated {
                if u <= date.timestamp() {
                    return if mode == CondMode::Read {
                        CondOutcome::NotModified
                    } else {
                        CondOutcome::Failed
                    };
                }
            }
        }
    }
    CondOutcome::Proceed
}

fn has_condition_headers(headers: &HeaderMap, prefix: &str) -> bool {
    [
        "if-match",
        "if-none-match",
        "if-modified-since",
        "if-unmodified-since",
    ]
    .iter()
    .any(|s| headers.contains_key(format!("{}{}", prefix, s).as_str()))
}

fn precondition_failed() -> S3Error {
    S3Error::new(
        412,
        "PreconditionFailed",
        "At least one of the pre-conditions you specified did not hold",
    )
}

/// Write-side conditions (PUT overwrite / DELETE / copy destination /
/// complete-multipart) against the latest object. A delete marker
/// counts as "does not exist": If-None-Match: * may create over it and
/// If-Match fails. Reads the uncached row so a just-written object is
/// seen. No condition headers => no extra query.
async fn check_write_conditions(
    state: &AppState,
    bucket: &str,
    key: &str,
    headers: &HeaderMap,
) -> Result<(), S3Error> {
    if !has_condition_headers(headers, "") {
        return Ok(());
    }
    let row = state.get_object_row(bucket, key).await?;
    let current = row
        .as_ref()
        .filter(|m| !m.is_delete_marker)
        .map(|m| (m.etag.as_str(), m.updated_at));
    match eval_conditions(headers, "", current, CondMode::Write) {
        CondOutcome::Proceed => Ok(()),
        _ => Err(match current {
            Some((etag, _)) => {
                precondition_failed().with_header("etag", &format!("\"{}\"", etag))
            }
            None => precondition_failed(),
        }),
    }
}

/// Copy-source conditions (x-amz-copy-source-if-*): all failures 412.
fn check_copy_source_conditions(
    headers: &HeaderMap,
    src: &store::ObjectMeta,
) -> Result<(), S3Error> {
    match eval_conditions(
        headers,
        "x-amz-copy-source-",
        Some((src.etag.as_str(), src.updated_at)),
        CondMode::CopySource,
    ) {
        CondOutcome::Proceed => Ok(()),
        _ => Err(precondition_failed().with_header("etag", &format!("\"{}\"", src.etag))),
    }
}

async fn put_object(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
    req: Request,
) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:PutObject", Some(key), true).await?;
    // Conditional write: fail fast before streaming the body, then
    // re-check just before finalize so an object created/changed while
    // the body was in flight is still caught. (Check-then-write is not
    // atomic against a writer racing the finalize itself.)
    check_write_conditions(state, bucket, key, headers).await?;
    let stream = req.into_body().into_data_stream();
    let (tmp, size, etag) = if store::is_aws_chunked(headers) {
        store::stream_to_temp_aws_chunked(state, stream).await?
    } else {
        store::stream_to_temp(state, stream).await?
    };
    let opts = store::FinalizeOpts {
        tags: headers
            .get("x-amz-tagging")
            .and_then(|v| v.to_str().ok())
            .map(|raw| store::parse_tagging_header(raw)),
        retain_until: headers
            .get("x-amz-object-lock-retain-until-date")
            .and_then(|v| v.to_str().ok())
            .and_then(|raw| chrono::DateTime::parse_from_rfc3339(raw).ok())
            .map(|dt| dt.with_timezone(&chrono::Utc)),
        legal_hold: headers
            .get("x-amz-object-lock-legal-hold")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.eq_ignore_ascii_case("ON")),
        storage_class: storage_class_header(headers)?,
        acl: acl_header(headers)?,
        ..Default::default()
    };
    if let Err(e) = check_write_conditions(state, bucket, key, headers).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    let meta = state
        .finalize_object_ex(
            bucket,
            key,
            &tmp,
            size,
            &etag,
            &content_type_header(headers),
            &metadata_from_headers(headers),
            &opts,
        )
        .await?;
    state.audit("object_put", &format!("{}/{}", bucket, key), "s3");
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::ETAG, format!("\"{}\"", meta.etag));
    if let Some(vid) = &meta.version_id {
        builder = builder.header("x-amz-version-id", vid.as_str());
    }
    Ok(builder.body(Body::empty()).unwrap())
}

fn parse_range(value: &str, size: i64) -> Option<(i64, i64)> {
    // bytes=start-end | start- | -suffix
    let spec = value.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        let suffix: i64 = end_s.parse().ok()?;
        if suffix <= 0 {
            return None;
        }
        let start = (size - suffix).max(0);
        Some((start, size - 1))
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

async fn get_object(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
    head_only: bool,
) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:GetObject", Some(key), false).await?;
    let meta = match ctx.q("versionId") {
        Some(vid) => {
            let m = state
                .get_object_version(bucket, key, vid)
                .await?
                .ok_or_else(|| {
                    S3Error::no_such_key(key).with_header("x-amz-version-id", vid)
                })?;
            if m.is_delete_marker {
                return Err(S3Error::no_such_key(key)
                    .with_header("x-amz-delete-marker", "true")
                    .with_header("x-amz-version-id", vid));
            }
            m
        }
        None => {
            let row = state
                .get_object_row(bucket, key)
                .await?
                .ok_or_else(|| S3Error::no_such_key(key))?;
            if row.is_delete_marker {
                let mut e = S3Error::no_such_key(key).with_header("x-amz-delete-marker", "true");
                if let Some(vid) = &row.version_id {
                    e = e.with_header("x-amz-version-id", vid);
                }
                return Err(e);
            }
            row
        }
    };

    // Conditional GET/HEAD. Evaluated before Range and the GLACIER
    // check; a missing object / delete marker already returned 404
    // above (S3 does not turn that into 412/304).
    match eval_conditions(
        headers,
        "",
        Some((meta.etag.as_str(), meta.updated_at)),
        CondMode::Read,
    ) {
        CondOutcome::Proceed => {}
        CondOutcome::Failed => {
            return Err(
                precondition_failed().with_header("etag", &format!("\"{}\"", meta.etag))
            );
        }
        CondOutcome::NotModified => {
            let mut builder = Response::builder()
                .status(StatusCode::NOT_MODIFIED)
                .header(header::ETAG, format!("\"{}\"", meta.etag))
                .header(header::LAST_MODIFIED, util::http_date(meta.updated_at));
            if let Some(vid) = &meta.version_id {
                builder = builder.header("x-amz-version-id", vid.as_str());
            }
            return Ok(builder.body(Body::empty()).unwrap());
        }
    }

    let mut builder = Response::builder()
        .header(header::CONTENT_TYPE, &meta.content_type)
        .header(header::ETAG, format!("\"{}\"", meta.etag))
        .header(header::LAST_MODIFIED, util::http_date(meta.updated_at))
        .header(header::ACCEPT_RANGES, "bytes");
    if let Some(vid) = &meta.version_id {
        builder = builder.header("x-amz-version-id", vid.as_str());
    }
    if let Some(obj) = meta.metadata.as_object() {
        for (k, v) in obj {
            if let Some(v) = v.as_str() {
                builder = builder.header(format!("x-amz-meta-{}", k), v);
            }
        }
    }
    if meta.encrypted {
        builder = builder.header("x-amz-server-side-encryption", "AES256");
    }
    builder = builder.header("x-amz-storage-class", meta.storage_class.as_str());
    if let Some(until) = meta.restore_until {
        if until > chrono::Utc::now() {
            builder = builder.header(
                "x-amz-restore",
                format!("ongoing-request=\"false\", expiry-date=\"{}\"", util::http_date(until)),
            );
        }
    }
    if let Some(retain) = meta.retain_until {
        builder = builder
            .header("x-amz-object-lock-mode", "GOVERNANCE")
            .header("x-amz-object-lock-retain-until-date", util::iso8601(retain));
    }
    if meta.legal_hold {
        builder = builder.header("x-amz-object-lock-legal-hold", "ON");
    }
    let tag_count = meta.tags.as_object().map(|m| m.len()).unwrap_or(0);
    if tag_count > 0 {
        builder = builder.header("x-amz-tagging-count", tag_count.to_string());
    }

    // If-Range: honour Range only if the validator still matches
    // (strong ETag comparison, or the exact Last-Modified second);
    // otherwise ignore Range and return the whole object (200).
    let if_range_ok = match headers.get(header::IF_RANGE).and_then(|v| v.to_str().ok()) {
        None => true,
        Some(raw) => {
            let raw = raw.trim();
            if raw.starts_with('"') || raw.starts_with("W/") || raw.starts_with("w/") {
                etag_list_matches(&parse_etag_list(raw), Some(meta.etag.as_str()), true)
            } else {
                parse_http_date(raw)
                    .map(|d| d.timestamp() == meta.updated_at.timestamp())
                    .unwrap_or(false)
            }
        }
    };
    let range = if if_range_ok {
        headers
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| parse_range(v, meta.size))
    } else {
        None
    };

    if head_only {
        return Ok(builder
            .status(StatusCode::OK)
            .header(header::CONTENT_LENGTH, meta.size)
            .body(Body::empty())
            .unwrap());
    }
    if meta.is_glacier_locked() {
        return Err(S3Error::new(
            403,
            "InvalidObjectState",
            "The operation is not valid for the object's storage class (GLACIER, not restored)",
        ));
    }

    match range {
        Some((start, end)) => {
            let len = (end - start + 1) as u64;
            let stream = store::throttled_download_stream(
                state,
                state.object_body_stream(&meta, Some((start, end))).await?,
            )
            .await;
            Ok(builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_LENGTH, len)
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {}-{}/{}", start, end, meta.size),
                )
                .body(Body::from_stream(stream))
                .unwrap())
        }
        None => {
            if if_range_ok && headers.contains_key(header::RANGE) && meta.size > 0 {
                return Err(S3Error::new(
                    416,
                    "InvalidObjectState",
                    "The requested range is not satisfiable",
                ));
            }
            let stream = store::throttled_download_stream(
                state,
                state.object_body_stream(&meta, None).await?,
            )
            .await;
            Ok(builder
                .status(StatusCode::OK)
                .header(header::CONTENT_LENGTH, meta.size)
                .body(Body::from_stream(stream))
                .unwrap())
        }
    }
}

async fn delete_object(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:DeleteObject", Some(key), true).await?;
    // Conditional delete: If-Match mismatch (including no such object),
    // If-None-Match match, or If-Unmodified-Since violated => 412 and
    // nothing is deleted. Without conditions DELETE stays idempotent
    // (204 even when the key does not exist). With ?versionId the
    // condition is evaluated against that version; a latest delete
    // marker counts as "does not exist".
    if has_condition_headers(headers, "") {
        let current_meta = match ctx.q("versionId") {
            Some(vid) => state.get_object_version(bucket, key, vid).await?,
            None => state
                .get_object_row(bucket, key)
                .await?
                .filter(|m| !m.is_delete_marker),
        };
        let current = current_meta
            .as_ref()
            .map(|m| (m.etag.as_str(), m.updated_at));
        if eval_conditions(headers, "", current, CondMode::Write) != CondOutcome::Proceed {
            return Err(match current {
                Some((etag, _)) => {
                    precondition_failed().with_header("etag", &format!("\"{}\"", etag))
                }
                None => precondition_failed(),
            });
        }
    }
    let mut builder = Response::builder().status(StatusCode::NO_CONTENT);
    if let Some(vid) = ctx.q("versionId") {
        // Permanent delete of one version (idempotent, like S3).
        let was_marker = state
            .get_object_version(bucket, key, vid)
            .await?
            .map(|m| m.is_delete_marker)
            .unwrap_or(false);
        state.delete_version(bucket, key, vid).await?;
        builder = builder.header("x-amz-version-id", vid);
        if was_marker {
            builder = builder.header("x-amz-delete-marker", "true");
        }
    } else {
        let out = state.delete_object(bucket, key).await?;
        if out.existed {
            state.audit("object_delete", &format!("{}/{}", bucket, key), "s3");
        }
        if let Some(vid) = &out.version_id {
            builder = builder.header("x-amz-version-id", vid.as_str());
        }
        if out.delete_marker {
            builder = builder.header("x-amz-delete-marker", "true");
        }
    }
    Ok(builder.body(Body::empty()).unwrap())
}

async fn delete_objects(
    state: &AppState,
    bucket: &str,
    ctx: &Ctx,
    req: Request,
) -> Result<Response, S3Error> {
    let info = authorize(state, ctx, bucket, "s3:DeleteObject", None, true).await?;
    let body = read_body(req, 16 * 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    // Parse <Object><Key>..</Key>[<VersionId>..</VersionId>]</Object> blocks.
    let mut items: Vec<(String, Option<String>)> = Vec::new();
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("<Object>") {
        let after = &rest[start + 8..];
        let Some(end) = after.find("</Object>") else { break };
        let block = &after[..end];
        if let Some(k) = extract_tag(block, "Key") {
            let vid = extract_tag(block, "VersionId").map(|v| util::xml_unescape(v.trim()));
            items.push((util::xml_unescape(k.trim()), vid));
        }
        rest = &after[end + 9..];
    }
    if items.is_empty() {
        return Err(S3Error::new(400, "MalformedXML", "no keys in Delete request"));
    }
    // Per-key policy refinement: Deny applies to everyone; non-owners
    // (incl. anonymous) need a policy Allow for every key.
    let is_owner_or_admin = match &ctx.principal {
        Some(p) => p.is_admin() || (p.user_id.is_some() && info.owner_id == p.user_id),
        None => false,
    };
    let policy_ctx = ctx.policy_context();
    for (key, _) in &items {
        if let Some(p) = &ctx.principal {
            check_iam(p, "s3:DeleteObject", bucket, Some(key))?;
        }
        let decision = store::policy_decision(
            info.policy.as_ref(),
            &policy_ctx,
            "s3:DeleteObject",
            bucket,
            Some(key),
        );
        if decision == PolicyDecision::Deny {
            return Err(S3Error::access_denied("Access Denied by bucket policy"));
        }
        if !is_owner_or_admin && decision != PolicyDecision::Allow {
            return Err(S3Error::access_denied("Access Denied"));
        }
    }
    let mut deleted = String::new();
    let mut errors = String::new();
    for (key, vid) in &items {
        let result = match vid {
            Some(vid) => state.delete_version(bucket, key, vid).await.map(|_| {
                format!(
                    "<Deleted><Key>{}</Key><VersionId>{}</VersionId></Deleted>",
                    util::xml_escape(key),
                    util::xml_escape(vid)
                )
            }),
            None => state.delete_object(bucket, key).await.map(|out| {
                let mut entry = format!("<Deleted><Key>{}</Key>", util::xml_escape(key));
                if out.delete_marker {
                    entry.push_str("<DeleteMarker>true</DeleteMarker>");
                    if let Some(mvid) = &out.version_id {
                        entry.push_str(&format!(
                            "<DeleteMarkerVersionId>{}</DeleteMarkerVersionId>",
                            util::xml_escape(mvid)
                        ));
                    }
                }
                entry.push_str("</Deleted>");
                entry
            }),
        };
        match result {
            Ok(entry) => deleted.push_str(&entry),
            Err(e) => errors.push_str(&format!(
                "<Error><Key>{}</Key><Code>InternalError</Code><Message>{}</Message></Error>",
                util::xml_escape(key),
                util::xml_escape(&format!("{}", e))
            )),
        }
    }
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><DeleteResult xmlns=\"{}\">{}{}</DeleteResult>",
        XMLNS, deleted, errors
    )))
}

async fn copy_object(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:PutObject", Some(key), true).await?;
    let source = headers
        .get("x-amz-copy-source")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_start_matches('/')
        .to_string();
    let (source_path, source_version) = match source.split_once('?') {
        Some((p, q)) => {
            let vid = q
                .split('&')
                .find_map(|pair| pair.strip_prefix("versionId="))
                .map(|v| util::percent_decode(v, true));
            (p.to_string(), vid)
        }
        None => (source.clone(), None),
    };
    let (src_bucket, src_key_raw) = source_path
        .split_once('/')
        .ok_or_else(|| S3Error::invalid_argument("invalid x-amz-copy-source"))?;
    let src_bucket = util::percent_decode(src_bucket, false);
    let src_key = src_key_raw
        .split('/')
        .map(|seg| util::percent_decode(seg, false))
        .collect::<Vec<_>>()
        .join("/");
    authorize(state, ctx, &src_bucket, "s3:GetObject", Some(&src_key), false).await?;
    // Uncached row below: copy-source conditions must see the current ETag.
    let src = match &source_version {
        Some(vid) => state
            .get_object_version(&src_bucket, &src_key, vid)
            .await?
            .filter(|m| !m.is_delete_marker)
            .ok_or_else(|| S3Error::no_such_key(&src_key))?,
        None => state
            .get_object_row(&src_bucket, &src_key)
            .await?
            .filter(|m| !m.is_delete_marker)
            .ok_or_else(|| S3Error::no_such_key(&src_key))?,
    };

    // x-amz-copy-source-if-* against the source, plain If-* against
    // the destination (conditional copy); all failures are 412.
    check_copy_source_conditions(headers, &src)?;
    check_write_conditions(state, bucket, key, headers).await?;

    let replace_meta = headers
        .get("x-amz-metadata-directive")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.eq_ignore_ascii_case("REPLACE"))
        .unwrap_or(false);
    let (content_type, metadata) = if replace_meta {
        (content_type_header(headers), metadata_from_headers(headers))
    } else {
        (src.content_type.clone(), src.metadata.clone())
    };

    if src.is_glacier_locked() {
        return Err(S3Error::new(
            403,
            "InvalidObjectState",
            "The operation is not valid for the source object's storage class (GLACIER, not restored)",
        ));
    }
    let (tmp, size, md5) = state.copy_object_to_temp(&src).await?;
    let replace_tags = headers
        .get("x-amz-tagging-directive")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.eq_ignore_ascii_case("REPLACE"))
        .unwrap_or(false);
    let opts = store::FinalizeOpts {
        tags: Some(if replace_tags {
            headers
                .get("x-amz-tagging")
                .and_then(|v| v.to_str().ok())
                .map(|raw| store::parse_tagging_header(raw))
                .unwrap_or_else(|| json!({}))
        } else {
            src.tags.clone()
        }),
        storage_class: Some(
            storage_class_header(headers)?.unwrap_or_else(|| src.storage_class.clone()),
        ),
        restore_until: src.restore_until,
        acl: Some(acl_header(headers)?.unwrap_or_else(|| src.acl.clone())),
        ..Default::default()
    };
    if let Err(e) = check_write_conditions(state, bucket, key, headers).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    let meta = state
        .finalize_object_ex(bucket, key, &tmp, size, &md5, &content_type, &metadata, &opts)
        .await?;
    let mut resp = xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><CopyObjectResult xmlns=\"{}\"><LastModified>{}</LastModified><ETag>\"{}\"</ETag></CopyObjectResult>",
        XMLNS,
        util::iso8601(meta.updated_at),
        util::xml_escape(&meta.etag)
    ));
    if let Some(vid) = &meta.version_id {
        if let Ok(v) = vid.parse() {
            resp.headers_mut().insert("x-amz-version-id", v);
        }
    }
    if let Some(svid) = &src.version_id {
        if let Ok(v) = svid.parse() {
            resp.headers_mut().insert("x-amz-copy-source-version-id", v);
        }
    }
    Ok(resp)
}

// ---------- multipart ----------

async fn create_multipart(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:PutObject", Some(key), true).await?;
    let upload_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO multipart_uploads(upload_id,bucket,key,content_type,metadata,user_id,storage_class,acl) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(&upload_id)
    .bind(bucket)
    .bind(key)
    .bind(content_type_header(headers))
    .bind(metadata_from_headers(headers))
    .bind(ctx.principal.as_ref().and_then(|p| p.user_id))
    .bind(storage_class_header(headers)?.unwrap_or_else(|| "STANDARD".to_string()))
    .bind(acl_header(headers)?.unwrap_or_else(|| "private".to_string()))
    .execute(&state.db)
    .await?;
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><InitiateMultipartUploadResult xmlns=\"{}\"><Bucket>{}</Bucket><Key>{}</Key><UploadId>{}</UploadId></InitiateMultipartUploadResult>",
        XMLNS,
        util::xml_escape(bucket),
        util::xml_escape(key),
        upload_id
    )))
}

async fn get_upload_s3(
    state: &AppState,
    bucket: &str,
    upload_id: &str,
) -> Result<(String, String, serde_json::Value, Option<i32>, String, String), S3Error> {
    let row = sqlx::query(
        "SELECT key, content_type, metadata, user_id, storage_class, acl FROM multipart_uploads WHERE upload_id=$1 AND bucket=$2",
    )
    .bind(upload_id)
    .bind(bucket)
    .fetch_optional(&state.db)
    .await?;
    match row {
        Some(r) => Ok((
            r.get("key"),
            r.get("content_type"),
            r.get("metadata"),
            r.get("user_id"),
            r.try_get::<Option<String>, _>("storage_class").ok().flatten().unwrap_or_else(|| "STANDARD".to_string()),
            r.try_get::<Option<String>, _>("acl").ok().flatten().unwrap_or_else(|| "private".to_string()),
        )),
        None => Err(S3Error::new(
            404,
            "NoSuchUpload",
            "The specified multipart upload does not exist",
        )),
    }
}

async fn upload_part(
    state: &AppState,
    bucket: &str,
    _key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
    req: Request,
) -> Result<Response, S3Error> {
    let upload_id = ctx.q("uploadId").unwrap_or("");
    let part_number: i32 = ctx
        .q("partNumber")
        .and_then(|v| v.parse().ok())
        .filter(|n| (1..=10000).contains(n))
        .ok_or_else(|| S3Error::invalid_argument("invalid partNumber"))?;
    let info = authorize(state, ctx, bucket, "s3:PutObject", Some(_key), true).await?;
    let (_, _, _, upload_user, _, _) = get_upload_s3(state, bucket, upload_id).await?;
    check_upload_owner(ctx, &info, upload_user)?;
    // UploadPartCopy: copy a byte range of an existing object as this part.
    if headers.contains_key("x-amz-copy-source") {
        return upload_part_copy(state, bucket, _key, ctx, headers, upload_id, part_number).await;
    }
    let stream = req.into_body().into_data_stream();
    let (tmp, size, etag) = if store::is_aws_chunked(headers) {
        store::stream_to_temp_aws_chunked(state, stream).await?
    } else {
        store::stream_to_temp(state, stream).await?
    };
    let dir = state.upload_tmp_dir(upload_id);
    tokio::fs::create_dir_all(&dir).await?;
    let part_path = dir.join(format!("{}.part", part_number));
    if tokio::fs::rename(&tmp, &part_path).await.is_err() {
        tokio::fs::copy(&tmp, &part_path).await?;
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    let rel = format!("tmp/uploads/{}/{}.part", upload_id, part_number);
    sqlx::query(
        "INSERT INTO multipart_parts(upload_id,part_number,etag,size,storage_path) VALUES($1,$2,$3,$4,$5) \
         ON CONFLICT(upload_id,part_number) DO UPDATE SET etag=EXCLUDED.etag,size=EXCLUDED.size,storage_path=EXCLUDED.storage_path,created_at=now()",
    )
    .bind(upload_id)
    .bind(part_number)
    .bind(&etag)
    .bind(size)
    .bind(&rel)
    .execute(&state.db)
    .await?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::ETAG, format!("\"{}\"", etag))
        .body(Body::empty())
        .unwrap())
}

async fn list_parts(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
) -> Result<Response, S3Error> {
    let upload_id = ctx.q("uploadId").unwrap_or("");
    let info = authorize(state, ctx, bucket, "s3:GetObject", Some(key), false).await?;
    let (_, _, _, upload_user, _, _) = get_upload_s3(state, bucket, upload_id).await?;
    check_upload_owner(ctx, &info, upload_user)?;
    let rows = sqlx::query(
        "SELECT part_number,etag,size,created_at FROM multipart_parts WHERE upload_id=$1 ORDER BY part_number",
    )
    .bind(upload_id)
    .fetch_all(&state.db)
    .await?;
    let mut parts = String::new();
    for r in &rows {
        parts.push_str(&format!(
            "<Part><PartNumber>{}</PartNumber><LastModified>{}</LastModified><ETag>\"{}\"</ETag><Size>{}</Size></Part>",
            r.get::<i32, _>("part_number"),
            util::iso8601(r.get("created_at")),
            util::xml_escape(&r.get::<String, _>("etag")),
            r.get::<i64, _>("size")
        ));
    }
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListPartsResult xmlns=\"{ns}\"><Bucket>{bucket}</Bucket><Key>{key}</Key><UploadId>{upload}</UploadId><StorageClass>STANDARD</StorageClass><IsTruncated>false</IsTruncated>{parts}</ListPartsResult>",
        ns = XMLNS,
        bucket = util::xml_escape(bucket),
        key = util::xml_escape(key),
        upload = util::xml_escape(upload_id),
        parts = parts
    )))
}

fn parse_complete_parts(xml: &str) -> Vec<(i32, String)> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<Part>") {
        let after = &rest[start + 6..];
        let Some(end) = after.find("</Part>") else { break };
        let block = &after[..end];
        let number = extract_tag(block, "PartNumber").and_then(|v| v.trim().parse::<i32>().ok());
        let etag = extract_tag(block, "ETag").unwrap_or_default();
        if let Some(n) = number {
            out.push((n, util::xml_unescape(etag.trim())));
        }
        rest = &after[end + 7..];
    }
    out
}

fn extract_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(xml[start..end].to_string())
}

async fn complete_multipart(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
    req: Request,
) -> Result<Response, S3Error> {
    let upload_id = ctx.q("uploadId").unwrap_or("");
    let info = authorize(state, ctx, bucket, "s3:PutObject", Some(key), true).await?;
    let (_upload_key, content_type, metadata, upload_user, storage_class, acl) =
        get_upload_s3(state, bucket, upload_id).await?;
    check_upload_owner(ctx, &info, upload_user)?;
    // Conditional complete (If-Match / If-None-Match against the object
    // being overwritten); on failure the upload is left intact so the
    // client can retry or abort it.
    check_write_conditions(state, bucket, key, headers).await?;
    let body = read_body(req, 16 * 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let mut requested = parse_complete_parts(&text);
    if requested.is_empty() {
        return Err(S3Error::new(400, "MalformedXML", "no parts in CompleteMultipartUpload"));
    }
    requested.sort_by_key(|(n, _)| *n);

    let rows = sqlx::query(
        "SELECT part_number,etag,storage_path FROM multipart_parts WHERE upload_id=$1",
    )
    .bind(upload_id)
    .fetch_all(&state.db)
    .await?;
    let mut part_paths = Vec::new();
    let mut part_etags = Vec::new();
    for (number, etag) in &requested {
        let row = rows.iter().find(|r| r.get::<i32, _>("part_number") == *number);
        let Some(row) = row else {
            return Err(S3Error::new(
                400,
                "InvalidPart",
                &format!("part {} was not uploaded", number),
            ));
        };
        let stored_etag: String = row.get("etag");
        if !stored_etag.eq_ignore_ascii_case(etag.trim_matches('"')) {
            return Err(S3Error::new(
                400,
                "InvalidPart",
                &format!("etag mismatch for part {}", number),
            ));
        }
        part_paths.push(state.data_dir.join(row.get::<String, _>("storage_path")));
        part_etags.push(stored_etag);
    }

    let (tmp, size, etag) = store::assemble_parts(state, &part_paths, &part_etags).await?;
    let opts = store::FinalizeOpts {
        storage_class: Some(storage_class),
        acl: Some(acl),
        ..Default::default()
    };
    if let Err(e) = check_write_conditions(state, bucket, key, headers).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    let meta = state
        .finalize_object_ex(bucket, key, &tmp, size, &etag, &content_type, &metadata, &opts)
        .await?;
    let _ = sqlx::query("DELETE FROM multipart_uploads WHERE upload_id=$1")
        .bind(upload_id)
        .execute(&state.db)
        .await;
    let _ = tokio::fs::remove_dir_all(state.upload_tmp_dir(upload_id)).await;
    let mut resp = xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><CompleteMultipartUploadResult xmlns=\"{ns}\"><Location>/{bucket}/{key}</Location><Bucket>{bucket}</Bucket><Key>{key}</Key><ETag>\"{etag}\"</ETag></CompleteMultipartUploadResult>",
        ns = XMLNS,
        bucket = util::xml_escape(bucket),
        key = util::xml_escape(key),
        etag = util::xml_escape(&meta.etag)
    ));
    if let Some(vid) = &meta.version_id {
        if let Ok(v) = vid.parse() {
            resp.headers_mut().insert("x-amz-version-id", v);
        }
    }
    Ok(resp)
}

async fn abort_multipart(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
) -> Result<Response, S3Error> {
    let upload_id = ctx.q("uploadId").unwrap_or("");
    let info = authorize(state, ctx, bucket, "s3:DeleteObject", Some(key), true).await?;
    let (_, _, _, upload_user, _, _) = get_upload_s3(state, bucket, upload_id).await?;
    check_upload_owner(ctx, &info, upload_user)?;
    state.abort_upload(upload_id).await;
    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
}

// ---------- versioning / policy / lifecycle / list versions ----------

async fn get_versioning(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetBucketVersioning", false).await?;
    let status = match info.versioning.as_str() {
        "enabled" => "<Status>Enabled</Status>",
        "suspended" => "<Status>Suspended</Status>",
        _ => "",
    };
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><VersioningConfiguration xmlns=\"{}\">{}</VersioningConfiguration>",
        XMLNS, status
    )))
}

async fn put_versioning(
    state: &AppState,
    bucket: &str,
    ctx: &Ctx,
    req: Request,
) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutBucketVersioning", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let status = extract_tag(&text, "Status")
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    let mapped = match status.as_str() {
        "Enabled" => "enabled",
        "Suspended" => "suspended",
        _ => {
            return Err(S3Error::invalid_argument(
                "VersioningConfiguration Status must be Enabled or Suspended",
            ))
        }
    };
    state.set_versioning(bucket, mapped).await?;
    state.audit("bucket_versioning_put", bucket, mapped);
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn get_policy(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetBucketPolicy", false).await?;
    match info.policy {
        Some(policy) => Ok((
            StatusCode::OK,
            [("content-type", "application/json")],
            policy.to_string(),
        )
            .into_response()),
        None => Err(S3Error::new(
            404,
            "NoSuchBucketPolicy",
            "The bucket policy does not exist",
        )),
    }
}

async fn put_policy(
    state: &AppState,
    bucket: &str,
    ctx: &Ctx,
    req: Request,
) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutBucketPolicy", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let policy: serde_json::Value = serde_json::from_slice(&body).map_err(|e| {
        S3Error::new(400, "MalformedPolicy", &format!("policy is not valid JSON: {}", e))
    })?;
    store::validate_policy(&policy)
        .map_err(|msg| S3Error::new(400, "MalformedPolicy", &msg))?;
    sqlx::query("UPDATE buckets SET policy=$1 WHERE name=$2")
        .bind(&policy)
        .bind(bucket)
        .execute(&state.db)
        .await?;
    state.audit("bucket_policy_put", bucket, "s3");
    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
}

async fn delete_policy(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:DeleteBucketPolicy", true).await?;
    sqlx::query("UPDATE buckets SET policy=NULL WHERE name=$1")
        .bind(bucket)
        .execute(&state.db)
        .await?;
    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
}

fn lifecycle_to_xml(rules: &[store::LifecycleRule]) -> String {
    let mut out = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><LifecycleConfiguration xmlns=\"{}\">",
        XMLNS
    );
    for r in rules {
        out.push_str("<Rule>");
        out.push_str(&format!("<ID>{}</ID>", util::xml_escape(&r.id)));
        if r.prefix.is_empty() && r.tag_key.is_none() {
            out.push_str("<Filter/>");
        } else if let Some(tag_key) = &r.tag_key {
            out.push_str(&format!(
                "<Filter><And><Prefix>{}</Prefix><Tag><Key>{}</Key><Value>{}</Value></Tag></And></Filter>",
                util::xml_escape(&r.prefix),
                util::xml_escape(tag_key),
                util::xml_escape(r.tag_value.as_deref().unwrap_or(""))
            ));
        } else {
            out.push_str(&format!(
                "<Filter><Prefix>{}</Prefix></Filter>",
                util::xml_escape(&r.prefix)
            ));
        }
        out.push_str("<Status>Enabled</Status>");
        if r.expire_days > 0.0 || r.expire_date.is_some() {
            // Days and Date may coexist in our storage (either trigger
            // expires); real S3 accepts only one of them per rule.
            out.push_str("<Expiration>");
            if r.expire_days > 0.0 {
                out.push_str(&format!("<Days>{}</Days>", r.expire_days.round() as i64));
            }
            if let Some(date) = &r.expire_date {
                out.push_str(&format!("<Date>{}T00:00:00.000Z</Date>", date));
            }
            out.push_str("</Expiration>");
        }
        if r.abort_multipart_days > 0.0 {
            out.push_str(&format!(
                "<AbortIncompleteMultipartUpload><DaysAfterInitiation>{}</DaysAfterInitiation></AbortIncompleteMultipartUpload>",
                r.abort_multipart_days.round() as i64
            ));
        }
        if r.noncurrent_expire_days > 0.0 {
            out.push_str(&format!(
                "<NoncurrentVersionExpiration><NoncurrentDays>{}</NoncurrentDays></NoncurrentVersionExpiration>",
                r.noncurrent_expire_days.round() as i64
            ));
        }
        if !r.transitions.is_empty() {
            for t in &r.transitions {
                out.push_str(&format!(
                    "<Transition><Days>{}</Days><StorageClass>{}</StorageClass></Transition>",
                    t.days.round() as i64,
                    util::xml_escape(&t.storage_class)
                ));
            }
        } else if r.transition_days > 0.0 {
            out.push_str(&format!(
                "<Transition><Days>{}</Days><StorageClass>GLACIER</StorageClass></Transition>",
                r.transition_days.round() as i64
            ));
        }
        out.push_str("</Rule>");
    }
    out.push_str("</LifecycleConfiguration>");
    out
}

fn parse_lifecycle_xml(xml: &str) -> Result<Vec<store::LifecycleRule>, S3Error> {
    let mut rules = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<Rule>") {
        let after = &rest[start + 6..];
        let Some(end) = after.find("</Rule>") else { break };
        let block = &after[..end];
        rest = &after[end + 7..];
        let status = extract_tag(block, "Status").unwrap_or_default();
        if status.trim().eq_ignore_ascii_case("Disabled") {
            continue; // disabled rules are dropped (no status field in storage)
        }
        let days = |parent: &str, tag: &str| -> Result<f64, S3Error> {
            let Some(parent_block) = extract_tag(block, parent) else {
                return Ok(0.0);
            };
            let Some(raw) = extract_tag(&parent_block, tag) else {
                return Ok(0.0);
            };
            let v: i64 = raw.trim().parse().map_err(|_| {
                S3Error::new(400, "MalformedXML", &format!("invalid {} value", tag))
            })?;
            if v < 0 {
                return Err(S3Error::invalid_argument("lifecycle days must be >= 0"));
            }
            Ok(v as f64)
        };
        let expire_date = match extract_tag(block, "Expiration")
            .and_then(|exp| extract_tag(&exp, "Date"))
        {
            Some(raw) => Some(
                store::normalize_expire_date(raw.trim()).map_err(|e| {
                    S3Error::new(400, "MalformedXML", &format!("invalid Expiration/Date: {}", e))
                })?,
            ),
            None => None,
        };
        let mut transitions: Vec<store::TransitionRule> = Vec::new();
        let mut trest = block;
        while let Some(tstart) = trest.find("<Transition>") {
            let tafter = &trest[tstart + "<Transition>".len()..];
            let Some(tend) = tafter.find("</Transition>") else { break };
            let tblock = &tafter[..tend];
            trest = &tafter[tend + "</Transition>".len()..];
            let class_raw = extract_tag(tblock, "StorageClass")
                .map(|v| util::xml_unescape(v.trim()))
                .unwrap_or_default();
            let class = store::normalize_storage_class(&class_raw).ok_or_else(|| {
                S3Error::invalid_argument(&format!(
                    "Transition StorageClass {} is not supported (use STANDARD_IA, ONEZONE_IA, GLACIER_IR, GLACIER or DEEP_ARCHIVE)",
                    class_raw
                ))
            })?;
            if class == "STANDARD" {
                return Err(S3Error::invalid_argument(
                    "Transition StorageClass cannot be STANDARD",
                ));
            }
            let d = match extract_tag(tblock, "Days") {
                Some(raw) => {
                    let v: i64 = raw.trim().parse().map_err(|_| {
                        S3Error::new(400, "MalformedXML", "invalid Transition Days value")
                    })?;
                    if v < 0 {
                        return Err(S3Error::invalid_argument("lifecycle days must be >= 0"));
                    }
                    v as f64
                }
                None => {
                    if extract_tag(tblock, "Date").is_some() {
                        0.0 // Date-based transitions are not supported; ignore safely.
                    } else {
                        return Err(S3Error::new(
                            400,
                            "MalformedXML",
                            "Transition requires Days",
                        ));
                    }
                }
            };
            if d > 0.0 {
                transitions.push(store::TransitionRule { days: d, storage_class: class });
            }
        }
        transitions.sort_by(|a, b| {
            a.days
                .partial_cmp(&b.days)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let transition_days = transitions
            .iter()
            .find(|t| t.storage_class == "GLACIER")
            .map(|t| t.days)
            .unwrap_or(0.0);
        rules.push(store::LifecycleRule {
            id: extract_tag(block, "ID")
                .map(|v| util::xml_unescape(v.trim()))
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| format!("rule-{}", rules.len() + 1)),
            prefix: extract_tag(block, "Prefix")
                .map(|v| util::xml_unescape(v.trim()))
                .unwrap_or_default(),
            expire_days: days("Expiration", "Days")?,
            expire_date,
            abort_multipart_days: days("AbortIncompleteMultipartUpload", "DaysAfterInitiation")?,
            noncurrent_expire_days: days("NoncurrentVersionExpiration", "NoncurrentDays")?,
            tag_key: extract_tag(block, "Tag")
                .and_then(|t| extract_tag(&t, "Key"))
                .map(|v| util::xml_unescape(v.trim()))
                .filter(|v| !v.is_empty()),
            tag_value: extract_tag(block, "Tag")
                .and_then(|t| extract_tag(&t, "Value"))
                .map(|v| util::xml_unescape(v.trim())),
            transition_days,
            transitions,
        });
    }
    if rules.is_empty() {
        return Err(S3Error::new(
            400,
            "MalformedXML",
            "LifecycleConfiguration must contain at least one enabled Rule",
        ));
    }
    Ok(rules)
}

async fn get_lifecycle(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetLifecycleConfiguration", false).await?;
    let rules = info
        .lifecycle
        .as_ref()
        .map(|v| store::parse_lifecycle_rules(v))
        .unwrap_or_default();
    if rules.is_empty() {
        return Err(S3Error::new(
            404,
            "NoSuchLifecycleConfiguration",
            "The lifecycle configuration does not exist",
        ));
    }
    Ok(xml_ok(lifecycle_to_xml(&rules)))
}

async fn put_lifecycle(
    state: &AppState,
    bucket: &str,
    ctx: &Ctx,
    req: Request,
) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutLifecycleConfiguration", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let rules = parse_lifecycle_xml(&text)?;
    let stored = serde_json::Value::Array(rules.iter().map(|r| r.to_json()).collect());
    sqlx::query("UPDATE buckets SET lifecycle=$1 WHERE name=$2")
        .bind(&stored)
        .bind(bucket)
        .execute(&state.db)
        .await?;
    state.audit("bucket_lifecycle_put", bucket, "s3");
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn delete_lifecycle(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutLifecycleConfiguration", true).await?;
    sqlx::query("UPDATE buckets SET lifecycle=NULL WHERE name=$1")
        .bind(bucket)
        .execute(&state.db)
        .await?;
    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
}

async fn list_versions(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize(state, ctx, bucket, "s3:ListBucket", None, false).await?;
    let prefix = ctx.q("prefix").unwrap_or("").to_string();
    let delimiter = ctx.q("delimiter").unwrap_or("").to_string();
    let max_keys: usize = ctx
        .q("max-keys")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1000)
        .min(1000);
    let all = state.list_versions(bucket, None).await?;
    let mut entries: Vec<_> = all
        .into_iter()
        .filter(|v| v.key.starts_with(&prefix))
        .collect();
    // key-marker / version-id-marker pagination: resume after that entry.
    // (With delimiter, NextKeyMarker/NextVersionIdMarker below point at the
    // last entry consumed by the page — for a CommonPrefixes item that is
    // the last version inside the group — so feeding them back resumes
    // exactly after the group: no duplicates, no misses.)
    if let Some(km) = ctx.q("key-marker") {
        let vm = ctx.q("version-id-marker").unwrap_or("");
        if let Some(pos) = entries
            .iter()
            .position(|v| v.key == km && v.version_id.as_deref().unwrap_or("") == vm)
        {
            entries.drain(..=pos);
        } else {
            entries.retain(|v| v.key.as_str() > km);
        }
    }
    // Delimiter grouping, same semantics as ListObjectsV2: a key whose
    // remainder after `prefix` contains the delimiter collapses into one
    // CommonPrefixes item (prefix + remainder up to and including the
    // first delimiter); versions inside a group are not listed singly.
    // A group counts as one item against max-keys.
    enum Item {
        Entry(store::ObjectMeta),
        Common { prefix: String, last_key: String, last_vid: String },
    }
    let mut items: Vec<Item> = Vec::new();
    for v in entries {
        let common = if delimiter.is_empty() {
            None
        } else {
            let rest = &v.key[prefix.len()..];
            rest.find(&delimiter)
                .map(|idx| format!("{}{}", prefix, &rest[..idx + delimiter.len()]))
        };
        match common {
            Some(cp) => {
                let vid = v.version_id.clone().unwrap_or_else(|| "null".to_string());
                match items.last_mut() {
                    Some(Item::Common { prefix: p, last_key, last_vid }) if *p == cp => {
                        *last_key = v.key.clone();
                        *last_vid = vid;
                    }
                    _ => items.push(Item::Common {
                        prefix: cp,
                        last_key: v.key.clone(),
                        last_vid: vid,
                    }),
                }
            }
            None => items.push(Item::Entry(v)),
        }
    }
    let truncated = items.len() > max_keys;
    let page: Vec<Item> = items.into_iter().take(max_keys).collect();
    let owner = if info.owner_name.is_empty() {
        "admin".to_string()
    } else {
        info.owner_name.clone()
    };
    let delimiter_xml = if delimiter.is_empty() {
        String::new()
    } else {
        format!("<Delimiter>{}</Delimiter>", util::xml_escape(&delimiter))
    };
    let mut body = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListVersionsResult xmlns=\"{ns}\"><Name>{bucket}</Name><Prefix>{prefix}</Prefix>{delim}<KeyMarker>{km}</KeyMarker><VersionIdMarker>{vm}</VersionIdMarker><MaxKeys>{max}</MaxKeys><IsTruncated>{trunc}</IsTruncated>",
        ns = XMLNS,
        bucket = util::xml_escape(bucket),
        prefix = util::xml_escape(&prefix),
        delim = delimiter_xml,
        km = util::xml_escape(ctx.q("key-marker").unwrap_or("")),
        vm = util::xml_escape(ctx.q("version-id-marker").unwrap_or("")),
        max = max_keys,
        trunc = truncated,
    );
    for item in &page {
        let v = match item {
            Item::Common { prefix: cp, .. } => {
                body.push_str(&format!(
                    "<CommonPrefixes><Prefix>{}</Prefix></CommonPrefixes>",
                    util::xml_escape(cp)
                ));
                continue;
            }
            Item::Entry(v) => v,
        };
        let vid = v.version_id.as_deref().unwrap_or("null");
        if v.is_delete_marker {
            body.push_str(&format!(
                "<DeleteMarker><Key>{}</Key><VersionId>{}</VersionId><IsLatest>{}</IsLatest><LastModified>{}</LastModified><Owner><ID>{}</ID><DisplayName>{}</DisplayName></Owner></DeleteMarker>",
                util::xml_escape(&v.key),
                util::xml_escape(vid),
                v.is_latest,
                util::iso8601(v.updated_at),
                util::xml_escape(&owner),
                util::xml_escape(&owner),
            ));
        } else {
            body.push_str(&format!(
                "<Version><Key>{}</Key><VersionId>{}</VersionId><IsLatest>{}</IsLatest><LastModified>{}</LastModified><ETag>\"{}\"</ETag><Size>{}</Size><StorageClass>{}</StorageClass><Owner><ID>{}</ID><DisplayName>{}</DisplayName></Owner></Version>",
                util::xml_escape(&v.key),
                util::xml_escape(vid),
                v.is_latest,
                util::iso8601(v.updated_at),
                util::xml_escape(&v.etag),
                v.size,
                util::xml_escape(&v.storage_class),
                util::xml_escape(&owner),
                util::xml_escape(&owner),
            ));
        }
    }
    if truncated {
        if let Some(last) = page.last() {
            let (next_key, next_vid) = match last {
                Item::Entry(v) => (
                    v.key.as_str(),
                    v.version_id.as_deref().unwrap_or("null"),
                ),
                Item::Common { last_key, last_vid, .. } => {
                    (last_key.as_str(), last_vid.as_str())
                }
            };
            body.push_str(&format!(
                "<NextKeyMarker>{}</NextKeyMarker><NextVersionIdMarker>{}</NextVersionIdMarker>",
                util::xml_escape(next_key),
                util::xml_escape(next_vid),
            ));
        }
    }
    body.push_str("</ListVersionsResult>");
    Ok(xml_ok(body))
}

// ---------- tagging / cors / website / object-lock / encryption ----------

fn tags_xml(tags: &serde_json::Value) -> String {
    let mut out = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Tagging xmlns=\"{}\"><TagSet>",
        XMLNS
    );
    if let Some(map) = tags.as_object() {
        for (k, v) in map {
            out.push_str(&format!(
                "<Tag><Key>{}</Key><Value>{}</Value></Tag>",
                util::xml_escape(k),
                util::xml_escape(v.as_str().unwrap_or(""))
            ));
        }
    }
    out.push_str("</TagSet></Tagging>");
    out
}

fn parse_tags_xml(xml: &str) -> Result<serde_json::Value, S3Error> {
    let mut map = serde_json::Map::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<Tag>") {
        let after = &rest[start + 5..];
        let Some(end) = after.find("</Tag>") else { break };
        let block = &after[..end];
        rest = &after[end + 6..];
        if let Some(k) = extract_tag(block, "Key") {
            let k = util::xml_unescape(k.trim());
            let v = extract_tag(block, "Value")
                .map(|v| util::xml_unescape(v.trim()))
                .unwrap_or_default();
            if k.is_empty() || k.len() > 128 || v.len() > 256 {
                return Err(S3Error::invalid_argument("invalid tag key/value length"));
            }
            map.insert(k, json!(v));
        }
    }
    if map.len() > 10 {
        return Err(S3Error::invalid_argument("at most 10 tags per object"));
    }
    Ok(serde_json::Value::Object(map))
}

async fn object_for_tagging(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    write: bool,
) -> Result<store::ObjectMeta, S3Error> {
    authorize(state, ctx, bucket, if write { "s3:PutObjectTagging" } else { "s3:GetObjectTagging" }, Some(key), write).await?;
    let meta = match ctx.q("versionId") {
        Some(vid) => state.get_object_version(bucket, key, vid).await?,
        None => state.get_object_meta(bucket, key).await?,
    };
    meta.filter(|m| !m.is_delete_marker)
        .ok_or_else(|| S3Error::no_such_key(key))
}

async fn get_object_tagging(state: &AppState, bucket: &str, key: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let meta = object_for_tagging(state, bucket, key, ctx, false).await?;
    let mut resp = xml_ok(tags_xml(&meta.tags));
    if let Some(vid) = &meta.version_id {
        if let Ok(v) = vid.parse() {
            resp.headers_mut().insert("x-amz-version-id", v);
        }
    }
    Ok(resp)
}

async fn put_object_tagging(state: &AppState, bucket: &str, key: &str, ctx: &Ctx, req: Request) -> Result<Response, S3Error> {
    let meta = object_for_tagging(state, bucket, key, ctx, true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let tags = parse_tags_xml(&String::from_utf8_lossy(&body))?;
    sqlx::query("UPDATE objects SET tags=$1 WHERE bucket=$2 AND key=$3")
        .bind(&tags).bind(bucket).bind(key).execute(&state.db).await?;
    if let Some(vid) = &meta.version_id {
        let _ = sqlx::query("UPDATE object_versions SET tags=$1 WHERE bucket=$2 AND key=$3 AND version_id=$4")
            .bind(&tags).bind(bucket).bind(key).bind(vid).execute(&state.db).await;
    }
    state.invalidate_object(bucket, key).await;
    state.audit("object_tags_put", &format!("{}/{}", bucket, key), "s3");
    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
}

async fn delete_object_tagging(state: &AppState, bucket: &str, key: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    object_for_tagging(state, bucket, key, ctx, true).await?;
    sqlx::query("UPDATE objects SET tags='{}'::jsonb WHERE bucket=$1 AND key=$2")
        .bind(bucket).bind(key).execute(&state.db).await?;
    state.invalidate_object(bucket, key).await;
    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
}

fn cors_xml(cors: &serde_json::Value) -> String {
    let mut out = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><CORSConfiguration xmlns=\"{}\">",
        XMLNS
    );
    if let Some(rules) = cors.as_array() {
        for rule in rules {
            out.push_str("<CORSRule>");
            let emit = |out: &mut String, field: &str, tag: &str| {
                if let Some(items) = rule.get(field).and_then(|v| v.as_array()) {
                    for item in items {
                        if let Some(v) = item.as_str() {
                            out.push_str(&format!("<{tag}>{}</{tag}>", util::xml_escape(v), tag = tag));
                        }
                    }
                }
            };
            emit(&mut out, "allowed_origins", "AllowedOrigin");
            emit(&mut out, "allowed_methods", "AllowedMethod");
            emit(&mut out, "allowed_headers", "AllowedHeader");
            emit(&mut out, "expose_headers", "ExposeHeader");
            if let Some(age) = rule.get("max_age_secs").and_then(|v| v.as_i64()) {
                out.push_str(&format!("<MaxAgeSeconds>{}</MaxAgeSeconds>", age));
            }
            out.push_str("</CORSRule>");
        }
    }
    out.push_str("</CORSConfiguration>");
    out
}

fn parse_cors_xml(xml: &str) -> Result<serde_json::Value, S3Error> {
    let collect = |block: &str, tag: &str| -> Vec<String> {
        let mut out = Vec::new();
        let open = format!("<{}>", tag);
        let close = format!("</{}>", tag);
        let mut rest = block;
        while let Some(start) = rest.find(&open) {
            let after = &rest[start + open.len()..];
            let Some(end) = after.find(&close) else { break };
            out.push(util::xml_unescape(after[..end].trim()));
            rest = &after[end + close.len()..];
        }
        out
    };
    let mut rules = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<CORSRule>") {
        let after = &rest[start + 10..];
        let Some(end) = after.find("</CORSRule>") else { break };
        let block = &after[..end];
        rest = &after[end + 11..];
        let origins = collect(block, "AllowedOrigin");
        let methods = collect(block, "AllowedMethod");
        if origins.is_empty() || methods.is_empty() {
            return Err(S3Error::new(400, "MalformedXML", "CORSRule needs AllowedOrigin and AllowedMethod"));
        }
        rules.push(json!({
            "allowed_origins": origins,
            "allowed_methods": methods.iter().map(|m| m.to_ascii_uppercase()).collect::<Vec<_>>(),
            "allowed_headers": collect(block, "AllowedHeader"),
            "expose_headers": collect(block, "ExposeHeader"),
            "max_age_secs": extract_tag(block, "MaxAgeSeconds")
                .and_then(|v| v.trim().parse::<i64>().ok()).unwrap_or(3600).clamp(0, 86400),
        }));
    }
    if rules.is_empty() {
        return Err(S3Error::new(400, "MalformedXML", "CORSConfiguration must contain at least one CORSRule"));
    }
    Ok(serde_json::Value::Array(rules))
}

async fn get_cors(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetBucketCORS", false).await?;
    match info.cors {
        Some(cors) => Ok(xml_ok(cors_xml(&cors))),
        None => Err(S3Error::new(404, "NoSuchCORSConfiguration", "The CORS configuration does not exist")),
    }
}

async fn put_cors(state: &AppState, bucket: &str, ctx: &Ctx, req: Request) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutBucketCORS", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let cors = parse_cors_xml(&String::from_utf8_lossy(&body))?;
    sqlx::query("UPDATE buckets SET cors=$1 WHERE name=$2")
        .bind(&cors).bind(bucket).execute(&state.db).await?;
    state.audit("bucket_cors_put", bucket, "s3");
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn delete_bucket_json(state: &AppState, bucket: &str, ctx: &Ctx, column: &str) -> Result<Response, S3Error> {
    let action = match column {
        "logging" => "s3:PutBucketLogging",
        "website" => "s3:PutBucketWebsite",
        _ => "s3:PutBucketCORS",
    };
    authorize_management(state, ctx, bucket, action, true).await?;
    // column is a fixed internal literal ("cors" | "website" | "logging").
    sqlx::query(&format!("UPDATE buckets SET {}=NULL WHERE name=$1", column))
        .bind(bucket).execute(&state.db).await?;
    Ok(Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap())
}

async fn get_bucket_logging(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetBucketLogging", false).await?;
    let enabled = info
        .logging
        .as_ref()
        .and_then(|cfg| {
            if cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                let target = cfg.get("target_bucket").and_then(|v| v.as_str()).unwrap_or("");
                if target.is_empty() {
                    None
                } else {
                    Some((
                        target.to_string(),
                        cfg.get("target_prefix").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    ))
                }
            } else {
                None
            }
        });
    let inner = match enabled {
        Some((target, prefix)) => format!(
            "<LoggingEnabled><TargetBucket>{}</TargetBucket><TargetPrefix>{}</TargetPrefix></LoggingEnabled>",
            util::xml_escape(&target),
            util::xml_escape(&prefix)
        ),
        None => String::new(),
    };
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><BucketLoggingStatus xmlns=\"{}\">{}</BucketLoggingStatus>",
        XMLNS, inner
    )))
}

async fn put_bucket_logging(
    state: &AppState,
    bucket: &str,
    ctx: &Ctx,
    req: Request,
) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutBucketLogging", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let target = extract_tag(&text, "TargetBucket")
        .map(|v| util::xml_unescape(v.trim()))
        .unwrap_or_default();
    let prefix = extract_tag(&text, "TargetPrefix")
        .map(|v| util::xml_unescape(v.trim()))
        .unwrap_or_default();
    if target.is_empty() {
        sqlx::query("UPDATE buckets SET logging=NULL WHERE name=$1")
            .bind(bucket)
            .execute(&state.db)
            .await?;
        state.audit("bucket_logging_put", bucket, "disabled");
        return Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap());
    }
    if !util::valid_bucket_name(&target) {
        return Err(S3Error::invalid_argument("TargetBucket is not a valid bucket name"));
    }
    if prefix.contains("..") {
        return Err(S3Error::invalid_argument("TargetPrefix must not contain .."));
    }
    let target_info = state
        .get_bucket(&target)
        .await?
        .ok_or_else(|| S3Error::invalid_argument("TargetBucket does not exist"))?;
    if let Some(p) = &ctx.principal {
        if !p.is_admin() && target_info.owner_id != p.user_id {
            return Err(S3Error::access_denied(
                "Access Denied: logging target bucket is not owned by you",
            ));
        }
    }
    let cfg = json!({
        "enabled": true,
        "target_bucket": target,
        "target_prefix": prefix.trim_start_matches('/'),
    });
    sqlx::query("UPDATE buckets SET logging=$1 WHERE name=$2")
        .bind(&cfg)
        .bind(bucket)
        .execute(&state.db)
        .await?;
    state.audit("bucket_logging_put", bucket, format!("{}/{}", target, prefix).as_str());
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn get_website(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetBucketWebsite", false).await?;
    match info.website {
        Some(site) => {
            let index = site.get("index").and_then(|v| v.as_str()).unwrap_or("index.html");
            let error = site.get("error").and_then(|v| v.as_str()).unwrap_or("");
            let error_xml = if error.is_empty() {
                String::new()
            } else {
                format!("<ErrorDocument><Key>{}</Key></ErrorDocument>", util::xml_escape(error))
            };
            Ok(xml_ok(format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><WebsiteConfiguration xmlns=\"{}\"><IndexDocument><Suffix>{}</Suffix></IndexDocument>{}</WebsiteConfiguration>",
                XMLNS, util::xml_escape(index), error_xml
            )))
        }
        None => Err(S3Error::new(404, "NoSuchWebsiteConfiguration", "The website configuration does not exist")),
    }
}

async fn put_website(state: &AppState, bucket: &str, ctx: &Ctx, req: Request) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutBucketWebsite", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let index = extract_tag(&text, "IndexDocument")
        .and_then(|d| extract_tag(&d, "Suffix"))
        .map(|v| util::xml_unescape(v.trim()))
        .filter(|v| !v.is_empty())
        .ok_or_else(|| S3Error::new(400, "MalformedXML", "IndexDocument/Suffix is required"))?;
    let error = extract_tag(&text, "ErrorDocument")
        .and_then(|d| extract_tag(&d, "Key"))
        .map(|v| util::xml_unescape(v.trim()))
        .unwrap_or_default();
    let site = json!({"enabled": true, "index": index, "error": error});
    sqlx::query("UPDATE buckets SET website=$1 WHERE name=$2")
        .bind(&site).bind(bucket).execute(&state.db).await?;
    state.audit("bucket_website_put", bucket, "s3");
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

fn notification_events_and_filter(cfg: &serde_json::Value) -> (String, String) {
    let events = cfg
        .get("events")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>())
        .unwrap_or_default();
    let mut event_xml = String::new();
    for ev in &events {
        let name = match *ev {
            "put" => "s3:ObjectCreated:*".to_string(),
            "delete" => "s3:ObjectRemoved:*".to_string(),
            other => other.to_string(),
        };
        event_xml.push_str(&format!("<Event>{}</Event>", util::xml_escape(&name)));
    }
    let prefix = cfg.get("prefix").and_then(|v| v.as_str()).unwrap_or("");
    let suffix = cfg.get("suffix").and_then(|v| v.as_str()).unwrap_or("");
    let mut rules = String::new();
    if !prefix.is_empty() {
        rules.push_str(&format!(
            "<FilterRule><Name>prefix</Name><Value>{}</Value></FilterRule>",
            util::xml_escape(prefix)
        ));
    }
    if !suffix.is_empty() {
        rules.push_str(&format!(
            "<FilterRule><Name>suffix</Name><Value>{}</Value></FilterRule>",
            util::xml_escape(suffix)
        ));
    }
    let filter = if rules.is_empty() {
        String::new()
    } else {
        format!("<Filter><S3Key>{}</S3Key></Filter>", rules)
    };
    (event_xml, filter)
}

async fn get_notification(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetBucketNotification", false).await?;
    let Some(cfg) = info.notification else {
        return Ok(xml_ok(format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><NotificationConfiguration xmlns=\"{}\"></NotificationConfiguration>",
            XMLNS
        )));
    };
    let target_type = cfg
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("webhook")
        .to_ascii_lowercase();
    let (event_xml, filter) = notification_events_and_filter(&cfg);
    let body = match target_type.as_str() {
        "redis" => {
            let channel = cfg.get("channel").and_then(|v| v.as_str()).unwrap_or("");
            if channel.is_empty() {
                String::new()
            } else {
                format!(
                    "<RedisConfiguration><Id>vaultine-redis</Id><Channel>{}</Channel>{}{}</RedisConfiguration>",
                    util::xml_escape(channel),
                    event_xml,
                    filter
                )
            }
        }
        "log" => format!(
            "<LogConfiguration><Id>vaultine-log</Id>{}{}</LogConfiguration>",
            event_xml, filter
        ),
        _ => {
            let url = cfg.get("url").and_then(|v| v.as_str()).unwrap_or("");
            if url.is_empty() {
                String::new()
            } else {
                format!(
                    "<WebhookConfiguration><Id>vaultine-webhook</Id><Endpoint>{}</Endpoint>{}{}</WebhookConfiguration>",
                    util::xml_escape(url),
                    event_xml,
                    filter
                )
            }
        }
    };
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><NotificationConfiguration xmlns=\"{}\">{}</NotificationConfiguration>",
        XMLNS, body
    )))
}

async fn put_notification(
    state: &AppState,
    bucket: &str,
    ctx: &Ctx,
    req: Request,
) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:PutBucketNotification", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let mut events: Vec<String> = Vec::new();
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("<Event>") {
        let after = &rest[start + 7..];
        let Some(end) = after.find("</Event>") else { break };
        let ev = after[..end].trim();
        if ev.contains("ObjectCreated") || ev == "put" {
            if !events.iter().any(|e| e == "put") {
                events.push("put".to_string());
            }
        } else if ev.contains("ObjectRemoved") || ev == "delete" {
            if !events.iter().any(|e| e == "delete") {
                events.push("delete".to_string());
            }
        }
        rest = &after[end + 8..];
    }
    if events.is_empty() {
        events = vec!["put".to_string(), "delete".to_string()];
    }
    let mut prefix = String::new();
    let mut suffix = String::new();
    let mut rules = text.as_ref();
    while let Some(start) = rules.find("<FilterRule>") {
        let after = &rules[start + 12..];
        let Some(end) = after.find("</FilterRule>") else { break };
        let rule_block = &after[..end];
        let name = extract_tag(rule_block, "Name").unwrap_or_default();
        let value = extract_tag(rule_block, "Value")
            .map(|v| util::xml_unescape(v.trim()))
            .unwrap_or_default();
        match name.trim() {
            "prefix" => prefix = value,
            "suffix" => suffix = value,
            _ => {}
        }
        rules = &after[end + 13..];
    }
    let existing_secret = info
        .notification
        .as_ref()
        .and_then(|n| n.get("secret_encrypted").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    let is_redis = text.contains("<RedisConfiguration")
        || (text.contains("<Channel>") && !text.contains("<WebhookConfiguration"));
    let is_log = text.contains("<LogConfiguration");
    let cfg = if is_redis {
        let channel = extract_tag(&text, "Channel")
            .map(|v| util::xml_unescape(v.trim()))
            .unwrap_or_default();
        if channel.is_empty() {
            return Err(S3Error::invalid_argument("RedisConfiguration Channel is required"));
        }
        json!({"type": "redis", "channel": channel, "events": events, "prefix": prefix, "suffix": suffix})
    } else if is_log {
        json!({"type": "log", "events": events, "prefix": prefix, "suffix": suffix})
    } else {
        let url = extract_tag(&text, "Endpoint")
            .or_else(|| extract_tag(&text, "Webhook"))
            .map(|v| util::xml_unescape(v.trim()))
            .unwrap_or_default();
        if url.is_empty() {
            sqlx::query("UPDATE buckets SET notification=NULL WHERE name=$1")
                .bind(bucket)
                .execute(&state.db)
                .await?;
            state.audit("bucket_notification_put", bucket, "disabled");
            return Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap());
        }
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err(S3Error::invalid_argument("notification Endpoint must start with http:// or https://"));
        }
        let mut cfg = json!({"type": "webhook", "url": url, "events": events, "prefix": prefix, "suffix": suffix});
        if !existing_secret.is_empty() {
            cfg["secret_encrypted"] = json!(existing_secret);
        }
        cfg
    };
    sqlx::query("UPDATE buckets SET notification=$1 WHERE name=$2")
        .bind(&cfg)
        .bind(bucket)
        .execute(&state.db)
        .await?;
    state.audit(
        "bucket_notification_put",
        bucket,
        cfg.get("type").and_then(|v| v.as_str()).unwrap_or("webhook"),
    );
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn get_object_lock_config(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetBucketObjectLockConfiguration", false).await?;
    match info.object_lock_days {
        Some(days) if days > 0 => Ok(xml_ok(format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ObjectLockConfiguration xmlns=\"{}\"><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>GOVERNANCE</Mode><Days>{}</Days></DefaultRetention></Rule></ObjectLockConfiguration>",
            XMLNS, days
        ))),
        _ => Err(S3Error::new(404, "ObjectLockConfigurationNotFoundError", "Object Lock configuration does not exist for this bucket")),
    }
}

async fn put_object_lock_config(state: &AppState, bucket: &str, ctx: &Ctx, req: Request) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutBucketObjectLockConfiguration", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let days: i32 = extract_tag(&text, "Days")
        .and_then(|v| v.trim().parse().ok())
        .filter(|d| (0..=36500).contains(d))
        .ok_or_else(|| S3Error::invalid_argument("DefaultRetention Days is required"))?;
    let stored = if days > 0 { Some(days) } else { None };
    sqlx::query("UPDATE buckets SET object_lock_days=$1 WHERE name=$2")
        .bind(stored).bind(bucket).execute(&state.db).await?;
    state.audit("bucket_object_lock_put", bucket, &format!("{} days", days));
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn get_legal_hold(state: &AppState, bucket: &str, key: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let meta = object_for_tagging(state, bucket, key, ctx, false).await?;
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><LegalHold xmlns=\"{}\"><Status>{}</Status></LegalHold>",
        XMLNS,
        if meta.legal_hold { "ON" } else { "OFF" }
    )))
}

async fn put_legal_hold(state: &AppState, bucket: &str, key: &str, ctx: &Ctx, req: Request) -> Result<Response, S3Error> {
    object_for_tagging(state, bucket, key, ctx, true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let status = extract_tag(&String::from_utf8_lossy(&body), "Status")
        .map(|v| v.trim().to_ascii_uppercase())
        .unwrap_or_default();
    let hold = match status.as_str() {
        "ON" => true,
        "OFF" => false,
        _ => return Err(S3Error::invalid_argument("LegalHold Status must be ON or OFF")),
    };
    sqlx::query("UPDATE objects SET legal_hold=$1 WHERE bucket=$2 AND key=$3")
        .bind(hold).bind(bucket).bind(key).execute(&state.db).await?;
    let _ = sqlx::query(
        "UPDATE object_versions SET legal_hold=$1 WHERE bucket=$2 AND key=$3 \
         AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
    )
    .bind(hold).bind(bucket).bind(key).execute(&state.db).await;
    state.invalidate_object(bucket, key).await;
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn get_retention(state: &AppState, bucket: &str, key: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let meta = object_for_tagging(state, bucket, key, ctx, false).await?;
    match meta.retain_until {
        Some(retain) => Ok(xml_ok(format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Retention xmlns=\"{}\"><Mode>GOVERNANCE</Mode><RetainUntilDate>{}</RetainUntilDate></Retention>",
            XMLNS,
            util::iso8601(retain)
        ))),
        None => Err(S3Error::new(404, "NoSuchObjectLockConfiguration", "The specified object does not have a retention configuration")),
    }
}

async fn put_retention(state: &AppState, bucket: &str, key: &str, ctx: &Ctx, req: Request) -> Result<Response, S3Error> {
    let meta = object_for_tagging(state, bucket, key, ctx, true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let raw = extract_tag(&text, "RetainUntilDate")
        .ok_or_else(|| S3Error::invalid_argument("RetainUntilDate is required"))?;
    let retain = chrono::DateTime::parse_from_rfc3339(raw.trim())
        .map(|dt| dt.with_timezone(&chrono::Utc))
        .map_err(|_| S3Error::invalid_argument("RetainUntilDate must be RFC3339"))?;
    if meta.is_locked() {
        let extends = meta.retain_until.map(|cur| retain >= cur).unwrap_or(false);
        if !extends {
            return Err(S3Error::new(403, "ObjectLocked", "retention can only be extended while locked"));
        }
    }
    sqlx::query("UPDATE objects SET retain_until=$1 WHERE bucket=$2 AND key=$3")
        .bind(retain).bind(bucket).bind(key).execute(&state.db).await?;
    let _ = sqlx::query(
        "UPDATE object_versions SET retain_until=$1 WHERE bucket=$2 AND key=$3 \
         AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
    )
    .bind(retain).bind(bucket).bind(key).execute(&state.db).await;
    state.invalidate_object(bucket, key).await;
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn get_encryption(state: &AppState, bucket: &str, ctx: &Ctx) -> Result<Response, S3Error> {
    let info = authorize_management(state, ctx, bucket, "s3:GetEncryptionConfiguration", false).await?;
    if info.encryption {
        Ok(xml_ok(format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ServerSideEncryptionConfiguration xmlns=\"{}\"><Rule><ApplyServerSideEncryptionByDefault><SSEAlgorithm>AES256</SSEAlgorithm></ApplyServerSideEncryptionByDefault></Rule></ServerSideEncryptionConfiguration>",
            XMLNS
        )))
    } else {
        Err(S3Error::new(404, "ServerSideEncryptionConfigurationNotFoundError", "The server side encryption configuration was not found"))
    }
}

async fn put_encryption(state: &AppState, bucket: &str, ctx: &Ctx, req: Request) -> Result<Response, S3Error> {
    authorize_management(state, ctx, bucket, "s3:PutEncryptionConfiguration", true).await?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let algo = extract_tag(&text, "SSEAlgorithm")
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    if !algo.eq_ignore_ascii_case("AES256") {
        return Err(S3Error::invalid_argument("only AES256 (SSE-S3) is supported"));
    }
    state.ensure_sse_key().await?;
    sqlx::query("UPDATE buckets SET encryption=true WHERE name=$1")
        .bind(bucket).execute(&state.db).await?;
    state.audit("bucket_encryption_put", bucket, "AES256");
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

// ---------- UploadPartCopy ----------

async fn upload_part_copy(
    state: &AppState,
    bucket: &str,
    _key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
    upload_id: &str,
    part_number: i32,
) -> Result<Response, S3Error> {
    let source = headers
        .get("x-amz-copy-source")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_start_matches('/')
        .to_string();
    let (source_path, source_version) = match source.split_once('?') {
        Some((p, q)) => {
            let vid = q
                .split('&')
                .find_map(|pair| pair.strip_prefix("versionId="))
                .map(|v| util::percent_decode(v, true));
            (p.to_string(), vid)
        }
        None => (source.clone(), None),
    };
    let (src_bucket, src_key_raw) = source_path
        .split_once('/')
        .ok_or_else(|| S3Error::invalid_argument("invalid x-amz-copy-source"))?;
    let src_bucket = util::percent_decode(src_bucket, false);
    let src_key = src_key_raw
        .split('/')
        .map(|seg| util::percent_decode(seg, false))
        .collect::<Vec<_>>()
        .join("/");
    authorize(state, ctx, &src_bucket, "s3:GetObject", Some(&src_key), false).await?;
    // Uncached row below: copy-source conditions must see the current ETag.
    let src = match &source_version {
        Some(vid) => state
            .get_object_version(&src_bucket, &src_key, vid)
            .await?
            .filter(|m| !m.is_delete_marker)
            .ok_or_else(|| S3Error::no_such_key(&src_key))?,
        None => state
            .get_object_row(&src_bucket, &src_key)
            .await?
            .filter(|m| !m.is_delete_marker)
            .ok_or_else(|| S3Error::no_such_key(&src_key))?,
    };
    check_copy_source_conditions(headers, &src)?;
    if src.is_glacier_locked() {
        return Err(S3Error::new(
            403,
            "InvalidObjectState",
            "The operation is not valid for the source object's storage class (GLACIER, not restored)",
        ));
    }
    let range = headers
        .get("x-amz-copy-source-range")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_range(v, src.size));
    if headers.contains_key("x-amz-copy-source-range") && range.is_none() {
        return Err(S3Error::new(416, "InvalidObjectState", "The requested copy-source range is not satisfiable"));
    }
    // Materialize the (decrypted) range into the part file.
    tokio::fs::create_dir_all(state.tmp_dir()).await?;
    let tmp_path = state.tmp_dir().join(format!("partcopy-{}.tmp", util::random_hex(16)));
    let (size, etag) = {
        use futures::StreamExt as _;
        use md5::Digest as _;
        use tokio::io::AsyncWriteExt as _;
        let mut out = tokio::fs::File::create(&tmp_path).await?;
        let mut hasher = md5::Md5::new();
        let mut size: i64 = 0;
        let mut stream = state.object_body_stream(&src, range).await?;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            hasher.update(&chunk);
            size += chunk.len() as i64;
            out.write_all(&chunk).await?;
        }
        out.flush().await?;
        (size, hex::encode(hasher.finalize()))
    };
    let dir = state.upload_tmp_dir(upload_id);
    tokio::fs::create_dir_all(&dir).await?;
    let part_path = dir.join(format!("{}.part", part_number));
    if tokio::fs::rename(&tmp_path, &part_path).await.is_err() {
        tokio::fs::copy(&tmp_path, &part_path).await?;
        let _ = tokio::fs::remove_file(&tmp_path).await;
    }
    let rel = format!("tmp/uploads/{}/{}.part", upload_id, part_number);
    sqlx::query(
        "INSERT INTO multipart_parts(upload_id,part_number,etag,size,storage_path) VALUES($1,$2,$3,$4,$5) \
         ON CONFLICT(upload_id,part_number) DO UPDATE SET etag=EXCLUDED.etag,size=EXCLUDED.size,storage_path=EXCLUDED.storage_path,created_at=now()",
    )
    .bind(upload_id)
    .bind(part_number)
    .bind(&etag)
    .bind(size)
    .bind(&rel)
    .execute(&state.db)
    .await?;
    let _ = bucket;
    let mut resp = xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><CopyPartResult xmlns=\"{}\"><LastModified>{}</LastModified><ETag>\"{}\"</ETag></CopyPartResult>",
        XMLNS,
        util::iso8601(chrono::Utc::now()),
        util::xml_escape(&etag)
    ));
    if let Some(svid) = &src.version_id {
        if let Ok(v) = svid.parse() {
            resp.headers_mut().insert("x-amz-copy-source-version-id", v);
        }
    }
    Ok(resp)
}


// ---------- object ACL / restore / select ----------

fn acl_xml(owner: &str, acl: &str) -> String {
    let owner = if owner.is_empty() { "admin" } else { owner };
    let mut grants = format!(
        "<Grant><Grantee xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\" xsi:type=\"CanonicalUser\"><ID>{}</ID><DisplayName>{}</DisplayName></Grantee><Permission>FULL_CONTROL</Permission></Grant>",
        util::xml_escape(owner),
        util::xml_escape(owner)
    );
    let all_users = |permission: &str| {
        format!(
            "<Grant><Grantee xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\" xsi:type=\"Group\"><URI>http://acs.amazonaws.com/groups/global/AllUsers</URI></Grantee><Permission>{}</Permission></Grant>",
            permission
        )
    };
    match acl {
        "public-read" => grants.push_str(&all_users("READ")),
        "public-read-write" => {
            grants.push_str(&all_users("READ"));
            grants.push_str(&all_users("WRITE"));
        }
        _ => {}
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><AccessControlPolicy xmlns=\"{}\"><Owner><ID>{}</ID><DisplayName>{}</DisplayName></Owner><AccessControlList>{}</AccessControlList></AccessControlPolicy>",
        XMLNS,
        util::xml_escape(owner),
        util::xml_escape(owner),
        grants
    )
}

async fn get_object_acl(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
) -> Result<Response, S3Error> {
    let info = authorize(state, ctx, bucket, "s3:GetObjectAcl", Some(key), false).await?;
    let meta = state
        .get_object_meta(bucket, key)
        .await?
        .ok_or_else(|| S3Error::no_such_key(key))?;
    Ok(xml_ok(acl_xml(&info.owner_name, &meta.acl)))
}

async fn put_object_acl(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    headers: &HeaderMap,
    req: Request,
) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:PutObjectAcl", Some(key), true).await?;
    state
        .get_object_meta(bucket, key)
        .await?
        .ok_or_else(|| S3Error::no_such_key(key))?;
    let acl = match acl_header(headers)? {
        Some(a) => a,
        None => {
            // Basic AccessControlPolicy XML: AllUsers READ/WRITE grants.
            let body = read_body(req, 1024 * 1024).await?;
            let text = String::from_utf8_lossy(&body);
            let mut read = false;
            let mut write = false;
            let mut rest = text.as_ref();
            while let Some(start) = rest.find("<Grant>") {
                let after = &rest[start + 7..];
                let Some(end) = after.find("</Grant>") else { break };
                let block = &after[..end];
                if block.contains("groups/global/AllUsers") {
                    match extract_tag(block, "Permission")
                        .map(|v| v.trim().to_ascii_uppercase())
                        .as_deref()
                    {
                        Some("READ") => read = true,
                        Some("WRITE") => write = true,
                        Some("FULL_CONTROL") => {
                            read = true;
                            write = true;
                        }
                        _ => {}
                    }
                }
                rest = &after[end + 8..];
            }
            match (read, write) {
                (true, true) => "public-read-write".to_string(),
                (true, false) => "public-read".to_string(),
                _ => "private".to_string(),
            }
        }
    };
    sqlx::query("UPDATE objects SET acl=$1 WHERE bucket=$2 AND key=$3")
        .bind(&acl).bind(bucket).bind(key).execute(&state.db).await?;
    let _ = sqlx::query(
        "UPDATE object_versions SET acl=$1 WHERE bucket=$2 AND key=$3 \
         AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
    )
    .bind(&acl).bind(bucket).bind(key).execute(&state.db).await;
    state.invalidate_object(bucket, key).await;
    state.audit("object_acl_put", &format!("{}/{}", bucket, key), &acl);
    Ok(Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap())
}

async fn restore_object(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    req: Request,
) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:RestoreObject", Some(key), true).await?;
    let meta = state
        .get_object_meta(bucket, key)
        .await?
        .ok_or_else(|| S3Error::no_such_key(key))?;
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let days: i64 = extract_tag(&text, "Days")
        .and_then(|v| v.trim().parse().ok())
        .filter(|d| (1..=3650).contains(d))
        .ok_or_else(|| S3Error::invalid_argument("RestoreRequest Days must be 1-3650"))?;
    let until = chrono::Utc::now() + chrono::Duration::days(days);
    sqlx::query("UPDATE objects SET restore_until=$1 WHERE bucket=$2 AND key=$3")
        .bind(until).bind(bucket).bind(key).execute(&state.db).await?;
    let _ = sqlx::query(
        "UPDATE object_versions SET restore_until=$1 WHERE bucket=$2 AND key=$3 \
         AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
    )
    .bind(until).bind(bucket).bind(key).execute(&state.db).await;
    state.invalidate_object(bucket, key).await;
    state.audit("object_restore", &format!("{}/{}", bucket, key), &format!("{} days", days));
    let _ = meta;
    Ok(Response::builder()
        .status(StatusCode::ACCEPTED)
        .header(
            "x-amz-restore",
            format!(
                "ongoing-request=\"false\", expiry-date=\"{}\"",
                util::http_date(until)
            ),
        )
        .body(Body::empty())
        .unwrap())
}

/// Basic S3 Select: parses <Expression> from SelectObjectContentRequest
/// and answers with a plain XML result document (not the AWS event-stream
/// framing): <SelectObjectContentResult><Columns/><Rows><Row><Col/>...
async fn select_object(
    state: &AppState,
    bucket: &str,
    key: &str,
    ctx: &Ctx,
    req: Request,
) -> Result<Response, S3Error> {
    authorize(state, ctx, bucket, "s3:GetObject", Some(key), false).await?;
    let meta = state
        .get_object_meta(bucket, key)
        .await?
        .ok_or_else(|| S3Error::no_such_key(key))?;
    if meta.is_glacier_locked() {
        return Err(S3Error::new(
            403,
            "InvalidObjectState",
            "The operation is not valid for the object's storage class (GLACIER, not restored)",
        ));
    }
    if meta.size > 64 * 1024 * 1024 {
        return Err(S3Error::invalid_argument("object too large for select (max 64MB)"));
    }
    let body = read_body(req, 1024 * 1024).await?;
    let text = String::from_utf8_lossy(&body);
    let expression = extract_tag(&text, "Expression")
        .map(|v| util::xml_unescape(v.trim()))
        .filter(|v| !v.is_empty())
        .ok_or_else(|| S3Error::invalid_argument("SelectObjectContentRequest Expression is required"))?;
    let delimiter = extract_tag(&text, "FieldDelimiter")
        .map(|v| util::xml_unescape(v.trim()))
        .and_then(|s| match s.as_str() {
            "\\t" => Some('\t'),
            "\\n" => Some('\n'),
            _ => s.chars().next(),
        });
    let header = match extract_tag(&text, "FileHeaderInfo")
        .map(|v| v.trim().to_ascii_uppercase())
        .as_deref()
    {
        Some("USE") => Some(true),
        Some("IGNORE") | Some("NONE") => Some(false),
        _ => None,
    };
    let opts = store::SelectOptions {
        delimiter,
        header,
        format: None,
    };
    let data = crate::api::read_object_bytes(state, &meta).await?;
    let result = store::execute_select_with(
        &data,
        &meta.key,
        &meta.content_type,
        &expression,
        &opts,
    )
    .map_err(|msg| S3Error::invalid_argument(&msg))?;
    state.audit(
        "object_select",
        &format!("{}/{}", bucket, key),
        &format!("{} rows (s3)", result.rows.len()),
    );
    let columns: String = result
        .columns
        .iter()
        .map(|c| format!("<Column>{}</Column>", util::xml_escape(c)))
        .collect();
    let mut rows = String::new();
    for row in &result.rows {
        rows.push_str("<Row>");
        for cell in row {
            let value = match cell {
                serde_json::Value::String(s) => s.clone(),
                serde_json::Value::Null => String::new(),
                other => other.to_string(),
            };
            rows.push_str(&format!("<Col>{}</Col>", util::xml_escape(&value)));
        }
        rows.push_str("</Row>");
    }
    Ok(xml_ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><SelectObjectContentResult xmlns=\"{}\"><Columns>{}</Columns><Rows>{}</Rows><RowCount>{}</RowCount><Truncated>{}</Truncated></SelectObjectContentResult>",
        XMLNS,
        columns,
        rows,
        result.rows.len(),
        result.truncated
    )))
}
