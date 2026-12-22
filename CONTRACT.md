# ObjectStore 接口契约（前后端共同遵守）

单端口 9000：S3 path-style 接口、REST /api/*、Web 管理端静态文件同端口。
REST 统一返回 {code,message,data}，code=0 成功。认证：Authorization: Bearer <token>。

## REST /api/*
- POST /api/auth/login {username,password} -> {token,user:{id,username}}
- POST /api/auth/logout -> {}
- GET /api/auth/me -> {id,username}
- POST /api/auth/change-password {old_password,new_password} -> {}
- GET /api/stats -> {buckets,objects,total_bytes,access_keys}
- GET /api/buckets -> [{name,created_at,object_count,total_bytes}]
- POST /api/buckets {name} -> {name}
- DELETE /api/buckets/{name} -> {}（非空拒绝）
- GET /api/buckets/{name}/objects?prefix=&search= -> {prefix,folders:[{name,prefix}],objects:[{key,name,size,etag,content_type,last_modified}]}
  - folders 为 prefix 下一层目录；search 非空时跨目录按 key 模糊匹配，folders 为空
- POST /api/buckets/{name}/folders {prefix} -> {}（建占位对象 prefix 以 / 结尾）
- GET /api/buckets/{name}/object?key= -> {key,size,etag,content_type,last_modified,metadata}
- GET /api/buckets/{name}/download?key= -> 文件流（Content-Disposition attachment）
- POST /api/buckets/{name}/upload?key= （multipart/form-data file 字段，或 raw body）-> {key,size,etag}
- DELETE /api/buckets/{name}/object?key= -> {}
- POST /api/buckets/{name}/move {from,to} -> {}
- POST /api/buckets/{name}/copy {from,to} -> {}
- 分片（断点续传）：
  - POST /api/buckets/{name}/multipart/init {key,content_type} -> {upload_id}
  - PUT /api/buckets/{name}/multipart/{upload_id}/parts/{n} （raw body）-> {part_number,etag,size}
  - GET /api/buckets/{name}/multipart/{upload_id}/parts -> [{part_number,etag,size}]
  - POST /api/buckets/{name}/multipart/{upload_id}/complete -> {key,size,etag}
  - DELETE /api/buckets/{name}/multipart/{upload_id} -> {}
- Access Key：
  - GET /api/access-keys -> [{id,access_key,description,created_at,last_used_at}]
  - POST /api/access-keys {description} -> {id,access_key,secret_key}（secret 只显示一次）
  - DELETE /api/access-keys/{id} -> {}

## S3 接口（path-style，SigV4，XML）
GET / ListBuckets；PUT/DELETE/HEAD /{bucket}；GET /{bucket}?list-type=2 ListObjectsV2；
PUT/GET/HEAD/DELETE /{bucket}/{key}；POST /{bucket}?delete DeleteObjects；
CopyObject: PUT + x-amz-copy-source 头；
分片: POST /{bucket}/{key}?uploads / PUT ?partNumber&uploadId / POST ?uploadId complete /
DELETE ?uploadId abort / GET ?uploadId ListParts；Presigned URL GET/PUT（query 签名）。

## v2 扩展（多用户/版本/策略/生命周期/key 权限/文件夹）
迁移兼容：启动自动迁移，旧 admin 账号 role=admin、旧桶 owner=admin、旧 access key 全权限且归 admin。
角色：admin 看全部；user 只能看/管自己拥有的桶与自己的 access key。停用用户不能登录、现有 session 失效。

### REST 新增
- login/me 的 user 增加 role 字段：{id,username,role}
- 用户管理（仅 admin）：GET /api/users -> [{id,username,role,disabled,bucket_count,created_at}]
  POST /api/users {username,password,role} -> {id,username,role}
  PATCH /api/users/{id} {role?,disabled?} -> {}
  POST /api/users/{id}/reset-password {new_password?} -> {password}（不传则生成并返回一次）
  DELETE /api/users/{id} -> {}（拥有桶时 409；不能删自己/最后一个 admin）
- GET /api/buckets 每项增加 owner（用户名）、versioning（disabled|enabled|suspended）
- GET /api/buckets/{name}/versioning -> {status}；PUT 同路径 {status: enabled|suspended} -> {}
- GET /api/buckets/{name}/policy -> {policy: object|null}；PUT {policy} -> {}（JSON 非法或 Condition 不支持的运算符/键/值 400，错误信息写明不支持什么）；DELETE -> {}
- GET /api/buckets/{name}/lifecycle -> {rules:[{id,prefix,expire_days,expire_date,abort_multipart_days,noncurrent_expire_days}]}；PUT {rules} -> {}；DELETE -> {}
  规则字段均可空/0 表示不启用该项；prefix 空=全桶。expire_date 为 YYYY-MM-DD（也可传 ISO8601 日期时间，须 UTC 午夜，归一为日期；null/缺省/空=不启用，旧规则无此字段兼容）：到达该日期 00:00 UTC 后匹配对象过期删除（与年龄无关），与 expire_days 可并存任一触发；格式非法 400。
- GET /api/buckets/{name}/versions?key= -> [{version_id,size,etag,last_modified,is_latest,is_delete_marker}]
- POST /api/buckets/{name}/versions/restore {key,version_id} -> {key,size,etag}
- DELETE /api/buckets/{name}/versions?key=&version_id= -> {}
- GET /api/buckets/{name}/download?key=&version_id=（version_id 可选）
- DELETE /api/buckets/{name}/folder?prefix= -> {deleted}（递归删，含版本时产生 delete marker 语义与单删一致）
- POST /api/buckets/{name}/folder/rename {from,to} -> {moved}
- Access Key：POST /api/access-keys {description,permission,buckets?}
  permission: full|readonly|readwrite；buckets: string[]|null（null=全部桶，仅 readonly/readwrite 时有意义，full 忽略）
  GET 列表每项增加 permission、buckets、owner（用户名）
- POST /api/admin/lifecycle/run（仅 admin）-> {expired_objects,aborted_multipart,expired_versions} 手动触发一轮
- GET /api/openapi.json（登录后可取，未登录 401）-> OpenAPI 3.x JSON，完整描述全部 REST 接口（不套 {code,message,data} envelope）
- env：LIFECYCLE_INTERVAL_SECS（默认 3600）、MULTIPART_TTL_DAYS（默认 7，未完成分片全局清理）、TRUST_PROXY_HEADERS（默认关；=1 时策略 Condition 才信任 X-Forwarded-For/X-Forwarded-Proto，仅限只能经可信反代访问时开启）

### S3 新增
- PUT/GET /{bucket}?versioning（VersioningConfiguration XML，Status Enabled|Suspended）
- PUT/GET/DELETE /{bucket}?policy（JSON 策略原文）；无策略 GET 返回 404 NoSuchBucketPolicy
- PUT/GET/DELETE /{bucket}?lifecycle（LifecycleConfiguration XML：Expiration Days 与 Date（ISO8601 UTC 午夜，与 REST expire_date 双向互通；本实现允许 Days+Date 并存、任一触发，真 S3 只许其一）、AbortIncompleteMultipartUpload DaysAfterInitiation、NoncurrentVersionExpiration NoncurrentDays，Filter Prefix）；无规则 GET 404 NoSuchLifecycleConfiguration
- GET /{bucket}?versions ListObjectVersions（Version + DeleteMarker 条目，IsLatest；支持 prefix/delimiter 分组返回 CommonPrefixes、组内版本不逐条列出，max-keys 按条目+组计数，key-marker/version-id-marker 分页可拿全不重不漏）
- GET/HEAD/DELETE /{bucket}/{key}?versionId= ；PutObject 响应带 x-amz-version-id（开启时）；删除当前版本（无 versionId 且开启）返回 x-amz-delete-marker: true
- 匿名（无签名）请求：按桶策略评估 s3:GetObject / s3:ListBucket，允许则放行，否则 403 AccessDenied；匿名写一律拒绝（除非策略显式允许 PutObject/DeleteObject）
- 策略评估：Statement 数组，Effect Allow/Deny（Deny 优先）、Principal "*" 或 {"AWS":"*"} 或用户名、Action 字符串或数组（支持 s3:* 与 *）、Resource 字符串或数组（arn:aws:s3:::bucket、arn:aws:s3:::bucket/*、arn:aws:s3:::bucket/prefix*）
- 策略 Condition（可选，{运算符:{键:值或数组}}，多运算符/多键 AND、同键多值 OR）：StringEquals/StringLike 支持 aws:username、aws:Referer、aws:UserAgent、s3:prefix、s3:delimiter（StringLike 支持 * 与 ?；匿名无用户名，永不匹配；s3:prefix/s3:delimiter 仅在列举请求上生效）、IpAddress/NotIpAddress 仅 aws:SourceIp（CIDR v4/v6 或单 IP；NotIpAddress=不在任一网段）、Bool 仅 aws:SecureTransport（"true"/"false"，也接受 JSON 布尔）。运算符/键名大小写不敏感；不支持的运算符/键、值类型错误保存时 REST 400 / S3 MalformedPolicy 并写明不支持什么，绝不静默忽略。评估上下文：SourceIp 默认 TCP 连接 IP（忽略 X-Forwarded-For，防伪造；IPv4-mapped IPv6 按 IPv4 比）、SecureTransport 默认仅 https scheme 为 true（本服务为明文 HTTP，故直连恒 false）；仅 TRUST_PROXY_HEADERS=1 时取首个 X-Forwarded-For / X-Forwarded-Proto。上下文缺失（匿名用户名/未知 IP）时该运算符为 false（对 Allow fail-closed）
- key 权限与归属：S3 请求先验签名，再查 key 权限（readonly 写 403、指定桶外 403）与桶归属（非 owner 且非 admin 的 key 访问他人桶 403，除非策略允许该用户）
