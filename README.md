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
cd web-next && npm install && npm run build
```

运行（环境变量见 `deploy/install.sh`）：

```bash
DATABASE_URL=postgres://... REDIS_URL=redis://127.0.0.1:6379 \
PORT=9000 DATA_DIR=/opt/object-store/data DIST_DIR=web-next/dist \
./target/release/object-store
```

首次启动自动建表并创建管理员 `admin`（密码随机生成并打印一次，或用 `--reset-admin` 重置）。更新部署不会覆盖数据目录与已有配置。

### Docker Compose（推荐）

仓库根目录自带多阶段 `Dockerfile`（Node 构建前端 + Rust 构建后端 + slim 运行镜像）与 `docker-compose.yml`（app + PostgreSQL 17 + Redis 8，数据卷持久化）：

```bash
POSTGRES_PASSWORD=换成强密码 docker compose up -d --build
docker compose logs app | grep ADMIN_PASSWORD   # 首次启动打印一次管理员密码
```

控制台与 API 在 `http://<host>:9000`，Prometheus 指标在公开的 `GET /metrics`。数据卷：`app-data`（对象 blob 与主密钥文件，`DATA_DIR=/data`）、`pg-data`（元数据）、`redis-data`（缓存）。升级：`docker compose up -d --build` 重建镜像即可，卷内数据与配置不被覆盖；迁移均为幂等 `IF NOT EXISTS`。不用 Compose 时也可单独 `docker build -t vaultine .` 后以 `DATABASE_URL`/`REDIS_URL` 环境变量运行，挂载 `/data` 卷。
