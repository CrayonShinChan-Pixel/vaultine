#!/usr/bin/env bash
# Local end-to-end verification: starts the backend against local PG/Redis
# with a temp DATA_DIR, then exercises REST + S3 (boto3) + presigned URLs.
# NOTE: uses --reset-admin against DATABASE_URL, so point it at a dev DB.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="${BIN:-$ROOT/target/release/object-store}"
PORT="${VERIFY_PORT:-19000}"
export DATABASE_URL="${DATABASE_URL:-postgres://objectstore:objectstore@127.0.0.1:5433/objectstore}"
export REDIS_URL="${REDIS_URL:-redis://127.0.0.1:6380}"
export MASTER_KEY="${MASTER_KEY:-verify-master-key-not-for-production}"
export HOST=127.0.0.1
export PORT
DATA_DIR="$(mktemp -d /tmp/object-store-verify.XXXXXX)"
export DATA_DIR
export DIST_DIR="$DATA_DIR/no-dist"

[ -x "$BIN" ] || { echo "binary not found: $BIN (run cargo build --release)"; exit 1; }

echo "== reset admin (dev DB) =="
RESET_OUT="$("$BIN" --reset-admin)" || { echo "reset-admin failed"; exit 1; }
ADMIN_PASSWORD="$(echo "$RESET_OUT" | sed -n 's/^ADMIN_PASSWORD=//p')"
[ -n "$ADMIN_PASSWORD" ] || { echo "could not parse admin password"; echo "$RESET_OUT"; exit 1; }
export ADMIN_PASSWORD
export BASE="http://127.0.0.1:$PORT"

echo "== start server on $BASE (data_dir=$DATA_DIR) =="
"$BIN" > "$DATA_DIR/server.log" 2>&1 &
SERVER_PID=$!
cleanup() {
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  rm -rf "$DATA_DIR"
}
trap cleanup EXIT

for i in $(seq 1 50); do
  if curl -fsS "$BASE/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
curl -fsS "$BASE/health" >/dev/null || { echo "server did not start"; cat "$DATA_DIR/server.log"; exit 1; }
echo "health ok"

python3 - <<'PYEOF'
import hashlib, io, json, os, sys, urllib.request, urllib.error, uuid

BASE = os.environ["BASE"]
ADMIN_PASSWORD = os.environ["ADMIN_PASSWORD"]
suffix = uuid.uuid4().hex[:8]
REST_BUCKET = f"verify-rest-{suffix}"
S3_BUCKET = f"verify-s3-{suffix}"

passed = failed = 0
failures = []
def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"  PASS {name}")
    else:
        failed += 1
        failures.append(name)
        print(f"  FAIL {name} {detail}")

def req(method, path, token=None, body=None, raw=None, headers=None):
    url = BASE + path
    data = raw
    hdrs = dict(headers or {})
    if body is not None:
        data = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    if token:
        hdrs["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(r) as resp:
            payload = resp.read()
            return resp.status, payload
    except urllib.error.HTTPError as e:
        return e.code, e.read()

def jreq(method, path, token=None, body=None, raw=None, headers=None):
    status, payload = req(method, path, token, body, raw, headers)
    try:
        return status, json.loads(payload)
    except Exception:
        return status, {"raw": payload[:200]}

def sha(b): return hashlib.sha256(b).hexdigest()

print("== REST auth ==")
status, _ = jreq("GET", "/api/stats")
check("unauthenticated /api/stats -> 401", status == 401, f"got {status}")
status, _ = jreq("POST", "/api/auth/login", body={"username": "admin", "password": "wrong-password"})
check("wrong password -> 401", status == 401, f"got {status}")
status, resp = jreq("POST", "/api/auth/login", body={"username": "admin", "password": ADMIN_PASSWORD})
check("admin login", status == 200 and resp["code"] == 0, f"got {status} {resp}")
token = resp["data"]["token"]
status, resp = jreq("GET", "/api/auth/me", token)
check("GET /api/auth/me", status == 200 and resp["data"]["username"] == "admin")
status, resp = jreq("GET", "/api/stats", token)
check("GET /api/stats shape", status == 200 and all(k in resp["data"] for k in ("buckets","objects","total_bytes","access_keys")))

print("== REST bucket + objects ==")
status, resp = jreq("POST", "/api/buckets", token, {"name": REST_BUCKET})
check("create bucket", status == 200 and resp["data"]["name"] == REST_BUCKET, f"{status} {resp}")
status, resp = jreq("GET", "/api/buckets", token)
check("list buckets contains new", any(b["name"] == REST_BUCKET for b in resp["data"]))

content = os.urandom(100_000)
status, resp = jreq("POST", f"/api/buckets/{REST_BUCKET}/upload?key=dir/hello.bin", token,
                    raw=content, headers={"Content-Type": "application/octet-stream"})
check("REST raw upload", status == 200 and resp["data"]["size"] == len(content), f"{status} {resp}")
status, payload = req("GET", f"/api/buckets/{REST_BUCKET}/download?key=dir/hello.bin", token)
check("REST download sha256 match", status == 200 and sha(payload) == sha(content))
status, resp = jreq("GET", f"/api/buckets/{REST_BUCKET}/object?key=dir/hello.bin", token)
check("REST object info", status == 200 and resp["data"]["size"] == len(content))
status, resp = jreq("GET", f"/api/buckets/{REST_BUCKET}/objects?prefix=", token)
check("REST list folders", any(f["prefix"] == "dir/" for f in resp["data"]["folders"]), f"{resp}")
status, resp = jreq("GET", f"/api/buckets/{REST_BUCKET}/objects?search=hello", token)
check("REST search", any(o["key"] == "dir/hello.bin" for o in resp["data"]["objects"]))
status, _ = jreq("POST", f"/api/buckets/{REST_BUCKET}/folders", token, {"prefix": "newdir"})
check("REST create folder", status == 200)
status, _ = jreq("POST", f"/api/buckets/{REST_BUCKET}/copy", token,
                 {"from": "dir/hello.bin", "to": "dir/copy.bin"})
check("REST copy", status == 200)
status, _ = jreq("POST", f"/api/buckets/{REST_BUCKET}/move", token,
                 {"from": "dir/copy.bin", "to": "dir/moved.bin"})
check("REST move", status == 200)
status, payload = req("GET", f"/api/buckets/{REST_BUCKET}/download?key=dir/moved.bin", token)
check("REST moved content sha256", sha(payload) == sha(content))
status, _ = jreq("DELETE", f"/api/buckets/{REST_BUCKET}/object?key=dir/moved.bin", token)
check("REST delete object", status == 200)
status, _ = jreq("DELETE", f"/api/buckets/{REST_BUCKET}", token)
check("delete non-empty bucket -> 409", status == 409, f"got {status}")

# multipart form upload
boundary = "----verifyboundary"
form = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"form.txt\"\r\n"
        f"Content-Type: text/plain\r\n\r\n").encode() + b"form-content" + f"\r\n--{boundary}--\r\n".encode()
status, resp = jreq("POST", f"/api/buckets/{REST_BUCKET}/upload", token, raw=form,
                    headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
check("REST multipart-form upload", status == 200 and resp["data"]["key"] == "form.txt", f"{status} {resp}")

print("== REST multipart (3 parts) ==")
parts_data = [os.urandom(300_000) for _ in range(3)]
full = b"".join(parts_data)
status, resp = jreq("POST", f"/api/buckets/{REST_BUCKET}/multipart/init", token,
                    {"key": "big/rest-multipart.bin", "content_type": "application/octet-stream"})
check("REST multipart init", status == 200 and "upload_id" in resp["data"])
upload_id = resp["data"]["upload_id"]
for i, p in enumerate(parts_data, 1):
    status, resp = jreq("PUT", f"/api/buckets/{REST_BUCKET}/multipart/{upload_id}/parts/{i}", token, raw=p)
    check(f"REST upload part {i}", status == 200 and resp["data"]["size"] == len(p))
status, resp = jreq("GET", f"/api/buckets/{REST_BUCKET}/multipart/{upload_id}/parts", token)
check("REST list parts = 3", status == 200 and len(resp["data"]) == 3)
status, resp = jreq("POST", f"/api/buckets/{REST_BUCKET}/multipart/{upload_id}/complete", token)
check("REST multipart complete", status == 200 and resp["data"]["size"] == len(full), f"{status} {resp}")
status, payload = req("GET", f"/api/buckets/{REST_BUCKET}/download?key=big/rest-multipart.bin", token)
check("REST multipart assembled sha256", sha(payload) == sha(full))

print("== access keys ==")
status, resp = jreq("POST", "/api/access-keys", token, {"description": "verify"})
check("create access key", status == 200 and resp["data"].get("secret_key"))
ak_id = resp["data"]["id"]; access_key = resp["data"]["access_key"]; secret_key = resp["data"]["secret_key"]
status, resp = jreq("GET", "/api/access-keys", token)
check("list access keys hides secret",
      any(k["access_key"] == access_key and "secret_key" not in k for k in resp["data"]))

print("== S3 via boto3 ==")
import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

def s3_client(ak=access_key, sk=secret_key):
    return boto3.client("s3", endpoint_url=BASE, aws_access_key_id=ak,
                        aws_secret_access_key=sk, region_name="us-east-1",
                        config=Config(s3={"addressing_style": "path"},
                                      signature_version="s3v4",
                                      retries={"max_attempts": 1}))
s3 = s3_client()

s3.create_bucket(Bucket=S3_BUCKET)
check("boto3 create_bucket", True)
buckets = [b["Name"] for b in s3.list_buckets()["Buckets"]]
check("boto3 list_buckets", S3_BUCKET in buckets and REST_BUCKET in buckets)
s3.head_bucket(Bucket=S3_BUCKET)
check("boto3 head_bucket", True)

obj = os.urandom(50_000)
put = s3.put_object(Bucket=S3_BUCKET, Key="a/b/obj.bin", Body=obj,
                    ContentType="application/x-test", Metadata={"owner": "verify"})
check("boto3 put_object etag", bool(put.get("ETag")))
got = s3.get_object(Bucket=S3_BUCKET, Key="a/b/obj.bin")
check("boto3 get_object sha256", sha(got["Body"].read()) == sha(obj))
check("boto3 get metadata", got.get("Metadata", {}).get("owner") == "verify")
head = s3.head_object(Bucket=S3_BUCKET, Key="a/b/obj.bin")
check("boto3 head_object", head["ContentLength"] == len(obj))
ranged = s3.get_object(Bucket=S3_BUCKET, Key="a/b/obj.bin", Range="bytes=100-199")
check("boto3 range get", ranged["Body"].read() == obj[100:200])

for i in range(5):
    s3.put_object(Bucket=S3_BUCKET, Key=f"page/item-{i}.txt", Body=f"item{i}".encode())
listing = s3.list_objects_v2(Bucket=S3_BUCKET, Prefix="page/", MaxKeys=2)
check("list_objects_v2 page1 truncated", listing.get("IsTruncated") is True and len(listing["Contents"]) == 2)
listing2 = s3.list_objects_v2(Bucket=S3_BUCKET, Prefix="page/", MaxKeys=2,
                              ContinuationToken=listing["NextContinuationToken"])
check("list_objects_v2 page2", len(listing2["Contents"]) == 2 and
      listing2["Contents"][0]["Key"] == "page/item-2.txt")
delim = s3.list_objects_v2(Bucket=S3_BUCKET, Prefix="", Delimiter="/")
prefixes = [p["Prefix"] for p in delim.get("CommonPrefixes", [])]
check("list_objects_v2 delimiter", "a/" in prefixes and "page/" in prefixes, f"{prefixes}")

s3.copy_object(Bucket=S3_BUCKET, Key="a/copy.bin",
               CopySource={"Bucket": S3_BUCKET, "Key": "a/b/obj.bin"})
got = s3.get_object(Bucket=S3_BUCKET, Key="a/copy.bin")
check("boto3 copy_object sha256", sha(got["Body"].read()) == sha(obj))

print("== S3 multipart via boto3 ==")
mp_parts = [os.urandom(1_000_000) for _ in range(3)]
mp_full = b"".join(mp_parts)
mpu = s3.create_multipart_upload(Bucket=S3_BUCKET, Key="big/s3-multipart.bin")
uid = mpu["UploadId"]
completed = []
for i, p in enumerate(mp_parts, 1):
    r = s3.upload_part(Bucket=S3_BUCKET, Key="big/s3-multipart.bin", UploadId=uid,
                       PartNumber=i, Body=p)
    completed.append({"PartNumber": i, "ETag": r["ETag"]})
listed = s3.list_parts(Bucket=S3_BUCKET, Key="big/s3-multipart.bin", UploadId=uid)
check("boto3 list_parts = 3", len(listed.get("Parts", [])) == 3)
s3.complete_multipart_upload(Bucket=S3_BUCKET, Key="big/s3-multipart.bin", UploadId=uid,
                             MultipartUpload={"Parts": completed})
got = s3.get_object(Bucket=S3_BUCKET, Key="big/s3-multipart.bin")
check("boto3 multipart assembled sha256", sha(got["Body"].read()) == sha(mp_full))

# abort path
mpu2 = s3.create_multipart_upload(Bucket=S3_BUCKET, Key="big/aborted.bin")
s3.upload_part(Bucket=S3_BUCKET, Key="big/aborted.bin", UploadId=mpu2["UploadId"],
               PartNumber=1, Body=b"x" * 1000)
s3.abort_multipart_upload(Bucket=S3_BUCKET, Key="big/aborted.bin", UploadId=mpu2["UploadId"])
check("boto3 abort_multipart_upload", True)

print("== presigned URLs ==")
url = s3.generate_presigned_url("get_object",
        Params={"Bucket": S3_BUCKET, "Key": "a/b/obj.bin"}, ExpiresIn=600)
with urllib.request.urlopen(url) as resp:
    check("presigned GET download", sha(resp.read()) == sha(obj))
put_url = s3.generate_presigned_url("put_object",
        Params={"Bucket": S3_BUCKET, "Key": "presigned/put.txt"}, ExpiresIn=600)
r = urllib.request.Request(put_url, data=b"presigned-put-content", method="PUT")
with urllib.request.urlopen(r) as resp:
    check("presigned PUT upload", resp.status == 200)
got = s3.get_object(Bucket=S3_BUCKET, Key="presigned/put.txt")
check("presigned PUT content", got["Body"].read() == b"presigned-put-content")
# tampered presigned URL must be rejected
bad_url = url.replace("a%2Fb%2Fobj.bin", "a%2Fb%2Fother.bin").replace("/a/b/obj.bin", "/a/b/other.bin")
try:
    urllib.request.urlopen(bad_url)
    check("tampered presigned URL rejected", False, "request succeeded")
except urllib.error.HTTPError as e:
    check("tampered presigned URL rejected", e.code == 403, f"got {e.code}")

# legacy SigV2 presigned (boto3 default signature version)
s3_v2 = boto3.client("s3", endpoint_url=BASE, aws_access_key_id=access_key,
                     aws_secret_access_key=secret_key, region_name="us-east-1",
                     config=Config(s3={"addressing_style": "path"}))
url_v2 = s3_v2.generate_presigned_url("get_object",
        Params={"Bucket": S3_BUCKET, "Key": "a/b/obj.bin"}, ExpiresIn=600)
with urllib.request.urlopen(url_v2) as resp:
    check("SigV2 presigned GET download", sha(resp.read()) == sha(obj))

print("== S3 errors ==")
try:
    s3_client(sk="wrong-secret-wrong-secret-wrong-secret12").list_buckets()
    check("wrong secret -> SignatureDoesNotMatch", False, "request succeeded")
except ClientError as e:
    check("wrong secret -> SignatureDoesNotMatch",
          e.response["Error"]["Code"] == "SignatureDoesNotMatch", f"{e.response['Error']}")
try:
    s3_client(ak="AKUNKNOWNUNKNOWN12").list_buckets()
    check("unknown key -> InvalidAccessKeyId", False, "request succeeded")
except ClientError as e:
    check("unknown key -> InvalidAccessKeyId",
          e.response["Error"]["Code"] == "InvalidAccessKeyId", f"{e.response['Error']}")
try:
    s3.get_object(Bucket=S3_BUCKET, Key="no/such/key")
    check("missing key -> NoSuchKey", False)
except ClientError as e:
    check("missing key -> NoSuchKey", e.response["Error"]["Code"] == "NoSuchKey")
try:
    s3.list_objects_v2(Bucket="no-such-bucket-verify")
    check("missing bucket -> NoSuchBucket", False)
except ClientError as e:
    check("missing bucket -> NoSuchBucket", e.response["Error"]["Code"] == "NoSuchBucket")

print("== aws-chunked streaming PUT (aws-cli style) ==")
import datetime, hmac as hmac_mod
chunked_content = os.urandom(70_000)
c1, c2 = chunked_content[:40000], chunked_content[40000:]
framed = (f"{len(c1):x};chunk-signature={'0'*64}\r\n".encode() + c1 + b"\r\n"
          + f"{len(c2):x};chunk-signature={'0'*64}\r\n".encode() + c2 + b"\r\n"
          + f"0;chunk-signature={'0'*64}\r\n\r\n".encode())
now = datetime.datetime.now(datetime.timezone.utc)
amz_date = now.strftime("%Y%m%dT%H%M%SZ"); date_stamp = now.strftime("%Y%m%d")
host = BASE.split("://", 1)[1]
path = f"/{S3_BUCKET}/chunked/aws-chunked.bin"
signed_headers = "content-encoding;host;x-amz-content-sha256;x-amz-date;x-amz-decoded-content-length"
canonical_headers = (f"content-encoding:aws-chunked\nhost:{host}\n"
    f"x-amz-content-sha256:STREAMING-AWS4-HMAC-SHA256-PAYLOAD\nx-amz-date:{amz_date}\n"
    f"x-amz-decoded-content-length:{len(chunked_content)}\n")
canonical_request = "\n".join(["PUT", path, "", canonical_headers, signed_headers,
                               "STREAMING-AWS4-HMAC-SHA256-PAYLOAD"])
scope = f"{date_stamp}/us-east-1/s3/aws4_request"
string_to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope,
                             hashlib.sha256(canonical_request.encode()).hexdigest()])
def _hmac(key, msg): return hmac_mod.new(key, msg.encode(), hashlib.sha256).digest()
k = _hmac(("AWS4" + secret_key).encode(), date_stamp)
k = _hmac(k, "us-east-1"); k = _hmac(k, "s3"); k = _hmac(k, "aws4_request")
signature = hmac_mod.new(k, string_to_sign.encode(), hashlib.sha256).hexdigest()
authz = (f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, "
         f"SignedHeaders={signed_headers}, Signature={signature}")
r = urllib.request.Request(BASE + path, data=framed, method="PUT", headers={
    "Authorization": authz, "x-amz-date": amz_date,
    "x-amz-content-sha256": "STREAMING-AWS4-HMAC-SHA256-PAYLOAD",
    "Content-Encoding": "aws-chunked",
    "x-amz-decoded-content-length": str(len(chunked_content))})
with urllib.request.urlopen(r) as resp:
    check("aws-chunked PUT accepted", resp.status == 200)
got = s3.get_object(Bucket=S3_BUCKET, Key="chunked/aws-chunked.bin")
check("aws-chunked decoded sha256", sha(got["Body"].read()) == sha(chunked_content))


print("== v2: openapi ==")
status, _ = jreq("GET", "/api/openapi.json")
check("openapi unauthenticated -> 401", status == 401, f"got {status}")
status, payload = req("GET", "/api/openapi.json", token)
try:
    spec = json.loads(payload)
except Exception:
    spec = {}
check("openapi.json parses + key paths",
      status == 200 and str(spec.get("openapi", "")).startswith("3.")
      and len(spec.get("paths", {})) >= 34
      and all(p in spec.get("paths", {}) for p in (
          "/api/users", "/api/buckets/{name}/policy", "/api/buckets/{name}/versions",
          "/api/buckets/{name}/lifecycle", "/api/buckets/{name}/folder/rename",
          "/api/admin/lifecycle/run", "/api/access-keys")),
      f"got {status}")
_ops = [op for item in spec.get("paths", {}).values() for m, op in item.items() if m != "parameters"]
def _props_have_desc(schema):
    if not isinstance(schema, dict) or not schema:
        return True
    for k, v in (schema.get("properties") or {}).items():
        if isinstance(v, dict) and "$ref" not in v and not v.get("description"):
            return False
        if not _props_have_desc(v):
            return False
    return _props_have_desc(schema.get("items") or {})
check("openapi summaries + field descriptions",
      len(_ops) >= 45
      and all(op.get("summary") for op in _ops)
      and spec["paths"]["/api/auth/login"]["post"]["summary"] == "登录"
      and all(_props_have_desc(media.get("schema") or {})
              for op in _ops
              for holder in [op.get("requestBody") or {}] + list((op.get("responses") or {}).values())
              for media in (holder.get("content") or {}).values()))

print("== v2: multi-user isolation ==")
def login_as(username, password):
    st, resp = jreq("POST", "/api/auth/login", body={"username": username, "password": password})
    return st, resp

status, resp = jreq("GET", "/api/auth/me", token)
admin_id = resp["data"]["id"]
check("admin me has role=admin", resp["data"].get("role") == "admin", f"{resp}")
status, _ = jreq("PATCH", f"/api/users/{admin_id}", token, {"role": "user"})
check("demote last admin -> 409", status == 409, f"got {status}")
status, _ = jreq("PATCH", f"/api/users/{admin_id}", token, {"disabled": True})
check("disable self -> 400", status == 400, f"got {status}")
status, _ = jreq("DELETE", f"/api/users/{admin_id}", token)
check("delete self -> 400", status == 400, f"got {status}")

USER_A = f"usera-{suffix}"; USER_B = f"userb-{suffix}"
status, resp = jreq("POST", "/api/users", token,
                    {"username": USER_A, "password": "password-a-123", "role": "user"})
check("create user A", status == 200 and resp["data"]["role"] == "user", f"{status} {resp}")
user_a_id = resp["data"]["id"]
status, resp = jreq("POST", "/api/users", token,
                    {"username": USER_B, "password": "password-b-123", "role": "user"})
check("create user B", status == 200, f"{status} {resp}")
user_b_id = resp["data"]["id"]
status, _ = jreq("POST", "/api/users", token,
                 {"username": USER_A, "password": "password-a-123", "role": "user"})
check("duplicate username -> 409", status == 409, f"got {status}")
status, resp = jreq("GET", "/api/users", token)
check("list users has bucket_count",
      any(u["username"] == USER_A and "bucket_count" in u for u in resp["data"]))

_, resp = login_as(USER_A, "password-a-123"); token_a = resp["data"]["token"]
check("user A login role=user", resp["data"]["user"]["role"] == "user")
_, resp = login_as(USER_B, "password-b-123"); token_b = resp["data"]["token"]
status, _ = jreq("GET", "/api/users", token_a)
check("non-admin list users -> 403", status == 403, f"got {status}")
status, _ = jreq("POST", "/api/users", token_a,
                 {"username": f"evil-{suffix}", "password": "password-x-123", "role": "admin"})
check("non-admin create admin -> 403", status == 403, f"got {status}")
status, _ = jreq("PATCH", f"/api/users/{user_a_id}", token_a, {"role": "admin"})
check("user cannot promote self -> 403", status == 403, f"got {status}")

BUCKET_A = f"v2-a-{suffix}"; BUCKET_B = f"v2-b-{suffix}"
status, _ = jreq("POST", "/api/buckets", token_a, {"name": BUCKET_A})
check("A creates bucket", status == 200)
status, _ = jreq("POST", "/api/buckets", token_b, {"name": BUCKET_B})
check("B creates bucket", status == 200)
status, resp = jreq("GET", "/api/buckets", token_b)
names_b = [b["name"] for b in resp["data"]]
check("B bucket list hides A bucket", BUCKET_B in names_b and BUCKET_A not in names_b, f"{names_b}")
status, resp = jreq("GET", "/api/buckets", token)
check("admin bucket list shows owner+versioning",
      any(b["name"] == BUCKET_A and b["owner"] == USER_A and b["versioning"] == "disabled"
          for b in resp["data"]))
status, _ = jreq("GET", f"/api/buckets/{BUCKET_A}/objects", token_b)
check("B REST list A objects -> 404", status == 404, f"got {status}")
status, _ = jreq("POST", f"/api/buckets/{BUCKET_A}/upload?key=x.txt", token_b, raw=b"x")
check("B REST upload to A bucket -> 404", status == 404, f"got {status}")
status, _ = jreq("DELETE", f"/api/buckets/{BUCKET_A}", token_b)
check("B REST delete A bucket -> 404", status == 404, f"got {status}")
status, _ = jreq("GET", f"/api/buckets/{BUCKET_A}/policy", token_b)
check("B REST get A policy -> 404", status == 404, f"got {status}")
status, resp = jreq("GET", "/api/stats", token_b)
check("B stats scoped to own", resp["data"]["buckets"] == 1, f"{resp['data']}")

status, resp = jreq("POST", "/api/access-keys", token_a, {"description": "a-key"})
a_ak, a_sk, a_key_id = resp["data"]["access_key"], resp["data"]["secret_key"], resp["data"]["id"]
status, resp = jreq("GET", "/api/access-keys", token_b)
check("B key list hides A key", all(k["access_key"] != a_ak for k in resp["data"]))
status, _ = jreq("DELETE", f"/api/access-keys/{a_key_id}", token_b)
check("B delete A key -> 404", status == 404, f"got {status}")

s3_a = s3_client(a_ak, a_sk)
buckets_a = [b["Name"] for b in s3_a.list_buckets()["Buckets"]]
check("S3 A list_buckets scoped", BUCKET_A in buckets_a and BUCKET_B not in buckets_a, f"{buckets_a}")
s3_a.put_object(Bucket=BUCKET_A, Key="mine.txt", Body=b"mine")
check("S3 A put own bucket", s3_a.get_object(Bucket=BUCKET_A, Key="mine.txt")["Body"].read() == b"mine")

# per-user storage quota
status, _ = jreq("PATCH", f"/api/users/{user_a_id}", token, {"quota_bytes": 5})
check("set user quota", status == 200, f"got {status}")
status, resp = jreq("GET", "/api/users", token)
ua = next((u for u in resp["data"] if u["username"] == USER_A), None)
check("user list exposes quota and used bytes",
      ua and ua.get("quota_bytes") == 5 and ua.get("used_bytes", 0) >= 4, f"{ua}")
try:
    s3_a.put_object(Bucket=BUCKET_A, Key="over-quota.txt", Body=b"xx")
    check("S3 user quota blocks over-limit upload", False, "succeeded")
except ClientError as e:
    check("S3 user quota blocks over-limit upload",
          e.response["Error"]["Code"] == "QuotaExceeded", f"{e.response['Error']}")
s3_a.put_object(Bucket=BUCKET_A, Key="mine.txt", Body=b"1")
check("S3 user quota allows overwrite within limit",
      s3_a.get_object(Bucket=BUCKET_A, Key="mine.txt")["Body"].read() == b"1")
status, resp = jreq("GET", "/api/stats", token_a)
check("stats expose personal quota",
      status == 200 and resp["data"].get("quota_bytes") == 5, f"{resp}")
status, _ = jreq("PATCH", f"/api/users/{user_a_id}", token, {"quota_bytes": None})
check("clear user quota", status == 200, f"got {status}")
s3_a.put_object(Bucket=BUCKET_A, Key="after-quota.txt", Body=b"larger")
check("S3 upload allowed after quota cleared",
      s3_a.get_object(Bucket=BUCKET_A, Key="after-quota.txt")["Body"].read() == b"larger")
for op_name, fn in [
    ("list", lambda: s3_a.list_objects_v2(Bucket=BUCKET_B)),
    ("get", lambda: s3_a.get_object(Bucket=BUCKET_B, Key="mine.txt")),
    ("put", lambda: s3_a.put_object(Bucket=BUCKET_B, Key="evil.txt", Body=b"x")),
    ("head_bucket", lambda: s3_a.head_bucket(Bucket=BUCKET_B)),
]:
    try:
        fn(); check(f"S3 A {op_name} B bucket -> 403", False, "succeeded")
    except ClientError as e:
        check(f"S3 A {op_name} B bucket -> 403",
              e.response["ResponseMetadata"]["HTTPStatusCode"] == 403, f"{e.response['Error']}")

status, _ = jreq("DELETE", f"/api/users/{user_a_id}", token)
check("delete user owning bucket -> 409", status == 409, f"got {status}")

status, resp = jreq("POST", f"/api/users/{user_b_id}/reset-password", token, {})
new_b_pw = resp["data"]["password"]
check("reset B password returns generated", status == 200 and len(new_b_pw) >= 6)
status, _ = login_as(USER_B, "password-b-123")
check("B old password rejected", status == 401, f"got {status}")
status, resp = login_as(USER_B, new_b_pw)
check("B login with reset password", status == 200)
token_b = resp["data"]["token"]

status, _ = jreq("PATCH", f"/api/users/{user_a_id}", token, {"disabled": True})
check("disable A", status == 200)
status, _ = login_as(USER_A, "password-a-123")
check("disabled A login rejected", status in (401, 403), f"got {status}")
status, _ = jreq("GET", "/api/auth/me", token_a)
check("disabled A session invalid -> 401", status == 401, f"got {status}")
try:
    s3_a.list_buckets(); check("disabled A S3 key rejected", False, "succeeded")
except ClientError as e:
    check("disabled A S3 key rejected",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 403, f"{e.response['Error']}")
status, _ = jreq("PATCH", f"/api/users/{user_a_id}", token, {"disabled": False})
status, resp = login_as(USER_A, "password-a-123")
check("re-enabled A login ok", status == 200)
token_a = resp["data"]["token"]

def purge_bucket(name):
    """Delete every version + object, then the bucket (admin REST)."""
    st, resp = jreq("GET", f"/api/buckets/{name}/versions", token)
    if st == 200:
        for v in resp["data"]:
            jreq("DELETE",
                 f"/api/buckets/{name}/versions?key={v['key']}&version_id={v['version_id']}", token)
    while True:
        listing = s3.list_objects_v2(Bucket=name)
        contents = listing.get("Contents", [])
        if not contents:
            break
        s3.delete_objects(Bucket=name, Delete={"Objects": [{"Key": c["Key"]} for c in contents]})
    st, _ = jreq("DELETE", f"/api/buckets/{name}", token)
    return st

print("== v2: versioning ==")
VER_BUCKET = f"v2-ver-{suffix}"
s3.create_bucket(Bucket=VER_BUCKET)
s3.put_object(Bucket=VER_BUCKET, Key="doc.txt", Body=b"v0")
status, _ = jreq("PUT", f"/api/buckets/{VER_BUCKET}/versioning", token, {"status": "enabled"})
check("REST enable versioning", status == 200)
status, resp = jreq("GET", f"/api/buckets/{VER_BUCKET}/versioning", token)
check("REST get versioning enabled", resp["data"]["status"] == "enabled")
put1 = s3.put_object(Bucket=VER_BUCKET, Key="doc.txt", Body=b"v1-content")
check("put returns VersionId", bool(put1.get("VersionId")))
put2 = s3.put_object(Bucket=VER_BUCKET, Key="doc.txt", Body=b"v2-content")
status, resp = jreq("GET", f"/api/buckets/{VER_BUCKET}/versions?key=doc.txt", token)
versions = resp["data"]
check("REST versions = null+v1+v2", len(versions) == 3, f"{versions}")
check("latest flag on v2",
      any(v["version_id"] == put2["VersionId"] and v["is_latest"] for v in versions))
listed = s3.list_object_versions(Bucket=VER_BUCKET, Prefix="doc.txt")
check("boto3 list_object_versions = 3", len(listed.get("Versions", [])) == 3,
      f"{listed.get('Versions')}")
got = s3.get_object(Bucket=VER_BUCKET, Key="doc.txt", VersionId=put1["VersionId"])
check("get by versionId", got["Body"].read() == b"v1-content")
status, payload = req("GET",
    f"/api/buckets/{VER_BUCKET}/download?key=doc.txt&version_id={put1['VersionId']}", token)
check("REST download by version_id", status == 200 and payload == b"v1-content")
got = s3.get_object(Bucket=VER_BUCKET, Key="doc.txt", VersionId="null")
check("null version preserved (v0)", got["Body"].read() == b"v0")

del_resp = s3.delete_object(Bucket=VER_BUCKET, Key="doc.txt")
check("delete current -> DeleteMarker", del_resp.get("DeleteMarker") is True, f"{del_resp}")
marker_vid = del_resp.get("VersionId")
try:
    s3.get_object(Bucket=VER_BUCKET, Key="doc.txt"); check("get after marker -> 404", False)
except ClientError as e:
    check("get after marker -> 404",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 404
          and e.response["ResponseMetadata"]["HTTPHeaders"].get("x-amz-delete-marker") == "true",
          f"{e.response}")
listing = s3.list_objects_v2(Bucket=VER_BUCKET)
check("list hides delete marker", not listing.get("Contents"))
status, resp = jreq("GET", f"/api/buckets/{VER_BUCKET}/versions?key=doc.txt", token)
check("marker is latest version",
      any(v["is_delete_marker"] and v["is_latest"] for v in resp["data"]))

status, resp = jreq("POST", f"/api/buckets/{VER_BUCKET}/versions/restore", token,
                    {"key": "doc.txt", "version_id": put1["VersionId"]})
check("REST restore v1", status == 200, f"{status} {resp}")
check("restored content current",
      s3.get_object(Bucket=VER_BUCKET, Key="doc.txt")["Body"].read() == b"v1-content")

status, _ = jreq("DELETE",
                 f"/api/buckets/{VER_BUCKET}/versions?key=doc.txt&version_id={put2['VersionId']}",
                 token)
check("REST delete single version", status == 200)
try:
    s3.get_object(Bucket=VER_BUCKET, Key="doc.txt", VersionId=put2["VersionId"])
    check("deleted version gone", False)
except ClientError as e:
    check("deleted version gone", e.response["ResponseMetadata"]["HTTPStatusCode"] == 404)

copy_resp = s3.copy_object(Bucket=VER_BUCKET, Key="copy.txt",
                           CopySource={"Bucket": VER_BUCKET, "Key": "doc.txt"})
check("copy in versioned bucket has VersionId", bool(copy_resp.get("VersionId")), f"{copy_resp}")

# Suspended semantics
status, _ = jreq("PUT", f"/api/buckets/{VER_BUCKET}/versioning", token, {"status": "suspended"})
check("REST suspend versioning", status == 200)
gv = s3.get_bucket_versioning(Bucket=VER_BUCKET)
check("boto3 get_bucket_versioning Suspended", gv.get("Status") == "Suspended", f"{gv}")
p_s1 = s3.put_object(Bucket=VER_BUCKET, Key="doc.txt", Body=b"s1")
p_s2 = s3.put_object(Bucket=VER_BUCKET, Key="doc.txt", Body=b"s2")
check("suspended puts use null version",
      p_s1.get("VersionId") == "null" and p_s2.get("VersionId") == "null", f"{p_s1} {p_s2}")
status, resp = jreq("GET", f"/api/buckets/{VER_BUCKET}/versions?key=doc.txt", token)
null_versions = [v for v in resp["data"] if v["version_id"] == "null"]
check("suspended keeps single null version", len(null_versions) == 1, f"{resp['data']}")
check("suspended latest is s2",
      s3.get_object(Bucket=VER_BUCKET, Key="doc.txt")["Body"].read() == b"s2")
check("old uuid version survives suspension",
      s3.get_object(Bucket=VER_BUCKET, Key="doc.txt",
                    VersionId=put1["VersionId"])["Body"].read() == b"v1-content")
del_resp = s3.delete_object(Bucket=VER_BUCKET, Key="doc.txt")
check("suspended delete -> marker", del_resp.get("DeleteMarker") is True, f"{del_resp}")
try:
    s3.get_object(Bucket=VER_BUCKET, Key="doc.txt"); check("suspended get after delete 404", False)
except ClientError as e:
    check("suspended get after delete 404", e.response["ResponseMetadata"]["HTTPStatusCode"] == 404)
status, resp = jreq("POST", f"/api/buckets/{VER_BUCKET}/versions/restore", token,
                    {"key": "doc.txt", "version_id": put1["VersionId"]})
check("restore while suspended", status == 200
      and s3.get_object(Bucket=VER_BUCKET, Key="doc.txt")["Body"].read() == b"v1-content")
s3.put_bucket_versioning(Bucket=VER_BUCKET, VersioningConfiguration={"Status": "Enabled"})
gv = s3.get_bucket_versioning(Bucket=VER_BUCKET)
check("boto3 put/get versioning Enabled", gv.get("Status") == "Enabled")

# DeleteObjects with explicit VersionId + REST move migrates versions
s3.put_object(Bucket=VER_BUCKET, Key="multi.txt", Body=b"m1")
pm2 = s3.put_object(Bucket=VER_BUCKET, Key="multi.txt", Body=b"m2")
resp = s3.delete_objects(Bucket=VER_BUCKET, Delete={"Objects": [
    {"Key": "multi.txt", "VersionId": pm2["VersionId"]}]})
check("DeleteObjects with VersionId", len(resp.get("Deleted", [])) == 1, f"{resp}")
check("pointer fell back after DeleteObjects version delete",
      s3.get_object(Bucket=VER_BUCKET, Key="multi.txt")["Body"].read() == b"m1")
status, _ = jreq("POST", f"/api/buckets/{VER_BUCKET}/move", token,
                 {"from": "copy.txt", "to": "moved.txt"})
check("REST move in versioned bucket", status == 200)
status, resp = jreq("GET", f"/api/buckets/{VER_BUCKET}/versions?key=moved.txt", token)
check("REST move migrated versions", len(resp["data"]) == 1, f"{resp['data']}")
head = s3.head_object(Bucket=VER_BUCKET, Key="doc.txt", VersionId=put1["VersionId"])
check("head_object by VersionId", head["ContentLength"] == len(b"v1-content"))
check("purge versioned bucket", purge_bucket(VER_BUCKET) == 200)

print("== v2: bucket policy + anonymous ==")
POL_BUCKET = f"v2-pol-{suffix}"
s3.create_bucket(Bucket=POL_BUCKET)
s3.put_object(Bucket=POL_BUCKET, Key="public.txt", Body=b"public-content")
s3.put_object(Bucket=POL_BUCKET, Key="secret.txt", Body=b"secret-content")

def anon(method, path, raw=None):
    r = urllib.request.Request(BASE + path, data=raw, method=method)
    try:
        with urllib.request.urlopen(r) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()

status, _ = anon("GET", f"/{POL_BUCKET}/public.txt")
check("anonymous private get -> 403", status == 403, f"got {status}")
status, _ = anon("GET", f"/{POL_BUCKET}?list-type=2")
check("anonymous private list -> 403", status == 403, f"got {status}")

public_policy = {"Version": "2012-10-17", "Statement": [
    {"Effect": "Allow", "Principal": "*", "Action": ["s3:GetObject"],
     "Resource": [f"arn:aws:s3:::{POL_BUCKET}/*"]},
    {"Effect": "Allow", "Principal": {"AWS": "*"}, "Action": "s3:ListBucket",
     "Resource": f"arn:aws:s3:::{POL_BUCKET}"},
]}
status, _ = jreq("PUT", f"/api/buckets/{POL_BUCKET}/policy", token, {"policy": public_policy})
check("REST put public policy", status == 200)
status, payload = anon("GET", f"/{POL_BUCKET}/public.txt")
check("anonymous public download", status == 200 and payload == b"public-content", f"{status}")
status, payload = anon("GET", f"/{POL_BUCKET}?list-type=2")
check("anonymous public list", status == 200 and b"public.txt" in payload, f"{status}")
status, _ = anon("PUT", f"/{POL_BUCKET}/evil.txt", raw=b"evil")
check("anonymous write denied", status == 403, f"got {status}")
from botocore import UNSIGNED
s3_anon = boto3.client("s3", endpoint_url=BASE, region_name="us-east-1",
                       config=Config(signature_version=UNSIGNED,
                                     s3={"addressing_style": "path"},
                                     retries={"max_attempts": 1}))
check("boto3 unsigned get", s3_anon.get_object(Bucket=POL_BUCKET, Key="public.txt")["Body"].read() == b"public-content")
status, resp = jreq("GET", f"/api/buckets/{POL_BUCKET}/policy", token)
check("REST get policy", resp["data"]["policy"]["Statement"][0]["Effect"] == "Allow")
pol = s3.get_bucket_policy(Bucket=POL_BUCKET)
check("boto3 get_bucket_policy", "s3:GetObject" in pol["Policy"])

deny_policy = {"Version": "2012-10-17", "Statement": [
    {"Effect": "Allow", "Principal": "*", "Action": "s3:GetObject",
     "Resource": f"arn:aws:s3:::{POL_BUCKET}/*"},
    {"Effect": "Deny", "Principal": "*", "Action": "s3:GetObject",
     "Resource": f"arn:aws:s3:::{POL_BUCKET}/secret.txt"},
]}
s3.put_bucket_policy(Bucket=POL_BUCKET, Policy=json.dumps(deny_policy))
check("boto3 put_bucket_policy (deny)", True)
status, _ = anon("GET", f"/{POL_BUCKET}/secret.txt")
check("Deny wins for anonymous", status == 403, f"got {status}")
status, payload = anon("GET", f"/{POL_BUCKET}/public.txt")
check("Allow still works beside Deny", status == 200)
try:
    s3.get_object(Bucket=POL_BUCKET, Key="secret.txt")
    check("Deny applies to signed owner", False, "succeeded")
except ClientError as e:
    check("Deny applies to signed owner",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 403)
s3.delete_bucket_policy(Bucket=POL_BUCKET)
status, _ = anon("GET", f"/{POL_BUCKET}/public.txt")
check("policy deleted -> private again", status == 403, f"got {status}")
check("owner reads after policy delete",
      s3.get_object(Bucket=POL_BUCKET, Key="secret.txt")["Body"].read() == b"secret-content")
try:
    s3.get_bucket_policy(Bucket=POL_BUCKET); check("get missing policy 404", False)
except ClientError as e:
    check("get missing policy 404", e.response["Error"]["Code"] == "NoSuchBucketPolicy",
          f"{e.response['Error']}")

status, _ = jreq("PUT", f"/api/buckets/{POL_BUCKET}/policy", token,
                 {"policy": {"Statement": "not-an-array"}})
check("REST invalid policy -> 400", status == 400, f"got {status}")
try:
    s3.put_bucket_policy(Bucket=POL_BUCKET,
                         Policy=json.dumps({"Statement": [{"Effect": "Maybe"}]}))
    check("S3 invalid policy -> MalformedPolicy", False, "succeeded")
except ClientError as e:
    check("S3 invalid policy -> MalformedPolicy",
          e.response["Error"]["Code"] == "MalformedPolicy", f"{e.response['Error']}")

# Policy Allow grants a non-owner signed user.
user_policy = {"Statement": [
    {"Effect": "Allow", "Principal": USER_A, "Action": "s3:GetObject",
     "Resource": f"arn:aws:s3:::{POL_BUCKET}/*"}]}
status, _ = jreq("PUT", f"/api/buckets/{POL_BUCKET}/policy", token, {"policy": user_policy})
check("REST put user policy", status == 200)
check("policy allows non-owner user A",
      s3_a.get_object(Bucket=POL_BUCKET, Key="public.txt")["Body"].read() == b"public-content")
status, resp = jreq("POST", "/api/access-keys", token_b, {"description": "b-key"})
s3_b = s3_client(resp["data"]["access_key"], resp["data"]["secret_key"])
try:
    s3_b.get_object(Bucket=POL_BUCKET, Key="public.txt")
    check("policy does not allow user B", False, "succeeded")
except ClientError as e:
    check("policy does not allow user B",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 403)
status, _ = jreq("DELETE", f"/api/buckets/{POL_BUCKET}/policy", token)
check("REST delete policy", status == 200)

# Anonymous write only when policy explicitly allows it (prefix-scoped)
write_policy = {"Statement": [
    {"Effect": "Allow", "Principal": "*", "Action": "s3:PutObject",
     "Resource": f"arn:aws:s3:::{POL_BUCKET}/uploads/*"}]}
jreq("PUT", f"/api/buckets/{POL_BUCKET}/policy", token, {"policy": write_policy})
status, _ = anon("PUT", f"/{POL_BUCKET}/uploads/anon.txt", raw=b"anon-upload")
check("anonymous policy-allowed put", status == 200, f"got {status}")
status, _ = anon("PUT", f"/{POL_BUCKET}/other.txt", raw=b"nope")
check("anonymous put outside prefix -> 403", status == 403, f"got {status}")
jreq("DELETE", f"/api/buckets/{POL_BUCKET}/policy", token)
check("purge policy bucket", purge_bucket(POL_BUCKET) == 200)

print("== v2: lifecycle ==")
LC_BUCKET = f"v2-lc-{suffix}"
s3.create_bucket(Bucket=LC_BUCKET)
jreq("PUT", f"/api/buckets/{LC_BUCKET}/versioning", token, {"status": "enabled"})
s3.put_object(Bucket=LC_BUCKET, Key="exp/old.txt", Body=b"expire-me")
s3.put_object(Bucket=LC_BUCKET, Key="keep.txt", Body=b"keep-me")
s3.put_object(Bucket=LC_BUCKET, Key="ver.txt", Body=b"ver-old")
s3.put_object(Bucket=LC_BUCKET, Key="ver.txt", Body=b"ver-new")
status, resp = jreq("POST", f"/api/buckets/{LC_BUCKET}/multipart/init", token,
                    {"key": "mp/big.bin", "content_type": "application/octet-stream"})
lc_upload = resp["data"]["upload_id"]
jreq("PUT", f"/api/buckets/{LC_BUCKET}/multipart/{lc_upload}/parts/1", token, raw=b"x" * 100)
tiny = 0.000000001
status, _ = jreq("PUT", f"/api/buckets/{LC_BUCKET}/lifecycle", token, {"rules": [
    {"id": "expire", "prefix": "exp/", "expire_days": tiny},
    {"id": "abort", "prefix": "mp/", "abort_multipart_days": tiny},
    {"id": "noncurrent", "prefix": "ver.txt", "noncurrent_expire_days": tiny},
]})
check("REST put lifecycle rules", status == 200)
status, resp = jreq("GET", f"/api/buckets/{LC_BUCKET}/lifecycle", token)
check("REST get lifecycle rules", len(resp["data"]["rules"]) == 3, f"{resp['data']}")
status, _ = jreq("POST", "/api/admin/lifecycle/run", token_a)
check("lifecycle run non-admin -> 403", status == 403, f"got {status}")
status, resp = jreq("POST", "/api/admin/lifecycle/run", token)
counts = resp["data"]
check("lifecycle run counts",
      counts["expired_objects"] >= 1 and counts["aborted_multipart"] >= 1
      and counts["expired_versions"] >= 1, f"{counts}")
try:
    s3.get_object(Bucket=LC_BUCKET, Key="exp/old.txt"); check("expired object gone", False)
except ClientError as e:
    check("expired object gone (marker)", e.response["ResponseMetadata"]["HTTPStatusCode"] == 404)
status, resp = jreq("GET", f"/api/buckets/{LC_BUCKET}/versions?key=exp/old.txt", token)
check("expiration created delete marker",
      any(v["is_delete_marker"] and v["is_latest"] for v in resp["data"]), f"{resp['data']}")
check("non-matching object kept",
      s3.get_object(Bucket=LC_BUCKET, Key="keep.txt")["Body"].read() == b"keep-me")
check("latest version kept",
      s3.get_object(Bucket=LC_BUCKET, Key="ver.txt")["Body"].read() == b"ver-new")
status, resp = jreq("GET", f"/api/buckets/{LC_BUCKET}/versions?key=ver.txt", token)
check("noncurrent version expired", len(resp["data"]) == 1, f"{resp['data']}")
status, _ = jreq("POST", f"/api/buckets/{LC_BUCKET}/multipart/{lc_upload}/complete", token)
check("aborted multipart cannot complete", status == 404, f"got {status}")
status, _ = jreq("DELETE", f"/api/buckets/{LC_BUCKET}/lifecycle", token)
check("REST delete lifecycle", status == 200)
check("purge lifecycle bucket", purge_bucket(LC_BUCKET) == 200)

LC2_BUCKET = f"v2-lc2-{suffix}"
s3.create_bucket(Bucket=LC2_BUCKET)
s3.put_bucket_lifecycle_configuration(Bucket=LC2_BUCKET, LifecycleConfiguration={"Rules": [{
    "ID": "r1", "Filter": {"Prefix": "logs/"}, "Status": "Enabled",
    "Expiration": {"Days": 30},
    "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 3},
    "NoncurrentVersionExpiration": {"NoncurrentDays": 10},
}]})
check("boto3 put_bucket_lifecycle", True)
lc = s3.get_bucket_lifecycle_configuration(Bucket=LC2_BUCKET)
rule = lc["Rules"][0]
check("boto3 get_bucket_lifecycle",
      rule["Expiration"]["Days"] == 30
      and rule["AbortIncompleteMultipartUpload"]["DaysAfterInitiation"] == 3
      and rule["NoncurrentVersionExpiration"]["NoncurrentDays"] == 10
      and rule["Filter"]["Prefix"] == "logs/", f"{rule}")
status, resp = jreq("GET", f"/api/buckets/{LC2_BUCKET}/lifecycle", token)
check("REST sees S3 lifecycle",
      resp["data"]["rules"][0]["expire_days"] == 30
      and resp["data"]["rules"][0]["prefix"] == "logs/", f"{resp['data']}")
s3.delete_bucket_lifecycle(Bucket=LC2_BUCKET)
try:
    s3.get_bucket_lifecycle_configuration(Bucket=LC2_BUCKET)
    check("get missing lifecycle 404", False)
except ClientError as e:
    check("get missing lifecycle 404",
          e.response["Error"]["Code"] == "NoSuchLifecycleConfiguration", f"{e.response['Error']}")

# Non-versioned expiration truly deletes
s3.put_object(Bucket=LC2_BUCKET, Key="gone.txt", Body=b"gone")
jreq("PUT", f"/api/buckets/{LC2_BUCKET}/lifecycle", token,
     {"rules": [{"id": "x", "prefix": "", "expire_days": tiny}]})
status, resp = jreq("POST", "/api/admin/lifecycle/run", token)
check("non-versioned lifecycle expire count", resp["data"]["expired_objects"] >= 1, f"{resp['data']}")
status, resp = jreq("GET", f"/api/buckets/{LC2_BUCKET}/versions?key=gone.txt", token)
check("non-versioned expiration leaves no marker", len(resp["data"]) == 0, f"{resp['data']}")
jreq("DELETE", f"/api/buckets/{LC2_BUCKET}/lifecycle", token)
s3.delete_bucket(Bucket=LC2_BUCKET)
check("cleanup lifecycle2 bucket", True)

print("== v2: access key permissions ==")
KEY1 = f"v2-key1-{suffix}"; KEY2 = f"v2-key2-{suffix}"
s3.create_bucket(Bucket=KEY1); s3.create_bucket(Bucket=KEY2)
s3.put_object(Bucket=KEY1, Key="f.txt", Body=b"key1-content")
s3.put_object(Bucket=KEY2, Key="f.txt", Body=b"key2-content")

status, resp = jreq("POST", "/api/access-keys", token,
                    {"description": "ro", "permission": "readonly", "buckets": [KEY1]})
ro_id = resp["data"]["id"]
s3_ro = s3_client(resp["data"]["access_key"], resp["data"]["secret_key"])
check("readonly get allowed bucket",
      s3_ro.get_object(Bucket=KEY1, Key="f.txt")["Body"].read() == b"key1-content")
ro_buckets = [b["Name"] for b in s3_ro.list_buckets()["Buckets"]]
check("readonly list_buckets scoped", ro_buckets == [KEY1], f"{ro_buckets}")
for op_name, fn in [
    ("put allowed bucket", lambda: s3_ro.put_object(Bucket=KEY1, Key="x.txt", Body=b"x")),
    ("delete allowed bucket", lambda: s3_ro.delete_object(Bucket=KEY1, Key="f.txt")),
    ("get other bucket", lambda: s3_ro.get_object(Bucket=KEY2, Key="f.txt")),
    ("list other bucket", lambda: s3_ro.list_objects_v2(Bucket=KEY2)),
]:
    try:
        fn(); check(f"readonly {op_name} -> 403", False, "succeeded")
    except ClientError as e:
        check(f"readonly {op_name} -> 403",
              e.response["ResponseMetadata"]["HTTPStatusCode"] == 403, f"{e.response['Error']}")

status, resp = jreq("POST", "/api/access-keys", token,
                    {"description": "rw", "permission": "readwrite", "buckets": [KEY1]})
rw_id = resp["data"]["id"]
s3_rw = s3_client(resp["data"]["access_key"], resp["data"]["secret_key"])
s3_rw.put_object(Bucket=KEY1, Key="rw.txt", Body=b"rw")
check("readwrite put allowed bucket",
      s3_rw.get_object(Bucket=KEY1, Key="rw.txt")["Body"].read() == b"rw")
try:
    s3_rw.put_object(Bucket=KEY2, Key="x.txt", Body=b"x")
    check("readwrite put other bucket -> 403", False, "succeeded")
except ClientError as e:
    check("readwrite put other bucket -> 403",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 403)
s3_rw.delete_object(Bucket=KEY1, Key="rw.txt")
check("readwrite delete allowed bucket", True)

status, resp = jreq("POST", "/api/access-keys", token,
                    {"description": "full-scoped", "permission": "full", "buckets": [KEY1]})
full_id = resp["data"]["id"]
s3_full = s3_client(resp["data"]["access_key"], resp["data"]["secret_key"])
s3_full.put_object(Bucket=KEY2, Key="full.txt", Body=b"full")
check("full key ignores buckets scope",
      s3_full.get_object(Bucket=KEY2, Key="full.txt")["Body"].read() == b"full")

status, resp = jreq("GET", "/api/access-keys", token)
ro_entry = next(k for k in resp["data"] if k["id"] == ro_id)
check("key list permission/buckets/owner",
      ro_entry["permission"] == "readonly" and ro_entry["buckets"] == [KEY1]
      and ro_entry["owner"] == "admin", f"{ro_entry}")
status, _ = jreq("POST", "/api/access-keys", token,
                 {"permission": "readonly", "buckets": [f"no-such-{suffix}"]})
check("key with nonexistent bucket -> 400", status == 400, f"got {status}")
status, _ = jreq("POST", "/api/access-keys", token_a,
                 {"permission": "readonly", "buckets": [KEY1]})
check("user key for other's bucket -> 400", status == 400, f"got {status}")
status, _ = jreq("POST", "/api/access-keys", token, {"permission": "superuser"})
check("invalid permission -> 400", status == 400, f"got {status}")

try:
    s3_ro.create_bucket(Bucket=f"v2-ro-new-{suffix}")
    check("readonly create bucket -> 403", False, "succeeded")
except ClientError as e:
    check("readonly create bucket -> 403",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 403)
s3_a.create_bucket(Bucket=f"v2-a2-{suffix}")
status, resp = jreq("GET", "/api/buckets", token_b)
check("S3-created bucket owned by creator",
      all(b["name"] != f"v2-a2-{suffix}" for b in resp["data"]))
check("purge A2 bucket", purge_bucket(f"v2-a2-{suffix}") == 200)
for kid in (ro_id, rw_id, full_id):
    jreq("DELETE", f"/api/access-keys/{kid}", token)

print("== v2: multipart TTL cleanup (DB backdate) ==")
status, resp = jreq("POST", f"/api/buckets/{KEY1}/multipart/init", token,
                    {"key": "stale.bin", "content_type": "application/octet-stream"})
stale_upload = resp["data"]["upload_id"]
jreq("PUT", f"/api/buckets/{KEY1}/multipart/{stale_upload}/parts/1", token, raw=b"y" * 100)
import subprocess
subprocess.run(["psql", os.environ["DATABASE_URL"], "-v", "ON_ERROR_STOP=1", "-c",
                f"UPDATE multipart_uploads SET created_at=now()-interval '30 days' "
                f"WHERE upload_id='{stale_upload}'"],
               check=True, capture_output=True)
status, resp = jreq("POST", "/api/admin/lifecycle/run", token)
check("stale multipart aborted by TTL", resp["data"]["aborted_multipart"] >= 1, f"{resp['data']}")
status, _ = jreq("POST", f"/api/buckets/{KEY1}/multipart/{stale_upload}/complete", token)
check("stale multipart gone", status == 404, f"got {status}")
check("purge key buckets", purge_bucket(KEY1) == 200 and purge_bucket(KEY2) == 200)

print("== v2: folder delete/rename ==")
FOLDER_BUCKET = f"v2-folder-{suffix}"
s3.create_bucket(Bucket=FOLDER_BUCKET)
jreq("PUT", f"/api/buckets/{FOLDER_BUCKET}/versioning", token, {"status": "enabled"})
s3.put_object(Bucket=FOLDER_BUCKET, Key="dir/a.txt", Body=b"a1")
s3.put_object(Bucket=FOLDER_BUCKET, Key="dir/a.txt", Body=b"a2")
s3.put_object(Bucket=FOLDER_BUCKET, Key="dir/sub/b.txt", Body=b"b")
s3.put_object(Bucket=FOLDER_BUCKET, Key="dir/sub/deep/c.txt", Body=b"c")
s3.put_object(Bucket=FOLDER_BUCKET, Key="other.txt", Body=b"other")
status, resp = jreq("POST", f"/api/buckets/{FOLDER_BUCKET}/folder/rename", token,
                    {"from": "dir", "to": "renamed"})
check("folder rename moved=3", status == 200 and resp["data"]["moved"] == 3, f"{status} {resp}")
check("renamed nested content",
      s3.get_object(Bucket=FOLDER_BUCKET, Key="renamed/sub/deep/c.txt")["Body"].read() == b"c")
status, resp = jreq("GET", f"/api/buckets/{FOLDER_BUCKET}/versions?key=renamed/a.txt", token)
check("versions migrated on rename", len(resp["data"]) == 2, f"{resp['data']}")
status, resp = jreq("GET", f"/api/buckets/{FOLDER_BUCKET}/versions?key=dir/a.txt", token)
check("old key versions gone", len(resp["data"]) == 0)
status, _ = jreq("POST", f"/api/buckets/{FOLDER_BUCKET}/folder/rename", token,
                 {"from": "renamed", "to": "renamed/inner"})
check("rename into itself -> 400", status == 400, f"got {status}")
s3.put_object(Bucket=FOLDER_BUCKET, Key="dest/x.txt", Body=b"x")
status, _ = jreq("POST", f"/api/buckets/{FOLDER_BUCKET}/folder/rename", token,
                 {"from": "renamed", "to": "dest"})
check("rename onto existing folder -> 409", status == 409, f"got {status}")
status, _ = jreq("DELETE", f"/api/buckets/{FOLDER_BUCKET}/folder?prefix=renamed/sub", token_a)
check("cross-user folder delete -> 404", status == 404, f"got {status}")
status, resp = jreq("DELETE", f"/api/buckets/{FOLDER_BUCKET}/folder?prefix=renamed/sub", token)
check("folder delete deleted=2", status == 200 and resp["data"]["deleted"] == 2, f"{status} {resp}")
try:
    s3.get_object(Bucket=FOLDER_BUCKET, Key="renamed/sub/b.txt")
    check("folder-deleted object gone", False)
except ClientError as e:
    check("folder-deleted object gone", e.response["ResponseMetadata"]["HTTPStatusCode"] == 404)
status, resp = jreq("GET", f"/api/buckets/{FOLDER_BUCKET}/versions?key=renamed/sub/b.txt", token)
check("folder delete made delete marker",
      any(v["is_delete_marker"] and v["is_latest"] for v in resp["data"]))
status, _ = jreq("DELETE", f"/api/buckets/{FOLDER_BUCKET}/folder?prefix=", token)
check("folder delete empty prefix -> 400", status == 400, f"got {status}")
status, resp = jreq("DELETE", f"/api/buckets/{FOLDER_BUCKET}/folder?prefix=nope", token)
check("folder delete missing prefix deleted=0", status == 200 and resp["data"]["deleted"] == 0)
check("purge folder bucket", purge_bucket(FOLDER_BUCKET) == 200)

print("== v3: policy Condition ==")
COND_BUCKET = f"v3-cond-{suffix}"
s3.create_bucket(Bucket=COND_BUCKET)
s3.put_object(Bucket=COND_BUCKET, Key="public.txt", Body=b"cond-content")

def cond_policy(condition, effect="Allow"):
    return {"Version": "2012-10-17", "Statement": [
        {"Effect": effect, "Principal": "*", "Action": "s3:GetObject",
         "Resource": f"arn:aws:s3:::{COND_BUCKET}/*", "Condition": condition}]}

def anon_with_headers(path, headers):
    r = urllib.request.Request(BASE + path, method="GET", headers=headers)
    try:
        with urllib.request.urlopen(r) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()

# IpAddress: loopback allowed, other network denied
status, _ = jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
                 {"policy": cond_policy({"IpAddress": {"aws:SourceIp": ["127.0.0.1/32"]}})})
check("REST put IpAddress condition policy", status == 200, f"got {status}")
status, payload = anon("GET", f"/{COND_BUCKET}/public.txt")
check("IpAddress 127.0.0.1/32 anonymous download",
      status == 200 and payload == b"cond-content", f"got {status}")
status, _ = jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
                 {"policy": cond_policy({"IpAddress": {"aws:SourceIp": "10.0.0.0/8"}})})
check("REST put IpAddress other-net policy", status == 200)
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("IpAddress other net anonymous -> 403", status == 403, f"got {status}")
status, _ = anon_with_headers(f"/{COND_BUCKET}/public.txt",
                              {"X-Forwarded-For": "10.1.2.3"})
check("X-Forwarded-For ignored by default -> 403", status == 403, f"got {status}")
# NotIpAddress
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"NotIpAddress": {"aws:SourceIp": ["10.0.0.0/8"]}})})
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("NotIpAddress outside range anonymous download", status == 200, f"got {status}")
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"NotIpAddress": {"aws:SourceIp": ["127.0.0.0/8"]}})})
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("NotIpAddress inside range anonymous -> 403", status == 403, f"got {status}")
# Deny with Condition wins over plain Allow only when condition matches
deny_cond = {"Statement": [
    {"Effect": "Allow", "Principal": "*", "Action": "s3:GetObject",
     "Resource": f"arn:aws:s3:::{COND_BUCKET}/*"},
    {"Effect": "Deny", "Principal": "*", "Action": "s3:GetObject",
     "Resource": f"arn:aws:s3:::{COND_BUCKET}/*",
     "Condition": {"IpAddress": {"aws:SourceIp": "127.0.0.1/32"}}}]}
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token, {"policy": deny_cond})
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("Deny IpAddress condition wins", status == 403, f"got {status}")

# StringEquals / StringLike aws:username (Principal * so only condition gates)
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"StringEquals": {"aws:username": USER_A}})})
check("StringEquals username allows user A",
      s3_a.get_object(Bucket=COND_BUCKET, Key="public.txt")["Body"].read() == b"cond-content")
try:
    s3_b.get_object(Bucket=COND_BUCKET, Key="public.txt")
    check("StringEquals username denies user B", False, "succeeded")
except ClientError as e:
    check("StringEquals username denies user B",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 403)
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("StringEquals username denies anonymous", status == 403, f"got {status}")
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"StringLike": {"aws:username": "usera-*"}})})
check("StringLike username allows user A",
      s3_a.get_object(Bucket=COND_BUCKET, Key="public.txt")["Body"].read() == b"cond-content")
try:
    s3_b.get_object(Bucket=COND_BUCKET, Key="public.txt")
    check("StringLike username denies user B", False, "succeeded")
except ClientError as e:
    check("StringLike username denies user B",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 403)

# Bool aws:SecureTransport over plain HTTP
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"Bool": {"aws:SecureTransport": "false"}})})
status, payload = anon("GET", f"/{COND_BUCKET}/public.txt")
check("Bool SecureTransport=false allows HTTP",
      status == 200 and payload == b"cond-content", f"got {status}")
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"Bool": {"aws:SecureTransport": "true"}})})
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("Bool SecureTransport=true denies HTTP", status == 403, f"got {status}")
status, _ = anon_with_headers(f"/{COND_BUCKET}/public.txt",
                              {"X-Forwarded-Proto": "https"})
check("X-Forwarded-Proto ignored by default -> 403", status == 403, f"got {status}")

# Multiple operators are AND; IPv6 CIDRs validate and multi-value is OR
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"IpAddress": {"aws:SourceIp": "127.0.0.1/32"},
                             "Bool": {"aws:SecureTransport": "false"}})})
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("Condition multi-operator AND both match", status == 200, f"got {status}")
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"IpAddress": {"aws:SourceIp": "127.0.0.1/32"},
                             "Bool": {"aws:SecureTransport": "true"}})})
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("Condition multi-operator AND one fails -> 403", status == 403, f"got {status}")
status, _ = jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
                 {"policy": cond_policy({"IpAddress": {"aws:SourceIp": ["::1/128"]}})})
check("REST put IPv6 CIDR condition", status == 200, f"got {status}")
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("IPv6 CIDR does not match IPv4 peer -> 403", status == 403, f"got {status}")
jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
     {"policy": cond_policy({"IpAddress": {"aws:SourceIp": ["::1/128", "127.0.0.1/32"]}})})
status, _ = anon("GET", f"/{COND_BUCKET}/public.txt")
check("IpAddress multi-value OR", status == 200, f"got {status}")

# Unsupported operator / key / value rejected on save (REST 400 + S3 MalformedPolicy)
bad_op = cond_policy({"DateGreaterThan": {"aws:CurrentTime": "2026-01-01T00:00:00Z"}})
status, resp = jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token, {"policy": bad_op})
check("REST unsupported condition operator -> 400 naming it",
      status == 400 and "DateGreaterThan" in json.dumps(resp), f"{status} {resp}")
try:
    s3.put_bucket_policy(Bucket=COND_BUCKET, Policy=json.dumps(bad_op))
    check("S3 unsupported condition operator -> MalformedPolicy", False, "succeeded")
except ClientError as e:
    check("S3 unsupported condition operator -> MalformedPolicy",
          e.response["Error"]["Code"] == "MalformedPolicy"
          and "DateGreaterThan" in e.response["Error"]["Message"],
          f"{e.response['Error']}")
bad_key = "s3:max-keys"
status, resp = jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
                    {"policy": cond_policy({"StringEquals": {bad_key: ["x"]}})})
check("REST unsupported condition key -> 400 naming it",
      status == 400 and bad_key in json.dumps(resp), f"{status} {resp}")
status, resp = jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
                    {"policy": cond_policy({"IpAddress": {"aws:SourceIp": "127.0.0.1/33"}})})
check("REST invalid CIDR -> 400", status == 400, f"{status} {resp}")
status, resp = jreq("PUT", f"/api/buckets/{COND_BUCKET}/policy", token,
                    {"policy": cond_policy({"Bool": {"aws:SecureTransport": "yes"}})})
check("REST invalid Bool value -> 400", status == 400, f"{status} {resp}")
jreq("DELETE", f"/api/buckets/{COND_BUCKET}/policy", token)
check("purge condition bucket", purge_bucket(COND_BUCKET) == 200)

print("== v3: lifecycle expire_date ==")
LC3_BUCKET = f"v3-lc-{suffix}"
s3.create_bucket(Bucket=LC3_BUCKET)
s3.put_object(Bucket=LC3_BUCKET, Key="dated/old.txt", Body=b"date-expire-me")
s3.put_object(Bucket=LC3_BUCKET, Key="keep.txt", Body=b"keep-me")
status, _ = jreq("PUT", f"/api/buckets/{LC3_BUCKET}/lifecycle", token, {"rules": [
    {"id": "by-date", "prefix": "dated/", "expire_date": "2000-01-01"},
    {"id": "future", "prefix": "keep.txt", "expire_date": "2999-01-01"},
]})
check("REST put expire_date rules", status == 200, f"got {status}")
status, resp = jreq("GET", f"/api/buckets/{LC3_BUCKET}/lifecycle", token)
check("REST get expire_date rules",
      resp["data"]["rules"][0]["expire_date"] == "2000-01-01"
      and resp["data"]["rules"][1]["expire_date"] == "2999-01-01", f"{resp['data']}")
status, resp = jreq("POST", "/api/admin/lifecycle/run", token)
check("expire_date run counts", resp["data"]["expired_objects"] >= 1, f"{resp['data']}")
try:
    s3.get_object(Bucket=LC3_BUCKET, Key="dated/old.txt")
    check("past expire_date object deleted", False, "still there")
except ClientError as e:
    check("past expire_date object deleted",
          e.response["ResponseMetadata"]["HTTPStatusCode"] == 404)
check("future expire_date object kept",
      s3.get_object(Bucket=LC3_BUCKET, Key="keep.txt")["Body"].read() == b"keep-me")
status, resp = jreq("PUT", f"/api/buckets/{LC3_BUCKET}/lifecycle", token,
                    {"rules": [{"prefix": "", "expire_date": "2027-13-01"}]})
check("REST invalid expire_date -> 400", status == 400, f"{status} {resp}")
status, resp = jreq("PUT", f"/api/buckets/{LC3_BUCKET}/lifecycle", token,
                    {"rules": [{"prefix": "", "expire_date": "2027-01-01T12:00:00Z"}]})
check("REST non-midnight expire_date -> 400", status == 400, f"{status} {resp}")
# S3 XML Expiration/Date -> GET back + REST sees expire_date
s3.put_bucket_lifecycle_configuration(Bucket=LC3_BUCKET, LifecycleConfiguration={"Rules": [{
    "ID": "s3-date", "Filter": {"Prefix": "logs/"}, "Status": "Enabled",
    "Expiration": {"Date": datetime.datetime(2999, 1, 1, tzinfo=datetime.timezone.utc)},
}]})
lc = s3.get_bucket_lifecycle_configuration(Bucket=LC3_BUCKET)
check("boto3 lifecycle Expiration Date roundtrip",
      lc["Rules"][0]["Expiration"]["Date"]
      == datetime.datetime(2999, 1, 1, tzinfo=datetime.timezone.utc), f"{lc['Rules']}")
status, resp = jreq("GET", f"/api/buckets/{LC3_BUCKET}/lifecycle", token)
check("REST sees S3 expire_date",
      resp["data"]["rules"][0]["expire_date"] == "2999-01-01", f"{resp['data']}")
# REST expire_date -> S3 GET Date
jreq("PUT", f"/api/buckets/{LC3_BUCKET}/lifecycle", token,
     {"rules": [{"id": "rest-date", "prefix": "logs/", "expire_date": "2998-06-15"}]})
lc = s3.get_bucket_lifecycle_configuration(Bucket=LC3_BUCKET)
check("boto3 sees REST expire_date as Date",
      lc["Rules"][0]["Expiration"]["Date"]
      == datetime.datetime(2998, 6, 15, tzinfo=datetime.timezone.utc), f"{lc['Rules']}")
# expire_days + expire_date coexist: both survive REST -> S3 XML
jreq("PUT", f"/api/buckets/{LC3_BUCKET}/lifecycle", token,
     {"rules": [{"id": "both", "prefix": "logs/", "expire_days": 30,
                 "expire_date": "2998-06-15"}]})
lc = s3.get_bucket_lifecycle_configuration(Bucket=LC3_BUCKET)
check("expire_days+expire_date coexist in S3 XML",
      lc["Rules"][0]["Expiration"]["Days"] == 30
      and lc["Rules"][0]["Expiration"]["Date"]
      == datetime.datetime(2998, 6, 15, tzinfo=datetime.timezone.utc), f"{lc['Rules']}")
jreq("DELETE", f"/api/buckets/{LC3_BUCKET}/lifecycle", token)
check("purge expire_date bucket", purge_bucket(LC3_BUCKET) == 200)

print("== v3: ListObjectVersions delimiter ==")
DELIM_BUCKET = f"v3-delim-{suffix}"
s3.create_bucket(Bucket=DELIM_BUCKET)
jreq("PUT", f"/api/buckets/{DELIM_BUCKET}/versioning", token, {"status": "enabled"})
s3.put_object(Bucket=DELIM_BUCKET, Key="dir1/a.txt", Body=b"a1")
s3.put_object(Bucket=DELIM_BUCKET, Key="dir1/a.txt", Body=b"a2")
s3.put_object(Bucket=DELIM_BUCKET, Key="dir1/b.txt", Body=b"b")
s3.put_object(Bucket=DELIM_BUCKET, Key="dir1/sub/d.txt", Body=b"d")
s3.put_object(Bucket=DELIM_BUCKET, Key="dir2/c.txt", Body=b"c1")
s3.put_object(Bucket=DELIM_BUCKET, Key="dir2/c.txt", Body=b"c2")
s3.put_object(Bucket=DELIM_BUCKET, Key="top.txt", Body=b"t1")
top2 = s3.put_object(Bucket=DELIM_BUCKET, Key="top.txt", Body=b"t2")

listed = s3.list_object_versions(Bucket=DELIM_BUCKET, Delimiter="/")
commons = sorted(p["Prefix"] for p in listed.get("CommonPrefixes", []))
ver_keys = [v["Key"] for v in listed.get("Versions", [])]
check("versions delimiter CommonPrefixes", commons == ["dir1/", "dir2/"], f"{commons}")
check("versions delimiter hides grouped versions",
      ver_keys == ["top.txt", "top.txt"], f"{ver_keys}")
check("versions delimiter echoes Delimiter", listed.get("Delimiter") == "/")
listed = s3.list_object_versions(Bucket=DELIM_BUCKET, Prefix="dir1/", Delimiter="/")
commons = [p["Prefix"] for p in listed.get("CommonPrefixes", [])]
ver_keys = sorted(v["Key"] for v in listed.get("Versions", []))
check("versions prefix+delimiter CommonPrefixes", commons == ["dir1/sub/"], f"{commons}")
check("versions prefix+delimiter versions",
      ver_keys == ["dir1/a.txt", "dir1/a.txt", "dir1/b.txt"], f"{ver_keys}")
listed = s3.list_object_versions(Bucket=DELIM_BUCKET)
check("versions without delimiter unchanged",
      len(listed.get("Versions", [])) == 8 and not listed.get("CommonPrefixes"),
      f"{len(listed.get('Versions', []))}")

def page_versions(**kwargs):
    seen_commons, seen_versions, pages = [], [], 0
    marker = {}
    while True:
        resp = s3.list_object_versions(Bucket=DELIM_BUCKET, **kwargs, **marker)
        pages += 1
        seen_commons += [p["Prefix"] for p in resp.get("CommonPrefixes", [])]
        seen_versions += [(v["Key"], v["VersionId"]) for v in resp.get("Versions", [])]
        seen_versions += [(v["Key"], v["VersionId"]) for v in resp.get("DeleteMarkers", [])]
        if not resp.get("IsTruncated"):
            break
        marker = {"KeyMarker": resp["NextKeyMarker"],
                  "VersionIdMarker": resp["NextVersionIdMarker"]}
        if pages > 20:
            break
    return seen_commons, seen_versions, pages

commons, versions, pages = page_versions(Delimiter="/", MaxKeys=1)
check("versions delimiter pagination commons complete",
      sorted(commons) == ["dir1/", "dir2/"] and len(commons) == 2, f"{commons}")
check("versions delimiter pagination versions complete no dup",
      len(versions) == 2 and len(set(versions)) == 2
      and all(k == "top.txt" for k, _ in versions), f"{versions}")
check("versions delimiter pagination page count", pages == 4, f"pages={pages}")
commons, versions, pages = page_versions(Prefix="dir1/", Delimiter="/", MaxKeys=2)
check("versions prefix+delimiter pagination complete",
      commons == ["dir1/sub/"] and len(versions) == 3 and len(set(versions)) == 3,
      f"{commons} {versions}")
commons, versions, pages = page_versions(MaxKeys=3)
check("versions plain pagination complete no dup",
      len(versions) == 8 and len(set(versions)) == 8 and not commons,
      f"{len(versions)} versions pages={pages}")
check("purge delimiter bucket", purge_bucket(DELIM_BUCKET) == 200)

print("== v3: openapi sync ==")
status, payload = req("GET", "/api/openapi.json", token)
spec3 = json.loads(payload)
dump3 = json.dumps(spec3, ensure_ascii=False)
check("openapi documents Condition + expire_date, paths unchanged",
      status == 200 and len(spec3.get("paths", {})) >= 34
      and "expire_date" in dump3 and "aws:SourceIp" in dump3
      and "aws:SecureTransport" in dump3 and "aws:username" in dump3)


print("== v7: new features ==")
import time as _time

# service modes
v7_st, v7_resp = jreq("GET", "/api/admin/settings", token)
check("v7 settings expose service modes", v7_st == 200 and v7_resp["data"].get("read_only_mode") is False and v7_resp["data"].get("maintenance_mode") is False)
jreq("PUT", "/api/admin/settings", token, {"read_only_mode": True})
v7a, _ = jreq("POST", f"/api/buckets/{REST_BUCKET}/folders", token, {"prefix": "ro/"})
v7b, _ = jreq("GET", "/api/stats", token)
check("v7 read-only blocks REST write/allows read", v7a == 503 and v7b == 200, f"{v7a} {v7b}")
try:
    s3.put_object(Bucket=REST_BUCKET, Key="ro-blocked.txt", Body=b"no")
    v7_ro = False
except ClientError as e:
    v7_ro = e.response["Error"]["Code"] == "ServiceUnavailable"
check("v7 read-only blocks S3 write", v7_ro)
jreq("PUT", "/api/admin/settings", token, {"read_only_mode": False})
jreq("PUT", "/api/admin/settings", token, {"maintenance_mode": True})
try:
    s3.list_objects_v2(Bucket=REST_BUCKET)
    v7_maint = False
except ClientError as e:
    v7_maint = e.response["Error"]["Code"] == "ServiceUnavailable"
check("v7 maintenance blocks S3 read", v7_maint)
jreq("PUT", "/api/admin/settings", token, {"maintenance_mode": False})

# share password + download limit + HTML password prompt
v7_expected = s3.get_object(Bucket=REST_BUCKET, Key="dir/hello.bin")["Body"].read()
v7_st, v7_resp = jreq("POST", f"/api/buckets/{REST_BUCKET}/presign", token,
    {"key": "dir/hello.bin", "expires_secs": 600, "password": "pw-verify", "max_downloads": 1, "note": "verify"})
v7_url = v7_resp["data"]["url"]
v7_s1, v7_p1 = req("GET", v7_url.replace("&pwd=pw-verify", ""), headers={"Accept": "text/html"})
v7_s2, _ = req("GET", v7_url.replace("pwd=pw-verify", "pwd=wrong"), headers={"Accept": "text/html"})
v7_s3, v7_p3 = req("GET", v7_url)
v7_s4, _ = req("GET", v7_url)
check("v7 share password prompt/wrong/ok/limit",
      v7_s1 == 403 and b"<form" in v7_p1 and v7_s2 == 403 and v7_s3 == 200
      and v7_p3 == v7_expected and v7_s4 == 403, f"{v7_s1} {v7_s2} {v7_s3} {v7_s4}")

# audit multi-filter + detail
_time.sleep(0.2)
v7_st, v7_resp = jreq("GET", "/api/admin/audit?limit=5&offset=0&actor=admin&action=settings_update&q=system", token)
check("v7 audit multi-filter", v7_st == 200 and v7_resp["data"]["total"] >= 1, f"{v7_st} {v7_resp.get('data',{}).get('total')}")
v7_id = v7_resp["data"]["items"][0]["id"]
v7_st, v7_resp = jreq("GET", f"/api/admin/audit/{v7_id}", token)
check("v7 audit detail", v7_st == 200 and v7_resp["data"]["id"] == v7_id)

# batch rename + move
s3.put_object(Bucket=REST_BUCKET, Key="v7batch/old-name.txt", Body=b"v7")
v7_st, v7_resp = jreq("POST", "/api/batch-jobs", token, {"kind": "rename", "bucket": REST_BUCKET,
    "keys": ["v7batch/old-name.txt"], "rename_find": "old", "rename_replace": "new"})
v7_job = v7_resp["data"]["id"]
v7_jr = {"data": {"status": "pending"}}
for _ in range(40):
    _time.sleep(0.1)
    _, v7_jr = jreq("GET", f"/api/batch-jobs/{v7_job}", token)
    if v7_jr["data"]["status"] in ("completed", "completed_with_errors", "failed", "cancelled"):
        break
check("v7 batch rename (find/replace)", v7_jr["data"]["status"] == "completed"
      and s3.get_object(Bucket=REST_BUCKET, Key="v7batch/new-name.txt")["Body"].read() == b"v7")
v7_st, v7_resp = jreq("POST", "/api/batch-jobs", token, {"kind": "move", "bucket": REST_BUCKET,
    "keys": ["v7batch/new-name.txt"], "target_prefix": "v7moved/"})
v7_job2 = v7_resp["data"]["id"]
v7_jr2 = {"data": {"status": "pending"}}
for _ in range(40):
    _time.sleep(0.1)
    _, v7_jr2 = jreq("GET", f"/api/batch-jobs/{v7_job2}", token)
    if v7_jr2["data"]["status"] in ("completed", "completed_with_errors", "failed", "cancelled"):
        break
check("v7 batch move", v7_jr2["data"]["status"] == "completed"
      and s3.get_object(Bucket=REST_BUCKET, Key="v7moved/v7batch/new-name.txt")["Body"].read() == b"v7")

# version compare + batch restore
V7_VER = f"v7-ver-{suffix}"
s3.create_bucket(Bucket=V7_VER)
s3.put_bucket_versioning(Bucket=V7_VER, VersioningConfiguration={"Status": "Enabled"})
p1 = s3.put_object(Bucket=V7_VER, Key="doc.txt", Body=b"one\ntwo\n", ContentType="text/plain")
_time.sleep(0.02)
p2 = s3.put_object(Bucket=V7_VER, Key="doc.txt", Body=b"one\nTWO\nthree\n", ContentType="text/plain")
v7_st, v7_resp = jreq("GET", f"/api/buckets/{V7_VER}/versions/compare?key=doc.txt&v1={p1['VersionId']}&v2={p2['VersionId']}", token)
v7_prose = v7_resp["data"]["content"]
check("v7 version compare text diff", v7_st == 200 and v7_prose["text"] and not v7_prose["same"] and len(v7_prose["diff"]) > 0, f"{v7_st} {v7_prose}")
v7_st, v7_resp = jreq("POST", f"/api/buckets/{V7_VER}/versions/batch-restore", token,
    {"items": [{"key": "doc.txt", "version_id": p1["VersionId"]}]})
check("v7 version batch restore", v7_st == 200 and v7_resp["data"]["restored"] == 1
      and s3.get_object(Bucket=V7_VER, Key="doc.txt")["Body"].read() == b"one\ntwo\n")
check("v7 purge version bucket", purge_bucket(V7_VER) == 200)

# S3 Select extended SQL
v7_csv = b"name,age,dept\nAlice,30,eng\nBob,25,sales\nCarol,35,eng\nDave,,ops\nEve,28,eng\n"
jreq("POST", f"/api/buckets/{REST_BUCKET}/upload?key=v7select/data.csv", token, raw=v7_csv, headers={"Content-Type": "text/csv"})
v7_st, v7_resp = jreq("POST", f"/api/buckets/{REST_BUCKET}/select", token, {"key": "v7select/data.csv",
    "sql": "SELECT dept, COUNT(*) AS n, SUM(age) AS s FROM s3object WHERE age IS NOT NULL GROUP BY dept ORDER BY n DESC LIMIT 5"})
v7_rows = v7_resp["data"]["rows"]
check("v7 select group/aggregate/where", v7_st == 200 and len(v7_rows) == 2 and v7_rows[0] == ["eng", 3, 93], f"{v7_st} {v7_rows}")
v7_st, v7_resp = jreq("POST", f"/api/buckets/{REST_BUCKET}/select", token, {"key": "v7select/data.csv",
    "sql": "SELECT name FROM s3object WHERE (age BETWEEN 26 AND 32 OR name IN ('Bob')) AND name NOT LIKE 'C%' ORDER BY name ASC"})
check("v7 select IN/BETWEEN/NOT LIKE/ORDER", [r[0] for r in v7_resp["data"]["rows"]] == ["Alice", "Bob", "Eve"])

# lifecycle multi-tier transitions
s3.put_bucket_lifecycle_configuration(Bucket=REST_BUCKET, LifecycleConfiguration={"Rules": [{
    "ID": "tier", "Filter": {"Prefix": "cold/"}, "Status": "Enabled",
    "Transitions": [{"Days": 30, "StorageClass": "STANDARD_IA"}, {"Days": 90, "StorageClass": "GLACIER"}],
}]})
v7_lc = s3.get_bucket_lifecycle_configuration(Bucket=REST_BUCKET)["Rules"][0]["Transitions"]
check("v7 lifecycle multi-tier roundtrip", len(v7_lc) == 2 and {t["StorageClass"] for t in v7_lc} == {"STANDARD_IA", "GLACIER"})
s3.delete_bucket_lifecycle(Bucket=REST_BUCKET)

# server access logging
s3.put_bucket_logging(Bucket=REST_BUCKET, BucketLoggingStatus={"LoggingEnabled": {"TargetBucket": S3_BUCKET, "TargetPrefix": "verify-logs/"}})
v7_gl = s3.get_bucket_logging(Bucket=REST_BUCKET)
s3.list_objects_v2(Bucket=REST_BUCKET, MaxKeys=1)
_time.sleep(0.8)
v7_logs = s3.list_objects_v2(Bucket=S3_BUCKET, Prefix="verify-logs/").get("Contents", [])
v7_entry = {}
if v7_logs:
    v7_entry = json.loads(s3.get_object(Bucket=S3_BUCKET, Key=v7_logs[0]["Key"])["Body"].read().decode().splitlines()[0])
check("v7 access logging writes JSON log object",
      v7_gl.get("LoggingEnabled", {}).get("TargetPrefix") == "verify-logs/" and len(v7_logs) >= 1
      and v7_entry.get("bucket") == REST_BUCKET, f"{v7_gl} {len(v7_logs)} {v7_entry}")
s3.put_bucket_logging(Bucket=REST_BUCKET, BucketLoggingStatus={})

# backup run + verify/recovery drill + history
v7_st, _ = jreq("PUT", "/api/admin/settings", token, {"backup_target_bucket": REST_BUCKET})
v7_st, v7_resp = jreq("POST", "/api/admin/backup/run", token)
v7_st2, v7_resp2 = jreq("POST", "/api/admin/backup/verify", token, {})
check("v7 backup run + verify/drill", v7_st == 200 and v7_st2 == 200
      and v7_resp2["data"]["ok"] is True and v7_resp2["data"]["config_ok"] is True, f"{v7_st} {v7_st2} {v7_resp2}")
v7_st, v7_runs = jreq("GET", "/api/admin/backup/runs?limit=5&offset=0", token)
check("v7 backup history records", v7_st == 200 and any(r["kind"] == "verify" for r in v7_runs["data"]["items"]))

# config import dry-run preview
v7_st, v7_export = req("GET", "/api/admin/export", token)
v7_cfg = json.loads(v7_export)
v7_st, v7_imp = jreq("POST", "/api/admin/import", token, {"config": v7_cfg, "dry_run": True})
check("v7 config import dry-run preview", v7_st == 200 and v7_imp["data"]["dry_run"] is True and v7_imp["data"]["settings_applied"] > 0, f"{v7_st} {v7_imp}")

# metrics overview
v7_st, v7_mo = jreq("GET", "/api/admin/metrics/overview?minutes=30", token)
check("v7 metrics overview series", v7_st == 200 and len(v7_mo["data"]["series"]) == 30 and v7_mo["data"]["requests_total"] > 0)

print("== v2: cleanup users ==")
check("purge A/B buckets", purge_bucket(BUCKET_A) == 200 and purge_bucket(BUCKET_B) == 200)
status, _ = jreq("DELETE", f"/api/users/{user_a_id}", token)
check("delete user A after buckets gone", status == 200, f"got {status}")
status, _ = jreq("DELETE", f"/api/users/{user_b_id}", token)
check("delete user B", status == 200, f"got {status}")
status, _ = login_as(USER_A, "password-a-123")
check("deleted user cannot login", status == 401, f"got {status}")


print("== DeleteObjects + cleanup ==")
resp = s3.delete_objects(Bucket=S3_BUCKET, Delete={"Objects": [
    {"Key": "page/item-0.txt"}, {"Key": "page/item-1.txt"}, {"Key": "page/item-2.txt"}]})
check("boto3 delete_objects", len(resp.get("Deleted", [])) == 3)
s3.delete_object(Bucket=S3_BUCKET, Key="a/b/obj.bin")
check("boto3 delete_object", True)

# empty both buckets, delete them, delete access key, logout
for bucket in (S3_BUCKET, REST_BUCKET):
    while True:
        listing = s3.list_objects_v2(Bucket=bucket)
        contents = listing.get("Contents", [])
        if not contents:
            break
        s3.delete_objects(Bucket=bucket,
                          Delete={"Objects": [{"Key": c["Key"]} for c in contents]})
    s3.delete_bucket(Bucket=bucket)
check("cleanup delete buckets", True)
status, _ = jreq("DELETE", f"/api/access-keys/{ak_id}", token)
check("delete access key", status == 200)
status, _ = jreq("POST", "/api/auth/change-password", token,
                 {"old_password": "not-the-password", "new_password": "new-password-123"})
check("change password wrong old -> 400", status == 400, f"got {status}")
status, _ = jreq("POST", "/api/auth/change-password", token,
                 {"old_password": ADMIN_PASSWORD, "new_password": "new-password-123"})
check("change password", status == 200)
status, resp = jreq("POST", "/api/auth/login",
                    body={"username": "admin", "password": "new-password-123"})
check("login with new password", status == 200 and resp["code"] == 0)
status, _ = jreq("POST", "/api/auth/logout", token)
check("logout", status == 200)
status, _ = jreq("GET", "/api/auth/me", token)
check("token invalid after logout -> 401", status == 401, f"got {status}")

print(f"\n== RESULT: {passed} passed, {failed} failed ==")
if failures:
    print("failures:", ", ".join(failures))
sys.exit(1 if failed else 0)
PYEOF
RC=$?
if [ $RC -ne 0 ]; then
  echo "--- server log tail ---"
  tail -20 "$DATA_DIR/server.log" || true
fi
exit $RC
