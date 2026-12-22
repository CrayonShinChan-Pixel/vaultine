//! Third batch of backend features: image thumbnail/transform/EXIF,
//! online text editing, recycle retention, integrity check, external
//! incremental backup, zip restore, SSE key rotation, batch jobs,
//! replication status, notification retry queue, health detail, log
//! buffer view, update check and Prometheus metrics.
//!
//! Handlers are mounted in main.rs inside the authenticated router
//! (except /metrics, which is public).

use crate::api::{self, err, ok};
use crate::auth;
use crate::store::{self, AppState, ObjectMeta, UserInfo};
use crate::util;
use axum::body::Body;
use axum::extract::{Extension, Multipart, Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::Json;
use chrono::{DateTime, Utc};
use md5::{Digest as _, Md5};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::Row;
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::path::PathBuf;

const IMAGE_MAX_BYTES: i64 = 64 * 1024 * 1024;
const CONTENT_MAX_BYTES: usize = 2 * 1024 * 1024;
const ZIP_MAX_BYTES: i64 = 512 * 1024 * 1024;

fn admin_or_err(user: &UserInfo) -> Result<(), Response> {
    api::require_admin(user)
}

async fn decrypt_setting_secret(state: &AppState, key: &str) -> Option<String> {
    let stored = state.get_setting(key).await.unwrap_or_default();
    if stored.is_empty() {
        None
    } else {
        auth::decrypt_secret(&state.master_key, &stored)
    }
}

fn decrypt_row_secret(state: &AppState, row: &sqlx::postgres::PgRow) -> Option<String> {
    let stored: String = row
        .try_get::<Option<String>, _>("secret_encrypted")
        .ok()
        .flatten()
        .unwrap_or_default();
    if stored.is_empty() {
        None
    } else {
        auth::decrypt_secret(&state.master_key, &stored)
    }
}

async fn live_meta(
    state: &AppState,
    user: &UserInfo,
    bucket: &str,
    key: &str,
    action: &str,
) -> Result<ObjectMeta, Response> {
    api::authorize_bucket_action(state, user, bucket, action, Some(key)).await?;
    match state.get_object_meta(bucket, key).await {
        Ok(Some(m)) => {
            if m.is_glacier_locked() {
                Err(api::glacier_err(&m))
            } else {
                Ok(m)
            }
        }
        Ok(None) => Err(err(StatusCode::NOT_FOUND, "object not found")),
        Err(e) => Err(api::db_err(e)),
    }
}

async fn write_temp_bytes(state: &AppState, bytes: &[u8]) -> anyhow::Result<PathBuf> {
    tokio::fs::create_dir_all(state.tmp_dir()).await?;
    let path = state
        .tmp_dir()
        .join(format!("extra-{}.tmp", util::random_hex(16)));
    tokio::fs::write(&path, bytes).await?;
    Ok(path)
}

/// Write bytes as an object through finalize (versioning/encryption/
/// replication/notification hooks all apply).
async fn finalize_bytes(
    state: &AppState,
    bucket: &str,
    key: &str,
    bytes: &[u8],
    content_type: &str,
    metadata: &Value,
    opts: &store::FinalizeOpts,
) -> anyhow::Result<ObjectMeta> {
    let tmp = write_temp_bytes(state, bytes).await?;
    let etag = hex::encode(Md5::digest(bytes));
    state
        .finalize_object_ex(
            bucket,
            key,
            &tmp,
            bytes.len() as i64,
            &etag,
            content_type,
            metadata,
            opts,
        )
        .await
}

async fn read_meta_bytes(state: &AppState, meta: &ObjectMeta) -> Result<Vec<u8>, Response> {
    api::read_object_bytes(state, meta)
        .await
        .map_err(api::any_err)
}

// ---------- 1. image thumbnail / transform / EXIF ----------

#[derive(Deserialize)]
pub struct ThumbQuery {
    key: String,
    w: Option<u32>,
}

pub async fn thumbnail(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<ThumbQuery>,
) -> Response {
    if q.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    let w = q.w.unwrap_or(320).clamp(16, 2048);
    let meta = match live_meta(&state, &user, &name, &q.key, "s3:GetObject").await {
        Ok(m) => m,
        Err(r) => return r,
    };
    if meta.size > IMAGE_MAX_BYTES {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "image too large for thumbnail (max 64MB)");
    }
    // PNG sources keep PNG (alpha); everything else becomes JPEG.
    let is_png = meta.content_type.contains("png")
        || q.key.to_ascii_lowercase().ends_with(".png");
    let (ext, content_type) = if is_png {
        ("png", "image/png")
    } else {
        ("jpg", "image/jpeg")
    };
    let etag_clean: String = meta
        .etag
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    let cache_dir = state.data_dir.join("thumbs");
    let cache_path = cache_dir.join(format!("{}_{}.{}", etag_clean, w, ext));
    if let Ok(bytes) = tokio::fs::read(&cache_path).await {
        if !bytes.is_empty() {
            return image_response(bytes, content_type);
        }
    }
    let src = match read_meta_bytes(&state, &meta).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let rendered = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let img = image::load_from_memory(&src).map_err(|e| format!("decode image: {}", e))?;
        let (ow, oh) = (img.width(), img.height());
        let thumb = if ow > w {
            let nh = ((oh as u64 * w as u64) / ow as u64).max(1) as u32;
            img.resize(w, nh, image::imageops::FilterType::Triangle)
        } else {
            img
        };
        encode_image(&thumb, if is_png { image::ImageFormat::Png } else { image::ImageFormat::Jpeg }, 85)
    })
    .await;
    let bytes = match rendered {
        Ok(Ok(b)) => b,
        Ok(Err(msg)) => return err(StatusCode::BAD_REQUEST, &msg),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &format!("thumbnail task: {}", e)),
    };
    // Best-effort cache write (tmp + rename so readers never see halves).
    let _ = tokio::fs::create_dir_all(&cache_dir).await;
    let tmp = cache_dir.join(format!(".tmp-{}", util::random_hex(8)));
    if tokio::fs::write(&tmp, &bytes).await.is_ok() {
        let _ = tokio::fs::rename(&tmp, &cache_path).await;
    }
    image_response(bytes, content_type)
}

fn image_response(bytes: Vec<u8>, content_type: &str) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, "private, max-age=3600")
        .body(Body::from(bytes))
        .unwrap()
}

fn encode_image(
    img: &image::DynamicImage,
    format: image::ImageFormat,
    quality: u8,
) -> Result<Vec<u8>, String> {
    let mut out: Vec<u8> = Vec::new();
    match format {
        image::ImageFormat::Jpeg => {
            let rgb = img.to_rgb8();
            let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(
                Cursor::new(&mut out),
                quality.clamp(1, 100),
            );
            enc.encode_image(&rgb)
                .map_err(|e| format!("encode jpeg: {}", e))?;
        }
        _ => {
            img.write_to(&mut Cursor::new(&mut out), format)
                .map_err(|e| format!("encode image: {}", e))?;
        }
    }
    Ok(out)
}

fn format_content_type(format: image::ImageFormat) -> &'static str {
    match format {
        image::ImageFormat::Png => "image/png",
        image::ImageFormat::Jpeg => "image/jpeg",
        image::ImageFormat::Gif => "image/gif",
        image::ImageFormat::WebP => "image/webp",
        image::ImageFormat::Bmp => "image/bmp",
        _ => "application/octet-stream",
    }
}

#[derive(Deserialize)]
pub struct TransformReq {
    key: String,
    op: String,
    x: Option<u32>,
    y: Option<u32>,
    width: Option<u32>,
    height: Option<u32>,
    quality: Option<u8>,
    output_key: Option<String>,
    overwrite: Option<bool>,
}

pub async fn image_transform(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<TransformReq>,
) -> Response {
    if req.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    if !matches!(req.op.as_str(), "crop" | "compress" | "resize") {
        return err(StatusCode::BAD_REQUEST, "op must be crop, compress or resize");
    }
    let overwrite = req.overwrite.unwrap_or(false);
    let output_key = match &req.output_key {
        Some(k) if !k.is_empty() => k.clone(),
        _ if overwrite => req.key.clone(),
        _ => {
            // foo/bar.png -> foo/bar_transformed.png
            match req.key.rsplit_once('.') {
                Some((stem, ext)) if !stem.is_empty() && !ext.contains('/') => {
                    format!("{}_transformed.{}", stem, ext)
                }
                _ => format!("{}_transformed", req.key),
            }
        }
    };
    let meta = match live_meta(&state, &user, &name, &req.key, "s3:GetObject").await {
        Ok(m) => m,
        Err(r) => return r,
    };
    if let Err(r) = api::check_iam(&user, "s3:PutObject", &name, Some(&output_key)) {
        return r;
    }
    if meta.size > IMAGE_MAX_BYTES {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "image too large to transform (max 64MB)");
    }
    if !overwrite {
        match state.get_object_meta(&name, &output_key).await {
            Ok(Some(_)) => {
                return err(
                    StatusCode::CONFLICT,
                    "output_key already exists (set overwrite=true to replace)",
                )
            }
            Ok(None) => {}
            Err(e) => return api::db_err(e),
        }
    }
    let src = match read_meta_bytes(&state, &meta).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let (op, x, y, width, height, quality) = (
        req.op.clone(),
        req.x,
        req.y,
        req.width,
        req.height,
        req.quality,
    );
    let rendered = tokio::task::spawn_blocking(
        move || -> Result<(Vec<u8>, image::ImageFormat, u32, u32), String> {
            let format = image::guess_format(&src).unwrap_or(image::ImageFormat::Png);
            let img = image::load_from_memory(&src)
                .map_err(|e| format!("decode image: {}", e))?;
            if img.width() > 20000 || img.height() > 20000 {
                return Err("image dimensions too large (max 20000px)".to_string());
            }
            let out_img = match op.as_str() {
                "crop" => {
                    let (cx, cy) = (x.unwrap_or(0), y.unwrap_or(0));
                    let cw = width.ok_or("crop requires width")?;
                    let ch = height.ok_or("crop requires height")?;
                    if cw == 0 || ch == 0 || cx >= img.width() || cy >= img.height() {
                        return Err("crop rectangle is outside the image".to_string());
                    }
                    img.crop_imm(
                        cx,
                        cy,
                        cw.min(img.width() - cx),
                        ch.min(img.height() - cy),
                    )
                }
                "resize" => {
                    let (ow, oh) = (img.width(), img.height());
                    let (nw, nh) = match (width, height) {
                        (Some(w), Some(h)) => (w, h),
                        (Some(w), None) => (w, ((oh as u64 * w as u64) / ow as u64).max(1) as u32),
                        (None, Some(h)) => (((ow as u64 * h as u64) / oh as u64).max(1) as u32, h),
                        (None, None) => return Err("resize requires width and/or height".to_string()),
                    };
                    if nw == 0 || nh == 0 || nw > 20000 || nh > 20000 {
                        return Err("resize dimensions out of range".to_string());
                    }
                    img.resize_exact(nw, nh, image::imageops::FilterType::Triangle)
                }
                _ => {
                    // compress: optional downscale, then re-encode.
                    match width {
                        Some(w) if w > 0 && w < img.width() => {
                            let nh = ((img.height() as u64 * w as u64) / img.width() as u64)
                                .max(1) as u32;
                            img.resize(w, nh, image::imageops::FilterType::Triangle)
                        }
                        _ => img,
                    }
                }
            };
            // Keep the source format when we can encode it; GIF/BMP and
            // anything exotic become PNG (single frame).
            let out_format = match format {
                image::ImageFormat::Jpeg
                | image::ImageFormat::Png
                | image::ImageFormat::WebP
                | image::ImageFormat::Bmp => format,
                _ => image::ImageFormat::Png,
            };
            let q = quality.unwrap_or(if op == "compress" { 70 } else { 85 });
            let bytes = encode_image(&out_img, out_format, q)?;
            Ok((bytes, out_format, out_img.width(), out_img.height()))
        },
    )
    .await;
    let (bytes, format, out_w, out_h) = match rendered {
        Ok(Ok(v)) => v,
        Ok(Err(msg)) => return err(StatusCode::BAD_REQUEST, &msg),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &format!("transform task: {}", e)),
    };
    let content_type = format_content_type(format);
    match finalize_bytes(
        &state,
        &name,
        &output_key,
        &bytes,
        content_type,
        &json!({}),
        &store::FinalizeOpts::default(),
    )
    .await
    {
        Ok(m) => {
            state.audit("image_transform", &format!("{}/{}", name, req.key), &output_key);
            ok(json!({
                "key": output_key,
                "etag": m.etag,
                "size": m.size,
                "width": out_w,
                "height": out_h,
                "content_type": content_type,
                "version_id": m.version_id,
            }))
        }
        Err(e) => api::any_err(e),
    }
}

#[derive(Deserialize)]
pub struct KeyOnlyQuery {
    key: String,
}

pub async fn exif_info(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyOnlyQuery>,
) -> Response {
    if q.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    let meta = match live_meta(&state, &user, &name, &q.key, "s3:GetObject").await {
        Ok(m) => m,
        Err(r) => return r,
    };
    if meta.size > IMAGE_MAX_BYTES {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "image too large for EXIF (max 64MB)");
    }
    let bytes = match read_meta_bytes(&state, &meta).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let parsed = tokio::task::spawn_blocking(move || {
        let format = image::guess_format(&bytes).ok();
        let (width, height) = match format {
            Some(f) => image::ImageReader::with_format(Cursor::new(&bytes), f)
                .into_dimensions()
                .unwrap_or((0, 0)),
            None => (0, 0),
        };
        let mut exif_map = serde_json::Map::new();
        if let Ok(exif) =
            exif::Reader::new().read_from_container(&mut Cursor::new(&bytes))
        {
            for field in exif.fields() {
                let tag = field.tag.to_string();
                let value = field.display_value().with_unit(&exif).to_string();
                // Same tag can appear in IFD0 and the thumbnail IFD.
                let key = if exif_map.contains_key(&tag) {
                    format!("{} ({})", tag, field.ifd_num)
                } else {
                    tag
                };
                exif_map.insert(key, json!(value));
            }
        }
        (
            format.map(|f| format!("{:?}", f).to_ascii_lowercase()),
            width,
            height,
            Value::Object(exif_map),
        )
    })
    .await;
    match parsed {
        Ok((format, width, height, exif)) => ok(json!({
            "key": q.key,
            "format": format,
            "width": width,
            "height": height,
            "size": meta.size,
            "content_type": meta.content_type,
            "exif": exif,
        })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &format!("exif task: {}", e)),
    }
}

// ---------- 2. online text editing ----------

pub async fn get_content(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyOnlyQuery>,
) -> Response {
    if q.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    let meta = match live_meta(&state, &user, &name, &q.key, "s3:GetObject").await {
        Ok(m) => m,
        Err(r) => return r,
    };
    if meta.size > CONTENT_MAX_BYTES as i64 {
        return err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "object too large for online editing (max 2MB)",
        );
    }
    let bytes = match read_meta_bytes(&state, &meta).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    match String::from_utf8(bytes) {
        Ok(content) => ok(json!({
            "key": q.key,
            "content": content,
            "size": meta.size,
            "etag": meta.etag,
            "content_type": meta.content_type,
            "version_id": meta.version_id,
        })),
        Err(_) => err(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "object is not valid UTF-8 text",
        ),
    }
}

#[derive(Deserialize)]
pub struct PutContentReq {
    content: String,
}

pub async fn put_content(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyOnlyQuery>,
    Json(req): Json<PutContentReq>,
) -> Response {
    if q.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    if req.content.len() > CONTENT_MAX_BYTES {
        return err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "content too large for online editing (max 2MB)",
        );
    }
    if let Err(r) =
        api::authorize_bucket_action(&state, &user, &name, "s3:PutObject", Some(&q.key)).await
    {
        return r;
    }
    // Existing object: keep its content type/metadata/tags/class/acl so
    // an edit is a pure content change (new version via finalize).
    let existing = state.get_object_meta(&name, &q.key).await.ok().flatten();
    if let Some(m) = &existing {
        if m.is_glacier_locked() {
            return api::glacier_err(m);
        }
    }
    let (content_type, metadata, opts) = match &existing {
        Some(m) => (
            m.content_type.clone(),
            m.metadata.clone(),
            store::FinalizeOpts {
                tags: Some(m.tags.clone()),
                storage_class: Some(m.storage_class.clone()),
                restore_until: m.restore_until,
                acl: Some(m.acl.clone()),
                ..Default::default()
            },
        ),
        None => (
            "text/plain; charset=utf-8".to_string(),
            json!({}),
            store::FinalizeOpts::default(),
        ),
    };
    match finalize_bytes(
        &state,
        &name,
        &q.key,
        req.content.as_bytes(),
        &content_type,
        &metadata,
        &opts,
    )
    .await
    {
        Ok(m) => {
            state.audit("object_edit", &format!("{}/{}", name, q.key), "");
            ok(json!({
                "key": q.key,
                "size": m.size,
                "etag": m.etag,
                "content_type": m.content_type,
                "version_id": m.version_id,
            }))
        }
        Err(e) => api::any_err(e),
    }
}

// ---------- 6. recycle-bin retention ----------

/// Purge delete markers older than recycle_retention_days (0 = never).
/// Locked versions are skipped (purge_object also enforces this).
pub async fn recycle_cleanup(state: &AppState) -> i64 {
    let days = state.setting_i64("recycle_retention_days", 0).await;
    if days <= 0 {
        return 0;
    }
    let rows = sqlx::query(
        "SELECT bucket,key FROM objects WHERE is_delete_marker \
         AND updated_at < now() - make_interval(days => $1::int) ORDER BY bucket,key",
    )
    .bind(days as i32)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    let mut cleaned = 0i64;
    for r in rows {
        let bucket: String = r.get("bucket");
        let key: String = r.get("key");
        match state.purge_object(&bucket, &key).await {
            Ok(true) => cleaned += 1,
            Ok(false) => {}
            Err(e) => {
                // Locked objects stay in the bin; anything else is logged.
                store::log_line(
                    "warn",
                    format!("recycle cleanup skipped {}/{}: {}", bucket, key, e),
                );
            }
        }
    }
    if cleaned > 0 {
        store::log_line(
            "info",
            format!("recycle cleanup purged {} expired delete markers (retention {}d)", cleaned, days),
        );
    }
    cleaned
}

pub async fn recycle_cleanup_handler(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let days = state.setting_i64("recycle_retention_days", 0).await;
    let cleaned = recycle_cleanup(&state).await;
    state.audit("recycle_cleanup", "system", &format!("cleaned={}", cleaned));
    ok(json!({ "cleaned": cleaned, "retention_days": days }))
}

// ---------- 7. integrity check ----------

async fn md5_file(path: &std::path::Path) -> Option<String> {
    use tokio::io::AsyncReadExt;
    let mut file = tokio::fs::File::open(path).await.ok()?;
    let mut hasher = Md5::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).await.ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(hex::encode(hasher.finalize()))
}

fn is_plain_md5_etag(etag: &str) -> bool {
    etag.len() == 32 && etag.chars().all(|c| c.is_ascii_hexdigit())
}

/// Expected on-disk size of an SSE blob: 16-byte header plus, per 1MiB
/// plaintext chunk, a 4-byte length and 16-byte GCM tag.
fn encrypted_disk_size(plain_size: i64) -> i64 {
    if plain_size <= 0 {
        return 16;
    }
    let chunks = (plain_size + 1024 * 1024 - 1) / (1024 * 1024);
    16 + plain_size + chunks * 20
}

pub async fn run_integrity(state: &AppState, clean_orphans: bool) -> Value {
    let started = Utc::now();
    let rows = sqlx::query(
        "SELECT bucket,key,version_id,storage_path,size,etag,encrypted,enc_key_version FROM objects \
         WHERE NOT is_delete_marker AND storage_path<>'' \
         UNION ALL \
         SELECT bucket,key,version_id,storage_path,size,etag,encrypted,enc_key_version FROM object_versions \
         WHERE NOT is_delete_marker AND storage_path<>''",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    // One check per distinct blob; remember a representative reference.
    let mut blobs: HashMap<String, (String, String, Option<String>, i64, String, bool, i32, i64)> =
        HashMap::new();
    for r in &rows {
        let path: String = r.get("storage_path");
        let entry = blobs.entry(path).or_insert_with(|| {
            (
                r.get("bucket"),
                r.get("key"),
                r.try_get::<Option<String>, _>("version_id").ok().flatten(),
                r.get("size"),
                r.get("etag"),
                r.try_get::<bool, _>("encrypted").unwrap_or(false),
                r.try_get::<Option<i32>, _>("enc_key_version").ok().flatten().unwrap_or(1),
                0,
            )
        });
        entry.7 += 1;
    }
    let referenced: HashSet<PathBuf> = blobs
        .keys()
        .map(|p| state.object_abs_path(p))
        .collect();
    let mut missing: Vec<Value> = Vec::new();
    let mut size_mismatch: Vec<Value> = Vec::new();
    let mut etag_mismatch: Vec<Value> = Vec::new();
    let (mut missing_n, mut size_n, mut etag_n) = (0i64, 0i64, 0i64);
    for (path, (bucket, key, vid, size, etag, encrypted, enc_ver, refs)) in &blobs {
        let abs = state.object_abs_path(path);
        let meta = match tokio::fs::metadata(&abs).await {
            Ok(m) => m,
            Err(_) => {
                missing_n += 1;
                if missing.len() < 200 {
                    missing.push(json!({
                        "bucket": bucket, "key": key, "version_id": vid,
                        "storage_path": path, "refs": refs,
                    }));
                }
                continue;
            }
        };
        let expected = if *encrypted {
            encrypted_disk_size(*size)
        } else {
            *size
        };
        if meta.len() as i64 != expected {
            size_n += 1;
            if size_mismatch.len() < 200 {
                size_mismatch.push(json!({
                    "bucket": bucket, "key": key, "version_id": vid,
                    "expected_size": expected, "actual_size": meta.len(),
                    "encrypted": encrypted,
                }));
            }
            continue;
        }
        // ETag verification: plain objects are re-hashed; encrypted
        // objects are decrypted with their content key (per-object DEK for
        // envelope blobs, master key for legacy blobs) and the plaintext is
        // re-hashed (this also proves the key works).
        // Multipart etags ("<md5>-<parts>") cannot be re-derived from
        // the assembled blob and are skipped.
        if is_plain_md5_etag(etag) {
            let actual = if *encrypted {
                match state.object_content_key(path, *enc_ver).await {
                    Some(key_bytes) => match state.decrypt_file_to_temp(&abs, &key_bytes).await {
                        Ok(tmp) => {
                            let digest = md5_file(&tmp).await;
                            let _ = tokio::fs::remove_file(&tmp).await;
                            digest
                        }
                        Err(_) => None,
                    },
                    None => None,
                }
            } else {
                md5_file(&abs).await
            };
            if actual.as_deref() != Some(etag.as_str()) {
                etag_n += 1;
                if etag_mismatch.len() < 200 {
                    etag_mismatch.push(json!({
                        "bucket": bucket, "key": key, "version_id": vid,
                        "expected_etag": etag, "actual_etag": actual,
                        "encrypted": encrypted,
                    }));
                }
            }
        }
    }
    // Orphans: files under the current storage prefix that no DB row
    // references. Files younger than 1h are ignored so an in-flight
    // finalize (blob renamed, pointer not yet inserted) is never
    // reported or deleted.
    let prefix = state.storage_prefix();
    let mut orphans: Vec<String> = Vec::new();
    let mut stack: Vec<PathBuf> = vec![PathBuf::from(&prefix)];
    while let Some(dir) = stack.pop() {
        let mut entries = match tokio::fs::read_dir(&dir).await {
            Ok(e) => e,
            Err(_) => continue,
        };
        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            match entry.file_type().await {
                Ok(t) if t.is_dir() => stack.push(path),
                Ok(t) if t.is_file() => {
                    if referenced.contains(&path) {
                        continue;
                    }
                    let young = entry
                        .metadata()
                        .await
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.elapsed().ok())
                        .map(|age| age.as_secs() < 3600)
                        .unwrap_or(false);
                    if !young {
                        orphans.push(path.to_string_lossy().to_string());
                    }
                }
                _ => {}
            }
        }
    }
    orphans.sort();
    let orphans_count = orphans.len() as i64;
    let mut orphans_cleaned = 0i64;
    if clean_orphans {
        for path in &orphans {
            if tokio::fs::remove_file(path).await.is_ok() {
                orphans_cleaned += 1;
            }
        }
    }
    let finished = Utc::now();
    let report = json!({
        "checked": blobs.len(),
        "missing": missing,
        "missing_count": missing_n,
        "size_mismatch": size_mismatch,
        "size_mismatch_count": size_n,
        "etag_mismatch": etag_mismatch,
        "etag_mismatch_count": etag_n,
        "orphans": orphans.iter().take(200).cloned().collect::<Vec<_>>(),
        "orphans_count": orphans_count,
        "orphans_cleaned": orphans_cleaned,
        "clean_orphans": clean_orphans,
        "orphan_min_age_secs": 3600,
        "storage_prefix": prefix,
        "started_at": util::iso8601(started),
        "finished_at": util::iso8601(finished),
        "duration_ms": (finished - started).num_milliseconds(),
    });
    let _ = state
        .set_setting("integrity_last_report", &report.to_string())
        .await;
    let _ = state
        .set_setting("integrity_last_run_at", &finished.timestamp().to_string())
        .await;
    store::log_line(
        if missing_n + size_n + etag_n > 0 { "warn" } else { "info" },
        format!(
            "integrity check: checked={} missing={} size_mismatch={} etag_mismatch={} orphans={} cleaned={}",
            blobs.len(), missing_n, size_n, etag_n, orphans_count, orphans_cleaned
        ),
    );
    report
}

#[derive(Deserialize)]
pub struct IntegrityRunReq {
    clean_orphans: Option<bool>,
}

pub async fn integrity_run(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<IntegrityRunReq>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    // Synchronous: the report is the response. Large stores should use
    // the scheduled interval instead of blocking a request on this.
    let report = run_integrity(&state, req.clean_orphans.unwrap_or(false)).await;
    state.audit("integrity_run", "system", &format!("{}", report));
    ok(report)
}

pub async fn integrity_last(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let report = state
        .get_setting("integrity_last_report")
        .await
        .and_then(|v| serde_json::from_str::<Value>(&v).ok());
    ok(json!({
        "report": report,
        "interval_hours": state.setting_i64("integrity_interval_hours", 0).await,
        "last_run_at": state.setting_i64("integrity_last_run_at", 0).await,
    }))
}

// ---------- 8. external incremental backup (SigV4 PUT) ----------

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    use hmac::Mac;
    let mut mac = hmac::Hmac::<Sha256>::new_from_slice(key).expect("hmac key");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

async fn sha256_file(path: &std::path::Path) -> anyhow::Result<String> {
    use tokio::io::AsyncReadExt;
    let mut file = tokio::fs::File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// SigV4-sign and PUT one object to an external S3 endpoint (path-style).
#[allow(clippy::too_many_arguments)]
async fn external_put(
    client: &reqwest::Client,
    endpoint: &str,
    bucket: &str,
    object_key: &str,
    access_key: &str,
    secret_key: &str,
    region: &str,
    content_type: &str,
    tmp_path: &std::path::Path,
    size: i64,
) -> Result<(), String> {
    let payload_hash = sha256_file(tmp_path)
        .await
        .map_err(|e| format!("hash object: {}", e))?;
    // Split endpoint into authority + optional base path.
    let after_scheme = endpoint
        .strip_prefix("https://")
        .or_else(|| endpoint.strip_prefix("http://"))
        .ok_or("external_backup_endpoint must start with http:// or https://")?;
    let (authority, base_path) = match after_scheme.split_once('/') {
        Some((a, rest)) => (a.to_string(), format!("/{}", rest.trim_end_matches('/'))),
        None => (after_scheme.to_string(), String::new()),
    };
    let encode_path = |p: &str| -> String {
        p.split('/')
            .map(|seg| util::aws_uri_encode(seg, true))
            .collect::<Vec<_>>()
            .join("/")
    };
    let canonical_uri = format!(
        "{}/{}/{}",
        encode_path(&base_path),
        util::aws_uri_encode(bucket, true),
        encode_path(object_key)
    );
    let now = Utc::now();
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let canonical_headers = format!(
        "content-type:{}\nhost:{}\nx-amz-content-sha256:{}\nx-amz-date:{}\n",
        content_type, authority, payload_hash, amz_date
    );
    let signed_headers = "content-type;host;x-amz-content-sha256;x-amz-date";
    let canonical_request = format!(
        "PUT\n{}\n\n{}\n{}\n{}",
        canonical_uri, canonical_headers, signed_headers, payload_hash
    );
    let scope = format!("{}/{}/s3/aws4_request", date_stamp, region);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        scope,
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );
    let k_date = hmac_sha256(format!("AWS4{}", secret_key).as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));
    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        access_key, scope, signed_headers, signature
    );
    let url = format!("{}{}", endpoint.trim_end_matches('/'), {
        // canonical_uri already includes the endpoint base path; strip it
        // back off for the request URL (endpoint carries it).
        let base_enc = encode_path(&base_path);
        canonical_uri
            .strip_prefix(&base_enc)
            .unwrap_or(&canonical_uri)
            .to_string()
    });
    let file = tokio::fs::File::open(tmp_path)
        .await
        .map_err(|e| format!("open object temp: {}", e))?;
    let body = reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file));
    let resp = client
        .put(&url)
        .header(header::AUTHORIZATION, authorization)
        .header("x-amz-date", &amz_date)
        .header("x-amz-content-sha256", &payload_hash)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, size)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("PUT {} failed: {}", url, e))?;
    if resp.status().is_success() {
        Ok(())
    } else {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        Err(format!(
            "PUT {} -> HTTP {} {}",
            url,
            status,
            text.chars().take(300).collect::<String>()
        ))
    }
}

pub async fn run_external_backup(state: &AppState) -> Result<Value, String> {
    let endpoint = state
        .get_setting("external_backup_endpoint")
        .await
        .unwrap_or_default();
    let bucket = state
        .get_setting("external_backup_bucket")
        .await
        .unwrap_or_default();
    let access_key = state
        .get_setting("external_backup_access_key")
        .await
        .unwrap_or_default();
    let secret_stored = state
        .get_setting("external_backup_secret")
        .await
        .unwrap_or_default();
    if endpoint.is_empty() || bucket.is_empty() || access_key.is_empty() || secret_stored.is_empty() {
        let msg = "external backup is not configured (endpoint/bucket/access_key/secret required)";
        store::record_backup_run(state, "external_backup", "failed", &json!({}), msg).await;
        return Err(msg.to_string());
    }
    let secret_key = match auth::decrypt_secret(&state.master_key, &secret_stored) {
        Some(k) => k,
        None => {
            let msg = "external_backup_secret cannot be decrypted (master key changed?)";
            store::record_backup_run(state, "external_backup", "failed", &json!({}), msg).await;
            return Err(msg.to_string());
        }
    };
    let prefix = state
        .get_setting("external_backup_prefix")
        .await
        .unwrap_or_default()
        .trim_matches('/')
        .to_string();
    let region = state
        .get_setting("external_backup_region")
        .await
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "us-east-1".to_string());
    let rows = match sqlx::query(
        "SELECT bucket,key,etag,size,content_type FROM objects \
         WHERE NOT is_delete_marker ORDER BY bucket,key",
    )
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(e) => {
            let msg = format!("list objects: {}", e);
            store::record_backup_run(state, "external_backup", "failed", &json!({}), &msg).await;
            return Err(msg);
        }
    };
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("http client: {}", e);
            store::record_backup_run(state, "external_backup", "failed", &json!({}), &msg).await;
            return Err(msg);
        }
    };
    let (mut uploaded, mut skipped) = (0i64, 0i64);
    let mut errors: Vec<Value> = Vec::new();
    for r in &rows {
        let src_bucket: String = r.get("bucket");
        let key: String = r.get("key");
        let etag: String = r.get("etag");
        let size: i64 = r.get("size");
        let content_type: String = r.get("content_type");
        let manifest = sqlx::query(
            "SELECT etag,size FROM external_backup_manifest WHERE bucket=$1 AND key=$2",
        )
        .bind(&src_bucket)
        .bind(&key)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
        if let Some(m) = manifest {
            if m.get::<String, _>("etag") == etag && m.get::<i64, _>("size") == size {
                skipped += 1;
                continue;
            }
        }
        let result: Result<(), String> = async {
            let meta = state
                .get_object_meta(&src_bucket, &key)
                .await
                .map_err(|e| format!("{}", e))?
                .ok_or("object vanished")?;
            if meta.is_glacier_locked() {
                return Err("object is in GLACIER and not restored".to_string());
            }
            let (tmp, tmp_size, _md5) = state
                .copy_object_to_temp(&meta)
                .await
                .map_err(|e| format!("{}", e))?;
            let object_key = if prefix.is_empty() {
                format!("{}/{}", src_bucket, key)
            } else {
                format!("{}/{}/{}", prefix, src_bucket, key)
            };
            let put = external_put(
                &client,
                &endpoint,
                &bucket,
                &object_key,
                &access_key,
                &secret_key,
                &region,
                &content_type,
                &tmp,
                tmp_size,
            )
            .await;
            let _ = tokio::fs::remove_file(&tmp).await;
            put
        }
        .await;
        match result {
            Ok(()) => {
                uploaded += 1;
                let _ = sqlx::query(
                    "INSERT INTO external_backup_manifest(bucket,key,etag,size,backed_at) \
                     VALUES($1,$2,$3,$4,now()) ON CONFLICT(bucket,key) DO UPDATE \
                     SET etag=EXCLUDED.etag,size=EXCLUDED.size,backed_at=now()",
                )
                .bind(&src_bucket)
                .bind(&key)
                .bind(&etag)
                .bind(size)
                .execute(&state.db)
                .await;
            }
            Err(e) => {
                if errors.len() < 100 {
                    errors.push(json!({ "bucket": src_bucket, "key": key, "error": e }));
                }
            }
        }
    }
    let _ = state
        .set_setting("external_backup_last_run_at", &Utc::now().timestamp().to_string())
        .await;
    let report = json!({
        "uploaded": uploaded,
        "skipped": skipped,
        "errors": errors,
        "error_count": errors.len(),
        "total": rows.len(),
        "endpoint": endpoint,
        "bucket": bucket,
        "prefix": prefix,
        "finished_at": util::iso8601(Utc::now()),
    });
    let _ = state
        .set_setting("external_backup_last_report", &report.to_string())
        .await;
    store::log_line(
        "info",
        format!(
            "external backup: uploaded={} skipped={} errors={}",
            uploaded,
            skipped,
            errors.len()
        ),
    );
    let status = if errors.is_empty() {
        "ok"
    } else {
        "completed_with_errors"
    };
    store::record_backup_run(state, "external_backup", status, &report, "").await;
    if let Some(webhook) = state.get_setting("alert_webhook_url").await {
        if !webhook.trim().is_empty() {
            let payload = json!({
                "type": "external_backup",
                "message": format!("external backup finished: uploaded {} skipped {} errors {}", uploaded, skipped, errors.len()),
                "report": report.clone(),
                "time": util::iso8601(Utc::now()),
            });
            let secret = decrypt_setting_secret(state, "alert_webhook_secret").await;
            let _ = AppState::deliver_notification_signed(
                webhook.trim(),
                &payload,
                secret.as_deref(),
            )
            .await;
        }
    }
    Ok(report)
}

#[derive(Deserialize)]
pub struct ManifestQuery {
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn external_backup_manifest(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<ManifestQuery>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let limit = q.limit.unwrap_or(200).clamp(1, 1000);
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = match sqlx::query_scalar("SELECT count(*) FROM external_backup_manifest")
        .fetch_one(&state.db)
        .await
    {
        Ok(v) => v,
        Err(e) => return api::db_err(e),
    };
    let items = match sqlx::query(
        "SELECT bucket,key,etag,size,backed_at FROM external_backup_manifest \
         ORDER BY backed_at DESC LIMIT $1 OFFSET $2",
    )
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => rows
            .iter()
            .map(|r| {
                json!({
                    "bucket": r.get::<String,_>("bucket"),
                    "key": r.get::<String,_>("key"),
                    "etag": r.get::<String,_>("etag"),
                    "size": r.get::<i64,_>("size"),
                    "backed_at": util::iso8601(r.get("backed_at")),
                })
            })
            .collect::<Vec<_>>(),
        Err(e) => return api::db_err(e),
    };
    let last_report = state
        .get_setting("external_backup_last_report")
        .await
        .and_then(|v| serde_json::from_str::<Value>(&v).ok());
    ok(json!({
        "items": items,
        "total": total,
        "limit": limit,
        "offset": offset,
        "last_run_at": state.setting_i64("external_backup_last_run_at", 0).await,
        "last_report": last_report,
    }))
}

#[derive(Deserialize)]
pub struct ExternalRestoreReq {
    bucket: String,
    key: String,
}

async fn external_get_to_temp(
    client: &reqwest::Client,
    endpoint: &str,
    bucket: &str,
    object_key: &str,
    access_key: &str,
    secret_key: &str,
    region: &str,
) -> Result<(PathBuf, i64, String), String> {
    use futures::StreamExt as _;
    use tokio::io::AsyncWriteExt;
    let after_scheme = endpoint
        .strip_prefix("https://")
        .or_else(|| endpoint.strip_prefix("http://"))
        .ok_or("external_backup_endpoint must start with http:// or https://")?;
    let (authority, base_path) = match after_scheme.split_once('/') {
        Some((a, rest)) => (a.to_string(), format!("/{}", rest.trim_end_matches('/'))),
        None => (after_scheme.to_string(), String::new()),
    };
    let encode_path = |p: &str| -> String {
        p.split('/')
            .map(|seg| util::aws_uri_encode(seg, true))
            .collect::<Vec<_>>()
            .join("/")
    };
    let canonical_uri = format!(
        "{}/{}/{}",
        encode_path(&base_path),
        util::aws_uri_encode(bucket, true),
        encode_path(object_key)
    );
    let payload_hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    let now = Utc::now();
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let canonical_headers = format!(
        "host:{}\nx-amz-content-sha256:{}\nx-amz-date:{}\n",
        authority, payload_hash, amz_date
    );
    let signed_headers = "host;x-amz-content-sha256;x-amz-date";
    let canonical_request = format!(
        "GET\n{}\n\n{}\n{}\n{}",
        canonical_uri, canonical_headers, signed_headers, payload_hash
    );
    let scope = format!("{}/{}/s3/aws4_request", date_stamp, region);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        scope,
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );
    let k_date = hmac_sha256(format!("AWS4{}", secret_key).as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));
    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        access_key, scope, signed_headers, signature
    );
    let url = format!("{}{}", endpoint.trim_end_matches('/'), {
        let base_enc = encode_path(&base_path);
        canonical_uri
            .strip_prefix(&base_enc)
            .unwrap_or(&canonical_uri)
            .to_string()
    });
    let resp = client
        .get(&url)
        .header(header::AUTHORIZATION, authorization)
        .header("x-amz-date", &amz_date)
        .header("x-amz-content-sha256", payload_hash)
        .send()
        .await
        .map_err(|e| format!("GET {} failed: {}", url, e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("GET {} -> HTTP {} {}", url, status, text.chars().take(300).collect::<String>()));
    }
    let path = std::env::temp_dir().join(format!("external-restore-{}.tmp", util::random_hex(16)));
    let mut file = tokio::fs::File::create(&path).await.map_err(|e| format!("{}", e))?;
    let mut stream = resp.bytes_stream();
    let mut size = 0i64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("download body failed: {}", e))?;
        file.write_all(&chunk).await.map_err(|e| format!("{}", e))?;
        size += chunk.len() as i64;
    }
    file.flush().await.map_err(|e| format!("{}", e))?;
    let md5 = {
        use tokio::io::AsyncReadExt;
        let mut f = tokio::fs::File::open(&path).await.map_err(|e| format!("{}", e))?;
        let mut hasher = Md5::new();
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = f.read(&mut buf).await.map_err(|e| format!("{}", e))?;
            if n == 0 { break; }
            hasher.update(&buf[..n]);
        }
        hex::encode(hasher.finalize())
    };
    Ok((path, size, md5))
}

pub async fn external_backup_restore(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<ExternalRestoreReq>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let exists = match state.get_bucket(&req.bucket).await {
        Ok(Some(_)) => true,
        Ok(None) => return err(StatusCode::BAD_REQUEST, "target bucket does not exist"),
        Err(e) => return api::db_err(e),
    };
    if !exists {
        return err(StatusCode::BAD_REQUEST, "target bucket does not exist");
    }
    let row = match sqlx::query(
        "SELECT etag,size FROM external_backup_manifest WHERE bucket=$1 AND key=$2",
    )
    .bind(&req.bucket)
    .bind(&req.key)
    .fetch_optional(&state.db)
    .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "object not found in external backup manifest"),
        Err(e) => return api::db_err(e),
    };
    let _: (String, i64) = (row.get("etag"), row.get("size"));
    let endpoint = state.get_setting("external_backup_endpoint").await.unwrap_or_default();
    let bucket = state.get_setting("external_backup_bucket").await.unwrap_or_default();
    let access_key = state.get_setting("external_backup_access_key").await.unwrap_or_default();
    let stored_secret = state.get_setting("external_backup_secret").await.unwrap_or_default();
    if endpoint.is_empty() || bucket.is_empty() || access_key.is_empty() || stored_secret.is_empty() {
        return err(StatusCode::BAD_REQUEST, "external backup is not configured");
    }
    let secret_key = match auth::decrypt_secret(&state.master_key, &stored_secret) {
        Some(v) => v,
        None => return err(StatusCode::BAD_REQUEST, "external_backup_secret cannot be decrypted"),
    };
    let prefix = state
        .get_setting("external_backup_prefix")
        .await
        .unwrap_or_default()
        .trim_matches('/')
        .to_string();
    let region = state
        .get_setting("external_backup_region")
        .await
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "us-east-1".to_string());
    let object_key = if prefix.is_empty() {
        format!("{}/{}", req.bucket, req.key)
    } else {
        format!("{}/{}/{}", prefix, req.bucket, req.key)
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("http client: {}", e));
    let client = match client {
        Ok(c) => c,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    let (tmp, size, md5) = match external_get_to_temp(
        &client,
        &endpoint,
        &bucket,
        &object_key,
        &access_key,
        &secret_key,
        &region,
    )
    .await
    {
        Ok(v) => v,
        Err(e) => return err(StatusCode::BAD_REQUEST, &e),
    };
    let content_type = state
        .get_object_meta(&req.bucket, &req.key)
        .await
        .ok()
        .flatten()
        .map(|m| m.content_type)
        .unwrap_or_else(|| "application/octet-stream".to_string());
    let meta = match state
        .finalize_object_ex(
            &req.bucket,
            &req.key,
            &tmp,
            size,
            &md5,
            &content_type,
            &json!({}),
            &store::FinalizeOpts::default(),
        )
        .await
    {
        Ok(m) => m,
        Err(e) => {
            let _ = tokio::fs::remove_file(&tmp).await;
            return api::any_err(e);
        }
    };
    state.audit(
        "external_backup_restore",
        &format!("{}/{}", req.bucket, req.key),
        &format!("{} bytes", size),
    );
    ok(json!({
        "bucket": req.bucket,
        "key": req.key,
        "size": meta.size,
        "etag": meta.etag,
    }))
}

pub async fn alerts_history(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<ManifestQuery>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = match sqlx::query_scalar("SELECT count(*) FROM alert_events")
        .fetch_one(&state.db)
        .await
    {
        Ok(v) => v,
        Err(e) => return api::db_err(e),
    };
    match sqlx::query(
        "SELECT id,kind,bucket,message,payload,created_at FROM alert_events \
         ORDER BY id DESC LIMIT $1 OFFSET $2",
    )
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(json!({
            "items": rows.iter().map(|r| json!({
                "id": r.get::<i64,_>("id"),
                "kind": r.get::<String,_>("kind"),
                "bucket": r.get::<String,_>("bucket"),
                "message": r.get::<String,_>("message"),
                "payload": r.try_get::<Option<Value>,_>("payload").ok().flatten().unwrap_or(Value::Null),
                "created_at": util::iso8601(r.get("created_at")),
            })).collect::<Vec<_>>(),
            "total": total,
            "limit": limit,
            "offset": offset,
        })),
        Err(e) => api::db_err(e),
    }
}

pub async fn alerts_test(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let webhook = state.get_setting("alert_webhook_url").await.unwrap_or_default();
    if webhook.trim().is_empty() {
        return err(StatusCode::BAD_REQUEST, "alert_webhook_url is not configured");
    }
    let payload = json!({
        "type": "test",
        "message": "Vaultine test alert webhook",
        "time": util::iso8601(Utc::now()),
    });
    let secret = decrypt_setting_secret(&state, "alert_webhook_secret").await;
    match AppState::deliver_notification_signed(webhook.trim(), &payload, secret.as_deref()).await {
        Ok(()) => {
            state.audit("alert_webhook_test", "system", "");
            ok(json!({"sent": true}))
        }
        Err(e) => err(StatusCode::BAD_REQUEST, &e),
    }
}

pub async fn external_backup_run(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    match run_external_backup(&state).await {
        Ok(v) => {
            state.audit("external_backup_run", "system", &format!("{}", v));
            ok(v)
        }
        Err(msg) => err(StatusCode::BAD_REQUEST, &msg),
    }
}

// ---------- 9. restore from zip ----------

struct ZipEntryInfo {
    name: String,
    method: u16,
    crc: u32,
    comp_size: usize,
    uncomp_size: usize,
    local_offset: usize,
}

fn le_u16(b: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*b.get(off)?, *b.get(off + 1)?]))
}
fn le_u32(b: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(off)?,
        *b.get(off + 1)?,
        *b.get(off + 2)?,
        *b.get(off + 3)?,
    ]))
}

/// Parse a zip central directory (store + deflate entries). ZIP64
/// archives are rejected explicitly rather than misread.
fn parse_zip(bytes: &[u8]) -> Result<Vec<ZipEntryInfo>, String> {
    if bytes.len() < 22 {
        return Err("not a zip file (too small)".to_string());
    }
    // End-of-central-directory record: scan the tail (comment <= 64KiB).
    let scan_from = bytes.len().saturating_sub(22 + 65536);
    let mut eocd: Option<usize> = None;
    for i in (scan_from..=bytes.len() - 22).rev() {
        if &bytes[i..i + 4] == b"PK\x05\x06" {
            let comment_len = le_u16(bytes, i + 20).unwrap_or(0) as usize;
            if i + 22 + comment_len == bytes.len() {
                eocd = Some(i);
                break;
            }
        }
    }
    let eocd = eocd.ok_or("not a zip file (end of central directory not found)")?;
    let count = le_u16(bytes, eocd + 10).unwrap_or(0);
    let cd_size = le_u32(bytes, eocd + 12).unwrap_or(0);
    let cd_offset = le_u32(bytes, eocd + 16).unwrap_or(0);
    if count == 0xFFFF || cd_size == 0xFFFF_FFFF || cd_offset == 0xFFFF_FFFF {
        return Err("ZIP64 archives are not supported for restore".to_string());
    }
    let mut entries = Vec::new();
    let mut pos = cd_offset as usize;
    for _ in 0..count {
        if bytes.get(pos..pos + 4) != Some(b"PK\x01\x02".as_slice()) {
            return Err("corrupt zip central directory".to_string());
        }
        let method = le_u16(bytes, pos + 10).ok_or("corrupt zip entry")?;
        let crc = le_u32(bytes, pos + 16).ok_or("corrupt zip entry")?;
        let comp_size = le_u32(bytes, pos + 20).ok_or("corrupt zip entry")?;
        let uncomp_size = le_u32(bytes, pos + 24).ok_or("corrupt zip entry")?;
        let name_len = le_u16(bytes, pos + 28).ok_or("corrupt zip entry")? as usize;
        let extra_len = le_u16(bytes, pos + 30).ok_or("corrupt zip entry")? as usize;
        let comment_len = le_u16(bytes, pos + 32).ok_or("corrupt zip entry")? as usize;
        let local_offset = le_u32(bytes, pos + 42).ok_or("corrupt zip entry")?;
        if comp_size == 0xFFFF_FFFF || uncomp_size == 0xFFFF_FFFF || local_offset == 0xFFFF_FFFF {
            return Err("ZIP64 archives are not supported for restore".to_string());
        }
        let name_bytes = bytes
            .get(pos + 46..pos + 46 + name_len)
            .ok_or("corrupt zip entry name")?;
        // Names are read as UTF-8 (flag bit 11 in well-formed zips);
        // legacy GBK-encoded names will be lossy.
        let name = String::from_utf8_lossy(name_bytes).into_owned();
        entries.push(ZipEntryInfo {
            name,
            method,
            crc,
            comp_size: comp_size as usize,
            uncomp_size: uncomp_size as usize,
            local_offset: local_offset as usize,
        });
        pos += 46 + name_len + extra_len + comment_len;
    }
    Ok(entries)
}

fn zip_entry_data<'a>(bytes: &'a [u8], entry: &ZipEntryInfo) -> Result<Vec<u8>, String> {
    let off = entry.local_offset;
    if bytes.get(off..off + 4) != Some(b"PK\x03\x04".as_slice()) {
        return Err("corrupt zip local header".to_string());
    }
    let name_len = le_u16(bytes, off + 26).ok_or("corrupt zip local header")? as usize;
    let extra_len = le_u16(bytes, off + 28).ok_or("corrupt zip local header")? as usize;
    let start = off + 30 + name_len + extra_len;
    let comp = bytes
        .get(start..start + entry.comp_size)
        .ok_or("truncated zip entry data")?;
    let data = match entry.method {
        0 => comp.to_vec(),
        8 => {
            let mut decoder = flate2::read::DeflateDecoder::new(comp);
            let mut out = Vec::with_capacity(entry.uncomp_size.min(64 * 1024 * 1024));
            // Read one byte past the declared size to catch lies.
            let limit = (entry.uncomp_size as u64).saturating_add(1);
            decoder
                .by_ref()
                .take(limit)
                .read_to_end(&mut out)
                .map_err(|e| format!("deflate failed: {}", e))?;
            out
        }
        m => return Err(format!("unsupported zip compression method {}", m)),
    };
    if data.len() != entry.uncomp_size {
        return Err(format!(
            "zip entry size mismatch: declared {}, actual {}",
            entry.uncomp_size,
            data.len()
        ));
    }
    if store::crc32(&data, 0) != entry.crc {
        return Err("zip entry CRC mismatch".to_string());
    }
    Ok(data)
}

async fn restore_zip_bytes(
    state: &AppState,
    bucket: &str,
    bytes: &[u8],
    conflict: &str,
) -> Result<Value, String> {
    let entries = parse_zip(bytes)?;
    if entries.len() > 10000 {
        return Err("zip has too many entries (max 10000)".to_string());
    }
    let (mut restored, mut skipped) = (0i64, 0i64);
    let mut errors: Vec<Value> = Vec::new();
    let mut total_bytes: i64 = 0;
    for entry in &entries {
        let raw_name = entry.name.replace('\\', "/");
        if raw_name.ends_with('/') {
            skipped += 1; // directory entry
            continue;
        }
        let key = raw_name.trim_start_matches('/').to_string();
        if key.is_empty()
            || key
                .split('/')
                .any(|seg| seg.is_empty() || seg == "." || seg == "..")
        {
            skipped += 1;
            if errors.len() < 100 {
                errors.push(json!({ "name": entry.name, "error": "unsafe entry name" }));
            }
            continue;
        }
        if entry.uncomp_size as i64 > ZIP_MAX_BYTES {
            skipped += 1;
            if errors.len() < 100 {
                errors.push(json!({ "name": entry.name, "error": "entry too large (max 512MB)" }));
            }
            continue;
        }
        total_bytes += entry.uncomp_size as i64;
        if total_bytes > 2 * 1024 * 1024 * 1024 {
            return Err("zip uncompressed total too large (max 2GB)".to_string());
        }
        if conflict != "overwrite" {
            match state.get_object_meta(bucket, &key).await {
                Ok(Some(_)) => {
                    skipped += 1;
                    continue;
                }
                Ok(None) => {}
                Err(e) => {
                    if errors.len() < 100 {
                        errors.push(json!({ "name": entry.name, "error": format!("{}", e) }));
                    }
                    continue;
                }
            }
        }
        let data = match zip_entry_data(bytes, entry) {
            Ok(d) => d,
            Err(e) => {
                if errors.len() < 100 {
                    errors.push(json!({ "name": entry.name, "error": e }));
                }
                continue;
            }
        };
        let content_type = util::content_type_for_ext(&key);
        match finalize_bytes(
            state,
            bucket,
            &key,
            &data,
            content_type,
            &json!({}),
            &store::FinalizeOpts::default(),
        )
        .await
        {
            Ok(_) => restored += 1,
            Err(e) => {
                if errors.len() < 100 {
                    errors.push(json!({ "name": entry.name, "error": format!("{}", e) }));
                }
            }
        }
    }
    Ok(json!({
        "restored": restored,
        "skipped": skipped,
        "errors": errors,
        "total": entries.len(),
    }))
}

pub async fn restore_zip(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    mut multipart: Multipart,
) -> Response {
    if let Err(r) = api::authorize_bucket_action(&state, &user, &name, "s3:PutObject", None).await {
        return r;
    }
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut conflict = "skip".to_string();
    while let Ok(Some(field)) = multipart.next_field().await {
        match field.name().unwrap_or("") {
            "file" => match field.bytes().await {
                Ok(b) => {
                    if b.len() as i64 > ZIP_MAX_BYTES {
                        return err(StatusCode::PAYLOAD_TOO_LARGE, "zip file too large (max 512MB)");
                    }
                    file_bytes = Some(b.to_vec());
                }
                Err(e) => return err(StatusCode::BAD_REQUEST, &format!("upload read failed: {}", e)),
            },
            "conflict" => {
                if let Ok(text) = field.text().await {
                    conflict = text.trim().to_string();
                }
            }
            _ => {}
        }
    }
    if !matches!(conflict.as_str(), "skip" | "overwrite") {
        return err(StatusCode::BAD_REQUEST, "conflict must be skip or overwrite");
    }
    let Some(bytes) = file_bytes else {
        return err(StatusCode::BAD_REQUEST, "multipart field 'file' is required");
    };
    match restore_zip_bytes(&state, &name, &bytes, &conflict).await {
        Ok(v) => {
            state.audit("restore_zip", &name, &format!("{}", v));
            ok(v)
        }
        Err(msg) => err(StatusCode::BAD_REQUEST, &msg),
    }
}

#[derive(Deserialize)]
pub struct RestoreFromObjectReq {
    source_bucket: String,
    source_key: String,
    conflict: Option<String>,
}

pub async fn restore_from_object(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Json(req): Json<RestoreFromObjectReq>,
) -> Response {
    let conflict = req.conflict.clone().unwrap_or_else(|| "skip".to_string());
    if !matches!(conflict.as_str(), "skip" | "overwrite") {
        return err(StatusCode::BAD_REQUEST, "conflict must be skip or overwrite");
    }
    if let Err(r) = api::authorize_bucket_action(&state, &user, &name, "s3:PutObject", None).await {
        return r;
    }
    let meta = match live_meta(
        &state,
        &user,
        &req.source_bucket,
        &req.source_key,
        "s3:GetObject",
    )
    .await
    {
        Ok(m) => m,
        Err(r) => return r,
    };
    if meta.size > ZIP_MAX_BYTES {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "zip object too large (max 512MB)");
    }
    let bytes = match read_meta_bytes(&state, &meta).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    match restore_zip_bytes(&state, &name, &bytes, &conflict).await {
        Ok(v) => {
            state.audit(
                "restore_from_object",
                &name,
                &format!("{}/{} {}", req.source_bucket, req.source_key, v),
            );
            ok(v)
        }
        Err(msg) => err(StatusCode::BAD_REQUEST, &msg),
    }
}

// ---------- 10. SSE key rotation ----------

#[derive(Clone, Default)]
struct RotationState {
    rotating: bool,
    done: i64,
    total: i64,
    errors: i64,
    from_version: i32,
    to_version: i32,
    started_at: Option<DateTime<Utc>>,
    finished_at: Option<DateTime<Utc>>,
    last_error: String,
}

fn rotation_state() -> &'static std::sync::Mutex<RotationState> {
    static STATE: std::sync::OnceLock<std::sync::Mutex<RotationState>> =
        std::sync::OnceLock::new();
    STATE.get_or_init(|| std::sync::Mutex::new(RotationState::default()))
}

pub async fn sse_rotate(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    {
        // Claim the rotation slot atomically before any await so two
        // concurrent requests can never derive/overwrite the same key version.
        let mut rs = rotation_state().lock().unwrap();
        if rs.rotating {
            return err(StatusCode::CONFLICT, "SSE key rotation already in progress");
        }
        *rs = RotationState {
            rotating: true,
            started_at: Some(Utc::now()),
            ..Default::default()
        };
    }
    let cancel_claim = || {
        rotation_state().lock().unwrap().rotating = false;
    };
    let (current_key, current_version) = match state.ensure_sse_key_versioned().await {
        Ok(v) => v,
        Err(e) => {
            cancel_claim();
            return api::any_err(e);
        }
    };
    let new_version = current_version + 1;
    let new_key_hex = util::random_hex(32);
    let new_key_bytes = hex::decode(&new_key_hex).unwrap_or_default();
    let mut new_key = [0u8; 32];
    new_key.copy_from_slice(&new_key_bytes);
    // Persist first, then flip the in-memory active key: new writes use
    // the new key immediately; old blobs keep decrypting via their
    // recorded enc_key_version (per-version keys are retained, the
    // previous active key also lands in sse_key_old).
    for (k, v) in [
        ("sse_key_old", hex::encode(current_key)),
        (format!("sse_key_v{}", new_version).as_str(), new_key_hex),
        ("sse_key_version", new_version.to_string()),
    ] {
        if let Err(e) = state.set_setting(k, &v).await {
            cancel_claim();
            return api::db_err(e);
        }
    }
    *state.sse_key.write().unwrap() = Some(new_key);
    *state.sse_key_version.write().unwrap() = new_version;

    // Envelope mode: rotation only re-wraps per-object DEKs; blobs are never
    // rewritten. Two sets need work:
    //   1) object_keys rows still wrapped by an older master key;
    //   2) legacy encrypted blobs written before envelope encryption
    //      (their content key was the old master key itself, no key row).
    let pending_envelope: i64 =
        sqlx::query_scalar("SELECT count(*) FROM object_keys WHERE wrap_version<>$1")
            .bind(new_version)
            .fetch_one(&state.db)
            .await
            .unwrap_or(0);
    let pending_legacy: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ( \
           SELECT DISTINCT storage_path FROM ( \
             SELECT storage_path,encrypted FROM objects \
             UNION ALL SELECT storage_path,encrypted FROM object_versions \
           ) e WHERE encrypted AND storage_path<>'' \
             AND NOT EXISTS (SELECT 1 FROM object_keys k WHERE k.storage_path=e.storage_path) \
         ) legacy",
    )
    .fetch_one(&state.db)
    .await
    .unwrap_or(0);
    let total = pending_envelope + pending_legacy;
    {
        let mut rs = rotation_state().lock().unwrap();
        *rs = RotationState {
            rotating: true,
            done: 0,
            total,
            errors: 0,
            from_version: current_version,
            to_version: new_version,
            started_at: Some(Utc::now()),
            finished_at: None,
            last_error: String::new(),
        };
    }
    store::log_line(
        "warn",
        format!(
            "SSE master key rotation started: v{} -> v{} ({} data keys to re-wrap, blobs untouched)",
            current_version, new_version, total
        ),
    );
    state.audit(
        "sse_rotate",
        "system",
        &format!("v{} -> v{}, {} data keys re-wrapped", current_version, new_version, total),
    );
    let job_state = state.clone();
    tokio::spawn(async move {
        run_sse_rewrap(job_state, new_key, new_version).await;
    });
    ok(json!({
        "rotating": true,
        "from_version": current_version,
        "to_version": new_version,
        "total": total,
        "done": 0,
    }))
}

/// Rotate master key without touching blobs: every per-object DEK is
/// unwrapped with its old master key and re-wrapped with `new_key`. Legacy
/// pre-envelope blobs (content encrypted directly with an old master key) are
/// upgraded in place by wrapping that old master key as the object's DEK, so
/// their files do not need to be rewritten either.
async fn run_sse_rewrap(state: AppState, new_key: [u8; 32], new_version: i32) {
    // Phase 1: re-wrap DEKs that are still wrapped by an older master key.
    let rows = sqlx::query(
        "SELECT storage_path,wrapped_key,wrap_version FROM object_keys WHERE wrap_version<>$1",
    )
    .bind(new_version)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    for r in rows {
        let path: String = r.get("storage_path");
        let wrapped: String = r.get("wrapped_key");
        let ver: i32 = r.try_get("wrap_version").unwrap_or(1);
        let result: anyhow::Result<()> = async {
            let old_master = state
                .sse_key_for_version(ver)
                .await
                .ok_or_else(|| anyhow::anyhow!("SSE master key v{} not found", ver))?;
            let dek = AppState::unwrap_dek_with(&old_master, &wrapped)?;
            let rewrapped = AppState::wrap_dek_with(&new_key, &dek)?;
            sqlx::query(
                "UPDATE object_keys SET wrapped_key=$1, wrap_version=$2, updated_at=now() \
                 WHERE storage_path=$3",
            )
            .bind(&rewrapped)
            .bind(new_version)
            .bind(&path)
            .execute(&state.db)
            .await?;
            for table in ["objects", "object_versions"] {
                sqlx::query(&format!(
                    "UPDATE {} SET enc_key_version=$1 WHERE storage_path=$2 AND encrypted",
                    table
                ))
                .bind(new_version)
                .bind(&path)
                .execute(&state.db)
                .await?;
            }
            Ok(())
        }
        .await;
        let mut rs = rotation_state().lock().unwrap();
        match result {
            Ok(()) => rs.done += 1,
            Err(e) => {
                rs.errors += 1;
                rs.last_error = format!("{}: {}", path, e);
                store::log_line("error", format!("SSE re-wrap {} failed: {}", path, e));
            }
        }
    }

    // Phase 2: upgrade legacy blobs (encrypted before envelope encryption).
    // Their content key is the old master key; wrap it as this blob's DEK
    // with the new master key. The blob file itself stays untouched.
    let legacy_rows = sqlx::query(
        "SELECT storage_path,enc_key_version FROM ( \
           SELECT storage_path,enc_key_version FROM objects WHERE encrypted AND storage_path<>'' \
           UNION ALL \
           SELECT storage_path,enc_key_version FROM object_versions WHERE encrypted AND storage_path<>'' \
         ) a WHERE NOT EXISTS (SELECT 1 FROM object_keys k WHERE k.storage_path=a.storage_path)",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    let mut seen: std::collections::HashSet<String> = Default::default();
    for r in legacy_rows {
        let path: String = r.get("storage_path");
        if !seen.insert(path.clone()) {
            continue;
        }
        let ver: i32 = r
            .try_get::<Option<i32>, _>("enc_key_version")
            .ok()
            .flatten()
            .unwrap_or(1);
        let result: anyhow::Result<()> = async {
            let old_master = state
                .sse_key_for_version(ver)
                .await
                .ok_or_else(|| anyhow::anyhow!("SSE master key v{} not found", ver))?;
            let wrapped = AppState::wrap_dek_with(&new_key, &old_master)?;
            state.save_object_key(&path, &wrapped, new_version).await?;
            for table in ["objects", "object_versions"] {
                sqlx::query(&format!(
                    "UPDATE {} SET enc_key_version=$1 WHERE storage_path=$2 AND encrypted",
                    table
                ))
                .bind(new_version)
                .bind(&path)
                .execute(&state.db)
                .await?;
            }
            Ok(())
        }
        .await;
        let mut rs = rotation_state().lock().unwrap();
        match result {
            Ok(()) => rs.done += 1,
            Err(e) => {
                rs.errors += 1;
                rs.last_error = format!("{}: {}", path, e);
                store::log_line("error", format!("SSE legacy upgrade {} failed: {}", path, e));
            }
        }
    }

    {
        let mut rs = rotation_state().lock().unwrap();
        rs.rotating = false;
        rs.finished_at = Some(Utc::now());
        store::log_line(
            "info",
            format!(
                "SSE master key rotation finished: done={} total={} errors={} (data keys re-wrapped, blobs untouched)",
                rs.done, rs.total, rs.errors
            ),
        );
    }
}

pub async fn sse_status(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let rs = rotation_state().lock().unwrap().clone();
    let version = state.sse_active_version();
    let has_key = state.sse_key.read().unwrap().is_some()
        || state.sse_key_for_version(version).await.is_some();
    ok(json!({
        "rotating": rs.rotating,
        "done": rs.done,
        "total": rs.total,
        "errors": rs.errors,
        "from_version": rs.from_version,
        "to_version": rs.to_version,
        "started_at": rs.started_at.map(util::iso8601),
        "finished_at": rs.finished_at.map(util::iso8601),
        "last_error": rs.last_error,
        "has_key": has_key,
        "key_version": version,
        "mode": "envelope",
    }))
}

pub async fn sse_export_key(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let (key, version) = match state.ensure_sse_key_versioned().await {
        Ok(v) => v,
        Err(e) => return api::any_err(e),
    };
    store::log_line("warn", format!("SSE key v{} exported by {}", version, user.username));
    state.audit("sse_export_key", "system", &format!("v{}", version));
    ok(json!({
        "key_hex": hex::encode(key),
        "key_version": version,
        "warning": "这是当前 SSE 主密钥（根密钥）：它可解开每个对象的数据密钥（DEK），配合数据库与存储文件即可解密全部加密对象。仅限离线备份保管，切勿外传；泄露后请立即轮换主密钥。",
    }))
}

// ---------- 12. batch operations ----------

#[derive(Deserialize)]
pub struct BatchJobReq {
    kind: String,
    bucket: String,
    keys: Vec<String>,
    target_bucket: Option<String>,
    target_prefix: Option<String>,
    tags: Option<Value>,
    restore_days: Option<i64>,
    rename_find: Option<String>,
    rename_replace: Option<String>,
}

fn batch_terminal(status: &str) -> bool {
    matches!(
        status,
        "completed" | "completed_with_errors" | "failed" | "error" | "cancelled"
    )
}

fn batch_job_json(r: &sqlx::postgres::PgRow) -> Value {
    let errors: Value = r
        .try_get::<Option<Value>, _>("errors")
        .ok()
        .flatten()
        .unwrap_or_else(|| json!([]));
    json!({
        "id": r.get::<i64, _>("id"),
        "kind": r.get::<String, _>("kind"),
        "bucket": r.get::<String, _>("bucket"),
        "params": r.try_get::<Option<Value>, _>("params").ok().flatten().unwrap_or_else(|| json!({})),
        "status": r.get::<String, _>("status"),
        "total": r.get::<i64, _>("total"),
        "done": r.get::<i64, _>("done"),
        "errors": errors,
        "error_count": errors.as_array().map(|a| a.len()).unwrap_or(0),
        "cancel_requested": r.try_get::<bool, _>("cancel_requested").unwrap_or(false),
        "created_by": r.get::<String, _>("created_by"),
        "created_at": util::iso8601(r.get("created_at")),
        "finished_at": r.try_get::<Option<DateTime<Utc>>, _>("finished_at").ok().flatten().map(util::iso8601),
    })
}

async fn start_batch_job(
    state: &AppState,
    user: &UserInfo,
    req: BatchJobReq,
) -> Result<Value, Response> {
    if !matches!(
        req.kind.as_str(),
        "copy" | "tag" | "restore" | "move" | "rename"
    ) {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "kind must be copy, tag, restore, move or rename",
        ));
    }
    if req.keys.is_empty() || req.keys.len() > 10000 || req.keys.iter().any(|k| k.is_empty()) {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "keys must contain 1-10000 non-empty keys",
        ));
    }
    let action = match req.kind.as_str() {
        "copy" | "move" | "rename" => "s3:GetObject",
        _ => "s3:PutObject",
    };
    if let Err(r) = api::authorize_bucket_action(state, user, &req.bucket, action, None).await {
        return Err(r);
    }
    let target_bucket = req
        .target_bucket
        .clone()
        .filter(|b| !b.is_empty())
        .unwrap_or_else(|| req.bucket.clone());
    if matches!(req.kind.as_str(), "copy" | "move") {
        if let Err(r) =
            api::authorize_bucket_action(state, user, &target_bucket, "s3:PutObject", None).await
        {
            return Err(r);
        }
    }
    if matches!(req.kind.as_str(), "move" | "rename") {
        if let Err(r) =
            api::authorize_bucket_action(state, user, &req.bucket, "s3:PutObject", None).await
        {
            return Err(r);
        }
    }
    if req.kind == "tag" {
        match &req.tags {
            Some(Value::Object(_)) => {}
            _ => return Err(err(StatusCode::BAD_REQUEST, "tag jobs require a tags object")),
        }
    }
    if req.kind == "move"
        && req
            .target_prefix
            .as_deref()
            .map(|p| p.trim().is_empty())
            .unwrap_or(true)
    {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "move jobs require a non-empty target_prefix",
        ));
    }
    if req.kind == "rename"
        && req
            .rename_find
            .as_deref()
            .map(|s| s.is_empty())
            .unwrap_or(true)
    {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "rename jobs require a non-empty rename_find",
        ));
    }
    let params = json!({
        "keys": req.keys,
        "target_bucket": req.target_bucket,
        "target_prefix": req.target_prefix,
        "tags": req.tags,
        "restore_days": req.restore_days,
        "rename_find": req.rename_find,
        "rename_replace": req.rename_replace,
    });
    let job_id: i64 = match sqlx::query_scalar(
        "INSERT INTO batch_jobs(kind,bucket,params,status,total,done,created_by) \
         VALUES($1,$2,$3,'running',$4,0,$5) RETURNING id",
    )
    .bind(&req.kind)
    .bind(&req.bucket)
    .bind(&params)
    .bind(req.keys.len() as i64)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await
    {
        Ok(id) => id,
        Err(e) => return Err(api::db_err(e)),
    };
    state.audit(
        "batch_job_create",
        &req.bucket,
        &format!("job={} kind={} keys={}", job_id, req.kind, req.keys.len()),
    );
    let (kind, total) = (req.kind.clone(), req.keys.len());
    let job_state = state.clone();
    tokio::spawn(async move {
        run_batch_job(job_state, job_id, req, target_bucket).await;
    });
    Ok(json!({
        "id": job_id,
        "kind": kind,
        "status": "running",
        "total": total,
        "done": 0,
    }))
}

pub async fn batch_create(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<BatchJobReq>,
) -> Response {
    match start_batch_job(&state, &user, req).await {
        Ok(v) => ok(v),
        Err(r) => r,
    }
}

async fn run_batch_job(state: AppState, job_id: i64, req: BatchJobReq, target_bucket: String) {
    let mut done: i64 = 0;
    let mut errors: Vec<Value> = Vec::new();
    let mut cancelled = false;
    for key in &req.keys {
        // Cooperative cancellation: checked before every key so a cancel
        // requested from the console stops the job after the current key.
        if let Ok(Some(row)) = sqlx::query(
            "SELECT cancel_requested, status FROM batch_jobs WHERE id=$1",
        )
        .bind(job_id)
        .fetch_optional(&state.db)
        .await
        {
            let cancel: bool = row.try_get("cancel_requested").unwrap_or(false);
            let status: String = row.try_get("status").unwrap_or_default();
            if cancel || status == "cancelled" {
                cancelled = true;
                break;
            }
        }
        let result: Result<(), String> = async {
            match req.kind.as_str() {
                "copy" | "move" | "rename" => {
                    let dest_key = match req.kind.as_str() {
                        "copy" => {
                            let prefix = req.target_prefix.clone().unwrap_or_default();
                            format!("{}{}", prefix, key)
                        }
                        "move" => {
                            let prefix = req.target_prefix.clone().unwrap_or_default();
                            format!("{}{}", prefix, key)
                        }
                        _ => {
                            let (dir, base) = match key.rfind('/') {
                                Some(i) => (&key[..=i], &key[i + 1..]),
                                None => ("", key.as_str()),
                            };
                            let find = req.rename_find.clone().unwrap_or_default();
                            let replace = req.rename_replace.clone().unwrap_or_default();
                            let new_base = base.replace(&find, &replace);
                            if new_base.is_empty() {
                                return Err("rename produced an empty file name".to_string());
                            }
                            format!("{}{}", dir, new_base)
                        }
                    };
                    if target_bucket == req.bucket && dest_key == *key {
                        return Err("destination equals source (set target_bucket or target_prefix)".to_string());
                    }
                    let meta = state
                        .get_object_meta(&req.bucket, key)
                        .await
                        .map_err(|e| format!("{}", e))?
                        .ok_or("object not found")?;
                    if meta.is_glacier_locked() {
                        return Err("object is in GLACIER and not restored".to_string());
                    }
                    let (tmp, size, md5) = state
                        .copy_object_to_temp(&meta)
                        .await
                        .map_err(|e| format!("{}", e))?;
                    let opts = store::FinalizeOpts {
                        tags: Some(meta.tags.clone()),
                        storage_class: Some(meta.storage_class.clone()),
                        restore_until: meta.restore_until,
                        acl: Some(meta.acl.clone()),
                        ..Default::default()
                    };
                    state
                        .finalize_object_ex(
                            &target_bucket,
                            &dest_key,
                            &tmp,
                            size,
                            &md5,
                            &meta.content_type,
                            &meta.metadata,
                            &opts,
                        )
                        .await
                        .map_err(|e| format!("{}", e))?;
                    if matches!(req.kind.as_str(), "move" | "rename") {
                        state
                            .delete_object(&req.bucket, key)
                            .await
                            .map_err(|e| format!("copied but failed to delete source: {}", e))?;
                    }
                    Ok(())
                }
                "tag" => {
                    let meta = state
                        .get_object_meta(&req.bucket, key)
                        .await
                        .map_err(|e| format!("{}", e))?
                        .ok_or("object not found")?;
                    let mut tags = meta.tags.as_object().cloned().unwrap_or_default();
                    if let Some(Value::Object(new_tags)) = &req.tags {
                        for (k, v) in new_tags {
                            tags.insert(k.clone(), v.clone());
                        }
                    }
                    let tags = Value::Object(tags);
                    sqlx::query("UPDATE objects SET tags=$1 WHERE bucket=$2 AND key=$3")
                        .bind(&tags)
                        .bind(&req.bucket)
                        .bind(key)
                        .execute(&state.db)
                        .await
                        .map_err(|e| format!("{}", e))?;
                    if let Some(vid) = &meta.version_id {
                        let _ = sqlx::query(
                            "UPDATE object_versions SET tags=$1 WHERE bucket=$2 AND key=$3 AND version_id=$4",
                        )
                        .bind(&tags)
                        .bind(&req.bucket)
                        .bind(key)
                        .bind(vid)
                        .execute(&state.db)
                        .await;
                    }
                    state.invalidate_object(&req.bucket, key).await;
                    Ok(())
                }
                _ => {
                    // restore: open a GLACIER restore window.
                    let days = req.restore_days.unwrap_or(7).clamp(1, 365);
                    let until = Utc::now() + chrono::Duration::days(days);
                    let res = sqlx::query(
                        "UPDATE objects SET restore_until=$1 WHERE bucket=$2 AND key=$3 AND NOT is_delete_marker",
                    )
                    .bind(until)
                    .bind(&req.bucket)
                    .bind(key)
                    .execute(&state.db)
                    .await
                    .map_err(|e| format!("{}", e))?;
                    if res.rows_affected() == 0 {
                        return Err("object not found".to_string());
                    }
                    let _ = sqlx::query(
                        "UPDATE object_versions SET restore_until=$1 WHERE bucket=$2 AND key=$3 \
                         AND version_id=(SELECT version_id FROM objects WHERE bucket=$2 AND key=$3)",
                    )
                    .bind(until)
                    .bind(&req.bucket)
                    .bind(key)
                    .execute(&state.db)
                    .await;
                    state.invalidate_object(&req.bucket, key).await;
                    Ok(())
                }
            }
        }
        .await;
        match result {
            Ok(()) => done += 1,
            Err(e) => {
                if errors.len() < 100 {
                    errors.push(json!({ "key": key, "error": e }));
                }
            }
        }
        let _ = sqlx::query("UPDATE batch_jobs SET done=$1, errors=$2 WHERE id=$3")
            .bind(done)
            .bind(json!(errors))
            .bind(job_id)
            .execute(&state.db)
            .await;
    }
    if !cancelled {
        // Re-check once after the final key so a cancel arriving during the
        // last item is still honoured instead of overwritten by "completed".
        if let Ok(Some(row)) = sqlx::query(
            "SELECT cancel_requested, status FROM batch_jobs WHERE id=$1",
        )
        .bind(job_id)
        .fetch_optional(&state.db)
        .await
        {
            let cancel: bool = row.try_get("cancel_requested").unwrap_or(false);
            let status: String = row.try_get("status").unwrap_or_default();
            if cancel || status == "cancelled" {
                cancelled = true;
            }
        }
    }
    if cancelled {
        let _ = sqlx::query(
            "UPDATE batch_jobs SET status='cancelled', done=$1, errors=$2, \
             finished_at=coalesce(finished_at,now()) WHERE id=$3",
        )
        .bind(done)
        .bind(json!(errors))
        .bind(job_id)
        .execute(&state.db)
        .await;
        store::log_line(
            "info",
            format!("batch job {} cancelled: done={}/{}", job_id, done, req.keys.len()),
        );
        return;
    }
    let status = if errors.is_empty() {
        "completed"
    } else {
        "completed_with_errors"
    };
    let _ = sqlx::query(
        "UPDATE batch_jobs SET status=$1, done=$2, errors=$3, finished_at=now() WHERE id=$4",
    )
    .bind(status)
    .bind(done)
    .bind(json!(errors))
    .bind(job_id)
    .execute(&state.db)
    .await;
    store::log_line(
        "info",
        format!("batch job {} {}: done={}/{} errors={}", job_id, status, done, req.keys.len(), errors.len()),
    );
}

#[derive(Deserialize)]
pub struct BatchListQuery {
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn batch_list(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<BatchListQuery>,
) -> Response {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM batch_jobs WHERE $1 OR created_by=$2",
    )
    .bind(user.is_admin())
    .bind(&user.username)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return api::db_err(e),
    };
    match sqlx::query(
        "SELECT * FROM batch_jobs WHERE ($1 OR created_by=$2) ORDER BY id DESC LIMIT $3 OFFSET $4",
    )
    .bind(user.is_admin())
    .bind(&user.username)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(json!({
            "items": rows.iter().map(batch_job_json).collect::<Vec<_>>(),
            "total": total,
            "limit": limit,
            "offset": offset,
        })),
        Err(e) => api::db_err(e),
    }
}

pub async fn batch_get(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i64>,
) -> Response {
    match sqlx::query("SELECT * FROM batch_jobs WHERE id=$1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
    {
        Ok(Some(row)) => {
            let created_by: String = row.get("created_by");
            if !user.is_admin() && created_by != user.username {
                return err(StatusCode::NOT_FOUND, "batch job not found");
            }
            ok(batch_job_json(&row))
        }
        Ok(None) => err(StatusCode::NOT_FOUND, "batch job not found"),
        Err(e) => api::db_err(e),
    }
}

pub async fn batch_cancel(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i64>,
) -> Response {
    let row = match sqlx::query("SELECT * FROM batch_jobs WHERE id=$1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "batch job not found"),
        Err(e) => return api::db_err(e),
    };
    let created_by: String = row.get("created_by");
    if !user.is_admin() && created_by != user.username {
        return err(StatusCode::NOT_FOUND, "batch job not found");
    }
    let status: String = row.get("status");
    if batch_terminal(&status) {
        return err(StatusCode::CONFLICT, "batch job already finished");
    }
    if let Err(e) = sqlx::query(
        "UPDATE batch_jobs SET cancel_requested=true, status='cancelled', \
         finished_at=coalesce(finished_at,now()) WHERE id=$1",
    )
    .bind(id)
    .execute(&state.db)
    .await
    {
        return api::db_err(e);
    }
    state.audit("batch_job_cancel", &format!("job {}", id), "");
    match sqlx::query("SELECT * FROM batch_jobs WHERE id=$1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
    {
        Ok(Some(r)) => ok(batch_job_json(&r)),
        _ => ok(json!({ "id": id, "status": "cancelled" })),
    }
}

pub async fn batch_retry(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i64>,
) -> Response {
    let row = match sqlx::query("SELECT * FROM batch_jobs WHERE id=$1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "batch job not found"),
        Err(e) => return api::db_err(e),
    };
    let created_by: String = row.get("created_by");
    if !user.is_admin() && created_by != user.username {
        return err(StatusCode::NOT_FOUND, "batch job not found");
    }
    let status: String = row.get("status");
    if !batch_terminal(&status) {
        return err(StatusCode::CONFLICT, "batch job is still running");
    }
    let kind: String = row.get("kind");
    let bucket: String = row.get("bucket");
    let params: Value = row
        .try_get::<Option<Value>, _>("params")
        .ok()
        .flatten()
        .unwrap_or_else(|| json!({}));
    let keys: Vec<String> = params
        .get("keys")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let opt_str = |key: &str| -> Option<String> {
        params
            .get(key)
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
    };
    let req = BatchJobReq {
        kind,
        bucket,
        keys,
        target_bucket: opt_str("target_bucket"),
        target_prefix: opt_str("target_prefix"),
        tags: params.get("tags").cloned().filter(|v| !v.is_null()),
        restore_days: params.get("restore_days").and_then(|v| v.as_i64()),
        rename_find: opt_str("rename_find"),
        rename_replace: params
            .get("rename_replace")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    };
    match start_batch_job(&state, &user, req).await {
        Ok(v) => {
            state.audit(
                "batch_job_retry",
                &format!("job {}", id),
                &format!("new job {}", v.get("id").and_then(|x| x.as_i64()).unwrap_or(0)),
            );
            ok(v)
        }
        Err(r) => r,
    }
}

// ---------- 13. replication status ----------

pub async fn replication_status(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(name): Path<String>,
    Query(q): Query<KeyOnlyQuery>,
) -> Response {
    if q.key.is_empty() {
        return err(StatusCode::BAD_REQUEST, "key is required");
    }
    let info = match api::authorize_bucket(&state, &user, &name).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let replicated_at: Option<DateTime<Utc>> = match sqlx::query_scalar(
        "SELECT replicated_at FROM objects WHERE bucket=$1 AND key=$2 AND NOT is_delete_marker",
    )
    .bind(&name)
    .bind(&q.key)
    .fetch_optional(&state.db)
    .await
    {
        Ok(Some(v)) => v,
        Ok(None) => return err(StatusCode::NOT_FOUND, "object not found"),
        Err(e) => return api::db_err(e),
    };
    let cfg = info.replication.unwrap_or_else(|| json!({}));
    ok(json!({
        "bucket": name,
        "key": q.key,
        "replicated": replicated_at.is_some(),
        "replicated_at": replicated_at.map(util::iso8601),
        "target_bucket": cfg.get("target_bucket").and_then(|v| v.as_str()),
        "delete_sync": cfg.get("delete_sync").and_then(|v| v.as_bool()).unwrap_or(false),
    }))
}

// ---------- 14. notification retry queue ----------

fn notification_row_json(r: &sqlx::postgres::PgRow) -> Value {
    json!({
        "id": r.get::<i64, _>("id"),
        "bucket": r.get::<String, _>("bucket"),
        "key": r.get::<String, _>("key"),
        "event": r.get::<String, _>("event"),
        "url": r.get::<String, _>("url"),
        "payload": r.try_get::<Option<Value>, _>("payload").ok().flatten().unwrap_or_else(|| json!({})),
        "attempts": r.get::<i32, _>("attempts"),
        "next_retry_at": util::iso8601(r.get("next_retry_at")),
        "status": r.get::<String, _>("status"),
        "last_error": r.get::<String, _>("last_error"),
        "created_at": util::iso8601(r.get("created_at")),
    })
}

#[derive(Deserialize)]
pub struct NotificationQueueQuery {
    status: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn notification_queue_list(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<NotificationQueueQuery>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let offset = q.offset.unwrap_or(0).max(0);
    let status = q.status.filter(|s| !s.is_empty());
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM notification_queue WHERE ($1::text IS NULL OR status=$1)",
    )
    .bind(&status)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return api::db_err(e),
    };
    match sqlx::query(
        "SELECT * FROM notification_queue \
         WHERE ($1::text IS NULL OR status=$1) ORDER BY id DESC LIMIT $2 OFFSET $3",
    )
    .bind(&status)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(json!({
            "items": rows.iter().map(notification_row_json).collect::<Vec<_>>(),
            "total": total,
            "limit": limit,
            "offset": offset,
        })),
        Err(e) => api::db_err(e),
    }
}

/// One retry attempt against a queue row; updates attempts/status/
/// next_retry_at. `reset_attempts` restarts the 5-attempt budget
/// (manual retry of an exhausted row).
async fn attempt_notification(
    state: &AppState,
    id: i64,
    url: &str,
    payload: &Value,
    attempts: i32,
    reset_attempts: bool,
    secret: Option<&str>,
) -> Result<(), String> {
    let base = if reset_attempts { 0 } else { attempts };
    let new_attempts = base + 1;
    match AppState::deliver_notification_signed(url, payload, secret).await {
        Ok(()) => {
            let _ = sqlx::query(
                "UPDATE notification_queue SET status='done', attempts=$1, last_error='' WHERE id=$2",
            )
            .bind(new_attempts)
            .bind(id)
            .execute(&state.db)
            .await;
            Ok(())
        }
        Err(e) => {
            let (status, next) = if new_attempts >= 5 {
                ("failed", Utc::now())
            } else {
                (
                    "pending",
                    Utc::now()
                        + chrono::Duration::seconds(AppState::notification_backoff_secs(
                            new_attempts,
                        )),
                )
            };
            let _ = sqlx::query(
                "UPDATE notification_queue SET status=$1, attempts=$2, next_retry_at=$3, last_error=$4 WHERE id=$5",
            )
            .bind(status)
            .bind(new_attempts)
            .bind(next)
            .bind(&e)
            .bind(id)
            .execute(&state.db)
            .await;
            store::log_line(
                "warn",
                format!("notification queue {} attempt {} failed ({}): {}", id, new_attempts, status, e),
            );
            Err(e)
        }
    }
}

pub async fn notification_queue_retry(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Path(id): Path<i64>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let row = match sqlx::query("SELECT * FROM notification_queue WHERE id=$1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "notification queue entry not found"),
        Err(e) => return api::db_err(e),
    };
    let url: String = row.get("url");
    let payload: Value = row
        .try_get::<Option<Value>, _>("payload")
        .ok()
        .flatten()
        .unwrap_or_else(|| json!({}));
    let attempts: i32 = row.get("attempts");
    let status: String = row.get("status");
    let secret = decrypt_row_secret(&state, &row);
    let _ = attempt_notification(
        &state,
        id,
        &url,
        &payload,
        attempts,
        status == "failed",
        secret.as_deref(),
    )
    .await;
    state.audit("notification_retry", "system", &format!("id={}", id));
    match sqlx::query("SELECT * FROM notification_queue WHERE id=$1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
    {
        Ok(Some(r)) => ok(notification_row_json(&r)),
        _ => ok(json!({ "id": id })),
    }
}

/// Background worker tick: deliver due pending notifications.
pub async fn process_notification_queue(state: &AppState) {
    let rows = sqlx::query(
        "SELECT * FROM notification_queue WHERE status='pending' AND next_retry_at<=now() \
         ORDER BY id ASC LIMIT 50",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    for r in rows {
        let id: i64 = r.get("id");
        let url: String = r.get("url");
        let payload: Value = r
            .try_get::<Option<Value>, _>("payload")
            .ok()
            .flatten()
            .unwrap_or_else(|| json!({}));
        let attempts: i32 = r.get("attempts");
        let secret = decrypt_row_secret(state, &r);
        let _ = attempt_notification(state, id, &url, &payload, attempts, false, secret.as_deref()).await;
    }
}

pub async fn notification_stats(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let counts = sqlx::query(
        "SELECT coalesce(count(*) FILTER (WHERE status='pending'),0)::bigint AS pending, \
                coalesce(count(*) FILTER (WHERE status='done'),0)::bigint AS done, \
                coalesce(count(*) FILTER (WHERE status='failed'),0)::bigint AS failed, \
                count(*)::bigint AS total, \
                coalesce(avg(attempts),0)::float8 AS avg_attempts, \
                coalesce(max(attempts),0) AS max_attempts \
         FROM notification_queue",
    )
    .fetch_one(&state.db)
    .await;
    let (pending, done, failed, total, avg_attempts, max_attempts) = match counts {
        Ok(r) => (
            r.get::<i64, _>("pending"),
            r.get::<i64, _>("done"),
            r.get::<i64, _>("failed"),
            r.get::<i64, _>("total"),
            r.get::<f64, _>("avg_attempts"),
            r.get::<i32, _>("max_attempts"),
        ),
        Err(e) => return api::db_err(e),
    };
    let recent = sqlx::query(
        "SELECT id,event,bucket,key,url,attempts,last_error,created_at FROM notification_queue \
         WHERE status='failed' OR attempts > 1 ORDER BY id DESC LIMIT 10",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    let recent_failures: Vec<Value> = recent
        .iter()
        .map(|r| {
            json!({
                "id": r.get::<i64,_>("id"),
                "event": r.get::<String,_>("event"),
                "bucket": r.get::<String,_>("bucket"),
                "key": r.get::<String,_>("key"),
                "url": r.get::<String,_>("url"),
                "attempts": r.get::<i32,_>("attempts"),
                "last_error": r.get::<String,_>("last_error"),
                "created_at": util::iso8601(r.get("created_at")),
            })
        })
        .collect();
    let failure_rate = if total > 0 {
        failed as f64 * 100.0 / total as f64
    } else {
        0.0
    };
    ok(json!({
        "pending": pending,
        "done": done,
        "failed": failed,
        "total": total,
        "failure_rate": failure_rate,
        "avg_attempts": avg_attempts,
        "max_attempts": max_attempts,
        "recent_failures": recent_failures,
    }))
}

// ---------- 15b. request metrics overview / backup history & verify ----------

#[derive(Deserialize)]
pub struct MetricsOverviewQuery {
    minutes: Option<i64>,
}

pub async fn metrics_overview(
    State(_state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<MetricsOverviewQuery>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let minutes = q.minutes.unwrap_or(60).clamp(5, 360);
    let series = store::request_series(minutes);
    let window = 5usize.min(series.len());
    let recent = &series[series.len().saturating_sub(window)..];
    let window_requests: u64 = recent.iter().map(|p| p.requests).sum();
    let window_errors: u64 = recent.iter().map(|p| p.errors).sum();
    let window_client_errors: u64 = recent.iter().map(|p| p.client_errors).sum();
    let window_max_ms = recent.iter().map(|p| p.max_ms).fold(0.0f64, f64::max);
    let weighted_us: f64 = recent
        .iter()
        .map(|p| p.avg_ms * p.requests as f64)
        .sum();
    let avg_latency_ms = if window_requests > 0 {
        weighted_us / window_requests as f64
    } else {
        0.0
    };
    let qps = window_requests as f64 / (window.max(1) as f64 * 60.0);
    let error_rate = if window_requests > 0 {
        window_errors as f64 * 100.0 / window_requests as f64
    } else {
        0.0
    };
    let client_error_rate = if window_requests > 0 {
        window_client_errors as f64 * 100.0 / window_requests as f64
    } else {
        0.0
    };
    let (dur_us, dur_count) = store::request_duration();
    let all_avg_ms = if dur_count > 0 {
        (dur_us as f64 / dur_count as f64) / 1000.0
    } else {
        0.0
    };
    ok(json!({
        "series": series,
        "minutes": minutes,
        "window_minutes": window.max(1),
        "qps": qps,
        "error_rate": error_rate,
        "client_error_rate": client_error_rate,
        "avg_latency_ms": avg_latency_ms,
        "max_latency_ms": window_max_ms,
        "requests_5m": window_requests,
        "errors_5m": window_errors,
        "client_errors_5m": window_client_errors,
        "requests_total": store::request_count(),
        "errors_total": store::request_error_count(),
        "avg_latency_ms_all": all_avg_ms,
        "uptime_secs": store::uptime_secs(),
        "generated_at": util::iso8601(Utc::now()),
    }))
}

#[derive(Deserialize)]
pub struct BackupRunsQuery {
    limit: Option<i64>,
    offset: Option<i64>,
    kind: Option<String>,
}

pub async fn backup_runs_list(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<BackupRunsQuery>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let limit = q.limit.unwrap_or(20).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let kind = q.kind.filter(|k| !k.is_empty());
    let total: i64 = match sqlx::query_scalar(
        "SELECT count(*) FROM backup_runs WHERE ($1::text IS NULL OR kind=$1)",
    )
    .bind(&kind)
    .fetch_one(&state.db)
    .await
    {
        Ok(v) => v,
        Err(e) => return api::db_err(e),
    };
    match sqlx::query(
        "SELECT id,kind,status,summary,error,created_by,created_at,finished_at FROM backup_runs \
         WHERE ($1::text IS NULL OR kind=$1) ORDER BY id DESC LIMIT $2 OFFSET $3",
    )
    .bind(&kind)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => ok(json!({
            "items": rows.iter().map(|r| json!({
                "id": r.get::<i64,_>("id"),
                "kind": r.get::<String,_>("kind"),
                "status": r.get::<String,_>("status"),
                "summary": r.try_get::<Option<Value>,_>("summary").ok().flatten().unwrap_or(Value::Null),
                "error": r.get::<String,_>("error"),
                "created_by": r.get::<String,_>("created_by"),
                "created_at": util::iso8601(r.get("created_at")),
                "finished_at": r.try_get::<Option<DateTime<Utc>>,_>("finished_at").ok().flatten().map(util::iso8601),
            })).collect::<Vec<_>>(),
            "total": total,
            "limit": limit,
            "offset": offset,
        })),
        Err(e) => api::db_err(e),
    }
}

#[derive(Deserialize, Default)]
pub struct BackupVerifyReq {
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    bucket: Option<String>,
    #[serde(default)]
    key: Option<String>,
}

pub async fn backup_verify(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Json(req): Json<BackupVerifyReq>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let source = req.source.clone().unwrap_or_else(|| "local".to_string());
    if source != "local" {
        return err(
            StatusCode::BAD_REQUEST,
            "backup verify supports local backup archives (source=local)",
        );
    }
    let (bucket, key) = if let (Some(b), Some(k)) = (
        req.bucket.clone().filter(|s| !s.is_empty()),
        req.key.clone().filter(|s| !s.is_empty()),
    ) {
        (b, k)
    } else {
        let target = state
            .get_setting("backup_target_bucket")
            .await
            .unwrap_or_default();
        if target.is_empty() {
            return err(
                StatusCode::BAD_REQUEST,
                "backup_target_bucket is not configured and no explicit bucket/key given",
            );
        }
        let latest: Option<String> = sqlx::query_scalar(
            "SELECT key FROM objects WHERE bucket=$1 AND NOT is_delete_marker \
             AND key LIKE 'backups/backup-%.zip' ORDER BY key DESC LIMIT 1",
        )
        .bind(&target)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
        match latest {
            Some(k) => (target, k),
            None => return err(StatusCode::NOT_FOUND, "no backup archives found in backup bucket"),
        }
    };
    let meta = match state.get_object_meta(&bucket, &key).await {
        Ok(Some(m)) => m,
        Ok(None) => return err(StatusCode::NOT_FOUND, "backup archive not found"),
        Err(e) => return api::db_err(e),
    };
    if meta.is_glacier_locked() {
        return api::glacier_err(&meta);
    }
    if meta.size > ZIP_MAX_BYTES {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "backup archive too large to verify (max 512MB)");
    }
    let bytes = match api::read_object_bytes(&state, &meta).await {
        Ok(b) => b,
        Err(e) => return api::any_err(e),
    };
    let mut verify_errors: Vec<String> = Vec::new();
    let mut entries_count = 0i64;
    let mut total_uncompressed = 0i64;
    let mut config_value: Option<Value> = None;
    let mut bucket_csv_rows = 0i64;
    match parse_zip(&bytes) {
        Ok(entries) => {
            entries_count = entries.len() as i64;
            if entries.len() > 100000 {
                verify_errors.push("archive has more than 100000 entries".to_string());
            }
            for entry in entries.iter().take(100000) {
                match zip_entry_data(&bytes, entry) {
                    Ok(data) => {
                        total_uncompressed += data.len() as i64;
                        let name = entry.name.trim_start_matches('/');
                        if name == "config.json" {
                            match serde_json::from_slice::<Value>(&data) {
                                Ok(v) => config_value = Some(v),
                                Err(e) => verify_errors.push(format!("config.json invalid: {}", e)),
                            }
                        } else if name.starts_with("buckets/") && name.ends_with(".csv") {
                            bucket_csv_rows +=
                                String::from_utf8_lossy(&data).lines().count().saturating_sub(1) as i64;
                        }
                    }
                    Err(e) => {
                        if verify_errors.len() < 50 {
                            verify_errors.push(format!("{}: {}", entry.name, e));
                        }
                    }
                }
            }
        }
        Err(e) => verify_errors.push(format!("zip parse failed: {}", e)),
    }
    let config_ok = config_value.is_some();
    if !config_ok && verify_errors.is_empty() {
        verify_errors.push("config.json is missing from the archive".to_string());
    }
    let mut backup_buckets: i64 = 0;
    let mut drift: Vec<Value> = Vec::new();
    let mut missing_buckets: Vec<String> = Vec::new();
    if let Some(cfg) = &config_value {
        if let Some(arr) = cfg.get("buckets").and_then(|v| v.as_array()) {
            backup_buckets = arr.len() as i64;
            for b in arr {
                let Some(name) = b.get("name").and_then(|v| v.as_str()) else { continue };
                match state.get_bucket(name).await {
                    Ok(Some(cur)) => {
                        let pairs: Vec<(&str, Value, Value)> = vec![
                            ("versioning", json!(cur.versioning), b.get("versioning").cloned().unwrap_or(Value::Null)),
                            ("quota_bytes", json!(cur.quota_bytes), b.get("quota_bytes").cloned().unwrap_or(Value::Null)),
                            ("quota_objects", json!(cur.quota_objects), b.get("quota_objects").cloned().unwrap_or(Value::Null)),
                            ("object_lock_days", json!(cur.object_lock_days), b.get("object_lock_days").cloned().unwrap_or(Value::Null)),
                            ("encryption", json!(cur.encryption), b.get("encryption").cloned().unwrap_or(Value::Null)),
                        ];
                        for (field, current, backup) in pairs {
                            if current != backup && drift.len() < 100 {
                                drift.push(json!({
                                    "bucket": name,
                                    "field": field,
                                    "backup": backup,
                                    "current": current,
                                }));
                            }
                        }
                    }
                    Ok(None) => missing_buckets.push(name.to_string()),
                    Err(e) => {
                        if verify_errors.len() < 50 {
                            verify_errors.push(format!("bucket {} check failed: {}", name, e));
                        }
                    }
                }
            }
        }
    }
    let verify_ok = verify_errors.is_empty() && config_ok;
    let result = json!({
        "ok": verify_ok,
        "source": source,
        "bucket": bucket,
        "key": key,
        "size": meta.size,
        "entries": entries_count,
        "total_uncompressed_bytes": total_uncompressed,
        "config_ok": config_ok,
        "backup_buckets": backup_buckets,
        "buckets_csv_rows": bucket_csv_rows,
        "missing_buckets": missing_buckets,
        "drift": drift,
        "errors": verify_errors,
        "verified_at": util::iso8601(Utc::now()),
    });
    store::record_backup_run(
        &state,
        "verify",
        if verify_ok { "ok" } else { "failed" },
        &result,
        &verify_errors.join("; "),
    )
    .await;
    state.audit(
        "backup_verify",
        &format!("{}/{}", result["bucket"].as_str().unwrap_or(""), result["key"].as_str().unwrap_or("")),
        &format!("ok={} entries={}", verify_ok, entries_count),
    );
    ok(result)
}

// ---------- 16. health detail ----------

pub async fn health_detail(
    State(state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let pg_start = std::time::Instant::now();
    let pg_ok = sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.db)
        .await
        .is_ok();
    let pg_latency_ms = pg_start.elapsed().as_millis() as i64;
    let redis_configured = state.redis.is_some();
    let redis_ok = match &state.redis {
        Some(conn) => {
            let mut conn = conn.clone();
            let ping = async move {
                redis::cmd("PING")
                    .query_async::<String>(&mut conn)
                    .await
                    .map(|v| v == "PONG")
                    .unwrap_or(false)
            };
            tokio::time::timeout(std::time::Duration::from_secs(2), ping)
                .await
                .unwrap_or(false)
        }
        None => false,
    };
    let (disk_total, disk_free) = store::disk_total_free(&state.data_dir)
        .or_else(|| store::disk_total_free(std::path::Path::new(&state.storage_prefix())))
        .unwrap_or((0, 0));
    let disk_pct = if disk_total > 0 {
        ((disk_total - disk_free) as f64 * 1000.0 / disk_total as f64).round() / 10.0
    } else {
        0.0
    };
    let counts = sqlx::query(
        "SELECT (SELECT count(*) FROM buckets) AS buckets, \
                (SELECT count(*) FROM objects WHERE NOT is_delete_marker) AS objects, \
                coalesce((SELECT sum(size) FROM objects WHERE NOT is_delete_marker),0)::bigint AS total_bytes",
    )
    .fetch_one(&state.db)
    .await
    .ok();
    ok(json!({
        "pg": pg_ok,
        "pg_latency_ms": pg_latency_ms,
        "redis": redis_ok,
        "redis_configured": redis_configured,
        "disk_total": disk_total,
        "disk_free": disk_free,
        "disk_pct": disk_pct,
        "version": env!("CARGO_PKG_VERSION"),
        "uptime_secs": store::uptime_secs(),
        "buckets": counts.as_ref().map(|r| r.get::<i64, _>("buckets")).unwrap_or(0),
        "objects": counts.as_ref().map(|r| r.get::<i64, _>("objects")).unwrap_or(0),
        "total_bytes": counts.as_ref().map(|r| r.get::<i64, _>("total_bytes")).unwrap_or(0),
    }))
}

// ---------- 17. in-memory logs ----------

#[derive(Deserialize)]
pub struct LogsQuery {
    level: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
}

pub async fn logs_list(
    State(_state): State<AppState>,
    Extension(user): Extension<UserInfo>,
    Query(q): Query<LogsQuery>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let level = q
        .level
        .map(|l| l.trim().to_ascii_lowercase())
        .filter(|l| !l.is_empty());
    if let Some(l) = &level {
        if !matches!(l.as_str(), "debug" | "info" | "warn" | "error") {
            return err(StatusCode::BAD_REQUEST, "level must be debug, info, warn or error");
        }
    }
    let limit = q.limit.unwrap_or(200).clamp(1, 2000);
    let offset = q.offset.unwrap_or(0);
    let (items, total, total_buffered) =
        store::log_snapshot_page(level.as_deref(), limit, offset);
    let file = store::log_file_path();
    ok(json!({
        "items": items.iter().map(|(time, level, message)| json!({
            "time": util::iso8601(*time),
            "level": level,
            "message": message,
        })).collect::<Vec<_>>(),
        "total": total,
        "total_buffered": total_buffered,
        "limit": limit,
        "offset": offset,
        "file": file,
        "note": if file.is_some() {
            "内存环形缓冲（上限 2000 条）+ 持久化日志文件（10MB 轮转）；持久历史另见审计日志"
        } else {
            "内存环形缓冲（上限 2000 条），重启即丢失；持久历史见审计日志"
        },
    }))
}

// ---------- 18. update check (GitHub, read-only) ----------

pub async fn update_check(
    State(_state): State<AppState>,
    Extension(user): Extension<UserInfo>,
) -> Response {
    if let Err(r) = admin_or_err(&user) {
        return r;
    }
    let current_version = env!("CARGO_PKG_VERSION");
    let current_sha: Option<&str> = option_env!("VAULTINE_GIT_SHA");
    let result: Result<Value, String> = async {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .user_agent(format!("vaultine/{}", current_version))
            .build()
            .map_err(|e| format!("{}", e))?;
        let resp = client
            .get("https://api.github.com/repos/nana-2503/vaultine/commits?per_page=1")
            .header(header::ACCEPT, "application/vnd.github+json")
            .send()
            .await
            .map_err(|e| format!("GitHub request failed: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("GitHub API returned HTTP {}", resp.status()));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("GitHub response parse failed: {}", e))?;
        let first = body
            .as_array()
            .and_then(|a| a.first())
            .ok_or("GitHub returned no commits")?;
        let latest_sha = first
            .get("sha")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let latest_date = first
            .pointer("/commit/committer/date")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let html_url = first
            .get("html_url")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        // Without a build-time git SHA we cannot honestly claim an
        // update exists; report the latest commit and say so.
        let update_available = match current_sha {
            Some(sha) => !latest_sha.is_empty() && sha != latest_sha,
            None => false,
        };
        Ok(json!({
            "current_version": current_version,
            "current_sha": current_sha,
            "latest_sha": latest_sha,
            "latest_date": latest_date,
            "html_url": html_url,
            "update_available": update_available,
            "note": if current_sha.is_none() {
                "构建未注入 VAULTINE_GIT_SHA，无法判定是否有更新；latest_* 为仓库最新提交"
            } else {
                "仅检查，不自动更新"
            },
        }))
    }
    .await;
    match result {
        Ok(v) => ok(v),
        Err(msg) => ok(json!({
            "current_version": current_version,
            "current_sha": current_sha,
            "latest_sha": Value::Null,
            "latest_date": Value::Null,
            "html_url": Value::Null,
            "update_available": false,
            "error": msg,
        })),
    }
}

// ---------- 19. Prometheus metrics (public) ----------

pub async fn metrics(State(state): State<AppState>) -> Response {
    let counts = sqlx::query(
        "SELECT (SELECT count(*) FROM buckets) AS buckets, \
                (SELECT count(*) FROM objects WHERE NOT is_delete_marker) AS objects, \
                coalesce((SELECT sum(size) FROM objects WHERE NOT is_delete_marker),0)::bigint AS total_bytes",
    )
    .fetch_one(&state.db)
    .await
    .ok();
    let (buckets, objects, total_bytes) = match &counts {
        Some(r) => (
            r.get::<i64, _>("buckets"),
            r.get::<i64, _>("objects"),
            r.get::<i64, _>("total_bytes"),
        ),
        None => (0, 0, 0),
    };
    let (duration_us, duration_count) = store::request_duration();
    let extras = sqlx::query(
        "SELECT (SELECT count(*) FROM multipart_uploads) AS uploads, \
                (SELECT count(*) FROM access_keys) AS keys",
    )
    .fetch_one(&state.db)
    .await
    .ok();
    let (uploads, keys) = match &extras {
        Some(r) => (r.get::<i64, _>("uploads"), r.get::<i64, _>("keys")),
        None => (0, 0),
    };
    let bucket_rows = sqlx::query(
        "SELECT b.name, count(o.key) FILTER (WHERE NOT o.is_delete_marker) AS objects, \
                coalesce(sum(o.size) FILTER (WHERE NOT o.is_delete_marker),0)::bigint AS bytes \
         FROM buckets b LEFT JOIN objects o ON o.bucket=b.name \
         GROUP BY b.name ORDER BY b.name",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    let label = |v: &str| v.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n");
    let mut body = format!(
        "# HELP vaultine_buckets Number of buckets\n\
         # TYPE vaultine_buckets gauge\n\
         vaultine_buckets {}\n\
         # HELP vaultine_objects Number of live objects\n\
         # TYPE vaultine_objects gauge\n\
         vaultine_objects {}\n\
         # HELP vaultine_total_bytes Total bytes of live objects\n\
         # TYPE vaultine_total_bytes gauge\n\
         vaultine_total_bytes {}\n\
         # HELP vaultine_requests_total HTTP requests served since start\n\
         # TYPE vaultine_requests_total counter\n\
         vaultine_requests_total {}\n\
         # HELP vaultine_http_errors_total HTTP 5xx responses since start\n\
         # TYPE vaultine_http_errors_total counter\n\
         vaultine_http_errors_total {}\n\
         # HELP vaultine_http_request_duration_seconds_sum Total HTTP request duration\n\
         # TYPE vaultine_http_request_duration_seconds_sum counter\n\
         vaultine_http_request_duration_seconds_sum {:.6}\n\
         # HELP vaultine_http_request_duration_seconds_count HTTP request duration observations\n\
         # TYPE vaultine_http_request_duration_seconds_count counter\n\
         vaultine_http_request_duration_seconds_count {}\n\
         # HELP vaultine_uptime_seconds Process uptime in seconds\n\
         # TYPE vaultine_uptime_seconds gauge\n\
         vaultine_uptime_seconds {}\n\
         # HELP vaultine_db_up PostgreSQL reachable (1) or not (0)\n\
         # TYPE vaultine_db_up gauge\n\
         vaultine_db_up {}\n\
         # HELP vaultine_multipart_uploads Incomplete multipart uploads\n\
         # TYPE vaultine_multipart_uploads gauge\n\
         vaultine_multipart_uploads {}\n\
         # HELP vaultine_access_keys Access keys\n\
         # TYPE vaultine_access_keys gauge\n\
         vaultine_access_keys {}\n",
        buckets,
        objects,
        total_bytes,
        store::request_count(),
        store::request_error_count(),
        duration_us as f64 / 1_000_000.0,
        duration_count,
        store::uptime_secs(),
        if counts.is_some() { 1 } else { 0 },
        uploads,
        keys,
    );
    if !bucket_rows.is_empty() {
        body.push_str(
            "# HELP vaultine_bucket_objects Live objects per bucket\n\
             # TYPE vaultine_bucket_objects gauge\n",
        );
        for r in &bucket_rows {
            let name: String = r.get("name");
            body.push_str(&format!(
                "vaultine_bucket_objects{{bucket=\"{}\"}} {}\n",
                label(&name),
                r.get::<i64, _>("objects")
            ));
        }
        body.push_str(
            "# HELP vaultine_bucket_bytes Live bytes per bucket\n\
             # TYPE vaultine_bucket_bytes gauge\n",
        );
        for r in &bucket_rows {
            let name: String = r.get("name");
            body.push_str(&format!(
                "vaultine_bucket_bytes{{bucket=\"{}\"}} {}\n",
                label(&name),
                r.get::<i64, _>("bytes")
            ));
        }
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")
        .body(Body::from(body))
        .unwrap()
}

// ---------- background maintenance (hourly tick from main) ----------

pub async fn hourly_maintenance(state: &AppState) {
    recycle_cleanup(state).await;
    let audit_days = state.setting_i64("audit_retention_days", 0).await;
    if audit_days > 0 {
        let _ = sqlx::query(
            "DELETE FROM audit_log WHERE created_at < now() - make_interval(days => $1::int)",
        )
        .bind(audit_days.clamp(1, 3650) as i32)
        .execute(&state.db)
        .await;
    }
    let integrity_interval = state.setting_i64("integrity_interval_hours", 0).await;
    if integrity_interval > 0 {
        let last = state.setting_i64("integrity_last_run_at", 0).await;
        if Utc::now().timestamp() - last >= integrity_interval * 3600 {
            run_integrity(state, false).await;
        }
    }
    let backup_interval = state
        .setting_i64("external_backup_interval_hours", 0)
        .await;
    if backup_interval > 0 {
        let last = state.setting_i64("external_backup_last_run_at", 0).await;
        if Utc::now().timestamp() - last >= backup_interval * 3600 {
            match run_external_backup(state).await {
                Ok(v) => store::log_line("info", format!("scheduled external backup: {}", v)),
                Err(e) => store::log_line("warn", format!("scheduled external backup failed: {}", e)),
            }
        }
    }
}
