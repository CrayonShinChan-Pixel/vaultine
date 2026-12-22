#!/usr/bin/env bash
# Install/update ObjectStore on a Debian 13 server. Run as root from the
# directory containing the `object-store` binary and `web-next/dist`.
#
# - Installs postgresql + redis-server via apt when missing.
# - Creates the PG role/database `objectstore` with a random password
#   (only on first install; the password lives in /etc/object-store.env).
# - Writes /etc/object-store.env ONLY if it does not exist yet.
# - Updates NEVER touch /opt/object-store/data or an existing env file
#   (same rule as caddy-panel / image-host).
set -euo pipefail

APP_DIR=/opt/object-store
ENV_FILE=/etc/object-store.env
UNIT=/etc/systemd/system/object-store.service
PORT=9000

[ "$(id -u)" = "0" ] || { echo "must run as root"; exit 1; }
[ -x ./object-store ] || { echo "missing ./object-store binary"; exit 1; }
[ -f ./web-next/dist/index.html ] || { echo "missing ./web-next/dist/index.html"; exit 1; }

# --- packages (skip what is already installed) ---
need_pkgs=()
command -v psql >/dev/null 2>&1 || need_pkgs+=(postgresql)
command -v redis-server >/dev/null 2>&1 || need_pkgs+=(redis-server)
command -v curl >/dev/null 2>&1 || need_pkgs+=(curl)
if [ "${#need_pkgs[@]}" -gt 0 ]; then
  echo "installing: ${need_pkgs[*]}"
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y "${need_pkgs[@]}"
else
  echo "postgresql/redis-server/curl already installed, skipping apt"
fi

systemctl enable --now postgresql redis-server

# Wait for PostgreSQL to accept connections.
for i in $(seq 1 30); do
  if su postgres -c "psql -tAc 'SELECT 1'" >/dev/null 2>&1; then break; fi
  sleep 1
done

mkdir -p "$APP_DIR/data" "$APP_DIR/web"
chmod 700 "$APP_DIR/data"

# --- env + database (first install only) ---
if [ ! -f "$ENV_FILE" ]; then
  PG_PASSWORD=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  MASTER_KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')

  # Create role + database if missing; set the generated password.
  su postgres -c "psql -v ON_ERROR_STOP=1" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'objectstore') THEN
    CREATE ROLE objectstore LOGIN PASSWORD '$PG_PASSWORD';
  ELSE
    ALTER ROLE objectstore WITH LOGIN PASSWORD '$PG_PASSWORD';
  END IF;
END
\$\$;
SQL
  if ! su postgres -c "psql -tAc \"SELECT 1 FROM pg_database WHERE datname='objectstore'\"" | grep -q 1; then
    su postgres -c "createdb -O objectstore objectstore"
  fi

  umask 077
  cat > "$ENV_FILE" <<EOF
HOST=0.0.0.0
PORT=$PORT
DATABASE_URL=postgres://objectstore:$PG_PASSWORD@127.0.0.1:5432/objectstore
REDIS_URL=redis://127.0.0.1:6379
DATA_DIR=$APP_DIR/data
DIST_DIR=$APP_DIR/web/dist
MASTER_KEY=$MASTER_KEY
EOF
  chmod 600 "$ENV_FILE"
  echo "created $ENV_FILE (PORT=$PORT, random PG password + MASTER_KEY)"
else
  echo "keeping existing $ENV_FILE (not overwritten)"
fi
echo "keeping existing data in $APP_DIR/data (not overwritten)"

# --- binary + frontend ---
systemctl stop object-store 2>/dev/null || true
install -m 755 ./object-store "$APP_DIR/object-store"
rm -rf "$APP_DIR/web/dist"
cp -r ./web-next/dist "$APP_DIR/web/dist"

cat > "$UNIT" <<'EOF'
[Unit]
Description=ObjectStore (MinIO-like object storage)
After=network.target postgresql.service redis-server.service
Wants=postgresql.service redis-server.service

[Service]
EnvironmentFile=/etc/object-store.env
WorkingDirectory=/opt/object-store
ExecStart=/opt/object-store/object-store
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now object-store

# --- health check ---
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    echo "health ok: $(curl -fsS "http://127.0.0.1:$PORT/health")"
    echo "panel + S3 endpoint: http://<server-ip>:$PORT"
    echo "first start prints the random admin password once: journalctl -u object-store -n 30"
    echo "reset admin password: set -a; . $ENV_FILE; $APP_DIR/object-store --reset-admin"
    exit 0
  fi
  sleep 1
done
echo "health check failed; see: journalctl -u object-store -n 50"
exit 1
