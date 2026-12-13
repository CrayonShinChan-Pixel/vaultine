# Vaultine

MinIO 类远程对象存储：Rust 后端（axum + PostgreSQL + Redis）+ React 前端（shadcn / Base UI），单端口三合一（管理控制台 / REST API / S3 兼容接口）。

## 功能

- S3 兼容（path-style SigV4/SigV2）：桶/对象 CRUD、ListObjectsV2、分片上传、UploadPartCopy、预签名、版本控制、桶策略 + Condition、生命周期（按天/日期/标签、转归档）、CORS、静态网站、对象标签、对象锁、ACL、virtual-host 域名
- 自有 REST API + 管理控制台：多用户、Access Key 权限、桶配额、预览、批量操作、回收站、高级搜索、分享链接管理、整桶迁移、审计日志、用量趋势、Storage Lens
- SSE 桶加密（AES-256-GCM）、复制、Webhook 事件通知、Inventory 清单、自动备份、告警、OIDC 单点登录、TOTP 两步验证、登录锁定、上传/下载限速
- 接口文档页内置（`#/docs`，基于 `GET /api/openapi.json`）

## 部署

需要 PostgreSQL 与 Redis。构建：

```bash
cargo build --release
cd web && npm install && npm run build
```

运行（环境变量见 `deploy/install.sh`）：

```bash
DATABASE_URL=postgres://... REDIS_URL=redis://127.0.0.1:6379 \
PORT=9000 DATA_DIR=/opt/object-store/data DIST_DIR=web/dist \
./target/release/object-store
```

首次启动自动建表并创建管理员 `admin`（密码随机生成并打印一次，或用 `--reset-admin` 重置）。更新部署不会覆盖数据目录与已有配置。
